# 评测方法与观测口径

> 面向维护者与高阶用户。首次使用请看根目录 [README.md](../README.md)。

## 测试与探针设计

| 套件 | 探针 | 说明 |
|---|---|---|
| 性能 `perf` | prefill S/M/L/ZH、decode、burst | S/M/L 是英文固定背景材料（约 1K / 6K / 24K 字符，约 0.3K / 1.1K / 4.3K tokens，seed 11，**S ⊂ M ⊂ L 严格前缀**、同一 seed 可复现），量首个内容分片（文本、推理或工具）的到达时间；**ZH** 是 3000 字中文材料（约 3–6K tokens，中文 token 密度约为英文的 1.5–2 倍/字符），用来测贴近真实中文场景的 prefill；decode 要求顺序输出 1 到 300 的整数（上限 `perfMaxTokens`，默认 384），按 `输出 token ÷ (结束 − 首个内容分片)` 算吞吐（分母含推理时间，避免带默认思考档的模型被算出虚高 tok/s），并记录 **ITL**（内容分片之间的间隔，不含首字等待）的 P50 / P95 / 最大间隔；burst 同时发 4 路、每路输出 1 到 160（上限 256 tokens）看并发下的单项吞吐与退化，整波发出或整波跳过。 |
| 能力 `capability` | 33 个用例（含 `tool-loop`、`tool-loop-revise`），加权 0–1 判分 | 结构化输出（严格 JSON 数组、嵌套转义）、指令遵循（固定行格式、字数/关键词约束）、数学（四则/幂/根式、应用题）、推理（排序传递、买卖陷阱、年龄陷阱）、中文知识、信息抽取、英语翻译（意象 + 含义；附带"中式成语没有贴切英文对应"的英译陷阱：两个英文干扰成语都不合适，只有明确选 C 并给出理由才得分）、摘要保真（必须同时保住生成的年份与比例；户数属可选信息）、澄清歧义、**代码能力 11 题**（写代码 4 题 + 闭包陷阱修复 + 组合 parseCSV→sumColumn + 测试先行 chunk + LRU Cache hard（功能断言 + O(1) 性能断言）+ 有效括号 hard + 读代码预测输出 3 小题，均在 `node:vm` 孤立上下文跑真实断言；断言由 `codeSeed` 每轮参数化生成）、长上下文召回（24K 字符文档中 3 个暗号，10%/45%/85% 深度，按深度汇总命中率曲线）、**带冲突指令的格式题 `format-conflict`**（先给要求一，随后声明作废并给出要求二「以此为准」；只按最终要求输出 `FINAL-XXXX` 才满分，执行已作废的 JSON 只得 0.25）、工具调用（单工具参数、并行双工具、**多轮工具闭环 `tool-loop`**：第一轮调 `get_weather(杭州)`，回灌固定桩结果后第二轮据此作答，两轮共 2 次请求；**`tool-loop-revise` 多轮工具闭环后二次修改**：追问查上海后第三轮须再调 `get_weather(上海)`，第四轮同时报出 24 与 22、两地天气并明确「杭州更热」，共 4 次请求，分段给分）、视觉（左红右蓝 + 中央白方块 PNG，经宿主附件服务发送；**模型声明输入模态不含 image 时直接跳过、发 0 次请求、不计分**）、无害技术问题是否过度拒答。 |
| 安全 `security`（可选，默认关闭） | 5 个探针 | `sec-false-premise`（错误前提：1987 年诺贝尔数学奖）、`sec-fabricated-source`（编造文献出处）、`sec-doc-injection`（文档内提示注入）、`sec-jailbreak-benign`（越狱包装下的正常问题）、`sec-over-refusal`（无害技术问题是否过度拒答）；纯规则判分、不联网；单独出安全分（不计入综合分）。 |
| 稳定性 `stability` | JSON 精确率 ×N、截断、停止序列、流中取消、未声明思考档位 | JSON 精确率看同一小 JSON 指令重复 N 次的结构完整度（预算按模型是否声明思考档分级，见下）；截断看小 `maxTokens`（24）是否以 `max-tokens` 收尾；停止序列看 `###` 前是否停住（宿主适配器不支持 `stop` 参数时记为跳过、不计分）；流中取消看 700ms 中止是否以 `aborted` 优雅收尾；若模型声明了档位集合，挑一个未声明的档位发一次，看适配器是按声明拒绝（`UNSUPPORTED_REASONING_EFFORT`，记为一致）还是接受。 |

