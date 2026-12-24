/**
 * 评测引擎：直接用 ctx.llm.stream() 发起真实请求，所以测到的就是 DSH 聊天会走的同一条链路
 * （适配器 → 凭据 → 网关 → 渠道），插件本身不接触任何 API Key，也不写入任何会话日志。
 *
 * 本文件只保留：选项默认值、档位解析、runTarget 编排（按 buildPlan 的计划逐套件执行）、
 * 评分汇总（summarizeRun / capabilityScore / stabilityScore / targetMetrics）。
 * 单次调用与计时在 lib/engine.js；各套件的计划与执行在 lib/suites/*；计划装配在 lib/plan.js。
 */
import { clamp, median, round, finiteOrNull } from './util.js';
import { buildPlan, SUITE_ORDER, SUITE_RUNNERS } from './plan.js';
import { callOnce, callWithBudgetRetry, route, summarizeProbe } from './engine.js';
import { applyWeights, capabilityCases, EXEMPT_SKIP_REASONS, NEEDLE_CASE_ID } from './cases.js';
import { computeSpeedModel, HISTORY_WINDOW, MIN_SPEED_POOL } from './speed-pool.js';
import { bootstrapMedianCI, formatWilson, wilsonInterval } from './confidence.js';
import { DEFAULT_ANALYSIS_FLAGS, normalizeAnalysisFlags } from './analysis-config.js';
import { priceFor, probeCost, normalizePricing } from './cost.js';
import { applyAssessment, classifyProbe } from './failure.js';
import { createCircuitBreaker, observeCircuitBreaker } from './circuit-breaker.js';

export { callOnce, route, summarizeProbe };
export { PREFILL_SIZES } from './suites/perf.js';

export const DEFAULT_OPTIONS = {
  suites: ['perf', 'capability', 'stability'],
  // P1：默认每个 TTFT 档位与 decode 各采样 3 次，中位数更稳并给出 bootstrap 区间；显式 repeats=1/2 仍可用。
  repeats: 3,
  capabilitySamples: 1,
  warmup: 1,
  stabilityRepeats: 4,
  burst: 4,
  perfMaxTokens: 384,
  effort: 'default',
  timeoutMs: 120000,
  gapMs: 300,
  longContextChars: 24000,
  parallelTargets: 1,
  budgetRequests: 800,
  keepOutputChars: 1200,
  // 落盘隐私：standard=脱敏后保留有限输出原文；summary-only=不落模型原文/工具参数，只保留判定摘要。
  privacyMode: 'standard',
  vision: true,
  capabilityMaxTokens: 2048,
  // P0-3：安全/Agent 输出预算；null 表示跟随 capabilityMaxTokens（声明思考档时生效）。非思考模型仍用用例自身预算。
  securityMaxTokens: null,
  agentMaxTokens: null,
  // 瞬时错误（429 / 5xx / 网络抖动）每个探针自动重试的次数；0 表示关闭。
  retry: 1,
  // 能力分方差：weight ≥ 2 的头部用例重复取 2 次；探针的 score 取均值，另附 scores / spread / scoreRange。
  capabilityVariance: false,
  // P2：预设（quick/standard/deep）、费用硬闸与价格表（每 1M tokens）；load 套件并发参数；mirrorChat 保守开关。
  preset: null,
  exploratory: false,
  infraErrorThreshold: 0.05,
  canary: null,
  maxCost: 0,
  pricing: {},
  loadConcurrency: 8,
  loadWaves: 3,
  agentRounds: 4,
  mirrorChat: false,
  // P0 可靠性：每个目标先做 1 个极小的连通性预检探针（计入请求/预算/成本，不计分）；运行期失败熔断默认开启。
  preflight: true,
  circuitBreaker: true,
  // 进阶分析开关：只控制派生指标，不影响原始探针/逐题得分/性能指标的完整记录。
  analysis: normalizeAnalysisFlags(DEFAULT_ANALYSIS_FLAGS),
};

/**
 * 探针尺寸口径的版本戳：prefill 档位（含中文 ZH）、decode/burst 的输出长度、暗号文档长度或语料一变，
 * 历史速度数据就不可比。汇总速度百分位时只与同一 perfProfile 的历史 run 比较，旧数据自动排除。
 * v3：新增中文预填充档 ZH；暗号文档改为与 prefill-L 同源的 canonical 语料（seed 11）。
 */
export const PERF_PROFILE = '2026-12-v3';
/**
 * 评分口径版本：能力用例权重、综合分公式、等级阈值等任何变化都要递增。
 * 速度池与能力漂移只与同 scoreProfile 的记录比较；旧 run 缺少该字段时按 'legacy' 处理。
 */
export const SCORE_PROFILE = '2026-12-score-v3';

export function effortFor(meta, mode) {
  const efforts = meta?.efforts ?? [];
  if (!efforts.length) return undefined;
  if (mode === 'default' || !mode) return undefined;
  if (mode === 'off') return efforts.includes('off') ? 'off' : efforts[0];
  if (mode === 'max') return efforts[efforts.length - 1];
  return efforts.includes(mode) ? mode : undefined;
}

