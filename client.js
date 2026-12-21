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

    // 界面词典的唯一来源是包内 locale/zh.json、locale/en.json 的 `ui` 字段：Host 读取后经 GET /settings 下发，
    // apply() 里动态注册到宿主 locale。这里只保留设置接口到达前的少量兜底键（侧栏入口与页面标题）。
    const FALLBACK_ZH = { title: '渠道模型评测', sidebarLabel: '评测' };
    const FALLBACK_EN = { title: 'Channel model bench', sidebarLabel: 'Bench' };
    /** 速度池最小样本数的兜底（服务端 run.summary.speedPool.minSamples 缺省时使用）。 */
    const MIN_SPEED_POOL_FALLBACK = 8;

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

    /** 导出链接：结果区和历史列表共用同一样式，用 dmb-lg 区分大小，避免两处内联样式串重复。 */
    function ExportLink({ href, download, large, children }) {
      return h('a', { href, download, className: `dmb-link${large ? ' dmb-lg' : ''}` }, children);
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
                  : side.skipped ? h('span', { className: 'dmb-pill' }, t('skipped', { reason: side.skipped }))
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
        h('p', { className: 'dmb-hint' }, t('fitHint')),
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
          probe.skipped ? h('span', { className: 'dmb-pill' }, t('skipped', { reason: probe.skipped })) : null,
          mean != null ? h('span', { className: `dmb-pill ${state}` }, `${t('scoreCol')} ${(mean * 100).toFixed(0)}%${spread ? ` ${t('scoreSpread', { spread: Math.round(spread * 100) })}` : ''}`) : null,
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
          probe.truncated ? h('div', { className: 'dmb-faint', style: { fontSize: 11, marginTop: 4 } }, t('truncated', { n: probe.truncated })) : null));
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
          h('p', { className: 'dmb-hint', style: { marginTop: 12 } }, t('scopeNote', { min: MIN_SPEED_POOL_FALLBACK })),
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
        tab === 'perf' ? h('div', null, h('p', { className: 'dmb-hint' }, t('perfContext')), perfProbes.length ? perfProbes.map((p, i) => h(ProbeRow, { key: i, t, probe: p })) : h('div', { className: 'dmb-empty' }, t('noProbes'))) : null,
        tab === 'capability' ? h('div', null,
          h('p', { className: 'dmb-hint' }, t('capabilityContext')),
          probes.filter((p) => p.suite === 'capability').length
            ? Object.keys(groups).map((name) => h('div', { key: name, style: { marginTop: 10 } },
                h('div', { className: 'dmb-faint', style: { fontSize: 11, fontWeight: 600, letterSpacing: '.02em' } }, name),
                groups[name].map((p, i) => h(ProbeRow, { key: i, t, probe: p }))))
            : h('div', { className: 'dmb-empty' }, t('noProbes'))) : null,
        tab === 'stability' ? h('div', null, h('p', { className: 'dmb-hint' }, t('stabilityContext')), stabilityProbes.length ? stabilityProbes.map((p, i) => h(ProbeRow, { key: i, t, probe: p })) : h('div', { className: 'dmb-empty' }, t('noProbes'))) : null,
        tab === 'security' ? h('div', null,
          securityProbes.length ? securityProbes.map((p, i) => h(ProbeRow, { key: i, t, probe: p })) : h('div', { className: 'dmb-empty' }, t('noProbes'))) : null,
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
          const metas = rows.filter((row) => selected.has(`${row.provider}::${row.model}`)).map((row) => ({ efforts: row.declared?.efforts ?? [] }));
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
            h(TargetTable, { t, run, selectedKey, onSelect: setSelectedKey, sortBy, setSortBy }),
            h('p', { className: 'dmb-hint', style: { marginTop: 10 } }, t('scopeNote', { min: run.summary?.speedPool?.minSamples ?? MIN_SPEED_POOL_FALLBACK })),
            run.summary?.speedPool ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('speedPoolNote', { runs: run.summary.speedPool.runs ?? 0, tps: run.summary.speedPool.tpsSamples ?? 0, ttft: run.summary.speedPool.ttftSamples ?? 0, min: run.summary.speedPool.minSamples ?? MIN_SPEED_POOL_FALLBACK })) : null,
            run.summary?.speedPool?.byEffort ? h('p', { className: 'dmb-hint', style: { marginTop: 4 } }, t('speedPoolMixed', { detail: Object.entries(run.summary.speedPool.byEffort).map(([k, v]) => `${k}: ${v.tpsSamples}/${v.ttftSamples}`).join(' · ') })) : null,
            h('div', { className: 'dmb-actions' },
              h('button', { type: 'button', className: 'dmb-primary', onClick: () => { stopPolling(); setView('setup'); setStartError(null); } }, `← ${t('backToSetup')}`),
              // 失败探针单独重跑：沿用本轮目标与参数，服务端按 retryOf 只跑上一轮失败/未满分的探针。
              run.status !== 'running' && run.status !== 'cancelling' && (run.targets ?? []).some((x) => (x.probes ?? []).some((p) => !p.skipped && (p.ok === false || (Number.isFinite(p.score) && p.score < 1))))
                ? h('button', { type: 'button', disabled: starting, onClick: retryFailed }, starting ? t('retryingFailed') : t('retryFailed')) : null),
            startError ? h('div', { className: 'dmb-notice dmb-err', role: 'alert' }, startError) : null),
          current ? h(TargetDetail, { key: current.key, t, target: current, onClose: () => setSelectedKey(null) }) : null,
          (run.targets?.length ?? 0) > 1 ? h(ComparePanel, { t, run }) : null,
          h(FitPanel, { t, run }));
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

    function apply(ctx) {
      // 界面词典唯一来源是包内 locale/*.json 的 ui 字段（经 GET /settings 下发）。启动先注册兜底键，
      // 设置到达后释放旧注册并用完整词典重新 register（同一 ns 重复 register 会抛错，必须先 dispose）。
      let offLocale = ctx.locale.register(NAMESPACE, { zh: FALLBACK_ZH, en: FALLBACK_EN });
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
        if (typeof offLocale === 'function') { try { offLocale(); } catch { /* 已释放 */ } }
        offLocale = ctx.locale.register(NAMESPACE, next);
      }).catch((error) => {
        try { console.warn('[dsh-model-bench] 读取界面词典失败，沿用兜底文案', error?.message ?? error); } catch { /* 无控制台 */ }
      });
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

    return { name: 'dsh-model-bench-client', inject: ['slots', 'locale'], apply, BenchPage, BundleCard, BenchGlyph, FitPanel, rankFit, zh: FALLBACK_ZH, en: FALLBACK_EN };
  },
});
