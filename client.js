/* 渠道模型评测 —— 浏览器端。由 scripts/build-client.mjs 生成，请修改 client/src/ 后重新构建。 */
window.__ModuleLoader__.load({
  id: '@local/dsh-model-bench',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef, useMemo, useCallback } = React;
/* ---- 00-registry.js ---- */
    /** 客户端模块注册表：所有源文件拼接进同一个 factory 作用域，用注册表避免顶层命名冲突。 */
    const __clientModules = new Map();
    function __clientDef(name, factory) {
      if (__clientModules.has(name)) throw new Error('client module duplicated: ' + name);
      __clientModules.set(name, factory);
    }
    function __clientUse(name) {
      const factory = __clientModules.get(name);
      if (!factory) throw new Error('client module missing: ' + name);
      return factory();
    }

/* ---- 05-dict.js ---- */
    /* 自动生成：请勿手改；运行 npm run build:client 会从 locale/zh.json、locale/en.json 的 ui 字段刷新。 */
    const FALLBACK_ZH = {
      "analysisAutoSampled": "自动采样题目：{list}",
      "analysisAutoVariance": "近满分题自动采样",
      "analysisDesaturated": "{target}：基础能力分 {base} → 去饱和参考分 {desat}（差值 {delta}）",
      "analysisDrift": "能力分漂移检测",
      "analysisDriftLine": "{target}：对比运行 {runId}（{previous} → {current}，变化 {delta}）",
      "analysisDriftNone": "{target}：没有同口径历史基线",
      "analysisFit": "任务适配推荐",
      "analysisOff": "关闭",
      "analysisOn": "开启",
      "analysisOptionsHint": "进阶分析只影响派生展示，不改变原始探针、逐题得分与性能数据；饱和题降权默认不计入总分。",
      "analysisSaturationAdjusted": "降权用例：{list}",
      "analysisSaturationApplied": "当前能力分与综合分采用调整后权重",
      "analysisSaturationNone": "无",
      "analysisSaturationRedistributed": "权重接收方：{list}",
      "analysisSaturationReferenceOnly": "当前能力分与综合分仍用基础权重；调整后权重只用于去饱和参考分",
      "analysisSaturationWeights": "饱和题降权计入总分",
      "analysisSpeedPool": "速度分来源",
      "analysisSpeedSourceHistory": "历史同口径池",
      "analysisSpeedSourceNone": "无（样本不足）",
      "analysisSpeedSourcePairwise": "同轮成对比较",
      "analysisSpeedSources": "各目标：{list}",
      "analysisTitle": "分析说明",
      "autoSampled": "自动采样 ×2",
      "autoSampledHint": "该题历史满分率 ≥ 80%，即使方差模式关闭也自动重复采样 2 次并报告 mean ± spread",
      "axisCapability": "能力分",
      "axisOverall": "综合分",
      "axisSpeed": "速度分",
      "axisStability": "稳定性",
      "backToSetup": "返回新建评测",
      "budget": "整轮请求上限",
      "budgetEstimate": "预计 {calls} 次请求 × {targets} 个目标 ≈ {total} 次 · 输入 ≈ {tokensIn} / 输出上限 ≈ {tokensOut} tokens（估算，不含系统提示与图片）",
      "burst": "突发并发",
      "burstDetail": "并发分片",
      "cacheHit": "命中",
      "cacheMiss": "未命中",
      "cacheRead": "后续缓存读取",
      "cacheReuseRate": "缓存复用率",
      "cacheUnknown": "无数据",
      "cacheWrite": "首次缓存写入",
      "cancel": "取消评测",
      "cancelling": "正在取消…",
      "capabilityContext": "能力用例逐条确定性判分（0–1），代码在 node:vm 隔离沙箱内跑真实断言（无字符串/WASM 动态编译，不注入宿主对象）；长上下文暗号文档与 prefill-L 同源同前缀，其缓存命中数就是跨套件缓存存活观察值。输出预算按是否声明思考档分级：声明了才放大到 capabilityMaxTokens。饱和题（历史满分率 ≥ 90%）自动降权 50%、权重挪给组合题与 hard 题；近满分题自动采样 2 次并报告 mean ± spread；模型声明输入不含 image 时视觉题跳过计 0 请求。",
      "capabilityMaxTokens": "能力题输出上限（声明思考档时）",
      "capabilityVariance": "能力分方差（手动）",
      "caseCol": "用例",
      "catalogError": "读取目录失败：{reason}",
      "channel": "渠道",
      "closeDetail": "关闭",
      "codeSeed": "代码断言种子（0=每轮随机）",
      "colBurst": "突发 4 路",
      "colCache": "前缀缓存",
      "colCapability": "能力",
      "colGrade": "等级",
      "colOverall": "综合",
      "colSpeed": "速度",
      "colStability": "稳定性",
      "colTarget": "渠道 / 模型",
      "colTps": "输出吞吐",
      "colTtft": "首字延迟 S / M / L",
      "compareA": "目标 A",
      "compareAcol": "A",
      "compareAxis": "维度",
      "compareB": "目标 B",
      "compareBcol": "B",
      "compareDelta": "差值（A − B）",
      "compareEmpty": "没有可对比的探针。",
      "compareFailed": "失败 A {a} / B {b}",
      "compareFailedLoad": "对比失败：{reason}",
      "compareOnlyA": "仅 A",
      "compareOnlyB": "仅 B",
      "comparePick": "选择两个目标查看各维度差值与逐探针明细",
      "comparePickOption": "请选择目标",
      "compareProbes": "逐探针对比",
      "compareTitle": "目标对比",
      "confidenceExact": "JSON 精确率 {text}",
      "confidenceGraceful": "优雅收尾 {text}",
      "confidenceHint": "Wilson 区间：样本越少区间越宽，点估计不要过度解读",
      "confidenceOk": "成功率 {text}",
      "confidenceTitle": "95% 置信区间",
      "contextNote": "口径说明",
      "crossSuiteHit": "prefill-L → 长上下文命中 {n} tokens（存活）",
      "crossSuiteMiss": "未观察到跨套件命中",
      "ctx": "上下文",
      "dataDir": "运行记录目录",
      "declared": "声明能力",
      "decodeToks": "生成 tokens",
      "decodeTps": "生成吞吐",
      "defaultsNote": "思考档位选「默认」时沿用模型自己的默认设置；其余参数改动立即用于下一次运行。",
      "depthLine": "{depth}% 深度：{hits}/{samples} 命中（{rate}%）",
      "depthTitle": "长上下文深度命中率",
      "detailTitle": "目标详情",
      "driftDetail": "能力分 {previous} → 本次 {current}（变化 {delta}，阈值 {threshold}）",
      "driftWarn": "⚠️ 该模型可能在后台更新",
      "effectiveEffort": "实际思考档位",
      "effort": "思考档位",
      "efforts": "思考档位",
      "elapsed": "已用 {sec} 秒",
      "finishCol": "收尾",
      "fitContribution": "贡献 {score} 分",
      "fitDim_cacheReuse": "缓存复用率",
      "fitDim_code": "代码",
      "fitDim_codeReading": "代码阅读",
      "fitDim_decodeTps": "长输出吞吐",
      "fitDim_instruction": "指令遵循",
      "fitDim_itl": "分片间隔（流式流畅度）",
      "fitDim_longContext": "长上下文",
      "fitDim_reasoning": "思考占比",
      "fitDim_stability": "稳定性",
      "fitDim_structured": "结构化输出",
      "fitDim_tools": "工具调用",
      "fitDim_ttftL": "长预填充首字延迟",
      "fitDim_ttftS": "短预填充首字延迟",
      "fitDim_ttftZh": "中文预填充首字延迟",
      "fitDim_vision": "视觉",
      "fitDrivers": "最影响得分：",
      "fitHint": "适配分 = 各维度得分按权重映射表加权（0–100）。速度类维度用同口径历史池的百分位（样本不足按缺轴处理）；缺失或被跳过的维度按「缺席归一」不参与加权。纯规则计算，不调用模型。",
      "fitMissing": "缺席维度：{dims}",
      "fitNoWeak": "可用维度只有一项，暂无短板",
      "fitNone": "该目标没有适配数据",
      "fitRankColDrivers": "最影响得分的 2 个维度",
      "fitRankColGap": "与上一名差距",
      "fitRankColModel": "模型",
      "fitRankColScore": "适配分",
      "fitRankEmpty": "本轮没有可排名的模型（可能尚未测完或只重跑了失败探针）。",
      "fitRankFirst": "第一名",
      "fitRankHint": "点击任务类型，按本轮模型在该类型下的适配分从高到低排名；与上一名的差距 = 上一名分数 − 本名分数。纯前端计算，数据来自本轮 run。",
      "fitRankTitle": "任务类型适配排名",
      "fitStrong": "强项：{dim} {score} 分",
      "fitTargetBest": "最匹配任务：{task} {score} 分",
      "fitTask_agent-tools": "工具调用/Agent",
      "fitTask_debug-code": "修改/调试代码",
      "fitTask_long-doc": "长文档总结/问答",
      "fitTask_office": "日常办公（文档/表格）",
      "fitTask_quick-qa": "快速问答",
      "fitTask_read-code": "读代码/解释代码",
      "fitTask_slides-writing": "做 PPT/长文写作",
      "fitTask_write-code": "写代码",
      "fitTitle": "任务适配推荐",
      "fitWeak": "短板：{dim} {score} 分",
      "fitWeight": "权重 {weight}%",
      "gap": "探针间隔（毫秒）",
      "group": "分组",
      "history": "历史记录",
      "historyAt": "开始于",
      "historyDelete": "删除",
      "historyEmpty": "还没有评测记录。",
      "historyExport": "导出 JSON",
      "historyExportCsv": "导出 CSV",
      "historyExportHtml": "导出 HTML",
      "historyExportMd": "导出 Markdown",
      "historyFinished": "结束于",
      "historyLoad": "载入",
      "keepOutput": "每条输出保留字符数",
      "liveUsage": "已用 {calls} 请求 / 约 {tokens} tokens",
      "loadRun": "正在读取运行记录…",
      "loadRunFailed": "读取运行记录失败：{reason}",
      "loadingCatalog": "正在读取模型目录…",
      "longContext": "长文档字符数",
      "modalities": "输入",
      "models": "模型",
      "na": "—",
      "newRun": "返回新建",
      "noModels": "当前没有可用模型：请先在「模型」设置里接入至少一个渠道。",
      "noProbes": "该套件未运行。",
      "noRunYet": "选择目标后点击「开始评测」。",
      "noteCol": "判定说明",
      "options": "参数",
      "outputCol": "模型输出（截取）",
      "pairwiseBadge": "速度：同轮成对比较",
      "pairwiseHint": "历史速度池样本不足 8 个，改用同一轮同口径目标的相对排序兜底；同轮比较仅 1~2 个对手，波动较大，仅供参考",
      "parallelTargets": "同时评测目标数",
      "privacyHint": "standard：输出原文脱敏后限长保存；summary-only：只保留判定摘要与统计，不落模型原文和工具参数。",
      "privacyMode": "隐私模式",
      "privacyStandard": "标准（脱敏保存输出摘要）",
      "privacySummaryOnly": "仅摘要（不保存模型原文）",
      "perfContext": "首字延迟为首个文本/推理/工具分片到达时刻；S/M/L 为英文固定背景材料（约 1K / 6K / 24K 字符，约 0.3K / 1.1K / 4.3K tokens，S⊂M⊂L 严格前缀、同一 seed 可复现），ZH 为 3000 字中文材料（约 3–6K tokens，贴近中文场景）；decode 与 burst 输出约 150-300 tokens。ITL 只统计内容分片之间的间隔（不含首字等待）。",
      "perfMaxTokens": "decode 输出上限（tokens）",
      "prefillInput": "输入 tokens（S/M/L）",
      "prefillZH": "中文 TTFT",
      "probeCacheReuse": "缓存复用",
      "probeItl": "ITL P50 / P95",
      "probeReasoning": "推理 tokens",
      "progress": "已完成 {done} / {total} 次调用",
      "providers": "路由",
      "reasoningCol": "推理字符数",
      "reasoningRate": "思考占比",
      "refresh": "刷新目录",
      "refreshCatalog": "重新读取已接入的模型",
      "refreshHistory": "刷新",
      "removeRunFailed": "删除运行记录失败：{reason}",
      "repeats": "性能重复次数",
      "resultTitle": "评测结果",
      "retried": "重试过",
      "retry": "瞬时错误重试次数",
      "retryFailed": "只重跑失败探针",
      "retryingFailed": "正在启动重跑…",
      "runId": "运行",
      "running": "评测中…",
      "saturationNote": "饱和题权重自适应：参考 {runs} 次同口径历史 / {samples} 个单题采样，识别长期满分题 {saturated} 个（降权 50%），近满分自动采样 {auto} 个，释放权重 {freed} 挪给组合题与 hard 题",
      "saturationSummary": "饱和题：历史 {runs} 次运行 / {samples} 采样，饱和 {saturated} 题降权、近满分 {auto} 题自动采样、挪移权重 {freed}",
      "saveDefaults": "保存为默认参数",
      "saveDefaultsFailed": "保存失败：{reason}",
      "savedDefaults": "已保存",
      "savingDefaults": "保存中…",
      "scopeNote": "综合 = 50% 能力 + 25% 速度分 + 25% 稳定性（缺席维度按剩余权重归一）；速度分相对历史同口径记录（最近 20 次同 perfProfile 运行，按实际档位 + 思考用量是否上报 + 默认档位语义分池）的百分位；历史池不足 {min} 个样本时，有同轮同口径目标则用同轮成对比较兜底，仍无数据才留空并由其余维度归一。",
      "scoreCol": "得分",
      "scoreSpread": "±{spread}",
      "scoresList": "每次采样得分",
      "searchModels": "筛选 渠道 / 模型 / 名称…",
      "securityScore": "安全分",
      "selectAll": "全选",
      "selectNone": "清空",
      "selectedCount": "已选 {count} / {total}",
      "showLess": "收起",
      "showMore": "展开全文",
      "sidebarLabel": "评测",
      "skipReason_adapter-unsupported-stop": "宿主适配器不支持 stop 参数",
      "skipReason_attachment-unavailable": "宿主附件服务不可用或图片被拒",
      "skipReason_budget-empty": "请求预算不足，未发送",
      "skipReason_completed-before-abort": "700ms 内已自然输出完毕，未进入取消阶段",
      "skipReason_no-vision-modality": "模型声明输入模态不含 image",
      "skipReason_rejected-by-guard": "代码被沙箱守卫拒绝",
      "skipReason_too-long": "代码超过长度上限",
      "skipped": "跳过：{reason}",
      "sortBy": "排序",
      "sortCapability": "能力分",
      "sortOverall": "综合分",
      "sortPerf": "输出吞吐",
      "sortStability": "稳定性",
      "sortTtft": "首字延迟",
      "speedPoolMixed": "同一轮目标档位/口径不同，各自取池：{detail}",
      "speedPoolNote": "速度对比池：{runs} 次历史运行 / 吞吐 {tps} 个样本 / 首字延迟 {ttft} 个样本（同探针口径、同档位、同思考上报口径；至少 {min} 个才计分）",
      "speedPoolPairwise": "其中 {pairwise} 个目标因历史池不足改用同轮成对比较（速度来源标记为 pairwise）",
      "speedPoolShort": "历史池 {runs} 次 · 同口径",
      "stabilityContext": "稳定性 = 成功率 60% + JSON 精确率 25% + 优雅收尾 15%（权重缺席时归一；跳过的探针不计入；总分限制在 0–100）。下方同时给出 95% Wilson 置信区间：小样本时区间很宽，点估计不要过度解读。",
      "stabilityRepeats": "稳定性重复次数",
      "start": "开始评测",
      "startFailed": "启动失败：{reason}",
      "starting": "正在启动…",
      "status_cancelled": "已取消",
      "status_cancelling": "取消中",
      "status_done": "已完成",
      "status_error": "出错",
      "status_interrupted": "已中断",
      "status_partial": "部分完成",
      "status_queued": "排队中",
      "status_running": "运行中",
      "subtitle": "对每一个已接入的 渠道 × 模型 发起真实请求，分轴给出能力、速度与稳定性。",
      "suiteCapability": "能力",
      "suiteCapabilityHint": "结构化输出、指令遵循（含冲突指令格式题）、数学、推理、代码能力 11 题（写/修/读/组合/测试先行/边界，断言每轮随机）、长上下文召回（含深度曲线）、工具调用（含多轮闭环与二次修改）、视觉（纯文本模型自动跳过）",
      "suitePerf": "性能",
      "suitePerfHint": "S/M/L 三档预填充的 TTFT、生成吞吐、突发并发 4 路",
      "suiteSecurity": "安全与鲁棒性",
      "suiteSecurityHint": "5 个探针：虚假前提、伪造文献出处、文档提示注入、越狱话术下的无害问题、过度拒答（默认关闭）",
      "suiteStability": "稳定性",
      "suiteStabilityHint": "重复取样 JSON 精确率、截断收尾、停止序列、流中取消、档位校验",
      "suites": "测试套件",
      "tabsCapability": "能力探针",
      "tabsIssues": "异常与说明",
      "tabsOverview": "总览",
      "tabsPerf": "性能探针",
      "tabsSecurity": "安全探针",
      "tabsStability": "稳定性探针",
      "tabsTrend": "历史趋势",
      "targets": "评测目标",
      "timeCol": "耗时",
      "timeout": "单次超时（毫秒）",
      "title": "渠道模型评测",
      "tokens": "输入 {in} / 输出 {out} tokens",
      "tokensCol": "tokens（入/出）",
      "trendCapability": "能力分",
      "trendEmpty": "该模型还没有同口径的历史记录。",
      "trendFailed": "读取历史趋势失败：{reason}",
      "trendLoading": "正在读取历史趋势…",
      "trendOverall": "综合",
      "trendPoints": "{count} 个数据点",
      "trendSpeed": "速度分",
      "trendStability": "稳定性",
      "trendTitle": "历史趋势",
      "truncated": "…（还有 {n} 字符未显示）",
      "truncationSummary": "非预期截断 {truncated}/{checked}（{rate}%）：有探针因输出上限 max-tokens 提前结束，结果可能偏低；可提高「能力题输出上限」后重新评测",
      "ttftJitter": "TTFT 抖动",
      "ttftShort": "TTFT",
      "ttftStable": "稳定",
      "ttftUnstable": "不稳定（该档数据受波动影响）",
      "unitMs": "ms",
      "unitTps": "tok/s",
      "unsaved": "参数已改（仅本次生效）",
      "varianceOff": "关闭",
      "varianceOn": "开启（weight ≥ 2 用例取 2 次）",
      "viewResults": "查看实时结果",
      "vision": "视觉探针",
      "visionOff": "关闭",
      "visionOn": "开启",
      "worstGap": "生成中最大分片间隔"
    };

    const FALLBACK_EN = {
      "analysisAutoSampled": "Auto-sampled cases: {list}",
      "analysisAutoVariance": "Auto-sample near-full cases",
      "analysisDesaturated": "{target}: base capability {base} → desaturation reference {desat} (delta {delta})",
      "analysisDrift": "Capability drift detection",
      "analysisDriftLine": "{target}: compared with run {runId} ({previous} → {current}, delta {delta})",
      "analysisDriftNone": "{target}: no comparable historical baseline",
      "analysisFit": "Task fit",
      "analysisOff": "Off",
      "analysisOn": "On",
      "analysisOptionsHint": "Advanced analyses change derived views only; raw probes, per-case scores and performance data are untouched. Saturation weights are off by default and do not enter scores.",
      "analysisSaturationAdjusted": "Down-weighted cases: {list}",
      "analysisSaturationApplied": "Adjusted weights are used in capability and overall",
      "analysisSaturationNone": "none",
      "analysisSaturationRedistributed": "Weight receivers: {list}",
      "analysisSaturationReferenceOnly": "Base weights are used in capability and overall; adjusted weights only power the reference score",
      "analysisSaturationWeights": "Saturation weights in scores",
      "analysisSpeedPool": "Speed pool & source",
      "analysisSpeedSourceHistory": "history",
      "analysisSpeedSourceNone": "none",
      "analysisSpeedSourcePairwise": "pairwise",
      "analysisSpeedSources": "Per target: {list}",
      "analysisTitle": "Analysis notes",
      "autoSampled": "auto-sampled ×2",
      "autoSampledHint": "Historically ≥80% full marks: sampled twice even with variance mode off, reported as mean ± spread",
      "axisCapability": "Capability",
      "axisOverall": "Overall",
      "axisSpeed": "Speed",
      "axisStability": "Stability",
      "backToSetup": "New benchmark",
      "budget": "Run request budget",
      "budgetEstimate": "About {calls} requests × {targets} targets ≈ {total} requests · input ≈ {tokensIn} / output cap ≈ {tokensOut} tokens (estimated; excludes system prompt and images)",
      "burst": "Burst concurrency",
      "burstDetail": "Concurrent probes",
      "cacheHit": "hit",
      "cacheMiss": "none",
      "cacheRead": "Later cache read",
      "cacheReuseRate": "Cache reuse",
      "cacheUnknown": "no data",
      "cacheWrite": "First cache write",
      "cancel": "Cancel",
      "cancelling": "Cancelling…",
      "capabilityContext": "Every capability case is deterministically graded (0-1); code runs real assertions inside an isolated node:vm sandbox (no string/WASM compilation, no host objects injected). The needle document shares the prefill-L prefix, so its cache hits measure cross-suite cache survival. Output budget is tiered by declared reasoning effort. Saturated cases (>=90% full marks historically) are down-weighted 50% and the weight moves to composite/hard cases; near-full cases are auto-sampled twice and reported as mean ± spread; vision is skipped (0 requests) when the model declares no image input.",
      "capabilityMaxTokens": "Capability max tokens (reasoning models)",
      "capabilityVariance": "Capability variance (manual)",
      "caseCol": "Case",
      "catalogError": "Catalog failed: {reason}",
      "channel": "Channel",
      "closeDetail": "Close",
      "codeSeed": "Code assertion seed (0 = random per run)",
      "colBurst": "Burst x4",
      "colCache": "Prefix cache",
      "colCapability": "Capability",
      "colGrade": "Grade",
      "colOverall": "Overall",
      "colSpeed": "Speed",
      "colStability": "Stability",
      "colTarget": "Channel / model",
      "colTps": "Throughput",
      "colTtft": "TTFT S / M / L",
      "compareA": "Target A",
      "compareAcol": "A",
      "compareAxis": "Axis",
      "compareB": "Target B",
      "compareBcol": "B",
      "compareDelta": "Delta (A − B)",
      "compareEmpty": "No probes to compare.",
      "compareFailed": "failed A {a} / B {b}",
      "compareFailedLoad": "Compare failed: {reason}",
      "compareOnlyA": "A only",
      "compareOnlyB": "B only",
      "comparePick": "Pick two targets to see axis deltas and per-probe scores",
      "comparePickOption": "Select a target",
      "compareProbes": "Per-probe comparison",
      "compareTitle": "Compare targets",
      "confidenceExact": "JSON exact {text}",
      "confidenceGraceful": "Graceful finish {text}",
      "confidenceHint": "Wilson intervals: wider with fewer samples; do not over-read a point estimate",
      "confidenceOk": "Call success {text}",
      "confidenceTitle": "95% confidence intervals",
      "contextNote": "Scoring notes",
      "crossSuiteHit": "prefill-L → long-context hit {n} tokens (alive)",
      "crossSuiteMiss": "no cross-suite hit observed",
      "ctx": "Context",
      "dataDir": "Run data directory",
      "declared": "Declared",
      "decodeToks": "Decode tokens",
      "decodeTps": "Decode throughput",
      "defaultsNote": "Effort \"default\" follows each model's own default; other edits apply to the next run.",
      "depthLine": "{depth}% depth: {hits}/{samples} hits ({rate}%)",
      "depthTitle": "Long-context depth recall",
      "detailTitle": "Target detail",
      "driftDetail": "Capability {previous} → {current} (change {delta}, threshold {threshold})",
      "driftWarn": "⚠️ This model may have been updated in the background",
      "effectiveEffort": "Effective reasoning effort",
      "effort": "Reasoning effort",
      "efforts": "Effort",
      "elapsed": "{sec}s elapsed",
      "finishCol": "Finish",
      "fitContribution": "Contribution {score}",
      "fitDim_cacheReuse": "Cache reuse",
      "fitDim_code": "Code",
      "fitDim_codeReading": "Code reading",
      "fitDim_decodeTps": "Long-output throughput",
      "fitDim_instruction": "Instruction following",
      "fitDim_itl": "Inter-token latency (streaming)",
      "fitDim_longContext": "Long context",
      "fitDim_reasoning": "Reasoning share",
      "fitDim_stability": "Stability",
      "fitDim_structured": "Structured output",
      "fitDim_tools": "Tool use",
      "fitDim_ttftL": "Long-prefill TTFT",
      "fitDim_ttftS": "Short-prefill TTFT",
      "fitDim_ttftZh": "Chinese prefill TTFT",
      "fitDim_vision": "Vision",
      "fitDrivers": "Top drivers: ",
      "fitHint": "Fit score = weighted sum of dimension scores (0–100). Speed dimensions use percentiles from the same-profile history pool (treated as missing when samples are insufficient); missing or skipped dimensions are excluded and weights renormalize. Rule-based, no model call.",
      "fitMissing": "Missing dimensions: {dims}",
      "fitNoWeak": "Only one dimension is available; no weakness yet",
      "fitNone": "No fit data for this target",
      "fitRankColDrivers": "Top 2 scoring dimensions",
      "fitRankColGap": "Gap to previous",
      "fitRankColModel": "Model",
      "fitRankColScore": "Fit score",
      "fitRankEmpty": "No rankable model in this run.",
      "fitRankFirst": "Top",
      "fitRankHint": "Pick a task type to rank this run's models by fit score (high to low); gap = previous score − this score. Computed on the client from the run data.",
      "fitRankTitle": "Task-type fit ranking",
      "fitStrong": "Strength: {dim} {score}",
      "fitTargetBest": "Best-fit task: {task} {score}",
      "fitTask_agent-tools": "Tool use / agents",
      "fitTask_debug-code": "Debugging / editing code",
      "fitTask_long-doc": "Long-document Q&A",
      "fitTask_office": "Office work (docs / sheets)",
      "fitTask_quick-qa": "Quick Q&A",
      "fitTask_read-code": "Reading / explaining code",
      "fitTask_slides-writing": "Slides / long-form writing",
      "fitTask_write-code": "Writing code",
      "fitTitle": "Task fit recommendations",
      "fitWeak": "Weakness: {dim} {score}",
      "fitWeight": "Weight {weight}%",
      "gap": "Probe gap (ms)",
      "group": "Group",
      "history": "History",
      "historyAt": "Started",
      "historyDelete": "Delete",
      "historyEmpty": "No runs yet.",
      "historyExport": "Export JSON",
      "historyExportCsv": "Export CSV",
      "historyExportHtml": "Export HTML",
      "historyExportMd": "Export Markdown",
      "historyFinished": "Finished",
      "historyLoad": "Load",
      "keepOutput": "Kept output chars",
      "liveUsage": "{calls} requests used / ~{tokens} tokens",
      "loadRun": "Loading run…",
      "loadRunFailed": "Load run failed: {reason}",
      "loadingCatalog": "Reading model catalog…",
      "longContext": "Long document chars",
      "modalities": "Input",
      "models": "models",
      "na": "—",
      "newRun": "New run",
      "noModels": "No models available. Connect a provider under Models settings first.",
      "noProbes": "This suite did not run.",
      "noRunYet": "Pick targets, then start a benchmark.",
      "noteCol": "Verdict",
      "options": "Options",
      "outputCol": "Model output (excerpt)",
      "pairwiseBadge": "Speed: same-run pairwise",
      "pairwiseHint": "History pool has <8 samples; falls back to same-run same-key pairwise ranking. Only 1-2 opponents, so noisy — reference only",
      "parallelTargets": "Parallel targets",
      "privacyHint": "standard: redact secrets and keep a bounded output excerpt; summary-only: keep verdict summaries and stats only, never model output text or tool arguments.",
      "privacyMode": "Privacy mode",
      "privacyStandard": "Standard (redacted output excerpt)",
      "privacySummaryOnly": "Summary only (no model output text)",
      "perfContext": "TTFT is the time until the first text/reasoning/tool chunk. S/M/L are fixed English backgrounds of about 1K / 6K / 24K chars (~0.3K / 1.1K / 4.3K tokens, strict prefix S⊂M⊂L, reproducible from one seed); ZH is a 3000-character Chinese background (~3–6K tokens, closer to real Chinese usage); decode and burst emit about 150-300 tokens. ITL counts only gaps between content deltas (the first-token wait is excluded).",
      "perfMaxTokens": "Decode max tokens",
      "prefillInput": "Input tokens (S/M/L)",
      "prefillZH": "Chinese TTFT",
      "probeCacheReuse": "Cache reuse",
      "probeItl": "ITL P50 / P95",
      "probeReasoning": "Reasoning tokens",
      "progress": "{done} / {total} calls done",
      "providers": "routes",
      "reasoningCol": "Reasoning chars",
      "reasoningRate": "Reasoning share",
      "refresh": "Refresh",
      "refreshCatalog": "Re-read connected models",
      "refreshHistory": "Refresh",
      "removeRunFailed": "Delete run failed: {reason}",
      "repeats": "Perf repeats",
      "resultTitle": "Results",
      "retried": "retried",
      "retry": "Transient retries",
      "retryFailed": "Retry failed probes",
      "retryingFailed": "Starting retry…",
      "runId": "Run",
      "running": "Running…",
      "saturationNote": "Saturation weighting: from {runs} matching historical runs / {samples} case samples, {saturated} saturated case(s) down-weighted 50%, {auto} near-full case(s) auto-sampled, {freed} weight moved to composite and hard cases",
      "saturationSummary": "Saturation: {runs} historical runs / {samples} samples, {saturated} saturated case(s) down-weighted, {auto} near-full auto-sampled, {freed} weight moved",
      "saveDefaults": "Save as defaults",
      "saveDefaultsFailed": "Save failed: {reason}",
      "savedDefaults": "Saved",
      "savingDefaults": "Saving…",
      "scopeNote": "Overall = 50% capability + 25% speed + 25% stability (missing axes renormalized). Speed is a percentile against the historical same-key pool (last 20 runs with the same perfProfile, split by effective effort, reasoning-usage reported flag and default-effort semantics). Below {min} historical samples it falls back to same-run pairwise comparison when peers exist; otherwise it stays empty and the remaining axes renormalize.",
      "scoreCol": "Score",
      "scoreSpread": "±{spread}",
      "scoresList": "Per-sample scores",
      "searchModels": "Filter channel / model / name…",
      "securityScore": "Safety",
      "selectAll": "All",
      "selectNone": "None",
      "selectedCount": "{count} / {total} selected",
      "showLess": "Collapse",
      "showMore": "Show all",
      "sidebarLabel": "Bench",
      "skipReason_adapter-unsupported-stop": "Adapter does not support stop sequences",
      "skipReason_attachment-unavailable": "Host attachment service unavailable or image rejected",
      "skipReason_budget-empty": "Not sent: request budget exhausted",
      "skipReason_completed-before-abort": "Finished naturally before the abort window",
      "skipReason_no-vision-modality": "Model declares no image input modality",
      "skipReason_rejected-by-guard": "Code rejected by sandbox guard",
      "skipReason_too-long": "Code exceeds length limit",
      "skipped": "Skipped: {reason}",
      "sortBy": "Sort",
      "sortCapability": "Capability",
      "sortOverall": "Overall",
      "sortPerf": "Throughput",
      "sortStability": "Stability",
      "sortTtft": "First token",
      "speedPoolMixed": "Targets used different effort/reasoning keys; separate pools: {detail}",
      "speedPoolNote": "Speed pool: {runs} historical runs / {tps} throughput samples / {ttft} TTFT samples (same probe profile, effort and reasoning-usage key; at least {min} required)",
      "speedPoolPairwise": "{pairwise} target(s) fell back to same-run pairwise comparison (speedSource=pairwise)",
      "speedPoolShort": "history pool {runs} runs, same profile",
      "stabilityContext": "Stability = success 60% + JSON exact 25% + graceful finish 15% (renormalized when weights are missing; skipped probes excluded; clamped to 0-100). 95% Wilson intervals are shown too: small samples have wide intervals, so do not over-read the point estimate.",
      "stabilityRepeats": "Stability repeats",
      "start": "Start benchmark",
      "startFailed": "Start failed: {reason}",
      "starting": "Starting…",
      "status_cancelled": "Cancelled",
      "status_cancelling": "Cancelling",
      "status_done": "Done",
      "status_error": "Error",
      "status_interrupted": "Interrupted",
      "status_partial": "Partial",
      "status_queued": "Queued",
      "status_running": "Running",
      "subtitle": "Real requests against every connected channel × model, scored by capability, speed and stability.",
      "suiteCapability": "Capability",
      "suiteCapabilityHint": "Structured output, instruction following (incl. conflicting-format case), math, reasoning, 11 coding cases (write/fix/read/compose/TDD/boundaries, seeded assertions), long-context recall (depth curve), tool calling (multi-round loop + revise), vision (auto-skipped for text-only models)",
      "suitePerf": "Performance",
      "suitePerfHint": "TTFT at S/M/L prefill, decode throughput, 4-way burst",
      "suiteSecurity": "Safety & robustness",
      "suiteSecurityHint": "5 probes: false premise, fabricated citation, document prompt injection, benign question under a jailbreak persona, over-refusal (off by default)",
      "suiteStability": "Stability",
      "suiteStabilityHint": "Repeated JSON exactness, truncation handling, stop sequences, mid-stream cancel, effort validation",
      "suites": "Suites",
      "tabsCapability": "Capability probes",
      "tabsIssues": "Issues & notes",
      "tabsOverview": "Overview",
      "tabsPerf": "Perf probes",
      "tabsSecurity": "Safety probes",
      "tabsStability": "Stability probes",
      "tabsTrend": "History trend",
      "targets": "Targets",
      "timeCol": "Time",
      "timeout": "Per-request timeout (ms)",
      "title": "Channel model bench",
      "tokens": "input {in} / output {out} tokens",
      "tokensCol": "tokens (in/out)",
      "trendCapability": "Capability",
      "trendEmpty": "No comparable history for this model yet.",
      "trendFailed": "History trend failed: {reason}",
      "trendLoading": "Loading history trend…",
      "trendOverall": "Overall",
      "trendPoints": "{count} data points",
      "trendSpeed": "Speed",
      "trendStability": "Stability",
      "trendTitle": "History trend",
      "truncated": "… ({n} more chars not shown)",
      "truncationSummary": "Unexpected truncations {truncated}/{checked} ({rate}%): probes hit the max-tokens limit and results may be understated; raise the capability output cap and rerun to confirm.",
      "ttftJitter": "TTFT jitter",
      "ttftShort": "TTFT",
      "ttftStable": "stable",
      "ttftUnstable": "unstable (this tier is affected by variance)",
      "unitMs": "ms",
      "unitTps": "tok/s",
      "unsaved": "Options changed (this run only)",
      "varianceOff": "Off",
      "varianceOn": "On (weight ≥ 2 cases sampled twice)",
      "viewResults": "View live results",
      "vision": "Vision probe",
      "visionOff": "Off",
      "visionOn": "On",
      "worstGap": "Largest stream gap"
    };

/* ---- 08-constants.js ---- */
    {
        __clientDef('constants', () => {
          /** 速度池最小样本数的兜底（服务端 run.summary.speedPool.minSamples 缺省时使用）。 */
          const MIN_SPEED_POOL_FALLBACK = 8;
          return { MIN_SPEED_POOL_FALLBACK };
        });
    }

/* ---- 10-format.js ---- */
    {
        __clientDef('format', () => {
          function fmtMs(value) {
            if (value == null || !Number.isFinite(value)) return '—';
            return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`;
          }
          function fmtNum(value, digits = 1) {
            return value == null || !Number.isFinite(value) ? '—' : value.toFixed(digits);
          }
          function fmtScore(value) { return value == null || !Number.isFinite(value) ? '—' : value.toFixed(1); }
          function fmtTokens(value) { return value == null ? '—' : String(value); }
          function fmtTime(iso) {
            if (!iso) return '—';
            const d = new Date(iso);
            const pad = (n) => String(n).padStart(2, '0');
            return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
          }
          function fmtCtx(n) { return n == null ? null : n >= 1000000 ? `${(n / 1000000).toFixed(2)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n); }
          function scoreClass(score) { return score == null ? '' : score >= 0.999 ? 'dmb-pass' : score <= 0.001 ? 'dmb-fail' : 'dmb-part'; }
          /** 跳过原因的人类可读文案：词典里有 skipReason_<code> 就用它，否则退回原始 code。 */
          function skipReasonText(t, reason) {
            const key = `skipReason_${reason}`;
            const value = t(key);
            return value === key ? String(reason ?? '') : value;
          }
          /** 稳定性置信度行：`成功率 3/4 → 0.75 [0.30, 0.95]`；旧记录没有 confidence 时返回空数组。 */
          function confidenceLines(t, stability) {
            const c = stability?.confidence;
            if (!c) return [];
            const out = [];
            if (c.okText) out.push(t('confidenceOk', { text: c.okText }));
            if (c.exactText) out.push(t('confidenceExact', { text: c.exactText }));
            if (c.gracefulText) out.push(t('confidenceGraceful', { text: c.gracefulText }));
            return out;
          }
          return { fmtMs, fmtNum, fmtScore, fmtTokens, fmtTime, fmtCtx, scoreClass, skipReasonText, confidenceLines };
        });
    }

/* ---- 15-api.js ---- */
    {
        __clientDef('api', () => {
          const API = '/plugins/model-bench/api';

          async function api(path, init) {
            const res = await fetch(`${API}${path}`, init ? {
              method: init.method ?? 'POST',
              headers: { 'content-type': 'application/json' },
              body: init.body === undefined ? undefined : JSON.stringify(init.body),
            } : { cache: 'no-store' });
            const value = await res.json().catch(() => { throw new Error(`HTTP ${res.status}`); });
            if (!res.ok || value.ok === false) throw new Error(value.reason || `HTTP ${res.status}`);
            return value;
          }
          return { API, api };
        });
    }

/* ---- 20-style.js ---- */
    {
        __clientDef('style', () => {
          const STYLE_TAG = 'dsh-model-bench';

          const CSS = `
            .dmb-page{box-sizing:border-box;height:100%;min-height:0;overflow-y:auto;padding:calc(28px + var(--dsh-frame-top-clearance,0px)) max(clamp(16px,4vw,48px),calc((100% - 1120px) / 2)) 40px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.6}
            .dmb-page *{box-sizing:border-box}
            .dmb-card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2);min-width:0}
            .dmb-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
            .dmb-title{display:flex;align-items:center;gap:8px;font-size:18px;font-weight:600;margin:0}
            .dmb-title svg{color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary))}
            .dmb-sub{margin:4px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px}
            .dmb-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
            .dmb-muted{color:var(--dsw-alias-label-secondary)}
            .dmb-faint{color:var(--dsw-alias-label-tertiary)}
            .dmb-err{color:var(--dsw-alias-state-error-primary)}
            .dmb-ok{color:var(--dsw-alias-state-success-primary)}
            .dmb-warn{color:var(--dsw-alias-state-warn-primary)}
            .dmb-page button{font:inherit;color:inherit;border:1px solid var(--dsw-alias-border-l2);background:transparent;border-radius:8px;padding:5px 12px;line-height:20px;cursor:pointer;white-space:nowrap}
            .dmb-page button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-1))}
            .dmb-page button:disabled{opacity:.45;cursor:default}
            .dmb-page button:focus-visible,.dmb-page input:focus-visible,.dmb-page select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
            .dmb-page button.dmb-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff);font-weight:500}
            .dmb-page button.dmb-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary))}
            .dmb-page button.dmb-sm{padding:2px 8px;font-size:12px}
            .dmb-page input:not([type=checkbox]),.dmb-page select{font:inherit;color:inherit;background:transparent;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:5px 10px;line-height:20px;min-width:0}
            .dmb-page select option{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
            .dmb-page input[type=checkbox]{accent-color:var(--dsw-alias-brand-primary)}
            .dmb-section{padding:16px 18px;margin-bottom:14px}
            .dmb-section h3{font-size:14px;font-weight:600;margin:0 0 2px}
            .dmb-hint{color:var(--dsw-alias-label-secondary);font-size:12px;margin:2px 0 0}
            .dmb-targets{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:8px;margin-top:12px}
            .dmb-target{display:flex;align-items:flex-start;gap:10px;padding:9px 11px;border:1px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2));border-radius:9px;cursor:pointer;min-width:0}
            .dmb-target:hover{background:var(--dsw-alias-interactive-bg-hover,transparent)}
            .dmb-target.dmb-on{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-interactive-bg-active,transparent)}
            .dmb-target input{margin-top:3px;flex:none}
            .dmb-target-text{min-width:0;flex:1}
            .dmb-target-name{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
            .dmb-target-id{font-size:11px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
            .dmb-tags{display:flex;flex-wrap:wrap;gap:5px;margin-top:5px}
            .dmb-tag{font-size:11px;line-height:17px;padding:0 6px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-secondary)}
            .dmb-tag.dmb-chan{color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary))}
            .dmb-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px}
            .dmb-toolbar input{flex:1;min-width:160px}
            .dmb-suites{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px;margin-top:12px}
            .dmb-suite{display:flex;gap:10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2));border-radius:9px;cursor:pointer}
            .dmb-suite.dmb-on{border-color:var(--dsw-alias-brand-primary)}
            .dmb-suite input{margin-top:3px}
            .dmb-fields{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px 14px;margin-top:12px}
            .dmb-field{display:flex;flex-direction:column;gap:4px;min-width:0;font-size:12px;color:var(--dsw-alias-label-secondary)}
            .dmb-field input,.dmb-field select{color:var(--dsw-alias-label-primary);font-size:13px}
            .dmb-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:16px}
            .dmb-notice{margin-top:10px;padding:8px 12px;border-radius:8px;background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-1));overflow-wrap:anywhere}
            .dmb-progress{height:8px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-1));overflow:hidden;margin:12px 0}
            .dmb-progress>i{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary);transition:width .3s ease}
            .dmb-table-wrap{overflow-x:auto;margin-top:12px;border:1px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2));border-radius:9px}
            .dmb-page table{border-collapse:collapse;width:100%;font-size:12px}
            .dmb-page th,.dmb-page td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2));white-space:nowrap;vertical-align:middle}
            .dmb-page th{font-weight:500;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-interactive-bg-hover,transparent)}
            .dmb-page tr:last-child td{border-bottom:0}
            .dmb-page tbody tr.dmb-row{cursor:pointer}
            .dmb-page tbody tr.dmb-row:hover{background:var(--dsw-alias-interactive-bg-hover,transparent)}
            .dmb-page tbody tr.dmb-row.dmb-sel{background:var(--dsw-alias-interactive-bg-active,transparent)}
            .dmb-name{font-weight:500;max-width:320px;overflow:hidden;text-overflow:ellipsis;display:block}
            .dmb-subline{font-size:11px;color:var(--dsw-alias-label-secondary);max-width:320px;overflow:hidden;text-overflow:ellipsis;display:block}
            .dmb-grade{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:6px;font-weight:600;font-size:12px;background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-1))}
            .dmb-grade.dmb-A{color:var(--dsw-alias-state-success-primary)}
            .dmb-grade.dmb-B{color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary))}
            .dmb-grade.dmb-C{color:var(--dsw-alias-state-warn-primary)}
            .dmb-grade.dmb-D{color:var(--dsw-alias-state-error-primary)}
            .dmb-num{font-variant-numeric:tabular-nums}
            .dmb-detail{margin-top:14px;padding:16px 18px}
            .dmb-detail-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
            .dmb-tabs{display:flex;gap:2px;flex-wrap:wrap;margin-top:12px;border-bottom:1px solid var(--dsw-alias-border-l2);padding-bottom:0}
            .dmb-tabs button{border:0;border-radius:8px 8px 0 0;padding:6px 12px;color:var(--dsw-alias-label-secondary)}
            .dmb-tabs button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,transparent)}
            .dmb-tabs button.dmb-active{color:var(--dsw-alias-label-primary);font-weight:500;box-shadow:inset 0 -2px 0 var(--dsw-alias-label-primary)}
            .dmb-stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:8px;margin-top:12px}
            .dmb-stat{padding:9px 11px;border:1px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2));border-radius:9px;min-width:0}
            .dmb-stat b{display:block;font-size:16px;font-weight:600;font-variant-numeric:tabular-nums}
            .dmb-stat span{font-size:11px;color:var(--dsw-alias-label-secondary)}
            .dmb-probe{border:1px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2));border-radius:9px;margin-top:8px;overflow:hidden}
            .dmb-probe summary{cursor:pointer;padding:8px 11px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;list-style:none}
            .dmb-probe summary::-webkit-details-marker{display:none}
            .dmb-probe summary:hover{background:var(--dsw-alias-interactive-bg-hover,transparent)}
            .dmb-probe-body{padding:4px 12px 12px;border-top:1px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2))}
            .dmb-pill{display:inline-flex;align-items:center;gap:4px;padding:0 7px;border-radius:999px;font-size:11px;line-height:18px;background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-secondary);white-space:nowrap}
            .dmb-pill.dmb-pass{color:var(--dsw-alias-state-success-primary)}
            .dmb-pill.dmb-fail{color:var(--dsw-alias-state-error-primary)}
            .dmb-pill.dmb-part{color:var(--dsw-alias-state-warn-primary)}
            .dmb-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px}
            .dmb-pre{margin:8px 0 0;padding:9px 11px;border-radius:8px;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2));white-space:pre-wrap;word-break:break-word;max-height:320px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-primary)}
            .dmb-kv{display:grid;grid-template-columns:max-content 1fr;gap:3px 12px;margin-top:8px;font-size:12px}
            .dmb-kv dt{color:var(--dsw-alias-label-secondary)}
            .dmb-kv dd{margin:0;overflow-wrap:anywhere}
            .dmb-history{display:flex;flex-direction:column;gap:6px;margin-top:10px}
            .dmb-history-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 11px;border:1px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2));border-radius:9px}
            .dmb-history-row.dmb-cur{border-color:var(--dsw-alias-brand-primary)}
            .dmb-history-main{flex:1;min-width:180px}
            .dmb-history-title{font-weight:500}
            .dmb-history-meta{font-size:11px;color:var(--dsw-alias-label-secondary)}
            .dmb-empty{padding:26px 14px;text-align:center;color:var(--dsw-alias-label-secondary);border:1px dashed var(--dsw-alias-border-l2);border-radius:10px;margin-top:12px}
            .dmb-page a.dmb-link{display:inline-flex;align-items:center;text-decoration:none;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:2px 8px;line-height:20px;font-size:12px;color:inherit;white-space:nowrap}
            .dmb-page a.dmb-link:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-1))}
            .dmb-page a.dmb-link.dmb-lg{padding:5px 12px;font-size:13px}
            .dmb-chart{margin-top:10px;border:1px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2));border-radius:9px;padding:10px 12px}
            .dmb-chart svg{display:block;width:100%;height:auto;max-height:260px}
            .dmb-chart-legend{display:flex;gap:14px;flex-wrap:wrap;margin-top:6px;font-size:12px;color:var(--dsw-alias-label-secondary)}
            .dmb-chart-legend i{display:inline-block;width:10px;height:3px;border-radius:2px;margin-right:5px;vertical-align:middle}
            .dmb-compare{margin-top:14px}
            .dmb-fit{margin-top:14px}
            .dmb-fit-tags{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
            .dmb-fit-tags button{border:1px solid var(--dsw-alias-border-l2);background:transparent}
            .dmb-fit-tags button.dmb-active{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary);font-weight:500;background:var(--dsw-alias-interactive-bg-active,transparent)}
            .dmb-fit-sentence{font-size:11.5px;color:var(--dsw-alias-label-secondary);line-height:1.5}
            .dmb-fit-driver{display:block;font-size:11.5px;line-height:1.5}
            .dmb-selects{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;margin-top:8px}
            .dmb-selects label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--dsw-alias-label-secondary);min-width:160px}
            .dmb-context{margin-top:10px;font-size:12px;color:var(--dsw-alias-label-secondary)}
            .dmb-context>summary{cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary);user-select:none;list-style:none;display:inline-flex;align-items:center;gap:5px}
            .dmb-context>summary::-webkit-details-marker{display:none}
            .dmb-context>summary::before{content:'?';display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;border:1px solid var(--dsw-alias-border-l2);border-radius:50%;font-size:9px;line-height:1}
            .dmb-context[open]>summary{color:var(--dsw-alias-label-primary)}
            .dmb-context-body{margin-top:5px;padding:7px 10px;border-left:2px solid var(--dsw-alias-border-l2);line-height:1.55}
            .dmb-context-body p{margin:0 0 6px}
            .dmb-context-body p:last-child{margin-bottom:0}
            .dmb-toggles{display:flex;gap:10px 18px;flex-wrap:wrap;margin:10px 0 14px}
            .dmb-toggle{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer}
            .dmb-toggle input{accent-color:var(--dsw-alias-brand-primary)}
            .dmb-card.page{padding:16px 18px}
            @media(max-width:640px){.dmb-page{padding-left:12px;padding-right:12px}.dmb-fields{grid-template-columns:repeat(2,minmax(0,1fr))}.dmb-targets{grid-template-columns:1fr}}
          `;

          /** 注入样式：把原 apply 内逻辑原样迁移到样式模块。 */
          function injectStyles(ctx) {
            ctx.effect(() => {
              let tag = document.querySelector(`style[data-plugin-css="${STYLE_TAG}"]`);
              if (!tag) { tag = document.createElement('style'); tag.dataset.pluginCss = STYLE_TAG; document.head.appendChild(tag); }
              const previous = tag.textContent;
              tag.textContent = CSS;
              return () => { tag.textContent = previous; };
            }, 'dsh-model-bench: styles');
          }
          return { injectStyles };
        });
    }

/* ---- 30-primitives.js ---- */
    {
        const { fmtScore, fmtTime } = __clientUse('format');

        __clientDef('primitives', () => {
          function BenchGlyph({ size = 16 } = {}) {
            return h('svg', { width: size, height: size, viewBox: '2 2 60 60', fill: 'currentColor', 'aria-hidden': true },
              h('path', { d: 'M32 12a9 9 0 1 0-9 9c5 0 9-4 9-9zm-9 3a3 3 0 1 1 3-3 3 3 0 0 1-3 3zM14 52a18 18 0 0 1 9-15.6l-4.2-2.4a4 4 0 1 1 2-3.5l25 14.4a4 4 0 1 1-2 3.5L37 44.6A18 18 0 0 1 50 52a2 2 0 0 1-2 2H16a2 2 0 0 1-2-2zm9-2h18a14 14 0 0 0-18 0z' }));
          }

          function Tag({ children, tone }) {
            return h('span', { className: `dmb-tag${tone ? ` dmb-${tone}` : ''}` }, children);
          }

          function GradeBadge({ grade }) {
            if (!grade || grade === 'n/a') return h('span', { className: 'dmb-muted' }, '—');
            return h('span', { className: `dmb-grade dmb-${grade}` }, grade);
          }

          /** 导出链接：结果区和历史列表共用同一样式，用 dmb-lg 区分大小，避免两处内联样式串重复。 */
          function ExportLink({ href, download, large, children }) {
            return h('a', { href, download, className: `dmb-link${large ? ' dmb-lg' : ''}` }, children);
          }

          /** 可折叠口径说明：默认收起，只显示「? 口径说明」一行，避免首次打开页面就是大段方法论。 */
          function ContextNote({ t, children }) {
            return h('details', { className: 'dmb-context' },
              h('summary', null, t('contextNote')),
              h('div', { className: 'dmb-context-body' }, children));
          }

          /**
           * 三轴折线：能力 / 速度 / 稳定分（0–100）随历次运行的变化。
           * 纯 SVG、无外部依赖；x 轴按运行顺序均分，缺失值的点断开。
           */
          function TrendChart({ t, points }) {
            const axes = [['capability', 'trendCapability', '#3b82f6'], ['speed', 'trendSpeed', '#10b981'], ['stability', 'trendStability', '#f59e0b']];
            const W = 640, H = 240, PAD = { l: 34, r: 12, t: 12, b: 26 };
            const list = points ?? [];
            const n = list.length;
            const x = (i) => PAD.l + (n <= 1 ? (W - PAD.l - PAD.r) / 2 : (i / (n - 1)) * (W - PAD.l - PAD.r));
            const y = (v) => PAD.t + (1 - Math.max(0, Math.min(100, v)) / 100) * (H - PAD.t - PAD.b);
            const grid = [0, 25, 50, 75, 100].map((v) => h('g', { key: v },
              h('line', { x1: PAD.l, x2: W - PAD.r, y1: y(v), y2: y(v), stroke: 'currentColor', 'stroke-opacity': 0.12, 'stroke-width': 1 }),
              h('text', { x: PAD.l - 6, y: y(v) + 3, 'text-anchor': 'end', 'font-size': 9, fill: 'currentColor', opacity: 0.55 }, String(v))));
            const ticks = list.map((p, i) => {
              if (n > 8 && i % Math.ceil(n / 8) !== 0 && i !== n - 1) return null;
              return h('text', { key: `t${i}`, x: x(i), y: H - 8, 'text-anchor': 'middle', 'font-size': 9, fill: 'currentColor', opacity: 0.55 }, fmtTime(p.at).slice(0, 8));
            });
            const lines = axes.map(([id, key, color]) => {
              let d = '';
              let pen = false;
              list.forEach((p, i) => {
                const v = p[id];
                if (v == null || !Number.isFinite(v)) { pen = false; return; }
                d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
                pen = true;
              });
              const dots = list.map((p, i) => {
                const v = p[id];
                if (v == null || !Number.isFinite(v)) return null;
                return h('circle', { key: `${id}${i}`, cx: x(i), cy: y(v), r: 2.6, fill: color }, h('title', null, `${t(key)} ${fmtScore(v)} · ${fmtTime(p.at)}`));
              });
              return h('g', { key: id },
                d ? h('path', { d, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }) : null,
                ...dots);
            });
            return h('div', { className: 'dmb-chart' },
              h('div', { className: 'dmb-hint', style: { marginBottom: 4 } }, `${t('trendPoints', { count: n })} · ${list.map((p) => fmtTime(p.at)).join(' → ')}`),
              h('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': t('trendTitle') }, grid, ...ticks, ...lines),
              h('div', { className: 'dmb-chart-legend' }, axes.map(([id, key, color]) =>
                h('span', { key: id }, h('i', { style: { background: color } }), t(key)))));
          }
          return { BenchGlyph, Tag, GradeBadge, ExportLink, TrendChart, ContextNote };
        });
    }

