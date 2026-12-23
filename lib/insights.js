/**
 * 纯函数洞察层：历史趋势（targetHistory）、同轮目标对比（compareTargets）、能力分漂移检测（detectDrift）。
 * 输入是 store.list() 的摘要或完整 run 的普通对象，本模块不读写文件、不依赖宿主。
 * 约定：缺失或非有限的数值一律落成 null，不向调用方泄漏 NaN / Infinity；不修改入参。
 */
import { round, finiteOrNull } from './util.js';
import { meanInterval } from './confidence.js';

/** 能力分相对上一次同口径运行漂移超过该值（百分制，严格大于）即视为可疑。 */
export const DRIFT_CAPABILITY_THRESHOLD = 5;

/** round 之外再把 -0 归一成 0，避免序列化/断言时出现 -0 与 0 的差异。 */
function roundTo(value, digits) {
  const rounded = round(value, digits);
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** 目标实际生效档位：与 bench.summarizeRun 同口径，target.effort 缺省（缺失或 null）时退回 run.options.effort，再退回 'default'。 */
function effectiveEffort(target, run) {
  return target?.effort ?? run?.options?.effort ?? 'default';
}

/** 能力分口径与 bench.summarizeRun 一致：优先 target.axes.capability，旧摘要退回 target.capability.score。 */
function capabilityOf(target) {
  return finiteOrNull(target?.axes?.capability ?? target?.capability?.score);
}

function stabilityOf(target) {
  return finiteOrNull(target?.axes?.stability ?? target?.stability?.score);
}

/** 时间值转毫秒；数字原样接受，字符串按 Date.parse；无法解析返回 null（由调用方决定先后）。 */
function timeMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** 稳定的字符串比较（不用 localeCompare，保证跨环境确定性）；null/undefined 视作空串。 */
function cmpId(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** 严格正整数（limit 用）；数字须为整数，也接受纯数字字符串；其余（0、负数、小数、布尔等）视为未指定。 */
function positiveInt(value) {
  if (typeof value === 'number') return Number.isInteger(value) && value > 0 ? value : null;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return n > 0 ? n : null;
  }
  return null;
}

/**
 * 某渠道 + 模型的历次成绩点，按时间升序排列。
 *
 * @param {Array<object>} runs store.list() 摘要数组（顺序不保证，函数内排序，不修改入参）。
 * @param {{ provider?: string, model?: string, effort?: string, limit?: number }} [query]
 *   provider/model 精确匹配 target.provider/target.model；effort 有值时按实际生效档位精确匹配；
 *   limit 为正整数时只取时间最新的 limit 个点（仍按升序返回）。
 * @returns {{ provider: string|null, model: string|null, effort: string|null,
 *   points: Array<object>, count: number, profiles: string[] }}
 */
export function targetHistory(runs, query = {}) {
  const list = Array.isArray(runs) ? runs : [];
  const q = query && typeof query === 'object' ? query : {};
  const provider = q.provider ?? null;
  const model = q.model ?? null;
  const wantEffort = q.effort ?? null;
  const collected = [];
  let order = 0;
  for (const run of list) {
    if (!run || typeof run !== 'object') continue;
    // 只统计真正跑完的轮次；running / interrupted / cancelled / error 等没有可信的最终成绩。
    // retryOf 记录只重跑了失败探针子集（partial），能力分不是完整评测，不能进趋势图（否则会画出假低分/假高分）。
    if (run.status !== 'done' && run.status !== 'partial') continue;
    if (run.retryOf) continue;
    if (run.exploratory === true) continue;
    const targets = Array.isArray(run.targets) ? run.targets : [];
    for (const target of targets) {
      if (!target || typeof target !== 'object') continue;
      if (target.provider !== provider || target.model !== model) continue;
      const effort = effectiveEffort(target, run);
      if (wantEffort !== null && effort !== wantEffort) continue;
      collected.push({
        order: order++,
        point: {
          runId: run.id ?? null,
          at: run.finishedAt ?? run.createdAt ?? null,
          createdAt: run.createdAt ?? null,
          finishedAt: run.finishedAt ?? null,
          runStatus: run.status,
          effort,
          perfProfile: run.perfProfile ?? null,
          grade: target.grade ?? null,
          overall: finiteOrNull(target.axes?.overall),
          capability: capabilityOf(target),
          speed: finiteOrNull(target.axes?.speed),
          stability: finiteOrNull(target.axes?.stability),
          decodeTps: finiteOrNull(target.perf?.decodeTps),
          ttftS: finiteOrNull(target.perf?.prefillTTFT?.S),
          cacheReuseRate: finiteOrNull(target.perf?.cacheReuse?.rate),
          historyPoolRuns: finiteOrNull(run.summary?.speedPool?.runs),
        },
      });
    }
  }
  // 升序：先比可解析的时间（无法解析的排最前），再按 at 原文、runId 字典序，最后保留原目标顺序作为稳定兜底。
  collected.sort((x, y) => {
    const tx = timeMs(x.point.at);
    const ty = timeMs(y.point.at);
    const ax = tx ?? -Infinity;
    const ay = ty ?? -Infinity;
    if (ax !== ay) return ax < ay ? -1 : 1;
    const byAt = cmpId(x.point.at, y.point.at);
    if (byAt) return byAt;
    const byRun = cmpId(x.point.runId, y.point.runId);
    if (byRun) return byRun;
    return x.order - y.order;
  });
  const all = collected.map((entry) => entry.point);
  // profiles 覆盖全部命中点（不受 limit 裁剪影响），按时间顺序去重，只保留非空口径。
  const profiles = [...new Set(all.map((p) => p.perfProfile).filter((p) => p != null && p !== ''))];
  const limit = positiveInt(q.limit);
  const points = limit !== null && all.length > limit ? all.slice(-limit) : all;
  return { provider, model, effort: wantEffort, points, count: points.length, profiles };
}

/** 深拷贝并把所有非有限数字换成 null、丢弃 undefined 值：用于 perf 这类只读展示字段，避免 NaN 泄漏。 */
function sanitize(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = sanitize(v);
    }
    return out;
  }
  if (typeof value === 'function' || typeof value === 'symbol') return null;
  return value;
}

