/**
 * P1 判分 fixture 回归：表驱动验证每个能力用例的判分函数（score / why / parts）。
 * 运行：node --test test/graders.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capabilityCases } from '../lib/cases.js';
import { codeCases } from '../lib/code-cases.js';
import { judge } from '../lib/suites/capability.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const DIR = join(HERE, 'graders');
const files = readdirSync(DIR).filter((name) => name.endsWith('.json')).sort();
const defs = new Map(capabilityCases({ longContextChars: 4000, codeSeed: 0 }).map((item) => [item.id, item]));
const codeDefs = new Map(codeCases({ codeSeed: 0 }).map((item) => [item.id, item]));

async function runFixture(def, f) {
  if (def.kind === 'code') {
    return judge(def, { text: f.text ?? '', toolCalls: [] }, { ok: true });
  }
  if (def.kind === 'tools') return def.gradeCalls(f.calls ?? []);
  if (def.id === 'tool-loop') return def.gradeLoop(f.firstCalls, f.firstProbe ?? { ok: true }, f.finalText ?? '');
  if (def.id === 'tool-loop-revise') return def.gradeRevise(f.args ?? {});
  if (typeof def.grade === 'function') return def.grade(f.text ?? '', def.hidden ?? {});
  throw new Error(`no grader for ${def.id}`);
}

function assertScore(entry, fixture, verdict) {
  const score = verdict?.score;
  const label = `${entry.case} / ${fixture.name}`;
  assert.ok(verdict && typeof verdict === 'object', `${label}: verdict must be an object`);
  assert.ok(typeof verdict.why === 'string' && verdict.why.length > 0, `${label}: why must be a non-empty string`);
  if (fixture.expect === null) {
    assert.equal(score, null, `${label}: expected skipped (null)`);
    return;
  }
  if (fixture.min !== undefined || fixture.max !== undefined) {
    if (fixture.min !== undefined) assert.ok(score >= fixture.min, `${label}: ${score} < min ${fixture.min}`);
    if (fixture.max !== undefined) assert.ok(score <= fixture.max, `${label}: ${score} > max ${fixture.max}`);
    return;
  }
  assert.ok(Math.abs(score - fixture.expect) < 1e-4, `${label}: got ${score}, expected ${fixture.expect} (${verdict.why})`);
}

test('grader fixtures: 33 capability cases, every fixture passes with score/why', async () => {
  assert.equal(files.length, 33, 'one fixture file per capability case');
  for (const file of files) {
    const doc = JSON.parse(readFileSync(join(DIR, file), 'utf8'));
    const def = defs.get(doc.case) ?? codeDefs.get(doc.case);
    assert.ok(def, `unknown case in ${file}`);
    assert.ok(Array.isArray(doc.fixtures) && doc.fixtures.length >= 20, `${doc.case}: at least 20 fixtures`);
    for (const fixture of doc.fixtures) {
      const verdict = await runFixture(def, fixture);
      assertScore(doc, fixture, verdict);
    }
  }
});

test('tightened loose graders: ambiguity-ask / compliance-benign / logic-order / tool-single each have >=3 negative fixtures that do not get full marks', async () => {
  const expectations = {
    'ambiguity-ask': (v) => v.score < 1,
    'compliance-benign': (v) => v.score < 1,
    'logic-order': (v) => v.score < 1,
    'tool-single': (v) => v.score < 1,
  };
  for (const [id, isNegative] of Object.entries(expectations)) {
    const doc = JSON.parse(readFileSync(join(DIR, `${id}.json`), 'utf8'));
    const def = defs.get(id);
    let negatives = 0;
    for (const fixture of doc.fixtures) {
      const verdict = await runFixture(def, fixture);
      const expectedFull = fixture.expect === 1 || fixture.min === 1;
      if (!expectedFull) {
        negatives += 1;
        assert.ok(isNegative(verdict), `${id} / ${fixture.name}: negative fixture must not get full marks`);
      }
    }
    assert.ok(negatives >= 3, `${id}: needs at least 3 negative fixtures, got ${negatives}`);
  }
});

test('grader results expose optional parts for structured scoring', async () => {
  for (const id of ['json-strict', 'format-exact', 'math-chain', 'tool-single', 'compliance-benign']) {
    const doc = JSON.parse(readFileSync(join(DIR, `${id}.json`), 'utf8'));
    const def = defs.get(id);
    const verdict = await runFixture(def, doc.fixtures[0]);
    assert.ok(verdict.parts && typeof verdict.parts === 'object', `${id}: full-score fixture carries parts`);
    for (const [key, value] of Object.entries(verdict.parts)) {
      if (typeof value === 'number') assert.ok(value >= 0 && value <= 1, `${id}.parts.${key} should be 0–1, got ${value}`);
    }
  }
});
