/**
 * 宿主适配层（P2）：把对 DSH 服务的接触点集中在这里，缺失的能力返回 null 而不是让插件崩溃。
 * 每个 getter 都同时尝试 ctx[key] 与 ctx.get(key)，并做最小签名检查；doctor() 把探测结果整理成可读 JSON。
 */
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
    hostVersion: hostVersion ?? process.env.DSH_VERSION ?? process.env.DSH_HOST_VERSION ?? 'unknown',
    createdBy: process.env.DSH_USER || process.env.USERNAME || process.env.USER || null,
    capabilities,
    chatTemplate: getChatTemplate(ctx),
    checkedAt: new Date().toISOString(),
  };
}