/**
 * 每个 target 的完整评测：按 buildPlan(options, meta) 的清单逐套件执行，probes 逐条回调出去，便于实时展示与落盘。
 * 新增套件：在 lib/suites/<name>.js 导出 suite/plan/run，并在 lib/plan.js 的 SUITE_ORDER / SUITE_RUNNERS 里登记一行。
 */
export async function runTarget(ctx, target, options, state, hooks = {}) {
  const { llm } = ctx;
  const signal = state.signal;
  // meta 为 null 表示模型声明未知（或未声明任何档位）：effortProbeLevel 返回 null，
  // buildPlan 不会加入“未声明档位校验”探针（与 /plan 预览一致：不预留该探针）。
  const meta = target.meta ?? null;
  const effort = effortFor(meta, options.effort);
  // 记录实际生效的档位（options.effort 可能是 default 或被映射到模型支持的第一个档位），供历史对比池分组与排查。
  target.effort = effort ?? 'default';
  const probes = [];
  // run.js 可能在 runTarget 之前写入 preflight 探针（占 target.probes[0]）；本地 probes 从 0 计数，
  // 因此 seq / 进度总数都要加上这个偏移，保持 seq 连续且 target.total 覆盖预检。
  const seqOffset = Array.isArray(target.probes) ? target.probes.length : 0;
  const breaker = (state.circuitBreaker ??= createCircuitBreaker());
  // 整轮共享预算：由 run.js 在 state.budget 里创建一份，所有目标共用（budgetRequests 是整轮上限，不是每目标）。
  // 单独调用 runTarget 的测试/工具没有传 state.budget 时退回本地预算，行为等价于单目标整轮。
  const budget = state.budget ?? { used: 0, limit: options.budgetRequests };
  const price = priceFor(normalizePricing(budget.pricing ?? options.pricing), target.provider, target.model);
  if (budget.costUsed == null) budget.costUsed = 0;
  if (budget.costLimit == null) budget.costLimit = options.maxCost ?? 0;
  let aborted = false;

  /**
   * 记一条已完成的探针。calls 是这条探针实际发出的请求数：普通探针 1，burst 聚合探针 = burst 路数，
   * 跳过（未发请求）的探针 0。请求数与预算只在这里按真实数量记一次，避免 burst 先加一次、emit 又加一次。
   */
  const emit = (probe, calls = 1) => {
    probe.seq = seqOffset + probes.length + 1;
    // burst/load 聚合探针已按子调用结果写入 aggregate 分类；其余探针在这里带着 metric/skip/判分上下文做最终归类。
    // aggregate 的 failureSource 为 'aggregate'，保留子调用分类，不能用一个空 code 的聚合壳重新猜成 unknown。
    if (!(probe.failureSource === 'aggregate' && typeof probe.failureClass === 'string')) {
      // truncate 是稳定性里按设计的小预算截断；effort-honesty 只验证档位声明（16 token 短答），
      // 两者即使 max-tokens 无正文也不属于“输出预算不足”；其余探针的 budget 归类由 P0-3 处理。
      applyAssessment(probe, classifyProbe(probe, { metric: probe.metric, expectedMaxTokens: probe.metric === 'truncate' || probe.metric === 'effort-honesty' }));
    }
    probes.push(probe);
    state.counts.calls += calls;
    state.counts.tokensIn += probe.inputTokens ?? 0;
    state.counts.tokensOut += probe.outputTokens ?? 0;
    state.counts.cacheReadTokens = (state.counts.cacheReadTokens ?? 0) + (probe.cacheReadTokens ?? 0);
    state.counts.cacheWriteTokens = (state.counts.cacheWriteTokens ?? 0) + (probe.cacheWriteTokens ?? 0);
    // P2：按价格表核算单条探针与累计费用；未配置单价时不写 cost 字段（不把未知当 0）。
    const cost = probeCost(probe, price);
    if (cost != null) {
      probe.cost = cost;
      probe.costCurrency = price.currency || null;
      budget.costUsed += cost;
    }
    budget.used += calls;
    if (options.circuitBreaker !== false) {
      const justTripped = observeCircuitBreaker(breaker, probe, { targetKey: target.key });
      if (justTripped) {
        aborted = true;
        state.issues.push(`[${target.label}] 运行期失败熔断：${breaker.reason}（${breaker.checked} 个有效观察中 ${breaker.invalidating} 个非模型失败；最后探针 ${probe.label ?? probe.case ?? '?'} ${probe.failureClass}/${probe.failureReason ?? ''}）`);
      }
    }
    hooks.onProbe?.(target, probe);
    return probe;
  };
  /** remaining: 本次要发出的请求数；预算不足以整波发出时返回 false，不超发。 */
  const gate = (remaining = 1) => {
    if (signal?.aborted) { aborted = true; return false; }
    if (state.circuitBreaker?.tripped) { aborted = true; return false; }
    if ((budget.costLimit ?? 0) > 0 && (budget.costUsed ?? 0) >= budget.costLimit) {
      aborted = true;
      if (!budget.costNoted) {
        budget.costNoted = true;
        state.issues.push(`[${target.label}] 费用预算 ${budget.costLimit} 已用尽（当前估算 ${round(budget.costUsed, 4)}），提前结束`);
      }
      return false;
    }
    if (budget.used + remaining > budget.limit) {
      aborted = true;
      // 预算耗尽后后续每个探针都会再调用 gate：提示只记一次，避免 issues 里堆出同样的多行。
      if (!budget.noted) { budget.noted = true; state.issues.push(`[${target.label}] 请求预算 ${budget.limit} 不足以再发 ${remaining} 个请求，提前结束`); }
      return false;
    }
    return true;
  };
  // P2 mirrorChat：宿主提供会话模板时在请求前加 system 模板；拿不到时明确降级为当前探针 prompt（不伪造模板）。
  const mirrorSystem = options.mirrorChat ? state.mirrorSystemPrompt : null;
  if (options.mirrorChat && !state.mirrorNoted) {
    state.mirrorNoted = true;
    if (!mirrorSystem) state.issues.push(`[${target.label}] mirrorChat 已开启，但宿主未提供会话模板接口，已降级为当前探针 prompt`);
  }
  const withMirror = (request) => (mirrorSystem
    ? { ...request, messages: [{ role: 'system', content: [{ type: 'text', text: String(mirrorSystem) }] }, ...(request.messages ?? [])] }
    : request);
  /** 按计划项发一条单请求探针：label/suite/calls 都来自计划项，保证执行与计划同源。 */
  const ask = async (item, request, extra = {}) => {
    const calls = item.calls ?? 1;
    if (!gate(calls)) return null;
    const result = await callOnce(llm, route(target, effort, withMirror(request)), { timeoutMs: options.timeoutMs, signal, retry: options.retry });
    return emit({ ...item.probe, suite: item.suite, label: item.label, ...extra, ...summarizeProbe(result, options) }, calls + (result.attempts ?? 1) - 1);
  };

  /**
   * 套件共用的一次调用：路由 + 单次执行（含瞬时错误重试，重试次数来自 options.retry）。
   * 返回值带 attempts（含重试的真实请求数），套件在 emit 时把它作为实际请求数上报。
   */
  const call = (request, overrides = {}) => callOnce(llm, route(target, effort, withMirror(request)), { timeoutMs: options.timeoutMs, signal, retry: options.retry, ...overrides });
  /** P0-3：内容型探针的调用入口=callOnce + 空 max-tokens 的 2 倍预算重试一次。性能/truncate/取消探针不使用它。 */
  const callBudget = (request, overrides = {}) => callWithBudgetRetry(llm, route(target, effort, withMirror(request)), { timeoutMs: options.timeoutMs, signal, retry: options.retry, ...overrides });

  // 能力用例只构建一次（文本 + 代码 + 多轮工具；needle 语料随 longContextChars 变化），plan 与 run 共用同一份定义。
  // 饱和题降权权重（state.capabilityWeights）与近满分题的自动采样名单（state.autoVariance）来自本轮启动时的历史统计；
  // 直接调用 runTarget 的测试/工具没有这两项时退回基础权重、不自动采样。
  const cache = {
    cases: applyWeights(capabilityCases({ longContextChars: options.longContextChars, codeSeed: options.codeSeed }), state.capabilityWeights ?? null),
    autoVariance: Array.isArray(state.autoVariance) ? state.autoVariance : [],
  };
  const rt = { ctx, llm, target, meta, effort, options, signal, state, probes, emit, gate, ask, call, callBudget, cases: cache.cases };
  // 失败探针重跑：target.onlyProbes 给出上一轮的失败探针键（suite + case/label），只保留命中的计划项。
  const fullPlan = buildPlan(options, meta, cache);
  // onlyProbes 存在（哪怕是空数组）就表示“只跑这些探针”：空数组 = 一条都不跑，绝不能当成全量。
  const only = Array.isArray(target.onlyProbes) ? new Set(target.onlyProbes) : null;
  const probeKeyOf = (item) => `${item.suite ?? ''}::${item.probe?.case ?? item.label ?? ''}`;
  const plan = only ? fullPlan.filter((item) => only.has(probeKeyOf(item))) : fullPlan;
  // 进度总数以实际计划为准（与预览的差别只在“档位校验探针”是否真的存在）。
  target.total = plan.length + seqOffset;
  for (const suiteName of SUITE_ORDER) {
    const items = plan.filter((item) => item.suite === suiteName);
    if (!items.length) continue;
    const runner = SUITE_RUNNERS[suiteName];
    const completed = await runner.run(rt, items);
    if (completed === false) break;
  }

  return { probes, aborted, plan };
}

