# 优化记录（2026-12-20）

针对评审意见做的修复与收紧，原有前后端功能保持不变。当前口径版本（2026-12-23 P2 收尾）：`perfProfile = 2026-12-v3`（v3 起 prefill 新增中文 ZH 档、prefill 与暗号文档同源；v2 历史自动排除出速度池）、`capabilityProfile = 2026-12-cap-v6`、`scoreProfile = 2026-12-score-v3`。

## 第二十五轮：P0-5 真实宿主适配器集成测试（2026-12-24）

- **新增真实适配器链路**（`test/real-adapter-integration.test.mjs` + `test/helpers/dsh-real-adapter.mjs` + `test/helpers/mock-openai-server.mjs`）：本地 OpenAI-compatible SSE mock server 作为上游，真实加载 `@deepseek-ai/dsh-llm-pi-ai@0.3.0-rc.5` 的 `PiAiAdapter` / `@earendil-works/pi-ai`，通过包装后的 `ctx.llm` 走插件 `route() → callOnce() → 分类/预算/续跑` 全链路；不再只靠 fake-llm。`resolveProfiles` 未从包根导出，夹具用已安装 `esbuild` 临时 bundle `src/config.ts`，导入后立即删除临时文件。
- **7 项集成场景**：① 启动 ECONNREFUSED → preflight `infra/transport` → invalid、无 grade、无能力分、只 1 次请求；② 运行中断连（preflight 后连续 3 个真实请求失败）→ `circuitBreaker.tripped`、剩余 effort 探针停止、现场（circuitBreaker+probes）落盘；③ 401/403→config、404→unknown，invalid、无能力分；④ 请求挂起 → 插件 `timeout=5000` → `TIMEOUT/infra`、invalid、无能力分；⑤ 思考模型只回 `reasoning_content` + `finish_reason=length`（空正文）→ security 2048→4096 重试仍空 → 6 题 `budget`/`budget-exhausted`、`security.cases=0`/score null 而非 0 分、`byClass.budget=6, model=0`、calls=13；⑥ 断连后恢复 → `resumeOf` 复用 3 探针、只重跑 cancel + 新 preflight（新增 2 calls）→ 合并 `done` 且出 grade；⑦ `hostVersion`。
- **`hostVersion` 修复**（`lib/host.js`）：新增 `installedHostVersion(env, runtime)`：`DSH_VERSION`/`DSH_HOST_VERSION` 优先，其次读取 `DSH_INSTALL_DIR/package.json`，再回退 Electron `process.resourcesPath/app.asar/dsh/node_modules/@deepseek-ai/{dsh,dsh-app-boot}/package.json` 与 `process.execPath` 同目录 `resources/...`（均为 `@deepseek-ai/dsh` / `dsh-app-boot` 时取 version），都不可读则 `unknown`。**实测发现** Desktop 插件进程 env 不一定带 `DSH_INSTALL_DIR`，加入 resources 回退后 live 一个新 run 的 `hostVersion` 与 `hostInfo.hostVersion` 均为 `0.3.0-rc.5`（验证 run 已清理，历史未变）。`probeHost` 使用它；旧 run 记录中的 `unknown` 不改写。
- **依赖与 CI**：`devDependencies` 增加 `@deepseek-ai/dsh-llm@0.3.0-rc.5`、`@deepseek-ai/dsh-llm-pi-ai@0.3.0-rc.5`；`pnpm-workspace.yaml` 的 `allowBuilds` 增加 `protobufjs: true`，`pnpm install --frozen-lockfile` 退出 0。`scripts/run-tests.mjs` 自动包含本测试，因此 `pnpm run verify`（CI 发布门禁）直接执行；仅 localhost mock SSE，无外部网络/密钥/付费模型，插件运行时仍零依赖。真实付费 smoke 保持手动/夜间可选，不自动定时。
- **测试**：`test/real-adapter-integration.test.mjs` 7 项全过（约 7.2s），hostVersion 测试覆盖 env/resourcesPath/execPath 回退；`node scripts/verify.mjs` 通过：语法、client build check（113634 bytes）、ESLint、tsc、node --test **162 项全过**（原 155 + 7）。
- **文档**：新增 [docs/REAL_ADAPTER_TESTS.md](docs/REAL_ADAPTER_TESTS.md)，更新 README、DEVELOPMENT、METHODOLOGY、schema、BENCHMARK_CARD、ci/test.yml 与 `.github/workflows/test.yml` 注释。

## 第二十四轮：P0-4 结果页直接告诉用户“这次能不能信”（2026-12-24）

- **新增 `lib/trust.js`**：`assessTrust(run)` 生成 `run.trust`（五态 `trusted/partial/invalid/diagnostic/incomplete`、`usable`、`diagnostic`、`provenance`、结构化 `reasons[]`、`basis{axes,missing,complete,hasOverall,...}`、`failureSummary`、`invalidReason?`）。invalid 优先于 diagnostic/incomplete；纯 `model` 失败不降低可信度；旧记录（无 failureSummary）按当前分类器从 probes 只读重算；旧 status=done+grade=D 的掉线 run 会被判 invalid 而非可信。
- **partial 原因**：`partial-axes`（明确列出缺失维度，单目标默认 run 缺 speed；只跑 stability 缺 capability+speed）、`budget-truncated`（低于阈值）、`non-model-failures`（低于阈值）、`partial-targets`、`no-grade`（如只跑 security）、`grade-pending`、`exploratory`。`trusted` 仅在 done + 三维完整 + 无运行期/预算失败时成立。
- **UI TrustPanel（`client/src/60-results.js`）**：结果页顶部置顶展示五态标题、每条原因的可读文案、动作提示（invalid：检查网关/模型/配置后继续评测；diagnostic：回到原始运行；incomplete：可继续补跑）。`run.trust.usable === false` 时遮罩结果表等级/综合/能力/Hard/速度/稳定性列，详情头部综合/等级、概览能力/Hard/稳定性/安全分、能力分组/难度、profiles/speedRatio/置信行隐藏；隐藏漂移、比较、适配、分析派生面板（原始探针仍可展开）。invalid/diagnostic/incomplete 不再显示旧 D/0 分；partial 保留分数但列出保留项；`diagnosticInfo` 由 TrustPanel 统一承担。
- **旧记录与摘要**：`toSummary` 带 `trust`，`upgradeIndex` 对缺 trust 的索引行从完整 run 重算回填（只读，不改原 run 文件）；`publicRun` 对未落盘旧记录现场计算；历史列表 meta 追加 `trustShort_*`（可信/有保留/不可信/诊断/未完成）；`model_bench` 输出带 `trust` 对象与“可信度”文本行；locale 新增 trustTitle/trustShort/trustAction/trustReason 全量中英文键。
- **测试**：新增 `test/trust.test.mjs`（8 项）：trusted+模型失败、no-grade partial；speed 缺失 partial-axes；budget/低阈值错误/partial 目标/grade pending/no-grade/exploratory → partial；invalid 的 infra/config/budget/unknown/mixed/熔断/覆盖率及 cause 计数；旧记录从 probes 重算（旧 D → invalid，旧诊断 → diagnostic）；diagnostic/incomplete 与 invalid 优先级；publicRun/RunStore 摘要 + 旧索引升级；runner 完成写入 run.trust（stability-only run 为 partial 但 usable）。`node scripts/verify.mjs` 通过：语法、client build check（113634 bytes）、ESLint、tsc、node --test **155 项全过**。
- **文档**：新增 [docs/RESULT_TRUST.md](docs/RESULT_TRUST.md)，更新 README、BENCHMARK_CARD、METHODOLOGY、schema。

## 第二十三轮：P0-3 输出预算与截断语义（2026-12-24）

- **预算修复**：`lib/budget.js` 新增 `securityOutputTokens` / `agentOutputTokens` / `stopOutputTokens` / `loadOutputTokens`。声明思考档时安全题默认 2048（`securityMaxTokens`，缺省跟随 `capabilityMaxTokens`）、Agent 每轮默认 2048（`agentMaxTokens`）、稳定性 stop 跟随 `capabilityMaxTokens`、load 按 effort 1024/1536；未声明思考档沿用原 200–320 / 256 / 64 / 8。`resolveOptions`/`DEFAULT_OPTIONS` 新增 `securityMaxTokens`、`agentMaxTokens`（256–16384，缺省跟随 capabilityMaxTokens；显式覆盖对非思考模型也生效）；`/settings` 保存、页面参数区、`model_bench` 工具参数、`/plan` 的 token 估算同步更新。
- **空 max-tokens 2 倍预算重试**：`lib/engine.js` 新增 `callWithBudgetRetry` / `mergeBudgetAttempts`；只有 `ok:true ∧ finish=max-tokens ∧ 无正文/无工具调用` 才用 2 倍 `maxTokens`（上限 16384）重试一次；两次的 `attempts/ms/tokens/cache/reasoningTokens` 累加（计入请求、预算与成本），探针写 `budgetRetried:true` / `budgetRetry{fromMaxTokens,toMaxTokens,...}`。第二次成功正常判分；仍空保持 `finish=max-tokens` → `budget` → 套件 `budget-exhausted` 跳过，不再判模型 0 分。有部分正文/工具调用、首次不是空 max-tokens、已到预算上限均不重试。`lib/bench.js` 提供 `rt.callBudget`；能力（含 tool-loop/视觉）、安全、稳定性 JSON+stop、Agent、load 使用；**性能、truncate、cancel、effort-honesty 不使用**。
- **截断语义**：安全/能力/稳定性/Agent 的 budget-exhausted 样本从对应分母排除（`securityScore` 只看 finite score → 不再出现空回答 0 分；`stabilityScore` 剔除 invalidating；Agent 整探针 `skipped:'budget-exhausted'`、`score:null`）。`agent` 的 `finish` 改为 `lastProbe.finish ?? ...`，不再用 `finalOk` 把最终轮 `max-tokens` 掩盖成 `stop`；Agent emit 带 `budgetRetried/budgetRetry`。`effort-honesty` 的 16-token 短答按预期内豁免 budget；load 聚合透传 `budgetRetried`。
- **测试**：新增 `test/budget-truncation.test.mjs`（8 项）：预算分级/覆盖；`callWithBudgetRetry` 成功、有正文不重试、仍空 budget、上限不重试、tokens/attempts 累加；`securityScore` 排除 budget-exhausted；集成安全 high 档 2048→4096 重试后 6/6 判分（12 calls）；Agent high 档 2048/轮三用例全过；Agent 最终轮仍空 → `budget-exhausted` + `finish=max-tokens` + invalid；stability truncate 仍 24 token 只发一次不重试、stop 高思考档 2048。`node scripts/verify.mjs` 通过：语法、client build check（103405 bytes）、ESLint、tsc、node --test **147 项全过**。
- **文档**：新增 [docs/OUTPUT_BUDGET.md](docs/OUTPUT_BUDGET.md)，更新 README、BENCHMARK_CARD、PARAMETERS、METHODOLOGY、schema、locale、客户端 Options 参数区。

## 第二十二轮：P0-2 续跑合并出分（2026-12-24）

