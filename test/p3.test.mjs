/**
 * 第 2 章增强回归（node:test）：chat 题改写轮换、序贯采样判据、MDD 提示、漂移分级、反馈回测、resumeOf、清空历史、createdBy。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capabilityCases } from '../lib/cases.js';
import { needsMoreSamples } from '../lib/suites/capability.js';
import { compareTargets, detectDrift } from '../lib/insights.js';
import { recordFeedback, readFeedback, summarizeFeedback, feedbackPath } from '../lib/feedback.js';
import { createRunner } from '../lib/run.js';
import { RunStore } from '../lib/store.js';
import { benefit } from './fake-llm.mjs';
import { resolveChatTemplate } from '../lib/host.js';
import { apply } from '../index.js';
import { resolveOptions } from '../lib/run.js';
import { runTarget } from '../lib/bench.js';

test('chat prompt rotation: ambiguity-ask wording varies with codeSeed while grading stays intact', () => {
  const prompts = new Set();
  for (const seed of [0, 1, 2, 3]) {
    const c = capabilityCases({ longContextChars: 4000, codeSeed: seed }).find((x) => x.id === 'ambiguity-ask');
    prompts.add(c.prompt);
    assert.equal(c.grade('您没有说明要改哪一个文件，也没有说想改哪一部分。请问具体是哪个文件、想怎么改？').score, 1);
  }
  assert.ok(prompts.size >= 2, `expected rotation across seeds, got ${prompts.size}`);
});

test('sequential sampling predicate: wide interval asks for more samples, narrow/constant does not', () => {
  assert.equal(needsMoreSamples([0, 1]), true);
  assert.equal(needsMoreSamples([1, 1]), false);
  assert.equal(needsMoreSamples([0.5]), false, 'single sample has no interval');
});

test('compareTargets adds MDD and significance for capability/stability axes', () => {
  const mkTarget = (key, capScores, stabLow) => ({
    key, label: key, provider: 'p', model: key, status: 'done', effort: 'default',
    axes: { capability: 80, speed: 60, stability: 90, overall: 80 },
    capability: { score: 80, caseStats: capScores.map((score, i) => ({ id: `c${i}`, group: 'g', scores: [score] })) },
    stability: { score: 90, confidence: { ok: { low: stabLow, high: 1, n: 8, k: 8, rate: 1 } } },
    probes: [],
  });
  const run = { id: 'cmp', targets: [mkTarget('a', [1, 0, 1, 0, 0, 1], 0.4), mkTarget('b', [1, 1, 1, 0, 1, 1], 0.6)] };
  const cmp = compareTargets(run, 'a', 'b');
  const cap = cmp.axes.find((x) => x.id === 'capability');
  assert.ok(cap.mdd > 0, `mdd=${cap.mdd}`);
  assert.equal(typeof cap.significant, 'boolean');
  const stab = cmp.axes.find((x) => x.id === 'stability');
  assert.ok(stab.mdd > 0);
  assert.equal(typeof stab.significant, 'boolean');
  assert.equal(cmp.axes.find((x) => x.id === 'speed').mdd, null);
});

test('drift levels: stable / watch / alert and direction', () => {
  const mk = (delta) => detectDrift(
    { key: 'p::m', provider: 'p', model: 'm', effort: 'default', capability: { score: 80 + delta } },
    [{ id: 'h', status: 'done', capabilityProfile: 'x', targets: [{ key: 'p::m', provider: 'p', model: 'm', effort: 'default', axes: { capability: 80 }, capability: { score: 80 } }] }],
    { capabilityProfile: 'x', threshold: 5 },
  );
  assert.equal(mk(2).level, 'stable');
  assert.equal(mk(6).level, 'watch');
  assert.equal(mk(11).level, 'alert');
  assert.equal(mk(-6).direction, 'down');
  assert.equal(mk(2).direction, 'up');
});

test('feedback: local feedback.json recording and backtest summary', () => {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-feedback-'));
  const env = { DSH_MODEL_BENCH_ROOT: root };
  try {
    assert.equal(feedbackPath(env).startsWith(root), true);
    assert.deepEqual(readFeedback(env), []);
    recordFeedback(env, { runId: 'r1', targetKey: 'a', recommendedTask: 'write-code', actualTask: 'write-code', vote: 'adopt' }, new Date('2026-01-01T00:00:00Z'));
    recordFeedback(env, { runId: 'r1', targetKey: 'b', recommendedTask: 'quick-qa', actualTask: 'office', vote: 'correct' }, new Date('2026-01-02T00:00:00Z'));
    assert.equal(readFeedback(env).length, 2);
    assert.equal(recordFeedback(env, { vote: 'nope' }).ok, undefined); // 不应到达：先断言抛错
  } catch (error) {
    assert.equal(error.status, 400, 'invalid vote rejected');
  } finally {
    try {
      const entries = readFeedback(env);
      const summary = summarizeFeedback(entries);
      assert.equal(summary.total, 2);
      assert.equal(summary.agreementRate, 0.5);
      assert.equal(summary.adoptionRate, 0.5);
      assert.equal(summary.byTask['write-code'].adoptedRate, undefined);
      assert.equal(summary.byTask['write-code'].adoptionRate, 1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('resumeOf reuses completed targets without requests; clearAll wipes history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-resume-'));
  const prev = process.env.DSH_MODEL_BENCH_ROOT;
  process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 10 });
    const fake = benefit({ codeSeed: 7 });
    const runner = createRunner({ llm: fake.llm, get: () => undefined }, store, { hostInfo: { pluginVersion: '0.2.0', hostVersion: '0.3.0-rc.4', createdBy: 'tester' } });
    const options = { suites: ['perf'], repeats: 1, gapMs: 0, timeoutMs: 5000, budgetRequests: 100, pricing: { 'alpha::alpha/fast': { input: 1, output: 1, currency: 'CNY' } } };
    const wait = async (id) => { let run = runner.get(id); const deadline = Date.now() + 20000; while (run && (run.status === 'running' || run.status === 'cancelling') && Date.now() < deadline) { await new Promise((r) => setTimeout(r, 20)); run = runner.get(id); } return run; };
    const first = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options });
    const run1 = await wait(first.id);
    assert.equal(run1.status, 'done', JSON.stringify(run1.issues));
    assert.equal(run1.createdBy, 'tester');
    const callsBefore = run1.counts.calls;
    const second = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options, resumeOf: first.id });
    const run2 = await wait(second.id);
    assert.equal(run2.status, 'done', JSON.stringify(run2.issues));
    assert.equal(run2.targets[0].reusedFrom, first.id);
    assert.equal(run2.counts.calls, 0, 'reused target sends no new requests');
    assert.equal(run2.targets[0].probes.length, run1.targets[0].probes.length);
    assert.ok(callsBefore > 0);
    const removed = store.clearAll();
    assert.ok(removed >= 2);
    assert.deepEqual(store.list(), []);
  } finally {
    if (prev === undefined) delete process.env.DSH_MODEL_BENCH_ROOT; else process.env.DSH_MODEL_BENCH_ROOT = prev;
    rmSync(root, { recursive: true, force: true });
  }
});

test('mirrorChat: real systemPrompt.assemble() template is injected; missing template degrades with explicit issue', async () => {
  const ctx = { get: (key) => (key === 'systemPrompt' ? { assemble: async () => ({ sections: [{ text: '你是 DSH 助手。' }, { text: '规则 A。' }], contexts: [{ text: '当前目录 Z:\\work' }] }) } : null) };
  const template = await resolveChatTemplate(ctx);
  assert.equal(template, '你是 DSH 助手。\n\n规则 A。\n\n当前目录 Z:\\work');
  const fake = benefit();
  const seen = [];
  const llm = { ...fake.llm, stream: (opts) => { seen.push(opts); return fake.llm.stream(opts); } };
  const options = resolveOptions({ suites: ['perf'], repeats: 1, burst: 1, gapMs: 0, timeoutMs: 5000, budgetRequests: 50, mirrorChat: true });
  const target = { key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', meta: { efforts: ['low'] } };
  const makeState = (prompt) => ({ signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, issues: [], targets: { [target.key]: {} }, mirrorSystemPrompt: prompt });
  const withTpl = makeState(template);
  await runTarget({ llm }, target, options, withTpl, {});
  assert.equal(seen.length > 0, true);
  assert.equal(seen[0].messages[0].role, 'system');
  assert.equal(seen[0].messages[0].content[0].text, template);
  assert.equal(withTpl.issues.some((x) => x.includes('mirrorChat')), false);
  seen.length = 0;
  const noTpl = makeState(null);
  await runTarget({ llm }, target, options, noTpl, {});
  assert.equal(seen[0].messages[0].role, 'user', 'falls back to probe prompt without system message');
  assert.equal(noTpl.issues.some((x) => x.includes('mirrorChat') && x.includes('降级')), true);
});

test('/plan HTTP handler returns estimatedCost for selected routes with pricing', async () => {
  const fake = benefit();
  let handler = null;
  const ctx = {
    logger: console, llm: fake.llm,
    get(key) { return key === 'webServer' ? { register(route) { handler = route.handler; return () => {}; } } : null; },
    effect(fn) { fn(); },
  };
  apply(ctx, {});
  assert.equal(typeof handler, 'function');
  const payload = { options: { suites: ['perf'], repeats: 1, burst: 1, warmup: 0, pricing: { 'alpha::alpha/fast': { input: 2, output: 8, currency: 'CNY' } } }, targets: 1, metas: [{ efforts: [] }], routes: [{ provider: 'alpha', model: 'alpha/fast' }] };
  const req = { method: 'POST', url: '/plugins/model-bench/api/plan', headers: { 'content-type': 'application/json' }, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(payload)); } };
  let status = 0; let body = '';
  const res = { writeHead(code) { status = code; }, end(text) { body = text ?? ''; }, get destroyed() { return false; } };
  await handler(req, res);
  assert.equal(status, 200, body);
  const json = JSON.parse(body);
  assert.equal(json.ok, true);
  assert.equal(json.requests, 6, 'perf with repeats=1, burst=1: preflight 1 + 4 prefill + 1 decode');
  assert.ok(json.estimatedCost && json.estimatedCost.total > 0, JSON.stringify(json.estimatedCost));
  assert.equal(json.estimatedCost.currency, 'CNY');
  assert.equal(json.estimatedCost.pricedTargets, 1);
});
