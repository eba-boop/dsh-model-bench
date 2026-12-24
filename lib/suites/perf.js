/**
 * 性能套件：英文 S/M/L 与中文 ZH 预填充（TTFT）、decode（吞吐 + ITL）、burst（并发波次）。
 * plan() 描述本套件会发哪些探针（每项 calls=真实请求数）；run() 只按计划执行。
 */
import { backgroundDoc, fillerZh, PREFILL_HEAD, PREFILL_READY_QUESTION } from '../util.js';
import { userText, summarizeProbe, aggregatePerf } from '../engine.js';
import { scaleEstimate, textRequestEstimate } from '../estimate.js';
import { perfOutputTokens } from '../budget.js';
import { applyAssessment, classifyMany } from '../failure.js';

export const suite = 'perf';

export const PREFILL_ZH_SEED = 5;
export const PREFILL_ZH_CHARS = 3000;

/**
 * 预填充档位：英文 S/M/L 共享 seed 11 的 canonical 语料（严格前缀），L=24000 与长上下文暗号文档逐字符相同；
 * ZH 用 3000 个中文字符的中文语料（约 3K–6K tokens，中文密度约为英文的 1.5–2 倍/字符），测中文真实场景的 prefill。
 */
export const PREFILL_SIZES = [
  { label: 'S', chars: 1000, lang: 'en' },
  { label: 'M', chars: 6000, lang: 'en' },
  { label: 'L', chars: 24000, lang: 'en' },
  { label: 'ZH', chars: PREFILL_ZH_CHARS, lang: 'zh' },
];

const DECODE_PROMPT = '把 1 到 300 的整数按顺序输出，用单个空格分隔，不要任何解释、不要换行。';
const BURST_PROMPT = '把 1 到 160 的整数按顺序输出，用单个空格分隔，不要解释。';

export function plan(options, meta = null) {
  const items = [];
  const repeats = Math.max(1, options.repeats);
  const warmup = Math.max(0, Math.min(5, Number(options.warmup) || 0));
  for (const size of PREFILL_SIZES) {
    const body = size.lang === 'zh' ? fillerZh(size.chars, PREFILL_ZH_SEED) : backgroundDoc(size.chars);
    const estimate = textRequestEstimate(PREFILL_HEAD + body + PREFILL_READY_QUESTION, perfOutputTokens(options, meta, 'prefill'));
    for (let i = 1; i <= warmup; i++) {
      items.push({ kind: 'prefill', label: `prefill-${size.label}#w${i}`, calls: 1, probe: { metric: 'prefill', size: size.label, warmup: true }, params: { chars: size.chars, lang: size.lang }, estimate });
    }
    for (let i = 1; i <= repeats; i++) {
      items.push({ kind: 'prefill', label: `prefill-${size.label}#${i}`, calls: 1, probe: { metric: 'prefill', size: size.label }, params: { chars: size.chars, lang: size.lang }, estimate });
    }
  }
  const decodeEstimate = textRequestEstimate(DECODE_PROMPT, perfOutputTokens(options, meta, 'decode'));
  for (let i = 1; i <= warmup; i++) {
    items.push({ kind: 'decode', label: `decode#w${i}`, calls: 1, probe: { metric: 'decode', warmup: true }, params: {}, estimate: decodeEstimate });
  }
  for (let i = 1; i <= repeats; i++) {
    items.push({ kind: 'decode', label: `decode#${i}`, calls: 1, probe: { metric: 'decode' }, params: {}, estimate: decodeEstimate });
  }
  // 突发波次要么整波发出，要么整波跳过：预算不足 burst 路就不发半波；实际请求数 = burst。
  if (options.burst > 1) {
    const burstEstimate = scaleEstimate(textRequestEstimate(BURST_PROMPT, perfOutputTokens(options, meta, 'burst')), options.burst);
    items.push({ kind: 'burst', label: `burst x${options.burst}`, calls: options.burst, probe: { metric: 'burst' }, params: {}, estimate: burstEstimate });
  }
  return items;
}

export async function run(rt, items) {
  const { options, meta, signal, gate, emit, ask, call } = rt;
  for (const item of items) {
    if (item.kind === 'prefill') {
      const { chars, lang } = item.params;
      const body = lang === 'zh' ? fillerZh(chars, PREFILL_ZH_SEED) : backgroundDoc(chars);
      const probe = await ask(item, { messages: userText(PREFILL_HEAD + body + PREFILL_READY_QUESTION), maxTokens: perfOutputTokens(options, meta, 'prefill'), temperature: 0 }, { inputChars: body.length });
      if (!probe) return false;
    } else if (item.kind === 'decode') {
      const probe = await ask(item, { messages: userText(DECODE_PROMPT), maxTokens: perfOutputTokens(options, meta, 'decode'), temperature: 0 });
      if (!probe) return false;
      const numbers = (String(probe.text ?? '').match(/\d+/g) ?? []).map(Number);
      probe.reachedTarget = numbers.includes(300);
      probe.truncated = probe.finish === 'max-tokens';
    } else if (item.kind === 'burst') {
      // 预算不足以整波发出时跳过本波、不超发；但预算可能还够后面的单请求探针（capability/stability），
      // 所以这里只在调用方已取消时终止整轮，否则继续走后面的套件（与重构前行为一致）。
      if (!gate(item.calls)) return signal?.aborted ? false : true;
      const request = { messages: userText(BURST_PROMPT), maxTokens: perfOutputTokens(options, meta, 'burst'), temperature: 0 };
      const wave = Array.from({ length: item.calls }, () => (async () => summarizeProbe(
        await call(request), options))());
      const settled = await Promise.all(wave);
      const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
      for (const one of settled) {
        totals.inputTokens += one.inputTokens ?? 0;
        totals.outputTokens += one.outputTokens ?? 0;
        totals.cacheReadTokens += one.cacheReadTokens ?? 0;
        totals.cacheWriteTokens += one.cacheWriteTokens ?? 0;
      }
      // 请求数、token、预算统一由 emit 记一次：calls = 实际并发路数。
      // 并发路数 = 计划路数；瞬时错误重试产生的额外请求也计入预算（attempts 之和）。
      const actualCalls = settled.reduce((acc, s) => acc + Math.max(1, s.attempts ?? 1), 0);
      const aggregate = { suite: 'perf', metric: 'burst', label: item.label, ...aggregatePerf(settled), ...totals, burstDetail: settled.map((s) => ({ tps: s.tps, ms: s.ms, ok: s.ok })) };
      // 聚合探针按子调用分类：任一路传输失败 → 整个 burst 标 infra（不是模型慢/错）；全成功才是 none。
      const failed = settled.find((s) => s.failureClass && s.failureClass !== 'none' && s.failureClass !== 'skipped');
      applyAssessment(aggregate, classifyMany(settled));
      if (failed) { aggregate.code = failed.code ?? null; aggregate.finish = failed.finish ?? 'error'; aggregate.status = failed.status ?? null; }
      emit(aggregate, actualCalls);
    }
  }
  return true;
}
