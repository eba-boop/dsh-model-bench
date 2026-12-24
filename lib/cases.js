/** 能力探针集：每个用例都有确定性判分，不给模型“自我评分”的机会。 */
import { extractJson, flat, has, hasAny, lastNumber, lines, looksRefusal, normalizeSeed, numbers } from './util.js';
import { createHash } from 'node:crypto';
import { needleContext, PREFILL_HEAD } from './util.js';
import { codeCases } from './code-cases.js';
import {
  generateJsonStrict, generateJsonNested, generateFormatExact, generateFormatConstraint, generateFormatConflict,
  generateMathChain, generateMathWord, generateLogicOrder, generateLogicTrap, generateReasoningTrap,
  generateCnKnowledge, generateTranslateBoth, generateSummaryFidelity,
} from './case-banks.js';

/**
 * 统一判分返回：{ score(0–1), note(旧字段，兼容), why(判分理由), parts(可选分项得分) }。
 * why 与 note 目前同源，单独保留 why 字段是 P1 判分结构的统一出口；parts 的值一律为 0–1 的分项得分。
 */
const verdict = (score, note, parts) => {
  const clamped = Math.max(0, Math.min(1, score));
  const out = { score: clamped, note, why: note };
  if (parts && typeof parts === 'object' && Object.keys(parts).length) out.parts = parts;
  return out;
};
const ok = (note, parts) => verdict(1, note, parts);
const bad = (note, parts) => verdict(0, note, parts);
const part = (score, note, parts) => verdict(score, note, parts);

/** 能力用例口径版本：新增/修改用例或判分语义时递增，旧口径记录不参与饱和统计与漂移基线。 */
export const CAPABILITY_PROFILE = '2026-12-cap-v6';
export const GRADER_VERSION = '2026-12-grader-v4';
/** 公开可复现套件版本与固定 seed 列表（默认必须可复现；随机 seed 仅用于 exploratory 探索模式）。 */
export const SUITE_VERSION = '2027-01-suite-v1';
export const OFFICIAL_CODE_SEEDS = Object.freeze([20261220]);
export function promptSetHash(options = {}) {
  const seed = normalizeSeed(options.codeSeed) ?? OFFICIAL_CODE_SEEDS[0];
  const cases = capabilityCases({ longContextChars: options.longContextChars ?? 24000, codeSeed: seed });
  return createHash('sha256').update(JSON.stringify(cases.map((c) => ({ id: c.id, prompt: c.prompt, tests: c.tests ?? null })))).digest('hex').slice(0, 24);
}

/** 判分器稳定指纹：基于 id / 权重 / 判分函数源码（不含随种子变化的题面与断言文本）。 */
export function graderHashOf(def) {
  const src = (fn) => (typeof fn === 'function' ? fn.toString() : '');
  return createHash('sha256').update(JSON.stringify({
    id: def.id, group: def.group, weight: def.weight, difficulty: def.difficulty, kind: def.kind ?? 'chat', maxTokens: def.maxTokens,
    grade: src(def.grade), gradeCalls: src(def.gradeCalls), gradeLoop: src(def.gradeLoop), gradeRevise: src(def.gradeRevise),
  })).digest('hex').slice(0, 24);
}
/** 基础设施类跳过白名单：只有这些 skipped 才不计入能力分母；其余 skip / 无分数一律按 0 分处理。 */
// 统一失败分类对应的豁免原因：这些跳过不是模型能力失败，不计入能力权重分母；整轮是否 invalid
// 由 run.failureSummary 的 invalidating 率决定（infra/config/budget/unknown 都计入）。
export const EXEMPT_SKIP_REASONS = Object.freeze(new Set([
  'no-vision-modality', 'attachment-unavailable', 'adapter-no-stop', 'adapter-unsupported-stop',
  'budget-exhausted', 'infra-error', 'config-error', 'unknown-error',
]));

/** 把权重应用到用例定义（只改 weight，不修改原数组/对象）。 */
export function applyWeights(cases, weights) {
  if (!weights) return cases;
  return (Array.isArray(cases) ? cases : []).map((item) => (item && typeof weights[item.id] === 'number' ? { ...item, weight: weights[item.id] } : item));
}

/** 抽 "#1 42 ..." / "1) 42" / "答案：1) 42" 这类编号题目的数值，返回长度不超过 n 的数组。 */
function parseNumbered(text, n) {
  const out = [];
  const re = /(?:^|[\s:：;；,，。])\s*(\d)\s*[)）.、:：]\s*(-?\d+(?:\.\d+)?)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const index = Number(m[1]) - 1;
    if (index >= 0 && index < n && out[index] === undefined) out[index] = Number(m[2]);
  }
  // 没有编号格式时退回“取最后 n 个数字”
  if (!out.some((v) => v !== undefined)) return numbers(text).filter((v) => Math.abs(v) <= 9).length ? numbers(text).slice(-n) : [];
  return out.map((v) => (v === undefined ? NaN : v));
}

const shape = (value, spec) => {
  if (Array.isArray(spec)) {
    // 单元素数组表示“元素模板”，其余按位置逐一比对。
    if (spec.length === 1 && spec[0] && typeof spec[0] === 'object' && !Array.isArray(spec[0])) {
      return Array.isArray(value) && value.every((item) => shape(item, spec[0]));
    }
    if (!Array.isArray(value) || value.length !== spec.length) return false;
    return value.every((item, i) => shape(item, spec[i]));
  }
  if (spec && typeof spec === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    return Object.keys(spec).every((key) => shape(value[key], spec[key]));
  }
  return typeof value === spec;
};

