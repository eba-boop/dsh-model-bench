# 失败分类、连通性预检与熔断（P0）

> 适用版本：`dsh-model-bench` 0.2.0（P0 可靠性修复）；DSH 失败码快照来自 `@deepseek-ai/dsh-llm` `0.3.0-rc.5` 的 `LLM_FAILURE_CODES`（54 个内置码）。
> 实现：`lib/failure.js`、`lib/circuit-breaker.js`、`lib/engine.js`、`lib/bench.js`、`lib/run.js`；回归：`test/failure-classification.test.mjs`。

## 为什么需要统一分类

旧实现面对真实适配器的 `TRANSPORT` / `connect ECONNREFUSED 127.0.0.1:3425` 时：

- 错误码 `TRANSPORT` 不在旧的 `TRANSIENT_CODES`，`error.message` 也不匹配旧正则；
- 结果被记成 `ok:false, infra:false`，进而被当成模型失败；
- 51 个连接失败被计为能力分 0、稳定性 0，整轮 `status=done`、等级 D；
- 同一轮 `infra.errors=0 / checked=70 / invalid=false`，页面上完全看不出是网关掉线。

P0 的核心约束：**只有"拿到了完成的模型响应，但答案不符合判分"才算模型能力失败。**
传输、限流、5xx、超时、中止、鉴权、配置、预算、未知运行错误都不是模型能力，必须被标成 invalidating，且不能让一轮成绩看起来像模型得分。

## 分类规则

分类只读取结构化事实：`finish`、`code`、HTTP `status`、`timedOut`，以及是否拿到可见输出（`text` / `toolCalls` / `reasoningChars`）。
**不解析 `error.message`**，不因文案里出现 `ECONNREFUSED`、`connection`、`rate limit` 等词改变分类。

### 判定优先级

1. `ok <- true`：一般按成功处理；两个例外：
   - `finish=max-tokens` 且没有可见正文、且不是 `truncate` 探针/预检 → `budget`；
   - `finish=error`：某些探针会主动把 `ok` 覆盖成 true（如稳定性 `effort-honesty` 对未声明档位的预期拒绝）。此时 `UNSUPPORTED_REASONING_EFFORT` / `UNSUPPORTED_OPTION` 仍为 `none`（预期内）；其他 code/status 仍走 `infra/config/unknown`（例如底层是 `TRANSPORT` 时仍是 infra，不是模型失败）。
2. `skipped`：由统一 skip reason 映射；见下文。
3. 完成响应（`finish` 为 `stop` / `tool-calls` / `max-tokens`，且无 code/status/timedOut）但 `ok=false`：交由 `classifyProbe` 按判分归为 `model`（例如 Agent 最终回答未满分）。
4. 超时 / 中止：`infra`（`TIMEOUT` / `ABORTED`，不自动重试）。
5. 非预期 `max-tokens` 且无正文：`budget`。
6. 结构化 `code` → 分级表；遇到 `UNKNOWN` / `PI_AI_ERROR` 或无 code 时回退到 HTTP `status` 分类：
   - `401/403` → `config/auth`；`402` → `config/quota`；`408` → `infra/timeout`；
   - `429` → `infra/rate-limit`（retryable）；`5xx` → `infra/server`（retryable）；
   - 其余 `4xx` → `config/request-invalid`。
   - `HTTP_429` 这类动态码按 status 解析。
7. `finish=unclosed`（流没有正常收尾）：`infra/unclosed`。
8. 其他一律 `unknown/unclassified-error`：**invalidating，但不会冒充 `infra` 或 `model`**，交给人排查。

### 分类表

