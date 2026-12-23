/**
 * 官方 runner 调度纯函数（无网络/无模型调用）：
 * - 每模型 ≥3 时段 × 3 天排程（可配 days/slots）；
 * - 同轮 canary 配对；
 * - 重试与延迟分离（retryCount / latency 单独字段）；
 * - 多轮能力/速度/成本取中位数聚合。
 */
export function buildSchedule(models, { days = 3, slots = ['09:00', '14:00', '20:00'], startDate = '2026-01-01', canary = null } = {}) {
  const rows = [];
  const start = new Date(`${startDate}T00:00:00Z`);
  for (let d = 0; d < days; d += 1) {
    const date = new Date(start.getTime() + d * 86400000).toISOString().slice(0, 10);
    for (const slot of slots) {
      for (const model of models) rows.push({ id: `${date}T${slot}::${model}`, date, slot, model, canary: canary ?? null, paired: Boolean(canary) });
    }
  }
  return rows;
}
export function median(values) {
  const list = (Array.isArray(values) ? values : []).filter(Number.isFinite).sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = list.length >> 1;
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}
/** 把同模型的多次运行（每轮一个 {metric: value}）按指标取中位数；缺失跳过。 */
export function aggregateRuns(runs, metrics = ['capability', 'speed', 'stability', 'costPerSolved']) {
  const out = {};
  for (const metric of metrics) out[metric] = median((Array.isArray(runs) ? runs : []).map((r) => r?.[metric]));
  return out;
}
/** 相对 canary：同轮（同 date/slot）的模型指标 / canary 指标，再跨轮取中位数。 */
export function relativeToCanary(modelRuns, canaryRuns, metric = 'decodeTps') {
  const bySlot = new Map((Array.isArray(canaryRuns) ? canaryRuns : []).map((r) => [`${r.date}::${r.slot}`, r]));
  const ratios = [];
  for (const run of Array.isArray(modelRuns) ? modelRuns : []) {
    const c = bySlot.get(`${run.date}::${run.slot}`);
    if (c && Number.isFinite(run?.[metric]) && Number.isFinite(c?.[metric]) && c[metric] !== 0) ratios.push(run[metric] / c[metric]);
  }
  return { metric, samples: ratios.length, medianRatio: median(ratios) };
}
/** 重试与延迟分离：retryCount 单列；延迟只取首次成功那次（不把重试等待混进延迟）。 */
export function separateRetryLatency(attempts = []) {
  const list = Array.isArray(attempts) ? attempts : [];
  const firstOk = list.find((a) => a && a.ok === true);
  return {
    retryCount: Math.max(0, list.length - 1),
    attempts: list.length,
    latencyMs: firstOk && Number.isFinite(firstOk.ms) ? firstOk.ms : null,
    retryWaitMs: list.slice(0, Math.max(0, list.findIndex((a) => a && a.ok === true))).reduce((sum, a) => sum + (Number.isFinite(a?.ms) ? a.ms : 0), 0),
  };
}
