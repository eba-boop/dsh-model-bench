# 评测治理与发布流程（v0.5+）

## 1. 版本语义
- `perfProfile`：探针尺寸、语料、重复档位/输出长度变化时递增。
- `capabilityProfile`：能力题面、判分语义、题目集合变化时递增。
- `scoreProfile`：权重、综合公式、等级阈值、速度池规则变化时递增。
- `suiteVersion`：公开套件集与模板版本（`lib/cases.js` 的 `SUITE_VERSION` / `lib/public-suite.js` 的 `PUBLIC_SUITE_VERSION`）。
- `GRADER_VERSION` + 逐题 `graderHash`（`lib/cases.js`）：任何 grader 实现变更都会改变 hash；manifest 与排行榜记录保留该哈希，旧版 grader 代码与数据须保留 tag 以便复现。
- 插件 semver：功能/口径变更按 `MAJOR.MINOR.PATCH` 递增；manifest 协议为 `bench-spec-v1`，不兼容变更走 `bench-spec-v2`。

## 2. 迁移说明（当前口径）
- `2026-12-v3`：prefill 新增中文 ZH 档；prefill 与长上下文暗号文档同源；旧 perfProfile v2 不参与速度池。
- `2026-12-cap-v6`：P2 去重（compliance-benign 迁到 security）、收紧判据、chat 题改写轮换、结构化答案、grader hash 入档；旧 cap profile 不参与漂移与饱和统计。
- `2026-12-score-v3`：速度同批次优先/历史兜底、repeats/warmup 调整、加权模式字段、覆盖率门槛；旧 score profile 不参与速度池与排名。
- 每次变更在 CHANGELOG 追加“变更内容 / 影响指标 / 旧数据如何处理 / 迁移动作”。

## 3. 变更公告与旧版保留
- 题目或 grader 变更必须：升 `CAPABILITY_PROFILE`（或公开套件版本）、更新 `GRADER_VERSION`、写明迁移说明、保留旧版数据集与 grader 代码 tag（Git tag 或 `archive/` 目录），并更新 BENCHMARK_CARD。
- 旧口径数据保留只读展示（UI 灰显、标 `legacy profile`），不混入新速度池、漂移基线、任务适配排名。
- 至少 2 个独立主体（不同操作者/机器/网络）各复跑一轮并提交 `bench-spec-v1` 签名 manifest，经官方 runner 对账一致后才入榜；单主体结果只作为候选。
- 数据与原始输出（脱敏后）与代码一起公开；第三方可用 `scripts/bench-rejudge.mjs` 离线复判并比对 `manifestHash`/`graderHashes`。

## 4. 官方 Runner（v0.5 目标，部分落地）
- 固定 region 的容器镜像（`runner/Dockerfile`），显式 `effort`、`temperature=0`、固定 max_tokens 与 mirrorChat 系统提示哈希；重试不计入延迟（单列 `retryCount`），无重试为默认。
- 每个模型在 ≥3 个时段 × 3 天各跑一轮，取中位数；与 canary 同轮配对，发布相对 canary 比值；`lib/runner-schedule.js` 提供时段/中位数/canary 配对/重试分离的纯函数调度逻辑。
- 公开原始 JSONL、manifest 与 runner 脚本，允许第三方复跑提交对账。

## 5. 题目运维（区分度验收）
- 新题上线前需：顶配模型通过率 <95%、弱基线 >10%，否则撤题重做；记录难度/区分度/饱和度/通过率（`lib/irt.js` + `scripts/analyze-items.mjs`）。
- 饱和题（样本≥8 且 fullRate≥0.9）建议淘汰或降权，且必须升 profile。
- 私有密封集只通过 `DSH_MODEL_BENCH_SEALED_DIR` 加载，不入库；检测到污染（记忆化信号或人工确认）的模型版本下榜（`contaminationStatus`）。

## 6. 榜单呈现原则
- 主榜：能力（Bradley-Terry/Elo + 95% CI + 排名区间），标注“不显著差异”分组；不做单一总冠军。
- 分榜：各领域、速度（绝对指标 + CI；canary 相对比值辅助）、性价比（costPerSolved）、可靠性。
- 每格显式标注数据版本/日期/样本数；旧口径灰显；不确定时标「待定」而非强行给等级。
