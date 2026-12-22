/**
 * 任务 C 回归：进阶分析分层、默认开关、去饱和能力分、分析说明与旧记录补算。
 * 离线运行：node test/analysis.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore } from '../lib/store.js';
import { createRunner, resolveOptions } from '../lib/run.js';
import { PERF_PROFILE, SCORE_PROFILE, weightedOverall } from '../lib/bench.js';
import { CAPABILITY_PROFILE } from '../lib/cases.js';
import * as analyzeMod from '../lib/analyze.js';
import { ADVANCED_VERSION, DEFAULT_ANALYSIS_FLAGS, applyAdvanced } from '../lib/analyze.js';
import { benefit } from './fake-llm.mjs';

let passed = 0;
const pending = [];
const check = (name, fn) => {
  pending.push((async () => {
    try { await fn(); passed += 1; console.log('  ok  ' + name); } catch (error) { console.error('FAIL  ' + name + ': ' + error.message); process.exitCode = 1; }
  })());
};

const freshStore = () => {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-analysis-'));
  process.env.DSH_MODEL_BENCH_ROOT = root;
  return { root, store: new RunStore(process.env, { keepRuns: 30 }) };
};

/** 8 条同口径历史：json-strict 长期满分（饱和）；format-constraint 7/8 满分（近满分）。 */
function seedHistory(store) {
  for (let i = 0; i < 8; i += 1) {
    store.save({
      id: 'hist' + i, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, capabilityProfile: CAPABILITY_PROFILE,
      options: { parallelTargets: 1, effort: 'default' },
      targets: [{
        key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', label: 'Alpha Fast', effort: 'default', status: 'done', probes: [],
        capability: { score: 95, caseStats: [
          { id: 'json-strict', group: '结构化', scores: [1] },
          { id: 'format-constraint', group: '指令遵循', scores: [i === 7 ? 0 : 1] },
        ] },
        stability: { score: 100 },
      }],
    });
  }
}

async function runOnce(extra) {
  const { root, store } = freshStore();
  seedHistory(store);
  try {
    const fake = benefit({ codeSeed: 7, wrongCases: ['json-strict'] });
    const runner = createRunner({ llm: fake.llm, get: () => undefined }, store);
    const started = await runner.start({
      targets: [{ provider: 'alpha', model: 'alpha/fast' }],
      options: { suites: ['capability'], repeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 7, ...extra },
    });
    let run;
    for (let i = 0; i < 800; i += 1) {
      run = runner.get(started.id);
      if (run && run.status !== 'running' && run.status !== 'cancelling') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    return { run, store, runner, root };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

const scoreFromStats = (stats, weights) => {
  let wsum = 0, ssum = 0;
  for (const row of stats) {
    const scores = row.scores.filter(Number.isFinite);
    if (!scores.length) continue;
    const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
    const w = Number.isFinite(weights?.[row.id]) ? weights[row.id] : 1;
    wsum += w; ssum += w * mean;
  }
  return wsum ? Math.round((ssum / wsum) * 1000) / 10 : null;
};

function loadClientModule() {
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) { return { type: typeof type === 'function' ? type.name : type, props: props ?? {}, children }; },
    useState(init) { return [typeof init === 'function' ? init() : init, () => {}]; },
    useEffect() {}, useRef(v) { return { current: v }; }, useMemo(fn) { return fn(); }, useCallback(fn) { return fn; },
  };
  let def = null;
  const prevWindow = globalThis.window;
  globalThis.window = { __ModuleLoader__: { load(value) { def = value; } } };
  try { new Function(src)(); } finally { globalThis.window = prevWindow; }
  return def.factory((id) => { if (id === 'react') return React; throw new Error('unexpected require ' + id); });
}

function textOf(node, out = []) {
  if (node == null || node === false) return out;
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const child of node) textOf(child, out); return out; }
  if (node.children) for (const child of node.children) textOf(child, out);
  return out;
}

const zhUi = JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8')).ui;
const t = (key, params = {}) => {
  const template = zhUi[key] ?? key;
  return String(template).replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
};

