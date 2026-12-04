import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/core/store';
import { scanRoot } from '../src/core/indexer';
import { makeTree, tmpDir, WASM } from './helpers';

async function lib(spec: Record<string, string>) {
  const root = path.join(tmpDir(), 'lib');
  fs.mkdirSync(root);
  makeTree(root, spec);
  const store = await Store.open(null, WASM);
  await scanRoot(store, store.addRoot(root, 'readonly'));
  const id = (n: string) => store.query({ allVersions: true }).find((f) => f.name === n)!.id;
  return { store, id };
}

describe('hierarchical tags and aliases', () => {
  it('"中东 > 沙特" builds the hierarchy; searching the parent includes children; aliases resolve', async () => {
    const { store, id } = await lib({ 'a.mp4': 'a', 'b.mp4': 'b', 'c.mp4': 'c', 'd.mp4': 'd' });
    store.addTags([id('a.mp4')], ['中东 > 沙特']);
    store.addTags([id('b.mp4')], ['中东 > 阿联酋']);
    store.addTags([id('c.mp4')], ['欧洲']);
    const ksa = store.resolveTag('沙特')!;
    store.updateTag(ksa.id, { aliases: ['KSA', 'Saudi', 'saudi', ''] });
    expect(store.listTags().find((t) => t.name === '沙特')!.aliases).toEqual(['KSA', 'Saudi']);

    const names = (rows: { name: string }[]) => rows.map((r) => r.name).sort();
    expect(names(store.query({ tags: ['中东'] }))).toEqual(['a.mp4', 'b.mp4']);
    expect(names(store.query({ tags: ['KSA'] }))).toEqual(['a.mp4']);
    expect(names(store.query({ q: 'saudi' }))).toEqual(['a.mp4']);
    expect(names(store.query({ q: '中东' }))).toEqual(['a.mp4', 'b.mp4']);

    // Adding an alias tags the canonical tag; no duplicate tag appears.
    store.addTags([id('d.mp4')], ['Saudi']);
    expect(store.getFile(id('d.mp4'))!.tags).toEqual(['沙特']);
    const tree = store.listTags();
    const me = tree.find((t) => t.name === '中东')!;
    expect(me.count).toBe(0);
    expect(me.total).toBe(3);
    expect(tree.find((t) => t.name === '沙特')!.path).toBe('中东 > 沙特');
  });

  it('structural parent tags are kept when their own files lose them; plain unused tags are pruned', async () => {
    const { store, id } = await lib({ 'a.mp4': 'a' });
    store.addTags([id('a.mp4')], ['中东 > 沙特', '临时']);
    store.removeTags([id('a.mp4')], ['沙特', '临时']);
    const names = store.listTags().map((t) => t.name);
    expect(names).toContain('中东');
    expect(names).toContain('沙特');
    expect(names).not.toContain('临时');
  });

  it('prevents cycles and alias clashes; merge folds a tag into another as an alias', async () => {
    const { store, id } = await lib({ 'a.mp4': 'a', 'b.mp4': 'b' });
    store.addTags([id('a.mp4')], ['中东 > 沙特']);
    store.addTags([id('b.mp4')], ['沙特阿拉伯']);
    const me = store.resolveTag('中东')!;
    const sa = store.resolveTag('沙特')!;
    expect(() => store.updateTag(me.id, { parentId: sa.id })).toThrow(/下级/);
    expect(() => store.updateTag(sa.id, { aliases: ['沙特阿拉伯'] })).toThrow(/合并/);
    store.mergeTags(store.resolveTag('沙特阿拉伯')!.id, sa.id);
    expect(store.getFile(id('b.mp4'))!.tags).toEqual(['沙特']);
    expect(store.resolveTag('沙特阿拉伯')!.name).toBe('沙特');
    expect(store.query({ tags: ['中东'] })).toHaveLength(2);
    store.deleteTag(me.id);
    expect(store.listTags().find((t) => t.name === '沙特')!.parentId).toBeNull();
    expect(store.getFile(id('a.mp4'))!.tags).toEqual(['沙特']);
  });
});

describe('unfinished views and metadata snapshots', () => {
  it('counts files without tags / category / required fields / reminder dates', async () => {
    const { store, id } = await lib({ '合同A.pdf': 'a', '合同B.pdf': 'b', 'v.mp4': 'v', 'x.txt': 'x' });
    store.setCategory([id('合同A.pdf'), id('合同B.pdf')], '合同单据');
    const due = store.listFields().find((f) => f.name === '到期日')!;
    store.setFieldValue([id('合同A.pdf')], due.id, '2027-01-15');
    store.addTags([id('v.mp4')], ['装车']);
    const party = store.listFields().find((f) => f.name === '对方')!;
    store.upsertField({ ...party, required: true });
    store.refreshInbox(store.query({ allVersions: true }).map((f) => f.id));
    const c = store.unfinishedCounts();
    expect(c.untagged).toBe(3);
    expect(c.uncategorized).toBe(2);
    expect(c['missing-required']).toBe(2);
    expect(c['missing-dates']).toBe(1);
    expect(store.query({ unfinished: 'missing-dates' }).map((f) => f.name)).toEqual(['合同B.pdf']);
    expect(store.query({ unfinished: 'untagged', category: null }).map((f) => f.name).sort()).toEqual(['x.txt']);
  });

  it('snapshot + restore puts category, tags and fields back exactly (triage undo)', async () => {
    const { store, id } = await lib({ 'a.mp4': 'a' });
    const f = id('a.mp4');
    store.addTags([f], ['旧标签']);
    const snap = store.snapshotMeta([f]);
    store.setCategory([f], '原始视频');
    store.addTags([f], ['好镜头']);
    store.removeTags([f], ['旧标签']);
    store.setFieldValue([f], store.listFields()[0].id, 'RY26-0001');
    store.restoreMeta(snap);
    const back = store.getFile(f)!;
    expect(back.category).toBeNull();
    expect(back.tags).toEqual(['旧标签']);
    expect(back.fields).toEqual({});
    expect(back.status).toBe('inbox');
  });
});