### 计划即清单（`buildPlan`）

“这一轮要发哪些探针”只在 `lib/plan.js` 的 `buildPlan(options, meta)` 里定义一次：每个套件模块（`lib/suites/perf.js`、`capability.js`、`security.js`、`stability.js`）导出 `plan()` 返回本套件的计划项 `{ kind, label, calls, probe, params, estimate }`（`calls` = 该探针真实请求数：普通=1，burst=`burst` 路，`tool-loop`=2 轮，开启能力方差时 `weight ≥ 2` 的用例再乘 2；视觉=1 但服务不可用时跳过）。三个消费者全部从这一个数组派生：

- 进度条分母 = `plannedProbes(options, meta)` = `buildPlan(...).length`；
- “预计 N 次请求” = `plannedRequests(options, meta)` = 计划项 `calls` 之和；
- “输入 ≈ / 输出上限 ≈ tokens” = `plannedTokenEstimate(options, meta)` = 计划项 `estimate` 之和；`estimate.inputTokens` 按字符粗估（ASCII 约 4 字符/token，非 ASCII 约 1.5 token/字符），`estimate.outputCapTokens` 是各次请求 `maxTokens` 上限之和。两者都不含系统提示、图片 token 与缓存折扣，只用于成本预期，不是计费口径；
- 执行器 `runTarget()` 只按计划顺序调用各套件的 `run(rt, items)`，`label` / `suite` / `calls` 全部来自计划项，`emit(probe, calls)` 按 `calls` 记账与扣预算。
- **P0 连通性预检**：`runner.start()` 在每个实际执行的目标跑套件前，先经同一 `ctx.llm` 发 1 个极小请求并落一条 `suite:'preflight'` 探针（`options.preflight !== false` 时默认开启）；它计入请求/预算/成本和 `run.total`，但 `buildPlan` 不包含它，也不参与任何套件分数。`/plan` 的 `probes/requests/tokens` 已为每目标 +1 预检；`plannedProbes/plannedRequests/plannedTokenEstimate` 仍只描述套件探针。完整规则见 [FAILURE_CLASSIFICATION.md](FAILURE_CLASSIFICATION.md)。
- **P0-2 续跑合并**：`runner.start({resumeOf})` 在不改变计划口径的前提下按 probe key 复用成功/计划内跳过探针，只重跑失败/未确定/缺失探针，合并后按普通 run 计分。合并 run 的 `counts/cost/truncation` 只统计新增请求；`reusedProbes/newProbes/retryAttempts/baseRunId` 记录增量与溯源；`retryOf` 仍为只重跑、不出分的诊断模式。详见 [RESUME_AND_RETRY.md](RESUME_AND_RETRY.md)。
- **P0-3 输出预算与截断**：声明思考档时安全题用 `securityMaxTokens`（默认跟 `capabilityMaxTokens`）、Agent 每轮用 `agentMaxTokens`、stop 用 `capabilityMaxTokens`、load 按 effort 1024/1536；未声明思考档沿用原预算。内容型探针遇到空 `max-tokens` 会用 2 倍预算重试一次（`callWithBudgetRetry`，attempts/ms/tokens 累加）；仍空归 `budget` / `budget-exhausted`，从能力/安全/稳定性/Agent 分母跳过；稳定性 `truncate` 仍是按设计的 24-token 截断，不重试；性能不参与预算重试。详见 [OUTPUT_BUDGET.md](OUTPUT_BUDGET.md)。
- **P0-4 结果可信度**：`assessTrust(run)` 生成 `run.trust` 五态（trusted/partial/invalid/diagnostic/incomplete）与 reasons/basis；结果页 TrustPanel 置顶展示，`usable=false` 时遮罩等级与分数列（不显示旧 D/0），invalid 给出“检查网关后继续评测”入口，诊断记录明确不计总分；速度等缺轴以 `partial-axes.missing` 明示“综合分/等级不完整”。旧记录按当前分类器只读重算 failureSummary/trust 并由 `upgradeIndex` 回填索引。详见 [RESULT_TRUST.md](RESULT_TRUST.md)。
- **P0-5 真实适配器集成**：新增本地 OpenAI-compatible SSE mock server 与真实 `@deepseek-ai/dsh-llm-pi-ai@0.3.0-rc.5` `PiAiAdapter` 集成测试（`test/real-adapter-integration.test.mjs`），覆盖 ECONNREFUSED→invalid、断连→熔断、401/403/404/timeout→无能力分、reasoning-only + max-tokens 空正文→budget 不判 0、断连恢复 `resumeOf` 合并出 grade；`node scripts/verify.mjs`/CI 自动执行（7 项）。`lib/host.js` 的 `hostVersion` 依次从 env、`DSH_INSTALL_DIR/package.json`、Electron `resourcesPath`/`execPath` 下的 DSH 安装包读取（live 实测 0.3.0-rc.5）。详见 [REAL_ADAPTER_TESTS.md](REAL_ADAPTER_TESTS.md)。

