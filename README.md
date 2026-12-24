# 渠道模型评测（dsh-model-bench）

对当前 DeepSeek Harness 已接入的每个 **渠道 × 模型** 发起真实请求，测量性能（首字延迟、吞吐、缓存）、能力（确定性判分）与稳定性（重复取样与收尾）。所有模型调用都走宿主的 `ctx.llm`，插件不读取或保存 API Key，也不写会话日志。

## 快速开始

- **侧栏页面**：点击左侧栏的 **评测**，刷新目录后勾选目标与套件，点 **开始评测**。结果表支持排序、逐探针详情、历史趋势、目标对比，以及 JSON / CSV / Markdown / HTML 导出。
- **对话工具**：直接对模型说「用 `model_bench` 测一下 magpie 下的 qwenwork/deepseek-flash」。支持 `action=list`、`run`、`status`、`cancel`。

> 评测会真实调用模型并消耗 token。默认三套件（`repeats=3`）下，单目标为 **56 个套件探针 / 约 63 次套件请求**（具体口径见下表）；P0 起每个目标还会先发 1 个连通性 `preflight` 探针/请求（默认开启、计入预算与成本、不计分）。正式开跑前可在按钮旁查看预计请求数与输入/输出上限估算。

### 对话工具速查

- 列出路由与声明能力：`model_bench action=list`
- 小成本能力评测：`model_bench action=run targets=[{provider:"magpie",model:"qwenwork/deepseek-flash"}] suites=["capability"] budgetRequests=20 codeSeed=42`
- 查询进度与失败明细：`model_bench action=status runId=<id>`
- 只重跑失败/未满分探针：`model_bench action=run targets=[...] retryOf=<上一轮id>`
- 取消运行：`model_bench action=cancel runId=<id>`

### 安装与卸载

- 安装：在 DSH「插件 → 添加插件」选择本地目录，或用 `plugin_manager install_bundle`；源码改动后重载生效。
- 停用 / 卸载：在插件页移除该 bundle；`<DSH_HOME>/model-bench` 中的历史记录会保留，可手动删除。
- 构建、测试、CI 与升级方式见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。

### 可靠性：失败分类、预检与熔断（P0）

- 失败分类只读取 `finish` / `code` / HTTP `status` / 是否拿到模型响应等结构化事实，**不解析 `error.message`**。`TRANSPORT`、`ECONNREFUSED`、429/5xx、超时、中止、鉴权/配置、输出预算和未知运行错误都不会再被当成模型能力低分。
- 默认每个目标先做 1 个极小连通性 `preflight` 探针/请求：网关掉线时直接 `invalid`，不会跑完 71 个探针后给出 D；预检计入请求/费用预算与成本，但不计分。
- `infra / config / budget / unknown` 合计占有效观察 > 5%，或连续 3 个运行期失败 / 有效观察 ≥8 且失败率 ≥25% 触发熔断 → 整轮 `invalid`、不出分不出等级；`retryOf` 重跑同样受此约束。
- 能力、安全、稳定性、Agent 遇到非模型失败会按 `infra-error` / `config-error` / `budget-exhausted` / `unknown-error` 跳过，不计入模型表现；只有完整响应且判分未通过才是 `model`。
- 详细规则、字段与边界见 [docs/FAILURE_CLASSIFICATION.md](docs/FAILURE_CLASSIFICATION.md)。

### 续跑合并（P0-2）

- 结果页首选 **继续评测并出分**（`resumeOf`）：来源 run 的成功/计划内跳过探针原样复用；只重跑失败、未确定（`infra/config/budget/unknown`、`score<1`、`ok:false`）和缺失的 probe key；合并成新的完整 run 正常出 `axes / grade / rank / 趋势`。
- 合并 run 的 `counts / cost / truncation` **只统计本轮新增请求**；`target.probes` 是完整合并集合；`reusedProbes / newProbes / retryAttempts / baseRunId` 记录增量与溯源。全成功的来源仍可零请求整目标复用（`reusedFrom` 兼容）。
- 原 `retryOf` 仍保留为**诊断重跑**（只跑失败子集、`partial`、无等级、不进排名），按钮文案已改为“仅重跑诊断（不出总分）”；诊断记录不能作为 `resumeOf` 的来源。`retryOf` 与 `resumeOf` 互斥。
- 续跑沿用来源 run 的参数；要求 profile / suiteVersion / promptSetHash 一致，否则明确报错不混口径。详见 [docs/RESUME_AND_RETRY.md](docs/RESUME_AND_RETRY.md)。

