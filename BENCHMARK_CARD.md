# BENCHMARK_CARD — dsh-model-bench

## 动机
为 DSH 已接入的渠道 × 模型提供可复现、可审计的横向评测：能力、速度、成本效率、可靠性与可选的公开/私有基准套件。目标是让团队在同一口径下做选型与回归，而不是制造单一“冠军”。

## 数据来源与构成
- **核心回归集**：本仓库 `lib/cases.js` / `lib/code-cases.js` 中人工设计、确定性判分的 32 道能力题（含代码、工具调用、长上下文、视觉、中文等），以及 6 道安全/鲁棒性题；默认可复现 seed，探索模式使用随机 seed 并标 `exploratory` 不进榜。
- **参数化生成题**：`lib/case-banks.js` 按 codeSeed 生成数学、逻辑、格式、摘要等变体，同一 run 内固定、跨 run 可轮换。
- **公开套件（可选）**：`lib/public-suite.js` 定义 MMLU-Pro、GPQA-Diamond、IFEval、MATH-500、AIME、HumanEval+、LiveCodeBench、BFCL v3、RULER、XSTest、MMMU、中文专项的固定套件版本与哈希；数据集本体通过 `DSH_MODEL_BENCH_PUBLIC_DIR` 从本地加载（仓库不内嵌受版权数据）。
- **私有密封集（可选）**：通过 `DSH_MODEL_BENCH_SEALED_DIR` 提供，不入库，用于检测训练污染。
- **运行数据**：真实 run 记录包含 provider 回传的 token 用量、耗时、逐探针原始输出摘要（脱敏）与成本；不包含 API Key。

## 指标与口径
- 能力分：固定基础权重（`saturationWeights` 默认关闭）；32 题全为确定性 grader；非白名单 skip 按 0 分计入，覆盖率 `scoredWeight/mandatoryWeight < 0.9` 整轮 invalid 不出分。
- 答案分/CI：按题目聚类 bootstrap 95% CI；CI 跨等级阈值时等级标「待定」；报告给 MDD。
- 速度：绝对指标（TTFT S/M/L/ZH、decode tok/s、ITL P50/P95、样本数、离散度、bootstrap CI）为主；相对项 = 同批次（同轮 ≥3 同口径目标）优先 / 历史池 ≥8 兜底；可选 canary 同轮 `speedRatio`；warmup 默认丢弃 1 次/档。
- 成本：每 1M tokens 价格表（`asOf`/`source` 可记录），`costPerSolved = 成本 / 能力通过率`；成本独立成轴，不混入能力分。
- 画像：能力 / 速度 / 成本效率 / 可靠性四维，权重预设公开于 `lib/profiles.js`（balanced/writing/code/agent/value）并给敏感度。
- 排名：同轮多目标可选 Bradley-Terry/Elo，bootstrap 95% CI、排名区间与不显著分组；不输出未经校准的单一总冠军。
- 统一失败分类（P0）：只按 `finish`/`code`/HTTP `status`/是否拿到响应分类，不读 `error.message`；`infra`（含真实适配器的 `TRANSPORT`/`ECONNREFUSED`）、`config`、`budget`、`unknown` 都是 invalidating，合计 >5% 或触发熔断即整轮 invalid（不出分、不出等级）；只有 `model` 才是模型能力失败。完整映射与边界见 [docs/FAILURE_CLASSIFICATION.md](docs/FAILURE_CLASSIFICATION.md)。
- 可靠性：默认每目标先发 1 个 `preflight` 连通性探针/请求（计入预算/成本、不计分）；连续 3 个运行期失败，或有效观察 ≥8 且运行期失败率 ≥25% 触发熔断并停止后续探针；`retryOf` 记录同样受 invalid 约束。稳定性分剔除 invalidating 样本；`max-tokens` 无正文（budget）不再判模型 0 分。
- 续跑合并（P0-2）：`resumeOf` 按 probe key 复用成功/计划内跳过探针，只重跑失败/未确定/缺失项，合并成完整 run 正常出分/等级/排名；请求数、成本、截断只统计新增请求，保留 `baseRunId/retryAttempts/reusedProbes/newProbes` 溯源。`retryOf` 仅保留为不计分诊断。
- 输出预算与截断（P0-3）：声明思考档时安全/Agent/stop/load 预算按思考档放大（安全/Agent 默认跟随 `capabilityMaxTokens`，可分别用 `securityMaxTokens`/`agentMaxTokens` 覆盖）；内容型探针空 `max-tokens` 用 2 倍预算重试一次，仍空标 `budget`/`budget-exhausted` 并从计分分母跳过（不再判模型 0 分）；Agent 保留真实 `finish`，稳定性 `truncate` 仍为按设计的 24-token 截断、不重试。
- 结果可信度（P0-4）：结果页顶部 TrustPanel 直接给出 `trusted / partial / invalid / diagnostic / incomplete` 五态与结构化原因；invalid/diagnostic/incomplete 遮罩等级与分数列（不显示旧 D/0 分），invalid 引导检查后「继续评测并出分」，诊断记录明确不计总分；速度等维度缺失用 `partial-axes` 明确标“综合分/等级不完整（缺少 速度…）”；旧记录按当前分类器只读重算并回填 `trust`，历史列表显示可信度徽标。
- 真实适配器集成测试（P0-5）：`test/real-adapter-integration.test.mjs` 用本地 OpenAI-compatible SSE mock server 作为上游，真实加载 `@deepseek-ai/dsh-llm-pi-ai@0.3.0-rc.5` + `@earendil-works/pi-ai`，经 `ctx.llm` 包装跑插件 `route → callOnce → 分类/预算/续跑`；7 项覆盖 ECONNREFUSED、断连熔断并保存现场、401/403/404、timeout、reasoning-only 空正文 budget（不判 0）、断连恢复 `resumeOf` 合并出 grade、hostVersion 从 env/DSH_INSTALL_DIR/Electron resources 读取（live 实测 0.3.0-rc.5）。`pnpm run verify` 自动包含，CI 发布门禁；无外部网络/密钥/付费模型。

