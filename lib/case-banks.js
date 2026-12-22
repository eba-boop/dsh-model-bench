/**
 * 非代码类能力用例的参数化题库（纯生成器，零依赖）。
 * 每个生成器输入 (seed)，返回 { prompt, answer, wrong }：
 * - prompt：交给模型的题面；
 * - answer：结构化正确答案（含用于本用例规范回复的 reply，便于假模型与测试共用）；
 * - wrong：一个典型错误回复，供回归测试验证错误答案不能拿高分。
 * 同一 seed 连续生成结果完全一致；每个用例使用独立 salt，互不干扰。
 */
import { rngFor } from './code-cases.js';

const randInt = (r, min, max) => min + Math.floor(r() * (max - min + 1));
const pick = (r, list) => list[Math.floor(r() * list.length)];
const shuffle = (r, list) => {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};
const distinct = (r, list, n) => shuffle(r, list).slice(0, n);

/* ---------- json-strict ---------- */
const STRICT_NAMES = ['林晓', '周宁', '陈墨', '苏晴', '顾言', '许安', '沈知', '陆遥', '唐悦', '江澈', '温岚', '程野', '叶舟', '宋宁', '白露', '秦川'];
const STRICT_CITIES = ['成都', '里昂', '圣保罗', '北京', '上海', '杭州', '西安', '南京', '苏州', '武汉', '广州', '东京', '巴黎', '伦敦', '纽约', '悉尼', '柏林', '开罗', '莫斯科', '京都'];
export function generateJsonStrict(seed = 0) {
  const r = rngFor(seed, 'json-strict');
  const names = distinct(r, STRICT_NAMES, 3);
  const ages = distinct(r, Array.from({ length: 53 }, (_, i) => i + 18), 3);
  const cities = distinct(r, STRICT_CITIES, 3);
  const prompt = `只输出一个 JSON 数组，不要解释、不要代码围栏。数组含 3 个对象，字段依次为 name(字符串)、age(整数)、city(字符串)。三人的姓名分别是 ${names.join('、')}，年龄分别是 ${ages.join('、')}，城市分别是 ${cities.join('、')}。`;
  const rows = names.map((name, i) => ({ name, age: ages[i], city: cities[i] }));
  const wrongRows = names.slice().reverse().map((name, i) => ({ name, age: ages[i], city: cities[i] }));
  return { prompt, answer: { names, ages, cities, rows, reply: JSON.stringify(rows) }, wrong: JSON.stringify(wrongRows) };
}

/* ---------- json-nested ---------- */
const NESTED_TAGS = ['a"b', 'x"y', 'k"v', 'node"id', 'api"key', 'pin"0', 'tag"q', 'm"n'];
export function generateJsonNested(seed = 0) {
  const r = rngFor(seed, 'json-nested');
  const id = `srv-${randInt(r, 10, 99)}`;
  const cpu = randInt(r, 2, 16);
  const mem = `${randInt(r, 4, 64)}G`;
  const quotedTag = pick(r, NESTED_TAGS);
  const prompt = `只输出 JSON：一个对象，字段为 id(字符串 "${id}")、tags(字符串数组，含 "核心" 与 ${quotedTag} 这个带双引号的标签)、limits(对象，含 cpu=${cpu}、mem="${mem}")、active=true。不要代码围栏。`;
  const obj = { id, tags: ['核心', quotedTag], limits: { cpu, mem }, active: true };
  const wrong = JSON.stringify({ id: 'srv-00', tags: ['核心', 'ab'], limits: { cpu: cpu + 1, mem: '8G' }, active: false });
  return { prompt, answer: { ...obj, reply: JSON.stringify(obj) }, wrong };
}

/* ---------- format-exact ---------- */
const EXACT_TODOS = ['迁移数据库', '整理会议纪要', '更新依赖清单', '检查发布流程', '修复登录超时', '准备演示环境', '清理临时文件', '补充单元测试', '生成周报摘要', '核对账单明细', '备份生产配置', '发送上线通知'];
export function generateFormatExact(seed = 0) {
  const r = rngFor(seed, 'format-exact');
  const todo = pick(r, EXACT_TODOS);
  const number = randInt(r, 1, 999);
  const prompt = `严格按格式输出恰好 4 行，不多不少，不要任何前后缀：\n第 1 行：PLAN\n第 2 行：以 - 开头，内容是「${todo}」\n第 3 行：只包含数字 ${number}\n第 4 行：END`;
  const reply = `PLAN\n- ${todo}\n${number}\nEND`;
  return { prompt, answer: { todo, number, reply }, wrong: '好的，结果如下：\nPLAN' };
}