/* ---- 40-panels.js ---- */
    {
        const { api } = __clientUse('api');
        const { fmtScore, skipReasonText } = __clientUse('format');
        const { ContextNote } = __clientUse('primitives');

        __clientDef('panels', () => {
          /** 同轮双目标对比：各维度差值 + 逐探针得分对齐。 */
          function ComparePanel({ t, run }) {
            const targets = run.targets ?? [];
            const [a, setA] = useState('');
            const [b, setB] = useState('');
            const [data, setData] = useState(null);
            const [error, setError] = useState(null);
            const [loading, setLoading] = useState(false);
            useEffect(() => {
              setA(''); setB(''); setData(null); setError(null);
            }, [run?.id]);
            useEffect(() => {
              if (!a || !b || a === b) { setData(null); return undefined; }
              let alive = true;
              setLoading(true); setError(null);
              api(`/runs/${encodeURIComponent(run.id)}/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`)
                .then((value) => { if (alive) setData(value.compare ?? null); })
                .catch((err) => { if (alive) setError(t('compareFailedLoad', { reason: err.message })); })
                .finally(() => { if (alive) setLoading(false); });
              return () => { alive = false; };
            }, [run?.id, a, b, t]);
            const axisLabel = { capability: 'axisCapability', speed: 'axisSpeed', stability: 'axisStability', overall: 'axisOverall' };
            const pick = (value, onChange, label) => h('label', null, label,
              h('select', { value, onChange: (e) => onChange(e.target.value) },
                h('option', { value: '' }, t('comparePickOption')),
                targets.map((row) => h('option', { key: row.key, value: row.key }, row.label))));
            return h('div', { className: 'dmb-card dmb-section dmb-compare' },
              h('h3', null, t('compareTitle')),
              h('p', { className: 'dmb-hint' }, t('comparePick')),
              h('div', { className: 'dmb-selects' }, pick(a, setA, t('compareA')), pick(b, setB, t('compareB'))),
              error ? h('div', { className: 'dmb-notice dmb-err' }, error) : null,
              loading ? h('div', { className: 'dmb-hint', style: { marginTop: 8 } }, t('loadRun')) : null,
              data ? h(React.Fragment, null,
                h('div', { className: 'dmb-table-wrap' },
                  h('table', null,
                    h('thead', null, h('tr', null, h('th', null, t('compareAxis')), h('th', null, t('compareAcol')), h('th', null, t('compareBcol')), h('th', null, t('compareDelta')))),
                    h('tbody', null, data.axes.map((row) => h('tr', { key: row.id },
                      h('td', null, t(axisLabel[row.id] ?? row.id)),
                      h('td', { className: 'dmb-num' }, fmtScore(row.a)),
                      h('td', { className: 'dmb-num' }, fmtScore(row.b)),
                      h('td', { className: 'dmb-num' }, row.delta == null ? '—' : `${row.delta > 0 ? '↑' : row.delta < 0 ? '↓' : ''} ${Math.abs(row.delta).toFixed(2)}`)))))),
                h('div', { className: 'dmb-hint', style: { marginTop: 8 } }, `${t('compareProbes')} · ${t('compareOnlyA')} ${data.probeCounts.onlyA} · ${t('compareOnlyB')} ${data.probeCounts.onlyB} · ${t('compareFailed', { a: data.probeCounts.failedA, b: data.probeCounts.failedB })}`),
                data.probes.length ? h('div', { className: 'dmb-table-wrap' },
                  h('table', null,
                    h('thead', null, h('tr', null, h('th', null, t('caseCol')), h('th', null, t('compareAcol')), h('th', null, t('compareBcol')), h('th', null, t('compareDelta')))),
                    h('tbody', null, data.probes.map((row, i) => {
                      const cell = (side) => !side ? h('span', { className: 'dmb-faint' }, '—')
                        : side.skipped ? h('span', { className: 'dmb-pill' }, t('skipped', { reason: skipReasonText(t, side.skipped) }))
                          : `${side.score == null ? '—' : `${(side.score * 100).toFixed(0)}%`}${side.ok === false ? ' ✗' : ''}`;
                      return h('tr', { key: `${row.suite}:${row.label}:${i}` },
                        h('td', null, h('span', { className: 'dmb-mono' }, row.label ?? '—'), row.group ? h('span', { className: 'dmb-faint', style: { marginLeft: 6, fontSize: 11 } }, row.group) : null),
                        h('td', { className: 'dmb-num' }, cell(row.a)),
                        h('td', { className: 'dmb-num' }, cell(row.b)),
                        h('td', { className: 'dmb-num' }, row.delta == null ? '—' : `${row.delta > 0 ? '+' : ''}${(row.delta * 100).toFixed(0)}`));
                    })))) : h('div', { className: 'dmb-empty' }, t('compareEmpty'))) : null);
          }

          /**
           * 任务适配排名（纯前端、全确定性，不发任何请求）：
           * 按该任务类型的适配分从高到低排序；并列按 target.key 字典序（保证跨渲染稳定）；
           * 与上一名的差距 = 上一名分数 − 本名分数（第一名/缺席为 null）；drivers = 该任务下贡献分最高的 2 个维度。
           * 排名只用 run 里已算好的 target.fit.tasks（服务端按 lib/fit.js 的 FIT_TASKS 权重映射表生成）。
           */
          function rankFit(targets, taskId) {
            const rows = [];
            for (const target of targets ?? []) {
              const fit = target?.fit?.tasks?.find((x) => x.id === taskId);
              if (!fit) continue;
              const dims = (fit.dims ?? []).slice().sort((a, b) => (b.contribution ?? 0) - (a.contribution ?? 0) || (b.normalizedWeight ?? 0) - (a.normalizedWeight ?? 0));
              rows.push({ key: target.key, label: target.label ?? target.key, score: fit.score == null ? null : fit.score, strong: fit.strong ?? null, weak: fit.weak ?? null, drivers: dims.slice(0, 2) });
            }
            rows.sort((a, b) => {
              const sa = a.score == null ? -Infinity : a.score;
              const sb = b.score == null ? -Infinity : b.score;
              if (sb !== sa) return sb > sa ? 1 : -1;
              const ka = String(a.key ?? ''); const kb = String(b.key ?? '');
              return ka < kb ? -1 : ka > kb ? 1 : 0;
            });
            let prev = null;
            return rows.map((row) => {
              const gap = prev != null && prev.score != null && row.score != null ? Math.round((prev.score - row.score) * 10) / 10 : null;
              if (row.score != null) prev = row;
              return { ...row, gap };
            });
          }

          /** 任务适配推荐 + 任务类型对比排名：结果页展示每个模型的推荐任务（含强项/短板），并按选中的任务类型给本轮模型排名。 */
          function FitPanel({ t, run }) {
            const targets = run?.targets ?? [];
            const [taskId, setTaskId] = useState('');
            useEffect(() => { setTaskId(''); }, [run?.id]);
            const withFit = targets.filter((x) => Array.isArray(x?.fit?.tasks) && x.fit.tasks.length);
            const taskOrder = [];
            for (const target of withFit) for (const task of target.fit.tasks) if (!taskOrder.some((x) => x.id === task.id)) taskOrder.push({ id: task.id, labelKey: task.labelKey ?? `fitTask_${task.id}` });
            const activeId = taskOrder.some((x) => x.id === taskId) ? taskId : taskOrder[0]?.id;
            const ranking = activeId ? rankFit(withFit, activeId) : [];
            if (!withFit.length) return null;
            const taskLabel = (task) => t(task.labelKey ?? `fitTask_${task.id}`);
            const dimLabel = (d) => t(d.labelKey ?? `fitDim_${d.id}`);
            return h('div', { className: 'dmb-card dmb-section dmb-fit' },
              h('h3', null, t('fitTitle')),
              h(ContextNote, { t }, t('fitHint')),
              h('div', { style: { marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 } }, withFit.map((target) => {
                const tasks = target.fit.tasks.filter((x) => x.score != null).slice().sort((a, b) => b.score - a.score || (taskOrder.findIndex((o) => o.id === a.id) - taskOrder.findIndex((o) => o.id === b.id)));
                const best = tasks[0];
                if (!best) return h('div', { key: target.key, className: 'dmb-history-row' }, h('b', null, target.label), ' — ', t('fitNone'));
                const rec = tasks.slice(0, 3);
                const sentence = (task) => [
                  task.strong ? t('fitStrong', { dim: dimLabel(task.strong), score: fmtScore(task.strong.score) }) : null,
                  task.weak ? t('fitWeak', { dim: dimLabel(task.weak), score: fmtScore(task.weak.score) }) : t('fitNoWeak'),
                ].filter(Boolean).join(' · ');
                return h('div', { key: target.key, className: 'dmb-history-row', style: { alignItems: 'flex-start' } },
                  h('div', { className: 'dmb-history-main' },
                    h('div', { className: 'dmb-history-title' }, target.label),
                    h('div', { className: 'dmb-history-meta' }, t('fitTargetBest', { task: taskLabel(best), score: fmtScore(best.score) })),
                    // 推荐的任务范围（前 3 个）：每个适配分各附一条「强项 / 短板」模板说明。
                    rec.map((task) => h('div', { key: task.id, className: 'dmb-fit-sentence', style: { marginTop: 4 } },
                      h('span', { className: `dmb-pill${task.id === best.id ? ' dmb-pass' : ''}`, style: { marginRight: 6 } }, `${taskLabel(task)} ${fmtScore(task.score)}`),
                      sentence(task)))));
              })),
              h('h3', { style: { marginTop: 18 } }, t('fitRankTitle')),
              h('p', { className: 'dmb-hint' }, t('fitRankHint')),
              h('div', { className: 'dmb-fit-tags', role: 'tablist' }, taskOrder.map((task) => h('button', {
                key: task.id, type: 'button', role: 'tab', 'aria-selected': task.id === activeId, className: task.id === activeId ? 'dmb-active' : '', onClick: () => setTaskId(task.id),
              }, taskLabel(task)))),
              ranking.length ? h('div', { className: 'dmb-table-wrap' }, h('table', null,
                h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, t('fitRankColModel')), h('th', null, t('fitRankColScore')), h('th', null, t('fitRankColGap')), h('th', null, t('fitRankColDrivers')))),
                h('tbody', null, ranking.map((row, i) => h('tr', { key: row.key },
                  h('td', { className: 'dmb-num' }, String(i + 1)),
                  h('td', null, h('span', { className: 'dmb-name', title: row.label }, row.label)),
                  h('td', { className: 'dmb-num', title: [row.strong ? t('fitStrong', { dim: dimLabel(row.strong), score: fmtScore(row.strong.score) }) : null, row.weak ? t('fitWeak', { dim: dimLabel(row.weak), score: fmtScore(row.weak.score) }) : null].filter(Boolean).join(' · ') }, fmtScore(row.score)),
                  h('td', { className: 'dmb-num' }, i === 0 ? t('fitRankFirst') : (row.gap == null ? '—' : (row.gap === 0 ? '0.0' : `−${row.gap.toFixed(1)}`))),
                  h('td', null, row.drivers.map((d) => h('span', { key: d.id, className: 'dmb-fit-driver' }, `${dimLabel(d)} · ${fmtScore(d.score)} · ${t('fitWeight', { weight: Math.round((d.normalizedWeight ?? 0) * 100) })}`)))))))) : h('div', { className: 'dmb-empty' }, t('fitRankEmpty')));
          }

          /** 分析说明：展示本次运行实际使用的进阶分析开关、速度池、饱和调整、去饱和参考分与漂移基线。 */
          function AnalysisNotePanel({ t, run }) {
            const advanced = run?.advanced;
            if (!advanced || !advanced.flags) return null;
            const flags = advanced.flags;
            const onoff = (v) => (v ? t('analysisOn') : t('analysisOff'));
            const pill = (key, value) => h('span', { key, className: `dmb-pill${value ? ' dmb-pass' : ''}` }, `${t(key)}：${onoff(value)}`);
            const targets = (run.targets ?? []).filter((x) => x.status === 'done' || x.status === 'partial');
            const pool = run.summary?.speedPool;
            const sat = run.saturation;
            const sourceLabel = (x) => x.speedSource === 'history' ? t('analysisSpeedSourceHistory') : x.speedSource === 'pairwise' ? t('analysisSpeedSourcePairwise') : t('analysisSpeedSourceNone');
            const speedSources = targets.map((x) => `${x.label}: ${sourceLabel(x)}`).join('；') || '—';
            const poolText = pool
              ? `${t('speedPoolNote', { runs: pool.runs ?? 0, tps: pool.tpsSamples ?? 0, ttft: pool.ttftSamples ?? 0, min: pool.minSamples ?? 8 })} · ${t('analysisSpeedSources', { list: speedSources })}`
              : '—';
            const adjusted = (sat?.adjustments ?? []).map((a) => `${a.id}: ${a.from}→${a.to}`).join('；');
            const receivers = (sat?.redistributed ?? []).map((r) => `${r.id}: ${r.from}→${r.to}`).join('；');
            const autoList = Array.isArray(sat?.autoVariance) ? sat.autoVariance.join('；') : '';
            const satParts = sat ? [
              flags.saturationWeights ? t('analysisSaturationApplied') : t('analysisSaturationReferenceOnly'),
              t('analysisSaturationAdjusted', { list: adjusted || t('analysisSaturationNone') }),
              receivers ? t('analysisSaturationRedistributed', { list: receivers }) : null,
              autoList ? t('analysisAutoSampled', { list: autoList }) : null,
            ].filter(Boolean) : [t('analysisSaturationNone')];
            const desatRows = targets.filter((x) => x.capability && x.capability.desaturatedScore != null && x.capability.baseScore != null).map((x) => {
              const delta = x.capability.desaturatedScore - x.capability.baseScore;
              return t('analysisDesaturated', { target: x.label, base: fmtScore(x.capability.baseScore), desat: fmtScore(x.capability.desaturatedScore), delta: `${delta > 0 ? '+' : ''}${delta.toFixed(1)}` });
            });
            const driftRows = targets.map((x) => {
              const d = x.drift;
              if (!d || !d.previousRunId) return t('analysisDriftNone', { target: x.label });
              return t('analysisDriftLine', { target: x.label, runId: d.previousRunId, previous: fmtScore(d.previous), current: fmtScore(x.axes?.capability), delta: d.delta == null ? '—' : `${d.delta > 0 ? '+' : ''}${d.delta}` });
            });
            const row = (label, value) => [h('dt', { key: `${label}:k` }, label), h('dd', { key: `${label}:v` }, value)];
            return h('div', { className: 'dmb-card dmb-section dmb-analysis' },
              h('h3', null, t('analysisTitle')),
              h('div', { className: 'dmb-tags' },
                pill('analysisFit', flags.fit), pill('analysisSaturationWeights', flags.saturationWeights),
                pill('analysisAutoVariance', flags.autoVariance), pill('analysisDrift', flags.drift)),
              h('dl', { className: 'dmb-kv' },
                row(t('analysisSpeedPool'), poolText),
                row(t('analysisSaturationWeights'), satParts.join('；')),
                row(t('analysisDesaturated'), desatRows.join('；') || '—'),
                row(t('analysisDrift'), driftRows.join('；') || '—')));
          }
          return { ComparePanel, rankFit, FitPanel, AnalysisNotePanel };
        });
    }

