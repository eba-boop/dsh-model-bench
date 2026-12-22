# 开发、构建与自测

> 面向维护者。先看根目录 [README.md](../README.md)。

## 前端源码结构

- 修改入口在 `client/src/`，按职责拆成 12 个源文件（注册表、常量、格式化、API、样式、基础组件、面板、设置页、结果视图、主页面、apply、自动生成的词典）；每个文件职责与允许依赖见 [client/README.md](../client/README.md)。
- 根目录 `client.js` 是生成的单文件产物，**不要手改**。修改源文件后运行 `npm run build:client`；`npm test` 最前面会执行 `node scripts/build-client.mjs --check`，生成物与源码或 locale 不一致时直接失败。
- 词典只在 `locale/zh.json`、`locale/en.json` 的 `ui` 字段维护一份：构建脚本重新生成 `client/src/05-dict.js` 并内联进 `client.js`，`client/src/` 其它源文件不包含词典字面量。构建脚本只使用 Node 内置 `fs` / `path` / `url`，无第三方依赖。

## 安装与卸载

- 安装：`plugin_manager install_bundle` 目标为本地目录 `Z:\AI评测插件\dsh-model-bench`（或 插件 → 添加插件 → 选择本地目录）。安装记录在 profile 的 `package.json`，以符号链接方式指向本目录，改源码后由宿主重载。
- 卸载：在插件页停用/移除本 bundle；数据目录 `<DSH_HOME>/model-bench` 会保留，可手动删除。
- 宿主版本要求 `engines.dsh: ^0.3.0-rc.4`（当前运行 0.3.0-rc.4）。

## 开发与自测

```
npm run build:client              # 从 client/src 与 locale 生成 05-dict.js 和根目录 client.js
npm test                          # 先跑 build:client --check，再依次跑下面十个
node test/smoke.mjs               # 完整引擎冒烟（假 LLM，离线）
node test/regressions.mjs         # 50 条回归断言（超时/中位数/burst/vm/判分/历史池/计划即清单/新指标/语料/预算分级/代码能力 10 题与参数化断言 + 本轮 14 条修复断言：方差合并、retryOf、工具 detail、沙箱守卫/微任务、cancel 跳过、整轮预算、并发上限、预取消、速度池窗口、中断回收）
node test/insights.test.mjs       # insights 纯函数：targetHistory / compareTargets / detectDrift
node test/report.test.mjs         # report 纯函数：toMarkdown / toHtml / escapeHtml
node test/fit.test.mjs            # 任务适配推荐：映射表维度 id 真实性 / 适配分与缺席归一 / 强项短板 / 排名公式与固定 run 排序稳定性 / attachFit
node test/round8.test.mjs         # 第八轮 16 条：Wilson/mean 区间、饱和题识别与权重守恒/自动采样、能力 caseStats、视觉按模态跳过、冷启动同轮成对比较、速度池 key、3 道新题判分、客户端词典兜底
node test/round9.test.mjs         # 第九轮 6 条：format-exact 多行仍扣分、种子统一 clamp、json-strict 生成姓名与城市顺序、计划 token 估算、非预期截断统计与报告、stability.js 无 BOM
node test/case-banks.test.mjs     # 任务 B 7 条：13 个生成器确定性/64 种子题面多样性、answer 满分与 wrong<=0.5、format-conflict 分档、空种子按 0、计划数不变、fake-llm wrongCases、漂移按 cap-v3 过滤
node test/analysis.test.mjs       # 任务 C 6 条：分析门面/导入边界、默认基础权重与去饱和参考分、饱和调权开启、autoVariance 独立、旧记录补算、fit/drift 关闭
node test/p0.test.mjs             # P0 7 条：速度池过滤 partial/unstable、scoreProfile 速度/漂移隔离、decode 截断与 reachedTarget、脱敏/Bearer/邮箱/手机号/余额、summary-only、cancel 路由与 stability 边界
```

