/** 运行编排：目录读取、并发控制、进度与打分汇总都集中在这一层。 */
import { capabilityCases } from './cases.js';
import { capabilityScore, DEFAULT_OPTIONS, HISTORY_WINDOW, PERF_PROFILE, stabilityScore, runTarget, summarizeRun, targetMetrics } from './bench.js';
import { clamp, round } from './util.js';

const SUITES = ['perf', 'capability', 'stability'];
const EFFORTS = ['default', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export function resolveOptions(raw = {}) {
  const suites = Array.isArray(raw.suites) && raw.suites.length ? raw.suites.filter((s) => SUITES.includes(s)) : DEFAULT_OPTIONS.suites;
  return {
    suites: suites.length ? suites : DEFAULT_OPTIONS.suites,
    repeats: clamp(Math.round(Number(raw.repeats) || DEFAULT_OPTIONS.repeats), 1, 8),
    stabilityRepeats: clamp(Math.round(Number(raw.stabilityRepeats) || DEFAULT_OPTIONS.stabilityRepeats), 1, 20),
    burst: clamp(Math.round(Number(raw.burst ?? DEFAULT_OPTIONS.burst)), 1, 8),
    perfMaxTokens: clamp(Math.round(Number(raw.perfMaxTokens) || DEFAULT_OPTIONS.perfMaxTokens), 64, 4096),
    effort: EFFORTS.includes(raw.effort) ? raw.effort : 'default',
    timeoutMs: clamp(Math.round(Number(raw.timeoutMs) || DEFAULT_OPTIONS.timeoutMs), 5000, 600000),
    gapMs: clamp(Math.round(Number(raw.gapMs ?? DEFAULT_OPTIONS.gapMs)), 0, 5000),
    longContextChars: clamp(Math.round(Number(raw.longContextChars) || DEFAULT_OPTIONS.longContextChars), 2000, 400000),
    parallelTargets: clamp(Math.round(Number(raw.parallelTargets) || DEFAULT_OPTIONS.parallelTargets), 1, 3),
    budgetRequests: clamp(Math.round(Number(raw.budgetRequests) || DEFAULT_OPTIONS.budgetRequests), 10, 5000),
    keepOutputChars: clamp(Math.round(Number(raw.keepOutputChars) || DEFAULT_OPTIONS.keepOutputChars), 200, 8000),
    capabilityMaxTokens: clamp(Math.round(Number(raw.capabilityMaxTokens) || DEFAULT_OPTIONS.capabilityMaxTokens), 256, 16384),
    vision: raw.vision !== false,
  };
}

/** 计划探针数（进度条的分母）：burst 聚合为 1 个探针，条件触发的档位校验若执行会在 onProbe 里把总数 +1。 */
export function plannedProbes(options) {
  let n = 0;
  // 突发波次无论几路都只落一条聚合探针（内部请求数记在 counts 里）。
  if (options.suites.includes('perf')) n += 3 * options.repeats + options.repeats + (options.burst > 1 ? 1 : 0);
  if (options.suites.includes('capability')) n += capabilityCases({ longContextChars: options.longContextChars }).filter((c) => c.kind !== 'vision' || options.vision).length;
  if (options.suites.includes('stability')) n += options.stabilityRepeats + 3;
  return n;
}

/**
 * 预计真实请求数（界面按钮旁的“预计 N 次请求”），与 plannedProbes 分开计量：
 * - burst 聚合探针会真实发出 burst 路请求；
 * - 档位校验探针在模型声明了档位且存在未声明档位时触发，按最坏情况计入 1 次；
 * - 能力用例每例 1 次请求（视觉探针若被附件服务跳过则实际少 1 次）。
 * 它是上限估计，最终以 counts.calls 为准。
 */
export function plannedRequests(options) {
  let n = 0;
  if (options.suites.includes('perf')) n += 3 * options.repeats + options.repeats + (options.burst > 1 ? options.burst : 0);
  if (options.suites.includes('capability')) n += capabilityCases({ longContextChars: options.longContextChars }).filter((c) => c.kind !== 'vision' || options.vision).length;
  if (options.suites.includes('stability')) n += options.stabilityRepeats + 4;
  return n;
}

export function createRunner(ctx, store) {
  const runs = new Map();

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
    const wanted = Array.isArray(plan.targets) && plan.targets.length ? plan.targets : [];
    if (!wanted.length) throw new Error('至少选择一个 渠道/模型');
    const id = `${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 7)}`;
    const perTarget = plannedProbes(options);
    const run = {
      id,
      status: 'running',
      createdAt: new Date().toISOString(),
      finishedAt: null,
      options,
      perfProfile: PERF_PROFILE,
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
      })),
    };
    run.total = run.targets.length * perTarget;
    const controller = new AbortController();
    const state = { signal: controller.signal, counts: run.counts, issues: run.issues, targets: Object.fromEntries(run.targets.map((t) => [t.key, t])) };
    runs.set(id, { run, controller });
    store.save(run);

    // 本轮启动时只解析一次目录与能力声明，后续按 key 查表，不再重复调用 listModels / resolveModelInfo。
    const rows = await catalog().catch(() => ({ rows: [] }));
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
          run.counts.calls = state.counts.calls;
          if (target.probes.length % 6 === 0) store.save(run);
        },
      };
      let outcome = { aborted: false };
      try {
        outcome = await runTarget(ctx, target, options, state, hooks);
      } catch (error) {
        target.issues.push(`评测异常：${error?.message}`);
      }
      target.perf = targetMetrics(target.probes);
      target.capability = capabilityScore(target.probes);
      target.stability = stabilityScore(target.probes.filter((p) => p.suite === 'stability'), target.discipline);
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
      const history = store.list().filter((row) => row.id !== run.id).slice(0, HISTORY_WINDOW);
      run.summary = summarizeRun(run.targets, { history, effort: options.effort });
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
function publicRun(run, { probes = true } = {}) {
  return {
    ...run,
    targets: run.targets.map((target) => ({
      ...target,
      probes: probes ? target.probes : undefined,
      discipline: probes ? target.discipline : undefined,
    })),
  };
}
