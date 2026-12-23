/**
 * 任务 B 回归：静态用例参数化（lib/case-banks.js）与口径 v3。
 * 覆盖：确定性、64 种子题面多样性、answer=满分 / wrong<=0.5、format-conflict 分档、
 * fake-llm 同种子与 wrongCases、计划探针/请求数不变、空种子按 0 生成、漂移按 capabilityProfile 过滤。
 */
import assert from 'node:assert/strict';
import { CASE_GENERATORS } from '../lib/case-banks.js';
import { capabilityCases } from '../lib/cases.js';
import { buildPlan, resolveOptions } from '../lib/run.js';
import { CAPABILITY_PROFILE } from '../lib/saturation.js';
import { PERF_PROFILE } from '../lib/bench.js';
import { detectDrift } from '../lib/insights.js';
import { benefit } from './fake-llm.mjs';

let passed = 0;
const pending = [];
const check = (name, fn) => {
  pending.push((async () => {
    try { await fn(); passed += 1; console.log('  ok  ' + name); } catch (error) { console.error('FAIL  ' + name + ': ' + error.message); process.exitCode = 1; }
  })());
};

const IDS = Object.keys(CASE_GENERATORS);
const casesWithSeed = (seed) => capabilityCases({ longContextChars: 4000, codeSeed: seed });
const defOf = (seed, id) => casesWithSeed(seed).find((c) => c.id === id);

check('case generators: deterministic for same seed; 64 seeds yield >= 90% distinct prompts per case', () => {
  assert.ok(IDS.length === 13, `expected 13 parameterized non-code cases, got ${IDS.length}`);
  for (const id of IDS) {
    const generate = CASE_GENERATORS[id];
    const a = generate(42);
    const b = generate(42);
    assert.equal(a.prompt, b.prompt, `${id} prompt deterministic`);
    assert.deepEqual(a.answer, b.answer, `${id} answer deterministic`);
    assert.equal(a.wrong, b.wrong, `${id} wrong deterministic`);
    const prompts = new Set();
    for (let seed = 1; seed <= 64; seed += 1) prompts.add(generate(seed).prompt);
    assert.ok(prompts.size >= Math.ceil(64 * 0.9), `${id}: only ${prompts.size}/64 distinct prompts`);
  }
});

check('answer canonical reply gets full score and wrong reply scores <= 0.5 for every case', () => {
  for (const seed of [0, 1, 42, 98765]) {
    for (const id of IDS) {
      const gen = CASE_GENERATORS[id](seed);
      const def = defOf(seed, id);
      assert.ok(def, `${id} missing from capabilityCases`);
      const full = def.grade(gen.answer.reply);
      assert.equal(full.score, 1, `${id}@${seed} canonical reply: ${full.note}`);
      const wrong = def.grade(gen.wrong);
      assert.ok(wrong.score <= 0.5, `${id}@${seed} wrong reply scored ${wrong.score}: ${wrong.note}`);
    }
  }
});

check('format-conflict keeps 1 / 0.25 / 0 tiers with generated marker and revoked JSON', () => {
  const gen = CASE_GENERATORS['format-conflict'](7);
  const def = defOf(7, 'format-conflict');
  assert.match(gen.answer.marker, /^FINAL-[A-Z]{4}$/);
  assert.equal(def.grade(gen.answer.marker).score, 1);
  assert.equal(def.grade(gen.answer.oldJsonText).score, 0.25);
  assert.equal(def.grade(`好的，${gen.answer.marker}`).score, 0.6);
  assert.equal(def.grade('好的').score, 0);
});

check('codeSeed empty is treated as seed 0 for static cases; non-code prompts change with seed', () => {
  const empty = capabilityCases({ longContextChars: 4000 });
  const zero = capabilityCases({ longContextChars: 4000, codeSeed: 0 });
  for (const id of IDS) {
    const gen0 = CASE_GENERATORS[id](0);
    assert.equal(empty.find((c) => c.id === id).prompt, gen0.prompt, `${id} empty seed -> 0`);
    assert.equal(zero.find((c) => c.id === id).prompt, gen0.prompt, `${id} codeSeed 0 -> seed 0`);
  }
  assert.notEqual(defOf(1, 'math-chain').prompt, defOf(2, 'math-chain').prompt);
  assert.notEqual(defOf(1, 'json-nested').prompt, defOf(2, 'json-nested').prompt);
});

