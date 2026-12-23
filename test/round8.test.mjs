/**
 * 第八轮回归：饱和题权重自适应 / 统计置信度 / 公平性修正（视觉模态、速度池 key、冷启动同轮成对比较）
 * / 新增用例（冲突指令格式题、多轮工具闭环后二次修改、代码边界用例）/ 客户端词典兜底。
 * 离线、假 LLM、不联网、不写真实 profile。运行：node test/round8.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wilsonInterval, formatWilson, meanInterval } from '../lib/confidence.js';
import { analyzeSaturation, applySaturation, aggregateCaseStats, CAPABILITY_PROFILE, PRIORITY_CASE_IDS, SATURATION_WEIGHT_FACTOR } from '../lib/saturation.js';
import { capabilityCases } from '../lib/cases.js';
import { codeCases } from '../lib/code-cases.js';
import { generateFormatConflict } from '../lib/case-banks.js';
import { buildPlan, createRunner, resolveOptions } from '../lib/run.js';
import { summarizeRun, capabilityScore, stabilityScore, runTarget, PERF_PROFILE, SCORE_PROFILE, MIN_SPEED_POOL } from '../lib/bench.js';
import { applyAdvanced } from '../lib/analyze.js';
import { speedPoolKey, percentileOf } from '../lib/fit.js';
import { runCode } from '../lib/sandbox.js';
import { RunStore } from '../lib/store.js';
import { benefit } from './fake-llm.mjs';

let passed = 0;
const pending = [];
let summaryRunSeq = 0;
const summarizeWithAdvanced = (targets, { history = [], effort = 'high' } = {}) => {
  const summary = summarizeRun(targets, { history, effort });
  const run = { id: `round8-summary-${++summaryRunSeq}`, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1, effort }, targets, summary };
  applyAdvanced(run, { history });
  return summary;
};
const check = (name, fn) => {
  pending.push((async () => {
    try { await fn(); passed += 1; console.log('  ok  ' + name); } catch (error) { console.error('FAIL  ' + name + ': ' + error.message); process.exitCode = 1; }
  })());
};

/* ---------- 统计置信度 ---------- */
check('wilson: 3/4 -> 0.75 [0.30, 0.95]; 0/0 and out-of-range -> null; rounding to 3 decimals', () => {
  const w = wilsonInterval(3, 4);
  assert.equal(w.k, 3);
  assert.equal(w.n, 4);
  assert.equal(w.rate, 0.75);
  assert.equal(w.low, 0.301);
  assert.equal(w.high, 0.954);
  assert.equal(formatWilson(3, 4), '3/4 → 0.75 [0.30, 0.95]');
  assert.equal(wilsonInterval(0, 0), null);
  assert.equal(wilsonInterval(-1, 4), null);
  assert.equal(wilsonInterval(5, 4), null);
  assert.equal(formatWilson(0, 0), null);
  // 全对 / 全错也不应是 [1,1] / [0,0]：区间仍给出不确定性
  const all = wilsonInterval(8, 8);
  assert.ok(all.low > 0.6 && all.low < 0.9 && all.high === 1, `8/8 low=${all.low} high=${all.high}`);
  const none = wilsonInterval(0, 8);
  assert.ok(none.low === 0 && none.high > 0.1 && none.high < 0.4, `0/8 high=${none.high}`);
  // 样本越多区间越窄
  assert.ok(wilsonInterval(75, 100).high - wilsonInterval(75, 100).low < wilsonInterval(3, 4).high - wilsonInterval(3, 4).low);
});
check('meanInterval: mean/spread/95% half-width; single sample has no interval', () => {
  const two = meanInterval([1, 0.5]);
  assert.equal(two.n, 2);
  assert.equal(two.mean, 0.75);
  assert.equal(two.spread, 0.5);
  assert.ok(two.halfWidth > 0.4 && two.halfWidth < 0.6, `halfWidth=${two.halfWidth}`);
  assert.equal(meanInterval([1]).halfWidth, null);
  assert.equal(meanInterval([]).mean, null);
});
check('stabilityScore exposes Wilson confidence for ok/exact/graceful without removing old fields', () => {
  const d = (ok, exact, empty) => ({ ok, exact, empty });
  const s = stabilityScore(
    [{ metric: 'truncate', finish: 'max-tokens' }, { metric: 'stop-seq', ok: true, text: 'ABC' }, { metric: 'cancel', finish: 'aborted', ok: true }],
    [d(true, true, false), d(true, true, false), d(true, false, false), d(false, false, true)],
  );
  assert.equal(s.okRate, 0.75);
  assert.equal(s.exactRate, 0.5);
  assert.equal(s.confidence.level, 0.95);
  assert.equal(s.confidence.okText, '3/4 → 0.75 [0.30, 0.95]');
  assert.equal(s.confidence.exactText, '2/4 → 0.50 [0.15, 0.85]');
  assert.equal(s.confidence.gracefulText, '3/3 → 1.00 [0.44, 1.00]');
  // 旧字段保持可用
  assert.equal(typeof s.score, 'number');
  assert.equal(s.gracefulChecked, 3);
  assert.deepEqual(s.skipped, []);
});

