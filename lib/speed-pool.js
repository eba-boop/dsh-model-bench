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
 *
 * 双轨口径（P1）：
 * - 绝对指标（decodeTps、prefillTTFT.*、ITL、区间）由 targetMetrics 记录，始终展示；
 * - 相对速度分只做“可控条件内”的排名：
 *   1) batch：同一轮里 ≥3 个同 speedPoolKey 且状态 done / 非 ttftUnstable 的目标 → 同批次百分位（优先）；
 *   2) history：历史同口径速度池样本 ≥ minSamples（默认 8）→ 历史百分位（兜底）；
 *   3) 同轮只有 2 个同口径目标时不再给出噪声速度分（source='pairwise' 仅作提示，speed=null）；
 *   4) ttftUnstable 目标 speed 轴为 null，且不进任何池。
 *
 * 返回 { results: Map<target, { speed, speedSource, speedPercentiles, speedReason }>, speedPool, done }。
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
  const eligible = (t) => (t?.status ?? 'done') === 'done' && t.perf?.ttftUnstable !== true;
  const historyRows = (Array.isArray(history) ? history : [])
    .filter((r) => r && r.status === 'done' && !r.retryOf && (!perfProfile || r.perfProfile === perfProfile))
    .filter((r) => r.exploratory !== true)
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
        const eff = t.effort ?? r.options?.effort ?? 'default';
        const peer = { ...t, effort: eff };
        return { ...peer, poolKey: speedPoolKey(peer, eff), runId: r.id };
      }))
      // partial 目标没有跑完整性能探针，ttftUnstable 目标延迟波动过大：都不能作为稳定速度基线。
      .filter((t) => t.poolKey === key && eligible(t));
    const tpsPool = peers.map((t) => t.perf?.decodeTps).filter((v) => Number.isFinite(v));
    const ttftPool = peers.map((t) => t.perf?.prefillTTFT?.S).filter((v) => Number.isFinite(v));
    const contributingRuns = new Set(peers.filter((t) => Number.isFinite(t.perf?.decodeTps) || Number.isFinite(t.perf?.prefillTTFT?.S)).map((t) => t.runId));
    const speedPools = speedPoolsFromPeers(peers);
    const eff = target.effort ?? fallbackEffort ?? 'default';
    const pool = { key, effort: eff, tpsPool, ttftPool, contributingRuns, speedPools };
    pools.set(key, pool);
    return pool;
  };

  /** 同轮同口径、可参与比较的目标（含自己）；ttftUnstable / 非 done 不参与。 */
  const sameRunGroup = (target) => {
    const key = speedPoolKey(target, fallbackEffort);
    return done.filter((t) => eligible(t) && speedPoolKey(t, fallbackEffort) === key);
  };

  // 先为所有同口径目标建立历史池，保证 speedPool 摘要稳定（即使最终采用同批次相对）。
  for (const target of done) {
    poolFor({ ...target, effort: target.effort ?? fallbackEffort ?? 'default' });
  }

  const results = new Map();
  for (const target of done) {
    const actualEffort = target.effort ?? fallbackEffort ?? 'default';
    const view = { ...target, effort: actualEffort };
    const pool = poolFor(view);
    if (!eligible(target)) {
      results.set(target, { speed: null, speedSource: null, speedPercentiles: null, speedReason: 'ttft-unstable' });
      continue;
    }
    const group = sameRunGroup(view);
    const meanOfRanks = (a, b) => {
      const parts = [a, b].filter((v) => Number.isFinite(v));
      return parts.length ? round(parts.reduce((x, y) => x + y, 0) / parts.length, 1) : null;
    };

    // ① 同批次相对优先：≥3 个同口径目标才计分，避免 2 个目标的 25/75 噪声。
    if (group.length >= 3) {
      const batchPools = speedPoolsFromPeers(group);
      const batchPercentiles = percentilesFor(view, batchPools, 3);
      const speed = meanOfRanks(batchPercentiles.decodeTps, batchPercentiles['prefillTTFT.S']);
      if (speed != null) {
        results.set(target, { speed, speedSource: 'batch', speedPercentiles: batchPercentiles, speedReason: null });
        continue;
      }
    }

    // ② 历史同口径速度池兜底（≥ minSamples 才给分）。
    const historyPercentiles = percentilesFor(view, pool.speedPools, minSamples);
    const speed = meanOfRanks(historyPercentiles.decodeTps, historyPercentiles['prefillTTFT.S']);
    if (speed != null) {
      results.set(target, { speed, speedSource: 'history', speedPercentiles: historyPercentiles, speedReason: null });
      continue;
    }

    // ③ 同轮 2 个目标：只标记 pairwise 提示，不给相对分（相对排名需 ≥3 个同口径对手）。
    const reason = group.length === 2 ? 'pairwise-too-small' : 'insufficient-samples';
    results.set(target, { speed: null, speedSource: group.length === 2 ? 'pairwise' : null, speedPercentiles: historyPercentiles, speedReason: reason });
  }

  const describe = (pool) => ({ runs: pool.contributingRuns.size, tpsSamples: pool.tpsPool.length, ttftSamples: pool.ttftPool.length });
  const countSource = (source) => done.filter((t) => results.get(t)?.speedSource === source).length;
  const pairwiseTargets = countSource('pairwise');
  const historyTargets = countSource('history');
  const batchTargets = countSource('batch');
  const mode = batchTargets && historyTargets ? 'mixed' : batchTargets ? 'batch' : historyTargets ? 'history' : pairwiseTargets ? 'pairwise' : 'none';
  const sourceCounts = { ...(batchTargets ? { batchTargets } : {}), ...(historyTargets ? { historyTargets } : {}), ...(pairwiseTargets ? { pairwiseTargets } : {}) };
  let speedPool;
  if (pools.size <= 1) {
    const only = [...pools.values()][0];
    speedPool = {
      ...(only ? describe(only) : { runs: 0, tpsSamples: 0, ttftSamples: 0 }),
      effort: only?.effort ?? fallbackEffort ?? 'default',
      minSamples,
      mode,
      ...sourceCounts,
    };
  } else {
    const byEffort = {};
    let runs = 0, tpsSamples = 0, ttftSamples = 0;
    for (const pool of pools.values()) {
      const d = describe(pool);
      byEffort[pool.effort] = d;
      runs += d.runs; tpsSamples += d.tpsSamples; ttftSamples += d.ttftSamples;
    }
    speedPool = { effort: 'mixed', runs, tpsSamples, ttftSamples, minSamples, byEffort, mode, ...sourceCounts };
  }
  return { results, speedPool, done };
}