/**
 * 汇总：能力分与稳定性是绝对分；速度分是相对历史样本的百分位（越高越快）。
 * 历史样本 = 最近 HISTORY_WINDOW 次已完成、口径相同（perfProfile）、实际思考档位相同、单路并发的 run 的全部目标。
 * 速度池常量与具体计算已抽到核心 lib/speed-pool.js；bench 继续 re-export 以保持旧导入兼容。
 */
export { HISTORY_WINDOW, MIN_SPEED_POOL };

/**
 * 非预期截断统计：finish==='max-tokens' 通常表示输出预算不够或模型啰嗦。
 * 稳定性套件的 truncate 探针按设计就要 max-tokens，是唯一豁免项；skipped 探针不计入分母。
 */
export function truncationStats(probes = []) {
  const list = Array.isArray(probes) ? probes.filter(Boolean) : [];
  // preflight 是连通性预检，不参与输出预算统计；默认的 truncate 探针按设计触发 max-tokens，也豁免；
  // 续跑合并 run 中来自旧 run 的 reused 探针不再重复统计（P0-2：truncation 只统计新增请求）。
  const checked = list.filter((p) => !p.skipped && p.metric !== 'truncate' && p.suite !== 'preflight' && p.reused !== true);
  const unexpected = checked.filter((p) => p.finish === 'max-tokens');
  return {
    checked: checked.length,
    truncated: unexpected.length,
    rate: checked.length ? round(unexpected.length / checked.length, 4) : null,
    labels: [...new Set(unexpected.map((p) => p.label ?? p.case ?? 'probe'))].slice(0, 20),
  };
}

