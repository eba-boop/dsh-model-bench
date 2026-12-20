# 优化记录（2026-12-20）

针对评审意见做的修复与收紧，原有前后端功能保持不变。当前口径版本：`perfProfile = 2026-12-v3`（v3 起 prefill 新增中文 ZH 档、prefill 与暗号文档同源；v2 历史自动排除出速度池）。

## 第四轮：计划即清单重构 + 套件拆分 + 观测指标 + 语料/预算优化（同日）

### 架构：从三份描述到一份计划

- **`lib/plan.js`（新）**：`buildPlan(options, meta)` 返回唯一的探针计划数组 `{ suite, kind, label, calls, probe, params }`。`plannedProbes()` = `buildPlan(...).length`、`plannedRequests()` = 计划项 `calls` 之和，均从同一数组派生；`SUITE_ORDER` / `SUITE_RUNNERS` 是套件登记表。
- **套件模块化（新 `lib/suites/`）**：`perf.js`(67 行，导出 `plan/run` 与 `PREFILL_SIZES`)、`capability.js`(66 行)、`stability.js`(76 行)。每个模块只描述本套件"发哪些探针（plan）"与"怎么跑、怎么判（run）"。`runTarget` 从 ~190 行缩到 **61 行**、只剩编排：解析档位 → 建 emit/gate/ask 运行时 → `buildPlan` → 依次调套件 `run(rt, items)` → 汇总。加一个套件（如将来的 `security`）只需新建 `lib/suites/security.js` 并在 `SUITE_ORDER`/`SUITE_RUNNERS` 登记一行。
- **单次调用/计时拆到 `lib/engine.js`**（callOnce、route、userText、summarizeProbe、aggregatePerf、saveImage、finiteOrNull）；`lib/bench.js` 只留选项、`runTarget`、以及 `summarizeRun` / `targetMetrics` / `capabilityScore` / `stabilityScore`。
- **预算分级 `lib/budget.js`**：`caseMaxTokens` / `jsonMaxTokens` 按模型是否声明思考档（`meta.efforts` 非空）决定是否放大到 `capabilityMaxTokens`；未声明思考档的模型用用例自身预算（200–500）与 256，不再无差别 2048。
- **行为保持**：burst 预算不足时仍整波跳过并继续后面的套件（只有取消才终止）；`emit(probe, calls)` 是唯一记账点。新增 `optional` 标记在视觉探针上（附件不可用时不发请求，计划里仍按 1 计）。
- **meta 语义**：`stability` 的“未声明档位校验”只对声明了 `efforts` 且存在未声明档位的模型进入计划（`effortProbeLevel(meta)`）；meta 为空（声明未知）或 `efforts` 为空时没有该探针。`/plan` 接受 `metas:[{efforts}]`；`runTarget` 用 target 的 meta 重算 `target.total` 并让 `run.total` 跟随。回归验证：计划标签序列 = 实际探针标签序列、calls 一致（视觉跳过时请求数少 1）。

### 新观测指标

- **ITL**：`callOnce` 只统计内容分片（text/reasoning/tool-call delta）两两之间的毫秒差——首个 delta 前是 TTFT 不计入，`block-start`/`usage`/`finish` 也不计。探针带 `itlP50Ms` / `itlP95Ms` / `itlSamples`（`p95GapMs` 保留为别名；`maxGapMs` 现为最大 ITL 不再恒等于 TTFT）；`targetMetrics` 对 decode 取中位数得 `itlP50Ms` / `itlP95Ms` / `itlSamples`；burst 聚合也带 ITL。
- **TTFT 抖动**：`perf.ttftJitter.{S,M,L,ZH} = { samples, spreadMs, relSpread, stable }`，稳定阈值 `max(50ms, 25% × 中位数)`；整目标 `ttftUnstable`。repeats=1 时 `stable:null`（样本不足）。实测 DeepSeek M 档 1070 vs 601 ms（relSpread 0.561）→ `ttftUnstable:true`。
- **思考占比**：`perf.reasoning = { tokens, outputTokens, rate, reported, reasoningChars }`；Magpie 未回传 `reasoningTokens` 时 `reported:false`，页面显示 reasoningChars 并注明。
- **缓存复用率**：`perf.cacheReuse = { rate, cacheReadTokens, uncachedInputTokens, cacheWriteTokens }`，`rate = cacheRead / (input + cacheRead)`（含系统提示词的固定缓存，故有基础命中）。
- **跨套件缓存存活**：`perf.crossSuiteCache.needle = { cacheReadTokens, inputTokens, rate, hit }`。
- 页面详情页新增 6 个统计块（中文 TTFT、分片间隔 P50/P95、缓存复用率、思考占比、TTFT 抖动、跨套件缓存）与探针级 ITL/缓存复用/推理 token 行；`toSummary` 也带这些派生指标（不读完整探针即可看历史）。