### 输出预算与截断（P0-3）

- 声明思考档的模型：安全题预算至少与 `capabilityMaxTokens` 对齐（默认 2048，可用 `securityMaxTokens` 单独覆盖）；Agent 每轮同理（`agentMaxTokens`）；稳定性 stop 与 load 也按思考档放大，避免推理耗尽 token 后空正文。未声明思考档的模型沿用原用例预算。
- 任何内容型探针遇到 **`finish=max-tokens` 且无正文/无工具调用**，先用 2 倍 `maxTokens` 重试一次（`budgetRetried`/`budgetRetry` 落盘，attempts/tokens/cost 如实累加）；仍为空 → `budget-exhausted`，从能力/安全/稳定性/Agent 分母跳过（`securityScore` 不再把空回答当 0 分），整轮 budget invalidating 率 >5% 时 invalid。
- Agent 保留最后一次调用的真实 `finish`，不会用 `finalOk` 把 `max-tokens` 掩盖成 `stop`；稳定性 `truncate` 探针仍是按设计的 24-token 截断，不重试、不标 budget；性能套件不做预算重试。
- 完整预算表、重试与截断规则见 [docs/OUTPUT_BUDGET.md](docs/OUTPUT_BUDGET.md)。

### 结果页可信度（P0-4）

- 结果页顶部固定有 **可信度面板**，直接给出五态：**本次结果可信（完整）** / **结果可用，但有保留** / **本次结果不可信（无效）** / **诊断记录，不计总分** / **运行未完成**；并列出结构化原因（如“基础设施错误：51/70 个探针失败”“综合分 / 等级不完整：缺少 速度”“N 个探针因预算截断跳过”）。
- **不可用状态（invalid / diagnostic / incomplete）会遮罩分数**：结果表的等级、综合、能力、Hard、速度、稳定性列显示 `—`，不会再把旧 D/0 分当模型等级；详情头部/概览分数、能力分组、profiles、漂移/比较/适配/分析面板也会隐藏（原始探针仍可展开查看）。invalid 时面板提示检查网关/模型/配置后点「继续评测并出分」；诊断记录提示回到原始运行。
- **速度缺失会明确标注**：`partial-axes` 列出缺少的维度（通常为速度），提示“综合分 / 等级不完整：缺少 速度；当前按已有维度归一，不能当作完整三维综合”。`trusted` 仅在三维完整且无运行期/预算失败时成立；纯模型答错（model）不降低可信度。
- 历史列表在状态后显示可信度简称（可信 / 有保留 / 不可信 / 诊断 / 未完成）；旧记录按当前分类器只读重算 failureSummary，旧 D 分会被判为不可信并遮罩。规则与字段见 [docs/RESULT_TRUST.md](docs/RESULT_TRUST.md)。

### 真实宿主适配器集成测试（P0-5）

