/**
 * 任务适配推荐（纯规则、全确定性）：根据一次评测已有的能力分组 / 性能指标 / 稳定性，
 * 给每个任务类型算一个 0–100 的“适配分”，并指出强项、短板与最影响得分的维度。
 *
 * 设计约束：
 * - 不调用任何模型、不发请求；只读 run/target 上已有的数据（capability.groups、perf.*、stability）。
 * - 权重只来自本文件的 FIT_TASKS 映射表（唯一可维护处，改权重只改这一张表）；
 *   维度 id 与代码里的真实字段一一对应：
 *     · 能力分组维度：id 就是 capabilityScore().groups 的 key（'代码'、'代码阅读'、'指令遵循'、'结构化'、
 *       '长上下文'、'工具调用'、'视觉' …，以 lib/cases.js 的 group 与 capabilityScore 的实际输出为准）；
 *     · 性能维度：id 就是 targetMetrics().* 的字段路径（'decodeTps'、'prefillTTFT.S'、'prefillTTFT.L'、
 *       'prefillTTFT.ZH'、'itlP50Ms'、'cacheReuse.rate'、'reasoning.rate'）；
 *     · 稳定性维度：id 'stability' 对应 target.stability.score（0–100，与 stabilityScore 同口径）。
 * - 速度类维度（decodeTps / prefillTTFT.* / itlP50Ms）不是原始毫秒/吞吐直接参与加权，而是先转成
 *   同口径历史池里的 0–100 百分位（summarizeRun 的 poolFor / percentileOf，复用同一套历史池规则）；
 *   池样本不足 MIN_SPEED_POOL（8）时该维度为 null。
 * - 缺席归一：某维度为 null（没有测、被跳过、上游未回传、历史池不足）时，不参与加权，
 *   适配分 = Σ(权重_i × 维度分_i) / Σ(权重_i)，与 bench.weightedOverall 的“缺席归一”语义一致；
 *   全部维度都缺席时适配分 = null。
 * - 强项 / 短板：在可用维度里取分数最高 / 最低的一项（并列取表中靠前的），各给一条模板化说明；
 *   只有一个可用维度时短板为 null（UI 提示维度不足）。
 */

import { clamp, round, finiteOrNull } from './util.js';

/**
 * 速度类维度：值是 0–100 的历史百分位（越高越好）；invert=true 表示原始值越小越好（延迟类）。
 * 字段路径与 targetMetrics() 的返回结构一致（点号分隔嵌套字段）。
 */
export const SPEED_METRICS = {
  decodeTps: { path: 'decodeTps', invert: false },
  'prefillTTFT.S': { path: 'prefillTTFT.S', invert: true },
  'prefillTTFT.L': { path: 'prefillTTFT.L', invert: true },
  'prefillTTFT.ZH': { path: 'prefillTTFT.ZH', invert: true },
  itlP50Ms: { path: 'itlP50Ms', invert: true },
};

/** 直接转 0–100 的非速度维度（字段来自 target / targetMetrics）。capability 分组维度走“其余 id”分支。 */
export const DIRECT_DIMENSIONS = {
  // 稳定性分：0–100，stabilityScore 的结果（target.stability.score；旧摘要退回 axes.stability）。
  stability: { read: (target) => finiteOrNull(target?.stability?.score ?? target?.axes?.stability) },
  // 缓存复用率：perf.cacheReuse.rate（0..1）→ ×100；rate 缺失为 null，0 是合法值（无缓存命中）。
  'cacheReuse.rate': {
    read: (target) => {
      const rate = target?.perf?.cacheReuse?.rate;
      return Number.isFinite(rate) ? round(clamp(rate, 0, 1) * 100, 1) : null;
    },
  },
  // 思考占比：perf.reasoning.rate（0..1）→ ×100；上游没有回传 reasoningTokens（reported=false）时视为未知（null），
  // 不能把“没上报”当成 0% 思考而去惩罚模型。
  'reasoning.rate': {
    read: (target) => {
      const reasoning = target?.perf?.reasoning;
      if (!reasoning?.reported || !Number.isFinite(reasoning.rate)) return null;
      return round(clamp(reasoning.rate, 0, 1) * 100, 1);
    },
  },
};

