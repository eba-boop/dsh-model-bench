/**
 * 任务适配推荐 / 任务类型排名 纯逻辑回归（离线、零依赖、不联网、不调用模型）。
 * 运行：node test/fit.test.mjs
 *
 * 覆盖：
 * 1) 映射表 FIT_TASKS 的结构与“维度 id 与代码真实字段一致”（能力分组来自 capabilityScore 的实际输出，性能字段来自 targetMetrics 的实际字段）；
 * 2) 适配分公式：加权和、缺席归一、缺维度跳过、全缺为 null、速度维度用历史百分位且样本不足按缺轴；
 * 3) 强项 / 短板 一句话（模板拼接）与并列取靠前；
 * 4) 排名公式：固定 run 数据下顺序稳定（并列按 key 稳定排序）、与上一名差距、最影响得分的 2 个维度；
 * 5) summarizeRun 将 fit/speedPercentiles 写进 target；attachFit 给旧记录补算且幂等、不修改 retryOf 记录。
 */
import assert from 'node:assert/strict';
import { FIT_TASKS, SPEED_METRICS, DIRECT_DIMENSIONS, DIMENSION_LABEL_KEYS, computeTargetFit, percentileOf, speedPoolsFromPeers, percentilesFor, attachFit } from '../lib/fit.js';
import { capabilityCases } from '../lib/cases.js';
import { capabilityScore, summarizeRun, targetMetrics, PERF_PROFILE, SCORE_PROFILE, MIN_SPEED_POOL } from '../lib/bench.js';
import { applyAdvanced } from '../lib/analyze.js';

let passed = 0;
const check = (name, fn) => {
  try { fn(); passed += 1; console.log('  ok  ' + name); } catch (error) { console.error('FAIL  ' + name + ': ' + error.message); process.exitCode = 1; }
};

const target = (over = {}) => ({
  key: 'p1::m-a', label: 'm-a', provider: 'p1', model: 'm-a', effort: 'high', status: 'done',
  capability: { score: 90, groups: { '代码': { score: 100 }, '代码阅读': { score: 80 }, '指令遵循': { score: 90 }, '结构化': { score: 85 }, '长上下文': { score: 70 }, '工具调用': { score: 75 }, '视觉': { score: 60 } } },
  perf: { decodeTps: 120, prefillTTFT: { S: 400, M: 500, L: 900, ZH: 600 }, itlP50Ms: 20, cacheReuse: { rate: 0.5 }, reasoning: { rate: 0.3, reported: true, tokens: 30, outputTokens: 100 } },
  stability: { score: 95 },
  ...over,
});

