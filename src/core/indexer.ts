import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { classify } from './categories';
import { extractFieldSuggestions } from './fields';
import { extOf, isExcludedDir, isExcludedFile, kindOf } from './kinds';
import { imageSize, partialHash, walkRoot, type WalkEntry } from './scanner';
import type { RootRec, Store } from './store';

export interface ScanResult {
  rootId: number;
  online: boolean;
  added: number;
  updated: number;
  moved: number;
  removed: number;
  total: number;
  newIds: number[];
  /** v0.2: files whose content changed (size or modification time). */
  updatedIds: number[];
}

async function isOnline(p: string): Promise<boolean> {
  try {
    return (await fsp.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

interface Existing {
  id: number;
  path: string;
  size: number;
  mtime: number;
  hash: string | null;
}

/**
 * Reconcile the index of one root with the disk. With `paths` only those paths are checked
 * (watcher events); otherwise the whole folder is walked.
 */
export async function scanRoot(store: Store, root: RootRec, opts: { paths?: string[]; onProgress?: (n: number, phase: string) => void } = {}): Promise<ScanResult> {
  const res: ScanResult = { rootId: root.id, online: true, added: 0, updated: 0, moved: 0, removed: 0, total: 0, newIds: [], updatedIds: [] };
  if (!(await isOnline(root.path))) {
    // Removable drive unplugged / network share gone: keep the index, mark offline.
    store.updateRoot(root.id, { online: false });
    res.online = false;
    return res;
  }
  if (!root.online) store.updateRoot(root.id, { online: true });

  let seen: WalkEntry[];
  let scope: Existing[];
  const allExisting = store
    .all<{ id: number; path: string; size: number; mtime: number; hash_partial: string | null }>('SELECT id, path, size, mtime, hash_partial FROM files WHERE root_id = ?', [root.id])
    .map((r) => ({ id: Number(r.id), path: String(r.path), size: Number(r.size), mtime: Number(r.mtime), hash: r.hash_partial as string | null }));

  if (opts.paths) {
    seen = [];
    const set = new Set(opts.paths.map((p) => path.resolve(p)));
    for (const p of set) {
      const parts = path.relative(root.path, p).split(path.sep);
      if (parts.some((seg, i) => (i < parts.length - 1 ? isExcludedDir(seg) : false))) continue;
      try {
        const st = await fsp.stat(p);
        if (st.isFile() && !isExcludedFile(path.basename(p))) seen.push({ path: p, size: st.size, mtime: Math.round(st.mtimeMs) });
        if (st.isDirectory()) {
          seen.push(...(await walkRoot(p)));
          for (const e of allExisting) if (e.path.startsWith(p + path.sep)) set.add(e.path);
        }
      } catch {
        /* gone: handled below */
        for (const e of allExisting) if (e.path.startsWith(p + path.sep)) set.add(e.path);
      }
    }
    scope = allExisting.filter((e) => set.has(e.path));
  } else {
    seen = await walkRoot(root.path, (n) => opts.onProgress?.(n, 'walk'));
    scope = allExisting;
  }

  const byPath = new Map(scope.map((e) => [e.path, e]));
  const seenPaths = new Set(seen.map((s) => s.path));
  const vanished = scope.filter((e) => !seenPaths.has(e.path) && !fs.existsSync(e.path));
  const config = store.getConfig();
  const fields = store.listFields();
  const now = Date.now();

  const fresh: (WalkEntry & { hash: string | null })[] = [];
  let done = 0;
  for (const s of seen) {
    done++;
    if (done % 100 === 0) opts.onProgress?.(done, 'index');
    const ex = byPath.get(s.path);
    if (ex) {
      if (ex.size !== s.size || Math.abs(ex.mtime - s.mtime) > 1000) {
        let hash: string | null = null;
        try {
          hash = await partialHash(s.path, s.size);
        } catch {
          /* locked */
        }
        store.run("UPDATE files SET size = ?, mtime = ?, hash_partial = ?, hash_full = NULL, thumb = 'none', thumb_frames = 0, text_status = NULL WHERE id = ?", [s.size, s.mtime, hash, ex.id]);
        store.content?.remove([ex.id]);
        res.updated++;
        res.updatedIds.push(ex.id);
      }
      continue;
    }
    let hash: string | null = null;
    try {
      hash = await partialHash(s.path, s.size);
    } catch {
      /* unreadable now; fingerprint later */
    }
    fresh.push({ ...s, hash });
  }

  // Files that disappeared from one place and appeared in another (renamed outside 素库) keep their data.
  const vanishedAll = vanished.slice();
  const newIds: number[] = [];
  for (const f of fresh) {
    const idx = vanishedAll.findIndex((v) => v.hash && v.hash === f.hash && v.size === f.size);
    const rel = path.relative(root.path, f.path);
    if (idx >= 0) {
      const v = vanishedAll.splice(idx, 1)[0];
      store.run('UPDATE files SET path = ?, rel_path = ?, name = ?, mtime = ? WHERE id = ?', [f.path, rel, path.basename(f.path), f.mtime, v.id]);
      res.moved++;
      continue;
    }
    const name = path.basename(f.path);
    const kind = kindOf(name);
    const cls = classify(rel, config.categoryRules);
    let dims: { width: number; height: number } | null = null;
    if (kind === 'image') dims = await imageSize(f.path);
    store.run(
      `INSERT INTO files (root_id, path, rel_path, name, ext, kind, size, mtime, hash_partial, width, height, suggested_category, status, inbox_reason, original_name, added_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'inbox', '待确认类别', ?, ?)`,
      [root.id, f.path, rel, name, extOf(name), kind, f.size, f.mtime, f.hash, dims?.width ?? null, dims?.height ?? null, cls.category, name, now],
    );
    const id = store.lastId();
    newIds.push(id);
    const sugg = extractFieldSuggestions(rel, fields);
    if (sugg.length) store.setSuggestions(id, sugg);
    res.added++;
  }
  // Gone for good (deleted outside 素库): drop from the index.
  if (vanishedAll.length) {
    store.deleteFileRecords(vanishedAll.map((v) => v.id));
    res.removed = vanishedAll.length;
  }
  if (!opts.paths) store.updateRoot(root.id, { lastScan: now });
  res.total = Number(store.get<{ n: number }>('SELECT COUNT(*) AS n FROM files WHERE root_id = ?', [root.id])!.n);
  res.newIds = newIds;
  return res;
}
