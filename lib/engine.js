/**
 * 单次调用的执行原语：真实流式调用、逐分片计时（TTFT 与 ITL）、错误归一化、探针摘要与并发聚合。
 * 套件执行器（lib/suites/*）只负责“发什么请求、怎么判分”，计时与失败归一化集中在这里。
 */
import { probePng } from './png.js';
import { percentile, round, median, finiteOrNull, sleep } from './util.js';
import { redactSecrets } from './redact.js';

export { finiteOrNull };

/** 瞬时错误（限流 / 5xx / 网络抖动）自动重试一次；超时与用户取消不重试。 */
export const TRANSIENT_CODES = new Set([
  'RATE_LIMIT', 'RATE_LIMITED', 'TOO_MANY_REQUESTS', 'SERVER', 'SERVER_ERROR', 'OVERLOADED',
  'SERVICE_UNAVAILABLE', 'BAD_GATEWAY', 'GATEWAY_TIMEOUT', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE',
  'EAI_AGAIN', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'SOCKET_HANG_UP', 'NETWORK', 'FETCH_FAILED',
]);
const TRANSIENT_MESSAGE = /socket hang up|fetch failed|ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|rate.?limit|too many requests|temporarily unavailable|service unavailable|bad gateway|gateway timeout|overloaded/i;

/** 这次失败是否值得再试一次：只看 429 / 5xx / 网络类错误；TIMEOUT、ABORTED、校验类错误不算。 */
export function isTransientFailure(result) {
  if (!result || result.ok) return false;
  if (result.timedOut || result.finish === 'aborted' || result.finish === 'timeout') return false;
  const code = String(result.code ?? '').toUpperCase();
  if (code === 'ABORTED' || code === 'TIMEOUT') return false;
  if (TRANSIENT_CODES.has(code)) return true;
  const status = Number(result.status);
  if (status === 429 || (status >= 500 && status <= 599)) return true;
  return TRANSIENT_MESSAGE.test(String(result.error ?? ''));
}

/** 基础设施错误（429/5xx/超时/断连/中止）：不算模型失败，不扣稳定性分；超过阈值整轮 invalid。 */
export function isInfraFailure(result) {
  if (!result || result.ok) return false;
  if (result.timedOut || result.finish === 'timeout' || result.finish === 'aborted') return true;
  const code = String(result.code ?? '').toUpperCase();
  if (code === 'TIMEOUT' || code === 'ABORTED') return true;
  if (TRANSIENT_CODES.has(code)) return true;
  const status = Number(result.status);
  if (status === 429 || (status >= 500 && status <= 599)) return true;
  return TRANSIENT_MESSAGE.test(String(result.error ?? ''));
}

function normalizeError(error) {
  const code = error?.code ?? error?.name ?? 'UNKNOWN';
  return { code: String(code), message: String(error?.message ?? error).slice(0, 400), status: error?.status };
}

/**
 * 一次真实调用 + 全量计时。任何失败都归一化到返回值，不向上抛。
 *
 * 计时口径：
 * - ttftMs：从发起请求到首个内容分片（text / reasoning / tool-call / block-start）到达。
 * - ITL（相邻分片间隔）：首个分片之后的每个分片与上一个分片的差值；不再把首个分片前的等待（≈TTFT）
 *   混进间隔样本——否则逐 token 延迟会被首字等待污染，maxGapMs 也总是等于 TTFT。
 *   输出 itlP50Ms / itlP95Ms（p95GapMs 保留为 ITL P95 的别名）与 maxGapMs（最大 ITL 间隔）。
 */
