/**
 * 蜕变测试（P2）：不依赖单一参考实现，检查代码题答案应满足的代数性质（全部在 worker 沙箱真实执行）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runCode } from '../lib/sandbox.js';

const sumEven = 'function sumEven(nums){return nums.filter(n=>n%2===0).reduce((a,b)=>a+b,0)}';
const reverseWords = 'function reverseWords(s){return s.trim().split(/\\s+/).filter(Boolean).reverse().join(" ")}';
const normalizeTags = 'function normalizeTags(input){if(!Array.isArray(input))return [];var out=[];for(var i=0;i<input.length;i++){var v=input[i];if(typeof v!=="string")continue;var t=v.trim().toLowerCase();if(!t)continue;if(out.indexOf(t)<0)out.push(t)}return out}';
const chunk = 'function chunk(arr,size){var out=[];for(var i=0;i<arr.length;i+=size)out.push(arr.slice(i,i+size));return out}';

test('metamorphic: sumEven ignores odd insertions and doubles under scaling', async () => {
  const r = await runCode(sumEven, [
    "__check('odd-insert', sumEven([2,4,6,9,11]), sumEven([2,4,6]))",
    "__check('odd-only', sumEven([1,3,5]), sumEven([]))",
    "__check('scaling', sumEven([2,4,6].map(x=>x*3)), 3*sumEven([2,4,6]))",
    "__check('shift', sumEven([10,2,4,6]), 10+sumEven([2,4,6]))",
  ], { timeoutMs: 400 });
  assert.equal(r.passed, r.total, r.failures.join(' | '));
});

test('metamorphic: reverseWords twice restores normalized order and preserves word multiset', async () => {
  const r = await runCode(reverseWords, [
    "__check('double-reverse-a', reverseWords(reverseWords('  a   b c  ')), 'a b c')",
    "__check('double-reverse-b', reverseWords(reverseWords('')), '')",
    "__check('word-count', reverseWords('one two three').split(' ').length, 3)",
  ], { timeoutMs: 400 });
  assert.equal(r.passed, r.total, r.failures.join(' | '));
});

test('metamorphic: normalizeTags is idempotent, order-preserving and drops non-strings', async () => {
  const r = await runCode(normalizeTags, [
    "__check('idempotent', normalizeTags(normalizeTags([' A ', 'b', 'a', null, 3, ''])), ['a','b'])",
    "__check('order', normalizeTags([' z ', 'A', 'z', 'b']), ['z','a','b'])",
    "__check('non-array', normalizeTags('not-array'), [])",
  ], { timeoutMs: 400 });
  assert.equal(r.passed, r.total, r.failures.join(' | '));
});

test('metamorphic: chunk concatenation restores the input and respects block sizes', async () => {
  const r = await runCode(chunk, [
    "__check('restore', chunk([1,2,3,4,5],2).flat(), [1,2,3,4,5])",
    "__check('sizes', chunk([1,2,3,4,5],2).map(x=>x.length), [2,2,1])",
    "__check('empty', chunk([],3), [])",
    "__check('bigger-size', chunk([1,2],5), [[1,2]])",
  ], { timeoutMs: 400 });
  assert.equal(r.passed, r.total, r.failures.join(' | '));
});
