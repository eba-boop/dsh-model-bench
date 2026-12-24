/** 运行编排：目录读取、并发控制、进度与打分汇总都集中在这一层。计划数由 lib/plan.js 的 buildPlan 派生。 */
import { capabilityScore, securityScore, DEFAULT_OPTIONS, PERF_PROFILE, SCORE_PROFILE, stabilityScore, runTarget, summarizeRun, targetMetrics, truncationStats, callOnce, effortFor, route, summarizeProbe } from './bench.js';
import { buildPlan, plannedProbes, plannedRequests, plannedTokenEstimate, ALL_SUITES } from './plan.js';
import { normalizeCodeSeed, randomCodeSeed } from './code-cases.js';
import { CAPABILITY_PROFILE, EXEMPT_SKIP_REASONS, GRADER_VERSION, OFFICIAL_CODE_SEEDS, SUITE_VERSION, promptSetHash } from './cases.js';
import { applyAdvanced, ADVANCED_VERSION } from './analyze.js';
import { normalizeAnalysisFlags } from './analysis-config.js';
import { redactRun } from './redact.js';
import { RUN_SCHEMA_VERSION } from './store.js';
import { clamp, round } from './util.js';
import { normalizePricing, PRICING_PRESETS, computeRunCost, priceFor, probeCost } from './cost.js';
import { createHash } from 'node:crypto';
import { computeProfiles } from './profiles.js';
import { bradleyTerryRanking } from './ranking.js';
import { userText } from './engine.js';
import { applyAssessment, classifyProbe, summarizeFailures, FAILURE_SKIP_REASONS } from './failure.js';
import { createCircuitBreaker, circuitSnapshot } from './circuit-breaker.js';
import { assessTrust } from './trust.js';

export { buildPlan, plannedProbes, plannedRequests, plannedTokenEstimate };

const EFFORTS = ['default', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** 每完成这么多探针就把进度落盘一次（running 中抖动保存，避免频繁写盘）。 */
const SAVE_EVERY_PROBES = 6;

/** 连通性预检：只验证该 provider/model 经真实适配器链路能不能收到响应，不判分。 */
const PREFLIGHT_PROMPT = '请只回复 OK。';
const PREFLIGHT_MAX_TOKENS = 16;
const PREFLIGHT_TIMEOUT_MS = 30000;

/** 计划内能力题必考权重（排除计划阶段与运行阶段命中基础设施白名单的跳过项）。 */
function mandatoryCapabilityWeight(plan, probes) {
  let total = 0;
  for (const item of Array.isArray(plan) ? plan : []) {
    if (item.suite !== 'capability') continue;
    const probe = item.probe ?? {};
    if (probe.skipped && EXEMPT_SKIP_REASONS.has(probe.skipped)) continue;
    total += Number.isFinite(probe.weight) ? probe.weight : 1;
  }
  for (const probe of Array.isArray(probes) ? probes : []) {
    if (probe?.suite === 'capability' && probe.skipped && EXEMPT_SKIP_REASONS.has(probe.skipped)) {
      total -= Number.isFinite(probe.weight) ? probe.weight : 1;
    }
  }
  return Math.max(0, total);
}

/**
 * 探针的跨轮唯一键，与 insights.compareTargets 的 probeKey 同口径：
 * suite + （case 优先，退回 label）。失败重跑按这个键把上一轮的失败探针挑出来。
 */
export function probeKeyOf(probe = {}) {
  return `${probe.suite ?? ''}::${probe.case ?? probe.label ?? ''}`;
}

/** 上一轮里值得重跑的失败探针：明确失败（ok===false）或得分有限且未满分；跳过的不算失败。 */
export function isFailedProbe(probe) {
  if (!probe || probe.skipped) return false;
  // preflight 是每次 start 自动重跑的健康检查，不属于 retryOf 的探针子集；
  // 否则 retry 计划里找不到对应 plan 项，会得到 0 个探针的空跑。
  if (probe.suite === 'preflight') return false;
  if (probe.ok === false) return true;
  return Number.isFinite(probe.score) && probe.score < 1;
}

const FAILURE_SKIP_REASON_SET = new Set(Object.values(FAILURE_SKIP_REASONS));

/**
 * 续跑（resumeOf）时判断一条旧探针是否需要重新执行：
 *   - 失败/未满分（ok===false 或 score<1）；
 *   - 非模型失败导致的 skipped（infra-error / config-error / budget-exhausted / unknown-error）也算未确定，需要补跑；
 *   - 计划内跳过（无视觉、适配器不支持 stop、模型提前自然结束等）不重跑；
 *   - preflight 每次续跑自动重新做，不进入此判断。
 * 与 retryOf 诊断的 isFailedProbe 不同：后者保持历史口径，只选明确失败/未满分探针且不重跑 skipped。
 */
export function isRetryableProbe(probe) {
  if (!probe || probe.suite === 'preflight') return false;
  if (probe.skipped) return FAILURE_SKIP_REASON_SET.has(String(probe.skipped));
  if (probe.invalidating === true) return true;
  if (probe.ok === false) return true;
  return Number.isFinite(probe.score) && probe.score < 1;
}

/** 深拷贝旧探针并标记来自哪一轮；旧记录缺少 failureClass 时用当前分类器补算（仅补缺，不覆盖已有分类）。 */
function cloneReusedProbe(probe, baseId) {
  const copy = JSON.parse(JSON.stringify(probe));
  copy.reused = true;
  copy.reusedFrom = baseId;
  if (!copy.failureClass) {
    applyAssessment(copy, classifyProbe(copy, { metric: copy.metric, expectedMaxTokens: copy.metric === 'truncate' || copy.preflight === true }));
  }
  return copy;
}

/**
 * 连通性预检：在完整评测前经真实适配器发一个极小请求。
 * 只判断“有没有发生非模型的运行期失败”（infra/config/unknown）；模型答得短、空响应或 max-tokens 都只说明链路可达，
 * 不能因此跳过整轮。预检结果作为 suite='preflight' 探针落盘，计入请求数/token/成本与 invalidating 率，但不参与任何分数。
 */
async function runPreflightProbe(ctx, target, options, state) {
  const budget = state.budget;
  if (!budget) return { skipped: true, reason: 'no-budget' };
  if (budget.used + 1 > budget.limit) return { skipped: true, reason: 'request-budget' };
  if ((budget.costLimit ?? 0) > 0 && (budget.costUsed ?? 0) >= budget.costLimit) return { skipped: true, reason: 'cost-budget' };
  const effort = effortFor(target.meta, options.effort);
  const request = { messages: userText(PREFLIGHT_PROMPT), maxTokens: PREFLIGHT_MAX_TOKENS, temperature: 0 };
  const result = await callOnce(ctx.llm, route({ provider: target.provider, model: target.model }, effort, request), {
    timeoutMs: Math.min(options.timeoutMs, PREFLIGHT_TIMEOUT_MS),
    retry: options.retry,
  });
  const probe = { suite: 'preflight', metric: 'preflight', group: 'preflight', label: 'preflight', preflight: true, ...summarizeProbe(result, options) };
  // 预检只看运行期错误：ok 的 max-tokens / EMPTY_RESPONSE 等模型侧结果不阻止后续评测。
  applyAssessment(probe, classifyProbe(probe, { preflight: true }));
  probe.preflight = true;
  target.probes = Array.isArray(target.probes) ? target.probes : [];
  probe.seq = target.probes.length + 1;
  target.probes.push(probe);
  target.done = target.probes.length;
  const calls = Math.max(1, result.attempts ?? 1);
  state.counts.calls += calls;
  state.counts.tokensIn += probe.inputTokens ?? 0;
  state.counts.tokensOut += probe.outputTokens ?? 0;
  state.counts.cacheReadTokens = (state.counts.cacheReadTokens ?? 0) + (probe.cacheReadTokens ?? 0);
  state.counts.cacheWriteTokens = (state.counts.cacheWriteTokens ?? 0) + (probe.cacheWriteTokens ?? 0);
  budget.used += calls;
  const price = priceFor(normalizePricing(options.pricing), target.provider, target.model);
  const cost = probeCost(probe, price);
  if (cost != null) {
    probe.cost = cost;
    probe.costCurrency = price.currency || null;
    budget.costUsed = (budget.costUsed ?? 0) + cost;
  }
  return probe;
}

/**
 * 数值选项统一归一：null / undefined / 空串 / 非有限数一律回退默认值；其余按 min..max 取整钳制。
 * 不能用 `Number(x) || default`：repeats:0 会被当成缺省，而 retry:null 会因 Number(null)=0 被当成合法 0。
 */
function intOption(value, fallback, min, max) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return clamp(Math.round(n), min, max);
}

