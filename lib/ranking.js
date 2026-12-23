/**
 * Bradley-Terry 配对排名（P2）：按同轮探针两两胜负拟合相对实力，bootstrap 出 Elo 95% CI 与排名区间；
 * 按 CI 是否重叠分成显著组（与第 1 名差异不显著者并入第一组）。
 */
function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function fitBT(keys, wins, iterations = 200) {
  const s = Object.fromEntries(keys.map((k) => [k, 1]));
  for (let it = 0; it < iterations; it += 1) {
    for (const i of keys) {
      let numerator = 0, denominator = 0;
      for (const j of keys) {
        if (i === j) continue;
        const n = wins[i]?.[j] ?? 0;
        if (!n) continue;
        numerator += n;
        const totalGames = n + (wins[j]?.[i] ?? 0);
        denominator += totalGames / (s[i] + s[j]);
      }
      if (denominator > 0) s[i] = numerator / denominator;
    }
    const mean = keys.reduce((sum, k) => sum + s[k], 0) / keys.length;
    for (const k of keys) s[k] = s[k] / mean;
  }
  // Elo 化：400*log10(strength) + 1500
  return Object.fromEntries(keys.map((k) => [k, 1500 + 400 * Math.log10(Math.max(1e-9, s[k]))]));
}
function winMatrix(keys, pairs) {
  const wins = {};
  for (const k of keys) wins[k] = {};
  for (const p of pairs) {
    if (p.a !== p.b && Number.isFinite(p.delta)) {
      if (p.delta > 0) wins[p.a][p.b] = (wins[p.a][p.b] ?? 0) + 1;
      else if (p.delta < 0) wins[p.b][p.a] = (wins[p.b][p.a] ?? 0) + 1;
      else { wins[p.a][p.b] = (wins[p.a][p.b] ?? 0) + 0.5; wins[p.b][p.a] = (wins[p.b][p.a] ?? 0) + 0.5; }
    }
  }
  return wins;
}
export function bradleyTerryRanking(targets = [], { resamples = 100, seed = 0x7123 } = {}) {
  const list = (Array.isArray(targets) ? targets : []).filter((t) => t && t.key && Array.isArray(t.probes) && t.probes.length);
  if (list.length < 2) return { ranking: [], groups: [] };
  const keys = list.map((t) => t.key);
  const byKey = new Map(list.map((t) => [t.key, t]));
  const probeKeys = [...new Set(list.flatMap((t) => t.probes.map((p) => `${p.suite ?? ''}::${p.case ?? p.label ?? ''}`)))];
  const scoreOf = (t, pk) => { const p = t.probes.find((x) => `${x.suite ?? ''}::${x.case ?? x.label ?? ''}` === pk); return p && Number.isFinite(p.score) ? p.score : null; };
  const pairsFor = (sampleKeys) => {
    const pairs = [];
    for (const pk of sampleKeys) for (let i = 0; i < keys.length; i += 1) for (let j = i + 1; j < keys.length; j += 1) {
      const a = scoreOf(byKey.get(keys[i]), pk); const b = scoreOf(byKey.get(keys[j]), pk);
      if (a != null && b != null) pairs.push({ a: keys[i], b: keys[j], delta: a - b });
    }
    return pairs;
  };
  const basePairs = pairsFor(probeKeys);
  if (!basePairs.length) return { ranking: [], groups: [] };
  const baseElo = fitBT(keys, winMatrix(keys, basePairs));
  const rnd = mulberry(seed);
  const boot = Object.fromEntries(keys.map((k) => [k, []]));
  const rankSets = Object.fromEntries(keys.map((k) => [k, []]));
  for (let r = 0; r < resamples; r += 1) {
    const sample = Array.from({ length: probeKeys.length }, () => probeKeys[Math.floor(rnd() * probeKeys.length)]);
    const elo = fitBT(keys, winMatrix(keys, pairsFor(sample)));
    const sorted = keys.slice().sort((a, b) => elo[b] - elo[a]);
    for (const k of keys) { boot[k].push(elo[k]); rankSets[k].push(sorted.indexOf(k) + 1); }
  }
  const ranking = keys.map((k) => {
    const vals = boot[k].sort((a, b) => a - b);
    const q = (p) => vals[Math.max(0, Math.min(vals.length - 1, Math.floor(p * (vals.length - 1))))];
    const sortedByElo = keys.slice().sort((a, b) => baseElo[b] - baseElo[a]);
    return {
      key: k, label: byKey.get(k).label ?? k, elo: Math.round(baseElo[k] * 10) / 10,
      ci95: [Math.round(q(0.025) * 10) / 10, Math.round(q(0.975) * 10) / 10],
      rank: sortedByElo.indexOf(k) + 1,
      rankRange: [Math.min(...rankSets[k]), Math.max(...rankSets[k])],
    };
  }).sort((a, b) => b.elo - a.elo);
  // 显著分组：Elo CI 与组内领先者 CI 重叠的并入同组。
  const groups = [];
  for (const row of ranking) {
    const gi = groups.find((g) => g.some((x) => x.ci95[0] <= row.ci95[1] && row.ci95[0] <= x.ci95[1]));
    if (gi) gi.push(row); else groups.push([row]);
  }
  return { method: 'bradley-terry', elo: true, ranking, groups: groups.map((g) => g.map((x) => x.key)) };
}