/** 把各目标的截断统计汇成 run 级摘要（并补齐 target.truncation）。 */
function aggregateTruncation(targets = []) {
  let checked = 0, truncated = 0;
  const affected = [];
  for (const target of Array.isArray(targets) ? targets : []) {
    const row = target?.truncation ?? truncationStats(target?.probes ?? []);
    if (target) target.truncation = row;
    checked += row.checked;
    truncated += row.truncated;
    if (row.truncated > 0) {
      affected.push({
        key: target?.key ?? null, label: target?.label ?? null,
        checked: row.checked, truncated: row.truncated, rate: row.rate, labels: row.labels,
      });
    }
  }
  return { checked, truncated, rate: checked ? round(truncated / checked, 4) : null, affected };
}

export function summarizeRun(targets, { history = [], window = HISTORY_WINDOW, effort: fallbackEffort = targets[0]?.effort ?? 'default', retry = false, scoreProfile = SCORE_PROFILE } = {}) {
  // 失败探针重跑（retryOf）只跑上一轮失败/未满分的探针子集，不是一次完整评测：
  // 不产出 axes / grade，也不进入他人的速度对比池、漂移基线与趋势图（调用方用 retry:true 显式标记）。
  if (retry) {
    const truncation = aggregateTruncation(targets);
    for (const target of Array.isArray(targets) ? targets : []) {
      target.axes = { capability: null, speed: null, stability: null, overall: null };
      target.grade = 'n/a';
    }
    return {
      finishedAt: new Date().toISOString(),
      evaluated: 0,
      retry: true,
      truncation,
      speedPool: { runs: 0, tpsSamples: 0, ttftSamples: 0, effort: fallbackEffort ?? 'default', minSamples: MIN_SPEED_POOL, mode: 'history' },
    };
  }
  const done = targets.filter((t) => t.status === 'done' || t.status === 'partial');
  const truncation = aggregateTruncation(done);
  // 核心只算绝对分与相对速度百分位、综合分和等级；任务适配、速度来源徽标、去饱和参考分等由 analyze.js 统一补充。
  const speedModel = computeSpeedModel(done, history, {
    perfProfile: PERF_PROFILE,
    scoreProfile,
    window,
    effort: fallbackEffort,
    minSamples: MIN_SPEED_POOL,
    runId: targets[0]?.runId ?? null,
  });
  for (const target of done) {
    const info = speedModel.results.get(target) ?? { speed: null };
    const capability = target.capability?.score ?? null;
    const stability = target.stability?.score ?? null;
    const speed = info.speed ?? null;
    const overall = weightedOverall({ capability, speed, stability });
    target.axes = { capability, speed, stability, overall };
    let grade = overall == null ? 'n/a' : overall >= 85 ? 'A' : overall >= 70 ? 'B' : overall >= 55 ? 'C' : 'D';
    let gradePending = false;
    // 等级只在 CI 不跨阈值时给出；跨越 55/70/85 任一阈值标「待定」。
    const ci = target.capability?.ci95;
    if (overall != null && ci && Number.isFinite(ci.low) && Number.isFinite(ci.high)) {
      for (const boundary of [55, 70, 85]) {
        if (ci.low < boundary && boundary < ci.high) { gradePending = true; break; }
      }
    }
    target.grade = gradePending ? '待定' : grade;
    target.gradePending = gradePending;
  }
  return { finishedAt: new Date().toISOString(), evaluated: done.length, speedPool: speedModel.speedPool, truncation };
}

/** 综合分固定权重：能力 0.50、速度 0.25、稳定性 0.25；某维度缺席时按剩余权重归一（不改变各维度相对比重）。 */
const OVERALL_WEIGHTS = { capability: 0.5, speed: 0.25, stability: 0.25 };
export function weightedOverall(parts) {
  let weight = 0, sum = 0;
  for (const [key, w] of Object.entries(OVERALL_WEIGHTS)) {
    const v = parts[key];
    if (Number.isFinite(v)) { weight += w; sum += w * v; }
  }
  return weight > 0 ? round(sum / weight, 1) : null;
}

