/**
 * P2 加固回归：skip 白名单/覆盖率门槛、沙箱无词法守卫+进程隔离、判分归一化比较、结构化答案、grader 版本与 hash。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capabilityCases, GRADER_VERSION, EXEMPT_SKIP_REASONS } from '../lib/cases.js';
import { capabilityScore } from '../lib/bench.js';
import { runCode, runCodeSync } from '../lib/sandbox.js';
import { extractCode } from '../lib/util.js';
import { resolveOptions, createRunner } from '../lib/run.js';
import { RunStore } from '../lib/store.js';
import { benefit } from './fake-llm.mjs';

test('skip whitelist: infra skips exempt, non-whitelisted skip becomes 0 and stays in denominator', () => {
  const scored = capabilityScore([
    { suite: 'capability', case: 'a', weight: 2, score: 1 },
    { suite: 'capability', case: 'b', weight: 2, skipped: 'rejected-by-guard' },
    { suite: 'capability', case: 'vision', weight: 1.5, skipped: 'no-vision-modality' },
  ]);
  assert.equal(scored.skipped.includes('vision'), true);
  assert.equal(scored.skipped.includes('b'), false);
  assert.equal(scored.score, 50, 'b must count as 0 in the denominator');
  assert.equal(scored.mandatoryWeight, 4);
  assert.equal(scored.scoredWeight, 4);
  assert.equal(scored.invalid, false);
  assert.equal(EXEMPT_SKIP_REASONS.has('no-vision-modality'), true);
  assert.equal(EXEMPT_SKIP_REASONS.has('rejected-by-guard'), false);
});

test('coverage gate: scoredWeight/mandatoryWeight < 0.9 => invalid, no score, no grade', async () => {
  const low = capabilityScore([{ suite: 'capability', case: 'a', weight: 1, score: 1 }, { suite: 'capability', case: 'b', weight: 5, score: 1 }], { mandatoryWeight: 10 });
  assert.equal(low.invalid, true);
  assert.equal(low.score, null);
  assert.equal(low.coverage, 0.6);
  // 整轮 invalid 不出分/不出等级：用超小 budget 让目标 partial 后能力覆盖率不足
  const root = mkdtempSync(join(tmpdir(), 'model-bench-p4-invalid-'));
  const prev = process.env.DSH_MODEL_BENCH_ROOT; process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 10 });
    const fake = benefit({ codeSeed: 7 });
    const runner = createRunner({ llm: fake.llm, get: () => undefined }, store);
    const started = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { suites: ['capability'], repeats: 1, gapMs: 0, timeoutMs: 5000, budgetRequests: 20, longContextChars: 4000, codeSeed: 7 } });
    let run = runner.get(started.id);
    const deadline = Date.now() + 20000;
    while (run && (run.status === 'running' || run.status === 'cancelling') && Date.now() < deadline) { await new Promise((r) => setTimeout(r, 20)); run = runner.get(started.id); }
    assert.equal(run.status, 'invalid', JSON.stringify(run.issues));
    assert.equal(run.invalid, true);
    assert.equal(run.targets[0].capability.invalid, true);
    assert.equal(run.targets[0].capability.score, null);
    assert.equal(run.targets[0].grade, 'n/a');
    assert.equal(run.targets[0].axes.overall, null);
    assert.deepEqual(run.summary.rank, []);
  } finally {
    if (prev === undefined) delete process.env.DSH_MODEL_BENCH_ROOT; else process.env.DSH_MODEL_BENCH_ROOT = prev;
    rmSync(root, { recursive: true, force: true });
  }
});

test('sandbox: regex-literal guard bypass snippet no longer escapes scoring; execution is in a child process with vm defense', async () => {
  const r = await runCode('const re = /[//]/; process.exit(1)', ["__check('t', 1, 1)"], { timeoutMs: 200 });
  assert.equal(r.ran, true);
  assert.equal(r.skipped, undefined);
  assert.equal(r.passed, 0);
  assert.ok(r.failures.some((f) => /process|exit|timeout|sandbox/i.test(f)), r.failures.join(' | '));
  assert.equal(typeof process.pid, 'number', 'host process alive');
});

test('__check normalization: key order, undefined fields, numeric tolerance, -0, Map/Set/Date', () => {
  const r = runCodeSync('var __ok = 1;', [
    "__check('keys', {a:1,b:2}, {b:2,a:1})",
    "__check('undef', {a:1,b:undefined}, {a:1})",
    "__check('tol', 0.1+0.2, 0.3)",
    "__check('tol2', 1.0000000001, 1)",
    "__check('negzero', -0, 0)",
    "__check('map', new Map([['b',2],['a',1]]), new Map([['a',1],['b',2]]))",
    "__check('set', new Set([2,1]), new Set([1,2]))",
    "__check('date', new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'))",
  ]);
  assert.equal(r.passed, r.total, r.failures.join(' | '));
  const bad = runCodeSync('var __ok = 1;', ["__check('tol', 1.0001, 1)"]);
  assert.equal(bad.passed, 0);
});

test('extractCode takes the last js/ts fence, or concatenates unlabeled fences', () => {
  const multi = '```js\nconst a = 1;\n```\n说明\n```ts\nconst b = 2;\n```';
  assert.equal(extractCode(multi), 'const b = 2;');
  assert.equal(extractCode('```\nconst a=1;\n```\n```\nconst b=2;\n```'), 'const a=1;\nconst b=2;');
  assert.equal(extractCode('```python\nprint(1)\n```'), 'print(1)');
});

test('structured graders: logic-trap/math-word use final answer region; summary-fidelity rejects copying原文', () => {
  const cases = capabilityCases({ longContextChars: 4000, codeSeed: 0 });
  const byId = (id) => cases.find((c) => c.id === id);
  const lt = byId('logic-trap');
  const want = lt.grade('7').score === 1 ? '7' : null;
  assert.ok(want, 'canonical answer should be 1');
  assert.equal(lt.grade('过程里出现 7 元但不是答案\n答案：1').score, 0, 'final answer line overrides earlier numbers');
  assert.equal(lt.grade('过程里出现 1\n答案：' + want).score, 1);
  const mw = byId('math-word');
  const generated = mw.grade('答案：1) 540；2) -2.25%').score;
  assert.ok(generated === 1, 'structured answer line works');
  assert.equal(mw.grade('过程里提到 540 和 -2.25\n答案：1) 1；2) 0%').score, 0, 'earlier numbers do not leak into score');
  const sf = byId('summary-fidelity');
  assert.equal(sf.grade('The survey, published in 2020, covered 1,498 households and found that 67% of them switched providers within a year.').score, 0, 'copied original must fail');
  assert.ok(sf.grade('2020 年的调查覆盖 1,498 户，67% 的家庭在一年内更换了服务商。').score === 1);
});

test('grader version/hash are attached to cases, probes and run/leaderboard records; stable across seeds', async () => {
  const a = capabilityCases({ longContextChars: 4000, codeSeed: 0 });
  const b = capabilityCases({ longContextChars: 4000, codeSeed: 1 });
  for (const def of a) {
    assert.equal(def.graderVersion, GRADER_VERSION);
    assert.match(def.graderHash, /^[0-9a-f]{24}$/);
    assert.equal(def.graderHash, b.find((x) => x.id === def.id).graderHash, def.id);
  }
  const root = mkdtempSync(join(tmpdir(), 'model-bench-p4-graders-'));
  const prev = process.env.DSH_MODEL_BENCH_ROOT; process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 10 });
    const fake = benefit({ codeSeed: 7 });
    const runner = createRunner({ llm: fake.llm, get: () => undefined }, store);
    const started = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { suites: ['capability'], repeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 7 } });
    let run = runner.get(started.id);
    const deadline = Date.now() + 20000;
    while (run && (run.status === 'running' || run.status === 'cancelling') && Date.now() < deadline) { await new Promise((r) => setTimeout(r, 20)); run = runner.get(started.id); }
    assert.equal(run.status, 'done', JSON.stringify(run.issues));
    assert.equal(run.graderVersion, GRADER_VERSION);
    const def = a.find((x) => x.id === 'json-strict');
    assert.equal(run.graderHashes['json-strict'], def.graderHash);
    const probe = run.targets[0].probes.find((p) => p.case === 'json-strict');
    assert.equal(probe.graderHash, def.graderHash);
    assert.equal(probe.graderVersion, GRADER_VERSION);
    const idx = store.list().find((r) => r.id === run.id);
    assert.equal(idx.graderVersion, GRADER_VERSION);
    assert.equal(idx.graderHashes['json-strict'], def.graderHash);
  } finally {
    if (prev === undefined) delete process.env.DSH_MODEL_BENCH_ROOT; else process.env.DSH_MODEL_BENCH_ROOT = prev;
    rmSync(root, { recursive: true, force: true });
  }
});
