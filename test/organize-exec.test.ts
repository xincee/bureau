import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/core/store';
import { scanRoot } from '../src/core/indexer';
import { buildPlan, runPlan, undoBatch } from '../src/core/service';
import { executePlan, undoLog, HISTORY_DIR } from '../src/core/organize';
import { dirs, listing, makeTree, tmpDir, WASM } from './helpers';

const SAMPLE = {
  'RY26-0832/装车/DJI_0042.MP4': { content: 'video-42', mtime: '2026-11-28T10:00:00' },
  'RY26-0832/装车/DJI_0043.MP4': { content: 'video-43', mtime: '2026-11-28T10:05:00' },
  'RY26-0832/锻造车间/DJI_0050.MP4': { content: 'video-50', mtime: '2026-11-29T09:00:00' },
  '报价方案.xlsx': { content: 'quote-1', mtime: '2026-11-20T09:00:00' },
  '报价方案最终版.xlsx': { content: 'quote-2', mtime: '2026-11-25T09:00:00' },
  '报价方案最终版2.xlsx': { content: 'quote-3', mtime: '2026-12-01T09:00:00' },
  '合同(1).pdf': { content: 'contract-2', mtime: '2026-11-26T09:00:00' },
  '合同.pdf': { content: 'contract-1', mtime: '2026-11-21T09:00:00' },
  '成品/TikTok/旋压特写.mp4': { content: 'social', mtime: '2026-12-01T12:00:00' },
  '剪辑/中东展会/展会.prproj': { content: 'project', mtime: '2026-11-30T12:00:00' },
  '剪辑/中东展会/素材/DJI_0100.MP4': { content: 'in-project', mtime: '2026-11-30T12:00:00' },
  '剪映/草稿1/draft_content.json': { content: '{}', mtime: '2026-11-30T12:00:00' },
  '剪映/草稿1/clip.mp4': { content: 'jy', mtime: '2026-11-30T12:00:00' },
  '正在用/客户报价单.xlsx': { content: 'locked', mtime: '2026-11-30T12:00:00' },
  '杂项/说明.txt': { content: 'note', mtime: '2026-11-30T12:00:00' },
};

async function setup() {
  const base = tmpDir();
  const root = path.join(base, '素材总库');
  const outside = path.join(base, '外面');
  fs.mkdirSync(root);
  makeTree(root, SAMPLE);
  makeTree(outside, { '别动.mp4': 'outside' });
  const store = await Store.open(null, WASM);
  const r = store.addRoot(root, 'managed');
  await scanRoot(store, r);
  // Confirm suggested categories and accept field suggestions for every file (what the user does in the inbox).
  const ids = store.query({ allVersions: true }).map((f) => f.id);
  store.acceptSuggestedCategory(ids);
  store.acceptSuggestions(ids);
  return { base, root, outside, store, rootId: r.id };
}