/* ---------- 1) 映射表结构 + 维度 id 真实性 ---------- */
check('FIT_TASKS: 8 task types in the requested order, each with weights summing to 1 and a locale key', () => {
  assert.deepEqual(FIT_TASKS.map((t) => t.id), ['write-code', 'debug-code', 'read-code', 'office', 'slides-writing', 'long-doc', 'agent-tools', 'quick-qa']);
  for (const task of FIT_TASKS) {
    assert.equal(task.labelKey, `fitTask_${task.id}`);
    const sum = Object.values(task.weights).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `${task.id} weights sum ${sum}`);
    for (const [id, w] of Object.entries(task.weights)) {
      assert.ok(Number.isFinite(w) && w > 0, `${task.id}.${id} weight`);
      assert.ok(Object.prototype.hasOwnProperty.call(DIMENSION_LABEL_KEYS, id), `dimension ${id} has a label key`);
    }
  }
});
check('FIT_TASKS: every capability-group dimension id exists in the real capabilityScore groups', () => {
  // 用真实用例跑一遍 capabilityScore（全部满分 → 每个分组都有 score），取实际分组名。
  const cases = capabilityCases({ longContextChars: 24000, codeSeed: 1 });
  const probes = cases.map((c, i) => ({ suite: 'capability', case: c.id, label: c.id, group: c.group, weight: c.weight ?? 1, ok: true, score: 1, seq: i + 1 }));
  const cap = capabilityScore(probes);
  const groups = Object.keys(cap.groups);
  const capabilityDims = new Set(Object.keys(cap.groups));
  for (const task of FIT_TASKS) {
    for (const id of Object.keys(task.weights)) {
      if (Object.prototype.hasOwnProperty.call(SPEED_METRICS, id) || Object.prototype.hasOwnProperty.call(DIRECT_DIMENSIONS, id)) continue;
      assert.ok(capabilityDims.has(id), `${task.id}: group dimension ${id} not in capabilityScore groups [${groups.join(',')}]`);
    }
  }
  // 具体要求的维度都在
  for (const id of ['代码', '代码阅读', '指令遵循', '结构化', '长上下文', '工具调用', '视觉']) assert.ok(capabilityDims.has(id), id);
});
check('FIT_TASKS: every speed/direct dimension id matches the real targetMetrics field names', () => {
  const m = targetMetrics([]);
  const has = (path) => path.split('.').reduce((cur, k) => (cur == null ? undefined : cur[k]), m) !== undefined || (() => {
    const parent = path.split('.').slice(0, -1).reduce((cur, k) => (cur == null ? undefined : cur[k]), m);
    return parent != null && path.split('.').pop() in parent;
  })();
  const realPaths = new Set(['decodeTps', 'prefillTTFT.S', 'prefillTTFT.L', 'prefillTTFT.ZH', 'itlP50Ms', 'cacheReuse.rate', 'reasoning.rate']);
  for (const [id, spec] of Object.entries(SPEED_METRICS)) {
    assert.ok(realPaths.has(spec.path), `speed dimension ${id} path ${spec.path}`);
    assert.ok(has(spec.path), `targetMetrics has ${spec.path}`);
  }
  for (const id of ['cacheReuse.rate', 'reasoning.rate']) assert.ok(has(id), `targetMetrics has ${id}`);
  // targetMetrics 实际返回里能读到这些路径的值（无探针时大多为 null，但键存在）
  assert.ok('cacheReuse' in m && 'rate' in m.cacheReuse && 'reasoning' in m && 'rate' in m.reasoning);
  assert.deepEqual(Object.keys(m.prefillTTFT), ['S', 'M', 'L', 'ZH']);
  // 映射表用到的具体维度集合与需求一致
  const used = new Set(FIT_TASKS.flatMap((t) => Object.keys(t.weights)));
  for (const id of ['代码', '代码阅读', 'reasoning.rate', '指令遵循', '结构化', 'prefillTTFT.S', 'prefillTTFT.ZH', 'prefillTTFT.L', 'itlP50Ms', 'decodeTps', '视觉', '长上下文', 'cacheReuse.rate', '工具调用', 'stability']) {
    assert.ok(used.has(id), `mapping uses ${id}`);
  }
});
check('FIT_TASKS: each requested task type maps to the intended dimension sources', () => {
  const byId = Object.fromEntries(FIT_TASKS.map((t) => [t.id, Object.keys(t.weights)]));
  assert.ok(byId['write-code'].includes('代码') && byId['write-code'].includes('decodeTps') && byId['write-code'].includes('stability'));
  assert.ok(byId['debug-code'].includes('代码') && byId['debug-code'].includes('代码阅读') && byId['debug-code'].includes('reasoning.rate'));
  assert.equal(byId['read-code'][0], '代码阅读');
  assert.ok(byId['office'].includes('指令遵循') && byId['office'].includes('结构化') && byId['office'].includes('prefillTTFT.S') && byId['office'].includes('prefillTTFT.ZH') && byId['office'].includes('itlP50Ms'));
  assert.ok(byId['slides-writing'].includes('结构化') && byId['slides-writing'].includes('指令遵循') && byId['slides-writing'].includes('decodeTps') && byId['slides-writing'].includes('视觉'));
  assert.ok(byId['long-doc'].includes('长上下文') && byId['long-doc'].includes('prefillTTFT.L') && byId['long-doc'].includes('prefillTTFT.ZH') && byId['long-doc'].includes('cacheReuse.rate'));
  assert.ok(byId['agent-tools'].includes('工具调用') && byId['agent-tools'].includes('stability'));
  assert.ok(byId['quick-qa'].includes('prefillTTFT.S') && byId['quick-qa'].includes('itlP50Ms') && byId['quick-qa'].includes('stability'));
});

