import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/core/store';
import { scanRoot } from '../src/core/indexer';
import { autoBackup, backupDbBytes, listBackups, makeBackup, readBackup } from '../src/core/backup';
import { makeTree, tmpDir, WASM } from './helpers';

async function indexed(spec: Record<string, string | { content: string; mtime: string }>) {
  const root = path.join(tmpDir(), 'lib');
  fs.mkdirSync(root);
  makeTree(root, spec);
  const store = await Store.open(null, WASM);
  const r = store.addRoot(root, 'readonly');
  const res = await scanRoot(store, r);
  return { root, store, r, res };
}

describe('indexer', () => {
  it('indexes files, excludes system/temp files, suggests categories and fields, puts new files in the inbox', async () => {
    const { store, res } = await indexed({
      'RY26-0832/装车/DJI_0042.MP4': 'v',
      'Thumbs.db': 'x', 'desktop.ini': 'x', '~$报价.xlsx': 'x', 'a.tmp': 'x', '.hidden': 'x', '$RECYCLE.BIN/x.txt': 'x',
      'logo.png': Buffer.from('89504e470d0a1a0a0000000d4948445200000280000001e00806000000', 'hex').toString('latin1'),
    });
    expect(res.added).toBe(2);
    const [video] = store.query({ q: 'DJI' });
    expect(video.suggestedCategory).toBe('原始视频');
    expect(video.category).toBeNull();
    expect(video.status).toBe('inbox');
    expect(video.kind).toBe('video');
    const sugg = store.getSuggestions(video.id).map((s) => `${s.fieldName}=${s.value}`);
    expect(sugg).toEqual(['订单号=RY26-0832', '工序=装车']);
  });

  it('PNG dimensions are read from the header', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000280000001e00806000000', 'hex');
    const root = path.join(tmpDir(), 'lib');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'a.png'), png);
    const store = await Store.open(null, WASM);
    await scanRoot(store, store.addRoot(root, 'readonly'));
    const [f] = store.query({});
    expect([f.width, f.height]).toEqual([640, 480]);
  });

  it('detects changes, renames done outside the app (keeping tags) and deletions', async () => {
    const { root, store, r } = await indexed({ 'a.txt': 'aaa', 'b.txt': 'bbb', 'c.txt': 'ccc' });
    const a = store.query({ q: 'a.txt' })[0];
    store.addTags([a.id], ['沙特']);
    fs.renameSync(path.join(root, 'a.txt'), path.join(root, 'renamed.txt'));
    fs.unlinkSync(path.join(root, 'b.txt'));
    fs.writeFileSync(path.join(root, 'c.txt'), 'changed!');
    fs.writeFileSync(path.join(root, 'd.txt'), 'new');
    const res = await scanRoot(store, store.getRoot(r.id)!);
    expect([res.moved, res.removed, res.updated, res.added]).toEqual([1, 1, 1, 1]);
    const moved = store.getFile(a.id)!;
    expect(moved.name).toBe('renamed.txt');
    expect(moved.tags).toEqual(['沙特']);
  });

  it('watcher-style partial rescans only touch the given paths', async () => {
    const { root, store, r } = await indexed({ 'a.txt': 'a' });
    fs.writeFileSync(path.join(root, 'new.txt'), 'n');
    fs.mkdirSync(path.join(root, 'sub'));
    fs.writeFileSync(path.join(root, 'sub', 'x.txt'), 'x');
    const res = await scanRoot(store, store.getRoot(r.id)!, { paths: [path.join(root, 'new.txt'), path.join(root, 'sub')] });
    expect(res.added).toBe(2);
    fs.rmSync(path.join(root, 'sub'), { recursive: true });
    const res2 = await scanRoot(store, store.getRoot(r.id)!, { paths: [path.join(root, 'sub')] });
    expect(res2.removed).toBe(1);
  });

  it('an unplugged drive keeps its index and is marked offline', async () => {
    const { root, store, r } = await indexed({ 'a.mp4': 'a' });
    fs.renameSync(root, root + '-unplugged');
    const res = await scanRoot(store, store.getRoot(r.id)!);
    expect(res.online).toBe(false);
    expect(store.getRoot(r.id)!.online).toBe(false);
    const [f] = store.query({});
    expect(f.rootOnline).toBe(false);
    expect(f.path).toBe(path.join(root, 'a.mp4'));
    // Relocate (e.g. new drive letter).
    store.relocateRoot(r.id, root + '-unplugged');
    await scanRoot(store, store.getRoot(r.id)!);
    expect(store.query({})[0].path).toBe(path.join(root + '-unplugged', 'a.mp4'));
    expect(store.getRoot(r.id)!.online).toBe(true);
  });

  it('rejects overlapping folders', async () => {
    const { root, store } = await indexed({ 'a.txt': 'a' });
    expect(() => store.addRoot(path.join(root, 'sub'), 'managed')).toThrow('重叠');
    expect(() => store.addRoot(root, 'managed')).toThrow('已经关联');
  });
});

