/**
 * lib/insights.js 离线自测：targetHistory / compareTargets / detectDrift。
 * 运行：node test/insights.test.mjs
 */
import assert from 'node:assert/strict';
import { compareTargets, detectDrift, DRIFT_CAPABILITY_THRESHOLD, targetHistory } from '../lib/insights.js';

/* ============ 夹具 ============ */

const target = (over = {}) => ({
  key: 'p1::m-a',
  label: 'm-a',
  provider: 'p1',
  model: 'm-a',
  effort: 'default',
  grade: 'B',
  axes: { capability: 80, speed: 60, stability: 90, overall: 77.5 },
  perf: { decodeTps: 42.5, prefillTTFT: { S: 120, M: 400, L: 1500 }, cacheReuse: { rate: 0.7 } },
  capability: { score: 80, cases: 10, skipped: [] },
  stability: { score: 90 },
  issues: [],
  ...over,
});

const run = (id, over = {}) => ({
  id,
  createdAt: '2026-12-01T00:00:00.000Z',
  finishedAt: '2026-12-01T00:01:00.000Z',
  status: 'done',
  perfProfile: '2026-12-v3',
  options: { effort: 'default' },
  targets: [],
  ...over,
});

/* ============ 1. 常量 ============ */

assert.equal(DRIFT_CAPABILITY_THRESHOLD, 5, 'threshold constant');

/* ============ 2. targetHistory ============ */

{
  // 顺序打乱 + 混入 running / 其它模型 / 其它渠道 / 非法条目
  const runs = [
    run('r3', {
      createdAt: '2026-12-03T00:00:00.000Z', finishedAt: '2026-12-03T00:01:00.000Z',
      targets: [target({ axes: { capability: 70, speed: 55, stability: 88, overall: 71 }, perf: { decodeTps: 51.2, prefillTTFT: { S: 99 }, cacheReuse: { rate: 0.81 } } })],
    }),
    run('r1', {
      createdAt: '2026-12-01T00:00:00.000Z', finishedAt: '2026-12-01T00:01:00.000Z',
      summary: { speedPool: { runs: 7 } },
      targets: [target({ axes: { capability: 80, speed: 60, stability: 90, overall: 77.5 } })],
    }),
    run('r-running', {
      status: 'running', finishedAt: null,
      targets: [target({ axes: { capability: 99, speed: 99, stability: 99, overall: 99 } })],
    }),
    run('r-cancelled', {
      status: 'cancelled',
      targets: [target({ axes: { capability: 99, speed: 99, stability: 99, overall: 99 } })],
    }),
    run('r-other-model', {
      createdAt: '2026-12-02T00:00:00.000Z', finishedAt: '2026-12-02T00:01:00.000Z',
      targets: [target({ key: 'p1::m-b', model: 'm-b', axes: { capability: 10, speed: 10, stability: 10, overall: 10 } })],
    }),
    run('r-other-provider', {
      createdAt: '2026-12-02T00:00:00.000Z', finishedAt: '2026-12-02T00:01:00.000Z',
      targets: [target({ key: 'p2::m-a', provider: 'p2', axes: { capability: 10, speed: 10, stability: 10, overall: 10 } })],
    }),
    null,
    'garbage',
    run('r-empty', { targets: null }),
    run('r2', {
      createdAt: '2026-12-02T00:00:00.000Z', finishedAt: '2026-12-02T00:01:00.000Z',
      summary: { speedPool: { runs: 11 } },
      targets: [target({ axes: { capability: 75, speed: 58, stability: 91, overall: 74.75 }, perf: { decodeTps: 47.3, prefillTTFT: { S: 110 }, cacheReuse: { rate: 0.75 } } })],
    }),
  ];

  const h = targetHistory(runs, { provider: 'p1', model: 'm-a' });
  assert.equal(h.provider, 'p1');
  assert.equal(h.model, 'm-a');
  assert.equal(h.effort, null);
  assert.equal(h.count, 3);
  assert.equal(h.points.length, 3);
  assert.deepEqual(h.points.map((p) => p.runId), ['r1', 'r2', 'r3'], '时间升序');
  assert.deepEqual(h.points.map((p) => p.capability), [80, 75, 70]);
  assert.deepEqual(h.points.map((p) => p.decodeTps), [42.5, 47.3, 51.2]);
  assert.deepEqual(h.points.map((p) => p.ttftS), [120, 110, 99]);
  assert.deepEqual(h.points.map((p) => p.cacheReuseRate), [0.7, 0.75, 0.81]);
  assert.deepEqual(h.points.map((p) => p.historyPoolRuns), [7, 11, null]);
  assert.deepEqual(h.points.map((p) => p.speed), [60, 58, 55]);
  assert.deepEqual(h.points.map((p) => p.stability), [90, 91, 88]);
  assert.deepEqual(h.points.map((p) => p.overall), [77.5, 74.75, 71]);
  assert.deepEqual(h.points.map((p) => p.at), [
    '2026-12-01T00:01:00.000Z', '2026-12-02T00:01:00.000Z', '2026-12-03T00:01:00.000Z',
  ]);
  assert.deepEqual(h.points[0], {
    runId: 'r1',
    at: '2026-12-01T00:01:00.000Z',
    createdAt: '2026-12-01T00:00:00.000Z',
    finishedAt: '2026-12-01T00:01:00.000Z',
    runStatus: 'done',
    effort: 'default',
    perfProfile: '2026-12-v3',
    grade: 'B',
    overall: 77.5,
    capability: 80,
    speed: 60,
    stability: 90,
    decodeTps: 42.5,
    ttftS: 120,
    cacheReuseRate: 0.7,
    historyPoolRuns: 7,
  });
  assert.deepEqual(h.profiles, ['2026-12-v3']);

  // limit：取最新 N 个且仍升序
  const lim = targetHistory(runs, { provider: 'p1', model: 'm-a', limit: 2 });
  assert.deepEqual(lim.points.map((p) => p.runId), ['r2', 'r3']);
  assert.equal(lim.count, 2);
  assert.deepEqual(lim.profiles, ['2026-12-v3']);
  // limit 大于总数 / 非正整数视为未指定
  assert.equal(targetHistory(runs, { provider: 'p1', model: 'm-a', limit: 99 }).count, 3);
  assert.equal(targetHistory(runs, { provider: 'p1', model: 'm-a', limit: 0 }).count, 3);
  assert.equal(targetHistory(runs, { provider: 'p1', model: 'm-a', limit: -1 }).count, 3);
  assert.equal(targetHistory(runs, { provider: 'p1', model: 'm-a', limit: 1.5 }).count, 3);

  // 不存在的模型 → 空结果
  const none = targetHistory(runs, { provider: 'p1', model: 'nope' });
  assert.deepEqual(none.points, []);
  assert.equal(none.count, 0);
  assert.deepEqual(none.profiles, []);
  // 空 / 非数组输入不抛错
  assert.equal(targetHistory([], { provider: 'p1', model: 'm-a' }).count, 0);
  assert.equal(targetHistory(null, { provider: 'p1', model: 'm-a' }).count, 0);
}

