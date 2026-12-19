/**
 * 评测引擎：直接用 ctx.llm.stream() 发起真实请求，所以测到的就是 DSH 聊天会走的同一条链路
 * （适配器 → 凭据 → 网关 → 渠道），插件本身不接触任何 API Key，也不写入任何会话日志。
 */
import { capabilityCases, JSON_DISCIPLINE_PROMPT } from './cases.js';
import { probePng } from './png.js';
import { extractJson, filler, median, percentile, round, sleep, extractCode } from './util.js';
import { runCode } from './sandbox.js';

const PREFILL_SIZES = [
  { label: 'S', chars: 1200 },
  { label: 'M', chars: 12000 },
  { label: 'L', chars: 60000 },
];

export const DEFAULT_OPTIONS = {
  suites: ['perf', 'capability', 'stability'],
  repeats: 2,
  stabilityRepeats: 6,
  burst: 4,
  perfMaxTokens: 512,
  effort: 'default',
  timeoutMs: 120000,
  gapMs: 300,
  longContextChars: 40000,
  parallelTargets: 1,
  budgetRequests: 800,
  keepOutputChars: 1200,
  vision: true,
  capabilityMaxTokens: 2048,
};

function normalizeError(error) {
  const code = error?.code ?? error?.name ?? 'UNKNOWN';
  return { code: String(code), message: String(error?.message ?? error).slice(0, 400), status: error?.status };
}

/** 一次真实调用 + 全量计时。任何失败都归一化到返回值，不向上抛。 */
export async function callOnce(llm, request, { timeoutMs, signal }) {
  const controller = new AbortController();
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  let firstContent = -1, firstText = -1, firstReason = -1, firstTool = -1;
  const gaps = [];
  let last = t0, chunks = 0, usage, finish, thrown = null;
  let text = '', reason = '';
  const blocks = [];
  const abortForTimeout = () => controller.abort(new Error('bench-timeout'));
  const timer = timeoutMs > 0 ? setTimeout(abortForTimeout, timeoutMs) : null;
  const relay = () => controller.abort(signal?.reason ?? new Error('bench-cancelled'));
  if (signal) signal.addEventListener('abort', relay, { once: true });
  try {
    for await (const chunk of llm.stream({ ...request, signal: controller.signal })) {
      const now = Date.now();
      chunks += 1;
      gaps.push(now - last);
      last = now;
      const isContent = chunk.type === 'text-delta' || chunk.type === 'reasoning-delta' || chunk.type === 'tool-call-delta' || chunk.type === 'block-start';
      if (firstContent < 0 && isContent) firstContent = now - t0;
      if (chunk.type === 'text-delta') { text += chunk.text; if (firstText < 0) firstText = now - t0; }
      else if (chunk.type === 'reasoning-delta') { reason += chunk.text; if (firstReason < 0) firstReason = now - t0; }
      else if (chunk.type === 'tool-call-delta') { if (firstTool < 0) firstTool = now - t0; }
      else if (chunk.type === 'block-end') blocks.push(chunk.block);
      else if (chunk.type === 'usage') usage = chunk.usage;
      else if (chunk.type === 'finish') finish = chunk.reason;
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
    return { name: block.name, raw: String(block.arguments ?? '').slice(0, 600), args, valid: args !== undefined };
  });
  const timedOut = !thrown && finish === undefined && ms >= timeoutMs - 50;
  const failureKind = finish?.kind ?? (thrown ? 'error' : timedOut ? 'timeout' : 'unclosed');
  const reasonText = thrown?.message ?? (failureKind === 'error' || failureKind === 'aborted' ? finish?.failure?.message : undefined);
  const code = thrown?.code ?? (failureKind === 'error' || failureKind === 'aborted' ? finish?.failure?.code : undefined);
  const outputTokens = usage?.outputTokens ?? 0;
  // outputTokens 含推理 token（若上游回传），所以吞吐的分母从首个内容分片（文本或推理）算起，
  // 否则带默认思考档的模型会把推理时间排除在分母外，算出虚高的 tok/s。
  const decodeMs = firstContent >= 0 ? ms - firstContent : ms;
  const tps = outputTokens > 0 && decodeMs > 0 ? (outputTokens * 1000) / decodeMs : 0;
  const sortedGaps = gaps.slice().sort((a, b) => a - b);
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
    p95GapMs: percentile(gaps, 0.95),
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
    error: reasonText,
    status: thrown?.status ?? (failureKind === 'error' ? finish?.failure?.status : undefined),
    text,
    reasoningChars: reason.length,
    toolCalls,
    timedOut,
  };
}

