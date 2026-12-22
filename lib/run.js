/** 运行编排：目录读取、并发控制、进度与打分汇总都集中在这一层。计划数由 lib/plan.js 的 buildPlan 派生。 */
import { capabilityScore, securityScore, DEFAULT_OPTIONS, HISTORY_WINDOW, PERF_PROFILE, stabilityScore, runTarget, summarizeRun, targetMetrics, truncationStats } from './bench.js';
import { buildPlan, plannedProbes, plannedRequests, plannedTokenEstimate, ALL_SUITES } from './plan.js';
import { normalizeCodeSeed, randomCodeSeed } from './code-cases.js';
import { detectDrift } from './insights.js';
import { attachFit } from './fit.js';
import { analyzeSaturation, CAPABILITY_PROFILE } from './saturation.js';
import { RUN_SCHEMA_VERSION } from './store.js';
import { clamp } from './util.js';

export { buildPlan, plannedProbes, plannedRequests, plannedTokenEstimate };

const EFFORTS = ['default', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** 每完成这么多探针就把进度落盘一次（running 中抖动保存，避免频繁写盘）。 */
const SAVE_EVERY_PROBES = 6;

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
  const source = raw && typeof raw === 'object' ? raw : {};
  const requested = Array.isArray(source.suites) && source.suites.length ? source.suites.filter((s) => ALL_SUITES.includes(s)) : DEFAULT_OPTIONS.suites;
  return {
    suites: requested.length ? requested : DEFAULT_OPTIONS.suites,
    repeats: intOption(source.repeats, DEFAULT_OPTIONS.repeats, 1, 8),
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
    capabilityMaxTokens: intOption(source.capabilityMaxTokens, DEFAULT_OPTIONS.capabilityMaxTokens, 256, 16384),
    vision: source.vision !== false,
    // 代码题断言种子：每轮随机的 32 位整数，同一值可复现同一套断言；显式传值用于复跑/排查。
    codeSeed: normalizeCodeSeed(source.codeSeed),
    // 瞬时错误（429 / 5xx / 网络抖动）每个探针自动重试的次数：0 关闭，1 默认，最多 2。
    retry: intOption(source.retry, DEFAULT_OPTIONS.retry, 0, 2),
    // 能力分方差：weight ≥ 2 的头部用例重复取 2 次（默认关闭，约多 8~12 请求）。
    capabilityVariance: source.capabilityVariance === true,
  };
}

// plannedProbes / plannedRequests 从 lib/plan.js 重新导出：两者都只是 buildPlan(options, meta) 的派生视图。