describe('search, filters, smart folders', () => {
  it('searches name, path, tags and custom fields; filters combine', async () => {
    const { store } = await indexed({
      'RY26-0832/装车/DJI_0042.MP4': { content: '1', mtime: '2026-11-28T10:00:00' },
      'RY26-0900/装车/DJI_0050.MP4': { content: '2', mtime: '2026-10-02T10:00:00' },
      '合同/销售合同.pdf': { content: '3', mtime: '2026-11-02T10:00:00' },
    });
    const all = store.query({});
    store.acceptSuggestedCategory(all.map((f) => f.id));
    store.acceptSuggestions(all.map((f) => f.id));
    const v42 = store.query({ q: '0042' })[0];
    store.addTags([v42.id], ['沙特']);
    const client = store.listFields().find((f) => f.name === '客户')!;
    store.setFieldValue([v42.id], client.id, '沙特阿拉伯ABC');

    expect(store.query({ q: '装车 沙特' }).map((f) => f.id)).toEqual([v42.id]);
    expect(store.query({ q: 'ABC' }).map((f) => f.id)).toEqual([v42.id]);
    expect(store.query({ q: '装车 11月' }).map((f) => f.id)).toEqual([v42.id]);
    expect(store.query({ q: 'RY26-0900' })).toHaveLength(1);
    expect(store.query({ category: '合同单据' })).toHaveLength(1);
    expect(store.query({ kind: 'video' })).toHaveLength(2);
    expect(store.query({ dateFrom: '2026-11-01', dateTo: '2026-11-30' })).toHaveLength(2);
    expect(store.query({ tags: ['沙特'] })).toHaveLength(1);
    const order = store.listFields().find((f) => f.name === '订单号')!;
    expect(store.query({ fieldFilters: [{ fieldId: order.id, op: 'eq', value: 'RY26-0832' }] })).toHaveLength(1);
    expect(store.query({ fieldFilters: [{ fieldId: order.id, op: 'empty' }] })).toHaveLength(1);
    expect(store.query({ sort: 'name_asc' }).map((f) => f.name)[0]).toBe('DJI_0042.MP4');

    const sid = store.saveSmartFolder('沙特装车', { q: '装车', tags: ['沙特'] });
    const sf = store.listSmartFolders().find((s) => s.id === sid)!;
    expect(store.query(sf.filter)).toHaveLength(1);
  });

  it('custom fields: create, batch fill, validate, usage count before delete', async () => {
    const { store } = await indexed({ 'a.mp4': 'a', 'b.mp4': 'b' });
    const ids = store.query({}).map((f) => f.id);
    const f = store.upsertField({ name: '货柜号', type: 'text', options: [], categories: ['原始视频'], required: false, patterns: ['([A-Z]{4}\\d{7})'], sort: 10 });
    store.setFieldValue(ids, f.id, 'MSCU1234567');
    expect(store.fieldUsage(f.id)).toBe(2);
    const n = store.upsertField({ name: '数量', type: 'number', options: [], categories: [], required: false, patterns: [], sort: 11 });
    expect(() => store.setFieldValue(ids, n.id, '很多')).toThrow('格式不对');
    expect(() => store.upsertField({ name: '货柜号', type: 'text', options: [], categories: [], required: false, patterns: [], sort: 1 })).toThrow('已经有');
    store.upsertField({ ...f, name: '柜号' });
    expect(store.getFile(ids[0])!.fields[String(f.id)]).toBe('MSCU1234567');
    store.deleteField(f.id);
    expect(store.getFile(ids[0])!.fields[String(f.id)]).toBeUndefined();
  });
});

