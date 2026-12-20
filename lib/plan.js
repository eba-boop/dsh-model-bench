/**
 * 探针计划：buildPlan 是唯一的“要发哪些请求”清单。
 * 进度条分母（plannedProbes）、预算预估（plannedRequests）与实际执行（runTarget 按计划逐项跑）
 * 都从这一份数组派生，加新探针只改对应套件模块的 plan()。
 */
import * as perf from './suites/perf.js';
import * as capability from './suites/capability.js';
import * as stability from './suites/stability.js';

export const SUITE_RUNNERS = { perf, capability, stability };
export const SUITE_ORDER = ['perf', 'capability', 'stability'];

/**
 * @param options resolveOptions() 的结果
 * @param meta 模型声明（可空）：stability 的“未声明档位校验”只在声明了 efforts 且存在未声明档位时才出现；
 *              meta 为 null、未声明任何档位或全部档位都已声明时，计划里没有该探针（不预留、不猜测）。
 * @returns Array<{suite, kind, label, calls, probe, params}> 每项 calls = 该项真实请求数（burst=burst 路数）。
 */
export function buildPlan(options, meta = null) {
  const items = [];
  for (const suite of SUITE_ORDER) {
    if (!options.suites.includes(suite)) continue;
    for (const item of SUITE_RUNNERS[suite].plan(options, meta)) {
      items.push({ ...item, suite, calls: item.calls ?? 1 });
    }
  }
  return items;
}

/** 计划探针数（进度条的分母）：每条计划项落 1 个探针（burst 聚合为 1 条）。与 buildPlan(...).length 一致。 */
export function plannedProbes(options, meta = null) {
  return buildPlan(options, meta).length;
}

/** 预计真实请求数（按钮旁的“预计 N 次请求”）：calls 之和（burst 计 burst 路、条件档位校验计 1）。 */
export function plannedRequests(options, meta = null) {
  return buildPlan(options, meta).reduce((sum, item) => sum + item.calls, 0);
}
