#!/usr/bin/env node
/** 题目分析脚本（只读）：读取历史 run，输出难度/区分度/饱和度与 2PL 近似拟合 + 建议权重，供人工校准。 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { itemAnalysis, fit2PL } from '../lib/irt.js';

const rootDir = process.argv[2] || process.env.DSH_MODEL_BENCH_ROOT || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'model-bench');
const runsDir = join(rootDir, 'runs');
const runs = [];
const matrix = [];
if (existsSync(runsDir)) {
  for (const name of readdirSync(runsDir).filter((n) => n.endsWith('.json'))) {
    try { runs.push(JSON.parse(readFileSync(join(runsDir, name), 'utf8'))); } catch { /* skip */ }
  }
}
for (const run of runs) {
  for (const target of run?.targets ?? []) {
    const row = {}; let any = false;
    for (const c of target.capability?.caseStats ?? []) {
      const scores = (c.scores ?? []).filter(Number.isFinite);
      if (scores.length) { row[c.id] = scores.reduce((a, b) => a + b, 0) / scores.length; any = true; }
    }
    if (any) matrix.push(row);
  }
}
const analysis = itemAnalysis(runs);
console.log(JSON.stringify({
  root: rootDir, runs: runs.length, ...analysis,
  irt2pl: matrix.length ? fit2PL(matrix) : { items: [], theta: [] },
  note: '样本不足时 2PL 拟合仅作参考；建议权重=区分度裁剪到 [0.25,3]，饱和题（samples>=8 且 fullRate>=0.9）建议淘汰或降权',
}, null, 2));
