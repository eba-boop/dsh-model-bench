/**
 * lib/report.js 回归测试：node test/report.test.mjs
 * 只用内置 node:assert/strict，零依赖；夹具覆盖完整 run、摘要 run（无 probes）与脏输入。
 */
import assert from 'node:assert/strict';
import { toMarkdown, toHtml, escapeHtml } from '../lib/report.js';

const EVIL_NOTE = '第一行 | 第二行\n<script>alert(1)</script>';
const EVIL_LABEL = '目标<script>alert(1)</script>|A\nB';
const SECRET_TEXT = 'SECRET_MODEL_OUTPUT_SHOULD_NOT_APPEAR';

/** 拆一行 Markdown 表格：`\|` 是转义竖线，不算列分隔符。 */
function splitMdRow(line) {
  assert.ok(line.startsWith('|') && line.endsWith('|'), `不是表格行：${line}`);
  const inner = line.slice(1, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '\\' && i + 1 < inner.length) {
      cur += ch + inner[i + 1];
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

const LONG_NOTE = '一半' + 'x'.repeat(300);

const run = {
  id: 'run-report-test-1',
  schemaVersion: 2,
  createdAt: '2026-12-20T10:00:00.000Z',
  finishedAt: '2026-12-20T10:05:00.000Z',
  status: 'done',
  perfProfile: '2026-12-v3',
  options: {
    suites: ['perf', 'capability', 'stability'],
    repeats: 2,
    stabilityRepeats: 4,
    burst: 4,
    effort: 'high',
    parallelTargets: 1,
    budgetRequests: 800,
    timeoutMs: 120000,
    longContextChars: 24000,
  },
  counts: { calls: 10, tokensIn: 1000, tokensOut: 500, cacheReadTokens: 100, cacheWriteTokens: 50 },
  issues: ['运行级问题 | <script>alert(1)</script>'],
  targets: [
    {
      key: 'alpha::alpha/model-a',
      label: EVIL_LABEL,
      provider: 'alpha',
      model: 'alpha/model-a',
      effort: 'high',
      grade: 'B',
      axes: { capability: 82.5, speed: 64.2, stability: 91.0, overall: 78.6 },
      perf: {
        decodeTps: 42.37,
        prefillTTFT: { S: 123.4, M: 456, L: 2345.6, ZH: null },
        itlP50Ms: 21.4,
        itlP95Ms: 58.5,
        cacheReuse: { rate: 0.5123 },
        reasoning: { rate: 0.384, reported: true },
      },
      capability: { score: 82.5, cases: 4, skipped: ['vision'] },
      stability: { score: 91 },
      issues: ['目标级问题：<script>alert(1)</script>'],
      status: 'done',
      probes: [
        {
          suite: 'capability',
          label: 'code-all-fail',
          case: 'code-all-fail',
          group: '代码',
          ok: false,
          score: 0,
          code: 'E_FAIL',
          note: EVIL_NOTE,
          text: SECRET_TEXT,
        },
        { suite: 'capability', label: 'full-score', ok: true, score: 1, note: '完全正确', text: SECRET_TEXT },
        { suite: 'capability', label: 'partial-case', ok: true, score: 0.5, note: LONG_NOTE },
        {
          suite: 'capability',
          label: 'vision-skipped',
          ok: false,
          score: null,
          skipped: 'attachment-unavailable',
          note: '宿主附件服务不可用',
        },
        { suite: 'perf', label: 'decode#1', ok: true, tps: 42, note: null },
      ],
    },
    {
      key: 'beta::beta/model-b',
      label: '全部通过模型',
      provider: 'beta',
      model: 'beta/model-b',
      effort: 'default',
      grade: 'A',
      axes: { capability: 90, speed: 80, stability: 95, overall: 88.8 },
      perf: {
        decodeTps: 60,
        prefillTTFT: { S: 100, M: 200, L: 1000, ZH: 150 },
        itlP50Ms: 16.7,
        itlP95Ms: 40,
        cacheReuse: { rate: 0 },
        reasoning: { rate: 0, reported: false },
      },
      status: 'done',
      issues: [],
      probes: [
        { suite: 'capability', label: 'pass-case', ok: true, score: 1, note: '正确' },
        { suite: 'perf', label: 'decode#1', ok: true, tps: 60 },
      ],
    },
  ],
};

/* ───────────── Markdown ───────────── */

const md = toMarkdown(run);
assert.equal(typeof md, 'string');
assert.ok(md.startsWith('# 模型评测报告\n'), 'Markdown 应以一级标题开头');
assert.ok(md.includes('运行 ID：run-report-test-1'), '包含运行 ID');
assert.ok(md.includes('口径 perfProfile：2026-12-v3'), '包含 perfProfile');
assert.ok(md.includes('套件 perf/capability/stability'), '包含选项摘要');
assert.ok(md.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), '动态文本中的 <script> 已被转义');
assert.ok(!md.includes('<script'), 'Markdown 不得出现原始 <script');
assert.ok(!md.includes(SECRET_TEXT), 'Markdown 不得包含模型输出全文 probe.text');

// 目标标签经过转义：竖线 -> \|，换行 -> <br>，尖括号 -> 实体
assert.ok(md.includes('目标&lt;script&gt;alert(1)&lt;/script&gt;\\|A<br>B'), '目标标签中的竖线被转义');
assert.ok(md.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'note 中的 script 被转义');

// 总览表每一行列数一致（被转义的竖线不破坏列数）
const tableLines = md.split('\n').filter((line) => line.startsWith('|'));
assert.ok(tableLines.length >= 4, '应包含表头、分隔行与两个目标行');
const columnCounts = tableLines.map((line) => splitMdRow(line).length);
for (const count of columnCounts) assert.equal(count, 12, `总览表列数应为 12（含 Hard 能力），实际 ${count}：${JSON.stringify(columnCounts)}`);
assert.ok(tableLines.some((line) => line.includes('目标&lt;script&gt;alert(1)&lt;/script&gt;\\|A<br>B')), '总览表包含转义后的目标标签');
assert.ok(tableLines.some((line) => line.includes('42.4')), '总览表包含格式化后的 decode 吞吐');

// 关键指标与数值格式
assert.ok(md.includes('输出吞吐（decode）：42.4 tok/s'));
assert.ok(md.includes('TTFT S：123.4 ms'));
assert.ok(md.includes('TTFT M：456 ms'));
assert.ok(md.includes('TTFT L：2345.6 ms'));
assert.ok(md.includes('TTFT ZH：—'), 'null 指标显示为 —');
assert.ok(md.includes('ITL P50：21.4 ms'));
assert.ok(md.includes('ITL P95：58.5 ms'));
assert.ok(md.includes('缓存复用率：51.2%'));
assert.ok(md.includes('思考占比：38.4%'));
assert.ok(md.includes('综合：78.6（能力 82.5 / 速度 64.2 / 稳定性 91.0）'));

// 失败 / 未满分探针清单：包含 ok:false 与 score 0.5；不含满分、skipped 与 perf 探针
const failStart = md.indexOf('#### 失败 / 未满分探针');
const skipStart = md.indexOf('#### 跳过探针', failStart);
assert.ok(failStart >= 0 && skipStart > failStart, '应存在失败与跳过两个小节');
const failSection = md.slice(failStart, skipStart);
assert.ok(failSection.includes('**code-all-fail**'), '失败探针 label 出现');
assert.ok(failSection.includes('分数 0.0'), '失败探针 score 保留 1 位');
assert.ok(failSection.includes('E_FAIL'), '失败探针 code 出现');
assert.ok(failSection.includes('第一行 \\| 第二行<br>&lt;script&gt;alert(1)&lt;/script&gt;'), '失败探针 note 中的竖线/换行/标签被转义');
assert.ok(failSection.includes('**partial-case**'), 'partial 探针出现');
assert.ok(failSection.includes('分数 0.5'), 'partial 分数保留 1 位');
assert.ok(!failSection.includes('full-score'), '满分探针不应出现在失败清单');
assert.ok(!failSection.includes('vision-skipped'), 'skipped 探针不应出现在失败清单');
assert.ok(!failSection.includes('decode#1'), '无 score 且 ok 的 perf 探针不应出现在失败清单');

// 长 note 截断到 200 字符（+省略号）
assert.ok(failSection.includes('一半' + 'x'.repeat(198) + '…'), 'note 截断为 200 字符加省略号');
assert.ok(!failSection.includes('x'.repeat(250)), '超长 note 不应完整出现');

// skipped 单独列出
const skipEnd = md.indexOf('#### 目标问题', skipStart);
const skipSection = md.slice(skipStart, skipEnd > skipStart ? skipEnd : undefined);
assert.ok(skipSection.includes('**vision-skipped**'), 'skipped 探针 label 出现');
assert.ok(skipSection.includes('attachment-unavailable'), 'skipped 原因出现');
assert.ok(skipSection.includes('宿主附件服务不可用'), 'skipped note 出现');

// issues
assert.ok(md.includes('- 目标级问题：&lt;script&gt;alert(1)&lt;/script&gt;'), 'target.issues 被列出并转义');
assert.ok(md.includes('- 运行级问题 \\| &lt;script&gt;alert(1)&lt;/script&gt;'), 'run.issues 被列出并转义');

// 无失败的 target 写明 "无失败探针"，且不显示思考占比（reported:false）
const passStart = md.indexOf('### 2. 全部通过模型');
assert.ok(passStart > 0, '第二个目标小节存在');
const passSection = md.slice(passStart);
assert.ok(passSection.includes('无失败探针'), '无失败时写"无失败探针"');
assert.ok(!passSection.includes('思考占比'), 'reported 为 false 时不显示思考占比');
assert.ok(passSection.includes('缓存复用率：0.0%'), 'reported 为 false 时缓存复用率仍显示');

/* ───────────── HTML ───────────── */

const html = toHtml(run);
assert.equal(typeof html, 'string');
assert.ok(html.startsWith('<!doctype html>'), 'HTML 以 <!doctype html> 开头');
assert.ok(html.includes('<html lang="zh-CN">'), 'HTML lang=zh-CN');
assert.ok(html.includes('</html>'), 'HTML 以 </html> 结束');
assert.ok(html.includes('<style>') && !html.includes('<link'), '样式内联且无外部资源');
assert.ok(!/<script/i.test(html), 'HTML 不得包含 script 标签');
assert.ok(html.includes('<h1>模型评测报告</h1>'), 'h1 标题');
assert.ok(html.includes('<table>'), '包含表格');
assert.ok(html.includes('<ul class="metrics">'), '包含指标列表');
assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'HTML 中的动态文本已实体化');
assert.ok(!html.includes('<script>alert'), 'HTML 不含原始 <script>alert');
assert.ok(html.includes('目标&lt;script&gt;alert(1)&lt;/script&gt;|A<br>B'), 'HTML 标签中的竖线保留、换行转 <br>、标签转义');
assert.ok(html.includes('第一行 | 第二行<br>&lt;script&gt;alert(1)&lt;/script&gt;'), 'HTML note 换行与转义正确');
assert.ok(!html.includes(SECRET_TEXT), 'HTML 不得包含模型输出全文 probe.text');
assert.ok(html.includes('无失败探针'), 'HTML 同样写"无失败探针"');
assert.ok(html.includes('视') === false, 'sanity');

