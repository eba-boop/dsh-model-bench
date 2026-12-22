/**
 * 统一脱敏层：落盘、CSV/JSON/HTML 导出与探针摘要共用同一套规则。
 * 只处理字符串内容，不改变数值、分数、探针结构或任何评测事实。
 */

const REPLACEMENTS = [
  // Authorization: Bearer ...
  [/(Authorization\s*:\s*Bearer\s+)[^\s,;]+/gi, '$1[REDACTED]'],
  // 单独的 Bearer token
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]'],
  // OpenAI 风格 sk- key
  [/sk-[A-Za-z0-9_-]{6,}/g, '[REDACTED_KEY]'],
  // 邮箱
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]'],
  // 中国大陆手机号（可带 +86 与空格/短横线分隔）
  [/(?<!\d)(?:\+?86[\s-]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g, '[REDACTED_PHONE]'],
  // 余额 / balance / quota 等后续金额上下文
  [/((?:余额|balance|quota|额度|剩余额度|可用额度|credits?)[^\n\d]{0,20}?)(-?(?:[$¥￥])?\s?\d[\d,.]*(?:\s*(?:元|美元|USD|CNY|RMB|￥|¥|\$))?)/gi, '$1[REDACTED_AMOUNT]'],
];

/** 对单个字符串做脱敏；非字符串原样返回。 */
export function redactSecrets(input) {
  if (typeof input !== 'string') return input;
  let text = input;
  for (const [pattern, replacement] of REPLACEMENTS) text = text.replace(pattern, replacement);
  return text;
}

/** 递归脱敏任意 JSON 值，返回新对象，不修改原 run。 */
export function redactValue(value) {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = redactValue(item);
    return out;
  }
  return value;
}

/**
 * 落盘/导出前的 run 安全副本：
 * - standard：全文递归脱敏；
 * - summary-only：额外清空探针原文与工具参数（不落模型原始输出），保留判定摘要/分数/统计。
 */
export function redactRun(run) {
  if (!run || typeof run !== 'object') return run;
  const copy = redactValue(run);
  if (run.options?.privacyMode === 'summary-only') {
    for (const target of Array.isArray(copy.targets) ? copy.targets : []) {
      for (const probe of Array.isArray(target?.probes) ? target.probes : []) {
        if (!probe || typeof probe !== 'object') continue;
        probe.text = '';
        probe.charsTruncated = 0;
        if (Array.isArray(probe.toolCalls)) {
          probe.toolCalls = probe.toolCalls.map((call) => ({
            id: call?.id ?? null,
            name: call?.name ?? null,
            valid: call?.valid === true,
            args: '[summary-only]',
          }));
        }
      }
    }
  }
  return copy;
}
