#!/usr/bin/env node
/**
 * `npm run verify` 一键门禁：
 *   1) node --check 全部源码（index/client/lib/suites/scripts/test/client/src）
 *   2) client 构建产物一致性检查
 *   3) ESLint（生产源码启用 no-unused-vars）
 *   4) tsc --allowJs --checkJs --noEmit（核心 lib 模块最小类型门禁）
 *   5) node --test 全量离线测试（含 report snapshot / grader fixtures / worker sandbox / P0-5 真实 llm-pi-ai 适配器 + 本地 mock SSE）
 * 依赖仅 devDependencies（eslint、typescript、esbuild 与 P0-5 适配器测试用的 dsh-llm / dsh-llm-pi-ai），插件运行时仍零依赖。
 */
import { existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;
let failed = false;

function run(label, args, { optional = false } = {}) {
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(NODE, args, { cwd: ROOT, stdio: 'inherit' });
  if (result.error) {
    console.error(result.error.message);
    if (!optional) failed = true;
    return false;
  }
  if (result.status !== 0) {
    console.error(`FAILED: ${label} (exit ${result.status ?? result.signal})`);
    if (!optional) failed = true;
    return false;
  }
  return true;
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'fixtures') continue;
      walk(full, out);
    } else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

// 1) syntax check
const syntaxFiles = [
  'index.js', 'client.js',
  ...walk(join(ROOT, 'lib')),
  ...walk(join(ROOT, 'scripts')),
  ...walk(join(ROOT, 'test')),
  ...walk(join(ROOT, 'client', 'src')).filter((file) => !file.endsWith('05-dict.js')),
];
console.log(`\n=== syntax check (${syntaxFiles.length} files) ===`);
for (const file of syntaxFiles) {
  const result = spawnSync(NODE, ['--check', file], { cwd: ROOT, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`FAILED syntax: ${file}`);
    process.exit(1);
  }
}

// 2) client build check
run('client build check', ['scripts/build-client.mjs', '--check']);

// 3) ESLint + tsc（缺 devDependencies 时给出明确提示）
const eslintBin = join(ROOT, 'node_modules', 'eslint', 'bin', 'eslint.js');
const tscBin = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
if (!existsSync(eslintBin) || !existsSync(tscBin)) {
  console.error('\n缺少 devDependencies（eslint / typescript）。请先在插件目录运行：pnpm install（或 npm install）');
  process.exit(1);
}
run('eslint', [eslintBin, 'index.js', 'lib', 'scripts', 'test', 'client/src']);
run('typecheck (tsc --checkJs)', [tscBin, '-p', 'tsconfig.json']);

// 4) node:test（包含 legacy smoke/regressions 包装、grader fixtures、snapshot、worker sandbox、真实 llm-pi-ai 适配器 + 本地 mock SSE）
run('node --test', ['scripts/run-tests.mjs']);

console.log(failed ? '\nverify: FAILED' : '\nverify: OK');
process.exit(failed ? 1 : 0);