/* ---------- 2) 适配分公式 ---------- */
const fullSpeed = { decodeTps: 80, 'prefillTTFT.S': 70, 'prefillTTFT.L': 60, 'prefillTTFT.ZH': 65, itlP50Ms: 75 };
check('fit score = weighted sum with all dimensions present (no renormalization drift)', () => {
  const fit = computeTargetFit(target(), { speedPercentiles: fullSpeed }).tasks;
  const by = Object.fromEntries(fit.map((x) => [x.id, x.score]));
  // write-code = 0.6*100 + 0.25*80 + 0.15*95 = 60+20+14.25=94.25 → 94.3
  assert.equal(by['write-code'], 94.3);
  // debug-code = 0.45*100 + 0.30*80 + 0.25*30(thinking rate 0.3→30) = 45+24+7.5=76.5
  assert.equal(by['debug-code'], 76.5);
  // read-code = 0.7*80 + 0.2*100 + 0.1*30 = 56+20+3=79
  assert.equal(by['read-code'], 79);
  // office = 0.30*90 + 0.25*85 + 0.15*70 + 0.10*65 + 0.20*75 = 27+21.25+10.5+6.5+15=80.25 → 80.3
  assert.equal(by['office'], 80.3);
  // slides = 0.30*85 + 0.30*90 + 0.25*80 + 0.15*60 = 25.5+27+20+9=81.5
  assert.equal(by['slides-writing'], 81.5);
  // long-doc = 0.5*70 + 0.2*60 + 0.1*65 + 0.2*50(cache 0.5→50) = 35+12+6.5+10=63.5
  assert.equal(by['long-doc'], 63.5);
  // agent-tools = 0.6*75 + 0.4*95 = 45+38=83
  assert.equal(by['agent-tools'], 83);
  // quick-qa = 0.4*70 + 0.35*75 + 0.25*95 = 28+26.25+23.75=78
  assert.equal(by['quick-qa'], 78);
});
check('missing dimensions are excluded and weights renormalize (缺席归一)', () => {
  // 没有视觉分组 + 没有速度百分位 + 没有 stability：slides 只剩 结构化0.30 + 指令遵循0.30 → 归一后取两者均值
  const t2 = target({ stability: null, perf: { reasoning: { rate: 0.3, reported: true } }, capability: { score: 90, groups: { '代码': { score: 100 }, '结构化': { score: 85 }, '指令遵循': { score: 90 } } } });
  const fit = computeTargetFit(t2, { speedPercentiles: {} }).tasks;
  const by = Object.fromEntries(fit.map((x) => [x.id, x]));
  // slides: (0.30*85+0.30*90)/0.60 = 87.5
  assert.equal(by['slides-writing'].score, 87.5);
  assert.deepEqual(by['slides-writing'].dims.map((d) => d.id), ['结构化', '指令遵循']);
  assert.deepEqual(by['slides-writing'].missing.map((m) => m.id), ['decodeTps', '视觉']);
  // decodeTps 与视觉缺席后归一化权重变为 0.5 / 0.5
  assert.deepEqual(by['slides-writing'].dims.map((d) => d.normalizedWeight), [0.5, 0.5]);
  // write-code 只剩 代码 与 stability(null) → 只有代码 100 分（decodeTps 缺席）
  assert.equal(by['write-code'].score, 100);
  assert.deepEqual(by['write-code'].missing.map((m) => m.id), ['decodeTps', 'stability']);
  assert.equal(by['write-code'].weak, null, 'single available dimension => no weakness');
  // quick-qa 只剩 itl(null)/ttft(null)/stability(null) → 全部缺席 => null
  assert.equal(by['quick-qa'].score, null);
  assert.deepEqual(by['quick-qa'].dims, []);
  // long-doc：长上下文/预填充/缓存全缺席 → null
  assert.equal(by['long-doc'].score, null);
  assert.deepEqual(by['long-doc'].missing.map((m) => m.id), ['长上下文', 'prefillTTFT.L', 'prefillTTFT.ZH', 'cacheReuse.rate']);
});
check('speed dimensions only use 0–100 history percentiles; insufficient pool => missing axis', () => {
  // 百分位公式：池内严格更差 + 并列一半
  assert.equal(percentileOf([10, 20, 30, 40, 50, 60, 70, 80], 80, false), 93.8);
  assert.equal(percentileOf([10, 20, 30, 40, 50, 60, 70, 80], 10, true), 93.8);
  assert.equal(percentileOf([10, 20, 30], 20, false), null, 'fewer than 8 samples => null');
  const pools = speedPoolsFromPeers([{ perf: { decodeTps: 100, prefillTTFT: { S: 1000, L: 5000, ZH: 3000 }, itlP50Ms: 20 } }]);
  assert.deepEqual(pools.decodeTps, [100]);
  assert.equal(percentilesFor(target(), pools, 8).decodeTps, null);
  // 只用百分位表，不能用原始吞吐/毫秒当分
  const a = computeTargetFit(target({ perf: { decodeTps: 9999 } }), { speedPercentiles: { decodeTps: 0 } }).tasks.find((x) => x.id === 'write-code').score;
  assert.equal(a, 74.3, 'raw decodeTps=9999 is ignored; percentile 0 is used (60 + 0 + 14.25 = 74.25 → 74.3)');
});
check('reasoning.rate not reported => treated as missing (not 0%)', () => {
  const t2 = target({ perf: { reasoning: { rate: 0, reported: false } } });
  const fit = computeTargetFit(t2, { speedPercentiles: fullSpeed }).tasks.find((x) => x.id === 'read-code');
  // 代码阅读 0.7*80 + 代码 0.2*100 = 56+20=76 / 0.9 = 84.444 → 84.4
  assert.equal(fit.score, 84.4);
  assert.deepEqual(fit.missing.map((m) => m.id), ['reasoning.rate']);
});
check('cacheReuse 0 is a valid value (not missing)', () => {
  const t2 = target({ perf: { cacheReuse: { rate: 0 } } });
  const fit = computeTargetFit(t2, { speedPercentiles: {} }).tasks.find((x) => x.id === 'long-doc');
  // 长上下文 0.5*70 + 缓存 0.2*0 = 35 / 0.7 = 50
  assert.equal(fit.score, 50);
  assert.deepEqual(fit.missing.map((m) => m.id), ['prefillTTFT.L', 'prefillTTFT.ZH']);
});

