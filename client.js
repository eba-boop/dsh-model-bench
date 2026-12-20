/* 渠道模型评测 —— 浏览器端。只通过宿主同源 /plugins/model-bench/api 读取目录、发起评测与轮询结果。 */
window.__ModuleLoader__.load({
  id: '@local/dsh-model-bench',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef, useMemo, useCallback } = React;

    const NAMESPACE = 'dsh-model-bench';
    const PANEL_ID = 'dsh-model-bench';
    const PANEL_ORDER = 20;
    const API = '/plugins/model-bench/api';
    const STYLE_TAG = 'dsh-model-bench';

    const zh = {
      title: '渠道模型评测', subtitle: '对每一个已接入的 渠道 × 模型 发起真实请求，分轴给出能力、速度与稳定性。',
      sidebarLabel: '评测', refresh: '刷新目录', refreshCatalog: '重新读取已接入的模型', providers: '路由', models: '模型', loadingCatalog: '正在读取模型目录…',
      noModels: '当前没有可用模型：请先在「模型」设置里接入至少一个渠道。', catalogError: '读取目录失败：{reason}',
      targets: '评测目标', selectAll: '全选', selectNone: '清空', selectedCount: '已选 {count} / {total}',
      searchModels: '筛选 渠道 / 模型 / 名称…', channel: '渠道', declared: '声明能力', ctx: '上下文', efforts: '思考档位', modalities: '输入',
      suites: '测试套件', suitePerf: '性能', suitePerfHint: 'S/M/L 三档预填充的 TTFT、生成吞吐、突发并发 4 路', suiteCapability: '能力', suiteCapabilityHint: '结构化输出、指令遵循、数学、推理、代码能力 10 题（写/修/读/组合/测试先行，断言每轮随机）、长上下文召回、工具调用、视觉', suiteStability: '稳定性', suiteStabilityHint: '重复取样 JSON 精确率、截断收尾、停止序列、流中取消、档位校验',
      options: '参数', repeats: '性能重复次数', stabilityRepeats: '稳定性重复次数', burst: '突发并发', effort: '思考档位', timeout: '单次超时（毫秒）', budget: '整轮请求上限', longContext: '长文档字符数', gap: '探针间隔（毫秒）', keepOutput: '每条输出保留字符数', vision: '视觉探针', visionOn: '开启', visionOff: '关闭',
      defaultsNote: '思考档位选「默认」时沿用模型自己的默认设置；其余参数改动立即用于下一次运行。', saveDefaults: '保存为默认参数', savingDefaults: '保存中…', savedDefaults: '已保存', saveDefaultsFailed: '保存失败：{reason}', unsaved: '参数已改（仅本次生效）',
      start: '开始评测', starting: '正在启动…', startFailed: '启动失败：{reason}', budgetEstimate: '预计 {calls} 次请求 × {targets} 个目标 ≈ {total} 次',
      running: '评测中…', cancelling: '正在取消…', cancel: '取消评测', progress: '已完成 {done} / {total} 次调用', tokens: '输入 {in} / 输出 {out} tokens', elapsed: '已用 {sec} 秒', viewResults: '查看实时结果', newRun: '返回新建', backToSetup: '返回新建评测',
      status_running: '运行中', status_done: '已完成', status_cancelled: '已取消', status_cancelling: '取消中', status_partial: '部分完成', status_interrupted: '已中断', status_queued: '排队中', status_error: '出错',
      history: '历史记录', historyEmpty: '还没有评测记录。', historyLoad: '载入', historyDelete: '删除', historyExport: '导出 JSON', historyExportCsv: '导出 CSV', historyAt: '开始于', historyFinished: '结束于', refreshHistory: '刷新',
      resultTitle: '评测结果', runId: '运行', sortBy: '排序', sortOverall: '综合分', sortPerf: '输出吞吐', sortTtft: '首字延迟', sortCapability: '能力分', sortStability: '稳定性',
      colTarget: '渠道 / 模型', colGrade: '等级', colOverall: '综合', colCapability: '能力', colSpeed: '速度', colStability: '稳定性', colTtft: '首字延迟 S / M / L', colTps: '输出吞吐', colCache: '前缀缓存', colBurst: '突发 4 路',
      unitMs: 'ms', unitTps: 'tok/s', cacheHit: '命中', cacheMiss: '未命中', cacheUnknown: '无数据', na: '—', scopeNote: '综合 = 50% 能力 + 25% 速度分 + 25% 稳定性（缺席维度按剩余权重归一）；速度分是相对历史同口径记录（最近 20 次已完成运行）的百分位，同一模型单测与同轮实测得分一致；历史池不足 {min} 个样本时速度分留空、综合分由其余维度归一。', speedPoolNote: '速度对比池：{runs} 次历史运行 / 吞吐 {tps} 个样本 / 首字延迟 {ttft} 个样本（同探针口径、同档位；至少 {min} 个才计分）',
      detailTitle: '目标详情', closeDetail: '关闭', tabsOverview: '总览', tabsPerf: '性能探针', tabsCapability: '能力探针', tabsStability: '稳定性探针', tabsIssues: '异常与说明',
      ttftShort: 'TTFT', decodeTps: '生成吞吐', decodeToks: '生成 tokens', prefillInput: '输入 tokens（S/M/L）', worstGap: '生成中最大分片间隔', cacheWrite: '首次缓存写入', cacheRead: '后续缓存读取', burstDetail: '并发分片',
      cacheReuseRate: '缓存复用率', reasoningRate: '思考占比', ttftJitter: 'TTFT 抖动', ttftStable: '稳定', ttftUnstable: '不稳定（该档数据受波动影响）', crossSuiteHit: 'prefill-L → 长上下文命中 {n} tokens（存活）', crossSuiteMiss: '未观察到跨套件命中', prefillZH: '中文 TTFT',
      probeItl: 'ITL P50 / P95', probeCacheReuse: '缓存复用', probeReasoning: '推理 tokens',
      group: '分组', caseCol: '用例', scoreCol: '得分', noteCol: '判定说明', timeCol: '耗时', tokensCol: 'tokens（入/出）', outputCol: '模型输出（截取）', reasoningCol: '推理字符数', finishCol: '收尾', noProbes: '该套件未运行。', skipped: '跳过：{reason}', truncated: '…（还有 {n} 字符未显示）', showMore: '展开全文', showLess: '收起',
      perfContext: '首字延迟为首个文本/推理/工具分片到达时刻；S/M/L 为英文固定背景材料（约 1K / 6K / 24K 字符，约 0.3K / 1.1K / 4.3K tokens，S⊂M⊂L 严格前缀、同一 seed 可复现），ZH 为 3000 字中文材料（约 3–6K tokens，贴近中文场景）；decode 与 burst 输出约 150-300 tokens。ITL 只统计内容分片之间的间隔（不含首字等待）。', capabilityContext: '能力用例逐条确定性判分（0–1），代码在 node:vm 隔离沙箱内跑真实断言（无字符串/WASM 动态编译，不注入宿主对象）；长上下文暗号文档与 prefill-L 同源同前缀，其缓存命中数就是跨套件缓存存活观察值。输出预算按是否声明思考档分级：声明了才放大到 capabilityMaxTokens。', stabilityContext: '稳定性 = 成功率 60% + JSON 精确率 25% + 优雅收尾 15%（权重缺席时归一；跳过的探针不计入；总分限制在 0–100）。',
      speedPoolShort: '历史池 {runs} 次 · 同口径', effectiveEffort: '实际思考档位', speedPoolMixed: '同一轮目标实际档位不同，各自取池：{detail}',
      noRunYet: '选择目标后点击「开始评测」。', loadRun: '正在读取运行记录…', dataDir: '运行记录目录',
    };

    const en = {
      title: 'Channel model bench', subtitle: 'Real requests against every connected channel × model, scored by capability, speed and stability.',
      sidebarLabel: 'Bench', refresh: 'Refresh', refreshCatalog: 'Re-read connected models', providers: 'routes', models: 'models', loadingCatalog: 'Reading model catalog…',
      noModels: 'No models available. Connect a provider under Models settings first.', catalogError: 'Catalog failed: {reason}',
      targets: 'Targets', selectAll: 'All', selectNone: 'None', selectedCount: '{count} / {total} selected',
      searchModels: 'Filter channel / model / name…', channel: 'Channel', declared: 'Declared', ctx: 'Context', efforts: 'Effort', modalities: 'Input',
      suites: 'Suites', suitePerf: 'Performance', suitePerfHint: 'TTFT at S/M/L prefill, decode throughput, 4-way burst', suiteCapability: 'Capability', suiteCapabilityHint: 'Structured output, instruction following, math, reasoning, 10 code cases (write/fix/trace/compose/TDD with per-run randomized assertions), long-context recall, tool calls, vision', suiteStability: 'Stability', suiteStabilityHint: 'Repeated JSON exactness, truncation handling, stop sequences, mid-stream cancel, effort validation',
      options: 'Options', repeats: 'Perf repeats', stabilityRepeats: 'Stability repeats', burst: 'Burst concurrency', effort: 'Reasoning effort', timeout: 'Per-request timeout (ms)', budget: 'Run request budget', longContext: 'Long document chars', gap: 'Probe gap (ms)', keepOutput: 'Kept output chars', vision: 'Vision probe', visionOn: 'On', visionOff: 'Off',
      defaultsNote: 'Effort "default" follows each model\'s own default; other edits apply to the next run.', saveDefaults: 'Save as defaults', savingDefaults: 'Saving…', savedDefaults: 'Saved', saveDefaultsFailed: 'Save failed: {reason}', unsaved: 'Options changed (this run only)',
      start: 'Start benchmark', starting: 'Starting…', startFailed: 'Start failed: {reason}', budgetEstimate: 'About {calls} requests × {targets} targets ≈ {total} requests',
      running: 'Running…', cancelling: 'Cancelling…', cancel: 'Cancel', progress: '{done} / {total} calls done', tokens: 'input {in} / output {out} tokens', elapsed: '{sec}s elapsed', viewResults: 'View live results', newRun: 'New run', backToSetup: 'New benchmark',
      status_running: 'Running', status_done: 'Done', status_cancelled: 'Cancelled', status_cancelling: 'Cancelling', status_partial: 'Partial', status_interrupted: 'Interrupted', status_queued: 'Queued', status_error: 'Error',
      history: 'History', historyEmpty: 'No runs yet.', historyLoad: 'Load', historyDelete: 'Delete', historyExport: 'Export JSON', historyExportCsv: 'Export CSV', historyAt: 'Started', historyFinished: 'Finished', refreshHistory: 'Refresh',
      resultTitle: 'Results', runId: 'Run', sortBy: 'Sort', sortOverall: 'Overall', sortPerf: 'Throughput', sortTtft: 'First token', sortCapability: 'Capability', sortStability: 'Stability',
      colTarget: 'Channel / model', colGrade: 'Grade', colOverall: 'Overall', colCapability: 'Capability', colSpeed: 'Speed', colStability: 'Stability', colTtft: 'TTFT S / M / L', colTps: 'Throughput', colCache: 'Prefix cache', colBurst: 'Burst x4',
      unitMs: 'ms', unitTps: 'tok/s', cacheHit: 'hit', cacheMiss: 'none', cacheUnknown: 'no data', na: '—', scopeNote: 'Overall = 50% capability + 25% speed + 25% stability (missing axes are renormalized). Speed is a percentile against the historical same-profile pool (last 20 completed runs), so a model scores the same alone or in a mixed run; with fewer than {min} pool samples speed is omitted and overall renormalizes.', speedPoolNote: 'Speed pool: {runs} historical runs / {tps} throughput samples / {ttft} TTFT samples (same probe sizes and effort; needs {min}+ samples)',
      detailTitle: 'Target detail', closeDetail: 'Close', tabsOverview: 'Overview', tabsPerf: 'Perf probes', tabsCapability: 'Capability probes', tabsStability: 'Stability probes', tabsIssues: 'Issues & notes',
      ttftShort: 'TTFT', decodeTps: 'Decode throughput', decodeToks: 'Decode tokens', prefillInput: 'Input tokens (S/M/L)', worstGap: 'Largest stream gap', cacheWrite: 'First cache write', cacheRead: 'Later cache read', burstDetail: 'Concurrent probes',
      cacheReuseRate: 'Cache reuse', reasoningRate: 'Reasoning share', ttftJitter: 'TTFT jitter', ttftStable: 'stable', ttftUnstable: 'unstable (this tier is affected by variance)', crossSuiteHit: 'prefill-L → long-context hit {n} tokens (alive)', crossSuiteMiss: 'no cross-suite hit observed', prefillZH: 'Chinese TTFT',
      probeItl: 'ITL P50 / P95', probeCacheReuse: 'Cache reuse', probeReasoning: 'Reasoning tokens',
      group: 'Group', caseCol: 'Case', scoreCol: 'Score', noteCol: 'Verdict', timeCol: 'Time', tokensCol: 'tokens (in/out)', outputCol: 'Model output (excerpt)', reasoningCol: 'Reasoning chars', finishCol: 'Finish', noProbes: 'This suite did not run.', skipped: 'Skipped: {reason}', truncated: '… ({n} more chars not shown)', showMore: 'Show all', showLess: 'Collapse',
      perfContext: 'TTFT is the time until the first text/reasoning/tool chunk. S/M/L are fixed English backgrounds of about 1K / 6K / 24K chars (~0.3K / 1.1K / 4.3K tokens, strict prefix S⊂M⊂L, reproducible from one seed); ZH is a 3000-character Chinese background (~3–6K tokens, closer to real Chinese usage); decode and burst emit about 150-300 tokens. ITL counts only gaps between content deltas (the first-token wait is excluded).', capabilityContext: 'Each capability case is deterministically scored 0–1; code runs real assertions inside an isolated node:vm context (no string/WASM code generation, no host objects injected). The long-context document shares its prefix with prefill-L, so its cache-read count is a live cross-suite cache-survival observation. Output budgets are tiered by declared reasoning effort: raised to capabilityMaxTokens only when efforts are declared.', stabilityContext: 'Stability = success 60% + JSON exactness 25% + graceful finish 15% (weights renormalized when a probe is skipped; score clamped to 0–100).',
      speedPoolShort: 'history pool {runs} runs, same profile', effectiveEffort: 'Effective reasoning effort', speedPoolMixed: 'Targets used different effective efforts; separate pools: {detail}',
      noRunYet: 'Pick targets, then start a benchmark.', loadRun: 'Loading run…', dataDir: 'Run data directory',
    };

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
      .dmb-card.page{padding:16px 18px}
      @media(max-width:640px){.dmb-page{padding-left:12px;padding-right:12px}.dmb-fields{grid-template-columns:repeat(2,minmax(0,1fr))}.dmb-targets{grid-template-columns:1fr}}
    `;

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
      const suiteDefs = [['perf', 'suitePerf', 'suitePerfHint'], ['capability', 'suiteCapability', 'suiteCapabilityHint'], ['stability', 'suiteStability', 'suiteStabilityHint']];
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
        h('label', { className: 'dmb-field' }, t('vision'), visionSelect));

      const actions = h('div', { className: 'dmb-actions' },
        h('button', { type: 'button', className: 'dmb-sm', disabled: busy || savingDefaults || !defaultsDirty, onClick: saveDefaults }, savingDefaults ? t('savingDefaults') : t('saveDefaults')),
        defaultsDirty ? h('span', { className: 'dmb-faint', style: { fontSize: 12 } }, t('unsaved')) : null,
        saveMessage ? h('span', { className: saveMessage.error ? 'dmb-err' : 'dmb-ok', style: { fontSize: 12 }, role: 'status' }, saveMessage.text) : null);

      return h('div', { className: 'dmb-card dmb-section' },
        h('h3', null, t('suites')),
        h('div', { className: 'dmb-suites' }, suiteBoxes),
        h('h3', { style: { marginTop: 18 } }, t('options')),
        h('p', { className: 'dmb-hint' }, t('defaultsNote')),
        fields, actions,
        settingsPath ? h('p', { className: 'dmb-hint', style: { marginTop: 8 } }, `${t('dataDir')}: ${settingsPath}`) : null);
    }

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
        copy.sort((a, b) => { const va = val(a), vb = val(b); if (typeof va === 'string' || typeof vb === 'string') return 0; return sortBy === 'ttft' ? va - vb : vb - va; });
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
      const state = probe.ok === false ? 'fail' : score == null ? '' : scoreClass(score);
      const label = probe.label ?? probe.case ?? '—';
      const status = probe.ok === false ? t(`status_error`) : null;
      return h('details', { className: 'dmb-probe', onToggle: (e) => setOpen(e.currentTarget.open) },
        h('summary', null,
          h('span', { className: 'dmb-mono', style: { fontWeight: 500 } }, label),
          probe.group ? h(Tag, null, probe.group) : null,
          probe.skipped ? h('span', { className: 'dmb-pill' }, t('skipped', { reason: probe.skipped })) : null,
          score != null ? h('span', { className: `dmb-pill ${state}` }, `${t('scoreCol')} ${(score * 100).toFixed(0)}%`) : null,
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
          probe.truncated ? h('div', { className: 'dmb-faint', style: { fontSize: 11, marginTop: 4 } }, t('truncated', { n: probe.truncated })) : null));
    }

    function TargetDetail({ t, target, onClose }) {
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
      const stabilityProbes = probes.filter((p) => p.suite === 'stability');
      const tabs = [['overview', t('tabsOverview')], ['perf', `${t('tabsPerf')} (${perfProbes.length})`], ['capability', `${t('tabsCapability')} (${probes.filter((p) => p.suite === 'capability').length})`], ['stability', `${t('tabsStability')} (${stabilityProbes.length})`], ['issues', t('tabsIssues')]];
      const issues = [...(target.issues ?? []), ...probes.filter((p) => p.ok === false).map((p) => `${p.label ?? p.case}: ${p.code ?? p.finish} ${p.error ?? ''}`)];
      return h('div', { className: 'dmb-card dmb-detail' },
          h('div', { className: 'dmb-detail-head' },
            h('div', null,
              h('h3', { style: { margin: 0, fontSize: 15, fontWeight: 600 } }, target.label),
              h('div', { className: 'dmb-sub', style: { margin: 0 } }, `${t('detailTitle')} · ${target.provider} / ${target.model}${target.effort ? ` · ${t('effectiveEffort')} ${target.effort}` : ''}`)),
          h('div', { className: 'dmb-bar' },
            target.axes?.overall != null ? h('span', { className: 'dmb-pill' }, `${t('colOverall')} ${fmtScore(target.axes.overall)}`) : null,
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
            h('div', { className: 'dmb-stat' }, h('b', null, perf.burst ? `${fmtNum(perf.burst.tps)} ${t('unitTps')}` : '—'), h('span', null, `${t('colBurst')} · ${t('unitMs')} ${perf.burst ? fmtMs(perf.burst.ms) : '—'}`))),
          h('p', { className: 'dmb-hint', style: { marginTop: 12 } }, t('scopeNote', { min: 8 })),
          target.capability?.groups ? h('div', { className: 'dmb-table-wrap' },
            h('table', null,
              h('thead', null, h('tr', null, h('th', null, t('group')), h('th', null, t('scoreCol')), h('th', null, 'n'))),
              h('tbody', null, Object.entries(target.capability.groups).map(([name, g]) =>
                h('tr', { key: name }, h('td', null, name), h('td', { className: 'dmb-num' }, `${fmtScore(g.score)}%`), h('td', { className: 'dmb-num' }, String(g.cases))))))) : null,
          target.perf?.burst?.burstDetail ? h('div', { style: { marginTop: 12 } }, h('div', { className: 'dmb-hint' }, t('burstDetail')), h('div', { className: 'dmb-tags' }, target.perf.burst.burstDetail.map((d, i) => h('span', { key: i, className: 'dmb-pill' }, `#${i + 1} ${fmtNum(d.tps)} ${t('unitTps')} · ${fmtMs(d.ms)}${d.ok ? '' : ' ✗'}`)))) : null) : null,
        tab === 'perf' ? h('div', null, h('p', { className: 'dmb-hint' }, t('perfContext')), perfProbes.length ? perfProbes.map((p, i) => h(ProbeRow, { key: i, t, probe: p })) : h('div', { className: 'dmb-empty' }, t('noProbes'))) : null,
        tab === 'capability' ? h('div', null,
          h('p', { className: 'dmb-hint' }, t('capabilityContext')),
          probes.filter((p) => p.suite === 'capability').length
            ? Object.keys(groups).map((name) => h('div', { key: name, style: { marginTop: 10 } },
                h('div', { className: 'dmb-faint', style: { fontSize: 11, fontWeight: 600, letterSpacing: '.02em' } }, name),
                groups[name].map((p, i) => h(ProbeRow, { key: i, t, probe: p }))))
            : h('div', { className: 'dmb-empty' }, t('noProbes'))) : null,
        tab === 'stability' ? h('div', null, h('p', { className: 'dmb-hint' }, t('stabilityContext')), stabilityProbes.length ? stabilityProbes.map((p, i) => h(ProbeRow, { key: i, t, probe: p })) : h('div', { className: 'dmb-empty' }, t('noProbes'))) : null,
        tab === 'issues' ? h('div', null,
          issues.length ? h('div', { className: 'dmb-notice' }, h('pre', { className: 'dmb-pre', style: { margin: 0 } }, issues.join('\n'))) : h('div', { className: 'dmb-empty' }, '—')) : null);
    }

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

      useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; if (pollRef.current) clearInterval(pollRef.current); }; }, []);

      const loadCatalog = useCallback(async () => {
        setLoadingCatalog(true); setCatalogError(null);
        try { const value = await api('/catalog'); if (mountedRef.current) setCatalog(value); }
        catch (error) { if (mountedRef.current) setCatalogError(t('catalogError', { reason: error.message })); }
        finally { if (mountedRef.current) setLoadingCatalog(false); }
      }, [t]);

      const loadHistory = useCallback(async () => {
        try { const value = await api('/runs'); if (mountedRef.current) setHistory(value.runs ?? []); } catch { /* 历史非关键 */ }
      }, []);

      useEffect(() => {
        loadCatalog(); loadHistory();
        api('/settings').then((value) => {
          if (!mountedRef.current) return;
          setSettings(value.settings ?? {});
          const defs = value.settings?.defaults ?? value.options ?? {};
          setOptions(defs); setSavedOptions(defs);
          if (Array.isArray(defs.suites) && defs.suites.length) setSuites(defs.suites);
        }).catch(() => {});
      }, [loadCatalog, loadHistory]);

      const defaultsDirty = useMemo(() => {
        if (!options || !savedOptions) return false;
        return Object.keys(options).some((key) => JSON.stringify(options[key]) !== JSON.stringify(savedOptions[key]));
      }, [options, savedOptions]);

      // 进度条：从服务端取一次计划请求数（与真实执行同一套判断），不在这里重复计算套件细节。
      useEffect(() => {
        const timer = setInterval(() => setNowTick(Date.now()), 1000);
        return () => clearInterval(timer);
      }, []);

      const stopPolling = () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } };

      const fetchRun = useCallback(async (id, { silent = false } = {}) => {
        try {
          const value = await api(`/runs/${encodeURIComponent(id)}`);
          if (!mountedRef.current) return value.run;
          setRun(value.run);
          if (value.run.status !== 'running' && value.run.status !== 'cancelling') {
            stopPolling();
            loadHistory();
          }
          return value.run;
        } catch (error) {
          if (!silent && mountedRef.current) setStartError(t('startFailed', { reason: error.message }));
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
        } catch (error) { if (mountedRef.current) setStartError(t('startFailed', { reason: error.message })); }
        finally { if (mountedRef.current) setLoadingRun(false); }
      };

      const removeRun = async (id, event) => {
        if (event) event.stopPropagation();
        try {
          await api(`/runs/${encodeURIComponent(id)}`, { method: 'DELETE' });
          if (run?.id === id) { setRun(null); setView('setup'); }
          loadHistory();
        } catch (error) { setStartError(t('startFailed', { reason: error.message })); }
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
          const metas = rows.filter((row) => selected.has(`${row.provider}::${row.model}`)).map((row) => ({ efforts: row.declared?.efforts ?? [] }));
          api('/plan', { body: { options: { ...options, suites }, targets: Math.max(1, selected.size), ...(metas.length ? { metas } : {}) } })
            .then((value) => { if (alive) setPlanned(value); })
            .catch(() => { if (alive) setPlanned(null); });
        }, 150);
        return () => { alive = false; clearTimeout(timer); };
      }, [options, suites, selected.size, catalog]);

      const running = run?.status === 'running' || run?.status === 'cancelling';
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
                h('a', { href: `${API}/export/${encodeURIComponent(row.id)}`, download: `${row.id}.json`, className: 'dmb-sm', style: { textDecoration: 'none', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8, padding: '2px 8px', lineHeight: '20px' } }, t('historyExport')),
                h('a', { href: `${API}/export/${encodeURIComponent(row.id)}/csv`, download: `${row.id}.csv`, className: 'dmb-sm', style: { textDecoration: 'none', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8, padding: '2px 8px', lineHeight: '20px' } }, t('historyExportCsv'))) : null,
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
                  h('a', { href: `${API}/export/${encodeURIComponent(run.id)}`, download: `${run.id}.json`, style: { textDecoration: 'none', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8, padding: '5px 12px', lineHeight: '20px' } }, t('historyExport')),
                  h('a', { href: `${API}/export/${encodeURIComponent(run.id)}/csv`, download: `${run.id}.csv`, style: { textDecoration: 'none', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8, padding: '5px 12px', lineHeight: '20px' } }, t('historyExportCsv'))) : null)),
            running || run.status === 'cancelling' ? h(React.Fragment, null,
              h('div', { className: 'dmb-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': doneCount }, h('i', { style: { width: `${total ? Math.min(100, Math.round((doneCount / total) * 100)) : 0}%` } })),
              h('div', { className: 'dmb-bar dmb-muted', style: { fontSize: 12 } },
                h('span', null, t('progress', { done: doneCount, total })),
                h('span', null, t('tokens', { in: run.counts?.tokensIn ?? 0, out: run.counts?.tokensOut ?? 0 })),
                run.counts?.cacheReadTokens || run.counts?.cacheWriteTokens ? h('span', null, `cache read ${run.counts.cacheReadTokens ?? 0} / write ${run.counts.cacheWriteTokens ?? 0}`) : null,
                h('span', null, t('elapsed', { sec: elapsed })))) : null,
            run.issues?.length ? h('div', { className: 'dmb-notice dmb-warn' }, run.issues.join(' · ')) : null,
            h(TargetTable, { t, run, selectedKey, onSelect: setSelectedKey, sortBy, setSortBy }),
            h('p', { className: 'dmb-hint', style: { marginTop: 10 } }, t('scopeNote', { min: run.summary?.speedPool?.minSamples ?? 8 })),
            run.summary?.speedPool ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('speedPoolNote', { runs: run.summary.speedPool.runs ?? 0, tps: run.summary.speedPool.tpsSamples ?? 0, ttft: run.summary.speedPool.ttftSamples ?? 0, min: run.summary.speedPool.minSamples ?? 8 })) : null,
            run.summary?.speedPool?.byEffort ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('speedPoolMixed', { detail: Object.entries(run.summary.speedPool.byEffort).map(([k, v]) => `${k}: ${v.tpsSamples}/${v.ttftSamples}`).join(' · ') })) : null,
            h('div', { className: 'dmb-actions' }, h('button', { type: 'button', className: 'dmb-primary', onClick: () => { stopPolling(); setView('setup'); setStartError(null); } }, `← ${t('backToSetup')}`))),
          current ? h(TargetDetail, { key: current.key, t, target: current, onClose: () => setSelectedKey(null) }) : null);
      } else {
        body = h(React.Fragment, null,
          options ? h(Setup, { t, catalog, catalogError, selected, setSelected, options, setOption, suites, toggleSuite, busy: starting || running, starting, start, refreshCatalog: loadCatalog, loadingCatalog }) : null,
          options ? h(Options, { t, options, setOption, suites, toggleSuite, busy: starting || running, defaultsDirty, saveDefaults, savingDefaults, saveMessage, settingsPath: settings?.paths?.root }) : null,
          h('div', { className: 'dmb-card dmb-section' },
            h('div', { className: 'dmb-actions', style: { marginTop: 0 } },
              h('button', { type: 'button', className: 'dmb-primary', disabled: !selected.size || starting || !options || running, onClick: start }, starting ? t('starting') : t('start')),
              options && planned ? h('span', { className: 'dmb-muted', style: { fontSize: 12 } }, t('budgetEstimate', { calls: planned.requests, targets: selected.size, total: planned.totalRequests })) : null,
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
        api('/runs').then((value) => { if (alive) setState({ runs: value.runs?.length ?? 0, running: value.active?.length ?? 0 }); }).catch(() => {});
        return () => { alive = false; };
      }, []);
      return h('div', { className: 'dmb-page', style: { height: 'auto', padding: 0 } },
        h('div', { className: 'dmb-card page' },
          h('h3', { style: { margin: '0 0 4px', fontSize: 14 } }, t('title')),
          h('p', { className: 'dmb-hint' }, t('subtitle')),
          h('p', { className: 'dmb-hint', style: { marginTop: 8 } }, `${t('history')}: ${state.runs}${state.running ? ` · ${t('running')}` : ''}`),
          h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, `左侧栏 → ${t('sidebarLabel')}`)));
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NAMESPACE, { zh, en }), 'dsh-model-bench: locale');
      const t = ctx.locale.bind(NAMESPACE);
      ctx.effect(() => {
        let tag = document.querySelector(`style[data-plugin-css="${STYLE_TAG}"]`);
        if (!tag) { tag = document.createElement('style'); tag.dataset.pluginCss = STYLE_TAG; document.head.appendChild(tag); }
        const previous = tag.textContent;
        tag.textContent = CSS;
        return () => { tag.textContent = previous; };
      }, 'dsh-model-bench: styles');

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

    return { name: 'dsh-model-bench-client', inject: ['slots', 'locale'], apply, BenchPage, BundleCard, BenchGlyph, zh, en };
  },
});