function effortFor(meta, mode) {
  const efforts = meta?.efforts ?? [];
  if (!efforts.length) return undefined;
  if (mode === 'default' || !mode) return undefined;
  if (mode === 'off') return efforts.includes('off') ? 'off' : efforts[0];
  if (mode === 'max') return efforts[efforts.length - 1];
  return efforts.includes(mode) ? mode : undefined;
}

function userText(text) {
  return [{ role: 'user', content: [{ type: 'text', text }] }];
}

/** 每个 target 的完整评测；probes 逐条回调出去，便于实时展示与落盘。 */
export async function runTarget(ctx, target, options, state, hooks = {}) {
  const { llm } = ctx;
  const signal = state.signal;
  const meta = target.meta ?? {};
  const effort = effortFor(meta, options.effort);
  const probes = [];
  const budget = { used: 0, limit: options.budgetRequests };
  let aborted = false;

  const emit = (probe) => {
    probe.seq = probes.length + 1;
    probes.push(probe);
    state.counts.calls += 1;
    state.counts.tokensIn += probe.inputTokens ?? 0;
    state.counts.tokensOut += probe.outputTokens ?? 0;
    budget.used += 1;
    hooks.onProbe?.(target, probe);
    return probe;
  };
  const gate = () => {
    if (signal?.aborted) { aborted = true; return false; }
    if (budget.used >= budget.limit) { aborted = true; state.issues.push(`[${target.label}] 触发请求预算 ${options.budgetRequests}，提前结束`); return false; }
    return true;
  };
  const ask = async (label, suite, request, extra = {}) => {
    if (!gate()) return null;
    const result = await callOnce(llm, route(target, effort, request), { timeoutMs: options.timeoutMs, signal });
    return emit({ ...extra, suite, label, ...summarizeProbe(result, options) });
  };

  /* ---------- 1. 性能 ---------- */
  if (options.suites.includes('perf')) {
    const head = '下面是背景材料，读完后只回答「就绪」两个字。\n\n';
    for (const size of PREFILL_SIZES) {
      const body = filler(size.chars, 11);
      for (let i = 0; i < Math.max(1, options.repeats); i++) {
        const probe = await ask(`prefill-${size.label}#${i + 1}`, 'perf',
          { messages: userText(head + body + '\n\n问题：只回答「就绪」。'), maxTokens: 16, temperature: 0 },
          { metric: 'prefill', size: size.label, inputChars: body.length });
        if (!probe) break;
      }
    }
    for (let i = 0; i < Math.max(1, options.repeats); i++) {
      await ask(`decode#${i + 1}`, 'perf',
        { messages: userText('把 1 到 400 的整数按顺序输出，用单个空格分隔，不要任何解释、不要换行。'), maxTokens: options.perfMaxTokens, temperature: 0 },
        { metric: 'decode' });
    }
    if (options.burst > 1 && gate()) {
      const wave = [];
      for (let i = 0; i < options.burst; i++) {
        wave.push((async () => {
          const result = await callOnce(llm, {
            ...route(target, effort, {
              messages: userText('把 1 到 250 的整数按顺序输出，用单个空格分隔，不要解释。'),
              maxTokens: Math.min(400, options.perfMaxTokens), temperature: 0,
            }),
          }, { timeoutMs: options.timeoutMs, signal });
          return summarizeProbe(result, options);
        })());
      }
      const settled = await Promise.all(wave);
      state.counts.calls += settled.length;
      for (const item of settled) {
        state.counts.tokensIn += item.inputTokens ?? 0;
        state.counts.tokensOut += item.outputTokens ?? 0;
        budget.used += 1;
      }
      emit({ suite: 'perf', metric: 'burst', label: `burst x${options.burst}`, seq: probes.length + 1, ...aggregatePerf(settled), burstDetail: settled.map((s) => ({ tps: s.tps, ms: s.ms, ok: s.ok })) });
    }
  }

  /* ---------- 2. 能力 ---------- */
  if (options.suites.includes('capability')) {
    for (const item of capabilityCases({ longContextChars: options.longContextChars, codeTimeoutMs: 400 })) {
      if (item.kind === 'vision' && !options.vision) continue;
      if (!gate()) break;
      // 能力用例要留足输出预算：带默认思考档的模型会把推理 token 计入 maxTokens，
      // 预算太小时可见文本为空，那是被截断而不是答错。用例自身要求的下限仍然生效。
      const request = { messages: userText(item.prompt), maxTokens: Math.max(item.maxTokens ?? 500, options.capabilityMaxTokens ?? 2048), temperature: 0 };
      let result;
      if (item.kind === 'tools') request.tools = item.tools;
      if (item.kind === 'vision') {
        const image = await saveImage(ctx, item.id);
        if (!image) { emit({ suite: 'capability', case: item.id, group: item.group, weight: item.weight, score: null, skipped: 'attachment-unavailable', note: '宿主附件服务不可用或该图片被拒' }); continue; }
        request.messages = [{ role: 'user', content: [{ type: 'image', attachment: image }, { type: 'text', text: item.prompt }] }];
      }
      result = await callOnce(llm, route(target, effort, request), { timeoutMs: options.timeoutMs, signal });
      const probe = summarizeProbe(result, options);
      let verdict = { score: null, note: '' };
      if (probe.ok) {
        try {
          if (item.kind === 'code') {
            const executed = runCode(extractCode(result.text ?? ''), item.tests, { timeoutMs: 400 });
            verdict = executed.ran
              ? (executed.skipped ? { score: null, note: `未执行：${executed.skipped}` } : { score: executed.total ? executed.passed / executed.total : 0, note: `沙箱 ${executed.passed}/${executed.total}${executed.failures.length ? ' · ' + executed.failures[0] : ''}` })
              : { score: 0, note: '没有可执行代码' };
          } else if (item.kind === 'tools') verdict = item.gradeCalls(result.toolCalls ?? []);
          else if (item.kind === 'vision') verdict = item.grade(result.text ?? '');
          else verdict = item.grade(result.text ?? '', item.hidden ?? {});
        } catch (error) { verdict = { score: 0, note: `判分异常 ${error?.message}` }; }
      } else {
        verdict = { score: 0, note: `调用失败 ${probe.code ?? probe.finish}` };
      }
      emit({ suite: 'capability', case: item.id, group: item.group, weight: item.weight, ...probe, score: verdict.score === null ? null : round(verdict.score, 3), note: verdict.note });
      await sleep(options.gapMs, signal).catch(() => {});
    }
  }

  /* ---------- 3. 稳定性 ---------- */
  if (options.suites.includes('stability')) {
    const repeats = Math.max(1, options.stabilityRepeats);
    const discipline = [];
    for (let i = 0; i < repeats; i++) {
      if (!gate()) break;
      // 重复取样测的是“同一指令下结构是否稳定”，不是截断行为（截断由下面的 truncate 探针单独测），
      // 所以这里也给足输出预算，避免带默认思考档的模型把预算耗在推理上、正文被截。
      const result = await callOnce(llm, route(target, effort, { messages: userText(JSON_DISCIPLINE_PROMPT), maxTokens: Math.max(256, options.capabilityMaxTokens ?? 2048), temperature: 0 }), { timeoutMs: options.timeoutMs, signal });
      const probe = summarizeProbe(result, options);
      const parsed = extractJson(probe.text ?? '');
      const exact = parsed.ok && parsed.value?.state === 'ok' && JSON.stringify(parsed.value?.items) === '[1,2,3]';
      discipline.push({ ok: probe.ok, exact, empty: !(probe.text || '').length, ms: probe.ms, code: probe.code });
      emit({ suite: 'stability', metric: 'json-discipline', label: `json#${i + 1}`, ...probe, score: exact ? 1 : 0, note: exact ? '完全一致' : parsed.ok ? '可解析但不精确' : '解析失败' });
    }
    state.targets[target.key].discipline = discipline;

    // 截断行为：小 maxTokens 必须给出 max-tokens 收尾
    await ask('truncate', 'stability', { messages: userText('请写一篇至少 600 字的说明文，主题是城市排水系统。'), maxTokens: 24 }, { metric: 'truncate' });

    // 停止序列：模型应在 ### 前停下。适配器不支持该选项时记为 skipped，不算模型失败。
    const stopProbe = await ask('stop-seq', 'stability', { messages: userText('输出 ABC，然后输出 ###，然后输出 XYZ。'), stop: ['###'], maxTokens: 64 }, { metric: 'stop-seq' });
    if (stopProbe && stopProbe.finish === 'error' && stopProbe.code === 'UNSUPPORTED_OPTION') {
      stopProbe.skipped = 'adapter-unsupported-stop';
      stopProbe.ok = true;
      stopProbe.note = '宿主适配器不支持 stop 参数，已跳过';
    }

    // 中途取消：应当以 aborted 收尾而不是挂死
    if (gate()) {
      const local = new AbortController();
      setTimeout(() => local.abort(new Error('bench-probe-cancel')), 700);
      const result = await callOnce(llm, route(target, effort, { messages: userText('把 1 到 800 的整数逐个输出，空格分隔，不要解释。'), maxTokens: 4000 }), { timeoutMs: options.timeoutMs, signal: local.signal });
      const cancelled = result.finish === 'aborted';
      emit({ suite: 'stability', metric: 'cancel', label: 'cancel-mid-stream', ...summarizeProbe(result, options), ok: cancelled, note: cancelled ? '正确中止' : `收尾为 ${result.finish}` });
    }

    // 声明能力 vs 实际：挑一个未声明的推理档位，看适配器是否照收
    const declared = meta.efforts ?? [];
    if (declared.length) {
      const unsupported = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].find((level) => !declared.includes(level));
      if (unsupported && gate()) {
        const result = await callOnce(llm, route(target, unsupported, { messages: userText('只回答：好'), maxTokens: 16 }), { timeoutMs: options.timeoutMs, signal });
        // 宿主适配器在发出 I/O 之前就按声明拒绝了：说明能力声明与校验一致，记为通过而不是失败。
        const accepted = result.ok;
        emit({ suite: 'stability', metric: 'effort-honesty', label: `effort:${unsupported}`, ...summarizeProbe(result, options), ok: true, score: accepted || result.code === 'UNSUPPORTED_REASONING_EFFORT' ? 1 : 0,
          note: accepted ? `接受了未声明的档位 ${unsupported}（能力声明可能偏保守）` : result.code === 'UNSUPPORTED_REASONING_EFFORT' ? `按声明拒绝 ${unsupported}（声明与校验一致）` : `拒绝了 ${unsupported}：${result.code ?? result.finish}` });
      }
    }
  }

  return { probes, aborted };
}