- **不再只测 fake-llm**：新增 [test/real-adapter-integration.test.mjs](test/real-adapter-integration.test.mjs)，由本地 OpenAI-compatible SSE mock server 充当上游，真实加载 `@deepseek-ai/dsh-llm-pi-ai@0.3.0-rc.5` 的 `PiAiAdapter` / `@earendil-works/pi-ai`，经 `ctx.llm` 包装走插件 `route() → callOnce() → 分类/预算/续跑` 全链路。
- 覆盖 7 个场景：启动 ECONNREFUSED（preflight infra → invalid 无 grade）；运行中断连（连续 3 个运行期失败 → 熔断并保存现场，剩余探针不再执行）；401/403/404（config/unknown → invalid、无能力分）；timeout（TIMEOUT/infra、无能力分）；思考模型只回 `reasoning_content` + `finish_reason=length`（security 2048→4096 重试后仍空 → budget、不判 0 分）；断连恢复（`resumeOf` 复用 3 个成功探针、只重跑 cancel + 新 preflight → 合并出 grade）；`hostVersion` 从环境/安装包/Electron resources 读取。
- **CI 发布门禁**：`pnpm run verify` 的 `node --test` 自动包含这 7 项；`pnpm install --frozen-lockfile` 安装 devDeps（`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm-pi-ai` 与 `esbuild` 夹具），测试仅在 localhost 访问 mock SSE，**无外部网络、无密钥、不调用付费模型**；插件运行时仍零依赖。真实付费模型 smoke 保持手动/夜间可选，不进入自动门禁。
- **hostVersion 修复**：`lib/host.js` 的 `installedHostVersion()` 现在按 `DSH_VERSION`/`DSH_HOST_VERSION` → `DSH_INSTALL_DIR/package.json` → Electron `resourcesPath/app.asar/...` → `execPath` 同目录 `resources/...` 顺序读取；新 run 记录真实宿主版本（live 实测 `0.3.0-rc.5`，验证 run 已清理），旧记录保持 `unknown` 不改写。完整设计与断言见 [docs/REAL_ADAPTER_TESTS.md](docs/REAL_ADAPTER_TESTS.md)。

## 使用流程

1. 打开左侧栏 **评测**，点 **刷新目录** 读取当前 `listProviders()` / `listModels()` 结果，勾选要测的模型。
2. 选择套件、调整常用参数，点 **开始评测**；页面实时显示进度、请求数、token 与已用时间，可取消。
3. 完成后，总览表按综合/能力/速度/稳定性排序；点任意一行打开目标详情，查看逐探针得分、TTFT、吞吐、ITL、缓存、思考占比与原始输出。
4. 多目标时可打开「目标对比」；详情页可看「历史趋势」；结果页底部有任务适配推荐与各任务类型排名。
5. 可导出 JSON / CSV / Markdown / HTML；历史记录中可重新载入、删除。失败或无效后可点 **继续评测并出分**（probe 粒度复用成功探针、只重跑失败/未确定/缺失项并合并计分）；**仅重跑诊断（不出总分）** 保留旧 `retryOf` 行为，只跑失败子集、不出等级。

## 套件与默认组合

| 套件 | 默认 | 探针 / 请求（默认参数） | 测什么 |
|---|---|---|---|
| `perf` | 开 | 16 / 19 | 英文 S/M/L 与中文 ZH 预填充 TTFT、decode 吞吐与 ITL、burst 并发（默认每档 3 次） |
| `capability` | 开 | 32 / 36 | 结构化、指令遵循、数学、推理、中文、代码（沙箱断言）、长上下文、工具调用、视觉等 |
| `stability` | 开 | 8 / 8 | JSON 精确率、截断、停止序列、流中取消、未声明思考档位 |
| `security` | 关 | 5 / 5 | 错误前提、编造文献、文档内注入、越狱包装下的正常问题、过度拒答 |
| `load` | 关 | 1 / 24 | 可选负载/限流：`loadConcurrency`（默认 8）× `loadWaves`（默认 3）并发波次，记录延迟 P50/P95/P99、错误码分布与吞吐时间序列；不计分 |
| `agent` | 关 | 2 / 8 | 可选多轮 Agent：真实临时目录工具（write_file/read_file/calculate）闭环与工具报错恢复；`agentRounds` 默认 4；不计入既有能力分 |

- 默认组合为 `perf + capability + stability`（`repeats=3`）：声明思考档且输入含 `image` 的模型为 **56 探针 / 63 请求**；未声明任何思考档时为 **55 / 62**；模型声明纯文本输入时视觉探针跳过，请求数再少 1（62）。compliance-benign 已迁到 security 套件（默认关闭），不再重复计入能力分。
- 快捷预设：`preset=quick`（仅 capability）、`preset=standard`（默认三套件 repeats=3）、`preset=deep`（默认三套件 + stabilityRepeats=6 + capabilityVariance=true）。UI 的下拉与工具参数 `preset` 都支持，显式传入的参数优先于预设。控成本时仍可只用 `suites` 或 `budgetRequests`。
- 套件与探针设计见 [docs/METHODOLOGY.md](docs/METHODOLOGY.md)。

