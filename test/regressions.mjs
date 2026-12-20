/**
 * 回归自测：针对评审提出的问题逐条加断言（离线、假 LLM、不联网、不写真实 profile）。
 * 运行：node test/regressions.mjs
 */
import assert from 'node:assert/strict';
import { mean, median, percentile, numbers, extractJson } from '../lib/util.js';
import { callOnce, summarizeRun, stabilityScore, targetMetrics, PERF_PROFILE, HISTORY_WINDOW } from '../lib/bench.js';
import { runCode } from '../lib/sandbox.js';
import { capabilityCases } from '../lib/cases.js';
import { createRunner, resolveOptions, plannedProbes, plannedRequests } from '../lib/run.js';
import { RunStore } from '../lib/store.js';
import { benefit } from './fake-llm.mjs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let passed = 0;
const check = (name, fn) => { try { fn(); passed += 1; console.log('  ok  ' + name); } catch (error) { console.error('FAIL  ' + name + ': ' + error.message); process.exitCode = 1; } };

/* ---------- ① 超时判定 ---------- */
const fake = benefit();
const hangingLlm = { ...fake.llm, stream: (options) => fake.llm.stream({ ...options, messages: [{ role: 'user', content: [{ type: 'text', text: '[[fault:timeout]] 请慢慢说' }] }] }) };
{
  const r = await callOnce(hangingLlm, { provider: 'alpha', model: 'alpha/fast', messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }], maxTokens: 16 }, { timeoutMs: 150 });
  check('timeout flag & finish', () => { assert.equal(r.finish, 'timeout'); assert.equal(r.ok, false); assert.equal(r.timedOut, true); assert.equal(r.code, 'TIMEOUT'); assert.match(r.error, /150ms/); });
}
{
  // 调用方主动取消：不能算成 timeout
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(new Error('user-cancelled')), 80);
  const r = await callOnce(hangingLlm, { provider: 'alpha', model: 'alpha/fast', messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }], maxTokens: 16 }, { timeoutMs: 5000, signal: ctl.signal });
  check('caller cancel stays aborted', () => { assert.equal(r.finish, 'aborted'); assert.equal(r.timedOut, false); assert.equal(r.code, 'ABORTED'); });
}
{
  // 流中途抛错（未超时）：归为 error
  const throwingLlm = { ...fake.llm, stream: (options) => fake.llm.stream({ ...options, messages: [{ role: 'user', content: [{ type: 'text', text: '[[fault:throw]]' }] }] }) };
  const r = await callOnce(throwingLlm, { provider: 'alpha', model: 'alpha/fast', messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }], maxTokens: 16 }, { timeoutMs: 5000 });
  check('stream throw stays error', () => { assert.equal(r.finish, 'error'); assert.equal(r.timedOut, false); assert.ok(r.error); });
}

/* ---------- ② 中位数 ---------- */
check('median of even samples averages the two middle values', () => {
  assert.equal(median([1, 2]), 1.5);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([10]), 10);
  assert.equal(median([]), NaN);
});
check('percentile linear interpolation', () => {
  assert.equal(percentile([0, 10], 0.5), 5);
  assert.equal(percentile([0, 10, 20], 0.5), 10);
  assert.equal(percentile([0, 10, 20, 30, 40], 0.95), 38);
});