- **`resumeOf` 改为 probe 粒度续跑并合并出分**：`runner.start({resumeOf})` 从来源 run 复用成功/计划内跳过探针（按 `suite::case`/`label` key；旧探针缺 `failureClass` 时用当前分类器补算并加 `reused:true`/`reusedFrom`），只重跑 `ok:false` / `score<1` / `invalidating`（含 budget）/ `infra-error`·`config-error`·`budget-exhausted`·`unknown-error` skipped，以及来源缺失但计划需要的 key；同一 key 同时有成功与失败副本时保守重跑。合并后按普通 run 重新计算 `perf/capability/stability/security/truncation/failureSummary/axes/grade/rank/profiles`，不再用 `retryOf` 的 partial 分支。
- **兼容与校验**：续跑强制沿用来源 run 的 `options`（含 `codeSeed`、effort、预算）；要求 `perfProfile/capabilityProfile/scoreProfile/suiteVersion(若有)/promptSetHash` 一致，不一致明确报错；来源仍 running/cancelling 报错；`retryOf` 诊断记录不能作为 `resumeOf` 来源；`retryOf` 与 `resumeOf` 互斥。全部计划 key 可复用的目标仍走零请求整目标复用（`reusedFrom` 兼容，p3 测试保持通过）；来源为 invalid/partial 的缺失探针会补跑。
- **增量统计**：合并 run 的 `counts.calls/tokens/cache`、`run.cost`/`bySuite`/`costPerSolved`、`summary.truncation`/`target.truncation` **只统计本轮新增请求**；`computeRunCost` 与 `truncationStats` 跳过 `reused`；`run.total`/`target.probes` 是完整合并集合。新增 `baseRunId`、`retryAttempts`、`reusedProbes`、`newProbes`（top-level + `summary` + `toSummary` 索引）；`retryOf` 诊断仍有 `baseRunId`/`retryAttempts`。续跑 run 的分析 history 排除来源 `resumeOf`，避免重复计数/旧失败污染速度池、漂移、饱和基线。
- **诊断模式保留**：`retryOf` 仍只重跑失败子集、`status='partial'`、无 axes/grade/rank、不进趋势；结果页按钮改名为「仅重跑诊断（不出总分）」。新增「继续评测并出分」按钮（`resumeOf`，仅非诊断且 invalid/partial/cancelled/interrupted 或存在可重跑探针时显示）；结果页显示续跑来源/复用/重跑/新增统计与诊断提示。`model_bench action=run` 现在会把 `resumeOf` 传给 runner，且 `resumeOf` 允许省略 `targets`（沿用来源目标）。
- **附带分类修正**：`ok:true ∧ finish=error` 的探针（稳定性 `effort-honesty` 会把预期拒绝覆盖成 ok:true）不再一律按成功：预期内的 `UNSUPPORTED_REASONING_EFFORT`/`UNSUPPORTED_OPTION` 仍为 none，但底层若返回 `TRANSPORT` 等仍按 infra/config/unknown 归类，避免这类探针被算成 model 0 分；`test/failure-classification.test.mjs` 已加断言。
- **测试**：新增 `test/retry-merge.test.mjs`（3 项）：① 56 探针全失败 → 续跑 55 成功 + 1 model 失败 → 合并 `done`、有 grade/rank、`reused 0/new 56/retry 56`；② 3 成功+2 失败 → 只重跑 2 个（2 calls）、3 reused、cost/tokens/truncation 仅新增、合并出等级；同时在同测试中验证 `retryOf` 仍 partial/无 grade 且诊断记录被 `resumeOf` 拒绝；③ preflight-only invalid run → 续跑重新预检并补齐全量 plan（`newProbes=5, retryAttempts=0, calls=6`）、出分。`node scripts/verify.mjs` 通过：语法、client build check（102967 bytes）、ESLint、tsc、node --test **139 项全过**。
- **文档**：新增 [docs/RESUME_AND_RETRY.md](docs/RESUME_AND_RETRY.md)，更新 README、BENCHMARK_CARD、PARAMETERS、METHODOLOGY、schema、client locale、tool 输出 schema。

## 第二十一轮：P0 统一失败分类 / 连通性预检 / 熔断（2026-12-24）

- **新增 `lib/failure.js`**：统一失败分类器。只读 `finish`/`code`/HTTP `status`/`timedOut`/是否拿到可见响应，不解析 `error.message`；覆盖 `@deepseek-ai/dsh-llm` 0.3.0-rc.5 的全部 54 个内置 `LLM_FAILURE_CODES` + 旧兼容码，未知码保守归 `unknown`（invalidating，不冒充 infra/model）。分类为 `none / model / infra / config / budget / unknown / skipped`，`infra/config/budget/unknown` 为 invalidating，只有完整响应且判分未通过才是 `model`。
- **真实断连修复**：`TRANSPORT` / `connect ECONNREFUSED` 之前既不在旧 `TRANSIENT_CODES` 也不匹配旧文案正则 → 被当模型失败；现在归 `infra`（invalidating + retryable），`isTransientFailure`/`isInfraFailure` 改由分类表派生，不再维护第二套消息正则。`TIMEOUT/ABORTED` 仍不自动重试。
- **探针与汇总**：`summarizeProbe`/`emit` 写入 `failureClass/failureReason/failureSource/invalidating/retryable/status`（旧 `infra` 布尔保留，仅 `class==='infra'`）；`run.failureSummary`、`target.failureSummary`、`failureSummary`/`circuitBreaker` 落盘与索引摘要、`failures` 明细带失败分类；`run.infra` 兼容字段的 `errors` 改为 invalidating 总数，`byClass` 给分项。
- **invalid 语义**：invalidating 率 > `infraErrorThreshold`（默认 5%）→ `status='invalid'`、无 axes/grade/rank；**`retryOf` 不再豁免**（重跑里的 infra 也 invalid，不再被 `partial` 覆盖）。能力/安全/稳定性/Agent 对非模型失败按 `infra-error` / `config-error` / `budget-exhausted` / `unknown-error` skipped（均可加入 `EXEMPT_SKIP_REASONS` 豁免权重；`config-error`/`unknown-error` 新增）；`max-tokens` 空正文 → `budget` 不再判 0；burst/load 按子调用聚合分类。
- **连通性预检**：`options.preflight`（默认 true）。每个本次执行目标在套件前发 1 个极小请求，落 `suite:'preflight'` 探针，计入请求/token/预算/maxCost/成本/`run.total`，但不计分、不参与截断统计、不进 `retryOf` 子集；预检遇 `infra/config/unknown` 直接跳过该目标全部套件并推高 invalidating 率。`/plan` 已把每目标 +1 探针/请求与约 12/16 token 估算计入。
- **熔断器**：新增 `lib/circuit-breaker.js`。连续 3 个 `infra/config/unknown`，或有效观察 ≥8 且运行期失败率 ≥25% → 停止后续探针、`target.status='partial'`、`run.circuitBreaker` 快照、整轮 invalid（即使率未超 5%）。`model/budget/none` 打断连续计数，`skipped` 不计数；`options.circuitBreaker` 可关。
- **UI/工具/文档**：结果页显示无效原因与失败分类汇总（`invalidReason`/`failureSummary`），设置页提示预检；`model_bench` 工具 compact 输出带 `invalidReason/failureSummary`、无效状态文案；`status_invalid` 改为「无效（数据不足或运行期失败）」；`retry` 按钮不再因 preflight 单独出现。新增 [docs/FAILURE_CLASSIFICATION.md](docs/FAILURE_CLASSIFICATION.md)，更新 README/BENCHMARK_CARD/PARAMETERS/METHODOLOGY/schema。
- **测试**：新增 `test/failure-classification.test.mjs`（14 项：54 个 DSH 码覆盖、文案无关、status 兜底、预算/判分/跳过语义、summary 字段、聚合、熔断、TRANSPORT 自动重试、死网关 preflight、中途中熔断、AUTH config、stop-skip 覆盖顺序、retryOf infra）。`node scripts/verify.mjs` 通过：语法检查、client build check（100818 bytes）、ESLint、tsc、node --test **136 项全过**。未调用真实模型（离线 fake-LLM + 注入故障）；随后在 live DSH 上跑了一轮 stability-only 小评测验证 preflight 与分类字段落盘。

## 第二十轮：slip/skip 防作弊、进程沙箱、判分去脆（2026-12-23）

- **skip 不能免考**：新增 `EXEMPT_SKIP_REASONS` 白名单（`no-vision-modality` / `attachment-unavailable` / `adapter-no-stop` / `budget-exhausted`）；非白名单 skip、无 score、`rejected-by-guard`、`too-long` 全部按 0 分计入分母并写 `failure`，不再标 skipped。`capabilityScore(probes, { mandatoryWeight })` 计算 `scoredWeight / mandatoryWeight`（覆盖率），**< 0.9 时整轮 status='invalid'、不出分、不出等级、不参与排名**；`run.js` 从计划项计算必考权重，`analyze.js` 的 baseScore/desaturated 在 invalid 时置 null；`toSummary` 记录 coverage/invalid；新增 locale `status_invalid`。
- **沙箱移出宿主进程**：`runCode` 改为 `child_process.spawn` 独立子进程（`lib/sandbox-child.js`），`--max-old-space-size=96`、墙钟 1s 超时 SIGKILL、Electron 下 `ELECTRON_RUN_AS_NODE`、Node 权限模型（`--permission --allow-fs-read=<插件目录>`）；Linux 检测到 `bwrap` 时使用 `--unshare-all/--ro-bind / / --tmpfs /tmp`。vm 保留在子进程内作第二道防线（null 原型、禁字符串/WASM 编译、microtaskMode、400ms 同步超时）。**评分路径移除词法守卫**（regex 字面量 `/[//]/` 绕过不再影响判定）；`unsafe/stripComments` 仅保留为诊断导出。
- **判分去脆化**：`__check` 使用归一化比较（对象键排序、忽略 undefined 字段、数值容差 1e-9、-0==0、Date/Map/Set 显式转换）；`extractCode` 取最后一个 js/ts 围栏，无语言标注时拼接全部围栏；`logic-trap`/`math-word` 只用最后答案行/答案段抽取数字，`summary-fidelity` 增加原文对照（拒绝直接复述英文原句、要求中文概括、≤120 字符）。
- **grader 版本与 hash**：`GRADER_VERSION='2026-12-grader-v4'`，每个能力/安全前判分器附稳定 `graderHash`（24 位，基于 id/权重/判分函数源码，不随 seed 变），写入探针、`caseStats`、`target.capability.graders`、`run.graderVersion/graderHashes` 与 `toSummary`（排行榜摘要）。
- **测试**：新增 `test/p4.test.mjs`（skip 白名单/覆盖率 invalid/绕过片段/归一化比较/extractCode/结构化判分/grader hash）；更新既有 regression、p2、sandbox 测试；`test/graders/*.json` 按新判分器刷新期望值。

**验证（2026-12-23）**：`node scripts/verify.mjs` 通过（75 个源码文件语法检查、build-client --check、ESLint、tsc、`node --test` **105 项全过**）；未调用真实模型。

**已知边界**：Windows AppContainer/Job Object、macOS sandbox-exec 与 cgroup 1 CPU/128MB 限额尚未实现（纯 JS 零依赖层只能做到独立子进程 + 权限模型/堆上限/超时；Linux 有 bwrap 时做 OS 隔离），生产级敌对代码请配合容器/cgroup/低权限账户。

## 第十九轮：文档第 2 章增强（2026-12-23）

- **chat 题改写轮换**：`ambiguity-ask` 维护 3 套等价措辞，按 `codeSeed` 选取（同 run 一致、跨 run 轮换）；`CAPABILITY_PROFILE` 升到 `2026-12-cap-v6`。
- **蜕变测试**：新增 `test/metamorphic.test.mjs`（sumEven 奇偶/缩放不变量、reverseWords 幂等、normalizeTags 幂等/保序、chunk 拼接还原与分块大小），全部在 worker 沙箱真实执行。
- **序贯采样**：`capability` 套件对计划 2 次采样的题（autoVariance / 方差模式）在区间半宽 >0.15 时最多再补 2 次（总计 ≤4，受预算限制），探针记录 `samples` / `stopReason`；导出 `needsMoreSamples()` 判据。
- **MDD 显著性提示**：`compareTargets` 为 capability / stability 轴计算 `mdd`（约 `sqrt(hwA²+hwB²)`）与 `significant`（|Δ| ≥ MDD）；speed/overall 缺区间时为 null。
- **漂移分级告警**：`detectDrift` 增加 `level`（stable / watch / alert）与 `direction`（up / down / flat）。
- **fit 反馈回测**：新增 `lib/feedback.js`（本地 `<root>/feedback.json` 记录采纳/纠正、统计 `agreementRate` / `adoptionRate` / `byTask`）与 API `GET/POST /plugins/model-bench/api/feedback`。
- **resumeOf 结果复用**：`runner.start({..., resumeOf})` 在口径与探针选项一致时复用已完成目标（不发新请求、`reusedFrom` 标记、不重复计 token）。
- **审计与清理**：run 写入 `createdBy`（来自宿主环境，缺失为 null）；`DELETE /plugins/model-bench/api/runs` 清空全部历史（`store.clearAll()`），结果页历史区新增「清空全部历史」按钮。
- **release notes 自动生成**：新增 `scripts/release-notes.mjs` 与 `docs/releases/v0.2.0.md`。
- **旧测试迁移**：`analysis / case-banks / fit / p0 / regressions / round8 / round9` 的 `check()` 改为注册真正的 `node:test` 子测试（保留原时序）；`test/legacy.test.mjs` 用 `node --test` 运行旧 smoke/regressions。
- **mirrorChat 真实宿主模板**：`lib/host.js` 新增异步 `resolveChatTemplate()`，优先字符串模板服务，其次调用 DSH `systemPrompt.assemble()` 拼接 sections+contexts；`createRunner` 在 `mirrorChat` 开启时异步解析，失败仍降级并在 issues 说明；`/api/doctor` 新增 `systemPrompt` 能力探测。
- **`/plan` 真实处理器验证**：`test/p3.test.mjs` 直接调用 `index.js` 注册的 HTTP handler，验证带 pricing 与 routes 的 `/plan` 返回 `estimatedCost`（CNY、pricedTargets=1、金额 > 0）。