{
  // 同模型不同 effort：按实际生效档位筛选；target.effort 缺失时退回 run.options.effort 再退回 'default'
  const runs = [
    run('e1', {
      createdAt: '2026-12-01T00:00:00.000Z', finishedAt: '2026-12-01T00:01:00.000Z',
      options: { effort: 'high' },
      targets: [target({ effort: 'default', axes: { capability: 60, speed: 50, stability: 80, overall: 62.5 } })],
    }),
    run('e2', {
      createdAt: '2026-12-02T00:00:00.000Z', finishedAt: '2026-12-02T00:01:00.000Z',
      options: { effort: 'high' },
      targets: [target({ effort: 'high', axes: { capability: 88, speed: 40, stability: 85, overall: 75 } })],
    }),
    run('e3', {
      createdAt: '2026-12-03T00:00:00.000Z', finishedAt: '2026-12-03T00:01:00.000Z',
      options: { effort: 'high' },
      targets: [target({ effort: undefined, axes: { capability: 64, speed: 51, stability: 81, overall: 65 } })],
    }),
    run('e4', {
      createdAt: '2026-12-04T00:00:00.000Z', finishedAt: null,
      options: { effort: 'low' },
      targets: [target({ effort: null, axes: { capability: 30, speed: 30, stability: 30, overall: 30 } })],
    }),
  ];

  const high = targetHistory(runs, { provider: 'p1', model: 'm-a', effort: 'high' });
  assert.equal(high.effort, 'high');
  // e2 显式 high；e3 的 target.effort 缺省，回退 run.options.effort=high（与 bench.summarizeRun 的实际生效档位同口径）
  assert.deepEqual(high.points.map((p) => p.runId), ['e2', 'e3'], '只保留实际生效档位为 high 的点');
  assert.deepEqual(high.points.map((p) => p.effort), ['high', 'high']);

  // e1 显式 default 命中；e4 的 target.effort 为 null，回退 run.options.effort=low，不算 default
  const def = targetHistory(runs, { provider: 'p1', model: 'm-a', effort: 'default' });
  assert.deepEqual(def.points.map((p) => p.runId), ['e1'], '显式 default');
  assert.equal(def.points[0].effort, 'default');

  const low = targetHistory(runs, { provider: 'p1', model: 'm-a', effort: 'low' });
  assert.deepEqual(low.points.map((p) => p.runId), ['e4']);
  assert.equal(low.points[0].effort, 'low');

  // 不限 effort：全部同模型目标，按生效档位标注
  const all = targetHistory(runs, { provider: 'p1', model: 'm-a' });
  assert.deepEqual(all.points.map((p) => p.effort), ['default', 'high', 'high', 'low']);
}

