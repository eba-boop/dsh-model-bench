/**
 * 模型代码沙箱（P2 加固）：
 * - 执行路径不再依赖可被绕过的词法守卫（regex 字面量等会骗过去注释逻辑）；守卫只保留为导出的诊断工具。
 * - 每次判分启动独立 child_process（Electron 下 ELECTRON_RUN_AS_NODE）：Node 权限模型（--permission，仅允许读取插件目录）、
 *   --max-old-space-size 96、墙钟超时 1s 强制 SIGKILL；Linux 有 bwrap 时用 --unshare-all/--ro-bind / --tmpfs /tmp 做 OS 隔离。
 * - 子进程内仍用 node:vm（null 原型、禁字符串/WASM 编译、microtaskMode:afterEvaluate、400ms 同步超时）作为第二道防线。
 * 说明：Windows 未实现 AppContainer/Job Object（零依赖限制）；Linux cgroup 1 CPU/128MB 由宿主机/cgroup 层配置，本模块提供进程隔离+超时+堆上限。
 */
import { createContext, Script } from 'node:vm';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

export const SANDBOX_RESOURCE_LIMITS = Object.freeze({ maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 });
const CHILD_PATH = fileURLToPath(new URL('./sandbox-child.js', import.meta.url));
const PLUGIN_DIR = dirname(CHILD_PATH);

const FORBIDDEN = [
  /\brequire\s*\(/, /\bimport\s*\(/, /\bprocess\s*(?:\.|\[|\?\.|\()/, /\bglobalThis\b/,
  /\bFunction\s*\(/, /\beval\s*\(/, /['"]child_process['"]|\bchild_process\b/, /\bfetch\s*\(/,
];
export function unsafe(code) { return FORBIDDEN.some((pattern) => pattern.test(code)); }
/** 诊断用途的注释剥离（不参与判分路径；已知正则字面量边界不精确，不要把它当安全边界）。 */
export function stripComments(code) {
  const src = String(code ?? '');
  let out = '', i = 0, quote = null;
  while (i < src.length) {
    const ch = src[i], next = src[i + 1];
    if (quote) { out += ch; if (ch === '\\') { out += next ?? ''; i += 2; continue; } if (ch === quote) quote = null; i += 1; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ch; i += 1; continue; }
    if (ch === '/' && next === '/') { i += 2; while (i < src.length && src[i] !== '\n') i += 1; continue; }
    if (ch === '/' && next === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1; i += 2; continue; }
    out += ch; i += 1;
  }
  return out;
}

/** 归一化比较：对象键排序、undefined 字段忽略、-0→0、Date/Map/Set 显式转换；数字容差 1e-9。 */
export function normalizeForCompare(value) {
  if (typeof value === 'number') return Object.is(value, -0) ? 0 : value;
  if (value instanceof Date) return { __date: value.toISOString() };
  if (value instanceof Map) return { __map: [...value.entries()].map(([k, v]) => [normalizeForCompare(k), normalizeForCompare(v)]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) };
  if (value instanceof Set) return { __set: [...value].map(normalizeForCompare).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) };
  if (Array.isArray(value)) return value.map(normalizeForCompare);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = normalizeForCompare(value[key]);
    }
    return out;
  }
  if (typeof value === 'undefined') return { __undefined: true };
  return value;
}
export function valuesEqual(a, b) {
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) && Number.isNaN(b)) return true;
    return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  }
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => valuesEqual(v, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && valuesEqual(a[k], b[k]));
  }
  return false;
}

/** 仅做输出长度/空代码预检；不做可绕过的词法守卫（安全由独立进程 + 权限模型 + vm 纵深保证）。 */
function precheck(code, tests) {
  const len = Array.isArray(tests) ? tests.length : 0;
  if (!code) return { ran: false, skipped: 'no-code', passed: 0, total: len, failures: [] };
  if (String(code).length > 20000) return { ran: false, skipped: 'too-long', passed: 0, total: len, failures: [] };
  return null;
}

