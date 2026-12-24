/**
 * 稳定性套件：JSON 重复精确率、小预算截断收尾、停止序列、流中取消、未声明档位校验。
 * 档位校验探针只在模型声明了档位且存在未声明档位时进入计划；声明未知（meta 为空）或未声明任何档位时不发。
 */
import { JSON_DISCIPLINE_PROMPT } from '../cases.js';
import { extractJson } from '../util.js';
import { jsonMaxTokens, stopOutputTokens } from '../budget.js';
import { userText, summarizeProbe } from '../engine.js';
import { textRequestEstimate } from '../estimate.js';
import { failureNote, skipReasonForClass } from '../failure.js';

export const suite = 'stability';

const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const TRUNCATE_PROMPT = '请写一篇至少 600 字的说明文，主题是城市排水系统。';
const STOP_PROMPT = '输出 ABC，然后输出 ###，然后输出 XYZ。';
const CANCEL_PROMPT = '把 1 到 800 的整数逐个输出，空格分隔，不要解释。';
const EFFORT_PROMPT = '只回答：好';

/** 找出一个“未声明的档位”用于校验；meta 为空或未声明任何档位时返回 null（不进入计划）。 */
export function effortProbeLevel(meta) {
  const declared = Array.isArray(meta?.efforts) ? meta.efforts : [];
  if (!declared.length) return null;
  const unsupported = LEVELS.find((level) => !declared.includes(level));
  return unsupported ? { level: unsupported } : null;
}

export function plan(options, meta) {
  const items = [];
  const repeats = Math.max(1, options.stabilityRepeats);
  const jsonEstimate = textRequestEstimate(JSON_DISCIPLINE_PROMPT, jsonMaxTokens(options, meta));
  for (let i = 1; i <= repeats; i++) {
    items.push({ kind: 'json', label: `json#${i}`, calls: 1, probe: { metric: 'json-discipline' }, params: { repeat: i }, estimate: jsonEstimate });
  }
  items.push({ kind: 'truncate', label: 'truncate', calls: 1, probe: { metric: 'truncate' }, params: {}, estimate: textRequestEstimate(TRUNCATE_PROMPT, 24) });
  items.push({ kind: 'stop', label: 'stop-seq', calls: 1, probe: { metric: 'stop-seq' }, params: {}, estimate: textRequestEstimate(STOP_PROMPT, stopOutputTokens(options, meta)) });
  items.push({ kind: 'cancel', label: 'cancel-mid-stream', calls: 1, probe: { metric: 'cancel' }, params: {}, estimate: textRequestEstimate(CANCEL_PROMPT, 4000) });
  const probe = effortProbeLevel(meta);
  if (probe) items.push({ kind: 'effort', label: `effort:${probe.level}`, calls: 1, probe: { metric: 'effort-honesty' }, params: probe, estimate: textRequestEstimate(EFFORT_PROMPT, 16) });
  return items;
}

