# Run JSON 结构说明（P2，精简版）

> 机器可读出口：`GET /plugins/model-bench/api/runs/:id`（完整 run；`?brief=1` 省略 probes）与导出 JSON。字段随版本只增不改语义；旧记录缺省字段按 `null`/`legacy` 兼容。

## 顶层

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 运行 ID（时间戳-随机） |
| `schemaVersion` | number | run 存储 schema 版本 |
| `status` | string | `running` / `done` / `cancelled` / `cancelling` / `partial`（retryOf）/ `invalid`（统一失败分类或熔断 / 覆盖率不足） |
| `createdAt` / `finishedAt` | ISO string | 起止时间 |
| `retryOf` | string\|null | 失败重跑来源 runId；重跑记录不入速度池/漂移 |
| `resumeOf` | string\|null | P0-2 续跑合并来源 runId；合并 run 正常计分/进排名/进趋势；与 `retryOf` 互斥 |
| `baseRunId` | string\|null | 来源 runId（`resumeOf ?? retryOf ?? null`）；正常 run 为 null |
| `retryAttempts` / `reusedProbes` / `newProbes` | number | 增量与溯源：重新执行的旧失败/未确定 probe 数、复用的旧套件探针数、本轮新执行的套件探针数（均不含 preflight；缺失补跑计 new 不计 retry） |
| `options` | object | 归一化后的完整选项：`suites`、`preset`、`repeats`、`stabilityRepeats`、`maxCost`、`pricing`、`loadConcurrency`、`loadWaves`、`agentRounds`、`mirrorChat`、`preflight`、`circuitBreaker`、`capabilityMaxTokens`、`securityMaxTokens`、`agentMaxTokens`、`analysis` 等 |
| `perfProfile` / `capabilityProfile` / `scoreProfile` | string | 口径版本（当前 `2026-12-v3` / `2026-12-cap-v6` / `2026-12-score-v3`） |
| `methodologyVersion` | string | `perfProfile/capabilityProfile/scoreProfile` 合并版本 |
| `weightMode` | string | `fixed`（默认固定权重）或 `adaptive`（开启 saturationWeights） |
| `pluginVersion` / `hostVersion` | string\|null | 插件与宿主版本（启动自检带入）；P0-5 起 `hostVersion` 从 env / `DSH_INSTALL_DIR/package.json` / Electron `resourcesPath`、`execPath` 下的 DSH 安装包读取（live 实测 0.3.0-rc.5），旧记录可能仍为 `unknown` |
| `hostInfo` | object\|null | 启动能力探测快照（llm/webServer/configEditor/attachments/tools/chatTemplate） |
| `cost` | object\|null | 实际成本：`{currency, mixedCurrency, total, byTarget[], bySuite{}}`；未配置价格为 null |
| `counts` | object | `{calls, tokensIn, cacheReadTokens, cacheWriteTokens, tokensOut}`；本轮新增请求（续跑合并的 reused 探针不计入） |
| `summary` | object | 汇总：`speedPool`、`truncation`（仅新增请求）、`rank`、`weightMode`、`cost`（仅新增请求）、`baseRunId`、`retryAttempts`、`reusedProbes`、`newProbes` 等 |
| `failureSummary` | object | P0 统一失败分类汇总：`{checked, invalidating, byClass{none,model,infra,config,budget,unknown,skipped}, rate, threshold, invalid}`；镜像到 `summary.failureSummary` |
| `invalidReason` | string | 无效原因（infra/config/budget/unknown 率、熔断、能力覆盖率等）；`summary.invalidReason` 同步 |
| `circuitBreaker` | object | 熔断快照：`{tripped, reason, trippedAt, targetKey, probeLabel, probeSeq, consecutive, checked, invalidating, consecutiveThreshold, minChecked, rateThreshold}`；镜像到 `summary.circuitBreaker` |
| `trust` | object | P0-4 结果可信度：`{state: trusted|partial|invalid|diagnostic|incomplete, usable, diagnostic, provenance: direct|merged|diagnostic, reasons[{code,...}], basis{axes,missing,complete,hasOverall,scoredTargets,totalTargets}, failureSummary{...}, invalidReason?, baseRunId?}`；镜像到 `summary.trust` 与 `toSummary` 索引（`row.trust`）；旧记录缺省时由 `publicRun`/`upgradeIndex` 用当前分类器只读重算 |
| `infra` | object | 兼容旧读取方：`{errors, checked, rate, threshold, invalid, byClass}`；`errors` 现在等于 invalidating 总数 |
| `saturation` / `advanced` | object | 饱和分析与进阶分析缓存 |
| `issues` | string[] | 运行级问题（预算/费用耗尽、分析初始化失败等） |
| `targets` | Target[] | 见下 |

