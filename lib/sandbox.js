/**
 * 在 node:vm 的隔离上下文里执行模型写的 JS：无 require、无网络、无字符串代编译、有超时。
 *
 * 安全说明：node:vm 官方明确不是安全边界（"The node:vm module is not a security mechanism"）。
 * 它防的是"模型写的代码意外或故意干扰评测进程"这一层，而不是一台被攻破的机器上的敌对代码执行。
 * 这里做了两层：
 *   1. 统计层守卫（FORBIDDEN）拒绝明显的高危词法，快速失败并给出可读原因；
 *   2. 隔离层（codeGeneration: { strings: false, wasm: false }）让 ({}).constructor.constructor(...)
 *      这类绕过 FORBIDDEN 的写法在 vm 内也无法用字符串生成新函数；上下文本身以 null 原型创建，
 *      不向 vm 注入任何宿主对象，因此即使将来有人改了上下文，也没有宿主引用可拿。
 * 不要把宿主对象（fs、process、ctx 等）放进这个 context；确需传递数据时只传 JSON 序列化后的值，
 * 并重新评估这里的隔离边界。
 */
import { createContext, Script } from 'node:vm';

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

/**
 * 运行 code 并执行 tests。tests 是纯函数数组，返回断言结果。
 * @returns {{ ran: boolean, skipped?: string, passed: number, total: number, failures: string[] }}
 */
export function runCode(code, tests, { timeoutMs = 400 } = {}) {
  if (!code) return { ran: false, skipped: 'no-code', passed: 0, total: tests.length, failures: [] };
  if (code.length > 20000) return { ran: false, skipped: 'too-long', passed: 0, total: tests.length, failures: [] };
  // 守卫只看去掉注释后的代码：注释里写 “// process every element” 不会再把正常模型代码误杀；
  // 字符串里的 require('fs')/child_process 仍会被匹配（这些字符串只可能用于绕过或加载，宁可拒绝执行）。
  if (unsafe(stripComments(code))) return { ran: false, skipped: 'rejected-by-guard', passed: 0, total: tests.length, failures: [] };
  const failures = [];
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
