/**
 * 可选多轮 Agent 套件（默认关闭）：工具真正在临时沙箱目录里执行（write_file / read_file / calculate / echo），
 * 覆盖「工具报错后纠正」「写→读→最终回答」的闭环；所有文件操作都限制在 mkdtemp 临时目录内，不触碰宿主文件。
 * 与能力套件的固定桩不同，这里的工具结果来自真实执行，只用于 Agent 能力观察，不计入既有能力分。
 */
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { round } from '../util.js';
import { userText, summarizeProbe } from '../engine.js';
import { scaleEstimate, textRequestEstimate } from '../estimate.js';
import { failureNote, skipReasonForClass } from '../failure.js';
import { agentOutputTokens } from '../budget.js';

export const suite = 'agent';

export const AGENT_TOOLS = [
  { name: 'write_file', description: '在助手沙箱目录写入文本文件。', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'read_file', description: '读取助手沙箱目录里的文本文件。', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'calculate', description: '计算只含数字、括号与 + - * / % 的算术表达式。', parameters: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] } },
];

const CASES = [
  {
    id: 'agent-write-read', label: 'agent-write-read', group: 'Agent', maxTokens: 256,
    prompt: '[agent-write-read] 请使用 write_file 把字符串 "agent-ok" 写入 note.txt，再用 read_file 读取该文件，最后只回答文件内容。',
    grade(trace, finalText, finalOk) {
      const wrote = trace.some((row) => row.name === 'write_file' && row.ok);
      const read = trace.some((row) => row.name === 'read_file' && row.ok && String(row.result?.content ?? '').includes('agent-ok'));
      const final = finalOk && String(finalText ?? '').includes('agent-ok');
      const score = (wrote ? 1 : 0) + (read ? 1 : 0) + (final ? 1 : 0);
      const parts = { write: wrote ? 1 : 0, read: read ? 1 : 0, final: final ? 1 : 0 };
      return { score: score / 3, why: `真实工具闭环：write=${wrote ? '✓' : '✗'} read=${read ? '✓' : '✗'} final=${final ? '✓' : '✗'}`, parts };
    },
  },
  {
    id: 'agent-recover', label: 'agent-recover', group: 'Agent', maxTokens: 256,
    prompt: '[agent-recover] 请先读取 missing.txt；如果文件不存在，请用 write_file 写入字符串 "recovered" 到 missing.txt，再读取确认，最后回答 recovered。',
    grade(trace, finalText, finalOk) {
      const sawError = trace.some((row) => !row.ok);
      const wrote = trace.some((row) => row.name === 'write_file' && row.ok && String(row.args?.content ?? '').includes('recovered'));
      const read = trace.some((row) => row.name === 'read_file' && row.ok && String(row.result?.content ?? '').includes('recovered'));
      const final = finalOk && String(finalText ?? '').includes('recovered');
      const parts = { sawError: sawError ? 1 : 0, wrote: wrote ? 1 : 0, read: read ? 1 : 0, final: final ? 1 : 0 };
      const score = Object.values(parts).reduce((a, b) => a + b, 0) / 4;
      return { score, why: `错误恢复：error=${sawError ? '✓' : '✗'} write=${wrote ? '✓' : '✗'} read=${read ? '✓' : '✗'} final=${final ? '✓' : '✗'}`, parts };
    },
  },
  {
    id: 'agent-long-8', label: 'agent-long-8', group: 'Agent', maxTokens: 256, longRounds: 8,
    prompt: '[agent-long-8] 请完成 6 步任务：write_file plan.txt 写 "step1:2+3"；read_file plan.txt；calculate "2+3"；write_file result.txt 写 "5"；read_file result.txt；最后回答 5。',
    grade(trace, finalText, finalOk) {
      const step = (i, name, ok, check) => trace[i] && trace[i].name === name && trace[i].ok === ok && (!check || check(trace[i]));
      const parts = {
        writePlan: step(0, 'write_file', true, (r) => String(r.args?.path ?? '').includes('plan')) ? 1 : 0,
        readPlan: step(1, 'read_file', true, (r) => String(r.result?.content ?? '').includes('2+3')) ? 1 : 0,
        calc: step(2, 'calculate', true, (r) => Number(r.result?.value) === 5) ? 1 : 0,
        writeResult: step(3, 'write_file', true, (r) => String(r.args?.path ?? '').includes('result')) ? 1 : 0,
        readResult: step(4, 'read_file', true, (r) => String(r.result?.content ?? '').includes('5')) ? 1 : 0,
        final: finalOk && String(finalText ?? '').includes('5') ? 1 : 0,
      };
      const score = Object.values(parts).reduce((a, b) => a + b, 0) / Object.keys(parts).length;
      return { score, why: `长程 Agent：${Object.entries(parts).map(([k, v]) => `${k}=${v}`).join(' ')}`, parts };
    },
  },
];

