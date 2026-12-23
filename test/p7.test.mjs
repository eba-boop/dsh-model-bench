import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PUBLIC_SUITES, PUBLIC_SUITE_VERSION, loadPublicSuite, perturbItem, memorizationSignal, contaminationStatus, discriminationAccept, dualTrackReport, hashJson } from '../lib/public-suite.js';
import { runTarget } from '../lib/bench.js';
import { resolveOptions } from '../lib/run.js';
import { benefit } from './fake-llm.mjs';

test('public suite registry covers all required layers with fixed versions; missing dataset reports unavailable', () => {
  for (const id of ['mmlu-pro', 'gpqa-diamond', 'ifeval', 'math-500', 'aime', 'humaneval-plus', 'livecodebench', 'bfcl-v3', 'ruler', 'xstest', 'mmmu', 'zh-special']) {
    assert.ok(PUBLIC_SUITES[id], `missing ${id}`);
    assert.ok(PUBLIC_SUITES[id].version);
  }
  assert.equal(PUBLIC_SUITE_VERSION, '2027-01-public-v1');
  const miss = loadPublicSuite('mmlu-pro', { dir: join(tmpdir(), 'no-such-public-dir') });
  assert.equal(miss.available, false);
  assert.match(miss.reason, /not installed/);
  const dir = mkdtempSync(join(tmpdir(), 'public-suite-'));
  try {
    mkdirSync(join(dir, 'mmlu-pro'), { recursive: true });
    writeFileSync(join(dir, 'mmlu-pro', 'v1.json'), JSON.stringify([{ id: 'q1', prompt: '2+2?', options: ['3', '4'], answer: '4' }]));
    const ok = loadPublicSuite('mmlu-pro', { dir });
    assert.equal(ok.available, true);
    assert.equal(ok.items.length, 1);
    assert.match(ok.promptSetHash, /^[0-9a-f]{24}$/);
    assert.match(ok.graderHash, /^[0-9a-f]{24}$/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('perturbation / memorization / contamination / discrimination / dual-track report', () => {
  const item = { id: 'q1', prompt: '1+1?', options: ['A', 'B', 'C'], answer: 'A' };
  const p = perturbItem(item, 7);
  assert.equal(p.perturbed, true);
  assert.notEqual(p.prompt, item.prompt);
  assert.match(p.perturbationHash, /^[0-9a-f]{24}$/);
  assert.equal(hashJson(p), hashJson(perturbItem(item, 7)));
  assert.equal(memorizationSignal(0.9, 0.4).suspect, true);
  assert.equal(memorizationSignal(0.8, 0.75).suspect, false);
  assert.equal(contaminationStatus('m@1', [{ modelVersion: 'm@1', contaminated: true }]).delist, true);
  assert.equal(contaminationStatus('m@1', [{ modelVersion: 'm@1', note: '干净' }]).delist, false);
  assert.equal(discriminationAccept({ topRate: 0.9, weakRate: 0.2 }).pass, true);
  assert.equal(discriminationAccept({ topRate: 0.97, weakRate: 0.2 }).pass, false);
  assert.equal(discriminationAccept({ topRate: 0.9, weakRate: 0.08 }).pass, false);
  const report = dualTrackReport({ publicItems: [{ id: 1 }, { id: 2 }], publicResults: [{ id: 1, pass: true }, { id: 2, pass: false }], sealedItems: [], sealedResults: [] });
  assert.equal(report.public.passRate, 0.5);
  assert.equal(report.sealed.available, false);
});

test('long-horizon agent task (6 tool rounds) succeeds in real temp-dir sandbox', async () => {
  const fake = benefit({ codeSeed: 7 });
  const options = resolveOptions({ suites: ['agent'], gapMs: 0, timeoutMs: 5000, budgetRequests: 200, agentRounds: 8 });
  const target = { key: 'alpha::alpha/fast', provider: 'alpha', model: 'alpha/fast', meta: { efforts: ['low', 'high'] } };
  const state = { signal: undefined, counts: { calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, issues: [], targets: { [target.key]: {} } };
  const out = await runTarget({ llm: fake.llm }, target, options, state, {});
  const probe = out.probes.find((p) => p.case === 'agent-long-8');
  assert.ok(probe, 'long task probe emitted');
  assert.equal(probe.score, 1, probe.why);
  assert.equal(probe.toolTrace.length, 5);
});
