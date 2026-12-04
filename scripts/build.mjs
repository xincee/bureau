import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const nm = path.join(root, 'node_modules');
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'renderer'), { recursive: true });
const prod = process.env.NODE_ENV !== 'development';
// Theme used until the user picks one (see src/core/theme.ts). The themed edition is built with SUKU_DEFAULT_THEME=hazard-dark.
const THEMES = ['standard', 'hazard-dark', 'hazard-light'];
const defaultTheme = process.env.SUKU_DEFAULT_THEME || 'standard';
if (!THEMES.includes(defaultTheme)) throw new Error(`SUKU_DEFAULT_THEME must be one of ${THEMES.join(', ')}`);
const themeDefine = { 'process.env.SUKU_DEFAULT_THEME': JSON.stringify(defaultTheme) };
const metas = [];

const run = async (opts) => {
  const r = await build({ ...opts, metafile: true, logLevel: 'warning' });
  metas.push(r.metafile);
};

await run({
  entryPoints: [path.join(root, 'src/main/main.ts')],
  outfile: path.join(dist, 'main.js'),
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], sourcemap: false, minify: false,
  define: themeDefine,
});
await run({
  entryPoints: [path.join(root, 'src/main/preload.ts')],
  outfile: path.join(dist, 'preload.js'),
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'],
});
await run({
  entryPoints: [path.join(root, 'src/renderer/index.tsx')],
  outfile: path.join(dist, 'renderer/app.js'),
  bundle: true, platform: 'browser', format: 'iife', target: 'chrome130', jsx: 'automatic', minify: prod,
  define: { 'process.env.NODE_ENV': JSON.stringify(prod ? 'production' : 'development'), ...themeDefine },
});
await run({
  entryPoints: [path.join(root, 'src/renderer/quick.tsx')],
  outfile: path.join(dist, 'renderer/quick.js'),
  bundle: true, platform: 'browser', format: 'iife', target: 'chrome130', jsx: 'automatic', minify: prod,
  define: { 'process.env.NODE_ENV': JSON.stringify(prod ? 'production' : 'development'), ...themeDefine },
});
// v0.2: hidden low-priority window for PDF text / OCR.
await run({
  entryPoints: [path.join(root, 'src/ocr/ocr.ts')],
  outfile: path.join(dist, 'renderer/ocr.js'),
  bundle: true, platform: 'browser', format: 'iife', target: 'chrome130', minify: prod,
  define: { 'process.env.NODE_ENV': JSON.stringify(prod ? 'production' : 'development') },
});
fs.copyFileSync(path.join(root, 'src/renderer/index.html'), path.join(dist, 'renderer/index.html'));
fs.copyFileSync(path.join(root, 'src/renderer/quick.html'), path.join(dist, 'renderer/quick.html'));
fs.copyFileSync(path.join(root, 'src/renderer/styles.css'), path.join(dist, 'renderer/styles.css'));
fs.copyFileSync(path.join(root, 'src/renderer/knowledge.css'), path.join(dist, 'renderer/knowledge.css'));
if (fs.existsSync(path.join(root, 'src/renderer/v5.css'))) {
  fs.copyFileSync(path.join(root, 'src/renderer/v5.css'), path.join(dist, 'renderer/v5.css'));
}
// Hazard themes: stylesheet, hexagon grid tiles, bundled fonts with their licence files.
fs.cpSync(path.join(root, 'src/renderer/theme'), path.join(dist, 'renderer/theme'), { recursive: true });
fs.copyFileSync(path.join(root, 'src/ocr/ocr.html'), path.join(dist, 'renderer/ocr.html'));
fs.copyFileSync(path.join(nm, 'sql.js/dist/sql-wasm.wasm'), path.join(dist, 'sql-wasm.wasm'));

