# 续跑合并（resumeOf）与诊断重跑（retryOf）

> 适用版本：`dsh-model-bench` 0.2.0（P0-2）。实现：`lib/run.js`（`start` / `isRetryableProbe` / worker）、`lib/cost.js`、`lib/bench.js`、`lib/store.js`、`lib/tools.js`、`client/src/70-page.js`；回归：`test/retry-merge.test.mjs`。

## 两个动作，语义不同

| 动作 | API 字段 | 作用 | 产出 |
|---|---|---|---|
| **继续评测并出分** | `resumeOf: <baseRunId>` | probe 粒度续跑：复用成功/计划内跳过探针，只重跑失败、未确定、缺失探针，然后**合并成新的完整 run 正常计分** | `status` 正常为 `done`（或按 invalid 规则 `invalid`/`cancelled`），有 `axes` / `grade` / `rank` / 趋势；`baseRunId` 等溯源 |
| **仅重跑诊断** | `retryOf: <baseRunId>` | 保留旧模式：只重跑上一轮失败/未满分探针子集，**不计总分/等级/排名**，不进入趋势/速度池/漂移基线 | `status: 'partial'`，`axes` null，`grade: 'n/a'`，`rank: []`；`retryOf` 溯源 |

UI 结果页对应两个按钮：

- **继续评测并出分**（首选）→ `resumeOf`。只在非诊断记录、且运行不是 running/cancelling、且可续跑（invalid / partial / cancelled / interrupted 或存在可重跑探针）时显示。
- **仅重跑诊断（不出总分）** → `retryOf`。当存在明确失败/未满分探针时显示；文案已明确“不出总分”。

`retryOf` 与 `resumeOf` 互斥；同时传入直接报错。`retryOf` 产生的诊断记录（`retryOf` 有值且 `resumeOf` 为空）**不能**作为 `resumeOf` 的来源；服务端明确拒绝并提示回到原始 run。

## resumeOf 的合并规则

`runner.start({ targets?, options?, resumeOf })`：

1. **来源校验**
   - 找不到 → 报错；来源仍 running/cancelling → 报错。
   - 来源是 `retryOf` 诊断记录 → 报错（它只是失败子集，不是完整来源）。
   - `perfProfile` / `capabilityProfile` / `scoreProfile` 必须与当前版本一致；`suiteVersion`（若有）必须一致；`promptSetHash` 必须一致（按来源 options 在当前版本重算）。任一不一致 → 报错，要求重新完整评测，不混口径。
2. **沿用来源参数**：`options = resolveOptions(previous.options)`（含 `codeSeed`、套件、预算、effort、pricing 等）。传入的 `options` 不用于续跑；`targets` 可省略（默认来源全部目标），也可传子集。来源里没有的新目标走完整计划。
3. **probe key**：`suite::case`（无 case 用 `label`）。每个目标的 `buildPlan(options, baseTarget.meta)` 生成完整计划 key 集合。
4. **复用集合**：来源 target 中，key 在计划内、且 `isRetryableProbe(probe) === false` 的探针 → 克隆并标 `reused: true` / `reusedFrom: <baseRunId>`；旧记录没有 `failureClass` 时用当前分类器补算（不覆盖已有分类）。`preflight` 探针从不复用（完整复用目标除外，见下）。
   - 计划内跳过（`no-vision-modality` / `attachment-unavailable` / `adapter-unsupported-stop` / `completed-before-abort` 等）不重跑，作为已完成的跳过项留在合并数据集里。
   - 计划外/旧版本产生的旧探针忽略，不混入新 run。
5. **重跑集合**：`isRetryableProbe(probe)` 为 true 的旧 probe key，以及**来源里缺失但计划需要的 probe key**。`isRetryableProbe`：
   - `ok === false`；
   - `score < 1`（已评分但未满分）；
   - `invalidating === true`（infra/config/budget/unknown，包括 `budget` 的 `ok:true` 探针）；
   - 因运行期失败被跳过的 `skipped`（`infra-error` / `config-error` / `budget-exhausted` / `unknown-error`）；
   - 计划内跳过、`preflight` 不算。
   - 同一 key 同时出现失败与成功副本时保守整条重跑（不让旧成功掩盖失败）。
6. **执行**：partial 目标把复用探针放入 `target.probes`（重编号 seq 1..R），把需要执行的 key 作为 `target.onlyProbes` 交给 `runTarget`；开启 preflight 时对部分复用目标先做新的 preflight；`runTarget` 只跑 needed keys。`target.total = needed + reused + (preflight ? 1 : 0)`。全部计划 key 都可复用的目标走**零请求整目标复用**（`reusedFrom` 保持旧兼容，所有 probes 标 `reused`）。
7. **合并**：最终 `target.probes` = 复用探针 + 新 preflight（若执行）+ 新执行探针。对合并后的全集重新计算 `perf/capability/stability/security/truncation/failureSummary` 与 `axes/grade/profiles/rank`；`summarizeRun` 按普通 run 计算（不再传入 retry 标记）。稳定性 `discipline[]`（JSON 重复样本）不从 probes 现场推导，复用 json 探针时会连同旧 discipline 条目一起带回，新 JSON 探针只追加、不清空。来源 run 从本次分析 history 中排除，避免同一模型重复计数/被旧失败污染基线。
8. **有效性**：合并后仍按统一失败分类的 invalidating 阈值/熔断判定；剩余失败是模型失败可以正常出分（例如 56 探针里仍 1 个 model 失败），剩余 infra/config/budget/unknown 超阈值仍会 invalid。重跑合并 run 的 `status` 正常为 `done`。

