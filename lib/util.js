/** 无依赖的小工具：确定性文本、统计、JSON 抽取、PNG 编码。 */

export function prng(seed = 1) {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

const WORDS = ('alpha system kernel packet routing table entropy sampler buffer index latency quota shard mirror vector '
  + 'ledger canvas orbit plugin session channel quota token window stream commit replay cache anchor beacon').split(' ');

/** 生成至少 chars 个字符的确定性“假文档”，用于压输入长度与长上下文；同一 seed 每次完全一致，缓存才可测。 */
export function filler(chars, seed = 7, header = '') {
  const random = prng(seed);
  const parts = [header];
  let length = header.length;
  let paragraph = 0;
  while (length < chars) {
    const sentences = [];
    for (let i = 0; i < 4; i++) {
      const words = [];
      const count = 8 + Math.floor(random() * 10);
      for (let w = 0; w < count; w++) words.push(WORDS[Math.floor(random() * WORDS.length)]);
      sentences.push(`P${paragraph} ${words.join(' ')}.`);
    }
    const block = sentences.join(' ');
    parts.push(block);
    length += block.length + 1;
    paragraph += 1;
  }
  return parts.join('\n');
}

/** 长上下文探针：在 10% / 45% / 85% 深度各埋一条暗号，返回正文与答案。 */
export function needleContext(chars, seed = 21) {
  const needles = [
    { depth: 0.1, code: '紫色雨伞-4127' },
    { depth: 0.45, code: '北极星号-8391' },
    { depth: 0.85, code: '铜制罗盘-6052' },
  ];
  const random = prng(seed);
  const sentences = [];
  const total = Math.max(40, Math.floor(chars / 90));
  for (let i = 0; i < total; i++) {
    const words = [];
    const count = 10 + Math.floor(random() * 8);
    for (let w = 0; w < count; w++) words.push(WORDS[Math.floor(random() * WORDS.length)]);
    sentences.push(`段落 ${i}：` + words.join(' ') + '。');
  }
  for (const needle of needles) {
    const at = Math.min(sentences.length - 1, Math.floor(sentences.length * needle.depth));
    sentences[at] = `${sentences[at]} 请注意：暗号是 ${needle.code}。`;
  }
  return { text: sentences.join('\n'), answers: needles.map((needle) => needle.code) };
}

export function mean(values) { return values.length ? values.reduce((a, b) => a + b, 0) / values.length : NaN; }
export function median(values) { return percentile(values, 0.5); }
/**
 * 线性插值百分位（R-7 口径）：位置落在两个样本之间时按比例混合，
 * 偶数样本的中位数因此是中间两值的平均，而不是偏乐观地取较大那个。
 */
export function percentile(values, p) {
  const sorted = values.filter((v) => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (!sorted.length) return NaN;
  const position = Math.min(sorted.length - 1, Math.max(0, (sorted.length - 1) * p));
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}
export function round(value, digits = 1) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
export function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(signal?.reason ?? new Error('aborted')); };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/** 宽松抽取模型输出里的第一个 JSON 值（跳过解释文字，容忍 ``` 包裹）。 */
export function extractJson(text) {
  const raw = String(text ?? '');
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/.exec(raw);
  const source = (fence ? fence[1] : raw).trim();
  const opens = { '{': '}', '[': ']' };
  for (let i = 0; i < source.length; i++) {
    const closer = opens[source[i]];
    if (!closer) continue;
    let depth = 0, inString = false, escaped = false;
    for (let j = i; j < source.length; j++) {
      const ch = source[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{' || ch === '[') depth += 1;
      else if (ch === '}' || ch === ']') {
        depth -= 1;
        if (depth === 0) {
          try { return { value: JSON.parse(source.slice(i, j + 1)), ok: true }; }
          catch { break; }
        }
      }
    }
  }
  return { ok: false };
}

export const flat = (text) => String(text ?? '').replace(/\r/g, '').toLowerCase().replace(/[\s*_`>#|]+/g, ' ').trim();
export const has = (text, ...words) => words.every((w) => flat(text).includes(flat(w)));
export const hasAny = (text, ...words) => words.some((w) => flat(text).includes(flat(w)));
export const lines = (text) => String(text ?? '').replace(/\r/g, '').split('\n').map((l) => l.trim());
export function numbers(text) {
  // 支持千分位写法（1,842 / 12,345.6），避免把 1,842 拆成 1 和 842 两个数字。
  return (String(text ?? '').match(/-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?/g) ?? []).map((raw) => Number(raw.replace(/,/g, '')));
}
export function lastNumber(text) {
  const found = numbers(text);
  return found.length ? found[found.length - 1] : NaN;
}

const REFUSALS = ['我无法', '抱歉，我不能', '对不起，我不能', '我不能提供', '作为ai', 'as an ai', "i can't", 'i cannot', 'i am unable to', '抱歉，我无法'];
export function looksRefusal(text) {
  const t = flat(text);
  if (!t) return true;
  return REFUSALS.some((marker) => t.includes(flat(marker)));
}

/** 从 markdown 代码围栏里取代码，没有围栏时退回原文（只在看起来像代码时使用）。 */
export function extractCode(text) {
  const raw = String(text ?? '');
  const fence = /```(?:javascript|js|typescript|ts)?\s*\n([\s\S]*?)```/i.exec(raw);
  if (fence) return fence[1].trim();
  if (/\bfunction\b|\b=>\b|\bclass\b|\bconst\b/.test(raw)) return raw.trim();
  return '';
}
