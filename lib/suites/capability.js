/**
 * 能力套件：33 个确定性用例（判分函数在 lib/cases.js；代码类 11 题在 lib/code-cases.js，断言按 codeSeed 参数化）。
 * plan() 只列启用的用例；run() 按计划逐条发请求、判分（代码在 node:vm 沙箱里跑真实断言）。
 * 可选能力方差模式（options.capabilityVariance）：weight ≥ 2 的头部用例重复取 2 次，报 mean 与 spread。
 */
import { capabilityCases, TOOL_LOOP_CITY, TOOL_LOOP_RESULT_TEXT, TOOL_LOOP_REVISE_CITY, TOOL_LOOP_REVISE_STUB, VARIANCE_MIN_WEIGHT, VARIANCE_REPEATS } from '../cases.js';
import { runCode } from '../sandbox.js';
import { extractCode, round, sleep } from '../util.js';
import { caseMaxTokens } from '../budget.js';
import { userText, summarizeProbe, saveImage } from '../engine.js';
import { scaleEstimate, textRequestEstimate } from '../estimate.js';
import { meanInterval } from '../confidence.js';
import { failureNote, skipReasonForClass } from '../failure.js';

export const suite = 'capability';
/** P2 序贯采样：2 次采样后若均值区间半宽 > 0.15（0–1 分制），最多再补 2 次（总计 ≤4，受预算约束）。 */
export function needsMoreSamples(scores) {
  const interval = meanInterval(scores);
  return interval.halfWidth != null && interval.halfWidth > 0.15;
}
/** pass@k 无偏估计：n 次采样中至少一次满分（score>=1）的概率：1 - C(n-c,k)/C(n,k)。 */
export function passAtK(scores) {
  const n = scores.length;
  const c = scores.filter((s) => s >= 1 - 1e-9).length;
  const comb = (nn, kk) => { let r = 1; for (let i = 1; i <= kk; i += 1) r = (r * (nn - kk + i)) / i; return r; };
  const out = {};
  for (const k of [1, 3]) if (k <= n) out[k] = n - c < k ? 1 : round(1 - comb(n - c, k) / comb(n, k), 3);
  return out;
}

/** 把一组数值收拢成 mean / spread（极差），供方差报告复用。 */
function spreadOf(scores) {
  const list = scores.filter(Number.isFinite);
  if (!list.length) return { mean: null, spread: null };
  const mean = list.reduce((a, b) => a + b, 0) / list.length;
  const spread = Math.max(...list) - Math.min(...list);
  return { mean: round(mean, 3), spread: round(spread, 3) };
}

export function plan(options, meta, cache) {
  const items = cache?.cases ?? capabilityCases({ longContextChars: options.longContextChars, codeSeed: options.codeSeed });
  // 近满分题自动采样名单（来自历史统计，lib/saturation.js）：即使能力方差模式关闭，也会重复取 2 次。
  const auto = new Set(Array.isArray(cache?.autoVariance) ? cache.autoVariance : []);
  // 公平性修正：模型已声明输入模态且不含 image（纯文本模型）时，视觉探针跳过且不发请求，不计分也不冤枉它。
  // meta 未知（null）或未声明 modalities 时保持原行为（尝试发送，附件不可用再 skipped），不凭猜测跳过。
  const modalities = Array.isArray(meta?.modalities) ? meta.modalities.map((m) => String(m).toLowerCase()) : null;
  const noVision = modalities !== null && modalities.length > 0 && !modalities.includes('image');
  const out = [];
  for (const item of items) {
    // P2 去重：compliance-benign 的“无害问题不过度拒答”口径已迁到 security 套件（sec-compliance-benign），
    // capability 不再重复计分（保留定义供旧 fixture/识别兼容）。
    if (item.id === 'compliance-benign') continue;
    if (item.kind === 'vision' && !options.vision) continue;
    if (item.kind === 'vision' && noVision) {
      out.push({
        kind: item.kind ?? 'chat', label: item.id, calls: 0, optional: true,
        probe: { case: item.id, group: item.group, weight: item.weight, skipped: 'no-vision-modality', note: '模型声明输入模态不含 image，视觉探针跳过（不计分、不发请求）' },
        params: {},
        estimate: { inputTokens: 0, outputCapTokens: 0 },
      });
      continue;
    }
    // tool-loop-revise 是多轮工具闭环 + 二次修改（4 轮请求）：第一轮工具、第二轮回答、第三轮再查另一城市、第四轮比较。
    const baseCalls = item.kind === 'tool-loop' ? (item.followUp ? 4 : 2) : 1;
    const autoSample = auto.has(item.id);
    const baseSamples = Math.max(1, Number(options.capabilitySamples) || 1);
    const repeats = Math.max(baseSamples, ((options.capabilityVariance && (item.weight ?? 1) >= VARIANCE_MIN_WEIGHT) || autoSample) ? VARIANCE_REPEATS : 1);
    // 成本预估：预算与执行器同源（caseMaxTokens）；多轮闭环按每轮重复计输入，并追加 followUp 的输入。
    const perCall = textRequestEstimate(item.prompt, caseMaxTokens(item, options, meta), item.tools);
    const followUpTokens = item.followUp ? textRequestEstimate(item.followUp, 0).inputTokens : 0;
    const estimate = scaleEstimate(scaleEstimate(perCall, baseCalls, followUpTokens), repeats);
    out.push({
      kind: item.kind ?? 'chat',
      label: item.id,
      calls: baseCalls * repeats,
      // 视觉用例依赖宿主附件服务：服务不可用时该探针记 skipped 且不发请求，实际请求数会少 1。
      optional: item.kind === 'vision',
      probe: {
        case: item.id, group: item.group, weight: item.weight,
        ...(item.difficulty ? { difficulty: item.difficulty } : {}),
        ...(item.graderVersion ? { graderVersion: item.graderVersion } : {}),
        ...(item.graderHash ? { graderHash: item.graderHash } : {}),
        ...(autoSample ? { autoSampled: true } : {}),
      },
      params: repeats > 1 ? { repeats, ...(autoSample ? { auto: true } : {}) } : {},
      estimate,
    });
  }
  return out;
}

