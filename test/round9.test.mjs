/**
 * 第九轮：评审问题核对与本地优化回归（离线、零依赖、不联网）。
 * 覆盖：严格格式题不被早停放宽、种子钳制统一、json-strict 顺序判分、计划 token 估算、
 * 非预期截断统计与报告展示、BOM 检查。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { capabilityCases } from '../lib/cases.js';
import { normalizeCodeSeed } from '../lib/code-cases.js';
import { generateFormatExact, generateJsonStrict } from '../lib/case-banks.js';
import { MAX_SEED, normalizeSeed } from '../lib/util.js';
import { buildPlan, plannedTokenEstimate, resolveOptions } from '../lib/run.js';
import { summarizeRun, truncationStats } from '../lib/bench.js';
import { toMarkdown } from '../lib/report.js';

let passed = 0;
const pending = [];
const check = (name, fn) => {
  pending.push((async () => {
    try { await fn(); passed += 1; console.log('  ok  ' + name); } catch (error) { console.error('FAIL  ' + name + ': ' + error.message); process.exitCode = 1; }
  })());
};

/* ---------- 严格格式：无早停，多出第 5 行必须扣分 ---------- */
check('format-exact stays strict: a fifth trailing line still loses the length point', () => {
  const gen = generateFormatExact(0);
  const fmt = capabilityCases({ longContextChars: 4000, codeSeed: 1 }).find((c) => c.id === 'format-exact');
  // 注意：fmt 用 seed 1 生成；这里用同 seed 的规范回复做断言。
  const fmt1 = generateFormatExact(1);
  assert.equal(fmt.grade(fmt1.answer.reply).score, 1);
  const extra = fmt.grade(`${fmt1.answer.reply}\n补充解释`);
  assert.ok(extra.score < 1 && Math.abs(extra.score - 0.75) < 1e-9, 'rows.length === 5 must lose the length point');
  assert.match(extra.note, /行数=5/);
  const sameLine = fmt.grade(fmt1.answer.reply.replace('END', 'END 解释'));
  assert.ok(sameLine.score < 1, 'trailing text on the END line must also fail');
  assert.equal(capabilityCases({ longContextChars: 4000 }).find((c) => c.id === 'format-exact').grade(gen.answer.reply).score, 1);
});

/* ---------- 种子：统一 clamp，不能被 >>> 0 回绕成 1 ---------- */
check('seed normalization is shared and clamps out-of-range values instead of wrapping', () => {
  assert.equal(MAX_SEED, 0xffffffff);
  assert.equal(normalizeSeed(2 ** 32 + 1), 0xffffffff);
  assert.equal(normalizeSeed(2 ** 40), 0xffffffff);
  assert.equal(normalizeSeed(1.9), 1);
  assert.equal(normalizeSeed(0), undefined);
  assert.equal(normalizeSeed('abc'), undefined);
  assert.equal(normalizeCodeSeed(2 ** 32 + 1), 0xffffffff);
  assert.equal(resolveOptions({ codeSeed: 2 ** 32 + 1 }).codeSeed, 0xffffffff);
  const high = capabilityCases({ longContextChars: 4000, codeSeed: 2 ** 32 + 1 });
  const max = capabilityCases({ longContextChars: 4000, codeSeed: 0xffffffff });
  const one = capabilityCases({ longContextChars: 4000, codeSeed: 1 });
  const testsOf = (list) => JSON.stringify(list.find((c) => c.id === 'code-sumeven').tests);
  assert.equal(testsOf(high), testsOf(max), '2**32+1 must clamp to MAX_SEED');
  assert.notEqual(testsOf(high), testsOf(one), '2**32+1 must not wrap to seed 1');
});

/* ---------- json-strict：name 可自拟；city 必须按顺序 ---------- */
check('json-strict uses generated names and enforces city order', () => {
  const gen = generateJsonStrict(0);
  const cases0 = capabilityCases({ longContextChars: 4000 });
  const js0 = cases0.find((c) => c.id === 'json-strict');
  assert.equal(js0.prompt, gen.prompt);
  assert.ok(gen.answer.names.every((n) => js0.prompt.includes(n)));
  assert.equal(js0.grade(gen.answer.reply).score, 1);
  const rows = gen.answer.rows.map((row) => ({ ...row }));
  [rows[0].city, rows[1].city] = [rows[1].city, rows[0].city];
  const verdict = js0.grade(JSON.stringify(rows));
  assert.ok(verdict.score < 1, 'reordered cities must not receive full score');
  assert.match(verdict.note, /city 顺序或内容错误/);
});

