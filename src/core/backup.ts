import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export interface BackupFile {
  format: 'suku-backup';
  version: 1;
  createdAt: number;
  app: string;
  /** SQLite database (index, tags, fields, versions, smart folders, settings, organize logs), base64. */
  db: string;
}

export function makeBackup(dbBytes: Uint8Array, appVersion: string): Buffer {
  const payload: BackupFile = { format: 'suku-backup', version: 1, createdAt: Date.now(), app: appVersion, db: Buffer.from(dbBytes).toString('base64') };
  return zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
}

export function readBackup(buf: Buffer): BackupFile {
  let json: string;
  try {
    json = zlib.gunzipSync(buf).toString('utf8');
  } catch {
    throw new Error('不是有效的素库备份文件（无法解压）');
  }
  let data: BackupFile;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('备份文件已损坏');
  }
  if (data?.format !== 'suku-backup' || !data.db) throw new Error('不是素库备份文件');
  const bytes = Buffer.from(data.db, 'base64');
  if (bytes.subarray(0, 15).toString('ascii') !== 'SQLite format 3') throw new Error('备份里的数据库已损坏');
  return data;
}

export function backupDbBytes(b: BackupFile): Uint8Array {
  return new Uint8Array(Buffer.from(b.db, 'base64'));
}

export function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Daily automatic backup into dir; keeps the newest `keep` files. Returns the new file or null if not due. */
export function autoBackup(dir: string, dbBytes: () => Uint8Array, appVersion: string, opts: { lastAt?: number; now?: number; keep?: number; force?: boolean } = {}): string | null {
  const now = opts.now ?? Date.now();
  const keep = opts.keep ?? 7;
  fs.mkdirSync(dir, { recursive: true });
  const existing = listBackups(dir);
  const last = Math.max(opts.lastAt ?? 0, existing[0]?.at ?? 0);
  if (!opts.force && now - last < 20 * 3600 * 1000) return null;
  const file = path.join(dir, `素库自动备份-${stamp(new Date(now))}.sukubak`);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, makeBackup(dbBytes(), appVersion));
  fs.renameSync(tmp, file);
  // Rotation only ever removes our own automatic backup files in our own folder.
  const all = listBackups(dir);
  for (const old of all.slice(keep)) fs.unlinkSync(old.path);
  return file;
}

function stampTime(name: string): number {
  const m = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(name);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : 0;
}

export function listBackups(dir: string): { path: string; name: string; mtime: number; at: number; size: number }[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => n.startsWith('素库自动备份-') && n.endsWith('.sukubak'))
    .map((n) => {
      const st = fs.statSync(path.join(dir, n));
      return { path: path.join(dir, n), name: n, mtime: st.mtimeMs, at: stampTime(n) || st.mtimeMs, size: st.size };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}