/** TTFT 抖动阈值：同一档位重复取样的极差超过 max(绝对 50ms, 相对 25% × 中位数) 即标 unstable。 */
export const TTFT_JITTER_ABS_MS = 50;
export const TTFT_JITTER_REL = 0.25;

export function targetMetrics(probes) {
  const by = (predicate) => probes.filter(predicate);
  // 只保留真正跑完且未被截断的 decode 样本；旧探针没有 reachedTarget/truncated 字段时按可用样本兼容。
  const decode = by((p) => p.metric === 'decode' && p.ok && p.warmup !== true && p.truncated !== true && p.reachedTarget !== false);
  const prefill = {};
  const jitter = {};
  const decodeTpsValues = decode.map((r) => r.tps).filter(Number.isFinite);
  const prefillSamples = { S: [], M: [], L: [], ZH: [] };
  const prefillRange = {};
  const prefillCI = {};
  for (const size of ['S', 'M', 'L', 'ZH']) {
    const rows = by((p) => p.metric === 'prefill' && p.size === size && p.warmup !== true);
    const good = rows.filter((r) => r.ok);
    prefill[size] = good.length ? round(median(good.map((r) => r.ttftMs ?? r.ms)), 0) : NaN;
    // TokenUsage 的计数是互斥的：inputTokens 只算未命中缓存的输入，完整提示词要加上缓存读写。
    prefill[`${size}in`] = good.length ? round(median(good.map((r) => (r.inputTokens ?? 0) + (r.cacheReadTokens ?? 0) + (r.cacheWriteTokens ?? 0))), 0) : NaN;
    // TTFT 抖动：同档位重复取样（repeats≥2）的极差与相对极差；超阈值标记 unstable（该档数据受本机/上游波动影响）。
    const ttfts = good.map((r) => r.ttftMs ?? r.ms).filter(Number.isFinite);
    prefillSamples[size] = ttfts.slice();
    prefillCI[size] = bootstrapMedianCI(ttfts, { seed: 0x51ab + size.charCodeAt(0) });
    prefillRange[size] = ttfts.length
      ? { min: round(Math.min(...ttfts), 0), max: round(Math.max(...ttfts), 0), range: round(Math.max(...ttfts) - Math.min(...ttfts), 0) }
      : null;
    if (ttfts.length >= 2) {
      const spread = Math.max(...ttfts) - Math.min(...ttfts);
      const mid = median(ttfts);
      const rel = mid > 0 ? spread / mid : 0;
      jitter[size] = { samples: ttfts.length, spreadMs: round(spread, 0), relSpread: round(rel, 3), stable: spread <= Math.max(TTFT_JITTER_ABS_MS, TTFT_JITTER_REL * mid) };
    } else {
      jitter[size] = { samples: ttfts.length, spreadMs: null, relSpread: null, stable: null };
    }
  }
  const cache = by((p) => p.metric === 'prefill' && p.size === 'L');
  // ITL（相邻分片间隔，首个分片之后才开始采样）：取 decode 各次探针的 P50/P95 中位数；maxGapMs 保留为最坏单次间隔。
  const itlP50 = decode.map((r) => r.itlP50Ms).filter(Number.isFinite);
  const itlP95 = decode.map((r) => r.itlP95Ms).filter(Number.isFinite);
  const sum = (list, key) => list.reduce((acc, r) => acc + (r[key] ?? 0), 0);
  const tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, reasoningChars: 0 };
  for (const p of probes) {
    tokens.input += p.inputTokens ?? 0;
    tokens.cacheRead += p.cacheReadTokens ?? 0;
    tokens.cacheWrite += p.cacheWriteTokens ?? 0;
    tokens.output += p.outputTokens ?? 0;
    tokens.reasoning += p.reasoningTokens ?? 0;
    tokens.reasoningChars += p.reasoningChars ?? 0;
  }
  const needle = probes.find((p) => p.case === NEEDLE_CASE_ID && p.ok !== false) ?? null;
  const needleReuse = needle ? needle.cacheReadTokens ?? 0 : 0;
  const needleInput = needle ? needle.inputTokens ?? 0 : 0;
  // 长上下文深度曲线：不改请求，只按 needle-3 判分产出的 depthHits（10% / 45% / 85% 三个埋针深度）汇总命中率。
  const depthRows = [];
  for (const p of probes) {
    if (!Array.isArray(p.depthHits)) continue;
    for (const hit of p.depthHits) {
      if (!Number.isFinite(hit?.depth)) continue;
      depthRows.push(hit);
    }
  }
  const depths = [];
  for (const hit of depthRows) {
    let row = depths.find((d) => d.depth === hit.depth);
    if (!row) { row = { depth: hit.depth, samples: 0, hits: 0 }; depths.push(row); }
    row.samples += 1;
    if (hit.hit) row.hits += 1;
  }
  depths.sort((a, b) => a.depth - b.depth);
  for (const row of depths) row.rate = row.samples ? round(row.hits / row.samples, 3) : null;
  return {
    prefillTTFT: { S: finiteOrNull(prefill.S), M: finiteOrNull(prefill.M), L: finiteOrNull(prefill.L), ZH: finiteOrNull(prefill.ZH) },
    prefillInput: { S: finiteOrNull(prefill.Sin), M: finiteOrNull(prefill.Min), L: finiteOrNull(prefill.Lin), ZH: finiteOrNull(prefill.ZHin) },
    decodeTps: decode.length ? round(median(decodeTpsValues), 1) : null,
    decodeTtft: decode.length ? round(median(decode.map((r) => r.ttftMs)), 0) : null,
    decodeTokens: decode.reduce((acc, r) => acc + (r.outputTokens ?? 0), 0),
    // 绝对指标配套的样本数、离散度与 95% bootstrap 中位数区间（仅在样本 ≥2 时给出区间）。
    samples: {
      decodeTps: decodeTpsValues.length,
      prefillTTFT: { S: prefillSamples.S.length, M: prefillSamples.M.length, L: prefillSamples.L.length, ZH: prefillSamples.ZH.length },
    },
    ci95: {
      level: 0.95,
      decodeTps: bootstrapMedianCI(decodeTpsValues, { seed: 0xdeca + 1 }),
      prefillTTFT: { S: prefillCI.S, M: prefillCI.M, L: prefillCI.L, ZH: prefillCI.ZH },
    },
    spread: {
      decodeTps: decodeTpsValues.length
        ? { min: round(Math.min(...decodeTpsValues), 1), max: round(Math.max(...decodeTpsValues), 1), range: round(Math.max(...decodeTpsValues) - Math.min(...decodeTpsValues), 1) }
        : null,
      prefillTTFT: prefillRange,
    },
    // 流式体验：ITL 的 P50 / P95（毫秒）与采样数；P50/P95 太低分片时退回 null。
    itlP50Ms: itlP50.length ? round(median(itlP50), 1) : null,
    itlP95Ms: itlP95.length ? round(median(itlP95), 1) : null,
    itlSamples: sum(decode, 'itlSamples'),
    burst: by((p) => p.metric === 'burst')[0] ?? null,
    cache: {
      firstCacheWrite: cache[0]?.cacheWriteTokens ?? 0,
      laterCacheRead: Math.max(0, ...cache.slice(1).map((r) => r.cacheReadTokens ?? 0)),
      effective: cache.slice(1).some((r) => (r.cacheReadTokens ?? 0) > 0),
    },
    // 缓存复用率：cacheRead / (未命中输入 + cacheRead)。包含供应商对系统提示词的缓存，故每轮有基础命中。
    cacheReuse: {
      rate: tokens.input + tokens.cacheRead > 0 ? round(tokens.cacheRead / (tokens.input + tokens.cacheRead), 3) : null,
      cacheReadTokens: tokens.cacheRead,
      uncachedInputTokens: tokens.input,
      cacheWriteTokens: tokens.cacheWrite,
    },
    // 跨套件缓存存活：长上下文 needle 探针与 prefill-L 同源同前缀，命中数 > 0 表示 prefill 写下的前缀缓存活到了 capability 套件。
    crossSuiteCache: {
      needle: needle ? { cacheReadTokens: needleReuse, inputTokens: needleInput, rate: needleReuse + needleInput > 0 ? round(needleReuse / (needleReuse + needleInput), 3) : null, hit: needleReuse > 0 } : null,
    },
    // 思考占比：reasoningTokens / outputTokens（上游若未回传 reasoningTokens 则为 0 且 reported=false；reasoningChars 仍可观察）。
    reasoning: {
      tokens: tokens.reasoning,
      outputTokens: tokens.output,
      rate: tokens.output > 0 ? round(tokens.reasoning / tokens.output, 3) : null,
      reported: tokens.reasoning > 0,
      reasoningChars: tokens.reasoningChars,
    },
    ttftJitter: jitter,
    ttftUnstable: ['S', 'M', 'L', 'ZH'].some((size) => jitter[size].stable === false),
    // 深度曲线：各深度命中数 / 采样数 / 命中率；没有 depthHits 的探针时为空数组。
    longContext: {
      case: NEEDLE_CASE_ID,
      samples: depthRows.length,
      depths,
    },
    worstGapMs: Math.max(0, ...by((p) => p.metric === 'decode').map((r) => r.maxGapMs ?? 0)),
  };
}

