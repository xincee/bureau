import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function tmpDir(prefix = 'suku-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Create files: { 'a/b.txt': 'content' | { content, mtime } } */
export function makeTree(root: string, spec: Record<string, string | { content: string; mtime: string }>) {
  for (const [rel, v] of Object.entries(spec)) {
    const p = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const content = typeof v === 'string' ? v : v.content;
    fs.writeFileSync(p, content);
    const mtime = typeof v === 'string' ? '2026-11-28T10:00:00' : v.mtime;
    const t = new Date(mtime);
    fs.utimesSync(p, t, t);
  }
}

/** Every file under dir → sha256 of its content (relative posix paths). */
export function listing(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p).split(path.sep).join('/')] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

export function dirs(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) {
        const p = path.join(d, e.name);
        out.push(path.relative(dir, p).split(path.sep).join('/'));
        walk(p);
      }
    }
  };
  walk(dir);
  return out.sort();
}

export const WASM = path.resolve('node_modules/sql.js/dist/sql-wasm.wasm');
