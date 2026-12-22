/* 渠道模型评测 —— 浏览器端。由 scripts/build-client.mjs 生成，请修改 client/src/ 后重新构建。 */
window.__ModuleLoader__.load({
  id: '@local/dsh-model-bench',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef, useMemo, useCallback } = React;
/* __CLIENT_MODULES__ */
    const __exports = __clientUse('apply');
    return { name: 'dsh-model-bench-client', inject: ['slots', 'locale'], ...__exports, zh: FALLBACK_ZH, en: FALLBACK_EN };
  },
});