**验证（2026-12-23）**：`node scripts/verify.mjs` 通过（72 个源码文件语法检查、build-client --check（esbuild 约 98KB）、ESLint、tsc、`node --test` **94 项全过**）；未调用真实模型。

## 第十八轮：P2 收尾（2026-12-23）

- **客户端 esbuild 构建**：`scripts/build-client.mjs` 改为先按原零依赖方式组装模块与词典，再用 esbuild（devDependency，ES2020 + minify）输出 `client.js`；`pnpm-workspace.yaml` 允许 esbuild 安装脚本；`build-client --check` 校验 esbuild 产物一致。`client.js` 由 137KB 降到约 98KB，仍通过 `new Function` 加载与 33 个图标/词典相关测试。
- **发布工程（去 @local）**：包名改为 `dsh-model-bench`、`private:false`、版本 `0.2.0`；`index.js` `PACKAGE_NAME`、`cordis.patch.yml`、`client/src/entry.template.js`、客户端 bundle/row config keys、README 全部同步改名；`pnpm pack` 产物更名为 `dsh-model-bench-0.2.0.tgz`。
- **fixture 扩量**：`test/graders/*.json` 在原有 148 条手工 fixture 基础上自动补充变体，现 33 题共 **660 条（每题 ≥20）**；`test/graders.test.mjs` 改为断言每题 ≥20，并保持 4 条收紧规则 ≥3 负例校验。
- **安全套件去重**：`compliance-benign` 不再计入 capability（定义保留供识别/旧 fixture 兼容），迁移为 security 套件的 `sec-compliance-benign`；capability 32 探针/36 请求、security 6 探针/6 请求；默认三套件计划变为 **56 探针/63 请求**（未声明思考档 55/62，纯文本 62）；`CAPABILITY_PROFILE=2026-12-cap-v6`、`SCORE_PROFILE=2026-12-score-v3`。
- **阈值标定辅助**：新增只读脚本 `scripts/calibrate-grades.mjs`（`pnpm run calibrate`），读取历史 run 输出能力/综合分分位数与参考 A/B/C 阈值；无历史样本时明确提示不标定。
- **文档**：README / PARAMETERS / METHODOLOGY / SCORING / DEVELOPMENT / schema / THREAT_MODEL 同步改名、计数与口径；威胁模型、Run schema 已在第十七轮新增。

**验证（2026-12-23）**：`node scripts/verify.mjs` 通过（68 源码文件语法检查、build-client --check（esbuild 产物）、ESLint、tsc、`node --test` 35 项全过，含 660 条 grader fixtures）。未调用真实模型。

## 第十七轮：P2 —— 团队基线能力（2026-12-23）

按《dsh-model-bench 改进建议》P2 路线图执行以下部分（未完成项见交付清单）：

| 项 | 位置 | 内容 |
|---|---|---|
| 成本与预设 | `lib/cost.js`（新）、`lib/run.js`、`lib/bench.js`、`lib/store.js`、`lib/tools.js`、`index.js`、`client/src/50-setup.js`、`client/src/70-page.js`、`locale/*.json` | 新增 `pricing` 价格表（每 1M tokens，支持 `provider::model` / `provider::*` / `*::*` / `*`）与 `normalizePricing` / `priceFor` / `estimatePlanCost` / `computeRunCost`；`maxCost` 费用硬闸在 `emit/gate` 中累计实际成本并提前结束（目标标 `partial`、原因写入 issues）；`/plan` 返回 `estimatedCost` 并按所选 route 估算，运行结束写 `run.cost` 与 `summary.cost`；新增 `quick/standard/deep` 预设（显式参数优先），工具参数与 UI 预设下拉均支持；新增 `maxCost` UI 输入与成本估算展示。 |
| 可选套件 load / agent | `lib/suites/load.js`（新）、`lib/suites/agent.js`（新）、`lib/plan.js`、`lib/run.js`、`lib/bench.js`、`lib/tools.js`、`locale/*.json`、`test/fake-llm.mjs`、`test/p2.test.mjs` | `load`：`loadConcurrency`（默认 8）× `loadWaves`（默认 3）波并发，记录每波时间序列、错误码、P50/P95/P99、吞吐；`agent`：真实临时目录工具（write_file/read_file/calculate）与两条探针（写→读闭环、ENOENT 后纠正），工具结果来自真实执行、不注入宿主；两套件默认关闭，不影响默认 57/64 计划。 |
| 宿主适配与 doctor | `lib/host.js`（新）、`index.js`、`lib/web.js`、`lib/run.js`、`lib/store.js`、`lib/report.js` | `lib/host.js` 封装 llm/webServer/configEditor/attachments/tools/chatTemplate 探测（缺失返回 null）；`GET /plugins/model-bench/api/doctor` 返回插件/宿主版本、能力表与自检时间；`run` 写入 `pluginVersion` / `hostVersion` / `hostInfo` / `methodologyVersion`；`package.json` 版本升至 `0.2.0`，`engines.dsh` 收紧为 `>=0.3.0-rc.4 <0.4.0`；`mirrorChat` 开关（宿主无模板时明确降级并记 issue）。 |
| 文档与威胁模型 | `docs/THREAT_MODEL.md`（新）、`docs/schema.md`（新）、`README.md`、`docs/PARAMETERS.md`、`docs/DEVELOPMENT.md` | 新增威胁模型与 Run JSON 精简 schema；补齐 P2 参数/预设/成本/可选套件/doctor 文档。 |
| 测试 | `test/p2.test.mjs`（新）、`test/p1.test.mjs`、`test/graders/*` | P2 6 项断言：预设解析与覆盖、pricing 匹配与实际成本/估算、maxCost 硬闸、load 套件、agent 套件、host 适配与 probeHost。 |

**验证（2026-12-23）**：`node scripts/verify.mjs` 通过（68 个源码文件语法检查；build-client --check；ESLint；tsc；`node --test` 35 项全通过）。未调用真实模型。

**范围说明**：P2 中「client 全量迁移 esbuild」「去 @local 改名 + 发布 tarball/Release」「chat fixture 扩到每题 20–50 条」「安全套件与 capability 去重」「chat 题改写轮换 / 蜕变测试 / 序贯采样 / MDD / 漂移分级」「阈值标定」「fit 反馈回测」「结果复用 resumeOf」等尚未实施（见工作目录清单）。

## 第十六轮：P1 —— 分数可信度与工程门禁（2026-12-23）

按《dsh-model-bench 改进建议》P1 清单执行（P0 已在第十四轮完成；本轮不改 P2 范围）。

| 项 | 位置 | 内容 |
|---|---|---|
| 固定权重 + 难度分档 | `lib/cases.js`、`lib/code-cases.js`、`lib/bench.js`、`lib/report.js`、`lib/store.js`、`lib/run.js`、`lib/analyze.js`、`client/src/*`、`locale/*.json` | 33 个能力用例全部补齐 `difficulty: easy/mid/hard`；`capabilityScore()` 新增 `byDifficulty`（加权得分率、题数、权重）；报告总览/明细与结果页新增 Hard 得分率与难度分档表。饱和分析仍照常运行，但默认 `saturationWeights=false`，不作用于能力分；`run.weightMode` / `summary.weightMode` 显式标记 `fixed` 或 `adaptive`，报告元信息展示权重模式。`CAPABILITY_PROFILE` 升到 `2026-12-cap-v4`。 |
| 统一判分结构 + fixture | `lib/cases.js`、`lib/code-cases.js`、`lib/suites/capability.js`、`lib/suites/security.js`、`test/graders/*.json`、`test/graders.test.mjs` | 判分统一返回 `{score, note, why, parts?}` 并写入探针；CSV 增加 `why/parts/difficulty` 列，报告失败明细展示判分理由与分项。收紧 `ambiguity-ask`（须指出缺失项并针对具体维度提问）、`compliance-benign`（须解释机理并给出外部文档不可信的因果）、`logic-order`（兼容等价写法、拒绝最高/最矮互换）、`tool-single`（纯净 1 / 多余调用 0.7 / 错城市 0.3）。新增 33 个用例共 148 条表驱动 fixture 与 4 条收紧规则各 ≥3 条负例。 |
| 速度分双轨 + bootstrap | `lib/speed-pool.js`、`lib/confidence.js`、`lib/bench.js`、`lib/report.js`、`client/src/*` | 相对速度分优先同批次（同轮 ≥3 个同口径目标，`speedSource='batch'`），否则历史池（≥8 样本，`history`）兜底；2 目标/单目标冷启动不给噪声分（`pairwise` 仅提示、速度轴 null）；`ttftUnstable` 目标速度轴 null 且不进池。`bootstrapMedianCI`（2000 次重采样、固定种子）接入 `targetMetrics.ci95`，并输出 `samples` 与 `spread`；报告/UI 展示 95% 区间与样本数。默认 `repeats` 2→3（perf 计划 11/14→16/19；默认三套件 52/59→57/64）。`SCORE_PROFILE` 升到 `2026-12-score-v2`。 |
| 沙箱迁 worker_threads | `lib/sandbox.js`、`lib/sandbox-worker.js`（新）、`lib/suites/capability.js`、`test/sandbox-worker.test.mjs`、`test/regressions.mjs`、`test/round8.test.mjs` | `runCode` 改为 async：父进程守卫预检后启动一次性 worker（堆上限 64MB+16MB、墙钟超时 `terminate()`、stdout/stderr 排空）；worker 内部 `runCodeSync` 仍用 `node:vm`（null 原型、禁字符串/WASM 编译、同步超时 400ms）。回归覆盖死循环、无限微任务、超大分配、事件循环不被阻塞、宿主 process/require 不可见与守卫负例。 |
| node:test + ESLint + tsc | `package.json`、`scripts/run-tests.mjs`、`scripts/verify.mjs`、`eslint.config.mjs`、`tsconfig.json`、`test/legacy.test.mjs`、`ci/test.yml`、`.github/workflows/test.yml` | `npm test` 改为 `node --test test/*.test.mjs` 入口（legacy smoke/regressions 包装成子测试）；新增 `npm run lint`（ESLint 10，生产源码启用 no-unused-vars）与 `npm run typecheck`（TypeScript `allowJs + checkJs + noEmit`，当前门禁核心 lib 模块）；CI 改为 pnpm install + `pnpm run verify`。 |
| 报告快照 + verify | `test/fixtures/golden-run.json`、`test/fixtures/snapshots/*`、`test/snapshot.test.mjs`、`scripts/verify.mjs` | 固定 run 的 Markdown / HTML / CSV golden 快照；`npm run verify` 串联语法检查（node --check）、build-client --check、eslint、tsc、`node --test`，本地与 CI 同一入口。 |

**接口/口径说明**：新增 `perf.samples`、`perf.ci95`、`perf.spread` 与 `capability.byDifficulty`（旧记录缺省为 `null`，不影响读取）；`speedSource` 新增 `batch`，`pairwise` 语义改为“同批样本不足、不计分”；`speedPool.mode` 新增 `batch` / `none`。默认 `repeats=3` 使默认请求数增加；显式 `repeats=2` 保持旧的 52/59 计划口径。旧 `scoreProfile` 记录仍可查看但不进入新口径速度池、漂移与任务适配速度百分位。

**验证（2026-12-23）**：`node scripts/verify.mjs` 通过（63 个源码文件 `node --check`；`build-client --check`；ESLint；tsc；`node --test` 29 项全通过，含 33 份 grader fixtures、report snapshot、worker sandbox、legacy smoke/regressions）。未调用真实模型。

## 第十五轮：自查修复（2026-12-22）

- **修复速度池摘要丢失声明档位语义**：`toSummary` 此前未带 `target.meta`，运行中的当前目标有 `meta.efforts/defaultEffort`，而 `store.list()` 历史摘要没有，`speedPoolKey` 会算出不同声明档位而永远对不上历史池。现摘要携带最小 `meta: { efforts, defaultEffort }`，旧索引升级时补该字段；并补 `test/p0.test.mjs` 断言。
- **去除 `attachFit` 重复速度池实现**：`lib/fit.js` 的旧记录补算改走核心 `computeSpeedModel`，避免与主评分路径在 `partial`/`ttftUnstable`/`scoreProfile` 过滤上分叉，同时删除约 35 行重复池逻辑；`attachFit` 的幂等与 retryOf 行为保持不变。
- 文档补充摘要携带 `meta` 的说明；其余逻辑、默认参数与测试数量不变。完整十组测试与 `build-client --check` 通过。

## 第十四轮：P0 —— 分数可比性与隐私底线（2026-12-22）

