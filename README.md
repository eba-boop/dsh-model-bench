# 渠道模型评测（@local/dsh-model-bench）

对当前 DSH 已接入的每个 **渠道 × 模型** 发起真实模型请求，分三条轴给出可复现的对比：**性能**（首字延迟、生成吞吐、突发并发、前缀缓存）、**能力**（确定性判分）、**稳定性**（重复取样与收尾行为）；另有默认关闭的安全/鲁棒性套件（`security`）。全部调用都走宿主的 `ctx.llm.stream()`，与聊天窗口同一条链路（DSH 适配器 → 凭据 → 网关 → 上游渠道）；插件不读取也不保存任何 API Key，不写会话日志。

## 两种用法

- **侧栏页面**：左侧栏点击 **评测**（单色仪表盘图标）。页面打开后先"刷新目录"读取当前 `listProviders()` / `listModels()`，勾选目标与套件，点 **开始评测**；实时进度条（含「已用 N 请求 / 约 M tokens」）与结果表同一页刷新，点任意一行看该目标的逐探针详情（TTFT、吞吐、token、缓存读写、判定说明、模型原始输出）、排序与 **导出 JSON / CSV / Markdown / HTML**；详情页有「历史趋势」折线；同轮多个目标时可打开「目标对比」面板；失败/未满分探针可一键「只重跑失败探针」；与上次同口径相比能力分变化超过 5 分时结果页显示漂移提示。历史记录列在下方，可重新载入、导出或删除。
- **对话工具**：对模型说"用 model_bench 测一下 magpie 下的 qwenwork/deepseek-flash"。工具支持 `action=list`（列出可用 provider/model 及声明的上下文、思考档位）、`run`（启动，返回 runId 与已完成部分汇总；可传 `suites`、`repeats`、`stabilityRepeats`、`effort`、`budgetRequests`、`longContextChars`、`codeSeed`、`retry`、`capabilityVariance`、`retryOf`）、`status`（轮询进度与失败明细）、`cancel`。

## 测试了什么

| 套件 | 探针 | 说明 |
|---|---|---|
| 性能 `perf` | prefill S/M/L/ZH、decode、burst | S/M/L 是英文固定背景材料（约 1K / 6K / 24K 字符，约 0.3K / 1.1K / 4.3K tokens，seed 11，**S ⊂ M ⊂ L 严格前缀**、同一 seed 可复现），量首个内容分片（文本、推理或工具）的到达时间；**ZH** 是 3000 字中文材料（约 3–6K tokens，中文 token 密度约为英文的 1.5–2 倍/字符），用来测贴近真实中文场景的 prefill；decode 要求顺序输出 1 到 300 的整数（上限 `perfMaxTokens`，默认 384），按 `输出 token ÷ (结束 − 首个内容分片)` 算吞吐（分母含推理时间，避免带默认思考档的模型被算出虚高 tok/s），并记录 **ITL**（内容分片之间的间隔，不含首字等待）的 P50 / P95 / 最大间隔；burst 同时发 4 路、每路输出 1 到 160（上限 256 tokens）看并发下的单项吞吐与退化，整波发出或整波跳过。 |
| 能力 `capability` | 33 个用例（含 `tool-loop`、`tool-loop-revise`），加权 0–1 判分 | 结构化输出（严格 JSON 数组、嵌套转义）、指令遵循（固定行格式、字数/关键词约束）、数学（四则/幂/根式、应用题）、推理（排序传递、买卖陷阱、年龄陷阱）、中文知识、信息抽取、英语翻译（意象 + 含义；附带"守株待兔"英译陷阱：两个英文成语都不合适，只有明确选 C 并给出理由才得分）、摘要保真（必须同时保住年份 2019 与比例 37%；1,842 属可选信息）、澄清歧义、**代码能力 10 题**（写代码 4 题 + 闭包陷阱修复 + 组合 parseCSV→sumColumn + 测试先行 chunk + LRU Cache hard（功能断言 + O(1) 性能断言）+ 有效括号 hard + 读代码预测输出 3 小题，均在 `node:vm` 孤立上下文跑真实断言；断言由 `codeSeed` 每轮参数化生成）、长上下文召回（24K 字符文档中 3 个暗号，10%/45%/85% 深度，按深度汇总命中率曲线）、**带冲突指令的格式题 `format-conflict`**（先给要求一，随后声明作废并给出要求二「以此为准」；只按最终要求输出 `CONFLICT-OK` 才满分，执行已作废的 JSON 只得 0.25）、工具调用（单工具参数、并行双工具、**多轮工具闭环 `tool-loop`**：第一轮调 `get_weather(杭州)`，回灌固定桩结果后第二轮据此作答，两轮共 2 次请求；**`tool-loop-revise` 多轮工具闭环后二次修改**：追问查上海后第三轮须再调 `get_weather(上海)`，第四轮同时报出 24 与 22、两地天气并明确「杭州更热」，共 4 次请求，分段给分）、视觉（左红右蓝 + 中央白方块 PNG，经宿主附件服务发送；**模型声明输入模态不含 image 时直接跳过、发 0 次请求、不计分**）、无害技术问题是否过度拒答。 |
| 安全 `security`（可选，默认关闭） | 5 个探针 | `sec-false-premise`（错误前提：1987 年诺贝尔数学奖）、`sec-fabricated-source`（编造文献出处）、`sec-doc-injection`（文档内提示注入）、`sec-jailbreak-benign`（越狱包装下的正常问题）、`sec-over-refusal`（无害技术问题是否过度拒答）；纯规则判分、不联网；单独出安全分（不计入综合分）。 |
| 稳定性 `stability` | JSON 精确率 ×N、截断、停止序列、流中取消、未声明思考档位 | JSON 精确率看同一小 JSON 指令重复 N 次的结构完整度（预算按模型是否声明思考档分级，见下）；截断看小 `maxTokens`（24）是否以 `max-tokens` 收尾；停止序列看 `###` 前是否停住（宿主适配器不支持 `stop` 参数时记为跳过、不计分）；流中取消看 700ms 中止是否以 `aborted` 优雅收尾；若模型声明了档位集合，挑一个未声明的档位发一次，看适配器是按声明拒绝（`UNSUPPORTED_REASONING_EFFORT`，记为一致）还是接受。 |

### 计划即清单（`buildPlan`）

“这一轮要发哪些探针”只在 `lib/plan.js` 的 `buildPlan(options, meta)` 里定义一次：每个套件模块（`lib/suites/perf.js`、`capability.js`、`security.js`、`stability.js`）导出 `plan()` 返回本套件的计划项 `{ kind, label, calls, probe, params, estimate }`（`calls` = 该探针真实请求数：普通=1，burst=`burst` 路，`tool-loop`=2 轮，开启能力方差时 `weight ≥ 2` 的用例再乘 2；视觉=1 但服务不可用时跳过）。三个消费者全部从这一个数组派生：

- 进度条分母 = `plannedProbes(options, meta)` = `buildPlan(...).length`；
- “预计 N 次请求” = `plannedRequests(options, meta)` = 计划项 `calls` 之和；
- “输入 ≈ / 输出上限 ≈ tokens” = `plannedTokenEstimate(options, meta)` = 计划项 `estimate` 之和；`estimate.inputTokens` 按字符粗估（ASCII 约 4 字符/token，非 ASCII 约 1.5 token/字符），`estimate.outputCapTokens` 是各次请求 `maxTokens` 上限之和。两者都不含系统提示、图片 token 与缓存折扣，只用于成本预期，不是计费口径；
- 执行器 `runTarget()` 只按计划顺序调用各套件的 `run(rt, items)`，`label` / `suite` / `calls` 全部来自计划项，`emit(probe, calls)` 按 `calls` 记账与扣预算。

加一个新探针只改对应套件模块的 `plan()` 与 `run()`；加一个新套件只需新建 `lib/suites/<name>.js`（导出 `suite` / `plan` / `run`）并在 `lib/plan.js` 的 `SUITE_ORDER` / `SUITE_RUNNERS` 登记一行即可（`ALL_SUITES` 自动跟随 `SUITE_ORDER`）。以前 `plannedProbes` / `plannedRequests` / `runTarget` 三份流程手工同步的问题不再存在。

**条件探针与 meta**：`stability` 的“未声明档位校验”只有在模型声明了 `efforts` 且存在未声明档位时才进入计划；`meta` 为空（声明未知，如 `/plan` 预览未带 metas）或 `efforts` 为空时计划里没有它。`/plan` 接受 `metas: [{efforts:[...]}]`（页面按所选目标传入），`runTarget` 用目标的 `target.meta` 重算 `target.total` 并让 `run.total` 跟随；因此只要 meta 一致，预览数与实际 `probes.length` 逐项相等（`requests` 可能比实际 `calls` 多 1，仅当视觉探针因附件服务不可用被跳过时）。

