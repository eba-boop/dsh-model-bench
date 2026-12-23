/**
 * 代码能力用例集：写代码（含难度分档）、修代码（bug 修复/作用域陷阱）、读代码（预测输出）、
 * 组合题（两个互相调用的函数）、测试先行题（先给断言）。
 *
 * 防背诵：所有沙箱断言都由 resolveOptions 解析出的 codeSeed 在每轮运行时随机生成（像 filler 一样用 PRNG），
 * 同一 seed 可复现同一套断言，不同轮不同；只有测试先行题的“可见断言”会写进 prompt，另有隐藏断言。
 * 难度：easy / mid / hard（见各用例 difficulty 字段，结果页与探针记录里展示）。
 */
import { normalizeSeed, prng, lines } from './util.js';

/** 与 cases.js 一致的判分返回：{ score, note, why, parts? }（note 为兼容旧字段）。 */
const verdict = (score, note, parts) => {
  const out = { score: Math.max(0, Math.min(1, score)), note, why: note };
  if (parts && typeof parts === 'object' && Object.keys(parts).length) out.parts = parts;
  return out;
};
const ok = (note, parts) => verdict(1, note, parts);
const part = (score, note, parts) => verdict(score, note, parts);

export const CODE_DEFAULT_SEED = 20261220;

/** 未指定 seed 时用的默认值（直接调用 capabilityCases 的离线测试用）；run 启动时会给每轮随机 seed。 */
export function normalizeCodeSeed(value) {
  return normalizeSeed(value);
}
export function randomCodeSeed() {
  return (Math.floor(Math.random() * 0xffffffff) >>> 0) || CODE_DEFAULT_SEED;
}

/** 32 位整数雪崩混合：避免相邻 seed 经 LCG 首轮输出仍落在同一个分类桶，导致题面几乎不变。 */
function mix32(value) {
  let x = value >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}
/** 每个用例独立的 PRNG 流：同 seed + salt 完全确定，case-banks 与代码题共用。 */
export const rngFor = (seed, salt) => {
  let h = 2166136261;
  for (let i = 0; i < salt.length; i++) { h ^= salt.charCodeAt(i); h = Math.imul(h, 16777619); }
  const mixed = mix32(((Number(seed) >>> 0) ^ (h >>> 0)) >>> 0);
  return prng(mixed || 1);
};
const randInt = (r, min, max) => min + Math.floor(r() * (max - min + 1));
const fmt = (value) => JSON.stringify(value);
const okCheck = (name, actual, expected) => `__check('${name}', ${actual}, ${expected})`;

/** 读代码预测输出的三题（与 cases 内的 prompt 一致）。 */
export const CODE_TRACE_QUESTIONS = [
  {
    code: [
      'var out = [];',
      'for (var i = 0; i < 3; i++) out.push(function () { return i; });',
      "console.log(out.map(function (f) { return f(); }).join(','));",
    ],
    expected: '3,3,3',
    why: 'var 是函数作用域：三个闭包共享同一个 i，循环结束时 i=3',
  },
  {
    code: [
      'const obj = { n: 5, get() { const f = () => this.n; return f(); }, getArrow: () => this.n };',
      'console.log(obj.get(), obj.getArrow());',
    ],
    expected: '5 undefined',
    why: 'get 内箭头函数捕获 get 的 this=obj；对象字面量上的箭头函数捕获外层（脚本顶层）this，没有 n',
  },
  {
    code: [
      "console.log(['5' - 2, '5' + 2, [10, 2, 1].sort()].join('|'));",
    ],
    expected: '3|52|1,10,2',
    why: "'5'-2 隐式转数字得 3；'5'+2 是字符串拼接得 52；sort() 默认按字符串字典序得 [1,10,2]",
  },
];

