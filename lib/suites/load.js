/**
 * 可选负载与限流套件（默认关闭）：按 options.loadConcurrency（1–16）路并发、options.loadWaves（1–10）波发起短请求，
 * 记录每波时间序列、成功/错误码分布、P50/P95/P99 延迟与吞吐随时间变化；真实错误码（429/5xx/timeout）会如实进入错误分布。
 * 只作为负载观察，不参与能力/速度/稳定性总分。
 */
import { percentile, round } from '../util.js';
import { userText, summarizeProbe } from '../engine.js';
import { textRequestEstimate } from '../estimate.js';
import { applyAssessment, classifyMany } from '../failure.js';
import { loadOutputTokens } from '../budget.js';

export const suite = 'load';
const PROMPT = '请只回复“OK”。';

export function plan(options, meta = null) {
  const concurrency = Math.max(1, Math.min(16, Number(options.loadConcurrency) || 8));
  const waves = Math.max(1, Math.min(10, Number(options.loadWaves) || 3));
  const tokens = loadOutputTokens(options, meta);
  return [{
    kind: 'load', label: `load c${concurrency} × ${waves} waves`, calls: concurrency * waves,
    probe: { metric: 'load', concurrency, waves }, params: { concurrency, waves },
    estimate: textRequestEstimate(PROMPT, tokens).inputTokens
      ? { inputTokens: textRequestEstimate(PROMPT, tokens).inputTokens * concurrency * waves, outputCapTokens: tokens * concurrency * waves }
      : { inputTokens: 0, outputCapTokens: 0 },
  }];
}

export async function run(rt, items) {
  const { options, meta, signal, gate, emit, callBudget } = rt;
  for (const item of items) {
    if (!gate(item.calls)) return signal?.aborted ? false : true;
    const concurrency = item.params?.concurrency ?? 8;
    const waves = item.params?.waves ?? 3;
    const settledAll = [];
    const waveRows = [];
    const startedAt = Date.now();
    for (let w = 0; w < waves; w += 1) {
      if (signal?.aborted) break;
      const waveStart = Date.now();
      const batch = await Promise.all(Array.from({ length: concurrency }, async () => summarizeProbe(
        await callBudget({ messages: userText(PROMPT), maxTokens: loadOutputTokens(options, meta), temperature: 0 }), options)));
      settledAll.push(...batch);
      const okRows = batch.filter((row) => row.ok);
      const badRows = batch.filter((row) => !row.ok);
      const latency = batch.map((row) => row.ms).filter(Number.isFinite).sort((a, b) => a - b);
      waveRows.push({
        wave: w + 1,
        offsetMs: waveStart - startedAt,
        requests: batch.length,
        ok: okRows.length,
        failed: badRows.length,
        errorCodes: [...new Set(badRows.map((row) => row.code ?? row.finish ?? 'error'))],
        latencyMs: { p50: round(percentile(latency, 0.5), 0), p95: round(percentile(latency, 0.95), 0), p99: round(percentile(latency, 0.99), 0) },
        avgTps: okRows.length ? round(okRows.reduce((sum, row) => sum + (row.tps ?? 0), 0) / okRows.length, 1) : null,
      });
    }
    const okAll = settledAll.filter((row) => row.ok);
    const badAll = settledAll.filter((row) => !row.ok);
    const latencyAll = settledAll.map((row) => row.ms).filter(Number.isFinite).sort((a, b) => a - b);
    const errorCodes = [...new Set(badAll.map((row) => row.code ?? row.finish ?? 'error'))];
    const rate = settledAll.length ? okAll.length / settledAll.length : 0;
    const sum = (key) => settledAll.reduce((acc, row) => acc + (row[key] ?? 0), 0);
    const p = (q) => round(percentile(latencyAll, q), 0);
    const aggregate = {
      suite: 'load', metric: 'load', label: item.label,
      ok: rate === 1,
      score: round(rate, 3),
      note: `${waves} 波 × ${concurrency} 并发：成功 ${okAll.length}/${settledAll.length}；错误 ${errorCodes.join('/') || '无'}；P50/P95/P99 ${p(0.5)}/${p(0.95)}/${p(0.99)} ms`,
      why: `负载观察：${waves} 波 × ${concurrency} 并发，成功率 ${(rate * 100).toFixed(1)}%`,
      parts: { successRate: round(rate, 3) },
      load: {
        concurrency, waves, totalRequests: settledAll.length, success: okAll.length, failed: badAll.length, errorCodes,
        latency: { p50: p(0.5), p95: p(0.95), p99: p(0.99) },
        avgTps: okAll.length ? round(okAll.reduce((acc, row) => acc + (row.tps ?? 0), 0) / okAll.length, 1) : null,
        waveSeries: waveRows,
      },
      ms: sum('ms'), ttftMs: settledAll[0]?.ttftMs ?? null, chunks: sum('chunks'),
      inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), cacheReadTokens: sum('cacheReadTokens'), cacheWriteTokens: sum('cacheWriteTokens'),
      reasoningTokens: sum('reasoningTokens'), attempts: sum('attempts'), finish: badAll.length ? (badAll[0].finish ?? 'error') : 'stop',
      code: badAll[0]?.code ?? null,
    };
    // 聚合按子请求分类：全成功 none；有运行期失败则 invalidating（不能因为只占 1 个聚合探针就被忽视）。
    const failed = badAll.find((row) => row.failureClass && row.failureClass !== 'none' && row.failureClass !== 'skipped');
    applyAssessment(aggregate, classifyMany(settledAll));
    if (failed) { aggregate.code = failed.code ?? aggregate.code; aggregate.finish = failed.finish ?? aggregate.finish; aggregate.status = failed.status ?? null; }
    const budgetRetried = settledAll.find((row) => row.budgetRetried === true);
    if (budgetRetried) { aggregate.budgetRetried = true; aggregate.budgetRetry = budgetRetried.budgetRetry ?? null; }
    emit(aggregate, settledAll.reduce((acc, row) => acc + Math.max(1, row.attempts ?? 1), 0));
  }
  return true;
}