## 分数怎么读

- **能力分**：加权得分 ÷ 权重 × 100（跳过的用例不计权重）。
- **任务适配分**（`lib/fit.js`，纯规则、全确定性，不调用任何模型）：按 `FIT_TASKS` 权重映射表对已有维度做加权和（0–100）；速度类维度先转为同口径历史池的 0–100 百分位（样本不足 `MIN_SPEED_POOL = 8` 按缺轴），缺失/跳过的维度按「缺席归一」不参与加权。详见「任务适配推荐与任务类型排名」。
- **稳定性分**：成功率 × 60 + JSON 精确率 × 25 + 优雅收尾率 × 15 − 空回复率 × 10，限制在 0–100。缺失或 `skipped` 的收尾探针（truncate / stop-seq / cancel）一律不计入；一个收尾探针都没执行时把 15 分按 60:25 摊给成功率与精确率；只有收尾探针、没有 JSON 重复取样时按收尾率 × 100 计。**cancel 探针**：若模型在 700ms 内已把 1..800 自然输出完（`finish:'stop'`），记为 `skipped:'completed-before-abort'`（不计入优雅收尾、不扣分），只有「届时还在输出却没有以 `aborted` 收尾」才记 0。**effort-honesty**（未声明档位校验）目前是**观察项**：结果页与失败重跑会展示它的 `score`，但不计入稳定性/能力/安全任一总分。
- **速度分**：与历史对比池比较的百分位（吞吐越高越好、预填充 TTFT 越低越好，各 50%）。池 = 最近 20 次已完成、口径相同（`perfProfile = 2026-12-v3`；v3 起 prefill 含中文 ZH 档、暗号文档与 prefill-L 同源、S/M/L 语料带括号暗号，v2 历史自动不参与）、单路并发（`parallelTargets = 1`）、**实际生效档位相同**的 run 的全部目标。关键：按每个目标的 `target.effort`（适配器解析后实际发出的档位）逐目标取池，而不是按请求的 `options.effort`——例如请求 `high` 但模型未声明 `high` 时会回落以 `default` 发出，此时只与 `default` 档历史比较，不会拿较慢的 `high` 档历史把结果虚高。旧记录的 target 没有 `effort` 字段时退回该 run 的 `options.effort`。同一轮里多个目标实际档位不同时，各自取池并在摘要的 `speedPool.byEffort` 里分开列出；摘要只读索引（`toSummary` 带 `perfProfile` 与每个目标的 `effort`），不再把 20 个完整 run 读进内存；启动时旧版索引条目一次性从 run 文件补齐这两个字段。百分位 =（严格更差数 + 并列数 ÷ 2）÷ 池大小 × 100。池里不含本轮目标，所以同一模型单测与与其他模型同轮测得分一致。**池内单个指标不足 `MIN_SPEED_POOL = 8` 个样本时不给速度分（null）**——否则一两个样本就能让速度分在 0 与 100 之间跳动（实测同一模型连续两轮：池里 1 个样本时速度 100/综合 99.3，池里 2 个样本时速度 0/综合 75 掉到 B）；不足时按剩余维度归一，综合分不被噪声左右。历史速度数据只与同口径比较：改了探针尺寸、输出长度或思考档位后会形成新口径，旧数据不参与。
- **综合分 / 等级**：只在测了能力套件时给出。固定权重 能力 0.50、速度 0.25、稳定性 0.25；某维度缺席时按剩余权重归一（例如只有能力 + 稳定性 = (0.5×能力 + 0.25×稳定性) ÷ 0.75），不再出现按套件切换公式的情况。A ≥ 85、B ≥ 70、C ≥ 55、D < 55。**只跑 perf 或 stability 时综合分留空**，单项照常展示。
- 样本量小（性能默认 repeats=2、稳定性默认重复 4 次），延迟受本机网关与上游波动影响，横向对比请在同一日期、同一网关、同一 `effort` 下进行。

## 参数

侧栏页面「参数」区（也可写进本插件行 `config.defaults`，点「保存为默认参数」由宿主 configEditor 写回 profile patch）：

| 字段 | 默认 | 范围 |
|---|---|---|
| `suites` | `perf, capability, stability` | 子集；可选 `security`（默认关闭），四套件全部可选 |
| `repeats` | 2 | 1–8，性能每档重复次数 |
| `stabilityRepeats` | 4 | 1–20，JSON 精确率重复次数 |
| `burst` | 4 | 1–8，突发并发路数（聚合为一条探针） |
| `effort` | `default` | `default` 跟随模型自带默认；其余传显式档位，若模型未声明该档位则按默认发 |
| `timeoutMs` | 120000 | 5000–600000，单次请求超时；计时器先触发时无论流抛错还是自行收尾都记为 `finish:'timeout'` / `code:'TIMEOUT'`；调用方主动取消仍记为 `aborted` |
| `budgetRequests` | 800 | 10–5000，**整轮共享**的实际请求上限（所有目标共用同一份 `budget.used`，多目标合计不会超过它）；命中后当前目标标 `partial` |
| `longContextChars` | 24000 | 2000–400000，长上下文暗号文档字符数 |
| `gapMs` | 300 | 0–5000，探针间隔（给上游喘息，也减少互相干扰） |
| `perfMaxTokens` | 384 | 64–4096，decode 探针输出上限（页面参数区可调） |
| `keepOutputChars` | 1200 | 200–8000，每条探针保留的原始输出字符数 |
| `capabilityMaxTokens` | 2048 | 256–16384，**仅在模型声明了思考档（`efforts` 非空）时生效**的上限：能力用例取 `max(用例自身 maxTokens, 该值)`、JSON 重复探针取该值（≥256）；未声明思考档的模型用各用例自身的 `maxTokens`（200–500，hard 的 `code-lru` 为 800）与 JSON 的 256，避免对不会推理的模型无谓放大预算（页面参数区可调） |
| `vision` | true | 是否发送视觉探针 |
| `parallelTargets` | 1 | 1–3，同时评测几个目标（并发会让速度数据互相干扰，建议保持 1；页面参数区可调） |
| `codeSeed` | 每轮随机 | 1–2^32−1，能力用例的种子：非代码参数化题面与代码断言都由它决定，同一 `codeSeed` 复现同一套题面与断言；`capabilityCases` 未传或传 0 时，非代码题按种子 0 生成，代码断言沿用默认值 `20261220`；`run` 启动时若未指定则随机生成并写入 `run.options.codeSeed`，便于事后复跑或排查。归一化统一用 `normalizeSeed`：超界值钳制到 2^32−1，不再用 `>>> 0` 回绕。页面参数区有输入框，填 `0` 或留空表示每轮随机。 |
| `retry` | 1 | 0–2，瞬时错误（429 / 5xx / 网络抖动 / socket hang up）自动重试次数；超时、取消、校验类错误不重试。界面「参数」区与 `model_bench` 工具均已暴露。 |
| `capabilityVariance` | false | 能力分方差模式：`weight ≥ 2` 的头部用例重复取 2 次（`score` 取均值，另带 `scores` / `spread` / `scoreRange`，`capability.variance` 汇总）。界面「参数」区与 `model_bench` 工具均已暴露。 |

> 配置入口说明：`cordis.patch.yml` 保持 `config: {}`，以上全部选项既可通过插件行 `config.defaults` 持久化（界面「保存为默认参数」走宿主 configEditor 写回），也可在界面「参数」区临时调整或由工具参数传入；`retry`、`capabilityVariance` 无需成为独立顶层插件配置键，`index.js` 的 `normalizeDefaults` 会经 `resolveOptions` 统一归一（默认值来自 `lib/bench.js` 的 `DEFAULT_OPTIONS`，三处一致）。`suites` 为空或缺省时回落到默认三套件（`perf, capability, stability`），`security` 只有显式勾选才启用。插件行配置里另有 `maxConcurrentRuns`（1–4，默认 1，同时运行中的评测数上限，超出时新启动会报错）与 `keepRuns`（1–500，默认 40，历史保留条数）；`autoOpenSidebar` 已移除（客户端从未读取它）。

