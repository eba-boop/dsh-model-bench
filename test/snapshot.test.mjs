/**
 * P1 报告快照回归（node:test）：固定 fixture run 的 Markdown / HTML / CSV 输出与 golden 文件逐字节一致。
 * 若有意改动报告文案/表格，需要同步重新生成 test/fixtures/snapshots/golden-run.*。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toMarkdown, toHtml } from '../lib/report.js';
import { toCsv } from '../lib/store.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const fixture = JSON.parse(readFileSync(join(HERE, 'fixtures', 'golden-run.json'), 'utf8'));
const golden = (name) => readFileSync(join(HERE, 'fixtures', 'snapshots', `golden-run.${name}`), 'utf8');

test('report snapshot: Markdown matches golden', () => {
  assert.equal(toMarkdown(fixture), golden('md'));
});

test('report snapshot: HTML matches golden', () => {
  assert.equal(toHtml(fixture), golden('html'));
});

test('report snapshot: CSV matches golden', () => {
  assert.equal(toCsv(fixture), golden('csv'));
});

test('report snapshots surface P1 fields (hard score, CI, why/parts)', () => {
  const md = toMarkdown(fixture);
  const html = toHtml(fixture);
  const csv = toCsv(fixture);
  assert.match(md, /Hard 能力/);
  assert.match(md, /能力·Mid 得分率/);
  assert.match(md, /decode 吞吐 95% CI/);
  assert.match(md, /分项：json=1/);
  assert.match(md, /口径 scoreProfile：2026-12-score-v3/);
  assert.match(html, /<th class="num">Hard 能力<\/th>/);
  assert.match(html, /95% bootstrap/);
  assert.match(csv, /,why,parts,difficulty,/);
  assert.match(csv, /"json-strict"/);
});
