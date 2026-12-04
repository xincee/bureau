import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { isExcludedDir, isExcludedFile } from './kinds';

export const PARTIAL_CHUNK = 64 * 1024;

export interface WalkEntry {
  path: string;
  size: number;
  mtime: number;
}

/** Recursively list indexable files under root (system/temp files and folders excluded). */
export async function walkRoot(root: string, onProgress?: (count: number) => void): Promise<WalkEntry[]> {
  const out: WalkEntry[] = [];
  const stack = [path.resolve(root)];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!isExcludedDir(e.name)) stack.push(fp);
      } else if (e.isFile()) {
        if (isExcludedFile(e.name)) continue;
        try {
          const st = await fsp.stat(fp);
          out.push({ path: fp, size: st.size, mtime: Math.round(st.mtimeMs) });
          if (onProgress && out.length % 200 === 0) onProgress(out.length);
        } catch {
          /* vanished */
        }
      }
    }
  }
  return out;
}

/** Fast fingerprint: size + first 64 KB + last 64 KB. Used to spot duplicates and moved files. */
export async function partialHash(p: string, size?: number): Promise<string> {
  const fh = await fsp.open(p, 'r');
  try {
    const st = size ?? (await fh.stat()).size;
    const h = crypto.createHash('sha1');
    h.update(String(st));
    const first = Buffer.alloc(Math.min(PARTIAL_CHUNK, st));
    if (first.length) await fh.read(first, 0, first.length, 0);
    h.update(first);
    if (st > PARTIAL_CHUNK) {
      const lastLen = Math.min(PARTIAL_CHUNK, st - PARTIAL_CHUNK);
      const last = Buffer.alloc(lastLen);
      await fh.read(last, 0, lastLen, st - lastLen);
      h.update(last);
    }
    return h.digest('hex');
  } finally {
    await fh.close();
  }
}

/** Full content hash, only used to confirm duplicates. */
export function fullHash(p: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

/** Read width/height from PNG, JPEG, GIF, BMP or WebP headers without decoding. */
export async function imageSize(p: string): Promise<{ width: number; height: number } | null> {
  let fh: fsp.FileHandle | undefined;
  try {
    fh = await fsp.open(p, 'r');
    const buf = Buffer.alloc(256 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return imageSizeFromBuffer(buf.subarray(0, bytesRead));
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

export function imageSizeFromBuffer(b: Buffer): { width: number; height: number } | null {
  if (b.length < 24) return null;
  // PNG
  if (b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  // GIF
  if (b.toString('ascii', 0, 3) === 'GIF') return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  // BMP
  if (b.toString('ascii', 0, 2) === 'BM' && b.length >= 26) return { width: b.readInt32LE(18), height: Math.abs(b.readInt32LE(22)) };
  // WebP
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = b.toString('ascii', 12, 16);
    if (chunk === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
    if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const bits = b.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }
  // JPEG
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = b[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}