export function resolveOptions(raw = {}) {
  const rawSource = raw && typeof raw === 'object' ? raw : {};
  // P2 预设：显式参数永远覆盖预设；预设只提供 suites / repeats / stabilityRepeats / capabilityVariance 的默认起点。
  const preset = typeof rawSource.preset === 'string' && PRICING_PRESETS[rawSource.preset] ? rawSource.preset : null;
  const source = { ...(preset ? PRICING_PRESETS[preset] : {}), ...rawSource };
  const requested = Array.isArray(source.suites) && source.suites.length ? source.suites.filter((s) => ALL_SUITES.includes(s)) : DEFAULT_OPTIONS.suites;
  const capabilityMaxTokens = intOption(source.capabilityMaxTokens, DEFAULT_OPTIONS.capabilityMaxTokens, 256, 16384);
  return {
    suites: requested.length ? requested : DEFAULT_OPTIONS.suites,
    repeats: intOption(source.repeats, DEFAULT_OPTIONS.repeats, 1, 8),
    warmup: intOption(source.warmup, DEFAULT_OPTIONS.warmup, 0, 5),
    capabilitySamples: intOption(source.capabilitySamples, DEFAULT_OPTIONS.capabilitySamples, 1, 8),
    stabilityRepeats: intOption(source.stabilityRepeats, DEFAULT_OPTIONS.stabilityRepeats, 1, 20),
    burst: intOption(source.burst, DEFAULT_OPTIONS.burst, 1, 8),
    perfMaxTokens: intOption(source.perfMaxTokens, DEFAULT_OPTIONS.perfMaxTokens, 64, 4096),
    effort: EFFORTS.includes(source.effort) ? source.effort : 'default',
    timeoutMs: intOption(source.timeoutMs, DEFAULT_OPTIONS.timeoutMs, 5000, 600000),
    gapMs: intOption(source.gapMs, DEFAULT_OPTIONS.gapMs, 0, 5000),
    longContextChars: intOption(source.longContextChars, DEFAULT_OPTIONS.longContextChars, 2000, 400000),
    parallelTargets: intOption(source.parallelTargets, DEFAULT_OPTIONS.parallelTargets, 1, 3),
    budgetRequests: intOption(source.budgetRequests, DEFAULT_OPTIONS.budgetRequests, 10, 5000),
    keepOutputChars: intOption(source.keepOutputChars, DEFAULT_OPTIONS.keepOutputChars, 200, 8000),
    privacyMode: source.privacyMode === 'summary-only' ? 'summary-only' : 'standard',
    capabilityMaxTokens,
    // P0-3：安全/Agent 预算缺省跟随 capabilityMaxTokens；可单独覆盖（≥256）。
    securityMaxTokens: intOption(source.securityMaxTokens, capabilityMaxTokens, 256, 16384),
    agentMaxTokens: intOption(source.agentMaxTokens, capabilityMaxTokens, 256, 16384),
    vision: source.vision !== false,
    // 默认必须可复现：缺省/0 使用公开固定 seed；仅 exploratory=true 且未显式传 seed 时使用随机 seed。
    codeSeed: normalizeCodeSeed(source.codeSeed) || (source.exploratory === true ? randomCodeSeed() : OFFICIAL_CODE_SEEDS[0]),
    exploratory: source.exploratory === true,
    infraErrorThreshold: Number.isFinite(Number(source.infraErrorThreshold)) ? Math.min(1, Math.max(0, Number(source.infraErrorThreshold))) : DEFAULT_OPTIONS.infraErrorThreshold,
    canary: source.canary && typeof source.canary === 'object' && source.canary.provider && source.canary.model
      ? { provider: String(source.canary.provider), model: String(source.canary.model) } : null,
    // 瞬时错误（429 / 5xx / 网络抖动）每个探针自动重试的次数：0 关闭，1 默认，最多 2。
    retry: intOption(source.retry, DEFAULT_OPTIONS.retry, 0, 2),
    // 能力分方差：weight ≥ 2 的头部用例重复取 2 次（默认关闭，约多 8~12 请求）。
    capabilityVariance: source.capabilityVariance === true,
    // P2：费用硬闸（0=不限）与价格表（每 1M tokens 计价）；预设与新增可选套件参数。
    preset,
    maxCost: (() => { const n = Number(source.maxCost); return Number.isFinite(n) && n > 0 ? n : 0; })(),
    pricing: normalizePricing(source.pricing),
    loadConcurrency: intOption(source.loadConcurrency, DEFAULT_OPTIONS.loadConcurrency, 1, 16),
    loadWaves: intOption(source.loadWaves, DEFAULT_OPTIONS.loadWaves, 1, 10),
    agentRounds: intOption(source.agentRounds, DEFAULT_OPTIONS.agentRounds, 1, 8),
    mirrorChat: source.mirrorChat === true,
    // 进阶分析开关：只影响派生分析，不影响原始探针/逐题得分/性能数据。
    analysis: normalizeAnalysisFlags(source.analysis),
    // P0 可靠性：连通性预检（每目标 1 个额外探针/请求）与运行期失败熔断。
    preflight: source.preflight !== false,
    circuitBreaker: source.circuitBreaker !== false,
  };
}