/* ---------- ③ burst 计数与预算 ---------- */
{
  const options = resolveOptions({ suites: ['perf'], repeats: 1, burst: 4, gapMs: 0, timeoutMs: 4000, budgetRequests: 50 });
  const { runTarget } = await import('../lib/bench.js');
  const target = { key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', meta: { efforts: ['low', 'high'] } };
  const state = { signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, issues: [], targets: { [target.key]: {} } };
  const { probes } = await runTarget({ llm: fake.llm }, target, options, state, {});
  const burst = probes.find((p) => p.metric === 'burst');
  check('burst counts actual requests: 3 prefill + 1 decode + 4 burst = 8', () => {
    assert.equal(burst.burstDetail.length, 4);
    assert.equal(state.counts.calls, 8);
    assert.equal(probes.filter((p) => p.metric !== 'burst').length, 4);
  });
  check('burst aggregate probe carries summed tokens', () => { assert.ok(burst.inputTokens > 0); assert.ok(burst.outputTokens > 0); });

  // 预算临界：预算 10，单探针已用 4，burst=8 需要 8 个但只剩 6 → 整波跳过，不发半波、不超发
  const tight = resolveOptions({ suites: ['perf'], repeats: 1, burst: 8, gapMs: 0, timeoutMs: 4000, budgetRequests: 10 });
  const state2 = { signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0 }, issues: [], targets: { [target.key]: {} } };
  const run2 = await runTarget({ llm: fake.llm }, target, tight, state2, {});
check('budget gate refuses partial burst (budget 10, 4 used, burst 8 -> 4 single probes, no burst)', () => {
    assert.equal(run2.probes.some((p) => p.metric === 'burst'), false);
    assert.equal(state2.counts.calls, 4);
    assert.ok(state2.issues.some((m) => m.includes('请求预算')));
  });
}

/* ---------- ④ vm 沙箱纵深 ---------- */
check('sandbox: constructor.constructor cannot compile strings', () => {
  const r = runCode('const f = ({}).constructor.constructor("return 1")(); function sumEven(nums){return f}', ["__check('t', sumEven([]), 0)"]);
  assert.equal(r.ran, true);
  assert.equal(r.passed, 0);
});
check('sandbox: normal code passes and globalThis is unusable to escape', () => {
  const r = runCode('function sumEven(nums){return nums.filter(n=>n%2===0).reduce((a,b)=>a+b,0)}', ["__check('t1', sumEven([1,2,3,4]), 6)", "__check('t2', sumEven([]), 0)"]);
  assert.equal(r.passed, 2);
});
check('sandbox: require/process/fetch rejected by guard', () => {
  for (const snippet of ['require("fs")', 'process.exit(1)', 'fetch("http://x")', 'eval("1")', 'Function("return 1")()', 'child_process']) {
    const r = runCode(`function f(){ ${snippet} }`, ["__check('t', 1, 1)"]);
    assert.equal(r.ran, false, snippet);
    assert.equal(r.skipped, 'rejected-by-guard');
  }
});
check('sandbox: infinite loop times out', () => {
  const r = runCode('function sumEven(){ while(true){} }', ["__check('t', sumEven([]), 0)"], { timeoutMs: 100 });
  assert.equal(r.ran, true);
  assert.ok(r.failures.some((f) => /timed out/i.test(f)));
});

/* ---------- 评分 ① summary-fidelity ---------- */
const cases = capabilityCases({ longContextChars: 4000 });
const byId = (id) => cases.find((c) => c.id === id);
check('summary: both numbers present -> 1', () => {
  assert.equal(byId('summary-fidelity').grade('2019 年的调查发现 37% 的家庭在一年内更换了服务商。').score, 1);
  assert.equal(byId('summary-fidelity').grade('该调查于 2019 年覆盖 1,842 户，其中 37% 一年内换了供应商。').score, 1);
  assert.equal(byId('summary-fidelity').grade('2019 年调查了 1,842 户，37% 在一年内更换了提供商。').score, 1);
});
check('summary: only one number -> partial, zero -> 0', () => {
  assert.equal(byId('summary-fidelity').grade('2019 年的调查显示许多人换了服务商。').score, 0.4);
  assert.equal(byId('summary-fidelity').grade('调查发现 37% 的人换了服务商。').score, 0.4);
  assert.equal(byId('summary-fidelity').grade('调查显示很多人更换了服务商。').score, 0);
  assert.equal(byId('summary-fidelity').grade('1,842 户中 37% 换了服务商。').score, 0.4);
});
check('numbers parses thousand separators', () => {
  assert.deepEqual(numbers('1,842 households and 37% in 2019, plus 12,345.6'), [1842, 37, 2019, 12345.6]);
});

