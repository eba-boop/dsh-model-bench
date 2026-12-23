/** 无依赖的小工具：确定性文本、统计、JSON 抽取、PNG 编码。 */

export function prng(seed = 1) {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

export const MAX_SEED = 0xffffffff;

/**
 * 种子归一：能力题库与代码题库共用同一规则。
 * 超出 32 位范围时钳制到 [1, 0xffffffff]，不能用 >>> 0 回绕——否则 2**32+1 会悄悄变成 1，
 * 直接调用题库 API 时与显式传入 1 无法区分。缺省/非法值返回 undefined，由调用方决定默认值。
 */
export function normalizeSeed(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return undefined;
  return Math.min(MAX_SEED, Math.floor(n));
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

/** 中文版确定性背景材料（仿 filler）：同样 seed 下字符数确定、可复现，用于测中文 token 密度下的 prefill。 */
const WORDS_ZH = ('系统 内核 路由 缓存 通道 会话 窗口 数据 节点 采样 镜像 延迟 配额 分片 索引 队列 协议 校验 任务 模型 '
  + '输入 输出 推理 上下文 并发 吞吐 探针 评测 稳定 请求 响应 日志 追踪 摘要 流水线 调度 回退 重试 超时 限流 '
  + '熔断 负载 基线 指标 路径 前缀 命中 冷启动 热更新 批次 样本 方差 中位 尾部 协议栈 内存池 连接池').split(' ');
export function fillerZh(chars, seed = 5, header = '') {
  const random = prng(seed);
  const parts = [header];
  let length = header.length;
  let paragraph = 0;
  while (length < chars) {
    const sentences = [];
    for (let i = 0; i < 4; i++) {
      const words = [];
      const count = 10 + Math.floor(random() * 9);
      for (let w = 0; w < count; w++) words.push(WORDS_ZH[Math.floor(random() * WORDS_ZH.length)]);
      sentences.push(`第${paragraph}段摘录：${words.join('、')}。`);
    }
    const block = sentences.join('');
    parts.push(block);
    length += block.length + 1;
    paragraph += 1;
  }
  return parts.join('\n');
}

/**
 * prefill 与 needle 共享的 canonical 语料（seed 11，基于 filler 同款 PRNG 与 WORDS）。
 * 暗号不改变随机流，只是在既有段落末尾的句子里追加一个括号说明；
 * 因此 backgroundDoc(S) ⊂ backgroundDoc(M) ⊂ backgroundDoc(L) 严格前缀成立，
 * 且 backgroundDoc(24000) 与 needleContext(24000).text 逐字符相同 —— needle 请求（同 head + 同文档）
 * 能命中 prefill-L 写下的上游前缀缓存。中文 C 档用 fillerZh，不共享英文前缀。
 */
export const PREFILL_SEED = 11;
export const PREFILL_DOC_CHARS = 24000;
export const NEEDLE_CODES = ['紫色雨伞-4127', '北极星号-8391', '铜制罗盘-6052'];
export const NEEDLE_DEPTHS = [0.1, 0.45, 0.85];
export const PREFILL_HEAD = '下面是背景材料，请阅读后回答文末的问题。\n\n';
export const PREFILL_READY_QUESTION = '\n\n问题：只回答「就绪」。';

function buildDoc(chars, seed, marks) {
  const random = prng(seed);
  const parts = [];
  let base = 0;
  let paragraph = 0;
  const pending = marks.slice().sort((a, b) => a.at - b.at);
  const placed = new Set();
  while (base < chars) {
    const sentences = [];
    for (let i = 0; i < 4; i++) {
      const words = [];
      const count = 8 + Math.floor(random() * 10);
      for (let w = 0; w < count; w++) words.push(WORDS[Math.floor(random() * WORDS.length)]);
      sentences.push(`P${paragraph} ${words.join(' ')}.`);
    }
    let block = sentences.join(' ');
    const start = base;
    base += block.length + 1;
    for (const mark of pending) {
      if (!placed.has(mark) && mark.at >= start && mark.at < base) {
        block = block.replace(/\.$/, `（暗号：${mark.code}）。`);
        placed.add(mark);
      }
    }
    parts.push(block);
    paragraph += 1;
  }
  return parts.join('\n');
}

/** 英文 prefill 背景：与 needle 同源的 canonical 语料；固定绝对位置 2400/10800/20400（24000 的 10/45/85%），仅含 ≤ chars 的暗号。 */
export function backgroundDoc(chars, seed = PREFILL_SEED) {
  const marks = [];
  if (seed === PREFILL_SEED) {
    NEEDLE_DEPTHS.forEach((depth, i) => {
      const at = Math.round(depth * PREFILL_DOC_CHARS);
      if (at < chars) marks.push({ at, code: NEEDLE_CODES[i] });
    });
  }
  return buildDoc(chars, seed, marks);
}

/** 长上下文探针：从 filler(seed=11) 语料生成，在 10% / 45% / 85% 深度各埋一条暗号（插进既有句子的末尾），返回正文、答案与深度标记。 */
export function needleContext(chars = PREFILL_DOC_CHARS, seed = PREFILL_SEED) {
  // 暗号位置固定在 canonical 24000 文档的 10% / 45% / 85% 处（绝对字符位置），只取落在 chars 内的那些：
  // 这样任意 chars ≤ 24000 的 needle 文档都是 canonical 语料的前缀，doc.text 也恒等于 backgroundDoc(chars)。
  const positions = NEEDLE_DEPTHS.map((depth) => Math.round(depth * PREFILL_DOC_CHARS));
  const marks = positions.map((at, i) => ({ at, code: NEEDLE_CODES[i], depth: NEEDLE_DEPTHS[i] })).filter((mark) => mark.at < chars);
  return {
    text: buildDoc(chars, seed, marks),
    answers: marks.map((mark) => mark.code),
    // marks 带 depth，供长上下文深度曲线（哪一档深度的暗号被召回）使用；answers 保持原样兼容旧调用方。
    marks,
  };
}

/** NaN 经 JSON 序列化会变成 null，这里显式表达同一件事。全仓库唯一实现。 */
export function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

/** 极简 token 估算（仅用于运行前的成本预期）：ASCII 约 4 字符/token，非 ASCII（主要是中文）约 1.5 token/字符。 */
export function estimateTextTokens(value) {
  const s = String(value ?? '');
  let ascii = 0, other = 0;
  for (const ch of s) {
    if (ch.codePointAt(0) <= 0x7f) ascii += 1;
    else other += 1;
  }
  return Math.ceil(ascii / 4 + other * 1.5);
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
/** @param {number} ms @param {any} [signal] @returns {Promise<void>} */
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
  const fenceRe = /```([a-zA-Z0-9_-]*)\s*\n([\s\S]*?)```/g;
  const jsBlocks = [];
  const allBlocks = [];
  let match;
  while ((match = fenceRe.exec(raw)) !== null) {
    const lang = String(match[1] || '').toLowerCase();
    const code = match[2].trim();
    if (!code) continue;
    allBlocks.push(code);
    if (['js', 'javascript', 'ts', 'typescript', 'mjs', 'cjs'].includes(lang)) jsBlocks.push(code);
  }
  // P2：优先取最后一个 js/ts 完整围栏；没有语言标注时拼接全部围栏，避免只抓第一块/被解释文字干扰。
  if (jsBlocks.length) return jsBlocks[jsBlocks.length - 1];
  if (allBlocks.length) return allBlocks.join('\n');
  if (/\bfunction\b|\b=>\b|\bclass\b|\bconst\b/.test(raw)) return raw.trim();
  return '';
}