### 语料与预算

- **prefill 级联**：`filler` 同 seed 严格前缀特性写入 README（S⊂M⊂L）。新增 `backgroundDoc(chars)` 作为 canonical 语料（seed 11）。
- **needle 同源**：`needleContext(chars).text` 走同一个 `buildDoc(chars, 11)`，暗号以“（暗号：xxx）”追加在既有段落句尾、位置固定在 canonical 24000 的 2400/10800/20400（只取 < chars 的），因此 `needleContext(24000).text === backgroundDoc(24000)`，任意 `chars≤24000` 两者相同且互为前缀；needle 的 prompt 也改成与 prefill 共用同一 `PREFILL_HEAD` 与同一文档，长前缀与 prefill-L 完全一致 → 真实 v3 复测 needle `inputTokens=47, cacheReadTokens=4352, hit=true`（此前独立语料时 4400 / 0）。每轮省约 4.3K 全价输入。
- **中文 prefill 档 `ZH`**：`fillerZh(3000, seed=5)` 纯中文确定性语料，`PREFILL_SIZES` 增 `{ label:'ZH', chars:3000, lang:'zh' }`（实测输入 2,445 tokens，命中缓存 2,432）；英文 S/M/L 仍 1K/6K/24K 字符。
- **`PERF_PROFILE` 升至 `2026-12-v3`**（新增 ZH 档、语料带暗号括号、needle 改 seed 11），v2 历史自动不参与速度池。
- 新增英文 S/M/L 的语料带入了括号暗号说明（S 1000 字符内不含暗号因为位置在 2400；M 含 1 个、L 含 3 个），长上下文判分不依赖 prefill 内容。
- 清理：移除未使用的 `summarizePrefill` 与多余 import；`ci/test.yml` 语法检查加入 `lib/suites/*.js`；`package.json` `files` 增 `lib/suites/*.js`、`CHANGELOG.md`；`ci/install-workflow.mjs` 去 BOM（Node 24 拒绝 BOM）；工具描述与参数默认值（`stabilityRepeats` 4、`longContextChars` 24000、约 42 探针/45 请求）同步；README 增「计划即清单」「新增观测指标」「语料设计」「输出预算分级」四节与 v3 复测记录。

### 测试

- `test/regressions.mjs` 从 24 条扩到 **30 条**全过：buildPlan 派生与执行逐项一致（标签/顺序/请求数）、套件模块化与 runTarget 行数守卫、ITL 排除首字等待（可控流 120ms TTFT + 10ms/片 → P50≈10ms、样本=delta−1）、targetMetrics 的 ITL/抖动/思考占比/缓存复用/跨套件、语料前缀与 needle 同一性、中文语料前缀、`capabilityMaxTokens` 分级（声明思考档用 2048、未声明用 200–500/256，用 spy 截实际请求的 maxTokens）；旧 burst 断言按 4 档 perf 调整为 9 请求、预算临界 5 单探针。`smoke.mjs` ALL OK（假 LLM 的 needle 回复改为从文档提取暗号，两个模型 1/1）。

