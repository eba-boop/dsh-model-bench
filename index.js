/**
 * dsh-model-bench —— 渠道模型能力与性能评测。
 *
 * Host 侧职责：枚举已接入的 provider/model、按套件发起真实流式调用、记录逐分片计时、判分并落盘。
 * Client 侧职责：选择目标、看进度、比对结果。所有模型调用都走宿主 `ctx.llm`，与聊天窗口同一条链路；
 * 插件不读取也不保存任何 API Key，不写会话日志，评测记录只落在 <DSH_HOME>/model-bench。
 */
import { RunStore, benchPaths, toCsv } from './lib/store.js';
import { createRunner, plannedProbes, plannedRequests, resolveOptions } from './lib/run.js';
import { registerWeb } from './lib/web.js';
import { registerTools } from './lib/tools.js';
import { DEFAULT_OPTIONS } from './lib/bench.js';

export const PACKAGE_NAME = '@local/dsh-model-bench';
export const PLUGIN_ID = 'dsh-model-bench';
export const name = PLUGIN_ID;
export const inject = ['llm'];

const KNOWN_SUITES = DEFAULT_OPTIONS.suites;

function resolveConfig(raw = {}) {
  return {
    keepRuns: clampInt(raw.keepRuns, 1, 500, 40),
    autoOpenSidebar: raw.autoOpenSidebar !== false,
    defaults: normalizeDefaults(raw.defaults),
    maxConcurrentRuns: clampInt(raw.maxConcurrentRuns, 1, 4, 1),
  };
}

function normalizeDefaults(raw = {}) {
  const merged = { ...DEFAULT_OPTIONS, ...raw };
  if (!Array.isArray(merged.suites) || !merged.suites.length) merged.suites = [...KNOWN_SUITES];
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
  const store = new RunStore(process.env, { keepRuns: current.keepRuns });
  const runner = createRunner(ctx, store);
  logger.info?.(`[${name}] 评测数据目录 ${benchPaths(process.env).root}`);

  // 页面里的“默认参数”写回本插件行的 config，用户的 patch 层能长期保留。
  async function readSettings() {
    const editor = hostService(ctx, 'configEditor');
    const entry = findEntry(editor, PACKAGE_NAME, PLUGIN_ID);
    const raw = entry?.options?.config ?? {};
    current = resolveConfig(raw);
    return { defaults: current.defaults, keepRuns: current.keepRuns, autoOpenSidebar: current.autoOpenSidebar, paths: benchPaths(process.env) };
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
    // 与真实执行同一套公式：探针数（进度条分母）与请求数（按钮旁估算）分开计量，客户端不再自算。
    planned(body = {}) {
      const options = resolveOptions({ ...current.defaults, ...(body.options ?? {}) });
      const targets = Math.max(1, Math.min(50, Math.round(Number(body.targets) || 1)));
      const probes = plannedProbes(options);
      const requests = plannedRequests(options);
      return { probes, requests, targets, totalProbes: probes * targets, totalRequests: requests * targets, options };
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