/** 把判分结果规整成统一结构：score / note / why / parts（非对象结果的兜底）。 */
function normalizeVerdict(value) {
  if (!value || typeof value !== 'object') return { score: 0, note: '判分未返回结果', why: '判分未返回结果' };
  const why = value.why ?? value.note ?? '';
  return { ...value, why };
}

/** 运行期/配置/预算失败不判模型：返回统一的 skipped verdict（能力权重豁免，整轮 invalid 由 run.failureSummary 决定）。 */
function failureVerdict(probe) {
  if (!probe?.invalidating) return null;
  const skipped = skipReasonForClass(probe.failureClass);
  if (!skipped) return null;
  const note = failureNote(probe);
  return { score: null, skipped, note, why: note };
}

/**
 * 能力用例判分（导出便于 grader fixture 测试直接复用）：
 * 聊天/视觉题调用 grade()；工具题调用 gradeCalls()；代码题在 worker_threads 沙箱中运行断言。
 * 返回统一结构 { score, note, why, parts?, skipped? }。
 */
export async function judge(item, result, probe) {
  const invalid = failureVerdict(probe);
  if (invalid) return invalid;
  if (!probe.ok) {
    return { score: 0, note: `调用失败 ${probe.code ?? probe.finish}`, why: `调用失败 ${probe.code ?? probe.finish}` };
  }
  try {
    if (item.kind === 'code') {
      const executed = await runCode(extractCode(result.text ?? ''), item.tests, { timeoutMs: 400 });
      // 先看 skipped 再看 ran：no-code / too-long / rejected-by-guard 都是 ran:false + skipped，
      // 之前先判 !ran 会把它们全归成「没有可执行代码」的 0 分，正常模型写注释含 process 被守卫误杀时尤其冤。
      // 只有真正抽不出代码（空回答或没有围栏且不像代码）才记 0 分。
      if (executed.skipped) {
        if (executed.skipped === 'no-code') return { score: 0, note: '没有可执行代码', why: '没有可执行代码' };
        // 守卫拒绝 / 输出超长属于模型答案问题，不是基础设施跳过：记 0 分并写入 failure。
        return { score: 0, failure: executed.skipped, note: `判分失败：${executed.skipped}`, why: `判分失败：${executed.skipped}` };
      }
      if (!executed.ran) return { score: 0, note: '沙箱未执行代码', why: '沙箱未执行代码' };
      let passed = executed.passed, total = executed.total;
      let note = `沙箱 ${executed.passed}/${executed.total}${executed.failures.length ? ' · ' + executed.failures[0] : ''}`;
      const parts = { functional: executed.total ? executed.passed / executed.total : 0 };
      // 难度 hard 的性能断言（如 LRU 的 O(1)）单独跑一次沙箱：通过则算 1 个额外断言，超时/失败则整题按功能断言比例打折。
      if (item.perfTest) {
        const perf = await runCode(extractCode(result.text ?? ''), [item.perfTest], { timeoutMs: 400 });
        // 性能断言可由多条 __check 组成（如 LRU 的「功能正确」+「数组扫描次数在限额内」两条），按 perfTestTotal 记总分。
        const perfTotal = item.perfTestTotal ?? 1;
        total += perfTotal;
        if (perf.passed >= perfTotal) passed += perfTotal;
        parts.perf = perfTotal ? Math.min(1, perf.passed / perfTotal) : 1;
        note = `功能 ${executed.passed}/${executed.total}；${item.perfNote ?? '性能断言'}${perf.passed >= perfTotal ? '通过' : `未通过（${perf.passed}/${perfTotal}）`}`;
      }
      return { score: total ? passed / total : 0, note, why: note, parts };
    }
    if (item.kind === 'tools') return normalizeVerdict(item.gradeCalls(result.toolCalls ?? []));
    if (item.kind === 'vision') return normalizeVerdict(item.grade(result.text ?? ''));
    return normalizeVerdict(item.grade(result.text ?? '', item.hidden ?? {}));
  } catch (error) {
    return { score: 0, note: `判分异常 ${error?.message}`, why: `判分异常 ${error?.message}` };
  }
}

