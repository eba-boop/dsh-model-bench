/**
 * 沙箱子进程入口：stdin 读取 {code,tests,timeoutMs}，在 vm 中执行后向 stdout 输出 JSON。
 * 由 lib/sandbox.js 以独立 child_process 启动（Node 权限模型 / bwrap 可选 OS 隔离 + 堆上限 + 墙钟超时强杀）。
 */
import { runCodeSync } from './sandbox.js';

let raw = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) raw += chunk;
let result;
try {
  const input = JSON.parse(raw || '{}');
  result = runCodeSync(input.code, input.tests ?? [], { timeoutMs: input.timeoutMs ?? 400 });
} catch (error) {
  result = { ran: true, passed: 0, total: 0, failures: [String(error?.message ?? error).slice(0, 160)] };
}
process.stdout.write(JSON.stringify(result));