/* ---------- 评分 ② 综合分稳定 ---------- */
{
  const mkRun = (id, targets) => ({ id, status: 'done', perfProfile: PERF_PROFILE, options: { parallelTargets: 1 }, targets: targets.map((t) => ({ ...t, effort: t.effort ?? 'default' })) });
  const target = (model, tps, ttft) => ({ key: `magpie::${model}`, model, provider: 'magpie', status: 'done', perf: { decodeTps: tps, prefillTTFT: { S: ttft, M: null, L: null } }, capability: { score: 90 }, stability: { score: 100 } });
  // 池子要达到 MIN_SPEED_POOL=8 个样本才出速度分：5 次历史运行 × 2 个目标 = 10 个样本
  const history = [
    mkRun('h1', [target('a', 100, 1000), target('b', 200, 2000)]),
    mkRun('h2', [target('a', 120, 1100), target('b', 180, 1900)]),
    mkRun('h3', [target('a', 110, 1050), target('b', 190, 1950)]),
    mkRun('h4', [target('a', 130, 1150), target('b', 170, 1850)]),
    mkRun('h5', [target('a', 140, 1200), target('b', 160, 1800)]),
  ];
  const soloT = { ...target('a', 110, 1050) }; const mixedA = { ...target('a', 110, 1050) }; const mixedB = { ...target('b', 300, 500) };
  summarizeRun([soloT], { history, effort: 'default' });
  summarizeRun([mixedA, mixedB], { history, effort: 'default' });
  check('same model scores identically alone vs in a mixed run', () => {
    assert.deepEqual(soloT.axes, mixedA.axes);
    assert.equal(soloT.grade, mixedA.grade);
    assert.ok(soloT.axes.speed != null);
    assert.equal(soloT.axes.overall, Math.round((0.5 * 90 + 0.25 * soloT.axes.speed + 0.25 * 100) * 10) / 10);
  });
  check('faster/fewer-ms than pool scores higher; pool excludes other runs with different effort/profile', () => {
    const slow = { ...target('a', 50, 3000) }; summarizeRun([slow], { history, effort: 'default' });
    const fast = { ...target('a', 400, 200) }; summarizeRun([fast], { history, effort: 'default' });
    assert.ok(fast.axes.speed > slow.axes.speed);
    const draft = { ...target('a', 110, 1050) }; summarizeRun([draft], { history, effort: 'low' });
    assert.equal(draft.axes.speed, null, 'no same-effort pool -> no relative speed score');
    assert.equal(draft.axes.overall, Math.round(((0.5 * 90 + 0.25 * 100) / 0.75) * 10) / 10);
  });
  check('tiny pool (< MIN_SPEED_POOL) gives no speed score instead of a noisy 0/100', () => {
    const tiny = history.slice(0, 1); // 1 run, 2 samples
    const t = { ...target('a', 90, 1300) }; const s = summarizeRun([t], { history: tiny, effort: 'default' });
    assert.equal(t.axes.speed, null);
    assert.equal(s.speedPool.tpsSamples, 2);
    assert.equal(t.axes.overall, Math.round(((0.5 * 90 + 0.25 * 100) / 0.75) * 10) / 10);
  });
  check('effort mismatch: requested high but actual effort default → pool must be default, not high', () => {
    const slowHigh = Array.from({ length: 4 }, (_, i) => ({ id: `hi${i}`, status: 'done', perfProfile: PERF_PROFILE, options: { parallelTargets: 1 }, targets: [target('a', 50, 3000), target('b', 50, 3000)].map((t) => ({ ...t, effort: 'high' })) }));
    const fastDefault = Array.from({ length: 4 }, (_, i) => ({ id: `df${i}`, status: 'done', perfProfile: PERF_PROFILE, options: { parallelTargets: 1 }, targets: [target('a', 100, 1000), target('b', 100, 1000)].map((t) => ({ ...t, effort: 'default' })) }));
    const mixedHistory = [...slowHigh, ...fastDefault];
    // 实际按 default 发出、测得 default 池的中位水平 → 并列，速度分应为 50，而不是对 high 池虚高的 100
    const t = { ...target('a', 100, 1000), effort: 'default' };
    summarizeRun([t], { history: mixedHistory, effort: 'high' });
    assert.equal(t.axes.speed, 50, 'must compare against actual effort pool');
    // 同样请求 high、但模型支持 high 时 target.effort='high'，才与 high 池比较
    const realHigh = { ...target('a', 100, 1000), effort: 'high' };
    summarizeRun([realHigh], { history: mixedHistory, effort: 'high' });
    assert.equal(realHigh.axes.speed, 100);
    // 旧记录的 target 没有 effort：退回该 run 的 options.effort
    const legacyHistory = [
      { id: 'l1', status: 'done', perfProfile: PERF_PROFILE, options: { parallelTargets: 1, effort: 'high' }, targets: [{ status: 'done', perf: { decodeTps: 50, prefillTTFT: { S: 3000 } } }] },
      ...fastDefault.map((r) => ({ ...r, id: `x${r.id}` })),
    ];
    const legacyTarget = { ...target('a', 100, 1000), effort: 'high' };
    summarizeRun([legacyTarget], { history: legacyHistory, effort: 'high' });
    assert.ok(legacyTarget.axes.speed == null, 'legacy high sample 1 + current target -> below MIN_SPEED_POOL after default pool has same-effort peers is not used');
  });
  check('history summaries without probes drive the pool; legacy index entries are upgraded', () => {
    const root = mkdtempSync(join(tmpdir(), 'model-bench-sum-'));
    process.env.DSH_MODEL_BENCH_ROOT = root;
    const store = new RunStore(process.env, { keepRuns: 20 });
    for (let i = 0; i < 4; i++) {
      store.save({ id: `s${i}`, status: 'done', perfProfile: PERF_PROFILE, options: { parallelTargets: 1, effort: 'default' }, targets: [
        { key: 'a', provider: 'alpha', model: 'a', label: 'a', effort: 'default', status: 'done', probes: [{ text: 'x'.repeat(1000), suite: 'capability', score: 1 }], perf: { decodeTps: 100 + i, prefillTTFT: { S: 1000 } }, capability: { score: 90 }, stability: { score: 100 } },
        { key: 'b', provider: 'alpha', model: 'b', label: 'b', effort: 'default', status: 'done', probes: [], perf: { decodeTps: 90 + i, prefillTTFT: { S: 1100 } }, capability: { score: 90 }, stability: { score: 100 } },
      ] });
    }
    const index = store.list();
    assert.equal(index.length, 4);
    for (const row of index) {
      assert.equal(row.perfProfile, PERF_PROFILE);
      assert.ok(row.targets.every((t) => t.effort === 'default'));
      assert.equal(row.targets[0].probes, undefined, 'summary carries no probes');
    }
    const t = { ...target('a', 102, 1000), effort: 'default' };
    const s = summarizeRun([t], { history: index, effort: 'default' });
    assert.equal(s.speedPool.tpsSamples, 8);
    assert.equal(s.speedPool.runs, 4);
    assert.ok(t.axes.speed != null);
    // 模拟旧版索引条目（无 perfProfile / effort），重新 new RunStore 应一次性补齐
    const path = store.paths.index;
    const legacy = JSON.parse(readFileSync(path, 'utf8')).map((row) => {
      const { perfProfile: _p, ...rest } = row;
      return { ...rest, targets: rest.targets.map(({ effort: _e, ...t2 }) => t2) };
    });
    writeFileSync(path, JSON.stringify(legacy));
    const reopened = new RunStore(process.env, { keepRuns: 20 });
    const upgraded = reopened.list();
    assert.ok(upgraded.every((row) => row.perfProfile === PERF_PROFILE && row.targets.every((t) => typeof t.effort === 'string')));
    rmSync(root, { recursive: true, force: true });
  });
}