/** 子进程内同步执行（vm 第二道防线）；测试用 runCodeSync 也直接调用它。 */
export function runCodeSync(code, tests, { timeoutMs = 400 } = {}) {
  const blocked = precheck(code, tests);
  if (blocked) return blocked;
  const list = Array.isArray(tests) ? tests.map(String) : [];
  const harness = `
    "use strict";
    const __normalize = ${normalizeForCompare.toString()};
    const __valuesEqual = ${valuesEqual.toString()};
    this.__report = { passed: 0, failures: [] };
    this.__check = (name, actual, expected) => {
      if (__valuesEqual(__normalize(actual), __normalize(expected))) this.__report.passed += 1;
      else {
        let a, e; try { a = JSON.stringify(actual); } catch (err) { a = String(actual); }
        try { e = JSON.stringify(expected); } catch (err) { e = String(expected); }
        this.__report.failures.push(name + ": got " + a + ", want " + e);
      }
    };
  `;
  try {
    const script = new Script(`${harness}\n${code}\n;${list.join('\n')}\n;globalThis.__out = this.__report;`);
    const context = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
    script.runInContext(context, { timeout: timeoutMs, displayErrors: false, breakOnSigint: false });
    const report = context.__report ?? { passed: 0, failures: ['no-report'] };
    return { ran: true, passed: report.passed, total: list.length, failures: report.failures.slice(0, 4) };
  } catch (error) {
    return { ran: true, passed: 0, total: list.length, failures: [String(error?.message ?? error).slice(0, 160)] };
  }
}

function sanitizeResult(message, total) {
  if (!message || typeof message !== 'object') return { ran: true, passed: 0, total, failures: ['sandbox-child: malformed result'] };
  return {
    ...(message.skipped ? { skipped: String(message.skipped) } : {}),
    ...(message.timedOut ? { timedOut: true } : {}),
    ran: message.ran !== false,
    passed: Number.isFinite(message.passed) ? Math.max(0, Math.floor(message.passed)) : 0,
    total: Number.isFinite(message.total) ? Math.max(0, Math.floor(message.total)) : total,
    failures: Array.isArray(message.failures) ? message.failures.slice(0, 4).map((x) => String(x).slice(0, 160)) : [],
  };
}

/**
 * 异步执行：独立子进程 + 资源/权限限制 + 墙钟超时强杀。
 * @returns {Promise<{ ran: boolean, skipped?: string, passed: number, total: number, failures: string[], timedOut?: boolean }>}
 */
export function runCode(code, tests, { timeoutMs = 400, wallTimeoutMs } = {}) {
  const testList = Array.isArray(tests) ? tests.map(String) : [];
  const blocked = precheck(code, testList);
  if (blocked) return Promise.resolve(blocked);
  const wallLimit = Math.max(1000, Math.floor(Number(wallTimeoutMs) || (timeoutMs + 600)));
  const nodeArgs = ['--max-old-space-size=96', '--max-semi-space-size=16'];
  if (!process.versions.electron && process.allowedNodeEnvironmentFlags?.has('--permission')) {
    nodeArgs.push('--permission', `--allow-fs-read=${PLUGIN_DIR}`);
  }
  nodeArgs.push(CHILD_PATH);
  let cmd = process.execPath;
  let args = nodeArgs;
  if (process.platform === 'linux' && existsSync('/usr/bin/bwrap')) {
    // Linux：bwrap 做只读根文件系统 / 独立 PID / 无网络 / tmpfs /tmp。
    args = ['--unshare-all', '--die-with-parent', '--ro-bind', '/', '/', '--tmpfs', '/tmp', '--proc', '/proc', '--dev', '/dev', '--chdir', '/tmp', process.execPath, ...nodeArgs];
    cmd = '/usr/bin/bwrap';
  }
  const env = { ELECTRON_RUN_AS_NODE: '1', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), ...(process.env.PATH ? { PATH: process.env.PATH } : {}) };
  return new Promise((resolve) => {
    let child; let settled = false; let out = ''; let err = ''; let timer = null;
    const finish = (value) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); try { child?.kill('SIGKILL'); } catch { /* 已结束 */ } resolve(value); };
    try { child = spawn(cmd, args, { cwd: PLUGIN_DIR, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); }
    catch (error) { resolve({ ran: true, passed: 0, total: testList.length, failures: [`sandbox-process: ${String(error?.message ?? error).slice(0, 140)}`] }); return; }
    timer = setTimeout(() => finish({ ran: true, passed: 0, total: testList.length, failures: [`sandbox-process: timeout after ${wallLimit}ms`], timedOut: true }), wallLimit);
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.once('error', (error) => finish({ ran: true, passed: 0, total: testList.length, failures: [`sandbox-process: ${String(error?.message ?? error).slice(0, 140)}`] }));
    child.once('close', (codeValue) => {
      if (settled) return;
      let parsed = null;
      try { parsed = JSON.parse(out.trim().split('\n').pop() || 'null'); } catch { parsed = null; }
      if (parsed) return resolve(sanitizeResult(parsed, testList.length));
      const tail = (err || out || '').trim().replace(/\s+/g, ' ').slice(0, 140);
      resolve({ ran: true, passed: 0, total: testList.length, failures: [`sandbox-process: exit ${codeValue}${tail ? ` · ${tail}` : ''}`] });
    });
    try { child.stdin.end(JSON.stringify({ code: String(code), tests: testList, timeoutMs })); } catch { /* 子进程提前退出 */ }
  });
}
