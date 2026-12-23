/** 离线重判：校验 manifest 哈希/签名/graderHash，然后用本地 grader 重跑 capability 探针并对比分数。 */
import { capabilityCases } from './cases.js';
import { judge } from './suites/capability.js';
import { verifyManifest, checkGraderHashes } from './bench-spec.js';
import { securityCases } from './suites/security.js';

export async function rejudgeManifest(manifest, { publicKeyPem = null, tolerance = 1e-6 } = {}) {
  const verification = verifyManifest(manifest, publicKeyPem);
  if (!verification.valid) return { ok: false, stage: 'verify', reason: verification.reason, verification };
  const seed = manifest.options?.codeSeed ?? 20261220;
  const longContextChars = manifest.options?.longContextChars ?? 24000;
  const cases = capabilityCases({ longContextChars, codeSeed: seed });
  const actualHashes = Object.fromEntries(cases.map((c) => [c.id, c.graderHash]));
  const hashCheck = checkGraderHashes(manifest, actualHashes);
  if (!hashCheck.ok) return { ok: false, stage: 'graderHash', reason: 'grader hash mismatch', mismatches: hashCheck.mismatches, verification };
  const results = [];
  const secCases = new Map(securityCases().map((c) => [c.id, c]));
  for (const [key, out] of Object.entries(manifest.rawOutputs ?? {})) {
    if (out?.suite === 'security') {
      const def = secCases.get(out.case);
      if (!def) { results.push({ key, case: out.case, status: 'unjudgeable', reason: 'security grader not found' }); continue; }
      if (out.rawComplete === false) { results.push({ key, case: out.case, status: 'unjudgeable', reason: 'raw output truncated in manifest', recorded: out.score ?? null }); continue; }
      let verdict; try { verdict = def.grade(out.text ?? ''); } catch (error) { verdict = { score: 0, note: String(error?.message ?? error) }; }
      const rescored = verdict.score == null ? null : Math.round(verdict.score * 1000) / 1000;
      const recorded = out.score == null ? null : Math.round(out.score * 1000) / 1000;
      const match = rescored === recorded || (rescored != null && recorded != null && Math.abs(rescored - recorded) <= tolerance);
      results.push({ key, case: out.case, suite: 'security', recorded, rescored, match });
      continue;
    }
    if (out?.suite !== 'capability') continue;
    const def = cases.find((c) => c.id === out.case);
    if (!def || def.kind === 'tool-loop') { results.push({ key, case: out.case, status: 'unjudgeable', reason: 'tool-loop 需要多轮原始消息，manifest 仅存最终输出' }); continue; }
    if (out.rawComplete === false) { results.push({ key, case: out.case, status: 'unjudgeable', reason: 'raw output truncated in manifest', recorded: out.score ?? null }); continue; }
    let verdict;
    try { verdict = await judge(def, { text: out.text ?? '', toolCalls: out.toolCalls ?? [] }, { ok: true }); } catch (error) { verdict = { score: 0, note: `rejudge error ${error?.message}` }; }
    const rescored = verdict.score == null ? null : Math.round(verdict.score * 1000) / 1000;
    const recorded = out.score == null ? null : Math.round(out.score * 1000) / 1000;
    const match = rescored === recorded || (rescored != null && recorded != null && Math.abs(rescored - recorded) <= tolerance);
    results.push({ key, case: out.case, recorded, rescored, match });
  }
  const matched = results.filter((r) => r.match).length;
  const mismatched = results.filter((r) => r.match === false).length;
  return {
    ok: mismatched === 0, verification, graderHashes: actualHashes,
    total: results.length, matched, mismatched,
    unjudgeable: results.filter((r) => r.status === 'unjudgeable').length, results,
  };
}