/** 组装一次 GenerateOptions：省略未选择的推理档位，避免把 undefined 传进适配器校验。 */
function route(target, effort, request) {
  const { reasoningEffort, ...rest } = request;
  const selected = reasoningEffort ?? effort;
  return {
    provider: target.provider,
    model: target.model,
    ...(selected === undefined ? {} : { reasoningEffort: selected }),
    ...rest,
  };
}

/** NaN 经 JSON 序列化会变成 null，这里显式表达同一件事。 */
function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

function summarizeProbe(result, options) {
  const keep = options.keepOutputChars ?? 1200;
  const text = result.text ?? '';
  return {
    ok: result.ok,
    ms: result.ms,
    ttftMs: result.ttftMs,
    firstTextMs: result.firstTextMs,
    chunks: result.chunks,
    maxGapMs: result.maxGapMs,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    cacheReadTokens: result.cacheReadTokens,
    cacheWriteTokens: result.cacheWriteTokens,
    reasoningTokens: result.reasoningTokens,
    tps: result.tps,
    finish: result.finish,
    code: result.code,
    error: result.error,
    toolCalls: result.toolCalls.length ? result.toolCalls.map((c) => ({ name: c.name, valid: c.valid, args: c.valid ? JSON.stringify(c.args).slice(0, 200) : c.raw.slice(0, 200) })) : undefined,
    text: text.slice(0, keep),
    truncated: text.length > keep ? text.length - keep : 0,
    reasoningChars: result.reasoningChars,
  };
}