function cleanPerf(perf) {
  if (!perf || typeof perf !== 'object') return null;
  return sanitize(perf);
}

/** 对比视图里的单个目标：axes 归一成四项（非有限为 null），perf 保留全部派生指标（深拷贝净化）。 */
function targetView(target, run) {
  const capabilityScore = capabilityOf(target);
  const stabilityScore = stabilityOf(target);
  return {
    key: target.key ?? null,
    label: target.label ?? null,
    provider: target.provider ?? null,
    model: target.model ?? null,
    effort: effectiveEffort(target, run),
    grade: target.grade ?? null,
    axes: {
      capability: capabilityScore,
      speed: finiteOrNull(target.axes?.speed),
      stability: stabilityScore,
      overall: finiteOrNull(target.axes?.overall),
    },
    perf: cleanPerf(target.perf),
    capabilityScore,
    stabilityScore,
  };
}

/** 对齐键：suite + '::' + (probe.case ?? probe.label ?? '')。 */
function probeKey(probe) {
  return `${probe.suite ?? ''}::${probe.case ?? probe.label ?? ''}`;
}

/** 同一对齐键在一个目标里重复出现时只保留第一条（保持原顺序），不静默覆盖成最后一条。 */
function collectProbes(target) {
  const map = new Map();
  const list = Array.isArray(target?.probes) ? target.probes : [];
  for (const probe of list) {
    if (!probe || typeof probe !== 'object') continue;
    const key = probeKey(probe);
    if (!map.has(key)) map.set(key, probe);
  }
  return map;
}

/** 精简探针侧：只取轻量字段，note 截断 120 字符，绝不含 text 等大字段。 */
function probeSide(probe) {
  if (!probe) return null;
  return {
    ok: probe.ok ?? null,
    score: finiteOrNull(probe.score),
    ms: finiteOrNull(probe.ms),
    code: probe.code ?? null,
    skipped: probe.skipped ?? null,
    note: probe.note == null ? null : String(probe.note).slice(0, 120),
  };
}

/** 失败探针：明确 ok===false，或拿到有限分数但不足满分（score < 1）。 */
function isFailed(probe) {
  return probe?.ok === false || (Number.isFinite(probe?.score) && probe.score < 1);
}

/**
 * 同一轮里两个目标的并排对比（完整 run，targets 带 probes）。
 * 探针按 suite + '::' + (case ?? label ?? '') 对齐：先按 a 的探针顺序列出，再补 b 中独有的。
 *
 * @param {object} run 完整 run 对象（targets[].probes 仍在）。
 * @param {string} keyA 目标 A 的 target.key。
 * @param {string} keyB 目标 B 的 target.key。
 * @returns {null | {
 *   runId: string|null,
 *   a: object, b: object,
 *   axes: Array<{ id: 'capability'|'speed'|'stability'|'overall', a: number|null, b: number|null, delta: number|null }>,
 *   probes: Array<{ suite: string|null, label: string|null, caseId: string|null, group: string|null,
 *     a: object|null, b: object|null, delta: number|null }>,
 *   probeCounts: { both: number, onlyA: number, onlyB: number, failedA: number, failedB: number },
 * }}
 */