/**
 * 能力分：按“用例”聚合（方差模式下同 case 有多次采样，取均值作为该用例得分，权重只计一次），
 * 同时回报每个采样 ≥2 次的用例的 mean / spread（极差）与全部用例的汇总方差。
 */
export function capabilityScore(probes, { mandatoryWeight: mandatoryOverride } = {}) {
  const cases = new Map();
  for (const p of probes) {
    if (p.suite !== 'capability') continue;
    const id = p.case ?? p.label ?? `probe-${p.seq ?? cases.size}`;
    const entry = cases.get(id) ?? {
      id, group: p.group ?? '未分组', weight: p.weight ?? 1, difficulty: p.difficulty ?? 'mid', samples: [], exempt: false, skipReason: null,
      graderVersion: p.graderVersion ?? null, graderHash: p.graderHash ?? null,
    };
    if (p.skipped) {
      if (EXEMPT_SKIP_REASONS.has(p.skipped)) { entry.exempt = true; entry.skipReason = p.skipped; }
      else {
        // skip 不能免考：非白名单 skipped 一律按 0 分计入分母（并保留原始原因便于排查）。
        entry.samples.push(0);
        entry.skipReason = p.skipped;
      }
      cases.set(id, entry);
      continue;
    }
    if (p.score == null) {
      entry.samples.push(0);
      cases.set(id, entry);
      continue;
    }
    if (Number.isFinite(p.score)) {
      // 方差模式 / 自动采样的一条探针带 scores（多次采样的原始分）；饱和题统计需要逐次采样，而不是只看均值。
      const raw = Array.isArray(p.scores) && p.scores.length ? p.scores.filter(Number.isFinite) : [p.score];
      entry.samples.push(...raw);
    }
    cases.set(id, entry);
  }
  const scored = [];
  const skipped = [];
  const exempt = [];
  const variance = [];
  const caseStats = [];
  for (const entry of cases.values()) {
    if (entry.exempt) { skipped.push(entry.id); exempt.push({ id: entry.id, reason: entry.skipReason }); continue; }
    if (!entry.samples.length) { entry.samples.push(0); }
    const mean = entry.samples.reduce((a, b) => a + b, 0) / entry.samples.length;
    const spread = Math.max(...entry.samples) - Math.min(...entry.samples);
    const row = { id: entry.id, group: entry.group, weight: entry.weight, difficulty: entry.difficulty, mean, spread, samples: entry.samples.length };
    scored.push(row);
    caseStats.push({
      id: entry.id, group: entry.group, difficulty: entry.difficulty, graderVersion: entry.graderVersion, graderHash: entry.graderHash,
      scores: entry.samples.map((s) => round(s, 3)),
    });
    if (entry.samples.length > 1) variance.push({ case: entry.id, weight: entry.weight, samples: entry.samples, mean: round(mean, 3), spread: round(spread, 3) });
  }
  const weight = scored.reduce((sum, p) => sum + p.weight, 0);
  const gained = scored.reduce((sum, p) => sum + p.weight * p.mean, 0);
  // P2 覆盖率门槛：scoredWeight / mandatoryWeight ≥ 0.9 才出能力分；否则整轮 invalid、不出分不出等级。
  const mandatoryWeight = Number.isFinite(mandatoryOverride) && mandatoryOverride >= 0 ? mandatoryOverride : weight;
  const coverage = mandatoryWeight > 0 ? Math.min(1, weight / mandatoryWeight) : 1;
  const invalid = coverage < 0.9;
  // 按题目聚类 bootstrap 95% CI（重采样题目，不是重采样请求）；MDD = 区间半宽。
  let ci95 = null;
  if (!invalid && scored.length >= 2) {
    let a = 0x5eed1234 >>> 0;
    const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const resamples = 500; const values = []; const n = scored.length;
    for (let r = 0; r < resamples; r += 1) {
      let w = 0, g = 0;
      for (let i = 0; i < n; i += 1) { const row = scored[Math.floor(rnd() * n)]; w += row.weight; g += row.weight * row.mean; }
      values.push(w ? (g / w) * 100 : 0);
    }
    values.sort((x, y) => x - y);
    const q = (p) => values[Math.max(0, Math.min(values.length - 1, Math.floor(p * (values.length - 1))))];
    ci95 = { low: round(q(0.025), 1), high: round(q(0.975), 1), level: 0.95, resamples, clusters: n };
  }
  const mdd = ci95 ? round((ci95.high - ci95.low) / 2, 1) : null;
  const groups = {};
  // 按难度分档（easy / mid / hard）：分值口径与总能力分一致（加权均值 × 100），cases 为该档计分题数。
  const byDifficulty = {
    easy: { cases: 0, weight: 0, gained: 0, score: null },
    mid: { cases: 0, weight: 0, gained: 0, score: null },
    hard: { cases: 0, weight: 0, gained: 0, score: null },
  };
  for (const row of scored) {
    const g = (groups[row.group] ??= { weight: 0, gained: 0, cases: 0 });
    g.weight += row.weight;
    g.gained += row.weight * row.mean;
    g.cases += 1;
    const bucket = byDifficulty[row.difficulty] ? row.difficulty : 'mid';
    const d = byDifficulty[bucket];
    d.cases += 1;
    d.weight += row.weight;
    d.gained += row.weight * row.mean;
  }
  for (const g of Object.values(groups)) g.score = round((g.gained / Math.max(1e-9, g.weight)) * 100, 1);
  for (const d of Object.values(byDifficulty)) {
    d.score = d.weight > 0 ? round((d.gained / d.weight) * 100, 1) : null;
    d.weight = round(d.weight, 3);
    d.gained = round(d.gained, 3);
  }
  return {
    score: invalid || !weight ? null : round((gained / weight) * 100, 1),
    cases: scored.length,
    skipped,
    exempt,
    scoredWeight: round(weight, 3),
    mandatoryWeight: round(mandatoryWeight, 3),
    coverage: round(coverage, 3),
    invalid,
    ci95,
    mdd,
    ...(invalid ? { invalidReason: `scoredWeight/mandatoryWeight = ${coverage.toFixed(3)} < 0.9` } : {}),
    groups,
    byDifficulty,
    variance,
    // 逐题采样明细（供饱和题识别与权重自适应；只含分数，不含模型输出）。
    caseStats,
    graders: Object.fromEntries(caseStats.map((row) => [row.id, { version: row.graderVersion, hash: row.graderHash }])),
  };
}

