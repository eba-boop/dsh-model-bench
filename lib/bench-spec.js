/**
 * bench-spec v1 协议（P2）：冻结并公开评测 manifest，Ed25519 签名，支持离线校验与本地 grader 重判。
 * 包含：模型快照、API 参数、宿主/插件/口径版本、region、时间、样本数、题目/grader 哈希、
 * 逐题原始输出（脱敏后）、环境指纹。rejudge 只依赖 manifest 与本仓库代码，不调用任何模型。
 */
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { cpus, hostname, platform, arch, release } from 'node:os';
import { redactRun } from './redact.js';

export const BENCH_SPEC_VERSION = 'bench-spec-v1';

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
export function sha256Hex(text) { return createHash('sha256').update(text).digest('hex'); }
export function generateSigningKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { publicKey: publicKey.export({ type: 'spki', format: 'pem' }), privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}
export function envFingerprint(run = {}, env = process.env) {
  return {
    node: process.version, platform: platform(), arch: arch(), osRelease: release(), cpus: cpus().length,
    hostnameHash: sha256Hex(String(hostname())).slice(0, 16),
    region: env.DSH_REGION || run.hostInfo?.region || null,
    pluginVersion: run.pluginVersion ?? null, hostVersion: run.hostVersion ?? null,
  };
}

/** 生成未签名 manifest core（可签名）。run 可含 probes 或摘要。 */
export function buildManifest(run, { apiParams = {}, modelSnapshots = {}, env = process.env, rawOutputs = null } = {}) {
  const safe = redactRun(run);
  const outputs = {};
  for (const target of safe.targets ?? []) {
    for (const probe of target.probes ?? []) {
      if (!probe || probe.skipped) continue;
      const key = `${target.key}::${probe.suite ?? ''}::${probe.case ?? probe.label ?? ''}`;
      outputs[key] = {
        suite: probe.suite ?? null, case: probe.case ?? probe.label ?? null, score: probe.score ?? null,
        text: rawOutputs?.[key]?.text ?? probe.text ?? '', toolCalls: rawOutputs?.[key]?.toolCalls ?? probe.toolCalls ?? null,
        charsTruncated: probe.charsTruncated ?? 0,
        rawComplete: !(Number(probe.charsTruncated) > 0) && !rawOutputs?.[key]?.truncated,
      };
    }
  }
  const core = {
    specVersion: BENCH_SPEC_VERSION,
    runId: safe.id ?? null,
    createdAt: safe.createdAt ?? null, finishedAt: safe.finishedAt ?? null,
    modelSnapshots: modelSnapshots && Object.keys(modelSnapshots).length
      ? modelSnapshots
      : Object.fromEntries((safe.targets ?? []).map((t) => [t.key, { provider: t.provider, model: t.model, effort: t.effort ?? null, snapshot: t.modelSnapshot ?? null }])),
    apiParams: { effort: run.options?.effort ?? null, temperature: 0, warmup: run.options?.warmup ?? null, ...apiParams },
    versions: {
      plugin: safe.pluginVersion ?? null, host: safe.hostVersion ?? null,
      perfProfile: safe.perfProfile ?? null, capabilityProfile: safe.capabilityProfile ?? null, scoreProfile: safe.scoreProfile ?? null,
      suiteVersion: safe.suiteVersion ?? null, graderVersion: safe.graderVersion ?? null,
    },
    region: env.DSH_REGION || run.hostInfo?.region || null,
    samples: { counts: safe.counts ?? null, targets: (safe.targets ?? []).length, probes: Object.keys(outputs).length },
    seedList: safe.seedList ?? (run.options?.codeSeed ? [run.options.codeSeed] : null),
    promptSetHash: safe.promptSetHash ?? null,
    graderHashes: safe.graderHashes ?? {},
    questionHashes: safe.questionHashes ?? {},
    rawOutputs: outputs,
    envFingerprint: envFingerprint(safe, env),
    options: { suites: run.options?.suites ?? null, repeats: run.options?.repeats ?? null, stabilityRepeats: run.options?.stabilityRepeats ?? null, longContextChars: run.options?.longContextChars ?? null, codeSeed: run.options?.codeSeed ?? null, capabilitySamples: run.options?.capabilitySamples ?? null, pricing: run.options?.pricing ?? null },
  };
  return { ...core, manifestHash: sha256Hex(canonicalJson(core)) };
}

/** 给 manifest 加 Ed25519 签名（core 的 manifestHash 被签名）。 */
export function signManifest(manifest, privateKeyPem) {
  if (!manifest || !manifest.manifestHash) throw new Error('manifest missing manifestHash');
  const { manifestHash, signature: _ignored, ...core } = manifest;
  const hash = sha256Hex(canonicalJson(core));
  if (hash !== manifestHash) throw new Error('manifestHash does not match core');
  const signature = sign(null, Buffer.from(manifestHash), privateKeyPem).toString('base64');
  const publicKey = createPublicKey(privateKeyPem).export({ type: 'spki', format: 'pem' });
  return { ...manifest, signature: { alg: 'Ed25519', keyId: sha256Hex(publicKey).slice(0, 16), publicKey, signature } };
}

/** 离线校验：重新计算 manifestHash + 校验 Ed25519 签名。 */
export function verifyManifest(manifest, trustedPublicKeyPem = null) {
  if (!manifest || typeof manifest !== 'object') return { valid: false, reason: 'not an object' };
  const { manifestHash, signature, ...core } = manifest;
  const actualHash = sha256Hex(canonicalJson(core));
  if (actualHash !== manifestHash) return { valid: false, hashValid: false, signatureValid: false, reason: 'manifestHash mismatch (content tampered)' };
  if (!signature || signature.alg !== 'Ed25519' || !signature.publicKey) return { valid: false, hashValid: true, signatureValid: false, reason: 'missing signature' };
  const keyPem = trustedPublicKeyPem || signature.publicKey;
  try {
    const ok = verify(null, Buffer.from(manifestHash), keyPem, Buffer.from(signature.signature, 'base64'));
    return { valid: ok, hashValid: true, signatureValid: ok, reason: ok ? null : 'signature mismatch' };
  } catch (error) { return { valid: false, hashValid: true, signatureValid: false, reason: String(error?.message ?? error) }; }
}

/** 从 manifest 复算 graderHash 并与记录比对（用于离线重判前的完整性校验）。 */
export function checkGraderHashes(manifest, actualHashes = {}) {
  const mismatches = [];
  for (const [caseId, recorded] of Object.entries(manifest.graderHashes ?? {})) {
    if (actualHashes[caseId] && actualHashes[caseId] !== recorded) mismatches.push({ caseId, recorded, actual: actualHashes[caseId] });
  }
  return { ok: mismatches.length === 0, mismatches };
}
