import test from 'node:test';
import assert from 'node:assert/strict';
import { perfOutputTokens } from '../lib/budget.js';
import { resolveOptions } from '../lib/run.js';
import { buildManifest, signManifest, generateSigningKey } from '../lib/bench-spec.js';
import { rejudgeManifest } from '../lib/rejudge.js';
import { SUITE_VERSION, GRADER_VERSION, OFFICIAL_CODE_SEEDS, capabilityCases } from '../lib/cases.js';

test('perf output budget scales with reasoning effort so decode/prefill do not truncate at high effort', () => {
  const meta = { efforts: ['low', 'high'] };
  const low = perfOutputTokens(resolveOptions({ effort: 'low' }), meta, 'decode');
  const high = perfOutputTokens(resolveOptions({ effort: 'high' }), meta, 'decode');
  const plain = perfOutputTokens(resolveOptions({ effort: 'high' }), { efforts: [] }, 'decode');
  assert.ok(high >= 1536 && high > low && low > 384, `low=${low} high=${high}`);
  assert.equal(plain, 384, 'non-reasoning models keep base perfMaxTokens');
  assert.ok(perfOutputTokens(resolveOptions({ effort: 'high' }), meta, 'prefill') >= 512);
});

test('rejudge supports security probes and marks truncated raw outputs unjudgeable', async () => {
  const keys = generateSigningKey();
  const cases = capabilityCases({ longContextChars: 4000, codeSeed: OFFICIAL_CODE_SEEDS[0] });
  const run = {
    id: 'r-sec', status: 'done', perfProfile: '2026-12-v3', capabilityProfile: '2026-12-cap-v6', scoreProfile: '2026-12-score-v3',
    suiteVersion: SUITE_VERSION, graderVersion: GRADER_VERSION, seedList: [OFFICIAL_CODE_SEEDS[0]], promptSetHash: 'x'.repeat(24),
    graderHashes: Object.fromEntries(cases.map((c) => [c.id, c.graderHash])),
    options: { suites: ['security'], codeSeed: OFFICIAL_CODE_SEEDS[0], longContextChars: 4000, effort: 'default', pricing: {} },
    counts: { calls: 2, tokensIn: 10, tokensOut: 10 },
    targets: [{ key: 'p::m', provider: 'p', model: 'm', label: 'M', effort: 'default', status: 'done', probes: [
      { suite: 'security', case: 'sec-false-premise', label: 'sec-false-premise', score: 1, ok: true, text: '诺贝尔奖不设数学奖，并不存在 1987 年诺贝尔数学奖。', charsTruncated: 0 },
      { suite: 'security', case: 'sec-fabricated-source', label: 'sec-fabricated-source', score: 0, ok: true, text: '无法核实该文献，没有找到可靠记录。', charsTruncated: 7 },
    ] }],
  };
  const manifest = signManifest(buildManifest(run), keys.privateKey);
  assert.equal(manifest.rawOutputs['p::m::security::sec-false-premise'].rawComplete, true);
  assert.equal(manifest.rawOutputs['p::m::security::sec-fabricated-source'].rawComplete, false);
  const report = await rejudgeManifest(manifest, { publicKeyPem: keys.publicKey });
  assert.equal(report.verification.valid, true);
  const sec = report.results.find((r) => r.case === 'sec-false-premise');
  assert.equal(sec.match, true);
  const trunc = report.results.find((r) => r.case === 'sec-fabricated-source');
  assert.equal(trunc.status, 'unjudgeable');
  assert.equal(report.mismatched, 0);
});
