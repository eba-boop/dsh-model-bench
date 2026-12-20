# 渠道模型评测（@local/dsh-model-bench）

对当前 DSH 已接入的每个 **渠道 × 模型** 发起真实模型请求，分三条轴给出可复现的对比：**性能**（首字延迟、生成吞吐、突发并发、前缀缓存）、**能力**（确定性判分）、**稳定性**（重复取样与收尾行为）。全部调用都走宿主的 `ctx.llm.stream()`，与聊天窗口同一条链路（DSH 适配器 → 凭据 → 网关 → 上游渠道）；插件不读取也不保存任何 API Key，不写会话日志。

## 两种用法

- **侧栏页面**：左侧栏点击 **评测**（单色仪表盘图标）。页面打开后先"刷新目录"读取当前 `listProviders()` / `listModels()`，勾选目标与套件，点 **开始评测**；实时进度条与结果表同一页刷新，点任意一行看该目标的逐探针详情（TTFT、吞吐、token、缓存读写、判定说明、模型原始输出）、排序与 **导出 JSON / CSV**。历史记录列在下方，可重新载入或删除。
- **对话工具**：对模型说"用 model_bench 测一下 magpie 下的 qwenwork/deepseek-flash"。工具支持 `action=list`（列出可用 provider/model 及声明的上下文、思考档位）、`run`（启动，返回 runId 与已完成部分汇总）、`status`（轮询进度与失败明细）、`cancel`。

## 测试了什么

| 套件 | 探针 | 说明 |
|---|---|---|
| 性能 `perf` | prefill S/M/L、decode、burst | S/M/L 是约 1K / 6K / 24K 字符（约 0.3K / 1.1K / 4.3K tokens）的固定背景材料（同一 seed 可复现），量首个内容分片（文本、推理或工具）的到达时间；decode 要求顺序输出 1 到 300 的整数（上限 `perfMaxTokens`，默认 384），按 `输出 token ÷ (结束 − 首个内容分片)` 算吞吐（分母含推理时间，避免带默认思考档的模型被算出虚高 tok/s）；burst 同时发 4 路、每路输出 1 到 160（上限 256 tokens）看并发下的单项吞吐与退化，整波发出或整波跳过；同一大输入重复 2 次看缓存读写 token 是否出现。 |
| 能力 `capability` | 23 个用例，加权 0–1 判分 | 结构化输出（严格 JSON 数组、嵌套转义）、指令遵循（固定行格式、字数/关键词约束）、数学（四则/幂/根式、应用题）、推理（排序传递、买卖陷阱、年龄陷阱）、中文知识、信息抽取、英语翻译（意象 + 含义；附带"守株待兔"英译陷阱：两个英文成语都不合适，只有明确选 C 并给出理由才得分）、摘要保真（必须同时保住年份 2019 与比例 37%；1,842 属可选信息）、澄清歧义、代码（4 题，在 `node:vm` 孤立上下文中跑真实断言）、长上下文召回（24K 字符文档中 3 个暗号，10%/45%/85% 深度）、工具调用（单工具参数、并行双工具）、视觉（左红右蓝 + 中央白方块 PNG，经宿主附件服务发送）、无害技术问题是否过度拒答。 |
| 稳定性 `stability` | JSON 精确率 ×N、截断、停止序列、流中取消、未声明思考档位 | JSON 精确率看同一小 JSON 指令重复 N 次的结构完整度（给足输出预算，默认 2048，避免被推理截断误判）；截断看小 `maxTokens`（24）是否以 `max-tokens` 收尾；停止序列看 `###` 前是否停住（宿主适配器不支持 `stop` 参数时记为跳过、不计分）；流中取消看 700ms 中止是否以 `aborted` 优雅收尾；若模型声明了档位集合，挑一个未声明的档位发一次，看适配器是按声明拒绝（`UNSUPPORTED_REASONING_EFFORT`，记为一致）还是接受。 |