function aggregatePerf(rows) {
  const good = rows.filter((r) => r.ok);
  return {
    ok: good.length === rows.length,
    ms: round(median(rows.map((r) => r.ms)), 0),
    tps: round(median(good.map((r) => r.tps)), 1),
    ttftMs: round(median(good.map((r) => r.ttftMs)), 0),
    outputTokens: good.reduce((sum, r) => sum + (r.outputTokens ?? 0), 0),
    worstGapMs: Math.max(0, ...rows.map((r) => r.maxGapMs ?? 0)),
  };
}

async function saveImage(ctx, id) {
  let attachments;
  try { attachments = ctx.get?.('attachments') ?? ctx.attachments; } catch { attachments = undefined; }
  if (!attachments?.saveImage) return null;
  try {
    const bytes = probePng();
    return await attachments.saveImage({ data: bytes, mediaType: 'image/png', name: `bench-${id}.png` });
  } catch {
    return null;
  }
}

/** 汇总：能力分与稳定性是绝对分；速度是同一轮已评测目标内的相对百分位（越高越快），避免跨模型量纲不一致。 */
export function summarizeRun(targets) {
  const done = targets.filter((t) => t.status === 'done' || t.status === 'partial');
  const tps = done.map((t) => t.perf?.decodeTps).filter((v) => Number.isFinite(v));
  const ttft = done.map((t) => t.perf?.prefillTTFT?.S).filter((v) => Number.isFinite(v));
  /** 相对百分位：比目标差的其他目标占比；invert=true 表示数值越小越好（延迟）。 */
  const percentileOf = (values, value, invert) => {
    if (!Number.isFinite(value) || values.length < 2) return null;
    const worse = values.filter((v) => (invert ? v > value : v < value)).length;
    return round((worse / (values.length - 1)) * 100, 1);
  };
  for (const target of done) {
    const speedRank = percentileOf(tps, target.perf?.decodeTps, false);
    const ttftRank = percentileOf(ttft, target.perf?.prefillTTFT?.S, true);
    const speedParts = [speedRank, ttftRank].filter((v) => v != null);
    const speed = speedParts.length ? round(speedParts.reduce((a, b) => a + b, 0) / speedParts.length, 1) : null;
    const capability = target.capability?.score ?? null;
    const stability = target.stability?.score ?? null;
    let overall = null;
    if (capability != null) {
      // 只有测过能力套件才给综合分与等级：只跑稳定性/性能时，用单项分数展示，不拿缺席维度凑总分。
      // 有速度排名时按 50/25/25 加权；没有速度（例如只跑能力套件）时按 65/35 合并能力与稳定性，二者都无则取能力本身。
      const hasSpeed = speed != null;
      if (hasSpeed) overall = round(0.5 * capability + 0.25 * speed + 0.25 * (stability ?? 0), 1);
      else if (stability != null) overall = round(0.65 * capability + 0.35 * stability, 1);
      else overall = round(capability, 1);
    }
    target.axes = { capability, speed, stability, overall };
    target.grade = overall == null ? 'n/a' : overall >= 85 ? 'A' : overall >= 70 ? 'B' : overall >= 55 ? 'C' : 'D';
  }
  return { finishedAt: new Date().toISOString(), evaluated: done.length };
}

