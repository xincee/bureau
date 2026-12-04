// Demo material for the 知识库 module: a small 「岗位资料」 folder of a forged-wheel exporter (generic, no real names).
// The same data (scripts/kb-demo.json) feeds the unit tests, the E2E run and the screenshots.
// Usage: node scripts/make-kb-sample.mjs <targetDir>   → prints {"dir": "<targetDir>/岗位资料"}
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const demo = JSON.parse(fs.readFileSync(path.join(here, 'kb-demo.json'), 'utf8'));
const target = path.resolve(process.argv[2] || 'e2e-tmp/kb-sample');
const dir = path.join(target, demo.folder);
fs.rmSync(dir, { recursive: true, force: true });
for (const d of demo.docs) {
  const p = path.join(dir, ...d.path.split('/'));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, d.text);
  const t = new Date(d.mtime);
  fs.utimesSync(p, t, t);
}
console.log(JSON.stringify({ dir, files: demo.docs.length }));