export function createRunner(ctx, store, { maxConcurrentRuns = 1 } = {}) {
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
    if (!options.codeSeed) options.codeSeed = randomCodeSeed();
    let wanted = Array.isArray(plan.targets) && plan.targets.length ? plan.targets : [];
    if (!wanted.length) throw new Error('至少选择一个 渠道/模型');
    if (runs.size >= concurrencyLimit()) throw new Error(`同时运行中的评测已达上限 ${concurrencyLimit()}，请等待完成或取消后再启动`);
    // 失败探针重跑：载入上一轮 run，按“目标 + 探针键”挑出失败/未满分的探针，只重跑这些；
    // 上一轮没有任何失败探针时明确报错，而不是悄悄跑成全量。
    const retryOf = typeof plan.retryOf === 'string' && plan.retryOf ? plan.retryOf : null;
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
    // 饱和题权重自适应（纯统计、确定性、不发请求）：从历史 run 的逐题 caseStats 识别长期满分题并降权，
    // 权重按基础权重比例挪给组合题与 hard 题；近满分题自动进入 2 次采样名单。失败探针重跑不改变权重。
    let saturation = null;
    let saturationError = null;
    try {
      saturation = retryIndex ? null : analyzeSaturation(store.list(), { profile: CAPABILITY_PROFILE });
    } catch (error) {
      saturationError = `饱和题统计失败：${error?.message ?? error}`;
    }
    const run = {
      id,
      schemaVersion: RUN_SCHEMA_VERSION,
      retryOf,
      status: 'running',
      createdAt: new Date().toISOString(),
      finishedAt: null,
      options,
      perfProfile: PERF_PROFILE,
      // 能力用例口径版本（与饱和题统计的 profile 一致）：只有同口径的历史 run 参与饱和判定。
      capabilityProfile: CAPABILITY_PROFILE,
      // 本轮生效的饱和题统计与权重调整结果（无历史时 runsUsed=0、weights=基础权重、autoVariance=[]）。
      saturation: saturation ? {
        profile: saturation.profile, runsUsed: saturation.runsUsed, samples: saturation.samples,
        saturated: saturation.saturated, nearFull: saturation.nearFull, autoVariance: saturation.autoVariance,
        adjustments: saturation.adjustments, freed: saturation.freed, redistributed: saturation.redistributed,
      } : null,
      counts: { calls: 0, tokensIn: 0, cacheReadTokens: 0, cacheWriteTokens: 0, tokensOut: 0 },
      issues: saturationError ? [saturationError] : [],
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
    const controller = new AbortController();
    // budget 是整轮共享的请求预算：所有目标共用同一份 used，budgetRequests 才是真正的“整轮上限”。
    const state = {
      signal: controller.signal, counts: run.counts, issues: run.issues, budget: { used: 0, limit: options.budgetRequests },
      targets: Object.fromEntries(run.targets.map((t) => [t.key, t])),
      // 饱和题降权后的最终权重（按用例 id）与近满分自动采样名单（按用例 id）。
      capabilityWeights: saturation?.weights ?? null,
      autoVariance: saturation?.autoVariance ?? [],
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
      target.capability = capabilityScore(target.probes);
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
      run.status = controller.signal.aborted ? 'cancelled' : 'done';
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
      run.summary = summarizeRun(run.targets, { history, effort: options.effort, retry: Boolean(retryOf) });
      // 漂移检测：与“上一次同口径（同模型 + 同实际档位 + 同 perfProfile）运行”的能力分比较，差 > 5 标 suspect。
      // 重跑记录的能力/稳定性只来自失败子集，不做漂移比较（detectDrift 内部也会跳过 retryOf 记录）。
      for (const target of run.targets) {
        if (retryOf) { target.drift = null; continue; }
        try {
          target.drift = detectDrift(
            { key: target.key, provider: target.provider, model: target.model, effort: target.effort ?? 'default', capability: target.axes?.capability ?? target.capability?.score ?? null, runId: run.id },
            history,
            { perfProfile: PERF_PROFILE, capabilityProfile: CAPABILITY_PROFILE, runId: run.id },
          );
        } catch (error) {
          target.issues.push(`漂移检测失败：${error?.message ?? error}`);
        }
      }
      run.summary.rank = run.targets
        .filter((t) => Number.isFinite(t.axes?.overall))
        .sort((a, b) => b.axes.overall - a.axes.overall)
        .map((t) => ({ label: t.label, key: t.key, overall: t.axes.overall, grade: t.grade }));
      store.save(run);
      runs.delete(id);
    });

    return { id, run: publicRun(run) };
  }

  function get(id, { probes = true } = {}) {
    const live = runs.get(id)?.run;
    const run = live ?? store.load(id);
    if (!run) return null;
    // 旧记录（任务适配推荐上线前保存的 run）没有 fit：打开/导出时用同口径历史池现场补算一遍，
    // 只做已有数据重组、不发任何模型请求；新记录在 summarizeRun 时已算好，attachFit 会跳过。
    if (!live) {
      try { attachFit(run, { history: store.list(), perfProfile: run.perfProfile }); } catch (error) { store.warn?.(`补算任务适配推荐失败：${error?.message ?? error}`); }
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
  return {
    ...run,
    targets: run.targets.map((target) => ({
      ...target,
      probes: probes ? target.probes : undefined,
      discipline: probes ? target.discipline : undefined,
      failures: failuresOf(target),
    })),
  };
}