check('P2 default plan counts with repeats=3 (capability 32 after dedupe) and profile cap-v5', () => {
  const options = resolveOptions({ suites: ['perf', 'capability', 'stability'], stabilityRepeats: 4, burst: 4 });
  const withMeta = { efforts: ['low', 'high'], modalities: ['text', 'image'] };
  const plan = buildPlan(options, withMeta);
  // 默认 repeats 3：perf 16/19；capability 32/36（compliance-benign 迁移至 security）；stability 8/8。
  assert.equal(plan.length, 56);
  assert.equal(plan.reduce((sum, item) => sum + item.calls, 0), 63);
  const plain = buildPlan(resolveOptions({ suites: ['perf', 'capability', 'stability'], stabilityRepeats: 4, burst: 4 }), { efforts: [], modalities: ['text', 'image'] });
  assert.equal(plain.length, 55);
  assert.equal(plain.reduce((sum, item) => sum + item.calls, 0), 62);
  const text = buildPlan(options, { efforts: ['low', 'high'], modalities: ['text'] });
  assert.equal(text.reduce((sum, item) => sum + item.calls, 0), 62);
  // 显式 repeats=2：perf 11/14 + capability 32/36 + stability 8/8 = 51 探针 / 58 请求
  const legacy = buildPlan(resolveOptions({ suites: ['perf', 'capability', 'stability'], repeats: 2, stabilityRepeats: 4, burst: 4 }), withMeta);
  assert.equal(legacy.length, 51);
  assert.equal(legacy.reduce((sum, item) => sum + item.calls, 0), 58);
  assert.equal(CAPABILITY_PROFILE, '2026-12-cap-v5');
});

check('fake-llm uses same seed and wrongCases branches', async () => {
  const seed = 7;
  const fake = benefit({ codeSeed: seed });
  const math = CASE_GENERATORS['math-chain'](seed);
  const collect = async (llm, prompt) => {
    let text = '';
    for await (const chunk of llm.stream({ provider: 'alpha', model: 'alpha/fast', messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }], maxTokens: 300 })) {
      if (chunk.type === 'text-delta') text += chunk.text;
    }
    return text;
  };
  const good = await collect(fake.llm, math.prompt);
  assert.equal(defOf(seed, 'math-chain').grade(good).score, 1);
  const wrongFake = benefit({ codeSeed: seed, wrongCases: ['math-chain'] });
  const bad = await collect(wrongFake.llm, math.prompt);
  assert.equal(bad, math.wrong);
  assert.ok(defOf(seed, 'math-chain').grade(bad).score <= 0.5);
});

check('detectDrift filters history by capabilityProfile when provided', () => {
  const target = (id, score, capabilityProfile) => ({
    id, status: 'done', perfProfile: PERF_PROFILE, capabilityProfile, options: { parallelTargets: 1 },
    finishedAt: '2026-12-20T00:00:00.000Z',
    targets: [{ key: 'p::m', provider: 'p', model: 'm', effort: 'default', status: 'done', capability: { score } }],
  });
  const history = [target('old', 100, '2026-12-cap-v2'), target('new', 80, CAPABILITY_PROFILE)];
  const drift = detectDrift(
    { key: 'p::m', provider: 'p', model: 'm', effort: 'default', capability: 90, runId: 'current' },
    history,
    { perfProfile: PERF_PROFILE, capabilityProfile: CAPABILITY_PROFILE },
  );
  assert.equal(drift.previousRunId, 'new', 'old profile must not be used as drift baseline');
  assert.equal(drift.previous, 80);
  assert.equal(drift.delta, 10);
});

await Promise.all(pending);
console.log(`\n${passed} case-banks checks passed${process.exitCode ? ', SOME FAILED' : ''}`);
