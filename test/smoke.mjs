/**
 * 离线自测：用假的 ctx.llm 走完整评测引擎（不联网、不写真实 profile），验证：目录解析、计时、判分、代码沙箱、落盘与汇总。
 * 运行：node test/smoke.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

import { createRunner, plannedProbes, resolveOptions } from '../lib/run.js';
import { RunStore, toCsv } from '../lib/store.js';
import { benefit } from './fake-llm.mjs';

const root = mkdtempSync(join(tmpdir(), 'model-bench-test-'));
process.env.DSH_MODEL_BENCH_ROOT = root;

const TEST_CODE_SEED = 20261222;
const fake = benefit({ codeSeed: TEST_CODE_SEED });
const ctx = { llm: fake.llm, get: (key) => (key === 'webServer' ? undefined : undefined) };
const store = new RunStore(process.env, { keepRuns: 5 });
const runner = createRunner(ctx, store);

// 1. 目录
const catalog = await runner.catalog();
assert.equal(catalog.providers.length, 2, 'providers');
assert.equal(catalog.rows.length, 2, 'rows');
assert.equal(catalog.rows[0].channel, 'alpha');
assert.deepEqual(catalog.rows[0].declared.efforts, ['low', 'high']);
console.log('catalog ok:', catalog.rows.map((r) => `${r.provider}/${r.model} ctx=${r.declared.contextWidth ?? r.declared.contextWindow}`).join(', '));

// 2. 计划数与选项
const options = resolveOptions({ repeats: 1, stabilityRepeats: 2, burst: 2, suites: ['perf', 'capability', 'stability'] });
assert.equal(options.burst, 2);
const planned = plannedProbes(options);
console.log('planned probes per target:', planned);
assert.ok(planned > 30, 'planned should be > 30');

// 3. 完整跑一轮（小参数）
const started = await runner.start({
  targets: [
    { provider: 'alpha', model: 'alpha/fast' },
    { provider: 'beta', model: 'beta/slow' },
  ],
  options: { repeats: 1, stabilityRepeats: 2, burst: 2, gapMs: 0, timeoutMs: 8000, budgetRequests: 200, longContextChars: 4000, codeSeed: TEST_CODE_SEED },
});
const id = started.id;
let run = null;
for (let i = 0; i < 400; i++) {
  run = runner.get(id);
  if (run && run.status !== 'running' && run.status !== 'cancelling') break;
  await new Promise((r) => setTimeout(r, 50));
}
assert.ok(run, 'run exists');
assert.equal(run.status, 'done', `status ${run.status}; issues=${JSON.stringify(run.issues)}`);
console.log('run done:', id, 'calls=', run.counts.calls, 'tokens=', run.counts.tokensIn, '/', run.counts.tokensOut);

for (const target of run.targets) {
  console.log(`\n== ${target.label} (${target.provider}/${target.model}) status=${target.status} done=${target.done}/${target.total}`);
  console.log('  axes:', JSON.stringify(target.axes), 'grade', target.grade);
  console.log('  perf:', JSON.stringify(target.perf));
  console.log('  capability:', JSON.stringify(target.capability?.score), 'stability:', JSON.stringify(target.stability));
  for (const probe of target.probes) {
    if (probe.suite === 'perf') {
      if (probe.metric === 'prefill' || probe.metric === 'decode' || probe.metric === 'burst') continue;
    }
    console.log(`   [${probe.suite}] ${probe.label ?? probe.case} ok=${probe.ok} score=${probe.score ?? ''} ms=${probe.ms} note=${probe.note ?? probe.error ?? ''}`);
  }
}
assert.equal(run.targets.length, 2);
assert.ok(run.targets.every((t) => t.status === 'done'), 'both targets done');
assert.ok(run.summary, 'summary exists');
assert.ok(Array.isArray(run.summary.rank) && run.summary.rank.length === 2, 'rank list');
assert.ok(run.targets.every((t) => t.axes && t.axes.overall != null), 'axes present');

// 4. 落盘与导出
const reloaded = store.load(id);
assert.ok(reloaded, 'reloaded from disk');
assert.equal(reloaded.status, 'done');
const csv = toCsv(reloaded);
assert.ok(csv.split('\r\n').length > 10, 'csv rows');
console.log('\ncsv head:\n' + csv.split('\r\n').slice(0, 3).join('\n'));
console.log('\nindex rows:', store.list().length);

// 5. 运行中取消：应尽快结束并标记 cancelled
const second = await runner.start({
  targets: [{ provider: 'beta', model: 'beta/slow' }],
  options: { repeats: 1, stabilityRepeats: 2, burst: 2, gapMs: 10, timeoutMs: 8000, budgetRequests: 200, longContextChars: 4000, codeSeed: TEST_CODE_SEED },
});
await new Promise((r) => setTimeout(r, 120));
runner.cancel(second.id);
let cancelled = null;
for (let i = 0; i < 200; i++) {
  cancelled = runner.get(second.id);
  if (cancelled && cancelled.status !== 'running' && cancelled.status !== 'cancelling') break;
  await new Promise((r) => setTimeout(r, 50));
}
console.log('cancel status:', cancelled.status, 'calls so far', cancelled.counts.calls);
assert.ok(['cancelled', 'done'].includes(cancelled.status), `cancelled status ${cancelled.status}`);

rmSync(root, { recursive: true, force: true });
console.log('\nALL OK');