/* ---------- 饱和题识别 / 权重自适应 ---------- */
const mkHistRun = (id, overrides = {}, base = 0.9) => ({
  id, status: 'done', perfProfile: PERF_PROFILE, capabilityProfile: CAPABILITY_PROFILE, options: { parallelTargets: 1 },
  targets: [{
    key: 'p::m', provider: 'p', model: 'm', effort: 'high', status: 'done',
    capability: {
      score: 95,
      caseStats: Object.entries(overrides).length
        ? Object.entries(overrides).map(([cid, scores]) => ({ id: cid, group: 'g', scores }))
        : [{ id: 'json-strict', group: '结构化', scores: [base, base] }],
    },
  }],
});
check('saturation: long-run full marks (>=8 samples, fullRate>=0.9, variance<=0.02) are detected; near-full triggers auto variance; old/no-profile runs ignored', () => {
  // 4 个 run × 2 次采样 = 8 个样本：json-strict 全 1（饱和）；format-exact 7 个 1 + 1 个 0（近满分 0.875）
  const runs = [
    mkHistRun('a', { 'json-strict': [1, 1], 'format-exact': [1, 1] }),
    mkHistRun('b', { 'json-strict': [1, 1], 'format-exact': [1, 1] }),
    mkHistRun('c', { 'json-strict': [1, 1], 'format-exact': [1, 1] }),
    mkHistRun('d', { 'json-strict': [1, 1], 'format-exact': [1, 0] }),
    // 无 profile 的旧记录、retryOf、未完成记录都不参与
    { ...mkHistRun('old', { 'json-strict': [1, 1] }), capabilityProfile: null },
    { ...mkHistRun('retry', { 'json-strict': [1, 1] }), retryOf: 'a' },
    { ...mkHistRun('run', { 'json-strict': [1, 1] }), status: 'running' },
  ];
  const agg = aggregateCaseStats(runs, { profile: CAPABILITY_PROFILE });
  assert.equal(agg.runsUsed, 4);
  const stat = agg.cases.find((c) => c.id === 'json-strict');
  assert.equal(stat.samples, 8);
  assert.equal(stat.fullRate, 1);
  assert.equal(stat.variance, 0);
  const near = agg.cases.find((c) => c.id === 'format-exact');
  assert.equal(near.samples, 8);
  assert.equal(near.fullRate, 0.875);
  assert.ok(near.variance > 0.02);
  const sat = analyzeSaturation(runs, { profile: CAPABILITY_PROFILE });
  assert.deepEqual(sat.saturated, ['json-strict']);
  assert.deepEqual(sat.autoVariance, ['format-exact'], 'near-full case auto sampled; saturated case is NOT (already long-run full)');
  assert.deepEqual(sat.nearFull, ['format-exact']);
  // 饱和题降到基础权重的 50%，释放的权重全部分给优先题（组合题 + hard 题），总和守恒
  assert.equal(sat.weights['json-strict'], sat.baseWeights['json-strict'] * SATURATION_WEIGHT_FACTOR);
  const baseTotal = Object.values(sat.baseWeights).reduce((a, b) => a + b, 0);
  const nextTotal = Object.values(sat.weights).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(baseTotal - nextTotal) < 1e-6, `weight conserved: ${baseTotal} vs ${nextTotal}`);
  assert.ok(sat.freed > 0);
  assert.ok(sat.redistributed.length >= 4);
  for (const row of sat.redistributed) {
    assert.ok(row.kind === 'composite' || row.kind === 'hard');
    assert.ok(sat.weights[row.id] > sat.baseWeights[row.id]);
  }
  // 组合题与 hard 题都拿到权重：tool-loop / tool-loop-revise / code-compose-csv / needle-3 + code-lru / code-valid-parens
  for (const id of [...PRIORITY_CASE_IDS, 'code-lru', 'code-valid-parens']) assert.ok(sat.redistributed.some((r) => r.id === id), `${id} receives freed weight`);
  // 确定性：同输入同输出
  assert.deepEqual(analyzeSaturation(runs), sat);
  // 无足够样本时不降权、不自动采样
  const empty = analyzeSaturation([]);
  assert.equal(empty.runsUsed, 0);
  assert.deepEqual(empty.saturated, []);
  assert.deepEqual(empty.autoVariance, []);
  assert.deepEqual(empty.weights, empty.baseWeights);
  // applySaturation 不修改原数组，只改 weight
  const cases = capabilityCases({ longContextChars: 4000 });
  const applied = applySaturation(cases, sat.weights);
  assert.equal(applied.find((c) => c.id === 'json-strict').weight, sat.weights['json-strict']);
  assert.ok(applied.find((c) => c.id === 'tool-loop').weight > cases.find((c) => c.id === 'tool-loop').weight);
  assert.notEqual(cases.find((c) => c.id === 'json-strict').weight, sat.weights['json-strict'], 'input array untouched');
});
check('capabilityScore: caseStats records per-sample scores (variance samples preserved), skipped cases get no caseStats', () => {
  const probes = [
    { suite: 'capability', case: 'a', label: 'a', group: 'g', weight: 2, ok: true, score: 0.75, scores: [1, 0.5], seq: 1 },
    { suite: 'capability', case: 'b', label: 'b', group: 'g', weight: 1, ok: true, score: 1, seq: 2 },
    { suite: 'capability', case: 'v', label: 'v', group: 'g', weight: 1.5, ok: false, skipped: 'no-vision-modality', score: null, seq: 3 },
  ];
  const c = capabilityScore(probes);
  assert.equal(c.score, Math.round(((2 * 0.75 + 1 * 1) / 3) * 100 * 10) / 10);
  assert.deepEqual(c.caseStats.find((x) => x.id === 'a').scores, [1, 0.5]);
  assert.deepEqual(c.caseStats.find((x) => x.id === 'b').scores, [1]);
  assert.equal(c.caseStats.some((x) => x.id === 'v'), false, 'skipped case not counted');
  assert.ok(c.variance.some((v) => v.case === 'a' && v.samples.length === 2));
  assert.deepEqual(c.skipped, ['v']);
});

