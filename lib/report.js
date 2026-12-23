/**
 * 报告导出：把一次运行（完整 run 或 store 摘要）渲染成自包含的 Markdown / HTML。
 *
 * 设计约束：
 * - 纯函数、零依赖、ESM。输入可能是完整 run（target.probes 存在），也可能是
 *   RunStore.toSummary() 的摘要（没有 probes / discipline / perf 派生细节可能缺失），
 *   所有字段读取都要容错，缺值统一显示为 "—"。
 * - 报告只展示 probe.why / probe.note（截断 200 字符）与分项 parts，绝不把 probe.text（模型输出全文）写进报告。
 * - HTML 是自包含文档：无脚本、无外部资源，所有动态文本必须经过 escapeHtml；
 *   Markdown 里同样把动态文本中的 HTML 标签字符与表格竖线转义，防止原始标签/坏表格。
 */
import { finiteOrNull as finite } from './util.js';
import { redactRun } from './redact.js';

export const REPORT_NOTE_LIMIT = 200;

const DASH = '—';

/** HTML 转义：& < > " ' 全部实体化，用于所有动态文本。 */
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
  return value === null || value === undefined ? '' : String(value);
}

/** 截断到 limit 个字符（默认 200），超出加省略号。 */
function clip(value, limit = REPORT_NOTE_LIMIT) {
  const s = text(value);
  return s.length > limit ? `${s.slice(0, limit)}…` : s;
}

/** 分数固定保留 1 位小数；缺失为 "—"。 */
function fmtScore(value) {
  const v = finite(value);
  return v === null ? DASH : v.toFixed(1);
}