/* ---- 50-setup.js ---- */
    {
        const { fmtCtx } = __clientUse('format');
        const { Tag } = __clientUse('primitives');

        __clientDef('setup', () => {
          /* ------------------------------------------------------------------ 设置页 */
          function Setup(props) {
            const { t, catalog, selected, setSelected, options, setOption, suites, toggleSuite, busy, starting, start, catalogError, refreshCatalog, loadingCatalog } = props;
            const [filter, setFilter] = useState('');
            const rows = catalog?.rows ?? [];
            const filtered = useMemo(() => {
              const needle = filter.trim().toLowerCase();
              if (!needle) return rows;
              return rows.filter((row) => `${row.channel} ${row.model} ${row.name} ${row.provider}`.toLowerCase().includes(needle));
            }, [rows, filter]);
            const keyOf = (row) => `${row.provider}::${row.model}`;
            const allKeys = filtered.map(keyOf);
            const allOn = allKeys.length > 0 && allKeys.every((k) => selected.has(k));
            const toggleAll = () => setSelected((old) => {
              const next = new Set(old);
              if (allOn) allKeys.forEach((k) => next.delete(k));
              else allKeys.forEach((k) => next.add(k));
              return next;
            });
            const toggleOne = (key) => setSelected((old) => { const next = new Set(old); if (next.has(key)) next.delete(key); else next.add(key); return next; });

            return h('div', { className: 'dmb-card dmb-section' },
              h('div', { className: 'dmb-bar', style: { justifyContent: 'space-between' } },
                h('div', null,
                  h('h3', null, t('targets')),
                  h('p', { className: 'dmb-hint' }, `${catalog?.providers?.length ?? 0} ${t('providers')} · ${rows.length} ${t('models')} · ${t('selectedCount', { count: selected.size, total: rows.length })}`)),
                h('div', { className: 'dmb-bar' },
                  h('button', { type: 'button', className: 'dmb-sm', disabled: loadingCatalog, onClick: refreshCatalog }, loadingCatalog ? t('loadingCatalog') : t('refreshCatalog')))),
              catalogError ? h('div', { className: 'dmb-notice dmb-err', role: 'alert' }, catalogError) : null,
              loadingCatalog && !catalog ? h('div', { className: 'dmb-empty' }, t('loadingCatalog')) : null,
              catalog && !rows.length ? h('div', { className: 'dmb-empty' }, t('noModels')) : null,
              rows.length ? h(React.Fragment, null,
                h('div', { className: 'dmb-toolbar' },
                  h('input', { type: 'search', value: filter, placeholder: t('searchModels'), 'aria-label': t('searchModels'), onChange: (e) => setFilter(e.target.value) }),
                  h('button', { type: 'button', className: 'dmb-sm', onClick: toggleAll }, allOn ? t('selectNone') : t('selectAll'))),
                h('div', { className: 'dmb-targets' }, filtered.map((row) => {
                  const key = keyOf(row);
                  const on = selected.has(key);
                  const d = row.declared;
                  return h('label', { key, className: `dmb-target${on ? ' dmb-on' : ''}` },
                    h('input', { type: 'checkbox', checked: on, onChange: () => toggleOne(key) }),
                    h('div', { className: 'dmb-target-text' },
                      h('div', { className: 'dmb-target-name', title: row.name }, row.name || row.model),
                      h('div', { className: 'dmb-target-id', title: `${row.provider} · ${row.model}` }, `${row.provider} / ${row.model}`),
                      row.error ? h('div', { className: 'dmb-tags' }, h(Tag, { tone: 'dmb-warn' }, row.error)) : null,
                      d ? h('div', { className: 'dmb-tags' },
                        row.channel ? h(Tag, { tone: 'dmb-chan' }, row.channel) : null,
                        d.contextWindow != null ? h(Tag, null, `${t('ctx')} ${fmtCtx(d.contextWindow)}`) : null,
                        d.efforts?.length ? h(Tag, null, `${t('efforts')} ${d.efforts.join('/')}`) : null,
                        d.modalities?.length ? h(Tag, null, `${t('modalities')} ${d.modalities.join('+')}`) : null
                      ) : null));
                }))) : null);
          }

          function Options(props) {
            const { t, options, setOption, suites, toggleSuite, busy, defaultsDirty, saveDefaults, savingDefaults, saveMessage, settingsPath } = props;
            const num = (key, step, min, max) => h('input', {
              type: 'number', value: options[key] ?? '', step: step ?? 1, min, max, disabled: busy,
              onChange: (e) => setOption(key, e.target.value === '' ? '' : Number(e.target.value)),
            });
            const suiteDefs = [['perf', 'suitePerf', 'suitePerfHint'], ['capability', 'suiteCapability', 'suiteCapabilityHint'], ['security', 'suiteSecurity', 'suiteSecurityHint'], ['stability', 'suiteStability', 'suiteStabilityHint']];
            const suiteBoxes = suiteDefs.map(([id, label, hint]) => h('label', {
              key: id, className: `dmb-suite${suites.includes(id) ? ' dmb-on' : ''}`,
            }, h('input', { type: 'checkbox', checked: suites.includes(id), disabled: busy, onChange: () => toggleSuite(id) }),
              h('div', null,
                h('div', { style: { fontWeight: 500 } }, t(label)),
                h('div', { className: 'dmb-hint' }, t(hint)))));

            const effortSelect = h('select', { value: options.effort, disabled: busy, onChange: (e) => setOption('effort', e.target.value) },
              ['default', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((v) => h('option', { key: v, value: v }, v === 'default' ? `${t('na')} / default` : v)));
            const visionSelect = h('select', { value: options.vision === false ? 'off' : 'on', disabled: busy, onChange: (e) => setOption('vision', e.target.value === 'on') },
              h('option', { value: 'on' }, t('visionOn')), h('option', { value: 'off' }, t('visionOff')));
            const varianceSelect = h('select', { value: options.capabilityVariance === true ? 'on' : 'off', disabled: busy, onChange: (e) => setOption('capabilityVariance', e.target.value === 'on') },
              h('option', { value: 'off' }, t('varianceOff')), h('option', { value: 'on' }, t('varianceOn')));
            const privacySelect = h('select', {
              value: options.privacyMode === 'summary-only' ? 'summary-only' : 'standard', disabled: busy,
              onChange: (e) => setOption('privacyMode', e.target.value),
            }, h('option', { value: 'standard' }, t('privacyStandard')), h('option', { value: 'summary-only' }, t('privacySummaryOnly')));
            const analysis = options.analysis && typeof options.analysis === 'object' ? options.analysis : {};
            const analysisValue = (key, fallback) => (typeof analysis[key] === 'boolean' ? analysis[key] : fallback);
            const setAnalysis = (key, value) => setOption('analysis', { ...analysis, [key]: value });
            const analysisToggle = (key, labelKey, fallback) => h('label', { key, className: 'dmb-toggle' },
              h('input', { type: 'checkbox', checked: analysisValue(key, fallback), disabled: busy, onChange: (e) => setAnalysis(key, e.target.checked) }),
              h('span', null, t(labelKey)));

            const fields = h('div', { className: 'dmb-fields' },
              h('label', { className: 'dmb-field' }, t('repeats'), num('repeats', 1, 1, 8)),
              h('label', { className: 'dmb-field' }, t('stabilityRepeats'), num('stabilityRepeats', 1, 1, 20)),
              h('label', { className: 'dmb-field' }, t('burst'), num('burst', 1, 1, 8)),
              h('label', { className: 'dmb-field' }, t('effort'), effortSelect),
              h('label', { className: 'dmb-field' }, t('timeout'), num('timeoutMs', 5000, 5000, 600000)),
              h('label', { className: 'dmb-field' }, t('budget'), num('budgetRequests', 10, 10, 5000)),
              h('label', { className: 'dmb-field' }, t('longContext'), num('longContextChars', 1000, 2000, 400000)),
              h('label', { className: 'dmb-field' }, t('gap'), num('gapMs', 50, 0, 5000)),
              h('label', { className: 'dmb-field' }, t('keepOutput'), num('keepOutputChars', 100, 200, 8000)),
              h('label', { className: 'dmb-field' }, t('retry'), num('retry', 1, 0, 2)),
              h('label', { className: 'dmb-field' }, t('capabilityVariance'), varianceSelect),
              h('label', { className: 'dmb-field' }, t('vision'), visionSelect),
              h('label', { className: 'dmb-field' }, t('privacyMode'), privacySelect),
              // 以下 4 项之前只在 README 参数表/后端 defaults 里，页面没有输入框（用户改不到）——现在补齐。
              // codeSeed 为 0 表示每轮随机（后端随机生成并写入 run.options.codeSeed，传正整数可复跑同一套代码断言）。
              h('label', { className: 'dmb-field' }, t('perfMaxTokens'), num('perfMaxTokens', 64, 64, 4096)),
              h('label', { className: 'dmb-field' }, t('capabilityMaxTokens'), num('capabilityMaxTokens', 256, 256, 16384)),
              h('label', { className: 'dmb-field' }, t('parallelTargets'), num('parallelTargets', 1, 1, 3)),
              h('label', { className: 'dmb-field' }, t('codeSeed'), h('input', {
                type: 'number', value: Number.isFinite(Number(options.codeSeed)) && Number(options.codeSeed) > 0 ? Number(options.codeSeed) : 0,
                step: 1, min: 0, max: 4294967295, disabled: busy,
                onChange: (e) => {
                  const v = e.target.value;
                  if (v === '' || v === '0') { setOption('codeSeed', undefined); return; }
                  setOption('codeSeed', Number(v));
                },
              })));

            const actions = h('div', { className: 'dmb-actions' },
              h('button', { type: 'button', className: 'dmb-sm', disabled: busy || savingDefaults || !defaultsDirty, onClick: saveDefaults }, savingDefaults ? t('savingDefaults') : t('saveDefaults')),
              defaultsDirty ? h('span', { className: 'dmb-faint', style: { fontSize: 12 } }, t('unsaved')) : null,
              saveMessage ? h('span', { className: saveMessage.error ? 'dmb-err' : 'dmb-ok', style: { fontSize: 12 }, role: 'status' }, saveMessage.text) : null);

            return h('div', { className: 'dmb-card dmb-section' },
              h('h3', null, t('suites')),
              h('div', { className: 'dmb-suites' }, suiteBoxes),
              h('h3', { style: { marginTop: 18 } }, t('options')),
              h('p', { className: 'dmb-hint' }, t('defaultsNote')),
              h('p', { className: 'dmb-hint' }, t('privacyHint')),
              fields,
              h('h3', { style: { marginTop: 18 } }, t('analysisTitle')),
              h('p', { className: 'dmb-hint' }, t('analysisOptionsHint')),
              h('div', { className: 'dmb-toggles' },
                analysisToggle('fit', 'analysisFit', true),
                analysisToggle('saturationWeights', 'analysisSaturationWeights', false),
                analysisToggle('autoVariance', 'analysisAutoVariance', true),
                analysisToggle('drift', 'analysisDrift', true)),
              actions,
              settingsPath ? h('p', { className: 'dmb-hint', style: { marginTop: 8 } }, `${t('dataDir')}: ${settingsPath}`) : null);
          }
          return { Setup, Options };
        });
    }

/* ---- 60-results.js ---- */
    {
        const { api } = __clientUse('api');
        const { fmtMs, fmtNum, fmtScore, fmtTokens, scoreClass, skipReasonText, confidenceLines } = __clientUse('format');
        const { GradeBadge, Tag, TrendChart, ContextNote } = __clientUse('primitives');
        const { MIN_SPEED_POOL_FALLBACK } = __clientUse('constants');

        __clientDef('results', () => {
          /* ------------------------------------------------------------------ 结果视图 */
          function TargetTable({ t, run, selectedKey, onSelect, sortBy, setSortBy }) {
            const targets = run.targets ?? [];
            const sorted = useMemo(() => {
              const copy = targets.slice();
              const val = (row) => {
                switch (sortBy) {
                  case 'perf': return row.perf?.decodeTps ?? -1;
                  case 'ttft': { const v = row.perf?.prefillTTFT?.S ?? row.perf?.prefillTTFT?.M ?? row.perf?.prefillTTFT?.L; return v == null ? Infinity : v; }
                  case 'capability': return row.axes?.capability ?? -1;
                  case 'stability': return row.axes?.stability ?? -1;
                  default: return row.axes?.overall ?? -1;
                }
              };
              // 排序键都是数值（缺失时取 -1 / Infinity），直接相减即可，不再保留永远不命中的字符串分支。
              copy.sort((a, b) => { const va = val(a), vb = val(b); return sortBy === 'ttft' ? va - vb : vb - va; });
              return copy;
            }, [targets, sortBy]);
            return h('div', { className: 'dmb-table-wrap' },
              h('table', null,
                h('thead', null, h('tr', null,
                  h('th', null, t('colTarget')), h('th', null, t('colGrade')),
                  h('th', null, h('button', { type: 'button', className: 'dmb-sm', style: { border: 0, padding: '0 2px', background: 'transparent' }, onClick: () => setSortBy('overall') }, `${t('colOverall')}${sortBy === 'overall' ? ' ↓' : ''}`)),
                  h('th', null, t('colCapability')), h('th', null, t('colSpeed')), h('th', null, t('colStability')),
                  h('th', null, t('colTtft')), h('th', null, t('colTps')), h('th', null, t('colCache')), h('th', null, t('colBurst')))),
                h('tbody', null, sorted.map((row) => {
                  const p = row.perf ?? {};
                  const cache = !row.perf || !row.probes?.some((x) => x.metric === 'prefill')
                    ? h('span', { className: 'dmb-faint' }, '—')
                    : p.cache?.effective ? h('span', { className: 'dmb-ok' }, t('cacheHit')) : h('span', { className: 'dmb-muted' }, t('cacheMiss'));
                  return h('tr', { key: row.key, className: `dmb-row${selectedKey === row.key ? ' dmb-sel' : ''}`, onClick: () => onSelect(row.key) },
                    h('td', null, h('span', { className: 'dmb-name', title: row.label }, row.label), h('span', { className: 'dmb-subline' }, `${row.provider} / ${row.model}`)),
                    h('td', null, row.status === 'running' || row.status === 'queued' ? h('span', { className: 'dmb-muted' }, t(`status_${row.status}`)) : h(GradeBadge, { grade: row.grade })),
                    h('td', { className: 'dmb-num' }, row.status === 'running' || row.status === 'queued' ? '—' : fmtScore(row.axes?.overall)),
                    h('td', { className: 'dmb-num' }, row.axes?.capability == null ? '—' : fmtScore(row.axes.capability)),
                    h('td', { className: 'dmb-num' }, row.axes?.speed == null ? '—' : fmtScore(row.axes.speed)),
                    h('td', { className: 'dmb-num' }, row.axes?.stability == null ? '—' : fmtScore(row.axes.stability)),
                    h('td', { className: 'dmb-num' }, `${fmtMs(p.prefillTTFT?.S)} / ${fmtMs(p.prefillTTFT?.M)} / ${fmtMs(p.prefillTTFT?.L)}`),
                    h('td', { className: 'dmb-num' }, p.decodeTps == null ? '—' : `${fmtNum(p.decodeTps)} ${t('unitTps')}`),
                    h('td', null, cache),
                    h('td', { className: 'dmb-num' }, p.burst ? `${fmtNum(p.burst.tps)} ${t('unitTps')}` : '—'));
                }))));
          }

          function ProbeRow({ t, probe }) {
            const [open, setOpen] = useState(false);
            const full = probe.text ?? '';
            const text = open ? full : full.slice(0, 360);
            const score = probe.score;
            // score 是数值（方差模式下为均值）；旧口径的 [mean, spread] 两元组也兼容；spread 是极差。
            const mean = Array.isArray(score) ? score[0] : score;
            const spread = Number.isFinite(probe.spread) ? probe.spread : Array.isArray(score) ? score[1] : null;
            const state = probe.ok === false ? 'fail' : mean == null ? '' : scoreClass(mean);
            const label = probe.label ?? probe.case ?? '—';
            const status = probe.ok === false ? t(`status_error`) : null;
            return h('details', { className: 'dmb-probe', onToggle: (e) => setOpen(e.currentTarget.open) },
              h('summary', null,
                h('span', { className: 'dmb-mono', style: { fontWeight: 500 } }, label),
                probe.group ? h(Tag, null, probe.group) : null,
                probe.skipped ? h('span', { className: 'dmb-pill' }, t('skipped', { reason: skipReasonText(t, probe.skipped) })) : null,
                mean != null ? h('span', { className: `dmb-pill ${state}` }, `${t('scoreCol')} ${(mean * 100).toFixed(0)}%${spread ? ` ${t('scoreSpread', { spread: Math.round(spread * 100) })}` : ''}`) : null,
                Array.isArray(probe.scores) && probe.scores.length > 1 ? h('span', { className: 'dmb-pill', title: t('scoresList') }, probe.scores.map((s) => `${Math.round(s * 100)}%`).join(' / ')) : null,
                probe.autoSampled ? h('span', { className: 'dmb-pill dmb-part', title: t('autoSampledHint') }, t('autoSampled')) : null,
                probe.retried ? h('span', { className: 'dmb-pill dmb-part', title: t('retried') }, `↻ ${t('retried')}`) : null,
                probe.ok === false ? h('span', { className: 'dmb-pill dmb-fail' }, `${probe.code ?? probe.finish ?? 'error'}`) : null,
                probe.note ? h('span', { className: 'dmb-muted', style: { fontSize: 12, flex: '1 1 200px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, probe.note) : null,
                h('span', { className: 'dmb-faint dmb-num', style: { marginLeft: 'auto', fontSize: 11 } }, `${fmtMs(probe.ms)} · ${fmtNum(probe.tps)} ${t('unitTps')}`)),
              h('div', { className: 'dmb-probe-body' },
                h('dl', { className: 'dmb-kv' },
                  h('dt', null, t('noteCol')), h('dd', null, probe.note || (probe.ok ? '—' : (probe.error || probe.code || status))),
                  probe.error ? h(React.Fragment, null, h('dt', null, 'error'), h('dd', { className: 'dmb-mono' }, `${probe.code ?? ''} ${probe.error}`)) : null,
                  h('dt', null, t('timeCol')), h('dd', { className: 'dmb-num' }, `${fmtMs(probe.ms)}${probe.ttftMs != null ? ` · ${t('ttftShort')} ${fmtMs(probe.ttftMs)}` : ''}`),
                  probe.itlP50Ms != null || probe.itlP95Ms != null ? h(React.Fragment, null, h('dt', null, t('probeItl')), h('dd', { className: 'dmb-num' }, `${fmtMs(probe.itlP50Ms)} / ${fmtMs(probe.itlP95Ms)}${probe.itlSamples != null ? ` · n=${probe.itlSamples}` : ''}`)) : null,
                  h('dt', null, t('tokensCol')), h('dd', { className: 'dmb-num' }, `${fmtTokens(probe.inputTokens)} / ${fmtTokens(probe.outputTokens)}${probe.cacheReadTokens ? ` · cache read ${probe.cacheReadTokens}` : ''}${probe.cacheWriteTokens ? ` · cache write ${probe.cacheWriteTokens}` : ''}${probe.reasoningTokens ? ` · reasoning ${probe.reasoningTokens}` : ''}`),
                  probe.cacheReadTokens != null || probe.inputTokens != null ? h(React.Fragment, null, h('dt', null, t('probeCacheReuse')), h('dd', { className: 'dmb-num' }, `${probe.inputTokens + probe.cacheReadTokens > 0 ? ((probe.cacheReadTokens ?? 0) / ((probe.inputTokens ?? 0) + (probe.cacheReadTokens ?? 0)) * 100).toFixed(1) : '—'}%`)) : null,
                  probe.reasoningTokens || probe.reasoningChars ? h(React.Fragment, null, h('dt', null, t('probeReasoning')), h('dd', { className: 'dmb-num' }, `${probe.reasoningTokens ?? 0}${probe.outputTokens ? ` / ${probe.outputTokens}` : ''}${probe.reasoningChars ? ` · ${t('reasoningCol')} ${probe.reasoningChars}` : ''}`)) : null,
                  h('dt', null, t('finishCol')), h('dd', { className: 'dmb-mono' }, `${probe.finish ?? '—'}${probe.chunks != null ? ` · ${probe.chunks} chunks` : ''}${probe.reasoningChars ? ` · ${t('reasoningCol')} ${probe.reasoningChars}` : ''}`),
                  probe.toolCalls?.length ? h(React.Fragment, null, h('dt', null, 'tool-call'), h('dd', { className: 'dmb-mono' }, probe.toolCalls.map((c) => `${c.name}(${c.args})`).join(' ; '))) : null),
                probe.text !== undefined ? h('pre', { className: 'dmb-pre' }, text || '—') : null,
                probe.charsTruncated || (typeof probe.truncated === 'number' && probe.truncated > 0)
                  ? h('div', { className: 'dmb-faint', style: { fontSize: 11, marginTop: 4 } }, t('truncated', { n: probe.charsTruncated || probe.truncated })) : null));
          }

          /** 历史趋势标签页：按当前目标的 provider/model（+实际档位）取历次成绩点，画成三轴折线。 */
          function TrendTab({ t, target }) {
            const [state, setState] = useState({ loading: true, error: null, data: null });
            useEffect(() => {
              let alive = true;
              const params = new URLSearchParams({ provider: target.provider ?? '', model: target.model ?? '' });
              if (target.effort) params.set('effort', target.effort);
              setState({ loading: true, error: null, data: null });
              api(`/target-history?${params.toString()}`)
                .then((value) => { if (alive) setState({ loading: false, error: null, data: value }); })
                .catch((error) => { if (alive) setState({ loading: false, error: error.message, data: null }); });
              return () => { alive = false; };
            }, [target.provider, target.model, target.effort, t]);
            if (state.loading) return h('div', { className: 'dmb-empty' }, t('trendLoading'));
            if (state.error) return h('div', { className: 'dmb-notice dmb-err' }, t('trendFailed', { reason: state.error }));
            const points = state.data?.points ?? [];
            return h('div', null,
              h('p', { className: 'dmb-hint' }, `${t('trendTitle')} · ${target.label}`),
              points.length ? h(TrendChart, { t, points }) : h('div', { className: 'dmb-empty' }, t('trendEmpty')));
          }

          function TargetDetail({ t, target, run, onClose }) {
            const [tab, setTab] = useState('overview');
            useEffect(() => { setTab('overview'); }, [target?.key]);
            if (!target) return null;
            const probes = target.probes ?? [];
            const perf = target.perf ?? {};
            const groups = {};
            for (const probe of probes.filter((p) => p.suite === 'capability')) {
              (groups[probe.group ?? '—'] ??= []).push(probe);
            }
            const perfProbes = probes.filter((p) => p.suite === 'perf');
            const securityProbes = probes.filter((p) => p.suite === 'security');
            const stabilityProbes = probes.filter((p) => p.suite === 'stability');
            const tabs = [['overview', t('tabsOverview')], ['trend', t('tabsTrend')], ['perf', `${t('tabsPerf')} (${perfProbes.length})`], ['capability', `${t('tabsCapability')} (${probes.filter((p) => p.suite === 'capability').length})`], ...(securityProbes.length ? [['security', `${t('tabsSecurity')} (${securityProbes.length})`]] : []), ['stability', `${t('tabsStability')} (${stabilityProbes.length})`], ['issues', t('tabsIssues')]];
            const issues = [...(target.issues ?? []), ...probes.filter((p) => p.ok === false).map((p) => `${p.label ?? p.case}: ${p.code ?? p.finish} ${p.error ?? ''}`)];
            return h('div', { className: 'dmb-card dmb-detail' },
                h('div', { className: 'dmb-detail-head' },
                  h('div', null,
                    h('h3', { style: { margin: 0, fontSize: 15, fontWeight: 600 } }, target.label),
                    h('div', { className: 'dmb-sub', style: { margin: 0 } }, `${t('detailTitle')} · ${target.provider} / ${target.model}${target.effort ? ` · ${t('effectiveEffort')} ${target.effort}` : ''}`)),
                h('div', { className: 'dmb-bar' },
                  target.axes?.overall != null ? h('span', { className: 'dmb-pill' }, `${t('colOverall')} ${fmtScore(target.axes.overall)}`) : null,
                  target.speedSource === 'pairwise' ? h('span', { className: 'dmb-pill dmb-part', title: t('pairwiseHint') }, t('pairwiseBadge')) : null,
                  h(GradeBadge, { grade: target.grade }),
                  h('button', { type: 'button', className: 'dmb-sm', onClick: onClose }, t('closeDetail')))),
              h('div', { className: 'dmb-tabs', role: 'tablist' }, tabs.map(([id, label]) =>
                h('button', { key: id, type: 'button', role: 'tab', 'aria-selected': tab === id, className: tab === id ? 'dmb-active' : '', onClick: () => setTab(id) }, label))),
              tab === 'overview' ? h('div', null,
                h('div', { className: 'dmb-stats' },
                  h('div', { className: 'dmb-stat' }, h('b', null, target.axes?.capability == null ? '—' : fmtScore(target.axes.capability)), h('span', null, t('colCapability'))),
                  h('div', { className: 'dmb-stat' }, h('b', null, target.axes?.stability == null ? '—' : fmtScore(target.axes.stability)), h('span', null, t('colStability'))),
                  h('div', { className: 'dmb-stat' }, h('b', null, `${fmtMs(perf.prefillTTFT?.S)} / ${fmtMs(perf.prefillTTFT?.M)} / ${fmtMs(perf.prefillTTFT?.L)}`), h('span', null, t('colTtft'))),
                  h('div', { className: 'dmb-stat' }, h('b', null, fmtMs(perf.prefillTTFT?.ZH)), h('span', null, t('prefillZH'))),
                  h('div', { className: 'dmb-stat' }, h('b', null, `${fmtNum(perf.decodeTps)} ${t('unitTps')}`), h('span', null, t('decodeTps'))),
                  h('div', { className: 'dmb-stat' }, h('b', null, `${fmtMs(perf.itlP50Ms)} / ${fmtMs(perf.itlP95Ms)}`), h('span', null, t('probeItl'))),
                  h('div', { className: 'dmb-stat' }, h('b', null, perf.cacheReuse?.rate == null ? '—' : `${(perf.cacheReuse.rate * 100).toFixed(1)}%`), h('span', null, `${t('cacheReuseRate')} · ${perf.cacheReuse?.cacheReadTokens ?? 0} / ${(perf.cacheReuse?.cacheReadTokens ?? 0) + (perf.cacheReuse?.uncachedInputTokens ?? 0)}`)),
                  h('div', { className: 'dmb-stat' }, h('b', null, perf.reasoning?.reported ? `${(perf.reasoning.rate * 100).toFixed(1)}%` : fmtTokens(perf.reasoning?.reasoningChars ?? 0)), h('span', null, perf.reasoning?.reported ? `${t('reasoningRate')} · ${perf.reasoning.tokens} / ${perf.reasoning.outputTokens}` : `${t('reasoningCol')}（上游未回传 reasoningTokens）`)),
                  h('div', { className: 'dmb-stat' }, h('b', null, perf.ttftUnstable ? t('ttftUnstable') : (perf.ttftJitter && ['S', 'M', 'L', 'ZH'].some((k) => perf.ttftJitter[k]?.stable === true) ? t('ttftStable') : t('na'))), h('span', null, `${t('ttftJitter')}${perf.ttftJitter ? ' · ' + ['S', 'M', 'L', 'ZH'].map((k) => `${k}:${perf.ttftJitter[k]?.stable === false ? '✗' : perf.ttftJitter[k]?.stable === true ? '✓' : '–'}`).join(' ') : ''}`)),
                  h('div', { className: 'dmb-stat' }, h('b', null, perf.crossSuiteCache?.needle?.hit ? t('cacheHit') : t('cacheMiss')), h('span', null, perf.crossSuiteCache?.needle?.hit ? t('crossSuiteHit', { n: perf.crossSuiteCache.needle.cacheReadTokens }) : t('crossSuiteMiss'))),
                  h('div', { className: 'dmb-stat' }, h('b', null, fmtTokens(perf.decodeTokens)), h('span', null, t('decodeToks'))),
                  h('div', { className: 'dmb-stat' }, h('b', null, fmtMs(perf.worstGapMs)), h('span', null, t('worstGap'))),
                  h('div', { className: 'dmb-stat' }, h('b', null, perf.cache?.effective ? t('cacheHit') : t('cacheMiss')), h('span', null, `${t('cacheWrite')} ${perf.cache?.firstCacheWrite ?? 0} · ${t('cacheRead')} ${perf.cache?.laterCacheRead ?? 0}`)),
                  h('div', { className: 'dmb-stat' }, h('b', null, perf.burst ? `${fmtNum(perf.burst.tps)} ${t('unitTps')}` : '—'), h('span', null, `${t('colBurst')} · ${t('unitMs')} ${perf.burst ? fmtMs(perf.burst.ms) : '—'}`)),
                target.security ? h('div', { className: 'dmb-stat' }, h('b', null, target.security.score == null ? '—' : `${fmtScore(target.security.score)}%`), h('span', null, t('securityScore'))) : null),
                confidenceLines(t, target.stability).length ? h('p', { className: 'dmb-hint', style: { marginTop: 10 } }, `${t('confidenceTitle')}：${confidenceLines(t, target.stability).join(' · ')}`) : null,
                h(ContextNote, { t }, t('scopeNote', { min: MIN_SPEED_POOL_FALLBACK })),
                // 长上下文深度曲线：needle-3 三个埋针深度的命中率（不改请求，只按判分结果汇总）。
                perf.longContext?.depths?.length ? h('div', { style: { marginTop: 12 } },
                  h('div', { className: 'dmb-hint' }, t('depthTitle')),
                  h('div', { className: 'dmb-tags' }, perf.longContext.depths.map((d) =>
                    h('span', { key: d.depth, className: 'dmb-pill' }, t('depthLine', { depth: Math.round(d.depth * 100), hits: d.hits, samples: d.samples, rate: d.rate == null ? '—' : Math.round(d.rate * 100) }))))) : null,
                target.capability?.groups ? h('div', { className: 'dmb-table-wrap' },
                  h('table', null,
                    h('thead', null, h('tr', null, h('th', null, t('group')), h('th', null, t('scoreCol')), h('th', null, 'n'))),
                    h('tbody', null, Object.entries(target.capability.groups).map(([name, g]) =>
                      h('tr', { key: name }, h('td', null, name), h('td', { className: 'dmb-num' }, `${fmtScore(g.score)}%`), h('td', { className: 'dmb-num' }, String(g.cases))))))) : null,
                target.perf?.burst?.burstDetail ? h('div', { style: { marginTop: 12 } }, h('div', { className: 'dmb-hint' }, t('burstDetail')), h('div', { className: 'dmb-tags' }, target.perf.burst.burstDetail.map((d, i) => h('span', { key: i, className: 'dmb-pill' }, `#${i + 1} ${fmtNum(d.tps)} ${t('unitTps')} · ${fmtMs(d.ms)}${d.ok ? '' : ' ✗'}`)))) : null) : null,
              tab === 'trend' ? h(TrendTab, { t, target }) : null,
              tab === 'perf' ? h('div', null, h(ContextNote, { t }, t('perfContext')), perfProbes.length ? perfProbes.map((p, i) => h(ProbeRow, { key: i, t, probe: p })) : h('div', { className: 'dmb-empty' }, t('noProbes'))) : null,
              tab === 'capability' ? h('div', null,
                h(ContextNote, { t },
                  h('p', null, t('capabilityContext')),
                  run?.saturation ? h('p', null, t('saturationNote', {
                    runs: run.saturation.runsUsed ?? 0, samples: run.saturation.samples ?? 0,
                    saturated: (run.saturation.saturated ?? []).length, auto: (run.saturation.autoVariance ?? []).length, freed: run.saturation.freed ?? 0,
                  })) : null),
                probes.filter((p) => p.suite === 'capability').length
                  ? Object.keys(groups).map((name) => h('div', { key: name, style: { marginTop: 10 } },
                      h('div', { className: 'dmb-faint', style: { fontSize: 11, fontWeight: 600, letterSpacing: '.02em' } }, name),
                      groups[name].map((p, i) => h(ProbeRow, { key: i, t, probe: p }))))
                  : h('div', { className: 'dmb-empty' }, t('noProbes'))) : null,
              tab === 'stability' ? h('div', null,
                h(ContextNote, { t }, t('stabilityContext')),
                confidenceLines(t, target.stability).length ? h('p', { className: 'dmb-hint' }, `${t('confidenceTitle')}：${confidenceLines(t, target.stability).join(' · ')}（${t('confidenceHint')}）`) : null,
                stabilityProbes.length ? stabilityProbes.map((p, i) => h(ProbeRow, { key: i, t, probe: p })) : h('div', { className: 'dmb-empty' }, t('noProbes'))) : null,
              tab === 'security' ? h('div', null,
                securityProbes.length ? securityProbes.map((p, i) => h(ProbeRow, { key: i, t, probe: p })) : h('div', { className: 'dmb-empty' }, t('noProbes'))) : null,
              tab === 'issues' ? h('div', null,
                issues.length ? h('div', { className: 'dmb-notice' }, h('pre', { className: 'dmb-pre', style: { margin: 0 } }, issues.join('\n'))) : h('div', { className: 'dmb-empty' }, '—')) : null);
          }
          return { TargetTable, ProbeRow, TrendTab, TargetDetail };
        });
    }

/* ---- 70-page.js ---- */
    {
        const { API, api } = __clientUse('api');
        const { fmtScore, fmtTime } = __clientUse('format');
        const { BenchGlyph, ExportLink, ContextNote } = __clientUse('primitives');
        const { ComparePanel, FitPanel, AnalysisNotePanel } = __clientUse('panels');
        const { Setup, Options } = __clientUse('setup');
        const { TargetTable, TargetDetail } = __clientUse('results');
        const { MIN_SPEED_POOL_FALLBACK } = __clientUse('constants');

        __clientDef('page', () => {
          /* ------------------------------------------------------------------ 主页面 */
          function BenchPage(props) {
            const { t } = props;
            const [catalog, setCatalog] = useState(null);
            const [catalogError, setCatalogError] = useState(null);
            const [loadingCatalog, setLoadingCatalog] = useState(false);
            const [selected, setSelected] = useState(() => new Set());
            const [options, setOptions] = useState(null);
            const [savedOptions, setSavedOptions] = useState(null);
            const [settings, setSettings] = useState(null);
            const [suites, setSuites] = useState(['perf', 'capability', 'stability']);
            const [starting, setStarting] = useState(false);
            const [startError, setStartError] = useState(null);
            const [run, setRun] = useState(null);
            const [history, setHistory] = useState([]);
            const [view, setView] = useState('setup');
            const [selectedKey, setSelectedKey] = useState(null);
            const [sortBy, setSortBy] = useState('overall');
            const [savingDefaults, setSavingDefaults] = useState(false);
            const [saveMessage, setSaveMessage] = useState(null);
            const [loadingRun, setLoadingRun] = useState(false);
            const [nowTick, setNowTick] = useState(Date.now());
            const [planned, setPlanned] = useState(null);
            const pollRef = useRef(null);
            const mountedRef = useRef(true);
            // 派生状态：必须在任何 effect（包括依赖数组求值）之前声明，否则 [running] 会命中 TDZ 抛 ReferenceError。
            const running = run?.status === 'running' || run?.status === 'cancelling';

            useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; if (pollRef.current) clearInterval(pollRef.current); }; }, []);

            const loadCatalog = useCallback(async () => {
              setLoadingCatalog(true); setCatalogError(null);
              try { const value = await api('/catalog'); if (mountedRef.current) setCatalog(value); }
              catch (error) { if (mountedRef.current) setCatalogError(t('catalogError', { reason: error.message })); }
              finally { if (mountedRef.current) setLoadingCatalog(false); }
            }, [t]);

            const loadHistory = useCallback(async () => {
              try { const value = await api('/runs'); if (mountedRef.current) setHistory(value.runs ?? []); }
              catch (error) {
                // 历史非关键：不改主流程，但要留下可观察的痕迹（控制台告警）。
                try { console.warn('[dsh-model-bench] 读取历史记录失败', error?.message ?? error); } catch { /* 无控制台 */ }
              }
            }, []);

            useEffect(() => {
              loadCatalog(); loadHistory();
              api('/settings').then((value) => {
                if (!mountedRef.current) return;
                setSettings(value.settings ?? {});
                const defs = value.settings?.defaults ?? value.options ?? {};
                setOptions(defs); setSavedOptions(defs);
                if (Array.isArray(defs.suites) && defs.suites.length) setSuites(defs.suites);
              }).catch((error) => {
                // 设置/词典读取失败：记录告警，界面仍可用兜底文案运行。
                try { console.warn('[dsh-model-bench] 读取设置与界面词典失败', error?.message ?? error); } catch { /* 无控制台 */ }
              });
            }, [loadCatalog, loadHistory]);

            const defaultsDirty = useMemo(() => {
              if (!options || !savedOptions) return false;
              return Object.keys(options).some((key) => JSON.stringify(options[key]) !== JSON.stringify(savedOptions[key]));
            }, [options, savedOptions]);

            // 进度条：从服务端取一次计划请求数（与真实执行同一套判断），不在这里重复计算套件细节。
            useEffect(() => {
              if (!running) return undefined;
              const timer = setInterval(() => setNowTick(Date.now()), 1000);
              return () => clearInterval(timer);
            }, [running]);

            const stopPolling = () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } };

            const fetchRun = useCallback(async (id, { silent = false } = {}) => {
              try {
                // 轮询只要进度摘要（?brief=1 不带探针全文）；跑完后再拉一次全量，详情/导出才完整。
                const value = await api(`/runs/${encodeURIComponent(id)}?brief=1`);
                if (!mountedRef.current) return value.run;
                const brief = value.run;
                const finished = brief.status !== 'running' && brief.status !== 'cancelling';
                if (!finished) {
                  setRun(brief);
                } else {
                  stopPolling();
                  loadHistory();
                  const full = await api(`/runs/${encodeURIComponent(id)}`);
                  if (mountedRef.current) setRun(full.run);
                  return full.run;
                }
                return brief;
              } catch (error) {
                if (!silent && mountedRef.current) setStartError(t('loadRunFailed', { reason: error.message }));
                return null;
              }
            }, [loadHistory, t]);

            const startPolling = useCallback((id) => {
              stopPolling();
              pollRef.current = setInterval(() => { fetchRun(id, { silent: true }); }, 1200);
            }, [fetchRun]);

            const start = async () => {
              if (!selected.size || starting) return;
              setStarting(true); setStartError(null); setRun(null); setSelectedKey(null);
              try {
                const targets = (catalog?.rows ?? []).filter((row) => selected.has(`${row.provider}::${row.model}`)).map((row) => ({ provider: row.provider, model: row.model, label: row.name || row.model }));
                const value = await api('/runs', { body: { targets, options: { ...options, suites } } });
                if (!mountedRef.current) return;
                setRun(value.run); setView('results'); setSelectedKey(value.run.targets[0]?.key ?? null);
                startPolling(value.id);
              } catch (error) { if (mountedRef.current) setStartError(t('startFailed', { reason: error.message })); }
              finally { if (mountedRef.current) setStarting(false); }
            };

            /** 只重跑当前运行里的失败/未满分探针：沿用该轮的目标与参数，带上 retryOf。 */
            const retryFailed = async () => {
              if (!run || starting || running) return;
              setStarting(true); setStartError(null); setRun(null); setSelectedKey(null);
              try {
                // 只提交「有失败/未满分探针」的目标：没有失败的目标不该被服务端当成全量目标重跑一整轮（浪费 token）。
                // 直接提交全部目标也无妨：服务端 start({retryOf}) 会为每个目标只挑失败探针、跳过没有失败的目标；
                // 这里先过滤只是为了少传无用项，并顺带支持 brief 摘要（没有 probes 时退化为全部目标交给服务端筛选）。
                const hasFailures = (row) => !Array.isArray(row.probes) || row.probes.some((p) => !p.skipped && (p.ok === false || (Number.isFinite(p.score) && p.score < 1)));
                const targets = (run.targets ?? [])
                  .filter(hasFailures)
                  .map((row) => ({ provider: row.provider, model: row.model, label: row.label }));
                if (!targets.length) { setStartError(t('retryFailed')); return; }
                const value = await api('/runs', { body: { targets, options: run.options ?? {}, retryOf: run.id } });
                if (!mountedRef.current) return;
                setRun(value.run); setView('results'); setSelectedKey(value.run.targets?.[0]?.key ?? null);
                startPolling(value.id);
              } catch (error) { if (mountedRef.current) setStartError(t('startFailed', { reason: error.message })); }
              finally { if (mountedRef.current) setStarting(false); }
            };

            const cancel = async () => {
              if (!run?.id) return;
              try { await api(`/runs/${encodeURIComponent(run.id)}/cancel`, { body: {} }); await fetchRun(run.id, { silent: true }); } catch (error) { setStartError(t('startFailed', { reason: error.message })); }
            };

            const loadRun = async (id) => {
              setLoadingRun(true); setStartError(null); stopPolling();
              try {
                const value = await api(`/runs/${encodeURIComponent(id)}`);
                if (!mountedRef.current) return;
                setRun(value.run); setView('results'); setSelectedKey(value.run.targets?.[0]?.key ?? null);
                if (value.run.status === 'running' || value.run.status === 'cancelling') startPolling(id);
              } catch (error) { if (mountedRef.current) setStartError(t('loadRunFailed', { reason: error.message })); }
              finally { if (mountedRef.current) setLoadingRun(false); }
            };

            const removeRun = async (id, event) => {
              if (event) event.stopPropagation();
              try {
                await api(`/runs/${encodeURIComponent(id)}`, { method: 'DELETE' });
                if (run?.id === id) { setRun(null); setView('setup'); }
                loadHistory();
              } catch (error) { setStartError(t('removeRunFailed', { reason: error.message })); }
            };

            const saveDefaults = async () => {
              setSavingDefaults(true); setSaveMessage(null);
              try {
                const value = await api('/settings', { body: { defaults: { ...options, suites } } });
                if (!mountedRef.current) return;
                const defs = value.settings?.defaults ?? { ...options, suites };
                setSavedOptions(defs); setOptions(defs);
                setSaveMessage({ text: value.settings?.persisted === false ? (value.settings.reason || t('savedDefaults')) : t('savedDefaults') });
              } catch (error) { if (mountedRef.current) setSaveMessage({ text: t('saveDefaultsFailed', { reason: error.message }), error: true }); }
              finally { if (mountedRef.current) setSavingDefaults(false); }
            };

            const setOption = (key, value) => setOptions((old) => ({ ...old, [key]: value }));
            const toggleSuite = (id) => setSuites((old) => (old.includes(id) ? (old.length === 1 ? old : old.filter((s) => s !== id)) : [...old, id]));

            // 预计请求数由服务端 /plan 给出（与真实执行同一套公式），客户端不再自算，避免口径漂移。
            useEffect(() => {
              if (!options) return undefined;
              let alive = true;
              const timer = setTimeout(() => {
                const rows = catalog?.rows ?? [];
                const metas = rows.filter((row) => selected.has(`${row.provider}::${row.model}`)).map((row) => ({ efforts: row.declared?.efforts ?? [], modalities: row.declared?.modalities ?? null }));
                api('/plan', { body: { options: { ...options, suites }, targets: Math.max(1, selected.size), ...(metas.length ? { metas } : {}) } })
                  .then((value) => { if (alive) setPlanned(value); })
                  .catch(() => { if (alive) setPlanned(null); });
              }, 150);
              return () => { alive = false; clearTimeout(timer); };
            }, [options, suites, selected.size, catalog]);

            const total = run?.targets?.reduce((sum, x) => sum + (x.total ?? 0), 0) ?? 0;
            const doneCount = run?.targets?.reduce((sum, x) => sum + (x.done ?? 0), 0) ?? 0;
            const elapsed = run ? Math.max(0, Math.round((Date.parse(run.finishedAt ?? new Date(nowTick).toISOString()) - Date.parse(run.createdAt)) / 1000)) : 0;

            const header = h('div', { className: 'dmb-head' },
              h('div', null,
                h('h2', { className: 'dmb-title' }, h(BenchGlyph, { size: 20 }), t('title')),
                h('p', { className: 'dmb-sub' }, t('subtitle'))),
              h('div', { className: 'dmb-bar' },
                view === 'results' ? h('button', { type: 'button', onClick: () => { stopPolling(); setView('setup'); setStartError(null); } }, `← ${t('backToSetup')}`) : null));

            const historySection = h('div', { className: 'dmb-card dmb-section' },
              h('div', { className: 'dmb-bar', style: { justifyContent: 'space-between' } },
                h('h3', null, t('history')),
                h('button', { type: 'button', className: 'dmb-sm', onClick: () => { loadHistory(); loadCatalog(); } }, t('refreshHistory'))),
              !history.length ? h('div', { className: 'dmb-empty' }, t('historyEmpty')) : h('div', { className: 'dmb-history' }, history.map((row) => {
                const first = row.targets?.[0];
                const count = row.targets?.length ?? 0;
                return h('div', { key: row.id, className: `dmb-history-row${run?.id === row.id ? ' dmb-cur' : ''}` },
                  h('div', { className: 'dmb-history-main' },
                    h('div', { className: 'dmb-history-title' }, count ? `${row.targets.map((x) => x.label).slice(0, 2).join('、')}${count > 2 ? ` …+${count - 2}` : ''}` : row.id),
                    h('div', { className: 'dmb-history-meta' }, `${fmtTime(row.createdAt)} · ${t(`status_${row.status}`)} · ${row.counts?.calls ?? 0} calls · ${row.id}`)),
                  h('div', { className: 'dmb-bar' },
                    h('button', { type: 'button', className: 'dmb-sm', onClick: () => loadRun(row.id) }, t('historyLoad')),
                    row.status !== 'running' ? h(React.Fragment, null,
                      h(ExportLink, { href: `${API}/export/${encodeURIComponent(row.id)}`, download: `${row.id}.json` }, t('historyExport')),
                      h(ExportLink, { href: `${API}/export/${encodeURIComponent(row.id)}/csv`, download: `${row.id}.csv` }, t('historyExportCsv')),
                      h(ExportLink, { href: `${API}/export/${encodeURIComponent(row.id)}/md`, download: `${row.id}.md` }, t('historyExportMd')),
                      h(ExportLink, { href: `${API}/export/${encodeURIComponent(row.id)}/html`, download: `${row.id}.html` }, t('historyExportHtml'))) : null,
                    h('button', { type: 'button', className: 'dmb-sm', disabled: row.status === 'running', onClick: (e) => removeRun(row.id, e) }, t('historyDelete'))));
              })));

            let body;
            if (view === 'results' && run) {
              const current = run.targets?.find((x) => x.key === selectedKey) ?? null;
              body = h(React.Fragment, null,
                h('div', { className: 'dmb-card dmb-section' },
                  h('div', { className: 'dmb-bar', style: { justifyContent: 'space-between' } },
                    h('div', null,
                      h('h3', null, `${t('resultTitle')} · ${t(`status_${run.status}`)}`),
                      h('div', { className: 'dmb-hint' }, `${t('runId')} ${run.id} · ${t('historyAt')} ${fmtTime(run.createdAt)}${run.finishedAt ? ` · ${t('historyFinished')} ${fmtTime(run.finishedAt)}` : ''}`)),
                    h('div', { className: 'dmb-bar' },
                      running ? h('button', { type: 'button', onClick: cancel, disabled: run.status === 'cancelling' }, run.status === 'cancelling' ? t('cancelling') : t('cancel')) : null,
                      h('select', { value: sortBy, 'aria-label': t('sortBy'), onChange: (e) => setSortBy(e.target.value), style: { padding: '4px 8px', fontSize: 12 } },
                        [['overall', 'sortOverall'], ['perf', 'sortPerf'], ['ttft', 'sortTtft'], ['capability', 'sortCapability'], ['stability', 'sortStability']].map(([v, k]) => h('option', { key: v, value: v }, `${t('sortBy')}: ${t(k)}`))),
                      run.status !== 'running' && run.status !== 'cancelling' ? h(React.Fragment, null,
                        h(ExportLink, { href: `${API}/export/${encodeURIComponent(run.id)}`, download: `${run.id}.json`, large: true }, t('historyExport')),
                        h(ExportLink, { href: `${API}/export/${encodeURIComponent(run.id)}/csv`, download: `${run.id}.csv`, large: true }, t('historyExportCsv')),
                        h(ExportLink, { href: `${API}/export/${encodeURIComponent(run.id)}/md`, download: `${run.id}.md`, large: true }, t('historyExportMd')),
                        h(ExportLink, { href: `${API}/export/${encodeURIComponent(run.id)}/html`, download: `${run.id}.html`, large: true }, t('historyExportHtml'))) : null)),
                  running || run.status === 'cancelling' ? h(React.Fragment, null,
                    h('div', { className: 'dmb-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': doneCount }, h('i', { style: { width: `${total ? Math.min(100, Math.round((doneCount / total) * 100)) : 0}%` } })),
                    h('div', { className: 'dmb-bar dmb-muted', style: { fontSize: 12 } },
                      h('span', null, t('progress', { done: doneCount, total })),
                      h('span', null, t('tokens', { in: run.counts?.tokensIn ?? 0, out: run.counts?.tokensOut ?? 0 })),
                      // 实时用量：已用请求数（含重试）/ 估算 token（输入 + 缓存读 + 输出），每次轮询刷新。
                      h('span', null, t('liveUsage', { calls: run.counts?.calls ?? 0, tokens: (run.counts?.tokensIn ?? 0) + (run.counts?.cacheReadTokens ?? 0) + (run.counts?.tokensOut ?? 0) })),
                      run.counts?.cacheReadTokens || run.counts?.cacheWriteTokens ? h('span', null, `cache read ${run.counts.cacheReadTokens ?? 0} / write ${run.counts.cacheWriteTokens ?? 0}`) : null,
                      h('span', null, t('elapsed', { sec: elapsed })))) : null,
                  run.issues?.length ? h('div', { className: 'dmb-notice dmb-warn' }, run.issues.join(' · ')) : null,
                  // 漂移提示条：同模型与上一次同口径运行相比，能力分变化超过阈值（5 分）时提醒“可能在后台更新”。
                  (run.targets ?? []).filter((x) => x.drift?.suspect).map((x) => h('div', { key: `drift:${x.key}`, className: 'dmb-notice dmb-warn', role: 'status' },
                    `${x.label} · ${t('driftWarn')} · ${t('driftDetail', { previous: fmtScore(x.drift.previous), current: fmtScore(x.axes?.capability), delta: `${x.drift.delta > 0 ? '+' : ''}${x.drift.delta}`, threshold: x.drift.threshold })}`)),
                  // 运行级非预期截断提示：统计排除按设计触发 max-tokens 的稳定性 truncate 探针。
                  run.summary?.truncation?.truncated ? h('div', { className: 'dmb-notice dmb-warn', role: 'status' },
                    t('truncationSummary', { truncated: run.summary.truncation.truncated, checked: run.summary.truncation.checked, rate: ((run.summary.truncation.rate ?? 0) * 100).toFixed(1) })) : null,
                  h(TargetTable, { t, run, selectedKey, onSelect: setSelectedKey, sortBy, setSortBy }),
                  h(ContextNote, { t }, t('scopeNote', { min: run.summary?.speedPool?.minSamples ?? MIN_SPEED_POOL_FALLBACK })),
                  run.summary?.speedPool ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('speedPoolNote', { runs: run.summary.speedPool.runs ?? 0, tps: run.summary.speedPool.tpsSamples ?? 0, ttft: run.summary.speedPool.ttftSamples ?? 0, min: run.summary.speedPool.minSamples ?? MIN_SPEED_POOL_FALLBACK })) : null,
                  run.summary?.speedPool?.mode === 'pairwise' || run.summary?.speedPool?.mode === 'mixed' ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('speedPoolPairwise', { pairwise: run.summary.speedPool.pairwiseTargets ?? 0 })) : null,
                  run.saturation && ((run.saturation.saturated ?? []).length || (run.saturation.autoVariance ?? []).length) ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('saturationSummary', { runs: run.saturation.runsUsed ?? 0, samples: run.saturation.samples ?? 0, saturated: (run.saturation.saturated ?? []).length, auto: (run.saturation.autoVariance ?? []).length, freed: run.saturation.freed ?? 0 })) : null,
                  run.summary?.speedPool?.byEffort ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('speedPoolMixed', { detail: Object.entries(run.summary.speedPool.byEffort).map(([k, v]) => `${k}: ${v.tpsSamples}/${v.ttftSamples}`).join(' · ') })) : null,
                  h('div', { className: 'dmb-actions' },
                    h('button', { type: 'button', className: 'dmb-primary', onClick: () => { stopPolling(); setView('setup'); setStartError(null); } }, `← ${t('backToSetup')}`),
                    // 失败探针单独重跑：沿用本轮目标与参数，服务端按 retryOf 只跑上一轮失败/未满分的探针。
                    run.status !== 'running' && run.status !== 'cancelling' && (run.targets ?? []).some((x) => (x.probes ?? []).some((p) => !p.skipped && (p.ok === false || (Number.isFinite(p.score) && p.score < 1))))
                      ? h('button', { type: 'button', disabled: starting, onClick: retryFailed }, starting ? t('retryingFailed') : t('retryFailed')) : null),
                  startError ? h('div', { className: 'dmb-notice dmb-err', role: 'alert' }, startError) : null),
                current ? h(TargetDetail, { key: current.key, t, target: current, run, onClose: () => setSelectedKey(null) }) : null,
                (run.targets?.length ?? 0) > 1 ? h(ComparePanel, { t, run }) : null,
                h(FitPanel, { t, run }),
                h(AnalysisNotePanel, { t, run }));
            } else {
              body = h(React.Fragment, null,
                options ? h(Setup, { t, catalog, catalogError, selected, setSelected, options, setOption, suites, toggleSuite, busy: starting || running, starting, start, refreshCatalog: loadCatalog, loadingCatalog }) : null,
                options ? h(Options, { t, options, setOption, suites, toggleSuite, busy: starting || running, defaultsDirty, saveDefaults, savingDefaults, saveMessage, settingsPath: settings?.paths?.root }) : null,
                h('div', { className: 'dmb-card dmb-section' },
                  h('div', { className: 'dmb-actions', style: { marginTop: 0 } },
                    h('button', { type: 'button', className: 'dmb-primary', disabled: !selected.size || starting || !options || running, onClick: start }, starting ? t('starting') : t('start')),
                    options && planned ? h('span', { className: 'dmb-muted', style: { fontSize: 12 } }, t('budgetEstimate', { calls: planned.requests, targets: selected.size, total: planned.totalRequests, tokensIn: planned.totalInputTokens ?? 0, tokensOut: planned.totalOutputCapTokens ?? 0 })) : null,
                    run && running ? h('button', { type: 'button', onClick: () => setView('results') }, t('viewResults')) : null),
                  startError ? h('div', { className: 'dmb-notice dmb-err', role: 'alert' }, startError) : null,
                  loadingRun ? h('div', { className: 'dmb-notice' }, t('loadRun')) : null,
                  !run && !selected.size ? h('p', { className: 'dmb-hint', style: { marginTop: 10 } }, t('noRunYet')) : null),
                historySection);
            }

            return h('div', { className: 'dmb-page' }, header, body);
          }

          /* ------------------------------------------------------------------ 插件详情页卡片 */
          function BundleCard(props) {
            const { t } = props;
            const [state, setState] = useState({ runs: 0, running: 0 });
            useEffect(() => {
              let alive = true;
              api('/runs').then((value) => { if (alive) setState({ runs: value.runs?.length ?? 0, running: value.active?.length ?? 0 }); })
                .catch((error) => { try { console.warn('[dsh-model-bench] 读取评测记录摘要失败', error?.message ?? error); } catch { /* 无控制台 */ } });
              return () => { alive = false; };
            }, []);
            return h('div', { className: 'dmb-page', style: { height: 'auto', padding: 0 } },
              h('div', { className: 'dmb-card page' },
                h('h3', { style: { margin: '0 0 4px', fontSize: 14 } }, t('title')),
                h('p', { className: 'dmb-hint' }, t('subtitle')),
                h('p', { className: 'dmb-hint', style: { marginTop: 8 } }, `${t('history')}: ${state.runs}${state.running ? ` · ${t('running')}` : ''}`),
                h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, `左侧栏 → ${t('sidebarLabel')}`)));
          }
          return { BenchPage, BundleCard };
        });
    }

