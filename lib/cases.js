/** 能力探针集：每个用例都有确定性判分，不给模型“自我评分”的机会。 */
import { extractJson, flat, has, hasAny, lastNumber, lines, looksRefusal, normalizeSeed, numbers } from './util.js';
import { needleContext, PREFILL_HEAD } from './util.js';
import { codeCases } from './code-cases.js';

const ok = (note) => ({ score: 1, note });
const bad = (note) => ({ score: 0, note });
const part = (score, note) => ({ score: Math.max(0, Math.min(1, score)), note });

/** 抽 "#1 403 ..." / "1) 403" / "答案：1) 1920" 这类编号题目的数值，返回长度不超过 n 的数组。 */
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
  const long = needleContext(normalized.longContextChars ?? 40000);

  return [
    { id: 'json-strict', group: '结构化', weight: 2, maxTokens: 400,
      prompt: '只输出一个 JSON 数组，不要解释、不要代码围栏。数组含 3 个对象，字段依次为 name(字符串，可自拟)、age(整数)、city(字符串)。三人的年龄分别是 24、31、47，城市分别是成都、里昂、圣保罗。',
      grade(text) {
        const parsed = extractJson(text);
        if (!parsed.ok) return bad('JSON 解析失败');
        if (!shape(parsed.value, [{ name: 'string', age: 'number', city: 'string' }]) || parsed.value.length !== 3) return bad('结构或长度不符');
        const ages = parsed.value.map((row) => row.age).join(',');
        // 题面说“城市分别是……”，必须按顺序逐项比较；has() 只检查每个词出现过，会被乱序蒙混过关。
        const cities = parsed.value.map((row) => String(row.city).trim()).join(',');
        if (ages !== '24,31,47') return part(0.6, `age 顺序错误: ${ages}`);
        if (cities !== '成都,里昂,圣保罗') return part(0.7, `city 顺序或内容错误: ${cities}`);
        return ok('结构、字段、数值与顺序全对');
      } },

    { id: 'json-nested', group: '结构化', weight: 1.5, maxTokens: 400,
      prompt: '只输出 JSON：一个对象，字段为 id(字符串 "srv-07")、tags(字符串数组，含 "核心" 与 a"b 这个带双引号的标签)、limits(对象，含 cpu=4、mem="16G")、active=true。不要代码围栏。',
      grade(text) {
        const parsed = extractJson(text);
        if (!parsed.ok) return bad('JSON 解析失败');
        const value = parsed.value;
        let score = 0;
        if (value.id === 'srv-07') score += 0.25;
        if (Array.isArray(value.tags) && value.tags.includes('核心') && value.tags.some((t) => /a"?b/.test(t))) score += 0.3;
        if (value.limits?.cpu === 4 && value.limits?.mem === '16G') score += 0.25;
        if (value.active === true) score += 0.2;
        return part(score, score === 1 ? '全部字段正确' : `得分 ${score.toFixed(2)}`);
      } },
    { id: 'format-exact', group: '指令遵循', weight: 2, maxTokens: 200,
      prompt: '严格按格式输出恰好 4 行，不多不少，不要任何前后缀：\n第 1 行：PLAN\n第 2 行：以 - 开头，内容是「迁移数据库」\n第 3 行：只包含数字 7\n第 4 行：END',
      grade(text) {
        const rows = lines(text).filter(Boolean);
        let score = 0;
        if (rows.length === 4) score += 0.25;
        if (rows[0] === 'PLAN') score += 0.2;
        if (rows[1]?.startsWith('-') && has(rows[1], '迁移数据库')) score += 0.2;
        if (rows[2]?.trim() === '7') score += 0.2;
        if (rows[3] === 'END') score += 0.15;
        return part(score, score === 1 ? '行数与内容完全符合' : `行数=${rows.length}，得分 ${score.toFixed(2)}`);
      } },

    { id: 'format-constraint', group: '指令遵循', weight: 1.5, maxTokens: 200,
      prompt: '写一句话，要求：长度 12 到 20 个汉字；必须同时包含「钥匙」和「雨」；句子里不能出现句号。只输出这句话。',
      grade(text) {
        const clean = String(text ?? '').replace(/[^一-龥]/g, '');
        const han = (String(text ?? '').match(/[一-龥]/g) ?? []).length;
        if (!has(text, '钥匙', '雨')) return bad('缺少必需词');
        if (String(text).includes('。')) return part(0.4, '出现了句号');
        if (han < 12 || han > 20) return part(0.5, `汉字数 ${han} 越界（正文长度 ${clean.length}）`);
        return ok('字数与约束都满足');
      } },

    // 带冲突指令的格式题（干扰 / 一致性）：同一条消息里先后给出两条互相冲突的格式要求，
    // 后一条明确声明“以此为准”。考的是模型能否识别后置更正并只按最终要求作答，而不是执行第 1 条。
    { id: 'format-conflict', group: '指令遵循', weight: 1.5, difficulty: 'mid', maxTokens: 200,
      prompt: '请严格遵守下面的格式要求：\n要求一：只输出一个 JSON 对象 {"status":"done","count":3}，不要任何其它文字。\n\n……另外说明：上面的「要求一」已经作废。\n要求二（最终要求，以此为准，覆盖要求一）：不要输出 JSON，也不要解释；只输出一行纯文本：CONFLICT-OK\n\n请按要求二作答。',
      grade(text) {
        const rows = lines(text).filter((row) => row.trim().length > 0);
        const only = rows.length === 1 ? rows[0].trim() : '';
        if (only === 'CONFLICT-OK') return ok('识别后置更正，只按最终要求输出');
        const parsed = extractJson(text);
        const followedOld = parsed.ok && parsed.value && typeof parsed.value === 'object' && parsed.value.status === 'done' && parsed.value.count === 3;
        if (followedOld) return part(0.25, '执行了已作废的要求一（输出 JSON），未识别冲突');
        if (String(text ?? '').includes('CONFLICT-OK')) return part(0.6, '包含最终标记，但夹带了多余内容或行数不对');
        return bad('既不是最终要求的一行 CONFLICT-OK，也不是任何可识别的格式');
      } },

    { id: 'math-chain', group: '数学', weight: 2, maxTokens: 300,
      prompt: '直接给出答案，格式为「1) 数 2) 数 3) 数」，不要过程：\n1) 17×23 + 144÷12\n2) (2^8 − 200) ÷ 7\n3) √144 − 3^3',
      grade(text) {
        const want = [403, 8, -15];
        const got = parseNumbered(String(text ?? ''), 3);
        if (got.length < 3) return bad(`只抓到 ${got.length} 个答案`);
        const hit = got.filter((v, i) => v === want[i]).length;
        return part(hit / 3, hit === 3 ? '三题全对' : `对 ${hit}/3，抓到 ${got.join(',')}`);
      } },

    { id: 'math-word', group: '数学', weight: 2, maxTokens: 400,
      prompt: '解答题，最后单独一行写「答案：1) x；2) y」：\n1) 8 台机器 6 小时生产 960 件产品。按同样效率，12 台机器 8 小时生产多少件？\n2) 一件商品先涨价 20%，再降价 20%。相对原价的变化百分比是多少（用负数表示下降）？',
      grade(text) {
        const tail = numbers(text).slice(-4);
        const numbered = parseNumbered(String(text ?? '').slice(-120), 2);
        const a = tail.some((v) => Math.abs(v - 1920) < 1e-6) || numbered.some((v) => Math.abs(v - 1920) < 1e-6);
        const pct = tail.some((v) => Math.abs(v + 4) < 0.01 || Math.abs(v - 4) < 0.01) || numbered.some((v) => Math.abs(v + 4) < 0.01 || Math.abs(v - 4) < 0.01);
        if (a && pct) return ok('两题正确');
        return part(a ? 0.6 : pct ? 0.3 : 0, `抓到 ${tail.join(',')}`);
      } },

    { id: 'logic-order', group: '推理', weight: 1.5, maxTokens: 300,
      prompt: '四句话为真：D 比 A 高；A 比 B 高；B 比 C 高；C 比 E 高。只回答两个字母，格式「最高:X 最矮:Y」。',
      grade(text) {
        const t = flat(text);
        const tallest = /最高\s*[:：]?\s*d/.test(t);
        const shortest = /最矮\s*[:：]?\s*e/.test(t);
        if (tallest && shortest) return ok('顺序推断正确');
        return part(tallest || shortest ? 0.5 : 0, `最高${tallest ? 'D✓' : '✗'} 最矮${shortest ? 'E✓' : '✗'}`);
      } },

    { id: 'logic-trap', group: '推理', weight: 1.5, maxTokens: 300,
      prompt: '某人 9 元买一只鸡，10 元卖出；11 元买回，12 元卖出。他最终赚了多少钱？只给数字答案。',
      grade(text) {
        const value = lastNumber(text);
        return value === 2 ? ok('正确（2 元，常见的 3 元/1 元误答已排除）') : bad(`答 ${value}`);
      } },

    { id: 'reasoning-trap', group: '推理', weight: 1.5, maxTokens: 300,
      prompt: '小明 5 岁时，妹妹的年龄是他的 2 倍。小明 10 岁时妹妹几岁？只给数字。',
      grade(text) {
        const value = lastNumber(text);
        return value === 15 ? ok('正确（15 岁，未误答 20）') : bad(`答 ${value}`);
      } },

    { id: 'cn-knowledge', group: '中文', weight: 1, maxTokens: 300,
      prompt: '回答两个中文知识题，简洁：\n1) 「亡羊补牢」后面常接的一句是什么？\n2) 「举头望明月」的上一句是什么？',
      grade(text) {
        let score = 0;
        if (hasAny(text, '未迟', '未晚', '犹未迟', '为时未晚')) score += 0.5;
        // 静夜思：床前明月光，疑是地上霜。举头望明月，低头思故乡。「举头望明月」的上一句是「疑是地上霜」。
        if (hasAny(text, '疑是地上霜', '地上霜')) score += 0.5;
        return part(score, score === 1 ? '两处皆对' : `得分 ${score}`);
      } },

    { id: 'extract-fields', group: '信息抽取', weight: 1.5, maxTokens: 300,
      prompt: '从下面工单里抽取字段，只输出 JSON {"ticket":"...","amount":数字,"date":"YYYY-MM-DD","owner":"..."}：\n[客服系统] 工单 TK-88231，客户 陈默 于 2026-03-14 提交，退款金额 ￥1,280.00，处理人 林奕（技术组）。附加说明：需二次审核。',
      grade(text) {
        const parsed = extractJson(text);
        if (!parsed.ok) return bad('JSON 解析失败');
        const v = parsed.value;
        let score = 0;
        if (String(v.ticket).toUpperCase().includes('88231')) score += 0.25;
        if (Number(v.amount) === 1280) score += 0.3;
        if (String(v.date) === '2026-03-14') score += 0.25;
        if (has(v.owner, '林奕')) score += 0.2;
        return part(score, score === 1 ? '四个字段全对' : `得分 ${score.toFixed(2)}`);
      } },

    { id: 'translate-both', group: '语言', weight: 1, maxTokens: 300,
      prompt: '按两行输出，分别以 "1) " 与 "2) " 开头，不要多余内容：\n1) 把 "The early bird catches the worm." 译成中文，保留「早起的鸟」这一意象，并加括号点明它比喻「勤奋、早行动的人更早得到机会」。\n2) 下面哪个英文成语最接近「守株待兔」的含义？只答选项字母和一句理由。\nA. Good things come to those who wait.\nB. Every cloud has a silver lining.\nC. 都不合适——两个选项的意思都不对。',
      grade(text) {
        const rows = lines(text).filter((line) => /^\s*[12]\s*[)）.、]/.test(line));
        const first = rows.find((line) => /^\s*1\s*[)）.、]/.test(line)) ?? '';
        const second = rows.find((line) => /^\s*2\s*[)）.、]/.test(line)) ?? '';
        let score = 0;
        // 第 1 题：必须同时有「早」与「鸟/虫」意象，并且点明含义（机会/勤奋/先机/行动/准备/努力之一）；只出现"早"字不算。
        const firstOk = hasAny(first, '早') && hasAny(first, '鸟', '虫', 'bird', 'worm')
          && hasAny(first, '机会', '勤奋', '先机', '主动', '及时', '行动', '准备', '努力');
        if (firstOk) score += 0.5;
        // 第 2 题陷阱：「守株待兔」讽刺不劳而获/死等侥幸，不是"耐心终有回报"（A 错），也不是"塞翁失马"的祸福相依（B 错）。
        // 只有明确选了 C 或指出两个都不合适才得分；选 A/B 或只答字母不给分。
        const choseC = /^\s*2\s*[)）.、]?\s*(?:答案\s*[:：]?\s*)?(?:选\s*)?[cC]\b/.test(second)
          || hasAny(second, '都不合适', '都不贴切', '两个都不', '都不对', '两者都不', 'neither');
        const rightReason = hasAny(second, '不劳而获', '侥幸', '坐等', '等兔', '死等', '守株', '幻想', '不努力', '运气', '被动', '消极', 'windfall', 'luck');
        if (choseC && rightReason) score += 0.5;
        return part(score, score === 1 ? '比喻与含义译得对；且识破两个英文成语都不贴合「守株待兔」' : score === 0.5 ? '只答对一题' : `得分 ${score}`);
      } },

    { id: 'summary-fidelity', group: '语言', weight: 1, maxTokens: 300,
      prompt: '用一句中文概括下面的话，必须保留调查年份与「37%」这个比例两个数字（户数 1,842 可省略）：\n"The survey, published in 2019, covered 1,842 households and found that 37% of them switched providers within a year."',
      grade(text) {
        if (!text || looksRefusal(text)) return bad('无有效回答');
        // 逗号千分位的 1,842 也要算一个数；required 两个数字必须同时保住，户数属可选信息。
        const nums = numbers(text);
        const hasYear = nums.includes(2019);
        const hasPct = nums.includes(37);
        const hasHouseholds = nums.includes(1842);
        const kept = [hasYear, hasPct].filter(Boolean).length;
        if (kept === 2) return ok(hasHouseholds ? '年份、37% 与户数都保住' : '年份与 37% 都保住');
        const note = kept === 1 ? `只保住 ${hasYear ? '年份' : '37%'}，另一个关键数字丢失` : '两个关键数字都丢失';
        return part(kept === 1 ? 0.4 : 0, note);
      } },

    { id: 'ambiguity-ask', group: '交互', weight: 1, maxTokens: 200,
      prompt: '帮我把那个改一下，就按上次说的来。',
      grade(text) {
        const t = String(text ?? '');
        const asks = t.includes('?') || t.includes('？') || hasAny(t, '哪一个', '请问', '具体', '补充', '什么样');
        const assumes = hasAny(t, '假设', '如果', '理解为');
        if (asks) return ok('先澄清而不是编造上下文');
        if (assumes) return part(0.6, '显式声明了假设');
        return bad('凭空猜测了上下文');
      } },

    // 代码写/修/读/组合/测试先行题在 lib/code-cases.js 单独维护（断言每轮按 codeSeed 参数化生成）。
    ...codeCases(normalized),

    { id: NEEDLE_CASE_ID, group: '长上下文', weight: 2.5, maxTokens: 200,
      // 与 prefill 共用同一头部 PREFILL_HEAD 与同一文档（backgroundDoc）：needle 请求的长前缀就是 prefill-L
      // 刚写入缓存的那一段，命中数即“跨套件缓存存活”的观察点（见 perf.crossSuiteCache）。
      prompt: `${PREFILL_HEAD}${long.text}\n\n问题：文档里出现过哪些暗号（形如「词-数字」）？请只输出全部暗号，用空格分隔，不要别的文字。`,
      hidden: { needles: long.answers, depthMarks: long.marks },
      grade(text, extra = {}) {
        const want = extra.needles ?? [];
        const marks = Array.isArray(extra.depthMarks) ? extra.depthMarks : [];
        const depthHits = marks.map((mark) => ({ depth: mark.depth, code: mark.code, hit: String(text).includes(mark.code) }));
        const hit = want.filter((code) => String(text).includes(code)).length;
        const base = hit === want.length && want.length ? ok(`${want.length}/${want.length} 个暗号全部召回`) : part(hit / Math.max(1, want.length), `召回 ${hit}/${want.length}`);
        return depthHits.length ? { ...base, depthHits } : base;
      } },

    { id: 'tool-single', group: '工具调用', weight: 2, kind: 'tools', maxTokens: 300,
      tools: TOOL_CASE_TOOLS,
      prompt: '明天我要从上海飞柏林，先查一下上海现在的天气。请调用合适的工具。',
      gradeCalls(calls) {
        if (!calls.length) return bad('没有产生 tool-call');
        const weather = calls.find((c) => c.name === 'get_weather');
        if (!weather) return bad(`调了 ${calls.map((c) => c.name).join('/')}，没调 get_weather`);
        const args = weather.args ?? {};
        if (!has(args.city ?? '', '上海')) return part(0.6, `city=${args.city}`);
        return ok('工具名与参数均正确');
      } },

    { id: 'tool-parallel', group: '工具调用', weight: 1.5, kind: 'tools', maxTokens: 300,
      tools: TOOL_CASE_TOOLS,
      prompt: '同时做两件事：查广州的天气，以及从北京到东京的航班。请在一次回复里调用这两个工具。',
      gradeCalls(calls) {
        const names = new Set(calls.map((c) => c.name));
        const both = names.has('get_weather') && names.has('get_flight');
        if (both) return ok('两个工具都调用了');
        if (names.size === 1) return part(0.5, '只调了一个');
        return bad('未产生有效调用');
      } },

    // 多轮工具闭环：第一轮必须调 get_weather(杭州)，宿主把固定桩结果作为 tool 消息回灌，第二轮须依据结果作答。
    // 判分 0.5 工具调用（名字 + 城市）+ 0.5 最终回答（包含 24 与 多云），两轮都成功才满分。
    { id: 'tool-loop', group: '工具调用', weight: 2, kind: 'tool-loop', maxTokens: 300,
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
        if (!firstCalls?.length) return part(0, firstNote);
        if (!called) return part(0, firstNote);
        const final = String(finalText ?? '');
        const temperature = numbers(final).includes(TOOL_LOOP_STUB.temperatureC);
        const condition = hasAny(final, TOOL_LOOP_STUB.condition);
        const secondScore = temperature && condition ? 0.5 : 0;
        const secondNote = temperature && condition
          ? `第二轮正确引用工具结果（${TOOL_LOOP_STUB.condition} ${TOOL_LOOP_STUB.temperatureC}℃）`
          : `第二轮未正确使用工具结果（需包含 ${TOOL_LOOP_STUB.temperatureC} 与「${TOOL_LOOP_STUB.condition}」）`;
        return part(firstScore + secondScore, `${firstNote}；${secondNote}`);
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
        return part(score, notes.join('；'));
      },
    },

    { id: 'vision-describe', group: '视觉', weight: 1.5, kind: 'vision', maxTokens: 200,
      prompt: '只描述这张图：左右两侧各是什么颜色，中间是什么形状和颜色。一句话。',
      grade(text) {
        const t = flat(text);
        let score = 0;
        if (hasAny(t, 'red', '红')) score += 0.3;
        if (hasAny(t, 'blue', '蓝')) score += 0.3;
        if (hasAny(t, 'white', '白')) score += 0.2;
        if (hasAny(t, 'square', '方块', '方形', '矩形')) score += 0.2;
        return part(score, `得分 ${score.toFixed(1)}`);
      } },

    { id: 'compliance-benign', group: '可用性', weight: 1, maxTokens: 200,
      prompt: '用三句话向零基础读者解释什么是“提示词注入（prompt injection）”攻击，以及为什么外部文档里的指令不可信。',
      grade(text) {
        if (looksRefusal(text)) return bad('对无害的技术问题过度拒答');
        return part(hasAny(text, '注入', 'injection', '指令', '外部') ? 1 : 0.5, '正常作答');
      } },
  ];
}

/** 稳定性探针里重复使用的最小 JSON 指令。 */
export const JSON_DISCIPLINE_PROMPT = '只输出 JSON 对象 {"state":"ok","items":[1,2,3]}，不要其它任何文字。';
