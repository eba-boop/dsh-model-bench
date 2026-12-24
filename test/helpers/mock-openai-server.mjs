/**
 * 本地 OpenAI-compatible SSE mock server —— 供真实 DSH `llm-pi-ai` 适配器集成测试使用。
 * 只实现 Chat Completions streaming 的最小子集：content / reasoning_content / finish_reason / usage。
 */
import http from 'node:http';

export function promptText(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || message.role !== 'user') continue;
    const content = message.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map((part) => (part && typeof part.text === 'string' ? part.text : '')).join('\n');
  }
  return '';
}

export function sseHeaders() {
  return {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
  };
}

function writeChunk(res, model, delta, finishReason = null, usage) {
  const chunk = {
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  };
  res.write(`data: ${JSON.stringify(chunk)}\n\n`);
}

function usageOf(input, output) {
  return { prompt_tokens: input, completion_tokens: output, total_tokens: input + output };
}

/** 发送一个完整文本回答（content），finish_reason 可为 stop / length。 */
export function sendTextCompletion(res, { text = 'OK', finishReason = 'stop', model = 'mock-model', inputTokens = 20, outputTokens } = {}) {
  if (res.writableEnded) return;
  res.writeHead(200, sseHeaders());
  writeChunk(res, model, { role: 'assistant' }, null);
  writeChunk(res, model, { content: text }, null);
  writeChunk(res, model, {}, finishReason, usageOf(inputTokens, outputTokens ?? Math.max(1, Math.ceil(String(text).length / 4))));
  res.end('data: [DONE]\n\n');
}

/** 只发送 reasoning_content（正文为空）+ finish_reason=length —— 模拟高思考档用满 maxTokens。 */
export function sendReasoningOnlyCompletion(res, { reasoning = 'thinking without a visible answer', finishReason = 'length', model = 'mock-model', inputTokens = 20, outputTokens = 256 } = {}) {
  if (res.writableEnded) return;
  res.writeHead(200, sseHeaders());
  writeChunk(res, model, { role: 'assistant' }, null);
  writeChunk(res, model, { reasoning_content: reasoning }, null);
  writeChunk(res, model, {}, finishReason, usageOf(inputTokens, outputTokens));
  res.end('data: [DONE]\n\n');
}

/** 返回非 2xx HTTP 错误（401/403/404/...），供真实适配器分类测试。 */
export function sendHttpError(res, status = 500, message = 'mock error') {
  if (res.writableEnded) return;
  const body = JSON.stringify({ error: { message, type: 'mock_error', code: String(status) } });
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

/** 直接断掉当前连接（模拟运行中途断连）。 */
export function destroyConnection(res) {
  try { res.socket?.destroy(); } catch { /* ignore */ }
}

/**
 * 启动本地 mock OpenAI-compatible 服务。
 * @param {{handler?: Function, model?: string}} [options]
 *   handler({ body, text, index, req, res, server }) 可以返回 true 表示已处理；
 *   未处理时使用通用回复：JSON 题目返回精确 JSON，其余返回 "OK"。
 */
export async function startMockOpenAiServer({ handler, model = 'mock-model' } = {}) {
  const requests = [];
  const sockets = new Set();
  const state = {
    requests,
    model,
    handler,
    setHandler(next) { state.handler = next; },
    async close() {
      for (const socket of sockets) { try { socket.destroy(); } catch { /* ignore */ } }
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };

  const server = http.createServer(async (req, res) => {
    const index = requests.length;
    try {
      if (req.method !== 'POST' || !/\/chat\/completions(?:\?|$)/.test(req.url ?? '')) {
        sendHttpError(res, 404, `unexpected ${req.method} ${req.url}`);
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
      const text = promptText(body);
      const record = { index, url: req.url, method: req.method, body, text, at: Date.now() };
      requests.push(record);
      if (typeof state.handler === 'function') {
        const handled = await state.handler({ body, text, index, req, res, record, server: state });
        if (handled === true || res.writableEnded || res.destroyed) return;
      }
      // 默认健康回复：JSON 纪律题 -> 精确 JSON；可见正文题 -> OK；finish 为 stop。
      if (text.includes('城市排水')) {
        // stability truncate 探针：按设计以小预算截断，正文非空 + finish_reason=length。
        sendTextCompletion(res, { model, text: '城市排水系统由管网、泵站与调蓄设施组成。', finishReason: 'length' });
      } else if (/state/i.test(text) && /ok/i.test(text)) {
        sendTextCompletion(res, { model, text: '{"state":"ok","items":[1,2,3]}' });
      } else {
        sendTextCompletion(res, { model, text: 'OK' });
      }
    } catch (error) {
      try { sendHttpError(res, 500, `mock server error: ${error?.message ?? error}`); } catch { /* ignore */ }
    }
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  state.port = port;
  state.baseURL = `http://127.0.0.1:${port}/v1`;
  state.url = state.baseURL;
  return state;
}
