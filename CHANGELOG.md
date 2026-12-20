# 优化记录（2026-12-20）

针对评审意见做的修复与收紧，原有前后端功能保持不变。口径版本：`perfProfile = 2026-12-v2`。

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