## 版本与可复现
- 版本字段：`perfProfile`、`capabilityProfile`、`scoreProfile`、`suiteVersion`、`GRADER_VERSION`、`promptSetHash`、逐题 `graderHash`。
- 默认固定 seed（`OFFICIAL_CODE_SEEDS`）；`exploratory` 仅探索用、不进池/排名/趋势。
- bench-spec v1 manifest：`lib/bench-spec.js` 生成含模型快照、API 参数、版本、region、时间、样本数、题目/grader hash、脱敏逐题输出、环境指纹的 JSON；Ed25519 签名；`scripts/bench-rejudge.mjs` 可离线重判并校验 hash/签名。
- 旧口径 run 可展示但不参与新口径速度池、漂移、适配排名；响应/阈值等变更须升 profile 并在 CHANGELOG 写迁移说明。

## 已知偏差与限制
- 核心集只有 32+6 题，能力分上限与题型覆盖有限；不应把它当作通用能力全集。
- 题目判分为确定性规则（正则/结构化比较），存在过宽/过严风险；已收紧 4 条宽松规则并配 660 条 fixture，但不等于语义判分。
- 速度受本地网关、上游负载、时段影响；默认 repeats=3 + warmup 1，仅能给区间，不能消除全部噪声；canary 同轮比值优于跨时段比较。
- 公开套件完整题库与专用 grader 需本地安装数据；当前仓库只带框架与固定版本/hash。
- 进程沙箱在 Windows/macOS 未做 AppContainer/sandbox-exec/cgroup 强隔离；极强对抗代码应跑在容器/低权限账户内。
- 插件通过 `ctx.llm` 调用模型，成本取决于 provider 回传 token 与用户配置价格；未配置价格时成本为 null，不作为 0。

## 非目标用途
- 不用于安全能力红队认证或合规审计（安全套件仅为轻量规则探针）。
- 不用于未经授权的第三方站点/账号压测或绕过服务条款。
- 不把本工具结果作为模型上线唯一依据；请结合业务评测、人工评审与真实任务数据。
- 不承诺公开套件分数与原始论文官方分数一一对应（模板、提示、解析器、采样设置可能不同，需查看套件版本与 graderHash）。

## 治理摘要
- 题目/判分器变更：保留旧版题目数据与 grader 版本可复现；CHANGELOG 公告 + 迁移说明；变更后旧口径不混比。
- 入榜门槛：至少 2 个独立主体各自复跑一轮并提交签名 manifest，经 runner 对账后才算入榜。
- 详见 [docs/GOVERNANCE.md](docs/GOVERNANCE.md)。