async function callOnceAttempt(llm, request, { timeoutMs, signal }) {
  const controller = new AbortController();
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  let firstContent = -1, firstText = -1, firstReason = -1, firstTool = -1;
  let modelSnapshot = null, systemFingerprint = null, region = null;
  const gaps = [];
  let lastDelta = -1, chunks = 0, usage, finish, thrown = null;
  let text = '', reason = '';
  const blocks = [];
  // abort 只是"请求取消"，之后流可能抛出 AbortError 也可能以 finish 收尾，单看异常类型分不清是谁触发的。
  // 用 stopCause 记住第一个触发者：计时器（timeout）还是调用方（caller）。
  let stopCause = null;
  let timer = null;
  const abortForTimeout = () => { if (stopCause) return; stopCause = 'timeout'; controller.abort(new Error('bench-timeout')); };
  if (timeoutMs > 0) timer = setTimeout(abortForTimeout, timeoutMs);
  const relay = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!stopCause) stopCause = 'caller';
    controller.abort(signal?.reason ?? new Error('bench-cancelled'));
  };
  // 已 aborted 的 signal 再 addEventListener('abort', ...) 不会回调：必须先检查并立即 relay，
  // 否则取消后进入下一轮（tool-loop 第二轮 / 方差模式第二次采样）仍会真实发出请求。
  if (signal) {
    if (signal.aborted) relay();
    else signal.addEventListener('abort', relay, { once: true });
  }
  try {
    // 入口即已取消时不必再发起流：直接按已中止收尾（下面会按 stopCause='caller' 归一为 aborted/ABORTED）。
    if (!controller.signal.aborted) {
      for await (const chunk of llm.stream({ ...request, signal: controller.signal })) {
        if (chunk.modelSnapshot) modelSnapshot = chunk.modelSnapshot;
        if (chunk.systemFingerprint) systemFingerprint = chunk.systemFingerprint;
        if (chunk.region) region = chunk.region;
        const now = Date.now();
        chunks += 1;
        // ITL 只统计“内容分片”（text / reasoning / tool-call delta）之间的间隔：
        // 首个 delta 前是 TTFT 等待，usage / finish 等控制块不是 token，都不进间隔样本。
        const isDelta = chunk.type === 'text-delta' || chunk.type === 'reasoning-delta' || chunk.type === 'tool-call-delta';
        if (isDelta) {
          if (lastDelta >= 0) gaps.push(now - lastDelta);
          lastDelta = now;
        }
        const isContent = chunk.type === 'text-delta' || chunk.type === 'reasoning-delta' || chunk.type === 'tool-call-delta' || chunk.type === 'block-start';
        if (firstContent < 0 && isContent) firstContent = now - t0;
        if (chunk.type === 'text-delta') { text += chunk.text; if (firstText < 0) firstText = now - t0; }
        else if (chunk.type === 'reasoning-delta') { reason += chunk.text; if (firstReason < 0) firstReason = now - t0; }
        else if (chunk.type === 'tool-call-delta') { if (firstTool < 0) firstTool = now - t0; }
        else if (chunk.type === 'block-end') blocks.push(chunk.block);
        else if (chunk.type === 'usage') usage = chunk.usage;
        else if (chunk.type === 'finish') finish = chunk.reason;
      }
    }
  } catch (error) {
    thrown = normalizeError(error);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener?.('abort', relay);
  }
  const ms = Date.now() - t0;
  const toolCalls = blocks.filter((block) => block?.type === 'tool-call').map((block) => {
    let args;
    try { args = JSON.parse(block.arguments); } catch { args = undefined; }
    return { id: block.id ?? null, name: block.name, raw: String(block.arguments ?? '').slice(0, 600), arguments: String(block.arguments ?? ''), args, valid: args !== undefined };
  });
  // 超时优先：只要计时器先触发，无论流抛错还是自行收尾，都归为 timeout。
  // 调用方主动取消时，有的适配器抛 AbortError、有的给 finish.aborted；只要还没收尾，一律归为 aborted。
  const timedOut = stopCause === 'timeout';
  const failureKind = timedOut ? 'timeout'
    : stopCause === 'caller' && !finish ? 'aborted'
    : (finish?.kind ?? (thrown ? 'error' : 'unclosed'));
  const reasonText = timedOut ? undefined : (thrown?.message ?? (failureKind === 'error' || failureKind === 'aborted' ? finish?.failure?.message : undefined));
  let code = timedOut ? 'TIMEOUT' : (thrown?.code ?? (failureKind === 'error' || failureKind === 'aborted' ? finish?.failure?.code : undefined));
  // 调用方主动取消时，有的适配器把 ABORTED 放在 finish.failure 里，有的直接从流里抛出；统一成 ABORTED。
  if (stopCause === 'caller' && !timedOut) code = 'ABORTED';
  const outputTokens = usage?.outputTokens ?? 0;
  // outputTokens 含推理 token（若上游回传），所以吞吐的分母从首个内容分片（文本或推理）算起，
  // 否则带默认思考档的模型会把推理时间排除在分母外，算出虚高的 tok/s。
  const decodeMs = firstContent >= 0 ? ms - firstContent : ms;
  const tps = outputTokens > 0 && decodeMs > 0 ? (outputTokens * 1000) / decodeMs : 0;
  const sortedGaps = gaps.slice().sort((a, b) => a - b);
  const itlP95 = percentile(gaps, 0.95);
  return {
    ok: failureKind === 'stop' || failureKind === 'tool-calls' || failureKind === 'max-tokens',
    startedAt,
    ms,
    ttftMs: firstContent < 0 ? null : firstContent,
    firstTextMs: firstText < 0 ? null : firstText,
    firstReasonMs: firstReason < 0 ? null : firstReason,
    firstToolMs: firstTool < 0 ? null : firstTool,
    chunks,
    maxGapMs: sortedGaps.length ? sortedGaps[sortedGaps.length - 1] : 0,
    itlP50Ms: percentile(gaps, 0.5),
    itlP95Ms: itlP95,
    itlSamples: gaps.length,
    p95GapMs: itlP95,
    usage: usage ?? null,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens,
    cacheReadTokens: usage?.cacheReadTokens ?? 0,
    cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
    reasoningTokens: usage?.reasoningTokens ?? 0,
    tps: round(tps, 1),
    finish: failureKind,
    stopReason: finish?.kind ?? null,
    code,
    error: reasonText ?? (timedOut ? `请求超过 ${timeoutMs}ms 未完成，已按超时中止` : undefined),
    status: thrown?.status ?? (failureKind === 'error' ? finish?.failure?.status : undefined),
    text,
    reasoningChars: reason.length,
    toolCalls,
    modelSnapshot,
    systemFingerprint,
    region,
    timedOut,
  };
}