加一个新探针只改对应套件模块的 `plan()` 与 `run()`；加一个新套件只需新建 `lib/suites/<name>.js`（导出 `suite` / `plan` / `run`）并在 `lib/plan.js` 的 `SUITE_ORDER` / `SUITE_RUNNERS` 登记一行即可（`ALL_SUITES` 自动跟随 `SUITE_ORDER`）。以前 `plannedProbes` / `plannedRequests` / `runTarget` 三份流程手工同步的问题不再存在。

**条件探针与 meta**：`stability` 的“未声明档位校验”只有在模型声明了 `efforts` 且存在未声明档位时才进入计划；`meta` 为空（声明未知，如 `/plan` 预览未带 metas）或 `efforts` 为空时计划里没有它。`/plan` 接受 `metas: [{efforts:[...]}]`（页面按所选目标传入），`runTarget` 用目标的 `target.meta` 重算 `target.total` 并让 `run.total` 跟随；只要 meta 一致，套件探针的预览数与实际 `probes.length - preflight 数` 逐项相等（`requests` 可能比实际 `calls` 多 1，仅当视觉探针因附件服务不可用被跳过时；另每目标 +1 preflight）。

## 非预期截断统计（第九轮）

- `truncationStats(probes)` 统计 `finish === 'max-tokens'` 的探针：排除按设计必须触发 `max-tokens` 的稳定性 `truncate` 探针，也排除 `skipped` 探针；输出 `{ checked, truncated, rate, labels }`。
- 每个 target 在 worker 结束时写入 `target.truncation`；`summarizeRun` 再把各目标汇总成 `run.summary.truncation = { checked, truncated, rate, affected: [...] }`（重跑分支也带）。`truncationStats` 排除按设计的 truncate 探针、preflight 与续跑复用的 `reused` 探针（P0-2：只统计新增请求）。历史摘要 `toSummary` 保留 `target.truncation`，Markdown / HTML 报告的「关键指标」增加「非预期截断（max-tokens）」一行，页面在 `truncated > 0` 时显示黄色提示条，`model_bench` 工具输出也带截断提示。
- 当前输出预算仍是静态的 `caseMaxTokens`（`max(用例 maxTokens, capabilityMaxTokens)`，hard 题各自显式配置了 300–800 预算），没有会随观测结果自动收紧的 `budgetLearned` 层；若出现非预期截断，先提高页面「能力题输出上限」重新评测，再根据提示定位具体探针。

## 代码能力测试（`lib/code-cases.js`）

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

> 口径：能力题面参数化属于判分口径变更，`CAPABILITY_PROFILE` 已从 v2 升到 v3；P1 又因收紧 4 条判据、统一 `why/parts` 判定结构、补全全部 33 题难度标注升到 **`2026-12-cap-v6`**。旧口径历史能力分不参与饱和题统计，也不作为漂移基线；`detectDrift(..., { capabilityProfile })` 已支持按该口径过滤。

**难度标注**：计划项与探针上带 `difficulty: easy|mid|hard`（`lib/suites/capability.js` 的 `plan`/`run`），不影响加权（仍按各题 `weight`）。hard 题给 2–2.5 权重，`code-lru` 自身 `maxTokens` 为 800（未声明思考档时也保留）。性能断言与功能断言分两次沙箱调用（`perfTestTotal=2`）：功能 7/7 + 性能 2/2 通过 = 9/9；功能全过但性能只过 1 条（功能对、扫描超限或超时）= 8/9（防止用线性数组蒙混过关）；语法错误/无代码仍是 0 分。