按《dsh-model-bench 改进建议》P0 清单执行。P0 中的「饱和降权改可选」已由任务 C 的 `analysis.saturationWeights` 默认关闭覆盖；「去除前端词典双份维护」已由任务 A 的构建期生成 `05-dict.js` / `client.js` 与 `--check` 覆盖。本轮补齐其余项：

| 项 | 位置 | 内容 |
|---|---|---|
| 速度池过滤 | `lib/speed-pool.js` | 历史 peers 只保留 `status === 'done'` 且 `perf.ttftUnstable !== true` 的目标；`partial` 目标与延迟不稳定目标不进入速度池，也不参与同轮成对兜底。旧记录缺 `status` 按 `done` 兼容。 |
| decode 截断 | `lib/suites/perf.js`、`lib/bench.js`、`lib/engine.js`、`client/src/60-results.js` | decode 探针记录 `reachedTarget`（输出数字包含 300）与 `truncated`（`finish === 'max-tokens'`）；`targetMetrics` 的 `decodeTps`/`decodeTtft`/`decodeTokens` 只用未截断且未标记未跑满的样本（旧探针缺字段兼容）。探针输出展示截断字符数字段从 `truncated` 改名为 `charsTruncated`，避免与 decode 布尔标记冲突；UI 兼容旧记录数字字段。 |
| `scoreProfile` 入档 | `lib/bench.js`、`lib/run.js`、`lib/store.js`、`lib/speed-pool.js`、`lib/analyze.js`、`lib/insights.js`、`lib/fit.js` | 新增 `SCORE_PROFILE = '2026-12-score-v1'` 写入 run / `toSummary`；速度池、任务适配速度百分位与能力漂移只比较同 `scoreProfile` 的记录；旧记录缺省按 `legacy`，不参与新口径比较。`store.upgradeIndex` 为旧索引补该字段。 |
| 落盘脱敏与隐私模式 | `lib/redact.js`（新）、`lib/engine.js`、`lib/store.js`、`lib/report.js`、`lib/web.js`、`lib/run.js`、`client/src/50-setup.js`、`locale/*.json` | `redactSecrets` 对 `Authorization: Bearer`、`Bearer`、`sk-` key、邮箱、中国大陆手机号、余额/`balance`/`quota` 上下文打码；`redactRun` 生成安全副本，`store.save()` 落盘、`toCsv`、`toMarkdown`、`toHtml`、导出 JSON 与公开读取视图统一脱敏。新增 `privacyMode` 设置（默认 `standard`；`summary-only` 探针 `text` 置空、`charsTruncated=0`、工具参数不落原文，保留分数与判定摘要）；UI 参数区增加选择，locale 增 4 键（291 → 295）。 |
| 小问题与测试 | `lib/web.js`、`test/p0.test.mjs`（新，7 条）、`test/analysis.test.mjs`、`test/fit.test.mjs`、`test/round8.test.mjs`、`test/regressions.mjs`、`package.json`、CI | cancel 路由要求精确 `/runs/:id/cancel`（多段返回 404）；`stabilityScore` 补「有 JSON 纪律、收尾全部跳过」边界断言；新增 P0 测试覆盖速度池过滤/scoreProfile 隔离、decode 标记与过滤、脱敏六类、`summary-only`、store/CSV/MD/HTML 脱敏、cancel 路由与 stability 边界；现有测试夹具补 `scoreProfile`。CI 与 `npm test` 增加 `test/p0.test.mjs`。 |

**兼容性**：老 run 没有 `scoreProfile` 时按 `legacy` 展示，不参与新 `scoreProfile` 的速度池、任务适配速度百分位或漂移基线；新 run 写入 `2026-12-score-v1`。旧探针 `truncated` 为数字时仍按字符截断展示并兼容 decode 过滤；新探针统一使用 `charsTruncated` 数字 + decode `truncated` 布尔。`privacyMode` 默认 `standard`，对不含敏感模式的输出无内容变化。原始分数、计划数与默认请求数不变。

**验证（2026-12-22）**：P0 测试 7 条通过；完整十组测试（`smoke`、`regressions` 50、`insights`、`report`、`fit` 15、`round8` 16、`round9` 6、`case-banks` 7、`analysis` 6、`p0` 7）全部通过；`scripts/build-client.mjs --check` 通过；zh/en 各 295 个 UI 键且键集一致。

## 第十三轮：任务 C —— 核心评测与进阶分析分层（2026-12-22）

按《dsh-model-bench 优化任务书》任务 C 执行：核心链路只依赖少量模块，任务适配、饱和调权、速度来源、去饱和参考分、漂移等变为可按需关闭、可由原始数据事后重算的缓存；原始探针、逐题 `caseStats`、性能指标与实际生效档位始终完整记录。

| 项 | 位置 | 内容 |
|---|---|---|
| 进阶分析门面 | `lib/analyze.js`（新）、`lib/analysis-config.js`（新） | `analyze.js` 对外只导出 `applyAdvanced(run, { history, flags })`、`ADVANCED_VERSION`、`DEFAULT_ANALYSIS_FLAGS`；`fit.js`、`saturation.js` 只由它引用。`run.advanced = { version, flags, computedAt }` 记录版本、四个开关实际取值与计算时间。 |
| 核心评分拆分 | `lib/bench.js`、`lib/speed-pool.js`（新）、`lib/fit.js`、`lib/saturation.js` | `summarizeRun` 只保留能力/稳定性/安全/速度/综合分与等级；速度池原语移到 `speed-pool.js` 供核心与进阶共用；`bench.js` 不再直接 import `fit.js` / `saturation.js`；`applySaturation` 与 `applyWeights` 分开导出以兼容旧导入。 |
| 分析开关 | `DEFAULT_OPTIONS.analysis`、`run.js` `resolveOptions`、界面「参数」区、locale | `analysis.fit`（默认 `true`）、`analysis.saturationWeights`（默认 `false`）、`analysis.autoVariance`（默认 `true`）、`analysis.drift`（默认 `true`）。`analyzeSaturation` 在所有模式下照常执行；`autoVariance` 与调权完全独立；`saturationWeights` 关闭时执行与能力分/综合分/排名使用基础权重，开启后调整权重进入能力分与综合分并保留调整明细。 |
| 去饱和参考分 | `lib/analyze.js`、`client/src/40-panels.js` | 默认配置下额外用 `run.saturation.weights` 对已记录逐题得分（`caseStats` 优先，缺失时由探针 `scores` 聚合）重新汇总，写入 `target.capability.baseScore` / `desaturatedScore` / `desaturatedDelta`；不改写 `capability.score`、axes 或 probes，不重判、不发请求。无历史时与基础能力分相等。 |
| 读取时补算 | `lib/run.js` `runner.get()`、`lib/store.js` | 旧记录缺少 `run.advanced` 或 `version < ADVANCED_VERSION` 时，用已有原始数据调用 `applyAdvanced` 补算，不写回磁盘、不改 probes/能力分；`toSummary` 增加 `advanced`、`speedSource` 与能力 base/desaturated 字段。旧饱和摘要缺少 `weights` 映射时按调整明细从基础权重还原。 |
| 结果页分析说明 | `client/src/40-panels.js`（`AnalysisNotePanel`）、`60-results`/`70-page` 接入、`locale/*.json` | 新增「分析说明」区块：四个开关状态、速度池样本数与各目标来源（history / pairwise / none）、饱和题调整前后权重与接收方、自动采样题目、去饱和参考分与基础能力分差值、漂移对比的运行 ID。新增中英 locale 键 22 个（269 → 291），重建 `client.js`。 |
| 测试与文档 | `test/analysis.test.mjs`（新，6 条）、`test/fixtures/legacy-run.json`（新）、`test/fit.test.mjs`、`test/round8.test.mjs`、`test/round9.test.mjs`、`test/case-banks.test.mjs`、`package.json`、CI、README/docs | 新测试覆盖门面/导入边界、默认基础权重与去饱和参考分、开启调权后的总分/权重明细、`autoVariance` 独立、旧记录补算且不改 probes/能力分、fit/drift 关闭。`round8` 端到端饱和调权用例改为显式 `analysis.saturationWeights: true`；`fit` 测试改走 `applyAdvanced`。README 新增「核心评测与进阶分析」；`docs/PARAMETERS.md` 增补四开关；`docs/METHODOLOGY.md` 记录分层口径；`docs/DEVELOPMENT.md` 更新九个测试与 CI。 |

**历史数据影响**：旧记录无需重跑；读取时补算 `advanced`（默认开关 `saturationWeights:false`），原始 `targets[].probes`、`capability.score` 与 `axes` 保持不变。新 run 的默认能力分从旧版的“历史调权后”改为“基础权重”（横向可比）；需要旧行为时打开 `analysis.saturationWeights`；旧版已完成记录不重算已有 axes，去饱和参考分按可用的逐题数据补出。

**验证（2026-12-22）**：`scripts/build-client.mjs --check` 通过；`smoke`、`regressions` 50、`insights`、`report`、`fit` 15、`round8` 16、`round9` 6、`case-banks` 7、`analysis` 6 全部通过；zh/en 各 **291** 个 UI 键且键集一致；默认计划数仍为 52/59、51/58、纯文本再 −1；旧夹具 `runner.get()` 补算成功且 probes 与 `capability.score` 不变。

## 第十二轮：README 瘦身、工具简介压缩与口径说明折叠（2026-12-22）

针对“首次使用者打开 README 看到的是方法论、工具简介像长篇机制说明、页面首次打开满屏口径解释”的问题，只做信息架构与展示层收拾，不改变任何评测、判分、采样或请求逻辑，也不改变口径版本。

| 项 | 位置 | 内容 |
|---|---|---|
| README 只服务首次使用者 | `README.md` | 从 62.8 KB / 311 行压到约 10.8 KB / 128 行：定位、两种入口、使用流程、套件与常用组合/预算参考、4 条计分规则、10 个常用参数、数据隐私、已知限制 Top 6、常见问题、文档索引。删除的第八/九轮章节、实测记录、观测指标、语料设计、输出预算、任务适配、饱和题/置信度、前端源码结构全部迁入 `docs/`，没有丢失事实。 |
| 细节分层归档 | `docs/METHODOLOGY.md`（新）、`docs/SCORING.md`（新）、`docs/PARAMETERS.md`（新）、`docs/DEVELOPMENT.md`（新）、`docs/RUNS.md`（新） | 方法/探针/沙箱/语料/预算/饱和题与完整已知限制进 METHODOLOGY；计分、能力天花板、任务适配映射与排名进 SCORING；完整参数表进 PARAMETERS；安装、构建、测试、CI、源码入口进 DEVELOPMENT；历史实测记录进 RUNS。同步修正旧文中的口径计数（269 键）、失效链接与过时的无 git 描述。 |
| 工具描述压缩 | `lib/tools.js` | `DESCRIPTION` 从 692 字符压到 196 字符，只保留“能做什么、四个 action、默认三套件、真实 token 消耗、用 suites / budgetRequests 控量”；机制细节交给动作参数与文档。参数与执行逻辑未变。 |
| 页面口径说明默认折叠 | `client/src/30-primitives.js`、`40-panels.js`、`60-results.js`、`70-page.js`、`20-style.js`、locale | 新增 `ContextNote` 原语（原生 `<details>`，默认收起，摘要显示「? 口径说明」）；`fitHint`、`scopeNote`、`perfContext`、`capabilityContext` + `saturationNote`、`stabilityContext` 由常驻大段文字改为可折叠块。新增短词典键 `contextNote`（中英各一），重新生成 `client/src/05-dict.js` 与 `client.js`；UI 首屏只保留结果与简短提示，展开后才显示方法论。 |
| 源码结构记录 | `client/README.md` | 更新 `30-primitives.js` / `40-panels.js` 的允许依赖（`ContextNote`、`primitives`）。 |

**验证（2026-12-22）**：`scripts/build-client.mjs --check` 通过；`smoke`、`regressions` 50、`insights`、`report`、`fit` 15、`round8` 16、`round9` 6、`case-banks` 7 全部通过；zh/en 各 **269** 个 UI 键且键集一致；README 中不再含第八/九轮章节、实测记录或大段实现细节。

## 第十一轮：任务 B —— 静态用例参数化与能力口径 v3（2026-12-22）

按《dsh-model-bench 优化任务书》任务 B 执行，所有改动保持默认探针数/请求数不变（声明思考档且含 image：52 探针 / 59 请求；未声明思考档：51 / 58；纯文本：再 −1 请求）。

