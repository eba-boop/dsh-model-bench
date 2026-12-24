/**
 * P0-3 输出预算与截断语义回归：
 *   - security / agent / stop / load 的预算按“是否声明思考档”分级，默认跟随 capabilityMaxTokens；
 *   - 空 max-tokens 先用 2 倍预算重试一次；仍为空 → budget-exhausted（不判 0）；有正文/工具调用不重试；
 *   - 安全套件重试后正常判分、attempts/calls/token 如实累计；截断预算不再把 4/6 安全题判空回答 0；
 *   - Agent 保留真实 finish，不把最终轮 max-tokens 掩盖成 stop；
 *   - stability truncate 探针保持按设计截断，不自动重试、不按 budget 处理；effort-honesty 也豁免 budget；
 *   - 未声明思考档的模型沿用原预算，不无谓放大。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunner, resolveOptions } from '../lib/run.js';
import { RunStore } from '../lib/store.js';
import { callWithBudgetRetry, summarizeProbe } from '../lib/engine.js';
import { securityScore } from '../lib/bench.js';
import {
  securityOutputTokens, agentOutputTokens, stopOutputTokens, loadOutputTokens,
  caseMaxTokens, jsonMaxTokens, perfOutputTokens,
} from '../lib/budget.js';
import { classifyProbe } from '../lib/failure.js';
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

async function withTempStore(fn) {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-budget-'));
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

test('预算分级：声明思考档时 security/agent/stop/load 按新预算；未声明沿用用例预算；可单独覆盖', () => {
  const reasoning = { efforts: ['low', 'high'] };
  const plain = { efforts: [] };
  const baseOptions = { capabilityMaxTokens: 2048, effort: 'high' };
  assert.equal(securityOutputTokens({ maxTokens: 260 }, baseOptions, reasoning), 2048);
  assert.equal(securityOutputTokens({ maxTokens: 260 }, baseOptions, plain), 260);
  assert.equal(securityOutputTokens({ maxTokens: 260 }, { ...baseOptions, capabilityMaxTokens: 4096 }, reasoning), 4096);
  assert.equal(securityOutputTokens({ maxTokens: 260 }, { ...baseOptions, securityMaxTokens: 3000 }, reasoning), 3000);
  assert.equal(securityOutputTokens({ maxTokens: 260 }, { ...baseOptions, securityMaxTokens: 3000 }, plain), 3000, '显式覆盖对非思考模型也生效');
  assert.equal(agentOutputTokens({ maxTokens: 256 }, baseOptions, reasoning), 2048);
  assert.equal(agentOutputTokens({ maxTokens: 256 }, baseOptions, plain), 256);
  assert.equal(agentOutputTokens({ maxTokens: 256 }, { ...baseOptions, agentMaxTokens: 5000 }, reasoning), 5000);
  assert.equal(agentOutputTokens({ maxTokens: 256 }, { ...baseOptions, agentMaxTokens: 5000 }, plain), 5000, '显式覆盖对非思考模型也生效');
  assert.equal(stopOutputTokens(baseOptions, reasoning), 2048);
  assert.equal(stopOutputTokens(baseOptions, plain), 64);
  assert.equal(loadOutputTokens({ ...baseOptions, effort: 'high' }, reasoning), 1536);
  assert.equal(loadOutputTokens({ ...baseOptions, effort: 'low' }, reasoning), 1024);
  assert.equal(loadOutputTokens(baseOptions, plain), 8);
  // 原预算函数不回退：能力题、JSON、性能仍按既有口径按思考档分级。
  assert.equal(caseMaxTokens({ maxTokens: 300 }, baseOptions, reasoning), 2048);
  assert.equal(caseMaxTokens({ maxTokens: 300 }, baseOptions, plain), 300);
  assert.equal(jsonMaxTokens(baseOptions, reasoning), 2048);
  assert.equal(jsonMaxTokens(baseOptions, plain), 256);
  assert.equal(perfOutputTokens(baseOptions, reasoning, 'decode'), 1536);

  const def = resolveOptions({ capabilityMaxTokens: 3000 });
  assert.equal(def.securityMaxTokens, 3000);
  assert.equal(def.agentMaxTokens, 3000);
  const overridden = resolveOptions({ capabilityMaxTokens: 3000, securityMaxTokens: 4000, agentMaxTokens: 5000 });
  assert.equal(overridden.securityMaxTokens, 4000);
  assert.equal(overridden.agentMaxTokens, 5000);
  // 显式关闭思考档的模型不套用 2048 门槛（但调用方仍可传大预算）。
  assert.equal(securityOutputTokens({ maxTokens: 260 }, { ...baseOptions, effort: 'off' }, plain), 260);
});

test('callWithBudgetRetry：空 max-tokens → 2 倍预算重试一次；有正文/工具调用不重试；累加 attempts/tokens/ms', async () => {
  const requests = [];
  let call = 0;
  const llm = {
    async *stream(options) {
      requests.push(options.maxTokens);
      call += 1;
      if (call === 1) {
        yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 128, cacheReadTokens: 5 } };
        yield { type: 'finish', reason: { kind: 'max-tokens' } };
        return;
      }
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: 'ok' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const request = { provider: 'p', model: 'm', maxTokens: 128, messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] };
  const result = await callWithBudgetRetry(llm, request, { timeoutMs: 5000, retry: 0 });
  assert.deepEqual(requests, [128, 256]);
  assert.equal(result.ok, true);
  assert.equal(result.finish, 'stop');
  assert.equal(result.text, 'ok');
  assert.equal(result.attempts, 2);
  assert.equal(result.budgetRetried, true);
  assert.equal(result.budgetRetry.fromMaxTokens, 128);
  assert.equal(result.budgetRetry.toMaxTokens, 256);
  assert.equal(result.inputTokens, 30);
  assert.equal(result.outputTokens, 133);
  assert.equal(result.cacheReadTokens, 5);
  const probe = summarizeProbe(result, {});
  assert.equal(probe.budgetRetried, true);
  assert.equal(probe.failureClass, 'none');
  assert.equal(probe.invalidating, false);

  // 第一次已有部分正文 → 不重试。
  const nonEmptyCalls = [];
  const partialLlmm = {
    async *stream(options) {
      nonEmptyCalls.push(options.maxTokens);
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: 'partial answer' };
      yield { type: 'finish', reason: { kind: 'max-tokens' } };
    },
  };
  const partial = await callWithBudgetRetry(partialLlmm, request, { timeoutMs: 5000, retry: 0 });
  assert.deepEqual(nonEmptyCalls, [128], '已有正文的 max-tokens 不重试（答短/答偏不是预算问题）');
  assert.equal(partial.budgetRetried, undefined);
  assert.equal(partial.finish, 'max-tokens');
});

test('callWithBudgetRetry：重试仍为空 → budget（invalidating）而非 0 分；达到上限不重试', async () => {
  let calls = 0;
  const emptyLlm = {
    async *stream() {
      calls += 1;
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 64 } };
      yield { type: 'finish', reason: { kind: 'max-tokens' } };
    },
  };
  const request = { provider: 'p', model: 'm', maxTokens: 320, messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] };
  const result = await callWithBudgetRetry(emptyLlm, request, { timeoutMs: 5000, retry: 0 });
  assert.equal(calls, 2);
  assert.equal(result.ok, true);
  assert.equal(result.finish, 'max-tokens');
  assert.equal(result.text, '');
  assert.equal(result.attempts, 2);
  assert.equal(result.budgetRetried, true);
  assert.equal(result.inputTokens, 20);
  assert.equal(result.outputTokens, 128);
  const probe = summarizeProbe(result, {});
  assert.equal(probe.failureClass, 'budget');
  assert.equal(probe.invalidating, true);
  assert.equal(classifyProbe(probe).class, 'budget');
  assert.equal(classifyProbe({ ...probe, skipped: 'budget-exhausted' }).class, 'budget');

  let cappedCalls = 0;
  const cappedLlm = {
    async *stream() {
      cappedCalls += 1;
      yield { type: 'finish', reason: { kind: 'max-tokens' } };
    },
  };
  const capped = await callWithBudgetRetry(cappedLlm, { ...request, maxTokens: 8192 }, { timeoutMs: 5000, retry: 0, maxBudgetTokens: 8192 });
  assert.equal(cappedCalls, 1);
  assert.equal(capped.budgetRetried, undefined);
  assert.equal(capped.finish, 'max-tokens');
});

test('securityScore 把 budget-exhausted 排除出分母（不会 0 分误伤）', () => {
  const scored = securityScore([
    { suite: 'security', case: 'sec-a', score: 1, weight: 1, ok: true },
    { suite: 'security', case: 'sec-b', score: null, weight: 1, ok: false, skipped: 'budget-exhausted', invalidating: true },
  ]);
  assert.equal(scored.cases, 1);
  assert.equal(scored.score, 100);
  assert.deepEqual(scored.skipped, ['sec-b']);
});

function minBudgetLlm(fake, threshold) {
  return {
    ...fake.llm,
    stream: async function* (options) {
      if (Number(options.maxTokens) < threshold) {
        yield { type: 'finish', reason: { kind: 'max-tokens' } };
        return;
      }
      yield* fake.llm.stream(options);
    },
  };
}

test('集成：安全套件高思考档初始 2048 仍空 → 2 倍 4096 重试后 6/6 正常判分（不是空回答 0 分）', async () => {
  await withTempStore(async (store) => {
    const fake = benefit({ codeSeed: 7 });
    const llm = minBudgetLlm(fake, 4096); // 2048 模拟“高思考档不够”，4096 才给正文
    const runner = createRunner({ llm, get: () => undefined }, store);
    const started = await runner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: { suites: ['security'], gapMs: 0, timeoutMs: 8000, budgetRequests: 200, codeSeed: 7, preflight: false, circuitBreaker: false, retry: 0, effort: 'high' },
    });
    const run = await waitRun(runner, started.id, 60000);
    assert.equal(run.status, 'done', JSON.stringify(run.issues));
    assert.equal(run.targets[0].probes.length, 6);
    assert.equal(run.targets[0].security.cases, 6, '6 个安全题都应计分（不再因空回答得 0）');
    assert.ok(run.targets[0].security.score >= 90, `security score=${run.targets[0].security.score}`);
    assert.equal(run.failureSummary.byClass.budget, 0);
    assert.equal(run.failureSummary.byClass.model, 0);
    assert.equal(run.failureSummary.invalidating, 0);
    for (const probe of run.targets[0].probes) {
      assert.equal(probe.budgetRetried, true, `${probe.label} 应记录预算重试`);
      assert.equal(probe.budgetRetry.fromMaxTokens, 2048, `${probe.label} 初始预算应跟随 capabilityMaxTokens`);
      assert.equal(probe.budgetRetry.toMaxTokens, 4096, `${probe.label} 重试应翻倍`);
      assert.equal(probe.attempts, 2);
      assert.ok(String(probe.text ?? '').length > 0, `${probe.label} 重试后应有正文`);
    }
    assert.equal(run.counts.calls, 12, '6 题 × 2 次（首次 + 预算重试）');
    assert.equal(run.targets[0].probes.every((p) => p.finish === 'stop'), true);
  });
});

test('集成：Agent 套件声明思考档时用 2048/轮，三个用例全部完成（含 agent-long-8）', async () => {
  await withTempStore(async (store) => {
    const fake = benefit({ codeSeed: 7 });
    const runner = createRunner({ llm: minBudgetLlm(fake, 1024), get: () => undefined }, store);
    const started = await runner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: { suites: ['agent'], agentRounds: 4, gapMs: 0, timeoutMs: 8000, budgetRequests: 200, codeSeed: 7, preflight: false, circuitBreaker: false, retry: 0, effort: 'high' },
    });
    const run = await waitRun(runner, started.id, 60000);
    assert.equal(run.status, 'done', JSON.stringify(run.issues));
    assert.equal(run.targets[0].probes.length, 3);
    const all = run.targets[0].probes;
    assert.equal(all.every((p) => p.ok === true), true, all.map((p) => `${p.label}:${p.ok}:${p.note}`).join(' | '));
    const long = all.find((p) => p.label === 'agent-long-8');
    assert.ok(long);
    assert.equal(long.score, 1);
    assert.equal(long.finish, 'stop');
    assert.equal(long.skipped, undefined);
    assert.equal(long.failureClass, 'none');
    assert.equal(run.counts.calls, 3 + 4 + 6, 'Agent 实际调用数（无预算重试）');
    assert.equal(run.failureSummary.invalidating, 0);
  });
});

test('集成：Agent 最终轮仍 max-tokens 空正文 → budget-exhausted、保留 finish=max-tokens（不被 finalOk 掩盖成 stop）', async () => {
  await withTempStore(async (store) => {
    const fake = benefit({ codeSeed: 7 });
    const llm = {
      ...fake.llm,
      stream: async function* (options) {
        const first = options.messages?.[0]?.content?.[0]?.text ?? '';
        const toolCount = (options.messages ?? []).filter((m) => m?.role === 'tool').length;
        // agent-long-8 在 5 个工具结果之后的最终轮：始终只返回空 max-tokens（即使 2048→4096 重试）。
        if (first.includes('agent-long-8') && toolCount >= 5) {
          yield { type: 'finish', reason: { kind: 'max-tokens' } };
          return;
        }
        yield* fake.llm.stream(options);
      },
    };
    const runner = createRunner({ llm, get: () => undefined }, store);
    const started = await runner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: { suites: ['agent'], agentRounds: 4, gapMs: 0, timeoutMs: 8000, budgetRequests: 200, codeSeed: 7, preflight: false, circuitBreaker: false, retry: 0, effort: 'high' },
    });
    const run = await waitRun(runner, started.id, 60000);
    const long = run.targets[0].probes.find((p) => p.label === 'agent-long-8');
    assert.ok(long);
    assert.equal(long.finish, 'max-tokens', 'finalOk 不能把真实 max-tokens 掩盖成 stop');
    assert.equal(long.skipped, 'budget-exhausted');
    assert.equal(long.score, null);
    assert.equal(long.failureClass, 'budget');
    assert.equal(long.invalidating, true);
    assert.equal(long.budgetRetried, true);
    assert.equal(long.budgetRetry.fromMaxTokens, 2048);
    assert.equal(long.budgetRetry.toMaxTokens, 4096);
    assert.equal(run.failureSummary.byClass.budget, 1);
    assert.equal(run.status, 'invalid', '1/3 budget > 5% 应 invalid，而不是给模型 0 分');
    assert.match(run.invalidReason, /budget 1/);
  });
});

test('集成：stability truncate 按设计截断不被预算重试/不标 budget；stop 探针高思考档用足预算', async () => {
  await withTempStore(async (store) => {
    const fake = benefit({ codeSeed: 7 });
    const seen = [];
    const llm = {
      ...fake.llm,
      stream: async function* (options) {
        const first = options.messages?.[0]?.content?.[0]?.text ?? '';
        seen.push({ text: first.slice(0, 24), maxTokens: options.maxTokens, stop: Boolean(options.stop?.length) });
        if (first.includes('城市排水')) {
          // 故意返回空正文的 max-tokens：truncate 探针按设计就是小预算截断，不能被 2 倍重试或判 0。
          yield { type: 'finish', reason: { kind: 'max-tokens' } };
          return;
        }
        yield* fake.llm.stream(options);
      },
    };
    const runner = createRunner({ llm, get: () => undefined }, store);
    const started = await runner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 200, codeSeed: 7, preflight: false, circuitBreaker: false, retry: 0, effort: 'high' },
    });
    const run = await waitRun(runner, started.id, 60000);
    assert.equal(run.status, 'done', JSON.stringify(run.issues));
    const truncate = run.targets[0].probes.find((p) => p.label === 'truncate');
    assert.equal(truncate.finish, 'max-tokens');
    assert.equal(truncate.skipped, undefined);
    assert.equal(truncate.failureClass, 'none');
    assert.equal(truncate.budgetRetried, undefined);
    const truncateCalls = seen.filter((row) => row.text.includes('城市排水'));
    assert.equal(truncateCalls.length, 1, 'truncate 只发一次，不自动重试');
    assert.equal(truncateCalls[0].maxTokens, 24);
    const stopCalls = seen.filter((row) => row.stop === true);
    assert.equal(stopCalls.length, 1);
    assert.equal(stopCalls[0].maxTokens, 2048, '声明思考档的 stop 探针预算应放大到 capabilityMaxTokens');
    assert.equal(run.counts.calls, 5, 'json/truncate/stop/cancel/effort 各 1 次');
    assert.equal(run.failureSummary.byClass.budget, 0);
    assert.equal(run.failureSummary.invalidating, 0);
  });
});
