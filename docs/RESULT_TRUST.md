# 结果页可信度提示（P0-4）

> 目标：打开结果页第一眼就知道“这次能不能信、该不该继续用这个分数”，而不是自己从 status/grade/失败明细里猜。
> 实现：`lib/trust.js`、`lib/run.js`（完成时 `run.trust`）、`lib/store.js`（索引摘要/旧索引升级）、`lib/tools.js`（工具输出）、`client/src/60-results.js`（`TrustPanel` + 分数遮罩）、`client/src/70-page.js`（结果页/历史/面板显隐）；回归：`test/trust.test.mjs`（8 项）。

## 五态

`run.trust.state`：

| state | UI 标题 | 含义 | usable |
|---|---|---|---|
| `trusted` | 本次结果可信（完整） | `status=done`；非模型/预算失败为 0；参与综合的目标三维（能力/速度/稳定性）齐全；无待定等级、无无等级目标、非探索模式 | true |
| `partial` | 结果可用，但有保留 | `status=done` 但至少一项保留：输出预算截断（低于 invalid 阈值）、低于阈值的运行期错误、部分目标未完成、综合缺轴（如速度缺失）、无 A–D 等级、等级待定、exploratory | true（需看保留项） |
| `invalid` | 本次结果不可信（无效） | `status=invalid` / `invalid=true` / 旧 `done` 记录按当前分类器重算后 invalidating 率 > 阈值；或熔断、能力覆盖率不足 | false |
| `diagnostic` | 诊断记录，不计总分 | `retryOf` 诊断重跑（非 `resumeOf` 合并）；只覆盖失败探针，无总分/等级/排名 | false |
| `incomplete` | 运行未完成，不能作为最终结果 | `running/cancelling/queued/cancelled/interrupted/partial`（非诊断） | false |

优先级：`invalid` > `diagnostic` > `incomplete` > `partial` > `trusted`。诊断 run 若同时 invalid，state 仍为 `invalid`，reasons 同时带 `diagnostic-rerun`。

**关键规则**

- 纯模型失败（`failureSummary.byClass.model`，如答错/未满分）**不会**降低可信度：它是有效的模型测量结果。只有 `infra/config/budget/unknown` 或预算截断/结构问题才影响“能不能信”。
- `invalidating` 率 = `(infra+config+budget+unknown)/checked`；`checked` 不含 `skipped`。
- 旧记录（无 `failureSummary`）由 `assessTrust` 用当前分类器从 `probes` 现场重算（只读，不改 run）；因此旧版“网关掉线但 status=done、grade=D”的记录会被判 `invalid`，不再可信。
- `basis.missing` 明确列出缺失维度（典型是 `speed`）：综合分/等级按已有维度归一的规则保留，但 `partial-axes` 原因会明说“综合分/等级不完整：缺少 速度…”，不再伪装成完整三维综合。
- 新增 `axes` 不完整时的 `grade` 保留策略：仍显示已有 grade（例如只跑稳定性得到 C），但 TrustPanel 会明确标注缺轴与“不能当作完整三维综合”。`trusted` 只在三维完整时成立。

## `run.trust` 结构（API/导出/索引）

```json
{
  "state": "partial",
  "usable": true,
  "diagnostic": false,
  "provenance": "direct",
  "reasons": [
    { "code": "partial-axes", "missing": ["speed"], "present": ["capability", "stability"] }
  ],
  "basis": {
    "axes": ["capability", "stability"],
    "missing": ["speed"],
    "complete": false,
    "hasOverall": true,
    "scoredTargets": 1,
    "totalTargets": 1
  },
  "failureSummary": {
    "checked": 56, "invalidating": 0, "rate": 0, "threshold": 0.05,
    "byClass": { "none": 55, "model": 1, "infra": 0, "config": 0, "budget": 0, "unknown": 0, "skipped": 1 },
    "invalid": false
  }
}
```

- `trust.reasons` 是结构化原因（后端不拼本地化文案）；UI 用 locale 的 `trustReason_*` 渲染。
- `trust.failureSummary` 是可信度使用的汇总（与 `run.failureSummary` 同口径；旧记录为当前重算）。
- 写入 `run.trust`、`run.summary.trust`、`toSummary` 索引摘要（`row.trust`）；`publicRun()` 对旧记录现场计算，`upgradeIndex` 会为缺 `trust` 的旧索引行从完整 run 重算回填。
- `model_bench` 工具输出新增 `trust` 对象与“可信度：…”文本行。

### reasons 代码

| code | 触发 | 关键字段 |
|---|---|---|
| `invalidating-failures` | invalid 且 invalidating>0 | `cause`（`infra/config/budget/unknown/mixed/other`）、`counts`、`checked`、`invalidating`、`rate`、`threshold`、`invalidReason?` |
| `circuit-breaker` | 熔断触发 | `reason`、`checked`、`invalidating`、`probeLabel`、`targetKey` |
| `capability-coverage` | 目标能力覆盖率不足 | `count` |
| `invalid-other` | 其他 invalid（无 invalidating 计数） | `invalidReason?` |
| `diagnostic-rerun` | retryOf 诊断 | `baseRunId` |
| `budget-truncated` | done 且 `byClass.budget>0`（低于阈值） | `count` |
| `non-model-failures` | done 且 infra/config/unknown>0（低于阈值） | `infra/config/unknown/checked` |
| `partial-targets` | done 但有目标 status≠done | `count` |
| `partial-axes` | 有 overall 目标但三维不全 | `missing[]`、`present[]` |
| `no-grade` | 目标 grade 为 `n/a`/空 | `count` |
| `grade-pending` | grade=`待定`/`gradePending` | `count` |
| `exploratory` | 探索模式 | — |
| `run-running` / `run-cancelled` / `run-interrupted` / `run-partial` / `run-incomplete` | 未完成类状态 | — |

