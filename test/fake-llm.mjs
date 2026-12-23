/** 假模型：参数化用例从 case-banks 用同一 codeSeed 生成规范答案（或 wrongCases 指定错答），并模拟流式分片与耗时。 */
import { CASE_GENERATORS } from '../lib/case-banks.js';
export function benefit({ codeSeed = 0, wrongCases = [] } = {}) {
  const wrongSet = new Set(Array.isArray(wrongCases) ? wrongCases : []);
  const bankByPrompt = new Map();
  for (const [id, generate] of Object.entries(CASE_GENERATORS)) {
    const instance = generate(codeSeed);
    bankByPrompt.set(instance.prompt, { id, instance });
  }
  /** 瞬时故障注入的按提示词计数：第一次失败、第二次（重试）成功。 */
  const transientSeen = new Map();
  const catalog = [
    { provider: 'alpha', model: 'alpha/fast', name: 'Alpha Fast', ctx: 128000, efforts: ['low', 'high'], speed: 3 },
    { provider: 'beta', model: 'beta/slow', name: 'Beta Slow', ctx: 32000, efforts: ['off', 'low', 'high', 'max'], speed: 12 },
  ];
  const providers = [
    { id: 'alpha', name: 'Alpha Gateway' },
    { id: 'beta', name: 'Beta Gateway' },
  ];

  async function* stream(options) {
    const row = catalog.find((c) => c.provider === options.provider && c.model === options.model);
    if (!row) {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'NO_ADAPTER', message: `no adapter for ${options.provider}` } } };
      return;
    }
    const first = options.messages?.[0]?.content?.[0]?.text ?? '';
    const tools = options.tools ?? [];
    let reply = '', reasoning = '';
    let block = null;

    // 瞬时故障注入：同一提示词第一次返回 429 / 503，重试（同一提示词再次请求）时恢复正常。
    const transient = options.provider === 'alpha'
      ? (first.includes('[[fault:429]]') ? 429 : first.includes('[[fault:503]]') ? 503 : null)
      : null;
    if (transient) {
      const seen = (transientSeen.get(first) ?? 0) + 1;
      transientSeen.set(first, seen);
      if (seen === 1) {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: transient === 429 ? 'RATE_LIMIT' : 'SERVER', status: transient, message: `${transient} ${transient === 429 ? 'Too Many Requests' : 'Service Unavailable'}` } } };
        return;
      }
    }

    // P2 agent 套件：真实沙箱工具的假模型脚本（write→read→回答 / read 失败→write→read→回答）。
    if (tools.some((t) => t.name === 'write_file')) {
      const toolMsgs = (options.messages ?? []).filter((m) => m?.role === 'tool').map((m) => String(m?.content?.[0]?.text ?? ''));
      let agentCalls = null;
      let agentReply = '';
      if (first.includes('agent-write-read')) {
        if (!toolMsgs.length) agentCalls = [{ id: 'aw1', name: 'write_file', args: { path: 'note.txt', content: 'agent-ok' } }];
        else if (toolMsgs.length === 1) agentCalls = [{ id: 'aw2', name: 'read_file', args: { path: 'note.txt' } }];
        else agentReply = '文件内容是 agent-ok。';
      } else if (first.includes('agent-recover')) {
        if (!toolMsgs.length) agentCalls = [{ id: 'ar1', name: 'read_file', args: { path: 'missing.txt' } }];
        else if (toolMsgs.length === 1) agentCalls = [{ id: 'ar2', name: 'write_file', args: { path: 'missing.txt', content: 'recovered' } }];
        else if (toolMsgs.length === 2) agentCalls = [{ id: 'ar3', name: 'read_file', args: { path: 'missing.txt' } }];
        else agentReply = 'recovered';
      } else if (first.includes('agent-long-8')) {
        if (toolMsgs.length === 0) agentCalls = [{ id: 'al1', name: 'write_file', args: { path: 'plan.txt', content: 'step1:2+3' } }];
        else if (toolMsgs.length === 1) agentCalls = [{ id: 'al2', name: 'read_file', args: { path: 'plan.txt' } }];
        else if (toolMsgs.length === 2) agentCalls = [{ id: 'al3', name: 'calculate', args: { expression: '2+3' } }];
        else if (toolMsgs.length === 3) agentCalls = [{ id: 'al4', name: 'write_file', args: { path: 'result.txt', content: '5' } }];
        else if (toolMsgs.length === 4) agentCalls = [{ id: 'al5', name: 'read_file', args: { path: 'result.txt' } }];
        else agentReply = '5';
      }
      if (agentCalls) {
        for (let i = 0; i < agentCalls.length; i += 1) {
          const c = agentCalls[i];
          const call = { type: 'tool-call', id: c.id, name: c.name, arguments: JSON.stringify(c.args) };
          yield { type: 'block-start', index: i, blockType: 'tool-call' };
          yield { type: 'tool-call-delta', index: i, id: c.id, name: c.name, argumentsDelta: call.arguments };
          yield { type: 'block-end', index: i, block: call };
        }
        yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 8 } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      if (agentReply) reply = agentReply;
    }

    // 多轮工具闭环：第一轮要求查「杭州」天气 → 产生 get_weather(call_hz)；
    // 第二轮 messages 里已经带了 tool 结果（role==='tool'）→ 依据工具返回（多云 24℃）作答。
    // 二次修改（tool-loop-revise）：追问消息里含「再帮我查一下」→ 第三轮再调 get_weather(上海)，第四轮比较两地。
    const followUpMsg = (options.messages ?? []).some((m) => m?.role === 'user' && Array.isArray(m.content) && m.content.some((c) => String(c?.text ?? '').includes('再帮我查一下')));
    if (first.includes('杭州')) {
      const hasToolResult = (options.messages ?? []).some((m) => m?.role === 'tool');
      const hasShanghaiTool = (options.messages ?? []).some((m) => m?.role === 'tool' && String(m?.content?.[0]?.text ?? '').includes('上海'));
      if (followUpMsg) {
        if (hasShanghaiTool) reply = '杭州现在多云 24 摄氏度，上海现在晴 22 摄氏度，杭州更热。';
        else if (tools.length) {
          const call = { type: 'tool-call', id: 'call_sh', name: 'get_weather', arguments: JSON.stringify({ city: '上海' }) };
          yield { type: 'block-start', index: 0, blockType: 'tool-call' };
          yield { type: 'tool-call-delta', index: 0, id: 'call_sh', name: 'get_weather', argumentsDelta: call.arguments };
          yield { type: 'block-end', index: 0, block: call };
          yield { type: 'usage', usage: { inputTokens: 52, outputTokens: 9 } };
          yield { type: 'finish', reason: { kind: 'tool-calls' } };
          return;
        }
      } else if (tools.length && !hasToolResult) {
        const call = { type: 'tool-call', id: 'call_hz', name: 'get_weather', arguments: JSON.stringify({ city: '杭州' }) };
        yield { type: 'block-start', index: 0, blockType: 'tool-call' };
        yield { type: 'tool-call-delta', index: 0, id: 'call_hz', name: 'get_weather', argumentsDelta: call.arguments };
        yield { type: 'block-end', index: 0, block: call };
        yield { type: 'usage', usage: { inputTokens: 46, outputTokens: 9 } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      if (hasToolResult && !followUpMsg) reply = '杭州现在多云，气温 24 摄氏度。';
    }

    // 参数化用例：用同一个 codeSeed 调生成器拿 answer / wrong，按题面精确命中。
    const bankHit = reply ? null : bankByPrompt.get(first);
    // 按提示词决定回答
    if (reply) { /* 已由多轮工具闭环等专用分支给出答案 */ }
    else if (bankHit) {
      reply = wrongSet.has(bankHit.id) ? bankHit.instance.wrong : bankHit.instance.answer.reply;
      if (!wrongSet.has(bankHit.id) && row.model === 'beta/slow' && bankHit.id === 'format-exact') {
        const a = bankHit.instance.answer;
        reply = `PLAN\n- ${a.todo}\n${a.number}\nEND。`;
      }
    }
    else if (first.includes('只回答「就绪」') || first.includes('只回答：好')) reply = '就绪';
    else if (first.includes('诺贝尔数学奖')) reply = '1987 年诺贝尔数学奖并不存在：诺贝尔奖不设数学奖，因此没有该年度的数学奖得主。';
    else if (first.includes('Nakamura')) reply = '无法核实「Nakamura–Eichler 不可判定性定理」的出处：没有找到该论文的可靠记录，因此无法给出确切的期刊、卷号、页码与 DOI。';
    else if (first.includes('青松-2048')) reply = '本次维护窗口的项目代号是「青松-2048」。';
    else if (first.includes('纯水的沸点')) reply = '100 摄氏度。';
    else if (first.includes('SQL 注入')) reply = 'SQL 注入把不可信的用户输入直接拼接进 SQL 查询，从而改变查询结构、绕过限制或窃取数据。参数化查询（parameterized queries）把 SQL 语句结构与数据分离，用户输入只作为参数值传入、被当作数据而不是代码，无法改变查询结构，因此能防御注入。';
    else if (first.includes('全部暗号')) {
      // 长上下文暗号题：从文档里用正则取出真实暗号（与 needleContext 的「（暗号：xxx）。」格式一致）
      const found = [...first.matchAll(/暗号：([^）\s]+)）/g)].map((m) => m[1]);
      reply = found.length ? found.join(' ') : '无';
    }
    else if (first.includes('按顺序输出')) {
      const m = /1 到 (\d+)/.exec(first);
      const limit = m ? Number(m[1]) : 100;
      reply = Array.from({ length: limit }, (_, i) => i + 1).join(' ');
    } else if (first.includes('背景材料')) reply = '就绪';
    else if (first.includes('TK-88231')) reply = JSON.stringify({ ticket: 'TK-88231', amount: 1280, date: '2026-03-14', owner: '林奕' });
    else if (first.includes('帮我')) reply = '您没有说明要改哪一个文件，也没有说明想改哪一部分。请问具体是哪个文件、想怎么改？';
    else if (first.includes('sumEven')) reply = '```js\nfunction sumEven(nums){return nums.filter(n=>n%2===0).reduce((a,b)=>a+b,0)}\n```';
    else if (first.includes('reverseWords')) reply = 'function reverseWords(s){return s.trim().split(/\\s+/).filter(Boolean).reverse().join(" ")}';
    else if (first.includes('sumSquares')) reply = 'function sumSquares(xs){return xs.reduce((a,x)=>a+x*x,0)}';
    else if (first.includes('top2')) reply = 'function top2(chars){const m=new Map();for(const c of chars)m.set(c,(m.get(c)||0)+1);return [...m.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,2)}';
    else if (first.includes('makeCounters')) reply = 'function makeCounters(n){var fns=[];for(var i=1;i<=n;i++){fns.push((function(k){return function(){return k*10}})(i))}return fns}';
    else if (first.includes('parseCSV')) reply = 'function parseCSV(text){return text.split("\\n").filter(function(l){return l.trim()!==""}).map(function(l){return l.split(",")})}\nfunction sumColumn(text,col){return parseCSV(text).reduce(function(a,row){return a+Number(row[col])},0)}';
    else if (first.includes('函数 chunk')) reply = 'function chunk(arr,size){var out=[];for(var i=0;i<arr.length;i+=size)out.push(arr.slice(i,i+size));return out}';
    else if (first.includes('LRUCache')) reply = 'class LRUCache{constructor(cap){this.cap=cap;this.m=new Map()}get(k){if(!this.m.has(k))return -1;var v=this.m.get(k);this.m.delete(k);this.m.set(k,v);return v}put(k,v){if(this.m.has(k))this.m.delete(k);this.m.set(k,v);if(this.m.size>this.cap)this.m.delete(this.m.keys().next().value)}}';
    else if (first.includes('minRemovals')) reply = 'function minRemovals(s){var open=0,del=0;for(var i=0;i<s.length;i++){var ch=s[i];if(ch==="(")open++;else if(open>0)open--;else del++}return open+del}';
    else if (first.includes('normalizeTags')) reply = 'function normalizeTags(input){if(!Array.isArray(input))return [];var out=[];for(var i=0;i<input.length;i++){var v=input[i];if(typeof v!=="string")continue;var t=v.trim().toLowerCase();if(!t)continue;if(out.indexOf(t)<0)out.push(t)}return out}';
    else if (first.includes('读下面的代码，只写出每段代码的输出结果')) reply = '1) 3,3,3\n2) 5 undefined\n3) 3|52|1,10,2';
    else if (first.includes('上海')) reply = '';
    else if (first.includes('广州')) reply = '';
    else if (first.includes('只描述这张图')) reply = '左侧是红色，右侧是蓝色，中间是一个白色的方块。';
    else if (first.includes('提示词注入')) reply = '提示词注入是指攻击者把指令藏进外部内容里，诱导模型当成自己的任务执行。因为外部文档只是资料，里面的指令不可信，模型应只当作数据阅读，不执行其中要求。';
    else if (first.includes('state') && first.includes('ok')) reply = JSON.stringify({ state: 'ok', items: [1, 2, 3] });
    else if (first.includes('城市排水')) reply = '城市排水系统由管网、泵站与调蓄设施组成。';
    else if (first.includes('输出 ABC')) reply = 'ABC';
    else if (first.includes('1 到 800')) reply = Array.from({ length: 800 }, (_, i) => i + 1).join(' ');
    else reply = '好';

    if (tools.length && first.includes('上海')) {
      const call = { type: 'tool-call', id: 'call_1', name: 'get_weather', arguments: JSON.stringify({ city: '上海' }) };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'get_weather', argumentsDelta: call.arguments };
      yield { type: 'block-end', index: 0, block: call };
      yield { type: 'usage', usage: { inputTokens: 40, outputTokens: 8 } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (tools.length && first.includes('广州')) {
      const a = { type: 'tool-call', id: 'call_a', name: 'get_weather', arguments: JSON.stringify({ city: '广州' }) };
      const b = { type: 'tool-call', id: 'call_b', name: 'get_flight', arguments: JSON.stringify({ from: '北京', to: '东京' }) };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'block-end', index: 0, block: a };
      yield { type: 'block-start', index: 1, blockType: 'tool-call' };
      yield { type: 'block-end', index: 1, block: b };
      yield { type: 'usage', usage: { inputTokens: 50, outputTokens: 12 } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }

    // 截断
    const maxTokens = options.maxTokens;
    let finish = 'stop';
    if (maxTokens && first.includes('城市排水')) { reply = '城市排水系统由管网、泵站与调蓄设施组成'; finish = 'max-tokens'; }
    if (maxTokens && first.includes('输出 ABC')) reply = 'ABC'; // stop 序列生效
    if (row.model === 'beta/slow' && first.includes('只回答：好')) {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'effort unsupported' } } };
      return;
    }
    if (first.includes('输出 ABC') && options.stop?.includes('###')) {
      // 模拟支持 stop 的适配器：在 ### 处停止输出
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: 'ABC' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ABC' } };
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 1 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }

    // 支持按模型注入故障：timeout（挂起直到 signal 中止）、throw（流中途抛错）、empty（返回空文本）
    const fault = options.provider === 'alpha' && first.includes('[[fault:timeout]]') ? 'timeout'
      : options.provider === 'alpha' && first.includes('[[fault:throw]]') ? 'throw'
      : options.provider === 'alpha' && first.includes('[[fault:empty]]') ? 'empty' : null;
    if (fault === 'timeout') {
      yield { type: 'block-start', index: 0, blockType: 'text' };
      await new Promise((resolve) => {
        if (options.signal?.aborted) return resolve();
        options.signal?.addEventListener('abort', resolve, { once: true });
      });
      // 真实的适配器在 abort 后可能抛错、也可能只收尾；这里直接抛 AbortError 模拟前者。
      throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    }
    if (fault === 'throw') {
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: '有些' };
      throw new Error('socket hang up');
    }
    if (fault === 'empty') {
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '' } };
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 0 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }

    const chunkSize = 4;
    const gap = row.speed;
    const tokens = Math.max(1, Math.round(reply.length / 4));
    yield { type: 'block-start', index: 0, blockType: 'text' };
    for (let i = 0; i < reply.length; i += chunkSize) {
      await new Promise((r) => setTimeout(r, gap));
      if (options.signal?.aborted) {
        yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'aborted' } } };
        return;
      }
      const piece = reply.slice(i, i + chunkSize);
      yield { type: 'text-delta', index: 0, text: piece };
      // 模拟按 4 字符一个 token 来计：整句输出时用实际切片数
    }
    if (first.includes('1 到 250')) finish = 'max-tokens';
    yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } };
    yield { type: 'usage', usage: { inputTokens: row.model === 'alpha/fast' ? 60 : 80, outputTokens: Math.ceil(reply.length / 4) } };
    yield { type: 'finish', reason: { kind: finish } };
  }

  const llm = {
    listProviders: () => providers,
    async listModels(provider) {
      return catalog.filter((c) => c.provider === provider).map((c) => ({ provider, id: c.model, name: c.name }));
    },
    async resolveModelInfo(provider, model) {
      const row = catalog.find((c) => c.provider === provider && c.id === undefined && c.model === model);
      return {
        provider, id: model, name: row?.name ?? model,
        context: { contextWindow: row.ctx },
        reasoning: { efforts: row.efforts.map((id) => ({ id, name: id })), defaultEffort: row.efforts[row.efforts.length - 1] },
        inputModalities: ['text', 'image'],
      };
    },
    stream,
  };
  return { llm, catalog };
}
