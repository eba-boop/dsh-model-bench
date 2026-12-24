/**
 * 统一失败分类器（P0）。
 *
 * 目标：任何一次调用失败都必须回答两个问题——
 *   1) 这是不是模型能力问题（`class === 'model'`）？
 *   2) 这次失败是否让整轮成绩失去可比性（`invalidating === true`）？
 *
 * 设计原则（与"再往正则里补一个错误字符串"相反）：
 *   - 只读结构化事实：`finish`、`code`、HTTP `status`、`timedOut`，以及是否真的拿到了模型输出；
 *     不解析 `error.message`。适配器/网关换了措辞不会改变分类。
 *   - 只有"完成了的模型响应"才可能是 `model` 失败（答案不符合判分）；没有拿到响应就失败的一律不是模型能力。
 *   - 未知错误不默认归罪模型：`unknown` 同样是 invalidating 的，会触发整轮作废，而不是给出低分。
 *   - 错误码表覆盖 `@deepseek-ai/dsh-llm` 0.3.0-rc.5 的 `LLM_FAILURE_CODES`，并保留旧插件用过的
 *     兼容码与 Node/undici 常见网络码（这些只会映射到 infra，不会映射到 model）。
 *
 * 分类结果：
 *   none     正常完成（含按设计触发的 max-tokens，如稳定性 truncate 探针）
 *   model    模型输出了响应但不符合判分（或空响应/格式错误/拒绝）
 *   infra    网络、限流、5xx、超时、中止、流中断等基础设施问题
 *   config   鉴权、额度、模型/请求配置、不支持的选项、上下文超限等配置问题
 *   budget   非预期 max-tokens 截断且没有可见正文（本地方案/预算问题，不是模型答错）
 *   unknown  未能归类的失败（保守地视为 invalidating，交给人排查）
 *   skipped  计划内跳过（如无视觉模态、适配器不支持 stop）；不计入 checked
 *
 * 所有非 `skipped` 的分类都计入 `checked`；`infra/config/budget/unknown` 计入 `invalidating`，
 * 整体 invalidating 率超过阈值则整轮 invalid、不出分不出等级。
 */

import { round } from './util.js';

export const FAILURE_CLASSES = Object.freeze({
  NONE: 'none',
  MODEL: 'model',
  INFRA: 'infra',
  CONFIG: 'config',
  BUDGET: 'budget',
  UNKNOWN: 'unknown',
  SKIPPED: 'skipped',
});

/** 这些分类表示"不是模型能力问题，且使成绩不可信"。 */
export const INVALIDATING_CLASSES = Object.freeze(new Set([
  FAILURE_CLASSES.INFRA,
  FAILURE_CLASSES.CONFIG,
  FAILURE_CLASSES.BUDGET,
  FAILURE_CLASSES.UNKNOWN,
]));

/** 运行期错误分类 → 能力套件/稳定性/安全/Agent 的豁免跳过原因（EXEMPT_SKIP_REASONS 已包含这些值）。 */
export const FAILURE_SKIP_REASONS = Object.freeze({
  [FAILURE_CLASSES.INFRA]: 'infra-error',
  [FAILURE_CLASSES.CONFIG]: 'config-error',
  [FAILURE_CLASSES.BUDGET]: 'budget-exhausted',
  [FAILURE_CLASSES.UNKNOWN]: 'unknown-error',
});
const CLASS_BY_SKIP_REASON = new Map(
  Object.entries(FAILURE_SKIP_REASONS).map(([cls, reason]) => [reason, cls]),
);

/**
 * DSH 内置 LLM 失败码快照（`@deepseek-ai/dsh-llm/src/error.ts`，0.3.0-rc.5 的 `LLM_FAILURE_CODES`）。
 * 按 `class → { code: reason }` 分组维护；每个内置码必须恰好出现在一个分组里（单测强制）。
 */
