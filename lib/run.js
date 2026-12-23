/** 运行编排：目录读取、并发控制、进度与打分汇总都集中在这一层。计划数由 lib/plan.js 的 buildPlan 派生。 */
import { capabilityScore, securityScore, DEFAULT_OPTIONS, PERF_PROFILE, SCORE_PROFILE, stabilityScore, runTarget, summarizeRun, targetMetrics, truncationStats } from './bench.js';
import { buildPlan, plannedProbes, plannedRequests, plannedTokenEstimate, ALL_SUITES } from './plan.js';
import { normalizeCodeSeed, randomCodeSeed } from './code-cases.js';
import { CAPABILITY_PROFILE, EXEMPT_SKIP_REASONS, GRADER_VERSION, OFFICIAL_CODE_SEEDS, SUITE_VERSION, promptSetHash } from './cases.js';
import { applyAdvanced, ADVANCED_VERSION } from './analyze.js';
import { normalizeAnalysisFlags } from './analysis-config.js';
import { redactRun } from './redact.js';
import { RUN_SCHEMA_VERSION } from './store.js';
import { clamp, round } from './util.js';
import { normalizePricing, PRICING_PRESETS, computeRunCost } from './cost.js';
import { createHash } from 'node:crypto';
import { computeProfiles } from './profiles.js';
import { bradleyTerryRanking } from './ranking.js';

export { buildPlan, plannedProbes, plannedRequests, plannedTokenEstimate };