## Target

| 字段 | 说明 |
|---|---|
| `key` / `provider` / `model` / `label` / `status` / `effort` / `grade` / `meta` | 路由、状态、实际生效档位、等级、模型声明；续跑完整复用目标带 `reusedFrom`（兼容旧）与 `resumedFrom`，部分复用目标带 `resumedFrom` / `reusedProbeCount` / `onlyProbes`（本轮补跑 key） |
| `axes` | `{capability, speed, stability, overall}`（0–100 或 null） |
| `capability` | `{score, cases, skipped[], groups{}, byDifficulty{easy,mid,hard}, variance[], caseStats[], baseScore, desaturatedScore, desaturatedDelta}` |
| `perf` | 绝对指标：`prefillTTFT{S,M,L,ZH}`、`decodeTps`、`itlP50Ms/P95Ms`、`burst`、`cacheReuse`、`reasoning`、`ttftJitter`、`ttftUnstable`、`longContext`、`samples`、`ci95`、`spread` |
| `speedSource` | `batch` / `history` / `pairwise`（样本不足、不计分）/ `null` |
| `speedReason` | `ttft-unstable` / `pairwise-too-small` / `insufficient-samples` / null |
| `speedPercentiles` | 速度维度 0–100 百分位（无则各项 null） |
| `probes[]` | 探针：`suite/case/label/group/weight/difficulty/ok/score/note/why/parts/ms/ttftMs/tokens...`；P0 增加 `failureClass` / `failureReason` / `failureSource` / `invalidating` / `retryable` / `status`（`infra` 旧布尔保留，仅 class==='infra' 时为 true）；P0-2 续跑合并的复用探针带 `reused:true` / `reusedFrom`；P0-3 预算重试的探针带 `budgetRetried:true` / `budgetRetry{fromMaxTokens,toMaxTokens,firstFinish,firstAttempts,firstOutputTokens,firstMs}`（attempts/ms/tokens 为两次真实请求之和）；`suite:'preflight'` 为每目标的连通性预检（不计分，计入请求/成本/invalidating）；`load` 探针带 `load{concurrency,waves,waveSeries[],latency,errorCodes}`；`agent` 探针带 `toolTrace[]`；配置价格时带 `cost`/`costCurrency` |
| `discipline[]` | 稳定性 JSON 纪律样本 |
| `stability` / `security` / `truncation` / `fit` / `drift` | 稳定性（含 Wilson 区间）、安全得分、截断统计、任务适配、漂移 |
| `failureSummary` | 目标级失败分类汇总（与 run 同结构）；`publicRun().failures` 明细带 `failureClass/failureReason/invalidating` |

## 选项与成本示例

```json
{
  "options": {
    "preset": "standard",
    "suites": ["perf", "capability", "stability"],
    "pricing": { "magpie::qwenwork/deepseek-flash": { "input": 2, "cacheRead": 0.5, "output": 8, "currency": "CNY" } },
    "maxCost": 5
  },
  "cost": { "currency": "CNY", "mixedCurrency": false, "total": 1.234, "bySuite": { "perf": 0.5, "capability": 0.7 }, "byTarget": [] }
}
```

- 价格单位：每 1,000,000 tokens 的货币金额；匹配顺序 `provider::model` → `provider::*` → `*::*` → `*`；未配置价格的目标 `cost=null`（不按 0 计）。
- `summary.rank` 只含 `status === 'done'` 且 `axes.overall` 有限的目标；`partial` 只展示已得轴。
- 报告快照：`test/fixtures/golden-run.json` 对应的 `test/fixtures/snapshots/golden-run.{md,html,csv}`。