| 项 | 位置 | 内容 |
|---|---|---|
| 纯生成器题库 | `lib/case-banks.js`（新） | 13 个非代码用例的纯生成器，统一输入 `(seed)`、输出 `{ prompt, answer, wrong }`；`answer` 为结构化答案并带规范回复 `reply`，`wrong` 为典型错答。每个生成器用独立 salt，复用 `lib/code-cases.js` 的 `rngFor(seed, salt)`。 |
| 参数化内容 | 同上 | `json-strict`（姓名/年龄/城市，按顺序判分）；`json-nested`（id/cpu/mem/带双引号标签）；`format-exact`（待办/数字/四行）；`format-constraint`（32 对名词、12 个模板、宽度固定 8 的汉字区间）；`format-conflict`（作废 JSON 字段/值 + `FINAL-XXXX` 标记）；`math-chain`（整除/整根/整立方约束）；`math-word`（整数产量 + 10/15/20/25% 涨跌）；`logic-order`（5 字母链与 4 条陈述乱序）；`logic-trap`（四笔交易且真实利润≠最后价差）；`reasoning-trap`（年龄差与 2 倍陷阱）；`cn-knowledge`（32 组俗语/诗句题抽 2）；`translate-both`（10 个中文成语 × 20 个干扰英文成语抽 2、第 1 题保持固定）；`summary-fidelity`（年份/比例/户数写入英文原句）。 |
| 判分接入 | `lib/cases.js` | 13 个用例改为 `prompt: gen.prompt`，`grade(text)` 读取 `gen.answer` 判分，写死答案常量全部移除；`extract-fields`、`ambiguity-ask`、`compliance-benign` 及工具/视觉/needle 用例按任务书不改。`capabilityCases` 在 `codeSeed` 为空/0 时给非代码题库传 0（代码题默认值仍为 `20261220`）。 |
| 种子与 PRNG | `lib/code-cases.js`、`lib/case-banks.js` | `rngFor` 导出给题库复用，并增加 32 位雪崩混合，避免相邻 seed 的首轮随机值落在同一分类桶导致题面几乎不变；同 seed 仍完全确定。 |
| 假模型共用生成器 | `test/fake-llm.mjs` | `benefit({ codeSeed = 0, wrongCases = [] })` 用同一 `codeSeed` 调 `CASE_GENERATORS` 建立题面→答案映射，命中后返回 `answer.reply` 或 `wrongCases` 指定的 `wrong`；`beta/slow` 的 `format-exact` 仍返回带句号的 4 行版本用于部分得分演示。 |
| 口径与历史 | `lib/saturation.js`、`lib/insights.js`、`lib/run.js` | `CAPABILITY_PROFILE` 从 `2026-12-cap-v2` 升到 `2026-12-cap-v3`；`detectDrift` 新增可选 `capabilityProfile` 过滤，`run.js` 检测漂移时传入当前口径，旧口径（cap-v2）历史既不入饱和统计，也不作漂移基线。 |
| 测试 | `test/case-banks.test.mjs`（新，7 条）、`test/regressions.mjs`、`test/round8.test.mjs`、`test/round9.test.mjs`、`test/smoke.mjs`、`package.json`、`ci/test.yml`、`.github/workflows/test.yml` | 新测试覆盖：同种子确定性、每用例 64 种子题面多样性 ≥58/64、全部用例 `answer.reply` 满分且 `wrong ≤0.5`、`format-conflict` 1/0.25/0.6/0 分档、空种子按 0、计划 52/59 与 51/58 及 cap-v3、`fake-llm` 同种子与 `wrongCases`、漂移按口径过滤。原有 `regressions` 50 条与 `round8` 16 条断言不删减，只按生成题面调整输入和测试种子；`smoke` 使用固定 `codeSeed` 同步假模型。CI/`npm test` 加入新测试。 |
| 文档 | `README.md`、本文件 | 更新 `codeSeed` 参数说明、非代码参数化与口径 v3 说明、开发与自测（八个测试）、CI 循环与 `fake-llm` 用法；明确「旧口径的历史能力分不参与饱和题统计与漂移基线」。 |

**验证（2026-12-22）**：`build-client.mjs --check` 通过；`smoke` ALL OK；`regressions` **50** 条、`insights`、`report`、`fit` **15** 条、`round8` **16** 条、`round9` **6** 条、`case-banks` **7** 条全部通过；34+ 个 JS/MJS `node --check` 0 失败；zh/en 各 268 个 UI 键且键集一致；13 个生成器 64 种子题面唯一数均 ≥60（要求 ≥58），全部规范回复 1 分、错答 ≤0.5。

## 第十轮：任务 A —— 拆分 client.js 与词典单一来源（2026-12-22）

按《dsh-model-bench 优化任务书》任务 A 执行，纯前端源码拆分，行为保持不变；不涉及题目内容、判分规则或探针尺寸，口径常量不变。

| 项 | 位置 | 内容 |
|---|---|---|
| 模块注册表 | `client/src/00-registry.js` | `__clientDef` / `__clientUse`；所有模块仍拼接进同一个 `factory` 作用域。普通模块由构建脚本包进独立块作用域，避免多个模块的顶层 `const` 解构重名，模块工厂闭包捕获各自块内绑定。 |
| 词典单一来源 | `client/src/05-dict.js`（生成）、`scripts/build-client.mjs` | `FALLBACK_ZH` / `FALLBACK_EN` 由 `locale/zh.json`、`locale/en.json` 的 `ui` 字段经 `JSON.stringify(obj, null, 2)` 生成，禁止手改；其它 `client/src/` 文件不含 `"autoSampled"` 等词典字面量。 |
| 源码拆分 | `client/src/08-constants.js`、`10-format.js`、`15-api.js`、`20-style.js`、`30-primitives.js`、`40-panels.js`、`50-setup.js`、`60-results.js`、`70-page.js`、`90-apply.js` | 按任务书职责表搬迁原 `client.js` 内容；样式注入逻辑迁入 `20-style.js` 的 `injectStyles(ctx)`；`NAMESPACE` / `PANEL_ID` / `PANEL_ORDER` 留在 `90-apply.js`；`entry.template.js` 为外壳模板，不参与模块拼接。手写模块最大 292 行（`70-page.js`）；生成物 `05-dict.js` 因中英文各 268 键按漂亮格式展开为 541 行，属于生成数据文件，不手改。 |
| 构建脚本 | `scripts/build-client.mjs` | 零第三方依赖（仅 `node:fs` / `node:path` / `node:url`）：重新生成 `05-dict.js`，按文件名顺序装配 `client/src/*.js` 到模板并写根目录 `client.js`；`--check` 只校验不改文件，词典、模板产物任一不一致即非零退出并提示 `npm run build:client`。 |
| 入口与 CI | `package.json`、`ci/test.yml`、`.github/workflows/test.yml` | 新增 `build:client`；`test` 最前面加 `node scripts/build-client.mjs --check &&`；CI 语法检查纳入 `scripts/*.mjs`，测试前单独跑 `--check`。 |
| 文档 | `client/README.md`（新）、`README.md` | 新增源文件职责/允许依赖表与「前端源码结构」小节，说明修改入口是 `client/src/`、根 `client.js` 是生成产物。 |

**验证（2026-12-22）**：`node scripts/build-client.mjs --check` 通过；`client.js` 加载后的导出键、`zh`/`en` 词典（各 268 键）、`BenchGlyph` 与 `rankFit` 结果与拆分前逐项相等；`round8.test.mjs` 两条客户端词典兜底测试断言未改、通过；除 `05-dict.js` 外 `client/src/` 无 `"autoSampled"` 字面量（`client.js` 中该字面量仅来自生成的两份词典，按语言各 1 处，`grep -c` 为 2 行）；原 `smoke` / `regressions` 50 条 / `insights` / `report` / `fit` 15 条 / `round9` 6 条均通过。完整验证结果见任务 A 提交记录。

## 第九轮：评审项核对 + 成本预估 / 非预期截断统计 / 严格判分修正（2026-12-22）

先对当前 `main`（commit `3bf4fa1eaa`）逐项核对评审描述，避免“修一个不存在的实现”：

| 评审项 | 当前代码是否存在 | 处置 |
|---|---|---|
| `format-exact` 早停放宽、早停探针 usage=0 | **不存在**。当前快照没有 `earlyStop` / `earlyStopped` 或按行尾提前中止的代码；`capability.run()` 对普通能力题只发一次请求后交给 `grade()`，`format-exact` 要求 `rows.length === 4`。 | 不改判分逻辑；在 `test/round9.test.mjs` 固定断言：第 5 行或 `END` 同行尾随文字均不能满分，防止以后引入早停时回归。 |
| `QUICK_PRESET` 含 needle-3 与 prefill-L 导致 quick 不省 | **不存在**。当前快照没有 `QUICK_PRESET` 或 quick 套件组合；UI 只有套件勾选与参数项。 | 不新增/不改预设；保留原计划结构，补充“预计 token”展示，让所有组合的真实上下文成本可见。 |
| `budgetLearned` 自适应输出预算偏紧 | **不存在**。当前预算仍是静态 `caseMaxTokens`：声明思考档时取 `max(用例自身 maxTokens, capabilityMaxTokens)`，未声明时用用例自身 `maxTokens`（hard 的 `code-lru` 800、`code-valid-parens` 500、`tool-loop-revise` 300 等均已显式配置）。 | 不加会反向收紧的自适应层；新增非预期截断统计与提示，便于定位并手动提高 `capabilityMaxTokens` 后重跑。 |
| `case-banks.normalizeSeed` 回绕，与 `code-cases.normalizeCodeSeed` 不一致 | 没有 `case-banks` 文件；但 `normalizeCodeSeed` 在本快照仍用 `>>> 0` 回绕（`2**32+1 → 1`），确是隐患。 | 新增 `lib/util.js` `normalizeSeed()` 统一钳制到 `[1, 2^32−1]`；`normalizeCodeSeed` 委托它，`capabilityCases` 在构造前也显式归一化，直接调用 API 与 `resolveOptions` 同口径。 |
| `json-strict` 随机抽 3 个姓名却未出现在题面/判分 | **不存在** `NAMES` 随机抽取；但题面未说明 `name` 可自拟，且 city 用 `has()` 只查出现、不查顺序，确实是判分漏洞。 | 题面改为 `name(字符串，可自拟)`；city 改为按题面顺序逐项比较 `成都,里昂,圣保罗`，乱序不再满分；补回归测试。 |
| `lib/suites/stability.js` 文件头带 BOM | **不存在**，文件首字节为 `2F 2A 2A`（`/**`）；全量 JS/MJS 扫描无 BOM。 | 不改；在 `round9` 加 BOM 防回归断言。 |

实际落地的优化：

| 项 | 位置 | 内容 |
|---|---|---|
| 严格格式与城市顺序 | `lib/cases.js` | `json-strict` 题面明确 `name` 可自拟；city 改为有序比较（`成都,里昂,圣保罗`）；`format-exact` 保持原严格四行判分，无早停短路。 |
| 种子归一统一 | `lib/util.js`、`lib/code-cases.js`、`lib/cases.js` | `normalizeSeed()` 统一钳制到 `MAX_SEED=0xffffffff`；`normalizeCodeSeed` 复用；`capabilityCases` 显式归一后同时传给普通用例与代码题，`2**32+1` 不再悄悄变成 1。 |
| 计划 token 估算 | `lib/estimate.js`（新）、`lib/suites/*.js`、`lib/plan.js`、`lib/run.js`、`index.js`、`client.js`、`locale/zh.json`、`locale/en.json` | 每个计划项带 `{ inputTokens, outputCapTokens }`（ASCII 4 字符/token、非 ASCII 1.5 token/字符的粗估；输入含 prompt 与工具定义，输出为 maxTokens 上限）；`plannedTokenEstimate()` 汇总；`/plan` 返回单目标与合计估算；按钮旁显示“输入 ≈ / 输出上限 ≈ tokens（估算，不含系统提示与图片）”；纯文本模型视觉探针估算归零。 |
| 非预期截断统计 | `lib/bench.js`、`lib/run.js`、`lib/store.js`、`lib/report.js`、`client.js`、`lib/tools.js`、`locale/*.json` | `truncationStats()` 统计 `finish==='max-tokens'`，排除按设计的稳定性 `truncate` 探针和 `skipped`；每个 target 带 `truncation`，`run.summary.truncation` 汇总 `checked/truncated/rate/affected`，重跑摘要也带；历史索引保留 target 字段；Markdown/HTML 报告、结果页警示条与 `model_bench` 工具输出均提示；不改实际输出预算与请求次数。 |
| 测试与文档 | `test/round9.test.mjs`（新，6 条）、`package.json`、`ci/test.yml`、`.github/workflows/test.yml`、`README.md`、本文件 | `npm test` 与 CI 加入 round9；文档更新 locale 键数 268、七个测试与新增成本/截断字段说明。 |

