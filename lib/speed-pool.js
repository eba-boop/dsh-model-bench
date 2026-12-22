/**
 * 速度对比池（核心评分原语，纯函数、无模型调用）。
 * 速度分是相对同口径历史样本的百分位；任务适配推荐复用同一套池规则计算速度维度百分位。
 */
import { round } from './util.js';

export const HISTORY_WINDOW = 20;
export const MIN_SPEED_POOL = 8;

/** 速度类维度：值是 0–100 的历史百分位（越高越好）；invert=true 表示原始值越小越好（延迟类）。 */
export const SPEED_METRICS = {
  decodeTps: { path: 'decodeTps', invert: false },
  'prefillTTFT.S': { path: 'prefillTTFT.S', invert: true },
  'prefillTTFT.L': { path: 'prefillTTFT.L', invert: true },
  'prefillTTFT.ZH': { path: 'prefillTTFT.ZH', invert: true },
  itlP50Ms: { path: 'itlP50Ms', invert: true },
};

export function readPath(obj, path) {
  let cur = obj;
  for (const key of path.split('.')) {
    if (cur == null) return undefined;
    cur = cur[key];
  }
  return cur;
}

/**
 * 百分位排名：池内严格更差的比例 + 并列的一半；invert=true 表示数值越小越好（延迟）。
 * 与自身历史比时全是并列 → 50；池样本数不足 minSamples 或值非有限 → null。
 */
export function percentileOf(values, value, invert, minSamples = MIN_SPEED_POOL) {
  if (!Number.isFinite(value) || !Array.isArray(values) || values.length < minSamples) return null;
  const worse = values.filter((v) => (invert ? v > value : v < value)).length;
  const ties = values.filter((v) => v === value).length;
  return round(((worse + ties / 2) / values.length) * 100, 1);
}

/** 从同口径 peers 里抽出每个速度维度的样本池（与 targetMetrics 字段同路径读取）。 */
export function speedPoolsFromPeers(peers) {
  const pools = {};
  for (const [id, spec] of Object.entries(SPEED_METRICS)) {
    pools[id] = peers.map((t) => readPath(t?.perf, spec.path)).filter((v) => Number.isFinite(v));
  }
  return pools;
}

/**
 * 速度池分组 key：实际生效档位 + 是否回传 reasoningTokens + 是否声明思考档/默认档语义。
 * 只有这些口径完全一致的目标才互相比较。
 */
export function speedPoolKey(target, fallbackEffort = 'default') {
  const effort = target?.effort ?? fallbackEffort ?? 'default';
  const reported = target?.perf?.reasoning?.reported === true ? 1 : 0;
  const efforts = Array.isArray(target?.meta?.efforts) ? target.meta.efforts : [];
  const declared = efforts.length ? 1 : 0;
  const defaultSemantic = effort === 'default' ? (target?.meta?.defaultEffort ?? (declared ? 'model-default' : 'none')) : '';
  return `${effort}|reported=${reported}|declared=${declared}${defaultSemantic ? `|default=${defaultSemantic}` : ''}`;
}

/** 给一个目标算各速度维度的历史百分位（0–100 或 null）。pools 由 speedPoolsFromPeers 生成。 */
export function percentilesFor(target, pools, minSamples = MIN_SPEED_POOL) {
  const out = {};
  for (const [id, spec] of Object.entries(SPEED_METRICS)) {
    out[id] = percentileOf(pools?.[id] ?? [], readPath(target?.perf, spec.path), spec.invert, minSamples);
  }
  return out;
}

/**
 * 计算一轮目标的速度分与速度来源（核心评分 + 进阶分析共用同一套实现）。
 * 返回 { results: Map<target, { speed, speedSource, speedPercentiles }>, speedPool, done }。
 */