/* ---------- 计划 token 估算：与计划同源，纯文本模型 skip 后归零 ---------- */
check('plan token estimate is derived from plan items and respects skipped vision', () => {
  const options = resolveOptions({ suites: ['perf', 'capability', 'stability'], repeats: 2, stabilityRepeats: 4, burst: 4 });
  const meta = { efforts: ['low', 'high'], modalities: ['text', 'image'] };
  const plan = buildPlan(options, meta);
  assert.equal(plan.length, 52);
  assert.equal(plan.reduce((sum, item) => sum + item.calls, 0), 59);
  assert.ok(plan.every((item) => item.estimate && Number.isFinite(item.estimate.inputTokens) && Number.isFinite(item.estimate.outputCapTokens)));
  const totals = plannedTokenEstimate(options, meta);
  const input = plan.reduce((sum, item) => sum + item.estimate.inputTokens, 0);
  const output = plan.reduce((sum, item) => sum + item.estimate.outputCapTokens, 0);
  assert.equal(totals.inputTokens, input);
  assert.equal(totals.outputCapTokens, output);
  assert.equal(totals.totalTokens, input + output);
  assert.ok(totals.inputTokens > 20000, `default plan input estimate too low: ${totals.inputTokens}`);
  assert.ok(totals.outputCapTokens > 50000, `default plan output cap too low: ${totals.outputCapTokens}`);
  const prefillL = plan.find((item) => item.label === 'prefill-L#1');
  const prefillS = plan.find((item) => item.label === 'prefill-S#1');
  assert.ok(prefillL.estimate.inputTokens > prefillS.estimate.inputTokens * 4, 'prefill-L must be visibly more expensive than S');
  const textOnly = buildPlan(options, { efforts: ['low', 'high'], modalities: ['text'] });
  const vision = textOnly.find((item) => item.label === 'vision-describe');
  assert.equal(vision.calls, 0);
  assert.deepEqual(vision.estimate, { inputTokens: 0, outputCapTokens: 0 });
  assert.ok(plannedTokenEstimate(options, { efforts: ['low', 'high'], modalities: ['text'] }).inputTokens < totals.inputTokens);
});

/* ---------- 非预期截断：排除设计内的 truncate 探针与 skipped ---------- */
check('truncationStats excludes the intentional truncate probe and skipped probes; summarizeRun aggregates it', () => {
  const probes = [
    { suite: 'stability', metric: 'truncate', label: 'truncate', finish: 'max-tokens' },
    { suite: 'capability', label: 'code-lru', finish: 'max-tokens' },
    { suite: 'capability', label: 'logic-trap', finish: 'stop' },
    { suite: 'perf', label: 'decode#1', finish: 'max-tokens' },
    { suite: 'capability', label: 'skipped-probe', finish: 'max-tokens', skipped: 'budget-empty' },
  ];
  const row = truncationStats(probes);
  assert.equal(row.checked, 3);
  assert.equal(row.truncated, 2);
  assert.equal(row.rate, 0.6667);
  assert.deepEqual(row.labels, ['code-lru', 'decode#1']);
  assert.deepEqual(truncationStats([]), { checked: 0, truncated: 0, rate: null, labels: [] });
  const target = {
    key: 'p::m', label: 'p/m', provider: 'p', model: 'm', status: 'done', effort: 'default', probes,
    perf: { decodeTps: 100, prefillTTFT: { S: 500 }, reasoning: { reported: false } },
    capability: { score: 80 }, stability: { score: 80 },
  };
  const summary = summarizeRun([target], { history: [], effort: 'default' });
  assert.equal(target.truncation.truncated, 2);
  assert.equal(summary.truncation.checked, 3);
  assert.equal(summary.truncation.truncated, 2);
  assert.equal(summary.truncation.rate, 0.6667);
  assert.equal(summary.truncation.affected.length, 1);
  assert.equal(summary.truncation.affected[0].label, 'p/m');
  const md = toMarkdown({
    id: 'r-round9', status: 'done', createdAt: '2026-12-22T10:00:00.000Z', finishedAt: '2026-12-22T10:01:00.000Z',
    options: {}, targets: [target], summary: { truncation: summary.truncation },
  });
  assert.match(md, /非预期截断（max-tokens）：2\/3（66\.7%）/);
});

/* ---------- BOM 与界面文案 ---------- */
check('stability.js has no UTF-8 BOM and locale files carry token/truncation hints', () => {
  const head = readFileSync(new URL('../lib/suites/stability.js', import.meta.url)).subarray(0, 3);
  assert.notDeepEqual([...head], [0xef, 0xbb, 0xbf]);
  for (const lang of ['zh', 'en']) {
    const ui = JSON.parse(readFileSync(new URL(`../locale/${lang}.json`, import.meta.url), 'utf8')).ui;
    assert.match(ui.budgetEstimate, /\{tokensIn\}/);
    assert.match(ui.budgetEstimate, /\{tokensOut\}/);
    assert.match(ui.truncationSummary, /\{truncated\}/);
    assert.match(ui.truncationSummary, /\{checked\}/);
    assert.match(ui.truncationSummary, /\{rate\}/);
  }
});

await Promise.all(pending);
console.log(`\n${passed} round9 checks passed${process.exitCode ? ', SOME FAILED' : ''}`);