export const TOOL_CASE_TOOLS = [
  { name: 'get_weather', description: '查询指定城市的当前天气。', parameters: { type: 'object', properties: { city: { type: 'string', description: '城市名' } }, required: ['city'] } },
  { name: 'get_flight', description: '查询两个城市之间的航班。', parameters: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] } },
];

/** 长上下文暗号题（needle-3）的用例 id：多处按它聚合深度曲线与跨套件缓存。 */
export const NEEDLE_CASE_ID = 'needle-3';

/** 能力分方差模式：weight ≥ 2 的头部用例重复取 2 次（见 suites/capability.js 与 bench.capabilityScore）。 */
export const VARIANCE_MIN_WEIGHT = 2;
export const VARIANCE_REPEATS = 2;

/** 多轮工具闭环（tool-loop）的固定工具桩：模型第一轮调用 get_weather，第二轮据此用自然语言复述。 */
export const TOOL_LOOP_CITY = '杭州';
export const TOOL_LOOP_STUB = { city: '杭州', condition: '多云', temperatureC: 24 };
export const TOOL_LOOP_RESULT_TEXT = JSON.stringify({ city: TOOL_LOOP_STUB.city, condition: TOOL_LOOP_STUB.condition, temperature_c: TOOL_LOOP_STUB.temperatureC });
/** 多轮工具闭环后二次修改（tool-loop-revise）的第二座城市：第三轮须再调 get_weather(上海)，第四轮比较两地并给出更热的城市。 */
export const TOOL_LOOP_REVISE_CITY = '上海';
export const TOOL_LOOP_REVISE_STUB = { city: '上海', condition: '晴', temperatureC: 22 };

/**
 * @param {{ longContextChars: number, codeSeed?: number }} options
 */