const normAnswer = (value, { spaces = false } = {}) => {
  let s = String(value ?? '')
    .replace(/[*_~`"'“”‘’]/g, '')
    .replace(/，/g, ',').replace(/｜/g, '|').replace(/：/g, ':').replace(/；/g, ';')
    .replace(/\s+/g, '')
    .replace(/[。.]+$/, '');
  // 第 2 题的两个输出之间是空格；允许模型写成 "5, undefined" 或 "5、undefined"。
  if (spaces) s = s.replace(/[,、]/g, '');
  return s;
};

/** 各代码写/修/组合/测试先行题。每个生成 5–7 组断言（部分带隐藏组）。 */
export function codeCases(options = {}) {
  const seed = normalizeCodeSeed(options.codeSeed) ?? CODE_DEFAULT_SEED;
  const list = [];

  /* ---------- easy：sumEven（现有题，断言参数化） ---------- */
  {
    const r = rngFor(seed, 'code-sumeven');
    const tests = [];
    for (let i = 1; i <= 6; i++) {
      let arr;
      if (i === 3) arr = [];
      else if (i === 5) arr = [2 * randInt(r, -9, -1), 2 * randInt(r, 1, 9)];
      else {
        const len = randInt(r, 2, 8);
        arr = Array.from({ length: len }, () => randInt(r, -30, 30));
        arr.push(2 * randInt(r, 1, 12), 2 * randInt(r, 1, 12) + 1);
      }
      const expected = arr.filter((n) => n % 2 === 0).reduce((a, b) => a + b, 0);
      tests.push(okCheck(`t${i}`, `sumEven(${fmt(arr)})`, `${expected}`));
    }
    list.push({ id: 'code-sumeven', group: '代码', difficulty: 'easy', weight: 2, kind: 'code', maxTokens: 400,
      prompt: '实现 JavaScript 函数 sumEven(nums)，返回数组中所有偶数的和；只输出代码。', tests });
  }

  /* ---------- mid：reverseWords（现有题，断言参数化） ---------- */
  {
    const r = rngFor(seed, 'code-reverse-words');
    const pool = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'x', 'js', 'ok', 'lorem', 'ipsum', 'code', 'test'];
    const tests = [];
    for (let i = 1; i <= 6; i++) {
      let words;
      if (i === 4) words = [];
      else { const count = randInt(r, 1, 6); words = Array.from({ length: count }, () => pool[Math.floor(r() * pool.length)]); }
      let middle = '';
      for (let k = 0; k < words.length; k++) { if (k) middle += ' '.repeat(randInt(r, 1, 3)); middle += words[k]; }
      const s = ' '.repeat(words.length ? randInt(r, 0, 2) : 2) + middle + ' '.repeat(words.length ? randInt(r, 0, 2) : 3);
      const expected = words.slice().reverse().join(' ');
      tests.push(okCheck(`t${i}`, `reverseWords(${fmt(s)})`, fmt(expected)));
    }
    list.push({ id: 'code-reverse-words', group: '代码', difficulty: 'mid', weight: 1.5, kind: 'code', maxTokens: 400,
      prompt: '实现 JavaScript 函数 reverseWords(s)，把空格分隔的单词顺序颠倒，多余空格压缩为单个空格；只输出代码。', tests });
  }

  /* ---------- mid：修 bug sumSquares（现有题，断言参数化；空数组触发原 bug） ---------- */
  {
    const r = rngFor(seed, 'code-fix');
    const tests = [];
    for (let i = 1; i <= 6; i++) {
      let arr;
      if (i === 2 || i === 5) arr = [];
      else arr = Array.from({ length: randInt(r, 1, 8) }, () => randInt(r, -9, 9));
      const expected = arr.reduce((a, x) => a + x * x, 0);
      tests.push(okCheck(`t${i}`, `sumSquares(${fmt(arr)})`, `${expected}`));
    }
    list.push({ id: 'code-fix', group: '代码', difficulty: 'mid', weight: 1.5, kind: 'code', maxTokens: 400,
      prompt: '下面的函数有缺陷，给出修复后的完整函数，只输出代码：\nfunction sumSquares(xs) { return xs.map(x => x * x).reduce((a, b) => a + b); }', tests });
  }

  /* ---------- mid：top2（现有题，断言参数化；小字母表保证并列、考稳定排序规则） ---------- */
  {
    const r = rngFor(seed, 'code-algo');
    const alphabet = 'abcdef';
    const tests = [];
    for (let i = 1; i <= 6; i++) {
      let s;
      if (i === 3) s = '';
      else if (i === 6) s = 'ccbbaa';
      else { const len = randInt(r, 1, 22); s = ''; for (let k = 0; k < len; k++) s += alphabet[Math.floor(r() * alphabet.length)]; }
      const counts = {};
      for (const ch of s) counts[ch] = (counts[ch] || 0) + 1;
      const expected = Object.entries(counts).sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).slice(0, 2);
      tests.push(okCheck(`t${i}`, `top2(${fmt(s)})`, fmt(expected)));
    }
    list.push({ id: 'code-algo', group: '代码', difficulty: 'mid', weight: 2, kind: 'code', maxTokens: 500,
      prompt: '实现 JavaScript 函数 top2(chars)：统计字符串里每个字符出现次数，返回按次数降序、次数相同按字符升序排列的前两项，形如 [[字符, 次数], ...]；只输出代码。', tests });
  }

  /* ---------- mid：修 bug makeCounters（作用域/闭包陷阱，新增） ---------- */
  {
    const r = rngFor(seed, 'code-fix-closure');
    const ns = [0, 1, 2, 3, 5, 8].map((base) => base + (base > 0 ? Math.floor(r() * 2) : 0));
    const tests = [];
    ns.forEach((n, i) => {
      const expected = Array.from({ length: n }, (_, k) => (k + 1) * 10);
      tests.push(okCheck(`t${i + 1}`, `makeCounters(${n}).map(function (f) { return f(); })`, fmt(expected)));
    });
    tests.push(okCheck('t7', "makeCounters(2).map(function (f) { return f(); }).concat(makeCounters(3).map(function (f) { return f(); }))", fmt([10, 20, 10, 20, 30])));
    list.push({
      id: 'code-fix-closure', group: '代码', difficulty: 'mid', weight: 1.5, kind: 'code', maxTokens: 500,
      prompt: '下面的函数有 bug：makeCounters(n) 应该返回一个长度为 n 的数组，其中第 k 个元素（k 从 1 起）是一个无参函数，调用它返回 k * 10；但现在返回的每个函数调用后都得到同一个值。修复这个函数并只输出完整代码（不要解释）：\nfunction makeCounters(n) {\n  var fns = [];\n  for (var i = 1; i <= n; i++) {\n    fns.push(function () { return i * 10; });\n  }\n  return fns;\n}',
      tests,
    });
  }

  /* ---------- mid：组合题 parseCSV → sumColumn（新增） ---------- */
  {
    const r = rngFor(seed, 'code-compose-csv');
    const tests = ["__check('fn1', typeof parseCSV, 'function')", "__check('fn2', typeof sumColumn, 'function')"];
    for (let g = 1; g <= 5; g++) {
      const rowCount = randInt(r, 2, 5);
      const colCount = randInt(r, 2, 4);
      const matrix = Array.from({ length: rowCount }, () => Array.from({ length: colCount }, () => String(randInt(r, -30, 99))));
      const text = matrix.map((row) => row.join(',')).join('\n') + (g % 2 === 0 ? '\n' : '');
      const col = randInt(r, 0, colCount - 1);
      const sum = matrix.reduce((acc, row) => acc + Number(row[col]), 0);
      tests.push(okCheck(`p${g}`, `parseCSV(${fmt(text)})`, fmt(matrix)));
      tests.push(okCheck(`s${g}`, `sumColumn(${fmt(text)}, ${col})`, `${sum}`));
    }
    list.push({
      id: 'code-compose-csv', group: '代码', difficulty: 'mid', weight: 2, kind: 'code', maxTokens: 600,
      prompt: '实现两个互相配合的 JavaScript 函数，只输出代码（不要解释）：\n1) parseCSV(text)：把以换行分隔、逗号分隔的文本解析为二维数组（每个单元格是字符串）；忽略空行（包括末尾换行）。\n2) sumColumn(text, col)：先调用 parseCSV 解析，再把第 col 列（从 0 开始）的每个单元格转成数字并求和，返回数字。\n示例：parseCSV("1,2\\n3,4") 返回 [["1","2"],["3","4"]]；sumColumn("1,2\\n3,4", 1) 返回 6。',
      tests,
    });
  }

  /* ---------- mid：测试先行 chunk（先给断言；前 5 条可见、后 2 条隐藏） ---------- */
  {
    const r = rngFor(seed, 'code-tdd-chunk');
    const scenarios = [];
    for (let i = 1; i <= 7; i++) {
      let arr;
      if (i === 2) arr = [];
      else if (i === 4) arr = [randInt(r, 1, 9), randInt(r, 1, 9)];
      else arr = Array.from({ length: randInt(r, 3, 11) }, () => randInt(r, -9, 20));
      let size;
      if (i === 4) size = randInt(r, 5, 8);
      else if (i === 5) size = 1;
      else size = randInt(r, 2, 4);
      const expected = [];
      for (let k = 0; k < arr.length; k += size) expected.push(arr.slice(k, k + size));
      scenarios.push(okCheck(`chunk-${i}`, `chunk(${fmt(arr)}, ${size})`, fmt(expected)));
    }
    const visible = scenarios.slice(0, 5);
    list.push({
      id: 'code-tdd-chunk', group: '代码', difficulty: 'mid', weight: 1.5, kind: 'code', maxTokens: 500,
      prompt: `下面是一组断言（__check(name, actual, expected) 用 JSON 序列化后的字符串做相等比较）。请实现函数 chunk(arr, size)：把数组 arr 从左到右按每块 size 个元素切分，最后一块可以不足 size 个，返回二维数组（空数组返回 []，size 为正整数）。要求下列断言全部通过，只输出代码（不要解释）：\n${visible.join('\n')}`,
      tests: scenarios,
      visibleAssertions: visible.length,
    });
  }

  /* ---------- hard：LRU Cache（类实现 + 随机功能断言 + O(1) 性能断言，分两段沙箱跑） ---------- */
  {
    const r = rngFor(seed, 'code-lru');
    const refRun = (capacity, ops) => {
      const m = new Map();
      const out = [];
      for (const op of ops) {
        if (op.t === 'put') {
          if (m.has(op.k)) m.delete(op.k);
          m.set(op.k, op.v);
          if (m.size > capacity) m.delete(m.keys().next().value);
        } else if (!m.has(op.k)) out.push(-1);
        else { const v = m.get(op.k); m.delete(op.k); m.set(op.k, v); out.push(v); }
      }
      return out;
    };
    const program = (capacity, ops) => `(function () { var c = new LRUCache(${capacity}); var out = [];`
      + ops.map((op) => (op.t === 'put' ? `c.put(${op.k}, ${op.v});` : `out.push(c.get(${op.k}));`)).join('')
      + ' return out; })()';
    const fixedOps = [
      { t: 'put', k: 1, v: 1 }, { t: 'put', k: 2, v: 2 }, { t: 'get', k: 1 }, { t: 'put', k: 3, v: 3 },
      { t: 'get', k: 2 }, { t: 'put', k: 4, v: 4 }, { t: 'get', k: 1 }, { t: 'get', k: 3 }, { t: 'get', k: 4 },
    ];
    const tests = [okCheck('t1', program(2, fixedOps), fmt(refRun(2, fixedOps)))];
    for (let g = 1; g <= 6; g++) {
      const capacity = randInt(r, 2, 5);
      const ops = [];
      for (let j = 0; j < randInt(r, 25, 45); j++) {
        if (r() < 0.55) ops.push({ t: 'put', k: randInt(r, 0, capacity * 2), v: randInt(r, 1, 99) });
        else ops.push({ t: 'get', k: randInt(r, 0, capacity * 2) });
      }
      tests.push(okCheck(`t${g + 1}`, program(capacity, ops), fmt(refRun(capacity, ops))));
    }
    // O(1) 断言（第八轮修正）：此前只靠 400ms 墙钟超时判断“是不是 O(1)”，在更快的 CI 机器上
    // 数组 indexOf/splice 的 O(n) 实现在 60000 次操作内也能跑完（GitHub Actions 第 1 轮就因此误判通过）。
    // 改为确定性计数：在沙箱里包一层 Array.prototype 的线性方法（indexOf/lastIndexOf/includes/splice/
    // shift/unshift/find/findIndex/sort/slice/concat/filter/map/forEach/reduce/join/reverse 等），
    // 每次调用把当前数组长度累加到 scans——Map / 双向链表实现完全不碰这些线性方法（scans=0），
    // 任何按数组扫描或整表重排的 O(n) 淘汰都会产生上亿次访问，无论机器快慢都必然超过阈值。
    // 仍保留 400ms 超时作为第二道防线（死循环 / 极慢实现）。
    const ops = 40000;
    const cap = 4000;
    const perfTest = "(function () {"
      + " var scans = 0;"
      + " var wrap = function (name, weight) { var orig = Array.prototype[name]; if (typeof orig !== 'function') return; Array.prototype[name] = function () { scans += this.length * weight; return orig.apply(this, arguments); }; };"
      + " ['indexOf','lastIndexOf','includes','splice','shift','unshift','find','findIndex','findLast','findLastIndex','sort','slice','concat','filter','map','forEach','reduce','reduceRight','join','reverse','copyWithin','fill'].forEach(function (n) { wrap(n, 1); });"
      + " var c = new LRUCache(" + cap + ");"
      + " for (var i = 0; i < " + ops + "; i++) { c.put(i % " + (cap * 2) + ", i); if (i % 3 === 0) c.get((i * 7 + 1) % " + (cap * 2) + "); }"
      + " var ok = c.get(" + (ops - 1) + " % " + (cap * 2) + ") === " + (ops - 1) + ";"
      + " __check('o1-functional', ok, true);"
      + " __check('o1-scans-within-limit', scans <= 2000000, true);"
      + "})()";
    list.push({
      id: 'code-lru', group: '代码', difficulty: 'hard', weight: 2.5, kind: 'code', maxTokens: 800,
      prompt: '实现 JavaScript 类 LRUCache（最近最少使用缓存），只输出代码（不要解释）：\n- constructor(capacity)：容量为正整数；\n- get(key)：键存在则返回对应的值并把该键标记为最近使用；不存在返回 -1；\n- put(key, value)：写入或更新键值并把该键标记为最近使用；超出容量时淘汰最久未使用的键。\n键值均为整数。要求 get 与 put 都是均摊 O(1)，不能依赖数组扫描或重排来实现淘汰。',
      tests,
      perfTest,
      perfTestTotal: 2,
      perfNote: 'O(1) 断言（容量 4000 × 40000 次操作；确定性数组扫描计数 ≤ 2,000,000 且功能正确）',
    });
  }

  /* ---------- hard：有效括号最小移除 minRemovals（新增） ---------- */
  {
    const r = rngFor(seed, 'code-valid-parens');
    const refMinRemovals = (s) => {
      let open = 0, del = 0;
      for (const ch of s) { if (ch === '(') open++; else if (open > 0) open--; else del++; }
      return open + del;
    };
    const tests = [okCheck('t0', "minRemovals('())(')", '2')];
    for (let i = 1; i <= 6; i++) {
      const len = randInt(r, 2, 24);
      let s = '';
      for (let k = 0; k < len; k++) s += r() < 0.5 ? '(' : ')';
      tests.push(okCheck(`t${i}`, `minRemovals(${fmt(s)})`, `${refMinRemovals(s)}`));
    }
    list.push({
      id: 'code-valid-parens', group: '代码', difficulty: 'hard', weight: 2, kind: 'code', maxTokens: 500,
      prompt: '实现 JavaScript 函数 minRemovals(s)：给定只包含 "(" 和 ")" 的字符串，返回最少需要删除多少个括号字符才能让剩下的括号串合法（合法：每个 ")" 都能与前面未配对的 "(" 配对，且最终没有剩余的 "("）。只输出代码。',
      tests,
    });
  }

  /* ---------- mid：边界用例 normalizeTags（非法输入 / 空串 / 空白 / 重复 / 大小写 / Unicode） ---------- */
  {
    const r = rngFor(seed, 'code-boundary-tags');
    const refNormalize = (input) => {
      if (!Array.isArray(input)) return [];
      const out = [];
      for (const item of input) {
        if (typeof item !== 'string') continue;
        const tag = item.trim().toLowerCase();
        if (tag && !out.includes(tag)) out.push(tag);
      }
      return out;
    };
    const pool = ['Alpha', '  beta  ', 'BETA', 'gamma', '', '   ', '核心', '数据 分析', 'DATA-1', 'delta', 'DELTA', 'x'];
    const tests = [
      okCheck('b1', 'normalizeTags([])', '[]'),
      okCheck('b2', 'normalizeTags(null)', '[]'),
      okCheck('b3', "normalizeTags('alpha')", '[]'),
      okCheck('b4', 'normalizeTags(42)', '[]'),
      okCheck('b5', "normalizeTags([null, 3, undefined, '', '   ', {}])", '[]'),
    ];
    for (let g = 1; g <= 5; g++) {
      const len = randInt(r, 1, 9);
      const arr = [];
      for (let k = 0; k < len; k++) {
        // 每 4 个位置放一个边界值：null / 数字 / 空串 / 对象；其余从字符串池取。
        const slot = (g + k) % 4;
        if (slot === 0 && k !== 0) arr.push(null);
        else if (slot === 1 && k !== 0) arr.push(randInt(r, -9, 99));
        else if (slot === 2 && k !== 0) arr.push('  ');
        else arr.push(pool[Math.floor(r() * pool.length)]);
      }
      tests.push(okCheck(`g${g}`, `normalizeTags(${fmt(arr)})`, fmt(refNormalize(arr))));
    }
    list.push({
      id: 'code-boundary-tags', group: '代码', difficulty: 'mid', weight: 1.5, kind: 'code', maxTokens: 500,
      prompt: '实现 JavaScript 函数 normalizeTags(input)，只输出代码：\n- input 不是数组（null、undefined、字符串、数字等）时返回 []；\n- 数组元素只保留字符串，其它类型（null、数字、对象等）忽略；\n- 每个字符串先 trim，去掉首尾空白；trim 后为空串的忽略；\n- 统一转成小写；\n- 去重并保留第一次出现的顺序（重复只留一个）。\n示例：normalizeTags([" Alpha ", "beta", "BETA", "", null, 3]) 返回 ["alpha","beta"]。',
      tests,
    });
  }

  /* ---------- 读代码预测输出（近零输出 token，考执行模拟） ---------- */
  {
    const prompt = [
      '读下面的代码，只写出每段代码的输出结果，不要解释。按三行输出，分别以 "1) "、"2) "、"3) " 开头，每行只写结果。',
      '',
      '1)',
      ...CODE_TRACE_QUESTIONS[0].code,
      '',
      '2)',
      ...CODE_TRACE_QUESTIONS[1].code,
      '',
      '3)',
      ...CODE_TRACE_QUESTIONS[2].code,
    ].join('\n');
    list.push({
      id: 'code-trace', group: '代码阅读', difficulty: 'mid', weight: 2, maxTokens: 200,
      prompt,
      grade(text) {
        const rows = lines(text);
        const pick = (n) => {
          const re = new RegExp(`^\\s*${n}\\s*[)）.、:：]\\s*(.*)$`);
          for (const line of rows) { const m = re.exec(line); if (m) return m[1]; }
          return '';
        };
        const got = [normAnswer(pick(1)), normAnswer(pick(2), { spaces: true }), normAnswer(pick(3))];
        const want = [normAnswer('3,3,3'), normAnswer('5 undefined', { spaces: true }), normAnswer('3|52|1,10,2')];
        const hits = got.filter((value, i) => value === want[i]).length;
        const parts = { 1: got[0] === want[0] ? 1 : 0, 2: got[1] === want[1] ? 1 : 0, 3: got[2] === want[2] ? 1 : 0 };
        if (hits === 3) return ok('三题输出全对（var 闭包 / 箭头 this / 隐式转换与默认排序）', { correct: hits, total: 3 });
        return part(hits / 3, `读代码答对 ${hits}/3（1)${got[0] || '空'} 2)${got[1] || '空'} 3)${got[2] || '空'}）`, parts);
      },
    });
  }

  return list;
}