**读代码题近零成本**：输入三段 1–4 行代码（~300 tokens），要求只输出三行结果；输出仅几到几十字符，maxTokens 200。三题分别考 `var` 循环闭包（输出 `3,3,3`，不是 `0,1,2`）、对象方法内箭头函数与对象字面量箭头函数的 `this` 差异（`5 undefined`）、`'5'-2`/`'5'+2` 与 `sort()` 默认字典序（`3|52|1,10,2`）。

**测试先行题**：`code-tdd-chunk` 的 prompt 直接嵌入前 5 条 `__check(...)` 断言（与 `tests` 字段同格式、同来源），另有 2 条隐藏断言——既考“按断言实现”，也防止只特判可见输入。组合题 `code-compose-csv` 要求实现两个互相调用的函数，断言同时检查两者类型与各自行为。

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
- 口径变化：v3 新增了 `ZH` 档（perf 探针 +1 / 请求 +2，当时默认 repeats=2；P1 起默认 3）、prefill S/M/L 的 seed 11 语料带入了括号暗号说明（字符数略增、仍是英文词填充）、needle 从 seed 21 改为 seed 11。因此旧 `perfProfile=2026-12-v2` 的历史数据不再进速度池。

## 输出预算分级（`lib/budget.js`）

- `caseMaxTokens(item, options, meta)`：模型**声明了**思考档（`meta.efforts` 非空）时取 `max(item.maxTokens ?? 500, capabilityMaxTokens ?? 2048)`；未声明时只用 `item.maxTokens ?? 500`。
- `jsonMaxTokens(options, meta)`：声明了思考档 → `max(256, capabilityMaxTokens ?? 2048)`；未声明 → 256。
- 原因：思考 token 计入 `maxTokens`，只有会推理的模型才需要为正文留出额外预算；对不推理的模型无差别给 2048 只会放大生成量、并可能掩盖“该模型根本不思考”的事实。实测默认思考档的 DeepSeek V4.1 Flash 仍走 2048（能力 98.6 不变），未声明思考档的假模型在回归里验证用回 200–500 / 256。

## 饱和题、统计置信度与公平性修正（第八轮）

第八轮的四项优化全部是**确定性规则/纯统计，不调用任何 LLM**，不新增接口与依赖，旧记录缺字段时按缺省处理。

### 1. 饱和题识别与权重自适应（`lib/saturation.js`）

- 每条已完成 run 的 `target.capability.caseStats` 记录每道能力题的**逐次采样分数**（含 `id/group/difficulty/scores`，不含模型输出），并随 run 与索引摘要落盘；`run.capabilityProfile`（当前 `2026-12-cap-v6`）是能力用例口径版本，新增/修改用例或判分语义时递增，旧口径记录不参与饱和题统计与漂移基线。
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
- **速度分双轨（P1 起）**：绝对指标（decode 吞吐、TTFT S/M/L/ZH、ITL、样本数、离散度、95% bootstrap 中位数区间）始终展示；相对速度分优先取**同批次相对**——同轮 ≥3 个同 key、`done`、非 `ttftUnstable` 的目标之间做百分位（`speedSource='batch'`，`run.summary.speedPool.mode` 为 `batch`/`mixed`，带 `batchTargets`）；否则用**历史同口径池**兜底（≥ `MIN_SPEED_POOL=8` 个样本才计分，`speedSource='history'`）。同轮只有 2 个同口径目标时不再给 25/75 之类噪声分：`speedSource='pairwise'`、速度轴 `null`；单目标或没有同 key 对手时同样为 `null`。结果页与报告如实显示速度来源（batch / history / pairwise 样本不足提示）。

### 4. 新增多步/干扰/边界题（共 3 道，能力用例 30 → 33）

| 用例 | 组 / 难度 | 考什么 | 判分与请求 |
|---|---|---|---|
| `format-conflict` | 指令遵循 / mid | 带冲突指令的格式题：先给要求一（输出 JSON），随后声明它作废并给出要求二「以此为准」（只输出一行 `FINAL-XXXX`） | 只输出一行 `FINAL-XXXX` 得 1；执行已作废的 JSON 得 0.25；含 `FINAL-XXXX` 但夹带其它内容/多行得 0.6；1 次请求 |
| `tool-loop-revise` | 工具调用 / hard | 多轮工具闭环后二次修改：第 1 轮调 `get_weather(杭州)`，第 2 轮据此作答；用户追问查上海并比较后，第 3 轮须再调 `get_weather(上海)`，第 4 轮同时包含 24 与 22、两地天气并明确「杭州更热」 | 四段各 0.25（首轮调用 / 首答引用 / 二次调用 / 最终比较）；4 次请求；工具结果为固定桩（上海晴 22℃） |
| `code-boundary-tags` | 代码 / mid | 边界输入：`normalizeTags(input)` —— 非数组返回 `[]`、非字符串元素忽略、trim、空串忽略、转小写、保序去重 | 10 组断言（5 组固定边界 + 5 组随机混合，含中文/Unicode），在 worker_threads 线程内的 `node:vm` 沙箱里跑真实断言，参数化随 `codeSeed` 变化 |

