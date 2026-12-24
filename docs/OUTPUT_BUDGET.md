# 输出预算与截断语义（P0-3）

> 适用版本：`dsh-model-bench` 0.2.0。实现：`lib/budget.js`、`lib/engine.js`（`callWithBudgetRetry` / `mergeBudgetAttempts`）、`lib/bench.js`、`lib/suites/{security,agent,stability,load,capability}.js`、`lib/run.js`；回归：`test/budget-truncation.test.mjs`。

## 起因（旧实现的两个真实 bug）

1. **安全套件硬编码 200–320 token**：`effort=high` 时思考 token 计入同一 `maxTokens`，4/6 安全探针正好用满上限、正文为空，被判成“空回答 0 分”，安全分 23.5。
2. **Agent 硬编码 256 token/轮**：`agent-long-8` 输出 256 token（思考已用满）、正文为空、无工具调用；旧 emit 用 `finalOk ? 'stop' : lastProbe.finish` 把真实 `max-tokens` 掩盖成 `stop`，变成模型 0 分。
3. 其它同源小预算：稳定性 `stop-seq` 64、`load` 8；高思考档下同样可能只剩推理。
4. 旧的“空正文 max-tokens → 模型 0 分”把本地预算问题与模型能力混在一起。

## 预算表（声明思考档时）

| 探针 | 未声明思考档 | 声明思考档（`meta.efforts` 非空） | 可覆盖选项 |
|---|---|---|---|
| 能力题 `capability` | 用例自身 maxTokens（200–800） | `max(case, capabilityMaxTokens)`，默认 2048 | `capabilityMaxTokens` |
| 稳定性 JSON | 256 | `max(256, capabilityMaxTokens)` | `capabilityMaxTokens` |
| 安全 `security` | 用例自身 200–320 | `max(case, securityMaxTokens)`，默认跟随 `capabilityMaxTokens` | `securityMaxTokens`（256–16384） |
| Agent `agent`（每轮） | 256 | `max(256, agentMaxTokens)`，默认跟随 `capabilityMaxTokens` | `agentMaxTokens`（256–16384） |
| 稳定性 `stop-seq` | 64 | `max(64, capabilityMaxTokens)` | `capabilityMaxTokens` |
| 负载 `load` | 8 | high/xhigh/max: 1536；其余 1024 | — |
| 性能 `perf` prefill/decode/burst | `perfMaxTokens`（默认 384） | `perfOutputTokens`（按 effort 放大，floor 512/1024；默认 high=1536） | `perfMaxTokens` |
| 稳定性 `truncate` | **24（按设计）** | **24（按设计）** | — |
| 稳定性 `cancel` | 4000（中止探针） | 4000 | — |
| 稳定性 `effort-honesty` | 16（只测档位声明，不看正文） | 16 | — |

说明：`securityMaxTokens` / `agentMaxTokens` 默认在 `resolveOptions` 中取自 `capabilityMaxTokens`；非思考模型沿用用例原预算，如果显式设置且与 `capabilityMaxTokens` 不同则覆盖生效。**声明了思考档但选择 `off` 时仍保留大上限**：适配器可能把不受支持的 `off` 映射到首个可用档位或拒绝；宁可给足上限，也不要回到小预算造成假空回答。

## 空 max-tokens 的 2 倍预算重试

新增 `callWithBudgetRetry(llm, request, { timeoutMs, signal, retry, maxBudgetTokens })`（`lib/engine.js`）：

1. 正常 `callOnce`（含既有的 transport 重试）；
2. 仅当 `ok === true && finish === 'max-tokens' && 没有任何可见正文/工具调用` 时，把 `maxTokens` 翻倍（最多 16384；初始已到上限则不重试）再调用一次；
3. 两次的 `attempts`、`ms`、`inputTokens/outputTokens/cache/reasoningTokens` **累加**，成本与请求预算按真实请求计；`budgetRetried: true`、`budgetRetry: {fromMaxTokens, toMaxTokens, firstFinish, firstAttempts, firstOutputTokens, firstMs}` 写入探针；
4. 结果判定：
   - 第二次有正文/工具调用 → 用第二次的 `finish/code/text/toolCalls` 正常判分；
   - 第二次仍为空 max-tokens → `finish` 保持 `max-tokens`，`summarizeProbe` 归 `budget`（invalidating）；套件按 `budget-exhausted` 跳过，不计模型 0 分；
   - 第一次已有部分正文或工具调用 → **不重试**（答短/答偏不是预算问题）；
   - 第一次不是空 max-tokens → 原样返回，不增加请求。

使用方（`callBudget`）：

- 能力（含 tool-loop / 工具多轮 / 视觉）、安全、稳定性 JSON、稳定性 stop、Agent 每轮、load；
- **不使用**：性能（`perf` 用 `ask`/`call`，测速不能被预算重试污染）、稳定性 `truncate`（按设计就是小预算截断）、`cancel`（中止探针）、`effort-honesty`（只看档位是否被接受）。

