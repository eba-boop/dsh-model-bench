/**
 * 宿主适配层（P2）：把对 DSH 服务的接触点集中在这里，缺失的能力返回 null 而不是让插件崩溃。
 * 每个 getter 都同时尝试 ctx[key] 与 ctx.get(key)，并做最小签名检查；doctor() 把探测结果整理成可读 JSON。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * 读取正在运行的 DSH 版本（P0-5）：旧实现只看 DSH_VERSION 环境变量，而 Desktop/CLI 启动不设置它，
 * 导致 run.hostVersion 恒为 unknown。DSH_INSTALL_DIR 指向运行中的 @deepseek-ai/dsh 包目录（app.asar 内也可读），
 * 读取其 package.json；环境变量优先，失败回退 unknown（不抛错、不影响评测）。
 */
export function installedHostVersion(env = process.env, runtime = { resourcesPath: process.resourcesPath, execPath: process.execPath }) {
  for (const key of ['DSH_VERSION', 'DSH_HOST_VERSION']) {
    const value = env?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  const readManifest = (dir) => {
    try {
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      if ((manifest?.name === '@deepseek-ai/dsh' || manifest?.name === '@deepseek-ai/dsh-app-boot')
        && typeof manifest.version === 'string' && manifest.version.trim()) return manifest.version.trim();
    } catch { /* 包清单不可读/不是 DSH 安装目录：继续回退 */ }
    return null;
  };
  // 1) 终端/子进程环境显式给出的安装目录（含旧版/源码启动可能设置的 DSH_INSTALL_DIR）。
  if (typeof env?.DSH_INSTALL_DIR === 'string' && env.DSH_INSTALL_DIR.trim()) {
    const version = readManifest(env.DSH_INSTALL_DIR.trim());
    if (version) return version;
  }
  // 2) Electron 宿主进程的 resources 路径（Desktop 常见：DSH_INSTALL_DIR 未必在进程 env 里）。
  //    同时尝试 dsh 与 dsh-app-boot（后者的 getDshRuntimeVersion 是 DSH 官方同源口径）。
  const candidates = [];
  const resourcesPath = runtime?.resourcesPath;
  if (typeof resourcesPath === 'string' && resourcesPath.trim()) {
    candidates.push(join(resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'));
    candidates.push(join(resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-app-boot'));
  }
  if (typeof runtime?.execPath === 'string' && runtime.execPath.trim()) {
    const executableResources = join(dirname(runtime.execPath), 'resources');
    candidates.push(join(executableResources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'));
    candidates.push(join(executableResources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-app-boot'));
  }
  for (const dir of [...new Set(candidates)]) {
    const version = readManifest(dir);
    if (version) return version;
  }
  return 'unknown';
}

function service(ctx, key) {
  try { return ctx?.[key] ?? ctx?.get?.(key) ?? null; } catch { return null; }
}

export function getLlm(ctx) {
  const llm = service(ctx, 'llm');
  if (!llm || typeof llm.stream !== 'function' || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return null;
  return llm;
}

export function getWebServer(ctx) {
  const server = service(ctx, 'webServer');
  return typeof server?.register === 'function' ? server : null;
}

export function getConfigEditor(ctx) {
  const editor = service(ctx, 'configEditor');
  return editor && typeof editor.edit === 'function' ? editor : null;
}

export function getAttachments(ctx) {
  const attachments = service(ctx, 'attachments');
  return typeof attachments?.saveImage === 'function' ? attachments : null;
}

export function getTools(ctx) {
  const tools = service(ctx, 'tools');
  return typeof tools?.register === 'function' ? tools : null;
}

/** 宿主会话模板/系统提示接口（如不存在返回 null，调用方应降级为当前探针 prompt）。 */
export function getChatTemplate(ctx) {
  for (const key of ['chatTemplate', 'systemPromptTemplate', 'conversationTemplate']) {
    const value = service(ctx, key);
    if (typeof value === 'string' && value.trim()) return value;
    if (value && typeof value.getTemplate === 'function') {
      try { const tpl = value.getTemplate(); if (typeof tpl === 'string' && tpl.trim()) return tpl; } catch { /* 宿主接口不可用 */ }
    }
  }
  return null;
}

/**
 * 异步解析真实宿主会话模板：优先字符串服务，其次 DSH `systemPrompt.assemble()`（sections + contexts 拼接）。
 * 拿不到或组装失败返回 null，调用方降级为当前探针 prompt。
 */
export async function resolveChatTemplate(ctx) {
  const direct = getChatTemplate(ctx);
  if (direct) return direct;
  const sp = service(ctx, 'systemPrompt');
  if (!sp || typeof sp.assemble !== 'function') return null;
  try {
    const assembly = await sp.assemble({});
    const sections = Array.isArray(assembly?.sections) ? assembly.sections : [];
    const contexts = Array.isArray(assembly?.contexts) ? assembly.contexts : [];
    const text = [...sections, ...contexts].map((item) => (typeof item?.text === 'string' ? item.text : '')).filter(Boolean).join('\n\n');
    return text.trim() ? text : null;
  } catch { return null; }
}

/**
 * 启动自检：只探测宿主服务是否存在，不发模型请求、不联网。
 * @param {object} ctx
 * @param {{ version?: string|null, hostVersion?: string|null }} [meta]
 */
export function probeHost(ctx, { version = null, hostVersion = null } = {}) {
  const llm = getLlm(ctx);
  const systemPrompt = service(ctx, 'systemPrompt');
  const capabilities = {
    llm: {
      available: Boolean(llm),
      stream: typeof llm?.stream === 'function',
      listProviders: typeof llm?.listProviders === 'function',
      listModels: typeof llm?.listModels === 'function',
      resolveModelInfo: typeof llm?.resolveModelInfo === 'function',
    },
    webServer: { available: Boolean(getWebServer(ctx)) },
    configEditor: { available: Boolean(getConfigEditor(ctx)) },
    attachments: { available: Boolean(getAttachments(ctx)) },
    tools: { available: Boolean(getTools(ctx)) },
    systemPrompt: { available: Boolean(systemPrompt), assemble: typeof systemPrompt?.assemble === 'function' },
    chatTemplate: { available: Boolean(getChatTemplate(ctx)) || typeof systemPrompt?.assemble === 'function' },
  };
  return {
    ok: capabilities.llm.available,
    pluginVersion: version,
    hostVersion: hostVersion ?? installedHostVersion(),
    createdBy: process.env.DSH_USER || process.env.USERNAME || process.env.USER || null,
    capabilities,
    chatTemplate: getChatTemplate(ctx),
    checkedAt: new Date().toISOString(),
  };
}