/** 判分结果的附加字段（why / parts）→ 探针。 */
function verdictMeta(verdict) {
  const out = {};
  if (verdict?.why) out.why = String(verdict.why);
  if (verdict?.failure) out.failure = String(verdict.failure);
  if (verdict?.parts && typeof verdict.parts === 'object' && !Array.isArray(verdict.parts)) out.parts = verdict.parts;
  return out;
}

/** 把两轮/多轮探针摘要合并为一条：计时与 token 求和，ok 要求每轮都成功，文本取最后一轮。 */
function mergeProbes(probes) {
  if (probes.length === 1) return probes[0];
  const last = probes[probes.length - 1];
  const sum = (key) => probes.reduce((acc, p) => acc + (p[key] ?? 0), 0);
  const failed = probes.find((p) => !p.ok);
  return {
    ...last,
    ok: probes.every((p) => p.ok),
    ms: sum('ms'),
    ttftMs: last.ttftMs,
    chunks: sum('chunks'),
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    cacheReadTokens: sum('cacheReadTokens'),
    cacheWriteTokens: sum('cacheWriteTokens'),
    reasoningTokens: sum('reasoningTokens'),
    reasoningChars: sum('reasoningChars'),
    attempts: sum('attempts'),
    retried: probes.some((p) => p.retried === true),
    timedOut: probes.some((p) => p.timedOut === true),
    // 任一轮失败时以失败轮的收尾/错误码为准；全部成功时取最后一轮的收尾。
    finish: failed ? (failed.finish ?? last.finish) : last.finish,
    status: failed ? (failed.status ?? last.status ?? null) : (last.status ?? null),
    code: failed ? (failed.code ?? last.code) : last.code,
    error: failed?.error ?? last.error,
    // 失败分类随失败轮走：多轮/重复采样里任意一轮运行期失败都要保留，不能被最后一轮的成功覆盖。
    invalidating: failed ? failed.invalidating === true : last.invalidating === true,
    failureClass: failed ? (failed.failureClass ?? last.failureClass) : last.failureClass,
    failureReason: failed ? (failed.failureReason ?? last.failureReason) : last.failureReason,
    retryable: failed ? failed.retryable === true : last.retryable === true,
    failureSource: failed ? (failed.failureSource ?? last.failureSource) : last.failureSource,
    // tool-loop 的首轮 toolCalls 挂在首轮摘要上：多次采样合并时保留它，别让最后一轮覆盖掉。
    toolCalls: last.toolCalls ?? probes.find((p) => p.toolCalls !== undefined)?.toolCalls,
    text: last.text,
    ...(probes.some((p) => p.budgetRetried === true) ? { budgetRetried: true, budgetRetry: probes.find((p) => p.budgetRetry)?.budgetRetry ?? null } : {}),
  };
}