| class | 含义 | 是否 invalidating | 典型 code |
|---|---|---|---|
| `none` | 正常完成，或按设计允许的 max-tokens（`truncate`）、preflight 成功 | 否 | — |
| `model` | 模型输出了响应但未通过判分；或模型输出协议失败/空响应/拒答 | 否（计入模型表现） | `MALFORMED_RESPONSE`、`INVALID_TOOL_ARGUMENTS`、`EMPTY_RESPONSE`、`INVALID_RESPONSE`、`CONTENT_REFUSED` |
| `infra` | 网络、限流、5xx、超时、中止、流中断、provider 文件 API | 是 | `TRANSPORT`、`TIMEOUT`、`RATE_LIMIT`、`SERVER`、`STREAM_CLOSED`、`ABORTED`、`FILES_API` |
| `config` | 鉴权、额度、模型/请求配置、不支持选项、上下文超限、发现/目录问题 | 是 | `AUTH`、`INVALID_CONFIG`、`MODEL_UNSUPPORTED`、`CONTEXT_WINDOW_EXCEEDED`、`UNSUPPORTED_OPTION` 等 |
| `budget` | 非预期 `max-tokens` 且无正文（本地方案/输出上限问题，不是模型答错） | 是 | 证据型，无固定 code |
| `unknown` | 未归类运行错误；保守地 invalidating | 是 | `UNKNOWN`、`PI_AI_ERROR`、旧插件未识别的任意码 |
| `skipped` | 计划内跳过（无视觉模态、适配器不支持 stop、预算未发请求等） | 否，且不计入 checked | — |

**旧兼容码**：`RATE_LIMITED`、`TOO_MANY_REQUESTS`、`SERVER_ERROR`、`OVERLOADED`、`SERVICE_UNAVAILABLE`、`BAD_GATEWAY`、`GATEWAY_TIMEOUT`、`ECONNREFUSED`、`ECONNRESET`、`ENOTFOUND`、`EHOSTUNREACH`、`ENETUNREACH`、`ECONNABORTED`、`EPIPE`、`EAI_AGAIN`、`UND_ERR_*` 等只映射到 `infra`（重试/不重试见表），不会映射到 `model`。

### 重试策略

`isTransientFailure()` 现在直接复用分类表：

- 重试：`RATE_LIMIT`、`SERVER`、`TRANSPORT`、`STREAM_CLOSED`（旧码里的 429/5xx/网络码同样）；
- 不重试：`TIMEOUT`、`ABORTED`、配置/鉴权、模型输出类、budget、unknown。

所以真实网关的 `TRANSPORT` / `ECONNREFUSED` 在 `retry=1` 下会自动重试一次；旧实现因为只匹配 `socket hang up` 等文案，漏掉了它。

## 探针字段

`summarizeProbe()` 与 `runTarget.emit()` 会写入：

| 字段 | 说明 |
|---|---|
| `failureClass` | `none model infra config budget unknown skipped` |
| `failureReason` | 如 `transport`、`rate-limit`、`auth`、`budget-exhausted`、`model-output`、`invalid-tool-arguments` |
| `failureSource` | `code` / `status` / `timing` / `evidence` / `verdict` / `skip-reason` / `aggregate` / `stored` |
| `invalidating` | 是否让成绩不可信（`infra/config/budget/unknown` 为 true） |
| `retryable` | 是否允许自动重试（仅瞬时网络/限流/服务端类） |
| `infra` | 旧布尔字段兼容，等价于 `failureClass === 'infra'`；**不要再用它判断 config/budget/unknown** |
| `status` | 适配器返回的 HTTP status（若有） |

注意：`probe.infra` 保留给旧读取方，现在的 invalidating 判定应读 `probe.invalidating` 或 `probe.failureClass`。

### 套件行为

