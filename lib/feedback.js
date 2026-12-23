/**
 * 任务适配反馈（P2 本地闭环）：用户对推荐任务“采纳/纠正”的记录落盘到 <root>/feedback.json（不联网、不含模型输出）。
 * summarizeFeedback 给出整体一致率与按任务类型的采纳率，用于后续标定 FIT_TASKS。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function benchmarkRoot(env = process.env) {
  return env.DSH_MODEL_BENCH_ROOT || join(env.DSH_HOME || join(homedir(), '.dsh'), 'model-bench');
}
export function feedbackPath(env = process.env) {
  return join(benchmarkRoot(env), 'feedback.json');
}

export function readFeedback(env = process.env) {
  const file = feedbackPath(env);
  if (!existsSync(file)) return [];
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}

export function recordFeedback(env, body = {}, now = new Date()) {
  const vote = ['adopt', 'correct'].includes(body?.vote) ? body.vote : null;
  if (!vote) throw Object.assign(new Error('vote 必须是 adopt 或 correct'), { status: 400 });
  const recommendedTask = typeof body.recommendedTask === 'string' ? body.recommendedTask.slice(0, 80) : null;
  const actualTask = typeof body.actualTask === 'string' ? body.actualTask.slice(0, 80) : null;
  const entry = {
    runId: typeof body.runId === 'string' ? body.runId.slice(0, 100) : null,
    targetKey: typeof body.targetKey === 'string' ? body.targetKey.slice(0, 200) : null,
    recommendedTask, actualTask, vote, at: now.toISOString(),
  };
  const list = readFeedback(env);
  list.push(entry);
  const capped = list.slice(-500);
  const file = feedbackPath(env);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(capped, null, 1), 'utf8');
  return { ok: true, entry, total: capped.length };
}

export function summarizeFeedback(entries = []) {
  const list = Array.isArray(entries) ? entries : [];
  const withTasks = list.filter((row) => row && row.recommendedTask && row.actualTask);
  const agreed = withTasks.filter((row) => row.recommendedTask === row.actualTask).length;
  const adopt = list.filter((row) => row?.vote === 'adopt').length;
  const byTask = {};
  for (const row of list) {
    const task = row?.recommendedTask ?? 'unknown';
    const bucket = (byTask[task] ??= { total: 0, adopt: 0, correct: 0, agreed: 0, compared: 0 });
    bucket.total += 1;
    if (row.vote === 'adopt') bucket.adopt += 1;
    if (row.vote === 'correct') bucket.correct += 1;
    if (row.recommendedTask && row.actualTask) {
      bucket.compared += 1;
      if (row.recommendedTask === row.actualTask) bucket.agreed += 1;
    }
  }
  for (const bucket of Object.values(byTask)) {
    bucket.adoptionRate = bucket.total ? Math.round((bucket.adopt / bucket.total) * 1000) / 1000 : null;
    bucket.agreementRate = bucket.compared ? Math.round((bucket.agreed / bucket.compared) * 1000) / 1000 : null;
  }
  return {
    total: list.length,
    compared: withTasks.length,
    agreed,
    agreementRate: withTasks.length ? Math.round((agreed / withTasks.length) * 1000) / 1000 : null,
    adoptionRate: list.length ? Math.round((adopt / list.length) * 1000) / 1000 : null,
    byTask,
  };
}