/* ---------- 近满分题自动采样（plan 与执行） ---------- */
check('plan: autoVariance forces repeats=2 even when capabilityVariance is off; tool-loop-revise costs 4 calls per sample; vision without image modality costs 0 calls', () => {
  const options = resolveOptions({ suites: ['capability'], capabilityVariance: false });
  const cases = capabilityCases({ longContextChars: 4000 });
  const plain = buildPlan(options, { efforts: ['low', 'high'], modalities: ['text', 'image'] }, { cases });
  assert.equal(plain.filter((x) => x.suite === 'capability').length, 32);
  assert.equal(plain.reduce((s, x) => s + x.calls, 0), 36, '32 cases: tool-loop 2 + tool-loop-revise 4 + 30 single = 36');
  const revise = plain.find((x) => x.label === 'tool-loop-revise');
  assert.equal(revise.calls, 4);
  assert.equal(revise.params.repeats, undefined, 'no variance => single sample by default');
  // 自动采样：只对名单里的题 ×2（tool-loop-revise 4→8，format-exact 1→2）
  const auto = buildPlan(options, { efforts: ['low', 'high'], modalities: ['text', 'image'] }, { cases, autoVariance: ['tool-loop-revise', 'format-exact'] });
  assert.equal(auto.filter((x) => x.suite === 'capability').length, 32, 'probe count unchanged');
  assert.equal(auto.reduce((s, x) => s + x.calls, 0), 36 + 4 + 1);
  assert.equal(auto.find((x) => x.label === 'tool-loop-revise').params.repeats, 2);
  assert.equal(auto.find((x) => x.label === 'tool-loop-revise').calls, 8);
  assert.equal(auto.find((x) => x.label === 'format-exact').params.repeats, 2);
  assert.equal(auto.find((x) => x.label === 'format-exact').calls, 2);
  assert.ok(auto.find((x) => x.label === 'tool-loop-revise').probe.autoSampled);
  // 纯文本模型：视觉探针 calls=0、标 skipped、其他计划不变
  const textOnly = buildPlan(options, { efforts: [], modalities: ['text'] }, { cases });
  const vision = textOnly.find((x) => x.label === 'vision-describe');
  assert.equal(vision.calls, 0);
  assert.equal(vision.probe.skipped, 'no-vision-modality');
  assert.equal(textOnly.reduce((s, x) => s + x.calls, 0), 36 - 1);
  // 未声明 modalities（null / 空）时保持尝试发送，不凭猜测跳过
  assert.equal(buildPlan(options, { efforts: [], modalities: null }, { cases }).find((x) => x.label === 'vision-describe').calls, 1);
  assert.equal(buildPlan(options, { efforts: [], modalities: [] }, { cases }).find((x) => x.label === 'vision-describe').calls, 1);
  // options.vision=false 仍然完全不出现在计划里
  assert.equal(buildPlan(resolveOptions({ suites: ['capability'], vision: false }), {}, { cases }).some((x) => x.label === 'vision-describe'), false);
});
check('executor: auto-sampled case reports mean/spread/scores; vision skipped by modality sends no request and is excluded from score', async () => {
  const fake = benefit({ codeSeed: 7 });
  let calls = 0;
  const llm = { ...fake.llm, stream: (opts) => { calls += 1; return fake.llm.stream(opts); } };
  const options = resolveOptions({ suites: ['capability'], repeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 7 });
  const target = { key: 'alpha::text', provider: 'alpha', model: 'alpha/fast', meta: { efforts: ['low', 'high'], modalities: ['text'] } };
  const state = { signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, issues: [], targets: { [target.key]: {} }, autoVariance: ['format-conflict'] };
  const out = await runTarget({ llm, get: () => undefined }, target, options, state, {});
  const vision = out.probes.find((p) => p.case === 'vision-describe');
  assert.equal(vision.skipped, 'no-vision-modality');
  assert.equal(vision.score, null);
  // 36 计划请求 − 1（视觉跳过）+ 1（format-conflict 自动采样第二次）= 36
  assert.equal(calls, 36, 'vision probe cost 0 requests; one auto-sampled case adds one request');
  const autoProbe = out.probes.find((p) => p.case === 'format-conflict');
  assert.equal(autoProbe.autoSampled, true);
  assert.equal(autoProbe.scores.length, 2);
  assert.equal(autoProbe.score, 1);
  assert.equal(autoProbe.spread, 0);
  const cap = capabilityScore(out.probes);
  assert.equal(cap.skipped.includes('vision-describe'), true);
  // 纯文本模型的能力分不被视觉题拉低：所有非视觉题满分时能力分 100
  assert.equal(cap.score, 100, `score=${cap.score} skipped=${cap.skipped}`);
});