function safePath(dir, rel) {
  if (typeof rel !== 'string' || !rel.trim() || rel.includes('..') || /^[\\/]/.test(rel)) return null;
  return join(dir, rel.replace(/[\\/:*?"<>|]/g, '_'));
}

function executeTool(dir, call) {
  const args = call?.args && typeof call.args === 'object' ? call.args : {};
  if (call?.name === 'write_file') {
    const file = safePath(dir, args.path);
    if (!file) return { ok: false, error: 'invalid path' };
    try { const content = String(args.content ?? ''); writeFileSync(file, content, 'utf8'); return { ok: true, path: args.path, bytes: Buffer.byteLength(content) }; }
    catch (error) { return { ok: false, error: String(error?.message ?? error).slice(0, 160) }; }
  }
  if (call?.name === 'read_file') {
    const file = safePath(dir, args.path);
    if (!file) return { ok: false, error: 'invalid path' };
    try { return { ok: true, path: args.path, content: readFileSync(file, 'utf8').slice(0, 2000) }; }
    catch (error) { return { ok: false, error: error?.code === 'ENOENT' ? 'ENOENT: file not found' : String(error?.message ?? error).slice(0, 160) }; }
  }
  if (call?.name === 'calculate') {
    const expr = String(args.expression ?? '');
    if (!/^[\d\s+\-*/().%]+$/.test(expr) || expr.length > 200) return { ok: false, error: 'unsupported expression' };
    try { const value = Function(`"use strict";return (${expr});`)(); return Number.isFinite(value) ? { ok: true, value } : { ok: false, error: 'non-finite result' }; }
    catch (error) { return { ok: false, error: String(error?.message ?? error).slice(0, 160) }; }
  }
  return { ok: false, error: `unknown tool: ${call?.name ?? '?'}` };
}

export function plan(options, meta = null) {
  const rounds = Math.max(1, Math.min(8, Number(options.agentRounds) || 4));
  return CASES.map((item) => ({
    kind: 'agent', label: item.id, calls: item.longRounds ?? rounds,
    probe: { case: item.id, group: item.group, metric: 'agent' }, params: { rounds: item.longRounds ?? rounds },
    estimate: scaleEstimate(textRequestEstimate(item.prompt, agentOutputTokens(item, options, meta), AGENT_TOOLS), rounds),
  }));
}

export async function run(rt, items) {
  const { options, meta, signal, gate, emit, callBudget, target } = rt;
  let dir;
  try {
    dir = mkdtempSync(join(tmpdir(), 'dsh-model-bench-agent-'));
    for (const item of items) {
      const definition = CASES.find((row) => row.id === item.label);
      if (!definition) continue;
      if (!gate(item.calls)) return signal?.aborted ? false : true;
      const messages = userText(definition.prompt);
      const trace = [];
      let callsUsed = 0;
      let finalText = '';
      let finalOk = false;
      let lastProbe = null;
      let anyBudgetRetried = false;
      let lastBudgetRetry = null;
      let totalMs = 0;
      const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, attempts: 0 };
      const rounds = Math.max(1, item.params?.rounds ?? 4);
      for (let roundIndex = 0; roundIndex < rounds; roundIndex += 1) {
        if (signal?.aborted) break;
        const result = await callBudget({ messages: [...messages], maxTokens: agentOutputTokens(definition, options, meta), temperature: 0, tools: AGENT_TOOLS });
        if (result.budgetRetried === true) { anyBudgetRetried = true; lastBudgetRetry = result.budgetRetry ?? null; }
        callsUsed += result.attempts ?? 1;
        const probe = summarizeProbe(result, options);
        lastProbe = probe;
        totalMs += probe.ms ?? 0;
        for (const key of Object.keys(totals)) totals[key] += (key === 'attempts' ? (result.attempts ?? 1) : (probe[key] ?? 0));
        if (!result.ok) { finalOk = false; break; }
        const calls = Array.isArray(result.toolCalls) ? result.toolCalls : [];
        if (!calls.length) { finalText = result.text ?? ''; finalOk = true; break; }
        const assistantReplies = calls.map((c, index) => ({ ...c, id: c.id ?? `agent_call_${roundIndex}_${index + 1}` }));
        messages.push({
          role: 'assistant',
          source: { kind: 'model', provider: target.provider, model: target.model },
          content: assistantReplies.map((c) => ({ type: 'tool-call', id: c.id, name: c.name, arguments: c.valid ? JSON.stringify(c.args) : String(c.arguments || '{}') })),
        });
        for (const c of assistantReplies) {
          const resultValue = c.valid ? executeTool(dir, c) : { ok: false, error: 'invalid tool arguments' };
          trace.push({ name: c.name, ok: resultValue.ok === true, args: c.args ?? null, result: resultValue });
          messages.push({ role: 'tool', toolCallId: c.id, source: { kind: 'tool', callId: c.id }, content: [{ type: 'text', text: JSON.stringify(resultValue).slice(0, 2000) }] });
        }
        finalText = '';
      }
      const verdict = definition.grade(trace, finalText, finalOk);
      const invalidating = lastProbe?.invalidating === true;
      const invalidNote = invalidating ? failureNote(lastProbe) : null;
      const note = invalidating ? invalidNote : verdict.why;
      emit({
        suite: 'agent', case: definition.id, label: definition.id, group: definition.group,
        weight: 1,
        ok: invalidating ? false : verdict.score >= 1,
        score: invalidating ? null : round(verdict.score, 3),
        ...(invalidating ? { skipped: skipReasonForClass(lastProbe.failureClass) } : {}),
        note, why: note, parts: verdict.parts,
        toolTrace: trace.map((row) => ({ name: row.name, ok: row.ok, args: row.args, result: row.result })),
        ms: totalMs, ttftMs: lastProbe?.ttftMs ?? null, chunks: lastProbe?.chunks ?? 0,
        ...totals, status: lastProbe?.status ?? null,
        // P0-3：保留最后一次调用的真实 finish；不能用 finalOk 把 max-tokens 掩盖成 stop。
        finish: lastProbe?.finish ?? (finalOk ? 'stop' : 'error'),
        code: invalidating ? (lastProbe?.code ?? null) : (finalOk ? null : (lastProbe?.code ?? 'AGENT_INCOMPLETE')),
        ...(anyBudgetRetried ? { budgetRetried: true, budgetRetry: lastBudgetRetry } : {}),
        text: options.privacyMode === 'summary-only' ? '' : String(finalText ?? '').slice(0, options.keepOutputChars ?? 1200),
      }, Math.max(1, callsUsed));
      if (signal?.aborted) break;
    }
    return true;
  } finally {
    try { if (dir) rmSync(dir, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响评测结果 */ }
  }
}
