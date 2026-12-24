/** 速度/画像/IRT 扩展回归（node:test）：warmup、canary 比值、每 solved 成本、权重预设、BT 排名、2PL 题目分析。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveOptions, createRunner, buildPlan } from '../lib/run.js';
import { targetMetrics } from '../lib/bench.js';
import { computeRunCost } from '../lib/cost.js';
import { computeProfiles, DIMENSION_PRESETS } from '../lib/profiles.js';
import { bradleyTerryRanking } from '../lib/ranking.js';
import { itemAnalysis, fit2PL } from '../lib/irt.js';
import { RunStore } from '../lib/store.js';
import { benefit } from './fake-llm.mjs';

test('warmup: default 1; perf adds warmup probes; targetMetrics ignores warmup samples', () => {
  const opts = resolveOptions({ suites: ['perf'], repeats: 1 });
  assert.equal(opts.warmup, 1);
  const plan = buildPlan(opts, { efforts: [] });
  assert.ok(plan.some((x) => x.label === 'prefill-S#w1' && x.probe.warmup === true));
  assert.ok(plan.some((x) => x.label === 'decode#w1' && x.probe.warmup === true));
  const perf = targetMetrics([
    { metric: 'decode', ok: true, warmup: true, tps: 1, ttftMs: 999, outputTokens: 10, itlP50Ms: 99 },
    { metric: 'decode', ok: true, tps: 10, ttftMs: 100, outputTokens: 100, itlP50Ms: 10 },
    { metric: 'decode', ok: true, tps: 11, ttftMs: 100, outputTokens: 100, itlP50Ms: 11 },
    { metric: 'decode', ok: true, tps: 12, ttftMs: 100, outputTokens: 100, itlP50Ms: 12 },
  ]);
  assert.equal(perf.decodeTps, 11);
  assert.equal(perf.samples.decodeTps, 3);
  assert.equal(perf.itlP50Ms, 11);
});

test('cost: price table metadata + per-solved cost; profiles presets/sensitivity; weightedProfile on dimensions', () => {
  const targets = [{
    key: 'p::m', label: 'M', provider: 'p', model: 'm', probes: [{ suite: 'perf', inputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1000 }],
    capability: { score: 50 },
  }];
  const pricing = { 'p::m': { input: 2, output: 8, currency: 'CNY', asOf: '2026-12-23', source: 'official' } };
  const cost = computeRunCost(targets, pricing);
  // (1000*2 + 1000*8)/1e6 = 0.01 CNY；solvedRate=0.5 => costPerSolved=0.02
  assert.ok(Math.abs(cost.total - 0.01) < 1e-9);
  assert.equal(cost.byTarget[0].priceAsOf, '2026-12-23');
  assert.equal(cost.byTarget[0].priceSource, 'official');
  assert.ok(Math.abs(cost.byTarget[0].costPerSolved - 0.02) < 1e-9);
  const target = { axes: { capability: 80, speed: 60, stability: 90 }, costPerSolved: 0.01 };
  const prof = computeProfiles(target);
  assert.ok(prof.dimensions.costEfficiency > 0 && prof.dimensions.costEfficiency <= 100);
  assert.ok(prof.presets.balanced.score > 0 && prof.presets.value.score > 0);
  assert.ok(prof.sensitivity > 0);
  for (const preset of Object.values(DIMENSION_PRESETS)) {
    const sum = Object.values(preset.weights).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `${preset.label} weights sum ${sum}`);
  }
});

test('Bradley-Terry ranking gives Elo, bootstrap CI, rank ranges and significance groups deterministically', () => {
  const mk = (key, scores) => ({ key, label: key, probes: scores.map((score, i) => ({ suite: 'capability', case: `c${i}`, label: `c${i}`, score })) });
  const targets = [mk('a', [1, 1, 1, 1]), mk('b', [0, 0.5, 0, 0.5]), mk('c', [0, 0, 0.5, 0])];
  const r1 = bradleyTerryRanking(targets, { resamples: 40, seed: 7 });
  const r2 = bradleyTerryRanking(targets, { resamples: 40, seed: 7 });
  assert.deepEqual(r1, r2);
  assert.equal(r1.method, 'bradley-terry');
  assert.equal(r1.ranking[0].key, 'a');
  assert.ok(r1.ranking[0].elo > r1.ranking[1].elo);
  assert.equal(r1.ranking[0].ci95.length, 2);
  assert.equal(r1.ranking[0].rankRange.length, 2);
  assert.ok(Array.isArray(r1.groups) && r1.groups.length >= 1);
});

test('item analysis & 2PL: difficulty/discrimination/saturation and finite IRT parameters', () => {
  const runs = [];
  for (let p = 0; p < 8; p += 1) {
    const hard = p % 4 === 0 ? 0 : 1; // 2/8 满分 → 有区分度、不饱和
    runs.push({
      id: `r${p}`, status: 'done', targets: [{
        key: 'a::b', status: 'done',
        capability: { caseStats: [{ id: 'easy', group: 'g', scores: [1] }, { id: 'hard', group: 'g', scores: [hard] }] },
      }],
    });
  }
  const analysis = itemAnalysis(runs);
  const easy = analysis.items.find((x) => x.id === 'easy');
  const hard = analysis.items.find((x) => x.id === 'hard');
  assert.equal(easy.saturated, true);
  assert.equal(hard.saturated, false);
  assert.ok(hard.discrimination > easy.discrimination);
  assert.ok(Number.isFinite(hard.difficulty));
  const fit = fit2PL(runs.map((r, i) => ({ easy: 1, hard: i % 4 === 0 ? 0 : 1 })), { iterations: 60 });
  assert.equal(fit.items.length, 2);
  assert.ok(fit.items.every((x) => Number.isFinite(x.a) && Number.isFinite(x.b)));
  assert.equal(fit.theta.length, 8);
});

test('canary: same-run reference model produces speedRatio (decodeTps / ttftS) on peers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-p6-canary-'));
  const prev = process.env.DSH_MODEL_BENCH_ROOT; process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 10 });
    const fake = benefit({ codeSeed: 7 });
    const runner = createRunner({ llm: fake.llm, get: () => undefined }, store);
    const started = await runner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }, { provider: 'beta', model: 'beta/slow' }],
      options: { suites: ['perf'], repeats: 1, warmup: 0, burst: 1, gapMs: 0, timeoutMs: 5000, budgetRequests: 100, canary: { provider: 'alpha', model: 'alpha/fast' }, codeSeed: 7 },
    });
    let run = runner.get(started.id);
    const deadline = Date.now() + 15000;
    while (run && (run.status === 'running' || run.status === 'cancelling') && Date.now() < deadline) { await new Promise((r) => setTimeout(r, 20)); run = runner.get(started.id); }
    assert.equal(run.status, 'done', JSON.stringify(run.issues));
    assert.equal(run.summary.canary.present, true);
    const peer = run.targets.find((t) => t.provider === 'beta');
    // 假模型的首字延迟可以是 0ms：分母为 0 时比值按设计为 null（不制造无穷大/假比率），decode 比值仍必须有效。
    assert.ok(peer.speedRatio && peer.speedRatio.decodeTps > 0 && (peer.speedRatio.ttftS === null || peer.speedRatio.ttftS >= 0), JSON.stringify(peer.speedRatio));
    assert.ok(run.leaderboard && run.leaderboard.temperature === 0 && run.leaderboard.mirrorChatHash);
  } finally {
    if (prev === undefined) delete process.env.DSH_MODEL_BENCH_ROOT; else process.env.DSH_MODEL_BENCH_ROOT = prev;
    rmSync(root, { recursive: true, force: true });
  }
});