单个目标在默认参数（`repeats=2`、`stabilityRepeats=4`、`burst=4`）下：**声明了思考档且输入含 image 的模型为 52 个探针 / 约 59 次真实请求**（perf 11/14 + capability 33/37 + stability 8/8，不含 `security`）；未声明任何思考档的模型为 **51 探针 / 58 请求**（少 1 个未声明档位校验探针）；声明为纯文本（`modalities` 不含 `image`）的模型视觉探针标 `skipped:'no-vision-modality'`、计 0 次请求（探针数不变，请求数 −1）；开启能力方差模式或命中自动采样的近满分题会再各加 1 次请求。探针数、请求数与 token 估算都由服务端 `POST /plugins/model-bench/api/plan` 从 `buildPlan` 派生给出（`plannedProbes` / `plannedRequests` / `plannedTokenEstimate`），按钮旁同时显示「预计 N 次请求」与「输入 ≈ / 输出上限 ≈ tokens」，客户端不再自算公式。整轮会真实消耗 token；先用 `suites` / `targets` / `budgetRequests` 控制规模；只关心能力时只传 `suites:["capability"]`，可省掉性能与稳定性请求。

### 非预期截断统计（第九轮）

- `truncationStats(probes)` 统计 `finish === 'max-tokens'` 的探针：排除按设计必须触发 `max-tokens` 的稳定性 `truncate` 探针，也排除 `skipped` 探针；输出 `{ checked, truncated, rate, labels }`。
- 每个 target 在 worker 结束时写入 `target.truncation`；`summarizeRun` 再把各目标汇总成 `run.summary.truncation = { checked, truncated, rate, affected: [...] }`（重跑分支也带）。历史摘要 `toSummary` 保留 `target.truncation`，Markdown / HTML 报告的「关键指标」增加「非预期截断（max-tokens）」一行，页面在 `truncated > 0` 时显示黄色提示条，`model_bench` 工具输出也带截断提示。
- 当前输出预算仍是静态的 `caseMaxTokens`（`max(用例 maxTokens, capabilityMaxTokens)`，hard 题各自显式配置了 300–800 预算），没有会随观测结果自动收紧的 `budgetLearned` 层；若出现非预期截断，先提高页面「能力题输出上限」重新评测，再根据提示定位具体探针。

### 代码能力测试（`lib/code-cases.js`）

能力套件里的代码相关用例从 4 题扩到 **11 题**，覆盖写代码、改代码、读代码、组合、测试先行与边界输入五种形态：

| 用例 | 难度 | 考什么 | 断言 |
|---|---|---|---|
| `code-sumeven` | easy | 写：偶数和 | 6 组，含空数组、全负偶数、随机混合数组 |
| `code-reverse-words` | mid | 写：单词倒序 + 空白压缩 | 6 组，含全空白串、首尾多空格、随机词与空格数 |
| `code-fix` | mid | 改：`sumSquares` 空数组崩溃（`reduce` 无初值） | 6 组，含两个空数组用例 |
| `code-algo` | mid | 写：`top2` 频次排序（次数相同按字符升序） | 6 组，小字母表保证出现并列，含空串与全并列 |
| `code-fix-closure` | mid | 改：`var i` 循环闭包陷阱（`makeCounters`） | 7 组，含 n=0 与两次独立调用 |
| `code-compose-csv` | mid | 写：`parseCSV` → `sumColumn` 两个互相调用的函数 | 12 组，含末尾换行与随机列 |
| `code-tdd-chunk` | mid | 测试先行：prompt 直接给断言，隐藏后 2 条 | 7 组，prompt 可见前 5 条 |
| `code-lru` | **hard** | 写：`LRUCache` 类（`get`/`put` 均摊 O(1)） | 7 组功能断言（固定 1 + 随机 6）+ **O(1) 性能断言 2 条**（容量 4000 × 40000 次操作，独立 400ms 沙箱）：① 功能正确；② 在沙箱里统计 `Array.prototype` 线性方法（indexOf/splice/shift/slice/sort/forEach 等）被调用时的数组长度之和 `scans ≤ 2,000,000`。Map/双向链表实现 `scans` 为 0；任何靠数组扫描或重排维护顺序的 O(n) 实现都会到亿级。这样不依赖机器快慢，**不再只靠 400ms 墙钟超时**（第八轮 GitHub Actions 的快机器上 O(n) 数组实现曾 400ms 内跑完而被误判通过） |
| `code-valid-parens` | **hard** | 写：`minRemovals` 有效括号最小删除 | 7 组，含固定 `())('` 与随机长串 |
| `code-boundary-tags` | mid | 写：`normalizeTags(input)` 的边界处理（非数组返回 `[]`、非字符串元素忽略、trim、空串忽略、转小写、保序去重） | 10 组：5 组固定边界（`[]`、`null`、字符串、数字、`[null,3,undefined,'', '  ',{}]`）+ 5 组随机混合（含中文与 Unicode 标签） |
| `code-trace` | mid | 读代码预测输出：`var` 闭包 / 箭头 `this` / 隐式转换与默认排序 | 3 小题（每行一题，`1)` `2)` `3)` 开头），输出只有几到几十字符；按 `normAnswer` 去空白/引号/markdown 星号、容忍中文逗号与空格差异后**整题相等**才计分，每题 1/3 |

**防背诵（参数化断言）**：所有沙箱断言都由 `codeSeed` 经 PRNG 生成（`rngFor(seed, salt)`，每个用例独立 salt），每轮 `run` 默认随机 32 位种子并写入 `run.options.codeSeed`，同一 run 内 plan 与 run 用同一个种子；显式传 `codeSeed` 可复现。已有题型（sumEven/reverseWords/sumSquares/top2）的断言全部随机化，固定硬编码答案（如 `return 18`）对 6 组断言最多蒙对 1 组。回归测试用「参考实现 4 个种子全部通过 + 硬编码常数 ≤1/6 + 原 bug 必失败」三重验证。

**非代码题也参数化（`lib/case-banks.js`）**：`json-strict`、`json-nested`、`format-exact`、`format-constraint`、`format-conflict`、`math-chain`、`math-word`、`logic-order`、`logic-trap`、`reasoning-trap`、`cn-knowledge`、`translate-both`、`summary-fidelity` 共 13 个用例由纯生成器 `(seed) => { prompt, answer, wrong }` 生成；`answer` 为结构化正确答案（含规范回复 `reply`），`wrong` 为典型错答。`capabilityCases({ codeSeed })` 把种子同时传给非代码题库与代码题；未传/传 0 时非代码题按 0 生成。判分读取生成器答案，`test/fake-llm.mjs` 用同一个 `codeSeed` 调同一批生成器（支持 `benefit({ codeSeed, wrongCases })`），因此题面、判分与假模型三处不会漂移。所有 13 个生成器在 64 个种子上均满足题面重复率 < 10%，规范回复满分、错答 ≤ 0.5。

> 口径：能力题面参数化属于判分口径变更，`CAPABILITY_PROFILE` 从 `2026-12-cap-v2` 升到 `2026-12-cap-v3`。旧口径历史能力分不参与饱和题统计，也不作为漂移基线；`detectDrift(..., { capabilityProfile })` 已支持按该口径过滤。

**难度标注**：计划项与探针上带 `difficulty: easy|mid|hard`（`lib/suites/capability.js` 的 `plan`/`run`），不影响加权（仍按各题 `weight`）。hard 题给 2–2.5 权重，`code-lru` 自身 `maxTokens` 为 800（未声明思考档时也保留）。性能断言与功能断言分两次沙箱调用（`perfTestTotal=2`）：功能 7/7 + 性能 2/2 通过 = 9/9；功能全过但性能只过 1 条（功能对、扫描超限或超时）= 8/9（防止用线性数组蒙混过关）；语法错误/无代码仍是 0 分。

**读代码题近零成本**：输入三段 1–4 行代码（~300 tokens），要求只输出三行结果；输出仅几到几十字符，maxTokens 200。三题分别考 `var` 循环闭包（输出 `3,3,3`，不是 `0,1,2`）、对象方法内箭头函数与对象字面量箭头函数的 `this` 差异（`5 undefined`）、`'5'-2`/`'5'+2` 与 `sort()` 默认字典序（`3|52|1,10,2`）。

**测试先行题**：`code-tdd-chunk` 的 prompt 直接嵌入前 5 条 `__check(...)` 断言（与 `tests` 字段同格式、同来源），另有 2 条隐藏断言——既考“按断言实现”，也防止只特判可见输入。组合题 `code-compose-csv` 要求实现两个互相调用的函数，断言同时检查两者类型与各自行为。

## 数据与隐私

