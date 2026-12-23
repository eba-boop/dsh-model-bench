#!/usr/bin/env node
/**
 * 生成并签名 bench-spec v1 manifest：
 *   node scripts/bench-sign.mjs <run.json> --private-key key.pem --out manifest.json
 * 私钥不写入仓库；公钥随 manifest.signature.publicKey 一起发布便于第三方校验。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { buildManifest, signManifest } from '../lib/bench-spec.js';
const args = process.argv.slice(2);
if (!args[0]) { console.error('usage: bench-sign.mjs <run.json> --private-key <pem> --out <manifest.json>'); process.exit(2); }
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const privateKeyFile = opt('--private-key');
if (!privateKeyFile) { console.error('missing --private-key'); process.exit(2); }
const run = JSON.parse(readFileSync(args[0], 'utf8'));
const manifest = buildManifest(run, { apiParams: { source: 'bench-sign-cli' } });
const signed = signManifest(manifest, readFileSync(privateKeyFile, 'utf8'));
const out = opt('--out') || args[0].replace(/\.json$/i, '') + '.manifest.json';
writeFileSync(out, JSON.stringify(signed, null, 2));
console.log(JSON.stringify({ out, manifestHash: signed.manifestHash, keyId: signed.signature.keyId, specVersion: signed.specVersion }));
