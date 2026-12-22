/**
 * P0 回归：分数可比性（速度池过滤、decode 截断、scoreProfile）与隐私底线（脱敏、summary-only），
 * 以及顺手修复的 cancel 路由边界与 stabilityScore 边界。
 * 离线运行：node test/p0.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore, toCsv } from '../lib/store.js';
import { DEFAULT_OPTIONS, PERF_PROFILE, SCORE_PROFILE, stabilityScore, summarizeRun, targetMetrics } from '../lib/bench.js';
import { resolveOptions } from '../lib/run.js';
import { redactSecrets } from '../lib/redact.js';
import { summarizeProbe } from '../lib/engine.js';
import { toMarkdown, toHtml } from '../lib/report.js';
import { run as runPerf } from '../lib/suites/perf.js';
import { registerWeb } from '../lib/web.js';
import { applyAdvanced } from '../lib/analyze.js';

let passed = 0;
const pending = [];
const check = (name, fn) => {
  pending.push((async () => {
    try { await fn(); passed += 1; console.log('  ok  ' + name); } catch (error) { console.error('FAIL  ' + name + ': ' + error.message); process.exitCode = 1; }
  })());
};

const freshStore = () => {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-p0-'));
  process.env.DSH_MODEL_BENCH_ROOT = root;
  return { root, store: new RunStore(process.env, { keepRuns: 20 }) };
};

const mkTarget = (over = {}) => ({
  key: 'p::m', provider: 'p', model: 'm', effort: 'high', status: 'done',
  perf: { decodeTps: 100, prefillTTFT: { S: 1000 }, reasoning: { reported: true } },
  capability: { score: 90 }, stability: { score: 100 },
  ...over,
});

const mkRun = (id, targets, over = {}) => ({
  id, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE,
  options: { parallelTargets: 1 }, targets, ...over,
});

check('speed pool excludes partial and ttftUnstable history targets, and requires matching scoreProfile', () => {
  const valid = Array.from({ length: 8 }, (_, i) => mkRun('h' + i, [mkTarget({
    perf: { decodeTps: 100 + i * 10, prefillTTFT: { S: 1000 - i * 10 }, reasoning: { reported: true } },
  })]));
  const polluted = [
    ...valid,
    mkRun('partial', [mkTarget({ status: 'partial', perf: { decodeTps: 9999, prefillTTFT: { S: 1 }, reasoning: { reported: true } } })]),
    mkRun('unstable', [mkTarget({ perf: { decodeTps: 9999, prefillTTFT: { S: 1 }, reasoning: { reported: true }, ttftUnstable: true } })]),
  ];
  const a = mkTarget({ perf: { decodeTps: 120, prefillTTFT: { S: 500 }, reasoning: { reported: true } } });
  const b = mkTarget({ perf: { decodeTps: 120, prefillTTFT: { S: 500 }, reasoning: { reported: true } } });
  const cleanSummary = summarizeRun([a], { history: valid, effort: 'high' });
  const pollutedSummary = summarizeRun([b], { history: polluted, effort: 'high' });
  assert.equal(cleanSummary.speedPool.tpsSamples, 8);
  assert.equal(pollutedSummary.speedPool.tpsSamples, 8, 'partial/unstable targets must not add samples');
  assert.equal(pollutedSummary.speedPool.runs, 8);
  assert.ok(a.axes.speed != null);
  assert.equal(a.axes.speed, b.axes.speed, 'polluted history must not change the speed score');

  const mismatch = valid.map((row) => ({ ...row, scoreProfile: 'other-score-profile' }));
  const c = mkTarget({ perf: { decodeTps: 120, prefillTTFT: { S: 500 }, reasoning: { reported: true } } });
  const mismatchSummary = summarizeRun([c], { history: mismatch, effort: 'high' });
  assert.equal(mismatchSummary.speedPool.tpsSamples, 0);
  assert.equal(c.axes.speed, null);

  const legacy = valid.map((row) => { const { scoreProfile: _drop, ...rest } = row; return rest; });
  const d = mkTarget({ perf: { decodeTps: 120, prefillTTFT: { S: 500 }, reasoning: { reported: true } } });
  const legacySummary = summarizeRun([d], { history: legacy, effort: 'high' });
  assert.equal(legacySummary.speedPool.tpsSamples, 0, 'legacy history must not enter the new scoreProfile pool');
});

check('drift baseline also requires matching scoreProfile', () => {
  const histTarget = { key: 'p::m', provider: 'p', model: 'm', effort: 'high', status: 'done', capability: { score: 70 }, axes: { capability: 70 } };
  const baseHistory = [{
    id: 'old-run', status: 'done', perfProfile: PERF_PROFILE, capabilityProfile: '2026-12-cap-v3',
    scoreProfile: 'other', options: { parallelTargets: 1 }, targets: [histTarget],
  }];
  const run = {
    id: 'cur', status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, capabilityProfile: '2026-12-cap-v3',
    options: { parallelTargets: 1, effort: 'high' }, targets: [{ ...histTarget, capability: { score: 90 } }],
  };
  applyAdvanced(run, { history: baseHistory, flags: { fit: false, saturationWeights: false, autoVariance: true, drift: true } });
  assert.equal(run.targets[0].drift.previousRunId, null);
  const same = [{ ...baseHistory[0], scoreProfile: SCORE_PROFILE }];
  applyAdvanced(run, { history: same, flags: { fit: false, saturationWeights: false, autoVariance: true, drift: true } });
  assert.equal(run.targets[0].drift.previousRunId, 'old-run');
});

check('decode marks reachedTarget/truncated and targetMetrics excludes truncated or unreached samples', async () => {
  const items = [{ kind: 'decode', label: 'decode#1', probe: { metric: 'decode' }, params: {}, calls: 1 }];
  const captured = [];
  const rt = {
    options: { perfMaxTokens: 384, repeats: 1, burst: 1, privacyMode: 'standard' }, signal: undefined,
    gate: () => true, call: async () => ({}), emit: () => {},
    ask: async () => {
      const probe = { metric: 'decode', ok: true, tps: 100, ttftMs: 10, outputTokens: 300, finish: 'stop', text: '1 2 3 300' };
      captured.push(probe);
      return probe;
    },
  };
  await runPerf(rt, items);
  assert.equal(captured[0].reachedTarget, true);
  assert.equal(captured[0].truncated, false);
  captured.length = 0;
  rt.ask = async () => {
    const probe = { metric: 'decode', ok: true, tps: 999, ttftMs: 5, outputTokens: 10, finish: 'max-tokens', text: '1 2 3' };
    captured.push(probe);
    return probe;
  };
  await runPerf(rt, items);
  assert.equal(captured[0].reachedTarget, false);
  assert.equal(captured[0].truncated, true);

  const metrics = targetMetrics([
    { metric: 'decode', ok: true, tps: 100, ttftMs: 10, outputTokens: 300, reachedTarget: true, truncated: false },
    { metric: 'decode', ok: true, tps: 9999, ttftMs: 5, outputTokens: 10, reachedTarget: false, truncated: true },
    { metric: 'decode', ok: true, tps: 500, ttftMs: 5, outputTokens: 10, reachedTarget: false, truncated: false },
  ]);
  assert.equal(metrics.decodeTps, 100);
  assert.equal(metrics.decodeTtft, 10);
  assert.equal(metrics.decodeTokens, 300);
  const none = targetMetrics([{ metric: 'decode', ok: true, tps: 9999, reachedTarget: false, truncated: true }]);
  assert.equal(none.decodeTps, null);
});

check('redactSecrets masks Bearer/sk-/email/phone and balance/quota contexts', () => {
  const raw = 'Authorization: Bearer abc.def.ghi\nBearer token-123\nkey sk-abcdef123456\nmail foo@example.com phone +86 138-0013-8000\nbalance: 12.5 USD\n当前余额为 88 元\nquota=500';
  const safe = redactSecrets(raw);
  for (const secret of ['abc.def.ghi', 'token-123', 'sk-abcdef123456', 'foo@example.com', '138-0013-8000', '12.5', '88', '500']) {
    assert.equal(safe.includes(secret), false, `secret leaked: ${secret}`);
  }
  for (const marker of ['[REDACTED]', '[REDACTED_KEY]', '[REDACTED_EMAIL]', '[REDACTED_PHONE]', '[REDACTED_AMOUNT]']) {
    assert.ok(safe.includes(marker), `missing ${marker}`);
  }
  assert.equal(redactSecrets(safe), safe, 'redaction is idempotent');
});

check('summarizeProbe redacts output in standard mode and drops text/tool args in summary-only', () => {
  const raw = 'mail a@b.com phone 13800138000';
  const result = {
    ok: true, ms: 10, ttftMs: 1, firstReasonMs: null, firstToolMs: null, firstTextMs: null, chunks: 1, maxGapMs: 0,
    itlP50Ms: 1, itlP95Ms: 1, itlSamples: 1, inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0,
    reasoningTokens: 0, tps: 1, finish: 'stop', code: null, error: 'Bearer xyz', timedOut: false, reasoningChars: 0,
    toolCalls: [{ id: '1', name: 'tool', valid: true, args: { k: 'Bearer zzz' }, raw: '' }], text: raw,
  };
  const standard = summarizeProbe(result, { keepOutputChars: 1200, privacyMode: 'standard' });
  assert.ok(!standard.text.includes('a@b.com'));
  assert.ok(!standard.text.includes('13800138000'));
  assert.ok(!standard.error.includes('xyz'));
  assert.ok(!standard.toolCalls[0].args.includes('zzz'));
  assert.equal(typeof standard.charsTruncated, 'number');
  assert.equal(standard.truncated, undefined);
  const only = summarizeProbe(result, { keepOutputChars: 1200, privacyMode: 'summary-only' });
  assert.equal(only.text, '');
  assert.equal(only.charsTruncated, 0);
  assert.equal(only.toolCalls[0].args, '[summary-only]');
  const cut = summarizeProbe({ ...result, text: 'x'.repeat(50) }, { keepOutputChars: 10, privacyMode: 'standard' });
  assert.equal(cut.text.length, 10);
  assert.equal(cut.charsTruncated, 40);
});

check('store.save/toCsv/toMarkdown/toHtml redact secrets; summary-only persists no original text', () => {
  const { root, store } = freshStore();
  try {
    const makeRun = (id, privacyMode) => ({
      id, status: 'done', createdAt: '2026-12-22T10:00:00.000Z', finishedAt: '2026-12-22T10:01:00.000Z',
      options: { privacyMode, parallelTargets: 1, keepOutputChars: 1200 }, perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE,
      targets: [{
        key: 'p::m', label: 'p/m', provider: 'p', model: 'm', effort: 'default', status: 'done',
        meta: { efforts: ['low', 'high'], defaultEffort: 'high' },
        probes: [{
          suite: 'capability', label: 'x', case: 'x', ok: false, score: 0,
          note: 'note contact foo@example.com', error: 'Bearer errsecret',
          text: 'secret body foo@example.com 13800138000 balance: 98765', charsTruncated: 0,
          toolCalls: [{ id: '1', name: 'fs', valid: true, args: JSON.stringify({ key: 'sk-secret123456' }) }],
        }],
        capability: { score: 100 }, stability: { score: 100 },
        axes: { capability: 100, speed: null, stability: 100, overall: 100 }, grade: 'A',
      }],
    });
    const standard = makeRun('p0-standard', 'standard');
    store.save(standard);
    const disk = readFileSync(store.fileOf('p0-standard'), 'utf8');
    for (const secret of ['foo@example.com', '13800138000', '98765', 'errsecret', 'sk-secret123456']) {
      assert.equal(disk.includes(secret), false, `persisted secret: ${secret}`);
    }
    assert.ok(disk.includes('[REDACTED_EMAIL]'));
    assert.ok(disk.includes('[REDACTED_AMOUNT]'));
    // 摘要必须保留 speedPoolKey 依赖的声明档位/defaultEffort，否则历史池 key 与当前目标对不上。
    assert.deepEqual(store.list().find((row) => row.id === 'p0-standard').targets[0].meta, { efforts: ['low', 'high'], defaultEffort: 'high' });

    const only = makeRun('p0-only', 'summary-only');
    store.save(only);
    const saved = JSON.parse(readFileSync(store.fileOf('p0-only'), 'utf8'));
    assert.equal(saved.options.privacyMode, 'summary-only');
    assert.equal(saved.targets[0].probes[0].text, '');
    assert.equal(saved.targets[0].probes[0].charsTruncated, 0);
    assert.equal(saved.targets[0].probes[0].toolCalls[0].args, '[summary-only]');
    assert.equal(saved.targets[0].probes[0].score, 0);
    assert.ok(saved.targets[0].probes[0].note.startsWith('note contact'));

    // 导出旧/未落盘 run 时同样脱敏（probe.text 不进入 MD/HTML，note/error/CSV text 等也不得泄漏）。
    const raw = makeRun('p0-export', 'standard');
    const outputs = [toCsv(raw), toMarkdown(raw), toHtml(raw)];
    for (const output of outputs) {
      for (const secret of ['foo@example.com', '13800138000', '98765', 'errsecret', 'sk-secret123456']) {
        assert.equal(output.includes(secret), false, `export leaked: ${secret}`);
      }
      assert.ok(output.includes('[REDACTED'));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check('privacyMode defaults resolve, web cancel requires exact route length, stability boundary is explicit', async () => {
  assert.equal(DEFAULT_OPTIONS.privacyMode, 'standard');
  assert.equal(resolveOptions({}).privacyMode, 'standard');
  assert.equal(resolveOptions({ privacyMode: 'summary-only' }).privacyMode, 'summary-only');
  assert.equal(resolveOptions({ privacyMode: 'weird' }).privacyMode, 'standard');

  // stabilityScore 边界：有 JSON 纪律探针、但收尾探针全部缺失/跳过时，按 60:25 归一到 100 再扣 empty。
  const probes = [
    { metric: 'truncate', ok: true, finish: 'max-tokens', skipped: true },
    { metric: 'stop-seq', ok: true, text: 'ok', skipped: true },
    { metric: 'cancel', finish: 'aborted', skipped: true },
  ];
  const discipline = [{ ok: true, exact: true, empty: false }, { ok: false, exact: false, empty: true }];
  const st = stabilityScore(probes, discipline);
  assert.equal(st.gracefulChecked, 0);
  assert.equal(st.score, 45);
  assert.equal(st.gracefulRate, 0);
  assert.deepEqual(st.skipped.sort(), ['cancel', 'stop-seq', 'truncate']);

  let handler;
  let cancelled = 0;
  const ctx = {
    get(name) { return name === 'webServer' ? { register(route) { handler = route.handler; return () => {}; } } : undefined; },
    effect(fn) { fn(); },
  };
  registerWeb(ctx, { cancel() { cancelled += 1; return { cancelled: true }; } }, {}, {});
  assert.equal(typeof handler, 'function');
  const call = async (path) => {
    const res = {
      destroyed: false, status: null, body: '',
      writeHead(status) { this.status = status; },
      end(body) { this.body = String(body ?? ''); },
    };
    await handler({ url: '/plugins/model-bench/api' + path, method: 'POST', headers: { 'content-type': 'application/json' } }, res);
    return res;
  };
  const bad = await call('/runs/abc/cancel/extra');
  assert.equal(bad.status, 404);
  assert.equal(cancelled, 0, 'extra path segment must not trigger cancel');
  const good = await call('/runs/abc/cancel');
  assert.equal(good.status, 200);
  assert.equal(cancelled, 1);
});

await Promise.all(pending);
console.log(`\n${passed} p0 checks passed${process.exitCode ? ', SOME FAILED' : ''}`);
