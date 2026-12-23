#!/usr/bin/env node
/**
 * 阈值标定辅助（只读）：读取历史 run，输出能力分/综合分的分位数，供人工调整 A/B/C/D 阈值参考。
 * 不修改代码或历史记录。用法：node scripts/calibrate-grades.mjs [rootDir]
 * rootDir 默认取 DSH_MODEL_BENCH_ROOT 或 $DSH_HOME/model-bench。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const rootDir = process.argv[2]
  || process.env.DSH_MODEL_BENCH_ROOT
  || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'model-bench');
const runsDir = join(rootDir, 'runs');

function quantile(sorted, p) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos); const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const round = (v) => (v == null ? null : Math.round(v * 10) / 10);

if (!existsSync(runsDir)) {
  console.log(JSON.stringify({ root: rootDir, samples: 0, note: 'runs 目录不存在（尚未跑过评测）' }, null, 2));
  process.exit(0);
}
const caps = []; const overalls = [];
for (const name of readdirSync(runsDir).filter((n) => n.endsWith('.json'))) {
  let run;
  try { run = JSON.parse(readFileSync(join(runsDir, name), 'utf8')); } catch { continue; }
  if (!run || run.status !== 'done' || run.retryOf) continue;
  for (const target of Array.isArray(run.targets) ? run.targets : []) {
    if (target.status && target.status !== 'done') continue;
    if (Number.isFinite(target.axes?.capability ?? target.capability?.score)) caps.push(target.axes?.capability ?? target.capability?.score);
    if (Number.isFinite(target.axes?.overall)) overalls.push(target.axes.overall);
  }
}
caps.sort((a, b) => a - b); overalls.sort((a, b) => a - b);
const summary = (list) => (list.length ? {
  n: list.length, min: round(list[0]), p25: round(quantile(list, 0.25)), p50: round(quantile(list, 0.5)),
  p75: round(quantile(list, 0.75)), p90: round(quantile(list, 0.9)), max: round(list[list.length - 1]),
} : { n: 0 });
console.log(JSON.stringify({
  root: rootDir,
  capabilityScore: summary(caps),
  overallScore: summary(overalls),
  suggestedThresholds: overalls.length >= 8 ? {
    note: '仅作参考：按历史综合分分布取 P75/P50/P25 对应 A/B/C，需人工复核并升 scoreProfile',
    A: round(quantile(overalls, 0.75)), B: round(quantile(overalls, 0.5)), C: round(quantile(overalls, 0.25)),
  } : { note: `样本 ${overalls.length} 个，少于 8 个，不建议标定阈值` },
}, null, 2));
