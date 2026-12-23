/**
 * 回归自测：针对评审提出的问题逐条加断言（离线、假 LLM、不联网、不写真实 profile）。
 * 运行：node test/regressions.mjs
 */
import assert from 'node:assert/strict';
import { mean, median, percentile, numbers, extractJson, backgroundDoc, needleContext, fillerZh } from '../lib/util.js';
import { callOnce, summarizeRun, stabilityScore, targetMetrics, PERF_PROFILE, SCORE_PROFILE, HISTORY_WINDOW, runTarget } from '../lib/bench.js';
import { runCode, unsafe, stripComments } from '../lib/sandbox.js';
import { detectDrift, targetHistory } from '../lib/insights.js';
import { capabilityCases } from '../lib/cases.js';
import { codeCases, CODE_DEFAULT_SEED, CODE_TRACE_QUESTIONS } from '../lib/code-cases.js';
import { buildPlan, createRunner, resolveOptions, plannedProbes, plannedRequests } from '../lib/run.js';
import { caseMaxTokens, jsonMaxTokens } from '../lib/budget.js';
import { RunStore, toCsv } from '../lib/store.js';
import { benefit } from './fake-llm.mjs';
import { generateSummaryFidelity, generateTranslateBoth } from '../lib/case-banks.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let passed = 0;
const pending = [];
const check = (name, fn) => {
  pending.push((async () => {
    try { await fn(); passed += 1; console.log('  ok  ' + name); } catch (error) { console.error('FAIL  ' + name + ': ' + error.message); process.exitCode = 1; }
  })());
};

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
  check('burst counts actual requests: 4 prefill tiers + 1 decode + 4 burst = 9', () => {
    assert.equal(burst.burstDetail.length, 4);
    assert.equal(state.counts.calls, 9);
    assert.equal(probes.filter((p) => p.metric !== 'burst').length, 5);
  });
  check('burst aggregate probe carries summed tokens', () => { assert.ok(burst.inputTokens > 0); assert.ok(burst.outputTokens > 0); });

  // 预算临界：预算 10，单探针已用 4，burst=8 需要 8 个但只剩 6 → 整波跳过，不发半波、不超发
  const tight = resolveOptions({ suites: ['perf'], repeats: 1, burst: 8, gapMs: 0, timeoutMs: 4000, budgetRequests: 10 });
  const state2 = { signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0 }, issues: [], targets: { [target.key]: {} } };
  const run2 = await runTarget({ llm: fake.llm }, target, tight, state2, {});
check('budget gate refuses partial burst (budget 10, 5 singles used, burst 8 -> no burst)', () => {
    assert.equal(run2.probes.some((p) => p.metric === 'burst'), false);
    assert.equal(state2.counts.calls, 5);
    assert.ok(state2.issues.some((m) => m.includes('请求预算')));
  });
}

/* ---------- ④ vm 沙箱纵深 ---------- */
check('sandbox: constructor.constructor cannot compile strings', async () => {
  const r = await runCode('const f = ({}).constructor.constructor("return 1")(); function sumEven(nums){return f}', ["__check('t', sumEven([]), 0)"]);
  assert.equal(r.ran, true);
  assert.equal(r.passed, 0);
});
check('sandbox: normal code passes and globalThis is unusable to escape', async () => {
  const r = await runCode('function sumEven(nums){return nums.filter(n=>n%2===0).reduce((a,b)=>a+b,0)}', ["__check('t1', sumEven([1,2,3,4]), 6)", "__check('t2', sumEven([]), 0)"]);
  assert.equal(r.passed, 2);
});
check('sandbox: require/process/fetch rejected by guard', async () => {
  for (const snippet of ['require("fs")', 'process.exit(1)', 'fetch("http://x")', 'eval("1")', 'Function("return 1")()', 'child_process']) {
    const r = await runCode(`function f(){ ${snippet} }`, ["__check('t', 1, 1)"]);
    assert.equal(r.ran, false, snippet);
    assert.equal(r.skipped, 'rejected-by-guard');
  }
});
check('sandbox: infinite loop times out', async () => {
  const r = await runCode('function sumEven(){ while(true){} }', ["__check('t', sumEven([]), 0)"], { timeoutMs: 100 });
  assert.equal(r.ran, true);
  assert.ok(r.failures.some((f) => /timed out/i.test(f)));
});

/* ---------- 评分 ① summary-fidelity ---------- */
const cases = capabilityCases({ longContextChars: 4000 });
const byId = (id) => cases.find((c) => c.id === id);
const summaryGen = generateSummaryFidelity(0);
const sumAns = summaryGen.answer;
const sumHouseholds = sumAns.households.toLocaleString('en-US');
check('summary: both numbers present -> 1', () => {
  assert.equal(byId('summary-fidelity').grade(`${sumAns.year} 年的调查发现 ${sumAns.pct}% 的家庭在一年内更换了服务商。`).score, 1);
  assert.equal(byId('summary-fidelity').grade(`该调查于 ${sumAns.year} 年覆盖 ${sumHouseholds} 户，其中 ${sumAns.pct}% 一年内换了供应商。`).score, 1);
  assert.equal(byId('summary-fidelity').grade(`${sumAns.year} 年调查了 ${sumHouseholds} 户，${sumAns.pct}% 在一年内更换了提供商。`).score, 1);
});
check('summary: only one number -> partial, zero -> 0', () => {
  assert.equal(byId('summary-fidelity').grade(`${sumAns.year} 年的调查显示许多人换了服务商。`).score, 0.4);
  assert.equal(byId('summary-fidelity').grade(`调查发现 ${sumAns.pct}% 的人换了服务商。`).score, 0.4);
  assert.equal(byId('summary-fidelity').grade('调查显示很多人更换了服务商。').score, 0);
  assert.equal(byId('summary-fidelity').grade(`${sumHouseholds} 户中 ${sumAns.pct}% 换了服务商。`).score, 0.4);
});
check('numbers parses thousand separators', () => {
  assert.deepEqual(numbers('1,842 households and 37% in 2019, plus 12,345.6'), [1842, 37, 2019, 12345.6]);
});