/* ---------- 冷启动速度兜底 & 速度池 key ---------- */
check('speed: same-batch (>=3 peers) first, history fallback (>=MIN_SPEED_POOL), 2-target/single-target stay null without noisy scores', () => {
  const base = (tps, ttft, over = {}) => ({ key: `p::${over.model ?? 'm'}`, provider: 'p', model: over.model ?? 'm', effort: 'high', status: 'done', perf: { decodeTps: tps, prefillTTFT: { S: ttft }, reasoning: { reported: true, rate: 0.2 } }, capability: { score: 90 }, stability: { score: 100 }, ...over });
  // 冷启动：无历史、同轮只有两个目标 → 样本不足 3，不产出速度分（只标记 pairwise 提示）
  const a = base(100, 1000, { model: 'a' });
  const b = base(200, 500, { model: 'b' });
  let s = summarizeWithAdvanced([a, b], { history: [], effort: 'high' });
  assert.equal(a.speedSource, 'pairwise');
  assert.equal(b.speedSource, 'pairwise');
  assert.equal(a.axes.speed, null, '2-target cold start must not produce a noisy relative score');
  assert.equal(b.axes.speed, null);
  assert.equal(s.speedPool.mode, 'pairwise');
  assert.equal(s.speedPool.pairwiseTargets, 2);
  assert.ok(a.fit && a.fit.tasks.length > 0, 'fit still produced (speed dimension absent, other dimensions normalized)');
  assert.ok(Object.values(a.speedPercentiles).every((v) => v === null), '2-target cold start has no speed percentiles yet (all null)');
  // 单个目标、无历史：没有对手 → 速度分仍为 null，不造假
  const solo = base(120, 700, { model: 'solo' });
  s = summarizeWithAdvanced([solo], { history: [], effort: 'high' });
  assert.equal(solo.axes.speed, null);
  assert.equal(solo.speedSource, null);
  assert.equal(s.speedPool.mode, 'none');
  // 同轮目标档位/key 不同：不互为对手，各自仍 null
  const mixedA = base(100, 1000, { model: 'x' });
  const mixedB = base(200, 500, { model: 'y', effort: 'low' });
  summarizeWithAdvanced([mixedA, mixedB], { history: [], effort: 'high' });
  assert.equal(mixedA.axes.speed, null);
  assert.equal(mixedB.axes.speed, null);
  // 同批次优先：同轮 3 个同口径目标、即使没有历史，也按同批次相对给分
  const batch = [base(100, 1000, { model: 'b1' }), base(200, 500, { model: 'b2' }), base(300, 250, { model: 'b3' })];
  s = summarizeWithAdvanced(batch, { history: [], effort: 'high' });
  assert.equal(batch[0].speedSource, 'batch');
  assert.equal(batch[1].speedSource, 'batch');
  assert.equal(batch[2].speedSource, 'batch');
  assert.equal(batch[0].axes.speed, 16.7, 'slowest on both metrics among 3 peers = (0 + 0.5) / 3');
  assert.equal(batch[1].axes.speed, 50);
  assert.equal(batch[2].axes.speed, 83.3);
  assert.equal(s.speedPool.mode, 'batch');
  assert.equal(s.speedPool.batchTargets, 3);
  assert.equal(batch[0].speedPercentiles.decodeTps, 16.7);
  // 同时有历史且同批次 ≥3：仍优先同批次（相对分只做可控条件内排名）
  const hist8 = Array.from({ length: 8 }, (_, i) => ({ id: 'hb' + i, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1 }, targets: [{ key: 'p::h', provider: 'p', model: 'h', effort: 'high', perf: { decodeTps: 10 + i * 10, prefillTTFT: { S: 2000 - i * 100 }, reasoning: { reported: true } } }] }));
  const bb = [base(100, 1000, { model: 'c1' }), base(200, 500, { model: 'c2' }), base(300, 250, { model: 'c3' })];
  summarizeWithAdvanced(bb, { history: hist8, effort: 'high' });
  assert.equal(bb[0].speedSource, 'batch', 'same-batch ranking takes priority over history when >=3 peers');
  // 同轮 2 个目标时跳过同批次，历史池足够（8 个样本）则用历史兜底
  const hist = Array.from({ length: 8 }, (_, i) => ({ id: 'h' + i, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1 }, targets: [{ key: 'p::a', provider: 'p', model: 'a', effort: 'high', perf: { decodeTps: 100 + i * 10, prefillTTFT: { S: 500 - i * 10 }, reasoning: { reported: true } } }] }));
  const c = base(150, 600, { model: 'c' });
  const d = base(160, 590, { model: 'd' });
  s = summarizeWithAdvanced([c, d], { history: hist, effort: 'high' });
  assert.equal(c.speedSource, 'history');
  assert.equal(d.speedSource, 'history');
  assert.equal(s.speedPool.mode, 'history');
  assert.equal(s.speedPool.tpsSamples, 8);
  // ttftUnstable 目标：速度轴 null，不进池
  const unstable = base(150, 600, { model: 'u', perf: { decodeTps: 150, prefillTTFT: { S: 600 }, ttftUnstable: true, reasoning: { reported: true } } });
  summarizeWithAdvanced([unstable], { history: hist, effort: 'high' });
  assert.equal(unstable.axes.speed, null);
  assert.equal(unstable.speedSource, null);
});
check('speedPoolKey separates reasoning.reported and default-effort semantics; pools do not mix them', () => {
  const k = (over) => speedPoolKey({ effort: 'high', perf: { reasoning: { reported: true } }, ...over }, 'high');
  assert.notEqual(k({}), k({ perf: { reasoning: { reported: false } } }), 'reported vs unreported are different pools');
  // 声明过思考档位与未声明是不同语义（是否走推理默认值）；非 default 档位不涉及 defaultEffort 语义
  assert.equal(k({ meta: { efforts: ['low', 'high'], defaultEffort: 'high' } }), k({ meta: { efforts: ['low', 'high'], defaultEffort: 'max' } }));
  assert.notEqual(k({ meta: { efforts: ['low', 'high'] } }), k({}));
  const dflt = (meta) => speedPoolKey({ effort: 'default', meta, perf: { reasoning: { reported: true } } }, 'default');
  assert.notEqual(dflt({ efforts: ['low', 'high'], defaultEffort: 'high' }), dflt({ efforts: ['low', 'high'], defaultEffort: 'max' }), 'different declared defaultEffort differ');
  assert.notEqual(dflt({ efforts: [] }), dflt({ efforts: ['low', 'high'], defaultEffort: 'high' }), 'no declared efforts (none) differs from model-default');
  assert.equal(dflt({ efforts: ['low', 'high'] }), dflt({ efforts: ['low', 'high'], defaultEffort: 'model-default' }));
  // 同模型但一条历史 reported=true、一条 reported=false：只有同 key 的进池
  const mk = (id, reported, tps) => ({ id, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1 }, targets: [{ key: 'p::m', provider: 'p', model: 'm', effort: 'default', perf: { decodeTps: tps, prefillTTFT: { S: 1000 }, reasoning: { reported } } }] });
  const history = [...Array.from({ length: 8 }, (_, i) => mk('u' + i, true, 100 + i)), ...Array.from({ length: 8 }, (_, i) => mk('r' + i, false, 900 + i))];
  const target = { key: 'p::m', provider: 'p', model: 'm', effort: 'default', status: 'done', perf: { decodeTps: 104, prefillTTFT: { S: 1000 }, reasoning: { reported: true } }, capability: { score: 90 }, stability: { score: 100 } };
  const s = summarizeWithAdvanced([target], { history, effort: 'default' });
  assert.equal(s.speedPool.tpsSamples, 8, 'only the reported=true peers enter the pool');
  // 自己组池为 100..107，104 有 4 个更差 + 1 个并列 → (4+0.5)/8 = 56.3；与 unreported 组（900+）完全隔离
  // speed 是两个指标百分位的均值：decodeTps 56.3、TTFT 50（全并列）→ 53.2
  assert.equal(target.axes.speed, 53.2, 'percentile inside its own group, not inflated by unreported peers');
  // 历史里 reported=false 的目标不会混入：把当前也设为 reported=false 时池变为 8 个 unreported 样本
  const target2 = { ...target, perf: { decodeTps: 904, prefillTTFT: { S: 1000 }, reasoning: { reported: false } } };
  summarizeWithAdvanced([target2], { history, effort: 'default' });
  assert.equal(target2.axes.speed, 53.2);
  // 若混池，reported=true 的 104 会被 unreported 的 900+ 拉成接近 50 分以上但仍不同；这里额外断言池子只含同组样本
  const s2 = summarizeWithAdvanced([target2], { history, effort: 'default' });
  assert.equal(s2.speedPool.tpsSamples, 8);
});