// plannedProbes / plannedRequests 从 lib/plan.js 重新导出：两者都只是 buildPlan(options, meta) 的派生视图。

export function createRunner(ctx, store, { maxConcurrentRuns = 1, hostInfo = null, mirrorSystemPrompt = null, resolveMirrorPrompt = null } = {}) {
  const runs = new Map();
  /** 并发上限可以是数字，也可以是每次读取的函数（index.js 传入 () => current.maxConcurrentRuns，改配置即时生效）。 */
  const concurrencyLimit = () => {
    const raw = typeof maxConcurrentRuns === 'function' ? maxConcurrentRuns() : maxConcurrentRuns;
    const n = Math.round(Number(raw));
    return Number.isFinite(n) && n >= 1 ? Math.min(4, n) : 1;
  };

  async function catalog() {
    const providers = ctx.llm.listProviders();
    const rows = [];
    for (const provider of providers) {
      let models = [];
      try {
        models = await ctx.llm.listModels(provider.id);
      } catch (error) {
        rows.push({ provider: provider.id, providerName: provider.name, model: '', name: '', error: `目录读取失败：${error?.message}` });
        continue;
      }
      for (const model of models) {
        let meta = null;
        let error = null;
        try {
          meta = await ctx.llm.resolveModelInfo(provider.id, model.id);
        } catch (cause) {
          error = `能力解析失败：${cause?.message}`;
        }
        rows.push({
          provider: provider.id,
          providerName: provider.name,
          model: model.id,
          name: model.name,
          channel: channelOf(model.id),
          description: model.description ?? null,
          error,
          declared: meta ? {
            contextWindow: meta.context?.contextWindow ?? null,
            defaultMaxTokens: meta.defaultMaxTokens ?? null,
            efforts: meta.reasoning?.efforts?.map((e) => e.id) ?? [],
            defaultEffort: meta.reasoning?.defaultEffort ?? null,
            modalities: meta.inputModalities ?? null,
            systemPromptUpdate: meta.systemPromptUpdate ?? null,
            toolUpdate: meta.toolUpdate ?? null,
          } : null,
        });
      }
    }
    return { providers: providers.map((p) => ({ id: p.id, name: p.name })), rows };
  }

  async function start(plan) {
    let options = resolveOptions(plan.options);
    let wanted = Array.isArray(plan.targets) && plan.targets.length ? plan.targets : [];
    // 失败探针重跑：载入上一轮 run，按“目标 + 探针键”挑出失败/未满分的探针，只重跑这些；
    // 上一轮没有任何失败探针时明确报错，而不是悄悄跑成全量。
    const hasRetry = typeof plan.retryOf === 'string' && plan.retryOf.length > 0;
    const hasResume = typeof plan.resumeOf === 'string' && plan.resumeOf.length > 0;
    if (hasRetry && hasResume) throw new Error('retryOf（仅重跑诊断）与 resumeOf（继续评测并出分）不能同时指定');
    const retryOf = hasRetry ? plan.retryOf : null;
    const resumeOf = hasResume ? plan.resumeOf : null;
    let resumeBase = null;
    let resumePlans = null;
    if (resumeOf) {
      const previous = store.load(resumeOf);
      if (!previous) throw new Error(`找不到要续跑的运行记录 ${resumeOf}`);
      if (previous.status === 'running' || previous.status === 'cancelling') throw new Error('来源运行仍在进行中，请稍后再继续');
      if (previous.retryOf && !previous.resumeOf) throw new Error('该记录是「仅重跑诊断」的失败探针子集，不能直接合并；请从它引用的原始运行点击「继续评测并出分」');
      if (previous.perfProfile !== PERF_PROFILE || previous.capabilityProfile !== CAPABILITY_PROFILE || previous.scoreProfile !== SCORE_PROFILE) {
        throw new Error(`来源运行口径 ${previous.perfProfile ?? 'legacy'}/${previous.capabilityProfile ?? 'legacy'}/${previous.scoreProfile ?? 'legacy'} 与当前 ${PERF_PROFILE}/${CAPABILITY_PROFILE}/${SCORE_PROFILE} 不一致，不能合并出分；请重新完整评测`);
      }
      if (previous.suiteVersion && previous.suiteVersion !== SUITE_VERSION) {
        throw new Error(`来源运行套件版本 ${previous.suiteVersion} 与当前 ${SUITE_VERSION} 不一致，不能合并出分；请重新完整评测`);
      }
      // 续跑沿用来源运行的全部探针参数（含 codeSeed），否则旧探针与新探针不可比，不能合并。
      options = resolveOptions(previous.options);
      if (!options.codeSeed) options.codeSeed = OFFICIAL_CODE_SEEDS[0];
      if (previous.promptSetHash && previous.promptSetHash !== promptSetHash(options)) {
        throw new Error('来源运行题面集合与当前参数不一致，不能合并出分；请重新完整评测');
      }
      resumeBase = previous;
      if (!wanted.length) {
        wanted = (previous.targets ?? []).map((t) => ({ provider: t.provider, model: t.model, ...(t.label ? { label: t.label } : {}) }));
      }
    }
    if (!options.codeSeed) options.codeSeed = OFFICIAL_CODE_SEEDS[0];
    if (!wanted.length) throw new Error('至少选择一个 渠道/模型');
    if (runs.size >= concurrencyLimit()) throw new Error(`同时运行中的评测已达上限 ${concurrencyLimit()}，请等待完成或取消后再启动`);
    let retryIndex = null;
    if (retryOf) {
      const previous = store.load(retryOf);
      if (!previous) throw new Error(`找不到要重跑的运行记录 ${retryOf}`);
      retryIndex = new Map();
      for (const target of previous.targets ?? []) {
        const failed = (target.probes ?? []).filter(isFailedProbe).map(probeKeyOf);
        if (failed.length) retryIndex.set(target.key, [...new Set(failed)]);
      }
      const totalRetry = [...retryIndex.values()].reduce((sum, keys) => sum + keys.length, 0);
      if (!totalRetry) throw new Error('该运行没有可重跑的失败探针');
      // 上一轮没有失败探针的目标不进入本轮重跑：不建目标、不发请求（而不是被当成全量目标再跑一遍）。
      wanted = wanted.filter((entry) => retryIndex.has(`${entry.provider}::${entry.model}`));
      if (!wanted.length) throw new Error('所选目标在上一轮没有可重跑的失败探针');
    }
    // 重跑：每个目标只跑上一轮失败/未满分的探针，初始总数按“重跑计划”的探针数直接算（不依赖 meta 的 perTarget）。
    let retryTotal = 0;
    if (retryIndex) {
      const retryPlan = buildPlan(options, null);
      for (const entry of wanted) {
        const keys = retryIndex.get(`${entry.provider}::${entry.model}`) ?? [];
        const set = new Set(keys);
        retryTotal += retryPlan.filter((item) => set.has(`${item.suite}::${item.probe?.case ?? item.label}`)).length;
      }
    }
    // probe 粒度续跑计划：复用真实的成功/计划内跳过探针；只重跑失败、未确定与缺失的 probe key。
    if (resumeBase) {
      resumePlans = new Map();
      const baseByKey = new Map((resumeBase.targets ?? []).filter(Boolean).map((t) => [t.key, t]));
      for (const entry of wanted) {
        const key = `${entry.provider}::${entry.model}`;
        const baseTarget = baseByKey.get(key);
        if (!baseTarget) continue; // 新目标不在来源 run 中：走完整计划
        const fullPlan = buildPlan(options, baseTarget.meta ?? null);
        const planKeys = fullPlan.map((item) => `${item.suite}::${item.probe?.case ?? item.label}`);
        const planKeySet = new Set(planKeys);
        const reusableByKey = new Map();
        const retryKeys = new Set();
        for (const probe of baseTarget.probes ?? []) {
          if (!probe || probe.suite === 'preflight') continue;
          const pk = probeKeyOf(probe);
          if (!planKeySet.has(pk)) continue; // 旧版本/参数不一致产生的计划外探针：不混入新 run
          if (isRetryableProbe(probe)) { retryKeys.add(pk); continue; }
          if (!reusableByKey.has(pk)) reusableByKey.set(pk, cloneReusedProbe(probe, resumeOf));
        }
        // 同一 key 同时存在失败与成功副本时，保守地整条重跑，避免旧成功掩盖失败。
        for (const pk of retryKeys) reusableByKey.delete(pk);
        const reusable = [...reusableByKey.values()];
        // 重新编号，保证接上新 preflight / 新探针后 seq 连续且唯一。
        reusable.forEach((probe, index) => { probe.seq = index + 1; });
        const neededKeys = planKeys.filter((pk) => !reusableByKey.has(pk));
        // JSON 纪律的 discipline[] 不是从 probes 现场推导的（且 summary-only 下 text 会被清空），
        // 复用 json 探针时必须同时带回对应的旧 discipline 条目；新 JSON 探针由 stability.run 追加。
        const baseJsonProbes = (baseTarget.probes ?? []).filter((p) => p && p.suite === 'stability' && p.metric === 'json-discipline');
        const baseDiscipline = Array.isArray(baseTarget.discipline) ? baseTarget.discipline : [];
        const disciplineByKey = new Map();
        baseJsonProbes.forEach((p, index) => { if (baseDiscipline[index]) disciplineByKey.set(probeKeyOf(p), baseDiscipline[index]); });
        const reusedDiscipline = reusable.map((p) => disciplineByKey.get(probeKeyOf(p))).filter(Boolean);
        resumePlans.set(key, {
          baseTarget,
          reusable,
          reusedDiscipline,
          neededKeys,
          retryKeys,
          fullyReusable: planKeys.length > 0 && neededKeys.length === 0,
        });
        if (!entry.label && baseTarget.label) entry.label = baseTarget.label;
      }
    }
    const id = `${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 7)}`;
    // 初始总数按“档位声明未知”的计划（不含条件档位校验）；每个 target 真正开跑后由 runTarget 按它的 meta 重算。
    const perTarget = buildPlan(options, null).length;
    const run = {
      id,
      schemaVersion: RUN_SCHEMA_VERSION,
      retryOf,
      resumeOf,
      // P0-2 溯源：续跑合并 run 的来源与增量统计（counts/cost/truncation 只计算新增请求）。
      baseRunId: resumeOf ?? retryOf ?? null,
      retryAttempts: 0,
      reusedProbes: 0,
      newProbes: 0,
      status: 'running',
      createdAt: new Date().toISOString(),
      finishedAt: null,
      options,
      perfProfile: PERF_PROFILE,
      scoreProfile: SCORE_PROFILE,
      suiteVersion: SUITE_VERSION,
      seedList: [options.codeSeed],
      promptSetHash: promptSetHash(options),
      exploratory: options.exploratory === true,
      // P2：机器可读的方法论版本与运行溯源字段（插件/宿主版本由启动自检快照带入）。
      methodologyVersion: `${PERF_PROFILE}/${CAPABILITY_PROFILE}/${SCORE_PROFILE}`,
      pluginVersion: hostInfo?.pluginVersion ?? null,
      hostVersion: hostInfo?.hostVersion ?? null,
      createdBy: hostInfo?.createdBy ?? null,
      graderVersion: GRADER_VERSION,
      graderHashes: {},
      // 权重模式：默认固定基础权重（fixed）；仅显式开启 saturationWeights 时为 adaptive（不可与固定权重直接比较）。
      weightMode: options.analysis.saturationWeights ? 'adaptive' : 'fixed',
      // P2：运行结束后的实际成本（按 options.pricing 核算；未配置价格为 null）。
      cost: null,
      // P2：宿主版本 / 能力探测快照（启动自检结果，便于事后排查兼容性）。
      hostInfo: hostInfo ?? null,
      // 能力用例口径版本（与饱和题统计的 profile 一致）：只有同口径的历史 run 参与饱和判定。
      capabilityProfile: CAPABILITY_PROFILE,
      // 以下两项由 analyze.js 的 applyAdvanced 计算写入（进阶分析是原始数据的缓存）。
      saturation: null,
      advanced: null,
      counts: { calls: 0, tokensIn: 0, cacheReadTokens: 0, cacheWriteTokens: 0, tokensOut: 0 },
      issues: [],
      targets: wanted.map((entry) => {
        const key = `${entry.provider}::${entry.model}`;
        const resumePlan = resumePlans?.get(key) ?? null;
        const target = {
          key,
          provider: entry.provider,
          model: entry.model,
          label: entry.label ?? resumePlan?.baseTarget.label ?? `${entry.provider}/${entry.model}`,
          effort: options.effort,
          status: 'queued',
          total: perTarget,
          done: 0,
          probes: [],
          discipline: [],
          issues: [],
          ...(retryIndex?.has(key) ? { onlyProbes: retryIndex.get(key) } : {}),
        };
        if (resumePlan) {
          if (resumePlan.fullyReusable) {
            // 整个目标的所有计划探针都可复用：沿用旧 resumeOf 行为，零请求、不改写探针。
            const saved = JSON.parse(JSON.stringify(resumePlan.baseTarget));
            Object.assign(target, saved, {
              key, provider: entry.provider, model: entry.model, label: target.label,
              status: 'done', reusedFrom: resumeOf, resumedFrom: resumeOf,
              // 即使整目标复用，也标记 inherited 探针，成本/截断只算新增请求（这次为 0）。
              probes: (saved.probes ?? []).map((probe) => ({ ...probe, reused: true, reusedFrom: resumeOf })),
            });
            target.total = target.probes.length;
            target.done = target.probes.length;
          } else {
            // 部分复用：成功探针原样带入；只把失败/未确定/缺失的 key 交给 runTarget 重跑。
            target.probes = resumePlan.reusable;
            target.done = target.probes.length;
            target.total = resumePlan.reusable.length + resumePlan.neededKeys.length + (options.preflight !== false ? 1 : 0);
            target.onlyProbes = resumePlan.neededKeys;
            target.resumedFrom = resumeOf;
            target.reusedProbeCount = resumePlan.reusable.length;
            target.discipline = resumePlan.reusedDiscipline ?? [];
            target.meta = resumePlan.baseTarget.meta ?? null;
          }
        }
        return target;
      }),
    };
    if (retryIndex) {
      // 只重跑部分探针：初始总数只算真正的重跑探针（按重跑计划数；burst/多轮在 runTarget 中按 meta 重算）。
      run.total = retryTotal;
    } else if (resumeOf) {
      run.total = run.targets.reduce((sum, target) => sum + (target.total ?? 0), 0);
    } else {
      run.total = run.targets.length * perTarget;
    }
    // 启动时只做“计划依赖”的进阶分析（饱和题统计/权重与 autoVariance 名单）；其余派生分析在完成后统一重算。
    // 无论 saturationWeights 开关如何，饱和分析都照常执行，保证近满分自动采样名单始终可用。
    try {
      applyAdvanced(run, { history: store.list().filter((row) => row.id !== run.id && !row.retryOf && row.id !== resumeOf), flags: options.analysis });
    } catch (error) {
      run.issues.push(`进阶分析初始化失败：${error?.message ?? error}`);
    }
    const controller = new AbortController();
    // budget 是整轮共享的请求预算：所有目标共用同一份 used，budgetRequests 才是真正的“整轮上限”。
    let mirrorPrompt = mirrorSystemPrompt;
    if (options.mirrorChat && !mirrorPrompt && typeof resolveMirrorPrompt === 'function') {
      try { mirrorPrompt = await resolveMirrorPrompt(); } catch { mirrorPrompt = null; }
    }
    run.mirrorChatHash = mirrorPrompt
      ? createHash('sha256').update(String(mirrorPrompt)).digest('hex').slice(0, 24)
      : (options.mirrorChat ? 'fallback-no-template' : 'none');
    run.leaderboard = {
      effort: options.effort, temperature: 0, perfMaxTokens: options.perfMaxTokens, warmup: options.warmup ?? 0,
      mirrorChat: options.mirrorChat === true, mirrorChatHash: run.mirrorChatHash,
    };
    const state = {
      signal: controller.signal, counts: run.counts, issues: run.issues,
      budget: { used: 0, limit: options.budgetRequests, costUsed: 0, costLimit: options.maxCost, pricing: options.pricing },
      mirrorSystemPrompt: mirrorPrompt ?? null,
      targets: Object.fromEntries(run.targets.map((t) => [t.key, t])),
      // 只有显式开启 saturationWeights 才把调整后的权重用于本轮执行与计分；否则使用基础权重。
      capabilityWeights: options.analysis.saturationWeights ? (run.saturation?.weights ?? null) : null,
      autoVariance: options.analysis.autoVariance ? (run.saturation?.autoVariance ?? []) : [],
      circuitBreaker: createCircuitBreaker(),
    };
    runs.set(id, { run, controller });
    store.save(run);

    // 本轮启动时只解析一次目录与能力声明，后续按 key 查表，不再重复调用 listModels / resolveModelInfo。
    const rows = await catalog().catch((error) => {
      state.issues.push(`目录读取失败：${error?.message ?? error}`);
      return { rows: [] };
    });
    const lookup = new Map(rows.rows.map((row) => [`${row.provider}::${row.model}`, row]));

    const worker = async (target) => {
      if (target.reusedFrom) {
        target.status = 'done';
        target.done = target.probes?.length ?? target.done ?? 0;
        target.total = target.done;
        target.failureSummary = summarizeFailures(target.probes ?? []);
        target.finishedAt = new Date().toISOString();
        return;
      }
      target.status = 'running';
      target.startedAt = new Date().toISOString();
      const row = lookup.get(target.key);
      if (row?.name && target.resumedFrom !== resumeOf) target.label = row.name;
      // 续跑目标沿用来源 target 的 meta（probe 计划由它决定）；只有全新目标才用当前目录声明覆盖。
      if (target.resumedFrom !== resumeOf) target.meta = row?.declared ?? null;
      if (row?.error) target.issues.push(row.error);
      target.probes = Array.isArray(target.probes) ? target.probes : [];
      const hooks = {
        onProbe: (_t, probe) => {
          target.probes.push(probe);
          target.done = target.probes.length;
          // 条件探针（如未声明的推理档位校验）只有在存在时才执行，进度总数随之扩展而不是越界。
          if (target.probes.length > target.total) target.total = target.probes.length;
          if (target.probes.length % SAVE_EVERY_PROBES === 0) store.save(run);
        },
      };
      let outcome = { aborted: false };
      try {
        let preflightFailed = false;
        if (options.preflight !== false && !target.reusedFrom && !state.circuitBreaker?.tripped) {
          const pf = await runPreflightProbe(ctx, target, options, state);
          if (pf?.invalidating) {
            preflightFailed = true;
            const detail = `${pf.failureClass}/${pf.failureReason ?? pf.code ?? 'unknown'}`;
            target.issues.push(`连通性预检失败：${detail}${pf.code ? ` (${pf.code})` : ''}`);
            state.issues.push(`[${target.label}] 连通性预检失败（${detail}），已跳过该目标全部探针`);
            outcome = { aborted: true, plan: [] };
            target.total = target.probes.length;
          } else if (pf?.skipped) {
            state.issues.push(`[${target.label}] 已跳过连通性预检：${pf.reason}`);
          }
        }
        if (!preflightFailed) {
          if (state.circuitBreaker?.tripped) {
            outcome = { aborted: true, plan: [] };
            target.issues.push('已触发运行期失败熔断，本目标未执行');
            target.total = target.probes.length;
          } else {
            outcome = await runTarget(ctx, target, options, state, hooks);
          }
        }
      } catch (error) {
        target.issues.push(`评测异常：${error?.message}`);
      }
      // runTarget 按本目标的 meta 重算了计划总数（例如是否含“未声明档位校验”探针）：同步整轮总数。
      run.total = run.targets.reduce((sum, t) => sum + (t.total ?? 0), 0);
      target.perf = targetMetrics(target.probes);
      target.capability = capabilityScore(target.probes, { mandatoryWeight: mandatoryCapabilityWeight(outcome?.plan, target.probes) });
      target.stability = stabilityScore(target.probes.filter((p) => p.suite === 'stability'), target.discipline);
      target.security = securityScore(target.probes);
      target.truncation = truncationStats(target.probes);
      target.failureSummary = summarizeFailures(target.probes);
      target.status = controller.signal.aborted ? 'cancelled' : outcome?.aborted ? 'partial' : 'done';
      target.finishedAt = new Date().toISOString();
      store.save(run);
    };

    const queue = run.targets.slice();
    const lanes = Array.from({ length: Math.min(options.parallelTargets, queue.length) }, async () => {
      while (queue.length && !controller.signal.aborted) await worker(queue.shift());
    });
    Promise.allSettled(lanes).then(() => {
      const invalidCapability = !retryOf && run.targets.some((t) => t.capability?.invalid);
      // 统一失败分类汇总：checked 不含 skipped；invalidating = infra + config + budget + unknown。
      // 重跑记录同样适用：重跑里的 429/断连不能被当成模型低分。
      const failureSummary = summarizeFailures(run.targets.flatMap((target) => target.probes ?? []));
      // 增量统计：reused 标记来自旧 run 的探针；retryAttempts 只计真正重新执行的“旧失败/未确定”key，
      // 缺失 key 的新执行计入 newProbes 但不冒充重试次数。preflight 不计入这三项。
      let reusedProbeCount = 0, newProbeCount = 0, retryAttemptCount = 0;
      for (const target of run.targets) {
        const retryKeys = resumePlans?.get(target.key)?.retryKeys ?? null;
        for (const probe of target.probes ?? []) {
          if (!probe || probe.suite === 'preflight') continue;
          if (probe.reused === true) { reusedProbeCount += 1; continue; }
          newProbeCount += 1;
          if (retryOf) retryAttemptCount += 1;
          else if (retryKeys && retryKeys.has(probeKeyOf(probe))) retryAttemptCount += 1;
        }
      }
      run.reusedProbes = reusedProbeCount;
      run.newProbes = newProbeCount;
      run.retryAttempts = retryAttemptCount;
      const infraThreshold = options.infraErrorThreshold ?? DEFAULT_OPTIONS.infraErrorThreshold;
      const infraRate = failureSummary.rate;
      const circuitBreaker = circuitSnapshot(state.circuitBreaker);
      const breakerTripped = circuitBreaker?.tripped === true;
      const invalidInfra = infraRate > infraThreshold || breakerTripped;
      const reasonParts = [];
      if (infraRate > infraThreshold) {
        const by = failureSummary.byClass;
        reasonParts.push(`infra-error-rate ${infraRate} > ${infraThreshold} (infra ${by.infra}, config ${by.config}, budget ${by.budget}, unknown ${by.unknown})`);
      }
      if (breakerTripped) {
        reasonParts.push(`circuit-breaker ${circuitBreaker.reason} at ${circuitBreaker.targetKey ?? '?'}::${circuitBreaker.probeLabel ?? '?'} after ${circuitBreaker.checked} observations (${circuitBreaker.invalidating} invalidating)`);
      }
      if (invalidCapability && !reasonParts.length) {
        const bad = run.targets.filter((t) => t.capability?.invalid).map((t) => `${t.label}: ${t.capability.invalidReason ?? 'coverage below threshold'}`);
        reasonParts.push(`capability-coverage ${bad.join('; ')}`);
      }
      run.failureSummary = { ...failureSummary, threshold: infraThreshold, invalid: invalidInfra };
      // 兼容旧读取方：errors 现为 invalidating 总数；byClass 给出 infra/config/budget/unknown 分项。
      run.infra = { errors: failureSummary.invalidating, checked: failureSummary.checked, rate: infraRate, threshold: infraThreshold, invalid: invalidInfra, byClass: failureSummary.byClass };
      run.circuitBreaker = circuitBreaker;
      run.status = controller.signal.aborted ? 'cancelled' : (invalidCapability || invalidInfra) ? 'invalid' : 'done';
      if (invalidCapability || invalidInfra) run.invalid = true;
      if (reasonParts.length) run.invalidReason = reasonParts.join('; ');
      run.finishedAt = new Date().toISOString();
      // 速度分只和"此前"的同口径历史比较：直接读索引摘要（toSummary 已带 perfProfile 与每个目标的 effort），
      // 不再把最近 20 个完整 run（含全部探针输出）逐个读进内存。
      // 注意不能传 options.effort 作为池子的档位：请求档位可能与实际生效档位不同（如请求 high 回落 default），
      // summarizeRun 按每个目标的 target.effort（实际生效档位）逐目标取池；这里的 effort 仅作旧记录的兜底。
      // 只读一次索引：排除本轮与失败探针重跑记录（retryOf）——重跑只覆盖失败子集，不是完整评测，不能当基线或进池。
      // 不在这里 slice：窗口（最近 20 条）必须“先按 perfProfile/parallelTargets 过滤、再取前 20”，
      // 否则最近 20 条里混入口径不同/并行的 run 会把合格样本挤掉（summarizeRun 自己先过滤再 slice）。
      // 续跑合并 run 不把自己的来源 run 当作速度/漂移/饱和的独立样本（否则同一模型被计两次、且旧失败样本会污染基线）。
      const history = store.list().filter((row) => row.id !== run.id && !row.retryOf && row.id !== resumeOf && row.id !== retryOf);
      // 重跑只覆盖失败子集，正常时仍标 partial（不出等级）；但 invalid/cancelled 必须保留，不能被 partial 覆盖。
      if (retryOf && run.status === 'done') run.status = 'partial';
      const graderHashes = {};
      for (const target of run.targets) {
        for (const [caseId, info] of Object.entries(target.capability?.graders ?? {})) {
          if (info?.hash) graderHashes[caseId] = info.hash;
        }
      }
      run.graderHashes = graderHashes;
      run.summary = summarizeRun(run.targets, { history, effort: options.effort, retry: Boolean(retryOf), scoreProfile: run.scoreProfile ?? 'legacy' });
      run.summary.weightMode = run.weightMode;
      run.summary.graderVersion = run.graderVersion;
      run.summary.graderHashes = run.graderHashes;
      run.summary.suiteVersion = run.suiteVersion;
      run.summary.exploratory = run.exploratory === true;
      run.summary.failureSummary = run.failureSummary;
      run.summary.circuitBreaker = run.circuitBreaker;
      run.summary.baseRunId = run.baseRunId;
      run.summary.retryAttempts = run.retryAttempts;
      run.summary.reusedProbes = run.reusedProbes;
      run.summary.newProbes = run.newProbes;
      // P2 canary：同轮指定参考模型时，速度以绝对指标 + 相对 canary 比值发布（canary 自身不与自己比）。
      if (options.canary) {
        const canary = run.targets.find((t) => t.provider === options.canary.provider && t.model === options.canary.model && t.perf);
        run.canary = { provider: options.canary.provider, model: options.canary.model, key: canary?.key ?? null, present: Boolean(canary) };
        if (canary?.perf) {
          for (const target of run.targets) {
            if (target === canary || !target.perf) continue;
            const ratio = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b !== 0 ? round(a / b, 3) : null);
            target.speedRatio = {
              canary: canary.key,
              decodeTps: ratio(target.perf.decodeTps, canary.perf.decodeTps),
              ttftS: ratio(target.perf.prefillTTFT?.S, canary.perf.prefillTTFT?.S),
            };
          }
        }
        run.summary.canary = run.canary;
      }
      run.cost = computeRunCost(run.targets, options.pricing);
      run.summary.cost = run.cost;
      // 所有进阶派生项（速度来源、fit、去饱和参考分、漂移）统一由门面重算；原始探针与核心分数不在此改动。
      try {
        applyAdvanced(run, { history, flags: options.analysis });
      } catch (error) {
        run.issues.push(`进阶分析失败：${error?.message ?? error}`);
      }
      // P2 多维画像 + 每 solved 题成本 + Bradley-Terry 排名（同轮 ≥2 目标时）。
      if (run.cost) {
        for (const row of run.cost.byTarget ?? []) {
          const target = run.targets.find((t) => t.key === row.key);
          if (target && row.costPerSolved != null) target.costPerSolved = row.costPerSolved;
        }
      }
      for (const target of run.targets) target.profiles = computeProfiles(target);
      run.summary.profiles = Object.fromEntries(run.targets.map((t) => [t.key, t.profiles]));
      const btTargets = run.targets.filter((t) => t.status === 'done' && Array.isArray(t.probes) && t.probes.length);
      if (btTargets.length >= 2) run.summary.bt = bradleyTerryRanking(btTargets, { resamples: 100 });
      run.summary.rank = run.targets
        // partial 目标只展示已得轴，不参与排名（避免预算截断/取消的半截成绩影响名次）。
        .filter((t) => t.status === 'done' && Number.isFinite(t.axes?.overall))
        .sort((a, b) => b.axes.overall - a.axes.overall)
        .map((t) => ({ label: t.label, key: t.key, overall: t.axes.overall, grade: t.grade }));
      if (run.exploratory) run.summary.rank = []; // 探索模式不进榜
      if (invalidCapability || invalidInfra) {
        // 整轮 invalid：不出分、不出等级、不参与排名。
        for (const target of run.targets) {
          target.axes = { capability: null, speed: null, stability: null, overall: null };
          target.grade = 'n/a';
          target.fit = null;
        }
        run.summary.invalid = true;
        if (run.invalidReason) run.summary.invalidReason = run.invalidReason;
        run.summary.rank = [];
      }
      // P0-4：在最终状态/axes/grade 都确定后生成本次结果可信度（UI 据此决定“能不能信”、是否遮罩分数）。
      run.trust = assessTrust(run);
      run.summary.trust = run.trust;
      store.save(run);
      runs.delete(id);
    });

    return { id, run: publicRun(run) };
  }

  function get(id, { probes = true } = {}) {
    const live = runs.get(id)?.run;
    const run = live ?? store.load(id);
    if (!run) return null;
    // 进阶分析是缓存：旧记录缺少 advanced 或版本落后时，读取当下用已有原始数据补算，不发模型请求。
    if (!live) {
      const version = Number(run.advanced?.version ?? 0);
      if (!run.advanced || version < ADVANCED_VERSION) {
        try {
          const baseId = run.baseRunId ?? run.resumeOf ?? run.retryOf ?? null;
          applyAdvanced(run, { history: store.list().filter((row) => row.id !== run.id && !row.retryOf && row.id !== baseId), flags: run.options?.analysis });
        } catch (error) {
          store.warn?.(`补算进阶分析失败：${error?.message ?? error}`);
        }
      }
    }
    return publicRun(run, { probes });
  }

  function cancel(id) {
    const entry = runs.get(id);
    if (!entry) return { cancelled: false, reason: '该运行不在活动状态' };
    entry.controller.abort(new Error('user-cancel'));
    entry.run.status = 'cancelling';
    entry.run.issues.push('收到取消请求，正在结束在途请求');
    store.save(entry.run);
    return { cancelled: true };
  }

  function active() {
    return [...runs.values()].map((entry) => entry.run.id);
  }

  return { catalog, start, get, cancel, active, store };
}