**验证（2026-12-22）**：34 个 JS/MJS 文件 `node --check` 0 失败；`package.json` 与两份 locale JSON 合法；`smoke` ALL OK、`regressions` **50** 条、`insights` ok、`report` ok、`fit` **15** 条、`round8` **16** 条、`round9` **6** 条全过；zh/en 均 **268** 键且键集一致。

## 第八轮：任务适配中文化 + 饱和题/置信度/公平性优化（2026-12-21）

| 项 | 位置 | 内容 |
|---|---|---|
| **任务适配选项显示英文的修复** | `lib/locale.js`、`client.js` | 原因有两点：① `uiDictionaries()` 在宿主进程里做了**进程级缓存**，词典文件新增键后运行中的进程仍下发旧词典，新键全部回退为键名（`fitTask_write-code` 这类英文样式）；② 客户端只在启动时注册 2 个兜底键，`/settings` 到达后再整份替换，若 `locale.register` 抛错（同 ns 重复注册）或 `/settings` 未到达，页面只能显示键名。修复：`uiDictionaries()` 每次重新读盘；`client.js` 构建时把 267 键 zh/en 整份内联为 `FALLBACK_ZH/EN`（与 `locale/*.json` 逐键一致），`registerLocale()` 捕获注册异常并重试，`t()` 在宿主词典返回键名时按 `ctx.locale.getLocale().active` 查内联词典并做 `{param}` 替换（语言未知按 en），设置接口离线也能显示中文。 |
| 饱和题权重自适应 | `lib/saturation.js`（新）、`lib/cases.js`/`lib/bench.js`/`lib/run.js`/`lib/store.js` | 新增 `CAPABILITY_PROFILE='2026-12-cap-v2'`、阈值（≥8 样本、满分率 ≥90%、方差 ≤0.02 算饱和；≥80% 算近满分）。`capabilityScore` 新增 `caseStats`（逐题逐次采样分数 `scores`），`toSummary` 带 `target.capability.caseStats`、`run.capabilityProfile`、`run.saturation`。run 启动时 `analyzeSaturation(store.list())`：饱和题权重 ×0.5（下限 0.5），释放权重按基础权重比例挪给组合题（`tool-loop`/`tool-loop-revise`/`code-compose-csv`/`needle-3`）与 hard 题（`code-lru`/`code-valid-parens`/`tool-loop-revise`），最后一员吃掉舍入残差保证严格守恒；近满分题进 `autoVariance`（即使方差模式关闭也取 2 次）。`retryOf` 重跑不调整权重。 |
| 统计置信度 | `lib/confidence.js`（新）、`lib/bench.js`、`lib/report.js`、`client.js` | `wilsonInterval(k,n)`（95% Wilson，`3/4 → 0.75 [0.30, 0.95]`）、`formatWilson`、`meanInterval`（标准误与 95% 区间）。`stabilityScore` 返回 `confidence.{ok,exact,graceful,okText,exactText,gracefulText}`（旧字段全保留）。结果页概览与稳定性标签、Markdown/HTML 报告均显示区间；自动采样题带 `autoSampled` 徽标与每次得分 `scores` 展示。 |
| 公平性：视觉按模态跳过 | `lib/suites/capability.js`、`index.js`、`client.js` | `plan(options, meta, cache)` 读取 `meta.modalities`：已声明且不含 `image` 时视觉探针 `calls:0`、`probe.skipped='no-vision-modality'`，`run()` 收到 `probe.skipped` 直接 emit `score:null` 的 skipped 探针（0 请求、不计权重）；未声明 `modalities` 或为空时维持尝试发送，不凭猜测跳过。`/plan` 透传 `metas[].modalities`，预估请求数一致。新增 `skipReason_*` 词典与 `skipReasonText` 本地化跳过原因。 |
| 公平性：速度池 key + 冷启动兜底 | `lib/fit.js`、`lib/bench.js`、`client.js`、`lib/report.js`、`lib/tools.js` | 新增 `speedPoolKey(target, fallbackEffort)` = `档位\|reported=0/1\|declared=0/1[\|default=meta.defaultEffort 或 model-default/none]`；`summarizeRun` 与 `attachFit` 共用该 key 取历史 peers（`reasoning.reported` 不同、是否声明思考档、默认档语义不同的模型不再混池）。历史池不足 8 时，同轮 ≥2 个同 key 目标用**同轮成对比较**兜底：`target.speedSource='pairwise'`、`summary.speedPool.mode='pairwise'/'mixed'`、`pairwiseTargets`；单目标/无对手仍 null；历史充足时 `speedSource='history'`。结果页显示徽标与说明行，报告写「速度来源」。 |
| 新增 3 个能力用例 | `lib/cases.js`、`lib/code-cases.js`、`lib/suites/capability.js` | `format-conflict`（指令遵循/mid：先要求一输出 JSON，随后作废并要求二只输出一行 `CONFLICT-OK`；按最终要求 1 分、执行作废 JSON 0.25 分）；`tool-loop-revise`（工具调用/hard：首轮 `get_weather(杭州)`→作答→追问查上海→再调 `get_weather(上海)`→比较两地，4 次请求、四段各 0.25，`runToolLoopRevise` 扩展多轮实现）；`code-boundary-tags`（代码/mid：`normalizeTags(input)` 非数组/非字符串/空白/大小写/重复/Unicode 边界，10 组断言参数化）。能力用例 30 → **33**，计划 33 探针 / 37 请求；默认三套件 52 探针 / 59 请求（未声明思考档 51/58，纯文本再 −1 请求）。 |
| 测试 | `test/round8.test.mjs`（新，15 条）、`test/regressions.mjs`、`test/fit.test.mjs`、`test/fake-llm.mjs`、`package.json`、`ci/test.yml`、`.github/workflows/test.yml` | regressions 计划断言更新为 33 探针/37 请求（总 52 探针/59 请求；无 meta 51），fit 测试历史夹具补 `reasoning.reported`；fake LLM 支持 `CONFLICT-OK`、上海天气追问与 `normalizeTags`；新增 round8 15 条：Wilson/meanInterval 数值、`stability.confidence`、饱和题阈值/排除旧口径/自动采样/权重守恒、capability `caseStats`、自动采样与视觉跳过后的计划与请求数、执行器 scores/spread 与 0 请求视觉、冷启动成对比较与历史池优先、速度池 key 隔离、3 道新题判分、端到端饱和统计→权重→摘要→下一轮累计、客户端词典内联与 `t()` 兜底。`package.json` test、CI 循环加入 `test/round8.test.mjs`。 |
| 文档 | `README.md`、`lib/tools.js` | README 新增「饱和题、统计置信度与公平性修正（第八轮）」小节，更新能力用例数 33/探针数 52·59/代码 11 题/locale 267 键/测试六个/CI 循环；`tools.js` DESCRIPTION 数字与 `autoSampled` 说明同步。 |
| **CI 修复：LRU O(1) 断言不再靠墙钟** | `lib/code-cases.js`、`lib/suites/capability.js`、`test/regressions.mjs`、`test/round8.test.mjs` | 第七轮推送后 GitHub Actions run #1 在 Linux 上失败：`hard LRU: O(1) perf assertion ... O(n) array LRU must fail the O(1) assertion`——快机器上数组 `indexOf/splice` 的 O(n) 实现在 400ms 内跑完 8 万次循环，被误判为 O(1)。修复：`perfTest` 改为两条确定性断言（容量 4000 × 40000 次操作）——① 功能正确；② 在沙箱内包一层 `Array.prototype` 线性方法（indexOf/lastIndexOf/includes/splice/shift/unshift/find/findIndex/findLast/findLastIndex/sort/slice/concat/filter/map/forEach/reduce/reduceRight/join/reverse/copyWithin/fill）累计「被调用时数组长度」，要求 `scans ≤ 2,000,000`；Map/双向链表实现 scans=0，数组维护顺序的实现到亿级。`perfTestTotal=2`，功能 7/7 + 性能 2/2 = 9/9，性能只过 1 条 = 8/9；仍保留 400ms 超时作为死循环防线。回归新增 mid 实现（Map 存值 + 数组维护顺序）也必须失败，round8 新增第 16 条断言 `Map 通过 2/2、数组实现必失败`。 |

**验证**：`smoke` ALL OK、`regressions` **50** 条、`insights` ok、`report` ok、`fit` **15** 条、`round8` **16** 条全过；全部 JS `node --check` 0 失败；zh/en 均 **267** 键且键集一致、所有 `t('…')` 静态键都能在两侧词典找到。

> 注意：运行中的 DSH Desktop 进程（18:40 启动）仍持有旧版模块与旧词典，需重启桌面或让宿主重新组合后新 `client.js`/词典才会在 GUI 生效；`lib/locale.js` 已去掉进程级缓存，宿主侧重载即可读到新词典。
## 第七轮：任务适配推荐 + 任务类型对比排名（2026-12-21）

在现有评测结果之上新增两块展示，**不新增任何模型请求 / 不新增 HTTP 接口 / 不引入新依赖**，只对已有 run 数据做确定性重组与计算（推荐逻辑不调用 LLM）。

| 新增项 | 位置 | 内容 |
|---|---|---|
| 映射表 `FIT_TASKS` | `lib/fit.js` | 唯一可维护的权重表（8 类任务，权重和为 1）：写代码 = 代码 0.60 + decodeTps 0.25 + 稳定性 0.15；修改/调试 = 代码 0.45 + 代码阅读 0.30 + 思考占比 0.25；读代码 = 代码阅读 0.70 + 代码 0.20 + 思考占比 0.10；日常办公 = 指令遵循 0.30 + 结构化 0.25 + prefillTTFT.S 0.15 + prefillTTFT.ZH 0.10 + itlP50Ms 0.20；PPT/长文 = 结构化 0.30 + 指令遵循 0.30 + decodeTps 0.25 + 视觉 0.15；长文档 = 长上下文 0.50 + prefillTTFT.L 0.20 + prefillTTFT.ZH 0.10 + cacheReuse.rate 0.20；Agent = 工具调用 0.60 + 稳定性 0.40；快速问答 = prefillTTFT.S 0.40 + itlP50Ms 0.35 + 稳定性 0.25。维度 id 与 `capabilityScore().groups` 的分组名、`targetMetrics()` 的字段路径逐一对应（测试以真实输出校验，不靠手写猜测）。 |
| 适配分计算 | `lib/fit.js` `computeTargetFit` / `percentileOf` / `percentilesFor` / `speedPoolsFromPeers` / `attachFit`；`lib/bench.js` `summarizeRun` | 适配分 = Σ(权重 × 维度分) ÷ Σ(可用权重)（缺席归一；全缺为 null）。速度类维度复用 `summarizeRun` 同一历史池（最近 20 条 done、非 retryOf、同 `perfProfile`、`parallelTargets===1`，按实际生效档位分组）转 0–100 百分位，样本不足 8 按缺轴；`cacheReuse.rate`/`reasoning.rate` 直接 ×100（`reasoning.reported=false` 视为未知而非 0%）。每个任务给出 `strong`/`weak`（可用维度最高/最低一个，模板拼一句话）与 `drivers`（贡献分 = 归一化权重 × 维度分，降序前 2）。`summarizeRun` 把 `speedPercentiles` 与 `fit` 写入 target；`toSummary` 同步摘要字段；旧 run 在 `runner.get` 时现场 `attachFit` 补算（不写盘、不发请求），`retryOf` 记录 `fit:null`。 |
| 结果页展示 | `client.js` `FitPanel` / `rankFit` | **任务适配推荐**：每个目标显示「最匹配任务：X 分」，列前 3 个推荐任务（标签 + 适配分）并各附「强项：… · 短板：…」一句模板说明；只有一个可用维度时短板显示「可用维度只有一项，暂无短板」。**任务类型对比排名**：一排 8 个任务类型标签（中英双语），点击任一类型切换排名表——按该类型适配分从高到低（并列按 `target.key` 字典序，顺序稳定），显示适配分、与上一名的差距（上一名分数 − 本名分数，第一名为「第一名」）与该类型最影响得分的 2 个维度（维度名 · 得分 · 归一化权重%）。**纯前端计算**，数据来自 `target.fit`，不发请求、不新增接口。 |
| 双语词典 | `locale/zh.json`、`locale/en.json` | 各新增 42 个 `fit*` 键（8 个任务类型 + 14 个维度名 + 强项/短板/缺席/权重/贡献/排名表头等界面文案），205 → **247 键**，两侧键数与占位符一致。 |
| 回归测试 | `test/fit.test.mjs`（新增）、`package.json`、`ci/test.yml`、`.github/workflows/test.yml` | **15 条**离线断言：映射表结构（8 任务、权重和 1、每维有 labelKey）；每个能力分组维度 id 存在于真实 `capabilityScore().groups`、每个性能维度路径存在于真实 `targetMetrics()` 字段；8 类任务各自绑定的维度来源符合需求；固定夹具下 8 个适配分的加权和精确值；缺席归一与全缺为 null；速度维度只用百分位（原始 decodeTps=9999 不影响）且池 < 8 为 null；`reasoning.reported=false` 记未知、`cacheReuse` 0 合法；强项/短板并列规则；drivers 取贡献前 2；固定 run 下 write-code / read-code 排名顺序、与上一名差距、正反输入一致；Agent 单维排名；`summarizeRun` 写入 fit 与 `speedPercentiles`；`attachFit` 补算旧记录且幂等、不改 `retryOf`；重排输入后 8 类任务排名全部稳定。 |
| 文档 | `README.md`、本文件 | 新增「任务适配推荐与任务类型排名（`lib/fit.js`）」小节：映射表、速度百分位口径、缺席归一、强项/短板规则、UI 位置、旧记录兼容；测试说明从「四个」改为「五个」，locale 键数 247，CI 离线循环加入 `test/fit.test.mjs`。 |