/** 普通数值：最多保留 digits 位小数并去掉尾随 0；缺失为 "—"。 */
function fmtNum(value, digits = 1) {
  const v = finite(value);
  if (v === null) return DASH;
  const factor = 10 ** digits;
  const rounded = Math.round(v * factor) / factor;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** 比例（0..1）格式化为百分比，保留 1 位小数；缺失为 "—"。 */
function fmtPercent(rate) {
  const v = finite(rate);
  return v === null ? DASH : `${(v * 100).toFixed(1)}%`;
}

function fmtTps(value) {
  const v = finite(value);
  return v === null ? DASH : `${fmtNum(v, 1)} tok/s`;
}

function fmtMs(value) {
  const v = finite(value);
  return v === null ? DASH : `${fmtNum(v, 1)} ms`;
}

function targetList(run) {
  return Array.isArray(run.targets) ? run.targets.filter(isObject) : [];
}

function targetRoute(target) {
  return [target.provider, target.model].map(text).filter(Boolean).join('/');
}

function targetLabel(target) {
  const label = text(target.label);
  if (label) return label;
  const route = targetRoute(target);
  if (route) return route;
  const key = text(target.key);
  return key || '未命名目标';
}

/** 标题用：label，渠道/模型与 label 不同时补在括号里。 */
function targetTitle(target) {
  const label = targetLabel(target);
  const route = targetRoute(target);
  return route && route !== label ? `${label}（${route}）` : label;
}

/** 选项摘要：只列关键项，缺省的字段不出现。 */
function summarizeOptions(options) {
  if (!isObject(options)) return '';
  const parts = [];
  if (Array.isArray(options.suites)) {
    const suites = options.suites.map(text).filter(Boolean).join('/');
    parts.push(`套件 ${suites || DASH}`);
  }
  const push = (name, value) => {
    if (value !== undefined && value !== null && value !== '') parts.push(`${name} ${value}`);
  };
  push('重复', options.repeats);
  push('稳定性重复', options.stabilityRepeats);
  push('burst', options.burst);
  push('档位', options.effort);
  push('并发', options.parallelTargets);
  push('预算', options.budgetRequests);
  if (options.timeoutMs !== undefined && options.timeoutMs !== null) push('超时', `${options.timeoutMs} ms`);
  if (options.longContextChars !== undefined && options.longContextChars !== null) push('长上下文', `${options.longContextChars} 字符`);
  return parts.join(' · ');
}

/** 运行级元信息：[标签, 值] 列表，值保持原始文本，由各渲染器自行转义。 */
function runMeta(run, targets) {
  const entries = [
    ['运行 ID', text(run.id) || DASH],
    ['状态', text(run.status) || DASH],
    ['开始时间', text(run.createdAt) || DASH],
    ['结束时间', text(run.finishedAt) || DASH],
    ['口径 perfProfile', text(run.perfProfile) || DASH],
    ['口径 capabilityProfile', text(run.capabilityProfile) || DASH],
    ['口径 scoreProfile', text(run.scoreProfile) || DASH],
    ['评分权重模式', run.weightMode === 'adaptive'
      ? 'adaptive（历史饱和题降权已计入能力分与综合分，不可与固定权重 run 直接比较）'
      : 'fixed（固定基础权重）'],
    ['方法论版本', text(run.methodologyVersion) || DASH],
    ['插件版本 / 宿主版本', `${text(run.pluginVersion) || DASH} / ${text(run.hostVersion) || DASH}`],
    ['创建者', text(run.createdBy) || DASH],
  ];
  if (targets.length) entries.push(['目标', targets.map(targetTitle).join('、')]);
  const optionSummary = summarizeOptions(run.options);
  if (optionSummary) entries.push(['选项', optionSummary]);
  return entries;
}

/** 每目标关键指标：[名称, 已格式化值] 列表。思考占比仅在 reasoning.reported 为真时出现。 */
function metricItems(target) {
  const perf = isObject(target.perf) ? target.perf : {};
  const ttft = isObject(perf.prefillTTFT) ? perf.prefillTTFT : {};
  const cacheReuse = isObject(perf.cacheReuse) ? perf.cacheReuse : null;
  const ci = isObject(perf.ci95) ? perf.ci95 : null;
  const ciText = (item, unit = '') => {
    if (!isObject(item) || finite(item.low) === null || finite(item.high) === null) return DASH;
    return `${fmtNum(item.low, 1)}–${fmtNum(item.high, 1)}${unit}（n=${fmtNum(item.n, 0)}，95% bootstrap）`;
  };
  const diff = isObject(target.capability?.byDifficulty) ? target.capability.byDifficulty : null;
  const diffItem = (label, key) => {
    const row = diff ? diff[key] : null;
    if (!isObject(row) || finite(row.score) === null) return null;
    return [`能力·${label} 得分率`, `${fmtScore(row.score)}%（${fmtNum(row.cases, 0)} 题）`];
  };
  const items = [
    ['输出吞吐（decode）', fmtTps(perf.decodeTps)],
    ['TTFT S', fmtMs(ttft.S)],
    ['TTFT M', fmtMs(ttft.M)],
    ['TTFT L', fmtMs(ttft.L)],
    ['TTFT ZH', fmtMs(ttft.ZH)],
    ['ITL P50', fmtMs(perf.itlP50Ms)],
    ['ITL P95', fmtMs(perf.itlP95Ms)],
    ['缓存复用率', fmtPercent(cacheReuse ? cacheReuse.rate : null)],
  ];
  // P1：难度分档（hard 为一等指标）与绝对指标的样本数 / 95% bootstrap 区间。
  for (const [label, key] of [['Hard', 'hard'], ['Mid', 'mid'], ['Easy', 'easy']]) {
    const item = diffItem(label, key);
    if (item) items.push(item);
  }
  if (ci) {
    items.push(['decode 吞吐 95% CI', ciText(ci.decodeTps, ' tok/s')]);
    for (const size of ['S', 'M', 'L', 'ZH']) items.push([`TTFT ${size} 95% CI`, ciText(ci.prefillTTFT?.[size], ' ms')]);
  }
  const capCi = target.capability?.ci95;
  if (isObject(capCi)) {
    items.push(['能力分 95% CI（按题聚类 bootstrap）', `${fmtScore(capCi.low)}–${fmtScore(capCi.high)}（${fmtNum(capCi.clusters, 0)} 题 / ${fmtNum(capCi.resamples, 0)} 次重采样）`]);
    if (finite(target.capability?.mdd) !== null) items.push(['MDD（最小可检出差）', `±${fmtNum(target.capability.mdd, 1)} 分内不可区分`]);
  }
  const reasoning = isObject(perf.reasoning) ? perf.reasoning : null;
  if (reasoning && reasoning.reported) items.push(['思考占比', fmtPercent(reasoning.rate)]);
  const truncation = isObject(target.truncation) ? target.truncation : null;
  if (truncation && truncation.checked) {
    items.push(['非预期截断（max-tokens）', `${truncation.truncated}/${truncation.checked}（${fmtPercent(truncation.rate)}）`]);
  }
  return items;
}

/** 统计置信度条目：[名称, 已格式化值]：Wilson 95% 区间；旧记录没有 confidence 时返回空数组。 */
function confidenceItems(target) {
  const c = isObject(target.stability?.confidence) ? target.stability.confidence : null;
  if (!c) return [];
  const items = [];
  if (c.okText) items.push(['稳定性·成功率 95% 区间', c.okText]);
  if (c.exactText) items.push(['稳定性·JSON 精确率 95% 区间', c.exactText]);
  if (c.gracefulText) items.push(['稳定性·优雅收尾 95% 区间', c.gracefulText]);
  return items;
}

/** 速度来源说明：batch = 同批次 ≥3 个同口径目标；history = 历史同口径池兜底；pairwise 仅提示样本不足未给分。 */
function speedSourceNote(target) {
  const notes = [];
  if (target.speedSource === 'batch') notes.push(['速度来源', '同批次相对（同轮同口径目标 ≥3）']);
  else if (target.speedSource === 'history') notes.push(['速度来源', '历史同口径速度池（兜底）']);
  else if (target.speedSource === 'pairwise') notes.push(['速度来源', '同批次仅 2 个同口径目标：样本不足，速度轴不计分']);
  else if (target.speedReason === 'ttft-unstable') notes.push(['速度来源', '不计分：TTFT 抖动过大（ttftUnstable），不进入速度池']);
  else if (target.speedReason === 'insufficient-samples') notes.push(['速度来源', '不计分：同批次不足 3 个且历史池样本不足']);
  return notes;
}

function probeLabel(probe) {
  return text(probe.label ?? probe.case ?? probe.metric) || '未命名探针';
}

/** 探针说明：why 优先，退回 note / error，并截断到 200 字符；绝不读 probe.text。 */
function probeNote(probe) {
  return clip(probe.why ?? probe.note ?? probe.error ?? '');
}

/**
 * 把目标的 probes 分成失败/未满分与跳过两类。
 * - 带 skipped 标记的探针归入跳过清单（不算模型失败），即使它同时带着 ok:false/score:0。
 * - 失败/未满分：ok === false，或 score 是有限数字且 < 1。
 * - probes 不存在（摘要 run）返回 null，调用方据此区分"无探针明细"与"无失败探针"。
 */
function collectProbes(target) {
  if (!Array.isArray(target.probes)) return null;
  const failed = [];
  const skipped = [];
  for (const probe of target.probes) {
    if (!isObject(probe)) continue;
    if (probe.skipped) {
      skipped.push({
        label: probeLabel(probe),
        suite: text(probe.suite),
        reason: probe.skipped === true ? 'skipped' : text(probe.skipped),
        note: probeNote(probe),
      });
      continue;
    }
    const score = finite(probe.score);
    if (probe.ok === false || (score !== null && score < 1)) {
      failed.push({
        label: probeLabel(probe),
        suite: text(probe.suite),
        score: fmtScore(probe.score),
        code: text(probe.code),
        note: probeNote(probe),
        why: probeNote(probe),
        parts: isObject(probe.parts) ? probe.parts : null,
        difficulty: text(probe.difficulty),
      });
    }
  }
  return { failed, skipped };
}

function listOf(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => item !== null && item !== undefined && String(item) !== '');
}