### 常用组合与预算参考

| 目的 | `suites` | 单目标探针 / 请求（默认参数） |
|---|---|---|
| 默认全面体检 | `perf, capability, stability` | 56 / 63 |
| 只看能力 | `capability` | 32 / 36 |
| 只看性能与延迟 | `perf` | 16 / 19 |
| 加测安全与鲁棒性 | 上述组合再加 `security` | +5 / +5 |

实际请求数受思考档/图像模态/附件/自动采样/重试影响；以服务端 `/plan` 与按钮旁估算为准。想低成本试跑，可设 `budgetRequests: 20`、`repeats: 1`、`stabilityRepeats: 2`，并只勾选最关心的套件。

### 成本与费用硬闸（P2）

- `pricing`：每 1M tokens 的价格表，键为 `provider::model`（也支持 `provider::*`、`*::*`、`*`），值为 `{input, cacheRead, cacheWrite, output, currency}`；未配置价格的目标成本为 `null`。
- `maxCost`：整轮费用硬闸（默认 0 不限）。运行中按实际回传 token 累计估算成本，达到上限后不再发新请求，目标标 `partial` 并在 `issues` 写明原因。
- `/plan` 返回 `estimatedCost`（按计划输入字符估算 + 输出 maxTokens 上限；未配置价格时为 `null`）；运行结束写入 `run.cost = {currency, mixedCurrency, total, byTarget[], bySuite{}}` 与 `run.summary.cost`。

### 宿主自检（P2）

- `lib/host.js` 统一封装 `llm / webServer / configEditor / attachments / tools / chatTemplate` 探测，缺失服务返回 `null`；`GET /plugins/model-bench/api/doctor` 返回插件/宿主版本、能力探测与启动自检时间。
- `run.pluginVersion` / `run.hostVersion` / `run.hostInfo` / `run.methodologyVersion` 写入运行记录，便于排查宿主升级后的兼容性；`hostVersion` 自 P0-5 起从运行中 DSH 安装包读取（旧记录仍可能是 `unknown`）。
- `mirrorChat`（默认关闭）：宿主提供会话模板接口时在请求前加 system 模板；拿不到时降级为当前探针 prompt，并在 `issues` 明确提示。

## 分数怎么读

- **能力分**：各用例 0–1 分按固定权重加权（历史饱和降权默认关闭），归一化到 0–100；跳过（`skipped`）的用例不计权重。另按难度分档输出 easy / mid / hard 得分率（`capability.byDifficulty`）；探针带 `why` 判分理由与可选 `parts` 分项。
- **速度分（双轨）**：优先取同批次相对排名（同轮 ≥3 个同口径目标，百分位）；否则用历史同口径速度池（最近 20 次、≥8 个样本）兜底；两者都不足时速度分留空，不给 1–2 个目标的噪声分。绝对指标（decode 吞吐、TTFT S/M/L/ZH、ITL、样本数与离散度、95% bootstrap 中位数区间）始终展示。
- **稳定性分**：成功率 60% + JSON 精确率 25% + 优雅收尾 15% − 空回复率 10%，结果限制在 0–100；另附 95% Wilson 区间。
- **综合分 / 等级**：能力 50% + 速度 25% + 稳定性 25%（缺席维度按剩余权重归一）；A ≥ 85、B ≥ 70、C ≥ 55、D < 55。只跑 perf 或 stability 时综合分留空。
- **口径提醒**：当前 `perfProfile = 2026-12-v3`，`capabilityProfile = 2026-12-cap-v6`，`scoreProfile = 2026-12-score-v3`。不同口径的历史数据不混入速度池、饱和题统计或漂移基线。

完整公式、能力分天花板、任务适配推荐与饱和题解释见 [docs/SCORING.md](docs/SCORING.md)。

## 核心评测与进阶分析