## 第三轮：测试入库与 CI（同日）

- **测试此前确实没入库**：`.gitignore` 里有 `test/`，`git ls-files` 确认三个测试文件都不在版本管理里，README/CHANGELOG 引用的 `test/regressions.mjs`、`test/smoke.mjs`、`test/fake-llm.mjs` 克隆者拿不到。已从 `.gitignore` 删除 `test/`（改为忽略 `*.log`、`.env`、`.env.*`、`node_modules/`），三个测试文件随 commit `3f9b793` 推送到 GitHub；复查 `git ls-tree -r origin/main` 含 `test/fake-llm.mjs`、`test/regressions.mjs`、`test/smoke.mjs`。扫描确认测试里没有令牌/密钥字样，也没有本机绝对路径，行尾为 LF。
- `package.json` 增加 `scripts.test = "node test/smoke.mjs && node test/regressions.mjs"`（`npm test` 可跑；`files` 发布白名单不含 test，本地链接安装不受影响）。本地按 CI 的步骤实跑：语法检查全过、JSON 校验通过、smoke `ALL OK`、regressions `24 checks passed`。
- **GitHub Actions**：工作流模板 `ci/test.yml`（checkout → setup-node 22 → 语法检查 → 校验 JSON → 跑 smoke 与 regressions，全程离线、零依赖、无需 `npm install`、`permissions: contents: read`），带 `ci/install-workflow.mjs` 与 `ci/install-workflow.ps1` 两个安装脚本（把模板复制到 `.github/workflows/test.yml`，`--push` 可自动提交推送），随 commit `b4c7b68` 推送；两个安装器的复制逻辑已在临时目录验证、YAML 用 `yaml` 解析器验证通过。
- **工作流为何还没在 GitHub 上运行**：当前维护用的 fine-grained PAT 没有 `Workflows: Read and write` 权限。实测：`git push` 含 `.github/workflows/test.yml` 被拒（`refusing to allow a Personal Access Token to create or update workflow`），Contents API 建文件 403（`Resource not accessible by personal access token`），git data API 建 blob 成功但建 tree 403；仓库 Actions 本身是 enabled。因此无法用现有凭据把 `.github/workflows/*` 推上去。克隆者用一条命令即可启用：`node ci/install-workflow.mjs --push`（需要带 workflow scope 的令牌）或直接在 GitHub 网页新建 `.github/workflows/test.yml` 粘贴 `ci/test.yml` 内容。

## 第二轮评审修复（同日）

| # | 问题 | 修法 | 回归测试 |
|---|---|---|---|
| 1 | **effort 口径错位**：`run.js` 传给 `summarizeRun` 的是请求档位 `options.effort`，但 `target.effort` 记录的是解析后的实际档位；请求 `high` 而模型未声明时实际按 `default` 发出，却拿 `high` 档历史池（更慢）来比，速度虚高 | `summarizeRun` 改为按每个目标的实际档位 `target.effort ?? fallbackEffort ?? 'default'` 逐目标取池（`pools` 按实际档位分组、每组独立算 tps/TTFT 池与百分位）；旧历史 target 没有 `effort` 字段时退回该 run 的 `options.effort` 再退回 `default`。`run.js` 不再用 `options.effort` 决定池子，只把它当兜底传入 | `effort mismatch: requested high but actual effort default → pool must be default, not high`（构造 8 个慢 high + 8 个快 default 历史：旧行为把 default 实测算成 100 分，修复后正确对 default 池得并列中位 50 分；真按 high 发出时才对 high 池得 100；legacy 无 effort 的旧记录按 run 的 options.effort 归类） |
| 2 | 历史池过滤靠完整 run 的 `perfProfile` / `effort`，每次汇总整载最近 20 个完整 run（含全部探针） | `toSummary` 增加 `perfProfile`（run 级）与 `target.effort`（目标级）；`run.js` 汇总直接 `store.list()` 读索引摘要，不再 `store.load()` 完整 run。`summarizeRun` 同时兼容完整 run 与摘要两种输入 | `history summaries without probes drive the pool; legacy index entries are upgraded`（4 次 run 写盘 → 索引条目无 probes、带 perfProfile 与 effort → 直接驱动速度池；再把索引改成无这两个字段的旧格式，重新构造 `RunStore` 自动补齐） |
| 3 | 客户端预估请求数 `stab + 4` 与服务端 `plannedProbes` 的 `stab + 3` 差 1 | 把"探针数"与"真实请求数"拆成服务端两个函数：`plannedProbes`（进度条分母，+3）与 `plannedRequests`（按钮旁"预计 N 次请求"，含 burst 的 burst 路与条件档位校验 +4）；新增 `POST /plugins/model-bench/api/plan` 由服务端统一给出两个数，客户端删掉自算公式、只调 `/plan` | `plan: probe count and request count are separate and consistent with execution`（默认 39 探针 / 43 请求；只 perf 9/12；只 stability 7/8） |

