/**
 * 把两个不匹配 *.test.mjs 的既有离线脚本（smoke / regressions）接入 node:test 入口：
 * 每个脚本一个子测试，子进程退出码非 0 即失败；输出透传便于定位。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TEST_DIR, '..');

for (const file of ['smoke.mjs', 'regressions.mjs']) {
  test(`legacy suite: ${file}`, () => {
    const result = spawnSync(process.execPath, ['--test', join(TEST_DIR, file)], { cwd: ROOT, encoding: 'utf8', timeout: 240000 });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    assert.equal(result.status, 0, `${file} exited with ${result.status ?? result.signal}`);
  });
}
