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
import { callOnce, route, summarizeProbe } from './engine.js';
import { capabilityCases, NEEDLE_CASE_ID } from './cases.js';
import { computeTargetFit, percentileOf, percentilesFor, speedPoolKey, speedPoolsFromPeers } from './fit.js';
import { applySaturation } from './saturation.js';
import { formatWilson, wilsonInterval } from './confidence.js';

export { callOnce, route, summarizeProbe };
export { PREFILL_SIZES } from './suites/perf.js';

export const DEFAULT_OPTIONS = {
  suites: ['perf', 'capability', 'stability'],
  repeats: 2,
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
  vision: true,
  capabilityMaxTokens: 2048,
  // 瞬时错误（429 / 5xx / 网络抖动）每个探针自动重试的次数；0 表示关闭。
  retry: 1,
  // 能力分方差：weight ≥ 2 的头部用例重复取 2 次；探针的 score 取均值，另附 scores / spread / scoreRange。
  capabilityVariance: false,
};

/**
 * 探针尺寸口径的版本戳：prefill 档位（含中文 ZH）、decode/burst 的输出长度、暗号文档长度或语料一变，
 * 历史速度数据就不可比。汇总速度百分位时只与同一 perfProfile 的历史 run 比较，旧数据自动排除。
 * v3：新增中文预填充档 ZH；暗号文档改为与 prefill-L 同源的 canonical 语料（seed 11）。
 */
export const PERF_PROFILE = '2026-12-v3';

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
  // 整轮共享预算：由 run.js 在 state.budget 里创建一份，所有目标共用（budgetRequests 是整轮上限，不是每目标）。
  // 单独调用 runTarget 的测试/工具没有传 state.budget 时退回本地预算，行为等价于单目标整轮。
  const budget = state.budget ?? { used: 0, limit: options.budgetRequests };
  let aborted = false;

  /**
   * 记一条已完成的探针。calls 是这条探针实际发出的请求数：普通探针 1，burst 聚合探针 = burst 路数，
   * 跳过（未发请求）的探针 0。请求数与预算只在这里按真实数量记一次，避免 burst 先加一次、emit 又加一次。
   */
  const emit = (probe, calls = 1) => {
    probe.seq = probes.length + 1;
    probes.push(probe);
    state.counts.calls += calls;
    state.counts.tokensIn += probe.inputTokens ?? 0;
    state.counts.tokensOut += probe.outputTokens ?? 0;
    state.counts.cacheReadTokens = (state.counts.cacheReadTokens ?? 0) + (probe.cacheReadTokens ?? 0);
    state.counts.cacheWriteTokens = (state.counts.cacheWriteTokens ?? 0) + (probe.cacheWriteTokens ?? 0);
    budget.used += calls;
    hooks.onProbe?.(target, probe);
    return probe;
  };
  /** remaining: 本次要发出的请求数；预算不足以整波发出时返回 false，不超发。 */
  const gate = (remaining = 1) => {
    if (signal?.aborted) { aborted = true; return false; }
    if (budget.used + remaining > budget.limit) {
      aborted = true;
      // 预算耗尽后后续每个探针都会再调用 gate：提示只记一次，避免 issues 里堆出同样的多行。
      if (!budget.noted) { budget.noted = true; state.issues.push(`[${target.label}] 请求预算 ${budget.limit} 不足以再发 ${remaining} 个请求，提前结束`); }
      return false;
    }
    return true;
  };
  /** 按计划项发一条单请求探针：label/suite/calls 都来自计划项，保证执行与计划同源。 */
  const ask = async (item, request, extra = {}) => {
    const calls = item.calls ?? 1;
    if (!gate(calls)) return null;
    const result = await callOnce(llm, route(target, effort, request), { timeoutMs: options.timeoutMs, signal, retry: options.retry });
    return emit({ ...item.probe, suite: item.suite, label: item.label, ...extra, ...summarizeProbe(result, options) }, calls + (result.attempts ?? 1) - 1);
  };

  /**
   * 套件共用的一次调用：路由 + 单次执行（含瞬时错误重试，重试次数来自 options.retry）。
   * 返回值带 attempts（含重试的真实请求数），套件在 emit 时把它作为实际请求数上报。
   */
  const call = (request, overrides = {}) => callOnce(llm, route(target, effort, request), { timeoutMs: options.timeoutMs, signal, retry: options.retry, ...overrides });

  // 能力用例只构建一次（文本 + 代码 + 多轮工具；needle 语料随 longContextChars 变化），plan 与 run 共用同一份定义。
  // 饱和题降权权重（state.capabilityWeights）与近满分题的自动采样名单（state.autoVariance）来自本轮启动时的历史统计；
  // 直接调用 runTarget 的测试/工具没有这两项时退回基础权重、不自动采样。
  const cache = {
    cases: applySaturation(capabilityCases({ longContextChars: options.longContextChars, codeSeed: options.codeSeed }), state.capabilityWeights ?? null),
    autoVariance: Array.isArray(state.autoVariance) ? state.autoVariance : [],
  };
  const rt = { ctx, llm, target, meta, effort, options, signal, state, probes, emit, gate, ask, call, cases: cache.cases };
  // 失败探针重跑：target.onlyProbes 给出上一轮的失败探针键（suite + case/label），只保留命中的计划项。
  const fullPlan = buildPlan(options, meta, cache);
  // onlyProbes 存在（哪怕是空数组）就表示“只跑这些探针”：空数组 = 一条都不跑，绝不能当成全量。
  const only = Array.isArray(target.onlyProbes) ? new Set(target.onlyProbes) : null;
  const probeKeyOf = (item) => `${item.suite ?? ''}::${item.probe?.case ?? item.label ?? ''}`;
  const plan = only ? fullPlan.filter((item) => only.has(probeKeyOf(item))) : fullPlan;
  // 进度总数以实际计划为准（与预览的差别只在“档位校验探针”是否真的存在）。
  target.total = plan.length;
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
 * 历史样本 = 最近 HISTORY_WINDOW 次已完成、口径相同（perfProfile）、实际思考档位相同、单路并发的 run 的全部目标，
 * 因此同一个模型无论单测还是和其他模型同轮测，只要历史池不变，速度分与综合分就不变。
 */
