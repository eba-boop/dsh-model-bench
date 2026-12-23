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
