/**
 * 探针计划：buildPlan 是唯一的“要发哪些请求”清单。
 * 进度条分母（plannedProbes）、预算预估（plannedRequests）与实际执行（runTarget 按计划逐项跑）
 * 都从这一份数组派生，加新探针只改对应套件模块的 plan()。
 */
import * as perf from './suites/perf.js';
import * as capability from './suites/capability.js';
import * as stability from './suites/stability.js';
import * as security from './suites/security.js';
import * as load from './suites/load.js';
import * as agent from './suites/agent.js';
import { sumEstimates } from './estimate.js';

export const SUITE_RUNNERS = { perf, capability, security, stability, load, agent };
export const SUITE_ORDER = ['perf', 'capability', 'security', 'stability', 'load', 'agent'];
/** 可在界面上勾选/配置的全部套件（默认关闭的 security / load / agent 也在内）。 */
export const ALL_SUITES = SUITE_ORDER;

/**
 * @param options resolveOptions() 的结果
 * @param meta 模型声明（可空）：stability 的“未声明档位校验”只在声明了 efforts 且存在未声明档位时才出现；
 *              meta 为 null、未声明任何档位或全部档位都已声明时，计划里没有该探针（不预留、不猜测）。
 * @returns Array<{suite, kind, label, calls, probe, params}> 每项 calls = 该项真实请求数（burst=burst 路数）。
 */
export function buildPlan(options, meta = null, cache = null) {
  const items = [];
  for (const suite of SUITE_ORDER) {
    if (!options.suites.includes(suite)) continue;
    for (const item of SUITE_RUNNERS[suite].plan(options, meta, cache)) {
      items.push({ ...item, suite, calls: item.calls ?? 1 });
    }
  }
  return items;
}

/** 计划探针数（进度条的分母）：每条计划项落 1 个探针（burst 聚合为 1 条）。与 buildPlan(...).length 一致。 */
export function plannedProbes(options, meta = null, cache = null) {
  return buildPlan(options, meta, cache).length;
}

/** 预计真实请求数（按钮旁的“预计 N 次请求”）：calls 之和（burst 计 burst 路、条件档位校验计 1）。 */
export function plannedRequests(options, meta = null, cache = null) {
  return buildPlan(options, meta, cache).reduce((sum, item) => sum + item.calls, 0);
}

/**
 * 运行前成本预估（按单目标汇总）：
 * - inputTokens：按字符估算的全部请求输入；
 * - outputCapTokens：计划内各请求 maxTokens 之和（输出上限，不是预期实际输出）；
 * 未测量系统提示、图片 token 与缓存折扣，UI 必须明确标注为估算。
 */
export function plannedTokenEstimate(options, meta = null, cache = null) {
  return sumEstimates(buildPlan(options, meta, cache));
}