/* ───────────── 摘要 run（无 probes）与脏输入 ───────────── */

const summaryRun = {
  id: 'run-summary-1',
  createdAt: '2026-12-19T09:00:00.000Z',
  finishedAt: null,
  status: 'done',
  perfProfile: '2026-12-v3',
  options: { suites: ['perf'], effort: 'default' },
  counts: { calls: 3, tokensIn: 10, tokensOut: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
  issues: [],
  targets: [
    {
      key: 'beta::beta/model-b',
      label: '摘要目标',
      provider: 'beta',
      model: 'beta/model-b',
      effort: 'default',
      grade: 'n/a',
      axes: null,
      perf: null,
      capability: null,
      stability: null,
      issues: [],
    },
    {
      key: 'gamma::gamma/model-c',
      label: '摘要目标二',
      provider: 'gamma',
      model: 'gamma/model-c',
      effort: null,
      grade: null,
      axes: { overall: NaN, capability: null },
      perf: { decodeTps: NaN, prefillTTFT: { S: undefined } },
      issues: [],
    },
  ],
};

let summaryMd;
let summaryHtml;
assert.doesNotThrow(() => { summaryMd = toMarkdown(summaryRun); }, '无 probes 的摘要 run 不应抛错');
assert.doesNotThrow(() => { summaryHtml = toHtml(summaryRun); }, '无 probes 的摘要 run 生成 HTML 不应抛错');
assert.ok(summaryMd.includes('摘要目标'), '摘要 run 的 Markdown 包含目标标签');
assert.ok(summaryMd.includes('无探针明细'), '摘要 run 明确标注无探针明细');
assert.ok(!summaryMd.includes('NaN'), 'NaN 不应泄漏到 Markdown');
assert.ok(!summaryHtml.includes('NaN'), 'NaN 不应泄漏到 HTML');
assert.ok(summaryHtml.includes('摘要目标二'), '摘要 run 的 HTML 包含第二个目标');
assert.ok(summaryHtml.includes('—'), '缺失值统一显示为 —');

assert.doesNotThrow(() => toMarkdown(null), 'null 输入不抛错');
assert.doesNotThrow(() => toMarkdown({}), '空对象不抛错');
assert.doesNotThrow(() => toHtml(undefined), 'undefined 输入不抛错');
assert.doesNotThrow(() => toHtml({ targets: [null, 42, { label: null }] }), '畸形 targets 不抛错');
assert.ok(toHtml({}).startsWith('<!doctype html>'), '空 run 也生成完整文档');
assert.ok(toHtml({}).includes('</html>'));

/* ───────────── escapeHtml ───────────── */

assert.equal(escapeHtml(`<a href="x&y">'</a>`), '&lt;a href=&quot;x&amp;y&quot;&gt;&#39;&lt;/a&gt;');
assert.equal(escapeHtml(null), '');
assert.equal(escapeHtml(123), '123');

console.log('report ok');
