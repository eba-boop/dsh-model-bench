/**
 * 结果可信度评估（P0-4）：结果页要直接回答“这次能不能信”，而不是把存储的 status/grade 原样展示。
 *
 * 输出 `run.trust`（并由 `publicRun`/`toSummary` 带上），结构化原因供 UI 本地化：
 *   state: trusted | partial | invalid | diagnostic | incomplete
 *   usable: 是否可作为参考结果（trusted/partial 为 true；invalid/diagnostic/incomplete 为 false）
 *   diagnostic: 是否为 retryOf 的“仅重跑诊断”记录
 *   provenance: direct | merged | diagnostic
 *   reasons: [{ code, ...details }]  —— UI 决定如何展示；后端不拼本地化文案
 *   basis: { axes: [...], missing: [...], complete, hasOverall, scoredTargets, totalTargets }
 *   failureSummary: { checked, invalidating, rate, threshold, byClass, invalid }
 *
 * 判定原则：
 *   - status=invalid / run.invalid / 运行期失败率超阈值（含旧记录按当前分类器重算）→ invalid，不可信；
 *   - retryOf 诊断记录（非 resumeOf 合并）→ diagnostic，不计总分；
 *   - running/cancelled/interrupted/partial（非诊断）→ incomplete；
 *   - done 但有保留：budget 截断、非模型失败低于阈值、部分目标 partial、综合缺轴、无等级、等级待定、exploratory → partial
 *     （可用但必须提示；其中综合缺轴明确标 missing，例如 speed）；
 *   - 其余 done → trusted。
 *
 * 注意：此模块只做读取/派生，不改变任何已有分数；`axes`/`grade` 是否在 UI 上遮罩由前端按 state 决定。
 */
import { summarizeFailures } from './failure.js';

export const TRUST_STATES = Object.freeze({
  TRUSTED: 'trusted',
  PARTIAL: 'partial',
  INVALID: 'invalid',
  DIAGNOSTIC: 'diagnostic',
  INCOMPLETE: 'incomplete',
});

const AXES = ['capability', 'speed', 'stability'];
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

function round4(value) { return Math.round(Number(value) * 10000) / 10000; }

/**
 * @param {object} run 完整 run（或至少带 status/targets/failureSummary/invalid 等字段的摘要对象）
 * @returns {object} trust assessment
 */
