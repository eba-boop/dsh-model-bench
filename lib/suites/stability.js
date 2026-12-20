/**
 * 稳定性套件：JSON 重复精确率、小预算截断收尾、停止序列、流中取消、未声明档位校验。
 * 档位校验探针只在模型声明了档位且存在未声明档位时进入计划；声明未知（meta 为空）或未声明任何档位时不发。
 */
import { JSON_DISCIPLINE_PROMPT } from '../cases.js';
import { extractJson } from '../util.js';
import { jsonMaxTokens } from '../budget.js';
import { callOnce, route, userText, summarizeProbe } from '../engine.js';

export const suite = 'stability';

const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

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
  for (let i = 1; i <= repeats; i++) {
    items.push({ kind: 'json', label: `json#${i}`, calls: 1, probe: { metric: 'json-discipline' }, params: { repeat: i } });
  }
  items.push({ kind: 'truncate', label: 'truncate', calls: 1, probe: { metric: 'truncate' }, params: {} });
  items.push({ kind: 'stop', label: 'stop-seq', calls: 1, probe: { metric: 'stop-seq' }, params: {} });
  items.push({ kind: 'cancel', label: 'cancel-mid-stream', calls: 1, probe: { metric: 'cancel' }, params: {} });
  const probe = effortProbeLevel(meta);
  if (probe) items.push({ kind: 'effort', label: `effort:${probe.level}`, calls: 1, probe: { metric: 'effort-honesty' }, params: probe });
  return items;
}

export async function run(rt, items) {
  const { llm, target, meta, effort, options, signal, state, emit, gate, ask } = rt;
  const discipline = [];
  if (state.targets?.[target.key]) state.targets[target.key].discipline = discipline;

  for (const item of items) {
    if (item.kind === 'json') {
      if (!gate(1)) return false;
      // 重复取样测的是“同一指令下结构是否稳定”，不是截断（由 truncate 探针单独测）；
      // 输出预算按是否声明思考档分级，声明了思考档的模型才给足推理预算，避免正文被推理耗尽。
      const result = await callOnce(llm, route(target, effort, { messages: userText(JSON_DISCIPLINE_PROMPT), maxTokens: jsonMaxTokens(options, meta), temperature: 0 }), { timeoutMs: options.timeoutMs, signal });
      const probe = summarizeProbe(result, options);
      const parsed = extractJson(probe.text ?? '');
      const exact = parsed.ok && parsed.value?.state === 'ok' && JSON.stringify(parsed.value?.items) === '[1,2,3]';
      discipline.push({ ok: probe.ok, exact, empty: !(probe.text || '').length, ms: probe.ms, code: probe.code });
      emit({ suite: 'stability', metric: 'json-discipline', label: item.label, ...probe, score: exact ? 1 : 0, note: exact ? '完全一致' : parsed.ok ? '可解析但不精确' : '解析失败' });
    } else if (item.kind === 'truncate') {
      // 截断行为：小 maxTokens 必须给出 max-tokens 收尾
      const probe = await ask(item, { messages: userText('请写一篇至少 600 字的说明文，主题是城市排水系统。'), maxTokens: 24 });
      if (!probe) return false;
    } else if (item.kind === 'stop') {
      // 停止序列：模型应在 ### 前停下。适配器不支持该选项时记为 skipped，不算模型失败。
      const probe = await ask(item, { messages: userText('输出 ABC，然后输出 ###，然后输出 XYZ。'), stop: ['###'], maxTokens: 64 });
      if (!probe) return false;
      if (probe.finish === 'error' && probe.code === 'UNSUPPORTED_OPTION') {
        probe.skipped = 'adapter-unsupported-stop'; probe.ok = true; probe.note = '宿主适配器不支持 stop 参数，已跳过';
      }
    } else if (item.kind === 'cancel') {
      // 中途取消：应当以 aborted 收尾而不是挂死
      if (!gate(1)) return false;
      const local = new AbortController();
      const timer = setTimeout(() => local.abort(new Error('bench-probe-cancel')), 700);
      const result = await callOnce(llm, route(target, effort, { messages: userText('把 1 到 800 的整数逐个输出，空格分隔，不要解释。'), maxTokens: 4000 }), { timeoutMs: options.timeoutMs, signal: local.signal });
      clearTimeout(timer);
      const cancelled = result.finish === 'aborted';
      emit({ suite: 'stability', metric: 'cancel', label: item.label, ...summarizeProbe(result, options), ok: cancelled, note: cancelled ? '正确中止' : `收尾为 ${result.finish}` });
    } else if (item.kind === 'effort') {
      // 声明能力 vs 实际：挑一个未声明的推理档位，看适配器是否照收（宿主在发 I/O 前按声明拒绝 => 通过）
      if (!gate(1)) return false;
      const unsupported = item.params.level;
      const result = await callOnce(llm, route(target, unsupported, { messages: userText('只回答：好'), maxTokens: 16 }), { timeoutMs: options.timeoutMs, signal });
      const accepted = result.ok;
      emit({ suite: 'stability', metric: 'effort-honesty', label: item.label, ...summarizeProbe(result, options), ok: true, score: accepted || result.code === 'UNSUPPORTED_REASONING_EFFORT' ? 1 : 0,
        note: accepted ? `接受了未声明的档位 ${unsupported}（能力声明可能偏保守）` : result.code === 'UNSUPPORTED_REASONING_EFFORT' ? `按声明拒绝 ${unsupported}（声明与校验一致）` : `拒绝了 ${unsupported}：${result.code ?? result.finish}` });
    }
  }
  return true;
}
