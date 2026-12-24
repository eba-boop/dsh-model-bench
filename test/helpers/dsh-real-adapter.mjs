/**
 * P0-5 真实 DSH `llm-pi-ai` 适配器测试夹具。
 *
 * 不是 mock ctx.llm：这里加载 npm 上 0.3.0-rc.5 的 `@deepseek-ai/dsh-llm-pi-ai` 的 `PiAiAdapter` 与
 * `@earendil-works/pi-ai`，把本地 mock OpenAI-compatible SSE server 当作上游；插件仍通过 `ctx.llm`
 * 的 `listProviders / listModels / resolveModelInfo / stream` 真实调用适配器。
 *
 * `resolveProfiles` 没有从包根导出，因此用已安装的 esbuild 从 `@deepseek-ai/dsh-llm-pi-ai/src/config.ts`
 * 动态 bundle 一个只导出它的临时 ESM（放到真实包目录内，使外部 bare imports 能按 pnpm 的 peer 布局解析），
 * 导入后立即删除临时文件；模块结果在进程内缓存。
 */
import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';

let profilesModulePromise = null;

async function loadResolveProfiles() {
  if (!profilesModulePromise) {
    profilesModulePromise = (async () => {
      const pkgJson = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-llm-pi-ai/package.json'));
      const pkgDir = dirname(pkgJson);
      const configTs = join(pkgDir, 'src', 'config.ts');
      if (!existsSync(configTs)) throw new Error(`dsh-llm-pi-ai source config.ts not found at ${configTs}; is @deepseek-ai/dsh-llm-pi-ai installed?`);
      const outfile = join(pkgDir, `.dmb-resolve-profiles-${process.pid}-${randomBytes(4).toString('hex')}.mjs`);
      await build({
        stdin: { contents: `export { resolveProfiles } from ${JSON.stringify(configTs)};`, resolveDir: pkgDir, loader: 'js' },
        bundle: true, format: 'esm', platform: 'node', target: 'node22', packages: 'external', outfile, logLevel: 'silent',
      });
      try {
        return await import(pathToFileURL(outfile).href);
      } finally {
        try { rmSync(outfile, { force: true }); } catch { /* 临时文件清理失败不影响已加载模块 */ }
      }
    })();
  }
  return profilesModulePromise;
}

export const REAL_DSH_ADAPTER_VERSION = '0.3.0-rc.5';

/**
 * 创建一个通过真实 `PiAiAdapter` 接 mock OpenAI-compatible 上游的 ctx.llm 兼容对象。
 * @param {{baseURL: string, modelId?: string, name?: string, apiKey?: string, reasoning?: boolean,
 *          contextWindow?: number, maxTokens?: number, timeoutMs?: number, provider?: string}} options
 */
export async function createRealDshLlm(options) {
  const {
    baseURL, modelId = 'mock-model', name = 'Mock Model', apiKey = 'test-key',
    reasoning = false, contextWindow = 128000, maxTokens = 8192, timeoutMs = 30000, provider = 'mock',
  } = options ?? {};
  if (!baseURL) throw new Error('createRealDshLlm requires baseURL');
  const [{ resolveProfiles }, { PiAiAdapter }] = await Promise.all([
    loadResolveProfiles(),
    import('@deepseek-ai/dsh-llm-pi-ai'),
  ]);
  const model = { id: modelId, name, contextWindow, maxTokens, input: ['text'] };
  if (reasoning) {
    // off:null 明确声明不支持 off；low/high 可用。插件 stability 的 effort 探针会拿 off 来校验并得到 UNSUPPORTED_REASONING_EFFORT，
    // security/agent 等套件将按“声明思考档”放大预算。
    model.reasoningEfforts = { off: null, low: 'low', high: 'high' };
  }
  const profiles = resolveProfiles({
    [provider]: {
      displayName: 'Mock DSH Route',
      api: 'openai-completions',
      baseURL,
      models: [model],
      timeoutMs,
      retryPolicy: { mode: 'normal', maxRetries: 0 },
    },
  }, 'strict');
  // auth 可缺省：不传登录凭证时 pi-ai 用内存 store；resolveApiKey 永远返回测试 key，不发真实凭据。
  const adapter = new PiAiAdapter({ profiles: () => profiles, resolveApiKey: async () => apiKey, auth: {} });
  const providerInfo = adapter.providerInfo(provider);
  const llm = {
    listProviders: () => [providerInfo],
    async listModels(providerId) { return await adapter.listModels(providerId); },
    async resolveModelInfo(providerId, modelName) { return await adapter.resolveModel(providerId, modelName); },
    stream(request) { return adapter.stream(request); },
  };
  return { adapter, llm, profiles, provider, modelId, modelName: name };
}