const CODES_BY_CLASS = {
  [FAILURE_CLASSES.INFRA]: {
    ABORTED: 'aborted',
    FILES_API: 'provider-file-api',
    RATE_LIMIT: 'rate-limit',
    SERVER: 'server',
    STREAM_CLOSED: 'stream-closed',
    TIMEOUT: 'timeout',
    TRANSPORT: 'transport',
  },
  [FAILURE_CLASSES.CONFIG]: {
    ACCOUNT_QUOTA: 'quota',
    ACCOUNT_SIGN_IN_REQUIRED: 'auth',
    ACCOUNT_TOKEN_INVALID: 'auth',
    AUTH: 'auth',
    CLIENT_UPGRADE_REQUIRED: 'upgrade-required',
    CONTEXT_WINDOW_EXCEEDED: 'context-window',
    DISCOVERY_FAILED: 'discovery',
    DISCOVERY_UNSUPPORTED: 'discovery',
    DUPLICATE_ADAPTER: 'config',
    DUPLICATE_DIRECTORY: 'config',
    DUPLICATE_DISCOVERY: 'config',
    IMAGE_OFFLOAD_REQUIRED: 'image-offload',
    INVALID_ADAPTER: 'config',
    INVALID_CATALOG: 'config',
    INVALID_CONFIG: 'config',
    INVALID_CREDENTIAL: 'credential',
    INVALID_DIRECTORY: 'config',
    INVALID_DISCOVERY: 'config',
    INVALID_MODEL_CONTEXT: 'model-config',
    INVALID_MODEL_INFO: 'model-config',
    INVALID_MODEL_MAX_TOKENS: 'model-config',
    INVALID_MODEL_REASONING: 'model-config',
    INVALID_PREPARED_CALL: 'request-invalid',
    INVALID_REPLAY_STATE: 'request-invalid',
    INVALID_REQUEST: 'request-invalid',
    MISSING_CREDENTIAL: 'credential',
    MODEL_SWITCH_COMPACTION_FAILED: 'model-config',
    MODEL_UNSUPPORTED: 'model-unsupported',
    NO_ADAPTER: 'adapter-missing',
    NO_CREDENTIAL_STORE: 'credential',
    NO_DISCOVERY: 'discovery',
    QUOTA: 'quota',
    REGISTRATION_DISPOSED: 'config',
    REQUEST_EXTENSION: 'request-config',
    REQUEST_HEADERS: 'request-config',
    UNKNOWN_MODEL: 'model-unsupported',
    UNSTORABLE_PROVIDER_ID: 'config',
    UNSUPPORTED_CONTENT: 'unsupported-content',
    UNSUPPORTED_OPTION: 'unsupported-option',
    UNSUPPORTED_REASONING_EFFORT: 'unsupported-reasoning-effort',
  },
  [FAILURE_CLASSES.MODEL]: {
    CONTENT_REFUSED: 'content-refused',
    EMPTY_RESPONSE: 'empty-response',
    INVALID_RESPONSE: 'invalid-response',
    INVALID_TOOL_ARGUMENTS: 'invalid-tool-arguments',
    MALFORMED_RESPONSE: 'malformed-response',
  },
  [FAILURE_CLASSES.UNKNOWN]: {
    PI_AI_ERROR: 'provider-error',
    UNKNOWN: 'unknown',
  },
};

/**
 * 旧版插件错误码 + Node/undici 常见网络错误码（兼容映射，不是 DSH 内置码）。
 * 仅 infra；不认识的新码不会因文案被猜成 infra/model，而是进入 `unknown`。
 */
const LEGACY_CODES_BY_CLASS = {
  [FAILURE_CLASSES.INFRA]: {
    ABORTERROR: 'aborted',
    ABORT_ERR: 'aborted',
    BAD_GATEWAY: 'server',
    ECONNABORTED: 'transport',
    ECONNREFUSED: 'transport',
    ECONNRESET: 'transport',
    EHOSTUNREACH: 'transport',
    EAI_AGAIN: 'transport',
    ENETUNREACH: 'transport',
    ENOTFOUND: 'transport',
    EPIPE: 'transport',
    ETIMEDOUT: 'transport',
    FETCH_FAILED: 'transport',
    GATEWAY_TIMEOUT: 'server',
    NETWORK: 'transport',
    OVERLOADED: 'server',
    RATE_LIMITED: 'rate-limit',
    SERVER_ERROR: 'server',
    SERVICE_UNAVAILABLE: 'server',
    SOCKET_HANG_UP: 'transport',
    TOO_MANY_REQUESTS: 'rate-limit',
    UND_ERR_BODY_TIMEOUT: 'timeout',
    UND_ERR_CONNECT_TIMEOUT: 'transport',
    UND_ERR_HEADERS_TIMEOUT: 'timeout',
    UND_ERR_SOCKET: 'transport',
  },
};

