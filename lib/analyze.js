/**
 * 进阶分析门面：任务适配（fit）、饱和题权重/自动采样、去饱和参考分、漂移、速度来源说明。
 *
 * 设计原则：
 * - 原始探针、逐题 caseStats、性能指标与实际生效档位是事实，始终完整保留；
 * - 进阶指标是可由原始数据事后重算的缓存：run.advanced 记录版本、开关与计算时间；
 * - 对外只暴露 applyAdvanced / ADVANCED_VERSION / DEFAULT_ANALYSIS_FLAGS；
 * - fit.js、saturation.js 只由本模块引用（测试与兼容导出除外）。
 */
import { ADVANCED_VERSION, DEFAULT_ANALYSIS_FLAGS, normalizeAnalysisFlags } from './analysis-config.js';
import { capabilityCases, CAPABILITY_PROFILE } from './cases.js';
import { computeTargetFit } from './fit.js';
import { detectDrift } from './insights.js';
import { analyzeSaturation } from './saturation.js';
import { HISTORY_WINDOW, MIN_SPEED_POOL, computeSpeedModel } from './speed-pool.js';
import { PERF_PROFILE } from './bench.js';
import { round } from './util.js';

export { ADVANCED_VERSION, DEFAULT_ANALYSIS_FLAGS };

let baseWeightCache = null;
function baseWeights() {
  if (baseWeightCache) return baseWeightCache;
  const map = {};
  for (const def of capabilityCases({ longContextChars: 24000, codeSeed: 1 })) {
    if (def && typeof def.id === 'string') map[def.id] = Number.isFinite(def.weight) ? def.weight : 1;
  }
  baseWeightCache = map;
  return map;
}

function compactSaturation(saturation) {
  return {
    profile: saturation.profile,
    runsUsed: saturation.runsUsed,
    samples: saturation.samples,
    saturated: saturation.saturated,
    nearFull: saturation.nearFull,
    autoVariance: saturation.autoVariance,
    adjustments: saturation.adjustments,
    freed: saturation.freed,
    redistributed: saturation.redistributed,
    baseWeights: saturation.baseWeights,
    weights: saturation.weights,
  };
}

/** 饱和分析在两种 saturationWeights 模式下都要执行：即使不调权，也要拿 autoVariance 名单。 */
function ensureSaturation(run, history) {
  if (run.retryOf) return null;
  if (run.saturation && run.saturation.baseWeights && run.saturation.weights) return run.saturation;
  if (run.saturation && (Array.isArray(run.saturation.adjustments) || Array.isArray(run.saturation.redistributed))) {
    // 旧记录只存了调整明细，没有 weights 映射：由基础权重 + 调整明细还原，保持读取结果稳定。
    const base = baseWeights();
    const weights = { ...base };
    for (const row of run.saturation.adjustments ?? []) {
      if (row && typeof row.id === 'string' && Number.isFinite(row.to)) weights[row.id] = row.to;
    }
    for (const row of run.saturation.redistributed ?? []) {
      if (row && typeof row.id === 'string' && Number.isFinite(row.to)) weights[row.id] = row.to;
    }
    run.saturation = { ...run.saturation, baseWeights: base, weights };
    return run.saturation;
  }
  const computed = analyzeSaturation(history, { profile: run.capabilityProfile ?? CAPABILITY_PROFILE });
  run.saturation = compactSaturation(computed);
  return run.saturation;
}

/** 只读取已记录的逐题得分（caseStats 优先，缺失时由探针的 scores/score 聚合），不重新判分。 */
function caseStatsOf(target) {
  const stored = target?.capability?.caseStats;
  if (Array.isArray(stored) && stored.length) return stored;
  const map = new Map();
  for (const probe of Array.isArray(target?.probes) ? target.probes : []) {
    if (!probe || probe.suite !== 'capability' || probe.skipped) continue;
    const id = probe.case ?? probe.label;
    if (!id) continue;
    const entry = map.get(id) ?? { id, group: probe.group ?? '', scores: [] };
    const raw = Array.isArray(probe.scores) && probe.scores.length
      ? probe.scores.filter(Number.isFinite)
      : (Number.isFinite(probe.score) ? [probe.score] : []);
    entry.scores.push(...raw);
    map.set(id, entry);
  }
  return [...map.values()];
}