describe('versions and duplicates in the store', () => {
  it('only the current version shows; set-current switches; history visible with allVersions', async () => {
    const { store } = await indexed({
      '合同.pdf': { content: '1', mtime: '2026-11-01T10:00:00' },
      '合同(1).pdf': { content: '2', mtime: '2026-11-02T10:00:00' },
      '合同(2).pdf': { content: '3', mtime: '2026-11-03T10:00:00' },
    });
    const [p] = store.versionProposals();
    expect(p.fileIds).toHaveLength(3);
    const gid = store.createVersionGroup(p.fileIds, p.name);
    expect(store.query({}).map((f) => f.name)).toEqual(['合同(2).pdf']);
    expect(store.query({})[0].versionCount).toBe(3);
    store.setCurrentVersion(gid, p.fileIds[1]);
    expect(store.query({}).map((f) => f.name)).toEqual(['合同(1).pdf']);
    expect(store.query({ allVersions: true })).toHaveLength(3);
    expect(store.getVersionGroup(gid)!.members.map((m) => m.versionNo)).toEqual([3, 2, 1]);
    expect(store.versionProposals()).toHaveLength(0);
    store.removeFromGroup(p.fileIds[0]);
    store.removeFromGroup(p.fileIds[2]);
    expect(store.getVersionGroup(gid)).toBeNull();
  });

  it('duplicates by fingerprint', async () => {
    const { store } = await indexed({ 'a/1.mp4': 'same', 'b/2.mp4': 'same', 'c.mp4': 'other' });
    const d = store.duplicates();
    expect(d).toHaveLength(1);
    expect(d[0].files).toHaveLength(2);
    expect(d[0].confirmed).toBe(false);
  });
});

describe('backup and restore', () => {
  it('round-trips the whole index through a single backup file', async () => {
    const { store } = await indexed({ 'a.mp4': 'a' });
    const [f] = store.query({});
    store.addTags([f.id], ['重要']);
    store.setConfig({ cloudDelayMs: 999 });
    const buf = makeBackup(store.export(), '0.1.0');
    const restored = await Store.open(null, WASM, backupDbBytes(readBackup(buf)));
    expect(restored.query({ tags: ['重要'] })).toHaveLength(1);
    expect(restored.getConfig().cloudDelayMs).toBe(999);
    expect(() => readBackup(Buffer.from('nope'))).toThrow('不是有效');
  });

  it('persists to disk atomically and reloads', async () => {
    const dir = tmpDir();
    const dbPath = path.join(dir, 'suku.db');
    const s = await Store.open(dbPath, WASM);
    s.saveSmartFolder('x', { q: 'y' });
    s.close();
    const s2 = await Store.open(dbPath, WASM);
    expect(s2.listSmartFolders()[0].name).toBe('x');
  });

  it('daily automatic backup keeps the newest 7', async () => {
    const dir = tmpDir();
    const bytes = () => new Uint8Array(Buffer.from('SQLite format 3\0fake'));
    const day = 24 * 3600 * 1000;
    const t0 = new Date('2026-12-01T09:00:00').getTime();
    let made = 0;
    for (let i = 0; i < 10; i++) if (autoBackup(dir, bytes, '0.1.0', { now: t0 + i * day })) made++;
    expect(made).toBe(10);
    expect(autoBackup(dir, bytes, '0.1.0', { now: t0 + 9 * day + 3600_000 })).toBeNull(); // not due yet
    const list = listBackups(dir);
    expect(list).toHaveLength(7);
    expect(list[0].name).toContain('20261210');
    expect(readBackup(fs.readFileSync(list[0].path)).format).toBe('suku-backup');
  });
});
