/**
 * P0-2「继续评测并出分」（probe 粒度 resumeOf）回归：
 *   - 全量失败的 run → 续跑只重跑失败/未确定/缺失 probe → 合并成正常 status=done 的新 run，有 axes/grade/rank；
 *   - 成功探针不覆盖、不重发请求；reused 探针有标记，counts/cost/truncation 只统计新增请求；
 *   - 全量复用仍保持 0 请求（旧 resumeOf 兼容）；
 *   - 预检失败只剩 preflight 的 invalid run 也能续跑补齐全量；
 *   - retryOf 仍是只重跑诊断（partial、无等级），且不能作为 resumeOf 的来源。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunner } from '../lib/run.js';
import { RunStore } from '../lib/store.js';
import { probeCost, priceFor, normalizePricing } from '../lib/cost.js';
import { benefit } from './fake-llm.mjs';

async function waitRun(runner, id, timeoutMs = 60000) {
  let run = runner.get(id);
  const deadline = Date.now() + timeoutMs;
  while (run && (run.status === 'running' || run.status === 'cancelling') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    run = runner.get(id);
  }
  return run;
}

function transportFailure() {
  return { type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT', message: 'Connection error.: connect ECONNREFUSED 127.0.0.1:3425' } } };
}

async function withTempStore(fn) {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-merge-'));
  const prev = process.env.DSH_MODEL_BENCH_ROOT;
  process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 20 });
    return await fn(store, root);
  } finally {
    if (prev === undefined) delete process.env.DSH_MODEL_BENCH_ROOT; else process.env.DSH_MODEL_BENCH_ROOT = prev;
    rmSync(root, { recursive: true, force: true });
  }
}

/** 把带图片的视觉消息压成纯文本，让离线 fake-llm 也能回答视觉题（仅测试用）。 */
function textOnlyFirstMessage(options) {
  const messages = Array.isArray(options.messages) ? options.messages : [];
  if (!messages.length) return options;
  const first = messages[0];
  const content = Array.isArray(first.content) ? first.content : [];
  if (!content.some((block) => block?.type === 'image')) return options;
  const text = content.map((block) => String(block?.text ?? '')).filter(Boolean).join('\n');
  return { ...options, messages: [{ ...first, content: text ? [{ type: 'text', text }] : [] }, ...messages.slice(1)] };
}

test('P0-2：56 个探针全失败 → 续跑 55 成功 + 1 个仍失败 → 合并 run 正常出分/等级/排名', async () => {
  await withTempStore(async (store) => {
    const options = {
      suites: ['perf', 'capability', 'stability'], repeats: 3, stabilityRepeats: 4, burst: 4, warmup: 0,
      gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 7,
      preflight: false, circuitBreaker: false, retry: 0,
    };
    const catalogFake = benefit({ codeSeed: 7 });
    const baseLlm = { ...catalogFake.llm, stream: async function* () { yield transportFailure(); } };
    const baseCtx = { llm: baseLlm, get: (key) => (key === 'attachments' ? { saveImage: async () => ({ id: 'fake-image', mediaType: 'image/png' }) } : undefined) };
    const baseRunner = createRunner(baseCtx, store);
    const baseStarted = await baseRunner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options });
    const base = await waitRun(baseRunner, baseStarted.id, 60000);
    assert.equal(base.status, 'invalid', JSON.stringify(base.issues));
    assert.equal(base.invalid, true);
    assert.equal(base.targets[0].probes.length, 56, '基线：56 个套件探针全部失败');
    assert.equal(base.failureSummary.byClass.infra, 56);
    assert.equal(base.failureSummary.byClass.model, 0);

    // 恢复后的 LLM：55 个探针正常完成，json-strict 给错答（唯一仍失败的 model probe）。
    const good = benefit({ codeSeed: 7, wrongCases: ['json-strict'] });
    const goodLlm = { ...good.llm, stream: async function* (opts) { yield* good.llm.stream(textOnlyFirstMessage(opts)); } };
    const resumeCtx = { llm: goodLlm, get: (key) => (key === 'attachments' ? { saveImage: async () => ({ id: 'fake-image', mediaType: 'image/png' }) } : undefined) };
    const resumeRunner = createRunner(resumeCtx, store);
    const resumedStarted = await resumeRunner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: base.options,
      resumeOf: base.id,
    });
    const merged = await waitRun(resumeRunner, resumedStarted.id, 120000);
    assert.ok(merged, 'merged run exists');
    assert.equal(merged.status, 'done', JSON.stringify(merged.issues));
    assert.equal(merged.invalid, undefined);
    assert.equal(merged.retryOf, null);
    assert.equal(merged.resumeOf, base.id);
    assert.equal(merged.baseRunId, base.id);
    assert.equal(merged.targets[0].status, 'done');
    assert.equal(merged.summary.evaluated, 1);
    assert.equal(merged.targets[0].probes.length, 56, '最终探针集合=原全集');
    assert.equal(merged.targets[0].grade !== 'n/a', true, '合并 run 必须给出等级');
    assert.ok(merged.targets[0].axes && Number.isFinite(merged.targets[0].axes.capability), JSON.stringify(merged.targets[0].axes));
    assert.ok(Number.isFinite(merged.targets[0].axes.overall));
    assert.equal(merged.summary.rank.length, 1, '合并 run 正常进入排名');
    assert.equal(merged.summary.rank[0].key, 'alpha::alpha/fast');

    // 56 个旧探针全是失败候选；全部重新执行，没有旧成功可复用。
    assert.equal(merged.reusedProbes, 0);
    assert.equal(merged.newProbes, 56);
    assert.equal(merged.retryAttempts, 56);
    assert.equal(merged.targets[0].probes.every((p) => p.reused !== true), true);
    const stillFailed = merged.targets[0].probes.filter((p) => p.case === 'json-strict');
    assert.equal(stillFailed.length, 1);
    assert.ok(stillFailed[0].score < 1, 'json-strict 仍应未满分');
    assert.equal(stillFailed[0].failureClass, 'model', '剩余失败是模型输出失败，不是 invalidating');
    assert.equal(merged.failureSummary.byClass.model >= 1, true);
    assert.equal(merged.failureSummary.byClass.infra, 0);
    assert.equal(merged.failureSummary.invalid, false);
    assert.equal(merged.failureSummary.checked, 56);
    assert.equal(merged.summary.baseRunId, base.id);
    assert.equal(merged.summary.retryAttempts, 56);
  });
});