/**
 * 公开调用入口：失败时按 retry 次数对瞬时错误自动重试（默认 0 次，基准测试经 options.retry 传 1）。
 * 返回值附带 attempts（真实尝试次数）与 retried（是否发生过重试）；计时与 token 取最后一次尝试。
 */
export async function callOnce(llm, request, { timeoutMs, signal, retry = 0 } = {}) {
  const maxRetries = Math.max(0, Math.min(2, Math.floor(Number(retry) || 0)));
  let attempts = 0;
  let result;
  for (;;) {
    attempts += 1;
    result = await callOnceAttempt(llm, request, { timeoutMs, signal });
    if (result.ok || attempts > maxRetries || signal?.aborted) break;
    if (!isTransientFailure(result)) break;
    await sleep(400, signal).catch(() => {});
    if (signal?.aborted) break;
  }
  result.attempts = attempts;
  result.retried = attempts > 1;
  return result;
}

/** 组装一次 GenerateOptions：省略未选择的推理档位，避免把 undefined 传进适配器校验。 */
export function route(target, effort, request) {
  const { reasoningEffort, ...rest } = request;
  const selected = reasoningEffort ?? effort;
  return {
    provider: target.provider,
    model: target.model,
    ...(selected === undefined ? {} : { reasoningEffort: selected }),
    ...rest,
  };
}