## 结果页行为

1. **TrustPanel 第一屏置顶**（`data-trust-state` 可检查）：
   - 标题按 state 取 `trustTitle_*`；
   - 列出所有 reasons 的可读文本（例如 `invalidating-failures/cause=infra` 显示“基础设施错误：51/70 个探针失败（运行期失败合计 51/70 = 72.9% > 阈值 5%）。这不是模型能力分数。”）；
   - `invalid` 有动作提示“请先检查网关 / 模型 / 配置；修复后点击「继续评测并出分」…”；
   - `diagnostic` 提示回到原始运行；
   - `incomplete` 提示可继续补跑。
2. **不可用状态遮罩分数**：`run.trust.usable === false`（invalid / diagnostic / incomplete）时：
   - 结果表：等级 / 综合 / 能力 / Hard / 速度 / 稳定性列显示 `—`（不再显示旧 D/0 分）；
   - 目标详情：头部综合与等级、概览里的能力/Hard/稳定性/安全分、能力分组/难度表、profiles、speedRatio、Wilson 置信行隐藏；
   - 比较/适配/分析面板与漂移提示隐藏（避免用不可信分数派生推荐）；
   - 原始探针/性能指标仍可在详情 tabs 查看（作为观测事实，但顶部 TrustPanel 已说明不可信）。
3. **可用但部分（partial）**：分数保留展示；TrustPanel 列出保留项。典型：单目标默认三件套 → `partial-axes: missing [speed]`，明确“综合分 / 等级不完整：缺少 速度；当前按已有维度归一，不能当作完整三维综合”。只跑 security/stability 之类的 run 会有 `no-grade` / `partial-axes`。
4. **诊断记录**：TrustPanel 标题“诊断记录，不计总分”+ 原因；原 `diagnosticInfo` 提示由 TrustPanel 统一承担。
5. **历史列表**：meta 行在状态后追加 trust 简称（`trustShort_*`：可信 / 有保留 / 不可信 / 诊断 / 未完成），一眼区分“已完成但不可信/有保留/诊断”。
6. **旧运行兼容**：旧 run 的 D 分在 UI 被 `usable=false` 遮罩；`store.upgradeIndex` 会在新版本启动时补齐 `trust` 索引字段（只读重算，不改原 run 文件），`publicRun` 对未落盘的旧记录现场计算。

## 回归测试（`test/trust.test.mjs`，8 项）

- 三维完整 + 仅模型失败 → trusted；无综合等级 → partial(no-grade)；
- speed 缺失 → partial 且 `partial-axes.missing=['speed']`；只跑稳定性缺 capability+speed；
- budget 截断 / 低于阈值运行期错误 / partial 目标 / 等级待定 / 无等级 / exploratory → partial；
- invalid 的 infra/config/budget/unknown/mixed + 熔断 + 覆盖率；`cause`/counts 可生成“无效：基础设施错误 51/70”；
- 旧记录无 failureSummary 时从 probes 重算；旧 D 分 → invalid；旧诊断 run → diagnostic；
- diagnostic / incomplete（running/cancelled/interrupted）与 invalid 优先级；
- publicRun / RunStore 摘要带 trust；旧索引缺 trust 自动升级补齐；
- runner 完成写入 run.trust；只跑 stability 的 run 为 partial（缺能力+速度）但 usable=true。

`node scripts/verify.mjs`：syntax + client build check（113634 bytes）+ ESLint + tsc + **155 项 node:test 全过**。

## 已知边界

- 可信度是保守的规则评估，不替代人工检查：`partial` 代表“可用但需看原因”，`trusted` 仅当三维完整且无运行期/预算失败；模型答错（model）不会降低可信度。
- 综合分/等级的数值计算规则本次未改：缺轴仍按现有 `weightedOverall` 归一；只是结果页明确标出缺轴，不再让用户误以为是完整三维综合。`trusted` 不会在缺轴时成立。
- 单目标默认 run 通常 speed 分不足（同批 <3 且历史池 <8），因此 TrustPanel 会显示“缺少 速度”的 partial；这是有意的诚实提示，不是错误。
- 旧记录按当前分类器重新评估 failureSummary 可能与旧存储的 `status/grade` 不一致；UI 以 trust 遮罩旧分数（例如旧网关掉线 run 显示“不可信”而不是 D）。原 run 文件不被改写。
- `partial` 的“预算截断”指 budget 失败率未超过 invalid 阈值；超过阈值则 state=invalid（cause=budget）。
- 本次未做真实浏览器截图级视觉检查；组件经 esbuild 构建、locale 全键测试与 API/单元集成验证。