{
  // 缺失字段 / NaN / null / Infinity 一律落 null，且不泄漏 NaN
  const runs = [
    run('m1', {
      perfProfile: null,
      finishedAt: null,
      createdAt: '2026-12-05T00:00:00.000Z',
      targets: [target({
        effort: undefined,
        grade: undefined,
        axes: { capability: NaN, speed: null, stability: Infinity, overall: undefined },
        capability: { score: NaN, cases: 1, skipped: [] },
        perf: { decodeTps: NaN, prefillTTFT: { S: undefined }, cacheReuse: { rate: Infinity } },
      })],
    }),
    run('m2', {
      perfProfile: '2026-12-v3',
      createdAt: '2026-12-06T00:00:00.000Z',
      finishedAt: '2026-12-06T00:01:00.000Z',
      targets: [target({
        axes: null,
        capability: { score: 66.6, cases: 3, skipped: [] },
        perf: null,
      })],
    }),
    run('m3', {
      perfProfile: '2026-12-v4',
      finishedAt: '2026-12-07T00:01:00.000Z',
      createdAt: '2026-12-07T00:00:00.000Z',
      options: { effort: 'high' },
      targets: [target({ effort: undefined, axes: { capability: 71.2, speed: 40, stability: 80, overall: 65 } })],
    }),
  ];

  const h = targetHistory(runs, { provider: 'p1', model: 'm-a' });
  assert.equal(h.count, 3);
  const [p1, p2, p3] = h.points;
  assert.equal(p1.runId, 'm1');
  assert.equal(p1.at, '2026-12-05T00:00:00.000Z', 'finishedAt 缺省用 createdAt');
  assert.equal(p1.effort, 'default', 'target.effort 缺省回退 default');
  for (const field of ['overall', 'capability', 'speed', 'stability', 'decodeTps', 'ttftS', 'cacheReuseRate']) {
    assert.equal(p1[field], null, `${field} 缺失为 null`);
  }
  assert.equal(p1.perfProfile, null);
  assert.equal(p1.grade, null);
  assert.equal(p1.historyPoolRuns, null);
  assert.deepEqual(h.profiles, ['2026-12-v3', '2026-12-v4'], '只看非空 perfProfile，去重保序');

  // 旧摘要无 axes 时退回 capability.score；整个 perf 为 null 时取值为 null
  assert.equal(p2.capability, 66.6);
  assert.equal(p2.decodeTps, null);
  assert.equal(p2.ttftS, null);
  assert.equal(p2.cacheReuseRate, null);
  assert.equal(p2.overall, null);
  assert.equal(p2.grade, 'B');

  // 遍历全部点确保没有 NaN
  for (const p of h.points) {
    for (const v of Object.values(p)) {
      assert.ok(typeof v !== 'number' || Number.isFinite(v), `点 ${p.runId} 含非有限数字`);
    }
  }

  // 同一时间戳按 runId 稳定排序（与输入顺序无关）
  const same = [
    run('z', { createdAt: '2026-12-01T00:00:00.000Z', finishedAt: '2026-12-01T00:00:00.000Z', targets: [target()] }),
    run('a', { createdAt: '2026-12-01T00:00:00.000Z', finishedAt: '2026-12-01T00:00:00.000Z', targets: [target()] }),
    run('m', { createdAt: '2026-12-01T00:00:00.000Z', finishedAt: '2026-12-01T00:00:00.000Z', targets: [target()] }),
  ];
  assert.deepEqual(targetHistory(same, { provider: 'p1', model: 'm-a' }).points.map((p) => p.runId), ['a', 'm', 'z']);
  assert.deepEqual(targetHistory(same.slice().reverse(), { provider: 'p1', model: 'm-a' }).points.map((p) => p.runId), ['a', 'm', 'z']);
}

/* ============ 3. compareTargets ============ */

