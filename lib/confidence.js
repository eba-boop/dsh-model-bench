/**
 * 统计置信度工具（纯函数、确定性、零依赖）：
 * - Wilson 区间：把 k/n 这种点估计换成 95% 置信区间，避免“3/4 → 0.75”被当成精确值；
 * - 均值区间：重复采样（方差模式 / 自动采样）的 mean ± spread 报告；
 * - 中位数 bootstrap 区间：对 TTFT / 吞吐 / ITL 这类偏态耗时指标做 95% 区间（固定种子，可复现）。
 * 口径：95% 正态近似（z=1.96），比例按 0–1 计；样本数不足时返回 null，不做外推。
 */
import { clamp, round } from './util.js';

/** 标准正态 95% 分位数。 */
export const Z95 = 1.96;
/** bootstrap 默认重采样次数与种子（固定种子保证同一输入每次得到同一区间）。 */
export const BOOTSTRAP_RESAMPLES = 2000;
export const BOOTSTRAP_SEED = 0x9e3779b1;

/** mulberry32：32 位确定性 PRNG，只用整数位运算，跨 Node 版本一致。 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 中位数 bootstrap 95% 区间。values 为有限数值样本；n < 2 时返回 null（单个样本无法估计离散度）。
 * 每次重采样从样本中有放回抽 n 个值，取中位数；对 2000 个中位数取 2.5% / 97.5% 分位。
 * @returns {{ low: number, high: number, median: number, n: number, resamples: number, level: number } | null}
 */
export function bootstrapMedianCI(values, { resamples = BOOTSTRAP_RESAMPLES, seed = BOOTSTRAP_SEED, level = 0.95 } = {}) {
  const list = (Array.isArray(values) ? values : []).filter(Number.isFinite).sort((a, b) => a - b);
  const n = list.length;
  if (n < 2) return null;
  const count = Math.max(200, Math.floor(Number(resamples) || BOOTSTRAP_RESAMPLES));
  const rnd = mulberry32((Number(seed) >>> 0) || BOOTSTRAP_SEED);
  const medians = new Array(count);
  for (let r = 0; r < count; r += 1) {
    const sample = new Array(n);
    for (let i = 0; i < n; i += 1) sample[i] = list[Math.floor(rnd() * n)];
    sample.sort((a, b) => a - b);
    const mid = n >> 1;
    medians[r] = n % 2 ? sample[mid] : (sample[mid - 1] + sample[mid]) / 2;
  }
  medians.sort((a, b) => a - b);
  const alpha = (1 - level) / 2;
  const loIndex = Math.max(0, Math.min(count - 1, Math.floor(alpha * (count - 1))));
  const hiIndex = Math.max(0, Math.min(count - 1, Math.ceil((1 - alpha) * (count - 1))));
  const mid = n >> 1;
  const median = n % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
  return {
    low: round(medians[loIndex], 3),
    high: round(medians[hiIndex], 3),
    median: round(median, 3),
    n,
    resamples: count,
    level,
  };
}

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
