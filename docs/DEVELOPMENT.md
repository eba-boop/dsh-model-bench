# 开发、构建与自测

> 面向维护者。先看根目录 [README.md](../README.md)。

## 前端源码结构

- 修改入口在 `client/src/`，按职责拆成 12 个源文件（注册表、常量、格式化、API、样式、基础组件、面板、设置页、结果视图、主页面、apply、自动生成的词典）；每个文件职责与允许依赖见 [client/README.md](../client/README.md)。
- 根目录 `client.js` 是生成的单文件产物，**不要手改**。修改源文件后运行 `npm run build:client`；`npm test` / `npm run verify` 会执行 `node scripts/build-client.mjs --check`，生成物与源码或 locale 不一致时直接失败。
- 词典只在 `locale/zh.json`、`locale/en.json` 的 `ui` 字段维护一份：构建脚本重新生成 `client/src/05-dict.js` 并内联进 `client.js`，`client/src/` 其它源文件不包含词典字面量。构建脚本只使用 Node 内置 `fs` / `path` / `url`，无第三方依赖。

## 安装与卸载

- 安装：`plugin_manager install_bundle` 目标为本地目录 `Z:\AI修复插件\dsh-model-bench`（或 插件 → 添加插件 → 选择本地目录）。安装记录在 profile 的 `package.json`，以符号链接方式指向本目录，改源码后由宿主重载。
- 卸载：在插件页停用/移除本 bundle；数据目录 `<DSH_HOME>/model-bench` 会保留，可手动删除。
- 宿主版本要求 `engines.dsh: >=0.3.0-rc.4 <0.4.0`（当前运行 0.3.0-rc.5）；插件版本 `0.2.0`。
- 运行时零依赖；`devDependencies` 为 `eslint`、`typescript`、`esbuild` 及 P0-5 集成测试用的 `@deepseek-ai/dsh-llm` / `@deepseek-ai/dsh-llm-pi-ai`（0.3.0-rc.5），仅用于本地/CI 门禁，不随插件发布。

## P1 质量门禁（本地与 CI 同一入口）