const fullRun = {
  id: 'run-full',
  createdAt: '2026-12-08T00:00:00.000Z',
  finishedAt: '2026-12-08T00:05:00.000Z',
  status: 'done',
  perfProfile: '2026-12-v3',
  options: { effort: 'default' },
  targets: [
    {
      key: 'p1::m-a', label: '模型 A', provider: 'p1', model: 'm-a', effort: 'high', grade: 'A',
      axes: { capability: 86.44, speed: 60.25, stability: 90.1, overall: 81.555 },
      capability: { score: 86.44, cases: 10, skipped: [] },
      stability: { score: 90.1, okRate: 1, gracefulRate: 1, errorCodes: [], skipped: [] },
      perf: {
        decodeTps: 55.5, prefillTTFT: { S: 100, M: 300, L: 1200, ZH: 900 },
        cacheReuse: { rate: 0.7123, cacheReadTokens: 10, uncachedInputTokens: 4 },
        cache: { firstCacheWrite: 10, laterCacheRead: 8, effective: true },
        itlP50Ms: 18.2, reasoning: { rate: 0.2 }, ttftJitter: { S: { spreadMs: 3 } }, ttftUnstable: false,
      },
      probes: [
        { suite: 'capability', case: 'json-strict', label: 'json-strict', group: '结构化', ok: true, score: 1, ms: 1200, code: null, note: '完全通过', text: 'x'.repeat(5000) },
        { suite: 'capability', case: 'math-chain', label: 'math-chain', group: '数学', ok: true, score: 0.8, ms: 900, code: null, note: '答案部分正确', text: 'y'.repeat(3000) },
        { suite: 'capability', case: 'logic-order', label: 'logic-order', group: '推理', ok: false, score: 0, ms: 450, code: 'WRONG_ANSWER', note: '推理错误', text: 'z' },
        { suite: 'perf', metric: 'decode', label: 'decode#0', ok: true, ms: 800, tps: 55.5, text: 'decode text' },
        { suite: 'capability', case: 'vision-describe', label: 'vision-describe', group: '视觉', ok: true, score: null, skipped: 'attachment-unavailable', ms: 0, note: '未执行', text: '' },
      ],
    },
    {
      key: 'p1::m-b', label: '模型 B', provider: 'p1', model: 'm-b', effort: 'high', grade: 'B',
      axes: { capability: 73.2, speed: 66.4, stability: 82.0, overall: null },
      capability: { score: 73.2, cases: 10, skipped: [] },
      stability: { score: 82.0 },
      perf: { decodeTps: 61.2, prefillTTFT: { S: 90 }, cacheReuse: { rate: 0.55 } },
      probes: [
        { suite: 'capability', case: 'json-strict', label: 'json-strict', group: '结构化', ok: true, score: 0.75, ms: 1000, code: null, note: 'n'.repeat(300), text: 'B 的大字段'.repeat(500) },
        { suite: 'capability', case: 'math-chain', label: 'math-chain', group: '数学', ok: true, score: null, ms: 700, skipped: 'unsupported', note: '跳过', text: 'B2' },
        { suite: 'capability', case: 'tool-single', label: 'tool-single', group: '工具调用', ok: false, score: 0.5, ms: 600, code: 'FORMAT', note: '工具参数错', text: 'B3' },
        { suite: 'perf', metric: 'decode', label: 'decode#0', ok: true, ms: 850, tps: 61.2, text: 'decode text B' },
        { suite: 'capability', case: 'vision-describe', label: 'vision-describe', group: '视觉', ok: true, score: 1, ms: 100, note: 'B 通过', text: '' },
      ],
    },
  ],
};