/* ────────────────────────── Markdown ────────────────────────── */

/**
 * Markdown 文本转义：反斜杠、竖线、& < > 与换行。
 * - `|` → `\|`：不破坏表格列数；
 * - 换行 → `<br>`：表格单元格/列表项保持单行；
 * - `<`/`>` → 实体：原始 `<script>` 等标签不会出现在 Markdown 中。
 */
function mdText(value) {
  if (value === null || value === undefined) return DASH;
  const raw = String(value);
  if (raw === '') return DASH;
  let s = raw.replace(/\r\n?/g, '\n');
  s = s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
  s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  s = s.replace(/\n/g, '<br>');
  return s;
}

function mdFailure(entry) {
  const head = `**${mdText(entry.label)}**${entry.suite ? `（${mdText(entry.suite)}）` : ''}`;
  const parts = [`分数 ${mdText(entry.score)}`];
  if (entry.code) parts.push(`code：${mdText(entry.code)}`);
  if (entry.why || entry.note) parts.push(mdText(entry.why || entry.note));
  if (entry.parts && Object.keys(entry.parts).length) {
    parts.push(`分项：${mdText(Object.entries(entry.parts).map(([key, value]) => `${key}=${value}`).join(' '))}`);
  }
  return `- ${head} — ${parts.join(' · ')}`;
}

