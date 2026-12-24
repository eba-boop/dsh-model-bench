/** 输出预算：按模型是否声明思考档分级（思考 token 计入 maxTokens，只有这类模型需要放大预算）。 */

export function declaresReasoning(meta) {
  return Array.isArray(meta?.efforts) && meta.efforts.length > 0;
}

/**
 * 能力用例的输出预算：
 * - 未声明任何思考档的模型不会在推理上消耗 maxTokens，用例自身的 maxTokens 就够；
 * - 声明了思考档的模型会把推理 token 计入同一预算，预算太小会导致正文为空被误判为答错，放大到 capabilityMaxTokens（默认 2048）。
 */
export function caseMaxTokens(item, options, meta) {
  // hard 题（如 LRU 类实现）用例自身给了更大预算（item.maxTokens 800）；即便未声明思考档，也至少保留用例按难度给的预算。
  const base = item.maxTokens ?? 500;
  return declaresReasoning(meta) ? Math.max(base, options.capabilityMaxTokens ?? 2048) : base;
}

/** 稳定性 JSON 重复探针的预算：期望输出很短；只有声明思考档的模型需要给足推理预算。 */
export function jsonMaxTokens(options, meta) {
  return declaresReasoning(meta) ? Math.max(256, options.capabilityMaxTokens ?? 2048) : 256;
}

/**
 * P0-3 安全套件预算：旧实现硬编码 200–320，高思考档下推理会吃光预算导致正文为空、被误判成“空回答 0 分”。
 * 声明思考档的模型按 securityMaxTokens（默认跟随 capabilityMaxTokens，2048）给足；未声明思考档的模型沿用用例自身预算。
 */
export function securityOutputTokens(item, options = {}, meta = null) {
  const base = item?.maxTokens ?? 320;
  const explicit = Number(options.securityMaxTokens);
  const cap = Number(options.capabilityMaxTokens);
  if (!declaresReasoning(meta)) {
    // 非思考模型：沿用用例自身预算；只有显式覆盖（与 capabilityMaxTokens 不同的 securityMaxTokens）才放大。
    return Number.isFinite(explicit) && explicit > 0 && explicit !== cap ? Math.max(base, explicit) : base;
  }
  return Math.max(base, explicit || cap || 2048);
}

/**
 * P0-3 Agent 套件预算：旧实现每轮硬编码 256；高思考档下最终轮只有推理、没有正文/工具调用。
 * 声明思考档的模型按 agentMaxTokens（默认跟随 capabilityMaxTokens）给足；未声明思考档保持原 256。
 */
export function agentOutputTokens(item, options = {}, meta = null) {
  const base = item?.maxTokens ?? 256;
  const explicit = Number(options.agentMaxTokens);
  const cap = Number(options.capabilityMaxTokens);
  if (!declaresReasoning(meta)) {
    return Number.isFinite(explicit) && explicit > 0 && explicit !== cap ? Math.max(base, explicit) : base;
  }
  return Math.max(base, explicit || cap || 2048);
}

/** 稳定性 stop 探针：声明思考档时也需要推理+回答预算（旧 64 会只剩推理、空正文）。 */
export function stopOutputTokens(options = {}, meta = null) {
  if (!declaresReasoning(meta)) return 64;
  return Math.max(64, Number(options.capabilityMaxTokens) || 2048);
}

/**
 * load 套件只测并发下的延迟/吞吐，旧 maxTokens=8 对高思考档会直接空正文；
 * 声明思考档时给状态短答留足推理预算（高/极高/最高档 1536，其余 1024）；未声明思考档保持 8。
 */
export function loadOutputTokens(options = {}, meta = null) {
  if (!declaresReasoning(meta)) return 8;
  return ['high', 'xhigh', 'max'].includes(options.effort) ? 1536 : 1024;
}

/**
 * 速度探针的输出预算：声明思考档（尤其 high/xhigh/max）时推理 token 会占用同一 maxTokens，
 * 沿用 16/384 会把正文截断导致 decodeTps 为空。按 effort 分级放大，确保 prefill/decode 能正常收尾。
 */
export function perfOutputTokens(options, meta, kind = 'decode') {
  const base = Math.max(64, Number(options?.perfMaxTokens) || 384);
  if (!declaresReasoning(meta)) return base;
  const effort = options?.effort ?? 'default';
  const scale = ['high', 'xhigh', 'max'].includes(effort) ? 4 : ['low', 'minimal'].includes(effort) ? 2 : 3;
  const floor = kind === 'prefill' ? 512 : kind === 'burst' ? 1024 : 1024;
  return Math.min(8192, Math.max(base * scale, floor));
}
