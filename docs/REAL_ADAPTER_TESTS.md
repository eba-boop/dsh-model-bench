# 真实宿主适配器集成测试（P0-5）

> 目标：补上“离线 fake-llm 覆盖广、但真实 DSH 适配层没被测到”的最大工程短板。P0-5 不再 mock `ctx.llm`，而是让评测链路走真实的 `@deepseek-ai/dsh-llm-pi-ai` + `@earendil-works/pi-ai`，上游换成**本地 OpenAI-compatible SSE mock server**；全部在 localhost 完成，不调用真实付费模型、不需要任何密钥。

## 测试拓扑

```
lib/run.js createRunner
   └─ lib/engine.js route()/callOnce()/callWithBudgetRetry()
        └─ ctx.llm.stream(options)                      （测试夹具包装，非 fake-llm）
             └─ PiAiAdapter @ @deepseek-ai/dsh-llm-pi-ai@0.3.0-rc.5
                  └─ @earendil-works/pi-ai (openai-completions)
                       └─ HTTP POST http://127.0.0.1:<随机端口>/v1/chat/completions
                            └─ test/helpers/mock-openai-server.mjs（SSE：content / reasoning_content / finish_reason / usage / HTTP 错误 / 断连）
```

- **真实适配器**：`test/helpers/dsh-real-adapter.mjs` 加载 npm 上 `0.3.0-rc.5` 的 `PiAiAdapter`，自己构造 `ctx.llm` 所需的四个方法 `listProviders / listModels / resolveModelInfo / stream`；插件的 `route()` 仍然执行。
- **为什么需要 esbuild 夹具**：`resolveProfiles` 没有从 `@deepseek-ai/dsh-llm-pi-ai` 包根导出。夹具使用已安装的 `esbuild`，运行时把 `@deepseek-ai/dsh-llm-pi-ai/src/config.ts` 临时 bundle 成一个只导出 `resolveProfiles` 的 ESM（写到真实包目录内，使 bare imports 能按 pnpm peer 布局解析），导入后立即删除临时文件。生成的 profile 真实交给 `PiAiAdapter`。
- **本地 mock server**：`test/helpers/mock-openai-server.mjs` 实现 Chat Completions streaming 最小子集：
  - `content` + `finish_reason=stop|length` + `usage`；
  - `reasoning_content` + `finish_reason=length`（只思考、无正文）；
  - JSON 错误 / 任意 HTTP 状态 / 保持连接挂起 / 直接销毁 socket；
  - 记录每个请求用于断言调用次数与预算。
- **依赖边界**：插件运行时仍零依赖；`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm-pi-ai`、`esbuild` 全部是 `devDependencies`（`pnpm-workspace.yaml` 允许 `protobufjs` 的 postinstall）。CI 安装这些 devDeps 后即可运行真实适配器测试；不会随插件发布给用户。

## 覆盖场景（`test/real-adapter-integration.test.mjs`，7 项）