- **能力**：`infra/config/budget/unknown` → `skipped`（`infra-error` / `config-error` / `budget-exhausted` / `unknown-error`），这些原因在 `EXEMPT_SKIP_REASONS` 中，不计入能力权重分母；整轮 invalidating 率由 `run.failureSummary` 决定。多轮/方差/工具闭环任一轮非模型失败都按此跳过，不能被最后一轮的成功覆盖。
- **安全**：非模型失败 `skipped`、`score:null`，不计入安全分母；不再把 `max-tokens` 空正文当 `空回答` 得 0。
- **稳定性**：JSON 纪律的 invalidating 样本保留在 discipline 计数但 `stabilityScore` 会剔除；`truncate` 探针按设计 max-tokens 豁免；`cancel` 探针的主动中止按原逻辑 `ok:true`（不是失败）。
- **Agent**：任一轮 `lastProbe.invalidating` → 整个探针 `skipped`、不按 0 分；`ok=false` 且 `finish=stop`（回答未满分）才是 `model`。
- **burst / load 聚合**：按子调用分类取最严重者（invalidating 优先）；聚合壳不会被误判成 `unknown`。`burst` 的 `ok` 仍要求全部成功。
- **preflight**：见下节。

## 整轮有效性

`run.failureSummary`（并镜像到 `summary` 与索引摘要）：

```json
{
  "checked": 4,
  "invalidating": 3,
  "byClass": { "none": 1, "model": 0, "infra": 3, "config": 0, "budget": 0, "unknown": 0, "skipped": 0 },
  "rate": 0.75,
  "threshold": 0.05,
  "invalid": true
}
```

- `checked` 不含 `skipped`（计划内跳过、适配器能力跳过）；`invalidating = infra + config + budget + unknown`。
- 兼容旧读取方：`run.infra = { errors: invalidating, checked, rate, threshold, invalid, byClass }`。`run.infra.errors` 现在是 invalidating 总数，不是只有 infra。
- `invalidating rate > infraErrorThreshold`（默认 `5%`）→ `run.status = 'invalid'`、`run.invalid = true`、`run.invalidReason` 写明分项；`axes` 全 null、`grade = 'n/a'`、`rank = []`，不出分。
- **`retryOf` 不再豁免 invalid 检查**：重跑只覆盖失败子集，但重跑里的断连/配置错误同样 invalid；只有无 invalid 时重跑才标 `partial`。
- `invalidReason` 示例：`infra-error-rate 0.75 > 0.05 (infra 3, config 0, budget 0, unknown 0)`；触发熔断时追加 `circuit-breaker ...`。
- `summary.invalidReason` 也会带上原因；`summary.failureSummary` / `summary.circuitBreaker` 落盘。
- 目标级 `target.failureSummary` 也保存（便于页面/工具按目标看归因）；`failuresOf()` 的失败明细带 `failureClass/failureReason/invalidating`。

旧记录没有 `failureClass` 字段时：读取方通过 `assessmentOf` / `classifyProbe` 根据已有 `ok/finish/code/status` 现场推导；`toSummary` 的 `infra` 旧结构保留。

## 连通性预检（preflight）

- 默认开启（`options.preflight !== false`）。每个本次要执行的目标，在跑任何套件前经真实 `ctx.llm` 发 1 个极小请求（`请只回复 OK。`，maxTokens=16，超时上限 30s，沿用 `retry`）。
- 预检结果会作为 `suite:'preflight', metric:'preflight', label:'preflight'` 的探针写入 `target.probes`：
  - 计入 `counts.calls/tokens`、`budgetRequests`、`maxCost`、`run.cost`（`bySuite.preflight`）与 `run.total`（目标 `total` 加 1）；
  - **不计分**：capability/security/stability/perf/load/agent 都只看自己的 suite；`truncationStats` 排除 preflight；`isFailedProbe` 排除 preflight（它每次 start 自动重跑，不进 `retryOf` 子集）；
  - 页面「有效观察」里会计入（non-skipped）；若预检失败会直接推高 invalidating 率。
- 预检只对 **非模型运行期失败**（`infra/config/unknown`）拦截：
  - 失败 → 写 `target.issues` / `run.issues`，跳过该目标全部套件，目标的 `probes` 只有 preflight；单目标时 invalidating 率 100% → `run.status='invalid'`，无 D；
  - 模型侧结果（`EMPTY_RESPONSE` 等 model 类）或 `ok` 的 `max-tokens` 不阻止后续评测：预检只证明链路可达。
