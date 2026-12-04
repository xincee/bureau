// Only the v0.4 知识库 part of the E2E (quick to iterate on; the full run is e2e/smoke.mjs).
// Run via: node scripts/build.mjs && xvfb-run -a -s '-screen 0 1600x1000x24' node e2e/kb.mjs
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runV04 } from './v04.mjs';
import { themeShooter } from './theme.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runDir = path.join(appDir, 'e2e-tmp', 'run-kb');
const shots = path.join(appDir, 'release', process.env.SUKU_SHOTS_DIR || 'shots-v0.4');
fs.rmSync(runDir, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
};
// SUKU_THEME_SHOTS / SUKU_AB_CSS / SUKU_E2E_THEME work here as in the full run (see e2e/theme.mjs).
const shooter = themeShooter({ check });
await runV04({ electron, require, appDir, runDir, check, shotsDir: shots, shooter });
shooter.report();
const failed = results.filter((r) => !r.ok);
fs.writeFileSync(path.join(appDir, 'e2e-tmp', 'kb-results.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