// ---- vendor assets served as static files (OCR engine, language data, PDF engine)
const vendor = path.join(dist, 'renderer/vendor');
const copy = (from, to) => {
  fs.mkdirSync(path.dirname(path.join(vendor, to)), { recursive: true });
  fs.cpSync(path.join(nm, from), path.join(vendor, to), { recursive: true });
};
copy('tesseract.js/dist/worker.min.js', 'tesseract/worker.min.js');
// One core build only: SIMD + LSTM (all Electron 45 / Chromium builds support WASM SIMD).
copy('tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract/tesseract-core-simd-lstm.wasm.js');
copy('@tesseract.js-data/chi_sim/4.0.0_best_int/chi_sim.traineddata.gz', 'tessdata/chi_sim.traineddata.gz');
copy('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'tessdata/eng.traineddata.gz');
copy('pdfjs-dist/build/pdf.min.mjs', 'pdfjs/pdf.min.mjs');
copy('pdfjs-dist/build/pdf.worker.min.mjs', 'pdfjs/pdf.worker.min.mjs');
copy('pdfjs-dist/cmaps', 'pdfjs/cmaps');
for (const f of fs.readdirSync(path.join(nm, 'pdfjs-dist/standard_fonts'))) {
  // Foxit (BSD) fonts only; the Liberation fonts (GPL + font exception) are left out on purpose.
  if (/^Foxit.*\.pfb$|^LICENSE_FOXIT$/.test(f)) copy(`pdfjs-dist/standard_fonts/${f}`, `pdfjs/standard_fonts/${f}`);
}
for (const f of ['jbig2.wasm', 'openjpeg.wasm', 'qcms_bg.wasm', 'LICENSE_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_JBIG2', 'LICENSE_PDFJS_OPENJPEG', 'LICENSE_PDFJS_QCMS', 'LICENSE_QCMS']) {
  copy(`pdfjs-dist/wasm/${f}`, `pdfjs/wasm/${f}`);
}

// ---- third-party licence notices for everything shipped
const pkgs = new Set();
for (const m of metas) {
  for (const inputRaw of Object.keys(m.inputs)) {
    const input = inputRaw.replaceAll('\\', '/');
    // Package directory relative to node_modules (nested copies included).
    const all = [...input.matchAll(/node_modules\/((?:@[^/]+\/)?[^/]+)\//g)];
    if (all.length) {
      const last = all[all.length - 1];
      pkgs.add(input.slice(input.indexOf('node_modules/') + 'node_modules/'.length, last.index + last[0].length - 1));
    }
  }
}
for (const p of ['sql.js', 'tesseract.js', 'tesseract.js-core', '@tesseract.js-data/chi_sim', '@tesseract.js-data/eng', 'pdfjs-dist']) pkgs.add(p);
const findLicense = (dir) => fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
const sections = [];
for (const p of [...pkgs].sort()) {
  const dir = path.join(nm, p);
  const name = p.split('/node_modules/').pop();
  const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const lf = findLicense(dir);
  let text = lf ? fs.readFileSync(path.join(dir, lf), 'utf8').trim() : '';
  if (!text && /^@tesseract\.js-data\//.test(name)) {
    text = 'Tesseract trained data (tessdata_best, integerized): Copyright Google / Tesseract OCR contributors, Apache License 2.0 (https://github.com/tesseract-ocr/tessdata_best). Packaging: MIT.';
  }
  if (!text) text = `License: ${pj.license ?? 'see package'} (no licence file in the package)`;
  sections.push(`==== ${name} ${pj.version} — ${pj.license ?? ''}\n${pj.homepage ? `${pj.homepage}\n` : ''}\n${text}\n`);
}
for (const [label, file] of [
  ['pdf.js wasm: jbig2 (PDFium)', 'pdfjs-dist/wasm/LICENSE_JBIG2'],
  ['pdf.js wasm: OpenJPEG', 'pdfjs-dist/wasm/LICENSE_OPENJPEG'],
  ['pdf.js wasm: qcms', 'pdfjs-dist/wasm/LICENSE_QCMS'],
  ['pdf.js standard fonts: Foxit', 'pdfjs-dist/standard_fonts/LICENSE_FOXIT'],
]) {
  sections.push(`==== ${label}\n\n${fs.readFileSync(path.join(nm, file), 'utf8').trim()}\n`);
}
const fontDir = path.join(root, 'src/renderer/theme/fonts');
sections.push(`==== Noto Serif SC Black, subset (renderer/theme/fonts/NotoSerifSC-Black.subset.woff2) — OFL-1.1
(c) 2017-2024 Adobe (http://www.adobe.com/). Subset of the original font; see renderer/theme/fonts/FONTS.txt.

${fs.readFileSync(path.join(fontDir, 'OFL-NotoSerifSC.txt'), 'utf8').trim()}
`);
sections.push(`==== JetBrains Mono (renderer/theme/fonts/JetBrainsMono-Regular.woff2, JetBrainsMono-Bold.woff2) — OFL-1.1

${fs.readFileSync(path.join(fontDir, 'OFL-JetBrainsMono.txt'), 'utf8').trim()}
`);
sections.push(`==== tesseract.js worker bundle (vendor/tesseract/worker.min.js)
Prebuilt by the tesseract.js project; it contains: buffer (MIT, Feross Aboukhadijeh), ieee754 (BSD-3-Clause, Feross Aboukhadijeh),
regenerator-runtime (MIT, Facebook), zlib.js (MIT, imaya), wasm-feature-detect (Apache-2.0, Google), idb-keyval (Apache-2.0, Jake Archibald),
bmp-js (MIT, shaozilee), is-url (MIT, segmentio).
`);
sections.push(`==== Tesseract OCR trained data (vendor/tessdata/chi_sim, eng — tessdata_best, integerized)
Copyright Google LLC and the Tesseract OCR contributors. Licensed under the Apache License, Version 2.0
(https://github.com/tesseract-ocr/tessdata_best/blob/main/LICENSE). The full Apache-2.0 text is reproduced in the tesseract.js section above.
`);
const header = `素库 第三方组件许可声明 / Third-party licences\n\n素库 bundles the following open-source components (MIT / Apache-2.0 / BSD / ISC and similar permissive licences).\nTheir licence texts are reproduced below as the licences require.\n\n`;
fs.writeFileSync(path.join(dist, 'THIRD-PARTY-LICENSES.txt'), header + sections.join('\n'), 'utf8');
console.log(`build ok (${pkgs.size} third-party packages${defaultTheme === 'standard' ? '' : `, default theme ${defaultTheme}`})`);