check('analyze facade exposes exactly the three specified exports; core modules do not import fit/saturation directly', () => {
  assert.deepEqual(Object.keys(analyzeMod).sort(), ['ADVANCED_VERSION', 'DEFAULT_ANALYSIS_FLAGS', 'applyAdvanced']);
  assert.equal(ADVANCED_VERSION, 1);
  assert.deepEqual(DEFAULT_ANALYSIS_FLAGS, { fit: true, saturationWeights: false, autoVariance: true, drift: true });
  for (const rel of ['index.js', 'lib/run.js', 'lib/bench.js']) {
    const src = readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
    assert.equal(/from\s+['"][^'"]*(?:fit|saturation)\.js['"]/.test(src), false, `${rel} must not import fit.js or saturation.js directly`);
  }
  assert.deepEqual(resolveOptions({}).analysis, DEFAULT_ANALYSIS_FLAGS);
  assert.deepEqual(resolveOptions({ analysis: { fit: false, saturationWeights: true } }).analysis,
    { fit: false, saturationWeights: true, autoVariance: true, drift: true });
});

check('default run: advanced flags recorded; base weights drive capability/overall/rank; desaturated reference is computed but not ranked', async () => {
  const { run, root } = await runOnce({});
  try {
    assert.equal(run.status, 'done', JSON.stringify(run.issues));
    assert.equal(run.scoreProfile, SCORE_PROFILE);
    assert.equal(run.advanced.version, ADVANCED_VERSION);
    assert.deepEqual(run.advanced.flags, { fit: true, saturationWeights: false, autoVariance: true, drift: true });
    assert.ok(run.advanced.computedAt && !Number.isNaN(Date.parse(run.advanced.computedAt)));
    assert.equal(run.saturation.runsUsed, 8);
    assert.deepEqual(run.saturation.saturated, ['json-strict']);
    assert.deepEqual(run.saturation.autoVariance, ['format-constraint']);
    assert.equal(typeof run.saturation.baseWeights['json-strict'], 'number');
    assert.equal(typeof run.saturation.weights['json-strict'], 'number');
    const target = run.targets[0];
    const stats = target.capability.caseStats;
    const base = scoreFromStats(stats, run.saturation.baseWeights);
    const desat = scoreFromStats(stats, run.saturation.weights);
    assert.equal(target.capability.baseScore, base);
    assert.equal(target.capability.desaturatedScore, desat);
    assert.ok(desat > base, `desaturated reference should rise when failing saturated case is down-weighted: ${desat} vs ${base}`);
    assert.equal(target.capability.score, base, 'default capability score must use base weights');
    assert.equal(target.axes.capability, base);
    assert.equal(target.axes.overall, weightedOverall({ capability: base, speed: null, stability: null }));
    assert.equal(target.grade, target.axes.overall >= 85 ? 'A' : target.axes.overall >= 70 ? 'B' : target.axes.overall >= 55 ? 'C' : 'D');
    assert.equal(run.summary.rank[0].overall, target.axes.overall, 'rank uses base overall, not desaturated reference');
    assert.equal(target.capability.desaturatedDelta, Math.round((desat - base) * 10) / 10);
    assert.ok(target.drift && target.drift.previousRunId, 'drift compares a same-profile historical run');
    assert.equal(target.probes.find((p) => p.case === 'json-strict').weight, 2, 'default uses base weights');
    const fc = target.probes.find((p) => p.case === 'format-constraint');
    assert.equal(fc.autoSampled, true, 'near-full auto sampling stays enabled even with saturationWeights off');
    assert.equal(fc.scores.length, 2);
    assert.ok(target.fit && target.fit.tasks.length === 8, 'fit computed by applyAdvanced');
    // 分析说明面板能渲染出关键信息。
    const mod = loadClientModule();
    const html = textOf(mod.AnalysisNotePanel({ t, run })).join(' ');
    assert.match(html, /分析说明/);
    assert.match(html, /饱和题降权计入总分：关闭/);
    assert.match(html, /去饱和参考分/);
    assert.match(html, /json-strict: 2→1/);
    assert.match(html, /format-constraint/);
    assert.match(html, /对比运行/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check('saturationWeights on: adjusted weights enter capability/overall/rank and details are exposed to the panel', async () => {
  const { run, root } = await runOnce({ analysis: { saturationWeights: true } });
  try {
    assert.equal(run.status, 'done', JSON.stringify(run.issues));
    assert.equal(run.advanced.flags.saturationWeights, true);
    assert.deepEqual(run.saturation.saturated, ['json-strict']);
    const target = run.targets[0];
    const base = scoreFromStats(target.capability.caseStats, run.saturation.baseWeights);
    const desat = scoreFromStats(target.capability.caseStats, run.saturation.weights);
    assert.ok(desat > base);
    assert.equal(target.capability.score, desat, 'saturation-weighted capability score');
    assert.equal(target.capability.desaturatedScore, desat);
    assert.equal(target.axes.capability, desat);
    assert.equal(target.axes.overall, weightedOverall({ capability: desat, speed: null, stability: null }));
    assert.equal(run.summary.rank[0].overall, target.axes.overall);
    assert.equal(target.probes.find((p) => p.case === 'json-strict').weight, 1);
    assert.ok(target.probes.find((p) => p.case === 'tool-loop').weight > run.saturation.baseWeights['tool-loop']);
    const detail = run.saturation.adjustments.find((a) => a.id === 'json-strict');
    assert.deepEqual({ from: detail.from, to: detail.to }, { from: 2, to: 1 });
    const html = textOf(loadClientModule().AnalysisNotePanel({ t, run })).join(' ');
    assert.match(html, /饱和题降权计入总分：开启/);
    assert.match(html, /当前能力分与综合分采用调整后权重/);
    assert.match(html, /json-strict: 2→1/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check('autoVariance off disables near-full auto sampling even though saturation analysis still lists the case', async () => {
  const { run, root } = await runOnce({ analysis: { autoVariance: false } });
  try {
    assert.equal(run.status, 'done', JSON.stringify(run.issues));
    assert.equal(run.advanced.flags.autoVariance, false);
    assert.deepEqual(run.saturation.autoVariance, ['format-constraint']);
    const fc = run.targets[0].probes.find((p) => p.case === 'format-constraint');
    assert.equal(fc.autoSampled, undefined);
    assert.ok(!Array.isArray(fc.scores) || fc.scores.length === 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check('legacy run fixture is backfilled on runner.get() without touching probes or capability score', () => {
  const { root, store } = freshStore();
  try {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/legacy-run.json', import.meta.url), 'utf8'));
    writeFileSync(store.fileOf(fixture.id), JSON.stringify(fixture));
    const runner = createRunner({ llm: {}, get: () => undefined }, store);
    const run = runner.get(fixture.id);
    assert.ok(run);
    assert.equal(run.advanced.version, ADVANCED_VERSION);
    assert.deepEqual(run.advanced.flags, DEFAULT_ANALYSIS_FLAGS);
    assert.ok(run.advanced.computedAt);
    assert.deepEqual(run.targets[0].probes, fixture.targets[0].probes, 'raw probes unchanged');
    assert.equal(run.targets[0].capability.score, fixture.targets[0].capability.score);
    assert.deepEqual(run.targets[0].axes, fixture.targets[0].axes);
    assert.ok(run.targets[0].fit && run.targets[0].fit.tasks.length === 8);
    assert.equal(run.targets[0].capability.baseScore, 83.3);
    assert.equal(run.targets[0].capability.desaturatedScore, 83.3);
    assert.equal(run.summary.speedPool.runs, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check('analysis.fit=false and analysis.drift=false suppress those derived fields without changing core axes', async () => {
  const { run, root } = await runOnce({ analysis: { fit: false, drift: false } });
  try {
    assert.equal(run.status, 'done', JSON.stringify(run.issues));
    assert.equal(run.advanced.flags.fit, false);
    assert.equal(run.advanced.flags.drift, false);
    assert.equal(run.targets[0].fit, null);
    assert.equal(run.targets[0].drift, null);
    assert.ok(run.targets[0].axes && Number.isFinite(run.targets[0].axes.capability));
    assert.ok(run.targets[0].capability.caseStats.length > 0, 'raw per-case data still recorded');
    const html = textOf(loadClientModule().AnalysisNotePanel({ t, run })).join(' ');
    assert.match(html, /任务适配推荐：关闭/);
    assert.match(html, /能力分漂移检测：关闭/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await Promise.all(pending);
console.log(`\n${passed} analysis checks passed${process.exitCode ? ', SOME FAILED' : ''}`);