test('P0-2：部分续跑只重跑 2 个失败探针；成功探针保留；counts/cost/truncation 仅计新增；retryOf 诊断仍不产出等级', async () => {
  await withTempStore(async (store) => {
    const pricing = { 'alpha::alpha/fast': { input: 1, output: 1, currency: 'CNY' } };
    const options = {
      suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 5000, budgetRequests: 50,
      codeSeed: 7, retry: 0, preflight: false, circuitBreaker: false, pricing,
    };
    const fake = benefit({ codeSeed: 7 });
    // 基线：仅 truncate（maxTokens=24）与 stop-seq（带 stop 选项）失败，其余 3 个成功。
    const baseLlm = {
      ...fake.llm,
      stream: async function* (opts) {
        if (opts.maxTokens === 24 || (Array.isArray(opts.stop) && opts.stop.length)) { yield transportFailure(); return; }
        yield* fake.llm.stream(opts);
      },
    };
    const baseRunner = createRunner({ llm: baseLlm, get: () => undefined }, store);
    const baseStarted = await baseRunner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options });
    const base = await waitRun(baseRunner, baseStarted.id);
    assert.equal(base.status, 'invalid', JSON.stringify(base.issues));
    assert.equal(base.targets[0].probes.length, 5);
    assert.equal(base.failureSummary.byClass.infra, 2);
    assert.equal(base.failureSummary.byClass.none, 3);
    const baseCalls = base.counts.calls;

    const resumeRunner = createRunner({ llm: fake.llm, get: () => undefined }, store);
    const resumedStarted = await resumeRunner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: base.options,
      resumeOf: base.id,
    });
    const merged = await waitRun(resumeRunner, resumedStarted.id);
    assert.equal(merged.status, 'done', JSON.stringify(merged.issues));
    assert.equal(merged.targets[0].probes.length, 5, '5 个探针 = 3 复用 + 2 重跑');
    const reused = merged.targets[0].probes.filter((p) => p.reused === true);
    const fresh = merged.targets[0].probes.filter((p) => p.reused !== true);
    assert.equal(reused.length, 3);
    assert.equal(fresh.length, 2);
    assert.deepEqual(reused.map((p) => p.label).sort(), ['cancel-mid-stream', 'effort:off', 'json#1'].sort());
    assert.deepEqual(fresh.map((p) => p.label).sort(), ['stop-seq', 'truncate'].sort());
    assert.equal(reused.every((p) => p.reusedFrom === base.id), true);
    // 复用 json 探针时 discipline[] 必须一并带回（否则稳定性分母/精确率会缺样本）。
    assert.equal(merged.targets[0].discipline.length, 1);
    assert.equal(merged.targets[0].discipline[0].exact, true);
    assert.equal(merged.targets[0].discipline[0].ok, true);
    assert.equal(merged.reusedProbes, 3);
    assert.equal(merged.newProbes, 2);
    assert.equal(merged.retryAttempts, 2);
    // 只重发 2 个失败探针，不重发成功的 3 个。
    assert.equal(merged.counts.calls, 2);
    assert.ok(baseCalls > 2);
    // 增量 token 与成本只算新探针。
    const sumIn = fresh.reduce((sum, p) => sum + (p.inputTokens ?? 0), 0);
    const sumOut = fresh.reduce((sum, p) => sum + (p.outputTokens ?? 0), 0);
    assert.equal(merged.counts.tokensIn, sumIn);
    assert.equal(merged.counts.tokensOut, sumOut);
    const price = priceFor(normalizePricing(options.pricing), 'alpha', 'alpha/fast');
    const expectedCost = fresh.reduce((sum, p) => sum + (probeCost(p, price) ?? 0), 0);
    assert.ok(Math.abs(merged.cost.total - expectedCost) < 1e-5, `${merged.cost.total} vs ${expectedCost}`);
    assert.ok(merged.cost.total > 0);
    // 非预期截断只统计新执行探针（truncate 按设计豁免；reused 的 json/cancel/effort 不计入）。
    assert.equal(merged.summary.truncation.checked, 1);
    assert.equal(merged.summary.truncation.truncated, 0);
    // 合并后有完整轴/等级/排名，且不再有 invalid。
    assert.equal(merged.invalid, undefined);
    assert.equal(merged.retryAttempts, 2);
    assert.ok(merged.targets[0].axes && Number.isFinite(merged.targets[0].axes.stability));
    assert.ok(Number.isFinite(merged.targets[0].axes.overall));
    assert.notEqual(merged.targets[0].grade, 'n/a');
    assert.equal(merged.summary.rank.length, 1);
    assert.equal(merged.failureSummary.invalidating, 0);

    // retryOf 仍是“仅重跑诊断”：只跑失败子集、无 axes/grade、不计分。
    const diagRunner = createRunner({ llm: fake.llm, get: () => undefined }, store);
    const diagStarted = await diagRunner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: base.options, retryOf: base.id });
    const diag = await waitRun(diagRunner, diagStarted.id);
    assert.equal(diag.status, 'partial', JSON.stringify(diag.issues));
    assert.equal(diag.retryOf, base.id);
    assert.equal(diag.targets[0].probes.length, 2);
    assert.equal(diag.targets[0].axes.overall, null);
    assert.equal(diag.targets[0].grade, 'n/a');
    assert.equal(diag.summary.rank.length, 0);
    assert.equal(diag.reusedProbes, 0);
    assert.equal(diag.newProbes, 2);
    assert.equal(diag.retryAttempts, 2);
    // 诊断记录不能直接当作续跑来源。
    await assert.rejects(
      () => diagRunner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: base.options, resumeOf: diag.id }),
      /仅重跑诊断/,
    );
  });
});

