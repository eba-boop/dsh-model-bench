/**
 * 沙箱 worker 入口：在独立 worker 线程内用 node:vm 执行模型代码（第二道防线）。
 * 只接收纯 JSON 数据（workerData），不注入任何宿主对象；结果通过 parentPort 回传。
 * 父进程 lib/sandbox.js 负责墙钟超时、资源上限与终止 worker。
 */
import { parentPort, workerData } from 'node:worker_threads';
import { runCodeSync } from './sandbox.js';

let result;
try {
  result = runCodeSync(workerData?.code, workerData?.tests ?? [], { timeoutMs: workerData?.timeoutMs ?? 400 });
} catch (error) {
  result = {
    ran: true,
    passed: 0,
    total: Array.isArray(workerData?.tests) ? workerData.tests.length : 0,
    failures: [String(error?.message ?? error).slice(0, 160)],
  };
}
parentPort?.postMessage(result);