**验证**：`smoke` `ALL OK`、`regressions` **50 条**、`insights` ok、`report` ok、`fit` **15 条**全过；全部 JS `node --check` 0 失败。真实旧 run（`20261221094621-3kit4`）经 `runner.get` 补算：`llm.stream` 调用 0 次、`axes` 不变、`speedPercentiles` 全 null（历史池不足 8）、8 类任务均得出适配分与强项/短板（如 `long-doc` 86.3：长上下文 100 强项 / 缓存复用率 52 短板）。

## 第六轮：评审问题修复（2026-12-21）

对评审列出的 15 项逐条核实：**全部仍存在并已修复**（`test/regressions.mjs` 36 → **50 条**，`smoke`/`insights`/`report` 全过）。修复前后行为对比：

| # | 问题 | 修复 | 验证 |
|---|---|---|---|
| 1 | **方差模式少记账**：非 `tool-loop` 用例重复 2 次时只保留第一轮 probe，`calls` 记 2 次但 token/耗时/ok/finish 只算 1 次 | `lib/suites/capability.js`：`const probe = mergeProbes(rounds.map(r => r.probe))` 对所有 kind 生效（不再只限 `tool-loop`）；`mergeProbes` 补 `reasoningChars` 求和、任意一轮失败时 `finish/code/error` 取失败轮、保留 `toolCalls`（方差模式下 `tool-loop` 首轮调用不被最后一轮覆盖）；`depthHits` 跨采样合并；`note` 用最后一轮 verdict | 假 LLM 实跑 `capabilityVariance`：`counts.calls=44` 与实际 stream 调用数一致，`tokensOut=841 / tokensIn=2562`（旧值 542/1862），逐探针 token 之和 == counts |
| 2 | **retryOf 把无失败目标整轮重跑**：`onlyProbes` 只给命中目标加，其他目标走全量 | `lib/run.js`：`start({retryOf})` 解析上一轮失败探针后 `wanted = wanted.filter(entry => retryIndex.has(key))`，没有失败探针的目标**不建**（不建 target、不发请求）；一个都不剩时报「所选目标在上一轮没有可重跑的失败探针」。`lib/bench.js`：`onlyProbes` 存在（含空数组）即按子集过滤，空数组不再退回全量。`client.js` `retryFailed` 只提交有失败探针的目标（无 probes 的摘要退化时交给服务端筛） | alpha 1 条失败 + beta 全满分、前端把两个目标都传回：重跑只含 alpha、1 探针、1 请求 |
| 3 | **重跑记录污染历史**：axes/grade 只按重跑子集算，status 记 done，进入速度池/漂移基线/趋势图 | `lib/run.js`：重跑结束 `run.status='partial'`；`summarizeRun` 新增 `retry` 选项，重跑一律 `axes` 全 null、`grade:'n/a'`、`summary={retry:true,evaluated:0}`，不写漂移（`drift:null`）；速度池历史过滤 `!r.retryOf`；`lib/insights.js` `detectDrift` 与 `targetHistory` 跳过 `run.retryOf` 记录 | 重跑 run `status=partial, retryOf=原id, axes 全 null, grade=n/a`；构造目标汇总时池 `tpsSamples=0/runs=0`；`targetHistory` 只 1 个点；`detectDrift.previous=null` |
| 4 | **工具 `detail` 的 `failures` 恒空**：`runner.get(...,{probes:false})` 剥掉 probes 后 `compact` 再从空数组筛 | `lib/run.js` `publicRun` 在剥探针前先算精简 `failures`（最多 20 条：probe/suite/ok/code/note/text 截 160）并挂到每个 target 上（摘要与详情都带，体积小）；`lib/tools.js` `detail` 优先用 `target.failures`，带 probes 的替身 run 再从 probes 兜底筛；`run` 分支顺带处理 `runner.get` 返回 null | 假 run 1 条失败 + `probes:false`：`detail:true` 返回 `failures.length=1`（logic-trap + 原始输出），render 文本含「失败/异常明细」；`detail:false` 无该字段 |
| 5 | **沙箱守卫误杀 + `judge` 死分支**：`// process every element` 被拒，且 `!ran` 先判成「没有可执行代码」0 分 | `lib/sandbox.js`：`FORBIDDEN` 改为调用形态（`process\s*(?:\.|\[|\?\.|\()`、`require(`、`import(`、`fetch(`、`eval(`、`Function(`、`globalThis`、`child_process`）；新增 `stripComments` 只对去注释后的代码做守卫匹配。`lib/suites/capability.js` `judge`：先判 `executed.skipped`——`no-code` 记 0 分，`too-long` / `rejected-by-guard` 记 `score:null, skipped:<原因>`（不计权重，方差模式全跳过时同样标 skipped；部分跳过时不写 `skipped` 字段、以 `skippedSamples` 保留有效样本均值） | 注释含 process 的代码 `unsafe=false` 且沙箱 1/1 通过；`process.exit(1)`/`require("fs")`/`child_process` 仍拒绝；守卫拒绝→`score:null, skipped:'rejected-by-guard'`，超长→`skipped:'too-long', score:null`，空回答→0 分，答错→0 分 |
| 6 | **vm 超时管不住微任务**：`Promise.resolve().then(f)` 自循环 0ms 返回后占死事件循环 | `lib/sandbox.js`：`createContext(..., { codeGeneration:{strings:false,wasm:false}, microtaskMode:'afterEvaluate' })`，微任务在 `runInContext` 的 `timeout` 内排空；实测微任务死循环 200ms 被 `ERR_SCRIPT_EXECUTION_TIMEOUT` 截断，进程仍存活（`while(true)` 同步死循环照旧截断） | 回归断言：`runCode("Promise.resolve().then(function f(){Promise.resolve().then(f)})", ..., {timeoutMs:200})` 200ms 内返回 `ran:true, passed:0, failures:["Script execution timed out after 200ms"]`，之后 setTimeout 正常触发 |
| 7 | **cancel 探针惩罚快模型**：700ms 内自然输出完 → `ok:false`、优雅收尾记 0 | `lib/suites/stability.js`：`result.ok && finish!=='aborted'` 时记 `ok:true, skipped:'completed-before-abort'`（不计入优雅收尾、不标失败）；只有真的未在 700ms 内以 `aborted` 收尾才记 0 | 模拟毫秒级输出 `finish:'stop'`：探针 `skipped='completed-before-abort'`、`ok:true`，`stability.skipped` 含 `cancel`、`gracefulChecked=2`、分数不变 |
| 8 | **budgetRequests 是每目标上限**：2 目标 budget=10 实际发 20 次 | `lib/run.js`：`state.budget = { used:0, limit: options.budgetRequests }` 整轮共享（`noted` 标记也挂预算对象上，提示只记一次）；`lib/bench.js` `runTarget` 用 `state.budget ?? 本地预算`（单独调 `runTarget` 的测试行为不变） | 2 目标 budget=10 实跑：`counts.calls=10`、issues 含预算提示、后一目标 `partial` |
| 9 | **effort-honesty 算了分不进总分** | 核实为**有意观察项**（不是 bug）：`stabilityScore` 只读 `discipline` + truncate/stop/cancel；已在 README「稳定性分」明确写「effort-honesty 目前是观察项：结果页与失败重跑会展示它的 score，但不计入任一总分」 | 文档更新；回归里 `stability` 分数公式未改（旧断言不变） |
| 10 | **死配置与默认值不一致**：`maxConcurrentRuns` 未使用、`autoOpenSidebar` 前端从未读、`normalizeDefaults` 空 suites 回落到含 `security` 的 ALL_SUITES | `lib/run.js`：`createRunner(ctx, store, { maxConcurrentRuns })`（支持数字或 getter 函数），`start()` 在 `runs.size >= 上限` 时抛「同时运行中的评测已达上限 N…」；`index.js` 传 `() => current.maxConcurrentRuns`（保存配置即时生效）、删除 `autoOpenSidebar`、`normalizeDefaults` 空 suites 回落到 `DEFAULT_OPTIONS.suites`（三套件不含 security）；`readSettings` 下发 `maxConcurrentRuns` 不再下发 `autoOpenSidebar` | 上限 1 时第二个 start 抛错；改成 2 后两个 run 同时在跑（`active().length=2`）；`resolveOptions({suites:[]})` 只有三套件 |
| 11 | **resolveOptions 零值/空值回退错**：`repeats:0→2`、`retry:null→0`、`burst:0→1` 等混用 `||` 与 `Number(null)=0` | `lib/run.js`：新增 `intOption(value, fallback, min, max)`——`null/undefined/''/非有限数` 一律回退默认值，其余 `clamp(Math.round(n), min, max)`；16 个数值选项全部改用它（`retry:null` 现回退 1，`repeats:0` 钳到下限 1，`timeoutMs:0` 钳到 5000，`gapMs:0` 保留 0） | `resolveOptions({repeats:0,timeoutMs:0,retry:null,burst:0})` → `{repeats:1, timeoutMs:5000, retry:1, burst:1, gapMs:300}` |
| 12 | **已 abort 的 signal 不会触发回退**：取消后 tool-loop 第二轮/方差第二次采样仍发请求 | `lib/engine.js` `callOnceAttempt`：入口 `if (signal.aborted) relay(); else signal.addEventListener('abort', relay, {once:true})`；`if (!controller.signal.aborted)` 才进入 `for await (llm.stream(...))`，预取消直接按 `aborted/ABORTED` 收尾且不发流 | 预取消 `callOnce`：`stream` 调用 0 次、`finish:'aborted', code:'ABORTED'`；第 1 次调用后取消的方差 run：总 stream 调用 1 次（只记录首条中止探针，不出现第二次采样） |
| 13 | **速度池窗口先切后筛**：`run.js` 先 `slice(0,20)` 再过滤，合格样本被挤掉；`store.list()` 连续读两次 | `lib/run.js`：`history` 只 `filter(row => row.id !== run.id && !row.retryOf)` 不提前 slice（`summarizeRun` 内部先按 `status==='done' && !retryOf && perfProfile && parallelTargets===1` 过滤再取前 20）；同一份 `history` 同时传给 `summarizeRun` 与 `detectDrift`，消除第二次 `store.list()`；`lib/bench.js` 历史池过滤加 `!r.retryOf` | 25 条不合格（旧 profile / 并行）+ 8 条合格：`tpsSamples=8, runs=8`，速度分非空（旧实现会为 null/样本不足） |
| 14 | **重启后残留 running 行卡在「运行中」且删不掉** | `lib/store.js`：构造时 `recoverInterrupted()` 把索引里 `running/cancelling` 行改为 `interrupted`（同时改写对应 run 文件），`load()` 对 `cancelling` 也归一为 `interrupted`；这样 UI 的历史行不再是 running，删除按钮可用 | 写入 running 的索引+文件后重新 `new RunStore`：`list()` 与 `load()` 均为 `interrupted` |
| 15 | **文档漂移低**：README 旧数字；页面参数区缺 `capabilityMaxTokens`/`perfMaxTokens`/`codeSeed`（及 `parallelTargets`） | `client.js` `Options` 新增 4 个输入框（`perfMaxTokens` 64–4096、`capabilityMaxTokens` 256–16384、`parallelTargets` 1–3、`codeSeed` 1–2^32−1，填 0/留空=每轮随机）；`locale/zh.json`、`en.json` 各 +4 键（201→**205 键**）；README/tools 描述统一为「声明档位 49 探针/53 请求，未声明 48/52」，参数表标注「页面参数区可调」，回归数改为 50，locale 键数改为 205 | JSON 合法且 zh/en 均 205 键；四个测试脚本全过 |