export function userText(text) {
  return [{ role: 'user', content: [{ type: 'text', text }] }];
}

export function summarizeProbe(result, options) {
  const privacyMode = options?.privacyMode === 'summary-only' ? 'summary-only' : 'standard';
  const keep = privacyMode === 'summary-only' ? 0 : (options?.keepOutputChars ?? 1200);
  const text = result.text ?? '';
  const safeText = redactSecrets(text);
  const safeError = typeof result.error === 'string' ? redactSecrets(result.error) : result.error;
  const toolCalls = result.toolCalls.length ? result.toolCalls.map((c) => {
    const argText = c.valid ? JSON.stringify(c.args).slice(0, 200) : String(c.raw ?? '').slice(0, 200);
    return {
      id: c.id ?? null,
      name: c.name,
      valid: c.valid,
      args: privacyMode === 'summary-only' ? '[summary-only]' : redactSecrets(argText),
    };
  }) : undefined;
  return {
    ok: result.ok,
    infra: !result.ok && isInfraFailure(result),
    ms: result.ms,
    ttftMs: result.ttftMs,
    firstReasonMs: result.firstReasonMs,
    firstToolMs: result.firstToolMs,
    firstTextMs: result.firstTextMs,
    chunks: result.chunks,
    maxGapMs: result.maxGapMs,
    itlP50Ms: finiteOrNull(result.itlP50Ms),
    itlP95Ms: finiteOrNull(result.itlP95Ms),
    itlSamples: result.itlSamples ?? 0,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    cacheReadTokens: result.cacheReadTokens,
    cacheWriteTokens: result.cacheWriteTokens,
    reasoningTokens: result.reasoningTokens,
    tps: result.tps,
    finish: result.finish,
    code: result.code,
    error: safeError,
    timedOut: result.timedOut,
    attempts: result.attempts ?? 1,
    retried: result.retried === true,
    p95GapMs: Number.isFinite(result.p95GapMs) ? result.p95GapMs : null,
    toolCalls,
    modelSnapshot: result.modelSnapshot ?? null,
    systemFingerprint: result.systemFingerprint ?? null,
    region: result.region ?? null,
    text: privacyMode === 'summary-only' ? '' : safeText.slice(0, keep),
    // 模型输出因 keepOutputChars 未完整展示的字符数；不要与 decode 探针的 truncated（是否被 max-tokens 截断）混用。
    charsTruncated: privacyMode === 'summary-only' ? 0 : (safeText.length > keep ? safeText.length - keep : 0),
    reasoningChars: result.reasoningChars,
  };
}

export function aggregatePerf(rows) {
  const good = rows.filter((r) => r.ok);
  return {
    ok: good.length === rows.length,
    ms: round(median(rows.map((r) => r.ms)), 0),
    tps: round(median(good.map((r) => r.tps)), 1),
    ttftMs: round(median(good.map((r) => r.ttftMs)), 0),
    itlP50Ms: round(median(good.map((r) => r.itlP50Ms).filter(Number.isFinite)), 1),
    itlP95Ms: round(median(good.map((r) => r.itlP95Ms).filter(Number.isFinite)), 1),
    outputTokens: good.reduce((sum, r) => sum + (r.outputTokens ?? 0), 0),
    worstGapMs: Math.max(0, ...rows.map((r) => r.maxGapMs ?? 0)),
  };
}

export async function saveImage(ctx, id) {
  let attachments;
  try { attachments = ctx.get?.('attachments') ?? ctx.attachments; } catch { attachments = undefined; }
  if (!attachments?.saveImage) return null;
  try {
    const bytes = probePng();
    return await attachments.saveImage({ data: bytes, mediaType: 'image/png', name: `bench-${id}.png` });
  } catch (error) {
    try { (ctx.logger ?? console)?.warn?.(`[dsh-model-bench] 保存探针图片失败（${id}）：${error?.message ?? error}`); } catch { /* 日志不可用 */ }
    return null;
  }
}
