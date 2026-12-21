/**
 * 饱和题识别与权重自适应（纯规则、确定性、不调用模型、不发请求）。
 *
 * 背景：长期满分的“饱和题”对区分模型没有贡献——大家都能满分，权重却照占。
 * 本模块从历史 run 的 `target.capability.caseStats`（逐题满分率 / 方差 / 均值）识别饱和题：
 *   - 有效样本数 >= SATURATION_MIN_SAMPLES（默认 8 个单题采样）；
 *   - 满分率（score >= 1 的采样占比）>= SATURATION_FULL_RATE（0.9）；
 *   - 采样方差 <= SATURATION_MAX_VARIANCE（0.02）。
 * 命中者按 SATURATION_WEIGHT_FACTOR（0.5）降权（不低于 SATURATION_MIN_WEIGHT），
 * 腾出的权重按基础权重比例挪给「组合题（tool-loop / tool-loop-revise / code-compose-csv / needle-3）
 * 与 hard 题（difficulty === 'hard'）」，总权重与基础权重保持一致（除非没有可接收的优先题）。
 * 接近满分（满分率 >= AUTO_VARIANCE_FULL_RATE，默认 0.8）的题进入 `autoVariance`：
 * 即使能力方差模式（capabilityVariance）关闭，也会自动重复采样 2 次并报告 mean ± spread。
 *
 * 口径：只统计 status === 'done'、非 retryOf、且 `run.capabilityProfile === CAPABILITY_PROFILE` 的历史 run；
 * 旧记录（无 capabilityProfile / caseStats）不参与。全部结果只用「基础权重 + 历史统计」决定，同输入必然同输出。
 */
import { capabilityCases } from './cases.js';
import { round } from './util.js';

/** 能力用例口径版本：新增/修改用例或判分语义时递增，旧口径记录不参与饱和统计。 */
export const CAPABILITY_PROFILE = '2026-12-cap-v2';
/** 判定饱和题所需的最少单题采样数（跨历史 run 的目标累计，方差模式按真实采样数计）。 */
export const SATURATION_MIN_SAMPLES = 8;
/** 满分率阈值：>= 90% 的采样满分视为长期满分。 */
export const SATURATION_FULL_RATE = 0.9;
/** 方差阈值：采样方差 <= 0.02（分数以 0–1 计）才算“稳定满分”。 */
export const SATURATION_MAX_VARIANCE = 0.02;
/** 饱和题降权系数与权重下限。 */
export const SATURATION_WEIGHT_FACTOR = 0.5;
export const SATURATION_MIN_WEIGHT = 0.5;
/** 近满分题自动采样阈值（满分率 >= 80% 且样本数达 SATURATION_MIN_SAMPLES）。 */
export const AUTO_VARIANCE_FULL_RATE = 0.8;
/** 组合题（多步 / 深度曲线）id：权重挪移的优先接收方（difficulty === 'hard' 也会接收）。 */
export const PRIORITY_CASE_IDS = ['tool-loop', 'tool-loop-revise', 'code-compose-csv', 'needle-3'];

let baseCache = null;
function baseCases() {
  if (!baseCache) baseCache = capabilityCases({ longContextChars: 24000, codeSeed: 1 });
  return baseCache;
}

/** 优先接收权重的题：组合题，或 difficulty === 'hard' 的题。 */
export function isPriorityCase(def) {
  return Boolean(def) && (PRIORITY_CASE_IDS.includes(def.id) || def.difficulty === 'hard');
}

/**
 * 汇总历史 run 的逐题统计。
 * @param {Array<object>} runs 历史 run（完整 run 或 store 摘要；摘要已带 capability.caseStats）
 * @returns {{ profile: string, runsUsed: number, cases: Array<{id:string,group:string,samples:number,runs:number,mean:number,variance:number,fullRate:number,fullSamples:number}> }}
 */
export function aggregateCaseStats(runs, { profile = CAPABILITY_PROFILE } = {}) {
  const acc = new Map();
  let runsUsed = 0;
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run || run.status !== 'done' || run.retryOf) continue;
    if ((run.capabilityProfile ?? null) !== profile) continue;
    let used = false;
    for (const target of Array.isArray(run.targets) ? run.targets : []) {
      // 摘要记录（store.toSummary）可能没有 target.status：只有明确非 done 的目标才排除。
      if (!target || (target.status && target.status !== 'done')) continue;
      for (const row of target.capability?.caseStats ?? []) {
        if (!row || typeof row.id !== 'string' || !Array.isArray(row.scores)) continue;
        const scores = row.scores.filter((v) => Number.isFinite(v));
        if (!scores.length) continue;
        const entry = acc.get(row.id) ?? { id: row.id, group: row.group ?? '', scores: [], runs: 0 };
        entry.scores.push(...scores);
        if (row.group) entry.group = row.group;
        entry.runs += 1;
        acc.set(row.id, entry);
        used = true;
      }
    }
    if (used) runsUsed += 1;
  }
  const cases = [];
  for (const entry of acc.values()) {
    const n = entry.scores.length;
    const mean = entry.scores.reduce((a, b) => a + b, 0) / n;
    const variance = entry.scores.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
    const fullSamples = entry.scores.filter((s) => s >= 1 - 1e-9).length;
    cases.push({
      id: entry.id,
      group: entry.group,
      samples: n,
      runs: entry.runs,
      mean: round(mean, 3),
      variance: round(variance, 4),
      fullRate: round(fullSamples / n, 3),
      fullSamples,
    });
  }
  cases.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { profile, runsUsed, cases };
}

