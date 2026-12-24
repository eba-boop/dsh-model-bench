/**
 * P0 统一失败分类器回归：
 *   - DSH 内置 LLM 失败码全覆盖（54 个，0.3.0-rc.5）；
 *   - 分类只依赖 finish/code/status/response evidence，不读取 error.message；
 *   - TRANSPORT / ECONNREFUSED 等真实断连 → infra（invalidating），不再算模型 0 分；
 *   - 未知码不会被猜成模型失败，而是 unknown（invalidating）；
 *   - max-tokens 空正文 → budget（invalidating），不是模型 0 分；
 *   - preflight 在转发到完整探针前拦住死网关；连续运行期失败触发熔断；
 *   - retryOf 记录同样受 invalid 约束，不能把重跑里的断连变成 partial 或低分。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DSH_FAILURE_CODE_NAMES,
  FAILURE_CLASSES,
  classifyOutcome,
  classifyProbe,
  classifyMany,
  summarizeFailures,
  isInfraFailure,
  isInvalidatingFailure,
  isTransientFailure,
  skipReasonForClass,
} from '../lib/failure.js';
import { summarizeProbe, callOnce } from '../lib/engine.js';
import { createCircuitBreaker, observeCircuitBreaker, circuitSnapshot } from '../lib/circuit-breaker.js';
import { createRunner } from '../lib/run.js';
import { RunStore } from '../lib/store.js';
import { benefit } from './fake-llm.mjs';

const ASYNC_TIMEOUT = 30000;

async function waitRun(runner, id, timeoutMs = ASYNC_TIMEOUT) {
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

function failingStream(base) {
  return { ...base, stream: async function* () { yield transportFailure(); } };
}

async function withTempStore(fn) {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-failure-'));
  const prev = process.env.DSH_MODEL_BENCH_ROOT;
  process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 10 });
    return await fn(store, root);
  } finally {
    if (prev === undefined) delete process.env.DSH_MODEL_BENCH_ROOT; else process.env.DSH_MODEL_BENCH_ROOT = prev;
    rmSync(root, { recursive: true, force: true });
  }
}

test('DSH 0.3.0-rc.5 的全部 54 个内置失败码都被分类且不落入 none', () => {
  assert.equal(DSH_FAILURE_CODE_NAMES.length, 54);
  assert.equal(new Set(DSH_FAILURE_CODE_NAMES).size, 54, '内置码不应重复');
  const infra = new Set(['ABORTED', 'FILES_API', 'RATE_LIMIT', 'SERVER', 'STREAM_CLOSED', 'TIMEOUT', 'TRANSPORT']);
  const model = new Set(['CONTENT_REFUSED', 'EMPTY_RESPONSE', 'INVALID_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'MALFORMED_RESPONSE']);
  const unknown = new Set(['PI_AI_ERROR', 'UNKNOWN']);
  for (const code of DSH_FAILURE_CODE_NAMES) {
    const a = classifyOutcome({ ok: false, finish: 'error', code });
    assert.ok(Object.values(FAILURE_CLASSES).includes(a.class), `${code} 的 class 非法: ${a.class}`);
    assert.notEqual(a.class, 'none', `${code} 不能是 none`);
    if (infra.has(code)) assert.equal(a.class, 'infra', `${code} 应为 infra`);
    else if (model.has(code)) assert.equal(a.class, 'model', `${code} 应为 model`);
    else if (unknown.has(code)) assert.equal(a.class, 'unknown', `${code} 应为 unknown`);
    else assert.equal(a.class, 'config', `${code} 应为 config`);
    assert.ok(a.reason && typeof a.reason === 'string', `${code} 缺 reason`);
    assert.equal(a.invalidating, infra.has(code) || unknown.has(code) || a.class === 'config', `${code} invalidating 不对`);
  }
});

test('分类不读取 error.message：TRANSPORT 码 + 任意文案都是 infra，UNKNOWN 码 + ECONNREFUSED 文案不冒充 infra', () => {
  const transport = classifyProbe({ ok: false, finish: 'error', code: 'TRANSPORT', error: 'everything is fine' });
  assert.equal(transport.class, 'infra');
  assert.equal(transport.reason, 'transport');
  assert.equal(transport.retryable, true);
  assert.equal(transport.invalidating, true);

  const unknownWithConnText = classifyProbe({ ok: false, finish: 'error', code: 'UNKNOWN', error: 'Connection error.: connect ECONNREFUSED 127.0.0.1:3425' });
  assert.equal(unknownWithConnText.class, 'unknown', '未知码不应靠 message 猜成 infra，但仍是 invalidating');
  assert.equal(unknownWithConnText.invalidating, true);

  const legacyFormat = classifyProbe({ ok: false, finish: 'error', code: 'FORMAT', error: 'bad format' });
  assert.equal(legacyFormat.class, 'unknown');
  assert.equal(isInfraFailure({ ok: false, code: 'FORMAT', error: 'bad format' }), false);
  assert.equal(isInvalidatingFailure({ ok: false, code: 'FORMAT', error: 'bad format' }), true);
});

test('HTTP status 作为结构化兜底：无 code、UNKNOWN/PI_AI_ERROR + 429/401 等按 status 分类', () => {
  assert.equal(classifyOutcome({ ok: false, finish: 'error', status: 429 }).class, 'infra');
  assert.equal(classifyOutcome({ ok: false, finish: 'error', status: 429 }).reason, 'rate-limit');
  assert.equal(classifyOutcome({ ok: false, finish: 'error', status: 429 }).retryable, true);
  assert.equal(classifyOutcome({ ok: false, finish: 'error', status: 503 }).class, 'infra');
  assert.equal(classifyOutcome({ ok: false, finish: 'error', status: 401 }).class, 'config');
  assert.equal(classifyOutcome({ ok: false, finish: 'error', status: 401 }).reason, 'auth');
  assert.equal(classifyOutcome({ ok: false, finish: 'error', status: 404 }).class, 'config');
  assert.equal(classifyOutcome({ ok: false, finish: 'error', status: 408 }).reason, 'timeout');
  assert.equal(classifyOutcome({ ok: false, finish: 'error', code: 'HTTP_429' }).class, 'infra');
  assert.equal(classifyOutcome({ ok: false, finish: 'error', code: 'HTTP_400' }).class, 'config');
  assert.equal(classifyOutcome({ ok: false, finish: 'error', code: 'PI_AI_ERROR', status: 429 }).class, 'infra');
  assert.equal(classifyOutcome({ ok: false, finish: 'error', code: 'PI_AI_ERROR', status: 401 }).class, 'config');
  // 有明确的内置码时以 code 为准（即使 status 缺失/无关）。
  assert.equal(classifyOutcome({ ok: false, finish: 'error', code: 'RATE_LIMIT', status: 429 }).class, 'infra');
});

test('超时/中止/流中断归 infra（不重试超时），模型输出类码归 model（不 invalidating）', () => {
  assert.equal(classifyOutcome({ ok: false, finish: 'timeout', timedOut: true }).class, 'infra');
  assert.equal(classifyOutcome({ ok: false, finish: 'timeout', timedOut: true }).retryable, false);
  assert.equal(classifyOutcome({ ok: false, finish: 'aborted', code: 'ABORTED' }).class, 'infra');
  assert.equal(classifyOutcome({ ok: false, finish: 'aborted', code: 'ABORTED' }).retryable, false);
  assert.equal(classifyOutcome({ ok: false, finish: 'unclosed' }).class, 'infra');
  for (const code of ['CONTENT_REFUSED', 'EMPTY_RESPONSE', 'INVALID_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'MALFORMED_RESPONSE']) {
    const a = classifyOutcome({ ok: false, finish: 'error', code });
    assert.equal(a.class, 'model', code);
    assert.equal(a.invalidating, false, `${code} 不应 invalidating`);
  }
  assert.equal(isTransientFailure({ ok: false, code: 'TRANSPORT' }), true);
  assert.equal(isTransientFailure({ ok: false, code: 'TIMEOUT', timedOut: true }), false);
  assert.equal(isTransientFailure({ ok: false, code: 'ECONNREFUSED' }), true);
});

test('预算/判分/跳过语义：max-tokens 空正文为 budget，非满分判分为 model，计划内 skip 不计入分母', () => {
  const budget = classifyProbe({ ok: true, finish: 'max-tokens', text: '', toolCalls: [], outputTokens: 320 });
  assert.equal(budget.class, 'budget');
  assert.equal(budget.invalidating, true);
  assert.equal(classifyProbe({ ok: false, finish: 'max-tokens', text: '' }).class, 'budget', 'ok=false 的空 max-tokens 也应是 budget，不是 model');
  assert.equal(classifyProbe({ ok: true, finish: 'max-tokens', text: 'some partial answer' }).class, 'none');
  // 稳定性 truncate 探针按设计 max-tokens：即使空文本也不算预算失败。
  assert.equal(classifyProbe({ ok: true, finish: 'max-tokens', text: '', metric: 'truncate' }).class, 'none');
  // preflight 只关心连通性：ok 的 max-tokens 不算失败。
  assert.equal(classifyProbe({ ok: true, finish: 'max-tokens', text: '', preflight: true }, { preflight: true }).class, 'none');

  assert.equal(classifyProbe({ ok: true, finish: 'stop', text: '', score: 0 }).class, 'model');
  assert.equal(classifyProbe({ ok: true, finish: 'stop', text: 'bad answer', score: 0 }).class, 'model');
  assert.equal(classifyProbe({ ok: true, finish: 'stop', text: 'ok', score: 1 }).class, 'none');
  // stability effort-honesty 探针覆盖 ok:true 时：预期内的 UNSUPPORTED 是 none；若底层是 TRANSPORT，仍必须是 infra。
  assert.equal(classifyProbe({ ok: true, finish: 'error', code: 'UNSUPPORTED_REASONING_EFFORT', score: 1 }).class, 'none');
  assert.equal(classifyProbe({ ok: true, finish: 'error', code: 'TRANSPORT', score: 0 }).class, 'infra');
  assert.equal(classifyProbe({ ok: true, finish: 'error', code: 'TRANSPORT', score: 0 }).invalidating, true);
  // 完成响应但 ok=false（如 agent 判分未满分）是 model，不是 unknown。
  assert.equal(classifyProbe({ ok: false, finish: 'stop', text: '', score: 0 }).class, 'model');
  assert.equal(classifyProbe({ ok: false, finish: 'stop', score: 0 }).invalidating, false);

  // 失败导致的 skip reason 继承原分类；计划内/适配器能力跳过不计 invalidating。
  assert.equal(classifyProbe({ ok: false, skipped: 'infra-error' }).class, 'infra');
  assert.equal(classifyProbe({ ok: false, skipped: 'infra-error' }).invalidating, true);
  assert.equal(classifyProbe({ ok: true, skipped: 'budget-exhausted' }).class, 'budget');
  assert.equal(classifyProbe({ ok: true, skipped: 'no-vision-modality' }).class, 'skipped');
  assert.equal(classifyProbe({ ok: true, skipped: 'adapter-unsupported-stop' }).class, 'skipped');
  assert.equal(classifyProbe({ ok: true, skipped: 'no-vision-modality' }).invalidating, false);
  assert.equal(skipReasonForClass('config'), 'config-error');
  assert.equal(skipReasonForClass('unknown'), 'unknown-error');
});

test('summarizeProbe 写入完整分类字段；TRANSPORT/ECONNREFUSED 在真实探针摘要中为 infra+invalidating+retryable', () => {
  const probe = summarizeProbe({
    ok: false, finish: 'error', code: 'TRANSPORT', error: 'Connection error.: connect ECONNREFUSED 127.0.0.1:3425',
    status: undefined, timedOut: false, chunks: 0, text: '', toolCalls: [], ms: 2, attempts: 1, retried: false,
  }, { privacyMode: 'standard' });
  assert.equal(probe.failureClass, 'infra');
  assert.equal(probe.failureReason, 'transport');
  assert.equal(probe.failureSource, 'code');
  assert.equal(probe.invalidating, true);
  assert.equal(probe.retryable, true);
  assert.equal(probe.infra, true);
  assert.equal(probe.status, null);
  // 旧字面量 TIMEOUT 仍 infra（兼容旧测试/旧记录消费方）。
  assert.equal(summarizeProbe({ ok: false, code: 'TIMEOUT', timedOut: true, status: 504, ms: 1000, text: '', toolCalls: [] }, {}).infra, true);
});

test('summarizeFailures / classifyMany 的口径', () => {
  const probes = [
    { failureClass: 'infra', invalidating: true },
    { failureClass: 'model' },
    { failureClass: 'budget', invalidating: true },
    { failureClass: 'skipped' },
    { failureClass: 'none' },
  ];
  const s = summarizeFailures(probes);
  assert.equal(s.checked, 4, 'skipped 不计 checked');
  assert.equal(s.invalidating, 2);
  assert.equal(s.byClass.infra, 1);
  assert.equal(s.byClass.model, 1);
  assert.equal(s.byClass.budget, 1);
  assert.equal(s.byClass.none, 1);
  assert.equal(s.byClass.skipped, 1);
  assert.equal(s.rate, 0.5);
  assert.equal(classifyMany([{ failureClass: 'none' }, { failureClass: 'none' }]).class, 'none');
  assert.equal(classifyMany([{ failureClass: 'model' }]).class, 'model');
  const mixed = classifyMany([{ failureClass: 'model' }, { failureClass: 'infra', invalidating: true, retryable: true }]);
  assert.equal(mixed.class, 'infra');
  assert.equal(mixed.invalidating, true);
  assert.equal(mixed.source, 'aggregate');
});

test('熔断器：连续运行期失败触发；模型失败/正常完成打断连续计数；比例阈值也能触发', () => {
  const b = createCircuitBreaker();
  assert.equal(observeCircuitBreaker(b, { failureClass: 'none' }), false);
  assert.equal(observeCircuitBreaker(b, { failureClass: 'infra' }), false);
  assert.equal(observeCircuitBreaker(b, { failureClass: 'model' }), false, 'model 失败不应累加连续运行期失败');
  assert.equal(b.consecutive, 0);
  assert.equal(observeCircuitBreaker(b, { failureClass: 'infra', label: 'a' }), false);
  assert.equal(observeCircuitBreaker(b, { failureClass: 'config', label: 'b' }), false);
  assert.equal(observeCircuitBreaker(b, { failureClass: 'unknown', label: 'c', seq: 9 }), true);
  assert.equal(b.tripped, true);
  assert.equal(b.reason, 'consecutive-runtime-failures');
  assert.equal(b.checked, 6);
  assert.equal(b.invalidating, 4);
  assert.equal(circuitSnapshot(b).tripped, true);
  assert.equal(observeCircuitBreaker(b, { failureClass: 'infra' }), false, '已熔断后不再重复触发');

  const r = createCircuitBreaker({ consecutiveThreshold: 99, minChecked: 4, rateThreshold: 0.5 });
  assert.equal(observeCircuitBreaker(r, { failureClass: 'infra' }), false);
  assert.equal(observeCircuitBreaker(r, { failureClass: 'none' }), false);
  assert.equal(observeCircuitBreaker(r, { failureClass: 'config' }), false);
  assert.equal(observeCircuitBreaker(r, { failureClass: 'infra' }), true);
  assert.equal(r.reason, 'runtime-failure-rate');
  assert.equal(r.invalidating, 3);
  assert.equal(r.checked, 4);
});

test('transport 现在会自动重试一次（旧 TRANSIENT_MESSAGE 未识别 TRANSPORT/ECONNREFUSED）', async () => {
  const fake = benefit({ codeSeed: 7 });
  let calls = 0;
  const llm = {
    ...fake.llm,
    stream: async function* (options) {
      calls += 1;
      if (calls === 1) { yield transportFailure(); return; }
      yield* fake.llm.stream(options);
    },
  };
  const result = await callOnce(llm, {
    provider: 'alpha', model: 'alpha/fast', maxTokens: 16, temperature: 0,
    messages: [{ role: 'user', content: [{ type: 'text', text: '请只回复 OK。' }] }],
  }, { timeoutMs: 5000, retry: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.equal(result.retried, true);
  assert.equal(calls, 2);
});

test('集成：网关闭死时 preflight 直接拦截 → invalid、无 D/0、无完整套件探针', async () => {
  await withTempStore(async (store) => {
    const fake = benefit({ codeSeed: 7 });
    const runner = createRunner({ llm: failingStream(fake.llm), get: () => undefined }, store);
    const started = await runner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 2000, budgetRequests: 50, retry: 0, codeSeed: 7 },
    });
    const run = await waitRun(runner, started.id);
    assert.ok(run, 'run should exist');
    assert.equal(run.status, 'invalid', JSON.stringify(run.issues));
    assert.equal(run.invalid, true);
    assert.equal(run.summary.invalid, true);
    assert.equal(run.targets[0].probes.length, 1, '只应有 preflight 探针');
    const pre = run.targets[0].probes[0];
    assert.equal(pre.suite, 'preflight');
    assert.equal(pre.failureClass, 'infra');
    assert.equal(pre.failureReason, 'transport');
    assert.equal(pre.invalidating, true);
    assert.equal(pre.retryable, true);
    assert.equal(run.targets[0].grade, 'n/a');
    assert.equal(run.targets[0].axes.capability, null);
    assert.equal(run.targets[0].capability.cases, 0);
    assert.equal(run.failureSummary.checked, 1);
    assert.equal(run.failureSummary.invalidating, 1);
    assert.equal(run.failureSummary.byClass.infra, 1);
    assert.equal(run.failureSummary.byClass.model, 0);
    assert.equal(run.failureSummary.rate, 1);
    assert.match(run.invalidReason, /infra-error-rate/);
    assert.match(run.invalidReason, /infra 1/);
    assert.equal(run.infra.errors, 1);
    assert.equal(run.infra.checked, 1);
    assert.equal(run.infra.invalid, true);
    assert.equal(run.counts.calls, 1, '只发了 preflight 一个请求');
    assert.equal(run.targets[0].probes.some((p) => p.suite === 'stability'), false);
  });
});

test('集成：运行中途连续运行期失败触发熔断并停止后续探针 → invalid、熔断快照落盘', async () => {
  await withTempStore(async (store) => {
    const fake = benefit({ codeSeed: 7 });
    let calls = 0;
    const llm = {
      ...fake.llm,
      stream: async function* (options) {
        calls += 1;
        if (calls === 1) { yield* fake.llm.stream(options); return; } // preflight 正常
        yield transportFailure();
      },
    };
    const runner = createRunner({ llm, get: () => undefined }, store);
    const started = await runner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 2000, budgetRequests: 50, retry: 0, codeSeed: 7 },
    });
    const run = await waitRun(runner, started.id);
    assert.equal(run.status, 'invalid', JSON.stringify(run.issues));
    assert.equal(run.invalid, true);
    assert.equal(run.circuitBreaker.tripped, true);
    assert.equal(run.circuitBreaker.reason, 'consecutive-runtime-failures');
    assert.equal(run.circuitBreaker.checked, 3);
    assert.equal(run.circuitBreaker.invalidating, 3);
    assert.match(run.invalidReason, /circuit-breaker/);
    assert.equal(run.targets[0].probes.filter((p) => p.suite === 'stability').length, 3, '熔断后不再执行剩余探针');
    assert.equal(calls, 4, 'preflight + 3 个失败探针');
    assert.equal(run.failureSummary.byClass.infra, 3);
    assert.equal(run.failureSummary.byClass.none, 1, 'preflight 正常完成计 none');
    assert.equal(run.failureSummary.checked, 4);
    assert.equal(run.targets[0].status, 'partial');
    assert.equal(run.targets[0].grade, 'n/a');
    assert.equal(run.targets[0].axes.capability, null);
  });
});

test('集成：AUTH/配置错误经 preflight 归类为 config、同样 invalid（不是模型 0 分）', async () => {
  await withTempStore(async (store) => {
    const fake = benefit({ codeSeed: 7 });
    const llm = {
      ...fake.llm,
      stream: async function* () {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', status: 401, message: '401 Unauthorized' } } };
      },
    };
    const runner = createRunner({ llm, get: () => undefined }, store);
    const started = await runner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 2000, budgetRequests: 50, retry: 0, codeSeed: 7 },
    });
    const run = await waitRun(runner, started.id);
    assert.equal(run.status, 'invalid', JSON.stringify(run.issues));
    assert.equal(run.targets[0].probes[0].failureClass, 'config');
    assert.equal(run.targets[0].probes[0].failureReason, 'auth');
    assert.equal(run.targets[0].probes[0].invalidating, true);
    assert.equal(run.failureSummary.byClass.config, 1);
    assert.equal(run.failureSummary.byClass.model, 0);
    assert.equal(run.targets[0].grade, 'n/a');
    assert.match(run.invalidReason, /config 1/);
    assert.equal(run.counts.calls, 1);
  });
});

test('集成：stop 探针的 UNSUPPORTED_OPTION 先覆盖 skipped 再 emit → skipped，不污染 config invalidating', async () => {
  await withTempStore(async (store) => {
    const fake = benefit({ codeSeed: 7 });
    const llm = {
      ...fake.llm,
      stream: async function* (options) {
        if (Array.isArray(options.stop) && options.stop.length) {
          yield { type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_OPTION', message: 'llm-pi-ai does not support GenerateOptions.stop' } } };
          return;
        }
        yield* fake.llm.stream(options);
      },
    };
    const runner = createRunner({ llm, get: () => undefined }, store);
    const started = await runner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 5000, budgetRequests: 50, retry: 0, codeSeed: 7 },
    });
    const run = await waitRun(runner, started.id);
    assert.equal(run.status, 'done', JSON.stringify(run.issues));
    assert.equal(run.failureSummary.byClass.config, 0, 'adapter-unsupported-stop 不应计入 config');
    assert.equal(run.failureSummary.byClass.skipped, 1);
    const stop = run.targets[0].probes.find((p) => p.label === 'stop-seq');
    assert.equal(stop.skipped, 'adapter-unsupported-stop');
    assert.equal(stop.ok, true);
    assert.equal(stop.failureClass, 'skipped');
    assert.equal(stop.invalidating, false);
    assert.equal(run.invalid, undefined, '不应因 stop 跳过而 invalid');
  });
});

test('集成：retryOf 记录里的 infra 同样 invalid，不被 partial 覆盖（旧逻辑 !retryOf 会漏掉）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-failure-retry-'));
  const prev = process.env.DSH_MODEL_BENCH_ROOT;
  process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 10 });
    const baseInit = { suites: ['capability'], repeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 7 };
    const baseFake = benefit({ codeSeed: 7, wrongCases: ['json-strict'] });
    const baseRunner = createRunner({ llm: baseFake.llm, get: () => undefined }, store);
    const baseStarted = await baseRunner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: baseInit });
    const base = await waitRun(baseRunner, baseStarted.id, 60000);
    assert.equal(base.status, 'done', JSON.stringify(base.issues));
    assert.ok(base.targets[0].probes.some((p) => p.case === 'json-strict' && p.score < 1), 'base 必须有一个可重跑的未满分探针');

    const retryFake = benefit({ codeSeed: 7 });
    const retryRunner = createRunner({ llm: failingStream(retryFake.llm), get: () => undefined }, store);
    const retryStarted = await retryRunner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: base.options, retryOf: base.id });
    const retry = await waitRun(retryRunner, retryStarted.id, 30000);
    assert.equal(retry.retryOf, base.id);
    assert.equal(retry.status, 'invalid', 'retryOf 里的 infra 必须 invalid，而不是 partial');
    assert.equal(retry.invalid, true);
    assert.equal(retry.summary.invalid, true);
    assert.match(retry.invalidReason, /infra-error-rate/);
    assert.equal(retry.targets[0].grade, 'n/a');
    assert.equal(retry.targets[0].axes.capability, null);
    assert.equal(retry.targets[0].probes.length, 1);
    assert.equal(retry.targets[0].probes[0].suite, 'preflight');
    assert.equal(retry.targets[0].probes[0].failureClass, 'infra');
  } finally {
    if (prev === undefined) delete process.env.DSH_MODEL_BENCH_ROOT; else process.env.DSH_MODEL_BENCH_ROOT = prev;
    rmSync(root, { recursive: true, force: true });
  }
});