`smoke.mjs` 用 `test/fake-llm.mjs` 的假 LLM（无网络）跑完整引擎：目录解析、计时、全部能力判分、代码沙箱、落盘、CSV、运行中取消。`regressions.mjs` 针对评审问题逐条断言：超时判定、偶数样本中位数、burst 计数与预算、vm 纵深防御、summary/translate 判分、综合分跨运行一致性、稳定性缺失语义、计划即清单（`buildPlan` 派生与执行逐项一致、套件已拆分）、ITL/TTFT 抖动/思考占比/缓存复用率、语料前缀与 needle 同源、输出预算按是否声明思考档分级。`insights.test.mjs` 与 `report.test.mjs` 分别覆盖历史趋势/对比/漂移的边界输入，以及 Markdown/HTML 报告的结构、转义与不泄漏模型输出全文。`fit.test.mjs` 有 **15 条**：映射表结构、每个维度 id 都存在于真实 `capabilityScore().groups` 与 `targetMetrics()` 字段（以代码为准）、适配分公式与缺席归一、历史百分位与样本不足缺轴、强项/短板并列规则、固定 run 数据下排名顺序稳定（正反输入一致）、`summarizeRun` 与 `applyAdvanced`/`attachFit` 集成。`round8.test.mjs` 有 **16 条**：Wilson 区间与 meanInterval、稳定性 confidence 字段、饱和题识别（阈值/旧口径排除/近满分自动采样/权重守恒与挪给组合题与 hard 题）、`capabilityScore` 的 `caseStats`、自动采样与视觉跳过后的计划请求数、执行器自动采样 scores/spread 与视觉 0 请求、冷启动同轮成对比较与历史池优先、速度池 key 隔离 `reported` 与默认档语义、`format-conflict`/`tool-loop-revise`（4 轮闭环与分段判分）/`code-boundary-tags` 判分、LRU 的 O(1) 确定性扫描计数（Map 通过 2/2、数组实现必失败）、端到端「历史饱和统计 → 权重调整 → 写回摘要 → 下一轮累计」、客户端 `locale.register` 抛错且 `/settings` 离线时 `t()` 仍返回中文不露键名。`round9.test.mjs` 有 **6 条**：`format-exact` 多出第 5 行只拿 0.75、种子钳制到 `MAX_SEED` 且 `2**32+1` 不回落为 1、`json-strict` 使用生成姓名并拒绝错序 city、`plannedTokenEstimate` 与计划项同源并正确跳过纯文本视觉探针、`truncationStats` 排除稳定性 `truncate` 与 skipped 且 `summarizeRun` 汇总进摘要/报告、`stability.js` 无 BOM。`case-banks.test.mjs` 有 **7 条**：13 个生成器同种子确定性、64 种子题面多样性 ≥90%、`answer.reply` 满分且 `wrong` ≤0.5、`format-conflict` 分档、空种子按 0 生成、默认计划 52/59 与 51/58 及 `cap-v3`、`fake-llm` 同种子与 `wrongCases`、`detectDrift` 按 `capabilityProfile` 过滤。`analysis.test.mjs` 有 **6 条**：门面只导出三项且核心不直接 import fit/saturation、默认基础权重与去饱和参考分、开启饱和调权后的总分/权重明细、autoVariance 独立开关、旧记录补算 advanced 不改 probes/capability.score、fit/drift 关闭。`p0.test.mjs` 有 **7 条**：速度池过滤 partial/ttftUnstable 与 scoreProfile 隔离、漂移 scoreProfile、decode reachedTarget/truncated 与 targetMetrics 过滤、redactSecrets 六类敏感信息、summarizeProbe 标准/仅摘要与 charsTruncated、store/CSV/Markdown/HTML 脱敏与 summary-only 不落原文、privacyMode 默认/cancel 精确路由/stability 边界。十个测试都用 `DSH_MODEL_BENCH_ROOT` 或纯函数夹具，不触碰真实 profile。

### 持续集成（GitHub Actions）

- 工作流模板在 `ci/test.yml`（与测试一起版本管理），内容是：`actions/checkout` → `actions/setup-node@v4`（Node 22）→ 语法检查 `node --check index.js client.js lib/*.js lib/suites/*.js scripts/*.mjs test/*.mjs` → `node scripts/build-client.mjs --check` → 校验 `package.json` 与 `locale/*.json` 是合法 JSON → 循环跑 `test/smoke.mjs`、`test/regressions.mjs`、`test/insights.test.mjs`、`test/report.test.mjs`、`test/fit.test.mjs`、`test/round8.test.mjs`、`test/round9.test.mjs`、`test/case-banks.test.mjs`、`test/analysis.test.mjs`、`test/p0.test.mjs`。**全部离线**：不调用真实模型、不需要任何密钥，插件本身零运行时依赖，所以没有 `npm install` 步骤；`permissions: contents: read`。
- **启用方法**（需要一次带 `workflow` 权限的推送）：`node ci/install-workflow.mjs --push` 或 `pwsh ./ci/install-workflow.ps1 -Push`，等价于把 `ci/test.yml` 复制到 `.github/workflows/test.yml` 再提交推送。不带 `--push` 只复制到工作区。
- **本地已安装并已接入版本管理**：2026-12-22 起仓库已初始化 git 并同步到 GitHub `main`，推送会触发 Actions；修改 `ci/test.yml` 后运行 `node ci/install-workflow.mjs` 同步到 `.github/workflows/test.yml`，或直接编辑后者（两者需保持一致）。
- 约定：以后修改 CI 请改 `ci/test.yml` 再安装，避免模板与 `.github/workflows/test.yml` 漂移（若已在网页上直接创建了工作流，以网页为准或重新安装覆盖）。