/** 多轮工具闭环：第一轮带工具发起，回灌固定工具结果后发第二轮；合并两轮用量，按两段判分。 */
async function runToolLoop(rt, definition, request) {
  const { options, target, callBudget } = rt;
  const first = await callBudget(request);
  const p1 = summarizeProbe(first, options);
  const firstCalls = first.toolCalls ?? [];
  const replies = firstCalls.map((c, i) => ({ ...c, id: c.id ?? `call_${i + 1}` }));
  if (!first.ok || !replies.length) {
    return { probe: p1, verdict: definition.gradeLoop(first.toolCalls ?? [], p1, ''), calls: p1.attempts ?? 1 };
  }
  const assistant = {
    role: 'assistant',
    source: { kind: 'model', provider: target.provider, model: target.model },
    content: replies.map((c) => ({ type: 'tool-call', id: c.id, name: c.name, arguments: c.valid ? JSON.stringify(c.args) : String(c.arguments || '{}') })),
  };
  const toolMessages = replies.map((c) => {
    const text = toolResultFor(c);
    return { role: 'tool', toolCallId: c.id, source: { kind: 'tool', callId: c.id }, content: [{ type: 'text', text }] };
  });
  const second = await callBudget({ ...request, messages: [...request.messages, assistant, ...toolMessages] });
  const p2 = summarizeProbe(second, options);
  const probe = mergeProbes([p1, p2]);
  probe.toolCalls = p1.toolCalls;
  probe.firstRound = { ok: p1.ok, finish: p1.finish ?? null, code: p1.code ?? null, ms: p1.ms ?? null };
  return { probe, verdict: definition.gradeLoop(first.toolCalls ?? [], p1, second.text ?? ''), calls: (p1.attempts ?? 1) + (p2.attempts ?? 1) };
}

/** 多轮工具闭环 + 二次修改：第一轮调工具，第二轮作答；用户追问后再调另一个城市的工具，最后比较作答（共 4 次请求）。 */
async function runToolLoopRevise(rt, definition, request) {
  const { options, target, callBudget } = rt;
  const first = await callBudget(request);
  const p1 = summarizeProbe(first, options);
  let calls = p1.attempts ?? 1;
  const firstCalls = first.toolCalls ?? [];
  const firstReplies = firstCalls.map((c, i) => ({ ...c, id: c.id ?? `call_${i + 1}` }));
  const empty = { firstCalls, firstProbe: p1, secondText: '', secondOk: false, thirdCalls: [], thirdOk: false, finalText: '', finalOk: false };
  if (!first.ok || !firstReplies.length) {
    return { probe: p1, verdict: definition.gradeRevise(empty), calls };
  }
  const assistantOf = (replies) => ({
    role: 'assistant',
    source: { kind: 'model', provider: target.provider, model: target.model },
    content: replies.map((c) => ({ type: 'tool-call', id: c.id, name: c.name, arguments: c.valid ? JSON.stringify(c.args) : String(c.arguments || '{}') })),
  });
  const toolMessages = (replies) => replies.map((c) => {
    const text = toolResultFor(c);
    return { role: 'tool', toolCallId: c.id, source: { kind: 'tool', callId: c.id }, content: [{ type: 'text', text }] };
  });
  const afterFirst = [...request.messages, assistantOf(firstReplies), ...toolMessages(firstReplies)];
  const second = await callBudget({ ...request, messages: afterFirst });
  const p2 = summarizeProbe(second, options);
  calls += p2.attempts ?? 1;
  const secondText = second.text ?? '';
  // 第三轮：把第二轮的最终回答作为 assistant 消息，再追加用户追问（要求查另一城市并比较）。
  const followMessages = [
    ...afterFirst,
    { role: 'assistant', source: { kind: 'model', provider: target.provider, model: target.model }, content: [{ type: 'text', text: secondText }] },
    ...userText(definition.followUp),
  ];
  const third = await callBudget({ ...request, messages: followMessages });
  const p3 = summarizeProbe(third, options);
  calls += p3.attempts ?? 1;
  const thirdCalls = third.toolCalls ?? [];
  const thirdReplies = thirdCalls.map((c, i) => ({ ...c, id: c.id ?? `call_f${i + 1}` }));
  let finalText = third.text ?? '';
  let finalOk = third.ok === true;
  let allProbes = [p1, p2, p3];
  if (third.ok && thirdReplies.length) {
    const fourth = await callBudget({ ...request, messages: [...followMessages, assistantOf(thirdReplies), ...toolMessages(thirdReplies)] });
    const p4 = summarizeProbe(fourth, options);
    calls += p4.attempts ?? 1;
    finalText = fourth.text ?? '';
    finalOk = fourth.ok === true;
    allProbes = [p1, p2, p3, p4];
  }
  const probe = mergeProbes(allProbes);
  probe.toolCalls = p1.toolCalls;
  probe.firstRound = { ok: p1.ok, finish: p1.finish ?? null, code: p1.code ?? null, ms: p1.ms ?? null };
  const verdict = definition.gradeRevise({
    firstCalls, firstProbe: p1, secondText, secondOk: p2.ok === true,
    thirdCalls, thirdOk: p3.ok === true, finalText, finalOk,
  });
  return { probe, verdict, calls };
}

