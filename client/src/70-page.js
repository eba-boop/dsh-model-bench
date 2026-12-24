const { API, api } = __clientUse('api');
const { fmtScore, fmtTime } = __clientUse('format');
const { BenchGlyph, ExportLink, ContextNote } = __clientUse('primitives');
const { ComparePanel, FitPanel, AnalysisNotePanel } = __clientUse('panels');
const { Setup, Options } = __clientUse('setup');
const { TargetTable, TargetDetail, TrustPanel } = __clientUse('results');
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
        if (!targets.length) { setStartError(t('noRetryTargets')); return; }
        const value = await api('/runs', { body: { targets, options: run.options ?? {}, retryOf: run.id } });
        if (!mountedRef.current) return;
        setRun(value.run); setView('results'); setSelectedKey(value.run.targets?.[0]?.key ?? null);
        startPolling(value.id);
      } catch (error) { if (mountedRef.current) setStartError(t('startFailed', { reason: error.message })); }
      finally { if (mountedRef.current) setStarting(false); }
    };

    /**
     * P0-2：继续评测并出分。服务端按 probe 粒度复用成功/计划内跳过探针，只重跑失败、未确定与缺失的探针，
     * 再合并成一份新的完整 run 正常计分（resumeOf）。与 retryOf 诊断重跑不同，这个操作会出 axes/grade/rank。
     */
    const continueRun = async () => {
      if (!run || starting || running) return;
      setStarting(true); setStartError(null); setRun(null); setSelectedKey(null);
      try {
        const targets = (run.targets ?? []).map((row) => ({ provider: row.provider, model: row.model, label: row.label }));
        const value = await api('/runs', { body: { targets, options: run.options ?? {}, resumeOf: run.id } });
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
        const selectedRows = rows.filter((row) => selected.has(`${row.provider}::${row.model}`));
        const metas = selectedRows.map((row) => ({ efforts: row.declared?.efforts ?? [], modalities: row.declared?.modalities ?? null }));
        const routes = selectedRows.map((row) => ({ provider: row.provider, model: row.model }));
        api('/plan', { body: { options: { ...options, suites }, targets: Math.max(1, selected.size), ...(metas.length ? { metas } : {}), ...(routes.length ? { routes } : {}) } })
          .then((value) => { if (alive) setPlanned(value); })
          .catch(() => { if (alive) setPlanned(null); });
      }, 150);
      return () => { alive = false; clearTimeout(timer); };
    }, [options, suites, selected.size, catalog]);

    const total = run?.targets?.reduce((sum, x) => sum + (x.total ?? 0), 0) ?? 0;
    const doneCount = run?.targets?.reduce((sum, x) => sum + (x.done ?? 0), 0) ?? 0;
    const elapsed = run ? Math.max(0, Math.round((Date.parse(run.finishedAt ?? new Date(nowTick).toISOString()) - Date.parse(run.createdAt)) / 1000)) : 0;
    const failureSkips = new Set(['infra-error', 'config-error', 'budget-exhausted', 'unknown-error']);
    const isRetryableProbe = (p) => Boolean(p) && p.suite !== 'preflight' && (
      (p.skipped && failureSkips.has(String(p.skipped)))
      || p.invalidating === true
      || p.ok === false
      || (Number.isFinite(p.score) && p.score < 1)
    );
    const canContinue = Boolean(run) && run.status !== 'running' && run.status !== 'cancelling' && !run.retryOf
      && (run.status === 'invalid' || run.status === 'partial' || run.status === 'cancelled' || run.status === 'interrupted'
        || (run.targets ?? []).some((x) => (x.probes ?? []).some(isRetryableProbe)));
    const canDiagnosticRetry = Boolean(run) && run.status !== 'running' && run.status !== 'cancelling'
      && (run.targets ?? []).some((x) => (x.probes ?? []).some((p) => p.suite !== 'preflight' && !p.skipped && (p.ok === false || (Number.isFinite(p.score) && p.score < 1))));

    const header = h('div', { className: 'dmb-head' },
      h('div', null,
        h('h2', { className: 'dmb-title' }, h(BenchGlyph, { size: 20 }), t('title')),
        h('p', { className: 'dmb-sub' }, view === 'results' && run
          ? `${run.id} · ${run.suiteVersion ?? 'legacy suite'} · ${run.scoreProfile ?? 'legacy'} · ${run.finishedAt ?? run.createdAt ?? ''}`
          : t('subtitle')),
        view !== 'results' ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('preflightHint')) : null),
      h('div', { className: 'dmb-bar' },
        view === 'results' ? h('button', { type: 'button', onClick: () => { stopPolling(); setView('setup'); setStartError(null); } }, `← ${t('backToSetup')}`) : null));

    const historySection = h('div', { className: 'dmb-card dmb-section' },
      h('div', { className: 'dmb-bar', style: { justifyContent: 'space-between' } },
        h('h3', null, t('history')),
        h('div', { className: 'dmb-bar' },
          h('button', { type: 'button', className: 'dmb-sm', onClick: () => { loadHistory(); loadCatalog(); } }, t('refreshHistory')),
          h('button', { type: 'button', className: 'dmb-sm', disabled: !history.length, onClick: () => { api('/runs', { method: 'DELETE' }).then(() => { loadHistory(); }).catch(() => {}); } }, t('clearHistory')))),
      !history.length ? h('div', { className: 'dmb-empty' }, t('historyEmpty')) : h('div', { className: 'dmb-history' }, history.map((row) => {
        const first = row.targets?.[0];
        const count = row.targets?.length ?? 0;
        return h('div', { key: row.id, className: `dmb-history-row${run?.id === row.id ? ' dmb-cur' : ''}` },
          h('div', { className: 'dmb-history-main' },
            h('div', { className: 'dmb-history-title' }, count ? `${row.targets.map((x) => x.label).slice(0, 2).join('、')}${count > 2 ? ` …+${count - 2}` : ''}` : row.id),
            h('div', { className: 'dmb-history-meta' }, `${fmtTime(row.createdAt)} · ${t(`status_${row.status}`)}${row.trust ? ` · ${t(`trustShort_${row.trust.state}`)}` : ''} · ${row.counts?.calls ?? 0} calls · ${row.id}`)),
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
          // P0-4：结果页第一屏直接回答“这次能不能信”；invalid/diagnostic/incomplete 由 TrustPanel 遮罩分数并给出原因/下一步。
          h(TrustPanel, { t, run }),
          run.issues?.length ? h('div', { className: 'dmb-notice dmb-warn' }, run.issues.join(' · ')) : null,
          run.failureSummary ? h('div', { className: `dmb-notice${run.failureSummary.invalid ? ' dmb-warn' : ''}`, role: 'status' },
            t('failureSummary', {
              infra: run.failureSummary.byClass?.infra ?? 0,
              config: run.failureSummary.byClass?.config ?? 0,
              budget: run.failureSummary.byClass?.budget ?? 0,
              unknown: run.failureSummary.byClass?.unknown ?? 0,
              model: run.failureSummary.byClass?.model ?? 0,
              checked: run.failureSummary.checked ?? 0,
              invalidating: run.failureSummary.invalidating ?? 0,
            })) : null,
          run.resumeOf ? h('div', { className: 'dmb-notice', role: 'status' },
            t('resumeInfo', { base: run.resumeOf, reused: run.reusedProbes ?? 0, retry: run.retryAttempts ?? 0, new: run.newProbes ?? 0 })) : null,
          // 漂移提示条：同模型与上一次同口径运行相比，能力分变化超过阈值（5 分）时提醒“可能在后台更新”。
          (run.trust?.usable === false ? [] : (run.targets ?? [])).filter((x) => x.drift?.suspect).map((x) => h('div', { key: `drift:${x.key}`, className: 'dmb-notice dmb-warn', role: 'status' },
            `${x.label} · ${t('driftWarn')} · ${t('driftDetail', { previous: fmtScore(x.drift.previous), current: fmtScore(x.axes?.capability), delta: `${x.drift.delta > 0 ? '+' : ''}${x.drift.delta}`, threshold: x.drift.threshold })}`)),
          // 运行级非预期截断提示：统计排除按设计触发 max-tokens 的稳定性 truncate 探针。
          run.summary?.truncation?.truncated ? h('div', { className: 'dmb-notice dmb-warn', role: 'status' },
            t('truncationSummary', { truncated: run.summary.truncation.truncated, checked: run.summary.truncation.checked, rate: ((run.summary.truncation.rate ?? 0) * 100).toFixed(1) })) : null,
          h(TargetTable, { t, run, selectedKey, onSelect: setSelectedKey, sortBy, setSortBy }),
          h(ContextNote, { t }, t('scopeNote', { min: run.summary?.speedPool?.minSamples ?? MIN_SPEED_POOL_FALLBACK })),
          run.summary?.speedPool ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('speedPoolNote', { runs: run.summary.speedPool.runs ?? 0, tps: run.summary.speedPool.tpsSamples ?? 0, ttft: run.summary.speedPool.ttftSamples ?? 0, min: run.summary.speedPool.minSamples ?? MIN_SPEED_POOL_FALLBACK })) : null,
          run.summary?.speedPool?.batchTargets ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('speedPoolBatch', { batch: run.summary.speedPool.batchTargets })) : null,
          run.summary?.speedPool?.pairwiseTargets ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('speedPoolPairwise', { pairwise: run.summary.speedPool.pairwiseTargets })) : null,
          run.saturation && ((run.saturation.saturated ?? []).length || (run.saturation.autoVariance ?? []).length) ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('saturationSummary', { runs: run.saturation.runsUsed ?? 0, samples: run.saturation.samples ?? 0, saturated: (run.saturation.saturated ?? []).length, auto: (run.saturation.autoVariance ?? []).length, freed: run.saturation.freed ?? 0 })) : null,
          run.summary?.speedPool?.byEffort ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('speedPoolMixed', { detail: Object.entries(run.summary.speedPool.byEffort).map(([k, v]) => `${k}: ${v.tpsSamples}/${v.ttftSamples}`).join(' · ') })) : null,
          run.summary?.bt?.ranking?.length ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, `${t('btRanking')}：${run.summary.bt.ranking.map((r) => `${r.label} #${r.rank}（${r.rankRange?.[0]}–${r.rankRange?.[1]}）Elo ${r.elo}`).join(' · ')}`) : null,
          h('div', { className: 'dmb-actions' },
            h('button', { type: 'button', className: 'dmb-primary', onClick: () => { stopPolling(); setView('setup'); setStartError(null); } }, `← ${t('backToSetup')}`),
            // P0-2 首选：续跑并合并出最终成绩；成功探针不重发请求，只重跑失败/未确定/缺失项。
            canContinue
              ? h('button', { type: 'button', className: 'dmb-primary', disabled: starting, onClick: continueRun }, starting ? t('continuingRun') : t('continueRun')) : null,
            // 原 retryOf 保留为诊断模式：只重跑失败探针，明确不计总分/等级。
            canDiagnosticRetry
              ? h('button', { type: 'button', disabled: starting, onClick: retryFailed }, starting ? t('retryingFailed') : t('retryFailed')) : null),
          startError ? h('div', { className: 'dmb-notice dmb-err', role: 'alert' }, startError) : null),
        current ? h(TargetDetail, { key: current.key, t, target: current, run, onClose: () => setSelectedKey(null) }) : null,
        run.trust?.usable === false ? null : ((run.targets?.length ?? 0) > 1 ? h(ComparePanel, { t, run }) : null),
        run.trust?.usable === false ? null : h(FitPanel, { t, run }),
        run.trust?.usable === false ? null : h(AnalysisNotePanel, { t, run }));
    } else {
      body = h(React.Fragment, null,
        options ? h(Setup, { t, catalog, catalogError, selected, setSelected, options, setOption, suites, toggleSuite, busy: starting || running, starting, start, refreshCatalog: loadCatalog, loadingCatalog }) : null,
        options ? h(Options, { t, options, setOption, suites, setSuites, toggleSuite, busy: starting || running, defaultsDirty, saveDefaults, savingDefaults, saveMessage, settingsPath: settings?.paths?.root }) : null,
        h('div', { className: 'dmb-card dmb-section' },
          h('div', { className: 'dmb-actions', style: { marginTop: 0 } },
            h('button', { type: 'button', className: 'dmb-primary', disabled: !selected.size || starting || !options || running, onClick: start }, starting ? t('starting') : t('start')),
            options && planned ? h('span', { className: 'dmb-muted', style: { fontSize: 12 } }, t('budgetEstimate', { calls: planned.requests, targets: selected.size, total: planned.totalRequests, tokensIn: planned.totalInputTokens ?? 0, tokensOut: planned.totalOutputCapTokens ?? 0 })) : null,
            options && planned?.estimatedCost?.total != null ? h('span', { className: 'dmb-muted', style: { fontSize: 12 } }, t('costEstimate', { cost: planned.estimatedCost.total, currency: planned.estimatedCost.currency ?? '' })) : null,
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