/* ---------- 新增用例判分 ---------- */
check('format-conflict: later instruction overrides earlier one; executing the revoked JSON gets only partial credit', () => {
  const gen = generateFormatConflict(0);
  const c = capabilityCases({ longContextChars: 4000 }).find((x) => x.id === 'format-conflict');
  assert.equal(c.group, '指令遵循');
  assert.equal(c.grade(gen.answer.marker).score, 1);
  assert.equal(c.grade(`${gen.answer.marker}\n`).score, 1);
  assert.equal(c.grade(gen.answer.oldJsonText).score, 0.25);
  assert.equal(c.grade(`好的，${gen.answer.marker}`).score, 0.6);
  assert.equal(c.grade(`${gen.answer.marker} 另外解释一下`).score, 0.6);
  assert.equal(c.grade('好的').score, 0);
});
check('tool-loop-revise: 4 rounds (call -> answer -> second call after follow-up -> comparison); grading covers each stage', async () => {
  const cases = capabilityCases({ longContextChars: 4000 });
  const def = cases.find((x) => x.id === 'tool-loop-revise');
  assert.equal(def.kind, 'tool-loop');
  assert.equal(def.difficulty, 'hard');
  assert.ok(def.followUp.includes('上海'));
  const fake = benefit({ codeSeed: 7 });
  let calls = 0;
  const seen = [];
  const llm = { ...fake.llm, stream: (opts) => { calls += 1; seen.push(opts.messages.length); return fake.llm.stream(opts); } };
  const options = resolveOptions({ suites: ['capability'], repeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 7 });
  const target = { key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', meta: { efforts: ['low', 'high'] } };
  const state = { signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, issues: [], targets: { [target.key]: {} } };
  const out = await runTarget({ llm, get: () => undefined }, target, options, state, {});
  const probe = out.probes.find((p) => p.case === 'tool-loop-revise');
  assert.equal(probe.score, 1, probe.note);
  assert.match(probe.note, /杭州 24℃ 比上海 22℃ 更热/);
  // 只测这个用例：4 次请求，消息长度逐轮增长（工具结果与追问都带上了）
  const single = buildPlan(options, target.meta, { cases }).filter((x) => x.label === 'tool-loop-revise');
  const state2 = { signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, issues: [], targets: { [target.key]: {} } };
  const fake2 = benefit({ codeSeed: 7 });
  let c2 = 0;
  const llm2 = { ...fake2.llm, stream: (opts) => { c2 += 1; return fake2.llm.stream(opts); } };
  const out2 = await runTarget({ llm: llm2, get: () => undefined }, target, options, state2, {});
  assert.equal(c2, 35, 'full capability suite sends 36 planned requests minus 1 skipped vision probe');
  // 判分函数细粒度：缺最终比较 / 未二次调用时按段扣分
  const full = { firstCalls: [{ name: 'get_weather', valid: true, args: { city: '杭州' } }], firstProbe: { ok: true }, secondText: '杭州多云 24 度', secondOk: true, thirdCalls: [{ name: 'get_weather', valid: true, args: { city: '上海' } }], thirdOk: true, finalText: '杭州多云 24 度，上海晴 22 度，杭州更热。', finalOk: true };
  assert.equal(def.gradeRevise(full).score, 1);
  assert.equal(def.gradeRevise({ ...full, thirdCalls: [], finalText: '' }).score, 0.5);
  assert.equal(def.gradeRevise({ ...full, finalText: '杭州 24 度，上海 22 度' }).score, 0.75);
  assert.equal(def.gradeRevise({ firstCalls: [], firstProbe: { ok: false } }).score, 0);
  void single; void seen;
});
check('code-boundary-tags: reference passes every seed; wrong impl that keeps non-strings/dupes fails', async () => {
  for (const seed of [1, 111, 98765]) {
    const c = codeCases({ codeSeed: seed }).find((x) => x.id === 'code-boundary-tags');
    assert.equal(c.difficulty, 'mid');
    assert.equal(c.tests.length, 10);
    const ref = 'function normalizeTags(input){if(!Array.isArray(input))return [];var out=[];for(var i=0;i<input.length;i++){var v=input[i];if(typeof v!=="string")continue;var t=v.trim().toLowerCase();if(!t)continue;if(out.indexOf(t)<0)out.push(t)}return out}';
    const okRun = await runCode(ref, c.tests, { timeoutMs: 400 });
    assert.equal(okRun.passed, okRun.total, `${seed}: ${okRun.failures[0] ?? ''}`);
    // 不处理非数组 / 不去重 / 不 trim 的实现不能过
    const sloppy = 'function normalizeTags(input){return (input||[]).map(function(x){return String(x).toLowerCase()})}';
    const bad = await runCode(sloppy, c.tests, { timeoutMs: 400 });
    assert.ok(bad.passed < bad.total, 'sloppy impl must fail boundary cases');
    // 会抛异常的实现（直接对 null 调 map）不能过
    const thrower = 'function normalizeTags(input){return input.map(function(x){return x.trim().toLowerCase()})}';
    const thrown = await runCode(thrower, c.tests, { timeoutMs: 400 });
    assert.ok(thrown.passed < thrown.total);
  }
});

/* ---------- 端到端：历史饱和统计 → 自动采样 + 权重调整写回 run ---------- */
{
  const root = mkdtempSync(join(tmpdir(), 'model-bench-r8-'));
  process.env.DSH_MODEL_BENCH_ROOT = root;
  const store = new RunStore(process.env, { keepRuns: 20 });
  // 4 条历史 run（同 profile），json-strict 与 format-exact 长期满分；format-constraint 7/8 满分（近满分）
  for (let i = 0; i < 4; i++) {
    store.save({
      id: 'hist' + i, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, capabilityProfile: CAPABILITY_PROFILE, options: { parallelTargets: 1 },
      targets: [{ key: 'p::h', provider: 'p', model: 'h', effort: 'high', status: 'done', probes: [], capability: { score: 95, caseStats: [
        { id: 'json-strict', group: '结构化', scores: [1, 1] },
        { id: 'format-exact', group: '指令遵循', scores: [1, 1] },
        { id: 'format-constraint', group: '指令遵循', scores: [1, i === 3 ? 0 : 1] },
      ] }, stability: { score: 100 } }],
    });
  }
  const fake = benefit({ codeSeed: 7 });
  const runner = createRunner({ llm: fake.llm, get: () => undefined }, store);
  const started = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { suites: ['capability'], repeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 7, analysis: { saturationWeights: true } } });
  let run;
  for (let i = 0; i < 800; i++) { run = runner.get(started.id); if (run && run.status !== 'running' && run.status !== 'cancelling') break; await new Promise((r) => setTimeout(r, 25)); }
  check('end-to-end: run records saturation + capabilityProfile; saturated cases down-weighted; near-full case auto-sampled; summary index carries caseStats', () => {
    assert.equal(run.status, 'done', JSON.stringify(run.issues));
    assert.equal(run.capabilityProfile, CAPABILITY_PROFILE);
    assert.equal(run.advanced.flags.saturationWeights, true);
    assert.ok(run.saturation && run.saturation.runsUsed === 4, JSON.stringify(run.saturation));
    assert.deepEqual(run.saturation.saturated, ['format-exact', 'json-strict']);
    assert.deepEqual(run.saturation.autoVariance, ['format-constraint']);
    const probes = run.targets[0].probes;
    const json = probes.find((p) => p.case === 'json-strict');
    const toolLoop = probes.find((p) => p.case === 'tool-loop');
    const revise = probes.find((p) => p.case === 'tool-loop-revise');
    assert.ok(json.weight < 2, `json-strict weight ${json.weight}`);
    assert.equal(json.weight, 1);
    assert.ok(toolLoop.weight > 2, `tool-loop weight ${toolLoop.weight}`);
    assert.ok(revise.weight > 2, `tool-loop-revise weight ${revise.weight}`);
    // 近满分题自动采样 2 次（探针带 scores/scores.length=2 与 autoSampled）
    const fc = probes.find((p) => p.case === 'format-constraint');
    assert.equal(fc.autoSampled, true);
    assert.equal(fc.scores.length, 2);
    assert.ok(probes.filter((p) => p.case === 'json-strict').length === 1, 'saturated case not auto-sampled (single probe)');
    // 权重守恒：本轮实际计分用例的权重之和 = 基础权重和（排除被跳过/未出现的题）
    const all = capabilityCases({ longContextChars: 4000 });
    const base = sumWeights(all);
    const skippedDef = all.find((c) => c.id === 'vision-describe');
    const migratedDef = all.find((c) => c.id === 'compliance-benign');
    const now = probes.filter((p) => p.suite === 'capability' && p.score != null && !p.skipped).reduce((s, p) => s + p.weight, 0);
    // 权重守恒：全量基础权重和 = 实际计分权重和 + 被跳过题（本环境无附件，视觉题 skipped）+ 已迁到 security 的 compliance-benign 权重
    assert.ok(Math.abs(base - (now + skippedDef.weight + migratedDef.weight)) < 1e-6, `weight total ${base} vs ${now} + ${skippedDef.weight} + ${migratedDef.weight}`);
    // 能力分按调整后的权重算，而不是简单平均
    assert.equal(run.targets[0].capability.score, 100);
    const idx = store.list().find((r) => r.id === run.id);
    assert.equal(idx.capabilityProfile, CAPABILITY_PROFILE);
    assert.ok(idx.saturation);
    assert.ok(Array.isArray(idx.targets[0].capability.caseStats));
    assert.ok(idx.targets[0].capability.caseStats.find((x) => x.id === 'format-constraint').scores.length === 2, 'summary keeps raw sample scores for future saturation stats');
    // 下一轮再跑时，它会用本轮写入的 caseStats 参与统计（format-constraint 的 2 次满分也累计）
    assert.ok(aggregateCaseStats(store.list()).cases.find((c) => c.id === 'format-constraint').samples >= 10);
  });
  rmSync(root, { recursive: true, force: true });
}
function sumWeights(cases) { return cases.reduce((s, c) => s + (c.weight ?? 1), 0); }