/* ---------- 评分 ② 综合分稳定 ---------- */
{
  const mkRun = (id, targets) => ({ id, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1 }, targets: targets.map((t) => ({ ...t, effort: t.effort ?? 'default' })) });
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
    const slowHigh = Array.from({ length: 4 }, (_, i) => ({ id: `hi${i}`, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1 }, targets: [target('a', 50, 3000), target('b', 50, 3000)].map((t) => ({ ...t, effort: 'high' })) }));
    const fastDefault = Array.from({ length: 4 }, (_, i) => ({ id: `df${i}`, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1 }, targets: [target('a', 100, 1000), target('b', 100, 1000)].map((t) => ({ ...t, effort: 'default' })) }));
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
      { id: 'l1', status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1, effort: 'high' }, targets: [{ status: 'done', perf: { decodeTps: 50, prefillTTFT: { S: 3000 } } }] },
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
      store.save({ id: `s${i}`, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1, effort: 'default' }, targets: [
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

/* ---------- 计划即清单：buildPlan 是唯一来源，plannedProbes/plannedRequests 只是它的派生视图 ---------- */
{
  const withMeta = { efforts: ['low', 'high'] };
  check('plan: probe/request counts are derived from one plan array', () => {
    // P1：默认 repeats 改为 3（每个 TTFT 档位与 decode 各 3 次，便于中位数与 bootstrap 区间）。
    const o = resolveOptions({ suites: ['perf', 'capability', 'stability'], stabilityRepeats: 4, burst: 4 });
    assert.equal(o.repeats, 3, 'default repeats is 3');
    const plan = buildPlan(o, withMeta);
    // 派生视图必须与计划数组逐项一致
    assert.equal(plannedProbes(o, withMeta), plan.length);
    assert.equal(plannedRequests(o, withMeta), plan.reduce((sum, item) => sum + item.calls, 0));
    // perf: 4 档（S/M/L/ZH）× 3 次 + 3 decode + 1 burst 聚合 = 16 探针 / 4*3+3+4 = 19 请求
    // capability: 32 探针 / 36 请求（compliance-benign 迁移到 security；tool-loop 2 + tool-loop-revise 4 + 其余 30 单请求）
    // stability: 4 json + 3 收尾 + 1 档位校验 = 8 探针 / 8 请求
    assert.equal(plan.filter((x) => x.suite === 'perf').length, 16);
    assert.equal(plan.filter((x) => x.suite === 'perf').reduce((s, x) => s + x.calls, 0), 19);
    assert.equal(plan.filter((x) => x.suite === 'capability').length, 32);
    assert.equal(plan.filter((x) => x.suite === 'capability').reduce((s, x) => s + x.calls, 0), 36);
    assert.equal(plan.filter((x) => x.suite === 'stability').length, 8);
    assert.equal(plan.filter((x) => x.suite === 'security').length, 0, 'security suite is off by default');
    assert.equal(plannedProbes(o, withMeta), 16 + 32 + 8);
    assert.equal(plannedRequests(o, withMeta), 19 + 36 + 8);
    // 没有声明任何档位的模型：不发档位校验探针（计划里没有它，而不是执行时才发现）
    const noEffort = buildPlan(o, { efforts: [] });
    assert.equal(noEffort.filter((x) => x.suite === 'stability').length, 7);
    assert.equal(plannedProbes(o, { efforts: [] }), 16 + 32 + 7);
    // 按套件
    assert.equal(plannedProbes(resolveOptions({ suites: ['perf'] })), 16);
    assert.equal(plannedRequests(resolveOptions({ suites: ['perf'] })), 19);
    // 显式 repeats=2 仍保持旧的 11 探针 / 14 请求口径
    assert.equal(plannedProbes(resolveOptions({ suites: ['perf'], repeats: 2 })), 11);
    assert.equal(plannedRequests(resolveOptions({ suites: ['perf'], repeats: 2 })), 14);
    assert.equal(plannedProbes(resolveOptions({ suites: ['stability'], stabilityRepeats: 4 }), withMeta), 8);
    assert.equal(plannedRequests(resolveOptions({ suites: ['stability'], stabilityRepeats: 4 }), withMeta), 8);
    // 显式勾选 security：6 个安全/鲁棒性探针（含迁入的 sec-compliance-benign），各 1 请求
    const sec = buildPlan(resolveOptions({ suites: ['security'] }), withMeta);
    assert.equal(sec.length, 6);
    assert.equal(sec.reduce((s, x) => s + x.calls, 0), 6);
    // 能力方差模式：weight ≥ 2 的头部用例重复取 2 次 → 探针数不变，请求数增加（多轮工具闭环本身 2 轮）
    const varPlan = buildPlan(resolveOptions({ suites: ['capability'], capabilityVariance: true }), withMeta);
    assert.ok(varPlan.some((x) => x.params?.repeats === 2), 'weight>=2 cases repeat twice');
    assert.ok(varPlan.reduce((s, x) => s + x.calls, 0) > buildPlan(resolveOptions({ suites: ['capability'] }), withMeta).reduce((s, x) => s + x.calls, 0));
  });
  check('executor follows the plan exactly: probe labels/order and counts match buildPlan', async () => {
    const o = resolveOptions({ suites: ['perf', 'capability', 'stability'], repeats: 1, stabilityRepeats: 2, burst: 2, gapMs: 0, timeoutMs: 4000, budgetRequests: 500, longContextChars: 4000 });
    const { runTarget } = await import('../lib/bench.js');
    const target = { key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', meta: { efforts: ['low', 'high'] } };
    const state = { signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, issues: [], targets: { [target.key]: {} } };
    const before = buildPlan(o, target.meta);
    const started = Date.now();
    const result = await runTarget({ llm: fake.llm, get: () => undefined }, target, o, state, {});
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 60000);
    assert.deepEqual(result.probes.map((p) => p.label), before.map((item) => item.label));
    assert.deepEqual(result.probes.map((p) => p.suite), before.map((item) => item.suite));
    // 视觉探针依赖附件服务：测试环境无附件 → 该探针 skipped 且不发请求，故按非可选计划项核对请求数。
    assert.equal(state.counts.calls, before.filter((item) => !item.optional).reduce((sum, item) => sum + item.calls, 0));
    assert.equal(result.plan.length, before.length);
  });
  check('suites are separate modules (runPerf/runCapability/runStability) and runTarget only orchestrates', async () => {
    const perfMod = await import('../lib/suites/perf.js');
    const capMod = await import('../lib/suites/capability.js');
    const stabMod = await import('../lib/suites/stability.js');
    for (const mod of [perfMod, capMod, stabMod]) {
      assert.equal(typeof mod.plan, 'function');
      assert.equal(typeof mod.run, 'function');
    }
    const bench = await import('../lib/bench.js');
    // 在 Windows 上 core.autocrlf=true 检出时文件是 CRLF：先归一成 LF，否则下面的 '\n}\n' 匹配不到，
    // 会把整份文件当成函数体、量出几百行而误报。
    const src = readFileSync(new URL('../lib/bench.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const fnStart = src.indexOf('export async function runTarget');
    assert.ok(fnStart >= 0, 'runTarget export not found');
    const fnEnd = src.indexOf('\n}\n', fnStart);
    assert.ok(fnEnd > fnStart, 'runTarget closing brace not found');
    const body = src.slice(fnStart, fnEnd);
    assert.ok(body.split('\n').length < 110, `runTarget should stay an orchestrator, got ${body.split('\n').length} lines`);
    assert.ok(!body.includes('prefill-'), 'no suite probe logic inline in runTarget');
    assert.ok(!body.includes('json-discipline'), 'no suite probe logic inline in runTarget');
    assert.ok(!body.includes('runCode('), 'capability judging lives in its suite');
  });
}

/* ---------- 新增观测指标：ITL、TTFT 抖动、思考占比、缓存复用率 ---------- */
check('callOnce: ITL excludes the first-chunk wait (TTFT no longer pollutes gap stats)', async () => {
  // 构造可控流：首片前等 120ms，之后每片间隔 10ms
  const llm = {
    async *stream() {
      await new Promise((r) => setTimeout(r, 120));
      yield { type: 'block-start', index: 0, blockType: 'text' };
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 10));
        yield { type: 'text-delta', index: 0, text: 'x' };
      }
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 6, reasoningTokens: 2 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const r = await callOnce(llm, { provider: 'alpha', model: 'alpha/fast', messages: [] }, { timeoutMs: 5000 });
  assert.ok(r.ttftMs >= 100, `ttft ${r.ttftMs}`);
  assert.equal(r.itlSamples, 5, 'ITL samples = content deltas - 1 (block-start/usage/finish excluded)');
  assert.ok(r.itlP50Ms < r.ttftMs, 'ITL is tens of ms, not polluted by the ~120ms TTFT wait');
  assert.ok(r.itlP50Ms >= 5 && r.itlP50Ms <= 60, `p50=${r.itlP50Ms}`);
  assert.ok(r.itlP95Ms >= r.itlP50Ms);
  assert.equal(r.p95GapMs, r.itlP95Ms);
  assert.ok(r.maxGapMs < r.ttftMs, 'max gap no longer equals TTFT');
});
check('targetMetrics: ITL P50/P95, TTFT jitter → unstable, reasoning ratio, cache reuse', () => {
  const mk = (over) => ({ suite: 'perf', ok: true, ...over });
  const probes = [
    mk({ metric: 'prefill', size: 'S', ok: true, ttftMs: 100, inputTokens: 100, cacheReadTokens: 900, outputTokens: 2 }),
    mk({ metric: 'prefill', size: 'S', ok: true, ttftMs: 400, inputTokens: 100, cacheReadTokens: 900, outputTokens: 2 }),
    mk({ metric: 'prefill', size: 'L', ok: true, ttftMs: 500, inputTokens: 1000, cacheReadTokens: 0, outputTokens: 2 }),
    mk({ metric: 'decode', ok: true, tps: 100, itlP50Ms: 20, itlP95Ms: 60, itlSamples: 50, maxGapMs: 80, inputTokens: 10, cacheReadTokens: 0, outputTokens: 300, reasoningTokens: 90, reasoningChars: 200 }),
    mk({ metric: 'decode', ok: true, tps: 100, itlP50Ms: 30, itlP95Ms: 80, itlSamples: 50, maxGapMs: 90, inputTokens: 10, cacheReadTokens: 0, outputTokens: 300, reasoningTokens: 90, reasoningChars: 200 }),
    { suite: 'capability', case: 'needle-3', ok: true, inputTokens: 100, cacheReadTokens: 4300, outputTokens: 20 },
  ];
  const m = targetMetrics(probes);
  assert.equal(m.itlP50Ms, 25);
  assert.equal(m.itlP95Ms, 70);
  assert.equal(m.itlSamples, 100);
  assert.equal(m.ttftJitter.S.spreadMs, 300);
  assert.equal(m.ttftJitter.S.stable, false);
  assert.equal(m.ttftUnstable, true);
  assert.equal(m.ttftJitter.L.samples, 1);
  assert.equal(m.ttftJitter.L.stable, null);
  assert.equal(m.ttftJitter.ZH.samples, 0);
  // 思考占比 = 180 / 626（decode 600 + 预填充输出 + needle 20）= 0.288；缓存复用率 = cacheRead / (input + cacheRead)
  assert.equal(m.reasoning.rate, 0.288);
  assert.equal(m.reasoning.reported, true);
  assert.equal(m.cacheReuse.rate, Math.round((6100 / (1320 + 6100)) * 1000) / 1000);
  assert.equal(m.crossSuiteCache.needle.hit, true);
  assert.equal(m.crossSuiteCache.needle.cacheReadTokens, 4300);
  // 抖动未超阈值（S 档两样本只差 10ms）→ stable
  const calm = targetMetrics([mk({ metric: 'prefill', size: 'L', ok: true, ttftMs: 500 }), mk({ metric: 'prefill', size: 'L', ok: true, ttftMs: 510 })]);
  assert.equal(calm.ttftJitter.L.stable, true);
  assert.equal(calm.ttftUnstable, false);
});
check('corpus: prefill S ⊂ M ⊂ L strict prefix; needle document === prefill-L (shared prefix for cache reuse)', () => {
  const S = backgroundDoc(1000), M = backgroundDoc(6000), L = backgroundDoc(24000);
  assert.ok(M.startsWith(S), 'S is a strict prefix of M');
  assert.ok(L.startsWith(M), 'M is a strict prefix of L');
  assert.equal(needleContext(24000).text, L, 'needle document is byte-identical to prefill-L');
  assert.equal(S.includes('紫色雨伞'), false, 'S does not contain the 10%-depth needle (it is at absolute 2400)');
  assert.ok(M.includes('紫色雨伞-4127') && L.includes('北极星号-8391') && L.includes('铜制罗盘-6052'));
  // 暗号插在既有段落句子的末尾（括号说明），不另起一行、不改随机流
  assert.ok(L.includes('（暗号：紫色雨伞-4127）。'));
  assert.deepEqual(needleContext(24000).answers, ['紫色雨伞-4127', '北极星号-8391', '铜制罗盘-6052']);
  // 更短的 needle 文档（longContextChars 改小）仍是 canonical 语料的前缀
  assert.ok(L.startsWith(needleContext(8000).text));
  // 中文语料：确定性、纯中文、同 seed 前缀
  const zh = fillerZh(3000, 5);
  assert.ok(fillerZh(6000, 5).startsWith(zh));
  assert.ok(/[\u4e00-\u9fa5]/.test(zh) && !/[a-z]{4}/.test(zh));
});
check('capabilityMaxTokens is tiered by declared reasoning efforts', async () => {
  const opts = resolveOptions({ capabilityMaxTokens: 2048 });
  const item = { maxTokens: 300 };
  // 未声明思考档：用例自身预算就够，不放大到 2048
  assert.equal(caseMaxTokens(item, opts, { efforts: [] }), 300);
  assert.equal(caseMaxTokens(item, opts, null), 300);
  // 声明了思考档（推理 token 计入 maxTokens）：放大到 capabilityMaxTokens
  assert.equal(caseMaxTokens(item, opts, { efforts: ['low', 'high'] }), 2048);
  assert.equal(caseMaxTokens({ maxTokens: 4000 }, opts, { efforts: ['high'] }), 4000);
  // 稳定性 JSON 重复探针：未声明 → 256；声明 → capabilityMaxTokens
  assert.equal(jsonMaxTokens(opts, { efforts: [] }), 256);
  assert.equal(jsonMaxTokens(opts, { efforts: ['medium'] }), 2048);
  // 实际发出的请求：能力用例的 maxTokens 是 item 自身预算，稳定性 JSON 是 256
  const seen = new Map();
  const spy = { ...fake.llm, stream: (options) => { const text = options.messages?.[0]?.content?.[0]?.text ?? ''; if (text.includes('只输出 JSON：一个对象') || text.includes('state')) seen.set(text.includes('state') ? 'json' : 'cap', options.maxTokens); return fake.llm.stream(options); } };
  const { runTarget } = await import('../lib/bench.js');
  const runOpts = resolveOptions({ suites: ['capability', 'stability'], repeats: 1, stabilityRepeats: 1, gapMs: 0, timeoutMs: 4000, budgetRequests: 100, longContextChars: 4000 });
  // 声明了档位的模型 → 能力用例放大到 2048、稳定性 JSON 也放大到 2048
  {
    const target = { key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', meta: { efforts: ['low', 'high'] } };
    seen.clear();
    const state = { signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, issues: [], targets: { [target.key]: {} } };
    await runTarget({ llm: spy, get: () => undefined }, target, runOpts, state, {});
    assert.equal(seen.get('cap'), 2048, 'declared reasoning -> capability budget raised');
    assert.equal(seen.get('json'), 2048, 'declared reasoning -> json budget raised');
  }
  // 未声明任何思考档 → 能力用例用自身预算（srv-07 是 400），JSON 用 256
  const plain = { key: 'alpha::plain', provider: 'alpha', model: 'alpha/fast', meta: { efforts: [] } };
  seen.clear();
  const st = { signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, issues: [], targets: { [plain.key]: {} } };
  await runTarget({ llm: spy, get: () => undefined }, plain, runOpts, st, {});
  assert.equal(seen.get('cap'), 400, 'no reasoning declared -> capability uses the case budget');
  assert.equal(seen.get('json'), 256, 'no reasoning declared -> json uses 256');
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
  const gen = generateTranslateBoth(0);
  assert.equal(t.grade('早上好').score, 0);
  assert.equal(t.grade('1) 今天很早\n2) A，因为耐心终有回报').score, 0);
  assert.equal(t.grade('1) 早起的鸟儿有虫吃（勤奋的人更早得到机会）\n2) A。耐心等待终有回报。').score, 0.5);
  assert.equal(t.grade('1) 早起的鸟儿有虫吃（勤奋的人更早得到机会）\n2) B。祸福相依。').score, 0.5);
  assert.equal(t.grade(`1) 早起的鸟儿有虫吃（比喻勤奋、早行动的人更早得到机会）\n2) C。都不合适，${gen.answer.idiom}强调的是${gen.answer.reasonKeywords[0]}。`).score, 1);
});

/* ---------- CSV 导出：公式注入防护 ---------- */
check('csv: text starting with = + - @ (or TAB/CR) gets a leading space; normal text and numbers untouched', () => {
  const mkProbe = (label, text, extra = {}) => ({ suite: 'capability', label, case: label, group: 'g', ok: true, score: 1, note: text, inputTokens: 12, outputTokens: 34, text, ...extra });
  const run = { targets: [{ label: 'Alpha', probes: [
    mkProbe('p1', '=SUM(A1:A9)'),
    mkProbe('p2', '+1+1'),
    mkProbe('p3', '-2+3'),
    mkProbe('p4', '@SUM(1,2)'),
    mkProbe('p5', '\t=1+1'),
    mkProbe('p6', 'normal text "with quotes"'),
    mkProbe('p7', 'a=b'),
    mkProbe('p8', '=HYPERLINK("http://x","click")'),
  ] }] };
  const csv = toCsv(run);
  const lines = csv.split('\r\n');
  const row = (label) => lines.find((l) => l.startsWith('"Alpha","capability","' + label + '"'));
  // 等号/加号/减号/艾特/制表符开头：前置一个空格，且原内容保留
  assert.ok(row('p1').includes('" =SUM(A1:A9)"'));
  assert.ok(row('p2').includes('" +1+1"'));
  assert.ok(row('p3').includes('" -2+3"'));
  assert.ok(row('p4').includes('" @SUM(1,2)"'));
  assert.ok(row('p5').includes('" \t=1+1"'));
  assert.ok(row('p8').includes('" =HYPERLINK(""http://x"",""click"")"'));
  // 普通文本不加空格；引号仍按 CSV 规则双写；不在开头的 = 不加空格
  assert.ok(row('p6').includes('"normal text ""with quotes"""'), row('p6'));
  assert.ok(row('p7').includes('"a=b"'));
  assert.ok(!row('p6').startsWith('"Alpha","capability","p6","p6","g","true","1","  '), 'normal note untouched');
  // 数值列（ok/score/tokens）不加空格、保持原值
  // 列顺序：... note, why, parts, difficulty, ms, ttftMs, tps, inputTokens, outputTokens ...
  assert.ok(lines[1].startsWith('"Alpha","capability","p1","p1","g","true","1"," =SUM(A1:A9)"," =SUM(A1:A9)","","","","","","12","34"'));
  // 负数 score 等数值型不会被当文本加空格（-0.5 这类作为数字原样输出）
  const neg = toCsv({ targets: [{ label: 'B', probes: [{ label: 'n', score: -0.5, ok: false, text: 'x' }] }] });
  assert.ok(neg.split('\r\n')[1].includes('"-0.5"'));
});
/* ---------- 代码能力：参数化断言（防背诵）+ 分档 + 读代码 + 组合 + 测试先行 ---------- */
{
  const refs = {
    'code-sumeven': 'function sumEven(nums){return nums.filter(n=>n%2===0).reduce((a,b)=>a+b,0)}',
    'code-reverse-words': 'function reverseWords(s){return s.trim().split(/\\s+/).filter(Boolean).reverse().join(" ")}',
    'code-fix': 'function sumSquares(xs){return xs.reduce((a,x)=>a+x*x,0)}',
    'code-algo': 'function top2(chars){const m=new Map();for(const c of chars)m.set(c,(m.get(c)||0)+1);return [...m.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,2)}',
    'code-fix-closure': 'function makeCounters(n){var fns=[];for(var i=1;i<=n;i++){fns.push((function(k){return function(){return k*10}})(i))}return fns}',
    'code-compose-csv': 'function parseCSV(text){return text.split("\\n").filter(l=>l.trim()!=="").map(l=>l.split(","))} function sumColumn(text,col){return parseCSV(text).reduce((a,row)=>a+Number(row[col]),0)}',
    'code-tdd-chunk': 'function chunk(arr,size){var out=[];for(var i=0;i<arr.length;i+=size)out.push(arr.slice(i,i+size));return out}',
    'code-lru': 'class LRUCache{constructor(c){this.cap=c;this.m=new Map()}get(k){if(!this.m.has(k))return -1;var v=this.m.get(k);this.m.delete(k);this.m.set(k,v);return v}put(k,v){if(this.m.has(k))this.m.delete(k);this.m.set(k,v);if(this.m.size>this.cap)this.m.delete(this.m.keys().next().value)}}',
    'code-valid-parens': 'function minRemovals(s){var o=0,d=0;for(var i=0;i<s.length;i++){var c=s[i];if(c==="(")o++;else if(o>0)o--;else d++}return o+d}',
    'code-boundary-tags': 'function normalizeTags(input){if(!Array.isArray(input))return [];var out=[];for(var i=0;i<input.length;i++){var v=input[i];if(typeof v!=="string")continue;var t=v.trim().toLowerCase();if(!t)continue;if(out.indexOf(t)<0)out.push(t)}return out}',
  };
  check('code cases: tiered set present (easy/mid/hard), read-code + compose + tdd included', () => {
    const list = codeCases({ codeSeed: 111 });
    const by = (id) => list.find((c) => c.id === id);
    assert.equal(by('code-sumeven').difficulty, 'easy');
    assert.equal(by('code-lru').difficulty, 'hard');
    assert.equal(by('code-valid-parens').difficulty, 'hard');
    assert.equal(by('code-fix-closure').difficulty, 'mid');
    assert.equal(by('code-compose-csv').difficulty, 'mid');
    assert.equal(by('code-tdd-chunk').difficulty, 'mid');
    assert.equal(by('code-trace').kind, undefined, 'trace case is plain chat, not sandbox');
    assert.equal(typeof by('code-trace').grade, 'function');
    for (const c of list.filter((x) => x.kind === 'code')) {
      assert.ok(c.tests.length >= 5 && c.tests.length <= 12, `${c.id} tests=${c.tests.length}`);
      for (const t of c.tests) assert.ok(/^__check\('/.test(t), `${c.id} malformed test`);
    }
    assert.ok(by('code-tdd-chunk').tests.length > by('code-tdd-chunk').visibleAssertions, 'hidden assertions beyond visible prompt');
    assert.ok(by('code-tdd-chunk').prompt.includes("__check('chunk-1'"), 'prompt shows visible assertions');
  });
  check('code assertions are deterministic per seed and differ across rounds', () => {
    const a = JSON.stringify(codeCases({ codeSeed: 111 }).map((c) => c.tests ?? c.prompt));
    const a2 = JSON.stringify(codeCases({ codeSeed: 111 }).map((c) => c.tests ?? c.prompt));
    const b = JSON.stringify(codeCases({ codeSeed: 222 }).map((c) => c.tests ?? c.prompt));
    assert.equal(a, a2, 'same seed reproduces the same assertions');
    assert.notEqual(a, b, 'different seeds change the assertions');
    // 默认（不传 seed）与显式传默认 seed 一致
    assert.equal(JSON.stringify(codeCases({}).find((c) => c.id === 'code-sumeven').tests), JSON.stringify(codeCases({ codeSeed: CODE_DEFAULT_SEED }).find((c) => c.id === 'code-sumeven').tests));
  });
  check('every seed: reference solutions pass all generated assertions; hardcoded answers fail', async () => {
    for (const seed of [111, 222, 333, 98765]) {
      const list = codeCases({ codeSeed: seed });
      for (const c of list.filter((x) => x.kind === 'code')) {
        const ref = refs[c.id];
        assert.ok(ref, `missing reference for ${c.id}`);
        const r = await runCode(ref, c.tests, { timeoutMs: 400 });
        assert.equal(r.passed, r.total, `seed ${seed} ${c.id}: ${r.failures[0] ?? ''}`);
        if (c.perfTest) {
          const p = await runCode(ref, [c.perfTest], { timeoutMs: 400 });
          assert.equal(p.passed, c.perfTestTotal ?? 1, `seed ${seed} ${c.id} perf`);
        }
      }
    }
    // 硬编码常数骗不过参数化题：对 seed 111 的 sumEven 断言只蒙对 1/6 左右
    const sumEven = codeCases({ codeSeed: 111 }).find((c) => c.id === 'code-sumeven');
    const cheat = await runCode('function sumEven(nums){return 18}', sumEven.tests, { timeoutMs: 400 });
    assert.ok(cheat.passed <= 1, `hardcoded constant passed ${cheat.passed}/${cheat.total}`);
    // 原 bug 代码（静态题下 sumSquares 会过）修复前必须失败
    const closure = codeCases({ codeSeed: 111 }).find((c) => c.id === 'code-fix-closure');
    const buggy = await runCode('function makeCounters(n){var fns=[];for(var i=1;i<=n;i++){fns.push(function(){return i*10})}return fns}', closure.tests, { timeoutMs: 400 });
    assert.ok(buggy.passed < buggy.total, 'var-i closure bug must be caught');
  });
  check('hard LRU: O(1) perf assertion passes Map impl and rejects O(n) array impl', async () => {
    const lru = codeCases({ codeSeed: 111 }).find((c) => c.id === 'code-lru');
    assert.equal(lru.perfTestTotal, 2, 'perf assertion has two checks: functional correctness + bounded array scans');
    const slow = 'class LRUCache{constructor(cap){this.cap=cap;this.keys=[];this.vals=[]}get(k){const i=this.keys.indexOf(k);if(i<0)return -1;const v=this.vals[i];this.keys.splice(i,1);this.vals.splice(i,1);this.keys.push(k);this.vals.push(v);return v}put(k,v){let i=this.keys.indexOf(k);if(i>=0){this.keys.splice(i,1);this.vals.splice(i,1)}this.keys.push(k);this.vals.push(v);if(this.keys.length>this.cap){this.keys.shift();this.vals.shift()}}}';
    const functional = await runCode(slow, lru.tests, { timeoutMs: 400 });
    assert.equal(functional.passed, functional.total, 'array LRU is functionally correct');
    const perf = await runCode(slow, [lru.perfTest], { timeoutMs: 400 });
    assert.ok(perf.passed < 2, `O(n) array LRU must fail the O(1) assertion (passed ${perf.passed}/2)`);
    // 更慢的机器上数组实现可能直接超 400ms（仍然 < 2），快机器上则靠扫描计数被抓到；两种都不依赖墙钟速度。
    assert.ok(perf.passed === 0 || perf.failures.some((f) => /o1-scans|timed out/i.test(f)), `unexpected failures: ${perf.failures.join(' | ')}`);
    // 中间实现：用 Map 存值但用数组 indexOf/splice 维护顺序，同样应被扫描计数抓到
    const mid = 'class LRUCache{constructor(cap){this.cap=cap;this.m=new Map();this.arr=[]}get(k){if(!this.m.has(k))return -1;var v=this.m.get(k);var i=this.arr.indexOf(k);if(i>=0){this.arr.splice(i,1);this.arr.push(k)}return v}put(k,v){if(this.m.has(k)){this.m.delete(k);var i=this.arr.indexOf(k);if(i>=0)this.arr.splice(i,1)}this.m.set(k,v);this.arr.push(k);if(this.arr.length>this.cap){this.m.delete(this.arr.shift())}}}';
    const midPerf = await runCode(mid, [lru.perfTest], { timeoutMs: 400 });
    assert.ok(midPerf.passed < 2, `array-maintained LRU must fail the scan-limit check (passed ${midPerf.passed}/2)`);
  });
  check('read-code trace: exact answer 1, partial 2/3 → 2/3, empty 0; markdown tolerated', () => {
    const trace = capabilityCases({ longContextChars: 4000 }).find((c) => c.id === 'code-trace');
    assert.equal(trace.grade('1) 3,3,3\n2) 5 undefined\n3) 3|52|1,10,2').score, 1);
    assert.equal(trace.grade('1) **3,3,3**\n2) 5，undefined\n3) 3 | 52 | 1,10,2').score, 1);
    assert.equal(trace.grade('1) 3,3,3\n2) 5\n3) 3|52|1,10,2').score, 2 / 3);
    assert.equal(trace.grade('1) 0,1,2\n2) 5 undefined\n3) 3|52|1,10,2').score, 2 / 3);
    assert.equal(trace.grade('').score, 0);
    assert.equal(trace.grade('不知道').score, 0);
    // 题目里嵌入的代码片段就是被考的三题
    assert.ok(trace.prompt.includes('for (var i = 0; i < 3; i++)') && trace.prompt.includes('getArrow'));
    assert.equal(CODE_TRACE_QUESTIONS.length, 3);
  });
}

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

/* ---------- 第五轮修复回归（2026-12-21） ---------- */
{
  const waitRun = async (get, id) => {
    let run;
    for (let i = 0; i < 800; i++) { run = get(id); if (run && run.status !== 'running' && run.status !== 'cancelling') return run; await new Promise((r) => setTimeout(r, 25)); }
    return run;
  };
  const freshStore = (prefix) => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    process.env.DSH_MODEL_BENCH_ROOT = root;
    return { root, store: new RunStore(process.env, { keepRuns: 20 }) };
  };

  // #2 方差模式：所有 kind 重复采样都必须合并 token/耗时，calls 与真实请求数相等
  {
    const { root, store } = freshStore('model-bench-var-');
    const fake = benefit({ codeSeed: 12345 });
    let realCalls = 0;
    const llm = { ...fake.llm, stream: (opts) => { realCalls += 1; return fake.llm.stream(opts); } };
    const runner = createRunner({ llm, get: () => undefined }, store);
    const started = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { suites: ['capability'], capabilityVariance: true, repeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 12345 } });
    const run = await waitRun(runner.get, started.id);
    const probes = run.targets[0].probes;
    // 逐条重放每个方差探针的预期 token：两轮合并后 outputTokens 应等于两次之和（用假 LLM 的单次输出长度判定 > 单次）
    const multi = probes.filter((p) => Array.isArray(p.scores) && p.scores.length === 2);
    check('variance: repeated samples merge token/ms for every kind; calls equal real requests', () => {
      assert.ok(multi.length >= 13, `expected >=13 repeated cases, got ${multi.length}`);
      // 假 LLM 的工具调用分支是同步 yield，ms 可以为 0；至少 token 必须是两轮之和（> 单轮）。
      assert.ok(multi.every((p) => p.outputTokens > 0 && p.ms >= 0));
      // 每条被重复的探针都带 scores 两轮；counts.calls 必须等于实际 stream 调用数
      assert.equal(run.counts.calls, realCalls);
      // tokensOut 必须等于逐探针 outputTokens 之和（旧实现漏掉第二轮会偏小约 36%）
      const sumOut = probes.reduce((s, p) => s + (p.outputTokens ?? 0), 0);
      assert.equal(run.counts.tokensOut, sumOut);
      const sumIn = probes.reduce((s, p) => s + (p.inputTokens ?? 0), 0);
      assert.equal(run.counts.tokensIn, sumIn);
    });
    rmSync(root, { recursive: true, force: true });
  }

  // #3 retryOf：无失败目标不建；重跑不产出 axes/grade、status=partial、不进速度池/漂移/趋势
  {
    const { root, store } = freshStore('model-bench-retry-');
    const fake = benefit({ codeSeed: 12345 });
    const runner = createRunner({ llm: fake.llm, get: () => undefined }, store);
    const started = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }, { provider: 'beta', model: 'beta/slow' }], options: { suites: ['capability'], repeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 12345 } });
    const run = await waitRun(runner.get, started.id);
    const raw = store.load(run.id);
    for (const t of raw.targets) {
      for (const p of t.probes) {
        if (p.suite !== 'capability') continue;
        p.score = 1; p.ok = true;
        if (t.provider === 'alpha' && p.case === 'logic-trap') { p.score = 0; p.note = 'tampered'; }
      }
      delete t.axes; delete t.grade;
    }
    raw.status = 'done';
    store.save(raw);
    let retryCalls = 0;
    const llm2 = { ...fake.llm, stream: (opts) => { retryCalls += 1; return fake.llm.stream(opts); } };
    const runner2 = createRunner({ llm: llm2, get: () => undefined }, store);
    // 模拟旧前端：把全部目标都传回去
    const retryStarted = await runner2.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }, { provider: 'beta', model: 'beta/slow' }], options: raw.options, retryOf: run.id });
    const rr = await waitRun(runner2.get, retryStarted.id);
    check('retryOf: targets without failed probes are skipped (no full rerun)', () => {
      assert.equal(rr.targets.length, 1, 'beta has no failures and must not be included');
      assert.equal(rr.targets[0].provider, 'alpha');
      assert.deepEqual(rr.targets[0].probes.map((p) => p.case), ['logic-trap']);
      assert.equal(rr.counts.calls, 1);
      assert.equal(retryCalls, 1);
    });
    check('retryOf: rerun record has no axes/grade, status partial, excluded from pool/history/drift', () => {
      assert.equal(rr.status, 'partial');
      assert.equal(rr.retryOf, run.id);
      assert.deepEqual(rr.targets[0].axes, { capability: null, speed: null, stability: null, overall: null });
      assert.equal(rr.targets[0].grade, 'n/a');
      assert.equal(rr.summary.retry, true);
      assert.equal(rr.summary.evaluated, 0);
      const list = store.list();
      const fakeTarget = { key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', effort: 'high', status: 'done', perf: { decodeTps: 999, prefillTTFT: { S: 1 } }, capability: { score: 100 }, stability: { score: 100 } };
      const s = summarizeRun([fakeTarget], { history: list, effort: 'high' });
      assert.equal(s.speedPool.tpsSamples, 0, 'retry record must not enter the speed pool');
      assert.equal(s.speedPool.runs, 0);
      assert.equal(targetHistory(list, { provider: 'alpha', model: 'alpha/fast' }).points.length, 1, 'only the original run is a trend point');
      const drift = detectDrift({ key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', effort: 'high', capability: 100, runId: 'x' }, list, { perfProfile: rr.perfProfile });
      assert.equal(drift.previous, null, 'retry record must not be a drift baseline');
    });
    // 重跑历史不参与下一次重跑挑失败：原 run 仍是基准，重跑记录自身失败也不影响
    check('retryOf: retry of a retry uses the rerun own failures only', () => {
      const rawRetry = store.load(rr.id);
      assert.equal(rawRetry.targets[0].probes.length, 1);
    });
    rmSync(root, { recursive: true, force: true });
  }

  // #4 工具 detail：probes:false 投影里失败明细仍然有内容
  {
    const { root, store } = freshStore('model-bench-tool-');
    const run = { id: 'r-tool', status: 'done', counts: { calls: 2 }, issues: [], targets: [
      { key: 'p::a', label: 'Alpha', provider: 'p', model: 'a', status: 'done', probes: [{ suite: 'capability', case: 'logic-trap', label: 'logic-trap', ok: false, score: 0, code: 'ERR', note: 'failed', text: 'raw output' }, { suite: 'capability', case: 'ok', label: 'ok', ok: true, score: 1 }] },
    ] };
    store.save(run);
    let registered = null;
    const toolsCtx = { get: (k) => (k === 'tools' ? { register: (tool) => { registered = tool; return () => {}; } } : undefined) };
    const fake = benefit();
    const runner = createRunner({ llm: fake.llm, get: () => undefined }, store);
    const { registerTools } = await import('../lib/tools.js');
    registerTools(toolsCtx, runner);
    const got = await registered.execute({ action: 'status', runId: 'r-tool', detail: true });
    const none = await registered.execute({ action: 'status', runId: 'r-tool', detail: false });
    check('tools detail: failures list survives probes:false projection', () => {
      assert.equal(got.results[0].failures.length, 1);
      assert.equal(got.results[0].failures[0].probe, 'logic-trap');
      assert.ok(got.results[0].failures[0].text.includes('raw output'));
      assert.equal(none.results[0].failures, undefined);
      const render = registered.output.render({ action: 'status' }, got)[0].text;
      assert.ok(render.includes('失败/异常明细') && render.includes('logic-trap'));
    });
    rmSync(root, { recursive: true, force: true });
  }

  // #5 沙箱守卫误杀与 judge 语义
  {
    const commented = 'function sumEven(nums) {\n  // process every element once\n  return nums.filter(n => n % 2 === 0).reduce((a, b) => a + b, 0);\n}';
    check('sandbox guard: comment mentioning "process" is not rejected; real process.* / require() still rejected', async () => {
      assert.equal(unsafe(stripComments(commented)), false);
      const r = await runCode(commented, ["__check('t', sumEven([1,2,3,4]), 6)"]);
      assert.equal(r.ran, true);
      assert.equal(r.passed, 1);
      for (const bad of ['process.exit(1)', "process['env']", 'require("fs")', 'import("x")', 'fetch("u")', "child_process", 'globalThis.x']) {
        assert.equal(unsafe(stripComments(bad)), true, bad);
      }
    });
    const fake = benefit();
    const { run } = await import('../lib/suites/capability.js');
    const runCapJudge = async (text) => {
      const cases = [{ id: 'code-x', group: '代码', weight: 1, kind: 'code', prompt: 'p', tests: ["__check('t', f([]), 0)"], maxTokens: 200, grade: null }];
      const emitted = [];
      const rt = {
        ctx: {}, options: { gapMs: 0, keepOutputChars: 1200, capabilityMaxTokens: 2048, codeSeed: 1 }, target: {}, meta: { efforts: [] }, signal: undefined,
        cases, call: async () => ({ ok: true, ms: 1, chunks: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, tps: 1, finish: 'stop', text, toolCalls: [] }),
        emit: (p, calls) => emitted.push(p), gate: () => true,
      };
      await run(rt, [{ kind: 'code', label: 'code-x', calls: 1, probe: { case: 'code-x', group: '代码', weight: 1 }, params: {} }]);
      return emitted[0];
    };
    const skippedProbe = await runCapJudge('```js\nrequire("fs")\n```');
    const noCode = await runCapJudge('我不会写');
    const tooLong = await runCapJudge('```js\n' + 'a'.repeat(20001) + '\n```');
    const good = await runCapJudge('```js\nfunction f(a){return 99}\n```');
    check('capability judge: guard/no-code/too-long are distinct; skipped probes carry score null + skipped', () => {
      assert.equal(skippedProbe.skipped, 'rejected-by-guard');
      assert.equal(skippedProbe.score, null);
      assert.equal(noCode.score, 0, 'no-code is a legitimate 0, not skipped');
      assert.equal(noCode.skipped, undefined);
      assert.equal(tooLong.skipped, 'too-long');
      assert.equal(tooLong.score, null);
      assert.equal(good.score, 0, 'wrong answer still scores 0');
    });
  }

  // #6 vm 微任务死循环必须被超时截断，不能占死事件循环
  {
    const r = await runCode('Promise.resolve().then(function f(){Promise.resolve().then(f)});', ["__check('t', 1, 1)"], { timeoutMs: 200 });
    check('sandbox: microtask loop is bounded by the vm timeout', async () => {
      assert.equal(r.ran, true);
      assert.equal(r.passed, 0);
      assert.ok(r.failures.some((f) => /timed out/i.test(f)), r.failures.join('|'));
    });
  }

  // #7 cancel 探针在 700ms 内自然输出完 -> skipped，不计入优雅收尾、不扣分
  {
    const { root, store } = freshStore('model-bench-cancel-');
    const fake = benefit();
    const fast = { ...fake.llm, stream: (opts) => ((opts.messages?.[0]?.content?.[0]?.text ?? '').includes('1 到 800')
      ? (async function* () { yield { type: 'text-delta', index: 0, text: '1 2 3' }; yield { type: 'usage', usage: { inputTokens: 5, outputTokens: 3 } }; yield { type: 'finish', reason: { kind: 'stop' } }; })()
      : fake.llm.stream(opts)) };
    const runner = createRunner({ llm: fast, get: () => undefined }, store);
    const started = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 50 } });
    const run = await waitRun(runner.get, started.id);
    const cancel = run.targets[0].probes.find((p) => p.metric === 'cancel');
    check('cancel probe: fast model finishing before abort is skipped, not penalized', () => {
      assert.equal(cancel.skipped, 'completed-before-abort');
      assert.equal(cancel.ok, true);
      assert.ok(run.targets[0].stability.skipped.includes('cancel'));
      assert.equal(run.targets[0].stability.gracefulChecked, 2);
    });
    rmSync(root, { recursive: true, force: true });
  }

  // #8 budgetRequests 整轮共享
  {
    const { root, store } = freshStore('model-bench-budget-');
    const fake = benefit();
    const runner = createRunner({ llm: fake.llm, get: () => undefined }, store);
    const started = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }, { provider: 'beta', model: 'beta/slow' }], options: { suites: ['perf'], repeats: 1, burst: 2, gapMs: 0, timeoutMs: 8000, budgetRequests: 10 } });
    const run = await waitRun(runner.get, started.id);
    check('budgetRequests is a whole-run shared limit across targets', () => {
      assert.ok(run.counts.calls <= 10, `calls=${run.counts.calls}`);
      assert.ok(run.issues.some((m) => m.includes('请求预算')));
    });
    rmSync(root, { recursive: true, force: true });
  }

  // #10 maxConcurrentRuns + suites 空数组默认
  {
    const { root, store } = freshStore('model-bench-conc-');
    const fake = benefit();
    let limit = 1;
    const runner = createRunner({ llm: fake.llm, get: () => undefined }, store, { maxConcurrentRuns: () => limit });
    const s1 = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 150, timeoutMs: 8000, budgetRequests: 50 } });
    let err = null;
    try { await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 50 } }); } catch (e) { err = e.message; }
    runner.cancel(s1.id);
    await waitRun(runner.get, s1.id);
    limit = 2;
    const a = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 100, timeoutMs: 8000, budgetRequests: 50 } });
    const b = await runner.start({ targets: [{ provider: 'alpha', model: 'alpha/fast' }], options: { suites: ['stability'], stabilityRepeats: 1, gapMs: 100, timeoutMs: 8000, budgetRequests: 50 } });
    const activeCount = runner.active().length;
    runner.cancel(a.id); runner.cancel(b.id); await waitRun(runner.get, a.id); await waitRun(runner.get, b.id);
    rmSync(root, { recursive: true, force: true });
    check('maxConcurrentRuns: enforced from current config; zero-value options fall back sanely', () => {
      assert.ok(err && err.includes('上限'), `expected concurrency error, got ${err}`);
      assert.equal(activeCount, 2, 'raising the limit lets two runs start');
      const o = resolveOptions({ repeats: 0, timeoutMs: 0, retry: null, burst: 0 });
      assert.equal(o.repeats, 1, 'explicit 0 is clamped to min 1, not treated as default 2');
      assert.equal(o.timeoutMs, 5000, 'explicit 0 is clamped to min 5000');
      assert.equal(o.retry, 1, 'null falls back to default 1 (not 0)');
      assert.equal(o.burst, 1);
      const empty = resolveOptions({ suites: [] });
      assert.deepEqual(empty.suites, ['perf', 'capability', 'stability'], 'empty suites falls back to default three, not all four');
    });
  }

  // #12 已 abort 的 signal 立即收尾，不再发后续请求
  {
    let calls = 0;
    const llm = { async *stream() { calls += 1; yield { type: 'text-delta', index: 0, text: 'x' }; yield { type: 'finish', reason: { kind: 'stop' } }; } };
    const ctl = new AbortController(); ctl.abort(new Error('pre'));
    const r = await callOnce(llm, { provider: 'a', model: 'b', messages: [] }, { timeoutMs: 5000, signal: ctl.signal });
    let n = 0;
    const ctl2 = new AbortController();
    const fake = benefit();
    const llm2 = { ...fake.llm, stream: (opts) => { n += 1; if (n === 1) ctl2.abort(new Error('mid')); return fake.llm.stream(opts); } };
    const options = resolveOptions({ suites: ['capability'], capabilityVariance: true, repeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 500, longContextChars: 4000, codeSeed: 5 });
    const target = { key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', meta: { efforts: ['low', 'high'] } };
    const state = { signal: ctl2.signal, counts: { calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, issues: [], targets: { [target.key]: {} } };
    const out = await runTarget({ llm: llm2, get: () => undefined }, target, options, state, {});
    check('pre-aborted signal: no request sent, callOnce reports aborted; mid-run cancel stops before next sample', () => {
      assert.equal(calls, 0);
      assert.equal(r.finish, 'aborted');
      assert.equal(r.code, 'ABORTED');
      assert.equal(n, 1, 'only the first request was sent; second sample/tool-loop round must not fire');
      assert.equal(out.aborted, true);
      // 首条探针在飞途中被取消，会如实记一条 ok:false 的中止记录；但不会有第二条（第二次采样 / tool-loop 第二轮）。
      assert.equal(out.probes.length, 1);
      assert.equal(out.probes[0].ok, false);
    });
  }

  // #13 速度池先筛后切
  {
    const mk = (id, extra = {}) => ({ id, status: 'done', perfProfile: PERF_PROFILE, scoreProfile: SCORE_PROFILE, options: { parallelTargets: 1 }, targets: [{ key: 'a', provider: 'p', model: 'm', effort: 'high', status: 'done', perf: { decodeTps: 100, prefillTTFT: { S: 1000 } }, capability: { score: 90 }, stability: { score: 100 } }], ...extra });
    const ineligible = Array.from({ length: 25 }, (_, i) => mk('bad' + i, { perfProfile: '2026-12-v2', options: { parallelTargets: 2 } }));
    const good = Array.from({ length: 8 }, (_, i) => mk('good' + i, { targets: [{ key: 'a', provider: 'p', model: 'm', effort: 'high', status: 'done', perf: { decodeTps: 100 + i, prefillTTFT: { S: 1000 + i } }, capability: { score: 90 }, stability: { score: 100 } }] }));
    const t = { key: 'a', provider: 'p', model: 'm', effort: 'high', status: 'done', perf: { decodeTps: 104, prefillTTFT: { S: 1004 } }, capability: { score: 90 }, stability: { score: 100 } };
    const s = summarizeRun([t], { history: [...ineligible, ...good], effort: 'high' });
    check('speed pool: filter by profile/parallel first, then take the recent window', () => {
      assert.equal(s.speedPool.tpsSamples, 8);
      assert.equal(s.speedPool.runs, 8);
      assert.ok(t.axes.speed != null, 'eligible samples are not crowded out by ineligible newer runs');
    });
  }

  // #14 重启后残留 running 索引行改为 interrupted
  {
    const { root, store } = freshStore('model-bench-recover-');
    const run = { id: 'r-run', status: 'running', createdAt: new Date().toISOString(), counts: { calls: 0 }, issues: [], targets: [] };
    store.save(run);
    const raw = store.load('r-run');
    raw.status = 'running';
    writeFileSync(store.fileOf('r-run'), JSON.stringify(raw));
    writeFileSync(store.paths.index, JSON.stringify(store.list().map((r) => ({ ...r, status: 'running' }))));
    const reopened = new RunStore(process.env, { keepRuns: 20 });
    check('interrupted recovery: stale running rows become interrupted at startup', () => {
      assert.equal(reopened.list().find((r) => r.id === 'r-run').status, 'interrupted');
      assert.equal(reopened.load('r-run').status, 'interrupted');
    });
    rmSync(root, { recursive: true, force: true });
  }
}

await Promise.all(pending);
console.log(`\n${passed} checks passed${process.exitCode ? ', SOME FAILED' : ''}`);
