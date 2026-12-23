/**
 * P2 回归（node:test）：预设、价格表/费用估算/硬闸、load 与 agent 可选套件、宿主适配层/doctor 探测、方法论版本。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveOptions, createRunner, buildPlan, plannedProbes, plannedRequests } from '../lib/run.js';
import { runTarget } from '../lib/bench.js';
import { normalizePricing, priceFor, estimatePlanCost, computeRunCost } from '../lib/cost.js';
import { probeHost, getLlm, getWebServer, getConfigEditor, getAttachments, getTools } from '../lib/host.js';
import { RunStore } from '../lib/store.js';
import { benefit } from './fake-llm.mjs';

const fake = benefit();

test('presets: quick/standard/deep resolve expected plans; explicit options override preset', () => {
  const quick = resolveOptions({ preset: 'quick' });
  assert.equal(quick.preset, 'quick');
  assert.deepEqual(quick.suites, ['capability']);
  assert.equal(quick.repeats, 1);
  assert.equal(plannedProbes(quick, { efforts: [] }), 32);
  assert.equal(plannedRequests(quick, { efforts: [] }), 36);
  const standard = resolveOptions({ preset: 'standard' });
  assert.deepEqual(standard.suites, ['perf', 'capability', 'stability']);
  assert.equal(standard.repeats, 3);
  assert.equal(standard.stabilityRepeats, 4);
  assert.equal(standard.capabilityVariance, false);
  const deep = resolveOptions({ preset: 'deep' });
  assert.equal(deep.repeats, 3);
  assert.equal(deep.stabilityRepeats, 6);
  assert.equal(deep.capabilityVariance, true);
  const override = resolveOptions({ preset: 'quick', suites: ['perf'], repeats: 2, capabilityVariance: true });
  assert.deepEqual(override.suites, ['perf']);
  assert.equal(override.repeats, 2);
  assert.equal(override.capabilityVariance, true);
  assert.equal(resolveOptions({ preset: 'nope' }).preset, null);
});

test('pricing: normalization, wildcard specificity, actual run cost and plan estimate', () => {
  const pricing = normalizePricing({
    'alpha::alpha/fast': { input: 2, cacheRead: 0.5, cacheWrite: 2, output: 8, currency: 'CNY' },
    'alpha::*': { input: 1, output: 4, currency: 'CNY' },
    '*': { input: 0.5, output: 1, currency: 'USD' },
  });
  assert.equal(priceFor(pricing, 'alpha', 'alpha/fast').output, 8);
  assert.equal(priceFor(pricing, 'beta', 'beta/slow').input, 0.5);
  assert.equal(priceFor({}, 'x', 'y'), null);
  const targets = [{ key: 'alpha::alpha/fast', label: 'A', provider: 'alpha', model: 'alpha/fast', probes: [
    { suite: 'perf', inputTokens: 1000, cacheReadTokens: 200, cacheWriteTokens: 0, outputTokens: 500 },
    { suite: 'capability', inputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 100 },
  ] }, { key: 'beta::beta/slow', label: 'B', provider: 'beta', model: 'beta/slow', probes: [{ suite: 'perf', inputTokens: 1000, outputTokens: 100 }] }];
  const cost = computeRunCost(targets, pricing);
  // A: (1000*2 + 200*0.5 + 500*8 + 500*2 + 100*8) / 1e6 = (2000+100+4000+1000+800)/1e6 = 0.0079
  // B: (1000*0.5 + 100*1) / 1e6 = 0.0006；合计 0.0085 CNY（mixedCurrency true because wildcard USD）
  assert.equal(cost.currency, 'CNY');
  assert.equal(cost.mixedCurrency, true);
  assert.ok(Math.abs(cost.total - 0.0085) < 1e-9, String(cost.total));
  assert.equal(cost.byTarget.find((x) => x.key === 'beta::beta/slow').unpriced, undefined);
  assert.ok(cost.bySuite.perf > 0 && cost.bySuite.capability > 0);
  const unpriced = computeRunCost(targets, {});
  assert.equal(unpriced.total, null);
  assert.equal(unpriced.byTarget[0].unpriced, true);
  const plan = buildPlan(resolveOptions({ suites: ['perf'], repeats: 1 }), { efforts: [] });
  const estimate = estimatePlanCost(plan, { provider: 'alpha', model: 'alpha/fast' }, pricing);
  assert.ok(estimate.cost > 0 && estimate.currency === 'CNY');
  assert.equal(estimatePlanCost(plan, { provider: 'gamma', model: 'g' }, {}), null);
});

test('maxCost hard gate stops further requests, marks partial and records cost summary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-p2-cost-'));
  const prev = process.env.DSH_MODEL_BENCH_ROOT;
  process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 10 });
    const runner = createRunner({ llm: fake.llm, get: () => undefined }, store, { hostInfo: { pluginVersion: '0.2.0', hostVersion: '0.3.0-rc.4' } });
    const options = {
      suites: ['capability'], repeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 7,
      pricing: { 'alpha::alpha/fast': { input: 1000, output: 1000, cacheRead: 1000, cacheWrite: 1000, currency: 'CNY' } }, maxCost: 0.05,
    };
    const started = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options });
    let run = runner.get(started.id);
    const deadline = Date.now() + 20000;
    while (run && (run.status === 'running' || run.status === 'cancelling') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
      run = runner.get(started.id);
    }
    assert.equal(run.status, 'invalid', JSON.stringify(run.issues));
    assert.equal(run.invalid, true);
    const target = run.targets[0];
    assert.equal(target.status, 'partial', 'cost gate should stop the target early');
    assert.equal(target.capability.invalid, true, 'coverage gate marks capability invalid');
    assert.ok(target.probes.length > 0 && target.probes.length < 32, `probes=${target.probes.length}`);
    assert.ok(target.probes.every((p) => typeof p.cost === 'number' && p.cost >= 0), 'priced probes carry cost');
    assert.ok(run.issues.some((line) => line.includes('费用预算')), run.issues.join(' | '));
    assert.ok(run.cost && run.cost.total > 0 && run.cost.currency === 'CNY');
    assert.equal(run.summary.cost.total, run.cost.total);
    assert.equal(run.pluginVersion, '0.2.0');
    assert.equal(run.hostVersion, '0.3.0-rc.4');
    assert.match(run.methodologyVersion, /^2026-12-v3\/2026-12-cap-v6\/2026-12-score-v3$/);
  } finally {
    if (prev === undefined) delete process.env.DSH_MODEL_BENCH_ROOT; else process.env.DSH_MODEL_BENCH_ROOT = prev;
    rmSync(root, { recursive: true, force: true });
  }
});

test('load suite: optional plan, concurrent waves recorded and counted', async () => {
  const options = resolveOptions({ suites: ['load'], repeats: 1, loadConcurrency: 4, loadWaves: 2, gapMs: 0, timeoutMs: 5000, budgetRequests: 100 });
  assert.equal(plannedProbes(options), 1);
  assert.equal(plannedRequests(options), 8);
  const target = { key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', meta: { efforts: ['low', 'high'] } };
  const state = { signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, issues: [], targets: { [target.key]: {} } };
  const out = await runTarget({ llm: fake.llm }, target, options, state, {});
  const probe = out.probes.find((p) => p.suite === 'load' && p.metric === 'load');
  assert.ok(probe);
  assert.equal(probe.load.totalRequests, 8);
  assert.equal(probe.load.success, 8);
  assert.equal(probe.load.waveSeries.length, 2);
  assert.equal(probe.load.waveSeries[0].requests, 4);
  assert.ok(probe.load.latency.p95 >= 0);
  assert.equal(state.counts.calls, 8);
  assert.equal(probe.score, 1);
});

test('agent suite: real temp-dir tools, write/read loop and error recovery', async () => {
  const options = resolveOptions({ suites: ['agent'], repeats: 1, gapMs: 0, timeoutMs: 5000, budgetRequests: 100, agentRounds: 4 });
  assert.equal(plannedProbes(options), 3);
  assert.equal(plannedRequests(options), 16);
  const target = { key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', meta: { efforts: ['low', 'high'] } };
  const state = { signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, issues: [], targets: { [target.key]: {} } };
  const out = await runTarget({ llm: fake.llm }, target, options, state, {});
  const writeRead = out.probes.find((p) => p.case === 'agent-write-read');
  const recover = out.probes.find((p) => p.case === 'agent-recover');
  const longTask = out.probes.find((p) => p.case === 'agent-long-8');
  assert.ok(writeRead && recover);
  assert.equal(writeRead.score, 1, writeRead.why);
  assert.equal(recover.score, 1, recover.why);
  assert.ok(recover.toolTrace.some((row) => !row.ok), 'first read must fail with ENOENT');
  assert.ok(recover.toolTrace.some((row) => row.name === 'write_file' && row.ok));
  assert.ok(recover.toolTrace.some((row) => row.name === 'read_file' && row.ok && String(row.result.content).includes('recovered')));
  assert.ok(longTask && longTask.score === 1, longTask?.why);
  assert.equal(state.counts.calls, 3 + 4 + 6, 'actual calls counted (3 + 4 + 6)');
});

test('host adapter: degrades to null for missing services and probeHost reports capabilities', () => {
  assert.equal(getLlm({}), null);
  assert.equal(getWebServer({ get: () => ({}) }), null);
  assert.equal(getConfigEditor({}), null);
  assert.equal(getAttachments({}), null);
  assert.equal(getTools({}), null);
  const ctx = {
    llm: fake.llm,
    get(key) {
      return {
        webServer: { register() {} }, configEditor: { edit() {} }, attachments: { saveImage() {} }, tools: { register() {} },
        chatTemplate: '你是 DSH 助手。',
      }[key] ?? null;
    },
  };
  const info = probeHost(ctx, { version: '0.2.0', hostVersion: '0.3.0-rc.4' });
  assert.equal(info.ok, true);
  assert.equal(info.pluginVersion, '0.2.0');
  assert.equal(info.hostVersion, '0.3.0-rc.4');
  assert.equal(info.capabilities.llm.available, true);
  assert.equal(info.capabilities.llm.resolveModelInfo, true);
  assert.equal(info.capabilities.webServer.available, true);
  assert.equal(info.capabilities.chatTemplate.available, true);
  const bare = probeHost({});
  assert.equal(bare.ok, false);
  assert.equal(bare.capabilities.tools.available, false);
});
