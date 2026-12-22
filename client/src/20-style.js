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