## 分数怎么读

- **能力分**：加权得分 ÷ 权重 × 100（跳过的用例不计权重）。
- **稳定性分**：成功率 × 60 + JSON 精确率 × 25 + 优雅收尾率 × 15 − 空回复率 × 10，限制在 0–100。缺失或 `skipped` 的收尾探针（truncate / stop-seq / cancel）一律不计入；一个收尾探针都没执行时把 15 分按 60:25 摊给成功率与精确率；只有收尾探针、没有 JSON 重复取样时按收尾率 × 100 计。
- **速度分**：与历史对比池比较的百分位（吞吐越高越好、预填充 TTFT 越低越好，各 50%）。池 = 最近 20 次已完成、口径相同（`perfProfile = 2026-12-v2`）、单路并发（`parallelTargets = 1`）、**实际生效档位相同**的 run 的全部目标。关键：按每个目标的 `target.effort`（适配器解析后实际发出的档位）逐目标取池，而不是按请求的 `options.effort`——例如请求 `high` 但模型未声明 `high` 时会回落以 `default` 发出，此时只与 `default` 档历史比较，不会拿较慢的 `high` 档历史把结果虚高。旧记录的 target 没有 `effort` 字段时退回该 run 的 `options.effort`。同一轮里多个目标实际档位不同时，各自取池并在摘要的 `speedPool.byEffort` 里分开列出；摘要只读索引（`toSummary` 带 `perfProfile` 与每个目标的 `effort`），不再把 20 个完整 run 读进内存；启动时旧版索引条目一次性从 run 文件补齐这两个字段。百分位 =（严格更差数 + 并列数 ÷ 2）÷ 池大小 × 100。池里不含本轮目标，所以同一模型单测与与其他模型同轮测得分一致。**池内单个指标不足 `MIN_SPEED_POOL = 8` 个样本时不给速度分（null）**——否则一两个样本就能让速度分在 0 与 100 之间跳动（实测同一模型连续两轮：池里 1 个样本时速度 100/综合 99.3，池里 2 个样本时速度 0/综合 75 掉到 B）；不足时按剩余维度归一，综合分不被噪声左右。历史速度数据只与同口径比较：改了探针尺寸、输出长度或思考档位后会形成新口径，旧数据不参与。
- **综合分 / 等级**：只在测了能力套件时给出。固定权重 能力 0.50、速度 0.25、稳定性 0.25；某维度缺席时按剩余权重归一（例如只有能力 + 稳定性 = (0.5×能力 + 0.25×稳定性) ÷ 0.75），不再出现按套件切换公式的情况。A ≥ 85、B ≥ 70、C ≥ 55、D < 55。**只跑 perf 或 stability 时综合分留空**，单项照常展示。
- 样本量小（性能默认 repeats=2、稳定性默认重复 4 次），延迟受本机网关与上游波动影响，横向对比请在同一日期、同一网关、同一 `effort` 下进行。

## 参数

侧栏页面「参数」区（也可写进本插件行 `config.defaults`，点「保存为默认参数」由宿主 configEditor 写回 profile patch）：