/* ---------- 3) 强项/短板/最影响维度 ---------- */
check('strong/weak sentences are template-based; ties pick the earlier table entry', () => {
  const t2 = target({ capability: { score: 90, groups: { '代码': { score: 80 }, '代码阅读': { score: 80 } } }, stability: { score: 80 }, perf: { reasoning: { rate: 0.8, reported: true } } });
  const fit = computeTargetFit(t2, { speedPercentiles: {} }).tasks;
  const dbg = fit.find((x) => x.id === 'debug-code');
  // 三者 80 / 80 / 80 → 并列取表中最靠前：代码为强项、代码阅读为短板…… 但 weak 取严格更小，全部并列时 weak 也是第一个（与 strong 相同）。
  assert.equal(dbg.score, 80);
  assert.equal(dbg.strong.id, '代码');
  assert.ok(dbg.weak === null || dbg.weak.id === '代码', 'all ties keep the first table entry');
  const multi = fit.find((x) => x.id === 'write-code');
  assert.equal(multi.strong.id, '代码'); // 80 vs stability 80 vs decode missing: tie → first
  // 正常差异：office 中最高的严格更大项
  const t3 = target({ capability: { score: 90, groups: { '指令遵循': { score: 95 }, '结构化': { score: 70 } } }, stability: { score: 88 }, perf: {} });
  const office = computeTargetFit(t3, { speedPercentiles: {} }).tasks.find((x) => x.id === 'office');
  assert.equal(office.strong.id, '指令遵循');
  assert.equal(office.weak.id, '结构化');
  assert.equal(office.strong.score, 95);
  assert.equal(office.weak.score, 70);
});
check('drivers: top-2 by contribution (normalizedWeight × score), deterministic tie-break', () => {
  const fit = computeTargetFit(target(), { speedPercentiles: fullSpeed }).tasks.find((x) => x.id === 'office');
  // office: 指令遵循 0.30*90=27, 结构化 0.25*85=21.25, prefillTTFT.S 0.15*70=10.5, prefillTTFT.ZH 0.10*65=6.5, itlP50Ms 0.20*75=15 → top2 = 指令遵循、结构化
  assert.deepEqual(fit.drivers.map((d) => d.id), ['指令遵循', '结构化']);
  assert.equal(fit.drivers[0].contribution, 27);
  assert.equal(fit.drivers[0].normalizedWeight, 0.3);
  for (const d of fit.dims) assert.ok(Object.values(DIMENSION_LABEL_KEYS).includes(d.labelKey), `labelKey ${d.labelKey}`);
});