describe('organize: execute + undo round trip', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });

  it('organises, never deletes, skips locked/protected files, and undo restores everything exactly', async () => {
    const { store, root, outside, rootId } = ctx;
    const before = listing(root);
    const beforeDirs = dirs(root);
    const outsideBefore = listing(outside);

    // Confirm the proposed version groups.
    const proposals = store.versionProposals();
    expect(proposals.map((p) => p.name).sort()).toEqual(['合同', '报价方案']);
    for (const p of proposals) store.createVersionGroup(p.fileIds, p.name);

    const plan = await buildPlan(store, rootId);
    const reason = (rel: string) => plan.skipped.find((s) => s.path === path.join(root, rel))?.reason ?? '';
    expect(reason('剪辑/中东展会/素材/DJI_0100.MP4')).toContain('剪辑工程文件夹受保护');
    expect(reason('剪映/草稿1/clip.mp4')).toContain('剪辑工程文件夹受保护');
    expect(reason('杂项/说明.txt')).toBe(''); // classified as 工作文件 by extension

    const lockedPath = path.join(root, '正在用/客户报价单.xlsx');
    const log = await runPlan(store, plan, { isLocked: async (p) => (p === lockedPath ? '文件正在被其他程序使用' : null) });
    expect(log.status).toBe('done');
    expect(log.skipped.find((s) => s.path === lockedPath)?.reason).toContain('正在被其他程序使用');

    const after = listing(root);
    // Same number of files, same contents (nothing deleted, nothing changed).
    expect(Object.keys(after)).toHaveLength(Object.keys(before).length);
    expect(Object.values(after).sort()).toEqual(Object.values(before).sort());
    // Untouched: locked, protected, outside root.
    expect(after['正在用/客户报价单.xlsx']).toBe(before['正在用/客户报价单.xlsx']);
    expect(after['剪辑/中东展会/素材/DJI_0100.MP4']).toBeDefined();
    expect(after['剪映/草稿1/clip.mp4']).toBeDefined();
    expect(listing(outside)).toEqual(outsideBefore);

    // Expected layout.
    expect(after['01原始视频/2026-11/装车/20261128_装车_RY26-0832_01.mp4']).toBe(before['RY26-0832/装车/DJI_0042.MP4']);
    expect(after['01原始视频/2026-11/装车/20261128_装车_RY26-0832_02.mp4']).toBe(before['RY26-0832/装车/DJI_0043.MP4']);
    expect(after['05工作文件/2026/报价方案_20261201_v3.xlsx']).toBe(before['报价方案最终版2.xlsx']);
    expect(after[`05工作文件/2026/${HISTORY_DIR}/报价方案_v1_20261120.xlsx`]).toBe(before['报价方案.xlsx']);
    expect(after[`05工作文件/2026/${HISTORY_DIR}/报价方案_v2_20261125.xlsx`]).toBe(before['报价方案最终版.xlsx']);
    expect(after['02社媒成品/TikTok/2026-12/TikTok_20261201_旋压特写.mp4']).toBe(before['成品/TikTok/旋压特写.mp4']);

    // Index follows the files; camera name still searchable.
    const f = store.query({ q: 'DJI_0042' });
    expect(f).toHaveLength(1);
    expect(f[0].name).toBe('20261128_装车_RY26-0832_01.mp4');
    expect(fs.existsSync(f[0].path)).toBe(true);

    // A second preview is a no-op (idempotent).
    const again = await buildPlan(store, rootId);
    expect(again.moves.map((m) => m.from)).toEqual([lockedPath]); // only the file that was in use

    // Undo.
    const undone = await undoBatch(store, log.batchId);
    expect(undone.status).toBe('undone');
    expect(listing(root)).toEqual(before);
    expect(dirs(root)).toEqual(beforeDirs);
    expect(listing(outside)).toEqual(outsideBefore);
    expect(store.query({ q: 'DJI_0042' })[0].path).toBe(path.join(root, 'RY26-0832/装车/DJI_0042.MP4'));
    await expect(undoBatch(store, log.batchId)).rejects.toThrow('已经撤销');
  });

  it('skips files whose rename fails (in use on Windows) and never overwrites an existing target', async () => {
    const { store, root, rootId } = ctx;
    const plan = await buildPlan(store, rootId);
    expect(plan.moves.length).toBeGreaterThan(3);
    const [m0, m1] = plan.moves;
    // Someone creates a file at the target after the preview.
    fs.mkdirSync(path.dirname(m1.to), { recursive: true });
    fs.writeFileSync(m1.to, 'intruder');
    const before = listing(root);
    const log = await executePlan(plan, {
      isLocked: async () => null,
      rename: async (a, b) => {
        if (a === m0.from) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        await fs.promises.rename(a, b);
      },
    });
    expect(log.skipped.find((s) => s.fileId === m0.fileId)?.reason).toContain('正在被其他程序使用');
    expect(log.skipped.find((s) => s.fileId === m1.fileId)?.reason).toContain('未覆盖');
    expect(fs.readFileSync(m1.to, 'utf8')).toBe('intruder');
    expect(fs.existsSync(m0.from)).toBe(true);
    expect(Object.values(listing(root)).sort()).toEqual(Object.values(before).sort());
    const undone = await undoLog(log);
    expect(undone.status).toBe('undone');
    expect(listing(root)).toEqual(before);
  });

  it('undo refuses to clobber: a modified or replaced file is left alone and reported', async () => {
    const { store, root, rootId } = ctx;
    const plan = await buildPlan(store, rootId);
    const log = await runPlan(store, plan, { isLocked: async () => null });
    const [e0, e1] = log.entries;
    fs.appendFileSync(e0.to, 'edited after organising');
    fs.writeFileSync(e1.from, 'new file at the old place');
    const res = await undoBatch(store, log.batchId);
    expect(res.status).toBe('undo-partial');
    expect(res.undo!.skipped.map((s) => s.path).sort()).toEqual([e0.to, e1.to].sort());
    expect(fs.readFileSync(e1.from, 'utf8')).toBe('new file at the old place');
    expect(fs.existsSync(e0.to) && fs.existsSync(e1.to)).toBe(true);
  });

  it('files missing required fields stay in the inbox with a reason', async () => {
    const { store, rootId } = ctx;
    const field = store.listFields().find((f) => f.name === '对方')!;
    store.upsertField({ ...field, required: true });
    const contracts = store.query({ category: '合同单据', allVersions: true });
    store.refreshInbox(contracts.map((c) => c.id));
    expect(store.query({ view: 'inbox', category: '合同单据', allVersions: true }).length).toBe(contracts.length);
    const plan = await buildPlan(store, rootId);
    for (const c of contracts) expect(plan.skipped.find((s) => s.fileId === c.id)?.reason).toContain('必填字段未填：对方');
    store.setFieldValue(contracts.map((c) => c.id), field.id, '某某贸易');
    expect(store.query({ view: 'inbox', category: '合同单据', allVersions: true })).toHaveLength(0);
    const plan2 = await buildPlan(store, rootId);
    const target = plan2.moves.find((m) => m.fileId === contracts[0].id)!.to;
    expect(target).toContain(path.join('04合同单据', '某某贸易'));
  });

  it('a version mark (已签署) is appended to the contract name via {状态}', async () => {
    const { store, rootId } = ctx;
    const [p] = store.versionProposals().filter((x) => x.name === '合同');
    store.createVersionGroup(p.fileIds, p.name);
    const current = p.fileIds[p.fileIds.length - 1];
    store.setVersionMeta(current, { mark: '已签署' });
    const plan = await buildPlan(store, rootId);
    expect(path.basename(plan.moves.find((m) => m.fileId === current)!.to)).toBe('合同_20261126_v2_已签署.pdf');
  });

  it('read-only roots are never modified', async () => {
    const { store, rootId, root } = ctx;
    store.updateRoot(rootId, { mode: 'readonly' });
    const plan = await buildPlan(store, rootId);
    expect(plan.moves).toHaveLength(0);
    await expect(runPlan(store, plan)).rejects.toThrow('托管');
    expect(Object.keys(listing(root))).toContain('RY26-0832/装车/DJI_0042.MP4');
  });
});
