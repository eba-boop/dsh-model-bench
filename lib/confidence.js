/**
 * 统计置信度工具（纯函数、确定性、零依赖）：
 * - Wilson 区间：把 k/n 这种点估计换成 95% 置信区间，避免“3/4 → 0.75”被当成精确值；
 * - 均值区间：重复采样（方差模式 / 自动采样）的 mean ± spread 报告；
 * 口径：95% 正态近似（z=1.96），比例按 0–1 计；样本数不足时返回 null，不做外推。
 */
import { clamp, round } from './util.js';

/** 标准正态 95% 分位数。 */
export const Z95 = 1.96;

/**
 * Wilson score interval（95%）。k 为成功次数，n 为总次数；n<=0 或 k 越界返回 null。
 * @returns {{ n: number, k: number, rate: number, low: number, high: number, halfWidth: number } | null}
 */
export function wilsonInterval(k, n, z = Z95) {
  const total = Number(n);
  const hits = Number(k);
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(hits) || hits < 0 || hits > total) return null;
  const p = hits / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return {
    n: total,
    k: hits,
    rate: round(p, 3),
    low: round(clamp(center - half, 0, 1), 3),
    high: round(clamp(center + half, 0, 1), 3),
    halfWidth: round(half, 3),
  };
}

/**
 * 文本形式：`3/4 → 0.75 [0.30, 0.95]`（rate 与区间都保留两位小数）。
 * 传入 wilsonInterval 的结果对象或 (k, n) 二选一。
 */
export function formatWilson(k, n) {
  const w = typeof k === 'object' && k ? k : wilsonInterval(k, n);
  if (!w) return null;
  const f = (v) => v.toFixed(2);
  return `${w.k}/${w.n} → ${f(w.rate)} [${f(w.low)}, ${f(w.high)}]`;
}

/**
 * 重复采样的均值±标准误（95%）。scores 为 0–1 的采样分数；样本数 < 2 时区间为 null。
 * @returns {{ n: number, mean: number|null, spread: number|null, halfWidth: number|null, low: number|null, high: number|null }}
 */
export function meanInterval(scores) {
  const list = (Array.isArray(scores) ? scores : []).filter(Number.isFinite);
  if (!list.length) return { n: 0, mean: null, spread: null, halfWidth: null, low: null, high: null };
  const n = list.length;
  const mean = list.reduce((a, b) => a + b, 0) / n;
  const spread = Math.max(...list) - Math.min(...list);
  let halfWidth = null;
  if (n >= 2) {
    const variance = list.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
    halfWidth = Z95 * Math.sqrt(variance / n);
  }
  return {
    n,
    mean: round(mean, 3),
    spread: round(spread, 3),
    halfWidth: halfWidth == null ? null : round(halfWidth, 3),
    low: halfWidth == null ? null : round(clamp(mean - halfWidth, 0, 1), 3),
    high: halfWidth == null ? null : round(clamp(mean + halfWidth, 0, 1), 3),
  };
}