export function compareTargets(run, keyA, keyB) {
  if (!run || typeof run !== 'object' || !Array.isArray(run.targets)) return null;
  if (keyA == null || keyB == null) return null;
  const targetA = run.targets.find((t) => t && typeof t === 'object' && t.key === keyA);
  const targetB = run.targets.find((t) => t && typeof t === 'object' && t.key === keyB);
  if (!targetA || !targetB) return null;

  const a = targetView(targetA, run);
  const b = targetView(targetB, run);
  // P2 MDD（最小可检测差异）：用两侧 95% 区间半宽近似标准误，MDD ≈ sqrt(hwA² + hwB²)，差异小于它提示“不显著”。
  const mddFor = (id) => {
    if (id === 'capability') {
      const half = (target) => {
        const rows = Array.isArray(target?.capability?.caseStats) ? target.capability.caseStats : [];
        const values = rows.map((row) => {
          const scores = Array.isArray(row?.scores) ? row.scores.filter(Number.isFinite) : [];
          return scores.length ? scores.reduce((x, y) => x + y, 0) / scores.length : null;
        }).filter(Number.isFinite);
        const interval = meanInterval(values);
        return interval.halfWidth;
      };
      const ha = half(targetA); const hb = half(targetB);
      return ha == null || hb == null ? null : roundTo(Math.sqrt(ha * ha + hb * hb) * 100, 2);
    }
    if (id === 'stability') {
      const half = (target) => {
        const c = target?.stability?.confidence?.ok;
        return c && Number.isFinite(c.low) && Number.isFinite(c.high) ? (c.high - c.low) / 2 : null;
      };
      const ha = half(targetA); const hb = half(targetB);
      return ha == null || hb == null ? null : roundTo(Math.sqrt(ha * ha + hb * hb) * 100, 2);
    }
    return null;
  };
  const axes = ['capability', 'speed', 'stability', 'overall'].map((id) => {
    const av = a.axes[id];
    const bv = b.axes[id];
    const delta = Number.isFinite(av) && Number.isFinite(bv) ? roundTo(av - bv, 2) : null;
    const mdd = mddFor(id);
    return {
      id,
      a: av,
      b: bv,
      delta,
      mdd,
      significant: delta == null || mdd == null ? null : Math.abs(delta) >= mdd,
    };
  });

  const mapA = collectProbes(targetA);
  const mapB = collectProbes(targetB);
  const keys = [...mapA.keys()];
  for (const key of mapB.keys()) {
    if (!mapA.has(key)) keys.push(key);
  }
  let both = 0;
  let onlyA = 0;
  let onlyB = 0;
  const probes = [];
  for (const key of keys) {
    const probeA = mapA.get(key) ?? null;
    const probeB = mapB.get(key) ?? null;
    if (probeA && probeB) both += 1;
    else if (probeA) onlyA += 1;
    else onlyB += 1;
    const source = probeA ?? probeB;
    const sideA = probeSide(probeA);
    const sideB = probeSide(probeB);
    const delta = sideA && sideB && Number.isFinite(sideA.score) && Number.isFinite(sideB.score)
      ? roundTo(sideA.score - sideB.score, 3)
      : null;
    probes.push({
      suite: source.suite ?? null,
      label: source.label ?? source.case ?? null,
      caseId: source.case ?? null,
      group: source.group ?? null,
      a: sideA,
      b: sideB,
      delta,
    });
  }
  const rawA = Array.isArray(targetA.probes) ? targetA.probes.filter((p) => p && typeof p === 'object') : [];
  const rawB = Array.isArray(targetB.probes) ? targetB.probes.filter((p) => p && typeof p === 'object') : [];
  return {
    runId: run.id ?? null,
    a,
    b,
    axes,
    probes,
    probeCounts: {
      both,
      onlyA,
      onlyB,
      failedA: rawA.filter(isFailed).length,
      failedB: rawB.filter(isFailed).length,
    },
  };
}

function sameTarget(target, probeTarget) {
  const { key, provider, model } = probeTarget;
  if (key != null && target.key === key) return true;
  return provider != null && model != null && target.provider === provider && target.model === model;
}

/** 取当前能力分：兼容直接传数字、传 { score } 或传自带 axes 的完整目标。 */
function currentCapability(target) {
  const capability = target?.capability;
  if (typeof capability === 'number') return finiteOrNull(capability);
  return finiteOrNull(target?.axes?.capability ?? capability?.score);
}

/** a 是否比 b 更新：按 finishedAt/createdAt（at 字段）最大；时间相同按 at 原文、runId 字典序取大，保证与 history 顺序无关。 */
function isNewer(entry, incumbent) {
  const ta = timeMs(entry.at);
  const tb = timeMs(incumbent.at);
  const va = ta ?? -Infinity;
  const vb = tb ?? -Infinity;
  if (va !== vb) return va > vb;
  const byAt = cmpId(entry.at, incumbent.at);
  if (byAt) return byAt > 0;
  const byRun = cmpId(entry.runId, incumbent.runId);
  if (byRun) return byRun > 0;
  return false;
}