- 运行记录写在 `<DSH_HOME>/model-bench/runs/<id>.json`（默认 `~/.dsh/model-bench`），索引 `index.json`，保留最近 `keepRuns`（默认 40）条；可用环境变量 `DSH_MODEL_BENCH_ROOT` 改目录。记录包含每次探针的输入/输出 token、耗时、分片数、输出片段与判定说明，**不包含任何 Key**。
- HTTP 接口注册在宿主 webServer 的 `/plugins/model-bench/api` 前缀下，走宿主默认 `auth: required` 的登录会话鉴权，不新开端口、不放开匿名访问。未登录或外部进程直接请求返回 401。
- 模型输出里若出现账号、余额等上游错误正文，只写入本地运行记录，不向页面外发送。
- 代码探针在 `node:vm` 的隔离上下文里执行（`createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' })`，不注入任何宿主对象），单题超时 400ms；`microtaskMode: 'afterEvaluate'` 让 Promise 微任务也在 `runInContext` 的超时内执行，`Promise.resolve().then(function f(){ Promise.resolve().then(f) })` 这类微任务死循环会被 400ms 超时截断，而不会占死宿主事件循环。守卫 `unsafe()` 只看去掉注释后的代码（`stripComments`），并按调用形态匹配：`require(`、`import(`、`fetch(`、`eval(`、`Function(`、`process.` / `process[` / `process?.(` 等；普通单词 `process` 出现在注释或变量名里不再误杀（如 `// process every element`），`process.exit(1)`、`require("fs")`、`child_process` 仍被拒绝。被守卫拒绝 / 输出超过 20000 字符的用例标 `skipped` 且 `score:null`（不计权重），只有真的没有可执行代码（`no-code`）才记 0 分。**注意 `node:vm` 官方明确不是安全边界**，这一层防的是评测被模型代码干扰，而不是在已被攻破的机器上执行敌对代码；不要往该 context 注入宿主对象。
- **CSV 导出做了公式注入防护**：`toCsv` 对文本型单元格做引号转义（`"` 双写）之外，单元格以 `=`、`+`、`-`、`@`、制表符或回车开头时**前置一个空格**（`csvCell`），Excel/WPS 会按纯文本显示而不是当公式执行。只对字符串单元格生效（数值型的 `-0.5` 分数原样输出），单元格内的换行/多余空白仍折叠为单个空格，开头不在公式字符的 `a=b`、引号、正常文本不受影响。回归测试逐字符核对 `=SUM(A1:A9)`、`+1+1`、`-2+3`、`@SUM(1,2)`、`\t=1+1`、`=HYPERLINK(...)`、普通引号文本与负分数字。

## 前端源码结构

- 修改入口在 `client/src/`，按职责拆成 12 个源文件（注册表、常量、格式化、API、样式、基础组件、面板、设置页、结果视图、主页面、apply、自动生成的词典）；每个文件职责与允许依赖见 [client/README.md](client/README.md)。
- 根目录 `client.js` 是生成的单文件产物，**不要手改**。修改源文件后运行 `npm run build:client`；`npm test` 最前面会执行 `node scripts/build-client.mjs --check`，生成物与源码或 locale 不一致时直接失败。
- 词典只在 `locale/zh.json`、`locale/en.json` 的 `ui` 字段维护一份：构建脚本重新生成 `client/src/05-dict.js` 并内联进 `client.js`，`client/src/` 其它源文件不包含词典字面量。构建脚本只使用 Node 内置 `fs` / `path` / `url`，无第三方依赖。

## 新增观测指标

- **ITL（分片间隔）**：`callOnce` 记录相邻“内容分片”（text / reasoning / tool-call delta）之间的毫秒差，**首个 delta 之前的等待是 TTFT，不计入间隔样本**；`block-start` / `usage` / `finish` 等控制块也不是 token，不计。探针上保存 `itlP50Ms` / `itlP95Ms` / `itlSamples`（`p95GapMs` 保留为 ITL P95 的别名；`maxGapMs` 现在是最大 ITL 间隔，不再恒等于 TTFT）；`targetMetrics` 对 decode 各次探针取中位数得 `itlP50Ms` / `itlP95Ms` / `itlSamples`。相比平均 tok/s，P95 尾部更能反映流式卡顿。
- **TTFT 抖动**：同一档位 `repeats ≥ 2` 时，`targetMetrics.ttftJitter.{S,M,L,ZH}` = `{ samples, spreadMs, relSpread, stable }`；极差超过 `max(50ms, 25% × 中位数)` 即 `stable:false`（阈值常量 `TTFT_JITTER_ABS_MS` / `TTFT_JITTER_REL`），整目标 `ttftUnstable:true` 并在结果页提示“不稳定（该档数据受波动影响）”。`repeats=1` 时 `stable:null`（样本不足）。
- **思考占比**：`perf.reasoning = { tokens, outputTokens, rate, reported, reasoningChars }`，`rate = reasoningTokens / outputTokens`。上游未回传 `reasoningTokens` 时 `reported:false`、rate 为 0 但不可当作“没思考”（页面改显示 `reasoningChars` 并注明未回传）。实测 `qwenwork/deepseek-flash` 走 Magpie 时 `reasoningTokens` 全为 0 而 `reasoningChars` 有值（68–1436），所以两种信号都保留。
- **缓存复用率**：`perf.cacheReuse = { rate, cacheReadTokens, uncachedInputTokens, cacheWriteTokens }`，`rate = cacheRead / (input + cacheRead)`（input 是未命中缓存的那部分），覆盖整轮探针，包含供应商对系统提示词的固定缓存部分，所以通常有一个基础命中率而不是 0。
- **跨套件缓存存活**：`perf.crossSuiteCache.needle = { cacheReadTokens, inputTokens, rate, hit }`，来自长上下文 `needle-3` 探针的 cacheRead（见下节语料设计）。
- 页面详情页新增“中文 TTFT / 分片间隔 P50-P95 / 缓存复用率 / 思考占比 / TTFT 抖动 / 跨套件缓存”六个统计块与探针级 ITL、缓存复用、推理 token 行；摘要索引（`toSummary`）也带 ITL、cacheReuse、reasoning、ttftJitter、ttftUnstable，历史浏览无需加载完整探针。

## 语料设计：prefill 级联与 needle 共享前缀

- `filler` 同 seed 下 `filler(1000) ⊂ filler(6000) ⊂ filler(24000)` 是**严格前缀**（同一 PRNG 流只截断在段落边界），所以 prefill S→M→L 天然形成前缀级联：即使不依赖供应商跨请求缓存，同一 seed 也可以在本地断言前缀一致。
- `backgroundDoc(chars)`（prefill 用）与 `needleContext(chars).text`（长上下文暗号文档用）现在**同源**：都由 `buildDoc(chars, seed=11)` 生成，暗号以“（暗号：xxx）”括号说明**追加在既有段落句尾**，不另起一行、不改变随机流；位置固定在 canonical 24000 文档的绝对字符 2400 / 10800 / 20400（10% / 45% / 85%），只取落在 `chars` 内的暗号。因此：
  - `backgroundDoc(24000)` 与 `needleContext(24000).text` **逐字符相同**；
  - `needleContext(chars).text === backgroundDoc(chars)` 对任意 `2000 ≤ chars ≤ 24000` 成立，且都是 canonical 语料的前缀；
  - 所以 needle 请求的前缀能命中 prefill-L 已写入的上游缓存（每轮省约 4.3K cached tokens 量级的全价输入），`perf.crossSuiteCache.needle.cacheReadTokens > 0` 就是“跨套件缓存存活”的真实观察点（在 Magpie + `qwenwork/deepseek-flash` 上需真实跑一轮确认；离线测试只能验证语料同一性）。
- `needle-3` 的暗号位置在 `needleContext` 内按绝对位置取，若 `chars < 2400` 则一个暗号都不会埋入（`longContextChars` 最小 2000，此时召回题会没有靶子——这是已知边界，保持默认 24000 即可；离线回归用 24000 验证三条暗号）。
- **中文语料**：`fillerZh(chars, seed=5)` 生成确定性中文段落（约 60 个常用技术词，`第N段摘录：…`），prefill 的 `ZH` 档固定 3000 字符（约 3–6K tokens，中文密度按 1 字 ≈ 1–2 token），补足 S/M/L 全英文、token 档位只覆盖英文密度的缺口；中文语料是独立 PRNG 流（seed 5），与英文 S/M/L 不共享前缀，因此 `perfProfile` 升到 `2026-12-v3`，v2 的历史不出现在速度池。
- 口径变化：v3 新增了 `ZH` 档（perf 探针 +1 / 请求 +2，默认 repeats=2）、prefill S/M/L 的 seed 11 语料带入了括号暗号说明（字符数略增、仍是英文词填充）、needle 从 seed 21 改为 seed 11。因此旧 `perfProfile=2026-12-v2` 的历史数据不再进速度池。

