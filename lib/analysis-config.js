/**
 * 进阶分析的版本与默认开关。
 * 原始探针、逐题 caseStats、性能指标与实际生效档位始终完整记录；这里只控制派生分析是否计算/展示。
 */
export const ADVANCED_VERSION = 1;

/**
 * 进阶分析默认开关：
 * - fit：默认开启，计算任务适配推荐；
 * - saturationWeights：默认关闭，避免能力分随历史样本变化；关闭时仍计算去饱和参考分；
 * - autoVariance：默认开启，近满分题自动重复采样 2 次（只降低随机波动，不改变能力分期望）；
 * - drift：默认开启，与上一次同口径运行比较能力分。
 */
export const DEFAULT_ANALYSIS_FLAGS = Object.freeze({
  fit: true,
  saturationWeights: false,
  autoVariance: true,
  drift: true,
});

/**
 * 只接受布尔开关；缺省/非法值回落到默认值。
 * @param {Record<string, any>} [raw]
 * @returns {{ fit: boolean, saturationWeights: boolean, autoVariance: boolean, drift: boolean }}
 */
export function normalizeAnalysisFlags(raw = {}) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const bool = (value, fallback) => (typeof value === 'boolean' ? value : fallback);
  return {
    fit: bool(source.fit, DEFAULT_ANALYSIS_FLAGS.fit),
    saturationWeights: bool(source.saturationWeights, DEFAULT_ANALYSIS_FLAGS.saturationWeights),
    autoVariance: bool(source.autoVariance, DEFAULT_ANALYSIS_FLAGS.autoVariance),
    drift: bool(source.drift, DEFAULT_ANALYSIS_FLAGS.drift),
  };
}