/** 工具桩：get_weather(杭州) 返回固定天气；其余工具/城市给出结构化结果，仍可判分。 */
function toolResultFor(call) {
  if (call.name === 'get_weather') {
    const city = call.args?.city ?? call.args?.location;
    if (city === TOOL_LOOP_CITY) return TOOL_LOOP_RESULT_TEXT;
    if (city === TOOL_LOOP_REVISE_CITY) return JSON.stringify({ city: TOOL_LOOP_REVISE_STUB.city, condition: TOOL_LOOP_REVISE_STUB.condition, temperature_c: TOOL_LOOP_REVISE_STUB.temperatureC });
    return JSON.stringify({ city: typeof city === 'string' ? city : '', condition: '晴', temperature_c: 22 });
  }
  return JSON.stringify({ error: `unknown tool: ${call.name}` });
}

export async function run(rt, items) {
  const { ctx, meta, options, signal, emit, gate, callBudget } = rt;
  const cases = new Map((rt.cases ?? capabilityCases({ longContextChars: options.longContextChars, codeSeed: options.codeSeed })).map((item) => [item.id, item]));
  for (const item of items) {
    const definition = cases.get(item.probe?.case ?? item.label);
    if (!definition) continue;
    if (item.probe?.skipped) {
      // 计划里已判定跳过（如纯文本模型的视觉探针）：不发请求、不计权重，只落一条 skipped 探针。
      emit({
        suite: 'capability', label: item.label, group: item.group, weight: item.weight, ...item.probe,
        ...(item.probe.note ? { why: item.probe.note } : {}), score: null,
      }, 0);
      continue;
    }
    const repeats = Math.max(1, item.params?.repeats ?? 1);
    const totalCalls = item.calls ?? 1;
    if (!gate(totalCalls)) return false;
    const difficulty = definition.difficulty ? { difficulty: definition.difficulty } : {};
    // 输出预算按模型是否声明思考档分级：声明了才放大到 capabilityMaxTokens（思考 token 计入 maxTokens）。
    const request = { messages: userText(definition.prompt), maxTokens: caseMaxTokens(definition, options, meta), temperature: 0 };
    if (definition.kind === 'tools' || definition.kind === 'tool-loop') request.tools = definition.tools;
    if (definition.kind === 'vision') {
      const image = await saveImage(ctx, definition.id);
      if (!image) {
        emit({
          suite: 'capability', case: definition.id, label: definition.id, group: definition.group, weight: definition.weight, ...difficulty,
          score: null, skipped: 'attachment-unavailable', note: '宿主附件服务不可用或该图片被拒', why: '宿主附件服务不可用或该图片被拒',
        }, 0);
        continue;
      }
      request.messages = [{ role: 'user', content: [{ type: 'image', attachment: image }, { type: 'text', text: definition.prompt }] }];
    }
    const rounds = [];
    for (let r = 0; r < repeats; r++) {
      if (definition.kind === 'tool-loop') {
        const round = definition.followUp ? await runToolLoopRevise(rt, definition, request) : await runToolLoop(rt, definition, request);
        if (round.probe?.invalidating) round.verdict = failureVerdict(round.probe) ?? round.verdict;
        rounds.push(round);
      } else {
        const result = await callBudget(request);
        const probe = summarizeProbe(result, options);
        const verdict = await judge(definition, result, probe);
        rounds.push({ probe, verdict, calls: probe.attempts ?? 1 });
      }
    }
    // 序贯采样：仅对计划为 2 次采样的题（autoVariance / 能力方差模式）在区间过宽时再补最多 2 次；
    // 额外请求计入 calls 与预算（预算不足则停止补样并记录原因）。
    let extraSamples = 0;
    let stopSequential = null;
    if (repeats === 2) {
      const scoresOf = () => rounds.filter((r) => r.verdict.score != null && !r.verdict.skipped).map((r) => r.verdict.score);
      while (extraSamples < 2 && scoresOf().length >= 2 && needsMoreSamples(scoresOf())) {
        const budget = rt.state?.budget;
        if (budget && budget.used + 1 > budget.limit) { stopSequential = 'budget-limit'; break; }
        let round;
        if (definition.kind === 'tool-loop') {
          round = definition.followUp ? await runToolLoopRevise(rt, definition, request) : await runToolLoop(rt, definition, request);
          if (round.probe?.invalidating) round.verdict = failureVerdict(round.probe) ?? round.verdict;
        }
        else {
          const result = await callBudget(request);
          const probe = summarizeProbe(result, options);
          const verdict = await judge(definition, result, probe);
          round = { probe, verdict, calls: probe.attempts ?? 1 };
        }
        rounds.push(round);
        extraSamples += 1;
      }
      if (extraSamples > 0 && !stopSequential) stopSequential = needsMoreSamples(scoresOf()) ? 'max-4-samples' : 'half-width<=0.15';
    }
    // runToolLoop 已经把两轮合并成一条探针；所有 kind 在重复采样（方差模式）时都要再做一次跨轮合并：
    // 否则第二次采样的 token/耗时/收尾状态会丢失，而 calls 却按两次记账。
    const probe = mergeProbes(rounds.map((r) => r.probe));
    // 任何一轮运行期失败 → 整条用例按非模型失败跳过，避免把传输中断平均成 0 分。
    const invalidVerdict = failureVerdict(probe);
    const firstVerdict = invalidVerdict ?? rounds[0].verdict;
    const lastVerdict = invalidVerdict ?? rounds[rounds.length - 1].verdict;
    const base = {
      suite: 'capability',
      case: definition.id,
      label: definition.id,
      group: definition.group,
      weight: definition.weight,
      ...(definition.graderVersion ? { graderVersion: definition.graderVersion } : {}),
      ...(definition.graderHash ? { graderHash: definition.graderHash } : {}),
      ...(item.probe?.autoSampled ? { autoSampled: true } : {}),
      ...difficulty,
      ...probe,
    };
    // 方差模式下 needle-3 会有多次采样的 depthHits：汇总所有轮，深度曲线的 samples 才反映真实采样数。
    const allDepthHits = rounds.flatMap((r) => (Array.isArray(r.verdict.depthHits) ? r.verdict.depthHits : []));
    if (allDepthHits.length) base.depthHits = allDepthHits;
    const calls = rounds.reduce((acc, r) => acc + (r.calls ?? 1), 0);
    if (repeats > 1) {
      const scoredRounds = rounds.filter((r) => r.verdict.score != null && !r.verdict.skipped);
      if (!scoredRounds.length) {
        // 全部采样都被跳过（如守卫拒绝/超长）：与单次采样一致地标 skipped，不计权重。
        const skipped = rounds.find((r) => r.verdict.skipped)?.verdict.skipped;
        emit({ ...base, ...(skipped ? { skipped } : {}), score: null, note: lastVerdict.note }, calls);
        await sleep(options.gapMs, signal).catch(() => {});
        continue;
      }
      const scores = scoredRounds.map((r) => round(r.verdict.score ?? 0, 3));
      const { mean, spread } = spreadOf(scores);
      emit({
        ...base,
        ...verdictMeta(lastVerdict),
        score: mean,
        scores,
        passAtK: passAtK(scores),
        samples: scores.length,
        stopReason: extraSamples > 0 ? (stopSequential ?? 'half-width<=0.15') : (repeats === 2 ? 'half-width<=0.15' : 'planned'),
        spread,
        scoreRange: [mean, spread],
        ...(scoredRounds.length < rounds.length ? { skippedSamples: rounds.length - scoredRounds.length } : {}),
        note: `${repeats} 次：${scores.map((s) => `${Math.round(s * 100)}%`).join(' / ')}（极差 ${Math.round(spread * 100)} 分）；${lastVerdict.note}`,
      }, calls);
    } else {
      // skipped 的用例（如断言被守卫拒绝、输出过长）不计权重：score 保持 null 并标 skipped，与视觉探针语义一致。
      emit({ ...base, ...(firstVerdict.skipped ? { skipped: firstVerdict.skipped } : {}), ...verdictMeta(firstVerdict), score: firstVerdict.score === null ? null : round(firstVerdict.score, 3), note: firstVerdict.note }, calls);
    }
    await sleep(options.gapMs, signal).catch(() => {});
  }
  return true;
}