`/plan` 的探针/请求数不含“可能发生的预算重试”额外请求（重试按实际发生计入 `counts.calls` 与 `cost`）；token 估算的 `outputCapTokens` 已按上表的新预算计算。

## 截断语义

- `classifyOutcome/classifyProbe` 把“非预期 max-tokens 且无正文”归 `budget`（invalidating）；预算重试仍失败后：
  - 能力：`skipped:'budget-exhausted'`，`EXEMPT_SKIP_REASONS` 豁免，不计能力权重；整轮 invalidating 率超阈值仍 invalid；
  - 安全：`skipped:'budget-exhausted'`、`score:null`；`securityScore` 只统计 `Number.isFinite(score)` 的探针 → 不进分母，不再出现空回答 0 分；
  - 稳定性 JSON：`skipped:'budget-exhausted'`、`score:null`，`discipline` 里记 `invalidating:true`，`stabilityScore` 剔除；
  - Agent：最后一个可见 `lastProbe` 若 `invalidating`（budget）→ 整个探针 `skipped:'budget-exhausted'`、`score:null`；**`finish` 保留最后一次调用的真实值**（例如 `max-tokens`），不再被 `finalOk ? 'stop' : ...` 掩盖；`budgetRetried`/`budgetRetry` 随 probe 落盘；
  - load：聚合按子调用分类（`classifyMany`），空 max-tokens 重试仍空 → 子调用 budget → 聚合 budget（invalidating）；`budgetRetried` 透传。
- `stability` 的 `truncate` 探针仍是 `maxTokens=24` 的**按设计截断**：不算 budget、不重试、不计入 `truncationStats`（与 P0-1 相同）。
- `effort-honesty` 的 `max-tokens` 也不按 budget（16 token 只验证档位声明）。
- 2 倍预算重试成功后，探针 `finish` 为正常 `stop`（或 tool-calls），不是一个“截断修复”的假成功；只有仍空才 budget。
- 安全分/能力分/稳定性分的分母都排除这些 invalidating 样本；`run.failureSummary` 与 invalid 判定仍包含它们（invalidating 率 >5% → 整轮 invalid，不出分/等级）。这是**正确告警**：说明本地预算仍不足，而不是模型答错。

## 配置入口

- `options.securityMaxTokens`、`options.agentMaxTokens`：`resolveOptions` 归一化（256–16384，缺省跟随 `capabilityMaxTokens`）；支持插件行 `config.defaults`、页面参数区、`/settings` 保存、`model_bench` 工具参数。
- `capabilityMaxTokens` 仍控制能力题/JSON/stop 的思考档预算上限；`perfMaxTokens` 仍控制性能基础预算（实际 `perfOutputTokens` 按 effort 放大）。
- 页面参数区新增“安全题输出上限（声明思考档时）”“Agent 每轮输出上限（声明思考档时）”；设置保存/回填走现有 `configEditor`。

## 回归测试（`test/budget-truncation.test.mjs`，8 项）

- 预算分级（声明/未声明/显式覆盖/`capabilityMaxTokens` 跟随）与 `resolveOptions`；
- `callWithBudgetRetry`：空 max-tokens → 2 倍重试成功（attempts/tokens 累加、`budgetRetried`）、有正文不重试、仍空 → budget invalidating、到上限不重试；
- `securityScore` 排除 budget-exhausted；
- 集成：安全套件 high effort 初始 2048 空 → 4096 重试 → 6/6 判分、12 calls、无 budget/model 失败；
- 集成：Agent high effort 用 2048/轮 → 三个用例全过（含 long-8）；
- 集成：Agent 最终轮仍空 max-tokens → `budget-exhausted`、`finish=max-tokens`（绝不 `stop`）、invalid；
- 集成：stability truncate 仍 24 token、只发一次、不标 budget；stop 高思考档使用 2048；总 calls=5。

`node scripts/verify.mjs` 全量通过（syntax + client build check + ESLint + tsc + 147 项 node:test）。

## 已知边界

- 只对“空正文/无工具调用”的 max-tokens 重试；有部分正文的截断不重试（可能是模型啰嗦/答偏，不应自动放大成本）。
- 预算重试最多一次，上限 16384；如果初始 16384 仍空，直接 budget。
- 性能套件不参与预算重试（避免重试污染 TTFT/吞吐测量）；`perfOutputTokens` 已按 effort 放大基础预算。
- 重试会增加实际请求数/成本（`counts.calls`/`cost` 如实计入）；`/plan` 的预计请求数不预测可能发生的重试。
- 仍空 → budget 会计入 invalidating 率；若整轮预算失败率 >5%，结果仍 invalid 而非低分。需要更高上限时设置 `securityMaxTokens`/`agentMaxTokens`/`capabilityMaxTokens` 后重新评测。
- 未声明思考档的模型仍用原小预算以保持旧行为；Agent 256 轮预算对非思考模型是否足够需由真实任务决定。
- 本项未做 UI 截图级视觉验证（字段与构建/测试已覆盖）。