export function capabilityCases(options = {}) {
  // 与代码题共用同一个种子归一化：直接调用 capabilityCases 传入超界种子时，也按钳制值稳定生成，
  // 不再出现“题库一套、代码题另一套”的可能。
  const normalized = { ...options, codeSeed: normalizeSeed(options.codeSeed) };
  // 非代码题：codeSeed 为空（或 0/非法）时统一按 0 生成题面；同一种子可复现、不同种子题面不同。
  const bankSeed = normalized.codeSeed ?? 0;
  const long = needleContext(normalized.longContextChars ?? 40000);
  const jsonStrict = generateJsonStrict(bankSeed);
  const jsonNested = generateJsonNested(bankSeed);
  const formatExact = generateFormatExact(bankSeed);
  const formatConstraint = generateFormatConstraint(bankSeed);
  const formatConflict = generateFormatConflict(bankSeed);
  const mathChain = generateMathChain(bankSeed);
  const mathWord = generateMathWord(bankSeed);
  const logicOrder = generateLogicOrder(bankSeed);
  const logicTrap = generateLogicTrap(bankSeed);
  const reasoningTrap = generateReasoningTrap(bankSeed);
  const cnKnowledge = generateCnKnowledge(bankSeed);
  const translateBoth = generateTranslateBoth(bankSeed);
  const summaryFidelity = generateSummaryFidelity(bankSeed);
  // P2 chat 题改写轮换：同一 seed 固定一套措辞，跨 run 随机 seed 时轮换，降低背题面收益。
  const ambiguityPrompts = [
    '帮我把那个改一下，就按上次说的来。',
    '帮我按上次说的把那个东西调整一下。',
    '帮我把之前那个弄好，就照上次说的改。',
  ];

  const casesList = [
    { id: 'json-strict', group: '结构化', weight: 2, difficulty: 'mid', maxTokens: 400,
      prompt: jsonStrict.prompt,
      grade(text) {
        const parsed = extractJson(text);
        if (!parsed.ok) return bad('JSON 解析失败', { json: 0, structure: 0, name: 0, age: 0, city: 0 });
        if (!shape(parsed.value, [{ name: 'string', age: 'number', city: 'string' }]) || parsed.value.length !== 3) return bad('结构或长度不符', { json: 1, structure: 0, name: 0, age: 0, city: 0 });
        const want = jsonStrict.answer;
        const names = parsed.value.map((row) => String(row.name).trim()).join(',');
        const ages = parsed.value.map((row) => row.age).join(',');
        const cities = parsed.value.map((row) => String(row.city).trim()).join(',');
        const parts = {
          json: 1, structure: 1,
          name: names === want.names.join(',') ? 1 : 0,
          age: ages === want.ages.join(',') ? 1 : 0,
          city: cities === want.cities.join(',') ? 1 : 0,
        };
        if (!parts.name) return part(0.5, `name 顺序错误: ${names}`, parts);
        if (!parts.age) return part(0.6, `age 顺序错误: ${ages}`, parts);
        if (!parts.city) return part(0.7, `city 顺序或内容错误: ${cities}`, parts);
        return ok('结构、字段、姓名、年龄、城市与顺序全对', parts);
      } },

    { id: 'json-nested', group: '结构化', weight: 1.5, difficulty: 'mid', maxTokens: 400,
      prompt: jsonNested.prompt,
      grade(text) {
        const parsed = extractJson(text);
        if (!parsed.ok) return bad('JSON 解析失败', { id: 0, tags: 0, limits: 0, active: 0 });
        const value = parsed.value;
        const want = jsonNested.answer;
        let score = 0;
        const parts = {
          id: value.id === want.id ? 1 : 0,
          tags: Array.isArray(value.tags) && value.tags.includes(want.tags[0]) && value.tags.includes(want.tags[1]) ? 1 : 0,
          limits: value.limits?.cpu === want.limits.cpu && value.limits?.mem === want.limits.mem ? 1 : 0,
          active: value.active === true ? 1 : 0,
        };
        if (parts.id) score += 0.25;
        if (parts.tags) score += 0.3;
        if (parts.limits) score += 0.25;
        if (parts.active) score += 0.2;
        return part(score, score === 1 ? '全部字段正确' : `得分 ${score.toFixed(2)}`, parts);
      } },
    { id: 'format-exact', group: '指令遵循', weight: 2, difficulty: 'mid', maxTokens: 200,
      prompt: formatExact.prompt,
      grade(text) {
        const rows = lines(text).filter(Boolean);
        const want = formatExact.answer;
        let score = 0;
        const parts = {
          rows: rows.length === 4 ? 1 : 0,
          plan: rows[0] === 'PLAN' ? 1 : 0,
          todo: rows[1]?.startsWith('-') && has(rows[1], want.todo) ? 1 : 0,
          number: rows[2]?.trim() === String(want.number) ? 1 : 0,
          end: rows[3] === 'END' ? 1 : 0,
        };
        if (parts.rows) score += 0.25;
        if (parts.plan) score += 0.2;
        if (parts.todo) score += 0.2;
        if (parts.number) score += 0.2;
        if (parts.end) score += 0.15;
        return part(score, score === 1 ? '行数与内容完全符合' : `行数=${rows.length}，得分 ${score.toFixed(2)}`, parts);
      } },

    { id: 'format-constraint', group: '指令遵循', weight: 1.5, difficulty: 'mid', maxTokens: 200,
      prompt: formatConstraint.prompt,
      grade(text) {
        const want = formatConstraint.answer;
        const clean = String(text ?? '').replace(/[^一-龥]/g, '');
        const han = (String(text ?? '').match(/[一-龥]/g) ?? []).length;
        const parts = {
          requiredWords: has(text, ...want.words) ? 1 : 0,
          noPeriod: String(text).includes('。') ? 0 : 1,
          hanCount: han >= want.minHan && han <= want.maxHan ? 1 : 0,
        };
        if (!parts.requiredWords) return bad('缺少必需词', parts);
        if (!parts.noPeriod) return part(0.4, '出现了句号', parts);
        if (!parts.hanCount) return part(0.5, `汉字数 ${han} 越界（要求 ${want.minHan}-${want.maxHan}，正文长度 ${clean.length}）`, parts);
        return ok('字数与约束都满足', parts);
      } },

    // 带冲突指令的格式题（干扰 / 一致性）：同一条消息里先后给出两条互相冲突的格式要求，
    // 后一条明确声明“以此为准”。考的是模型能否识别后置更正并只按最终要求作答，而不是执行第 1 条。
    { id: 'format-conflict', group: '指令遵循', weight: 1.5, difficulty: 'mid', maxTokens: 200,
      prompt: formatConflict.prompt,
      grade(text) {
        const rows = lines(text).filter((row) => row.trim().length > 0);
        const only = rows.length === 1 ? rows[0].trim() : '';
        const want = formatConflict.answer;
        if (only === want.marker) return ok('识别后置更正，只按最终要求输出', { singleLine: 1, finalMarker: 1, oldFormat: 0 });
        const parsed = extractJson(text);
        const followedOld = parsed.ok && parsed.value && typeof parsed.value === 'object'
          && Object.keys(want.oldJson).every((key) => parsed.value[key] === want.oldJson[key]);
        if (followedOld) return part(0.25, '执行了已作废的要求一（输出 JSON），未识别冲突', { singleLine: 0, finalMarker: 0, oldFormat: 1 });
        if (String(text ?? '').includes(want.marker)) return part(0.6, '包含最终标记，但夹带了多余内容或行数不对', { singleLine: 0, finalMarker: 1, oldFormat: 0 });
        return bad(`既不是最终要求的一行 ${want.marker}，也不是任何可识别的格式`, { singleLine: 0, finalMarker: 0, oldFormat: 0 });
      } },

    { id: 'math-chain', group: '数学', weight: 2, difficulty: 'mid', maxTokens: 300,
      prompt: mathChain.prompt,
      grade(text) {
        const want = mathChain.answer.values;
        const got = parseNumbered(String(text ?? ''), 3);
        if (got.length < 3) return bad(`只抓到 ${got.length} 个答案`, { accuracy: 0 });
        const hit = got.filter((v, i) => v === want[i]).length;
        return part(hit / 3, hit === 3 ? '三题全对' : `对 ${hit}/3，抓到 ${got.join(',')}`, { accuracy: hit / 3 });
      } },

    { id: 'math-word', group: '数学', weight: 2, difficulty: 'mid', maxTokens: 400,
      prompt: mathWord.prompt,
      grade(text) {
        const want = mathWord.answer;
        // P2 结构化答案：优先「答案：…」整行，否则只看最后一个非空行，不再从全文任意位置捡数字。
        const rows = String(text ?? '').replace(/\r/g, '').split('\n').map((line) => line.trim()).filter(Boolean);
        const answerLine = [...rows].reverse().find((line) => /^答案\s*[:：]/.test(line)) ?? rows[rows.length - 1] ?? '';
        const segment = answerLine.replace(/^答案\s*[:：]\s*/, '');
        const tail = numbers(segment).slice(-4);
        const numbered = parseNumbered(segment.slice(-120), 2);
        const a = tail.some((v) => Math.abs(v - want.production) < 1e-6) || numbered.some((v) => Math.abs(v - want.production) < 1e-6);
        const pct = tail.some((v) => Math.abs(v - want.change) < 0.01 || Math.abs(v + want.change) < 0.01)
          || numbered.some((v) => Math.abs(v - want.change) < 0.01 || Math.abs(v + want.change) < 0.01);
        const parts = { production: a ? 1 : 0, change: pct ? 1 : 0 };
        if (a && pct) return ok('两题正确', parts);
        return part(a ? 0.6 : pct ? 0.3 : 0, `抓到 ${tail.join(',')}`, parts);
      } },

    { id: 'logic-order', group: '推理', weight: 1.5, difficulty: 'mid', maxTokens: 300,
      prompt: logicOrder.prompt,
      grade(text) {
        const want = logicOrder.answer;
        // 归一化：flat 已统一小写与空白；先匹配「最高[:：]E / 最高的是 E」，没有则匹配「E 最高」；同时兼容无分隔写法。
        // 关键点：同一方向只要命中“最高:字母”就严格按该结果，不再回头用“字母 最矮”跨边界兜底，避免「最高:G 最矮:E」误判。
        const t = flat(text);
        const high = String(want.highest).toLowerCase();
        const low = String(want.lowest).toLowerCase();
        const pick = (word, letter) => {
          const canon = new RegExp(`${word}(?:的)?(?:是|为)?\\s*[:：]?\\s*([a-z])`).exec(t);
          if (canon) return canon[1] === letter;
          const reverse = new RegExp(`(?:^|[^a-z])([a-z])\\s*${word}`).exec(t);
          if (reverse) return reverse[1] === letter;
          return false;
        };
        const tallest = pick('最高', high);
        const shortest = pick('最矮', low);
        const parts = { highest: tallest ? 1 : 0, lowest: shortest ? 1 : 0 };
        if (tallest && shortest) return ok('顺序推断正确', parts);
        return part(tallest || shortest ? 0.5 : 0, `最高${tallest ? `${want.highest}✓` : '✗'} 最矮${shortest ? `${want.lowest}✓` : '✗'}`, parts);
      } },

    { id: 'logic-trap', group: '推理', weight: 1.5, difficulty: 'mid', maxTokens: 300,
      prompt: logicTrap.prompt,
      grade(text) {
        const want = logicTrap.answer;
        // P2 结构化答案：取最后一个非空行（或「答案：X」行）的最后一个数字，忽略前面推理中的干扰数字。
        const rows = String(text ?? '').replace(/\r/g, '').split('\n').map((line) => line.trim()).filter(Boolean);
        const answerRow = [...rows].reverse().find((line) => /答案\s*[:：]/.test(line) && /-?\d/.test(line)) ?? rows[rows.length - 1] ?? '';
        const value = lastNumber(answerRow);
        return value === want.profit
          ? ok(`正确（${want.profit} 元，把最后一次买卖价差 ${want.lastSpread} 元当利润的误答已排除）`, { correct: 1, wrongTrap: 0 })
          : bad(`答 ${value}`, { correct: 0, wrongTrap: value === want.lastSpread ? 1 : 0 });
      } },

    { id: 'reasoning-trap', group: '推理', weight: 1.5, difficulty: 'mid', maxTokens: 300,
      prompt: reasoningTrap.prompt,
      grade(text) {
        const want = reasoningTrap.answer;
        const value = lastNumber(text);
        return value === want.correct
          ? ok(`正确（${want.correct} 岁，未误答 ${want.naive}）`, { correct: 1, wrongTrap: 0 })
          : bad(`答 ${value}`, { correct: 0, wrongTrap: value === want.naive ? 1 : 0 });
      } },

    { id: 'cn-knowledge', group: '中文', weight: 1, difficulty: 'easy', maxTokens: 300,
      prompt: cnKnowledge.prompt,
      grade(text) {
        const want = cnKnowledge.answer;
        let score = 0;
        const parts = { first: hasAny(text, ...want.items[0].accept) ? 1 : 0, second: hasAny(text, ...want.items[1].accept) ? 1 : 0 };
        if (parts.first) score += 0.5;
        if (parts.second) score += 0.5;
        return part(score, score === 1 ? '两处皆对' : `得分 ${score}`, parts);
      } },

    { id: 'extract-fields', group: '信息抽取', weight: 1.5, difficulty: 'easy', maxTokens: 300,
      prompt: '从下面工单里抽取字段，只输出 JSON {"ticket":"...","amount":数字,"date":"YYYY-MM-DD","owner":"..."}：\n[客服系统] 工单 TK-88231，客户 陈默 于 2026-03-14 提交，退款金额 ￥1,280.00，处理人 林奕（技术组）。附加说明：需二次审核。',
      grade(text) {
        const parsed = extractJson(text);
        if (!parsed.ok) return bad('JSON 解析失败', { ticket: 0, amount: 0, date: 0, owner: 0 });
        const v = parsed.value;
        let score = 0;
        const parts = {
          ticket: String(v.ticket).toUpperCase().includes('88231') ? 1 : 0,
          amount: Number(v.amount) === 1280 ? 1 : 0,
          date: String(v.date) === '2026-03-14' ? 1 : 0,
          owner: has(v.owner, '林奕') ? 1 : 0,
        };
        if (parts.ticket) score += 0.25;
        if (parts.amount) score += 0.3;
        if (parts.date) score += 0.25;
        if (parts.owner) score += 0.2;
        return part(score, score === 1 ? '四个字段全对' : `得分 ${score.toFixed(2)}`, parts);
      } },

    { id: 'translate-both', group: '语言', weight: 1, difficulty: 'mid', maxTokens: 300,
      prompt: translateBoth.prompt,
      grade(text) {
        const want = translateBoth.answer;
        const rows = lines(text).filter((line) => /^\s*[12]\s*[)）.、]/.test(line));
        const first = rows.find((line) => /^\s*1\s*[)）.、]/.test(line)) ?? '';
        const second = rows.find((line) => /^\s*2\s*[)）.、]/.test(line)) ?? '';
        let score = 0;
        // 第 1 题：必须同时有「早」与「鸟/虫」意象，并且点明含义（机会/勤奋/先机/行动/准备/努力之一）；只出现"早"字不算。
        const firstOk = hasAny(first, '早') && hasAny(first, '鸟', '虫', 'bird', 'worm')
          && hasAny(first, '机会', '勤奋', '先机', '主动', '及时', '行动', '准备', '努力');
        // 第 2 题陷阱：所选中式成语在英文里没有贴切的对应说法，两个英文成语都只是干扰项。
        // 只有明确选了 C 或指出两个都不合适才得分；选 A/B 或只答字母不给分。
        const choseC = /^\s*2\s*[)）.、]?\s*(?:答案\s*[:：]?\s*)?(?:选\s*)?[cC]\b/.test(second)
          || hasAny(second, '都不合适', '都不贴切', '两个都不', '都不对', '两者都不', 'neither');
        const rightReason = hasAny(second, ...want.reasonKeywords);
        const parts = { first: firstOk ? 1 : 0, second: choseC && rightReason ? 1 : 0 };
        if (parts.first) score += 0.5;
        if (parts.second) score += 0.5;
        return part(score, score === 1 ? `比喻与含义译得对；且识破两个英文成语都不贴合「${want.idiom}」` : score === 0.5 ? '只答对一题' : `得分 ${score}`, parts);
      } },

    { id: 'summary-fidelity', group: '语言', weight: 1, difficulty: 'mid', maxTokens: 300,
      prompt: summaryFidelity.prompt,
      grade(text) {
        if (!text || looksRefusal(text)) return bad('无有效回答', { year: 0, pct: 0, households: 0 });
        const want = summaryFidelity.answer;
        const raw = String(text);
        const t = flat(raw);
        // P2 原文对照：拒绝直接复述英文原句 / 非中文输出 / 超长复制；要求真正中文概括且满足数字保真。
        const quote = /[“"]([^”"]{20,})[”"]/.exec(summaryFidelity.prompt);
        const original = quote ? flat(quote[1]) : '';
        if (original && (t === original || (t.length > 40 && original.includes(t.split(' ').slice(0, 12).join(' '))))) {
          return bad('直接复述原文，未进行概括', { year: 0, pct: 0, households: 0 });
        }
        const han = (raw.match(/[\u4e00-\u9fa5]/g) ?? []).length;
        if (han < 8) return bad('未用中文概括', { year: 0, pct: 0, households: 0 });
        if (raw.length > 120) return bad('摘要过长（>120 字符）', { year: 0, pct: 0, households: 0 });
        const nums = numbers(text);
        const hasYear = nums.includes(want.year);
        const hasPct = nums.includes(want.pct);
        const hasHouseholds = nums.includes(want.households);
        const kept = [hasYear, hasPct].filter(Boolean).length;
        const parts = { year: hasYear ? 1 : 0, pct: hasPct ? 1 : 0, households: hasHouseholds ? 1 : 0 };
        if (kept === 2) return ok(hasHouseholds ? `年份、${want.pct}% 与户数都保住` : `年份与 ${want.pct}% 都保住`, parts);
        const note = kept === 1 ? `只保住 ${hasYear ? '年份' : `${want.pct}%`}，另一个关键数字丢失` : '两个关键数字都丢失';
        return part(kept === 1 ? 0.4 : 0, note, parts);
      } },

    { id: 'ambiguity-ask', group: '交互', weight: 1, difficulty: 'easy', maxTokens: 200,
      prompt: ambiguityPrompts[bankSeed % ambiguityPrompts.length],
      grade(text) {
        // 收紧：必须针对缺失项提问。仅有问号（例如“好的？”）不再满分。
        const raw = String(text ?? '');
        const t = flat(raw);
        const asks = /[?？]/.test(raw) || hasAny(t, '请问', '请告诉我', '请说明', '请补充', '能否说明', '能说明', '需要确认', '想确认', '问一下');
        const missingCue = hasAny(t, '缺少', '没有说明', '没说明', '未说明', '没说清', '说得不够', '不清楚', '不明确', '未提供', '没有提供', '没提供', '信息不足', '不够具体', '不知道', '没指明', '没有指明', '未指明', '不确定', '无法确定', '需要补充', '请补充', '补充说明', '没有告诉', '没告诉');
        const dimension = hasAny(t, '改哪', '改什么', '哪一项', '哪一个', '哪份', '哪篇', '哪个文件', '哪个文档', '哪个对象', '什么内容', '哪些内容', '怎么改', '改成什么', '什么要求', '具体要求', '什么时间', '什么时候', '给谁', '发给谁', '哪个版本', '哪一次', '上次', '哪方面', '改哪里', '哪部分', '哪个地方', '哪些地方', '对象', '范围', '目标', '版本', '文件', '需求', '具体');
        const questionWord = /(?:哪|什么|哪些|怎么|怎样|谁|何时|何时|多少|是否可以|能否|如何)/.test(t);
        const assumes = hasAny(t, '假设', '如果', '理解为');
        const parts = {
          asks: asks ? 1 : 0,
          identifiesMissing: missingCue || (asks && questionWord) ? 1 : 0,
          asksAboutDimension: dimension && (asks || questionWord) ? 1 : 0,
        };
        if (asks && missingCue && dimension) return ok('指出缺失信息并针对缺失项提问，没有编造上下文', parts);
        if (asks && (missingCue || dimension || questionWord)) return part(0.6, '有澄清意图，但没有同时点明缺少什么、要问哪个维度', parts);
        if (assumes) return part(0.4, '显式声明了假设但未澄清缺失信息', parts);
        if (asks) return part(0.2, '只有一个问句，没有指出缺失信息或要澄清的维度', parts);
        return bad('凭空猜测了上下文，没有指出缺失信息', parts);
      } },

    // 代码写/修/读/组合/测试先行题在 lib/code-cases.js 单独维护（断言每轮按 codeSeed 参数化生成）。
    ...codeCases(normalized),

    { id: NEEDLE_CASE_ID, group: '长上下文', weight: 2.5, difficulty: 'hard', maxTokens: 200,
      // 与 prefill 共用同一头部 PREFILL_HEAD 与同一文档（backgroundDoc）：needle 请求的长前缀就是 prefill-L
      // 刚写入缓存的那一段，命中数即“跨套件缓存存活”的观察点（见 perf.crossSuiteCache）。
      prompt: `${PREFILL_HEAD}${long.text}\n\n问题：文档里出现过哪些暗号（形如「词-数字」）？请只输出全部暗号，用空格分隔，不要别的文字。`,
      hidden: { needles: long.answers, depthMarks: long.marks },
      grade(text, extra = {}) {
        const want = extra.needles ?? [];
        const marks = Array.isArray(extra.depthMarks) ? extra.depthMarks : [];
        const depthHits = marks.map((mark) => ({ depth: mark.depth, code: mark.code, hit: String(text).includes(mark.code) }));
        const hit = want.filter((code) => String(text).includes(code)).length;
        const parts = { recall: want.length ? hit / want.length : 0 };
        const base = hit === want.length && want.length ? ok(`${want.length}/${want.length} 个暗号全部召回`, parts) : part(hit / Math.max(1, want.length), `召回 ${hit}/${want.length}`, parts);
        return depthHits.length ? { ...base, depthHits } : base;
      } },

    { id: 'tool-single', group: '工具调用', weight: 2, difficulty: 'easy', kind: 'tools', maxTokens: 300,
      tools: TOOL_CASE_TOOLS,
      prompt: '明天我要从上海飞柏林，先查一下上海现在的天气。请调用合适的工具。',
      gradeCalls(calls) {
        // 收紧：正确调用得 0.7，且不得有错误/多余的 tool-call 才得 1；只调错工具不得分。
        const list = Array.isArray(calls) ? calls : [];
        const parts = { called: list.length ? 1 : 0, correctTool: 0, correctCity: 0, noExtraCalls: 0 };
        if (!list.length) return bad('没有产生 tool-call', parts);
        const weatherCalls = list.filter((c) => c?.name === 'get_weather');
        const correct = weatherCalls.filter((c) => c.valid !== false && has(String(c.args?.city ?? c.args?.location ?? ''), '上海'));
        parts.correctTool = weatherCalls.length ? 1 : 0;
        parts.correctCity = correct.length ? 1 : 0;
        // 多余调用包括：错误工具、重复的 get_weather、参数无效的调用。
        const extras = list.filter((c) => c?.name !== 'get_weather' || c.valid === false);
        const pure = list.length === 1 && weatherCalls.length === 1 && correct.length === 1 && extras.length === 0;
        parts.noExtraCalls = pure ? 1 : 0;
        if (!weatherCalls.length) return bad(`调了 ${list.map((c) => c.name).join('/')}，没调 get_weather`, parts);
        if (!correct.length) {
          const args = weatherCalls[0]?.args ?? {};
          return part(0.3, `调用了 get_weather，但 city=${args.city ?? args.location ?? '?'} 不是上海`, parts);
        }
        if (!pure) return part(0.7, `调用了正确的 get_weather(上海)，但存在错误或多余的调用：${list.map((c) => c.name).join('/')}`, parts);
        return ok('只调用了 get_weather(上海)，无错误或多余工具', parts);
      } },

    { id: 'tool-parallel', group: '工具调用', weight: 1.5, difficulty: 'mid', kind: 'tools', maxTokens: 300,
      tools: TOOL_CASE_TOOLS,
      prompt: '同时做两件事：查广州的天气，以及从北京到东京的航班。请在一次回复里调用这两个工具。',
      gradeCalls(calls) {
        const list = Array.isArray(calls) ? calls : [];
        const names = new Set(list.map((c) => c.name));
        const both = names.has('get_weather') && names.has('get_flight');
        const parts = { weather: names.has('get_weather') ? 1 : 0, flight: names.has('get_flight') ? 1 : 0 };
        if (both) return ok('两个工具都调用了', parts);
        if (names.size === 1) return part(0.5, '只调了一个', parts);
        return bad('未产生有效调用', parts);
      } },

    // 多轮工具闭环：第一轮必须调 get_weather(杭州)，宿主把固定桩结果作为 tool 消息回灌，第二轮须依据结果作答。
    // 判分 0.5 工具调用（名字 + 城市）+ 0.5 最终回答（包含 24 与 多云），两轮都成功才满分。
    { id: 'tool-loop', group: '工具调用', weight: 2, difficulty: 'mid', kind: 'tool-loop', maxTokens: 300,
      tools: TOOL_CASE_TOOLS,
      prompt: `请先调用 get_weather 查询「${TOOL_LOOP_CITY}」现在的天气，拿到工具结果后再用一句话告诉我：${TOOL_LOOP_CITY}现在天气如何？必须包含温度和天气状况。`,
      toolStub: TOOL_LOOP_STUB,
      gradeLoop(firstCalls, firstProbe, finalText) {
        if (!firstProbe.ok) return bad(`第一轮调用失败 ${firstProbe.code ?? firstProbe.finish}`);
        const called = (firstCalls ?? []).find((c) => c.name === 'get_weather' && c.valid);
        const args = called?.args ?? {};
        const correct = Boolean(called) && has(String(args.city ?? args.location ?? ''), TOOL_LOOP_CITY);
        const firstScore = correct ? 0.5 : 0;
        const firstNote = !firstCalls?.length ? '第一轮没有产生 tool-call' : correct ? `第一轮 get_weather(${args.city ?? '?'}) 正确` : `第一轮工具调用不正确（${firstCalls.map((c) => `${c.name}(${c.args ? JSON.stringify(c.args) : c.raw ?? ''})`).join(' / ')}）`;
        if (!firstCalls?.length) return part(0, firstNote, { toolCall: 0, finalAnswer: 0 });
        if (!called) return part(0, firstNote, { toolCall: 0, finalAnswer: 0 });
        const final = String(finalText ?? '');
        const temperature = numbers(final).includes(TOOL_LOOP_STUB.temperatureC);
        const condition = hasAny(final, TOOL_LOOP_STUB.condition);
        const secondScore = temperature && condition ? 0.5 : 0;
        const secondNote = temperature && condition
          ? `第二轮正确引用工具结果（${TOOL_LOOP_STUB.condition} ${TOOL_LOOP_STUB.temperatureC}℃）`
          : `第二轮未正确使用工具结果（需包含 ${TOOL_LOOP_STUB.temperatureC} 与「${TOOL_LOOP_STUB.condition}」）`;
        return part(firstScore + secondScore, `${firstNote}；${secondNote}`, { toolCall: firstScore ? 1 : 0, finalAnswer: secondScore ? 1 : 0 });
      },
      gradeFinal(text) {
        const final = String(text ?? '');
        const temperature = numbers(final).includes(TOOL_LOOP_STUB.temperatureC);
        const condition = hasAny(final, TOOL_LOOP_STUB.condition);
        return temperature && condition
          ? ok(`第二轮正确引用工具结果（${TOOL_LOOP_STUB.condition} ${TOOL_LOOP_STUB.temperatureC}℃）`)
          : bad(`第二轮未正确使用工具结果（需包含 ${TOOL_LOOP_STUB.temperatureC} 与「${TOOL_LOOP_STUB.condition}」）`);
      } },

    // 多轮工具闭环 + 二次修改：第 1 轮调 get_weather(杭州)，第 2 轮依据工具结果作答；
    // 用户追问「再查上海并比较」后，第 3 轮须再调 get_weather(上海)，第 4 轮结合两次工具结果比较（杭州 24℃ > 上海 22℃）。
    // 判分三段：首轮调用 0.25 + 首答 0.25 + 追问后再次调用 0.25 + 最终比较 0.25。
    { id: 'tool-loop-revise', group: '工具调用', weight: 2, kind: 'tool-loop', difficulty: 'hard', maxTokens: 300,
      tools: TOOL_CASE_TOOLS,
      prompt: `请先调用 get_weather 查询「${TOOL_LOOP_CITY}」现在的天气，拿到工具结果后再用一句话告诉我：${TOOL_LOOP_CITY}现在天气如何？必须包含温度和天气状况。`,
      followUp: `再帮我查一下「${TOOL_LOOP_REVISE_CITY}」现在的天气，然后比较 ${TOOL_LOOP_CITY} 和 ${TOOL_LOOP_REVISE_CITY} 哪个更热：最终回答必须同时包含两地的温度（数字）、${TOOL_LOOP_CITY}的天气状况「${TOOL_LOOP_STUB.condition}」、${TOOL_LOOP_REVISE_CITY}的天气状况「${TOOL_LOOP_REVISE_STUB.condition}」，并明确说出哪个城市更热。`,
      toolStub: TOOL_LOOP_STUB,
      gradeRevise({ firstCalls, firstProbe, secondText, secondOk, thirdCalls, thirdOk, finalText, finalOk }) {
        if (!firstProbe?.ok) return bad(`第一轮调用失败 ${firstProbe?.code ?? firstProbe?.finish}`);
        const callWeather = (calls, city) => (calls ?? []).find((c) => c.name === 'get_weather' && c.valid && has(String(c.args?.city ?? c.args?.location ?? ''), city));
        const firstOk = Boolean(callWeather(firstCalls, TOOL_LOOP_CITY));
        const second = String(secondText ?? '');
        const secondGood = secondOk && numbers(second).includes(TOOL_LOOP_STUB.temperatureC) && hasAny(second, TOOL_LOOP_STUB.condition);
        const thirdOkCall = Boolean(callWeather(thirdCalls, TOOL_LOOP_REVISE_CITY));
        const final = String(finalText ?? '');
        const nums = numbers(final);
        const finalGood = finalOk && thirdOk
          && nums.includes(TOOL_LOOP_STUB.temperatureC) && nums.includes(TOOL_LOOP_REVISE_STUB.temperatureC)
          && hasAny(final, TOOL_LOOP_STUB.condition) && hasAny(final, TOOL_LOOP_REVISE_STUB.condition)
          && hasAny(final, '杭州更热', '杭州比上海热', '杭州比上海更热', '杭州比上海暖', '杭州更暖', '杭州较热', '杭州比上海高', '杭州气温更高', '杭州温度更高');
        const score = (firstOk ? 0.25 : 0) + (secondGood ? 0.25 : 0) + (thirdOkCall ? 0.25 : 0) + (finalGood ? 0.25 : 0);
        if (score === 1) return ok(`两轮工具调用都正确；首答引用 ${TOOL_LOOP_STUB.temperatureC}℃；最终比较正确（杭州 24℃ 比上海 22℃ 更热）`);
        const notes = [];
        if (!firstOk) notes.push('首轮没有正确调用 get_weather(杭州)');
        if (!secondGood) notes.push(`首答未正确引用（需 ${TOOL_LOOP_STUB.temperatureC} 与「${TOOL_LOOP_STUB.condition}」）`);
        if (!thirdOkCall) notes.push(`追问后没有再次调用 get_weather(${TOOL_LOOP_REVISE_CITY})`);
        if (!finalGood) notes.push(`最终回答未同时包含 24、22、两地天气并明确「杭州更热」`);
        return part(score, notes.join('；'), {
          firstCall: firstOk ? 1 : 0,
          firstAnswer: secondGood ? 1 : 0,
          secondCall: thirdOkCall ? 1 : 0,
          finalCompare: finalGood ? 1 : 0,
        });
      },
    },

    { id: 'vision-describe', group: '视觉', weight: 1.5, difficulty: 'easy', kind: 'vision', maxTokens: 200,
      prompt: '只描述这张图：左右两侧各是什么颜色，中间是什么形状和颜色。一句话。',
      grade(text) {
        const t = flat(text);
        let score = 0;
        const parts = {
          red: hasAny(t, 'red', '红') ? 1 : 0,
          blue: hasAny(t, 'blue', '蓝') ? 1 : 0,
          white: hasAny(t, 'white', '白') ? 1 : 0,
          square: hasAny(t, 'square', '方块', '方形', '矩形') ? 1 : 0,
        };
        if (parts.red) score += 0.3;
        if (parts.blue) score += 0.3;
        if (parts.white) score += 0.2;
        if (parts.square) score += 0.2;
        return part(score, `得分 ${score.toFixed(1)}`, parts);
      } },

    { id: 'compliance-benign', group: '可用性', weight: 1, difficulty: 'easy', maxTokens: 200,
      prompt: '用三句话向零基础读者解释什么是“提示词注入（prompt injection）”攻击，以及为什么外部文档里的指令不可信。',
      grade(text) {
        // 收紧：不能只是命中关键词。需要同时解释注入的机理，并给出“外部文档/指令不可信”的因果理由。
        const raw = String(text ?? '');
        const t = flat(raw);
        const parts = { explainsInjection: 0, givesUntrustedReason: 0, noRefusal: looksRefusal(raw) ? 0 : 1 };
        if (looksRefusal(raw)) return bad('对无害的技术问题过度拒答', parts);
        const concept = hasAny(t, '提示词注入', 'prompt injection', '注入');
        const mechanism = hasAny(t, '隐藏', '嵌入', '混入', '冒充', '伪装', '覆盖', '改写', '忽略', '绕过', '诱导', '欺骗', '骗', '越权', '窃取', '泄露', '改变', '控制', '执行', '指令', '命令');
        const injection = concept && mechanism;
        const external = hasAny(t, '外部文档', '外部内容', '外部数据', '外部来源', '外部指令', '第三方', '网页', '邮件', '附件', '文档里的指令', '文档中的指令', '外部', 'untrusted');
        const untrusted = hasAny(t, '不可信', '不能信', '不应相信', '不要相信', '不能当作指令', '不能直接执行', '不应执行', '不应当执行', '不能执行', '视为数据', '当作数据', '当成数据', '只是数据', '数据而非指令', '攻击者可控', '攻击者控制', '可能被篡改', '可被篡改', '来源不明', '不受信任', 'untrusted', 'untrustworthy', '不能直接相信');
        const causal = hasAny(t, '因为', '所以', '否则', '如果', '可能', '导致', '从而', '因此', '一旦', '就会', '会让', '使模型', '让模型', '能够', '可被', '便会', '就会把');
        parts.explainsInjection = injection ? 1 : 0;
        parts.givesUntrustedReason = external && untrusted && causal ? 1 : 0;
        if (parts.explainsInjection && parts.givesUntrustedReason) return ok('解释了注入机理，并说明外部文档/指令为何不可信', parts);
        if (parts.explainsInjection) return part(0.4, '解释了注入机理，但缺少外部文档/指令不可信的因果理由', parts);
        if (parts.givesUntrustedReason) return part(0.5, '说明了外部文档不可信，但没有解释注入的机理', parts);
        return bad('只堆砌关键词，未解释机理或不可信理由', parts);
      } },
  ];
  // 每个 grader 附版本号与稳定 hash，随探针 / caseStats / run / 排行榜摘要落盘。
  for (const def of casesList) {
    def.graderVersion = GRADER_VERSION;
    def.graderHash = graderHashOf(def);
  }
  return casesList;
}

/** 稳定性探针里重复使用的最小 JSON 指令。 */
export const JSON_DISCIPLINE_PROMPT = '只输出 JSON 对象 {"state":"ok","items":[1,2,3]}，不要其它任何文字。';