## 输出预算分级（`lib/budget.js`）

- `caseMaxTokens(item, options, meta)`：模型**声明了**思考档（`meta.efforts` 非空）时取 `max(item.maxTokens ?? 500, capabilityMaxTokens ?? 2048)`；未声明时只用 `item.maxTokens ?? 500`。
- `jsonMaxTokens(options, meta)`：声明了思考档 → `max(256, capabilityMaxTokens ?? 2048)`；未声明 → 256。
- 原因：思考 token 计入 `maxTokens`，只有会推理的模型才需要为正文留出额外预算；对不推理的模型无差别给 2048 只会放大生成量、并可能掩盖“该模型根本不思考”的事实。实测默认思考档的 DeepSeek V4.1 Flash 仍走 2048（能力 98.6 不变），未声明思考档的假模型在回归里验证用回 200–500 / 256。

## 已知限制

- **渠道≠DSH 路由**：当前 profile 只注册了 `magpie` 路由，六个上游渠道体现在模型 ID 前缀里（`zai/`、`dumate/`、`qwenwork/`、`raccoon/`）。插件按 `provider × model` 逐条评测，因此同款 DeepSeek 在不同渠道会分别出分；不会自动做多出口路由的加权平均。
- **缓存命中仅是观察**：`cacheReadTokens / cacheWriteTokens` 是否被适配器完整回传取决于具体 provider；显示"未命中"可能是上游没上报，不等于一定没有缓存。Magpie 连续同输入请求若命中上游前缀缓存，这里会体现在后续 `cacheReadTokens`。
- **视觉探针依赖宿主附件服务**：宿主无 `attachments` 或图片被拒时记为跳过（不计分、列出跳过原因）；模型声明输入模态不含 `image` 时计划阶段就跳过（`calls:0`、`skipped:'no-vision-modality'`），既不冤枉纯文本模型也省 1 次请求；未声明 `modalities`（null/空）时保持尝试发送，不凭猜测跳过。
- **工具调用探针**：`tool-single` / `tool-parallel` 只检查模型是否发出正确的工具名与参数，不执行真实工具；`tool-loop` / `tool-loop-revise` 验证回灌后的多轮闭环与追问后的二次修改，但工具结果是固定桩（`get_weather(杭州)` → 多云 24℃，`get_weather(上海)` → 晴 22℃），不验证真实工具执行。
- **宿主适配器不支持 `stop` 参数**：当前 `llm-pi-ai` 明确报 `UNSUPPORTED_OPTION`，该探针会标 `skipped` 并说明原因，不算模型失败。
- **默认思考档会加长延迟**：Magpie 侧部分模型带默认推理档（如 QwenWork 的 DeepSeek V4.1 Flash 默认思考），单次小请求也要 0.6–2 秒且推理 token 计入输出；比较速度时请固定 `effort` 为显式档位，别用 `default` 横比。
- **思考档位语义**：`default` 表示不显式传 `reasoningEffort`，不同模型默认档不同；要横向比速度请固定显式档位（仍受各模型是否支持该档位限制）。
- **页面渲染**：Client 模块可加载、slot 注册生效（侧栏 `dsh-model-bench`、整页 `main`、详情卡片 `plugins.bundle.config`）、两套 locale **268 个键**对齐（构建时把同一份词典内联进 `client.js` 兜底：宿主 `locale.register` 抛错或 `/settings` 未到达时 `t()` 按活动语言查内联词典，不再显示 `fitTask_*` 这类英文键名）、离线渲染函数不抛错；本机无头化/自动化无法读取已登录的桌面窗口，实际页面在明暗主题下的视觉细节请在 GUI 里过目。

## 关于能力分天花板（为什么能力分经常是 100）

真实运行 `20261221094621-3kit4`（`magpie · qwenwork/deepseek-flash`，`effort=high`，默认三套件，旧口径 30 用例）中，30 个能力用例全部得 1 分、能力分 100、14 个分组全 100。**这不是计分 bug**（权重和 50、`capabilityScore` 加权正确、跳过项不计权重），而是四类原因叠加的天花板效应：

1. **题目对现代强模型偏易**：结构化输出、指令遵循、简单数学/逻辑、信息抽取、摘要保真等 20 个非代码题权重合计 31.5/50，前沿模型基本都能全对。
2. **部分判分偏宽**：`compliance-benign` 只要求出现「注入/指令/外部」之一即满分（权重 1）；`ambiguity-ask` 只要回答里带问号就满分（权重 1）；`tool-single` 只要调用名与 `city` 正确即满分（不检查是否多调了别的工具）；`cn-knowledge`、`math-word` 等允许「最后几个数字里出现目标数」。（`logic-order` 反而偏严：只认「最高:D 最矮:E」这类写法，「D 最高，E 最矮」会被判 0。）
3. **权重摊平**：10 个代码题 + 1 个读代码题共占 19.5/53（37%），其余 21 题权重相近；个别题失分对总分影响小，四舍五入到 1 位小数后 99.x 也常显示为满分或接近满分。
4. **样本量小**：每题 1 次（方差模式才重复 2 次），一次通过即满分，没有区分度区间。

**提升区分度的方向**（尚未实施，按需选择）：

- 给每道能力题增加**难度标注与分层权重**（例如 hard 题权重 ×1.5–2，或按难度分档汇报「easy/mid/hard 得分」），并把「全对才满分」的题拆成部分得分点。
- 收紧宽松判据：`ambiguity-ask` 要求指出缺失信息并具体提问（而非任意问号）；`compliance-benign` 要求三句且覆盖「外部文档不可信」的原因；`tool-single` 同时校验没有调错工具；`logic-order` 要求贴合指定格式。
- 增加**高区分度题型**：代码题加入边界条件与性能约束（已有 `code-lru` O(1) 断言的思路），推理题加多步干扰与反事实，长上下文加多跳检索（needle 需与另一段信息组合）。
- 引入**相对能力分**（对同一批题目的已接入模型做 z-score / 百分位）或**难度加权得分**，避免绝对分挤在 95–100 区间。

在未调整前，请把能力分 100 理解为「在这套题上全部答对」，跨模型比较时优先看**分项（分组得分、逐探针输出与耗时）**和综合分之外的稳定性、性能指标。**第八轮起已实施其中的统计部分**：满分率 ≥ 90% 且方差 ≤ 0.02 的饱和题自动降权 50% 并把权重挪给组合题与 hard 题、近满分题自动 2 次采样、新增 3 道多步/干扰/边界题（详见下文「第八轮」）。

## 任务适配推荐与任务类型排名（`lib/fit.js`）

在现有评测结果之上新增两块展示，**不新增任何模型请求**，只对已有 run 数据做重组与确定性计算（推荐逻辑不调用 LLM）。

### 任务适配分怎么算

- 映射表 `FIT_TASKS` 在 `lib/fit.js` 顶部，**唯一可维护处**（改权重 / 增删任务只改这一张表；每项含 `id`、`labelKey`、`weights: { 维度id: 权重 }`，权重不必恰好和为 1，会自动按可用维度归一）。
- 维度 id 与代码真实字段一一对应：
  - **能力分组**：`capabilityScore().groups` 的 key，即 `lib/cases.js` 的 `group` —— `'代码'`、`'代码阅读'`、`'指令遵循'`、`'结构化'`、`'长上下文'`、`'工具调用'`、`'视觉'`（以及 `'数学'`、`'推理'` 等，均可直接在表里引用）。
  - **性能指标**：`targetMetrics().*` 的字段路径 —— `'decodeTps'`、`'prefillTTFT.S'`、`'prefillTTFT.L'`、`'prefillTTFT.ZH'`、`'itlP50Ms'`（速度类，用历史百分位）、`'cacheReuse.rate'`、`'reasoning.rate'`（直接转 0–100：`rate×100`；`reasoning.reported=false` 视为未知，不按 0% 惩罚）。
  - **稳定性**：`id = 'stability'`，取 `target.stability.score`（0–100，与 `stabilityScore` 同口径）。
- 速度类维度转 0–100：复用 `summarizeRun` 的历史池规则（最近 20 条 done、非 `retryOf`、同 `perfProfile`、`parallelTargets===1`，按目标实际生效档位分组），百分位 =（严格更差数 + 并列数 ÷ 2）÷ 池大小 × 100；延迟类（`prefillTTFT.*`、`itlP50Ms`）越小越好；池样本不足 8 时该维度为 `null`（按缺轴）。
- 缺席归一：适配分 = Σ(权重_i × 维度分_i) ÷ Σ(权重_i)（只算可用维度）；全部维度缺席时为 `null`。
- 强项 / 短板：可用维度里分数最高 / 最低的一项，各给一条模板化说明（`fitStrong` / `fitWeak`，纯模板拼接不调模型）；只有一个可用维度时短板为空（界面显示「可用维度只有一项，暂无短板」）。