export async function run(rt, items) {
  const { target, meta, options, state, emit, gate, ask, call, callBudget } = rt;
  // P0-2 续跑合并：复用 json 探针时 run.js 会预填旧 discipline 条目；这里绝不能清空它，只追加新 JSON 样本。
  const discipline = Array.isArray(target.discipline) ? target.discipline : [];
  if (state.targets?.[target.key]) state.targets[target.key].discipline = discipline;

  for (const item of items) {
    if (item.kind === 'json') {
      if (!gate(1)) return false;
      // 重复取样测的是“同一指令下结构是否稳定”，不是截断（由 truncate 探针单独测）；
      // 输出预算按是否声明思考档分级，声明了思考档的模型才给足推理预算，避免正文被推理耗尽。
      const result = await callBudget({ messages: userText(JSON_DISCIPLINE_PROMPT), maxTokens: jsonMaxTokens(options, meta), temperature: 0 });
      const probe = summarizeProbe(result, options);
      const parsed = extractJson(probe.text ?? '');
      const exact = parsed.ok && parsed.value?.state === 'ok' && JSON.stringify(parsed.value?.items) === '[1,2,3]';
      const invalidating = probe.invalidating === true;
      discipline.push({ ok: probe.ok, exact, empty: !(probe.text || '').length, ms: probe.ms, code: probe.code, infra: probe.infra === true, invalidating });
      if (invalidating) {
        // 运行期/预算失败不是 JSON 纪律失败：不计入精确率/空回复率；整轮 invalid 由 run.failureSummary 决定。
        const note = failureNote(probe);
        emit({ suite: 'stability', metric: 'json-discipline', label: item.label, ...probe, score: null, skipped: skipReasonForClass(probe.failureClass), note, why: note }, result.attempts ?? 1);
      } else {
        emit({ suite: 'stability', metric: 'json-discipline', label: item.label, ...probe, score: exact ? 1 : 0, note: exact ? '完全一致' : parsed.ok ? '可解析但不精确' : '解析失败' }, result.attempts ?? 1);
      }
    } else if (item.kind === 'truncate') {
      // 截断行为：小 maxTokens 必须给出 max-tokens 收尾
      const probe = await ask(item, { messages: userText(TRUNCATE_PROMPT), maxTokens: 24 });
      if (!probe) return false;
    } else if (item.kind === 'stop') {
      // 停止序列：模型应在 ### 前停下。适配器不支持该选项时记为 skipped，不算模型失败。
      if (!gate(1)) return false;
      // 不能用 ask()：ask 会在 emit 时就分类，而 skipped 覆盖发生在返回之后，分类会停留在 UNSUPPORTED_OPTION=config。
      // 这里与 cancel/effort 分支一致：先 call + summarize，应用 skipped/ok 覆盖后再 emit，确保分类是最终值。
      const result = await callBudget({ messages: userText(STOP_PROMPT), stop: ['###'], maxTokens: stopOutputTokens(options, meta) });
      const probe = summarizeProbe(result, options);
      if (probe.finish === 'error' && probe.code === 'UNSUPPORTED_OPTION') {
        probe.skipped = 'adapter-unsupported-stop'; probe.ok = true; probe.note = '宿主适配器不支持 stop 参数，已跳过';
      }
      emit({ suite: 'stability', metric: 'stop-seq', label: item.label, ...probe }, result.attempts ?? 1);
    } else if (item.kind === 'cancel') {
      // 中途取消：应当以 aborted 收尾而不是挂死
      if (!gate(1)) return false;
      const local = new AbortController();
      const timer = setTimeout(() => local.abort(new Error('bench-probe-cancel')), 700);
      // 取消探针不继承重试：这里测的就是“中途取消能否及时收尾”。
      const result = await call({ messages: userText(CANCEL_PROMPT), maxTokens: 4000 }, { retry: 0, signal: local.signal });
      clearTimeout(timer);
      const cancelled = result.finish === 'aborted';
      const finishedEarly = result.ok && result.finish !== 'aborted';
      // 模型在 700ms 内就把 1..800 全输出完（finish:'stop'）不是“取消失败”，而是“还没轮到取消就正常结束”：
      // 记为 skipped（completed-before-abort），不计入优雅收尾率、也不标 ok:false，避免惩罚响应快的模型。
      if (finishedEarly) {
        emit({ suite: 'stability', metric: 'cancel', label: item.label, ...summarizeProbe(result, options), ok: true, skipped: 'completed-before-abort', note: '700ms 内已自然输出完毕，未进入取消阶段（跳过）' }, result.attempts ?? 1);
      } else {
        emit({ suite: 'stability', metric: 'cancel', label: item.label, ...summarizeProbe(result, options), ok: cancelled, note: cancelled ? '正确中止' : `收尾为 ${result.finish}` }, result.attempts ?? 1);
      }
    } else if (item.kind === 'effort') {
      // 声明能力 vs 实际：挑一个未声明的推理档位，看适配器是否照收（宿主在发 I/O 前按声明拒绝 => 通过）
      if (!gate(1)) return false;
      const unsupported = item.params.level;
      const result = await call({ messages: userText(EFFORT_PROMPT), maxTokens: 16, reasoningEffort: unsupported });
      const accepted = result.ok;
      emit({ suite: 'stability', metric: 'effort-honesty', label: item.label, ...summarizeProbe(result, options), ok: true, score: accepted || result.code === 'UNSUPPORTED_REASONING_EFFORT' ? 1 : 0,
        note: accepted ? `接受了未声明的档位 ${unsupported}（能力声明可能偏保守）` : result.code === 'UNSUPPORTED_REASONING_EFFORT' ? `按声明拒绝 ${unsupported}（声明与校验一致）` : `拒绝了 ${unsupported}：${result.code ?? result.finish}` }, result.attempts ?? 1);
    }
  }
  return true;
}
