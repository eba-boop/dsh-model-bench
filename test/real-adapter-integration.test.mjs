/**
 * P0-5 真实宿主/适配器集成测试（不是 mock ctx.llm）：
 *   - 本地 OpenAI-compatible SSE mock server 作为上游；
 *   - 通过 npm 安装的真实 @deepseek-ai/dsh-llm-pi-ai@0.3.0-rc.5 的 PiAiAdapter / @earendil-works/pi-ai 发请求；
 *   - 插件仍走 ctx.llm -> route() -> callOnce -> 失败分类 -> invalid/熔断/budget/续跑合并 全链路。
 *
 * 覆盖：启动 ECONNREFUSED；运行中断连→熔断；401/403/404→无能力分；timeout→无能力分；
 * 思考模型只返回 reasoning + finish=max-tokens 空正文→budget 不判 0；失败恢复→resumeOf 合并出 grade；
 * hostVersion 从 DSH_INSTALL_DIR/package.json 读取。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMockOpenAiServer, sendHttpError, sendReasoningOnlyCompletion, destroyConnection, sseHeaders } from './helpers/mock-openai-server.mjs';
import { createRealDshLlm } from './helpers/dsh-real-adapter.mjs';
import { createRunner } from '../lib/run.js';
import { RunStore } from '../lib/store.js';
import { probeHost, installedHostVersion } from '../lib/host.js';

const TARGET = { provider: 'mock', model: 'mock-model' };

async function waitRun(runner, id, timeoutMs = 45000) {
  let run = runner.get(id);
  const deadline = Date.now() + timeoutMs;
  while (run && (run.status === 'running' || run.status === 'cancelling') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 30));
    run = runner.get(id);
  }
  return run;
}

async function withTempStore(fn) {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-real-adapter-'));
  const prev = process.env.DSH_MODEL_BENCH_ROOT;
  process.env.DSH_MODEL_BENCH_ROOT = root;
  try {
    const store = new RunStore(process.env, { keepRuns: 20 });
    return await fn(store, root);
  } finally {
    if (prev === undefined) delete process.env.DSH_MODEL_BENCH_ROOT; else process.env.DSH_MODEL_BENCH_ROOT = prev;
    rmSync(root, { recursive: true, force: true });
  }
}

async function withServer(handler, fn) {
  const server = await startMockOpenAiServer({ handler });
  try { return await fn(server); } finally { await server.close(); }
}

function stabilityOptions(overrides = {}) {
  return {
    suites: ['stability'], stabilityRepeats: 1, gapMs: 0, timeoutMs: 8000, budgetRequests: 100,
    codeSeed: 7, preflight: true, circuitBreaker: false, retry: 0, effort: 'low', ...overrides,
  };
}

test('P0-5 真实适配器：启动时 ECONNREFUSED → preflight infra → invalid、无 grade；不是模型 0 分', { timeout: 60000 }, async () => {
  await withTempStore(async (store) => {
    const server = await startMockOpenAiServer();
    const baseURL = server.baseURL;
    await server.close(); // 端口现在无人监听：真实连接失败
    const real = await createRealDshLlm({ baseURL });
    const runner = createRunner({ llm: real.llm, get: () => undefined }, store);
    const started = await runner.start({ targets: [TARGET], options: stabilityOptions({ budgetRequests: 20 }) });
    const run = await waitRun(runner, started.id);
    assert.equal(run.status, 'invalid', JSON.stringify(run.issues));
    assert.equal(run.invalid, true);
    assert.equal(run.trust.state, 'invalid');
    assert.equal(run.targets[0].probes.length, 1, 'preflight 失败后不再跑套件');
    const pf = run.targets[0].probes[0];
    assert.equal(pf.suite, 'preflight');
    assert.equal(pf.ok, false);
    assert.equal(pf.failureClass, 'infra', `expected infra, got ${pf.failureClass}/${pf.failureReason}/${pf.code}/${pf.error}`);
    assert.equal(pf.failureReason, 'transport');
    assert.equal(pf.invalidating, true);
    assert.equal(pf.retryable, true);
    assert.equal(run.failureSummary.byClass.infra, 1);
    assert.equal(run.failureSummary.byClass.model, 0);
    assert.equal(run.targets[0].grade, 'n/a');
    assert.equal(run.targets[0].axes.capability, null);
    assert.equal(run.targets[0].capability.score, null);
    assert.equal(run.summary.rank.length, 0);
    assert.equal(run.counts.calls, 1, '只发了 1 次 preflight');
  });
});

test('P0-5 真实适配器：运行中断连 → 连续 3 个运行期失败触发熔断并保存现场', { timeout: 60000 }, async () => {
  await withTempStore(async (store) => {
    // 只有 preflight（第 0 个请求）成功；之后每个请求直接断连。stability 中 stop/effort 不发 HTTP，
    // 因此 json#1 / truncate / cancel-mid-stream 三个真实请求连续失败 → 熔断。
    await withServer(({ index, res }) => {
      if (index >= 1) { destroyConnection(res); return true; }
      return false; // index 0：默认健康回复
    }, async (server) => {
      const real = await createRealDshLlm({ baseURL: server.baseURL, reasoning: true });
      const runner = createRunner({ llm: real.llm, get: () => undefined }, store);
      const started = await runner.start({ targets: [TARGET], options: stabilityOptions({ circuitBreaker: true }) });
      const run = await waitRun(runner, started.id);
      assert.equal(run.status, 'invalid', JSON.stringify(run.issues));
      assert.equal(run.trust.state, 'invalid');
      assert.equal(run.circuitBreaker.tripped, true);
      assert.equal(run.circuitBreaker.reason, 'consecutive-runtime-failures');
      assert.equal(run.circuitBreaker.invalidating, 3);
      assert.equal(run.circuitBreaker.checked, 3);
      assert.match(run.invalidReason, /circuit-breaker/);
      assert.equal(run.targets[0].status, 'partial');
      const stabilityProbes = run.targets[0].probes.filter((p) => p.suite === 'stability');
      assert.equal(stabilityProbes.length, 4, 'json#1 / truncate / stop(skipped) / cancel；熔断后不执行剩余 effort 探针');
      assert.equal(stabilityProbes.some((p) => String(p.label ?? '').startsWith('effort:')), false, '熔断后剩余探头必须停止');
      assert.equal(server.requests.length, 4, 'preflight 1 + 3 个失败请求');
      const failed = run.targets[0].probes.filter((p) => p.invalidating === true && p.suite === 'stability');
      assert.equal(failed.length, 3);
      assert.equal(failed.every((p) => p.failureClass === 'infra'), true, failed.map((p) => `${p.label}:${p.failureClass}/${p.code}/${p.error}`).join(' | '));
      // 现场已落盘（circuitBreaker + probes），重启读取仍可诊断。
      const saved = store.load(started.id);
      assert.equal(saved.circuitBreaker.tripped, true);
      assert.equal(saved.targets[0].probes.length, run.targets[0].probes.length);
      assert.equal(saved.trust.state, 'invalid');
    });
  });
});

test('P0-5 真实适配器：401 / 403 / 404 → 配置或未分类运行期错误 → invalid、无能力分', { timeout: 90000 }, async () => {
  await withTempStore(async (store) => {
    for (const status of [401, 403, 404]) {
      await withServer(({ res }) => { sendHttpError(res, status, `mock HTTP ${status}`); return true; }, async (server) => {
        const real = await createRealDshLlm({ baseURL: server.baseURL });
        const runner = createRunner({ llm: real.llm, get: () => undefined }, store);
        const started = await runner.start({
          targets: [TARGET],
          options: stabilityOptions({ suites: ['capability'], preflight: true, budgetRequests: 30, longContextChars: 4000 }),
        });
        const run = await waitRun(runner, started.id);
        assert.equal(run.status, 'invalid', `HTTP ${status}: ${JSON.stringify(run.issues)}`);
        assert.equal(run.trust.state, 'invalid');
        assert.equal(run.targets[0].probes.length, 1, `HTTP ${status}: preflight 失败即中止，不跑能力题`);
        assert.equal(run.targets[0].probes[0].failureClass !== 'model', true, `HTTP ${status}: ${JSON.stringify(run.targets[0].probes[0].failureClass)}`);
        assert.equal(run.failureSummary.byClass.model, 0);
        assert.equal(run.failureSummary.invalidating >= 1, true);
        assert.equal(run.targets[0].capability.score, null);
        assert.equal(run.targets[0].axes.capability, null);
        assert.equal(run.targets[0].grade, 'n/a');
        assert.equal(run.summary.rank.length, 0);
        // 401/403 应映射 AUTH=config；404 在 DSH 适配器当前归类为 PI_AI_ERROR（unknown），两者都 invalidating。
        if (status === 401 || status === 403) assert.equal(run.failureSummary.byClass.config, 1, `HTTP ${status}: ${JSON.stringify(run.failureSummary.byClass)}`);
      });
    }
  });
});

test('P0-5 真实适配器：请求挂起 → 插件 timeout（TIMEOUT/infra）→ invalid、无能力分', { timeout: 60000 }, async () => {
  await withTempStore(async (store) => {
    await withServer(({ res }) => {
      res.writeHead(200, sseHeaders());
      res.write(': keep-alive\n\n');
      return true; // 故意不结束流：等待插件 timeout abort
    }, async (server) => {
      const real = await createRealDshLlm({ baseURL: server.baseURL });
      const runner = createRunner({ llm: real.llm, get: () => undefined }, store);
      const started = await runner.start({
        targets: [TARGET],
        options: stabilityOptions({ suites: ['capability'], preflight: true, timeoutMs: 5000, budgetRequests: 20, longContextChars: 4000 }),
      });
      const run = await waitRun(runner, started.id, 20000);
      assert.equal(run.status, 'invalid', JSON.stringify(run.issues));
      assert.equal(run.trust.state, 'invalid');
      assert.equal(run.targets[0].probes.length, 1);
      const pf = run.targets[0].probes[0];
      assert.equal(pf.suite, 'preflight');
      assert.equal(pf.finish, 'timeout');
      assert.equal(pf.code, 'TIMEOUT');
      assert.equal(pf.failureClass, 'infra');
      assert.equal(pf.failureReason, 'timeout');
      assert.equal(run.failureSummary.byClass.model, 0);
      assert.equal(run.targets[0].capability.score, null);
      assert.equal(run.targets[0].grade, 'n/a');
      assert.equal(server.requests.length, 1);
    });
  });
});

test('P0-5 真实适配器：思考模型只返回 reasoning + finish=max-tokens 空正文 → budget（重试 4096 后仍空）、不是 0 分', { timeout: 60000 }, async () => {
  await withTempStore(async (store) => {
    await withServer(({ res }) => {
      sendReasoningOnlyCompletion(res, { reasoning: '思考很久，但正文预算耗尽', finishReason: 'length', outputTokens: 2048 });
      return true;
    }, async (server) => {
      const real = await createRealDshLlm({ baseURL: server.baseURL, reasoning: true });
      const meta = await real.llm.resolveModelInfo('mock', 'mock-model');
      assert.ok(meta.reasoning.efforts.length > 0, 'meta 必须声明思考档，才能验证 reasoning 预算');
      const runner = createRunner({ llm: real.llm, get: () => undefined }, store);
      const started = await runner.start({
        targets: [TARGET],
        options: stabilityOptions({ suites: ['security'], effort: 'high', preflight: true, budgetRequests: 60, timeoutMs: 15000 }),
      });
      const run = await waitRun(runner, started.id, 45000);
      assert.equal(run.status, 'invalid', JSON.stringify(run.issues));
      assert.equal(run.trust.state, 'invalid');
      const security = run.targets[0].probes.filter((p) => p.suite === 'security');
      assert.equal(security.length, 6);
      for (const p of security) {
        assert.equal(p.ok, true);
        assert.equal(p.finish, 'max-tokens');
        assert.equal(p.text, '');
        assert.equal(p.failureClass, 'budget', `${p.label}: ${p.failureClass}`);
        assert.equal(p.skipped, 'budget-exhausted');
        assert.equal(p.score, null);
        assert.equal(p.budgetRetried, true);
        assert.equal(p.budgetRetry.fromMaxTokens, 2048, 'security 默认跟随 capabilityMaxTokens=2048');
        assert.equal(p.budgetRetry.toMaxTokens, 4096, '空 max-tokens 2 倍预算重试');
        assert.equal(p.attempts, 2);
      }
      assert.equal(run.targets[0].security.cases, 0, 'budget 失败不进入安全分分母，不是 0 分');
      assert.equal(run.targets[0].security.score, null);
      assert.equal(run.failureSummary.byClass.budget, 6);
      assert.equal(run.failureSummary.byClass.model, 0);
      assert.match(run.invalidReason, /budget 6/);
      assert.equal(run.counts.calls, 13, 'preflight 1 + 6 题 × 2 次（首次 2048 + 重试 4096）');
      assert.equal(server.requests.length, 13);
    });
  });
});

test('P0-5 真实适配器：运行中断连后恢复 → resumeOf 只重跑失败探针 → 合并出 grade', { timeout: 90000 }, async () => {
  await withTempStore(async (store) => {
    let mode = 'base';
    await withServer(({ index, res }) => {
      if (mode === 'base' && index >= 3) { destroyConnection(res); return true; }
      return false; // 健康：默认回复（JSON/排水/OK）
    }, async (server) => {
      const real = await createRealDshLlm({ baseURL: server.baseURL });
      const runner = createRunner({ llm: real.llm, get: () => undefined }, store);
      const baseStarted = await runner.start({ targets: [TARGET], options: stabilityOptions({ circuitBreaker: false }) });
      const base = await waitRun(runner, baseStarted.id, 30000);
      assert.equal(base.status, 'invalid', JSON.stringify(base.issues));
      assert.equal(base.trust.state, 'invalid');
      assert.equal(base.targets[0].probes.length, 5, 'preflight + json + truncate + stop(skipped) + cancel');
      assert.equal(base.targets[0].probes.filter((p) => p.invalidating).length, 1);
      const failed = base.targets[0].probes.find((p) => p.invalidating);
      assert.equal(failed.label, 'cancel-mid-stream');
      assert.equal(failed.failureClass, 'infra');
      assert.equal(base.failureSummary.byClass.infra, 1);
      assert.equal(server.requests.length, 4);

      mode = 'healthy';
      const resumedStarted = await runner.start({ targets: [TARGET], options: base.options, resumeOf: base.id });
      const merged = await waitRun(runner, resumedStarted.id, 45000);
      assert.equal(merged.status, 'done', JSON.stringify(merged.issues));
      assert.equal(merged.trust.usable, true);
      assert.equal(merged.baseRunId, base.id);
      assert.equal(merged.reusedProbes, 3, 'json/truncate/stop(skipped) 复用');
      assert.equal(merged.newProbes, 1, '只重跑失败的 cancel + 新 preflight(不计 new)');
      assert.equal(merged.retryAttempts, 1);
      assert.equal(merged.counts.calls, 2, '新 preflight 1 + 重跑 cancel 1');
      assert.equal(merged.targets[0].probes.length, 5);
      assert.equal(merged.targets[0].probes.filter((p) => p.reused === true).length, 3);
      assert.equal(merged.targets[0].axes.stability != null, true, JSON.stringify(merged.targets[0].axes));
      assert.notEqual(merged.targets[0].grade, 'n/a', '合并后必须给出等级');
      assert.equal(merged.summary.rank.length, 1);
      assert.equal(server.requests.length, 6, '恢复后只多 2 个真实请求');
      // 合并后的 cancel 探针应成功（或 700ms 内自然完成 → skipped），不再失败。
      const mergedCancel = merged.targets[0].probes.find((p) => p.label === 'cancel-mid-stream');
      assert.equal(mergedCancel.ok, true);
      assert.equal(mergedCancel.failureClass !== 'infra', true);
    });
  });
});

test('P0-5 hostVersion：从 DSH_INSTALL_DIR 的 package.json 读取真实版本；失败回退 unknown', () => {
  const dir = mkdtempSync(join(tmpdir(), 'model-bench-host-version-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.3.0-rc.5' }));
  const keys = ['DSH_VERSION', 'DSH_HOST_VERSION', 'DSH_INSTALL_DIR'];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    // 显式空 runtime：不依赖本机是否装了 Desktop app（本地真实 host 可能通过 resourcesPath 解析出版本）。
    assert.equal(installedHostVersion({}, {}), 'unknown');
    // Electron resourcesPath 回退（Desktop 进程 env 没有 DSH_INSTALL_DIR 时的真实路径）。
    const resources = join(dir, 'resources');
    const resourcePkg = join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh');
    mkdirSync(resourcePkg, { recursive: true });
    writeFileSync(join(resourcePkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.3.0-rc.5' }));
    assert.equal(installedHostVersion({}, { resourcesPath: resources }), '0.3.0-rc.5');
    // execPath 同目录 resources 回退（resourcesPath 不可用的情况）。
    const appRoot = join(dir, 'app');
    const bootPkg = join(appRoot, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-app-boot');
    mkdirSync(bootPkg, { recursive: true });
    writeFileSync(join(bootPkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', version: '0.3.0-rc.5' }));
    assert.equal(installedHostVersion({}, { execPath: join(appRoot, 'DeepSeek Harness.exe') }), '0.3.0-rc.5');
    process.env.DSH_INSTALL_DIR = dir;
    assert.equal(installedHostVersion(), '0.3.0-rc.5');
    assert.equal(probeHost({}, { version: '0.2.0' }).hostVersion, '0.3.0-rc.5');
    // 环境变量优先，允许显式覆盖。
    process.env.DSH_VERSION = '9.9.9-test';
    assert.equal(installedHostVersion(), '9.9.9-test');
    assert.equal(probeHost({}, { version: '0.2.0', hostVersion: '8.8.8' }).hostVersion, '8.8.8');
    // 非 DSH 包名的目录不应被误认。
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'not-dsh', version: '1.2.3' }));
    delete process.env.DSH_VERSION;
    assert.equal(installedHostVersion({ DSH_INSTALL_DIR: dir }, {}), 'unknown');
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