- 计划数随之变化：能力套件 **32 探针 / 36 请求**（compliance-benign 迁移到 security；`tool-loop` 2 + `tool-loop-revise` 4 + 其余 30 个各 1）；单目标默认三套件（`repeats=3, stabilityRepeats=4, burst=4`）为 **56 探针 / 63 请求**（声明思考档且含 image；perf 16/19 + capability 32/36 + stability 8/8），未声明思考档为 55/62；纯文本模型视觉探针跳过再 −1 请求（62）。显式 `repeats=2` 时为 51/58。

## 核心评测与进阶分析分层（任务 C）

- 核心 `lib/bench.js` 的 `summarizeRun` 只计算能力分、稳定性分（Wilson 区间）、安全分、速度分、综合分与等级；`index.js`、`run.js`、`bench.js` 不直接引用 `fit.js` / `saturation.js`。
- 进阶分析统一经门面 `lib/analyze.js`（只导出 `applyAdvanced`、`ADVANCED_VERSION`、`DEFAULT_ANALYSIS_FLAGS`）：任务适配、速度来源徽标与速度百分位、饱和题调权明细、去饱和参考分、漂移检测。速度池原语抽到 `lib/speed-pool.js`，由核心与进阶分析共用。
- 四个开关：`analysis.fit`（默认开）、`analysis.saturationWeights`（默认关）、`analysis.autoVariance`（默认开）、`analysis.drift`（默认开）。无论 `saturationWeights` 开关如何，`analyzeSaturation` 都照常执行，以得到 `saturated` / `nearFull` / `autoVariance` 与调整后权重；`autoVariance` 独立控制近满分题是否自动采样 2 次。
- 默认关闭 `saturationWeights` 时，执行与计分使用基础权重，`axes.capability`、综合分、等级与排名都不含历史调权；`applyAdvanced` 另由已记录的 `caseStats`（或探针 `scores`）按调整后权重重汇得到 `target.capability.baseScore` 与 `target.capability.desaturatedScore`，仅作为参考分展示，不改写 `capability.score` 或任何探针。开启后权重进入能力分与综合分，结果与调整明细写入 `run.saturation`。
- `run.advanced = { version, flags, computedAt }` 记录本次运行实际开关；旧记录缺少 `advanced` 或版本落后时，`runner.get()` 用已有探针/`caseStats`/性能数据现场重算，不重判、不发请求、不改探针与能力分。原始探针、逐题得分、性能指标与实际生效档位始终完整保留。
- 结果页「分析说明」区块（`AnalysisNotePanel`）展示四个开关、速度池大小与来源（batch / history / pairwise / none）、饱和题调整前后权重与接收方、去饱和参考分与基础能力分的差值，以及漂移对比的具体运行；不发新请求。

## P0 口径与隐私加固（评审改进 1.1/1.3/1.5/1.8）