export function targetMetrics(probes) {
  const by = (predicate) => probes.filter(predicate);
  const decode = by((p) => p.metric === 'decode' && p.ok);
  const prefill = {};
  for (const size of ['S', 'M', 'L']) {
    const rows = by((p) => p.metric === 'prefill' && p.size === size);
    const good = rows.filter((r) => r.ok);
    prefill[size] = good.length ? round(median(good.map((r) => r.ttftMs ?? r.ms)), 0) : NaN;
    // TokenUsage 的计数是互斥的：inputTokens 只算未命中缓存的输入，完整提示词要加上缓存读写。
    prefill[`${size}in`] = good.length ? round(median(good.map((r) => (r.inputTokens ?? 0) + (r.cacheReadTokens ?? 0) + (r.cacheWriteTokens ?? 0))), 0) : NaN;
  }
  const cache = by((p) => p.metric === 'prefill' && p.size === 'L');
  return {
    prefillTTFT: { S: finiteOrNull(prefill.S), M: finiteOrNull(prefill.M), L: finiteOrNull(prefill.L) },
    prefillInput: { S: finiteOrNull(prefill.Sin), M: finiteOrNull(prefill.Min), L: finiteOrNull(prefill.Lin) },
    decodeTps: decode.length ? round(median(decode.map((r) => r.tps)), 1) : null,
    decodeTtft: decode.length ? round(median(decode.map((r) => r.ttftMs)), 0) : null,
    decodeTokens: decode.reduce((sum, r) => sum + (r.outputTokens ?? 0), 0),
    burst: by((p) => p.metric === 'burst')[0] ?? null,
    cache: {
      firstCacheWrite: cache[0]?.cacheWriteTokens ?? 0,
      laterCacheRead: Math.max(0, ...cache.slice(1).map((r) => r.cacheReadTokens ?? 0)),
      effective: cache.slice(1).some((r) => (r.cacheReadTokens ?? 0) > 0),
    },
    worstGapMs: Math.max(0, ...by((p) => p.metric === 'decode').map((r) => r.maxGapMs ?? 0)),
  };
}

