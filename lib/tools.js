/**
 * 给模型用的工具：让对话里也能直接发起评测并读结果，页面和工具共用同一套逻辑。
 * 直接构造 ToolDefinition，不依赖宿主内部包路径；参数与输出 schema 用宿主支持的 JSON Schema 子集。
 */
import { DEFAULT_OPTIONS } from './bench.js';

const DESCRIPTION = '对当前已接入的模型路由做能力与性能评测，返回结构化结果。'
  + 'action=list 列出可选 provider/model（含声明的上下文、思考档位）；'
  + 'action=run 启动一次评测（targets 为 [{provider,model}]，suites 可选 perf/capability/security/stability，默认 perf/capability/stability；security 默认关闭），'
  + '返回 runId 与已完成部分的汇总；action=status 用 runId 轮询进度与结果；action=cancel 取消运行。'
  + '评测会真实调用模型并产生 token 消耗：单目标默认 52 个探针 / 59 次请求（模型声明了思考档且声明含 image 模态时；未声明思考档为 51 探针 / 58 请求；声明为纯文本则视觉探针跳过、不发请求），用 targets、suites、budgetRequests 控制规模（budgetRequests 是整轮共享上限，不是每目标）；只关心能力时可只传 suites:["capability"]，省掉性能与稳定性请求；'
  + 'retryOf 传上一轮 runId 时只重跑该轮失败/未满分的探针，capabilityVariance 开启时 weight≥2 的头部用例重复取 2 次；系统还会按历史逐题满分率自动给近满分题重复采样 2 次、对长期满分的饱和题降权 50% 并把权重挪给组合题与 hard 题（见 run.saturation）。';

const PARAMETERS = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['list', 'run', 'status', 'cancel'], description: '要执行的操作。' },
    targets: {
      type: 'array', description: 'run 必填：[{"provider":"magpie","model":"zai/glm-5.4"}, ...]。',
      items: { type: 'object', properties: { provider: { type: 'string' }, model: { type: 'string' } }, required: ['provider', 'model'] },
    },
    suites: { type: 'array', description: `run 可选，默认 ${DEFAULT_OPTIONS.suites.join('/')}；security 默认关闭。`, items: { type: 'string', enum: ['perf', 'capability', 'security', 'stability'] } },
    repeats: { type: 'integer', description: '性能探针重复次数，默认 2。' },
    stabilityRepeats: { type: 'integer', description: '稳定性 JSON 重复次数，默认 4。' },
    effort: { type: 'string', description: '推理档位：default（跟随模型默认）或显式档位名，如 low / high / max。' },
    budgetRequests: { type: 'integer', description: '整轮请求上限（所有目标共享，默认 800），用于控制花费。' },
    longContextChars: { type: 'integer', description: '长上下文用例的文档字符数，默认 24000。' },
    codeSeed: { type: 'integer', description: '代码用例断言种子（正整数）；默认每轮随机，传同值可复跑同一套断言。' },
    retry: { type: 'integer', description: '瞬时错误（429 / 5xx / 网络抖动）自动重试次数，0 关闭，默认 1。' },
    capabilityVariance: { type: 'boolean', description: '能力分方差模式：weight≥2 的头部用例重复取 2 次，报 mean/spread，默认关闭。' },
    retryOf: { type: 'string', description: 'run 可选：上一轮 runId，只重跑那一轮失败或未满分的探针。' },
    runId: { type: 'string', description: 'status/cancel 必填。' },
    detail: { type: 'boolean', description: 'run/status 时是否返回失败探针与原始输出片段（默认 true；失败探针为 ok===false 或 score===0）。' },
  },
  required: ['action'],
  additionalProperties: false,
};

const OUTPUT_SCHEMA = {
  type: 'object',
  required: ['ok'],
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    providers: { type: 'array', items: { type: 'object' } },
    targets: { type: 'array', items: { type: 'object' } },
    runId: { type: 'string' },
    status: { type: 'string' },
    progress: { type: 'string' },
    totals: { type: 'object' },
    truncation: { type: 'object' },
    issues: { type: 'array' },
    results: { type: 'array', items: { type: 'object' } },
    reason: { type: 'string' },
  },
};

const REASONS = { INVALID_TARGETS: 'targets 需要 [{provider,model}] 非空数组', UNKNOWN_RUN: '找不到该 runId' };

