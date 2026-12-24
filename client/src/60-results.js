const { api } = __clientUse('api');
const { fmtMs, fmtNum, fmtScore, fmtTokens, scoreClass, skipReasonText, confidenceLines } = __clientUse('format');
const { GradeBadge, Tag, TrendChart, ContextNote } = __clientUse('primitives');
const { MIN_SPEED_POOL_FALLBACK } = __clientUse('constants');

__clientDef('results', () => {
  function inferTrust(run) {
    const status = run?.status ?? 'unknown';
    const state = status === 'invalid' || run?.invalid === true
      ? 'invalid'
      : (run?.retryOf && !run?.resumeOf) ? 'diagnostic'
        : (status === 'done' ? 'partial' : 'incomplete');
    return { state, usable: state === 'trusted' || state === 'partial', reasons: [], basis: {}, diagnostic: state === 'diagnostic' };
  }

  function trustReasonText(t, row) {
    const pct = (value) => (Number(value) * 100).toFixed(1);
    switch (row.code) {
      case 'invalidating-failures': {
        const c = row.counts ?? {};
        const key = ['infra', 'config', 'budget', 'unknown'].includes(row.cause) ? `trustReason_${row.cause}` : 'trustReason_mixed';
        return t(key, {
          infra: c.infra ?? 0, config: c.config ?? 0, budget: c.budget ?? 0, unknown: c.unknown ?? 0,
          invalidating: row.invalidating ?? 0, checked: row.checked ?? 0,
          rate: pct(row.rate ?? 0), threshold: pct(row.threshold ?? 0),
        });
      }
      case 'circuit-breaker':
        return t('trustReason_circuit', { reason: row.reason ?? '—', checked: row.checked ?? 0, invalidating: row.invalidating ?? 0, probeLabel: row.probeLabel ?? '—' });
      case 'capability-coverage':
        return t('trustReason_capabilityCoverage', { count: row.count ?? 0 });
      case 'invalid-other':
        return t('trustReason_invalidOther', { reason: row.invalidReason ?? '—' });
      case 'diagnostic-rerun':
        return t('trustReason_diagnostic', { base: row.baseRunId ?? '—' });
      case 'budget-truncated':
        return t('trustReason_budgetTruncated', { count: row.count ?? 0 });
      case 'non-model-failures':
        return t('trustReason_nonModelFailures', { infra: row.infra ?? 0, config: row.config ?? 0, unknown: row.unknown ?? 0, checked: row.checked ?? 0 });
      case 'partial-targets':
        return t('trustReason_partialTargets', { count: row.count ?? 0 });
      case 'partial-axes': {
        const names = (row.missing ?? []).map((axis) => t(axis === 'capability' ? 'colCapability' : axis === 'speed' ? 'colSpeed' : 'colStability'));
        return t('trustReason_partialAxes', { missing: names.join(' / ') || '—' });
      }
      case 'no-grade':
        return t('trustReason_noGrade', { count: row.count ?? 0 });
      case 'grade-pending':
        return t('trustReason_gradePending', { count: row.count ?? 0 });
      case 'exploratory':
        return t('trustReason_exploratory');
      case 'run-running':
        return t('trustReason_runRunning');
      case 'run-cancelled':
        return t('trustReason_runCancelled');
      case 'run-interrupted':
        return t('trustReason_runInterrupted');
      case 'run-partial':
        return t('trustReason_runPartial');
      case 'run-incomplete':
        return t('trustReason_runIncomplete');
      default:
        return row.code;
    }
  }

  /** P0-4：结果页头部的“这次能不能信”面板（可信 / 可用但有保留 / 无效 / 诊断 / 未完成）。 */
  function TrustPanel({ t, run }) {
    const trust = run?.trust ?? inferTrust(run);
    const state = trust.state ?? 'incomplete';
    const tone = { trusted: 'dmb-ok', partial: 'dmb-warn', invalid: 'dmb-err', diagnostic: 'dmb-warn', incomplete: 'dmb-warn' }[state] ?? '';
    const icon = { trusted: '✓', partial: '!', invalid: '✕', diagnostic: 'ⓘ', incomplete: '…' }[state] ?? '·';
    const reasons = Array.isArray(trust.reasons) ? trust.reasons : [];
    const actionKey = state === 'invalid' ? 'trustAction_invalid' : state === 'diagnostic' ? 'trustAction_diagnostic' : state === 'incomplete' ? 'trustAction_incomplete' : null;
    return h('div', {
      className: `dmb-notice ${tone}`.trim(), role: state === 'invalid' ? 'alert' : 'status',
      'data-trust-state': state,
      style: { marginTop: 12 },
    },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 14 } },
        h('span', { 'aria-hidden': 'true' }, icon),
        h('span', null, t(`trustTitle_${state}`))),
      state === 'trusted' ? h('div', { className: 'dmb-hint', style: { marginTop: 4 } }, t('trustHint_trusted')) : null,
      reasons.length ? h('ul', { style: { margin: '6px 0 0', paddingLeft: 18 } },
        reasons.map((row, index) => h('li', { key: `${row.code}:${index}`, style: { marginTop: 2, fontSize: 12 } }, trustReasonText(t, row)))) : null,
      actionKey ? h('div', { className: 'dmb-hint', style: { marginTop: 6 } }, t(actionKey)) : null);
  }

  /* ------------------------------------------------------------------ 结果视图 */
  function TargetTable({ t, run, selectedKey, onSelect, sortBy, setSortBy }) {
    const targets = run.targets ?? [];
    // invalid / 仅诊断 / 未完成：结果页不能把旧 D/0 分当成模型等级展示；统一遮罩等级与分数列（下方仍可看原始探针）。
    const scoresHidden = run?.trust?.usable === false;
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
          h('th', null, t('colCapability')), h('th', null, t('colHardScore')), h('th', null, t('colSpeed')), h('th', null, t('colStability')),
          h('th', null, t('colTtft')), h('th', null, t('colTps')), h('th', null, t('colCache')), h('th', null, t('colBurst')))),
        h('tbody', null, sorted.map((row) => {
          const p = row.perf ?? {};
          const cache = !row.perf || !row.probes?.some((x) => x.metric === 'prefill')
            ? h('span', { className: 'dmb-faint' }, '—')
            : p.cache?.effective ? h('span', { className: 'dmb-ok' }, t('cacheHit')) : h('span', { className: 'dmb-muted' }, t('cacheMiss'));
          return h('tr', { key: row.key, className: `dmb-row${selectedKey === row.key ? ' dmb-sel' : ''}`, onClick: () => onSelect(row.key) },
            h('td', null, h('span', { className: 'dmb-name', title: row.label }, row.label), h('span', { className: 'dmb-subline' }, `${row.provider} / ${row.model}`)),
            h('td', null, row.status === 'running' || row.status === 'queued'
              ? h('span', { className: 'dmb-muted' }, t(`status_${row.status}`))
              : scoresHidden ? h('span', { className: 'dmb-muted' }, '—') : h(GradeBadge, { grade: row.grade })),
            h('td', { className: 'dmb-num' }, scoresHidden || row.status === 'running' || row.status === 'queued' ? '—' : fmtScore(row.axes?.overall)),
            h('td', { className: 'dmb-num' }, scoresHidden || row.axes?.capability == null ? '—' : fmtScore(row.axes.capability)),
            h('td', { className: 'dmb-num' }, scoresHidden || row.capability?.byDifficulty?.hard?.score == null ? '—' : `${fmtScore(row.capability.byDifficulty.hard.score)}%`),
            h('td', { className: 'dmb-num' }, scoresHidden || row.axes?.speed == null ? '—' : fmtScore(row.axes.speed)),
            h('td', { className: 'dmb-num' }, scoresHidden || row.axes?.stability == null ? '—' : fmtScore(row.axes.stability)),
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
        probe.difficulty ? h(Tag, null, `${t('difficultyBreakdown')}·${probe.difficulty}`) : null,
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
          h('dt', null, t('whyCol')), h('dd', null, probe.why || probe.note || (probe.ok ? '—' : (probe.error || probe.code || status))),
          probe.parts && Object.keys(probe.parts).length ? h(React.Fragment, null, h('dt', null, t('partsCol')), h('dd', { className: 'dmb-mono' }, Object.entries(probe.parts).map(([key, value]) => `${key}=${typeof value === 'number' ? Math.round(value * 1000) / 1000 : value}`).join(' · '))) : null,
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
    const scoresHidden = run?.trust?.usable === false;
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
          !scoresHidden && target.axes?.overall != null ? h('span', { className: 'dmb-pill' }, `${t('colOverall')} ${fmtScore(target.axes.overall)}`) : null,
          !scoresHidden && target.speedSource === 'batch' ? h('span', { className: 'dmb-pill dmb-part', title: t('batchHint') }, t('batchBadge')) : null,
          !scoresHidden && target.speedSource === 'pairwise' ? h('span', { className: 'dmb-pill dmb-part', title: t('pairwiseHint') }, t('pairwiseBadge')) : null,
          scoresHidden ? null : h(GradeBadge, { grade: target.grade }),
          h('button', { type: 'button', className: 'dmb-sm', onClick: onClose }, t('closeDetail')))),
      h('div', { className: 'dmb-tabs', role: 'tablist' }, tabs.map(([id, label]) =>
        h('button', { key: id, type: 'button', role: 'tab', 'aria-selected': tab === id, className: tab === id ? 'dmb-active' : '', onClick: () => setTab(id) }, label))),
      tab === 'overview' ? h('div', null,
        h('div', { className: 'dmb-stats' },
          h('div', { className: 'dmb-stat' }, h('b', null, scoresHidden || target.axes?.capability == null ? '—' : fmtScore(target.axes.capability)), h('span', null, t('colCapability'))),
          h('div', { className: 'dmb-stat' }, h('b', null, scoresHidden || target.capability?.byDifficulty?.hard?.score == null ? '—' : `${fmtScore(target.capability.byDifficulty.hard.score)}%`), h('span', null, `${t('hardScore')} · ${target.capability?.byDifficulty?.hard?.cases ?? 0} 题`)),
          h('div', { className: 'dmb-stat' }, h('b', null, scoresHidden || target.axes?.stability == null ? '—' : fmtScore(target.axes.stability)), h('span', null, t('colStability'))),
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
        target.security ? h('div', { className: 'dmb-stat' }, h('b', null, scoresHidden || target.security.score == null ? '—' : `${fmtScore(target.security.score)}%`), h('span', null, t('securityScore'))) : null),
        perf.ci95 ? h('p', { className: 'dmb-hint', style: { marginTop: 10 } }, `${t('ci95Title')}：${['decodeTps'].map((key) => `${key} ${perf.ci95[key] ? `${fmtNum(perf.ci95[key].low)}–${fmtNum(perf.ci95[key].high)} tok/s（${t('samplesCol')} ${perf.ci95[key].n}）` : '—'}`).join('')} · ${['S', 'M', 'L', 'ZH'].map((size) => `TTFT ${size} ${perf.ci95.prefillTTFT?.[size] ? `${fmtNum(perf.ci95.prefillTTFT[size].low, 0)}–${fmtNum(perf.ci95.prefillTTFT[size].high, 0)} ms（${t('samplesCol')} ${perf.ci95.prefillTTFT[size].n}）` : '—'}`).join(' · ')}`) : null,
        !scoresHidden && target.profiles?.presets ? h('p', { className: 'dmb-hint', style: { marginTop: 6 } }, `${t('profileTitle')}：${Object.entries(target.profiles.presets).map(([k, v]) => `${v.label ?? k} ${v.score ?? '—'}`).join(' · ')} · ${t('sensitivity')} ${target.profiles.sensitivity ?? '—'}`) : null,
        !scoresHidden && target.speedRatio ? h('p', { className: 'dmb-hint', style: { marginTop: 6 } }, `${t('canaryRatio')}（vs ${target.speedRatio.canary}）：decode ×${fmtNum(target.speedRatio.decodeTps, 3)} · TTFT ×${fmtNum(target.speedRatio.ttftS, 3)}`) : null,
        !scoresHidden && confidenceLines(t, target.stability).length ? h('p', { className: 'dmb-hint', style: { marginTop: 10 } }, `${t('confidenceTitle')}：${confidenceLines(t, target.stability).join(' · ')}`) : null,
        h(ContextNote, { t }, t('scopeNote', { min: MIN_SPEED_POOL_FALLBACK })),
        // 长上下文深度曲线：needle-3 三个埋针深度的命中率（不改请求，只按判分结果汇总）。
        perf.longContext?.depths?.length ? h('div', { style: { marginTop: 12 } },
          h('div', { className: 'dmb-hint' }, t('depthTitle')),
          h('div', { className: 'dmb-tags' }, perf.longContext.depths.map((d) =>
            h('span', { key: d.depth, className: 'dmb-pill' }, t('depthLine', { depth: Math.round(d.depth * 100), hits: d.hits, samples: d.samples, rate: d.rate == null ? '—' : Math.round(d.rate * 100) }))))) : null,
        !scoresHidden && target.capability?.groups ? h('div', { className: 'dmb-table-wrap' },
          h('table', null,
            h('thead', null, h('tr', null, h('th', null, t('group')), h('th', null, t('scoreCol')), h('th', null, 'n'))),
            h('tbody', null, Object.entries(target.capability.groups).map(([name, g]) =>
              h('tr', { key: name }, h('td', null, name), h('td', { className: 'dmb-num' }, `${fmtScore(g.score)}%`), h('td', { className: 'dmb-num' }, String(g.cases))))))) : null,
        !scoresHidden && target.capability?.byDifficulty ? h('div', { className: 'dmb-table-wrap', style: { marginTop: 8 } },
          h('table', null,
            h('thead', null, h('tr', null, h('th', null, t('difficultyBreakdown')), h('th', null, t('scoreCol')), h('th', null, t('samplesCol')))),
            h('tbody', null, ['hard', 'mid', 'easy'].map((key) => {
              const d = target.capability.byDifficulty[key];
              return d ? h('tr', { key }, h('td', null, key), h('td', { className: 'dmb-num' }, d.score == null ? '—' : `${fmtScore(d.score)}%`), h('td', { className: 'dmb-num' }, String(d.cases))) : null;
            })))) : null,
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
  return { TargetTable, ProbeRow, TrendTab, TargetDetail, TrustPanel };
});