export function assessTrust(run = {}) {
  const targets = Array.isArray(run.targets) ? run.targets.filter(Boolean) : [];
  const status = String(run.status ?? 'unknown');
  const retryOf = run.retryOf ?? null;
  const resumeOf = run.resumeOf ?? null;
  const diagnostic = Boolean(retryOf && !resumeOf);
  const options = run.options && typeof run.options === 'object' ? run.options : {};

  const storedThreshold = Number(run.failureSummary?.threshold ?? run.infra?.threshold ?? options.infraErrorThreshold);
  const threshold = Number.isFinite(storedThreshold) ? storedThreshold : 0.05;

  let failureSummary = run.failureSummary;
  let computed = false;
  if (!failureSummary || typeof failureSummary !== 'object' || !failureSummary.byClass) {
    // 旧记录没有 failureSummary：用当前分类器从 probes 现场重算（只读；不修改 run）。
    const probes = targets.flatMap((target) => (Array.isArray(target.probes) ? target.probes : []));
    const summarized = summarizeFailures(probes);
    failureSummary = { ...summarized, threshold };
    computed = true;
  }
  const byClass = failureSummary.byClass && typeof failureSummary.byClass === 'object' ? failureSummary.byClass : {};
  const checked = Number(failureSummary.checked) || 0;
  const invalidating = Number(failureSummary.invalidating) || 0;
  const rate = Number.isFinite(Number(failureSummary.rate)) ? Number(failureSummary.rate) : (checked ? invalidating / checked : 0);

  // 旧记录（P0 之前）可能 status=done 但探针按当前分类器属于运行期失败：也判 invalid，避免继续显示旧 D/0 分。
  const invalid = status === 'invalid' || run.invalid === true || (status === 'done' && rate > threshold);

  const reasons = [];
  const add = (code, extra = {}) => { reasons.push({ code, ...extra }); };

  if (invalid) {
    const classes = ['infra', 'config', 'budget', 'unknown'];
    const counts = Object.fromEntries(classes.map((cls) => [cls, Number(byClass[cls]) || 0]));
    const nonZero = classes.filter((cls) => counts[cls] > 0);
    const cause = nonZero.length === 1 ? nonZero[0] : nonZero.length > 1 ? 'mixed' : 'other';
    if (invalidating > 0) {
      add('invalidating-failures', {
        cause, counts, checked, invalidating, rate: round4(rate), threshold,
        ...(run.invalidReason ? { invalidReason: run.invalidReason } : {}),
      });
    } else if (run.invalidReason) {
      add('invalid-other', { invalidReason: run.invalidReason });
    }
    const breaker = run.circuitBreaker;
    if (breaker?.tripped === true) {
      add('circuit-breaker', {
        reason: breaker.reason ?? null,
        checked: breaker.checked ?? 0,
        invalidating: breaker.invalidating ?? 0,
        probeLabel: breaker.probeLabel ?? null,
        targetKey: breaker.targetKey ?? null,
      });
    }
    const coverage = targets.filter((target) => target.capability?.invalid === true).length;
    if (coverage > 0) add('capability-coverage', { count: coverage });
    if (!reasons.some((row) => ['invalidating-failures', 'invalid-other', 'circuit-breaker', 'capability-coverage'].includes(row.code))) {
      add('invalid-other', run.invalidReason ? { invalidReason: run.invalidReason } : {});
    }
  }

  if (diagnostic) add('diagnostic-rerun', { baseRunId: retryOf });
  if (status === 'running' || status === 'cancelling' || status === 'queued') add('run-running');
  else if (status === 'cancelled') add('run-cancelled');
  else if (status === 'interrupted') add('run-interrupted');
  else if (status === 'partial' && !diagnostic) add('run-partial');
  else if (status !== 'done' && !invalid && !diagnostic) add('run-incomplete');

  const axesPresent = AXES.filter((axis) => targets.some((target) => isFiniteNumber(target.axes?.[axis])));
  const overallTargets = targets.filter((target) => isFiniteNumber(target.axes?.overall));
  const missingOverall = new Set();
  for (const target of overallTargets) {
    for (const axis of AXES) if (!isFiniteNumber(target.axes?.[axis])) missingOverall.add(axis);
  }
  const missing = [...new Set([...AXES.filter((axis) => !axesPresent.includes(axis)), ...missingOverall])];
  const complete = overallTargets.length > 0 && overallTargets.every((target) => AXES.every((axis) => isFiniteNumber(target.axes?.[axis])));

  // 仅“done 且非 invalid/diagnostic”才追加可用性保留项；invalid/诊断/未完成自身原因已足够。
  if (!invalid && !diagnostic && status === 'done') {
    const budget = Number(byClass.budget) || 0;
    if (budget > 0) add('budget-truncated', { count: budget });
    const nonModel = {
      infra: Number(byClass.infra) || 0,
      config: Number(byClass.config) || 0,
      unknown: Number(byClass.unknown) || 0,
    };
    if (nonModel.infra + nonModel.config + nonModel.unknown > 0) add('non-model-failures', { ...nonModel, checked });
    const partialTargets = targets.filter((target) => target.status && target.status !== 'done').length;
    if (partialTargets > 0) add('partial-targets', { count: partialTargets });
    if (overallTargets.length > 0 && !complete) add('partial-axes', { missing, present: axesPresent });
    const noGrade = targets.filter((target) => !target.grade || target.grade === 'n/a').length;
    if (noGrade > 0) add('no-grade', { count: noGrade });
    const pending = targets.filter((target) => target.gradePending === true || target.grade === '待定').length;
    if (pending > 0) add('grade-pending', { count: pending });
    if (run.exploratory === true) add('exploratory');
  }

  let state;
  if (invalid) state = TRUST_STATES.INVALID;
  else if (diagnostic) state = TRUST_STATES.DIAGNOSTIC;
  else if (status !== 'done') state = TRUST_STATES.INCOMPLETE;
  else state = reasons.length ? TRUST_STATES.PARTIAL : TRUST_STATES.TRUSTED;
  if (state === TRUST_STATES.TRUSTED && overallTargets.length === 0) {
    // 没有任何数值综合分（如只跑 security）时不能标“可信”的完整等级结论；至少标部分可用。
    add('no-grade', { count: targets.length });
    state = TRUST_STATES.PARTIAL;
  }

  return {
    state,
    usable: state === TRUST_STATES.TRUSTED || state === TRUST_STATES.PARTIAL,
    diagnostic: diagnostic === true,
    provenance: resumeOf ? 'merged' : diagnostic ? 'diagnostic' : 'direct',
    reasons,
    basis: {
      axes: axesPresent,
      missing,
      complete,
      hasOverall: overallTargets.length > 0,
      scoredTargets: overallTargets.length,
      totalTargets: targets.length,
    },
    failureSummary: {
      checked,
      invalidating,
      rate: round4(rate),
      threshold,
      byClass,
      invalid: invalid === true,
    },
    ...(computed ? { computedFromProbes: true } : {}),
    ...(run.invalidReason ? { invalidReason: run.invalidReason } : {}),
    ...(resumeOf ? { baseRunId: resumeOf } : {}),
  };
}