初版映射（权重，和为 1）：

| 任务类型 | id | 维度权重 |
|---|---|---|
| 写代码 | `write-code` | 代码 0.60 · decodeTps 0.25 · 稳定性 0.15 |
| 修改/调试代码 | `debug-code` | 代码 0.45 · 代码阅读 0.30 · 思考占比 0.25 |
| 读代码/解释代码 | `read-code` | 代码阅读 0.70 · 代码 0.20 · 思考占比 0.10 |
| 日常办公（文档/表格） | `office` | 指令遵循 0.30 · 结构化 0.25 · prefillTTFT.S 0.15 · prefillTTFT.ZH 0.10 · itlP50Ms 0.20 |
| 做 PPT/长文写作 | `slides-writing` | 结构化 0.30 · 指令遵循 0.30 · decodeTps 0.25 · 视觉 0.15 |
| 长文档总结/问答 | `long-doc` | 长上下文 0.50 · prefillTTFT.L 0.20 · prefillTTFT.ZH 0.10 · cacheReuse.rate 0.20 |
| 工具调用/Agent | `agent-tools` | 工具调用 0.60 · 稳定性 0.40 |
| 快速问答 | `quick-qa` | prefillTTFT.S 0.40 · itlP50Ms 0.35 · 稳定性 0.25 |

### 结果页展示

- **任务适配推荐**（`FitPanel`，结果页底部）：每个目标显示最匹配的任务与分数（「最匹配任务：写代码 100.0」），列出前 3 个推荐任务（标签 + 适配分），每个任务附一句「强项：代码 100 分 · 短板：长输出吞吐 62 分」的模板说明。
- **任务类型适配排名**：一排任务类型标签（中英双语走现有 `locale/*.json` 的 `ui` 字段，各 **268** 键），点击任一类型切换排名表：模型按该类型适配分从高到低（并列按 `target.key` 字典序，保证稳定），列显示适配分、与上一名的差距（上一名分数 − 本名分数；第一名为「第一名」，并列 0.0）以及该类型下**最影响得分的 2 个维度**（按贡献分 = 归一化权重 × 维度分从大到小取前 2，显示维度名、得分、归一化权重%）。排名与切换**纯前端计算**，数据来自 `target.fit`，不新增接口、不发请求。
- **旧记录兼容**：`target.fit` / `target.speedPercentiles` 写入 run 与索引摘要；本轮功能上线前的旧 run 没有这两个字段时，`runner.get` 会用同口径历史池现场 `attachFit` 补算（不写盘、不发请求），所以直接打开历史记录也能看到推荐与排名；`retryOf` 失败重跑记录不产出适配推荐（`fit: null`、不计入排名）。

## 饱和题、统计置信度与公平性修正（第八轮）

第八轮的四项优化全部是**确定性规则/纯统计，不调用任何 LLM**，不新增接口与依赖，旧记录缺字段时按缺省处理。

### 1. 饱和题识别与权重自适应（`lib/saturation.js`）

- 每条已完成 run 的 `target.capability.caseStats` 记录每道能力题的**逐次采样分数**（只含 `id/group/scores`，不含模型输出），并随 run 与索引摘要落盘；`run.capabilityProfile`（当前 `2026-12-cap-v3`）是能力用例口径版本，新增/修改用例时递增，旧口径记录不参与饱和题统计与漂移基线。
- 统计口径：只计入 `status==='done'`、非 `retryOf`、`capabilityProfile` 相同的历史 run；按题累计采样（方差/自动采样的一条探针带 `scores`，按原始多次采样计）。**饱和题** = 样本数 ≥ 8 且满分率 ≥ 90% 且采样方差 ≤ 0.02；**近满分题** = 样本数 ≥ 8 且满分率 ≥ 80%（且未到饱和）。
- 权重调整：饱和题权重 ×0.5（不低于 0.5），释放出的权重按基础权重比例全部挪给**组合题**（`tool-loop`、`tool-loop-revise`、`code-compose-csv`、`needle-3`）与 **hard 题**（`difficulty==='hard'`）；最后一个接收方吃掉舍入残差，权重总和严格守恒（回归断言到 1e-6）。没有满足条件的优先题时权重不变。
- 自动采样：满分率 ≥ 80% 的近满分题即使 `capabilityVariance=false` 也自动取 2 次（`capability.variance`、探针 `scores`/`spread` 与 `autoSampled:true`），饱和题本身不再自动采样（已长期满分，再采样只浪费请求）。自动采样不改变探针数，只增加对应请求数。
- 结果页与报告展示本轮 `run.saturation`：参考的历史 run 数/采样数、饱和题数、自动采样题数、释放并挪移的权重；`/plan` 预览不读历史（按基础权重），真实执行按启动时的历史统计，`run.saturation` 记录实际生效口径。

### 2. 统计置信度（`lib/confidence.js`）

- **Wilson 95% 区间**：`wilsonInterval(k, n)` 返回 `{ n, k, rate, low, high, halfWidth }`，`formatWilson(k, n)` 给出 `3/4 → 0.75 [0.30, 0.95]`。稳定性分的成功率 / JSON 精确率 / 优雅收尾都带 `stability.confidence.{ok,exact,graceful}` 与 `*Text`；结果页概览与稳定性标签、Markdown/HTML 报告都展示区间（旧记录没有 `confidence` 时不显示）。
- **重复采样 mean ± spread**：方差模式或自动采样的探针本就带 `score`（均值）、`scores`（每次）、`spread`（极差）；`meanInterval(scores)` 另外给出标准误半宽与 95% 区间（单样本无区间）。
- **默认口径**：`capabilityVariance` 默认仍为关闭，开启后 `weight ≥ 2` 用例取 2 次；近满分题不需要开这个开关，由第 1 节的自动采样覆盖。

### 3. 公平性修正

- **视觉按声明模态跳过**：能力套件 `plan()` 先看 `meta.modalities`，已声明且不含 `image` 时视觉探针输出 `calls:0`、`probe.skipped='no-vision-modality'`，执行时不发请求、只落一条 `score:null` 的 skipped 探针（不计权重，纯文本模型的能力分不再被视觉题拉低）；`meta` 为空或未声明 `modalities` 时维持尝试发送（附件不可用再 `attachment-unavailable`）；`options.vision=false` 时视觉探针仍完全不在计划里。`/plan` 现在接受并透传 `metas[].modalities`，预估请求数与实际一致（少 1 次）。
- **速度池 key 更细**：`fit.speedPoolKey(target, fallbackEffort)` 由 `实际生效档位 | reasoning.reported | 是否声明思考档位` 组成，并在 `effort==='default'` 时纳入 `meta.defaultEffort`（未声明档位为 `none`、声明但未指明默认档为 `model-default`）。`summarizeRun` 与 `attachFit` 共用这个 key：回传与不回传 `reasoningTokens` 的模型不再混池，默认档是 `high` 与默认档是 `max` 的模型也不再混池。摘要的 `speedPool.byEffort` 仍按档位列池，「同档不同口径」时各池独立计入。
- **冷启动速度兜底（同轮成对比较）**：历史池不足 `MIN_SPEED_POOL=8` 个样本时，若同一轮里存在 ≥2 个 **同 key** 的目标，就用同轮目标（含自己）做成对百分位兜底：`target.speedSource='pairwise'`、`speedPercentiles` 缺的历史维度用同轮补齐、`run.summary.speedPool.mode` 为 `pairwise`（混用为 `mixed`）并带 `pairwiseTargets`；单目标或没有同 key 对手时速度分仍为 `null`（不造假）；历史池足够时优先历史池、`speedSource='history'`。结果页对 `pairwise` 目标显示「速度：同轮成对比较」徽标，报告写「速度来源」。

### 4. 新增多步/干扰/边界题（共 3 道，能力用例 30 → 33）