function channelOf(modelId) {
  const at = String(modelId).indexOf('/');
  return at > 0 ? modelId.slice(0, at) : '';
}

/** 对外投影：列表里省略全部探针，详情里保留。 */
/** 工具/摘要视图里的精简失败明细：在剥掉 probes 之前先算好，避免 tools.js 再拿空数组去筛。 */
function failuresOf(target) {
  return (target.probes ?? []).filter((p) => p.score === 0 || p.ok === false || p.invalidating === true).slice(0, 20).map((p) => ({
    probe: p.label ?? p.case ?? '', suite: p.suite ?? '', ok: p.ok ?? null, code: p.code ?? null,
    failureClass: p.failureClass ?? null, failureReason: p.failureReason ?? null, invalidating: p.invalidating === true,
    note: p.note ?? null, text: String(p.text ?? '').slice(0, 160),
  }));
}

/** 对外投影：列表里省略全部探针，详情里保留；同时带上精简的 failures（最多 20 条），工具 detail 无需再回头读探针全文。 */
export function publicRun(run, { probes = true } = {}) {
  const safe = redactRun(run);
  const trust = safe.trust ?? assessTrust(safe);
  return {
    ...safe,
    trust,
    targets: safe.targets.map((target) => ({
      ...target,
      probes: probes ? target.probes : undefined,
      discipline: probes ? target.discipline : undefined,
      failures: failuresOf(target),
    })),
  };
}
