/**
 * 多维能力画像与公开权重预设（P2）：能力 / 速度 / 成本效率 / 可靠性，成本不混入能力分。
 * 预设以 JSON 形式公开（DIMENSION_PRESETS），支持敏感度分析（不同预设间的分差）。
 */
export const DIMENSION_PRESETS = Object.freeze({
  balanced: Object.freeze({ label: '均衡', weights: { capability: 0.4, speed: 0.2, costEfficiency: 0.15, reliability: 0.25 } }),
  writing: Object.freeze({ label: '写作', weights: { capability: 0.5, speed: 0.15, costEfficiency: 0.1, reliability: 0.25 } }),
  code: Object.freeze({ label: '代码', weights: { capability: 0.55, speed: 0.15, costEfficiency: 0.1, reliability: 0.2 } }),
  agent: Object.freeze({ label: 'Agent', weights: { capability: 0.35, speed: 0.15, costEfficiency: 0.15, reliability: 0.35 } }),
  value: Object.freeze({ label: '性价比', weights: { capability: 0.25, speed: 0.15, costEfficiency: 0.45, reliability: 0.15 } }),
});

export function dimensionProfile(target = {}) {
  let costEfficiency = null;
  if (Number.isFinite(target.costPerSolved) && target.costPerSolved !== null) {
    costEfficiency = target.costPerSolved <= 0 ? 100 : Math.max(0, Math.min(100, 100 / (1 + target.costPerSolved * 10)));
  }
  return {
    capability: Number.isFinite(target.axes?.capability) ? target.axes.capability : (Number.isFinite(target.capability?.score) ? target.capability.score : null),
    speed: Number.isFinite(target.axes?.speed) ? target.axes.speed : null,
    costEfficiency,
    reliability: Number.isFinite(target.stability?.score) ? target.stability.score : (Number.isFinite(target.axes?.stability) ? target.axes.stability : null),
  };
}

export function weightedProfile(dimensions, weights) {
  let w = 0, sum = 0;
  for (const [key, weight] of Object.entries(weights ?? {})) {
    const value = dimensions?.[key];
    if (Number.isFinite(value) && Number.isFinite(weight) && weight > 0) { w += weight; sum += value * weight; }
  }
  return w > 0 ? Math.round((sum / w) * 10) / 10 : null;
}

export function computeProfiles(target) {
  const dimensions = dimensionProfile(target);
  const presets = {};
  for (const [name, preset] of Object.entries(DIMENSION_PRESETS)) presets[name] = { label: preset.label, weights: preset.weights, score: weightedProfile(dimensions, preset.weights) };
  const scores = Object.values(presets).map((p) => p.score).filter(Number.isFinite);
  return { dimensions, presets, sensitivity: scores.length ? Math.round((Math.max(...scores) - Math.min(...scores)) * 10) / 10 : null };
}
