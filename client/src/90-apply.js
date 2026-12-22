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
