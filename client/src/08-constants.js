__clientDef('constants', () => {
  /** 速度池最小样本数的兜底（服务端 run.summary.speedPool.minSamples 缺省时使用）。 */
  const MIN_SPEED_POOL_FALLBACK = 8;
  return { MIN_SPEED_POOL_FALLBACK };
});