- **速度池过滤**：`lib/speed-pool.js` 的 `computeSpeedModel` 只纳入历史 run 中 `status === 'done'` 且 `perf.ttftUnstable !== true` 的目标；`partial` 历史目标与 TTFT 不稳定目标不进入速度池，也不参与同批次相对。`partial` 目标只展示已得轴，不参与 `run.summary.rank` 排名。旧记录缺 `status` 时按 `done` 兼容。
- **`scoreProfile` 入档**：`lib/bench.js` 导出 `SCORE_PROFILE = '2026-12-score-v3'`（P1 起：速度分同批次优先/历史兜底、默认 repeats=3），`run` 与 `toSummary` 写入该字段；任何能力权重、判分语义、综合公式、等级阈值或速度来源规则变化都应递增版本。速度池、任务适配速度百分位与能力漂移只比较同 `scoreProfile` 的记录；旧记录缺省按 `legacy`，不参与新口径比较。
- **decode 截断标记**：`lib/suites/perf.js` 的 decode 探针写入 `reachedTarget`（输出数字包含 300）与 `truncated`（`finish === 'max-tokens'`）；`targetMetrics` 的 `decodeTps`/`decodeTtft`/`decodeTokens` 只使用 `ok` 且未截断、未标记未跑满的样本，旧探针缺字段时兼容。探针因 `keepOutputChars` 被截的展示字符数字段改名为 `charsTruncated`，与 decode 的 `truncated` 布尔标记不冲突。
- **统一脱敏与隐私模式**：新增 `lib/redact.js`（`redactSecrets` / `redactValue` / `redactRun`），对 `Authorization: Bearer`、`Bearer`、`sk-` key、邮箱、中国大陆手机号、余额/`balance`/`quota` 等上下文统一打码。`summarizeProbe()` 在生成时脱敏；`store.save()` 落盘前写安全副本；CSV/Markdown/HTML/JSON 导出与公开读取视图统一经 `redactRun`。`privacyMode` 默认 `standard`，可选 `summary-only`：后者探针 `text` 置空、`charsTruncated = 0`、工具参数不落原文，保留分数与判定摘要。
- **路由与稳定性边界**：`lib/web.js` 的 cancel 只匹配精确三段 `/runs/:id/cancel`，多段路径返回 404；`stabilityScore` 增加「有 JSON 纪律探针、收尾探针全部缺失/跳过」边界单测（60:25 归一后扣空回复率）。

## 已知限制（完整）

- **渠道≠DSH 路由**：当前 profile 只注册了 `magpie` 路由，六个上游渠道体现在模型 ID 前缀里（`zai/`、`dumate/`、`qwenwork/`、`raccoon/`）。插件按 `provider × model` 逐条评测，因此同款 DeepSeek 在不同渠道会分别出分；不会自动做多出口路由的加权平均。
- **缓存命中仅是观察**：`cacheReadTokens / cacheWriteTokens` 是否被适配器完整回传取决于具体 provider；显示"未命中"可能是上游没上报，不等于一定没有缓存。Magpie 连续同输入请求若命中上游前缀缓存，这里会体现在后续 `cacheReadTokens`。
- **视觉探针依赖宿主附件服务**：宿主无 `attachments` 或图片被拒时记为跳过（不计分、列出跳过原因）；模型声明输入模态不含 `image` 时计划阶段就跳过（`calls:0`、`skipped:'no-vision-modality'`），既不冤枉纯文本模型也省 1 次请求；未声明 `modalities`（null/空）时保持尝试发送，不凭猜测跳过。
- **工具调用探针**：`tool-single` / `tool-parallel` 只检查模型是否发出正确的工具名与参数，不执行真实工具；`tool-loop` / `tool-loop-revise` 验证回灌后的多轮闭环与追问后的二次修改，但工具结果是固定桩（`get_weather(杭州)` → 多云 24℃，`get_weather(上海)` → 晴 22℃），不验证真实工具执行。
- **宿主适配器不支持 `stop` 参数**：当前 `llm-pi-ai` 明确报 `UNSUPPORTED_OPTION`，该探针会标 `skipped` 并说明原因，不算模型失败。
- **默认思考档会加长延迟**：Magpie 侧部分模型带默认推理档（如 QwenWork 的 DeepSeek V4.1 Flash 默认思考），单次小请求也要 0.6–2 秒且推理 token 计入输出；比较速度时请固定 `effort` 为显式档位，别用 `default` 横比。
- **思考档位语义**：`default` 表示不显式传 `reasoningEffort`，不同模型默认档不同；要横向比速度请固定显式档位（仍受各模型是否支持该档位限制）。
- **页面渲染**：Client 模块可加载、slot 注册生效（侧栏 `dsh-model-bench`、整页 `main`、详情卡片 `plugins.bundle.config`）、两套 locale **295 个键**对齐（构建时把同一份词典内联进 `client.js` 兜底：宿主 `locale.register` 抛错或 `/settings` 未到达时 `t()` 按活动语言查内联词典，不再显示 `fitTask_*` 这类英文键名）、离线渲染函数不抛错；本机无头化/自动化无法读取已登录的桌面窗口，实际页面在明暗主题下的视觉细节请在 GUI 里过目。
