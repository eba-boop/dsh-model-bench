/**
 * 在隔离环境里执行模型写的 JS：P1 起第一道防线是 worker_threads 独立线程（资源上限 + 墙钟超时 + 终止），
 * node:vm 降为 worker 内部的第二道防线（无 require、无网络、无字符串代编译、同步超时）。
 *
 * 安全说明：node:vm 官方明确不是安全边界（"The node:vm module is not a security mechanism"）。
 * 现在的纵深：
 *   0. 父进程统计层守卫（FORBIDDEN）拒绝明显的高危词法，快速失败并给出可读原因（不启动 worker）；
 *   1. worker 线程：resourceLimits 限制堆内存，父进程墙钟计时到点 terminate()，模型回调/死循环无法阻塞宿主事件循环；
 *   2. worker 内部仍用 node:vm：codeGeneration: { strings: false, wasm: false }、null 原型上下文、
 *      不注入任何宿主对象，microtaskMode:'afterEvaluate' 让微任务也在 400ms 超时内执行。
 * 不要把宿主对象（fs、process、ctx 等）放进 vm 上下文或 workerData；确需传递数据时只传 JSON 序列化后的值，
 * 并重新评估这里的隔离边界。worker 线程不等于进程级安全边界，恶意代码的最终隔离仍需进程/容器级沙箱。
 */
import { createContext, Script } from 'node:vm';
import { Worker } from 'node:worker_threads';

/** worker 资源上限：单题最多 64MB 老生代 + 16MB 新生代；超过后 worker 会以 ERR_WORKER_OUT_OF_MEMORY 结束。 */
export const SANDBOX_RESOURCE_LIMITS = Object.freeze({
  maxOldGenerationSizeMb: 64,
  maxYoungGenerationSizeMb: 16,
  stackSizeMb: 4,
});

/**
 * 危险能力词法：只匹配“可调用的引用形态”，不匹配普通单词。
 * 之前的 /\bprocess\b/ 会把注释里的 “// process every element” 也拒掉（误杀正常模型代码）；
 * 这里要求 process 后面跟属性访问 / 下标 / 可选链 / 调用（process.exit、process.env、process['env']、process?.exit），
 * 而 require/import/eval/Function/fetch/child_process 仍按调用或模块名匹配。
 */