/** 维度 id → 界面文案 key（locale/zh.json、locale/en.json 的 ui 字段）；由服务端写进 fit 结果，客户端直接 t(labelKey)。 */
export const DIMENSION_LABEL_KEYS = {
  '代码': 'fitDim_code',
  '代码阅读': 'fitDim_codeReading',
  '指令遵循': 'fitDim_instruction',
  '结构化': 'fitDim_structured',
  '长上下文': 'fitDim_longContext',
  '工具调用': 'fitDim_tools',
  '视觉': 'fitDim_vision',
  decodeTps: 'fitDim_decodeTps',
  'prefillTTFT.S': 'fitDim_ttftS',
  'prefillTTFT.L': 'fitDim_ttftL',
  'prefillTTFT.ZH': 'fitDim_ttftZh',
  itlP50Ms: 'fitDim_itl',
  'cacheReuse.rate': 'fitDim_cacheReuse',
  'reasoning.rate': 'fitDim_reasoning',
  stability: 'fitDim_stability',
};

/**
 * 任务类型 → 维度权重映射表（唯一可维护处；改权重/加减维度只改这里）。
 * 权重会自动按“可用维度”归一，不要求恰好和为 1，但初版都配成和为 1 便于阅读。
 * 顺序即界面标签的展示顺序。
 */
export const FIT_TASKS = [
  {
    id: 'write-code',
    labelKey: 'fitTask_write-code',
    // 写代码：代码能力最重要（高权重），长输出吞吐次之，稳定性兜底。
    weights: { '代码': 0.60, decodeTps: 0.25, stability: 0.15 },
  },
  {
    id: 'debug-code',
    labelKey: 'fitTask_debug-code',
    // 修改 / 调试代码：写代码 + 读代码 + 思考占比（推理投入）。
    weights: { '代码': 0.45, '代码阅读': 0.30, 'reasoning.rate': 0.25 },
  },
  {
    id: 'read-code',
    labelKey: 'fitTask_read-code',
    // 读代码 / 解释代码：以代码阅读为主，代码能力和思考占比作补充。
    weights: { '代码阅读': 0.70, '代码': 0.20, 'reasoning.rate': 0.10 },
  },
  {
    id: 'office',
    labelKey: 'fitTask_office',
    // 日常办公（文档 / 表格）：听指令、给结构化结果、响应快、输出连贯。
    weights: { '指令遵循': 0.30, '结构化': 0.25, 'prefillTTFT.S': 0.15, 'prefillTTFT.ZH': 0.10, itlP50Ms: 0.20 },
  },
  {
    id: 'slides-writing',
    labelKey: 'fitTask_slides-writing',
    // 做 PPT / 长文写作：结构化与指令遵循为主，长输出吞吐，视觉（如启用，未启用或跳过则按缺席归一）。
    weights: { '结构化': 0.30, '指令遵循': 0.30, decodeTps: 0.25, '视觉': 0.15 },
  },
  {
    id: 'long-doc',
    labelKey: 'fitTask_long-doc',
    // 长文档总结 / 问答：长上下文召回为主，长中文预填充延迟 + 缓存复用率。
    weights: { '长上下文': 0.50, 'prefillTTFT.L': 0.20, 'prefillTTFT.ZH': 0.10, 'cacheReuse.rate': 0.20 },
  },
  {
    id: 'agent-tools',
    labelKey: 'fitTask_agent-tools',
    // 工具调用 / Agent：工具调用能力为主，稳定性（重复采样、收尾）为辅。
    weights: { '工具调用': 0.60, stability: 0.40 },
  },
  {
    id: 'quick-qa',
    labelKey: 'fitTask_quick-qa',
    // 快速问答：首字延迟、分片间隔（流式流畅度）与稳定性。
    weights: { 'prefillTTFT.S': 0.40, itlP50Ms: 0.35, stability: 0.25 },
  },
];

function readPath(obj, path) {
  let cur = obj;
  for (const key of path.split('.')) {
    if (cur == null) return undefined;
    cur = cur[key];
  }
  return cur;
}

/**
 * 百分位排名：池内严格更差的比例 + 并列的一半；invert=true 表示数值越小越好（延迟）。
 * 与自身历史比时全是并列 → 50，正好是“中位水平”，不会因为只有自己而拿到 0 或 100。
 * 池样本数不足 minSamples 或值非有限 → null（按缺轴处理）。
 */
export function percentileOf(values, value, invert, minSamples = 8) {
  if (!Number.isFinite(value) || !Array.isArray(values) || values.length < minSamples) return null;
  const worse = values.filter((v) => (invert ? v > value : v < value)).length;
  const ties = values.filter((v) => v === value).length;
  return round(((worse + ties / 2) / values.length) * 100, 1);
}

