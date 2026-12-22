# 历史实测记录

> 以下是特定日期、特定路线/默认参数下的历史记录。口径、题面与用例会继续演进；当前状态请看根目录 [README.md](../README.md) 与 [CHANGELOG.md](../CHANGELOG.md)。

## 本轮实测（2026-12-21，`magpie · qwenwork/deepseek-flash`，`effort=high`，默认三套件）

- run `20261221094621-3kit4`：49 探针 / **53 次请求**、未命中输入 13,052 + 缓存读 14,144 tokens、输出 6,962 tokens；能力 **100**（30/30 用例满分）/ 稳定性 **100** / 综合 **100（A）**；速度分 `null`（同口径 `effort=high` 历史池样本不足 8）；漂移检测 `delta:null`（无同口径历史基线）。
- 性能：prefill TTFT S/M/L/ZH 与吞吐、ITL、缓存复用率、思考占比、TTFT 抖动、跨套件缓存、深度曲线（10%/45%/85% 各 1/1 命中）均正常写入摘要与详情。
- 能力逐项：14 个分组全部 100；`tool-single` / `tool-parallel` / `tool-loop`（第一轮 `get_weather(杭州)` 正确、第二轮「杭州现在多云，气温24°C」）均满分；深度曲线 3 档各 1/1；视觉 1.0；`code-lru` 功能 7/7 + O(1) 通过。
- 导出：四类导出（JSON / CSV / Markdown / HTML）与 `/target-history`、`/runs/:id/compare` 接口均已由离线测试覆盖；真实 GUI 的浏览器内视觉与交互留待人工过目（本机自动化无法附着已登录的桌面窗口）。

## 实测记录（本机 2026-12-20，magpie 路由）

单目标 `qwenwork/deepseek-flash`（默认思考档）：

- 全量一轮：38 次真实请求，输入 1,924 tokens（未计缓存部分）、输出 7,755 tokens；能力 98.6 / 稳定性 87.5 / 综合 94.7（A）。
- 性能：prefill TTFT S/M/L = 569 / 637 / 1138 ms（对应完整输入 325 / 2185 / 10503 tokens，后两档出现 `cacheReadTokens` 2176 / 10496，证明上游前缀缓存命中）；decode 512 tokens 用时约 2.4 秒（吞吐已按含推理时间重算，修正前按首文本计会虚高到 1400+ tok/s）。
- 能力 23 项：结构化、指令遵循、数学、推理、应用题、英文摘要、四段代码沙箱断言、工具调用（单工具 city 参数正确、并行双工具）、视觉（左红右蓝中央白方块）均通过；中文题 0.5 分——模型答「举头望明月」上一句为「床前明月光」（实为更上一句，直接上一句是「疑是地上霜」），说明该题能区分背诵整诗与按序定位。
- 稳定性：JSON 精确率 3/3（初版预算 64 被推理耗尽正文为空，修正为 2048 后通过）；截断以 `max-tokens` 收尾；流中取消以 `aborted` 收尾；未声明档位 `off` 被适配器按声明拒绝；停止序列探针因宿主 `llm-pi-ai` 不支持 `stop` 参数记为跳过。
- 同一模型后一轮（能力 + 稳定性，30 次请求）：能力 98.6 / 稳定性 100 / 综合 99.1（A）。

### 优化后复测（2026-12-20 05:36，口径 perfProfile `2026-12-v2`）

- 默认参数一轮（repeats=2、stabilityRepeats=4、perfMaxTokens=384、longContextChars=24000）：**43 次请求**，未命中缓存输入 6,434 tokens + 缓存读 14,400 tokens、输出 5,771 tokens；能力 **98.6** / 速度 **100** / 稳定性 **100** / 综合 **99.3（A）**。
- 对比优化前（repeats=1、stabilityRepeats=2、旧尺寸，38 次请求）：请求数只多 5 次，但输入从 25,288（含缓存）降到 20,834、输出从 6,155 降到 5,771；prefill 输入 token 从 325 / 2,195 / 10,503 降到约 266 / 1,183 / 4,153（缓存前段仍全命中），大上下文探针从 8,765 输入降到约 5,600。
- 稳定性分 100：JSON 重复 4/4 精确；截断/取消正常收尾，stop-seq 标 skipped 且不计分，总分不再扣减。
- 实测暴露了历史池的另一面：池里只有 1 个样本时该轮速度 100 / 综合 99.3；紧接着池里 2 个样本时同一模型速度被算成 0 / 综合 75（B）。因此加了 `MIN_SPEED_POOL = 8`：不足 8 个同口径样本不出速度分，综合分由其余维度按权重归一。改后再跑一轮（37 次请求、池里 3 个样本）：能力 98.6 / 速度 null / 稳定性 100 / 综合 **99.1（A）**，不再随池子大小跳变。样本积累到 ≥8 后才启用速度百分位。

