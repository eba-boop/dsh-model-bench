#!/usr/bin/env node
/**
 * `npm test` 的统一 node:test 入口：按固定顺序列出 test/*.test.mjs 交给 `node --test`。
 * 其中 real-adapter-integration.test.mjs 通过真实 llm-pi-ai 适配器访问本地 mock SSE（不访问外部网络/不调用付费模型），
 * 因此 CI 的 `pnpm run verify` 即包含 P0-5 发布门禁；真实付费模型 smoke 保持手动/夜间可选。
 * 这样在 Windows（cmd / PowerShell 不做 glob 展开）与 CI 上行为一致。
 */
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = readdirSync(join(ROOT, 'test'))
  .filter((name) => name.endsWith('.test.mjs'))
  .sort()
  .map((name) => join('test', name));
if (!files.length) {
  console.error('no test/*.test.mjs files found');
  process.exit(1);
}
const result = spawnSync(process.execPath, ['--test', ...files], { cwd: ROOT, stdio: 'inherit' });
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