- `preflight=false` 可关闭（预检探针/请求随之消失）；工具/界面默认开启。`/plan` 的 `probes/requests/tokens` 已把每目标的预检计入（`+1` 探针/请求、约 12/16 token 上限估算）；`buildPlan()` 仍只返回套件探针，`plannedProbes/plannedRequests` 为其派生。
- 预检也受请求/费用预算约束；预算不足时跳过预检并记 issue，不虚报 token。

## 熔断器（circuit breaker）

`lib/circuit-breaker.js`。只统计运行期失败 `infra/config/unknown`：

- 连续 `3` 个运行期失败 → 触发；或
- 至少 `8` 个有效观察且其中运行期失败率 `>= 25%` → 触发；
- `model` / `budget` / `none` 计为有效观察并**打断连续计数**；`skipped` 不计入；
- 触发后：当前探针写入后 `gate()` 立即阻止后续探针；`state.issues` 记录原因；目标 `status='partial'`；`run.status='invalid'`（即使 invalidating 率因分母较大未超过 5%，熔断本身也算 invalid）；
- `run.circuitBreaker` 快照：`tripped/reason/trippedAt/targetKey/probeLabel/probeSeq/consecutive/checked/invalidating/thresholds`；
- 关闭：`options.circuitBreaker=false`。

一次掉线网关因此最多消耗「预检 1 次」或「3 个连续失败」就停，而不是把 50 个探针全打成 0 分。熔断器只观察套件探针；preflight 由整体的 invalidating 率单独拦截（它仍计入 `failureSummary.checked`，不进入 `circuitBreaker.checked`）。

## 回归测试

`test/failure-classification.test.mjs`（14 项）：

- 54 个 DSH 内置码全覆盖、不重码、class/reason/invalidating 校验；
- 文案无关性（TRANSPORT+任意文案 = infra；UNKNOWN+ECONNREFUSED 文案 ≠ infra）；
- status 兜底（无 code 429/401/503、`PI_AI_ERROR`+429、`HTTP_429/400`）；
- 超时/中止/模型码/预算/判分/跳过语义；
- `summarizeProbe` 字段、失败汇总、多子调用聚合；
- 熔断连续/比例两种触发；
- `callOnce` 对 TRANSPORT 自动重试一次；
- 集成：死网关 preflight 拦截 → invalid 无 D；运行中连续失败熔断并停止；AUTH → config invalid；`adapter-unsupported-stop` 先覆盖 skipped 再 emit 不被误计 config；`retryOf` 中 infra → invalid 不被 partial 覆盖。

验证入口：`node scripts/verify.mjs`（syntax + client build check + ESLint + tsc + 全部 node:test）。

## 已知边界

- 内置码表是 `dsh-llm` `0.3.0-rc.5` 的快照；升级 DSH 后应重新比对 `LLM_FAILURE_CODES` 并补测试（未识别的新码会进入 `unknown`，不会误算模型，但会 invalidate）。
- `unknown` 是保守策略：若是插件自身 bug 也会 invalid，而不是悄悄给模型打低分；需按 `failureReason/code/failureSource` 排查。
- 预检只验证链路可达；不能让模型侧返回内容正确，也不替代真实探针。
- preflight 让默认请求数/探针数每目标 +1；与旧记录的分母不完全同口径，不进入能力/安全/稳定性分数。
- 目标级 invalid 尚未单独成状态：多目标时一个目标预检失败可能只是一条 partial 目标 + 少量 invalidating；整轮是否 invalid 看总率（以及熔断）。
- 预算上限（如安全套件的 200/320 token）导致 `max-tokens` 的修复是 P0 第 3 项；本项只保证这类结果被标成 `budget` 而不是模型 0 分（安全/Agent/能力会跳过）。在预算修复前，高思考档下安全套件 invalidating 率可能超过 5% → 整轮 invalid，这是正确告警而非误判。