/** 只有"重发一次可能恢复"的网络/限流/服务端类失败才重试；TIMEOUT/ABORTED 按插件原口径不自动重试。 */
const RETRYABLE_CODES = new Set([
  'RATE_LIMIT', 'SERVER', 'TRANSPORT', 'STREAM_CLOSED',
  // 旧插件的 429/5xx/网络文案码
  'RATE_LIMITED', 'TOO_MANY_REQUESTS', 'SERVER_ERROR', 'OVERLOADED', 'SERVICE_UNAVAILABLE',
  'BAD_GATEWAY', 'GATEWAY_TIMEOUT', 'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ENOTFOUND',
  'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'EAI_AGAIN', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT',
  'SOCKET_HANG_UP', 'NETWORK', 'FETCH_FAILED',
]);

/** 冻结后的错误码表；`DSH_FAILURE_CODE_NAMES` 供单测检查是否覆盖全部内置码。 */
const CODE_RULES = (() => {
  const table = {};
  for (const [cls, codes] of Object.entries(CODES_BY_CLASS)) {
    for (const [code, reason] of Object.entries(codes)) {
      table[code] = Object.freeze({ class: cls, reason, retryable: RETRYABLE_CODES.has(code), source: 'code' });
    }
  }
  for (const [cls, codes] of Object.entries(LEGACY_CODES_BY_CLASS)) {
    for (const [code, reason] of Object.entries(codes)) {
      if (!table[code]) table[code] = Object.freeze({ class: cls, reason, retryable: RETRYABLE_CODES.has(code), source: 'code' });
    }
  }
  return Object.freeze(table);
})();

/** DSH 0.3.0-rc.5 的 `LLM_FAILURE_CODES` 名单（单测用来保证没有漏码）。 */
export const DSH_FAILURE_CODE_NAMES = Object.freeze(
  Object.values(CODES_BY_CLASS).flatMap((codes) => Object.keys(codes)),
);

const COMPLETED_FINISHES = new Set(['stop', 'tool-calls', 'max-tokens']);

function makeAssessment(cls, reason, source, { retryable = false, invalidating = INVALIDATING_CLASSES.has(cls), skipped = cls === FAILURE_CLASSES.SKIPPED } = {}) {
  return Object.freeze({ class: cls, reason, source, retryable: retryable === true, invalidating: invalidating === true, skipped: skipped === true });
}

const NONE = makeAssessment(FAILURE_CLASSES.NONE, 'none', 'completed', { retryable: false, invalidating: false, skipped: false });
const SKIPPED = (reason) => makeAssessment(FAILURE_CLASSES.SKIPPED, reason || 'skipped', 'skipped', { retryable: false, invalidating: false, skipped: true });

function normalizeCode(code) {
  return String(code ?? '').trim().toUpperCase();
}

/** 结构化 HTTP 状态分类（不读 statusText/ErrorMessage）。 */
export function classifyHttpStatus(status) {
  const n = Number(status);
  if (!Number.isInteger(n) || n < 100 || n > 599) return null;
  if (n === 401 || n === 403) return { class: FAILURE_CLASSES.CONFIG, reason: 'auth', retryable: false };
  if (n === 402) return { class: FAILURE_CLASSES.CONFIG, reason: 'quota', retryable: false };
  if (n === 408) return { class: FAILURE_CLASSES.INFRA, reason: 'timeout', retryable: false };
  if (n === 429) return { class: FAILURE_CLASSES.INFRA, reason: 'rate-limit', retryable: true };
  if (n >= 500 && n <= 599) return { class: FAILURE_CLASSES.INFRA, reason: 'server', retryable: true };
  if (n >= 400 && n <= 499) return { class: FAILURE_CLASSES.CONFIG, reason: 'request-invalid', retryable: false };
  return null;
}

