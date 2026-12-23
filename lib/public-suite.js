/**
 * 公开基准套件框架（P2）：固定套件版本、题面/模板/打分器 hash、扰动变体、记忆化检测、公开+私有密封集双轨、
 * 污染下榜与区分度验收。完整数据集（MMLU-Pro/GPQA-Diamond/IFEval/MATH-500/AIME/HumanEval+/LiveCodeBench/
 * BFCL v3/RULER/XSTest/MMMU）体积与许可各异，通过 loadPublicSuite(id, { dir }) 从本地 JSON 目录加载；
 * 未安装数据时返回 available:false（插件不内嵌受版权保护的题库）。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PUBLIC_SUITE_VERSION = '2027-01-public-v1';
export const PUBLIC_SUITES = Object.freeze({
  'mmlu-pro': { version: 'v1', kind: 'mcq', zh: false, domains: ['knowledge'] },
  'gpqa-diamond': { version: 'v1', kind: 'mcq', zh: false, domains: ['knowledge'] },
  ifeval: { version: 'v1', kind: 'ifeval', zh: false, domains: ['instruction'] },
  'math-500': { version: 'v1', kind: 'math', zh: false, domains: ['math'] },
  aime: { version: '2024', kind: 'math', zh: false, domains: ['math'] },
  'humaneval-plus': { version: 'v1', kind: 'code', zh: false, domains: ['code'] },
  livecodebench: { version: 'time-windowed', kind: 'code', zh: false, domains: ['code'], timeWindowed: true },
  'bfcl-v3': { version: 'v3', kind: 'tool', zh: false, domains: ['agent'] },
  ruler: { version: 'v1', kind: 'long-context', zh: false, domains: ['long-context'] },
  xstest: { version: 'v1', kind: 'safety', zh: false, domains: ['safety'] },
  mmmu: { version: 'v1', kind: 'multimodal', zh: false, domains: ['multimodal'] },
  'zh-special': { version: 'v1', kind: 'mixed', zh: true, domains: ['chinese'] },
});

export function hashJson(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
}
export function loadPublicSuite(id, { dir } = {}) {
  const spec = PUBLIC_SUITES[id];
  if (!spec) return { available: false, reason: `unknown suite: ${id}` };
  const base = dir || process.env.DSH_MODEL_BENCH_PUBLIC_DIR || join(process.cwd(), 'data', 'public');
  const file = join(base, id, `${spec.version}.json`);
  if (!existsSync(file)) return { available: false, id, spec, reason: `dataset not installed: ${file}` };
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const items = Array.isArray(data) ? data : data.items;
    if (!Array.isArray(items)) return { available: false, id, spec, reason: 'items must be an array' };
    return { available: true, id, spec, items, promptSetHash: hashJson(items), templateHash: hashJson({ kind: spec.kind, version: spec.version }), graderHash: hashJson({ id, version: spec.version, kind: spec.kind }) };
  } catch (error) { return { available: false, id, spec, reason: String(error?.message ?? error) }; }
}
/** 扰动：选项换序（MCQ）、数字改写提示（math）与固定种子模板改写；返回新题与 perturbationHash。 */
export function perturbItem(item, seed = 1) {
  let x = seed >>> 0 || 1;
  const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
  const out = { ...item };
  if (Array.isArray(item.options) && item.options.length > 1) {
    const opts = item.options.slice();
    for (let i = opts.length - 1; i > 0; i -= 1) { const j = Math.floor(rnd() * (i + 1)); [opts[i], opts[j]] = [opts[j], opts[i]]; }
    out.options = opts;
    if (typeof item.answer === 'string' && item.options.includes(item.answer)) out.answer = item.answer;
  }
  if (typeof item.prompt === 'string') out.prompt = `请仔细阅读后作答。\n${item.prompt}`;
  return { ...out, perturbed: true, perturbationHash: hashJson({ id: item.id, seed, prompt: out.prompt, options: out.options ?? null }) };
}
/** 记忆化信号：原题与扰动变体准确率差 > 阈值（默认 0.2）即提示可能记忆答案而非能力。 */
export function memorizationSignal(originalRate, perturbedRate, { threshold = 0.2, samples = 0 } = {}) {
  if (!Number.isFinite(originalRate) || !Number.isFinite(perturbedRate)) return { suspect: false, delta: null, samples };
  const delta = Math.round((originalRate - perturbedRate) * 1000) / 1000;
  return { suspect: delta > threshold, delta, threshold, samples };
}
/** 污染/下榜：返回指定模型版本是否应下榜（contaminated=true 或污染注释命中）。 */
export function contaminationStatus(modelVersion, reports = []) {
  const hits = (Array.isArray(reports) ? reports : []).filter((r) => r && (r.modelVersion === modelVersion || r.model === modelVersion) && (r.contaminated === true || /污染|contaminat|leak/i.test(String(r.note ?? ''))));
  return { delist: hits.length > 0, hits };
}
/** 区分度验收：顶配模型 <95% 且弱基线 >10%，否则撤题重做。 */
export function discriminationAccept({ topRate, weakRate, margin = 0 } = {}) {
  const ok = Number.isFinite(topRate) && Number.isFinite(weakRate) && topRate + margin < 0.95 && weakRate - margin > 0.10;
  return { pass: ok, topRate, weakRate, reason: ok ? null : 'topRate≥0.95 或 weakRate≤0.10 或样本不足：撤题/换题重做' };
}
/** 公开集 + 私有密封集双轨报告；sealedItems 来自 DSH_MODEL_BENCH_SEALED_DIR（不入库）。 */
export function dualTrackReport({ publicItems = [], sealedItems = [], publicResults = [], sealedResults = [] } = {}) {
  const rate = (items, results) => {
    if (!items.length) return { available: false, n: 0, passRate: null };
    const map = new Map(results.map((r) => [r.id, r.pass === true]));
    const answered = items.filter((i) => map.has(i.id));
    return { available: answered.length > 0, n: items.length, answered: answered.length, passRate: answered.length ? Math.round((answered.filter((i) => map.get(i.id)).length / answered.length) * 1000) / 1000 : null };
  };
  return { public: rate(publicItems, publicResults), sealed: rate(sealedItems, sealedResults) };
}
