/**
 * 连续运行期错误熔断器（P0）。
 *
 * 一次掉线的网关不应该被拿来给模型打 50 个 0 分。熔断器只观察"不是模型能力问题"的运行期失败
 * （infra / config / unknown；不含 budget、model、skipped）：
 *   - 连续 N 个运行期失败（默认 3），或
 *   - 至少检查了 minChecked 个探针（默认 8）且其中 >= rateThreshold（默认 25%）是运行期失败
 * 时触发。触发后调用方停止后续探针，并把整轮标 invalid。
 *
 * 熔断状态是纯数据对象，便于落盘与测试；不参与模型评分。
 */

export const CIRCUIT_DEFAULTS = Object.freeze({
  consecutiveThreshold: 3,
  minChecked: 8,
  rateThreshold: 0.25,
});

export function createCircuitBreaker(overrides = {}) {
  const options = { ...CIRCUIT_DEFAULTS, ...(overrides || {}) };
  return {
    tripped: false,
    reason: null,
    trippedAt: null,
    targetKey: null,
    probeLabel: null,
    probeSeq: null,
    consecutive: 0,
    checked: 0,
    invalidating: 0,
    consecutiveThreshold: options.consecutiveThreshold,
    minChecked: options.minChecked,
    rateThreshold: options.rateThreshold,
  };
}

/**
 * 观察一个已分类的探针；返回本探针是否刚刚触发熔断。
 * @param {object} breaker
 * @param {{failureClass?: string, label?: string, seq?: number}} probe 已写入 failureClass 的探针
 * @param {{targetKey?: string}} [context]
 */
export function observeCircuitBreaker(breaker, probe, context = {}) {
  if (!breaker || breaker.tripped) return false;
  const cls = probe?.failureClass;
  // 计划内跳过（没有执行）不属于有效观察；不计数也不打断连续失败。
  if (!cls || cls === 'skipped') return false;
  breaker.checked += 1;
  // 完整响应 + 判分失败是 model；预算耗尽也属于本地方案问题。它们不是运行期故障，
  // 但属于有效观察，因此打断“连续运行期失败”计数。
  if (cls !== 'infra' && cls !== 'config' && cls !== 'unknown') {
    breaker.consecutive = 0;
    return false;
  }
  breaker.invalidating += 1;
  breaker.consecutive += 1;
  const rate = breaker.checked > 0 ? breaker.invalidating / breaker.checked : 0;
  const byConsecutive = breaker.consecutive >= breaker.consecutiveThreshold;
  const byRate = breaker.checked >= breaker.minChecked && rate >= breaker.rateThreshold;
  if (!byConsecutive && !byRate) return false;
  breaker.tripped = true;
  breaker.reason = byConsecutive ? 'consecutive-runtime-failures' : 'runtime-failure-rate';
  breaker.trippedAt = new Date().toISOString();
  breaker.targetKey = context.targetKey ?? null;
  breaker.probeLabel = probe?.label ?? probe?.case ?? null;
  breaker.probeSeq = probe?.seq ?? null;
  return true;
}

/** 给 run / 摘要用的可序列化快照。 */
export function circuitSnapshot(breaker) {
  if (!breaker) return null;
  return {
    tripped: breaker.tripped === true,
    reason: breaker.reason ?? null,
    trippedAt: breaker.trippedAt ?? null,
    targetKey: breaker.targetKey ?? null,
    probeLabel: breaker.probeLabel ?? null,
    probeSeq: breaker.probeSeq ?? null,
    consecutive: breaker.consecutive ?? 0,
    checked: breaker.checked ?? 0,
    invalidating: breaker.invalidating ?? 0,
    consecutiveThreshold: breaker.consecutiveThreshold ?? CIRCUIT_DEFAULTS.consecutiveThreshold,
    minChecked: breaker.minChecked ?? CIRCUIT_DEFAULTS.minChecked,
    rateThreshold: breaker.rateThreshold ?? CIRCUIT_DEFAULTS.rateThreshold,
  };
}