/** 按给定权重由已记录逐题得分重新汇总能力分（0–100），不触发任何模型调用。 */
function weightedCapability(caseStats, weights) {
  let weightSum = 0, scoreSum = 0;
  for (const row of caseStats) {
    const scores = Array.isArray(row?.scores) ? row.scores.filter(Number.isFinite) : [];
    if (!scores.length) continue;
    const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
    const weight = weights && Number.isFinite(weights[row.id]) ? weights[row.id] : 1;
    weightSum += weight;
    scoreSum += weight * mean;
  }
  return weightSum > 0 ? round((scoreSum / weightSum) * 100, 1) : null;
}

function applyTargetAdvanced(run, target, flags, history, saturation, speedInfo) {
  const perfProfile = run.perfProfile ?? PERF_PROFILE;
  const capabilityProfile = run.capabilityProfile ?? CAPABILITY_PROFILE;
  const info = speedInfo;
  target.speedSource = info?.speedSource ?? null;
  target.speedPercentiles = info?.speedPercentiles ?? null;
  target.fit = flags.fit ? computeTargetFit(target, { speedPercentiles: target.speedPercentiles ?? {} }) : null;

  // 去饱和参考分与基础分都只用已记录逐题得分按权重重新汇总，不改写 target.capability.score / axes。
  if (target.capability && typeof target.capability === 'object') {
    if (target.capability.invalid === true) {
      target.capability.baseScore = null;
      target.capability.desaturatedScore = null;
      target.capability.desaturatedDelta = null;
    } else {
      const rows = caseStatsOf(target);
      const base = rows.length ? weightedCapability(rows, saturation?.baseWeights ?? baseWeights()) : (target.capability.score ?? null);
      const desat = rows.length ? weightedCapability(rows, saturation?.weights ?? baseWeights()) : base;
      target.capability.baseScore = base;
      target.capability.desaturatedScore = desat;
      target.capability.desaturatedDelta = base != null && desat != null ? round(desat - base, 1) : null;
    }
  }

  if (flags.drift) {
    target.drift = detectDrift(
      {
        key: target.key, provider: target.provider, model: target.model, effort: target.effort ?? 'default',
        capability: target.axes?.capability ?? target.capability?.score ?? null, runId: run.id,
      },
      history,
      { perfProfile, capabilityProfile, scoreProfile: run.scoreProfile ?? 'legacy', runId: run.id },
    );
  } else {
    target.drift = null;
  }
}

/**
 * 计算并写入进阶分析缓存。可在 run 启动前调用（只计算饱和分析与 autoVariance 名单），
 * 也可在 run 完成或读取旧记录时调用（补算 fit / speedSource / 去饱和分 / 漂移）。
 */
export function applyAdvanced(run, { history = [], flags } = {}) {
  if (!run || typeof run !== 'object') return run;
  const resolvedFlags = normalizeAnalysisFlags(flags ?? run.options?.analysis);
  run.advanced = { version: ADVANCED_VERSION, flags: resolvedFlags, computedAt: new Date().toISOString() };
  // 自适应权重模式必须在 run 与摘要上都有显式标记（默认 fixed；仅 saturationWeights=true 时为 adaptive）。
  run.weightMode = resolvedFlags.saturationWeights ? 'adaptive' : 'fixed';
  const hist = Array.isArray(history) ? history : [];

  if (run.retryOf) {
    for (const target of Array.isArray(run.targets) ? run.targets : []) {
      if (!target) continue;
      target.fit = null;
      target.speedPercentiles = null;
      target.speedSource = null;
      target.drift = null;
    }
    return run;
  }

  const saturation = ensureSaturation(run, hist);
  const targets = Array.isArray(run.targets) ? run.targets : [];
  const done = targets.filter((t) => t && (t.status === 'done' || t.status === 'partial'));
  if (!done.length) return run; // 启动前的 queued 目标：只初始化 saturation / advanced，不计算派生分数。

  const speedModel = computeSpeedModel(targets, hist, {
    perfProfile: run.perfProfile ?? PERF_PROFILE,
    scoreProfile: run.scoreProfile ?? 'legacy',
    window: HISTORY_WINDOW,
    effort: run.options?.effort ?? 'default',
    minSamples: MIN_SPEED_POOL,
    runId: run.id ?? null,
  });
  for (const target of done) {
    applyTargetAdvanced(run, target, resolvedFlags, hist, saturation, speedModel.results.get(target));
  }
  if (!run.summary || typeof run.summary !== 'object') run.summary = {};
  run.summary.speedPool = speedModel.speedPool;
  run.summary.weightMode = run.weightMode;
  return run;
}