function lookupCode(code, status) {
  const normalized = normalizeCode(code);
  if (!normalized) {
    const viaStatus = classifyHttpStatus(status);
    return viaStatus ? { ...viaStatus, source: 'status' } : null;
  }
  // `HTTP_429` 这类未分类状态码：等价于 HTTP status。
  const http = /^HTTP_(\d{3})$/.exec(normalized);
  if (http) {
    const viaStatus = classifyHttpStatus(Number(http[1]));
    if (viaStatus) return { ...viaStatus, source: 'status' };
  }
  const rule = CODE_RULES[normalized];
  // 已知的非 unknown 码优先；PI_AI_ERROR/UNKNOWN 是容器的兜底码，有 HTTP status 时以 status 为准。
  if (rule && rule.class !== FAILURE_CLASSES.UNKNOWN) return rule;
  const viaStatus = classifyHttpStatus(status);
  if (viaStatus) return { ...viaStatus, source: 'status' };
  if (rule) return rule;
  return null;
}

function hasVisibleAnswer(value) {
  if (typeof value?.text === 'string' && value.text.trim().length > 0) return true;
  if (Array.isArray(value?.toolCalls) && value.toolCalls.length > 0) return true;
  return false;
}

/**
 * 对一次调用结果做分类（不看 error message）。
 * @param {object} result `callOnce()` 的返回值或 `summarizeProbe()` 的摘要（字段兼容）。
 * @param {{expectedMaxTokens?: boolean, preflight?: boolean, metric?: string}} [context]
 *   expectedMaxTokens: 该探针是否“按设计就会 max-tokens”（稳定性 truncate 探针）。
 *   preflight: 连通性预检只关心是否拿到了响应；ok 的 max-tokens 不算预算错误。
 * @returns {{class:string, reason:string, source:string, retryable:boolean, invalidating:boolean, skipped:boolean}}
 */
export function classifyOutcome(result = {}, context = {}) {
  const value = result && typeof result === 'object' ? result : {};
  const expectedMaxTokens = context.expectedMaxTokens === true || context.preflight === true || value.metric === 'truncate' || value.preflight === true;
  const finish = typeof value.finish === 'string' ? value.finish : '';
  const code = normalizeCode(value.code);

  // 1) 已按调用方定义"成功"的结果：只有非预期 max-tokens 且无正文才降级为 budget。
  //    （ok 是 engine 依据 finish 得出的；agent 的 ok=false 是判分未满分，不在这一步处理。）
  if (value.ok === true) {
    if (finish === 'max-tokens' && !expectedMaxTokens && !hasVisibleAnswer(value)) {
      return makeAssessment(FAILURE_CLASSES.BUDGET, 'budget-exhausted', 'evidence', { retryable: false });
    }
    // 少数探针会主动把“预期内的拒绝”覆盖成 ok:true（effort-honesty 检查未声明档位被拒、
    // stop 探针在 skipped 覆盖前）。但如果探针拿到的是 transport/serious error，不能因为 ok 被探针覆盖
    // 就当作成功——例如稳定性 effort 探针对 TRANSPORT 会 ok:true、score:0；那仍是 infra，不是模型失败。
    if (finish === 'error') {
      if (code === 'UNSUPPORTED_REASONING_EFFORT' || code === 'UNSUPPORTED_OPTION') return NONE;
      const byCode = lookupCode(code, value.status);
      if (byCode) return makeAssessment(byCode.class, byCode.reason, byCode.source ?? 'code', { retryable: byCode.retryable === true });
      return makeAssessment(FAILURE_CLASSES.UNKNOWN, 'unclassified-error', 'evidence', { retryable: false });
    }
    return NONE;
  }

  // 非预期 max-tokens 且无正文：无论调用方把 ok 写成 true 还是 false，都先按预算问题处理。
  if (finish === 'max-tokens' && !expectedMaxTokens && !hasVisibleAnswer(value)) {
    return makeAssessment(FAILURE_CLASSES.BUDGET, 'budget-exhausted', 'evidence', { retryable: false });
  }

  // 2) 终止原因是"完成了的响应"但 ok=false（例如 agent 最终回答未满分）：调用层没有失败，
  //    交给 classifyProbe 按判分归为 model；不要落到 unknown。
  if (COMPLETED_FINISHES.has(finish) && !code && !value.status && value.timedOut !== true) {
    return NONE;
  }

  // 3) 超时/中止优先于错误码：它们只说明测量未完成。
  if (value.timedOut === true || finish === 'timeout') {
    return makeAssessment(FAILURE_CLASSES.INFRA, 'timeout', 'timing', { retryable: false });
  }
  if (finish === 'aborted' || code === 'ABORTED' || code === 'ABORT_ERR' || code === 'ABORTERROR') {
    return makeAssessment(FAILURE_CLASSES.INFRA, 'aborted', 'code', { retryable: false });
  }

  // 4) 结构化 code / HTTP status 表。未知码 + 429 等 status 以 status 为准。
  const byCode = lookupCode(code, value.status);
  if (byCode) {
    return makeAssessment(byCode.class, byCode.reason, byCode.source ?? 'code', { retryable: byCode.retryable === true });
  }

  // 5) 流没有正常收尾（finish=unclosed）属于上游协议/传输层失败。
  if (finish === 'unclosed') {
    return makeAssessment(FAILURE_CLASSES.INFRA, 'unclosed', 'evidence', { retryable: true });
  }

  // 6) 兜底：不把未知失败算到模型头上，也不假装它正常。
  return makeAssessment(FAILURE_CLASSES.UNKNOWN, 'unclassified-error', 'evidence', { retryable: false });
}