function pure(value) {
  return JSON.parse(JSON.stringify(value ?? {}));
}

function compact(run, { detail = false } = {}) {
  return {
    runId: run.id,
    status: run.status,
    progress: `实际请求 ${run.counts?.calls ?? 0} 次 / 探针 ${run.targets.reduce((s, t) => s + (t.done ?? 0), 0)} 个`,
    totals: run.counts,
    ...(run.summary?.truncation ? { truncation: run.summary.truncation } : {}),
    issues: run.issues,
    results: run.targets.map((target) => ({
      target: target.label,
      provider: target.provider,
      model: target.model,
      status: target.status,
      grade: target.grade ?? null,
      axes: target.axes ?? null,
      perf: target.perf ? {
        ttftMs: target.perf.prefillTTFT,
        prefillInputTokens: target.perf.prefillInput,
        decodeTokensPerSec: target.perf.decodeTps,
        burstTokensPerSec: target.perf.burst?.tps ?? null,
        cacheReadDetected: target.perf.cache?.effective ?? false,
        maxStreamGapMs: target.perf.worstGapMs ?? null,
        itlP50Ms: target.perf.itlP50Ms ?? null,
        itlP95Ms: target.perf.itlP95Ms ?? null,
        cacheReuseRate: target.perf.cacheReuse?.rate ?? null,
        reasoningRate: target.perf.reasoning?.rate ?? null,
        ttftJitter: target.perf.ttftJitter ?? null,
        ttftUnstable: target.perf.ttftUnstable ?? false,
      } : null,
      capability: target.capability ? {
        score: target.capability.score, groups: target.capability.groups, skipped: target.capability.skipped,
        ...(target.capability.variance?.length ? { variance: target.capability.variance } : {}),
      } : null,
      // 速度分来源：'history' 历史池 / 'pairwise' 同轮成对比较兜底（历史池样本不足时）。
      ...(target.speedSource ? { speedSource: target.speedSource } : {}),
      stability: target.stability ?? null,
      security: target.security ?? null,
      ...(target.truncation ? { truncation: target.truncation } : {}),
      ...(target.drift?.suspect ? { drift: target.drift } : {}),
      // 失败明细：publicRun 即使在 probes:false 的投影里也会附带精简的 failures 列表；若调用方传的是带 probes 的
      //完整 run（如测试里的 runner 替身），再从 probes 现场筛一次兜底。不能只看 target.probes——轮询视图里它是空。
      ...(detail ? {
        failures: Array.isArray(target.failures)
          ? target.failures
          : (target.probes ?? []).filter((p) => p.score === 0 || p.ok === false).slice(0, 20).map((p) => ({
            probe: p.label ?? p.case ?? '', suite: p.suite ?? '', ok: p.ok ?? null, code: p.code ?? null, note: p.note ?? null, text: String(p.text ?? '').slice(0, 160),
          })),
      } : {}),
    })),
  };
}

function render(args, value) {
  if (!value?.ok) return [{ type: 'text', text: `模型评测失败：${value?.reason ?? '未知原因'}` }];
  if (args.action === 'list') {
    const rows = (value.targets ?? []).map((row) => `${row.provider} · ${row.model}　ctx=${row.contextWindow ?? '?'}　档位=${row.efforts?.join(',') || '无'}　输入=${row.modalities?.join('+') || '?'}${row.error ? `　⚠ ${row.error}` : ''}`);
    return [{ type: 'text', text: `可用路由模型 ${rows.length} 条：\n${rows.join('\n')}` }];
  }
  if (args.action === 'cancel') return [{ type: 'text', text: value.reason ?? '已请求取消' }];
  const lines = (value.results ?? []).map((row) => {
    const perf = row.perf ?? {};
    return `${row.target}: ${row.grade ?? '?'} 综合=${row.axes?.overall ?? '?'}（能力 ${row.axes?.capability ?? '?'} / 速度 ${row.axes?.speed ?? '?'} / 稳定 ${row.axes?.stability ?? '?'}）`
      + ` TTFT=${JSON.stringify(perf.ttftMs ?? null)} 吞吐=${perf.decodeTokensPerSec ?? '?'} tok/s 缓存=${perf.cacheReadDetected ? '命中' : '未命中/无数据'}`;
  });
  const fail = (value.results ?? []).flatMap((row) => (row.failures ?? []).slice(0, 4).map((f) => `  · ${row.target} ${f.probe}: ${f.note ?? f.code ?? '失败'}${f.text ? ` | ${String(f.text).slice(0, 90)}` : ''}`));
  const trunc = (value.results ?? []).filter((row) => row.truncation?.truncated).map((row) => `  · ${row.target}: 非预期截断 ${row.truncation.truncated}/${row.truncation.checked}（${Math.round((row.truncation.rate ?? 0) * 1000) / 10}%）`);
  return [{ type: 'text', text: [`运行 ${value.runId} [${value.status}] ${value.progress ?? ''}`, ...lines, ...(trunc.length ? ['非预期截断（max-tokens）：', ...trunc] : []), ...(fail.length ? ['失败/异常明细：', ...fail] : [])].join('\n') }];
}