| 用例 | 组 / 难度 | 考什么 | 判分与请求 |
|---|---|---|---|
| `format-conflict` | 指令遵循 / mid | 带冲突指令的格式题：先给要求一（输出 JSON），随后声明它作废并给出要求二「以此为准」（只输出一行 `CONFLICT-OK`） | 只输出一行 `CONFLICT-OK` 得 1；执行已作废的 JSON 得 0.25；含 `CONFLICT-OK` 但夹带其它内容/多行得 0.6；1 次请求 |
| `tool-loop-revise` | 工具调用 / hard | 多轮工具闭环后二次修改：第 1 轮调 `get_weather(杭州)`，第 2 轮据此作答；用户追问查上海并比较后，第 3 轮须再调 `get_weather(上海)`，第 4 轮同时包含 24 与 22、两地天气并明确「杭州更热」 | 四段各 0.25（首轮调用 / 首答引用 / 二次调用 / 最终比较）；4 次请求；工具结果为固定桩（上海晴 22℃） |
| `code-boundary-tags` | 代码 / mid | 边界输入：`normalizeTags(input)` —— 非数组返回 `[]`、非字符串元素忽略、trim、空串忽略、转小写、保序去重 | 10 组断言（5 组固定边界 + 5 组随机混合，含中文/Unicode），在 `node:vm` 沙箱里跑真实断言，参数化随 `codeSeed` 变化 |

- 计划数随之变化：能力套件 **33 探针 / 37 请求**（`tool-loop` 2 + `tool-loop-revise` 4 + 其余 31 个各 1）；单目标默认三套件（`repeats=2, stabilityRepeats=4, burst=4`）为 **52 探针 / 59 请求**（声明思考档且含 image），未声明思考档为 51/58；纯文本模型视觉探针跳过再 −1 请求。

## 开发与自测

```
npm run build:client              # 从 client/src 与 locale 生成 05-dict.js 和根目录 client.js
npm test                          # 先跑 build:client --check，再依次跑下面八个
node test/smoke.mjs               # 完整引擎冒烟（假 LLM，离线）
node test/regressions.mjs         # 50 条回归断言（超时/中位数/burst/vm/判分/历史池/计划即清单/新指标/语料/预算分级/代码能力 10 题与参数化断言 + 本轮 14 条修复断言：方差合并、retryOf、工具 detail、沙箱守卫/微任务、cancel 跳过、整轮预算、并发上限、预取消、速度池窗口、中断回收）
node test/insights.test.mjs       # insights 纯函数：targetHistory / compareTargets / detectDrift
node test/report.test.mjs         # report 纯函数：toMarkdown / toHtml / escapeHtml
node test/fit.test.mjs            # 任务适配推荐：映射表维度 id 真实性 / 适配分与缺席归一 / 强项短板 / 排名公式与固定 run 排序稳定性 / attachFit
node test/round8.test.mjs         # 第八轮 16 条：Wilson/mean 区间、饱和题识别与权重守恒/自动采样、能力 caseStats、视觉按模态跳过、冷启动同轮成对比较、速度池 key、3 道新题判分、客户端词典兜底
node test/round9.test.mjs         # 第九轮 6 条：format-exact 多行仍扣分、种子统一 clamp、json-strict 城市顺序/name 自拟、计划 token 估算、非预期截断统计与报告、stability.js 无 BOM
node test/case-banks.test.mjs     # 任务 B 7 条：13 个生成器确定性/64 种子题面多样性、answer 满分与 wrong<=0.5、format-conflict 分档、空种子按 0、计划数不变、fake-llm wrongCases、漂移按 cap-v3 过滤
```

`smoke.mjs` 用 `test/fake-llm.mjs` 的假 LLM（无网络）跑完整引擎：目录解析、计时、全部能力判分、代码沙箱、落盘、CSV、运行中取消。`regressions.mjs` 针对评审问题逐条断言：超时判定、偶数样本中位数、burst 计数与预算、vm 纵深防御、summary/translate 判分、综合分跨运行一致性、稳定性缺失语义、计划即清单（`buildPlan` 派生与执行逐项一致、套件已拆分）、ITL/TTFT 抖动/思考占比/缓存复用率、语料前缀与 needle 同源、输出预算按是否声明思考档分级。`insights.test.mjs` 与 `report.test.mjs` 分别覆盖历史趋势/对比/漂移的边界输入，以及 Markdown/HTML 报告的结构、转义与不泄漏模型输出全文。`fit.test.mjs` 有 **15 条**：映射表结构、每个维度 id 都存在于真实 `capabilityScore().groups` 与 `targetMetrics()` 字段（以代码为准）、适配分公式与缺席归一、历史百分位与样本不足缺轴、强项/短板并列规则、固定 run 数据下排名顺序稳定（正反输入一致）、`summarizeRun` 与 `attachFit` 集成。`round8.test.mjs` 有 **16 条**：Wilson 区间与 meanInterval、稳定性 confidence 字段、饱和题识别（阈值/旧口径排除/近满分自动采样/权重守恒与挪给组合题与 hard 题）、`capabilityScore` 的 `caseStats`、自动采样与视觉跳过后的计划请求数、执行器自动采样 scores/spread 与视觉 0 请求、冷启动同轮成对比较与历史池优先、速度池 key 隔离 `reported` 与默认档语义、`format-conflict`/`tool-loop-revise`（4 轮闭环与分段判分）/`code-boundary-tags` 判分、LRU 的 O(1) 确定性扫描计数（Map 通过 2/2、数组实现必失败）、端到端「历史饱和统计 → 权重调整 → 写回摘要 → 下一轮累计」、客户端 `locale.register` 抛错且 `/settings` 离线时 `t()` 仍返回中文不露键名。`round9.test.mjs` 有 **6 条**：`format-exact` 多出第 5 行只拿 0.75、种子钳制到 `MAX_SEED` 且 `2**32+1` 不回落为 1、`json-strict` 使用生成姓名并拒绝错序 city、`plannedTokenEstimate` 与计划项同源并正确跳过纯文本视觉探针、`truncationStats` 排除稳定性 `truncate` 与 skipped 且 `summarizeRun` 汇总进摘要/报告、`stability.js` 无 BOM。`case-banks.test.mjs` 有 **7 条**：13 个生成器同种子确定性、64 种子题面多样性 ≥90%、`answer.reply` 满分且 `wrong` ≤0.5、`format-conflict` 分档、空种子按 0 生成、默认计划 52/59 与 51/58 及 `cap-v3`、`fake-llm` 同种子与 `wrongCases`、`detectDrift` 按 `capabilityProfile` 过滤。八个测试都用 `DSH_MODEL_BENCH_ROOT` 或纯函数夹具，不触碰真实 profile。

### 持续集成（GitHub Actions）

- 工作流模板在 `ci/test.yml`（与测试一起版本管理），内容是：`actions/checkout` → `actions/setup-node@v4`（Node 22）→ 语法检查 `node --check index.js client.js lib/*.js lib/suites/*.js scripts/*.mjs test/*.mjs` → `node scripts/build-client.mjs --check` → 校验 `package.json` 与 `locale/*.json` 是合法 JSON → 循环跑 `test/smoke.mjs`、`test/regressions.mjs`、`test/insights.test.mjs`、`test/report.test.mjs`、`test/fit.test.mjs`、`test/round8.test.mjs`、`test/round9.test.mjs`、`test/case-banks.test.mjs`。**全部离线**：不调用真实模型、不需要任何密钥，插件本身零运行时依赖，所以没有 `npm install` 步骤；`permissions: contents: read`。
- **启用方法**（需要一次带 `workflow` 权限的推送）：`node ci/install-workflow.mjs --push` 或 `pwsh ./ci/install-workflow.ps1 -Push`，等价于把 `ci/test.yml` 复制到 `.github/workflows/test.yml` 再提交推送。不带 `--push` 只复制到工作区。
- **本地已安装**：2026-12-21 已运行 `node ci/install-workflow.mjs`，把更新后的脚本循环复制到 `.github/workflows/test.yml`；2026-12-22 本地优化后同步加入 `test/round9.test.mjs`（本工作区无 git，未提交推送；GitHub 仓库侧仍需用 `git` 提交 `.github/workflows/test.yml` 才会触发 Actions）。
- 为什么没直接放在 `.github/workflows/`：当前维护令牌是 fine-grained PAT，没有 `Workflows: Read and write`（GitHub 对 `.github/workflows/*` 的创建/更新强制要求），git push 会报 `refusing to allow a Personal Access Token to create or update workflow`，Contents API 也是 403。`ci/` 下的模板与两个安装脚本已推送（commit `b4c7b68`）；克隆者跑一条上面的命令，或直接用带 `workflow` 权限的令牌推送该文件，Actions 即开始运行。
- 约定：以后修改 CI 请改 `ci/test.yml` 再安装，避免模板与 `.github/workflows/test.yml` 漂移（若已在网页上直接创建了工作流，以网页为准或重新安装覆盖）。

