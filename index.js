/**
 * dsh-model-bench —— 渠道模型能力与性能评测。
 *
 * Host 侧职责：枚举已接入的 provider/model、按套件发起真实流式调用、记录逐分片计时、判分并落盘。
 * Client 侧职责：选择目标、看进度、比对结果。所有模型调用都走宿主 `ctx.llm`，与聊天窗口同一条链路；
 * 插件不读取也不保存任何 API Key，不写会话日志，评测记录只落在 <DSH_HOME>/model-bench。
 */
import { RunStore, benchPaths, toCsv } from './lib/store.js';
import { buildPlan, createRunner, resolveOptions } from './lib/run.js';
import { registerWeb } from './lib/web.js';
import { registerTools } from './lib/tools.js';
import { DEFAULT_OPTIONS } from './lib/bench.js';
import { toMarkdown, toHtml } from './lib/report.js';
import { uiDictionaries } from './lib/locale.js';
import { targetHistory, compareTargets } from './lib/insights.js';
import { estimatePlanCost, estimateCostFromUsage } from './lib/cost.js';
import { probeHost, resolveChatTemplate } from './lib/host.js';
import { readFeedback, recordFeedback, summarizeFeedback } from './lib/feedback.js';

export const PACKAGE_NAME = 'dsh-model-bench';
export const PLUGIN_ID = 'dsh-model-bench';
export const name = PLUGIN_ID;
export const inject = ['llm'];
export const PLUGIN_VERSION = '0.2.0';

function resolveConfig(raw = {}) {
  return {
    keepRuns: clampInt(raw.keepRuns, 1, 500, 40),
    defaults: normalizeDefaults(raw.defaults),
    maxConcurrentRuns: clampInt(raw.maxConcurrentRuns, 1, 4, 1),
  };
}

function normalizeDefaults(raw = {}) {
  const merged = { ...DEFAULT_OPTIONS, ...raw };
  // 缺省或空数组都回落到 DEFAULT_OPTIONS.suites（perf/capability/stability），
  // 不能回落到“全部套件”：security 是默认关闭的可选套件，只有显式选择才会启用。
  if (!Array.isArray(merged.suites) || !merged.suites.length) merged.suites = [...DEFAULT_OPTIONS.suites];
  return resolveOptions(merged);
}

function clampInt(value, min, max, fallback) {
  const num = Math.round(Number(value));
  return Number.isFinite(num) ? Math.min(max, Math.max(min, num)) : fallback;
}

function hostService(ctx, key) {
  const candidates = [];
  try { candidates.push(ctx?.[key]); } catch { /* 宿主服务可能尚未挂载 */ }
  try { candidates.push(ctx?.get?.(key)); } catch { /* 兼容没有 getter 的宿主 */ }
  return candidates.find((value) => value != null);
}

function findEntry(editor, packageName, id) {
  if (typeof editor?.entries !== 'function') return undefined;
  const entries = editor.entries() ?? [];
  return entries.find((entry) => entry?.options?.name === packageName && entry?.id === id)
    ?? entries.find((entry) => entry?.options?.name === packageName);
}