补充：

- 同一轮多个目标实际档位不同（例如一个模型支持 `high`、另一个回落 `default`）时，`speedPool` 返回 `effort:'mixed'` 并在 `byEffort` 里分别列出各档位的池规模，结果页多一行说明。
- 目标详情页标题下显示该目标实际生效的思考档位（`实际思考档位 default`），避免把请求档位当成实际档位看。
- 为避免 `upgradeIndex` 与并发 `save()` 互相覆盖，构造时做一次全量补齐，`save()` 只补当前 run 那一条索引。
- 排查用：在真实索引上确认 4 条 v2 运行已带 `perfProfile=2026-12-v2 / effort=default`，7 条旧运行被补成 `perfProfile:null`（自动排除出池）与目标 `effort` 字段。

## 正确性与安全

| # | 问题 | 修法 | 回归测试 |
|---|---|---|---|
| 1 | `callOnce` 超时判定是死代码：abort 后流抛错 → `timedOut` 永远 false | `stopCause` 记住首个触发者（`timeout` / `caller`）；计时器先触发时无论流抛错还是自行收尾，一律 `finish:'timeout'`、`code:'TIMEOUT'`、`timedOut:true`、`ok:false`；调用方主动取消仍归 `aborted`、`ABORTED` | `timeout flag & finish` / `caller cancel stays aborted` / `stream throw stays error` |
| 2 | 偶数样本中位数取较大值（偏乐观） | `percentile` 改为 R-7 线性插值：偶数样本中位数为中间两值平均 | `median of even samples…` / `percentile linear interpolation` |
| 3 | burst 请求数与预算多记 1；预算临界时可能超发 `burst-1` 个 | `emit(probe, calls)` 统一记账一次；`gate(remaining)` 按本次要发的请求数检查；burst 整波发出或整波跳过 | `burst counts actual requests…` / `budget gate refuses partial burst…` |
| 4 | `node:vm` 纵深不足 | `createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } })` + `runInContext`；明确声明 `node:vm` 不是安全边界、不注入宿主对象 | `constructor.constructor cannot compile strings` / `require/process/fetch rejected by guard` / `infinite loop times out` |

## 评分一致性