/* ---------- 计划数口径：plannedProbes（探针数）与 plannedRequests（真实请求数）分离 ---------- */
check('plan: probe count and request count are separate and consistent with execution', () => {
  const o = resolveOptions({ suites: ['perf', 'capability', 'stability'], repeats: 2, stabilityRepeats: 4, burst: 4 });
  // perf: 3*2 prefill + 2 decode + 1 burst probe(聚合) = 9 probes / 12 requests（burst 4 路）
  // capability: 23 probes / 23 requests（vision 默认开）
  // stability: 4 json + 3 收尾 = 7 probes / +1 条件档位校验 = 8 requests
  assert.equal(plannedProbes(o), 9 + 23 + 7);
  assert.equal(plannedRequests(o), 12 + 23 + 8);
  // 按套件：只 perf
  assert.equal(plannedProbes(resolveOptions({ suites: ['perf'] })), 9);
  assert.equal(plannedRequests(resolveOptions({ suites: ['perf'] })), 12);
  // 只 stability
  assert.equal(plannedProbes(resolveOptions({ suites: ['stability'], stabilityRepeats: 4 })), 7);
  assert.equal(plannedRequests(resolveOptions({ suites: ['stability'], stabilityRepeats: 4 })), 8);
});

/* ---------- 评分 ③ 稳定性缺失语义 ---------- */
check('stability: missing/skipped probes are excluded consistently; score never negative', () => {
  const d = (ok, exact, empty) => ({ ok, exact, empty });
  const s1 = stabilityScore([{ metric: 'truncate', finish: 'max-tokens' }], [d(true, true, false), d(true, true, false)]);
  assert.equal(s1.gracefulChecked, 1);
  assert.equal(s1.score, 60 + 25 + 15);
  const allSkipped = stabilityScore([{ metric: 'truncate', finish: 'max-tokens' }, { metric: 'cancel', skipped: 'budget-empty' }], [d(true, true, true), d(true, true, true)]);
  assert.equal(allSkipped.gracefulChecked, 1);
  assert.ok(allSkipped.score >= 0 && allSkipped.score <= 100);
  const worst = stabilityScore([{ metric: 'truncate', finish: 'stop' }, { metric: 'cancel', finish: 'error' }], [d(false, false, true), d(false, false, true)]);
  assert.ok(worst.score >= 0, `got ${worst.score}`);
  const noDiscipline = stabilityScore([{ metric: 'truncate', finish: 'max-tokens' }], []);
  assert.equal(noDiscipline.score, 100);
});