{
  const cmp = compareTargets(fullRun, 'p1::m-a', 'p1::m-b');
  assert.ok(cmp, '对比结果非空');
  assert.equal(cmp.runId, 'run-full');

  // target 视图
  assert.equal(cmp.a.key, 'p1::m-a');
  assert.equal(cmp.a.label, '模型 A');
  assert.equal(cmp.a.provider, 'p1');
  assert.equal(cmp.a.model, 'm-a');
  assert.equal(cmp.a.effort, 'high');
  assert.equal(cmp.a.grade, 'A');
  assert.equal(cmp.a.capabilityScore, 86.44);
  assert.equal(cmp.a.stabilityScore, 90.1);
  assert.deepEqual(cmp.a.axes, { capability: 86.44, speed: 60.25, stability: 90.1, overall: 81.555 });
  assert.equal(cmp.a.perf.decodeTps, 55.5);
  assert.deepEqual(cmp.a.perf.prefillTTFT, { S: 100, M: 300, L: 1200, ZH: 900 });
  assert.equal(cmp.a.perf.cacheReuse.rate, 0.7123);
  assert.equal(cmp.a.perf.cache.firstCacheWrite, 10);
  assert.equal(cmp.a.perf.itlP50Ms, 18.2);
  assert.equal(cmp.a.perf.ttftUnstable, false);
  assert.equal(cmp.a.perf.ttftJitter.S.spreadMs, 3);
  assert.equal(cmp.a.perf.reasoning.rate, 0.2);
  // 不泄漏大字段、不共享引用
  assert.equal(cmp.a.probes, undefined);
  assert.equal(cmp.a.text, undefined);
  cmp.a.perf.cacheReuse.rate = -1;
  assert.equal(cmp.a.perf.cacheReuse.rate, -1);
  assert.equal(cmp.b.perf.cacheReuse.rate, 0.55, 'b 的 perf 是独立副本');
  assert.equal(fullRun.targets[0].perf.cacheReuse.rate, 0.7123, '不修改入参');
  assert.equal(fullRun.targets[1].perf.cacheReuse.rate, 0.55, '不修改入参 b');

  assert.equal(cmp.b.key, 'p1::m-b');
  assert.equal(cmp.b.grade, 'B');
  assert.equal(cmp.b.axes.overall, null);
  assert.equal(cmp.b.perf.decodeTps, 61.2);

  // axes：delta = a - b，四舍五入 2 位；任一非有限为 null
  const axisById = Object.fromEntries(cmp.axes.map((x) => [x.id, x]));
  assert.deepEqual(cmp.axes.map((x) => x.id), ['capability', 'speed', 'stability', 'overall']);
  const axisCore = (x) => ({ id: x.id, a: x.a, b: x.b, delta: x.delta });
  assert.deepEqual(axisCore(axisById.capability), { id: 'capability', a: 86.44, b: 73.2, delta: 13.24 });
  assert.deepEqual(axisCore(axisById.speed), { id: 'speed', a: 60.25, b: 66.4, delta: -6.15 });
  assert.deepEqual(axisCore(axisById.stability), { id: 'stability', a: 90.1, b: 82, delta: 8.1 });
  assert.deepEqual(axisCore(axisById.overall), { id: 'overall', a: 81.555, b: null, delta: null });
  assert.equal(axisById.speed.mdd, null);
  assert.equal(axisById.speed.significant, null);

  // 探针对齐：a 顺序在前，b 独有在后
  assert.deepEqual(cmp.probes.map((p) => `${p.suite}::${p.caseId ?? p.label}`), [
    'capability::json-strict',
    'capability::math-chain',
    'capability::logic-order',
    'perf::decode#0',
    'capability::vision-describe',
    'capability::tool-single',
  ]);
  assert.deepEqual(cmp.probes.map((p) => p.suite), ['capability', 'capability', 'capability', 'perf', 'capability', 'capability']);

  const byKey = Object.fromEntries(cmp.probes.map((p) => [`${p.suite}::${p.caseId ?? p.label}`, p]));

  // 共同探针 json-strict：a 1 vs b 0.75
  const json = byKey['capability::json-strict'];
  assert.equal(json.label, 'json-strict');
  assert.equal(json.caseId, 'json-strict');
  assert.equal(json.group, '结构化');
  assert.deepEqual(json.a, { ok: true, score: 1, ms: 1200, code: null, skipped: null, note: '完全通过' });
  assert.deepEqual(json.b, { ok: true, score: 0.75, ms: 1000, code: null, skipped: null, note: 'n'.repeat(120) });
  assert.equal(json.delta, 0.25);
  assert.equal(json.b.note.length, 120, 'note 截断 120 字');

  // 共同探针 math-chain：a=0.8，b 无 score → delta=null
  const math = byKey['capability::math-chain'];
  assert.equal(math.delta, null, '缺 score 的 probe delta=null');
  assert.equal(math.a.score, 0.8);
  assert.equal(math.b.score, null);
  assert.equal(math.b.skipped, 'unsupported');

  // a 独有（logic-order，失败）
  const logic = byKey['capability::logic-order'];
  assert.equal(logic.b, null);
  assert.equal(logic.delta, null);
  assert.equal(logic.a.ok, false);
  assert.equal(logic.a.code, 'WRONG_ANSWER');
  assert.equal(logic.a.score, 0);

  // perf 探针无 score 字段 → null，delta null
  const dec = byKey['perf::decode#0'];
  assert.equal(dec.a.score, null);
  assert.equal(dec.b.score, null);
  assert.equal(dec.delta, null);
  assert.equal(dec.a.ok, true);
  assert.equal(dec.a.ms, 800);

  // 跳过探针 score=null
  const vision = byKey['capability::vision-describe'];
  assert.equal(vision.a.score, null);
  assert.equal(vision.a.skipped, 'attachment-unavailable');
  assert.equal(vision.b.score, 1);
  assert.equal(vision.b.skipped, null);
  assert.equal(vision.delta, null);

  // b 独有（tool-single）
  const tool = byKey['capability::tool-single'];
  assert.equal(tool.a, null);
  assert.equal(tool.delta, null);
  assert.equal(tool.b.ok, false);
  assert.equal(tool.b.score, 0.5);

  // 计数：both=4, onlyA=1(logic-order), onlyB=1(tool-single)
  // failedA: logic-order(ok=false,score=0) + math-chain(score 0.8<1) → 2；attachments skipped 不算
  // failedB: tool-single(ok=false,score=0.5) + json-strict(score 0.75<1) → 2；math-chain score=null 不算
  assert.deepEqual(cmp.probeCounts, { both: 4, onlyA: 1, onlyB: 1, failedA: 2, failedB: 2 });

  // 去除任何 text 大字段：序列化后不含探针正文
  const serial = JSON.stringify(cmp);
  assert.equal(serial.includes('xxxxx'), false, '不含 a 探针 text');
  assert.equal(serial.includes('B 的大字段'), false, '不含 b 探针 text');
  assert.equal(serial.includes('yyyyy'), false);
  assert.equal(serial.includes('"probes":['), true);

  // 找不到目标返回 null
  assert.equal(compareTargets(fullRun, 'p1::m-a', 'p1::missing'), null);
  assert.equal(compareTargets(fullRun, 'p1::missing', 'p1::m-a'), null);
  assert.equal(compareTargets(fullRun, 'p1::m-a', 'p1::m-a').runId, 'run-full', '同一目标允许自比，delta 为 0');
  assert.equal(compareTargets(null, 'p1::m-a', 'p1::m-b'), null);
  assert.equal(compareTargets({ id: 'x' }, 'a', 'b'), null);
}

