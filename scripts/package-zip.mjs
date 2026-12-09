// Wrap out/win-unpacked into release/文枢-v<ver>-win-x64.zip with a top-level folder and a Chinese README.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const ver = pkg.version;
const unpacked = path.join(root, 'out', 'win-unpacked');
if (!fs.existsSync(path.join(unpacked, '文枢.exe'))) throw new Error('out/win-unpacked/文枢.exe not found — run electron-builder first');
const stage = path.join(root, 'out', 'zip-stage');
// Optional edition label, e.g. SUKU_ZIP_LABEL=EVA版 → 文枢-v0.4.6-EVA版-win-x64.zip with a top-level folder of the same name,
// so two editions of one version neither overwrite each other's zip nor unpack into the same folder.
const label = (process.env.SUKU_ZIP_LABEL || '').replace(/[\\/:*?"<>|]/g, '').trim();
const folder = label ? `文枢-v${ver}-${label}` : `文枢-v${ver}`;
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
fs.cpSync(unpacked, path.join(stage, folder), { recursive: true });
const readme = fs.readFileSync(path.join(root, 'build', 'README-zip.txt'), 'utf8').replaceAll('文枢-v{{VERSION}}', folder).replaceAll('素库-v{{VERSION}}', folder).replaceAll('{{VERSION}}', ver);
// UTF-8 with BOM + CRLF so it opens cleanly in Windows Notepad.
fs.writeFileSync(path.join(stage, folder, '使用说明（先看这里）.txt'), '﻿' + readme.replace(/\r?\n/g, '\r\n'));
// Licence texts of the bundled open-source components (also inside the app as dist/THIRD-PARTY-LICENSES.txt).
const lic = path.join(root, 'dist', 'THIRD-PARTY-LICENSES.txt');
if (fs.existsSync(lic)) fs.writeFileSync(path.join(stage, folder, 'THIRD-PARTY-LICENSES.txt'), '﻿' + fs.readFileSync(lic, 'utf8').replace(/\r?\n/g, '\r\n'));
const outZip = path.join(root, 'release', `${folder}-win-x64.zip`);
fs.mkdirSync(path.dirname(outZip), { recursive: true });
fs.rmSync(outZip, { force: true });
function findPython() {
  for (const cmd of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
    try {
      execFileSync(cmd, ['--version'], { stdio: 'ignore' });
      return cmd;
    } catch { /* try next */ }
  }
  throw new Error('python / python3 not found');
}

// Python's zipfile marks non-ASCII names as UTF-8 (flag bit 11), which Windows Explorer understands.
execFileSync(findPython(), ['-I', '-c', `
import os, sys, zipfile
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for base, dirs, files in os.walk(src):
        dirs.sort()
        for f in sorted(files):
            p = os.path.join(base, f)
            z.write(p, os.path.relpath(p, src))
`, stage, outZip], { stdio: 'inherit' });
fs.rmSync(stage, { recursive: true, force: true });
console.log(outZip);
