/**
 * P0-4 结果可信度回归：
 *   - trusted / partial / invalid / diagnostic / incomplete 五态与 reasons/basis；
 *   - invalid 优先于诊断/未完成；旧记录（无 failureSummary）按当前分类器重算后也能判 invalid；
 *   - speed 缺失 → partial + partial-axes.missing 包含 speed；
 *   - budget 截断、低于阈值运行期错误、partial 目标、等级待定、无等级、exploratory → partial；
 *   - 纯模型失败（model）不降低可信度；无运行期/预算失败且三维完整 → trusted；
 *   - publicRun / RunStore 摘要带 trust；旧索引缺 trust 由 upgradeIndex 自动补齐；runner 完成写入 run.trust。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assessTrust } from '../lib/trust.js';
import { publicRun, createRunner } from '../lib/run.js';
import { RunStore } from '../lib/store.js';
import { benefit } from './fake-llm.mjs';

function target(overrides = {}) {
  return {
    key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', label: 'Alpha Fast', status: 'done', grade: 'B', gradePending: false,
    axes: { capability: 80, speed: 60, stability: 70, overall: 72 }, probes: [],
    ...overrides,
  };
}

function fs(overrides = {}) {
  const byClass = { none: 10, model: 0, infra: 0, config: 0, budget: 0, unknown: 0, skipped: 0, ...(overrides.byClass ?? {}) };
  const checked = overrides.checked ?? Object.entries(byClass).filter(([k]) => k !== 'skipped').reduce((sum, [, v]) => sum + v, 0);
  const invalidating = byClass.infra + byClass.config + byClass.budget + byClass.unknown;
  return { checked, invalidating, byClass, rate: checked ? Math.round((invalidating / checked) * 10000) / 10000 : 0, threshold: 0.05, invalid: invalidating / Math.max(1, checked) > 0.05, ...overrides };
}

function run(overrides = {}) {
  return {
    id: 'trust-unit-run', status: 'done', options: { infraErrorThreshold: 0.05 },
    failureSummary: fs(), targets: [target()], exploratory: false,
    ...overrides,
  };
}

test('trust: 三维完整 + 仅模型失败 → trusted；无综合等级 → partial(no-grade)', () => {
  const trusted = assessTrust(run({ failureSummary: fs({ byClass: { none: 7, model: 3, skipped: 0 }, checked: 10 }) }));
  assert.equal(trusted.state, 'trusted');
  assert.equal(trusted.usable, true);
  assert.deepEqual(trusted.reasons, []);
  assert.equal(trusted.basis.complete, true);
  assert.equal(trusted.basis.hasOverall, true);
  assert.equal(trusted.basis.missing.length, 0);
  assert.equal(trusted.failureSummary.invalid, false);

  const noOverall = assessTrust(run({ targets: [target({ axes: { capability: null, speed: null, stability: null, overall: null }, grade: 'n/a' })] }));
  assert.equal(noOverall.state, 'partial');
  assert.equal(noOverall.usable, true);
  assert.ok(noOverall.reasons.some((r) => r.code === 'no-grade'));
  assert.equal(noOverall.basis.hasOverall, false);
});

test('trust: speed 缺失 → partial，并在 partial-axes.missing 中明确列出 speed', () => {
  const t = assessTrust(run({ targets: [target({ axes: { capability: 90, speed: null, stability: 80, overall: 85 }, grade: 'A' })] }));
  assert.equal(t.state, 'partial');
  assert.equal(t.usable, true);
  const reason = t.reasons.find((r) => r.code === 'partial-axes');
  assert.ok(reason);
  assert.deepEqual(reason.missing, ['speed']);
  assert.equal(t.basis.complete, false);
  assert.ok(t.basis.missing.includes('speed'));
  // 只跑稳定性：缺能力+速度，不能当作完整三维综合
  const stabilityOnly = assessTrust(run({ targets: [target({ axes: { capability: null, speed: null, stability: 65, overall: 65 }, grade: 'C' })] }));
  assert.equal(stabilityOnly.state, 'partial');
  const r2 = stabilityOnly.reasons.find((x) => x.code === 'partial-axes');
  assert.deepEqual(r2.missing.sort(), ['capability', 'speed'].sort());
});

test('trust: budget 截断 / 低于阈值运行期错误 / partial 目标 / 等级待定 / 无等级 / exploratory → partial', () => {
  const budget = assessTrust(run({ failureSummary: fs({ byClass: { none: 39, budget: 1 }, checked: 40 }) }));
  assert.equal(budget.state, 'partial');
  assert.ok(budget.reasons.some((r) => r.code === 'budget-truncated' && r.count === 1));
  assert.equal(budget.usable, true);

  const nonModel = assessTrust(run({ failureSummary: fs({ byClass: { none: 39, infra: 1 }, checked: 40 }) }));
  assert.equal(nonModel.state, 'partial');
  const r = nonModel.reasons.find((x) => x.code === 'non-model-failures');
  assert.ok(r);
  assert.equal(r.infra, 1);
  assert.equal(r.checked, 40);
  assert.equal(nonModel.failureSummary.invalid, false);

  const partialTarget = assessTrust(run({ targets: [target({ status: 'partial', grade: 'n/a' })] }));
  assert.equal(partialTarget.state, 'partial');
  assert.ok(partialTarget.reasons.some((x) => x.code === 'partial-targets' && x.count === 1));

  const pending = assessTrust(run({ targets: [target({ grade: '待定', gradePending: true })] }));
  assert.equal(pending.state, 'partial');
  assert.ok(pending.reasons.some((x) => x.code === 'grade-pending' && x.count === 1));

  const noGrade = assessTrust(run({ targets: [target({ grade: 'n/a' })] }));
  assert.ok(noGrade.reasons.some((x) => x.code === 'no-grade' && x.count === 1));

  const exploratory = assessTrust(run({ exploratory: true }));
  assert.equal(exploratory.state, 'partial');
  assert.ok(exploratory.reasons.some((x) => x.code === 'exploratory'));
});

test('trust: invalid（infra/config/budget/unknown/熔断/覆盖率）→ 不可信，cause 与计数可给出“无效：基础设施错误 51/70”', () => {
  const infra = assessTrust(run({
    status: 'invalid', invalid: true, grade: 'n/a',
    targets: [target({ status: 'done', grade: 'n/a', axes: { capability: null, speed: null, stability: null, overall: null } })],
    failureSummary: fs({ byClass: { none: 19, infra: 51 }, checked: 70 }),
    invalidReason: 'infra-error-rate 0.7286 > 0.05 (infra 51, config 0, budget 0, unknown 0)',
  }));
  assert.equal(infra.state, 'invalid');
  assert.equal(infra.usable, false);
  const reason = infra.reasons.find((x) => x.code === 'invalidating-failures');
  assert.ok(reason);
  assert.equal(reason.cause, 'infra');
  assert.equal(reason.counts.infra, 51);
  assert.equal(reason.checked, 70);
  assert.equal(reason.invalidating, 51);
  assert.equal(reason.rate, 0.7286);
  assert.equal(reason.threshold, 0.05);
  assert.equal(infra.failureSummary.invalid, true);

  const budget = assessTrust(run({ status: 'invalid', invalid: true, failureSummary: fs({ byClass: { none: 52, budget: 4 }, checked: 56 }), targets: [target({ grade: 'n/a', axes: { capability: null, speed: null, stability: null, overall: null } })] }));
  assert.equal(budget.reasons.find((x) => x.code === 'invalidating-failures').cause, 'budget');

  const mixed = assessTrust(run({ status: 'invalid', invalid: true, failureSummary: fs({ byClass: { none: 5, infra: 3, unknown: 2 }, checked: 10 }), targets: [target({ grade: 'n/a', axes: { capability: null, speed: null, stability: null, overall: null } })] }));
  assert.equal(mixed.reasons.find((x) => x.code === 'invalidating-failures').cause, 'mixed');

  const circuit = assessTrust(run({
    status: 'invalid', invalid: true, targets: [target({ status: 'partial', grade: 'n/a', axes: { capability: null, speed: null, stability: null, overall: null } })],
    failureSummary: fs({ byClass: { none: 1, infra: 3 }, checked: 4 }),
    circuitBreaker: { tripped: true, reason: 'consecutive-runtime-failures', checked: 3, invalidating: 3, probeLabel: 'truncate' },
  }));
  assert.ok(circuit.reasons.some((x) => x.code === 'circuit-breaker' && x.reason === 'consecutive-runtime-failures'));
  assert.equal(circuit.reasons.find((x) => x.code === 'invalidating-failures').cause, 'infra');

  const coverage = assessTrust(run({
    status: 'invalid', invalid: true,
    targets: [target({ capability: { invalid: true, invalidReason: 'scoredWeight/mandatoryWeight = 0.5 < 0.9' }, grade: 'n/a', axes: { capability: null, speed: null, stability: null, overall: null } })],
    failureSummary: fs(),
    invalidReason: 'capability-coverage Alpha: scoredWeight/mandatoryWeight = 0.5 < 0.9',
  }));
  assert.ok(coverage.reasons.some((x) => x.code === 'capability-coverage' && x.count === 1));
});

test('trust: 旧记录无 failureSummary → 从 probes 按当前分类器重算；旧 D 分不再被当作可信', () => {
  const old = {
    id: 'old-run', status: 'done', options: { infraErrorThreshold: 0.05 },
    targets: [target({
      axes: { capability: 0, speed: null, stability: 0, overall: 0 }, grade: 'D',
      probes: [
        { suite: 'capability', label: 'a', ok: false, finish: 'error', code: 'TRANSPORT', error: 'Connection error.: connect ECONNREFUSED 127.0.0.1:3425', ms: 2 },
        { suite: 'capability', label: 'b', ok: false, finish: 'error', code: 'TRANSPORT', error: 'Connection error.: connect ECONNREFUSED 127.0.0.1:3425', ms: 2 },
      ],
    })],
  };
  const t = assessTrust(old);
  assert.equal(t.computedFromProbes, true);
  assert.equal(t.state, 'invalid');
  assert.equal(t.usable, false);
  assert.equal(t.failureSummary.checked, 2);
  assert.equal(t.failureSummary.invalidating, 2);
  assert.equal(t.failureSummary.byClass.infra, 2);
  assert.equal(t.reasons.find((x) => x.code === 'invalidating-failures').cause, 'infra');
  assert.equal(t.failureSummary.threshold, 0.05);
  // 旧诊断记录（partial + retryOf）先判 diagnostic；不把旧诊断 run 变成 invalid。
  const oldDiag = { id: 'old-diag', status: 'partial', retryOf: 'old-run', targets: [target({ status: 'done', grade: 'n/a', axes: { capability: null, speed: null, stability: null, overall: null }, probes: [{ suite: 'capability', label: 'x', ok: true, score: 0, finish: 'stop' }] })] };
  const d = assessTrust(oldDiag);
  assert.equal(d.state, 'diagnostic');
  assert.equal(d.diagnostic, true);
  assert.deepEqual(d.reasons.map((x) => x.code), ['diagnostic-rerun']);
});

test('trust: diagnostic / incomplete 状态与 invalid 优先级', () => {
  const diag = assessTrust(run({ status: 'partial', retryOf: 'base-run', targets: [target({ grade: 'n/a', axes: { capability: null, speed: null, stability: null, overall: null } })] }));
  assert.equal(diag.state, 'diagnostic');
  assert.equal(diag.usable, false);
  assert.equal(diag.provenance, 'diagnostic');
  assert.ok(diag.reasons.some((x) => x.code === 'diagnostic-rerun' && x.baseRunId === 'base-run'));

  const cancelled = assessTrust(run({ status: 'cancelled', targets: [] }));
  assert.equal(cancelled.state, 'incomplete');
  assert.equal(cancelled.usable, false);
  assert.ok(cancelled.reasons.some((x) => x.code === 'run-cancelled'));

  const running = assessTrust(run({ status: 'running', targets: [] }));
  assert.equal(running.state, 'incomplete');
  assert.ok(running.reasons.some((x) => x.code === 'run-running'));

  const interrupted = assessTrust(run({ status: 'interrupted', targets: [] }));
  assert.equal(interrupted.state, 'incomplete');
  assert.ok(interrupted.reasons.some((x) => x.code === 'run-interrupted'));

  const invalidDiag = assessTrust(run({
    status: 'invalid', invalid: true, retryOf: 'base-run',
    targets: [target({ status: 'partial', grade: 'n/a', axes: { capability: null, speed: null, stability: null, overall: null } })],
    failureSummary: fs({ byClass: { none: 0, infra: 3 }, checked: 3 }),
  }));
  assert.equal(invalidDiag.state, 'invalid', 'invalid 优先于诊断');
  assert.equal(invalidDiag.usable, false);
  assert.ok(invalidDiag.reasons.some((x) => x.code === 'diagnostic-rerun'));
  assert.ok(invalidDiag.reasons.some((x) => x.code === 'invalidating-failures'));
});

test('publicRun / RunStore：trust 随 run 返回、写入索引；旧索引缺 trust 自动升级补齐', () => {
  const r1 = run({ id: 'trust-store-1' });
  const pub = publicRun(r1);
  assert.equal(pub.trust.state, 'trusted');

  const root = mkdtempSync(join(tmpdir(), 'model-bench-trust-'));
  const prev = process.env.DSH_MODEL_BENCH_ROOT;
  process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 10 });
    store.save(r1);
    const row = store.list().find((x) => x.id === 'trust-store-1');
    assert.equal(row.trust.state, 'trusted');
    // 模拟旧索引行没有 trust：新 RunStore 构造时 upgradeIndex 应从完整 run 重算回填。
    const indexPath = store.paths.index;
    const rows = JSON.parse(readFileSync(indexPath, 'utf8'));
    for (const item of rows) delete item.trust;
    writeFileSync(indexPath, JSON.stringify(rows));
    const store2 = new RunStore(process.env, { keepRuns: 10 });
    const upgraded = store2.list().find((x) => x.id === 'trust-store-1');
    assert.ok(upgraded.trust);
    assert.equal(upgraded.trust.state, 'trusted');
  } finally {
    if (prev === undefined) delete process.env.DSH_MODEL_BENCH_ROOT; else process.env.DSH_MODEL_BENCH_ROOT = prev;
    rmSync(root, { recursive: true, force: true });
  }
});

test('集成：runner 完成后写入 run.trust；只跑 stability 的 run 是 partial（缺能力+速度），但 usable=true', async () => {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-trust-runner-'));
  const prev = process.env.DSH_MODEL_BENCH_ROOT;
  process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 10 });
    const fake = benefit({ codeSeed: 7 });
    const runner = createRunner({ llm: fake.llm, get: () => undefined }, store);
    const started = await runner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 5000, budgetRequests: 50, codeSeed: 7, preflight: false, circuitBreaker: false, retry: 0 },
    });
    let runResult = runner.get(started.id);
    const deadline = Date.now() + 20000;
    while (runResult && (runResult.status === 'running' || runResult.status === 'cancelling') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      runResult = runner.get(started.id);
    }
    assert.equal(runResult.status, 'done', JSON.stringify(runResult.issues));
    assert.ok(runResult.trust);
    assert.equal(runResult.trust.state, 'partial');
    assert.equal(runResult.trust.usable, true);
    const reason = runResult.trust.reasons.find((x) => x.code === 'partial-axes');
    assert.ok(reason);
    assert.deepEqual(reason.missing.sort(), ['capability', 'speed'].sort());
    // 索引摘要同样带 trust，历史列表可直接显示徽标。
    const row = store.list().find((x) => x.id === started.id);
    assert.equal(row.trust.state, 'partial');
  } finally {
    if (prev === undefined) delete process.env.DSH_MODEL_BENCH_ROOT; else process.env.DSH_MODEL_BENCH_ROOT = prev;
    rmSync(root, { recursive: true, force: true });
  }
});
