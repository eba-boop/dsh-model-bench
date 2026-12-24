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
    const { t, options, setOption, suites, setSuites, toggleSuite, busy, defaultsDirty, saveDefaults, savingDefaults, saveMessage, settingsPath } = props;
    const num = (key, step, min, max) => h('input', {
      type: 'number', value: options[key] ?? '', step: step ?? 1, min, max, disabled: busy,
      onChange: (e) => setOption(key, e.target.value === '' ? '' : Number(e.target.value)),
    });
    const suiteDefs = [['perf', 'suitePerf', 'suitePerfHint'], ['capability', 'suiteCapability', 'suiteCapabilityHint'], ['security', 'suiteSecurity', 'suiteSecurityHint'], ['stability', 'suiteStability', 'suiteStabilityHint'], ['load', 'suiteLoad', 'suiteLoadHint'], ['agent', 'suiteAgent', 'suiteAgentHint']];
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
    const applyPreset = (name) => {
      setOption('preset', name || null);
      if (name === 'quick') { if (setSuites) setSuites(['capability']); setOption('repeats', 1); setOption('capabilityVariance', false); }
      else if (name === 'standard') { if (setSuites) setSuites(['perf', 'capability', 'stability']); setOption('repeats', 3); setOption('stabilityRepeats', 4); setOption('capabilityVariance', false); }
      else if (name === 'deep') { if (setSuites) setSuites(['perf', 'capability', 'stability']); setOption('repeats', 3); setOption('stabilityRepeats', 6); setOption('capabilityVariance', true); }
    };
    const presetSelect = h('select', { value: options.preset ?? '', disabled: busy, onChange: (e) => applyPreset(e.target.value) },
      h('option', { value: '' }, t('presetCustom')),
      h('option', { value: 'quick' }, t('presetQuick')),
      h('option', { value: 'standard' }, t('presetStandard')),
      h('option', { value: 'deep' }, t('presetDeep')));

    const fields = h('div', { className: 'dmb-fields' },
      h('label', { className: 'dmb-field' }, t('preset'), presetSelect),
      h('label', { className: 'dmb-field' }, t('repeats'), num('repeats', 1, 1, 8)),
      h('label', { className: 'dmb-field' }, t('stabilityRepeats'), num('stabilityRepeats', 1, 1, 20)),
      h('label', { className: 'dmb-field' }, t('burst'), num('burst', 1, 1, 8)),
      h('label', { className: 'dmb-field' }, t('effort'), effortSelect),
      h('label', { className: 'dmb-field' }, t('timeout'), num('timeoutMs', 5000, 5000, 600000)),
      h('label', { className: 'dmb-field' }, t('budget'), num('budgetRequests', 10, 10, 5000)),
      h('label', { className: 'dmb-field' }, t('maxCost'), num('maxCost', 0.1, 0, 1000000)),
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
      h('label', { className: 'dmb-field' }, t('securityMaxTokens'), num('securityMaxTokens', 256, 256, 16384)),
      h('label', { className: 'dmb-field' }, t('agentMaxTokens'), num('agentMaxTokens', 256, 256, 16384)),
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
