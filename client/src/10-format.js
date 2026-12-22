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