export const HISTORY_WINDOW = 20;
/**
 * 速度百分位最少需要的样本数（单个指标）。池子太小时一个样本就能把名次从 0 摆到 100，
 * 实测同一模型同一天两次运行因池里只有 2 个历史样本，速度分从 100 掉到 0、等级从 A 变 B。
 * 不足此数时该指标不出速度分（null），综合分由其余维度按权重归一并保持不变的比例。
 */
export const MIN_SPEED_POOL = 8;

/**
 * 非预期截断统计：finish==='max-tokens' 通常表示输出预算不够或模型啰嗦。
 * 稳定性套件的 truncate 探针按设计就要 max-tokens，是唯一豁免项；skipped 探针不计入分母。
 */
export function truncationStats(probes = []) {
  const list = Array.isArray(probes) ? probes.filter(Boolean) : [];
  const checked = list.filter((p) => !p.skipped && p.metric !== 'truncate');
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

export function summarizeRun(targets, { history = [], window = HISTORY_WINDOW, effort: fallbackEffort = targets[0]?.effort ?? 'default', retry = false } = {}) {
  // 失败探针重跑（retryOf）只跑上一轮失败/未满分的探针子集，不是一次完整评测：
  // 不产出 axes / grade，也不进入他人的速度对比池、漂移基线与趋势图（调用方用 retry:true 显式标记）。
  if (retry) {
    const truncation = aggregateTruncation(targets);
    for (const target of Array.isArray(targets) ? targets : []) {
      target.axes = { capability: null, speed: null, stability: null, overall: null };
      target.grade = 'n/a';
      // 失败探针重跑不是完整评测，不产出任务适配推荐。
      target.fit = null;
      target.speedPercentiles = null;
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
  // 只有口径完全一致的历史样本才进池：最近 window 个已完成 run、同一 perfProfile、单路并发。
  // history 可以是完整 run，也可以是 store.list() 的摘要（toSummary 已带 perfProfile 与 target.effort）。
  // 池里不含本轮目标，因此同轮拉谁一起测都不会改变本目标的分数。
  // 先过滤口径，再取最近 window 条；失败探针重跑记录（retryOf）不是完整评测，排除出池。
  const historyRows = (Array.isArray(history) ? history : [])
    .filter((r) => r && r.status === 'done' && !r.retryOf && r.perfProfile === PERF_PROFILE)
    .filter((r) => r.options?.parallelTargets === 1)
    .filter((r) => r.id && r.id !== targets[0]?.runId)
    .slice(0, window);
  // 关键：按每个目标的 speedPoolKey 取池，而不是按请求档位。key 由实际生效档位（target.effort，由 runTarget 写入）、
  // 思考用量是否上报（perf.reasoning.reported）、是否声明思考档位以及 default 档位的语义组成（见 fit.speedPoolKey）：
  //   · 请求 high 但模型未声明 high 时实际为 default，只能与 default 档历史比较；
  //   · 回传 reasoningTokens 与不回传的模型输出口径不同，不混池；
  //   · “默认档就是 high”与“默认档是 max / 未声明档位”的模型默认档语义不同，不混池。
  const pools = new Map();
  const poolFor = (target) => {
    const key = speedPoolKey(target, fallbackEffort);
    if (pools.has(key)) return pools.get(key);
    const peers = historyRows
      .flatMap((r) => (Array.isArray(r.targets) ? r.targets : []).map((t) => {
        // 旧记录的 target 可能没有 effort 字段：退回该 run 的请求档位，再退回 default。
        const effort = t.effort ?? r.options?.effort ?? 'default';
        const peer = { ...t, effort };
        return { ...peer, poolKey: speedPoolKey(peer, effort), runId: r.id };
      }))
      .filter((t) => t.poolKey === key);
    const tpsPool = peers.map((t) => t.perf?.decodeTps).filter((v) => Number.isFinite(v));
    const ttftPool = peers.map((t) => t.perf?.prefillTTFT?.S).filter((v) => Number.isFinite(v));
    const contributingRuns = new Set(peers.filter((t) => Number.isFinite(t.perf?.decodeTps) || Number.isFinite(t.perf?.prefillTTFT?.S)).map((t) => t.runId));
    // 任务适配推荐用的速度百分位：同一套 peers、同一套池规则（样本不足 MIN_SPEED_POOL → null，按缺轴处理）。
    const speedPools = speedPoolsFromPeers(peers);
    const effort = target.effort ?? fallbackEffort ?? 'default';
    const pool = { key, effort, tpsPool, ttftPool, contributingRuns, speedPools };
    pools.set(key, pool);
    return pool;
  };
  // 冷启动兜底：历史池样本不足 MIN_SPEED_POOL 时，用同轮（同 speedPoolKey）的其它目标做成对比较。
  // 同轮目标在一起测，环境/时间条件相同，相对快慢比“没有分数”更有信息量；但样本可能只有 1 个对手，
  // 所以只在历史池整组不可用时兜底，并明确标记 speedSource='pairwise'（UI/摘要显示为“同轮成对比较”）。
  const sameRunGroup = (target) => {
    const key = speedPoolKey(target, fallbackEffort);
    return done.filter((t) => speedPoolKey(t, fallbackEffort) === key);
  };
  for (const target of done) {
    // target.effort 是实际生效档位；没有该字段的调用方（如单测）才退回显式传入的 effort。
    const actualEffort = target.effort ?? fallbackEffort ?? 'default';
    const pool = poolFor({ ...target, effort: actualEffort });
    let speedRank = percentileOf(pool.tpsPool, target.perf?.decodeTps, false, MIN_SPEED_POOL);
    let ttftRank = percentileOf(pool.ttftPool, target.perf?.prefillTTFT?.S, true, MIN_SPEED_POOL);
    const group = sameRunGroup({ ...target, effort: actualEffort });
    const pairwisePools = group.length >= 2 ? speedPoolsFromPeers(group) : null;
    let speedSource = speedRank != null || ttftRank != null ? 'history' : null;
    if (speedRank == null && ttftRank == null && pairwisePools) {
      const pr = percentileOf(pairwisePools.decodeTps, target.perf?.decodeTps, false, 2);
      const pt = percentileOf(pairwisePools['prefillTTFT.S'], target.perf?.prefillTTFT?.S, true, 2);
      if (pr != null || pt != null) { speedRank = pr; ttftRank = pt; speedSource = 'pairwise'; }
    }
    const speedParts = [speedRank, ttftRank].filter((v) => v != null);
    const speed = speedParts.length ? round(speedParts.reduce((a, b) => a + b, 0) / speedParts.length, 1) : null;
    const capability = target.capability?.score ?? null;
    const stability = target.stability?.score ?? null;
    const overall = weightedOverall({ capability, speed, stability });
    target.axes = { capability, speed, stability, overall };
    target.grade = overall == null ? 'n/a' : overall >= 85 ? 'A' : overall >= 70 ? 'B' : overall >= 55 ? 'C' : 'D';
    target.speedSource = speedSource;
    const speedPercentiles = percentilesFor(target, pool.speedPools, MIN_SPEED_POOL);
    if (pairwisePools) {
      // 历史池不足的单个速度维度用同轮成对比较补齐；历史池已可用的维度保持历史口径。
      const pairwise = percentilesFor(target, pairwisePools, 2);
      for (const id of Object.keys(speedPercentiles)) {
        if (speedPercentiles[id] == null && pairwise[id] != null) speedPercentiles[id] = pairwise[id];
      }
    }
    target.speedPercentiles = speedPercentiles;
    target.fit = computeTargetFit(target, { speedPercentiles: target.speedPercentiles });
  }
  const describe = (pool) => ({ runs: pool.contributingRuns.size, tpsSamples: pool.tpsPool.length, ttftSamples: pool.ttftPool.length });
  const pairwiseTargets = done.filter((t) => t.speedSource === 'pairwise').length;
  const historyTargets = done.filter((t) => t.speedSource === 'history').length;
  const mode = pairwiseTargets && historyTargets ? 'mixed' : pairwiseTargets ? 'pairwise' : 'history';
  let speedPool;
  if (pools.size <= 1) {
    const only = [...pools.values()][0];
    speedPool = {
      ...(only ? describe(only) : { runs: 0, tpsSamples: 0, ttftSamples: 0 }),
      effort: only?.effort ?? fallbackEffort ?? 'default',
      minSamples: MIN_SPEED_POOL,
      mode,
      ...(pairwiseTargets ? { pairwiseTargets } : {}),
    };
  } else {
    // 同一轮里多个目标实际档位不同（例如一个模型支持 high、另一个回落 default）：各自取池并在摘要里分开列出。
    const byEffort = {};
    let runs = 0, tpsSamples = 0, ttftSamples = 0;
    for (const pool of pools.values()) {
      const d = describe(pool);
      byEffort[pool.effort] = d;
      runs += d.runs; tpsSamples += d.tpsSamples; ttftSamples += d.ttftSamples;
    }
    speedPool = { effort: 'mixed', runs, tpsSamples, ttftSamples, minSamples: MIN_SPEED_POOL, byEffort, mode, ...(pairwiseTargets ? { pairwiseTargets } : {}) };
  }
  return { finishedAt: new Date().toISOString(), evaluated: done.length, speedPool, truncation };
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
  const decode = by((p) => p.metric === 'decode' && p.ok);
  const prefill = {};
  const jitter = {};
  for (const size of ['S', 'M', 'L', 'ZH']) {
    const rows = by((p) => p.metric === 'prefill' && p.size === size);
    const good = rows.filter((r) => r.ok);
    prefill[size] = good.length ? round(median(good.map((r) => r.ttftMs ?? r.ms)), 0) : NaN;
    // TokenUsage 的计数是互斥的：inputTokens 只算未命中缓存的输入，完整提示词要加上缓存读写。
    prefill[`${size}in`] = good.length ? round(median(good.map((r) => (r.inputTokens ?? 0) + (r.cacheReadTokens ?? 0) + (r.cacheWriteTokens ?? 0))), 0) : NaN;
    // TTFT 抖动：同档位重复取样（repeats≥2）的极差与相对极差；超阈值标记 unstable（该档数据受本机/上游波动影响）。
    const ttfts = good.map((r) => r.ttftMs ?? r.ms).filter(Number.isFinite);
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
    decodeTps: decode.length ? round(median(decode.map((r) => r.tps)), 1) : null,
    decodeTtft: decode.length ? round(median(decode.map((r) => r.ttftMs)), 0) : null,
    decodeTokens: decode.reduce((acc, r) => acc + (r.outputTokens ?? 0), 0),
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
export function capabilityScore(probes) {
  const cases = new Map();
  for (const p of probes) {
    if (p.suite !== 'capability') continue;
    const id = p.case ?? p.label ?? `probe-${p.seq ?? cases.size}`;
    const entry = cases.get(id) ?? { id, group: p.group ?? '未分组', weight: p.weight ?? 1, samples: [], skipped: false };
    if (p.score == null || p.skipped) entry.skipped = true;
    else if (Number.isFinite(p.score)) {
      // 方差模式 / 自动采样的一条探针带 scores（多次采样的原始分）；饱和题统计需要逐次采样，而不是只看均值。
      const raw = Array.isArray(p.scores) && p.scores.length ? p.scores.filter(Number.isFinite) : [p.score];
      entry.samples.push(...raw);
    }
    cases.set(id, entry);
  }
  const scored = [];
  const skipped = [];
  const variance = [];
  const caseStats = [];
  for (const entry of cases.values()) {
    if (!entry.samples.length) { skipped.push(entry.id); continue; }
    const mean = entry.samples.reduce((a, b) => a + b, 0) / entry.samples.length;
    const spread = Math.max(...entry.samples) - Math.min(...entry.samples);
    const row = { id: entry.id, group: entry.group, weight: entry.weight, mean, spread, samples: entry.samples.length };
    scored.push(row);
    caseStats.push({ id: entry.id, group: entry.group, scores: entry.samples.map((s) => round(s, 3)) });
    if (entry.samples.length > 1) variance.push({ case: entry.id, weight: entry.weight, samples: entry.samples, mean: round(mean, 3), spread: round(spread, 3) });
  }
  const weight = scored.reduce((sum, p) => sum + p.weight, 0);
  const gained = scored.reduce((sum, p) => sum + p.weight * p.mean, 0);
  const groups = {};
  for (const row of scored) {
    const g = (groups[row.group] ??= { weight: 0, gained: 0, cases: 0 });
    g.weight += row.weight;
    g.gained += row.weight * row.mean;
    g.cases += 1;
  }
  for (const g of Object.values(groups)) g.score = round((g.gained / Math.max(1e-9, g.weight)) * 100, 1);
  return {
    score: weight ? round((gained / weight) * 100, 1) : null,
    cases: scored.length,
    skipped,
    groups,
    variance,
    // 逐题采样明细（供饱和题识别与权重自适应；只含分数，不含模型输出）。
    caseStats,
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
    confidence,
  };
}
