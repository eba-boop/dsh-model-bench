# 完整参数表

> 面向需要调参的用户；README 只列最常用项。

## 参数

侧栏页面「参数」区（也可写进本插件行 `config.defaults`，点「保存为默认参数」由宿主 configEditor 写回 profile patch）：

| 字段 | 默认 | 范围 |
|---|---|---|
| `suites` | `perf, capability, stability` | 子集；可选 `security`（默认关闭），四套件全部可选 |
| `repeats` | 3 | 1–8，性能每档重复次数（≥2 时给出 95% bootstrap 中位数区间） |
| `stabilityRepeats` | 4 | 1–20，JSON 精确率重复次数 |
| `burst` | 4 | 1–8，突发并发路数（聚合为一条探针） |
| `effort` | `default` | `default` 跟随模型自带默认；其余传显式档位，若模型未声明该档位则按默认发 |
| `timeoutMs` | 120000 | 5000–600000，单次请求超时；计时器先触发时无论流抛错还是自行收尾都记为 `finish:'timeout'` / `code:'TIMEOUT'`；调用方主动取消仍记为 `aborted` |
| `budgetRequests` | 800 | 10–5000，**整轮共享**的实际请求上限（所有目标共用同一份 `budget.used`，多目标合计不会超过它）；命中后当前目标标 `partial` |
| `longContextChars` | 24000 | 2000–400000，长上下文暗号文档字符数 |
| `gapMs` | 300 | 0–5000，探针间隔（给上游喘息，也减少互相干扰） |
| `perfMaxTokens` | 384 | 64–4096，decode 探针输出上限（页面参数区可调） |
| `keepOutputChars` | 1200 | 200–8000，每条探针保留的原始输出字符数（`privacyMode=summary-only` 时有效值为 0，不落原文） |
| `privacyMode` | `standard` | `standard` / `summary-only`。标准模式对输出原文、错误与工具参数统一脱敏后保存；`summary-only` 只保留分数、判定摘要与统计，探针 `text` 置空、工具参数不落原文。 |
| `capabilityMaxTokens` | 2048 | 256–16384，**仅在模型声明了思考档（`efforts` 非空）时生效**的上限：能力用例取 `max(用例自身 maxTokens, 该值)`、JSON 重复探针取该值（≥256）；未声明思考档的模型用各用例自身的 `maxTokens`（200–500，hard 的 `code-lru` 为 800）与 JSON 的 256，避免对不会推理的模型无谓放大预算（页面参数区可调） |
| `vision` | true | 是否发送视觉探针 |
| `parallelTargets` | 1 | 1–3，同时评测几个目标（并发会让速度数据互相干扰，建议保持 1；页面参数区可调） |
| `codeSeed` | 每轮随机 | 1–2^32−1，能力用例的种子：非代码参数化题面与代码断言都由它决定，同一 `codeSeed` 复现同一套题面与断言；`capabilityCases` 未传或传 0 时，非代码题按种子 0 生成，代码断言沿用默认值 `20261220`；`run` 启动时若未指定则随机生成并写入 `run.options.codeSeed`，便于事后复跑或排查。归一化统一用 `normalizeSeed`：超界值钳制到 2^32−1，不再用 `>>> 0` 回绕。页面参数区有输入框，填 `0` 或留空表示每轮随机。 |
| `retry` | 1 | 0–2，瞬时错误（429 / 5xx / 网络抖动 / socket hang up）自动重试次数；超时、取消、校验类错误不重试。界面「参数」区与 `model_bench` 工具均已暴露。 |
| `capabilityVariance` | false | 能力分方差模式：`weight ≥ 2` 的头部用例重复取 2 次（`score` 取均值，另带 `scores` / `spread` / `scoreRange`，`capability.variance` 汇总）。界面「参数」区与 `model_bench` 工具均已暴露。 |
| `analysis.fit` | true | 是否计算任务适配推荐与任务类型排名。 |
| `analysis.saturationWeights` | false | 是否把按历史满分率调整后的用例权重计入能力分与综合分；关闭时仍做饱和分析并获得 `autoVariance` 名单，另计算不入总分的去饱和参考分。 |
| `analysis.autoVariance` | true | 历史近满分题（满分率 ≥ 80%）是否自动重复采样 2 次取均值；与 `saturationWeights` 独立。 |
| `analysis.drift` | true | 是否与上一次同口径运行比较能力分（差 > 5 提示可能漂移）。 |
| `preset` | null | `quick`（仅 `capability`、`repeats=1`）/ `standard`（默认三套件、`repeats=3`、`stabilityRepeats=4`）/ `deep`（默认三套件、`repeats=3`、`stabilityRepeats=6`、`capabilityVariance=true`）；显式参数优先于预设。 |
| `maxCost` | 0 | 整轮费用硬闸（0=不限）；按 `pricing` 每 1M tokens 单价累计实际/当前估算费用，达到后不再发请求并把目标标为 `partial`。 |
| `pricing` | {} | 价格表：`{"provider::model": {input, cacheRead, cacheWrite, output, currency}}`，支持 `provider::*`、`*::*`、`*` 通配；未配置价格的 target 成本为 `null`。 |
| `loadConcurrency` | 8 | `load` 套件并发路数（1–16）；`loadWaves` 默认 3（1–10）；`load` 默认关闭。 |
| `agentRounds` | 4 | `agent` 套件每个探针最多工具轮次（1–8）；`agent` 默认关闭。 |
| `mirrorChat` | false | 尝试在请求前注入宿主会话模板；宿主未提供模板接口时降级为当前探针 prompt 并在 `issues` 说明。 |