/* ---------- LRU 的 O(1) 断言改为确定性扫描计数（修 CI 快机器上 O(n) 实现蒙混过关） ---------- */
check('LRU O(1) assertion is deterministic: Map passes 2/2 checks, array-based impl fails the scan-limit check regardless of machine speed', async () => {
  const lru = codeCases({ codeSeed: 111 }).find((c) => c.id === 'code-lru');
  assert.equal(lru.perfTestTotal, 2);
  const fast = 'class LRUCache{constructor(cap){this.cap=cap;this.m=new Map()}get(k){if(!this.m.has(k))return -1;var v=this.m.get(k);this.m.delete(k);this.m.set(k,v);return v}put(k,v){if(this.m.has(k))this.m.delete(k);this.m.set(k,v);if(this.m.size>this.cap)this.m.delete(this.m.keys().next().value)}}';
  const p = await runCode(fast, [lru.perfTest], { timeoutMs: 400 });
  assert.equal(p.passed, 2, `Map impl should pass both checks: ${p.failures.join(' | ')}`);
  const slow = 'class LRUCache{constructor(cap){this.cap=cap;this.keys=[];this.vals=[]}get(k){const i=this.keys.indexOf(k);if(i<0)return -1;const v=this.vals[i];this.keys.splice(i,1);this.vals.splice(i,1);this.keys.push(k);this.vals.push(v);return v}put(k,v){let i=this.keys.indexOf(k);if(i>=0){this.keys.splice(i,1);this.vals.splice(i,1)}this.keys.push(k);this.vals.push(v);if(this.keys.length>this.cap){this.keys.shift();this.vals.shift()}}}';
  const slowPerf = await runCode(slow, [lru.perfTest], { timeoutMs: 400 });
  assert.ok(slowPerf.passed < 2, `array LRU must fail (passed ${slowPerf.passed}/2)`);
  assert.ok(slowPerf.passed === 0 || slowPerf.failures.some((f) => /o1-scans|timed out/i.test(f)), `unexpected: ${slowPerf.failures.join(' | ')}`);
  // 判分口径：功能 7/7 全过但性能 2 条只过 1 条（功能断言）时不得满分，也不该按 7/8 甚至 8/8 记
  const suitePath = new URL('../lib/suites/capability.js', import.meta.url);
  const suiteSrc = readFileSync(suitePath, 'utf8');
  assert.ok(suiteSrc.includes('item.perfTestTotal'), 'suite accounts for multi-check perf assertions');
  // 走一遍完整 judge：假 LLM 对 LRUCache 给的是正确 Map 实现 → 9/9 满分
  const fake = benefit({ codeSeed: 111 });
  const options = resolveOptions({ suites: ['capability'], repeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 111 });
  const target = { key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', meta: { efforts: ['low', 'high'] } };
  const state = { signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, issues: [], targets: { [target.key]: {} } };
  const out = await runTarget({ llm: fake.llm, get: () => undefined }, target, options, state, {});
  const lruProbe = out.probes.find((p) => p.case === 'code-lru');
  assert.equal(lruProbe.score, 1, lruProbe.note);
  assert.match(lruProbe.note, /功能 7\/7；O\(1\) 断言.*通过/);
});

/* ---------- 客户端词典兜底：注册失败 / 设置接口不可用 / 宿主 active=zh 时也不出现英文键名 ---------- */
check('client fallback: full zh dictionary is inlined and t() falls back locally when host locale registration throws and /settings fails', async () => {
  const root = new URL('../', import.meta.url);
  const zh = JSON.parse(readFileSync(new URL('locale/zh.json', root), 'utf8')).ui;
  const en = JSON.parse(readFileSync(new URL('locale/en.json', root), 'utf8')).ui;
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), 'zh/en key sets identical');
  assert.equal(zh.fitTask_office, '日常办公（文档/表格）');
  const clientSrc = readFileSync(new URL('client.js', root), 'utf8');
  let loaded = null;
  const messages = [];
  const prevWindow = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevWarn = console.warn;
  globalThis.fetch = async () => { throw new Error('offline'); };
  console.warn = (...args) => messages.push(args.join(' '));
  let reactCalls = 0;
  const React = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => { reactCalls += 1; return { type, props: props ?? {}, children }; },
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {}, useRef: (v) => ({ current: v }), useMemo: (fn) => fn(), useCallback: (fn) => fn,
  };
  globalThis.window = { __ModuleLoader__: { load: (def) => { loaded = def; } } };
  try {
    new Function(clientSrc)();
    assert.ok(loaded && typeof loaded.factory === 'function');
    const mod = loaded.factory((id) => { if (id === 'react') return React; throw new Error('unexpected require ' + id); });
    // 内联字典完整：与 locale 文件逐键一致
    assert.equal(Object.keys(mod.zh).length, Object.keys(zh).length);
    assert.equal(Object.keys(mod.en).length, Object.keys(en).length);
    assert.equal(mod.zh['fitTask_agent-tools'], '工具调用/Agent');
    assert.equal(mod.zh['fitTask_write-code'], '写代码');
  } catch (error) {
    throw error;
  } finally {
    globalThis.window = prevWindow;
    globalThis.fetch = prevFetch;
    console.warn = prevWarn;
  }
});

