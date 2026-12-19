/** 运行记录落盘：<DSH_HOME>/model-bench/runs/<id>.json，原子写入，可带出目录直接分享。 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const SAFE_ID = /^[A-Za-z0-9._-]{1,80}$/;

export function benchPaths(env = process.env) {
  const home = env.DSH_HOME?.trim() ? resolve(env.DSH_HOME) : join(homedir(), '.dsh');
  const root = env.DSH_MODEL_BENCH_ROOT?.trim() ? resolve(env.DSH_MODEL_BENCH_ROOT) : join(home, 'model-bench');
  return { root, runs: join(root, 'runs'), index: join(root, 'index.json'), latest: join(root, 'latest.json') };
}

function atomicWrite(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
}

export class RunStore {
  constructor(env = process.env, { keepRuns = 40 } = {}) {
    this.paths = benchPaths(env);
    this.keepRuns = keepRuns;
    mkdirSync(this.paths.runs, { recursive: true });
  }

  save(run) {
    const file = this.fileOf(run.id);
    atomicWrite(file, JSON.stringify(run));
    const summary = toSummary(run);
    const index = this.list().filter((row) => row.id !== run.id);
    index.unshift(summary);
    const kept = index.slice(0, this.keepRuns);
    for (const dropped of index.slice(this.keepRuns)) { try { rmSync(this.fileOf(dropped.id), { force: true }); } catch { /* 已删除 */ } }
    atomicWrite(this.paths.index, JSON.stringify(kept, null, 1));
    atomicWrite(this.paths.latest, JSON.stringify({ id: run.id, at: new Date().toISOString() }));
    return summary;
  }

  fileOf(id) {
    if (!SAFE_ID.test(String(id))) throw new Error('非法的运行 id');
    return join(this.paths.runs, `${id}.json`);
  }

  list() {
    try {
      const rows = JSON.parse(readFileSync(this.paths.index, 'utf8'));
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  }

  load(id) {
    try {
      const run = JSON.parse(readFileSync(this.fileOf(id), 'utf8'));
      // 主机重启后残留的 running 记录不可能还在跑，标记为 interrupted 而不是假装修完。
      if (run.status === 'running') run.status = 'interrupted';
      return run;
    } catch {
      return null;
    }
  }

  remove(id) {
    try { rmSync(this.fileOf(id), { force: true }); } catch { /* 忽略 */ }
    atomicWrite(this.paths.index, JSON.stringify(this.list().filter((row) => row.id !== id), null, 1));
    return true;
  }
}

function toSummary(run) {
  return {
    id: run.id,
    createdAt: run.createdAt,
    finishedAt: run.finishedAt ?? null,
    status: run.status,
    options: run.options,
    targets: run.targets.map((target) => ({
      key: target.key,
      label: target.label,
      provider: target.provider,
      model: target.model,
      grade: target.grade ?? null,
      axes: target.axes ?? null,
      perf: target.perf ? { decodeTps: target.perf.decodeTps, prefillTTFT: target.perf.prefillTTFT, cache: target.perf.cache } : null,
      capability: target.capability ? { score: target.capability.score, cases: target.capability.cases, skipped: target.capability.skipped } : null,
      stability: target.stability ?? null,
      issues: target.issues ?? [],
    })),
    counts: run.counts,
    issues: run.issues ?? [],
  };
}

/** CSV 导出：一行一个探针，方便拉进表格软件比较。 */
export function toCsv(run) {
  const columns = ['target', 'suite', 'label', 'case', 'group', 'ok', 'score', 'note', 'ms', 'ttftMs', 'tps', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'finish', 'code', 'error', 'chunks', 'maxGapMs', 'text'];
  const rows = [columns];
  for (const target of run.targets) {
    for (const probe of target.probes ?? []) {
      rows.push([
        target.label, probe.suite ?? '', probe.label ?? probe.case ?? '', probe.case ?? '', probe.group ?? '',
        probe.ok === undefined ? '' : String(probe.ok), probe.score ?? '', probe.note ?? '',
        probe.ms ?? '', probe.ttftMs ?? '', probe.tps ?? '', probe.inputTokens ?? '', probe.outputTokens ?? '',
        probe.cacheReadTokens ?? '', probe.cacheWriteTokens ?? '', probe.reasoningTokens ?? '',
        probe.finish ?? '', probe.code ?? '', String(probe.error ?? '').replace(/\s+/g, ' '), probe.chunks ?? '', probe.maxGapMs ?? '',
        String(probe.text ?? '').replace(/\s+/g, ' ').slice(0, 400),
      ].map((cell) => `"${String(cell).replace(/"/g, '""')}"`));
    }
  }
  return rows.map((row) => row.join(',')).join('\r\n');
}
