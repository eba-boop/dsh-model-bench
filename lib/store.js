/** 运行记录落盘：<DSH_HOME>/model-bench/runs/<id>.json，原子写入，可带出目录直接分享。 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { redactRun } from './redact.js';
import { assessTrust } from './trust.js';

const SAFE_ID = /^[A-Za-z0-9._-]{1,80}$/;

/** run 文件结构版本：2 = 带 schemaVersion / retryOf / drift / security / longContext；旧文件按 1 读。 */
export const RUN_SCHEMA_VERSION = 2;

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
  constructor(env = process.env, { keepRuns = 40, logger = null } = {}) {
    this.paths = benchPaths(env);
    this.keepRuns = keepRuns;
    this.logger = logger;
    mkdirSync(this.paths.runs, { recursive: true });
    this.upgradeIndex();
    this.recoverInterrupted();
  }

  /**
   * 主机重启/进程退出后，索引里残留的 running / cancelling 记录已不可能在跑：
   * 构造时统一改写为 interrupted（索引与 run 文件同步），否则 UI 会永远显示「运行中」且删除按钮被禁用。
   */
  recoverInterrupted() {
    let rows;
    try { rows = JSON.parse(readFileSync(this.paths.index, 'utf8')); } catch { return; }
    if (!Array.isArray(rows)) return;
    let changed = false;
    const next = rows.map((row) => {
      if (!row || typeof row !== 'object') return row;
      if (row.status !== 'running' && row.status !== 'cancelling') return row;
      changed = true;
      try {
        const full = JSON.parse(readFileSync(this.fileOf(row.id), 'utf8'));
        if (full.status === 'running' || full.status === 'cancelling') {
          full.status = 'interrupted';
          atomicWrite(this.fileOf(row.id), JSON.stringify(full));
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') this.warn(`回收中断运行 ${row.id} 失败：${error?.message ?? error}`);
      }
      return { ...row, status: 'interrupted' };
    });
    if (changed) atomicWrite(this.paths.index, JSON.stringify(next, null, 1));
  }

  /** 可观测的告警：静默兜底（catch 吞错）至少把原因交给宿主日志/控制台。 */
  warn(message) {
    try { (this.logger ?? console)?.warn?.(`[dsh-model-bench] ${message}`); } catch { /* 日志不可用 */ }
  }

  /**
   * 旧版索引条目没有 perfProfile / target.effort：从完整运行文件补齐并写回，
   * 之后速度汇总只读摘要，不再反复解析完整 run（含全部探针）。
   * onlyRun 限定只补某一条（保存时调用），避免构造时的旧快照覆盖其它 run 刚写入的状态。
   */
  upgradeIndex({ onlyRun = null } = {}) {
    let rows;
    try { rows = JSON.parse(readFileSync(this.paths.index, 'utf8')); } catch (error) {
      // 首次运行还没有 index.json 属正常；其它读取/解析失败要留痕。
      if (error?.code !== 'ENOENT') this.warn(`读取历史索引失败：${error?.message ?? error}`);
      return;
    }
    if (!Array.isArray(rows)) return;
    let changed = false;
    const upgraded = rows.map((row) => {
      if (!row || typeof row !== 'object') return row;
      if (onlyRun && row.id !== onlyRun) return row;
      const missingRun = row.perfProfile === undefined || row.scoreProfile === undefined;
      const missingTargetEffort = Array.isArray(row.targets) && row.targets.some((t) => t && t.effort === undefined);
      const missingTargetMeta = Array.isArray(row.targets) && row.targets.some((t) => t && t.meta === undefined);
      const missingTrust = row.trust === undefined;
      if (!missingRun && !missingTargetEffort && !missingTargetMeta && !missingTrust) return row;
      try {
        const full = JSON.parse(readFileSync(this.fileOf(row.id), 'utf8'));
        const summary = toSummary(full);
        changed = true;
        return { ...summary, id: summary.id ?? row.id };
      } catch (error) {
        if (error?.code !== 'ENOENT') this.warn(`升级历史索引条目 ${row.id} 失败：${error?.message ?? error}`);
        return row; // 文件已不存在（被清理或手动删除）：保留条目原样，汇总时自然被过滤。
      }
    });
    if (changed) atomicWrite(this.paths.index, JSON.stringify(upgraded, null, 1));
  }

  save(run) {
    // 落盘前统一脱敏；privacyMode=summary-only 还会清掉探针原文与工具参数。内存里的 run 不被改写。
    const safe = redactRun(run);
    const file = this.fileOf(safe.id);
    atomicWrite(file, JSON.stringify(safe));
    const summary = toSummary(safe);
    // 先按 run 落盘，再补本 run 的索引条目：只改这一条，不覆盖其它 run 的状态。
    this.upgradeIndex({ onlyRun: safe.id });
    const index = this.list().filter((row) => row.id !== safe.id);
    index.unshift(summary);
    const kept = index.slice(0, this.keepRuns);
    for (const dropped of index.slice(this.keepRuns)) {
      try { rmSync(this.fileOf(dropped.id), { force: true }); } catch (error) {
        if (error?.code !== 'ENOENT') this.warn(`清理过期运行 ${dropped.id} 失败：${error?.message ?? error}`);
      }
    }
    atomicWrite(this.paths.index, JSON.stringify(kept, null, 1));
    atomicWrite(this.paths.latest, JSON.stringify({ id: safe.id, at: new Date().toISOString() }));
    return summary;
  }

  fileOf(id) {
    if (!SAFE_ID.test(String(id))) throw new Error('非法的运行 id');
    return join(this.paths.runs, `${id}.json`);
  }

  list() {
    try {
      const rows = JSON.parse(readFileSync(this.paths.index, 'utf8'));
      if (Array.isArray(rows)) return rows;
      this.warn('历史索引不是数组，已按空历史处理');
      return [];
    } catch (error) {
      // 索引不存在=没有历史（首次运行）；解析失败等才告警。
      if (error?.code !== 'ENOENT') this.warn(`读取历史索引失败：${error?.message ?? error}`);
      return [];
    }
  }

  load(id) {
    try {
      const run = JSON.parse(readFileSync(this.fileOf(id), 'utf8'));
      // 主机重启后残留的 running / cancelling 记录不可能还在跑，标记为 interrupted 而不是假装修完。
      if (run.status === 'running' || run.status === 'cancelling') run.status = 'interrupted';
      return run;
    } catch (error) {
      if (error?.code !== 'ENOENT') this.warn(`读取运行 ${id} 失败：${error?.message ?? error}`);
      return null;
    }
  }

  remove(id) {
    try { rmSync(this.fileOf(id), { force: true }); } catch (error) {
      if (error?.code !== 'ENOENT') this.warn(`删除运行 ${id} 失败：${error?.message ?? error}`);
    }
    atomicWrite(this.paths.index, JSON.stringify(this.list().filter((row) => row.id !== id), null, 1));
    return true;
  }

  /** 清空全部历史运行记录（保留目录结构与配置文件）；返回删除的运行数。 */
  clearAll() {
    let removed = 0;
    try {
      for (const name of readdirSync(this.paths.runs)) {
        if (!name.endsWith('.json')) continue;
        rmSync(join(this.paths.runs, name), { force: true });
        removed += 1;
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') this.warn(`清空历史运行失败：${error?.message ?? error}`);
    }
    atomicWrite(this.paths.index, JSON.stringify([], null, 1));
    return removed;
  }
}

function toSummary(run) {
  return {
    id: run.id,
    schemaVersion: run.schemaVersion ?? 1,
    createdAt: run.createdAt,
    finishedAt: run.finishedAt ?? null,
    status: run.status,
    retryOf: run.retryOf ?? null,
    resumeOf: run.resumeOf ?? null,
    baseRunId: run.baseRunId ?? null,
    retryAttempts: run.retryAttempts ?? 0,
    reusedProbes: run.reusedProbes ?? 0,
    newProbes: run.newProbes ?? 0,
    // 速度汇总凭摘要即可过滤：口径版本在每个 run 上，实际生效档位在每个目标上。
    perfProfile: run.perfProfile ?? null,
    // 评分口径版本：权重/综合公式/阈值变化后旧记录不参与新口径速度池与漂移比较；缺省按 legacy。
    scoreProfile: run.scoreProfile ?? 'legacy',
    // 能力用例口径版本与饱和题权重调整摘要：历史 run 的逐题 caseStats 凭摘要即可用于饱和判定。
    capabilityProfile: run.capabilityProfile ?? null,
    weightMode: run.weightMode ?? (run.options?.analysis?.saturationWeights ? 'adaptive' : 'fixed'),
    methodologyVersion: run.methodologyVersion ?? `${run.perfProfile ?? 'legacy'}/${run.capabilityProfile ?? 'legacy'}/${run.scoreProfile ?? 'legacy'}`,
    pluginVersion: run.pluginVersion ?? null,
    hostVersion: run.hostVersion ?? null,
    createdBy: run.createdBy ?? null,
    graderVersion: run.graderVersion ?? null,
    graderHashes: run.graderHashes ?? {},
    suiteVersion: run.suiteVersion ?? null,
    seedList: run.seedList ?? null,
    promptSetHash: run.promptSetHash ?? null,
    exploratory: run.exploratory === true,
    infra: run.infra ?? null,
    // P0 统一失败分类汇总 / 熔断快照：摘要与完整记录都能直接看到失败归因，不必加载探针。
    failureSummary: run.failureSummary ?? null,
    circuitBreaker: run.circuitBreaker ?? null,
    canary: run.canary ?? null,
    mirrorChatHash: run.mirrorChatHash ?? null,
    leaderboard: run.leaderboard ?? null,
    invalid: run.invalid === true,
    ...(run.invalidReason ? { invalidReason: run.invalidReason } : {}),
    // P0-4 可信度评估（结果页/历史列表直接用；旧索引缺省会由 upgradeIndex 补齐）。
    trust: run.trust ?? assessTrust(run),
    cost: run.cost ?? null,
    saturation: run.saturation ?? null,
    advanced: run.advanced ?? null,
    options: run.options,
    targets: run.targets.map((target) => ({
      key: target.key,
      label: target.label,
      provider: target.provider,
      model: target.model,
      status: target.status ?? null,
      effort: target.effort ?? null,
      // speedPoolKey 依赖声明档位与 defaultEffort 语义；摘要必须带上，否则历史池和当前目标的 key 会对不上。
      meta: target.meta ? {
        efforts: Array.isArray(target.meta.efforts) ? target.meta.efforts : [],
        defaultEffort: target.meta.defaultEffort ?? null,
      } : null,
      grade: target.grade ?? null,
      gradePending: target.gradePending === true,
      axes: target.axes ?? null,
      drift: target.drift ?? null,
      // 任务适配推荐（0–100 适配分 + 强项/短板 + 每任务维度贡献）与它用到的速度百分位；旧记录为 null。
      fit: target.fit ?? null,
      speedPercentiles: target.speedPercentiles ?? null,
      speedSource: target.speedSource ?? null,
      speedRatio: target.speedRatio ?? null,
      costPerSolved: target.costPerSolved ?? null,
      profiles: target.profiles ?? null,
      perf: target.perf ? {
        decodeTps: target.perf.decodeTps,
        prefillTTFT: target.perf.prefillTTFT,
        cache: target.perf.cache,
        // 摘要也带上这些派生指标，历史浏览/对比不必加载完整探针。
        itlP50Ms: target.perf.itlP50Ms ?? null,
        itlP95Ms: target.perf.itlP95Ms ?? null,
        cacheReuse: target.perf.cacheReuse ?? null,
        reasoning: target.perf.reasoning ?? null,
        ttftJitter: target.perf.ttftJitter ?? null,
        ttftUnstable: target.perf.ttftUnstable ?? false,
        longContext: target.perf.longContext ?? null,
        // P1：绝对指标的样本数、95% bootstrap 区间与离散度（摘要也要保留，历史对比才有区间可看）。
        samples: target.perf.samples ?? null,
        ci95: target.perf.ci95 ?? null,
        spread: target.perf.spread ?? null,
      } : null,
      capability: target.capability ? {
        score: target.capability.score,
        baseScore: target.capability.baseScore ?? null,
        desaturatedScore: target.capability.desaturatedScore ?? null,
        desaturatedDelta: target.capability.desaturatedDelta ?? null,
        cases: target.capability.cases,
        skipped: target.capability.skipped,
        variance: target.capability.variance ?? null,
        // P1：按难度分档（easy/mid/hard）的得分率与题数。
        byDifficulty: target.capability.byDifficulty ?? null,
        coverage: target.capability.coverage ?? null,
        scoredWeight: target.capability.scoredWeight ?? null,
        mandatoryWeight: target.capability.mandatoryWeight ?? null,
        invalid: target.capability.invalid === true,
        ci95: target.capability.ci95 ?? null,
        mdd: target.capability.mdd ?? null,
        ...(target.capability.invalidReason ? { invalidReason: target.capability.invalidReason } : {}),
        // 逐题采样分数（饱和题识别依据）：只含 id/group/scores，不含模型输出。
        caseStats: target.capability.caseStats ?? null,
      } : null,
      stability: target.stability ?? null,
      security: target.security ?? null,
      // 非预期截断（排除按设计触发 max-tokens 的 truncate 探针），供历史列表与报告直接读取。
      truncation: target.truncation ?? null,
      failureSummary: target.failureSummary ?? null,
      issues: target.issues ?? [],
    })),
    counts: run.counts,
    issues: run.issues ?? [],
  };
}

/**
 * CSV 单元格：引号转义（" -> ""）之外，文本以 = + - @ 或制表符/换行/回车开头时前置一个空格。
 * 只加引号挡不住 Excel / 表格软件把这类文本当公式执行（CSV 公式注入）；前置空格后 Excel 按纯文本处理。
 */
function csvCell(value) {
  let text = value === undefined || value === null ? '' : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r\n]/.test(text)) text = ` ${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** CSV 导出：一行一个探针，方便拉进表格软件比较。 */
export function toCsv(run) {
  const safe = redactRun(run);
  const columns = ['target', 'suite', 'label', 'case', 'group', 'ok', 'score', 'note', 'why', 'parts', 'difficulty', 'ms', 'ttftMs', 'tps', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'finish', 'code', 'error', 'chunks', 'maxGapMs', 'text'];
  const rows = [columns];
  for (const target of safe.targets) {
    for (const probe of target.probes ?? []) {
      rows.push([
        target.label, probe.suite ?? '', probe.label ?? probe.case ?? '', probe.case ?? '', probe.group ?? '',
        probe.ok === undefined ? '' : String(probe.ok), probe.score ?? '', probe.note ?? '', probe.why ?? probe.note ?? '',
        probe.parts && typeof probe.parts === 'object' ? JSON.stringify(probe.parts) : '', probe.difficulty ?? '',
        probe.ms ?? '', probe.ttftMs ?? '', probe.tps ?? '', probe.inputTokens ?? '', probe.outputTokens ?? '',
        probe.cacheReadTokens ?? '', probe.cacheWriteTokens ?? '', probe.reasoningTokens ?? '',
        probe.finish ?? '', probe.code ?? '', String(probe.error ?? '').replace(/\s+/g, ' '), probe.chunks ?? '', probe.maxGapMs ?? '',
        String(probe.text ?? '').replace(/\s+/g, ' ').slice(0, 400),
      ].map(csvCell));
    }
  }
  return rows.map((row) => row.join(',')).join('\r\n');
}
