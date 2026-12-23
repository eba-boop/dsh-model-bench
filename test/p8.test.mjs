import test from 'node:test';
import assert from 'node:assert/strict';
import { buildManifest, signManifest, verifyManifest, generateSigningKey, canonicalJson, BENCH_SPEC_VERSION } from '../lib/bench-spec.js';
import { rejudgeManifest } from '../lib/rejudge.js';
import { capabilityCases, GRADER_VERSION } from '../lib/cases.js';
import { generateLogicTrap } from '../lib/case-banks.js';

const cases = capabilityCases({ longContextChars: 4000, codeSeed: 20261220 });
const logicAnswer = generateLogicTrap(20261220).answer.reply;
function makeRun() {
  return {
    id: 'spec-run-1', status: 'done', createdAt: '2026-12-23T00:00:00.000Z', finishedAt: '2026-12-23T00:01:00.000Z',
    perfProfile: '2026-12-v3', capabilityProfile: '2026-12-cap-v6', scoreProfile: '2026-12-score-v3',
    suiteVersion: '2027-01-suite-v1', graderVersion: GRADER_VERSION, pluginVersion: '0.2.0', hostVersion: '0.3.0-rc.4',
    seedList: [20261220], promptSetHash: 'a'.repeat(24),
    graderHashes: Object.fromEntries(cases.map((c) => [c.id, c.graderHash])),
    options: { suites: ['capability'], codeSeed: 20261220, longContextChars: 4000, effort: 'default', pricing: {} },
    counts: { calls: 3, tokensIn: 30, tokensOut: 12 },
    targets: [{
      key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', label: 'Alpha', effort: 'default', status: 'done',
      probes: [
        { suite: 'capability', case: 'logic-trap', label: 'logic-trap', score: 1, ok: true, text: logicAnswer, ttftMs: 10 },
        { suite: 'capability', case: 'json-strict', label: 'json-strict', score: 0, ok: true, text: 'not json' },
        { suite: 'capability', case: 'vision-describe', label: 'vision-describe', skipped: 'no-vision-modality', score: null },
      ],
    }],
  };
}

test('bench-spec v1: manifest contains required fields, sign/verify and tamper detection', () => {
  const keys = generateSigningKey();
  const run = makeRun();
  const manifest = buildManifest(run, { apiParams: { temperature: 0 } });
  assert.equal(manifest.specVersion, BENCH_SPEC_VERSION);
  assert.ok(manifest.manifestHash && /^[0-9a-f]{64}$/.test(manifest.manifestHash));
  for (const field of ['modelSnapshots', 'apiParams', 'versions', 'region', 'samples', 'graderHashes', 'rawOutputs', 'envFingerprint']) assert.ok(field in manifest, field);
  assert.equal(manifest.rawOutputs['alpha::alpha/fast::capability::logic-trap'].text, logicAnswer);
  const signed = signManifest(manifest, keys.privateKey);
  assert.equal(signed.signature.alg, 'Ed25519');
  assert.equal(verifyManifest(signed, keys.publicKey).valid, true);
  assert.equal(verifyManifest(signed).valid, true, 'self-contained publicKey verification');
  const tampered = { ...signed, rawOutputs: { ...signed.rawOutputs, 'alpha::alpha/fast::capability::logic-trap': { ...signed.rawOutputs['alpha::alpha/fast::capability::logic-trap'], text: '999' } } };
  assert.equal(verifyManifest(tampered).valid, false);
  assert.equal(JSON.stringify(JSON.parse(canonicalJson({ b: 1, a: 2 }))), '{"a":2,"b":1}');
});

test('offline rejudge verifies hashes + signature and re-runs local graders on raw outputs', async () => {
  const keys = generateSigningKey();
  const signed = signManifest(buildManifest(makeRun()), keys.privateKey);
  const report = await rejudgeManifest(signed, { publicKeyPem: keys.publicKey });
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.verification.valid, true);
  assert.ok(report.matched >= 2);
  assert.equal(report.mismatched, 0);
  // 篡改 raw output 但不改签名：hash/签名校验先失败
  const bad = JSON.parse(JSON.stringify(signed));
  bad.rawOutputs['alpha::alpha/fast::capability::logic-trap'].text = '999';
  const badReport = await rejudgeManifest(bad, { publicKeyPem: keys.publicKey });
  assert.equal(badReport.ok, false);
  assert.equal(badReport.stage, 'verify');
});