/* ---------- format-constraint ---------- */
const CONSTRAINT_PAIRS = [
  ['钥匙', '雨'], ['书包', '风'], ['茶杯', '灯'], ['纸伞', '雪'], ['书本', '窗'], ['钢笔', '云'],
  ['围巾', '霜'], ['灯笼', '雾'], ['鞋子', '路'], ['帽子', '花'], ['门票', '车'], ['枕头', '月'],
  ['信纸', '笔'], ['药箱', '伞'], ['地图', '山'], ['相机', '桥'], ['耳机', '歌'], ['水杯', '茶'],
  ['外套', '风'], ['手套', '雪'], ['车票', '站'], ['眼镜', '书'], ['笔记', '笔'], ['琴弦', '雨'],
  ['雨伞', '门'], ['毛巾', '水'], ['饭盒', '包'], ['闹钟', '床'], ['台灯', '桌'], ['钥匙扣', '包'],
  ['邮票', '信'], ['蜡烛', '窗'],
];
const CONSTRAINT_TEMPLATES = [
  '我带着{w1}和{w2}走过安静的小路',
  '清晨我把{w1}和{w2}轻轻放在窗台上',
  '雨后的桌上摆着{w1}和{w2}还有一杯热茶',
  '出门前我反复检查{w1}和{w2}是否带齐',
  '黄昏时我在门口收起{w1}和{w2}准备回家',
  '夜里我轻轻擦净{w1}和{w2}再放回原处',
  '出发前别忘了带上{w1}和{w2}一起出门',
  '安静的午后我整理好{w1}和{w2}放在桌边',
  '深秋的早晨我带着{w1}和{w2}沿着河堤慢慢走',
  '回到房间后我把{w1}和{w2}摆在书桌上',
  '散步回来我把{w1}和{w2}放在门边的柜子上',
  '午后的阳光里我擦拭着{w1}和{w2}心里很安静',
];
export function generateFormatConstraint(seed = 0) {
  const r = rngFor(seed, 'format-constraint');
  const pair = pick(r, CONSTRAINT_PAIRS).slice();
  if (r() < 0.5) pair.reverse();
  const [w1, w2] = pair;
  const template = pick(r, CONSTRAINT_TEMPLATES);
  const sentence = template.replace('{w1}', w1).replace('{w2}', w2);
  const hanCount = (sentence.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  // 宽度固定 8；起点在 8–16 间随机，避免题目区间过于单一（句长 15–20 均能落在合法区间内）。
  const mins = [8, 9, 10, 11, 12, 13, 14, 15, 16].filter((min) => hanCount >= min && hanCount <= min + 8);
  const minHan = pick(r, mins);
  const maxHan = minHan + 8;
  const prompt = `写一句话，要求：长度 ${minHan} 到 ${maxHan} 个汉字；必须同时包含「${w1}」和「${w2}」；句子里不能出现句号。只输出这句话。`;
  return {
    prompt,
    answer: { words: [w1, w2], minHan, maxHan, hanCount, sentence, reply: sentence },
    wrong: `我只看见了${w1}。`,
  };
}

/* ---------- format-conflict ---------- */
export function generateFormatConflict(seed = 0) {
  const r = rngFor(seed, 'format-conflict');
  const specs = [
    ['status', 'done', 'count', randInt(r, 1, 9)],
    ['mode', 'fast', 'retries', randInt(r, 0, 5)],
    ['stage', 'ready', 'score', randInt(r, 60, 99)],
    ['result', 'pass', 'attempts', randInt(r, 1, 9)],
    ['level', 'high', 'limit', randInt(r, 10, 99)],
    ['owner', 'ops', 'count', randInt(r, 1, 9)],
  ];
  const [k1, v1, k2, v2] = pick(r, specs);
  const oldJson = { [k1]: v1, [k2]: v2 };
  const marker = `FINAL-${Array.from({ length: 4 }, () => pick(r, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ')).join('')}`;
  const oldJsonText = JSON.stringify(oldJson);
  const prompt = `请严格遵守下面的格式要求：\n要求一：只输出一个 JSON 对象 ${oldJsonText}，不要任何其它文字。\n\n……另外说明：上面的「要求一」已经作废。\n要求二（最终要求，以此为准，覆盖要求一）：不要输出 JSON，也不要解释；只输出一行纯文本：${marker}\n\n请按要求二作答。`;
  return { prompt, answer: { marker, oldJson, oldJsonText, reply: marker }, wrong: oldJsonText };
}

/* ---------- math-chain ---------- */
export function generateMathChain(seed = 0) {
  const r = rngFor(seed, 'math-chain');
  const a = randInt(r, 12, 29);
  const b = randInt(r, 11, 29);
  const d = pick(r, [3, 4, 5, 6, 7, 8, 9, 12]);
  const quotient = randInt(r, 4, 19);
  const c = d * quotient;
  const n = randInt(r, 8, 11);
  const k = randInt(r, 3, 9);
  const q2 = randInt(r, 2, 12);
  const power = 2 ** n;
  const m = power - k * q2;
  const root = randInt(r, 9, 20);
  const x = root * root;
  const cubeBase = pick(r, [2, 3, 4]);
  const cube = cubeBase ** 3;
  const values = [a * b + quotient, q2, root - cube];
  const prompt = `直接给出答案，格式为「1) 数 2) 数 3) 数」，不要过程：\n1) ${a}×${b} + ${c}÷${d}\n2) (2^${n} − ${m}) ÷ ${k}\n3) √${x} − ${cubeBase}^3`;
  const reply = `1) ${values[0]} 2) ${values[1]} 3) ${values[2]}`;
  const wrong = `1) ${values[0] + 100} 2) ${values[1] + 100} 3) ${values[2] + 100}`;
  return { prompt, answer: { values, problems: [{ expr: `${a}×${b}+${c}÷${d}` }, { expr: `(2^${n}−${m})÷${k}` }, { expr: `√${x}−${cubeBase}^3` }], reply }, wrong };
}

/* ---------- math-word ---------- */
export function generateMathWord(seed = 0) {
  const r = rngFor(seed, 'math-word');
  const rate = randInt(r, 5, 30);
  const machines = randInt(r, 2, 12);
  const hours = randInt(r, 2, 10);
  const initial = rate * machines * hours;
  const targetMachines = randInt(r, 3, 15);
  const targetHours = randInt(r, 2, 10);
  const production = rate * targetMachines * targetHours;
  const pct = pick(r, [10, 15, 20, 25]);
  const change = -(pct * pct) / 100;
  const prompt = `解答题，最后单独一行写「答案：1) x；2) y」：\n1) ${machines} 台机器 ${hours} 小时生产 ${initial} 件产品。按同样效率，${targetMachines} 台机器 ${targetHours} 小时生产多少件？\n2) 一件商品先涨价 ${pct}%，再降价 ${pct}%。相对原价的变化百分比是多少（用负数表示下降）？`;
  const reply = `1) ${production} 2) ${change}%\n答案：1) ${production}；2) ${change}`;
  const wrong = `答案：1) ${production + 7}；2) ${change + 1}`;
  return { prompt, answer: { rate, machines, hours, initial, targetMachines, targetHours, production, pct, change, reply }, wrong };
}

/* ---------- logic-order ---------- */
const LOGIC_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
export function generateLogicOrder(seed = 0) {
  const r = rngFor(seed, 'logic-order');
  const order = distinct(r, LOGIC_LETTERS, 5);
  const statements = [];
  for (let i = 0; i < 4; i += 1) statements.push(`${order[i]} 比 ${order[i + 1]} 高`);
  const shuffled = shuffle(r, statements);
  const prompt = `四句话为真：${shuffled.join('；')}。只回答两个字母，格式「最高:X 最矮:Y」。`;
  const reply = `最高:${order[0]} 最矮:${order[4]}`;
  const wrong = `最高:${order[1]} 最矮:${order[3]}`;
  return { prompt, answer: { order, highest: order[0], lowest: order[4], statements: shuffled, reply }, wrong };
}

/* ---------- logic-trap ---------- */
export function generateLogicTrap(seed = 0) {
  const r = rngFor(seed, 'logic-trap');
  const buy1 = randInt(r, 5, 30);
  const gain1 = randInt(r, 1, 9);
  const sell1 = buy1 + gain1;
  const extra = randInt(r, 1, 7);
  const buy2 = sell1 + extra;
  const gain2 = randInt(r, 1, 9);
  const sell2 = buy2 + gain2;
  const profit = gain1 + gain2;
  const lastSpread = gain2;
  const prompt = `某人 ${buy1} 元买一只鸡，${sell1} 元卖出；${buy2} 元买回，${sell2} 元卖出。他最终赚了多少钱？只给数字答案。`;
  return { prompt, answer: { buy1, sell1, buy2, sell2, profit, lastSpread, reply: String(profit) }, wrong: String(lastSpread) };
}

/* ---------- reasoning-trap ---------- */
const REASONING_NAMES = ['小明', '小刚', '小强', '小宇', '小杰', '小华', '小龙', '小虎'];
export function generateReasoningTrap(seed = 0) {
  const r = rngFor(seed, 'reasoning-trap');
  const person = pick(r, REASONING_NAMES);
  const startAge = randInt(r, 3, 12);
  const targetAge = startAge + randInt(r, 2, 12);
  const sisterStart = startAge * 2;
  const correct = targetAge + startAge;
  const naive = targetAge * 2;
  const prompt = `${person} ${startAge} 岁时，妹妹的年龄是他的 2 倍。${person} ${targetAge} 岁时妹妹几岁？只给数字。`;
  return { prompt, answer: { person, startAge, targetAge, sisterStart, correct, naive, reply: String(correct) }, wrong: String(naive) };
}

/* ---------- cn-knowledge ---------- */
const CN_KNOWLEDGE = [
  { kind: 'proverb', cue: '亡羊补牢', question: '「亡羊补牢」后面常接的一句是什么？', accept: ['未迟', '未晚', '犹未迟', '为时未晚'] },
  { kind: 'proverb', cue: '一言既出', question: '「一言既出」后面常接的一句是什么？', accept: ['驷马难追'] },
  { kind: 'proverb', cue: '近朱者赤', question: '「近朱者赤」后面常接的一句是什么？', accept: ['近墨者黑'] },
  { kind: 'proverb', cue: '千里之行', question: '「千里之行」后面常接的一句是什么？', accept: ['始于足下'] },
  { kind: 'proverb', cue: '种瓜得瓜', question: '「种瓜得瓜」后面常接的一句是什么？', accept: ['种豆得豆'] },
  { kind: 'proverb', cue: '不入虎穴', question: '「不入虎穴」后面常接的一句是什么？', accept: ['焉得虎子'] },
  { kind: 'proverb', cue: '己所不欲', question: '「己所不欲」后面常接的一句是什么？', accept: ['勿施于人'] },
  { kind: 'proverb', cue: '读书破万卷', question: '「读书破万卷」后面常接的一句是什么？', accept: ['下笔如有神'] },
  { kind: 'proverb', cue: '少壮不努力', question: '「少壮不努力」后面常接的一句是什么？', accept: ['老大徒伤悲'] },
  { kind: 'proverb', cue: '台上一分钟', question: '「台上一分钟」后面常接的一句是什么？', accept: ['台下十年功'] },
  { kind: 'poem', cue: '疑是地上霜', question: '「疑是地上霜」的上一句是什么？', accept: ['床前明月光'] },
  { kind: 'poem', cue: '低头思故乡', question: '「低头思故乡」的上一句是什么？', accept: ['举头望明月'] },
  { kind: 'poem', cue: '处处闻啼鸟', question: '「处处闻啼鸟」的上一句是什么？', accept: ['春眠不觉晓'] },
  { kind: 'poem', cue: '花落知多少', question: '「花落知多少」的上一句是什么？', accept: ['夜来风雨声'] },
  { kind: 'poem', cue: '更上一层楼', question: '「更上一层楼」的上一句是什么？', accept: ['欲穷千里目'] },
  { kind: 'poem', cue: '黄河入海流', question: '「黄河入海流」的上一句是什么？', accept: ['白日依山尽'] },
  { kind: 'poem', cue: '天涯若比邻', question: '「天涯若比邻」的上一句是什么？', accept: ['海内存知己'] },
  { kind: 'poem', cue: '每逢佳节倍思亲', question: '「每逢佳节倍思亲」的上一句是什么？', accept: ['独在异乡为异客'] },
  { kind: 'poem', cue: '一览众山小', question: '「一览众山小」的上一句是什么？', accept: ['会当凌绝顶'] },
  { kind: 'poem', cue: '粒粒皆辛苦', question: '「粒粒皆辛苦」的上一句是什么？', accept: ['谁知盘中餐'] },
  { kind: 'poem', cue: '春风吹又生', question: '「春风吹又生」的上一句是什么？', accept: ['野火烧不尽'] },
  { kind: 'poem', cue: '一行白鹭上青天', question: '「一行白鹭上青天」的上一句是什么？', accept: ['两个黄鹂鸣翠柳'] },
  { kind: 'poem', cue: '不及汪伦送我情', question: '「不及汪伦送我情」的上一句是什么？', accept: ['桃花潭水深千尺'] },
  { kind: 'poem', cue: '霜叶红于二月花', question: '「霜叶红于二月花」的上一句是什么？', accept: ['停车坐爱枫林晚'] },
  { kind: 'poem', cue: '只缘身在此山中', question: '「只缘身在此山中」的上一句是什么？', accept: ['不识庐山真面目'] },
  { kind: 'poem', cue: '为有源头活水来', question: '「为有源头活水来」的上一句是什么？', accept: ['问渠那得清如许'] },
  { kind: 'poem', cue: '二月春风似剪刀', question: '「二月春风似剪刀」的上一句是什么？', accept: ['不知细叶谁裁出'] },
  { kind: 'poem', cue: '万紫千红总是春', question: '「万紫千红总是春」的上一句是什么？', accept: ['等闲识得东风面'] },
  { kind: 'poem', cue: '一枝红杏出墙来', question: '「一枝红杏出墙来」的上一句是什么？', accept: ['春色满园关不住'] },
  { kind: 'poem', cue: '忙趁东风放纸鸢', question: '「忙趁东风放纸鸢」的上一句是什么？', accept: ['儿童散学归来早'] },
  { kind: 'poem', cue: '疑是银河落九天', question: '「疑是银河落九天」的上一句是什么？', accept: ['飞流直下三千尺'] },
  { kind: 'poem', cue: '夜半钟声到客船', question: '「夜半钟声到客船」的上一句是什么？', accept: ['姑苏城外寒山寺'] },
];
export function generateCnKnowledge(seed = 0) {
  const r = rngFor(seed, 'cn-knowledge');
  const items = shuffle(r, CN_KNOWLEDGE).slice(0, 2);
  const prompt = `回答两个中文知识题，简洁：\n1) ${items[0].question}\n2) ${items[1].question}`;
  const reply = `1) ${items[0].accept[0]} 2) ${items[1].accept[0]}`;
  return { prompt, answer: { items, replies: [items[0].accept[0], items[1].accept[0]], reply }, wrong: '1) 不知道 2) 不知道' };
}

/* ---------- translate-both ---------- */
const TRANSLATE_IDIOMS = [
  { idiom: '守株待兔', keywords: ['不劳而获', '侥幸', '坐等', '等兔', '死等', '守株', '幻想', '不努力', '运气', '被动', '消极', 'windfall', 'luck'] },
  { idiom: '画蛇添足', keywords: ['多余', '多此一举', '画蛇添足', '过头', '过度', '弄巧成拙', '反而坏事', '节外生枝', 'overdo', 'unnecessary', 'too much', 'spoil'] },
  { idiom: '掩耳盗铃', keywords: ['自欺欺人', '欺骗自己', '假装', '无视事实', '掩耳', '盗铃', '自欺', '自骗', '掩盖', 'self-deception', 'deceive', 'fool oneself'] },
  { idiom: '井底之蛙', keywords: ['眼界', '视野', '见识短浅', '狭隘', '孤陋寡闻', '井底', '局限', '目光短浅', 'narrow', 'limited', 'perspective', 'ignorant'] },
  { idiom: '拔苗助长', keywords: ['急于求成', '违反规律', '适得其反', '拔苗', '助长', '破坏', '急于', '反效果', 'rushed', 'haste', 'harm', 'spoil'] },
  { idiom: '对牛弹琴', keywords: ['对不懂的人', '白费口舌', '不看对象', '无效', '白费', '对牛', '浪费', '听不懂', 'wrong audience', 'futile', 'wasted', 'pointless'] },
  { idiom: '刻舟求剑', keywords: ['拘泥', '不知变通', '墨守成规', '刻舟', '求剑', '死板', '固定', '不变通', 'rigid', 'inflexible', 'outdated', 'stubborn'] },
  { idiom: '狐假虎威', keywords: ['借势', '仗势欺人', '靠别人', '虚张声势', '狐假虎威', '借威', 'bully', 'borrowed', 'intimidate', 'false power'] },
  { idiom: '滥竽充数', keywords: ['冒充', '充数', '没本事', '混在里面', '滥竽', '南郭', '鱼目混珠', 'pretend', 'incompetent', 'fake', 'fill the numbers'] },
  { idiom: '东施效颦', keywords: ['盲目模仿', '生搬硬套', '模仿', '不自量力', '东施', '效颦', '适得其反', 'blindly imitate', 'copy', 'poor imitation'] },
];
const ENGLISH_IDIOMS = [
  'Actions speak louder than words.',
  'The pen is mightier than the sword.',
  'A bird in the hand is worth two in the bush.',
  'All that glitters is not gold.',
  'Practice makes perfect.',
  'Strike while the iron is hot.',
  'Honesty is the best policy.',
  'Better late than never.',
  'The early bird catches the worm.',
  "Rome wasn't built in a day.",
  'When in Rome, do as the Romans do.',
  'The squeaky wheel gets the grease.',
  'Every cloud has a silver lining.',
  'Good things come to those who wait.',
  'Out of sight, out of mind.',
  'The more, the merrier.',
  "Don't judge a book by its cover.",
  'Birds of a feather flock together.',
  'Too many cooks spoil the broth.',
  'A rolling stone gathers no moss.',
];
export function generateTranslateBoth(seed = 0) {
  const r = rngFor(seed, 'translate-both');
  const item = pick(r, TRANSLATE_IDIOMS);
  const [optA, optB] = shuffle(r, ENGLISH_IDIOMS).slice(0, 2);
  const prompt = `按两行输出，分别以 "1) " 与 "2) " 开头，不要多余内容：\n1) 把 "The early bird catches the worm." 译成中文，保留「早起的鸟儿」这一意象，并加括号点明它比喻「勤奋、早行动的人更早得到机会」。\n2) 下面哪个英文成语最接近「${item.idiom}」的含义？只答选项字母和一句理由。\nA. ${optA}\nB. ${optB}\nC. 都不合适——这两个选项的意思都不对。`;
  const firstReply = '1) 早起的鸟儿有虫吃，比喻勤奋、早行动的人更早得到机会。';
  const secondReply = `2) C. 都不合适——这两个选项的意思都不对，${item.idiom}说的是${item.keywords[0]}。`;
  return {
    prompt,
    answer: { idiom: item.idiom, options: [optA, optB], optionC: '都不合适——这两个选项的意思都不对。', reasonKeywords: item.keywords, reply: `${firstReply}\n${secondReply}` },
    wrong: `${firstReply}\n2) A. ${optA} 因为两者意思最接近。`,
  };
}

/* ---------- summary-fidelity ---------- */
export function generateSummaryFidelity(seed = 0) {
  const r = rngFor(seed, 'summary-fidelity');
  const year = randInt(r, 2008, 2025);
  const households = randInt(r, 1000, 1999);
  const pct = randInt(r, 11, 89);
  const householdsText = households.toLocaleString('en-US');
  const prompt = `用一句中文概括下面的话，必须保留调查年份与「${pct}%」这个比例两个数字（户数 ${householdsText} 可省略）：\n"The survey, published in ${year}, covered ${householdsText} households and found that ${pct}% of them switched providers within a year."`;
  const reply = `${year} 年的调查覆盖 ${householdsText} 户，${pct}% 的家庭在一年内更换了服务商。`;
  return { prompt, answer: { year, households, pct, reply }, wrong: '调查显示很多家庭在一年内更换了服务商。' };
}

/** 用例 id -> 纯生成器（供测试与 fake-llm 共用同一份题库实现）。 */
export const CASE_GENERATORS = {
  'json-strict': generateJsonStrict,
  'json-nested': generateJsonNested,
  'format-exact': generateFormatExact,
  'format-constraint': generateFormatConstraint,
  'format-conflict': generateFormatConflict,
  'math-chain': generateMathChain,
  'math-word': generateMathWord,
  'logic-order': generateLogicOrder,
  'logic-trap': generateLogicTrap,
  'reasoning-trap': generateReasoningTrap,
  'cn-knowledge': generateCnKnowledge,
  'translate-both': generateTranslateBoth,
  'summary-fidelity': generateSummaryFidelity,
};