> 配置入口说明：`cordis.patch.yml` 保持 `config: {}`，以上全部选项既可通过插件行 `config.defaults` 持久化（界面「保存为默认参数」走宿主 configEditor 写回），也可在界面「参数」区临时调整或由工具参数传入；`retry`、`capabilityVariance` 无需成为独立顶层插件配置键，`index.js` 的 `normalizeDefaults` 会经 `resolveOptions` 统一归一（默认值来自 `lib/bench.js` 的 `DEFAULT_OPTIONS`，三处一致）。`suites` 为空或缺省时回落到默认三套件（`perf, capability, stability`），`security` 只有显式勾选才启用。插件行配置里另有 `maxConcurrentRuns`（1–4，默认 1，同时运行中的评测数上限，超出时新启动会报错）与 `keepRuns`（1–500，默认 40，历史保留条数）；`autoOpenSidebar` 已移除（客户端从未读取它）。

单个目标在默认参数（`repeats=3`、`stabilityRepeats=4`、`burst=4`）下：**声明了思考档且输入含 image 的模型为 56 个探针 / 约 63 次真实请求**（perf 16/19 + capability 32/36 + stability 8/8，不含 `security`）；未声明任何思考档的模型为 **55 探针 / 62 请求**（少 1 个未声明档位校验探针）；声明为纯文本（`modalities` 不含 `image`）的模型视觉探针标 `skipped:'no-vision-modality'`、计 0 次请求（探针数不变，请求数 −1）；开启能力方差模式或命中自动采样的近满分题会再各加 1 次请求。探针数、请求数与 token 估算都由服务端 `POST /plugins/model-bench/api/plan` 从 `buildPlan` 派生给出（`plannedProbes` / `plannedRequests` / `plannedTokenEstimate`），按钮旁同时显示「预计 N 次请求」与「输入 ≈ / 输出上限 ≈ tokens」，客户端不再自算公式。整轮会真实消耗 token；先用 `suites` / `targets` / `budgetRequests` 控制规模；只关心能力时只传 `suites:["capability"]`，可省掉性能与稳定性请求。显式 `repeats=2` 时为 51/58 计划口径（compliance-benign 迁到 security 后 capability 减少 1 个探针/请求）。