function mdSkipped(entry) {
  const head = `**${mdText(entry.label)}**${entry.suite ? `（${mdText(entry.suite)}）` : ''}`;
  const parts = [`原因：${mdText(entry.reason || 'skipped')}`];
  if (entry.note) parts.push(mdText(entry.note));
  return `- ${head} — ${parts.join(' · ')}`;
}

/**
 * 生成 Markdown 报告（完整报告：总览 + 每目标明细 + 失败/跳过/问题清单）。
 * @param {object} run 完整 run 或 store 摘要；缺字段/非对象时容错。
 * @returns {string}
 */
export function toMarkdown(run) {
  const r = isObject(run) ? redactRun(run) : {};
  const targets = targetList(r);
  const lines = [];

  lines.push('# 模型评测报告', '');
  for (const [label, value] of runMeta(r, targets)) lines.push(`- ${label}：${mdText(value)}`);
  lines.push('', '## 总览', '');

  if (!targets.length) {
    lines.push('无目标数据。');
  } else {
    lines.push('| 目标 | 等级 | 综合 | 能力 | Hard 能力 | 速度 | 稳定性 | 输出吞吐 (tok/s) | TTFT S (ms) | TTFT M (ms) | TTFT L (ms) | 思考档位 |');
    lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const target of targets) {
      const perf = isObject(target.perf) ? target.perf : {};
      const ttft = isObject(perf.prefillTTFT) ? perf.prefillTTFT : {};
      const axes = isObject(target.axes) ? target.axes : {};
      const route = targetRoute(target);
      const label = targetLabel(target);
      const name = mdText(label) + (route && route !== label ? `<br>${mdText(route)}` : '');
      const cells = [
        name,
        mdText(target.grade ?? DASH),
        fmtScore(axes.overall),
        fmtScore(axes.capability),
        fmtNum(target.capability?.byDifficulty?.hard?.score, 1),
        fmtScore(axes.speed),
        fmtScore(axes.stability),
        fmtNum(perf.decodeTps, 1),
        fmtNum(ttft.S, 1),
        fmtNum(ttft.M, 1),
        fmtNum(ttft.L, 1),
        mdText(target.effort ?? DASH),
      ];
      lines.push(`| ${cells.join(' | ')} |`);
    }
  }

  lines.push('', '## 目标明细');
  if (!targets.length) lines.push('', '无目标数据。');

  targets.forEach((target, index) => {
    const axes = isObject(target.axes) ? target.axes : {};
    lines.push('', `### ${index + 1}. ${mdText(targetTitle(target))}`, '');
    lines.push(`- 状态：${mdText(target.status ?? DASH)}`);
    lines.push(`- 等级：${mdText(target.grade ?? DASH)}`);
    lines.push(`- 综合：${fmtScore(axes.overall)}（能力 ${fmtScore(axes.capability)} / 速度 ${fmtScore(axes.speed)} / 稳定性 ${fmtScore(axes.stability)}）`);
    lines.push('', '#### 关键指标', '');
    for (const [name, value] of metricItems(target)) lines.push(`- ${name}：${mdText(value)}`);
    for (const [name, value] of [...confidenceItems(target), ...speedSourceNote(target)]) lines.push(`- ${name}：${mdText(value)}`);

    lines.push('', '#### 失败 / 未满分探针', '');
    const probes = collectProbes(target);
    if (probes === null) {
      lines.push('无探针明细（摘要记录不含 probes）。');
    } else if (!probes.failed.length) {
      lines.push('无失败探针');
    } else {
      for (const entry of probes.failed) lines.push(mdFailure(entry));
    }

    lines.push('', '#### 跳过探针', '');
    if (probes === null) {
      lines.push('无探针明细（摘要记录不含 probes）。');
    } else if (!probes.skipped.length) {
      lines.push('无跳过探针');
    } else {
      for (const entry of probes.skipped) lines.push(mdSkipped(entry));
    }

    const issues = listOf(target.issues);
    if (issues.length) {
      lines.push('', '#### 目标问题', '');
      for (const issue of issues) lines.push(`- ${mdText(issue)}`);
    }
  });

  const runIssues = listOf(r.issues);
  if (runIssues.length) {
    lines.push('', '## 运行问题', '');
    for (const issue of runIssues) lines.push(`- ${mdText(issue)}`);
  }

  lines.push('');
  return lines.join('\n');
}