核心评分（能力、稳定性、安全、速度、综合/等级）与原始探针、逐题 `caseStats`、性能指标、实际生效档位始终完整记录；任务适配、速度来源、饱和调权、去饱和参考分与漂移都是可重算缓存（`run.advanced` 记录版本、开关与时间）。

| `analysis.*` 开关 | 默认 | 作用 |
|---|---|---|
| `fit` | 开 | 计算任务适配推荐与任务类型排名 |
| `saturationWeights` | 关 | 是否把历史满分率调整后的权重计入能力分与综合分；关闭时仍计算饱和分析，另给出不计入综合分与排名的去饱和参考分 |
| `autoVariance` | 开 | 历史近满分题自动重复采样 2 次取均值 |
| `drift` | 开 | 与上一次同口径运行比较能力分，提示可能的模型漂移 |

- 开关只影响派生指标，不改原始数据；`saturationWeights` 默认关闭，避免能力分随历史样本变化；需要按饱和题调权时可显式开启。
- 旧记录缺少 `run.advanced` 或版本落后时，读取时用已有探针与 `caseStats` 现场补算，不发请求；饱和统计与漂移基线只用同 `capabilityProfile` 的历史。
- 结果页「分析说明」展示开关、速度池样本数与来源、饱和题调整前后权重、去饱和参考分与基础分差值及漂移对比运行。
- P0 加固：速度池只纳入 `done`、`ttftUnstable !== true` 且同 `scoreProfile` 的历史目标；decode 截断/未跑满样本不参与 `decodeTps`；落盘/导出统一脱敏，`privacyMode` 默认 `standard`，可选 `summary-only`（不落原文与工具参数）。

## 结果页看什么

- **总览表**：等级、综合分、能力、速度、稳定性、TTFT S/M/L、decode 吞吐、缓存与突发并发。
- **目标详情**：总览、历史趋势、性能探针、能力探针、安全探针、稳定性探针、异常与说明；长口径说明默认折叠在「口径说明」中。
- **重跑与对比**：失败/未满分探针可单独重跑，重跑记录不进入速度池、漂移基线与饱和统计；同轮多目标可查看各维度和逐探针对比。
- **告警**：能力分较上次同口径变化超过 5 分时提示可能漂移；非预期 `max-tokens` 截断会在结果页给出提示。

## 常用参数

| 参数 | 默认 | 说明 |
|---|---|---|
| `suites` | `perf, capability, stability` | 选择要运行的套件；`security` 只有显式勾选才启用 |
| `repeats` | `3` | 性能探针每档重复次数（1–8）；≥2 时给出 bootstrap 区间 |
| `stabilityRepeats` | `4` | 稳定性 JSON 精确率重复次数（1–20） |
| `burst` | `4` | 突发并发路数（1–8） |
| `effort` | `default` | 思考档位；横比速度时建议固定显式档位 |
| `budgetRequests` | `800` | 整轮共享的请求上限（10–5000），所有目标共用 |
| `longContextChars` | `24000` | 长上下文暗号文档字符数（2000–400000） |
| `capabilityMaxTokens` | `2048` | 声明思考档时能力题与 JSON 重复探针的输出上限 |
| `codeSeed` | 每轮随机 | 能力用例种子；同一值可复跑同一套题面与代码断言 |
| `capabilityVariance` | `false` | 对 `weight ≥ 2` 的头部用例手动重复采样 2 次 |

完整参数表与配置入口见 [docs/PARAMETERS.md](docs/PARAMETERS.md)。

## 常见问题

