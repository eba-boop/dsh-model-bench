/**
 * P1 沙箱回归（node:test）：worker_threads 独立线程 + 资源上限 + 墙钟超时，vm 作为第二道防线。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runCode, runCodeSync, unsafe, stripComments, SANDBOX_RESOURCE_LIMITS } from '../lib/sandbox.js';

test('guard rejects dangerous snippets before spawning a worker', async () => {
  for (const snippet of ['require("fs")', 'process.exit(1)', 'fetch("http://x")', 'eval("1")', 'Function("return 1")()', 'child_process']) {
    const r = await runCode(`function f(){ ${snippet} }`, ["__check('t', 1, 1)"]);
    assert.equal(r.ran, false, snippet);
    assert.equal(r.skipped, 'rejected-by-guard', snippet);
  }
  assert.equal(unsafe(stripComments('// process every item\nfunction f(){return 1}')), false);
});

test('normal code passes in worker and cannot see host process/require/globalThis', async () => {
  const r = await runCode('function sumEven(nums){return nums.filter(n=>n%2===0).reduce((a,b)=>a+b,0)}', ["__check('t1', sumEven([1,2,3,4]), 6)", "__check('t2', sumEven([]), 0)"]);
  assert.equal(r.passed, 2);
  assert.equal(r.ran, true);
  const probe = await runCode('function probe(){return typeof process + "/" + typeof require}', ["__check('t', probe(), 'undefined/undefined')"]);
  assert.equal(probe.passed, 1, probe.failures.join(' | '));
  // constructor.constructor string compilation is blocked by vm's codeGeneration.strings=false
  const escape = await runCode('function f(){return ({}).constructor.constructor("return 1")()}', ["__check('t', f(), 1)"]);
  assert.equal(escape.passed, 0);
});

test('infinite loop is terminated by wall-clock timeout without blocking the host event loop', async () => {
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 10);
  const started = Date.now();
  const r = await runCode('while(true){}', ["__check('t', 1, 1)"], { timeoutMs: 120, wallTimeoutMs: 1200 });
  const elapsed = Date.now() - started;
  clearInterval(timer);
  assert.equal(r.ran, true);
  assert.ok(r.failures.some((f) => /timed out|timeout/i.test(f)), r.failures.join(' | '));
  assert.ok(elapsed < 3000, `should terminate fast, took ${elapsed}ms`);
  assert.ok(ticks > 0, 'host event loop kept ticking while worker was stuck');
});

test('infinite microtask loop is bounded inside worker', async () => {
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 10);
  const started = Date.now();
  const r = await runCode('Promise.resolve().then(function f(){Promise.resolve().then(f)});', ["__check('t', 1, 1)"], { timeoutMs: 200, wallTimeoutMs: 1200 });
  const elapsed = Date.now() - started;
  clearInterval(timer);
  assert.equal(r.passed, 0);
  assert.ok(r.failures.some((f) => /timed out|timeout/i.test(f)), r.failures.join(' | '));
  assert.ok(elapsed < 3000, `took ${elapsed}ms`);
  assert.ok(ticks > 0, 'host event loop kept ticking during microtask bomb');
});

test('huge allocation is contained by worker resourceLimits / timeout', async () => {
  assert.equal(SANDBOX_RESOURCE_LIMITS.maxOldGenerationSizeMb, 64);
  const started = Date.now();
  const r = await runCode('const a=[]; while(true){ a.push(new Array(1e6).fill(0)); }', ["__check('t', 1, 1)"], { timeoutMs: 400, wallTimeoutMs: 1500 });
  const elapsed = Date.now() - started;
  assert.equal(r.ran, true);
  assert.ok(r.passed === 0, 'memory bomb must not pass');
  assert.ok(r.failures.length > 0, 'failure reason is reported');
  assert.ok(elapsed < 4000, `memory bomb contained fast, took ${elapsed}ms`);
});

test('runCodeSync remains available as the second in-worker defense line', () => {
  const r = runCodeSync('function sumEven(nums){return nums.filter(n=>n%2===0).reduce((a,b)=>a+b,0)}', ["__check('t', sumEven([2,3,4]), 6)"]);
  assert.equal(r.ran, true);
  assert.equal(r.passed, 1);
});
