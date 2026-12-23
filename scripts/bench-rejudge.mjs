#!/usr/bin/env node
/** 离线重判 CLI：node scripts/bench-rejudge.mjs <manifest.json> [--pubkey key.pem] */
import { readFileSync } from 'node:fs';
import { rejudgeManifest } from '../lib/rejudge.js';
const file = process.argv[2];
if (!file) { console.error('usage: bench-rejudge.mjs <manifest.json> [--pubkey key.pem]'); process.exit(2); }
const pubIndex = process.argv.indexOf('--pubkey');
const publicKeyPem = pubIndex > 0 ? readFileSync(process.argv[pubIndex + 1], 'utf8') : null;
const manifest = JSON.parse(readFileSync(file, 'utf8'));
rejudgeManifest(manifest, { publicKeyPem }).then((report) => {
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}).catch((error) => { console.error(String(error?.message ?? error)); process.exit(1); });