const EFFORTS = ['default', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** 每完成这么多探针就把进度落盘一次（running 中抖动保存，避免频繁写盘）。 */
const SAVE_EVERY_PROBES = 6;

/** resumeOf 复用条件：口径与影响探针集合的选项一致（不含 codeSeed/pricing/maxCost/resumeOf 等不影响探针的项）。 */
function reuseOptionsKey(o) {
  return JSON.stringify({
    suites: o.suites, repeats: o.repeats, stabilityRepeats: o.stabilityRepeats, burst: o.burst,
    perfMaxTokens: o.perfMaxTokens, effort: o.effort, longContextChars: o.longContextChars,
    capabilityMaxTokens: o.capabilityMaxTokens, vision: o.vision, capabilityVariance: o.capabilityVariance,
    analysis: o.analysis, loadConcurrency: o.loadConcurrency, loadWaves: o.loadWaves,
    agentRounds: o.agentRounds, mirrorChat: o.mirrorChat,
  });
}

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
  if (probe.ok === false) return true;
  return Number.isFinite(probe.score) && probe.score < 1;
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
    capabilityMaxTokens: intOption(source.capabilityMaxTokens, DEFAULT_OPTIONS.capabilityMaxTokens, 256, 16384),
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
    const options = resolveOptions(plan.options);
    if (!options.codeSeed) options.codeSeed = OFFICIAL_CODE_SEEDS[0];
    let wanted = Array.isArray(plan.targets) && plan.targets.length ? plan.targets : [];
    if (!wanted.length) throw new Error('至少选择一个 渠道/模型');
    if (runs.size >= concurrencyLimit()) throw new Error(`同时运行中的评测已达上限 ${concurrencyLimit()}，请等待完成或取消后再启动`);
    // 失败探针重跑：载入上一轮 run，按“目标 + 探针键”挑出失败/未满分的探针，只重跑这些；
    // 上一轮没有任何失败探针时明确报错，而不是悄悄跑成全量。
    const retryOf = typeof plan.retryOf === 'string' && plan.retryOf ? plan.retryOf : null;
    const resumeOf = !retryOf && typeof plan.resumeOf === 'string' && plan.resumeOf ? plan.resumeOf : null;
    let reuse = new Map();
    if (resumeOf) {
      const previous = store.load(resumeOf);
      const compatible = previous && previous.status === 'done'
        && previous.perfProfile === PERF_PROFILE && previous.capabilityProfile === CAPABILITY_PROFILE && previous.scoreProfile === SCORE_PROFILE
        && reuseOptionsKey(resolveOptions(previous.options)) === reuseOptionsKey(options);
      if (compatible) {
        for (const target of previous.targets ?? []) {
          if (target && (target.status ?? 'done') === 'done' && Array.isArray(target.probes) && target.probes.length) reuse.set(target.key, target);
        }
      }
    }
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
    const id = `${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 7)}`;
    // 初始总数按“档位声明未知”的计划（不含条件档位校验）；每个 target 真正开跑后由 runTarget 按它的 meta 重算。
    const perTarget = buildPlan(options, null).length;
    const run = {
      id,
      schemaVersion: RUN_SCHEMA_VERSION,
      retryOf,
      resumeOf,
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
      targets: wanted.map((entry) => ({
        key: `${entry.provider}::${entry.model}`,
        provider: entry.provider,
        model: entry.model,
        label: entry.label ?? `${entry.provider}/${entry.model}`,
        effort: options.effort,
        status: 'queued',
        total: perTarget,
        done: 0,
        probes: [],
        discipline: [],
        issues: [],
        ...(retryIndex?.has(`${entry.provider}::${entry.model}`) ? { onlyProbes: retryIndex.get(`${entry.provider}::${entry.model}`) } : {}),
      })),
    };
    if (retryIndex) {
      // 只重跑部分探针：初始总数只算真正的重跑探针（按重跑计划数；burst/多轮在 runTarget 中按 meta 重算）。
      run.total = retryTotal;
    } else {
      run.total = run.targets.length * perTarget;
    }
    if (resumeOf && reuse.size) {
      for (const target of run.targets) {
        const saved = reuse.get(target.key);
        if (!saved) continue;
        Object.assign(target, { ...saved, key: target.key, provider: target.provider, model: target.model, label: target.label, status: 'done', reusedFrom: resumeOf });
        target.total = Array.isArray(target.probes) ? target.probes.length : 0;
        target.done = target.total;
      }
      run.total = run.targets.reduce((sum, target) => sum + (target.total ?? 0), 0);
    }
    // 启动时只做“计划依赖”的进阶分析（饱和题统计/权重与 autoVariance 名单）；其余派生分析在完成后统一重算。
    // 无论 saturationWeights 开关如何，饱和分析都照常执行，保证近满分自动采样名单始终可用。
    try {
      applyAdvanced(run, { history: store.list(), flags: options.analysis });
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
        target.finishedAt = new Date().toISOString();
        return;
      }
      target.status = 'running';
      target.startedAt = new Date().toISOString();
      const row = lookup.get(target.key);
      if (row?.name) target.label = row.name;
      target.meta = row?.declared ?? null;
      if (row?.error) target.issues.push(row.error);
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
        outcome = await runTarget(ctx, target, options, state, hooks);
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
      // 基础设施错误率（429/5xx/超时/断连）> 阈值（默认 5%）整轮作废。
      let infraChecked = 0, infraErrors = 0;
      for (const target of run.targets) {
        for (const probe of target.probes ?? []) {
          if (!probe || probe.ok === undefined || probe.skipped) continue;
          infraChecked += 1;
          if (probe.infra === true) infraErrors += 1;
        }
      }
      const infraRate = infraChecked ? infraErrors / infraChecked : 0;
      const infraThreshold = options.infraErrorThreshold ?? DEFAULT_OPTIONS.infraErrorThreshold;
      const invalidInfra = !retryOf && infraRate > infraThreshold;
      run.infra = { errors: infraErrors, checked: infraChecked, rate: round(infraRate, 4), threshold: infraThreshold, invalid: invalidInfra };
      run.status = controller.signal.aborted ? 'cancelled' : (invalidCapability || invalidInfra) ? 'invalid' : 'done';
      if (invalidCapability || invalidInfra) run.invalid = true;
      if (invalidInfra) run.invalidReason = `infra-error-rate ${run.infra.rate} > ${infraThreshold}`;
      run.finishedAt = new Date().toISOString();
      // 速度分只和"此前"的同口径历史比较：直接读索引摘要（toSummary 已带 perfProfile 与每个目标的 effort），
      // 不再把最近 20 个完整 run（含全部探针输出）逐个读进内存。
      // 注意不能传 options.effort 作为池子的档位：请求档位可能与实际生效档位不同（如请求 high 回落 default），
      // summarizeRun 按每个目标的 target.effort（实际生效档位）逐目标取池；这里的 effort 仅作旧记录的兜底。
      // 只读一次索引：排除本轮与失败探针重跑记录（retryOf）——重跑只覆盖失败子集，不是完整评测，不能当基线或进池。
      // 不在这里 slice：窗口（最近 20 条）必须“先按 perfProfile/parallelTargets 过滤、再取前 20”，
      // 否则最近 20 条里混入口径不同/并行的 run 会把合格样本挤掉（summarizeRun 自己先过滤再 slice）。
      const history = store.list().filter((row) => row.id !== run.id && !row.retryOf);
      if (retryOf) run.status = 'partial';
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
        if (invalidInfra) run.summary.invalidReason = run.invalidReason;
        run.summary.rank = [];
      }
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
          applyAdvanced(run, { history: store.list(), flags: run.options?.analysis });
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
  return (target.probes ?? []).filter((p) => p.score === 0 || p.ok === false).slice(0, 20).map((p) => ({
    probe: p.label ?? p.case ?? '', suite: p.suite ?? '', ok: p.ok ?? null, code: p.code ?? null, note: p.note ?? null, text: String(p.text ?? '').slice(0, 160),
  }));
}

/** 对外投影：列表里省略全部探针，详情里保留；同时带上精简的 failures（最多 20 条），工具 detail 无需再回头读探针全文。 */
export function publicRun(run, { probes = true } = {}) {
  const safe = redactRun(run);
  return {
    ...safe,
    targets: safe.targets.map((target) => ({
      ...target,
      probes: probes ? target.probes : undefined,
      discipline: probes ? target.discipline : undefined,
      failures: failuresOf(target),
    })),
  };
}