| # | 问题 | 修法 |
|---|---|---|
| 1 | `summary-fidelity` 题意与判分不符 | Prompt 明确「必须保留年份 2019 与 37% 两个数字，户数 1,842 可省略」；判分要求两者同时出现才满分，只保住一个得 0.4、都没有得 0；`numbers()` 支持千分位 `1,842` |
| 2 | 综合分随同轮对象漂移 | 速度百分位改为与历史对比池比较：最近 20 次已完成、同 `perfProfile`、单路并发、同 `effort` 的 run；池内**不含本轮**，所以单测与同轮混测得分一致。百分位 =（严格更差 + 并列/2）÷ 池大小。固定权重 0.50/0.25/0.25，缺席维度按剩余权重归一并保持同一公式。实测小池会从 0 跳到 100，故加 `MIN_SPEED_POOL = 8`：不足 8 个样本不出速度分，综合分由其余维度归一 |
| 3 | 缺失探针语义不统一、可能负分 | `stabilityScore` 统一 skip 语义：不存在或标了 `skipped` 的收尾探针（truncate/stop-seq/cancel）一律排除；全跳过时 15 分按 60:25 摊给成功率与精确率；结果 `clamp(0,100)`；无重复取样时按收尾率 ×100 计 |
| 4 | `translate-both` 判分过松（出现"早"就得 0.5） | 重写为两小题：第一题要同时有「早」+「鸟/虫」意象**并**点明机会/勤奋/时机/行动类含义才给 0.5；第二题是陷阱题——「守株待兔」最接近的英文成语，A（耐心终有回报）/B（祸福相依）都不对，只有明确选 C 或指出两者都不合适并给出理由才给 0.5。垃圾输出（如「早上好」「1) 今天很早 2) A」）得 0 |

## Token 成本优化

目标：在保持三套件覆盖与判分质量前提下降低每轮 token 与延迟。

| 项 | 优化前 | 优化后 | 说明 |
|---|---|---|---|
| prefill 背景 S/M/L | 1,200 / 12,000 / 60,000 字符 | 1,000 / 6,000 / 24,000 字符 | 约 0.3K / 1.1K / 4.3K tokens，仍覆盖短/中/长三档；单轮输入约为旧口径 40% |
| decode 输出 | 1 到 400，512 tokens | 1 到 300，384 tokens | 仍足够测稳定解码吞吐 |
| burst 输出 | 1 到 250，400 tokens ×4 | 1 到 160，256 tokens ×4 | 降低并发波次输出成本 |
| 长上下文暗号文档 | 40,000 字符（约 8.7K tokens） | 24,000 字符（约 5.6K tokens） | 仍埋 3 个暗号于 10%/45%/85%；仍是单轮最大输入，但减少约 36% |
| `stabilityRepeats` 默认 | 6 | 4 | JSON 精确率 4 次重复仍可判稳定性；用户可调回 |
| 能力/JSON 输出预算 | 初版 64–300 导致推理截断误判 | 统一 `capabilityMaxTokens` 默认 2048 | 这是**反误判**的必要预算，不是浪费；只有带默认思考档的模型才会用到 |

实测（`qwenwork/deepseek-flash`，默认思考档）：

| | 优化前一轮（repeats=1、stab=2、旧尺寸） | 优化后默认（repeats=2、stab=4、新尺寸） |
|---|---|---|
| 请求数 | 38 | 43 |
| 未命中缓存输入 / 缓存读 / 输出 tokens | 1,800 / 23,488 / 6,155 | 6,434 / 14,400 / 5,771 |
| prefill 输入 tokens S/M/L | 325 / 2,195 / 10,503 | ~266 / ~1,183 / ~4,153（缓存前段仍全命中） |
| 能力 / 稳定性 | 98.6 / 87.5 | 98.6 / 100 |
| 等级 | A（综合 94.7，旧公式） | A（综合 99.3，含小池速度 100；加 `MIN_SPEED_POOL` 后同类运行 99.1） |

三个口径依赖的常量（`PREFILL_SIZES`、decode/burst 输出长度、`longContextChars` 默认）一改就会产生新的 `perfProfile`；版本戳已写入每次运行的 `perfProfile` 字段，跨口径历史自动排除，不会污染速度分。

## 顺带修正