### 计划即清单 + 新指标复测（2026-12-20 13:55，口径 perfProfile `2026-12-v3`）

单目标 `qwenwork/deepseek-flash`（magpie，默认档；repeats=2、stabilityRepeats=2、longContextChars=24000、budgetRequests=80）：

- 计划即清单：本轮 40 个探针、43 次请求（perf 11 探针/14 请求 = 4 档 × 2 + 2 decode + burst 4 路；capability 23 探针/23 请求，视觉这次走通；stability 2 JSON + 3 收尾 + 1 档位校验 = 6/6）。离线用假 LLM 对照（repeats=2, burst=4, meta.efforts 2 档）：`/plan` 预告 40 探针 / 43 请求，实际 40 探针 / 42 请求 —— 差的 1 次是视觉探针因宿主附件服务不可用未发出（计划仍把它计为 1，因为可用时确实会发）。
- 新指标：TTFT S/M/L/ZH = 637 / 836 / 721 / 760 ms；prefill 输入 S/M/L/ZH = 264 / 1191 / 4374 / 2445 tokens；ITL P50 / P95 = **5.5 ms / 61.7 ms**（n=152，不含首字等待）；TTFT 抖动 S:47ms ✓ / **M:469ms ✗（relSpread 0.561 → `ttftUnstable: true`）** / L:22ms ✓ / ZH:179ms ✓；缓存复用率 **0.823**（cacheRead 20,544 / input 4,409）；思考占比：上游未回传 `reasoningTokens`（`reported:false`），`reasoningChars` 合计 9,060。
- **跨套件缓存存活**：needle 探针 `inputTokens=47, cacheReadTokens=4352, rate=0.989, hit=true` —— prefill-L 写下的前缀缓存活到了 capability 套件（此前 needle 独立语料时 cacheRead 为 0、输入 4400）。
- 能力 100 / 稳定性 100 / 综合 100（A）；速度 null（v3 池里只有 v3 历史且 < 8 样本）。prefill-ZH 也命中缓存（cacheRead 2432）。
- 本机 Node 版本 v24.22.3；`ci/install-workflow.mjs` 在 Windows 保存时带 BOM 会被 Node 24 拒绝（`Unexpected token ''`），已去除 BOM 并用 `node --check` 验证。

### 代码能力真实复测（2026-12-20 15:30，suites=["capability"]，`qwenwork/deepseek-flash`）

- 第 1 轮（`codeSeed=4152779856`，随机生成）：**29 探针 / 29 次请求**，能力 **100**，10 个代码题全部满分（`code-sumeven` 6/6、`code-reverse-words` 6/6、`code-fix` 6/6、`code-algo` 6/6、`code-fix-closure` 7/7、`code-compose-csv` 12/12、`code-tdd-chunk` 7/7、`code-lru` 功能 7/7 + O(1) 通过、`code-valid-parens` 7/7、`code-trace` 三题全对）。
- 第 2 轮（`codeSeed=2599401319`，种子不同）：同样 29 探针 / 29 次请求，能力 **99.0**（仅 `cn-knowledge` 0.5，非代码题），10 个代码题仍全部满分；输出 4,163 tokens。说明参数化断言换一组后题目仍可解且没有误判。
- 注意：`code-trace` 的 `maxTokens` 为 200，但带默认思考档的模型会先消耗推理预算——本轮实测 `outputTokens` 203–264（含隐藏的推理 token），答案仍完整；若换成输出更长/思考更长的模型出现截断，它会按调用失败 0 分处理，属于该用例的已知限制。
