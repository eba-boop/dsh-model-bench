/** 在 node:vm 的封闭上下文里执行模型写的 JS：无 require、无网络、无字符串代编译、有超时。 */
import { Script } from 'node:vm';

const FORBIDDEN = [/\brequire\s*\(/, /\bimport\s*\(/, /\bprocess\b/, /\bglobalThis\b/, /\bFunction\s*\(/, /\beval\s*\(/, /child_process/, /\bfetch\s*\(/];

export function unsafe(code) {
  return FORBIDDEN.some((pattern) => pattern.test(code));
}

/**
 * 运行 code 并执行 tests。tests 是纯函数数组，返回断言结果。
 * @returns {{ ran: boolean, skipped?: string, passed: number, total: number, failures: string[] }}
 */
export function runCode(code, tests, { timeoutMs = 400 } = {}) {
  if (!code) return { ran: false, skipped: 'no-code', passed: 0, total: tests.length, failures: [] };
  if (code.length > 20000) return { ran: false, skipped: 'too-long', passed: 0, total: tests.length, failures: [] };
  if (unsafe(code)) return { ran: false, skipped: 'rejected-by-guard', passed: 0, total: tests.length, failures: [] };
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
    const context = Object.create(null);
    script.runInNewContext(context, { timeout: timeoutMs, displayErrors: false, breakOnSigint: false });
    const report = context.__report ?? { passed: 0, failures: ['no-report'] };
    return { ran: true, passed: report.passed, total: tests.length, failures: report.failures.slice(0, 4) };
  } catch (error) {
    return { ran: true, passed, total: tests.length, failures: [String(error?.message ?? error).slice(0, 160)] };
  }
}
