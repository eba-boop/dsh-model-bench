__clientDef('api', () => {
  const API = '/plugins/model-bench/api';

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
  return { API, api };
});
