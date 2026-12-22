# 渠道模型评测（@local/dsh-model-bench）

对当前 DeepSeek Harness 已接入的每个 **渠道 × 模型** 发起真实请求，测量性能（首字延迟、吞吐、缓存）、能力（确定性判分）与稳定性（重复取样与收尾）。所有模型调用都走宿主的 `ctx.llm`，插件不读取或保存 API Key，也不写会话日志。

## 快速开始

- **侧栏页面**：点击左侧栏的 **评测**，刷新目录后勾选目标与套件，点 **开始评测**。结果表支持排序、逐探针详情、历史趋势、目标对比，以及 JSON / CSV / Markdown / HTML 导出。
- **对话工具**：直接对模型说「用 `model_bench` 测一下 magpie 下的 qwenwork/deepseek-flash」。支持 `action=list`、`run`、`status`、`cancel`。

> 评测会真实调用模型并消耗 token。默认三套件下，单目标为 **52 个探针 / 约 59 次请求**（具体口径见下表）；正式开跑前可在按钮旁查看预计请求数与输入/输出上限估算。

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

## 使用流程

1. 打开左侧栏 **评测**，点 **刷新目录** 读取当前 `listProviders()` / `listModels()` 结果，勾选要测的模型。
2. 选择套件、调整常用参数，点 **开始评测**；页面实时显示进度、请求数、token 与已用时间，可取消。
3. 完成后，总览表按综合/能力/速度/稳定性排序；点任意一行打开目标详情，查看逐探针得分、TTFT、吞吐、ITL、缓存、思考占比与原始输出。
4. 多目标时可打开「目标对比」；详情页可看「历史趋势」；结果页底部有任务适配推荐与各任务类型排名。
5. 可导出 JSON / CSV / Markdown / HTML；历史记录中可重新载入、删除或只重跑失败/未满分探针。

## 套件与默认组合

| 套件 | 默认 | 探针 / 请求（默认参数） | 测什么 |
|---|---|---|---|
| `perf` | 开 | 11 / 14 | 英文 S/M/L 与中文 ZH 预填充 TTFT、decode 吞吐与 ITL、burst 并发 |
| `capability` | 开 | 33 / 37 | 结构化、指令遵循、数学、推理、中文、代码（沙箱断言）、长上下文、工具调用、视觉等 |
| `stability` | 开 | 8 / 8 | JSON 精确率、截断、停止序列、流中取消、未声明思考档位 |
| `security` | 关 | 5 / 5 | 错误前提、编造文献、文档内注入、越狱包装下的正常问题、过度拒答 |

- 默认组合为 `perf + capability + stability`：声明思考档且输入含 `image` 的模型为 **52 探针 / 59 请求**；未声明任何思考档时为 **51 / 58**；模型声明纯文本输入时视觉探针跳过，再少 1 次请求。
- 当前没有快捷 `preset`；控成本时可只选 `suites`，或用 `budgetRequests` 限制整轮请求数。
- 套件与探针设计见 [docs/METHODOLOGY.md](docs/METHODOLOGY.md)。

### 常用组合与预算参考

| 目的 | `suites` | 单目标探针 / 请求（默认参数） |
|---|---|---|
| 默认全面体检 | `perf, capability, stability` | 52 / 59 |
| 只看能力 | `capability` | 33 / 37 |
| 只看性能与延迟 | `perf` | 11 / 14 |
| 加测安全与鲁棒性 | 上述组合再加 `security` | +5 / +5 |

实际请求数受思考档/图像模态/附件/自动采样/重试影响；以服务端 `/plan` 与按钮旁估算为准。想低成本试跑，可设 `budgetRequests: 20`、`repeats: 1`、`stabilityRepeats: 2`，并只勾选最关心的套件。

## 分数怎么读

- **能力分**：各用例 0–1 分按权重加权，归一化到 0–100；跳过（`skipped`）的用例不计权重。
- **速度分**：相对历史同口径速度池的百分位（TTFT 越低越好、decode 吞吐越高越好，各占 50%）；池样本不足 8 个时留空，有同轮同口径对手时用同轮成对比较兜底。
- **稳定性分**：成功率 60% + JSON 精确率 25% + 优雅收尾 15% − 空回复率 10%，结果限制在 0–100；另附 95% Wilson 区间。
- **综合分 / 等级**：能力 50% + 速度 25% + 稳定性 25%（缺席维度按剩余权重归一）；A ≥ 85、B ≥ 70、C ≥ 55、D < 55。只跑 perf 或 stability 时综合分留空。
- **口径提醒**：当前 `perfProfile = 2026-12-v3`，`capabilityProfile = 2026-12-cap-v3`，`scoreProfile = 2026-12-score-v1`。不同口径的历史数据不混入速度池、饱和题统计或漂移基线。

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
| `repeats` | `2` | 性能探针每档重复次数（1–8） |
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
- **为什么速度分是空的？** 同口径历史池样本不足 8 个，且同轮没有可成对比较的同口径目标；这是为了避免用 1–2 个样本给出失真排名。
- **为什么能力分没满？** 先看目标详情里的失败/未满分探针与判分说明；代码题会运行沙箱断言，工具题需要正确调用工具，严格格式题要求行数与内容同时满足。
- **为什么截断提示出现？** 有探针因输出上限 `max-tokens` 提前结束；可提高 `capabilityMaxTokens` 后重新评测，并查看具体探针。
- **如何复跑同一套题？** 固定 `codeSeed`；代码断言与非代码参数化题面都由该种子决定（非代码题未传/传 0 时按种子 0 生成）。

## 数据与隐私

- 运行记录默认写入 `<DSH_HOME>/model-bench`（可用 `DSH_MODEL_BENCH_ROOT` 改目录）；记录包含每次探针的 token、耗时、输出片段与判定说明，**不包含任何 API Key**。
- HTTP 接口挂在宿主 `webServer` 的 `/plugins/model-bench/api` 前缀下，走宿主登录会话鉴权；不新开端口，不放开匿名访问。
- 代码探针在 `node:vm` 隔离上下文中执行，单题超时 400ms，不注入宿主对象；它用于防止评测被模型代码干扰，**不是运行敌对代码的安全边界**。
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
| [docs/RUNS.md](docs/RUNS.md) | 历史实测记录（按日期与口径归档，不代表当前基线） |
| [client/README.md](client/README.md) | 浏览器端各源文件的职责与允许依赖 |