export function computeSpeedModel(targets, history = [], {
  perfProfile = null,
  scoreProfile = null,
  window = HISTORY_WINDOW,
  effort: fallbackEffort = targets?.[0]?.effort ?? 'default',
  minSamples = MIN_SPEED_POOL,
  runId = targets?.[0]?.runId ?? null,
} = {}) {
  const done = (Array.isArray(targets) ? targets : []).filter((t) => t && (t.status === 'done' || t.status === 'partial'));
  const historyRows = (Array.isArray(history) ? history : [])
    .filter((r) => r && r.status === 'done' && !r.retryOf && (!perfProfile || r.perfProfile === perfProfile))
    // 计分口径版本不同（或旧记录没有 scoreProfile）不混入同一速度池。
    .filter((r) => !scoreProfile || (r.scoreProfile ?? 'legacy') === scoreProfile)
    .filter((r) => r.options?.parallelTargets === 1)
    .filter((r) => r.id && r.id !== runId)
    .slice(0, window);

  const pools = new Map();
  const poolFor = (target) => {
    const key = speedPoolKey(target, fallbackEffort);
    if (pools.has(key)) return pools.get(key);
    const peers = historyRows
      .flatMap((r) => (Array.isArray(r.targets) ? r.targets : []).map((t) => {
        const effort = t.effort ?? r.options?.effort ?? 'default';
        const peer = { ...t, effort };
        return { ...peer, poolKey: speedPoolKey(peer, effort), runId: r.id };
      }))
      // partial 目标没有跑完整性能探针，ttftUnstable 目标延迟波动过大：都不能作为稳定速度基线。
      .filter((t) => t.poolKey === key && (t.status ?? 'done') === 'done' && t.perf?.ttftUnstable !== true);
    const tpsPool = peers.map((t) => t.perf?.decodeTps).filter((v) => Number.isFinite(v));
    const ttftPool = peers.map((t) => t.perf?.prefillTTFT?.S).filter((v) => Number.isFinite(v));
    const contributingRuns = new Set(peers.filter((t) => Number.isFinite(t.perf?.decodeTps) || Number.isFinite(t.perf?.prefillTTFT?.S)).map((t) => t.runId));
    const speedPools = speedPoolsFromPeers(peers);
    const effort = target.effort ?? fallbackEffort ?? 'default';
    const pool = { key, effort, tpsPool, ttftPool, contributingRuns, speedPools };
    pools.set(key, pool);
    return pool;
  };

  const sameRunGroup = (target) => {
    const key = speedPoolKey(target, fallbackEffort);
    return done.filter((t) => (t.status ?? 'done') === 'done' && t.perf?.ttftUnstable !== true && speedPoolKey(t, fallbackEffort) === key);
  };

  const results = new Map();
  for (const target of done) {
    const actualEffort = target.effort ?? fallbackEffort ?? 'default';
    const pool = poolFor({ ...target, effort: actualEffort });
    let speedRank = percentileOf(pool.tpsPool, target.perf?.decodeTps, false, minSamples);
    let ttftRank = percentileOf(pool.ttftPool, target.perf?.prefillTTFT?.S, true, minSamples);
    const group = sameRunGroup({ ...target, effort: actualEffort });
    const pairwisePools = group.length >= 2 ? speedPoolsFromPeers(group) : null;
    let speedSource = speedRank != null || ttftRank != null ? 'history' : null;
    if (speedRank == null && ttftRank == null && pairwisePools) {
      const pr = percentileOf(pairwisePools.decodeTps, target.perf?.decodeTps, false, 2);
      const pt = percentileOf(pairwisePools['prefillTTFT.S'], target.perf?.prefillTTFT?.S, true, 2);
      if (pr != null || pt != null) { speedRank = pr; ttftRank = pt; speedSource = 'pairwise'; }
    }
    const speedParts = [speedRank, ttftRank].filter((v) => v != null);
    const speed = speedParts.length ? round(speedParts.reduce((a, b) => a + b, 0) / speedParts.length, 1) : null;
    const speedPercentiles = percentilesFor(target, pool.speedPools, minSamples);
    if (pairwisePools) {
      const pairwise = percentilesFor(target, pairwisePools, 2);
      for (const id of Object.keys(speedPercentiles)) {
        if (speedPercentiles[id] == null && pairwise[id] != null) speedPercentiles[id] = pairwise[id];
      }
    }
    results.set(target, { speed, speedSource, speedPercentiles });
  }

  const describe = (pool) => ({ runs: pool.contributingRuns.size, tpsSamples: pool.tpsPool.length, ttftSamples: pool.ttftPool.length });
  const pairwiseTargets = done.filter((t) => results.get(t)?.speedSource === 'pairwise').length;
  const historyTargets = done.filter((t) => results.get(t)?.speedSource === 'history').length;
  const mode = pairwiseTargets && historyTargets ? 'mixed' : pairwiseTargets ? 'pairwise' : 'history';
  let speedPool;
  if (pools.size <= 1) {
    const only = [...pools.values()][0];
    speedPool = {
      ...(only ? describe(only) : { runs: 0, tpsSamples: 0, ttftSamples: 0 }),
      effort: only?.effort ?? fallbackEffort ?? 'default',
      minSamples,
      mode,
      ...(pairwiseTargets ? { pairwiseTargets } : {}),
    };
  } else {
    const byEffort = {};
    let runs = 0, tpsSamples = 0, ttftSamples = 0;
    for (const pool of pools.values()) {
      const d = describe(pool);
      byEffort[pool.effort] = d;
      runs += d.runs; tpsSamples += d.tpsSamples; ttftSamples += d.ttftSamples;
    }
    speedPool = { effort: 'mixed', runs, tpsSamples, ttftSamples, minSamples, byEffort, mode, ...(pairwiseTargets ? { pairwiseTargets } : {}) };
  }
  return { results, speedPool, done };
}