const FORBIDDEN = [
  /\brequire\s*\(/,
  /\bimport\s*\(/,
  /\bprocess\s*(?:\.|\[|\?\.|\()/,
  /\bglobalThis\b/,
  /\bFunction\s*\(/,
  /\beval\s*\(/,
  /['"]child_process['"]|\bchild_process\b/,
  /\bfetch\s*\(/,
];

export function unsafe(code) {
  return FORBIDDEN.some((pattern) => pattern.test(code));
}

/**
 * 去掉 JS 注释（// 行注释与块注释），跳过字符串/模板字符串内部，避免把注释里的 “process.exit” 误当调用。
 * 只做词法级扫描，不解释正则字面量；对守卫用途足够（最坏情况只是多保留一点文本，不会误放行真实调用）。
 */
export function stripComments(code) {
  const src = String(code ?? '');
  let out = '';
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\') { out += next ?? ''; i += 2; continue; }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ch; i += 1; continue; }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** 公共前置检查：空代码 / 超长 / 守卫拒绝。通过返回 null。 */
function precheck(code, tests) {
  const len = Array.isArray(tests) ? tests.length : 0;
  if (!code) return { ran: false, skipped: 'no-code', passed: 0, total: len, failures: [] };
  if (String(code).length > 20000) return { ran: false, skipped: 'too-long', passed: 0, total: len, failures: [] };
  // 守卫只看去掉注释后的代码：注释里写 “// process every element” 不会再把正常模型代码误杀；
  // 字符串里的 require('fs')/child_process 仍会被匹配（这些字符串只可能用于绕过或加载，宁可拒绝执行）。
  if (unsafe(stripComments(code))) return { ran: false, skipped: 'rejected-by-guard', passed: 0, total: len, failures: [] };
  return null;
}

/**
 * 在 vm 内同步执行（worker 内部使用；也可作为第二道防线的单元测试入口）。
 * @returns {{ ran: boolean, skipped?: string, passed: number, total: number, failures: string[] }}
 */
export function runCodeSync(code, tests, { timeoutMs = 400 } = {}) {
  const blocked = precheck(code, tests);
  if (blocked) return blocked;
  let passed = 0;
  const harness = `
    "use strict";
    this.__report = { passed: 0, failures: [] };
    this.__check = (name, actual, expected) => {
      const a = JSON.stringify(actual);
      const e = JSON.stringify(expected);
      if (a === e) this.__report.passed += 1;
      else this.__report.failures.push(name + ": got " + a + ", want " + e);
    };
  `;
  try {
    const script = new Script(`${harness}\n${code}\n;${tests.join('\n')}\n;globalThis.__out = this.__report;`);
    // 隔离上下文：无字符串/WASM 动态编译，null 原型、不注入任何宿主对象。
    // microtaskMode:'afterEvaluate' 让 Promise 微任务也在 runInContext 的 timeout 内执行：
    // 否则 “Promise.resolve().then(function f(){ Promise.resolve().then(f) })” 会在同步代码返回后
    // 把宿主事件循环占死（vm 超时只管同步执行，不管之后排空的微任务）。
    const context = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
    script.runInContext(context, { timeout: timeoutMs, displayErrors: false, breakOnSigint: false });
    const report = context.__report ?? { passed: 0, failures: ['no-report'] };
    return { ran: true, passed: report.passed, total: tests.length, failures: report.failures.slice(0, 4) };
  } catch (error) {
    return { ran: true, passed, total: tests.length, failures: [String(error?.message ?? error).slice(0, 160)] };
  }
}

/** 把 worker 回传的消息收窄到固定形状，失败信息最多 4 条、每条 160 字符。 */
function sanitizeResult(message, total) {
  if (!message || typeof message !== 'object') return { ran: true, passed: 0, total, failures: ['sandbox-worker: malformed result'] };
  const failed = Array.isArray(message.failures) ? message.failures.slice(0, 4).map((item) => String(item).slice(0, 160)) : [];
  return {
    ...(message.skipped ? { skipped: String(message.skipped) } : {}),
    ...(message.timedOut ? { timedOut: true } : {}),
    ran: message.ran !== false,
    passed: Number.isFinite(message.passed) ? Math.max(0, Math.floor(message.passed)) : 0,
    total: Number.isFinite(message.total) ? Math.max(0, Math.floor(message.total)) : total,
    failures: failed,
  };
}

/**
 * 异步执行：父进程先做守卫检查，通过后启动一次性 worker（独立线程 + 堆上限 + 墙钟超时）。
 * 超时/内存超限/异常退出都归一化为可读的 failure，不向调用方抛出。
 * @returns {Promise<{ ran: boolean, skipped?: string, passed: number, total: number, failures: string[], timedOut?: boolean }>}
 */
export function runCode(code, tests, { timeoutMs = 400, wallTimeoutMs } = {}) {
  const testList = Array.isArray(tests) ? tests.map(String) : [];
  const blocked = precheck(code, testList);
  if (blocked) return Promise.resolve(blocked);
  const wallLimit = Math.max(1000, Math.floor(Number(wallTimeoutMs) || (timeoutMs + 600)));
  return new Promise((resolve) => {
    let worker;
    let settled = false;
    let timer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { worker?.terminate(); } catch { /* worker 已结束 */ }
      resolve(value);
    };
    try {
      worker = new Worker(new URL('./sandbox-worker.js', import.meta.url), {
        workerData: { code: String(code), tests: testList, timeoutMs },
        resourceLimits: SANDBOX_RESOURCE_LIMITS,
        stdout: true,
        stderr: true,
      });
    } catch (error) {
      resolve({ ran: true, passed: 0, total: testList.length, failures: [`sandbox-worker: ${String(error?.message ?? error).slice(0, 140)}`] });
      return;
    }
    // stdout/stderr:true 时不自动转发到宿主控制台；主动排空，避免模型 console.log 写爆缓冲区或污染日志。
    worker.stdout?.resume?.();
    worker.stderr?.resume?.();
    timer = setTimeout(() => finish({ ran: true, passed: 0, total: testList.length, failures: [`sandbox-worker: timeout after ${wallLimit}ms`], timedOut: true }), wallLimit);
    worker.once('message', (message) => finish(sanitizeResult(message, testList.length)));
    worker.once('error', (error) => finish({ ran: true, passed: 0, total: testList.length, failures: [`sandbox-worker: ${String(error?.message ?? error).slice(0, 140)}`] }));
    worker.once('exit', (exitCode) => {
      if (!settled) finish({ ran: true, passed: 0, total: testList.length, failures: [`sandbox-worker: exited (${exitCode}) before reporting`] });
    });
  });
}