- `run.counts` 增记 `cacheReadTokens / cacheWriteTokens`；burst 聚合探针把各路的输入/输出/缓存 token 求和带上，不再为空。
- `summarizeProbe` 补记 `timedOut`、`p95GapMs`、`firstReasonMs`、`firstToolMs`，便于排查。
- `client.js` 的请求数估算与后端一致：稳定性固定探针按 4 个计（3 收尾 + 1 条件档位校验），默认 `stabilityRepeats` 显示改为 4；结果页多显示缓存 token 汇总与速度对比池说明；说明文案更新为新尺寸与 `MIN_SPEED_POOL` 规则。
- `lib/tools.js` 工具描述更新为"约 40 个探针、约 43 次请求"，并提示只关心能力时只传 `suites:["capability"]`。
- 新增 `test/regressions.mjs`（21 条断言，离线假 LLM，含假超时/抛错/空回复故障注入），`test/fake-llm.mjs` 支持 `[[fault:timeout]] / [[fault:throw]] / [[fault:empty]]` 与 `stop` 参数模拟。

## 第五轮：代码能力测试（同日）

需求：加入代码能力测试，覆盖写代码、改代码，并做参数化断言（防背诵）、读代码预测输出、分档题库、debug 陷阱、组合题、测试先行题。

- **新增 `lib/code-cases.js`**：代码用例从 4 题扩到 **10 题**（共 9 个沙箱题 + 1 个读代码题），由 `lib/cases.js` 的 `...codeCases(options)` 注入能力套件；`capabilityCases` 从 23 项变 29 项，每个代码题带 `difficulty: easy|mid|hard`。
  - easy：`code-sumeven`（6 组随机断言，含空数组/全负偶数）。
  - mid：`code-reverse-words`（6 组，随机词/空格数，含全空白串）、`code-fix`（`sumSquares` 空数组 bug，6 组含两个空数组）、`code-algo`（`top2`，小字母表制造并列，6 组）、**`code-fix-closure`**（新增：`makeCounters(n)` 的 `var i` 闭包陷阱，7 组）、**`code-compose-csv`**（新增：`parseCSV` → `sumColumn` 组合，12 组含末尾换行与随机列）、**`code-tdd-chunk`**（新增：测试先行，prompt 内嵌前 5 条 `__check` 断言、隐藏后 2 条，共 7 条）、**`code-trace`**（新增：读代码预测输出 3 小题，考 `var` 循环闭包 `3,3,3` / 箭头 `this` `5 undefined` / 隐式转换+默认排序 `3|52|1,10,2`，每行一题、`normAnswer` 去空白/引号/markdown 星号、容忍中文逗号，整题相等才计分，3 题各 1/3）。
  - hard：**`code-lru`**（新增：`LRUCache` 类，7 组功能断言 = 固定 1 + 随机 6，用参考 Map 实现渲染期望输出；另有独立 400ms 沙箱的 **O(1) 性能断言**：容量 8000 × 60000 次操作，Map 实现 4–5ms 通过，数组 `indexOf/splice` 的 O(n) 实现约 350–400ms 会超时/失败，功能 7/8）、**`code-valid-parens`**（新增：`minRemovals`，固定 `())('` + 随机 6 组，7 组）。