test('P0-2：preflight 失败、只有 preflight 探针的 invalid run 也能续跑补齐全量并出分', async () => {
  await withTempStore(async (store) => {
    const options = { suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 5000, budgetRequests: 50, codeSeed: 7, retry: 0 };
    const fake = benefit({ codeSeed: 7 });
    const deadLlm = { ...fake.llm, stream: async function* () { yield transportFailure(); } };
    const baseRunner = createRunner({ llm: deadLlm, get: () => undefined }, store);
    const baseStarted = await baseRunner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options });
    const base = await waitRun(baseRunner, baseStarted.id);
    assert.equal(base.status, 'invalid', JSON.stringify(base.issues));
    assert.equal(base.targets[0].probes.length, 1);
    assert.equal(base.targets[0].probes[0].suite, 'preflight');

    const resumeRunner = createRunner({ llm: fake.llm, get: () => undefined }, store);
    const resumedStarted = await resumeRunner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: base.options,
      resumeOf: base.id,
    });
    const merged = await waitRun(resumeRunner, resumedStarted.id);
    assert.equal(merged.status, 'done', JSON.stringify(merged.issues));
    assert.equal(merged.targets[0].probes.length, 6, 'preflight 1 + stability 5');
    assert.equal(merged.targets[0].probes.filter((p) => p.suite === 'preflight').length, 1);
    assert.equal(merged.targets[0].probes.filter((p) => p.suite === 'stability').length, 5);
    assert.equal(merged.reusedProbes, 0);
    assert.equal(merged.newProbes, 5, '缺失的 5 个套件探针全部补跑');
    assert.equal(merged.retryAttempts, 0, '缺失探针不算重试，preflight 不算探针');
    assert.equal(merged.counts.calls, 6, 'preflight 1 + stability 5');
    assert.ok(merged.targets[0].axes && Number.isFinite(merged.targets[0].axes.stability));
    assert.equal(merged.summary.rank.length, 1);
    assert.equal(merged.baseRunId, base.id);
  });
});