/** 把分类结果写回探针（保留旧 `infra` 布尔字段兼容旧读取方）。 */
export function applyAssessment(probe, assessment) {
  if (!probe || typeof probe !== 'object' || !assessment) return probe;
  probe.failureClass = assessment.class;
  probe.failureReason = assessment.reason;
  probe.failureSource = assessment.source;
  probe.invalidating = assessment.invalidating === true;
  probe.retryable = assessment.retryable === true;
  probe.infra = assessment.class === FAILURE_CLASSES.INFRA;
  return probe;
}

/** 从已写入字段的探针还原分类（读取旧/中间对象时用）。 */
export function assessmentOf(probe) {
  if (!probe || typeof probe !== 'object') return NONE;
  if (typeof probe.failureClass === 'string' && CLASS_VALID.has(probe.failureClass)) {
    const cls = probe.failureClass;
    return makeAssessment(cls, probe.failureReason || cls, probe.failureSource || 'stored', {
      retryable: probe.retryable === true,
      invalidating: typeof probe.invalidating === 'boolean' ? probe.invalidating : INVALIDATING_CLASSES.has(cls),
      skipped: cls === FAILURE_CLASSES.SKIPPED,
    });
  }
  return null;
}
const CLASS_VALID = new Set(Object.values(FAILURE_CLASSES));

/**
 * 对一个探针（通常是 summarizeProbe 的结果，可能带判分 score）做最终分类。
 * 规则：
 *   - skipped：只有四类"由失败造成"的 skip reason 继承其 failureClass；计划内跳过（no-vision 等）为 skipped，不计入 checked。
 *   - ok=false 或 score<1 且调用层正常完成：model（能力/判分失败，不计入 invalidating）。
 *   - 其余沿用 classifyOutcome 的 infra/config/budget/unknown/model。
 * @param {object} probe
 * @param {{expectedMaxTokens?: boolean, preflight?: boolean}} [context]
 */
export function classifyProbe(probe = {}, context = {}) {
  const value = probe && typeof probe === 'object' ? probe : {};
  if (value.skipped) {
    const reason = String(value.skipped);
    const cls = CLASS_BY_SKIP_REASON.get(reason);
    if (cls) return makeAssessment(cls, reason, 'skip-reason', { retryable: false });
    return SKIPPED(reason);
  }
  // 没有任何结果字段（计划内跳过/未请求）：按 skipped 处理，避免算进分母。
  if (value.ok === undefined && !value.finish && !value.code && !value.timedOut) {
    return SKIPPED('no-outcome');
  }
  const outcome = classifyOutcome(value, context);
  if (outcome.class === FAILURE_CLASSES.NONE) {
    if (value.ok === false) return makeAssessment(FAILURE_CLASSES.MODEL, 'model-output', 'verdict', { retryable: false });
    if (Number.isFinite(value.score) && value.score < 1) return makeAssessment(FAILURE_CLASSES.MODEL, 'model-output', 'verdict', { retryable: false });
  }
  return outcome;
}