/**
 * 能力分漂移检测：在当前目标的同口径历史（同 key / 同 provider+model、同实际生效档位、同 perfProfile）
 * 中取时间最新的一条作为基线，|当前 - 基线| 严格大于阈值时标记 suspect。
 *
 * @param {{ key?: string, provider?: string, model?: string, effort?: string,
 *   capability?: number|{ score?: number }|{ axes?: { capability?: number } }, runId?: string }} target
 *   capability 为当前能力分（也兼容 { score } 或带 axes 的完整目标）；runId 存在时用于从 history 中排除当前轮。
 * @param {Array<object>} [history] 较早 run 的摘要（可含当前 run，会自动排除同一 runId；可含非 done/partial 记录，会自动跳过）。
 * @param {{ threshold?: number, perfProfile?: string|null, capabilityProfile?: string|null, scoreProfile?: string|null, runId?: string }} [options]
 *   threshold 默认 DRIFT_CAPABILITY_THRESHOLD；perfProfile / capabilityProfile / scoreProfile 显式传入时才要求历史 run 的口径一致；
 *   runId 是 target.runId 缺省时的替代。
 * @returns {{ suspect: boolean, delta: number|null, previous: number|null,
 *   previousRunId: string|null, previousAt: string|null, threshold: number }}
 */
export function detectDrift(target = {}, history = [], options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const threshold = Number.isFinite(opts.threshold) ? opts.threshold : DRIFT_CAPABILITY_THRESHOLD;
  const t = target && typeof target === 'object' ? target : {};
  const base = {
    suspect: false,
    delta: null,
    previous: null,
    previousRunId: null,
    previousAt: null,
    threshold,
  };
  const current = currentCapability(t);
  if (current === null) return base;

  const runId = t.runId ?? opts.runId ?? null;
  const wantEffort = t.effort ?? 'default';
  const hasProfile = opts.perfProfile !== undefined && opts.perfProfile !== null;
  const hasCapabilityProfile = opts.capabilityProfile !== undefined && opts.capabilityProfile !== null;
  const hasScoreProfile = opts.scoreProfile !== undefined && opts.scoreProfile !== null;
  const rows = Array.isArray(history) ? history : [];
  let prev = null;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.status !== 'done' && row.status !== 'partial') continue;
    // 失败探针重跑记录（retryOf）只覆盖失败子集，不是同口径的完整能力评测，不能作为漂移基线。
    if (row.retryOf) continue;
    if (row.exploratory === true) continue;
    if (runId !== null && row.id === runId) continue;
    if (hasProfile && (row.perfProfile ?? null) !== opts.perfProfile) continue;
    // 能力题面/判分口径变化后，旧口径的能力分不能作为漂移基线。
    if (hasCapabilityProfile && (row.capabilityProfile ?? null) !== opts.capabilityProfile) continue;
    // 权重/综合分/阈值口径不同，能力分不可直接比较；旧记录按 legacy。
    if (hasScoreProfile && (row.scoreProfile ?? 'legacy') !== opts.scoreProfile) continue;
    const targets = Array.isArray(row.targets) ? row.targets : [];
    for (const cand of targets) {
      if (!cand || typeof cand !== 'object') continue;
      if (!sameTarget(cand, t)) continue;
      if (effectiveEffort(cand, row) !== wantEffort) continue;
      const cap = capabilityOf(cand);
      if (cap === null) continue;
      const entry = { capability: cap, runId: row.id ?? null, at: row.finishedAt ?? row.createdAt ?? null };
      if (prev === null || isNewer(entry, prev)) prev = entry;
      break; // 同一 run 内同 key/档位的重复 target 只取第一条
    }
  }
  if (prev === null) return base;

  const rawDelta = current - prev.capability;
  // 以 9 位小数归一浮点噪声（如 85.1-80.1=5.000000000000007 不算超过 5），再做严格大于判断。
  const suspect = Number(Math.abs(rawDelta).toFixed(9)) > threshold;
  // P2 漂移分级：超过阈值但 <2× 阈值为 watch，≥2× 阈值为 alert；方向单独记录。
  const absDelta = Math.abs(rawDelta);
  const level = suspect ? (absDelta >= threshold * 2 ? 'alert' : 'watch') : 'stable';
  return {
    suspect,
    level,
    direction: absDelta < 1e-9 ? 'flat' : rawDelta > 0 ? 'up' : 'down',
    delta: roundTo(rawDelta, 1),
    previous: roundTo(prev.capability, 1),
    previousRunId: prev.runId,
    previousAt: prev.at,
    threshold,
  };
}