## 增量统计（只算新增请求）

合并 run 同时保留完整探针集合（用于计分）与“本轮新增”的统计：

| 字段 | 含义 |
|---|---|
| `reusedProbes` | 复用自来源 run 的套件探针数（不含 preflight） |
| `newProbes` | 本轮新执行的套件探针数（失败/未确定重跑 + 缺失补跑；不含 preflight） |
| `retryAttempts` | 其中属于“来源已有、但失败/未确定”的 probe 重跑数；缺失补跑不算“重试”；`retryOf` 诊断模式下等于新执行探针数 |
| `baseRunId` / `resumeOf` | 来源 run；两者对合并 run 相同；正常 run 为 null；诊断 run `baseRunId = retryOf` |
| `counts.calls` / `tokensIn` / `tokensOut` / cache | **只统计本轮新增请求**（`run.counts` 语义与旧版一致：本轮实际发出的请求） |
| `run.cost` / `summary.cost` / `bySuite` | **只统计新增请求**（`computeRunCost` 跳过 `probe.reused === true`；`costPerSolved` 用新增成本除以合并能力分） |
| `summary.truncation` / `target.truncation` | **只统计新增请求中非预期 max-tokens**（`truncationStats` 跳过 reused、preflight、按设计的 truncate） |
| `target.probes` | 合并后的完整探针集合（用于计分/详情）；reused 探针带 `reused: true`、`reusedFrom` |
| `failureSummary` | 基于完整合并集合（判定最终结果是否可信） |
| `run.total` | 完整探针总数（reused + new + preflight），进度/总数按完整集合 |

`run.summary`（以及 `toSummary` 索引）也带 `baseRunId`、`retryAttempts`、`reusedProbes`、`newProbes`；`summary.used`/成本可通过 `run.counts` 读取。完整探针数与新增请求数的差异是有意的：**总分用全集，花费只算这次新花的**。

API 形态：

```json
POST /plugins/model-bench/api/runs
{
  "resumeOf": "20261224105744-e7908",
  "targets": [{ "provider": "magpie", "model": "qwenwork/deepseek-flash" }]
}
```

`targets` 可省略（沿用来源全部目标）；`options` 可省略/忽略，来源 options 为准。`model_bench` 工具：`action=run` 传 `resumeOf` 即可，`targets` 对该模式可省略。

## 典型结果

- 来源 run：56 个套件探针全失败（infra）→ invalid；点“继续评测并出分”（或 `resumeOf`）→ 重跑 56 个；55 成功、1 个模型未满分 → 新 run `done`、能力/稳定/综合/等级/rank 正常，`reusedProbes=0, newProbes=56, retryAttempts=56`，`failureSummary.byClass.model=1, infra=0, invalid=false`。
- 来源 run：3 成功 + 2 失败 → 只重跑 2 个；新 run 5 个探针（3 reused + 2 fresh），`counts.calls=2`，cost/truncation 仅新增；`retryAttempts=2`。
- 来源 run：网关闭死 preflight 拦截（invalid、只有 preflight）→ 网关恢复后 `resumeOf` 会重新预检并补齐全量计划（缺失探测），最终 `done`，`newProbes=计划探针数`，`retryAttempts=0`。
- 来源 run：全部成功 → 零请求整目标复用（`reusedFrom` 保留）；`counts.calls=0`；结果与来源同分。
- 来源 run：`retryOf` 诊断 partial → 不能作为 `resumeOf` 来源（报错）；诊断本身仍无 axes/grade。

## 边界与已知限制

- **兼容性**：只有当前 profile/suiteVersion/promptSetHash 相同的来源可合并；旧 DSH/旧口径或改动过判分/题面的记录不能混入，需重新完整评测。旧记录缺少 `failureClass` 时按当前分类器补算，但探针自身内容不重写。
- **诊断记录不可直接合并**：必须从原始 run 点“继续评测并出分”；这是有意的，避免把失败子集误当完整来源。
- **未完成的缺失探针**：缺失 key 会补跑，计入 `newProbes` 但不算 `retryAttempts`。
- **剩余失败**：模型失败可出分；infra/config/budget/unknown 超阈值仍 invalid；被熔断中止的目标保持 partial/无该目标成绩。
- **重复合并 run**：对全成功来源调用 `resumeOf` 会生成一份零请求的等价 done run（旧 `resumeOf` 语义兼容），会作为新的独立记录出现在历史中；UI 仅在 invalid/partial/cancelled/interrupted 或存在可重跑探针时显示“继续评测并出分”，正常全成功来源通常不会出现该按钮。
- **成本**：合并 run 的 `cost` 是本次增量；来源 run 的成本仍保留在来源记录里。跨两轮的总花费需相加，不能只看合并 run 的 `cost.total`。
- **旧 `resumeOf` 行为**：以前只复用“status=done 的完整目标”；现在向下扩展到 probe 粒度，并允许来源为 invalid/partial（缺失/失败会补跑），其余兼容（全复用目标仍有 `reusedFrom`、零请求）。
- **UI 仅为代码/端到端 API 回归**；没有做截图级视觉验证（构建/槽位已检查）。