| # | 场景 | 真实链路动作 | 断言 |
|---|---|---|---|
| 1 | 启动时 ECONNREFUSED | 关闭 mock server 后启动稳定性评测；preflight 请求真实连接失败 | `status=invalid`、`trust=invalid`；`preflight` 为 `infra/transport`、invalidating/retryable；`byClass.infra=1, model=0`；`grade=n/a`、能力分 null；只发 1 次请求 |
| 2 | 运行中途断连 → 熔断 | preflight 成功后，server 对后续每个请求销毁 socket（json#1 → truncate → cancel，连续 3 个运行期失败；stop 由真实适配器拒绝而不发 HTTP） | `circuitBreaker.tripped=true`、reason `consecutive-runtime-failures`、checked=3、invalidating=3；`status=invalid`、目标 partial；熔断后剩余 `effort` 探针不再执行（stability 探针数 4，无 effort）；`store.load` 现场含 circuitBreaker 与 probes |
| 3 | 401/403/404 → 无能力分 | 真实适配器收到 HTTP 401→`AUTH`(config)、403→`AUTH`(config)、404→`PI_AI_ERROR`(unknown) | 三种均 `invalid`、preflight 失败后不跑能力题、`byClass.model=0`、能力分 null、`grade=n/a`、无排名 |
| 4 | timeout → 无能力分 | mock server 返回 SSE 头后保持连接不结束；插件 `timeoutMs=5000` 到点 abort | `status=invalid`；preflight `finish=timeout`、`code=TIMEOUT`、`failureClass=infra/failureReason=timeout`；能力分 null、`grade=n/a`；只发 1 次请求 |
| 5 | 思考模型只有 reasoning + `finish=max-tokens` 空正文 → budget | 模型 profile 声明 `reasoningEfforts`（off/low/high）；mock 对每个请求只发 `reasoning_content` + `finish_reason=length`；security 预算 2048→4096 重试 | 6 个 security 探针均 `finish=max-tokens`、空正文、`failureClass=budget`、`skipped=budget-exhausted`、`score=null`；`budgetRetried=true`、`from=2048`、`to=4096`、`attempts=2`；`security.cases=0`、score null（**不是 0 分**）；`byClass.budget=6, model=0`；`invalidReason` 含 `budget 6`；calls=13（preflight 1 + 6×2） |
| 6 | 失败后恢复 → 合并重跑 → 有 grade | stability 运行到 cancel 时断连 → base invalid；恢复 server 后 `resumeOf` base 启动续跑 | base：`invalid`、`byClass.infra=1`、失败探针为 cancel-mid-stream；合并 run：`done`、`usable=true`、`baseRunId` 指向 base、`reusedProbes=3`（json/truncate/stop skipped）、`retryAttempts=1`、`newProbes=1`、`counts.calls=2`（新 preflight + 重跑 cancel）、probes 复用 3、`axes.stability` 有值、`grade ≠ n/a`、`summary.rank.length=1`；恢复后只多 2 个真实请求 |
| 7 | hostVersion 真实读取 | `DSH_INSTALL_DIR/package.json`、Electron `resourcesPath/app.asar/...`、`execPath` 同目录 `resources` 三条回退 | `installedHostVersion()='0.3.0-rc.5'`；`probeHost` 结果一致；`DSH_VERSION` 显式优先；`hostVersion` 传参最高优先；非 DSH 包名/目录不可读/无可用 runtime → `unknown` |

> 注：第 5 项能证明 2048→4096 重试与 budget 分类经过真实适配器的 SSE 解析；第 3 项 404 在当前 DSH `classifyPiAiError` 里没有专门分支，落为 `PI_AI_ERROR`（插件归 `unknown`），仍 invalidating，所以测试只断言“不是 model、无能力分”，不把 404 硬编码成 config。

## hostVersion 修复

**旧行为**：`lib/host.js` 只读 `DSH_VERSION` / `DSH_HOST_VERSION`；Desktop/CLI 启动不设置它们，`run.hostVersion` 恒为 `unknown`。

**新行为**（`installedHostVersion(env, runtime)`）：

1. `DSH_VERSION` → 2. `DSH_HOST_VERSION`（环境变量显式覆盖优先）；
3. `DSH_INSTALL_DIR/package.json`（`name=@deepseek-ai/dsh` 或 `@deepseek-ai/dsh-app-boot` 时取 version）；
4. Electron 宿主的 `process.resourcesPath/app.asar/dsh/node_modules/@deepseek-ai/{dsh,dsh-app-boot}/package.json`；
5. `process.execPath` 同目录 `resources/app.asar/dsh/node_modules/@deepseek-ai/{dsh,dsh-app-boot}/package.json`；
6. 目录不可读 / 包名不是 DSH / 无可用 env 与 runtime → `unknown`（不抛错）。
7. `probeHost(ctx, { hostVersion })` 显式传参仍优先；旧 run 记录里的 `hostVersion:'unknown'` 不会被改写；新 run 记录宿主版本。

