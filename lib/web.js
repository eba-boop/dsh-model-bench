/**
 * HTTP 接口。所有路由都注册在同一前缀下，走 DSH 自带的 webServer 鉴权（默认 auth: required，
 * 需要已登录的浏览器 Peer），因此只有本机 GUI 会话能调用；插件不额外暴露端口，也不接收任何 Key。
 */
import { redactRun } from './redact.js';

const API = '/plugins/model-bench/api';
const BODY_LIMIT = 1024 * 1024;
const HTML_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  // 报告是完全自包含的静态 HTML（无脚本）；禁掉脚本与外部资源，只允许内联样式。
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
};

export const API_PATH = API;

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
}

async function readBody(req) {
  const type = String(req.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw Object.assign(new Error('只接受 application/json'), { status: 415 });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw Object.assign(new Error('请求体超过 1 MiB'), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Object.assign(new Error('请求体必须是对象'), { status: 400 });
  return value;
}

export function registerWeb(ctx, runner, store, hooks = {}) {
  const mount = (scope = ctx) => {
    let server;
    try { server = scope.get?.('webServer') ?? scope.webServer; } catch { server = undefined; }
    if (typeof server?.register !== 'function') return;
    scope.effect(() => server.register({ kind: 'prefix', path: API, handler: handlerFor(runner, store, hooks) }), 'dsh-model-bench: api');
  };
  if (typeof ctx.inject === 'function') ctx.inject(['webServer'], mount);
  else mount(ctx);
}

function handlerFor(runner, store, hooks) {
  return async (req, res) => {
    let url;
    try {
      url = new URL(req.url ?? API, 'http://127.0.0.1');
      const parts = url.pathname.slice(API.length).split('/').filter(Boolean);
      const method = String(req.method ?? 'GET').toUpperCase();

      if (method === 'GET' && parts[0] === 'doctor') return json(res, 200, { ok: true, ...(hooks.doctor?.() ?? {}) });
      if (method === 'GET' && parts[0] === 'feedback') {
        const entries = hooks.feedback?.() ?? [];
        return json(res, 200, { ok: true, entries, summary: hooks.feedbackSummary?.(entries) ?? null });
      }
      if (method === 'POST' && parts[0] === 'feedback') return json(res, 200, { ok: true, ...(hooks.saveFeedback?.(await readBody(req)) ?? {}) });
      if (method === 'GET' && parts[0] === 'catalog') return json(res, 200, await runner.catalog());
      if (method === 'GET' && parts[0] === 'settings') {
        const dicts = hooks.locale?.() ?? {};
        return json(res, 200, { ok: true, settings: await hooks.settings?.() ?? {}, options: hooks.defaults ?? {}, locale: { zh: dicts.zh ?? {}, en: dicts.en ?? {} } });
      }
      if (method === 'POST' && parts[0] === 'settings') return json(res, 200, { ok: true, settings: await hooks.saveSettings?.(await readBody(req)) });
      // 计划请求数只由服务端一处口径给出（run.js plannedProbes / plannedRequests），避免客户端再抄一份公式产生偏差。
      if (method === 'POST' && parts[0] === 'plan') return json(res, 200, { ok: true, ...(await hooks.planned?.(await readBody(req))) });
      // 某渠道 + 模型的历次成绩点（能力 / 速度 / 稳定三轴），供前端的趋势折线使用。
      if (method === 'GET' && parts[0] === 'target-history') return json(res, 200, { ok: true, ...hooks.history?.(store.list(), Object.fromEntries(url.searchParams.entries())) });

      if (parts[0] === 'runs') {
        if (method === 'GET' && parts.length === 1) return json(res, 200, { ok: true, runs: store.list(), active: runner.active() });
        if (method === 'DELETE' && parts.length === 1) return json(res, 200, { ok: true, removed: store.clearAll?.() ?? 0 });
        if (method === 'POST' && parts.length === 1) {
          const body = await readBody(req);
          return json(res, 200, { ok: true, ...(await runner.start(body)) });
        }
        const id = parts[1];
        if (method === 'GET' && parts.length === 2) {
          const run = runner.get(id, { probes: url.searchParams.get('brief') !== '1' });
          return run ? json(res, 200, { ok: true, run }) : json(res, 404, { ok: false, reason: '找不到该运行记录' });
        }
        if (method === 'GET' && parts.length === 3 && parts[2] === 'compare') {
          const run = runner.get(id, { probes: true });
          if (!run) return json(res, 404, { ok: false, reason: '找不到该运行记录' });
          const diff = hooks.compare?.(run, url.searchParams.get('a'), url.searchParams.get('b'));
          return diff ? json(res, 200, { ok: true, compare: diff }) : json(res, 400, { ok: false, reason: '需要同一轮运行里的两个不同目标（a 与 b）' });
        }
        if (method === 'POST' && parts.length === 3 && parts[2] === 'cancel') return json(res, 200, { ok: true, ...runner.cancel(id) });
        if (method === 'DELETE' && parts.length === 2) return json(res, 200, { ok: true, removed: store.remove(id) });
      }

      if (method === 'GET' && parts[0] === 'export') {
        const run = runner.get(parts[1], { probes: true });
        if (!run) return json(res, 404, { ok: false, reason: '找不到该运行记录' });
        if (parts[2] === 'csv') {
          const text = hooks.toCsv(run);
          res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${run.id}.csv"`, 'content-length': Buffer.byteLength(text) });
          return res.end(text);
        }
        if (parts[2] === 'md') {
          const text = hooks.toMarkdown(run);
          res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename="${run.id}.md"`, 'content-length': Buffer.byteLength(text) });
          return res.end(text);
        }
        if (parts[2] === 'html') {
          const text = hooks.toHtml(run);
          res.writeHead(200, { ...HTML_HEADERS, 'content-disposition': `attachment; filename="${run.id}.html"`, 'content-length': Buffer.byteLength(text) });
          return res.end(text);
        }
        const text = JSON.stringify(redactRun(run), null, 1);
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${run.id}.json"`, 'content-length': Buffer.byteLength(text) });
        return res.end(text);
      }

      return json(res, 404, { ok: false, reason: `未知接口 ${method} ${url.pathname}` });
    } catch (error) {
      if (!res.destroyed) json(res, error.status ?? 400, { ok: false, reason: error instanceof SyntaxError ? '请求体不是合法 JSON' : String(error?.message ?? error) });
    }
  };
}