本机没有全局 node/pnpm 时，可用 DSH 内置 Node 运行（Node ≥ 22.12）：

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
$node = 'Z:\新建文件夹\新建文件夹\DeepSeek Harness.exe'
Push-Location .\dsh-model-bench
& $node scripts/build-client.mjs              # 生成 client/src/05-dict.js 和 client.js
& $node scripts/verify.mjs                    # 一键：syntax + build check + eslint + tsc + node --test
Pop-Location
```

有 Node/pnpm 的环境：

```bash
pnpm install --frozen-lockfile
pnpm run build:client
pnpm run lint          # ESLint（生产源码启用 no-unused-vars）
pnpm run typecheck     # tsc -p tsconfig.json（allowJs + checkJs + noEmit，覆盖已加 JSDoc 的核心 lib 模块）
pnpm test              # node scripts/run-tests.mjs → node --test test/*.test.mjs
pnpm run verify        # syntax check + build check + lint + typecheck + node --test
```

`tsconfig.json` 是最小门禁：当前 include `lib/confidence.js`、`lib/speed-pool.js`、`lib/analysis-config.js`，后续给更多模块补 JSDoc 后可逐步扩大。

## 离线测试清单

- `node --test test/*.test.mjs` 统一入口（`scripts/run-tests.mjs` 在 Windows 下按文件名显式传参，避免 shell glob 差异）：
  - `test/legacy.test.mjs`：子进程运行 `test/smoke.mjs`（完整引擎冒烟，假 LLM）与 `test/regressions.mjs`（50 条回归断言）。
  - `test/graders.test.mjs` + `test/graders/*.json`：33 个能力用例的表驱动判分 fixture，断言 `{score, why, parts}`；4 条 P1 收紧规则各有 ≥3 条负例。
  - `test/p1.test.mjs`：难度分档与权重守恒、`bootstrapMedianCI` 确定性/区间、`targetMetrics` 的 `samples/spread/ci95`、默认 `repeats=3` 与固定权重、探针端到端带 `why/parts`。
  - `test/sandbox-worker.test.mjs`：worker 线程超时/事件循环不被阻塞、微任务炸弹、堆内存炸弹、宿主对象不可见、守卫负例。
  - `test/snapshot.test.mjs` + `test/fixtures/golden-run.*`：固定 run 的 Markdown / HTML / CSV 报告 golden 快照。
  - `test/p2.test.mjs`：预设（quick/standard/deep + 显式参数覆盖）、pricing / 费用估算 / `maxCost` 硬闸、`load` 与 `agent` 可选套件、`lib/host.js` 适配层与 doctor 探测、方法论版本字段。
  - `test/trust.test.mjs`：P0-4 可信度五态、reasons/basis、旧记录重算、索引升级。
  - `test/real-adapter-integration.test.mjs`：**P0-5 真实 `llm-pi-ai` 适配器 + 本地 OpenAI-compatible SSE mock server** 的 7 项集成（ECONNREFUSED、断连熔断、401/403/404、timeout、reasoning-only empty budget、断连恢复合并出 grade、hostVersion 读取）。不 mock `ctx.llm`；数据只在 localhost 与 mock SSE 交换。
  - 既有 `*.test.mjs`（insights / report / fit / round8 / round9 / case-banks / analysis / p0）保持原断言并在 `node --test` 下运行。
- 所有测试离线：不调用真实付费模型、不需要密钥、不访问外部网络、不写真实 profile；测试使用 `DSH_MODEL_BENCH_ROOT` 或纯函数夹具。P0-5 的“真实”指真实加载 DSH 适配器与 pi-ai 协议实现，上游是本地 mock SSE，不是真实网关。
- 单独运行真实适配器集成：`node --test test/real-adapter-integration.test.mjs`（约 7 秒，其中 timeout 场景固定等待 5 秒）。`pnpm install` 需允许 `protobufjs` postinstall（已写入 `pnpm-workspace.yaml` 的 `allowBuilds`）。

## 判分与沙箱约定（P1）

- 每个 `grade()` / `gradeCalls()` / `gradeLoop()` / `gradeRevise()` 返回统一结构 `{ score(0–1), note(兼容), why(判分理由), parts?(0–1 分项) }`；`lib/suites/capability.js` 与 `lib/suites/security.js` 会把 `why/parts` 写入探针，CSV 导出含 `why/parts/difficulty` 列，报告失败明细展示 `why` 与分项。
- 改判分规则必须同步改 fixture 并跑 `test/graders.test.mjs`；判分语义变化时递增 `CAPABILITY_PROFILE`（当前 `2026-12-cap-v6`）、口径变化递增 `SCORE_PROFILE`（当前 `2026-12-score-v3`）。
- 代码题在 `lib/sandbox.js` 中执行：第一道防线是 `worker_threads`（`lib/sandbox-worker.js`，resourceLimits 64MB/16MB、父进程墙钟超时 `terminate()`）；worker 内部用 `runCodeSync` 的 `node:vm`（null 原型、禁字符串/WASM 编译、同步 400ms 超时）做第二道防线。worker 线程并非进程级安全边界，不要把宿主对象放进 `workerData` 或 vm 上下文。

## 持续集成（GitHub Actions）

- 工作流模板在 `ci/test.yml`（与 `.github/workflows/test.yml` 保持一致）：`actions/checkout` → `pnpm/action-setup@v4`（11.28.5）→ `actions/setup-node@v4`（Node 22）→ `pnpm install --frozen-lockfile` → `pnpm run verify`（内部包含语法检查、client 构建检查、ESLint、tsc --checkJs、`node --test` 全部离线测试，**自动包含 P0-5 真实 `llm-pi-ai` 适配器 + 本地 mock SSE 的 7 项发布门禁**；不需要额外 workflow 步骤）。`hostVersion` 已实测（Desktop resources 回退）为 0.3.0-rc.5。
- 真实付费模型 smoke 不进入自动 CI（避免费用/凭据/外部网络抖动）；需要时手动在已配置模型的 DSH GUI 里小预算运行，或用 `model_bench action=run` 限定 `suites`/`budgetRequests`。详见 [REAL_ADAPTER_TESTS.md](REAL_ADAPTER_TESTS.md)。
- 修改 CI 请改 `ci/test.yml` 再运行 `node ci/install-workflow.mjs` 同步到 `.github/workflows/test.yml`，或直接编辑后者（两者需保持一致）。
- 实测记录与历史口径说明在 [CHANGELOG.md](../CHANGELOG.md)、[docs/RUNS.md](RUNS.md)；评分公式见 [docs/SCORING.md](SCORING.md)。