/* ────────────────────────── HTML ────────────────────────── */

const HTML_STYLE = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; background: #f5f6f8; color: #1f2937; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; font-size: 14px; line-height: 1.65; }
main { max-width: 1120px; margin: 0 auto; padding: 32px 24px 56px; }
h1 { margin: 0 0 16px; font-size: 28px; line-height: 1.25; font-weight: 700; }
h2 { margin: 34px 0 12px; padding-bottom: 6px; border-bottom: 1px solid #e5e7eb; font-size: 20px; }
h3 { margin: 0 0 8px; font-size: 16px; overflow-wrap: anywhere; }
h4 { margin: 18px 0 6px; font-size: 14px; color: #374151; }
ul { margin: 6px 0; padding-left: 20px; }
li { margin: 3px 0; }
ul.meta { list-style: none; margin: 0 0 8px; padding: 14px 18px; background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; }
ul.meta li { margin: 2px 0; overflow-wrap: anywhere; }
.meta-k { display: inline-block; min-width: 7.5em; color: #6b7280; }
.table-wrap { overflow-x: auto; background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; }
table { border-collapse: collapse; width: 100%; font-size: 13px; }
th, td { padding: 8px 10px; border-bottom: 1px solid #e5e7eb; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
th { background: #f3f4f6; font-weight: 600; white-space: nowrap; }
tbody tr:last-child td { border-bottom: none; }
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.route { display: block; color: #6b7280; font-size: 12px; }
section.target { margin-top: 18px; padding: 18px 20px; background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; }
.target-summary { margin: 0 0 4px; color: #4b5563; }
ul.metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 2px 24px; margin: 0; padding: 0; list-style: none; }
ul.metrics li { display: flex; justify-content: space-between; gap: 12px; padding: 5px 0; border-bottom: 1px dashed #e5e7eb; }
ul.metrics .metric-k { color: #6b7280; }
ul.metrics .metric-v { font-variant-numeric: tabular-nums; font-weight: 600; text-align: right; }
.tag { display: inline-block; margin-left: 4px; padding: 0 6px; border-radius: 4px; background: #f3f4f6; color: #4b5563; font-size: 12px; font-weight: 400; }
.empty { margin: 4px 0; color: #6b7280; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; background: #f3f4f6; padding: 0 4px; border-radius: 3px; }
@media print {
  body { background: #fff; }
  main { max-width: none; padding: 0; }
  section.target, .table-wrap, ul.meta { border-color: #cbd5e1; break-inside: avoid; }
  h2, h3, h4 { break-after: avoid; }
}
`;

/** 先做 HTML 转义再把换行转成 <br>（顺序不能反：原始文本里的标签必须被转义）。 */
function htmlMultiline(value) {
  return escapeHtml(value).replace(/\r\n?|\n/g, '<br>');
}

function htmlString(value) {
  return escapeHtml(value === null || value === undefined || value === '' ? DASH : value);
}

/**
 * 生成自包含 HTML5 报告：内联样式、无外部资源、无脚本；语义化 h1/h2/h3/h4/table/ul。
 * 所有动态文本均经 escapeHtml / htmlMultiline。
 * @param {object} run 完整 run 或 store 摘要；缺字段/非对象时容错。
 * @returns {string}
 */
export function toHtml(run) {
  const r = isObject(run) ? redactRun(run) : {};
  const targets = targetList(r);

  const metaRows = runMeta(r, targets)
    .map(([label, value]) => `<li><span class="meta-k">${escapeHtml(label)}</span>${htmlMultiline(value)}</li>`)
    .join('\n');

  let overviewSection;
  if (!targets.length) {
    overviewSection = '<p class="empty">无目标数据。</p>';
  } else {
    const rows = targets.map((target) => {
      const perf = isObject(target.perf) ? target.perf : {};
      const ttft = isObject(perf.prefillTTFT) ? perf.prefillTTFT : {};
      const axes = isObject(target.axes) ? target.axes : {};
      const route = targetRoute(target);
      const label = targetLabel(target);
      const name = `<span class="target-label">${htmlMultiline(label)}</span>`
        + (route && route !== label ? `<span class="route">${htmlMultiline(route)}</span>` : '');
      const cells = [
        `<td>${name}</td>`,
        `<td>${htmlString(target.grade)}</td>`,
        `<td class="num">${escapeHtml(fmtScore(axes.overall))}</td>`,
        `<td class="num">${escapeHtml(fmtScore(axes.capability))}</td>`,
        `<td class="num">${escapeHtml(fmtNum(target.capability?.byDifficulty?.hard?.score, 1))}</td>`,
        `<td class="num">${escapeHtml(fmtScore(axes.speed))}</td>`,
        `<td class="num">${escapeHtml(fmtScore(axes.stability))}</td>`,
        `<td class="num">${escapeHtml(fmtNum(perf.decodeTps, 1))}</td>`,
        `<td class="num">${escapeHtml(fmtNum(ttft.S, 1))}</td>`,
        `<td class="num">${escapeHtml(fmtNum(ttft.M, 1))}</td>`,
        `<td class="num">${escapeHtml(fmtNum(ttft.L, 1))}</td>`,
        `<td>${htmlString(target.effort)}</td>`,
      ];
      return `<tr>\n${cells.join('\n')}\n</tr>`;
    }).join('\n');
    overviewSection = `<div class="table-wrap">
<table>
<thead>
<tr>
<th>目标</th>
<th>等级</th>
<th class="num">综合</th>
<th class="num">能力</th>
<th class="num">Hard 能力</th>
<th class="num">速度</th>
<th class="num">稳定性</th>
<th class="num">输出吞吐 (tok/s)</th>
<th class="num">TTFT S (ms)</th>
<th class="num">TTFT M (ms)</th>
<th class="num">TTFT L (ms)</th>
<th>思考档位</th>
</tr>
</thead>
<tbody>
${rows}
</tbody>
</table>
</div>`;
  }

  const targetSections = targets.map((target, index) => {
    const axes = isObject(target.axes) ? target.axes : {};
    const metrics = metricItems(target)
      .map(([name, value]) => `<li><span class="metric-k">${escapeHtml(name)}</span><span class="metric-v">${escapeHtml(value)}</span></li>`)
      .concat(confidenceItems(target).concat(speedSourceNote(target)).map(([name, value]) => `<li><span class="metric-k">${escapeHtml(name)}</span><span class="metric-v">${escapeHtml(value)}</span></li>`))
      .join('\n');
    const summary = `状态：${htmlString(target.status)} · 等级：${htmlString(target.grade)} · 综合：${escapeHtml(fmtScore(axes.overall))}`
      + `（能力 ${escapeHtml(fmtScore(axes.capability))} / 速度 ${escapeHtml(fmtScore(axes.speed))} / 稳定性 ${escapeHtml(fmtScore(axes.stability))}）`;

    const probes = collectProbes(target);

    let failedHtml;
    if (probes === null) {
      failedHtml = '<p class="empty">无探针明细（摘要记录不含 probes）。</p>';
    } else if (!probes.failed.length) {
      failedHtml = '<p class="empty">无失败探针</p>';
    } else {
      const items = probes.failed.map((entry) => {
        const tags = [
          entry.suite ? `<span class="tag">${escapeHtml(entry.suite)}</span>` : '',
          entry.code ? `<span class="tag">code: ${escapeHtml(entry.code)}</span>` : '',
        ].join('');
        return `<li><strong>${htmlMultiline(entry.label)}</strong>${tags} — 分数 ${escapeHtml(entry.score)}`
          + `${entry.why || entry.note ? ` · ${htmlMultiline(entry.why || entry.note)}` : ''}`
          + `${entry.parts && Object.keys(entry.parts).length ? ` · 分项：${htmlMultiline(Object.entries(entry.parts).map(([key, value]) => `${key}=${value}`).join(' '))}` : ''}</li>`;
      }).join('\n');
      failedHtml = `<ul class="failures">\n${items}\n</ul>`;
    }

    let skippedHtml;
    if (probes === null) {
      skippedHtml = '<p class="empty">无探针明细（摘要记录不含 probes）。</p>';
    } else if (!probes.skipped.length) {
      skippedHtml = '<p class="empty">无跳过探针</p>';
    } else {
      const items = probes.skipped.map((entry) => {
        const tags = entry.suite ? `<span class="tag">${escapeHtml(entry.suite)}</span>` : '';
        return `<li><strong>${htmlMultiline(entry.label)}</strong>${tags} — 原因：${htmlMultiline(entry.reason || 'skipped')}`
          + `${entry.note ? ` · ${htmlMultiline(entry.note)}` : ''}</li>`;
      }).join('\n');
      skippedHtml = `<ul class="skipped">\n${items}\n</ul>`;
    }

    const issues = listOf(target.issues);
    const issuesHtml = issues.length
      ? `\n<h4>目标问题</h4>\n<ul class="issues">\n${issues.map((issue) => `<li>${htmlMultiline(issue)}</li>`).join('\n')}\n</ul>`
      : '';

    return `<section class="target">
<h3>${index + 1}. ${htmlMultiline(targetTitle(target))}</h3>
<p class="target-summary">${summary}</p>
<h4>关键指标</h4>
<ul class="metrics">
${metrics}
</ul>
<h4>失败 / 未满分探针</h4>
${failedHtml}
<h4>跳过探针</h4>
${skippedHtml}${issuesHtml}
</section>`;
  }).join('\n');

  const runIssues = listOf(r.issues);
  const runIssuesHtml = runIssues.length
    ? `<section>
<h2>运行问题</h2>
<ul class="issues">
${runIssues.map((issue) => `<li>${htmlMultiline(issue)}</li>`).join('\n')}
</ul>
</section>`
    : '';

  const titleSuffix = r.id !== undefined && r.id !== null && r.id !== '' ? ` · ${escapeHtml(r.id)}` : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>模型评测报告${titleSuffix}</title>
<style>${HTML_STYLE}</style>
</head>
<body>
<main>
<h1>模型评测报告</h1>
<ul class="meta">
${metaRows}
</ul>
<section>
<h2>总览</h2>
${overviewSection}
</section>
<section>
<h2>目标明细</h2>
${targetSections || '<p class="empty">无目标数据。</p>'}
</section>
${runIssuesHtml}
</main>
</body>
</html>
`;
}