- **参数化断言（防背诵）**：`codeSeed` 经 `rngFor(seed, salt)`（FNV-1a 派生每个用例独立的 PRNG 流）生成所有随机断言；`resolveOptions` 增加 `codeSeed`（`normalizeCodeSeed`，1..2^32−1；未传时默认 `undefined`，直接调用 `capabilityCases` 时回落到 `CODE_DEFAULT_SEED = 20261220`）；`createRunner.start()` 在未指定时 `randomCodeSeed()` 写入 `run.options.codeSeed`，plan/run 用同一个种子。可用 `model_bench` 工具的新 `codeSeed` 参数或 `run.options.codeSeed` 复跑。
- **难度标注传递**：`lib/suites/capability.js` 的 `plan()`/`run()` 把 `item.difficulty` 写入探针与计划项（`probe.difficulty`）；`caseMaxTokens` 保留用例自身 `maxTokens`（`code-lru` 800）。hard 题 `perfTest` 通过 `judge` 里第二次 `runCode(..., [item.perfTest], { timeoutMs: 400 })` 执行并计入总断言数。
- **测试**：`test/regressions.mjs` 30 → **35 条**全过：分档/组合/TDD/读代码用例齐备与断言数、同 seed 可复现/跨 seed 不同、4 个种子上 9 个参考实现全部通过且硬编码常数 ≤1/6 且原闭包 bug 必失败、LRU O(1) 断言接受 Map 实现且拒绝 O(n) 数组实现、读代码题 1 / 2-3 / 0 分与 markdown 容忍；旧计划计数断言更新为 capability 29 探针。`smoke.mjs` ALL OK（`test/fake-llm.mjs` 补了 6 个代码题的参考回复；`code-trace` 回复三行结果）。
- **真实复测**（`qwenwork/deepseek-flash`，suites=["capability"]，codeSeed=4152779856）：**29 探针 / 29 次请求**，能力 100，全部 10 个代码题满分——`code-sumeven` 6/6、`code-reverse-words` 6/6、`code-fix` 6/6、`code-algo` 6/6、`code-fix-closure` 7/7、`code-compose-csv` 12/12、`code-tdd-chunk` 7/7、`code-lru` 功能 7/7 + O(1) 通过、`code-valid-parens` 7/7、`code-trace` 三题全对。
- **文档**：README 更新能力套件表（29 项）、参数表加 `codeSeed`、探针数 47/50，新增「代码能力测试（`lib/code-cases.js`）」一节（10 题表、防背诵说明、难度、读代码近零成本、测试先行说明）；`lib/tools.js` 描述与参数同步（47 探针/约 50 请求、`codeSeed`）；`client.js` 的 capability 提示文案同步。

## 第六轮：注释/CSV 公式注入/CRLF 测试健壮性（同日）

- **撒谎的注释**（`lib/bench.js:56`）：原文写“meta 为 null … buildPlan 会按最坏情况保留未声明档位校验探针”，但 `effortProbeLevel(null)` 实际返回 null、不发该探针（`lib/run.js` 的注释与实现才是对的）。注释改为：“meta 为 null 表示声明未知（或未声明任何档位）：effortProbeLevel 返回 null，buildPlan 不会加入该探针（与 /plan 预览一致：不预留）”。同步修正 `lib/plan.js` 的 JSDoc（原写“未知时按最坏情况预留 1 个探针”）。行为零改动：计划与执行原本就一致，`/plan` 无 metas 时与 `buildPlan(options, null)` 同为 47 探针。
- **CSV 公式注入**（`lib/store.js`）：原 `toCsv` 只做引号转义（`"` → `""`），挡不住 Excel/WPS 把 `=`、`+`、`-`、`@`、制表符、回车开头的单元格当公式执行。新增 `csvCell(value)`：字符串单元格以 `/^[=+\-@\t\r]/` 开头时**前置一个空格**后再按 CSV 规则双写引号；数值型（如 `score: -0.5`）原样输出不加空格；`a=b`、普通文本、引号文本不受影响。新增回归断言逐字符核对 `=SUM(A1:A9)`、`+1+1`、`-2+3`、`@SUM(1,2)`、`\t=1+1`、`=HYPERLINK("http://x","click")`、普通引号文本、`a=b`、负分数字。
- **回归测试对 Windows 检出脆弱**（`test/regressions.mjs` 的 orchestrator 守卫）：原用 `src.indexOf('\n}\n', fnStart)` 定位 `runTarget` 函数体，`core.autocrlf=true` 检出为 CRLF 时匹配不到，`body` 变成整份文件量出几百行而误报。改为先 `readFileSync(...).replace(/\r\n/g, '\n')` 归一再定位，并对 `fnStart/fnEnd` 加存在性断言（找不到直接报明确信息，而不是静默量错）。实测：临时把 `lib/bench.js` 转成 CRLF（362 行）后跑修复前的测试确实失败（`runTarget closing brace not found`），修复后同一 CRLF 副本 36 条全过。
- 回归 35 → **36 条**全过；`smoke.mjs` ALL OK；语法检查全过。README 补「CSV 导出公式注入防护」说明并把回归数更新为 36。