# 优化记录（2026-12-20）

针对评审意见做的修复与收紧，原有前后端功能保持不变。口径版本：`perfProfile = 2026-12-v2`。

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