{
  // 退化输入：axes / perf 均缺失，probes 缺失 → 不抛错、全 null
  const bare = {
    id: 'bare', options: {},
    targets: [
      { key: 'x::1', label: '1', provider: 'x', model: '1', axes: null, perf: null },
      { key: 'x::2', label: '2', provider: 'x', model: '2', axes: { capability: NaN }, perf: null, probes: [{ suite: 's', case: 'c', ok: true, score: NaN }] },
    ],
  };
  const cmp = compareTargets(bare, 'x::1', 'x::2');
  assert.ok(cmp);
  assert.equal(cmp.a.effort, 'default');
  assert.equal(cmp.a.grade, null);
  assert.equal(cmp.a.perf, null);
  assert.deepEqual(cmp.a.axes, { capability: null, speed: null, stability: null, overall: null });
  assert.deepEqual(cmp.axes.map((x) => x.delta), [null, null, null, null]);
  assert.equal(cmp.probes.length, 1);
  assert.equal(cmp.probes[0].a, null);
  assert.equal(cmp.probes[0].b.score, null);
  assert.equal(cmp.probes[0].delta, null);
  assert.deepEqual(cmp.probeCounts, { both: 0, onlyA: 0, onlyB: 1, failedA: 0, failedB: 0 });
  for (const v of Object.values(cmp.a.axes)) assert.ok(v === null || Number.isFinite(v));
}

/* ============ 4. detectDrift ============ */

const driftRun = (id, capability, over = {}) => ({
  id,
  createdAt: '2026-12-01T00:00:00.000Z',
  finishedAt: '2026-12-01T00:01:00.000Z',
  status: 'done',
  perfProfile: '2026-12-v3',
  options: { effort: 'default' },
  targets: [target({ axes: { capability, speed: 50, stability: 80, overall: capability } })],
  ...over,
});

{
  // 历史差 > 5（当前 86 vs 上一条 80）→ suspect true
  const history = [
    driftRun('old-1', 70, { finishedAt: '2026-12-01T00:01:00.000Z' }),
    driftRun('old-2', 80, { finishedAt: '2026-12-05T00:01:00.000Z' }),
  ];
  const d = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 86, runId: 'cur' }, history);
  assert.equal(d.suspect, true);
  assert.equal(d.delta, 6);
  assert.equal(d.previous, 80);
  assert.equal(d.previousRunId, 'old-2');
  assert.equal(d.previousAt, '2026-12-05T00:01:00.000Z');
  assert.equal(d.threshold, 5);
  assert.equal(DRIFT_CAPABILITY_THRESHOLD, d.threshold);

  // 负向漂移同样按绝对值
  const down = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 73 }, history);
  assert.equal(down.suspect, true);
  assert.equal(down.delta, -7);
  assert.equal(down.previous, 80);

  // 差 = 5 不算（严格大于）；差 4.9 不算
  const eq = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 85 }, history);
  assert.equal(eq.suspect, false);
  assert.equal(eq.delta, 5);
  assert.equal(eq.previous, 80);
  const under = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 84.9 }, history);
  assert.equal(under.suspect, false);
  assert.equal(under.delta, 4.9);
  assert.equal(under.previous, 80);

  // 浮点边界：85.1 - 80.1 = 5.000000000000007 不应被误判为超过 5
  const floatHistory = [driftRun('old-f', 80.1, { finishedAt: '2026-12-05T00:01:00.000Z' })];
  const floatEq = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 85.1 }, floatHistory);
  assert.equal(floatEq.suspect, false, '浮点噪声不算超过阈值');
  assert.equal(floatEq.delta, 5);
  const floatOver = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 85.2 }, floatHistory);
  assert.equal(floatOver.suspect, true);
  assert.equal(floatOver.delta, 5.1);

  // 自定义 threshold 生效
  const strict = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 84.9 }, history, { threshold: 4 });
  assert.equal(strict.suspect, true);
  assert.equal(strict.threshold, 4);
  assert.equal(strict.delta, 4.9);

  // 历史为空 → suspect false，previous 等为 null
  const empty = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 10 }, []);
  assert.deepEqual(empty, {
    suspect: false, delta: null, previous: null, previousRunId: null, previousAt: null, threshold: 5,
  });
}