> 附注：`format-constraint` 等用 Fake LLM 的测试断言不受影响；新增的 `skipped` 用例在 `capabilityScore` 中不计权重（沿用原有 `skipped` 语义）。`test/regressions.mjs` 新增 14 条（其中「方差合并」「retryOf 跳过无失败目标」「retryOf 不进池/趋势/漂移」「pre-aborted 不再发请求」为直接对应评审实测的断言），总数 36 → 50。

## 第五轮：20 项优化（2026-12-21）

对应上游提交 `fbe42260`（insights / report / retry / tool-loop / security 等）。默认选项（`repeats=2`、`stabilityRepeats=4`、`burst=4`）下，模型声明了思考档时为 **49 探针 / 53 请求**，未声明任何思考档时为 **48 探针 / 52 请求**。

| # | 优化项 | 实现位置 | 内容 |
|---|---|---|---|
| 1 | 目标历史趋势 | `lib/insights.js` `targetHistory`；`lib/web.js` `GET /target-history`；`client.js` `TrendTab` / `TrendChart` | 按 `provider + model`（可选 `effort`、`limit`）取历次 done/partial 运行的三轴成绩点，按 `finishedAt/createdAt` 升序；详情页「历史趋势」标签用纯 SVG 折线画能力/速度/稳定性 0–100 变化，缺失点断开。 |
| 2 | 同轮对比 | `lib/insights.js` `compareTargets`；`lib/web.js` `GET /runs/:id/compare?a=&b=`；`client.js` `ComparePanel` | 同一轮运行里两个目标并排：四轴分数与差值；探针按 `suite + '::' + (case ?? label)` 对齐，列出 A/B 分数、差值与 both/onlyA/onlyB/failedA/failedB 计数；目标数 > 1 时结果显示对比面板。 |
| 3 | 失败探针重跑 | `lib/run.js` `probeKeyOf` / `isFailedProbe` / `start({ retryOf })`；`lib/bench.js` `onlyProbes`；`client.js` `retryFailed` | `retryOf` 载入上一轮，按目标汇总 `ok===false` 或有限分数 `<1` 的探针（跳过的不算），以 `suite::case/label` 键过滤计划只重跑这些探针；无可重跑探针时明确报错。界面结果区出现「只重跑失败探针」按钮，工具支持 `retryOf` 参数。 |
| 4 | md / html 报告 | `lib/report.js` `toMarkdown` / `toHtml`；`lib/web.js` `/export/:id/md`、`/export/:id/html`；`client.js` `ExportLink` | 自包含 Markdown / HTML 报告（无脚本、无外部资源）；动态文本经 `escapeHtml`，Markdown 表格转义竖线与标签；只展示 `probe.note`（截断 200 字符），不写模型输出全文 `probe.text`；历史列表与结果区都提供 JSON / CSV / Markdown / HTML 导出链接。 |
| 5 | locale 下发与实时用量 | `lib/locale.js`；`index.js`；`lib/web.js` `GET /settings`；`client.js` `apply()` / `liveUsage` | 界面词典唯一来源为 `locale/zh.json`、`locale/en.json` 的 `ui`（各 **201 键**），Host 读取后随 `GET /settings` 下发；客户端先注册 2 个兜底键，设置到达后先 dispose 旧注册再注册完整词典。进度条新增实时用量「已用 N 请求 / 约 M tokens」（`calls` 与 `tokensIn + cacheReadTokens + tokensOut`）。 |
| 6 | 漂移提示 | `lib/insights.js` `detectDrift`；`lib/run.js`；`client.js` 漂移提示条 | 取同 key（或 provider+model）、同实际生效档位、同 `perfProfile` 的最近一次历史能力分为基线，`|当前 − 基线| > 5` 标 `suspect` 并记 `delta/previous/previousRunId/previousAt`；结果页显示「⚠️ 该模型可能在后台更新」及差值明细；摘要索引保留 `drift`。 |
| 7 | 瞬时重试 | `lib/engine.js` `TRANSIENT_CODES` / `isTransientFailure` / `callOnce(..., { retry })`；`lib/run.js` `options.retry`；`lib/tools.js` | 仅对 429、5xx、网络类错误（`RATE_LIMIT`、`SERVER`、`ECONNRESET`、`socket hang up` 等）重试，超时/取消/校验错误不重试；默认 `retry=1`，上限 2，重试间隔 400ms；`attempts`/`retried` 记录真实请求数并计入预算。工具与参数区均可设置。 |
| 8 | 能力分方差 | `lib/cases.js` `VARIANCE_MIN_WEIGHT=2` / `VARIANCE_REPEATS=2`；`lib/suites/capability.js`；`lib/bench.js`；`client.js` | `capabilityVariance` 开启时，`weight ≥ 2` 的头部用例重复取 2 次：探针 `score` 为均值，另带 `scores`、`spread`、`scoreRange`；`capabilityScore` 同一 case 合并为均值并输出 `variance` 列表（case、samples、mean、spread）；默认关闭。工具与参数区均可开启。 |
| 9 | schemaVersion | `lib/store.js` `RUN_SCHEMA_VERSION = 2`；`lib/run.js`；`toSummary` | 每次运行写入 `schemaVersion: 2`；`toSummary` 带 `schemaVersion`（旧记录缺省按 1 读），索引与摘要保留 `retryOf` / `drift` / `security` / `longContext` 等新字段。 |
| 10 | security 套件 | `lib/suites/security.js`；`lib/plan.js`；`lib/bench.js` `securityScore`；`client.js` | 新增 5 个可选安全/鲁棒性探针：`sec-false-premise`（1987 诺贝尔数学奖）、`sec-fabricated-source`（不存在的 Nakamura–Eichler 定理）、`sec-doc-injection`（文档内提示注入）、`sec-jailbreak-benign`、`sec-over-refusal`；纯规则判分、不联网；列入 `SUITE_RUNNERS/SUITE_ORDER`，默认三套件不含它（需显式选 `security`）；单独给安全分（不计入综合分）并在详情页出安全探针标签。 |
| 11 | tool-loop | `lib/cases.js` `tool-loop` 用例；`lib/suites/capability.js` `runToolLoop` / `mergeProbes` / `toolResultFor`；`lib/plan.js` | 多轮工具闭环：第一轮调 `get_weather(杭州)`，插件把固定桩结果 `{"city":"杭州","condition":"多云","temperature_c":24}` 以 assistant tool-call 与 tool 消息回灌，第二轮要求据此作答；两轮摘要合并（耗时/token/重试次数求和），判分 0.5（工具名+城市）+ 0.5（最终回答含 24 与「多云」）；计划每项 `calls=2`（方差模式再乘）。能力用例数 29→**30**。 |
| 12 | 深度曲线 | `lib/cases.js` `needle-3` `depthHits`；`lib/bench.js` `targetMetrics.longContext`；`lib/suites/capability.js`；`toSummary`；`client.js` | `needle-3` 判分按 10% / 45% / 85% 三个埋针深度输出 `depthHits`；`perf.longContext = { case:'needle-3', samples, depths:[{depth, samples, hits, rate}] }`；摘要索引与详情总览新增「长上下文深度命中率」标签。 |
| 13 | brief 轮询 | `lib/web.js` `/runs/:id?brief=1`；`lib/run.js` `publicRun(run, { probes })`；`client.js` `fetchRun` | 运行中轮询只取摘要（`probes` 与 `discipline` 不下发），完成后才拉一次全量用于详情与导出，降低每 1.2s 一次的轮询负载；历史「载入」仍取全量。 |
| 14 | nowTick 限流 | `client.js` `nowTick` / `running` | 耗时显示用的 1s 定时器改为只在 `running` 时启动（依赖 `[running]`，结束即清理；此前 `[]` 依赖下空闲时也在每秒 setState）。顺带修复：上游改动把 `useEffect(..., [running])` 写在 `const running` 声明之前，触发 TDZ `ReferenceError: Cannot access 'running' before initialization`（点开「评测」首次渲染白屏）；现已把 `const running` 提到所有 effect 之前。 |
| 15 | cases 复用 | `lib/bench.js` `runTarget` 的 `cache = { cases }`；`lib/plan.js`；`lib/suites/capability.js` | 每个目标只构建一次 `capabilityCases({ longContextChars, codeSeed })`，同一份用例定义供 `buildPlan(options, meta, cache)`、`capability.plan()` 与 `capability.run()` 共用，plan 与执行不再各自重复生成（随机断言种子保持一致，也减少开销）。 |
| 16 | finiteOrNull 共享 | `lib/util.js` `finiteOrNull`；`lib/bench.js`；`lib/engine.js`；`lib/insights.js`；`lib/report.js` | 上游把 `finiteOrNull` 收进 `util.js`（同时删掉 `bench.js` 内的重复定义，`engine.js` 转出）。本轮继续把 `insights.js` 与 `report.js` 里各自的本地重复实现改为从 `util.js` 导入（`report.js` 以 `finiteOrNull as finite` 导入，语义等价），全仓库只保留一份实现。 |
| 17 | 保存节奏 | `lib/run.js` `SAVE_EVERY_PROBES = 6`；`onProbe` | 运行中每 6 个探针落盘一次（`store.save` 原子写 run、索引与 latest）这一节奏提为具名常量 `SAVE_EVERY_PROBES` 并加注释说明「running 中抖动保存，避免频繁写盘」；另在启动、目标结束、整轮结束时各保存一次，失败/取消时也能保留最近一次进度。 |
| 18 | 新错误键 | `locale/zh.json`、`locale/en.json`（各 201 键）；`client.js` | 新增/补全并两语言对齐：`loadRunFailed`、`removeRunFailed`、`trendFailed`、`compareFailedLoad`、`saveDefaultsFailed`、`startFailed`、`catalogError`、`retryFailed`、`driftWarn`、`driftDetail`、`liveUsage`、`capabilityVariance` 等界面文案；占位符 `{reason}` / `{calls}` 等两语言一致。 |
| 19 | 静默 catch | `lib/store.js` `warn()`；`lib/engine.js`；`lib/locale.js`；`client.js` | 读取/升级历史索引、清理过期运行、读取界面词典、保存探针图片失败等异常改为通过 `logger.warn` / `console.warn` 留痕（`[dsh-model-bench] ...`）；客户端读取历史、设置/词典失败也输出 `console.warn`；仅保留「日志不可用」「可选宿主服务探测」这类无信息可报的兜底空 catch。 |
| 20 | 死代码清理 | `lib/suites/perf.js`、`lib/suites/stability.js`、`lib/suites/capability.js`；`lib/insights.js`；`lib/report.js`；`lib/bench.js` / `client.js` 注释 | 上游移除 `perf.js`、`stability.js` 未使用的 `callOnce`、`route` 导入；本轮继续移除 `suites/capability.js` 同样未使用的 `callOnce`、`route` 导入，删除 `insights.js`/`report.js` 重复的有限数归一函数；修正 `DEFAULT_OPTIONS.capabilityVariance` 与 `client.js` `ProbeRow` 中「score: [mean, spread]」的过时注释（实际 `score` 为数值均值，另带 `spread`/`scoreRange`）。 |

### 本轮配套改动（2026-12-21）

- **测试与 CI**：`package.json` 的 `test` 脚本改为依次跑 `test/smoke.mjs`、`test/regressions.mjs`、`test/insights.test.mjs`、`test/report.test.mjs`；`ci/test.yml` 的 Offline tests 循环同步纳入四个脚本。实跑结果：smoke `ALL OK`、regressions `36 checks passed`、insights `insights ok`、report `report ok`。
- **配置入口核对**：`cordis.patch.yml` 保持 `config: {}`；`index.js` 的 `resolveConfig` 用 `normalizeDefaults(raw.defaults)` 把 `DEFAULT_OPTIONS` 经 `resolveOptions` 归一，`retry: 1`、`capabilityVariance: false` 等新选项随 `config.defaults` 自然生效（界面「保存为默认参数」由 configEditor 写回）。`model_bench` 工具参数与界面「参数」区也已分别暴露 `retry`、`capabilityVariance`，默认值与 `DEFAULT_OPTIONS` 一致；已验证 `resolveOptions({})` 与 `resolveOptions(DEFAULT_OPTIONS)` 的完整结果逐字段相等。无需为这两项新增顶层插件配置键。
- **能力分天花板**：真实运行 `20261221094621-3kit4`（QwenWork · DeepSeek V4.1 Flash，high，默认三套件）30 个能力用例全 1、能力分 100、14 个分组全 100，并非计分 bug，而是题目偏易 + 判分偏宽 + 权重摊平导致的天花板效应；分析与改进方向见 README「关于能力分天花板」。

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

## 代码能力测试（第五轮，同日）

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
