/**
 * 成本核算（P2）：价格表、计划前估算、运行结束实际成本。
 * 价格单位：每 1,000,000 tokens 的货币金额；未配置价格的 target 成本为 null（不按 0 计）。
 * 价格表示例：{ "magpie::qwenwork/deepseek-flash": { input: 2, cacheRead: 0.5, cacheWrite: 2, output: 8, currency: "CNY" } }
 * 匹配顺序：provider::model → provider::* → *::* → *。可选字段缺省：cacheRead/cacheWrite 回落到 input。
 */
import { round } from './util.js';

export const PRICING_UNIT = 1_000_000;
export const PRICING_PRESETS = Object.freeze({
  quick: Object.freeze({ suites: ['capability'], repeats: 1, capabilitySamples: 1, capabilityVariance: false }),
  standard: Object.freeze({ suites: ['perf', 'capability', 'stability'], repeats: 3, stabilityRepeats: 4, capabilitySamples: 3, capabilityVariance: false }),
  deep: Object.freeze({ suites: ['perf', 'capability', 'stability'], repeats: 3, stabilityRepeats: 6, capabilitySamples: 3, capabilityVariance: true }),
});

export function normalizePricing(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  const num = (value) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : 0);
  for (const [key, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const input = num(value.input);
    out[key] = {
      input,
      cacheRead: num(value.cacheRead ?? input),
      cacheWrite: num(value.cacheWrite ?? input),
      output: num(value.output),
      currency: typeof value.currency === 'string' ? value.currency : '',
      asOf: typeof value.asOf === 'string' ? value.asOf : null,
      source: typeof value.source === 'string' ? value.source : null,
    };
  }
  return out;
}

export function priceFor(pricing, provider, model) {
  if (!pricing || typeof pricing !== 'object') return null;
  const keys = [`${provider}::${model}`, `${provider}::*`, '*::*', '*'];
  for (const key of keys) if (pricing[key]) return pricing[key];
  return null;
}

/** 按 token 数与单价（每 1M tokens）算成本。 */
export function tokensCost(tokens, price) {
  if (!price) return null;
  const t = tokens || {};
  const cost = ((t.input ?? 0) * price.input + (t.cacheRead ?? 0) * price.cacheRead + (t.cacheWrite ?? 0) * price.cacheWrite + (t.output ?? 0) * price.output) / PRICING_UNIT;
  return round(cost, 6);
}

/** 单条探针（summarizeProbe 字段）→ 成本。 */
export function probeCost(probe, price) {
  if (!price || !probe) return null;
  return tokensCost({
    input: probe.inputTokens ?? 0, cacheRead: probe.cacheReadTokens ?? 0, cacheWrite: probe.cacheWriteTokens ?? 0, output: probe.outputTokens ?? 0,
  }, price);
}

/**
 * 运行结束后的实际成本汇总（按 target.probes；也兼容无 probes 的摘要记录 → 返回 null total）。
 * @returns {{ currency: string|null, mixedCurrency: boolean, total: number|null, byTarget: Array<object>, bySuite: Record<string, number|null> }}
 */
export function computeRunCost(targets, rawPricing) {
  const pricing = normalizePricing(rawPricing);
  const byTarget = [];
  const bySuite = {};
  const currencies = new Set();
  let total = 0;
  let priced = 0;
  for (const target of Array.isArray(targets) ? targets : []) {
    const price = priceFor(pricing, target?.provider, target?.model);
    const probes = Array.isArray(target?.probes) ? target.probes : [];
    const tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    let targetCost = 0;
    // P0-2：续跑合并 run 里 reused 探针是旧请求，不再是本轮新增成本；tokens 与 cost 只统计新增请求。
    for (const probe of probes) {
      if (probe?.reused === true) continue;
      tokens.input += probe?.inputTokens ?? 0;
      tokens.cacheRead += probe?.cacheReadTokens ?? 0;
      tokens.cacheWrite += probe?.cacheWriteTokens ?? 0;
      tokens.output += probe?.outputTokens ?? 0;
    }
    if (!price) {
      byTarget.push({ key: target?.key ?? null, label: target?.label ?? null, currency: null, cost: null, costPerSolved: null, tokens, unpriced: true });
      continue;
    }
    priced += 1;
    if (price.currency) currencies.add(price.currency);
    for (const probe of probes) {
      if (probe?.reused === true) continue;
      const c = probeCost(probe, price) ?? 0;
      targetCost += c;
      const suite = probe?.suite ?? 'unknown';
      bySuite[suite] = round((bySuite[suite] ?? 0) + c, 6);
    }
    targetCost = round(targetCost, 6);
    total += targetCost;
    const solved = Number.isFinite(target?.capability?.score) ? target.capability.score / 100 : null;
    const costPerSolved = targetCost != null && solved != null && solved > 0 ? round(targetCost / solved, 6) : null;
    byTarget.push({
      key: target?.key ?? null, label: target?.label ?? null, currency: price.currency || null, cost: targetCost, costPerSolved,
      priceAsOf: price.asOf ?? null, priceSource: price.source ?? null, tokens,
    });
  }
  return {
    currency: currencies.size ? [...currencies][0] : null,
    mixedCurrency: currencies.size > 1,
    total: priced ? round(total, 6) : null,
    byTarget,
    bySuite,
  };
}

/**
 * 计划阶段成本估算：inputTokens（按字符估） + outputCapTokens（按 maxTokens 上限）→ 按 target 价格估算。
 * @param {Array<{suite:string, estimate?:{inputTokens?:number, outputCapTokens?:number}}>} plan
 * @param {{provider?:string, model?:string}} route
 * @param {object} rawPricing
 */
export function estimatePlanCost(plan, route, rawPricing) {
  const price = priceFor(normalizePricing(rawPricing), route?.provider, route?.model);
  if (!price) return null;
  let inputTokens = 0, outputCapTokens = 0;
  for (const item of Array.isArray(plan) ? plan : []) {
    inputTokens += item?.estimate?.inputTokens ?? 0;
    outputCapTokens += item?.estimate?.outputCapTokens ?? 0;
  }
  const cost = tokensCost({ input: inputTokens, output: outputCapTokens }, price);
  return { provider: route?.provider ?? null, model: route?.model ?? null, inputTokens, outputCapTokens, cost, currency: price.currency || null };
}

/** 用历史真实 usage 估算成本（provider 回传 token 优先于字符估算）。 */
export function estimateCostFromUsage(inputTokens, outputTokens, route, rawPricing) {
  const price = priceFor(normalizePricing(rawPricing), route?.provider, route?.model);
  if (!price) return null;
  const cost = tokensCost({ input: inputTokens ?? 0, output: outputTokens ?? 0 }, price);
  return { provider: route?.provider ?? null, model: route?.model ?? null, inputTokens: inputTokens ?? 0, outputCapTokens: outputTokens ?? 0, cost, currency: price.currency || null, source: 'history' };
}