export function capabilityScore(probes) {
  const scored = probes.filter((p) => p.suite === 'capability' && Number.isFinite(p.score));
  const skipped = probes.filter((p) => p.suite === 'capability' && p.score == null);
  const weight = scored.reduce((sum, p) => sum + (p.weight ?? 1), 0);
  const gained = scored.reduce((sum, p) => sum + (p.weight ?? 1) * p.score, 0);
  const groups = {};
  for (const probe of scored) {
    const g = (groups[probe.group] ??= { weight: 0, gained: 0, cases: 0 });
    g.weight += probe.weight ?? 1;
    g.gained += (probe.weight ?? 1) * probe.score;
    g.cases += 1;
  }
  for (const g of Object.values(groups)) g.score = round((g.gained / Math.max(1e-9, g.weight)) * 100, 1);
  return {
    score: weight ? round((gained / weight) * 100, 1) : null,
    cases: scored.length,
    skipped: skipped.map((p) => p.case),
    groups,
  };
}

export function stabilityScore(probes, discipline = []) {
  if (!probes.length && !discipline.length) return null;
  const total = discipline.length || 1;
  const okRate = discipline.filter((d) => d.ok).length / total;
  const exactRate = discipline.filter((d) => d.exact).length / total;
  const emptyRate = discipline.filter((d) => d.empty).length / total;
  const truncate = probes.find((p) => p.metric === 'truncate');
  const stop = probes.find((p) => p.metric === 'stop-seq');
  const cancel = probes.find((p) => p.metric === 'cancel');
  const graceful = [
    truncate ? (truncate.finish === 'max-tokens' ? 1 : 0) : 0,
    stop && !stop.skipped && stop.ok ? (!String(stop.text).includes('###') ? 1 : 0) : null,
    cancel ? (cancel.finish === 'aborted' || cancel.ok ? 1 : 0) : 0,
  ].filter((value) => value !== null);
  const gracefulRate = graceful.reduce((a, b) => a + b, 0) / graceful.length;
  const errors = discipline.filter((d) => !d.ok).map((d) => d.code).filter(Boolean);
  return {
    score: round(okRate * 60 + exactRate * 25 + gracefulRate * 15 - emptyRate * 10, 1),
    okRate: round(okRate, 2),
    exactRate: round(exactRate, 2),
    emptyRate: round(emptyRate, 2),
    gracefulRate: round(gracefulRate, 2),
    errorCodes: [...new Set(errors)],
  };
}