/** 多个子调用（burst/load 聚合）→ 取最严重的一类；优先保留 invalidating 的子失败，其次 model。 */
export function classifyMany(children) {
  const list = Array.isArray(children) ? children : [];
  let chosen = null;
  for (const child of list) {
    const a = assessmentOf(child) ?? classifyProbe(child);
    if (a.class === FAILURE_CLASSES.NONE || a.class === FAILURE_CLASSES.SKIPPED) continue;
    if (!chosen) { chosen = a; continue; }
    if (a.invalidating && !chosen.invalidating) chosen = a;
    else if (a.invalidating === chosen.invalidating && a.class === FAILURE_CLASSES.INFRA && chosen.class !== FAILURE_CLASSES.INFRA) chosen = a;
  }
  if (!chosen) return makeAssessment(FAILURE_CLASSES.NONE, 'none', 'aggregate', { invalidating: false });
  return makeAssessment(chosen.class, chosen.reason, 'aggregate', { retryable: chosen.retryable, invalidating: chosen.invalidating });
}

/** 兼容旧调用：只有 class==='infra' 的才是基础设施错误（config/budget/unknown 用 isInvalidatingFailure）。 */
export function isInfraFailure(result) {
  if (typeof result?.failureClass === 'string') return result.failureClass === FAILURE_CLASSES.INFRA;
  return classifyOutcome(result).class === FAILURE_CLASSES.INFRA;
}

/** 任意导致成绩不可信、且不是模型能力问题的失败。 */
export function isInvalidatingFailure(result) {
  if (typeof result?.invalidating === 'boolean') return result.invalidating;
  if (typeof result?.failureClass === 'string') return INVALIDATING_CLASSES.has(result.failureClass);
  return classifyOutcome(result).invalidating;
}

/** 兼容旧调用：是否值得自动重试。只依据结构化 code/status/timing。 */
export function isTransientFailure(result) {
  if (result?.ok === true) return false;
  if (typeof result?.retryable === 'boolean' && typeof result?.failureClass === 'string') return result.retryable;
  return classifyOutcome(result).retryable;
}

/** 该 failureClass 对应的豁免 skip reason。 */
export function skipReasonForClass(cls) {
  return FAILURE_SKIP_REASONS[cls] ?? null;
}

/** 逐探针汇总：checked 不含 skipped；invalidating 只统计四类非模型失败。 */
export function summarizeFailures(probes = []) {
  const byClass = Object.fromEntries(Object.values(FAILURE_CLASSES).map((cls) => [cls, 0]));
  let checked = 0;
  let invalidating = 0;
  for (const probe of Array.isArray(probes) ? probes : []) {
    if (!probe) continue;
    const a = assessmentOf(probe) ?? classifyProbe(probe);
    byClass[a.class] = (byClass[a.class] ?? 0) + 1;
    if (a.class === FAILURE_CLASSES.SKIPPED) continue;
    checked += 1;
    if (a.invalidating) invalidating += 1;
  }
  return { checked, invalidating, byClass, rate: checked ? round(invalidating / checked, 4) : 0 };
}

/** 给 suite 用的错误描述：不依赖 error.message。 */
export function failureNote(probe) {
  const a = assessmentOf(probe) ?? classifyProbe(probe);
  if (a.class === FAILURE_CLASSES.INFRA) return `基础设施错误（${a.reason}${probe?.code ? `/${probe.code}` : ''}）`;
  if (a.class === FAILURE_CLASSES.CONFIG) return `配置/账户错误（${a.reason}${probe?.code ? `/${probe.code}` : ''}）`;
  if (a.class === FAILURE_CLASSES.BUDGET) return '输出预算耗尽（max-tokens 且无正文）';
  if (a.class === FAILURE_CLASSES.MODEL) return `模型输出失败（${a.reason}${probe?.code ? `/${probe.code}` : ''}）`;
  if (a.class === FAILURE_CLASSES.UNKNOWN) return `未分类运行错误（${probe?.code ?? a.reason}）`;
  return '';
}