{
  // 不同 perfProfile 不算：仅当 opts.perfProfile 传入时才比对
  const history = [
    driftRun('old-v2', 60, { perfProfile: '2026-11-v2', finishedAt: '2026-12-05T00:01:00.000Z' }),
    driftRun('old-v3', 80, { perfProfile: '2026-12-v3', finishedAt: '2026-12-04T00:01:00.000Z' }),
  ];
  const cur = { key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 90 };
  // 不传 perfProfile：取时间最新的 old-v2（口径不同也参与）
  const noProfile = detectDrift(cur, history);
  assert.equal(noProfile.previousRunId, 'old-v2');
  assert.equal(noProfile.suspect, true);
  // 传 perfProfile：排除旧口径，只用 old-v3
  const withProfile = detectDrift({ ...cur, capability: 86 }, history, { perfProfile: '2026-12-v3' });
  assert.equal(withProfile.previousRunId, 'old-v3');
  assert.equal(withProfile.previous, 80);
  assert.equal(withProfile.suspect, true);
  // 传的 perfProfile 若与历史都不一致 → 没有基线
  const none = detectDrift({ ...cur, capability: 86 }, history, { perfProfile: '2027-01-v9' });
  assert.equal(none.suspect, false);
  assert.equal(none.previous, null);
  assert.equal(none.previousRunId, null);
  assert.equal(none.previousAt, null);
}

{
  // 不同 effort 不算；target.effort / run.options.effort 回退规则
  const history = [
    driftRun('old-low', 100, { finishedAt: '2026-12-06T00:01:00.000Z', targets: [target({ effort: 'low', axes: { capability: 100, speed: 1, stability: 1, overall: 1 } })] }),
    driftRun('old-high', 80, { finishedAt: '2026-12-05T00:01:00.000Z', targets: [target({ effort: 'high', axes: { capability: 80, speed: 1, stability: 1, overall: 1 } })] }),
    driftRun('old-default', 79, { finishedAt: '2026-12-04T00:01:00.000Z', targets: [target({ effort: undefined, axes: { capability: 79, speed: 1, stability: 1, overall: 1 } })] }),
  ];
  const high = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'high', capability: 90 }, history);
  assert.equal(high.previousRunId, 'old-high');
  assert.equal(high.previous, 80);
  assert.equal(high.suspect, true);

  const def = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 85 }, history);
  assert.equal(def.previousRunId, 'old-default', 'target.effort 缺省按 default 匹配');
  assert.equal(def.previous, 79);
  assert.equal(def.suspect, true);

  // effort 省略按 default
  const omitted = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', capability: 83.9 }, history);
  assert.equal(omitted.previousRunId, 'old-default');
  assert.equal(omitted.suspect, false);
  assert.equal(omitted.delta, 4.9);

  // 当前 effort 在历史中不存在 → 没有基线
  const xhigh = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'xhigh', capability: 50 }, history);
  assert.equal(xhigh.suspect, false);
  assert.equal(xhigh.previous, null);
  assert.equal(xhigh.previousRunId, null);

  // 历史 target.effort 缺失时回退 run.options.effort
  const fallback = [
    driftRun('old-opts', 70, {
      finishedAt: '2026-12-05T00:01:00.000Z', options: { effort: 'medium' },
      targets: [target({ effort: undefined, axes: { capability: 70, speed: 1, stability: 1, overall: 1 } })],
    }),
  ];
  const med = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'medium', capability: 78 }, fallback);
  assert.equal(med.previousRunId, 'old-opts');
  assert.equal(med.suspect, true);
  assert.equal(detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 78 }, fallback).suspect, false);
}

