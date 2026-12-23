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
    const sourceLabel = (x) => x.speedSource === 'batch' ? t('analysisSpeedSourceBatch') : x.speedSource === 'history' ? t('analysisSpeedSourceHistory') : x.speedSource === 'pairwise' ? t('analysisSpeedSourcePairwise') : t('analysisSpeedSourceNone');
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