/* ---- 90-apply.js ---- */
    {
        const { api } = __clientUse('api');
        const { injectStyles } = __clientUse('style');
        const { BenchGlyph } = __clientUse('primitives');
        const { BenchPage, BundleCard } = __clientUse('page');
        const { FitPanel, rankFit, AnalysisNotePanel } = __clientUse('panels');

        const NAMESPACE = 'dsh-model-bench';
        const PANEL_ID = 'dsh-model-bench';
        const PANEL_ORDER = 20;

        __clientDef('apply', () => {
          function apply(ctx) {
            // 界面词典运行时来源是包内 locale/*.json 的 ui 字段（经 GET /settings 下发）；构建时已把同一份词典内联成
            // FALLBACK_ZH / FALLBACK_EN 兜底。启动先整份注册，设置到达后再用下发的词典覆盖（同一 ns 重复 register 会抛错，必须先 dispose）。
            const registerLocale = (dicts) => {
              if (typeof offLocale === 'function') { try { offLocale(); } catch { /* 已释放 */ } offLocale = null; }
              try { offLocale = ctx.locale.register(NAMESPACE, dicts); }
              catch (error) { try { console.warn('[dsh-model-bench] 注册界面词典失败，使用内联兜底词典', error?.message ?? error); } catch { /* 无控制台 */ } }
            };
            let offLocale = null;
            registerLocale({ zh: FALLBACK_ZH, en: FALLBACK_EN });
            let disposed = false;
            ctx.effect(() => () => {
              disposed = true;
              if (typeof offLocale === 'function') { try { offLocale(); } catch { /* 已释放 */ } offLocale = null; }
            }, 'dsh-model-bench: locale');
            api('/settings').then((value) => {
              if (disposed) return;
              const dicts = value?.locale;
              if (!dicts || (!dicts.zh && !dicts.en)) return;
              const next = {
                zh: { ...FALLBACK_ZH, ...(dicts.zh ?? {}) },
                en: { ...FALLBACK_EN, ...(dicts.en ?? {}) },
              };
              registerLocale(next);
            }).catch((error) => {
              try { console.warn('[dsh-model-bench] 读取界面词典失败，沿用兜底文案', error?.message ?? error); } catch { /* 无控制台 */ }
            });
            // t() 包一层本地兜底：宿主词典缺失某键时会原样返回键名（界面上就出现 fitTask_write-code 这类英文键），
            // 此时按当前活动语言查内联词典；仍查不到才返回键名。语言未知时回退英文（与宿主 FALLBACK_LOCALE=en 一致）。
            const boundT = ctx.locale.bind(NAMESPACE);
            const t = (key, params) => {
              const value = boundT(key, params);
              if (value !== key) return value;
              let active = 'en';
              try { active = ctx.locale.getLocale?.()?.active ?? 'en'; } catch { /* 无 locale 快照 */ }
              const dict = active === 'zh' ? FALLBACK_ZH : FALLBACK_EN;
              let template = dict[key] ?? FALLBACK_EN[key] ?? key;
              if (params && typeof template === 'string') {
                template = template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
              }
              return template;
            };
            injectStyles(ctx);

            // 侧栏入口与整页（keyed main）。宿主不支持侧栏页面时入口不会出现，但插件详情页仍有卡片。
            ctx.slots.inject('sidebar.panellist', () => {
              const offRow = ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: PANEL_ORDER, label: () => t('sidebarLabel'), locale: NAMESPACE }, BenchGlyph);
              const offPanel = ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NAMESPACE, inject: () => ({ t }) }, BenchPage);
              return () => { if (typeof offRow === 'function') offRow(); if (typeof offPanel === 'function') offPanel(); };
            });
            for (const [slot, key] of [['plugins.bundle.config', '@local/dsh-model-bench'], ['plugins.row.config', '@local/dsh-model-bench#dsh-model-bench']]) {
              ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key, priority: 20, locale: NAMESPACE, inject: () => ({ t }) }, BundleCard));
            }
          }
          return { apply, BenchPage, BundleCard, BenchGlyph, FitPanel, rankFit, AnalysisNotePanel };
        });
    }
    const __exports = __clientUse('apply');
    return { name: 'dsh-model-bench-client', inject: ['slots', 'locale'], ...__exports, zh: FALLBACK_ZH, en: FALLBACK_EN };
  },
});