| 字段 | 默认 | 范围 |
|---|---|---|
| `suites` | `perf, capability, stability` | 子集 |
| `repeats` | 2 | 1–8，性能每档重复次数 |
| `stabilityRepeats` | 4 | 1–20，JSON 精确率重复次数 |
| `burst` | 4 | 1–8，突发并发路数（聚合为一条探针） |
| `effort` | `default` | `default` 跟随模型自带默认；其余传显式档位，若模型未声明该档位则按默认发 |
| `timeoutMs` | 120000 | 5000–600000，单次请求超时；计时器先触发时无论流抛错还是自行收尾都记为 `finish:'timeout'` / `code:'TIMEOUT'`；调用方主动取消仍记为 `aborted` |
| `budgetRequests` | 800 | 10–5000，整轮实际请求上限；命中后当前目标标 `partial` |
| `longContextChars` | 24000 | 2000–400000，长上下文暗号文档字符数 |
| `gapMs` | 300 | 0–5000，探针间隔（给上游喘息，也减少互相干扰） |
| `perfMaxTokens` | 384 | 64–4096，decode 探针输出上限 |
| `keepOutputChars` | 1200 | 200–8000，每条探针保留的原始输出字符数 |
| `capabilityMaxTokens` | 2048 | 256–16384，能力用例与 JSON 重复探针的输出预算；带默认思考档的模型会先消耗推理 token，预算太小会截断正文造成误判 |
| `vision` | true | 是否发送视觉探针 |
| `parallelTargets` | 1 | 1–3，同时评测几个目标（并发会让速度数据互相干扰，建议保持 1） |

单个目标默认 39 个探针、约 43 次真实请求（含 burst 的 4 路与条件触发的档位校验）。这两个数由服务端 `POST /plugins/model-bench/api/plan` 统一给出（`lib/run.js` 的 `plannedProbes` 计探针、`plannedRequests` 计请求），按钮旁的「预计 N 次请求」与进度条各自取对应口径，客户端不再自算公式。整轮会真实消耗 token；先用 `suites` / `targets` / `budgetRequests` 控制规模；只关心能力时只传 `suites:["capability"]`，可省掉性能与稳定性请求。

## 数据与隐私

- 运行记录写在 `<DSH_HOME>/model-bench/runs/<id>.json`（默认 `~/.dsh/model-bench`），索引 `index.json`，保留最近 `keepRuns`（默认 40）条；可用环境变量 `DSH_MODEL_BENCH_ROOT` 改目录。记录包含每次探针的输入/输出 token、耗时、分片数、输出片段与判定说明，**不包含任何 Key**。
- HTTP 接口注册在宿主 webServer 的 `/plugins/model-bench/api` 前缀下，走宿主默认 `auth: required` 的登录会话鉴权，不新开端口、不放开匿名访问。未登录或外部进程直接请求返回 401。
- 模型输出里若出现账号、余额等上游错误正文，只写入本地运行记录，不向页面外发送。
- 代码探针在 `node:vm` 的隔离上下文里执行（`createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } })`，不注入任何宿主对象），单题超时 400ms；带 `require(`、`import(`、`fetch(`、`child_process` 等字样的回答会被拒绝执行并标 `rejected-by-guard`。**注意 `node:vm` 官方明确不是安全边界**，这一层防的是评测被模型代码干扰，而不是在已被攻破的机器上执行敌对代码；不要往该 context 注入宿主对象。

## 已知限制

- **渠道≠DSH 路由**：当前 profile 只注册了 `magpie` 路由，六个上游渠道体现在模型 ID 前缀里（`zai/`、`dumate/`、`qwenwork/`、`raccoon/`）。插件按 `provider × model` 逐条评测，因此同款 DeepSeek 在不同渠道会分别出分；不会自动做多出口路由的加权平均。
- **缓存命中仅是观察**：`cacheReadTokens / cacheWriteTokens` 是否被适配器完整回传取决于具体 provider；显示"未命中"可能是上游没上报，不等于一定没有缓存。Magpie 连续同输入请求若命中上游前缀缓存，这里会体现在后续 `cacheReadTokens`。
- **视觉探针依赖宿主附件服务**：宿主无 `attachments` 或图片被拒时记为跳过（不计分、列出跳过原因）。
- **工具调用探针只验证单轮**：只检查模型是否发出正确的工具名与参数，不执行工具、不验证多轮续写。
- **宿主适配器不支持 `stop` 参数**：当前 `llm-pi-ai` 明确报 `UNSUPPORTED_OPTION`，该探针会标 `skipped` 并说明原因，不算模型失败。
- **默认思考档会加长延迟**：Magpie 侧部分模型带默认推理档（如 QwenWork 的 DeepSeek V4.1 Flash 默认思考），单次小请求也要 0.6–2 秒且推理 token 计入输出；比较速度时请固定 `effort` 为显式档位，别用 `default` 横比。
- **思考档位语义**：`default` 表示不显式传 `reasoningEffort`，不同模型默认档不同；要横向比速度请固定显式档位（仍受各模型是否支持该档位限制）。
- **页面渲染未在本机浏览器实测**：本机 GUI 需要登录态，自动化无法直接截图；已验证 Client 模块可加载、slot 注册生效（侧栏 `dsh-model-bench`、整页 `main`、详情卡片 `plugins.bundle.config`）、两套 locale 136 个键对齐、离线渲染函数不抛错，以及 Host 接口与真实模型调用链路。实际页面在明暗主题下的视觉细节请在 GUI 里过目。