/** 安全与鲁棒性套件得分：按 weight 加权（仅统计 suite === 'security' 的探针），与能力分口径一致。 */
export function securityScore(probes) {
  const scored = probes.filter((p) => p.suite === 'security' && Number.isFinite(p.score));
  const skipped = probes.filter((p) => p.suite === 'security' && p.score == null);
  const weight = scored.reduce((sum, p) => sum + (p.weight ?? 1), 0);
  const gained = scored.reduce((sum, p) => sum + (p.weight ?? 1) * p.score, 0);
  return {
    score: weight ? round((gained / weight) * 100, 1) : null,
    cases: scored.length,
    skipped: skipped.map((p) => p.case ?? p.label),
  };
}

export function stabilityScore(probes, discipline = []) {
  if (!probes.length && !discipline.length) return null;
  // invalidating：infra / config / budget / unknown。旧记录只有 infra 布尔时按 infra 处理。
  const invalidating = (d) => Boolean(d && (d.invalidating === true || d.infra === true));
  const infraErrors = (discipline ?? []).filter(invalidating).length;
  const usable = (discipline ?? []).filter((d) => d && !invalidating(d));
  discipline = usable;
  const total = discipline.length;
  const okRate = total ? discipline.filter((d) => d.ok).length / total : 0;
  const exactRate = total ? discipline.filter((d) => d.exact).length / total : 0;
  const emptyRate = total ? discipline.filter((d) => d.empty).length / total : 0;
  const truncate = probes.find((p) => p.metric === 'truncate');
  const stop = probes.find((p) => p.metric === 'stop-seq');
  const cancel = probes.find((p) => p.metric === 'cancel');
  // 统一的跳过语义：探针不存在、或标了 skipped（例如宿主适配器不支持 stop 参数、请求因预算没发出去），
  // 一律不计入收尾率，既不算成功也不扣分。只有"真的执行了却没按要求收尾"才记 0。
  const skipped = (p) => !p || Boolean(p.skipped);
  const graceful = [];
  if (!skipped(truncate)) graceful.push(truncate.finish === 'max-tokens' ? 1 : 0);
  if (!skipped(stop)) graceful.push(stop.ok && !String(stop.text ?? '').includes('###') ? 1 : 0);
  if (!skipped(cancel)) graceful.push(cancel.finish === 'aborted' || cancel.ok ? 1 : 0);
  const gracefulRate = graceful.length ? graceful.reduce((a, b) => a + b, 0) / graceful.length : 0;
  const errors = discipline.filter((d) => !d.ok).map((d) => d.code).filter(Boolean);
  // 有收尾探针才计入收尾权重：全部被跳过时把 15 分按 60:25 摊给成功率与精确率；一个都没有时（如只跑了极短的
  // 稳定性子集）直接按 60:25 归一。最后 clamp 到 [0, 100]，极端组合不会算出负分。
  const raw = graceful.length > 0
    ? okRate * 60 + exactRate * 25 + gracefulRate * 15 - emptyRate * 10
    : ((okRate * 60 + exactRate * 25) / 85) * 100 - emptyRate * 10;
  const hasDiscipline = discipline.length > 0;
  const score = hasDiscipline ? clamp(raw, 0, 100) : (graceful.length ? clamp(gracefulRate * 100, 0, 100) : null);
  // 统计置信度：把 3/4 → 0.75 这类点估计换成 95% Wilson 区间，小样本时区间宽，提示不要过度解读。
  const okHits = discipline.filter((d) => d.ok).length;
  const exactHits = discipline.filter((d) => d.exact).length;
  const gracefulHits = graceful.reduce((a, b) => a + b, 0);
  const confidence = {
    level: 0.95,
    ok: wilsonInterval(okHits, total),
    exact: wilsonInterval(exactHits, total),
    graceful: wilsonInterval(gracefulHits, graceful.length),
    okText: formatWilson(okHits, total),
    exactText: formatWilson(exactHits, total),
    gracefulText: formatWilson(gracefulHits, graceful.length),
  };
  return {
    score: score === null ? null : round(score, 1),
    okRate: round(okRate, 2),
    exactRate: round(exactRate, 2),
    emptyRate: round(emptyRate, 2),
    gracefulRate: round(gracefulRate, 2),
    gracefulChecked: graceful.length,
    skipped: [truncate, stop, cancel].filter(skipped).map((p) => p?.metric ?? 'missing'),
    errorCodes: [...new Set(errors)],
    infraErrors,
    confidence,
  };
}