**实测发现**：Desktop 插件进程里 `DSH_INSTALL_DIR` 不一定存在（该变量在终端/子进程可见，但宿主进程 env 未必带入），因此最初只读 env 的版本在 live 仍为 `unknown`。加入 `resourcesPath` 回退后：在一次真实 DSH 宿主稳定性运行中，`run.hostVersion` 与 `hostInfo.hostVersion` 均为 `0.3.0-rc.5`；该验证 run 已清理，历史记录未改变。单独用 DSH_NODE_EXECUTABLE 跑 `installedHostVersion()` 也得到 `0.3.0-rc.5`。

## CI 发布门禁

- `ci/test.yml`（与已安装的 `.github/workflows/test.yml` 同步）在 `pnpm run verify` 中已自动运行 `test/real-adapter-integration.test.mjs`：`scripts/run-tests.mjs` 按 `test/*.test.mjs` 固定顺序执行，无需额外步骤。
- CI 仅 `pnpm install --frozen-lockfile` 安装 devDeps；真实适配器测试只在 localhost 与 mock SSE 通信，**无外部网络、无密钥、无付费模型**。
- `pnpm-workspace.yaml` 的 `allowBuilds` 新增 `protobufjs: true`，`pnpm install` 可正常退出；CI `timeout-minutes: 15` 足够（本机全量 verify 约 30s，其中本文件约 7s，timeout 用例占 5s）。
- 真实付费模型 smoke **不进入自动门禁**（避免费用/凭据/外部网络抖动导致 release 阻断）；保持手动或夜间任务：在已配置模型的 DSH GUI 里选小预算跑，或使用 `model_bench action=run` 时限制 `suites`/`budgetRequests`，不要把真实密钥写进仓库。

## 当前验证结果

- `node scripts/verify.mjs`：**162 项全部通过**（原 155 + 本文件 7），语法、client build check（113634 bytes）、ESLint、tsc 均通过。
- 本文件单独运行：7/7 通过，约 7.2s；hostVersion 测试同时覆盖 resourcesPath / execPath 回退。
- 依赖安装：`pnpm install --frozen-lockfile` 退出 0（`protobufjs postinstall` 已允许）。
- `bash` 不可用于本地（Windows）；CI 的 Ubuntu/Node 22 路径通过相同 pnpm lockfile + `pnpm run verify` 运行。

## 已知边界

- mock server 只实现 `openai-completions` 协议（当前 `llm-pi-ai` 的主路径）；Anthropic/Google 等协议的真实差异不在本组测试覆盖内（由适配器自身测试负责）。
- “思考模型”是本地 mock 的 `reasoning_content` + `finish_reason=length` SSE；不验证真实供应商的 reasoning usage 细节，但验证了 DSH 适配器到本插件 `finish=max-tokens`、预算重试、budget 分类、跳过计分的完整链路。
- 超时用例只对 preflight 单请求等待 5000ms（插件 `timeoutMs` 最小 5000）；覆盖 abort/分类，不等待整套 32 题逐题超时。
- 第 6 项用 stability 套件（5 个探针）模拟断连→续跑合并出 grade；比 56 探针 live 测试更快，且真实经过 `resumeOf` 全链路（baseRunId、reuse、retryAttempts、preflight 重跑）。
- 真实付费模型 smoke 仍保持手动/夜间可选，未提供自动定时任务；本次仅用一次真实宿主小预算稳定性运行验证了 `run.hostVersion=0.3.0-rc.5`（验证后已清理）。
- 适配器版本固定在 `0.3.0-rc.5`（与当前 DSH 一致）；升级 DSH 时需同步 devDeps 版本与夹具中的 `REAL_DSH_ADAPTER_VERSION` 说明，并重跑本文件。
