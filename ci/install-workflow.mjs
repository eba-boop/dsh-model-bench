#!/usr/bin/env node
// Install ci/test.yml as .github/workflows/test.yml (GitHub Actions).
// Pushing .github/workflows/* requires a token with the `workflow` scope; the maintenance token
// used for this repo does not have it, so the workflow lives in ci/ under version control and is
// enabled with this script (or by copying the file) once such a token is available.
//   node ci/install-workflow.mjs            # copy only
//   node ci/install-workflow.mjs --push     # copy, commit and push origin main
import { copyFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const src = join(here, 'test.yml');
const dst = join(root, '.github', 'workflows', 'test.yml');
mkdirSync(dirname(dst), { recursive: true });
copyFileSync(src, dst);
console.log(`installed: ${dst}`);
if (process.argv.includes('--push')) {
  const run = (args) => {
    const r = spawnSync('git', ['-C', root, ...args], { stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status ?? 1);
  };
  run(['add', '.github/workflows/test.yml']);
  run(['commit', '-m', 'ci: enable offline test workflow']);
  run(['push', 'origin', 'main']);
}