/**
 * P1 核心能力回归（node:test）：
 * - 全用例难度分档、byDifficulty 加权与 hard 指标；
 * - bootstrap 中位数 95% 区间 + targetMetrics 绝对指标附带样本数/区间/离散度；
 * - 默认 repeats=3；默认固定权重（saturationWeights=false）；
 * - capability 探针带 why / parts 判定字段。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { capabilityCases, CAPABILITY_PROFILE } from '../lib/cases.js';
import { capabilityScore, targetMetrics, DEFAULT_OPTIONS, PERF_PROFILE, SCORE_PROFILE } from '../lib/bench.js';
import { bootstrapMedianCI } from '../lib/confidence.js';
import { resolveOptions, createRunner } from '../lib/run.js';
import { RunStore } from '../lib/store.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { benefit } from './fake-llm.mjs';

test('every capability case has easy/mid/hard difficulty and byDifficulty covers all weights', () => {
  const cases = capabilityCases({ longContextChars: 4000, codeSeed: 0 });
  assert.equal(cases.length, 33);
  for (const item of cases) assert.ok(['easy', 'mid', 'hard'].includes(item.difficulty), `${item.id} difficulty=${item.difficulty}`);
  const probes = cases.map((item) => ({
    suite: 'capability', case: item.id, label: item.id, group: item.group, weight: item.weight,
    difficulty: item.difficulty, score: item.difficulty === 'hard' ? 0.5 : 1, ok: true,
  }));
  const cap = capabilityScore(probes);
  assert.deepEqual(Object.keys(cap.byDifficulty).sort(), ['easy', 'hard', 'mid']);
  const count = ['easy', 'mid', 'hard'].reduce((sum, key) => sum + cap.byDifficulty[key].cases, 0);
  assert.equal(count, cases.length);
  const totalWeight = cases.reduce((sum, item) => sum + item.weight, 0);
  const bucketWeight = ['easy', 'mid', 'hard'].reduce((sum, key) => sum + cap.byDifficulty[key].weight, 0);
  assert.ok(Math.abs(totalWeight - bucketWeight) < 1e-6, `weight mismatch: ${totalWeight} vs ${bucketWeight}`);
  assert.equal(cap.byDifficulty.hard.score, 50, 'hard bucket averages its own weighted scores');
  assert.ok(cap.caseStats.every((row) => ['easy', 'mid', 'hard'].includes(row.difficulty)));
});

test('bootstrapMedianCI is deterministic, bounded and null for <2 samples', () => {
  const values = [120, 90, 300, 110, 95, 130];
  const a = bootstrapMedianCI(values, { resamples: 800, seed: 12345 });
  const b = bootstrapMedianCI(values, { resamples: 800, seed: 12345 });
  assert.deepEqual(a, b, 'same inputs + seed reproduce the same interval');
  assert.ok(a && a.n === 6 && a.resamples === 800 && a.level === 0.95);
  assert.ok(a.low <= a.median && a.median <= a.high, JSON.stringify(a));
  assert.ok(a.low >= Math.min(...values) && a.high <= Math.max(...values));
  assert.equal(bootstrapMedianCI([10]), null);
  assert.equal(bootstrapMedianCI([]), null);
  const constant = bootstrapMedianCI([7, 7, 7], { resamples: 300 });
  assert.equal(constant.low, 7);
  assert.equal(constant.high, 7);
});

test('targetMetrics attaches sample counts, spread and 95% CI for decodeTps and prefillTTFT', () => {
  const prefill = (size, ttft) => ({ metric: 'prefill', size, ok: true, ttftMs: ttft, ms: ttft, inputTokens: 10 });
  const decode = (tps) => ({ metric: 'decode', ok: true, tps, ttftMs: 50, ms: 200, outputTokens: 100, reachedTarget: true, truncated: false });
  const perf = targetMetrics([
    prefill('S', 100), prefill('S', 120), prefill('S', 110),
    prefill('L', 500), prefill('L', 520), prefill('L', 510),
    decode(10), decode(12), decode(11),
  ]);
  assert.equal(perf.samples.decodeTps, 3);
  assert.equal(perf.samples.prefillTTFT.S, 3);
  assert.equal(perf.samples.prefillTTFT.M, 0);
  assert.ok(perf.ci95.decodeTps && perf.ci95.decodeTps.n === 3, 'decode throughput has a CI');
  assert.ok(perf.ci95.prefillTTFT.S && perf.ci95.prefillTTFT.S.n === 3);
  assert.ok(perf.ci95.decodeTps.low <= perf.decodeTps && perf.decodeTps <= perf.ci95.decodeTps.high);
  assert.equal(perf.ci95.prefillTTFT.M, null, 'single/no sample yields no CI');
  assert.ok(perf.spread.decodeTps && perf.spread.decodeTps.range === 2);
  assert.ok(perf.spread.prefillTTFT.S && perf.spread.prefillTTFT.S.range === 20);
});

test('default repeats is 3 and analysis.saturationWeights stays false (fixed weights by default)', () => {
  assert.equal(DEFAULT_OPTIONS.repeats, 3);
  assert.equal(resolveOptions({}).repeats, 3);
  assert.equal(resolveOptions({ repeats: 2 }).repeats, 2, 'explicit repeats still honored');
  assert.equal(resolveOptions({}).analysis.saturationWeights, false);
});

test('capability probes carry why/parts verdict fields end-to-end', async () => {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-p1-'));
  const prevRoot = process.env.DSH_MODEL_BENCH_ROOT;
  process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 10 });
    const fake = benefit({ codeSeed: 7 });
    const runner = createRunner({ llm: fake.llm, get: () => undefined }, store);
    const started = await runner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: { suites: ['capability'], repeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 7 },
    });
    const deadline = Date.now() + 20000;
    let run = runner.get(started.id);
    while (run && (run.status === 'running' || run.status === 'cancelling') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      run = runner.get(started.id);
    }
    assert.equal(run.status, 'done', JSON.stringify(run.issues));
    const probes = run.targets[0].probes.filter((p) => p.suite === 'capability');
    assert.ok(probes.length > 0);
    for (const probe of probes) {
      assert.equal(typeof probe.why, 'string', `${probe.case}: why missing`);
      assert.ok(probe.why.length > 0, `${probe.case}: why empty`);
    }
    const strict = probes.find((p) => p.case === 'json-strict');
    assert.ok(strict.parts && typeof strict.parts === 'object', 'json-strict carries parts');
    assert.equal(strict.score, 1);
    const byDiff = run.targets[0].capability.byDifficulty;
    assert.ok(byDiff && byDiff.hard && byDiff.hard.cases > 0, 'hard breakdown persisted in run target');
  } finally {
    if (prevRoot === undefined) delete process.env.DSH_MODEL_BENCH_ROOT;
    else process.env.DSH_MODEL_BENCH_ROOT = prevRoot;
    rmSync(root, { recursive: true, force: true });
  }
});

test('saturation history does not change default capability score; adaptive weighting is explicitly marked on run and summary', async () => {
  const runCapability = async (historyRuns, analysis) => {
    const root = mkdtempSync(join(tmpdir(), 'model-bench-p1-weights-'));
    const prevRoot = process.env.DSH_MODEL_BENCH_ROOT;
    process.env.DSH_MODEL_BENCH_ROOT = root;
    try {
      const store = new RunStore(process.env, { keepRuns: 30 });
      for (const row of historyRuns) store.save(row);
      const fake = benefit({ codeSeed: 7, wrongCases: ['json-strict'] });
      const runner = createRunner({ llm: fake.llm, get: () => undefined }, store);
      const started = await runner.start({
        targets: [{ provider: 'alpha', model: 'alpha/fast' }],
        options: {
          suites: ['capability'], repeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 7,
          ...(analysis ? { analysis } : {}),
        },
      });
      const deadline = Date.now() + 20000;
      let run = runner.get(started.id);
      while (run && (run.status === 'running' || run.status === 'cancelling') && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        run = runner.get(started.id);
      }
      return run;
    } finally {
      if (prevRoot === undefined) delete process.env.DSH_MODEL_BENCH_ROOT;
      else process.env.DSH_MODEL_BENCH_ROOT = prevRoot;
      rmSync(root, { recursive: true, force: true });
    }
  };
  const history = Array.from({ length: 8 }, (_, i) => ({
    id: 'hist' + i, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, capabilityProfile: CAPABILITY_PROFILE,
    options: { parallelTargets: 1, effort: 'default' },
    targets: [{
      key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', label: 'Alpha Fast', effort: 'default', status: 'done', probes: [],
      capability: { score: 95, caseStats: [{ id: 'json-strict', group: '结构化', difficulty: 'mid', scores: [1] }] },
    }],
  }));
  const cold = await runCapability([]);
  const withHistory = await runCapability(history);
  const adaptive = await runCapability(history, { saturationWeights: true });
  assert.equal(cold.status, 'done', JSON.stringify(cold.issues));
  assert.equal(withHistory.status, 'done', JSON.stringify(withHistory.issues));
  assert.equal(adaptive.status, 'done', JSON.stringify(adaptive.issues));
  assert.equal(cold.weightMode, 'fixed');
  assert.equal(cold.summary.weightMode, 'fixed');
  assert.equal(withHistory.weightMode, 'fixed');
  assert.equal(withHistory.summary.weightMode, 'fixed');
  assert.equal(withHistory.targets[0].capability.score, cold.targets[0].capability.score, 'same answers + same profiles must score the same regardless of saturation history');
  assert.equal(adaptive.weightMode, 'adaptive');
  assert.equal(adaptive.summary.weightMode, 'adaptive');
  assert.ok(adaptive.targets[0].capability.score > withHistory.targets[0].capability.score, 'adaptive weighting raises the score when a saturated case is missed');
});