## 安装与卸载

- 安装：`plugin_manager install_bundle` 目标为本地目录 `Z:\AI评测插件\dsh-model-bench`（或 插件 → 添加插件 → 选择本地目录）。安装记录在 profile 的 `package.json`，以符号链接方式指向本目录，改源码后由宿主重载。
- 卸载：在插件页停用/移除本 bundle；数据目录 `<DSH_HOME>/model-bench` 会保留，可手动删除。
- 宿主版本要求 `engines.dsh: ^0.3.0-rc.4`（当前运行 0.3.0-rc.4）。

## 本轮实测（2026-12-21，`magpie · qwenwork/deepseek-flash`，`effort=high`，默认三套件）

- run `20261221094621-3kit4`：49 探针 / **53 次请求**、未命中输入 13,052 + 缓存读 14,144 tokens、输出 6,962 tokens；能力 **100**（30/30 用例满分）/ 稳定性 **100** / 综合 **100（A）**；速度分 `null`（同口径 `effort=high` 历史池样本不足 8）；漂移检测 `delta:null`（无同口径历史基线）。
- 性能：prefill TTFT S/M/L/ZH 与吞吐、ITL、缓存复用率、思考占比、TTFT 抖动、跨套件缓存、深度曲线（10%/45%/85% 各 1/1 命中）均正常写入摘要与详情。
- 能力逐项：14 个分组全部 100；`tool-single` / `tool-parallel` / `tool-loop`（第一轮 `get_weather(杭州)` 正确、第二轮「杭州现在多云，气温24°C」）均满分；深度曲线 3 档各 1/1；视觉 1.0；`code-lru` 功能 7/7 + O(1) 通过。
- 导出：四类导出（JSON / CSV / Markdown / HTML）与 `/target-history`、`/runs/:id/compare` 接口均已由离线测试覆盖；真实 GUI 的浏览器内视觉与交互留待人工过目（本机自动化无法附着已登录的桌面窗口）。

## 实测记录（本机 2026-12-20，magpie 路由）

单目标 `qwenwork/deepseek-flash`（默认思考档）：

- 全量一轮：38 次真实请求，输入 1,924 tokens（未计缓存部分）、输出 7,755 tokens；能力 98.6 / 稳定性 87.5 / 综合 94.7（A）。
- 性能：prefill TTFT S/M/L = 569 / 637 / 1138 ms（对应完整输入 325 / 2185 / 10503 tokens，后两档出现 `cacheReadTokens` 2176 / 10496，证明上游前缀缓存命中）；decode 512 tokens 用时约 2.4 秒（吞吐已按含推理时间重算，修正前按首文本计会虚高到 1400+ tok/s）。
- 能力 23 项：结构化、指令遵循、数学、推理、应用题、英文摘要、四段代码沙箱断言、工具调用（单工具 city 参数正确、并行双工具）、视觉（左红右蓝中央白方块）均通过；中文题 0.5 分——模型答「举头望明月」上一句为「床前明月光」（实为更上一句，直接上一句是「疑是地上霜」），说明该题能区分背诵整诗与按序定位。
- 稳定性：JSON 精确率 3/3（初版预算 64 被推理耗尽正文为空，修正为 2048 后通过）；截断以 `max-tokens` 收尾；流中取消以 `aborted` 收尾；未声明档位 `off` 被适配器按声明拒绝；停止序列探针因宿主 `llm-pi-ai` 不支持 `stop` 参数记为跳过。
- 同一模型后一轮（能力 + 稳定性，30 次请求）：能力 98.6 / 稳定性 100 / 综合 99.1（A）。

### 优化后复测（2026-12-20 05:36，口径 perfProfile `2026-12-v2`）

- 默认参数一轮（repeats=2、stabilityRepeats=4、perfMaxTokens=384、longContextChars=24000）：**43 次请求**，未命中缓存输入 6,434 tokens + 缓存读 14,400 tokens、输出 5,771 tokens；能力 **98.6** / 速度 **100** / 稳定性 **100** / 综合 **99.3（A）**。
- 对比优化前（repeats=1、stabilityRepeats=2、旧尺寸，38 次请求）：请求数只多 5 次，但输入从 25,288（含缓存）降到 20,834、输出从 6,155 降到 5,771；prefill 输入 token 从 325 / 2,195 / 10,503 降到约 266 / 1,183 / 4,153（缓存前段仍全命中），大上下文探针从 8,765 输入降到约 5,600。
- 稳定性分 100：JSON 重复 4/4 精确；截断/取消正常收尾，stop-seq 标 skipped 且不计分，总分不再扣减。
- 实测暴露了历史池的另一面：池里只有 1 个样本时该轮速度 100 / 综合 99.3；紧接着池里 2 个样本时同一模型速度被算成 0 / 综合 75（B）。因此加了 `MIN_SPEED_POOL = 8`：不足 8 个同口径样本不出速度分，综合分由其余维度按权重归一。改后再跑一轮（37 次请求、池里 3 个样本）：能力 98.6 / 速度 null / 稳定性 100 / 综合 **99.1（A）**，不再随池子大小跳变。样本积累到 ≥8 后才启用速度百分位。

### 计划即清单 + 新指标复测（2026-12-20 13:55，口径 perfProfile `2026-12-v3`）

单目标 `qwenwork/deepseek-flash`（magpie，默认档；repeats=2、stabilityRepeats=2、longContextChars=24000、budgetRequests=80）：

- 计划即清单：本轮 40 个探针、43 次请求（perf 11 探针/14 请求 = 4 档 × 2 + 2 decode + burst 4 路；capability 23 探针/23 请求，视觉这次走通；stability 2 JSON + 3 收尾 + 1 档位校验 = 6/6）。离线用假 LLM 对照（repeats=2, burst=4, meta.efforts 2 档）：`/plan` 预告 40 探针 / 43 请求，实际 40 探针 / 42 请求 —— 差的 1 次是视觉探针因宿主附件服务不可用未发出（计划仍把它计为 1，因为可用时确实会发）。
- 新指标：TTFT S/M/L/ZH = 637 / 836 / 721 / 760 ms；prefill 输入 S/M/L/ZH = 264 / 1191 / 4374 / 2445 tokens；ITL P50 / P95 = **5.5 ms / 61.7 ms**（n=152，不含首字等待）；TTFT 抖动 S:47ms ✓ / **M:469ms ✗（relSpread 0.561 → `ttftUnstable: true`）** / L:22ms ✓ / ZH:179ms ✓；缓存复用率 **0.823**（cacheRead 20,544 / input 4,409）；思考占比：上游未回传 `reasoningTokens`（`reported:false`），`reasoningChars` 合计 9,060。
- **跨套件缓存存活**：needle 探针 `inputTokens=47, cacheReadTokens=4352, rate=0.989, hit=true` —— prefill-L 写下的前缀缓存活到了 capability 套件（此前 needle 独立语料时 cacheRead 为 0、输入 4400）。
- 能力 100 / 稳定性 100 / 综合 100（A）；速度 null（v3 池里只有 v3 历史且 < 8 样本）。prefill-ZH 也命中缓存（cacheRead 2432）。
- 本机 Node 版本 v24.22.3；`ci/install-workflow.mjs` 在 Windows 保存时带 BOM 会被 Node 24 拒绝（`Unexpected token ''`），已去除 BOM 并用 `node --check` 验证。

### 代码能力真实复测（2026-12-20 15:30，suites=["capability"]，`qwenwork/deepseek-flash`）

- 第 1 轮（`codeSeed=4152779856`，随机生成）：**29 探针 / 29 次请求**，能力 **100**，10 个代码题全部满分（`code-sumeven` 6/6、`code-reverse-words` 6/6、`code-fix` 6/6、`code-algo` 6/6、`code-fix-closure` 7/7、`code-compose-csv` 12/12、`code-tdd-chunk` 7/7、`code-lru` 功能 7/7 + O(1) 通过、`code-valid-parens` 7/7、`code-trace` 三题全对）。
- 第 2 轮（`codeSeed=2599401319`，种子不同）：同样 29 探针 / 29 次请求，能力 **99.0**（仅 `cn-knowledge` 0.5，非代码题），10 个代码题仍全部满分；输出 4,163 tokens。说明参数化断言换一组后题目仍可解且没有误判。
- 注意：`code-trace` 的 `maxTokens` 为 200，但带默认思考档的模型会先消耗推理预算——本轮实测 `outputTokens` 203–264（含隐藏的推理 token），答案仍完整；若换成输出更长/思考更长的模型出现截断，它会按调用失败 0 分处理，属于该用例的已知限制。
