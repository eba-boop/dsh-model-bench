/**
 * 运行前的 token 估算：只用于 UI 成本提示与测试，不参与判分、计费或实际请求。
 * 没有引入 tokenizer，按字符粗估：ASCII 约 4 字符/token，非 ASCII（主要是中文）约 1.5 token/字符。
 * 结果不包含上游系统提示、缓存折扣、图片 token 与真实推理开销；输出按 maxTokens 上限统计。
 */
import { estimateTextTokens } from './util.js';

/** 单条文本请求的估算；tools 定义计入输入，输出只计上限。 */
export function textRequestEstimate(prompt, maxTokens, tools = null) {
  const toolTokens = Array.isArray(tools) && tools.length ? estimateTextTokens(JSON.stringify(tools)) : 0;
  return {
    inputTokens: estimateTextTokens(prompt) + toolTokens + 4,
    outputCapTokens: Math.max(0, Math.round(Number(maxTokens) || 0)),
  };
}

/** 把一个单项估算放大 factor 倍（重复次数 / 并发路数 / 多轮调用），可选追加额外输入。 */
export function scaleEstimate(estimate, factor = 1, extraInputTokens = 0) {
  const n = Math.max(0, Number(factor) || 0);
  return {
    inputTokens: Math.ceil((estimate?.inputTokens ?? 0) * n + (extraInputTokens || 0)),
    outputCapTokens: Math.ceil((estimate?.outputCapTokens ?? 0) * n),
  };
}

/** 汇总计划项的估算：输入为估算值，输出为上限值。 */
export function sumEstimates(items) {
  let inputTokens = 0, outputCapTokens = 0;
  for (const item of items ?? []) {
    inputTokens += item?.estimate?.inputTokens ?? 0;
    outputCapTokens += item?.estimate?.outputCapTokens ?? 0;
  }
  return { inputTokens, outputCapTokens, totalTokens: inputTokens + outputCapTokens };
}
