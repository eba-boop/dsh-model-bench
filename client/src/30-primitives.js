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
