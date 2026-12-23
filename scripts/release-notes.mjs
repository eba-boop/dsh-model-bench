#!/usr/bin/env node
/**
 * 从 CHANGELOG.md 生成发布说明：node scripts/release-notes.mjs [version]
 * 默认读取 0.2.0，输出 docs/releases/v<version>.md（含第十六~十八轮 P1/P2 摘要与验证结论）。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2] || '0.2.0';
const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
const lines = changelog.split(/\r?\n/);
const intro = [];
const sections = [];
let current = null;
for (const line of lines) {
  if (line.startsWith('## ')) {
    current = { title: line, body: [] };
    sections.push(current);
  } else if (current) current.body.push(line);
  else intro.push(line);
}
const wanted = sections.filter((s) => /第十六轮|第十七轮|第十八轮|第十九轮/.test(s.title));
const body = [
  `# dsh-model-bench v${version} 发布说明`,
  '',
  '> 自动生成：`node scripts/release-notes.mjs`，内容来自根目录 CHANGELOG.md 的第十六~十九轮（P1/P2 与第 2 章增强）。',
  '',
  ...wanted.flatMap((s) => [s.title, ...s.body]),
].join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
const out = join(ROOT, 'docs', 'releases', `v${version}.md`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, body, 'utf8');
console.log('wrote', out, `(${Buffer.byteLength(body)} bytes)`);