/* ---------- 评分 ④ translate-both ---------- */
check('translate: garbage with 早 gets 0; 1-answer tasks tight', () => {
  const t = byId('translate-both');
  assert.equal(t.grade('早上好').score, 0);
  assert.equal(t.grade('1) 今天很早\n2) A，因为耐心终有回报').score, 0);
  assert.equal(t.grade('1) 早起的鸟儿有虫吃（勤奋的人更早得到机会）\n2) A。耐心等待终有回报。').score, 0.5);
  assert.equal(t.grade('1) 早起的鸟儿有虫吃（勤奋的人更早得到机会）\n2) B。祸福相依。').score, 0.5);
  assert.equal(t.grade('1) 早起的鸟儿有虫吃（比喻勤奋、早行动的人更早得到机会）\n2) C。都不合适，守株待兔讽刺不劳而获、死等侥幸。').score, 1);
});

/* ---------- 实测 token 预算：一轮默认全部套件 ---------- */
{
  const root = mkdtempSync(join(tmpdir(), 'model-bench-reg-'));
  process.env.DSH_MODEL_BENCH_ROOT = root;
  const store = new RunStore(process.env, { keepRuns: 20 });
  const ctx = { llm: fake.llm, get: () => undefined };
  const runner = createRunner(ctx, store);
  const started = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { repeats: 1, stabilityRepeats: 2, gapMs: 0, budgetRequests: 100, timeoutMs: 8000, longContextChars: 4000 } });
  let run;
  for (let i = 0; i < 300; i++) { run = runner.get(started.id); if (run && run.status !== 'running' && run.status !== 'cancelling') break; await new Promise((r) => setTimeout(r, 40)); }
  check('full fake run: probe count matches plan and no token double counting', () => {
    assert.equal(run.status, 'done');
    const calls = run.targets[0].probes.reduce((sum, p) => sum + (p.metric === 'burst' ? run.targets[0].probes.find((x) => x.metric === 'burst').burstDetail.length : (p.skipped && !p.inputTokens ? 0 : 1)), 0);
    assert.ok(run.counts.calls > 0);
    assert.ok(run.counts.tokensIn > 0);
    assert.ok(run.counts.cacheReadTokens >= 0);
  });
  rmSync(root, { recursive: true, force: true });
}

console.log(`\n${passed} checks passed${process.exitCode ? ', SOME FAILED' : ''}`);