/**
 * 构造工具定义并注册到宿主 tools 服务。ctx 必须是带 `tools` 的 scope。
 * @returns {() => void} 取消注册
 */
export function registerTools(ctx, runner) {
  let mounted;
  try { mounted = ctx.get?.('tools') ?? ctx.tools; } catch { return () => {}; }
  if (typeof mounted?.register !== 'function') return () => {};

  const tool = {
    name: 'model_bench',
    description: DESCRIPTION,
    parameters: PARAMETERS,
    host: 'independent',
    timeoutMs: 60000,
    output: { schema: OUTPUT_SCHEMA, render },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const signal = exec?.signal;
      if (args.action === 'list') {
        const catalog = await runner.catalog();
        return pure({
          ok: true,
          providers: catalog.providers,
          targets: catalog.rows.map((row) => ({
            provider: row.provider, model: row.model, name: row.name, channel: row.channel,
            contextWindow: row.declared?.contextWindow ?? null, efforts: row.declared?.efforts ?? [],
            modalities: row.declared?.modalities ?? null, error: row.error ?? null,
          })),
        });
      }
      if (args.action === 'run') {
        const targets = Array.isArray(args.targets) ? args.targets.filter((t) => t?.provider && t?.model).map((t) => ({ provider: String(t.provider), model: String(t.model) })) : [];
        if (!targets.length) return { ok: false, reason: REASONS.INVALID_TARGETS };
        const started = await runner.start({
          targets,
          ...(typeof args.retryOf === 'string' && args.retryOf ? { retryOf: args.retryOf } : {}),
          options: {
            suites: args.suites, repeats: args.repeats, stabilityRepeats: args.stabilityRepeats, effort: args.effort, budgetRequests: args.budgetRequests,
            longContextChars: args.longContextChars, codeSeed: args.codeSeed, retry: args.retry,
            ...(args.capabilityVariance === true ? { capabilityVariance: true } : {}),
          },
        });
        // 工具调用不该长时间挂住：先等一段时间，之后交给 status 轮询。
        await new Promise((resolve) => {
          const finished = () => { clearTimeout(timer); clearInterval(watch); if (signal) signal.removeEventListener?.('abort', finished); resolve(); };
          const timer = setTimeout(finished, 20000);
          const watch = setInterval(() => {
            const run = runner.get(started.id, { probes: false });
            if (!run || (run.status !== 'running' && run.status !== 'cancelling')) finished();
          }, 400);
          if (signal) signal.addEventListener?.('abort', finished, { once: true });
        });
        const run = runner.get(started.id, { probes: false });
        if (!run) return { ok: false, reason: REASONS.UNKNOWN_RUN };
        return pure({ ok: true, ...compact(run, { detail: args.detail !== false }) });
      }
      if (args.action === 'status') {
        const run = runner.get(args.runId, { probes: false });
        if (!run) return { ok: false, reason: REASONS.UNKNOWN_RUN };
        return pure({ ok: true, ...compact(run, { detail: args.detail !== false }) });
      }
      if (args.action === 'cancel') {
        if (!args.runId) return { ok: false, reason: REASONS.UNKNOWN_RUN };
        const result = runner.cancel(args.runId);
        return { ok: Boolean(result.cancelled), reason: result.reason ?? '已请求取消，正在结束在途请求' };
      }
      return { ok: false, reason: `不支持的 action ${args.action}` };
    },
  };

  return mounted.register(tool);
}
