#!/usr/bin/env node
/**
 * Official runner 调度 CLI（离线骨架）：
 *   node runner/official-runner.mjs --models alpha::alpha/fast,beta::beta/slow --canary alpha::alpha/fast --days 3 --out runs/schedule.json
 * 输出 3 时段 × 3 天配对排程与无重试/显式参数说明；真实模型调用需宿主 DSH ctx，本脚本仅生成排程与 JSONL 规范，
 * 不自动调用 provider，避免在无授权环境消耗 token。
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildSchedule } from '../lib/runner-schedule.js';
const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const models = (opt('--models', '')).split(',').map((s) => s.trim()).filter(Boolean);
if (!models.length) { console.error('usage: --models p::m,p2::m2 [--canary p::m] [--days 3] [--out file]'); process.exit(2); }
const schedule = buildSchedule(models, { days: Number(opt('--days', 3)) || 3, canary: opt('--canary') });
const out = opt('--out', 'runs/schedule.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ protocol: 'bench-spec-v1', official: { retries: 0, temperature: 0, explicitEffort: true, slotsPerDay: 3, days: Number(opt('--days', 3)) || 3 }, schedule }, null, 2));
console.log(`wrote ${out} (${schedule.length} runs)`);
