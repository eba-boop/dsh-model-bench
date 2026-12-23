/**
 * 题目分析与 2PL IRT（P2）：从历史 run 的 caseStats 计算每题难度/区分度(点二列相关)/饱和度，
 * 并可用逻辑斯蒂梯度下降近似拟合 2PL（a=区分度，b=难度，theta=受试能力）。
 */
export function itemAnalysis(runs = []) {
  const per = new Map();
  let persons = 0;
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run || run.status !== 'done' || run.retryOf || run.exploratory) continue;
    for (const target of Array.isArray(run.targets) ? run.targets : []) {
      if (!target || (target.status && target.status !== 'done')) continue;
      const rows = target.capability?.caseStats;
      if (!Array.isArray(rows) || !rows.length) continue;
      persons += 1;
      let total = 0;
      for (const row of rows) {
        const scores = (row.scores ?? []).filter(Number.isFinite);
        if (!scores.length) continue;
        const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
        total += mean;
        const entry = per.get(row.id) ?? { id: row.id, group: row.group ?? '', scores: [], full: 0 };
        entry.scores.push(mean);
        if (mean >= 1 - 1e-9) entry.full += 1;
        per.set(row.id, entry);
      }
      for (const row of rows) {
        const scores = (row.scores ?? []).filter(Number.isFinite);
        if (!scores.length) continue;
        const entry = per.get(row.id);
        entry.totalForDisc ??= [];
        // 点二列相关：题目得分与受试总分（含本题）的相关；总分含本题才符合点二列定义。
        entry.totalForDisc.push({ item: scores.reduce((a, b) => a + b, 0) / scores.length, total });
      }
    }
  }
  const items = [];
  for (const entry of per.values()) {
    const n = entry.scores.length;
    const mean = n ? entry.scores.reduce((a, b) => a + b, 0) / n : 0;
    const fullRate = n ? entry.full / n : 0;
    const pairs = entry.totalForDisc ?? [];
    const xs = pairs.map((p) => p.item), ys = pairs.map((p) => p.total);
    const mx = xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length), my = ys.reduce((a, b) => a + b, 0) / Math.max(1, ys.length);
    let cov = 0, vx = 0, vy = 0;
    for (let i = 0; i < xs.length; i += 1) { const dx = xs[i] - mx, dy = ys[i] - my; cov += dx * dy; vx += dx * dx; vy += dy * dy; }
    const discrimination = vx > 0 && vy > 0 ? Math.round((cov / Math.sqrt(vx * vy)) * 1000) / 1000 : 0;
    const logit = Math.max(-5, Math.min(5, Math.log(Math.max(0.01, mean) / Math.max(0.01, 1 - mean))));
    items.push({
      id: entry.id, group: entry.group, samples: n, mean: Math.round(mean * 1000) / 1000, fullRate: Math.round(fullRate * 1000) / 1000,
      difficulty: -logit, discrimination, saturated: n >= 8 && fullRate >= 0.9,
      suggestedWeight: Math.max(0.25, Math.min(3, Math.round(discrimination * 2 * 100) / 100)),
    });
  }
  items.sort((a, b) => b.discrimination - a.discrimination);
  return { persons, items, saturated: items.filter((i) => i.saturated).map((i) => i.id) };
}

/** 2PL 近似拟合：matrix = 每个受试的 {itemId: 0..1}。返回每题 a/b 与每人 theta。 */
export function fit2PL(matrix = [], { iterations = 200, lr = 0.05 } = {}) {
  const persons = Array.isArray(matrix) ? matrix : [];
  if (!persons.length) return { items: [], theta: [] };
  const itemIds = [...new Set(persons.flatMap((row) => Object.keys(row)))];
  const a = Object.fromEntries(itemIds.map((id) => [id, 1]));
  const b = Object.fromEntries(itemIds.map((id) => [id, 0]));
  const theta = persons.map(() => 0);
  const sigmoid = (x) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, x))));
  for (let it = 0; it < iterations; it += 1) {
    for (let p = 0; p < persons.length; p += 1) {
      for (const id of itemIds) {
        const y = persons[p][id]; if (!Number.isFinite(y)) continue;
        const prob = sigmoid(a[id] * theta[p] + b[id]);
        const err = y - prob;
        const gradTheta = err * a[id]; const gradA = err * theta[p]; const gradB = err;
        theta[p] += lr * gradTheta;
        a[id] += lr * (gradA - 0.001 * a[id]);
        b[id] += lr * (gradB - 0.001 * b[id]);
        a[id] = Math.max(0.05, Math.min(5, a[id]));
      }
    }
  }
  return { items: itemIds.map((id) => ({ id, a: Math.round(a[id] * 1000) / 1000, b: Math.round(b[id] * 1000) / 1000 })), theta: theta.map((x) => Math.round(x * 1000) / 1000) };
}