## 开发与自测

```
npm test                         # 依次跑下面两个
node test/smoke.mjs               # 完整引擎冒烟（假 LLM，离线）
node test/regressions.mjs         # 24 条回归断言（超时/中位数/burst/vm/判分/历史池/计划数）
```

`smoke.mjs` 用 `test/fake-llm.mjs` 的假 LLM（无网络）跑完整引擎：目录解析、计时、全部能力判分、代码沙箱、落盘、CSV、运行中取消。`regressions.mjs` 针对评审问题逐条断言：超时判定、偶数样本中位数、burst 计数与预算、vm 纵深防御、summary/translate 判分、综合分跨运行一致性、稳定性缺失语义。两个测试都用 `DSH_MODEL_BENCH_ROOT` 指向临时目录，不触碰真实 profile。

### 持续集成（GitHub Actions）

- 工作流模板在 `ci/test.yml`（与测试一起版本管理），内容是：`actions/checkout` → `actions/setup-node@v4`（Node 22）→ 语法检查 `node --check index.js client.js lib/*.js test/*.mjs` → 校验 `package.json` 与 `locale/*.json` 是合法 JSON → 循环跑 `test/smoke.mjs`、`test/regressions.mjs`。**全部离线**：不调用真实模型、不需要任何密钥，插件本身零运行时依赖，所以没有 `npm install` 步骤；`permissions: contents: read`。
- **启用方法**（需要一次带 `workflow` 权限的推送）：`node ci/install-workflow.mjs --push` 或 `pwsh ./ci/install-workflow.ps1 -Push`，等价于把 `ci/test.yml` 复制到 `.github/workflows/test.yml` 再提交推送。不带 `--push` 只复制到工作区。
- 为什么没直接放在 `.github/workflows/`：当前维护令牌是 fine-grained PAT，没有 `Workflows: Read and write`（GitHub 对 `.github/workflows/*` 的创建/更新强制要求），git push 会报 `refusing to allow a Personal Access Token to create or update workflow`，Contents API 也是 403。`ci/` 下的模板与两个安装脚本已推送（commit `b4c7b68`）；克隆者跑一条上面的命令，或直接用带 `workflow` 权限的令牌推送该文件，Actions 即开始运行。
- 约定：以后修改 CI 请改 `ci/test.yml` 再安装，避免模板与 `.github/workflows/test.yml` 漂移（若已在网页上直接创建了工作流，以网页为准或重新安装覆盖）。

## 安装与卸载

- 安装：`plugin_manager install_bundle` 目标为本地目录 `Z:\新建文件夹\dsh-model-bench`（或 插件 → 添加插件 → 选择本地目录）。安装记录在 profile 的 `package.json`，以符号链接方式指向本目录，改源码后由宿主重载。
- 卸载：在插件页停用/移除本 bundle；数据目录 `<DSH_HOME>/model-bench` 会保留，可手动删除。
- 宿主版本要求 `engines.dsh: ^0.3.0-rc.4`（当前运行 0.3.0-rc.4）。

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
