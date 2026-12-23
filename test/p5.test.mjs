/**
 * 复现/基础设施/CI 加固回归（node:test）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OFFICIAL_CODE_SEEDS, SUITE_VERSION } from '../lib/cases.js';
import { resolveOptions, createRunner } from '../lib/run.js';
import { RunStore } from '../lib/store.js';
import { capabilityScore, summarizeRun, stabilityScore } from '../lib/bench.js';
import { isInfraFailure, summarizeProbe } from '../lib/engine.js';
import { benefit } from './fake-llm.mjs';

test('default is reproducible: fixed official seed; exploratory is random and flagged', () => {
  const def = resolveOptions({});
  assert.equal(def.codeSeed, OFFICIAL_CODE_SEEDS[0]);
  assert.equal(def.exploratory, false);
  assert.equal(resolveOptions({}).codeSeed, def.codeSeed);
  const random = resolveOptions({ exploratory: true });
  assert.equal(random.exploratory, true);
  assert.ok(Number.isInteger(random.codeSeed) && random.codeSeed > 0);
  assert.equal(resolveOptions({ exploratory: true, codeSeed: 7 }).codeSeed, 7, 'explicit seed wins even in exploratory');
  assert.equal(SUITE_VERSION.startsWith('2027-01-suite'), true);
});

test('default run records suiteVersion/seedList/promptSetHash; exploratory run is flagged and not ranked', async () => {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-p5-repro-'));
  const prev = process.env.DSH_MODEL_BENCH_ROOT; process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 10 });
    const fake = benefit({ codeSeed: 7 });
    const runner = createRunner({ llm: fake.llm, get: () => undefined }, store, { maxConcurrentRuns: 3 });
    const a = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 5000, budgetRequests: 100 } });
    assert.equal(a.run.suiteVersion, SUITE_VERSION);
    assert.deepEqual(a.run.seedList, [OFFICIAL_CODE_SEEDS[0]]);
    assert.match(a.run.promptSetHash, /^[0-9a-f]{24}$/);
    assert.equal(a.run.exploratory, false);
    const b = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 5000, budgetRequests: 100 } });
    assert.equal(b.run.promptSetHash, a.run.promptSetHash, 'same suite version + seed => same prompt set hash');
    const e = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 5000, budgetRequests: 100, exploratory: true } });
    assert.equal(e.run.exploratory, true);
    assert.ok(Array.isArray(e.run.seedList) && e.run.seedList.length === 1);
    for (const started of [a, b, e]) {
      const deadline = Date.now() + 15000;
      let row = runner.get(started.id);
      while (row && (row.status === 'running' || row.status === 'cancelling') && Date.now() < deadline) { await new Promise((r) => setTimeout(r, 20)); row = runner.get(started.id); }
    }
  } finally {
    if (prev === undefined) delete process.env.DSH_MODEL_BENCH_ROOT; else process.env.DSH_MODEL_BENCH_ROOT = prev;
    rmSync(root, { recursive: true, force: true });
  }
});

test('infra errors are classified separately, excluded from stability/model failure and void the run above 5%', async () => {
  assert.equal(isInfraFailure({ ok: false, code: 'RATE_LIMIT', status: 429 }), true);
  assert.equal(isInfraFailure({ ok: false, timedOut: true, code: 'TIMEOUT' }), true);
  assert.equal(isInfraFailure({ ok: false, code: 'FORMAT', error: 'bad format' }), false);
  const probe = summarizeProbe({ ok: false, code: 'TIMEOUT', timedOut: true, status: 504, ms: 1000, text: '', toolCalls: [] }, { privacyMode: 'standard' });
  assert.equal(probe.infra, true);
  const stab = stabilityScore([], [{ ok: false, infra: true, code: 'RATE_LIMIT' }, { ok: true, exact: true }, { ok: true, exact: true }, { ok: true, exact: true }]);
  assert.equal(stab.infraErrors, 1);
  assert.equal(stab.okRate, 1, 'infra error must not lower okRate');
  const skipped = capabilityScore([{ suite: 'capability', case: 'a', weight: 1, score: 1, ok: true }, { suite: 'capability', case: 'b', weight: 1, skipped: 'infra-error', ok: false, infra: true }]);
  assert.equal(skipped.score, 100, 'infra-error is whitelisted and does not fail the model');
  assert.equal(skipped.skipped.includes('b'), true);
  // 整轮 infra 错误率 100% > 5% => invalid
  const root = mkdtempSync(join(tmpdir(), 'model-bench-p5-infra-'));
  const prev = process.env.DSH_MODEL_BENCH_ROOT; process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 10 });
    const fake = benefit({ codeSeed: 7 });
    const llm = {
      ...fake.llm,
      stream: async function* () { yield { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', status: 429, message: '429 Too Many Requests' } } }; },
    };
    const runner = createRunner({ llm, get: () => undefined }, store);
    const started = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 2000, budgetRequests: 50, retry: 0, codeSeed: 7 } });
    let run = runner.get(started.id);
    const deadline = Date.now() + 15000;
    while (run && (run.status === 'running' || run.status === 'cancelling') && Date.now() < deadline) { await new Promise((r) => setTimeout(r, 20)); run = runner.get(started.id); }
    assert.equal(run.status, 'invalid', JSON.stringify(run.issues));
    assert.match(run.invalidReason, /infra-error-rate/);
    assert.equal(run.infra.invalid, true);
    assert.ok(run.infra.rate > 0.05);
  } finally {
    if (prev === undefined) delete process.env.DSH_MODEL_BENCH_ROOT; else process.env.DSH_MODEL_BENCH_ROOT = prev;
    rmSync(root, { recursive: true, force: true });
  }
});

test('capability cluster bootstrap CI/MDD and grade pending when CI crosses a threshold', () => {
  const cap = capabilityScore([
    { suite: 'capability', case: 'a', weight: 1, score: 1, difficulty: 'mid' },
    { suite: 'capability', case: 'b', weight: 1, score: 0, difficulty: 'mid' },
    { suite: 'capability', case: 'c', weight: 1, score: 1, difficulty: 'mid' },
    { suite: 'capability', case: 'd', weight: 1, score: 0.5, difficulty: 'mid' },
  ]);
  assert.ok(cap.ci95 && cap.ci95.low <= cap.score && cap.ci95.high >= cap.score, JSON.stringify(cap.ci95));
  assert.equal(cap.ci95.clusters, 4);
  assert.ok(cap.mdd > 0);
  const target = {
    key: 'p::m', label: 'M', provider: 'p', model: 'm', status: 'done', effort: 'default',
    capability: { score: 84, ci95: { low: 80, high: 88, clusters: 20, resamples: 500 } },
    axes: {}, grade: null,
  };
  const s = summarizeRun([target], { history: [] });
  assert.equal(target.grade, '待定');
  assert.equal(target.gradePending, true);
  assert.equal(s.evaluated, 1);
});