- **为什么视觉题被跳过？** 模型声明输入模态不含 `image` 时直接跳过、不计权重；未声明时若宿主附件不可用也会记跳过并说明原因。
- **为什么速度分是空的？** 同批次同口径目标不足 3 个，且历史池样本不足 8 个；为避免用 1–2 个样本给出失真排名，此时只展示绝对指标与区间。
- **为什么能力分没满？** 先看目标详情里的失败/未满分探针与判分说明；代码题会运行沙箱断言，工具题需要正确调用工具，严格格式题要求行数与内容同时满足。
- **为什么截断提示出现？** 有探针因输出上限 `max-tokens` 提前结束；可提高 `capabilityMaxTokens` 后重新评测，并查看具体探针。
- **为什么高思考档的安全题/Agent 会空正文或报 `budget-exhausted`？** P0-3 已把安全/Agent/stop/load 的预算按思考档放大，并对空 `max-tokens` 自动 2 倍预算重试一次。仍为空说明上限仍不够：提高 `securityMaxTokens` / `agentMaxTokens` / `capabilityMaxTokens` 后重测；这类探针不再判模型 0 分（整轮 budget invalidating >5% 会 invalid）。
- **为什么结果显示「无效」？** 看页面顶部的可信度面板与失败分类：`infra`（网关/网络/限流/超时）、`config`（鉴权/额度/配置）、`budget`（max-tokens 无正文）或 `unknown`（未归类）都会让整轮 invalid，而不是模型 0 分；分数会被遮罩为 `—`。先按提示检查网关/模型/配置，再点「继续评测并出分」。
- **为什么显示「结果可用，但有保留」？** 常见原因：速度维缺失（`partial-axes`，综合分/等级不含速度）、少量预算截断或运行期错误低于阈值、部分目标未完成、等级待定（CI 跨阈值）、无 A–D 等级（只跑了部分套件）或探索模式。分数仍可参考，但面板会逐条列出限制；三维完整且无这些保留项才是“可信（完整）”。
- **旧记录为什么从 D 变成“不可信”？** 旧版把网关连接失败误判为模型失败；P0-4 会对缺 failureSummary 的旧记录按当前分类器只读重算，结果页用可信度面板遮罩旧 D/0 分。原始 run 文件不被改写；可打开原始运行点「继续评测并出分」修复成绩。
- **`hostVersion` 为什么以前总是 `unknown`、现在是什么？** 旧 `lib/host.js` 只读 `DSH_VERSION`/`DSH_HOST_VERSION`，而 Desktop/CLI 启动不设置这两个变量；P0-5 改为依次读取 `DSH_INSTALL_DIR/package.json`、Electron `resourcesPath/app.asar/...` 与 `execPath` 同目录 `resources` 下的 DSH 安装包（`@deepseek-ai/dsh` 或 `@deepseek-ai/dsh-app-boot`），新 run 会记录 `0.3.0-rc.5` 这类真实版本；无法确认时仍安全回退 `unknown`。旧 run 的 `unknown` 不会被改写。
- **为什么开发依赖突然多了 DSH 适配器包？** 为了跑 P0-5 真实宿主集成测试：`@deepseek-ai/dsh-llm` 与 `@deepseek-ai/dsh-llm-pi-ai` 只是 `devDependencies`，供本地 mock SSE 测试加载真实 `PiAiAdapter`；插件发布后运行时仍是零依赖，不会让用户安装它们。
- **为什么实际请求比原来的 63 多 1 次？** 默认每个目标有 1 个 `preflight` 连通性预检探针/请求；它计入预算、成本与「有效观察」，但不参与任何分数。可用 `preflight:false` 关闭（不建议）。
- **「继续评测并出分」和「仅重跑诊断」有什么区别？** 前者 `resumeOf` 复用成功探针、只重跑失败/未确定/缺失项并合并成正常带等级的新 run；请求/成本/截断只算新增。后者 `retryOf` 只重跑失败探针子集，永远是 `partial`、不出总分/等级，只适合排查单个失败原因；要修复一次失败评测请用“继续评测并出分”。
- **如何复跑同一套题？** 固定 `codeSeed`；代码断言与非代码参数化题面都由该种子决定（非代码题未传/传 0 时按种子 0 生成）。

## 数据与隐私