/** 从同口径 peers 里抽出每个速度维度的样本池（与 targetMetrics 字段同路径读取）。 */
export function speedPoolsFromPeers(peers) {
  const pools = {};
  for (const [id, spec] of Object.entries(SPEED_METRICS)) {
    pools[id] = peers.map((t) => readPath(t?.perf, spec.path)).filter((v) => Number.isFinite(v));
  }
  return pools;
}

/**
 * 速度池分组 key（公平性修正）：历史速度只和口径完全一致的目标比较。除实际生效档位（effort）外，
 * 再纳入两类容易被忽略的语义差异：
 *   - reported：perf.reasoning.reported（上游是否回传 reasoningTokens）——回传与不回传的输出 token 口径不同；
 *   - declared / 默认档位语义：模型是否声明了思考档位（meta.efforts 非空），以及请求 default 时落到的默认档
 *     （meta.defaultEffort；未声明档位时为 none，声明但未指明默认档时为 model-default）。
 * 这样“默认 high”的模型不会和“默认 medium”或“完全不思考”的模型混在同一个速度池里。
 * @param {object} target 目标（含 effort / meta.efforts / meta.defaultEffort / perf.reasoning.reported）
 * @param {string} [fallbackEffort] target.effort 缺失时的兜底（旧记录用 run.options.effort）
 */
export function speedPoolKey(target, fallbackEffort = 'default') {
  const effort = target?.effort ?? fallbackEffort ?? 'default';
  const reported = target?.perf?.reasoning?.reported === true ? 1 : 0;
  const efforts = Array.isArray(target?.meta?.efforts) ? target.meta.efforts : [];
  const declared = efforts.length ? 1 : 0;
  const defaultSemantic = effort === 'default' ? (target?.meta?.defaultEffort ?? (declared ? 'model-default' : 'none')) : '';
  return `${effort}|reported=${reported}|declared=${declared}${defaultSemantic ? `|default=${defaultSemantic}` : ''}`;
}

/** 给一个目标算各速度维度的历史百分位（0–100 或 null）。pools 由 speedPoolsFromPeers 生成。 */
export function percentilesFor(target, pools, minSamples = 8) {
  const out = {};
  for (const [id, spec] of Object.entries(SPEED_METRICS)) {
    out[id] = percentileOf(pools?.[id] ?? [], readPath(target?.perf, spec.path), spec.invert, minSamples);
  }
  return out;
}

/** 取维度当前得分（0–100），缺数据返回 null。speedPercentiles 是速度维度的 0–100 百分位表。 */
export function dimensionValue(target, id, speedPercentiles = {}) {
  if (Object.prototype.hasOwnProperty.call(SPEED_METRICS, id)) {
    return finiteOrNull(speedPercentiles?.[id]);
  }
  if (Object.prototype.hasOwnProperty.call(DIRECT_DIMENSIONS, id)) {
    return DIRECT_DIMENSIONS[id].read(target);
  }
  // 其余 id 按 capabilityScore().groups 的分组名解析（缺该分组 = 该维度缺席）。
  const score = target?.capability?.groups?.[id]?.score;
  return Number.isFinite(score) ? round(clamp(score, 0, 100), 1) : null;
}

/**
 * 单个目标的任务适配分（纯函数）。
 * @param {object} target 已评测目标（含 capability.groups / perf / stability）
 * @param {{ speedPercentiles?: Record<string, number|null>, tasks?: typeof FIT_TASKS }} [opts]
 * @returns {{ tasks: Array<{ id: string, labelKey: string, score: number|null, dims: Array<object>, missing: string[], drivers: Array<object>, strong: {id:string,labelKey:string,score:number}|null, weak: {id:string,labelKey:string,score:number}|null }> }}
 */