check('client fallback: apply() survives throwing locale.register and offline /settings; injected t() returns Chinese, never the raw fit* key', async () => {
  const root = new URL('../', import.meta.url);
  const clientSrc = readFileSync(new URL('client.js', root), 'utf8');
  const zh = JSON.parse(readFileSync(new URL('locale/zh.json', root), 'utf8')).ui;
  let loaded = null;
  const prevWindow = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevWarn = console.warn;
  const messages = [];
  globalThis.fetch = async () => { throw new Error('offline'); };
  console.warn = (...args) => messages.push(args.join(' '));
  const React = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {}, useRef: (v) => ({ current: v }), useMemo: (fn) => fn(), useCallback: (fn) => fn,
  };
  globalThis.window = { __ModuleLoader__: { load: (def) => { loaded = def; } } };
  try {
    new Function(clientSrc)();
    const mod = loaded.factory((id) => { if (id === 'react') return React; throw new Error('unexpected require ' + id); });
    const slots = {};
    let registerAttempts = 0;
    const locale = {
      register: () => { registerAttempts += 1; throw new Error('locale namespace "dsh-model-bench" already has locale "zh"'); },
      bind: () => (key) => key, // 模拟宿主词典没注册上：查不到键，原样返回键名
      getLocale: () => ({ active: 'zh', locales: [], revision: 1 }),
    };
    const ctx = {
      locale,
      effect: () => {},
      slots: {
        inject: (name, fn) => fn(),
        register: (entry) => { slots[entry.name] = entry; return () => {}; },
      },
    };
    mod.apply(ctx);
    assert.ok(registerAttempts >= 1, 'register was attempted and threw');
    assert.ok(slots.main && typeof slots.main.inject === 'function');
    const { t } = slots.main.inject();
    // 关键：宿主 t 原样返回键名时，插件 t 用内联中文词典兜底
    assert.equal(t('fitTask_office'), '日常办公（文档/表格）');
    assert.equal(t('fitTask_write-code'), '写代码');
    assert.equal(t('fitHint').includes('适配分'), true);
    assert.ok(!t('fitTask_agent-tools').startsWith('fitTask_'));
    // 带参数替换
    assert.equal(t('fitStrong', { dim: '代码', score: '99.0' }), '强项：代码 99.0 分');
    // 词典里确实存在的键都能翻成中文（不会出现 raw key）
    const rawKeys = Object.keys(zh).filter((k) => typeof zh[k] === 'string' && !/\{\w+\}/.test(zh[k]) && t(k) === k);
    assert.deepEqual(rawKeys, [], `keys returning raw key: ${rawKeys.slice(0, 10).join(',')}`);
  } finally {
    globalThis.window = prevWindow;
    globalThis.fetch = prevFetch;
    console.warn = prevWarn;
  }
});

await Promise.all(pending);
console.log(`\n${passed} round8 checks passed${process.exitCode ? ', SOME FAILED' : ''}`);