{
  // 排除同一 runId（target.runId 优先，opts.runId 兜底）；跳过 running/非 done-partial；capability 非有限不算
  const history = [
    driftRun('cur', 10, { finishedAt: '2026-12-09T00:01:00.000Z' }), // 同一轮，必须排除
    driftRun('run-1', 30, { status: 'running', finishedAt: '2026-12-08T00:01:00.000Z' }),
    driftRun('run-2', 31, { status: 'interrupted', finishedAt: '2026-12-08T00:01:00.000Z' }),
    driftRun('run-3', 32, { status: 'cancelled', finishedAt: '2026-12-08T00:01:00.000Z' }),
    driftRun('run-4', NaN, { finishedAt: '2026-12-07T00:01:00.000Z', targets: [target({ axes: { capability: NaN, speed: 1, stability: 1, overall: 1 }, capability: { score: null } })] }),
    driftRun('run-5', 80, { finishedAt: '2026-12-06T00:01:00.000Z', status: 'partial' }), // partial 可用
  ];
  // target.runId 排除
  const byTarget = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 86, runId: 'cur' }, history);
  assert.equal(byTarget.previousRunId, 'run-5', '排除 cur、非 done/partial、NaN');
  assert.equal(byTarget.previous, 80);
  assert.equal(byTarget.suspect, true);

  // opts.runId 兜底
  const byOpts = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 86 }, history, { runId: 'cur' });
  assert.equal(byOpts.previousRunId, 'run-5');
  assert.equal(byOpts.suspect, true);

  // 不排除时取到 cur(10) → 差 76；传入 target.runId 与 opts.runId 不同时 target.runId 优先
  const noExclude = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 86 }, history);
  assert.equal(noExclude.previousRunId, 'cur');
  assert.equal(noExclude.delta, 76);
  const bothIds = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 86, runId: 'run-5' }, history, { runId: 'cur' });
  assert.equal(bothIds.previousRunId, 'cur', 'target.runId 缺省才使用 opts.runId');
}

{
  // 同 provider+model 但不同 key 也能匹配；key 不同而 provider/model 相同视为同一目标
  const history = [
    driftRun('old', 80, { finishedAt: '2026-12-05T00:01:00.000Z', targets: [target({ key: 'alias::m-a', axes: { capability: 80, speed: 1, stability: 1, overall: 1 } })] }),
  ];
  const byProviderModel = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 90 }, history);
  assert.equal(byProviderModel.previousRunId, 'old');
  assert.equal(byProviderModel.suspect, true);

  // 同 key 但不同 provider+model：key 优先命中
  const keyOnly = [
    driftRun('old-key', 50, { finishedAt: '2026-12-05T00:01:00.000Z' }),
  ];
  const byKey = detectDrift({ key: 'p1::m-a', provider: 'other', model: 'other-model', effort: 'default', capability: 60 }, keyOnly);
  assert.equal(byKey.previousRunId, 'old-key');
  assert.equal(byKey.suspect, true);

  // 同 provider/model 但 effort 不同不匹配；当前 capability 缺失 → 无 suspect
  assert.equal(detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: null }, history).suspect, false);
  assert.equal(detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: NaN }, history).previous, null);
  // capability 传 { score } 或带 axes 的完整 target 也可以
  assert.equal(detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: { score: 90 } }, history).suspect, true);
  assert.equal(detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', axes: { capability: 70 } }, history).suspect, true);

  // 历史 run 的 target 只有 capability.score（无 axes）：旧摘要口径
  const legacy = [
    driftRun('legacy', 0, {
      finishedAt: '2026-12-05T00:01:00.000Z',
      targets: [target({ axes: undefined, capability: { score: 80, cases: 5, skipped: [] } })],
    }),
  ];
  const leg = detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 76 }, legacy);
  assert.equal(leg.previous, 80);
  assert.equal(leg.delta, -4);
  assert.equal(leg.suspect, false);

  // 时间字段：finishedAt 缺失用 createdAt；时间相同按 runId 稳定取大
  const timeTie = [
    driftRun('a-run', 60, { finishedAt: '2026-12-05T00:00:00.000Z' }),
    driftRun('b-run', 70, { finishedAt: '2026-12-05T00:00:00.000Z' }),
    driftRun('c-run', 65, { finishedAt: null, createdAt: '2026-12-01T00:00:00.000Z' }),
  ];
  assert.equal(detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 80 }, timeTie).previousRunId, 'b-run');
  assert.equal(detectDrift({ key: 'p1::m-a', provider: 'p1', model: 'm-a', effort: 'default', capability: 80 }, timeTie.slice().reverse()).previousRunId, 'b-run', '与输入顺序无关');

  // 返回值始终是对象，字段齐全
  const shape = detectDrift({}, []);
  for (const field of ['suspect', 'delta', 'previous', 'previousRunId', 'previousAt', 'threshold']) {
    assert.ok(Object.hasOwn(shape, field), `字段 ${field} 存在`);
  }
  assert.equal(detectDrift().suspect, false);
}

console.log('insights ok');