/**
 * 完整分析：饱和判定 + 权重调整 + 自动采样名单。
 * @param {Array<object>} runs
 * @returns {{
 *   profile: string, runsUsed: number, samples: number,
 *   stats: Array<object>, saturated: string[], nearFull: string[],
 *   autoVariance: string[],
 *   baseWeights: Record<string, number>, weights: Record<string, number>,
 *   adjustments: Array<{id:string,from:number,to:number}>,
 *   freed: number,
 *   redistributed: Array<{id:string,from:number,to:number,gain:number,kind:'composite'|'hard'}>,
 * }}
 */
export function analyzeSaturation(runs, { profile = CAPABILITY_PROFILE } = {}) {
  const agg = aggregateCaseStats(runs, { profile });
  const defs = baseCases();
  const baseWeights = {};
  for (const def of defs) baseWeights[def.id] = def.weight ?? 1;
  const stats = [];
  const saturated = [];
  const nearFull = [];
  const autoVariance = [];
  for (const row of agg.cases) {
    const isSat = row.samples >= SATURATION_MIN_SAMPLES
      && row.fullRate >= SATURATION_FULL_RATE
      && row.variance <= SATURATION_MAX_VARIANCE;
    if (isSat) saturated.push(row.id);
    // 自动采样只给“接近满分但还没到饱和”的题：饱和题本身就长期满分（再采样只是浪费请求），
    // 边界题（如 8 次里 7 次满分）才需要多次采样报告 mean ± spread 来确认它到底稳不稳。
    const near = row.samples >= SATURATION_MIN_SAMPLES && row.fullRate >= AUTO_VARIANCE_FULL_RATE && !isSat;
    if (near) { autoVariance.push(row.id); nearFull.push(row.id); }
    stats.push({ ...row, saturated: isSat, nearFull: near });
  }
  const weights = { ...baseWeights };
  const adjustments = [];
  for (const id of saturated) {
    if (!(id in baseWeights)) continue;
    const from = baseWeights[id];
    const to = Math.max(SATURATION_MIN_WEIGHT, round(from * SATURATION_WEIGHT_FACTOR, 3));
    if (to < from) { weights[id] = to; adjustments.push({ id, from, to }); }
  }
  const freed = round(adjustments.reduce((sum, a) => sum + (a.from - a.to), 0), 3);
  const priority = defs.filter((def) => isPriorityCase(def) && !saturated.includes(def.id) && baseWeights[def.id] > 0);
  const priorityBase = priority.reduce((sum, def) => sum + baseWeights[def.id], 0);
  const redistributed = [];
  if (freed > 0 && priorityBase > 0) {
    for (let i = 0; i < priority.length; i++) {
      const def = priority[i];
      const from = baseWeights[def.id];
      // 最后一个接收方吃掉舍入残差，保证 Σ权重 严格守恒（不会因逐项 round(…,3) 漂移 0.001~0.002）。
      const gain = i === priority.length - 1
        ? round(freed - priority.slice(0, -1).reduce((sum, d) => sum + round(freed * (baseWeights[d.id] / priorityBase), 3), 0), 3)
        : round(freed * (from / priorityBase), 3);
      const to = round(from + gain, 3);
      weights[def.id] = to;
      redistributed.push({ id: def.id, from, to, gain, kind: PRIORITY_CASE_IDS.includes(def.id) ? 'composite' : 'hard' });
    }
  }
  return {
    profile,
    runsUsed: agg.runsUsed,
    samples: agg.cases.reduce((sum, row) => sum + row.samples, 0),
    stats,
    saturated,
    nearFull,
    autoVariance,
    baseWeights,
    weights,
    adjustments,
    freed,
    redistributed,
  };
}

/** 把权重应用到用例定义（只改 weight，不修改原数组/对象）。 */
export function applySaturation(cases, weights) {
  if (!weights) return cases;
  return (Array.isArray(cases) ? cases : []).map((item) => (item && typeof weights[item.id] === 'number' ? { ...item, weight: weights[item.id] } : item));
}