/* ---------- 4) 排名公式（固定 run 数据，顺序稳定） ---------- */
const rankFixture = {
  id: 'run-rank', status: 'done', perfProfile: PERF_PROFILE, options: { parallelTargets: 1, effort: 'high' },
  targets: [
    { key: 'p1::m-a', label: 'Model A', provider: 'p1', model: 'm-a', effort: 'high', status: 'done', stability: { score: 98 }, perf: { decodeTps: 200, reasoning: { rate: 0.5, reported: true } }, capability: { groups: { '代码': { score: 100 }, '代码阅读': { score: 70 } } } },
    { key: 'p1::m-b', label: 'Model B', provider: 'p1', model: 'm-b', effort: 'high', status: 'done', stability: { score: 90 }, perf: { decodeTps: 150, reasoning: { rate: 0.5, reported: true } }, capability: { groups: { '代码': { score: 70 }, '代码阅读': { score: 100 } } } },
    { key: 'p1::m-c', label: 'Model C', provider: 'p1', model: 'm-c', effort: 'high', status: 'done', stability: { score: 90 }, perf: { decodeTps: 100, reasoning: { rate: 0.5, reported: true } }, capability: { groups: { '代码': { score: 70 }, '代码阅读': { score: 100 } } } },
  ],
};
// 排名公式（与服务端 fit.js / 客户端 rankFit 同一口径）：分数降序，并列按 key 字典序，gaps = 上一名分数 − 本名分数。
function rank(targets, taskId) {
  const rows = [];
  for (const t of targets) {
    const fit = t.fit.tasks.find((x) => x.id === taskId);
    if (!fit || fit.score == null) continue;
    const dims = fit.dims.slice().sort((a, b) => (b.contribution ?? 0) - (a.contribution ?? 0) || (b.normalizedWeight ?? 0) - (a.normalizedWeight ?? 0));
    rows.push({ key: t.key, label: t.label, score: fit.score, drivers: dims.slice(0, 2).map((d) => d.id) });
  }
  rows.sort((a, b) => (b.score - a.score) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  let prev = null;
  return rows.map((r) => { const gap = prev == null ? null : Math.round((prev.score - r.score) * 10) / 10; prev = r; return { ...r, gap }; });
}
check('task rankings over fixed run fixtures are deterministic (write-code vs read-code reorder by mapping)', () => {
  for (const t of rankFixture.targets) t.fit = computeTargetFit(t, { speedPercentiles: { decodeTps: null } });
  const write = rank(rankFixture.targets, 'write-code');
  // write: decode 缺席 → 缺席归一：A=(0.6*100+0.15*98)/0.75=74.7/0.75=99.6，B=C=(0.6*70+0.15*90)/0.75=55.5/0.75=74.0（并列按 key）
  assert.deepEqual(write.map((r) => [r.key, r.score]), [['p1::m-a', 99.6], ['p1::m-b', 74], ['p1::m-c', 74]]);
  assert.equal(write[0].gap, null);
  assert.equal(write[1].gap, 25.6);
  assert.equal(write[2].gap, 0);
  // read-code: B/C = 0.7*100+0.2*70+0.1*50 = 70+14+5=89；A = 0.7*70+0.2*100+0.1*50 = 49+20+5=74
  const read = rank(rankFixture.targets, 'read-code');
  assert.deepEqual(read.map((r) => [r.key, r.score]), [['p1::m-b', 89], ['p1::m-c', 89], ['p1::m-a', 74]]);
  assert.equal(read[1].gap, 0);
  assert.equal(read[2].gap, 15);
  // stable across input permutations
  const rev = rank(rankFixture.targets.slice().reverse(), 'read-code');
  assert.deepEqual(rev.map((r) => r.key), read.map((r) => r.key));
  // drivers for write-code A: 代码 contribution 60, stability 14.7
  assert.deepEqual(write[0].drivers, ['代码', 'stability']);
  // agents for B: 工具调用 group missing → only stability 90 → score 90 (single dim)
  const agents = rank(rankFixture.targets, 'agent-tools');
  assert.deepEqual(agents.map((r) => [r.key, r.score]), [['p1::m-a', 98], ['p1::m-b', 90], ['p1::m-c', 90]]);
});

/* ---------- 5) 与 summarizeRun / attachFit 集成 ---------- */
check('summarizeRun computes fit + speedPercentiles with the same history pool (insufficient pool => null speed dims)', () => {
  const hist = Array.from({ length: 8 }, (_, i) => ({
    id: 'h' + i, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1 },
    targets: [{ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'high', perf: { decodeTps: 100 + i * 10, prefillTTFT: { S: 500 - i * 10, L: 1200 - i * 10, ZH: 700 - i * 10 }, itlP50Ms: 30 - i, reasoning: { rate: 0.3, reported: true } } }],
  }));
  const t = target();
  const run = { id: 'fit-run', status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1, effort: 'high' }, targets: [t] };
  const s = summarizeRun([t], { history: hist, effort: 'high' });
  run.summary = s;
  applyAdvanced(run, { history: hist });
  assert.equal(s.speedPool.tpsSamples, 8);
  assert.ok(t.speedPercentiles && Object.keys(t.speedPercentiles).length === 5);
  // decodeTps 120 vs pool 100..170 → worse = 2 (100,110), ties=1 (120) → (2+0.5)/8*100=31.3
  assert.equal(t.speedPercentiles.decodeTps, 31.3);
  assert.equal(t.speedPercentiles['prefillTTFT.S'], 100, '400ms is the fastest (invert)');
  assert.ok(t.fit && Array.isArray(t.fit.tasks) && t.fit.tasks.length === 8);
  // write-code = 0.6*100 + 0.25*31.3 + 0.15*95 = 60 + 7.825 + 14.25 = 82.075 → 82.1
  assert.equal(t.fit.tasks.find((x) => x.id === 'write-code').score, 82.1);
  // 历史不足 8：所有速度维度为 null，write-code 只剩 代码 + stability
  const t2 = target();
  const run2 = { id: 'fit-run-2', status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1, effort: 'high' }, targets: [t2] };
  run2.summary = summarizeRun([t2], { history: hist.slice(0, 3), effort: 'high' });
  applyAdvanced(run2, { history: hist.slice(0, 3) });
  assert.ok(Object.values(t2.speedPercentiles).every((v) => v === null));
  assert.deepEqual(t2.fit.tasks.find((x) => x.id === 'quick-qa').missing.map((m) => m.id), ['prefillTTFT.S', 'itlP50Ms']);
  // MIN_SPEED_POOL 常量自洽
  assert.equal(MIN_SPEED_POOL, 8);
});
check('attachFit backfills legacy runs without fit, is idempotent, and leaves retryOf runs untouched', () => {
  const legacy = { id: 'old-run', status: 'done', perfProfile: PERF_PROFILE, options: { parallelTargets: 1, effort: 'high' }, targets: [target()] };
  const hist = Array.from({ length: 8 }, (_, i) => ({ id: 'h' + i, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1 }, targets: [{ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'high', perf: { decodeTps: 100 + i * 10, prefillTTFT: { S: 500 - i * 10, L: 1200 - i * 10, ZH: 700 - i * 10 }, itlP50Ms: 30 - i, reasoning: { rate: 0.3, reported: true } } }] }));
  attachFit(legacy, { history: hist, perfProfile: PERF_PROFILE });
  assert.ok(legacy.targets[0].fit && legacy.targets[0].fit.tasks.length === 8);
  assert.equal(legacy.targets[0].speedPercentiles.decodeTps, 31.3);
  const snapshot = JSON.stringify(legacy.targets[0].fit);
  const again = attachFit(legacy, { history: hist.slice(0, 2), perfProfile: PERF_PROFILE });
  assert.equal(again, legacy);
  assert.equal(JSON.stringify(legacy.targets[0].fit), snapshot, 'second attachFit does not recompute');
  const retry = { id: 'r2', status: 'partial', retryOf: 'old-run', perfProfile: PERF_PROFILE, options: { parallelTargets: 1 }, targets: [target()] };
  attachFit(retry, { history: hist, perfProfile: PERF_PROFILE });
  assert.equal(retry.targets[0].fit, undefined, 'retryOf run is not given fit');
});
check('ranks are stable when the same fixture is recomputed in a different target order', () => {
  const a = rankFixture.targets.map((t) => ({ ...t, fit: computeTargetFit(t, { speedPercentiles: { decodeTps: null } }) }));
  const b = a.slice().reverse();
  for (const task of FIT_TASKS.map((t) => t.id)) {
    assert.deepEqual(rank(a, task).map((r) => r.key), rank(b, task).map((r) => r.key), task);
  }
});

console.log(`\n${passed} fit checks passed${process.exitCode ? ', SOME FAILED' : ''}`);