export function computeTargetFit(target, { speedPercentiles = {}, tasks = FIT_TASKS } = {}) {
  const out = [];
  for (const task of tasks) {
    const entries = [];
    const dims = [];
    const missing = [];
    for (const [id, weight] of Object.entries(task.weights)) {
      const labelKey = DIMENSION_LABEL_KEYS[id] ?? id;
      const value = dimensionValue(target, id, speedPercentiles);
      if (value == null || !Number.isFinite(value)) {
        missing.push({ id, labelKey });
        entries.push({ id, weight, value: null });
        continue;
      }
      const entry = { id, weight, value, labelKey, order: dims.length };
      entries.push(entry);
      dims.push(entry);
    }
    const totalWeight = dims.reduce((sum, d) => sum + d.weight, 0);
    if (!dims.length || totalWeight <= 0) {
      out.push({ id: task.id, labelKey: task.labelKey ?? `fitTask_${task.id}`, score: null, dims: [], missing, drivers: [], strong: null, weak: null });
      continue;
    }
    const scored = dims.map((d) => {
      const normalizedWeight = d.weight / totalWeight;
      return {
        id: d.id,
        labelKey: d.labelKey,
        weight: d.weight,
        normalizedWeight: round(normalizedWeight, 4),
        score: round(d.value, 1),
        contribution: round(normalizedWeight * d.value, 1),
        _order: d.order,
        _raw: normalizedWeight * d.value,
      };
    });
    const score = round(scored.reduce((sum, d) => sum + d._raw, 0), 1);
    // 强项 / 短板：可用维度里分数最高 / 最低（并列取表中靠前的）；只有一个可用维度时短板为 null。
    let strong = dims[0];
    let weak = dims[0];
    for (const d of dims) {
      if (d.value > strong.value) strong = d;
      if (d.value < weak.value) weak = d;
    }
    const publicDim = (d) => ({ id: d.id, labelKey: d.labelKey, score: round(d.value, 1) });
    // 最影响得分的维度：按“归一化权重 × 维度分”的贡献分从大到小取前 2；并列时权重占比大的靠前，再按表中顺序。
    const drivers = scored.slice().sort((a, b) => b._raw - a._raw || b.normalizedWeight - a.normalizedWeight || a._order - b._order)
      .slice(0, 2)
      .map(({ _order, _raw, ...rest }) => rest);
    out.push({
      id: task.id,
      labelKey: task.labelKey ?? `fitTask_${task.id}`,
      score,
      dims: scored.map(({ _order, _raw, ...rest }) => rest),
      missing,
      drivers,
      strong: publicDim(strong),
      weak: dims.length >= 2 ? publicDim(weak) : null,
    });
  }
  return { tasks: out };
}

/**
 * 给一个已完成（或已有部分完成目标）的 run 补上 target.fit / target.speedPercentiles（已有则跳过）。
 * 与 summarizeRun 同口径：历史池 = 最近 window 条 done、非 retryOf、同 perfProfile、parallelTargets===1 的 run，
 * 按目标实际生效档位（target.effort ?? run.options.effort ?? 'default'）分组取 peers。
 * 用于旧记录（本轮功能上线前保存的 run）：打开/导出时现场算一遍，不需要重跑任何模型请求。
 */
export function attachFit(run, { history = [], window = 20, minSamples = 8, perfProfile = null } = {}) {
  if (!run || run.retryOf) return run;
  const targets = Array.isArray(run.targets) ? run.targets : [];
  const todo = targets.filter((t) => t && (t.status === 'done' || t.status === 'partial') && !(t.fit && Array.isArray(t.fit.tasks) && t.fit.tasks.length));
  if (!todo.length) return run;
  const rows = (Array.isArray(history) ? history : [])
    .filter((r) => r && r.status === 'done' && !r.retryOf && (!perfProfile || r.perfProfile === perfProfile))
    .filter((r) => r.options?.parallelTargets === 1)
    .filter((r) => r.id && r.id !== run.id)
    .slice(0, window);
  const poolCache = new Map();
  // 速度池按 speedPoolKey 分组（与 bench.summarizeRun 同口径）：档位 + 思考用量是否上报 + 是否声明思考档位/默认档位语义。
  const poolsFor = (key) => {
    if (poolCache.has(key)) return poolCache.get(key);
    const peers = rows
      .flatMap((r) => (Array.isArray(r.targets) ? r.targets : []).map((t) => {
        const effort = t.effort ?? r.options?.effort ?? 'default';
        return { ...t, effort };
      }))
      .filter((t) => speedPoolKey(t, t.effort) === key);
    const pools = speedPoolsFromPeers(peers);
    poolCache.set(key, pools);
    return pools;
  };
  for (const target of todo) {
    const key = speedPoolKey(target, run.options?.effort ?? 'default');
    const percentiles = percentilesFor(target, poolsFor(key), minSamples);
    target.speedPercentiles = percentiles;
    target.fit = computeTargetFit(target, { speedPercentiles: percentiles });
  }
  return run;
}