export function apply(ctx, config) {
  const logger = ctx.logger ?? console;
  let current = resolveConfig(config);
  // P2 启动自检：只探测宿主服务能力（不发请求、不联网），供 /api/doctor 与 run.hostInfo 排查兼容性。
  const startupHost = probeHost(ctx, { version: PLUGIN_VERSION });
  const store = new RunStore(process.env, { keepRuns: current.keepRuns, logger });
  // maxConcurrentRuns 每次启动时读取当前配置（通过 getter），保存配置后即时生效，不会无限并发起 run。
  const runner = createRunner(ctx, store, {
    maxConcurrentRuns: () => current.maxConcurrentRuns,
    hostInfo: startupHost,
    mirrorSystemPrompt: startupHost.chatTemplate ?? null,
    resolveMirrorPrompt: () => resolveChatTemplate(ctx),
  });
  logger.info?.(`[${name}] 评测数据目录 ${benchPaths(process.env).root}`);

  // 页面里的“默认参数”写回本插件行的 config，用户的 patch 层能长期保留。
  async function readSettings() {
    const editor = hostService(ctx, 'configEditor');
    const entry = findEntry(editor, PACKAGE_NAME, PLUGIN_ID);
    // 只有真的读到配置条目时才重算 current；configEditor 不可用或找不到条目时保留启动/上次保存的配置，
    // 否则一次读设置就会把 apply(ctx, config) 传入的 keepRuns / maxConcurrentRuns / defaults 冲回默认值。
    if (entry) current = resolveConfig(entry.options?.config ?? {});
    const locale = uiDictionaries();
    return {
      defaults: current.defaults, keepRuns: current.keepRuns, maxConcurrentRuns: current.maxConcurrentRuns,
      paths: benchPaths(process.env),
      // 界面词典来自包内 locale/*.json 的 ui 字段（唯一来源）；客户端不再内联整份字典。
      locale: { zh: locale.zh ?? {}, en: locale.en ?? {} },
    };
  }

  async function saveSettings(body) {
    const editor = hostService(ctx, 'configEditor');
    const entry = findEntry(editor, PACKAGE_NAME, PLUGIN_ID);
    const patch = body?.defaults ?? {};
    const next = normalizeDefaults({ ...current.defaults, ...patch });
    if (typeof editor?.edit !== 'function' || !entry) {
      current = { ...current, defaults: next };
      return { defaults: next, persisted: false, reason: '宿主 configEditor 不可用，本次改动只在内存生效' };
    }
    await editor.edit(entry, (raw) => ({ ...(raw && typeof raw === 'object' ? raw : {}), defaults: next }));
    current = { ...current, defaults: next };
    return { defaults: next, persisted: true };
  }

  registerWeb(ctx, runner, store, {
    defaults: current.defaults,
    settings: readSettings,
    saveSettings,
    toCsv,
    toMarkdown,
    toHtml,
    // 历史趋势点（某渠道 + 模型的三轴成绩）与同轮双目标对比。
    history: (runs, query) => targetHistory(runs, query),
    compare: (run, keyA, keyB) => compareTargets(run, keyA, keyB),
    // GET /settings 里顺带下发界面词典，客户端启动时注册到宿主 locale。
    locale: () => uiDictionaries(),
    // P2 宿主自检：宿主版本、各服务能力探测、启动自检时间。
    doctor: () => ({ ...startupHost, checkedAt: new Date().toISOString(), selfcheck: 'startup-only (no model request)' }),
    // P2 任务适配反馈闭环（本地 feedback.json，不联网）。
    feedback: () => readFeedback(process.env),
    feedbackSummary: (entries) => summarizeFeedback(entries),
    saveFeedback: (body) => recordFeedback(process.env, body),
    // 与真实执行同一份计划：buildPlan 是唯一清单，这里只做汇总。metas 为每个已选目标的声明（efforts + modalities）；
    // 缺省（未知）时按无档位声明计（不含条件档位校验探针），与实际执行一致；声明为纯文本（modalities 不含 image）时
    // 视觉探针 calls=0（计划里保留一条 skipped 探针，与实际执行一致，但不占请求数）。
    planned(body = {}) {
      const options = resolveOptions({ ...current.defaults, ...(body.options ?? {}) });
      const metas = Array.isArray(body.metas) && body.metas.length
        ? body.metas.slice(0, 50).map((m) => (m && typeof m === 'object' ? { efforts: Array.isArray(m.efforts) ? m.efforts : [], ...(Array.isArray(m.modalities) ? { modalities: m.modalities } : {}) } : null))
        : null;
      const routeSource = Array.isArray(body.routes) && body.routes.length
        ? body.routes
        : (Array.isArray(body.targets) && typeof body.targets[0] === 'object' ? body.targets : null);
      const routes = routeSource ? routeSource.slice(0, 50).map((row) => ({ provider: row?.provider ?? null, model: row?.model ?? null })) : null;
      const count = metas ?? routes ?? Array.from({ length: Math.max(1, Math.min(50, Math.round(Number(body.targets) || 1))) }, () => null);
      let totalProbes = 0, totalRequests = 0, totalInputTokens = 0, totalOutputCapTokens = 0;
      const costByTarget = [];
      let estimatedTotal = 0;
      let pricedTargets = 0;
      const costCurrencies = new Set();
      let mixedCurrency = false;
      let historyTargets = 0;
      const historyUsageFor = (route) => {
        if (!route?.provider || !route?.model) return null;
        let seen = 0;
        for (const row of store.list()) {
          if (row?.status !== 'done' || row.retryOf || row.exploratory) continue;
          const prior = store.load?.(row.id);
          const target = prior?.targets?.find((t) => t.provider === route.provider && t.model === route.model && t.status === 'done' && Array.isArray(t.probes) && t.probes.length);
          if (!target) continue;
          const inputTokens = target.probes.reduce((sum, p) => sum + (p.inputTokens ?? 0), 0);
          const outputTokens = target.probes.reduce((sum, p) => sum + (p.outputTokens ?? 0), 0);
          if (inputTokens > 0) { seen += 1; return { inputTokens, outputTokens }; }
          if (seen >= 5) break;
        }
        return null;
      };
      for (let i = 0; i < count.length; i += 1) {
        const meta = count[i];
        const plan = buildPlan(options, meta);
        // P0：每个目标开始前有一个连通性预检探针（1 次极小请求），属于真实请求预算与探针进度，必须计入预估。
        const preflight = options.preflight !== false ? 1 : 0;
        let planInput = preflight ? 12 : 0, planOutput = preflight ? 16 : 0;
        for (const item of plan) { planInput += item.estimate?.inputTokens ?? 0; planOutput += item.estimate?.outputCapTokens ?? 0; }
        totalProbes += plan.length + preflight;
        totalRequests += plan.reduce((sum, item) => sum + item.calls, 0) + preflight;
        const route = routes?.[i] ?? null;
        const hist = route ? historyUsageFor(route) : null;
        if (hist) historyTargets += 1;
        const usedInput = hist ? hist.inputTokens : planInput;
        const usedOutput = hist ? hist.outputTokens : planOutput;
        totalInputTokens += usedInput;
        totalOutputCapTokens += usedOutput;
        const estimate = route
          ? (hist ? estimateCostFromUsage(usedInput, usedOutput, route, options.pricing) : estimatePlanCost(plan, route, options.pricing))
          : null;
        if (estimate) {
          pricedTargets += 1;
          estimatedTotal += estimate.cost;
          if (estimate.currency) costCurrencies.add(estimate.currency);
          costByTarget.push({ ...route, ...estimate });
        } else {
          costByTarget.push({ ...(route ?? { provider: null, model: null }), cost: null, currency: null });
        }
      }
      if (costCurrencies.size > 1) mixedCurrency = true;
      const estimatedCost = {
        currency: costCurrencies.size ? [...costCurrencies][0] : null,
        mixedCurrency,
        total: pricedTargets ? Math.round(estimatedTotal * 1e6) / 1e6 : null,
        pricedTargets,
        totalTargets: count.length,
        byTarget: costByTarget,
        unit: 'per 1M tokens',
        estimateSource: historyTargets ? (historyTargets === count.length ? 'history' : 'mixed') : 'heuristic',
        note: '估算优先使用同 provider::model 历史真实 usage token；无历史时回退字符估算与 maxTokens 上限；实际费用以运行结束 run.cost 为准',
      };
      const targets = count.length;
      const probes = Math.round(totalProbes / targets);
      const requests = Math.round(totalRequests / targets);
      return {
        probes, requests, targets, totalProbes, totalRequests,
        inputTokens: Math.round(totalInputTokens / targets),
        outputCapTokens: Math.round(totalOutputCapTokens / targets),
        totalInputTokens: Math.round(totalInputTokens),
        totalOutputCapTokens: Math.round(totalOutputCapTokens),
        exact: Boolean(metas), options, estimatedCost,
      };
    },
  });

  // tools 是可选的：老版本宿主没有它时，页面和 HTTP 接口照常工作。
  if (hostService(ctx, 'tools')) {
    const mountTools = (scope = ctx) => {
      const off = registerTools(scope, runner);
      if (typeof off === 'function') scope.effect(() => off, `${name}: tools`);
    };
    if (typeof ctx.inject === 'function') ctx.inject(['tools'], mountTools);
    else mountTools(ctx);
  }

  ctx.effect(() => () => {
    for (const id of runner.active()) runner.cancel(id);
  }, `${name}: lifecycle`);
}
