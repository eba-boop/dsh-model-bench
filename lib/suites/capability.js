/**
 * 能力套件：29 个确定性用例（判分函数在 lib/cases.js；代码类 10 题在 lib/code-cases.js，断言按 codeSeed 参数化）。plan() 只列启用的用例；
 * run() 按计划逐条发请求、判分（代码在 node:vm 沙箱里跑真实断言）。
 */
import { capabilityCases } from '../cases.js';
import { runCode } from '../sandbox.js';
import { extractCode, round, sleep } from '../util.js';
import { caseMaxTokens } from '../budget.js';
import { callOnce, route, userText, summarizeProbe, saveImage } from '../engine.js';

export const suite = 'capability';

export function plan(options) {
  return capabilityCases({ longContextChars: options.longContextChars, codeSeed: options.codeSeed })
    .filter((item) => item.kind !== 'vision' || options.vision)
    .map((item) => ({
      kind: item.kind ?? 'chat',
      label: item.id,
      calls: 1,
      // 视觉用例依赖宿主附件服务：服务不可用时该探针记 skipped 且不发请求，实际请求数会少 1。
      optional: item.kind === 'vision',
      probe: { case: item.id, group: item.group, weight: item.weight, ...(item.difficulty ? { difficulty: item.difficulty } : {}) },
      params: {},
    }));
}

function judge(item, result, probe) {
  if (!probe.ok) return { score: 0, note: `调用失败 ${probe.code ?? probe.finish}` };
  try {
    if (item.kind === 'code') {
      const executed = runCode(extractCode(result.text ?? ''), item.tests, { timeoutMs: 400 });
      if (!executed.ran) return { score: 0, note: '没有可执行代码' };
      if (executed.skipped) return { score: null, note: `未执行：${executed.skipped}` };
      let passed = executed.passed, total = executed.total;
      let note = `沙箱 ${executed.passed}/${executed.total}${executed.failures.length ? ' · ' + executed.failures[0] : ''}`;
      // 难度 hard 的性能断言（如 LRU 的 O(1)）单独跑一次沙箱：通过则算 1 个额外断言，超时/失败则整题按功能断言比例打折。
      if (item.perfTest) {
        const perf = runCode(extractCode(result.text ?? ''), [item.perfTest], { timeoutMs: 400 });
        total += 1;
        if (perf.passed === 1) passed += 1;
        note = `功能 ${executed.passed}/${executed.total}；${item.perfNote ?? '性能断言'}${perf.passed === 1 ? '通过' : '未通过'}`;
      }
      return { score: total ? passed / total : 0, note };
    }
    if (item.kind === 'tools') return item.gradeCalls(result.toolCalls ?? []);
    if (item.kind === 'vision') return item.grade(result.text ?? '');
    return item.grade(result.text ?? '', item.hidden ?? {});
  } catch (error) {
    return { score: 0, note: `判分异常 ${error?.message}` };
  }
}

export async function run(rt, items) {
  const { ctx, llm, target, meta, effort, options, signal, emit, gate } = rt;
  const cases = new Map(capabilityCases({ longContextChars: options.longContextChars, codeSeed: options.codeSeed }).map((item) => [item.id, item]));
  for (const item of items) {
    const definition = cases.get(item.label);
    if (!definition) continue;
    if (!gate(1)) return false;
    const difficulty = definition.difficulty ? { difficulty: definition.difficulty } : {};
    // 输出预算按模型是否声明思考档分级：声明了才放大到 capabilityMaxTokens（思考 token 计入 maxTokens）。
    const request = { messages: userText(definition.prompt), maxTokens: caseMaxTokens(definition, options, meta), temperature: 0 };
    if (definition.kind === 'tools') request.tools = definition.tools;
    if (definition.kind === 'vision') {
      const image = await saveImage(ctx, definition.id);
      if (!image) {
        emit({ suite: 'capability', case: definition.id, label: definition.id, group: definition.group, weight: definition.weight, ...difficulty, score: null, skipped: 'attachment-unavailable', note: '宿主附件服务不可用或该图片被拒' }, 0);
        continue;
      }
      request.messages = [{ role: 'user', content: [{ type: 'image', attachment: image }, { type: 'text', text: definition.prompt }] }];
    }
    const result = await callOnce(llm, route(target, effort, request), { timeoutMs: options.timeoutMs, signal });
    const probe = summarizeProbe(result, options);
    const verdict = judge(definition, result, probe);
    emit({ suite: 'capability', case: definition.id, label: definition.id, group: definition.group, weight: definition.weight, ...difficulty, ...probe, score: verdict.score === null ? null : round(verdict.score, 3), note: verdict.note });
    await sleep(options.gapMs, signal).catch(() => {});
  }
  return true;
}