- 运行记录默认写入 `<DSH_HOME>/model-bench`（可用 `DSH_MODEL_BENCH_ROOT` 改目录）；记录包含每次探针的 token、耗时、输出片段与判定说明，**不包含任何 API Key**。
- HTTP 接口挂在宿主 `webServer` 的 `/plugins/model-bench/api` 前缀下，走宿主登录会话鉴权；不新开端口，不放开匿名访问。
- 代码探针首道防线是 `worker_threads` 独立线程（堆上限 64MB+16MB、墙钟超时后强制 `terminate()`）；worker 内部再用 `node:vm`（无字符串/WASM 编译、null 原型上下文、不注入宿主对象、同步超时 400ms）作为第二道防线。worker 线程不等于进程级安全边界，模型代码仍可能干扰评测结果，**不是运行敌对代码的绝对安全边界**。
- 落盘与导出统一经 `lib/redact.js` 脱敏（Bearer、`sk-`、邮箱、手机号、余额上下文）；`summary-only` 不落模型原文与工具参数。

## 已知限制（Top 6）

1. **渠道 ≠ DSH 路由**：插件按 `provider × model` 逐条评测；同一模型经不同上游 ID 前缀接入时会分别出分，不会自动做多路由聚合。
2. **缓存命中只是观察值**：`cacheReadTokens` / `cacheWriteTokens` 取决于 provider 是否完整回传；显示「未命中」可能是上游没上报，不一定代表没有缓存。
3. **视觉探针依赖宿主附件服务**：附件不可用或图片被拒时记为跳过；模型声明无图像模态时计划阶段即 `calls:0`、不计分，也省 1 次请求。
4. **工具调用是固定桩**：单工具/并行/多轮工具闭环只校验工具名、参数与回灌后的回答；不会执行真实工具（`get_weather` 返回固定天气）。
5. **`stop` 依赖宿主适配器**：当前 `llm-pi-ai` 不支持 `stop` 参数时会标 `skipped` 并说明原因，不算模型失败。
6. **思考档位影响速度**：`default` 不显式传 `reasoningEffort`，不同模型默认档不同；做横向速度比较时请固定显式档位。

完整限制、视觉跳过语义与页面渲染说明见 [docs/METHODOLOGY.md](docs/METHODOLOGY.md)。

## 文档索引

| 文档 | 内容 |
|---|---|
| [CHANGELOG.md](CHANGELOG.md) | 每波变化的摘要：改了什么、口径是否升级、验证结论 |
| [docs/METHODOLOGY.md](docs/METHODOLOGY.md) | 探针设计、代码沙箱、观测指标、语料、输出预算、饱和题/置信度、完整已知限制 |
| [docs/SCORING.md](docs/SCORING.md) | 分数规则、能力分天花板、任务适配映射与排名 |
| [docs/PARAMETERS.md](docs/PARAMETERS.md) | 完整参数表与配置入口 |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | 安装/卸载、前端源码入口、构建命令、离线测试与 CI |
| [docs/FAILURE_CLASSIFICATION.md](docs/FAILURE_CLASSIFICATION.md) | P0 统一失败分类、invalid 语义、连通性预检与熔断、字段与回归测试 |
| [docs/RESUME_AND_RETRY.md](docs/RESUME_AND_RETRY.md) | P0-2 续跑合并（resumeOf）与诊断重跑（retryOf）的规则、增量统计、边界与回归 |
| [docs/OUTPUT_BUDGET.md](docs/OUTPUT_BUDGET.md) | P0-3 输出预算（security/agent/stop/load）、2 倍预算重试、截断语义与已知边界 |
| [docs/RESULT_TRUST.md](docs/RESULT_TRUST.md) | P0-4 结果可信度五态、reasons/basis、分数遮罩、历史徽标、旧记录重算与回归 |
| [docs/REAL_ADAPTER_TESTS.md](docs/REAL_ADAPTER_TESTS.md) | P0-5 真实 `llm-pi-ai` 适配器 + 本地 mock SSE 集成测试：拓扑、7 个场景断言、CI 门禁、hostVersion 修复与边界 |
| [docs/RUNS.md](docs/RUNS.md) | 历史实测记录（按日期与口径归档，不代表当前基线） |
| [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) | 威胁模型：模型输出、上游错误正文、代码沙箱、HTTP 与宿主边界 |
| [docs/schema.md](docs/schema.md) | Run JSON / target / probe 字段说明（P2 精简 schema） |
| [client/README.md](client/README.md) | 浏览器端各源文件的职责与允许依赖 |
