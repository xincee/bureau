import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  addKbType, confirmDraft, confirmEntry, DEFAULT_KB_TYPES, deleteEntry, entriesForFile, getEntry, kbCounts, kbTypes, listEntries, relinkMissingSources, removeKbType, saveEntry, useLatestVersion,
} from '../src/core/knowledge';
import { findQuote } from '../src/core/kbsearch';
import { changeFile, demo, demoLibrary, seedDemo } from './kbhelpers';
import { tmpDir } from './helpers';

describe('knowledge entries', () => {
  it('demo data is consistent: every quoted snippet really is in its source file', () => {
    for (const e of demo.entries) {
      for (const s of e.sources) {
        const doc = demo.docs.find((d) => d.path.endsWith(`/${s.file}`));
        expect(doc, s.file).toBeTruthy();
        expect(findQuote(doc!.text, s.snippet), `${e.question} ← ${s.snippet}`).not.toBeNull();
      }
    }
    expect(new Set(demo.entries.map((e) => e.type))).toEqual(new Set(DEFAULT_KB_TYPES));
    expect(demo.entries.filter((e) => e.owner === 'personal')).toHaveLength(1);
  });

  it('creates an entry with type, owner (default 未定), tags and several sources with snippet and location', async () => {
    const lib = await demoLibrary();
    const flow = lib.file('出口订单流程.md');
    const check = lib.file('装柜与发货检查表.txt');
    const e = saveEntry(lib.store, {
      question: '  订单怎么走？ ', answer: '先报价 [1]\r\n再装柜 [2]', type: '流程', tags: ['出口流程', '出口流程', ' 装柜 '],
      sources: [{ fileId: flow.id, snippet: '收到询盘后当天回复', location: '一、询盘和报价' }, { fileId: check.id }, { fileId: check.id }],
    }, 1000);
    expect(e.question).toBe('订单怎么走？');
    expect(e.answer).toBe('先报价 [1]\n再装柜 [2]');
    expect(e.owner).toBe('unset');
    expect(e.status).toBe('active');
    expect(e.tags).toEqual(['出口流程', '装柜']);
    expect(e.sources.map((s) => [s.fileName, s.snippet, s.location, s.state])).toEqual([
      ['出口订单流程.md', '收到询盘后当天回复', '一、询盘和报价', 'ok'],
      ['装柜与发货检查表.txt', '', '', 'ok'],
    ]);
    expect(e.sources[0].filePath).toBe(flow.path);
    expect([e.createdAt, e.updatedAt, e.stale, e.missing]).toEqual([1000, 1000, false, false]);
    // Update: timestamps, owner, fewer sources.
    const u = saveEntry(lib.store, { id: e.id, question: '订单怎么走？', answer: 'x', type: '流程', owner: 'company', tags: [], sources: [{ id: e.sources[1].id, fileId: check.id, location: '第 3 条' }] }, 2000);
    expect([u.createdAt, u.updatedAt, u.owner, u.tags.length, u.sources.length, u.sources[0].location]).toEqual([1000, 2000, 'company', 0, 1, '第 3 条']);
    expect(() => saveEntry(lib.store, { question: '   ' })).toThrow('问题不能为空');
    expect(() => saveEntry(lib.store, { question: 'q', sources: [{ fileId: 99999 }] })).toThrow('已经不在库里');
    expect(() => saveEntry(lib.store, { id: 4242, question: 'q' })).toThrow('不存在');
    expect(listEntries(lib.store)).toHaveLength(1);
    deleteEntry(lib.store, e.id);
    expect(listEntries(lib.store)).toHaveLength(0);
    expect(lib.store.all('SELECT * FROM kb_sources')).toHaveLength(0);
  });

  it('types: six defaults, the user can add one, an unused one can be removed', async () => {
    const lib = await demoLibrary();
    expect(kbTypes(lib.store)).toEqual(['流程', '谁对接什么', '产品资料', '客户和供应商档案', '常见问答', '踩过的坑']);
    expect(addKbType(lib.store, ' 报关资料 ')).toHaveLength(7);
    expect(addKbType(lib.store, '报关资料')).toHaveLength(7);
    expect(() => addKbType(lib.store, '')).toThrow();
    // Saving an entry with a type that is not in the list adds it (e.g. after restoring a list from elsewhere).
    const e = saveEntry(lib.store, { question: 'q', type: '认证' });
    expect(kbTypes(lib.store)).toContain('认证');
    expect(() => removeKbType(lib.store, '认证')).toThrow('还有 1 条');
    deleteEntry(lib.store, e.id);
    expect(removeKbType(lib.store, '认证')).not.toContain('认证');
  });

  it('list: search (Chinese substrings, several words), filter by 类型 / 归属 / 标签, sort', async () => {
    const lib = await demoLibrary();
    seedDemo(lib);
    const names = (f: Parameters<typeof listEntries>[1]) => listEntries(lib.store, f).map((e) => e.question);
    expect(listEntries(lib.store)).toHaveLength(demo.entries.length);
    expect(names({ q: '熏蒸' }).sort()).toEqual(['发货和报关上踩过哪些坑？', '装柜前后要检查和留底哪些东西？', '订舱、报关、包装分别找谁？'].sort());
    expect(names({ q: '沙特 SABER' })).toHaveLength(2);
    expect(names({ q: 'saber 滞港' })).toEqual(['发货和报关上踩过哪些坑？']);
    expect(names({ q: '装柜与发货检查表' })).toEqual(['装柜前后要检查和留底哪些东西？']); // by source file name
    expect(names({ q: '不存在的词' })).toEqual([]);
    expect(names({ type: '产品资料' })).toHaveLength(2);
    expect(names({ owner: 'personal' })).toEqual(['我自己每周跟单的固定动作']);
    expect(names({ owner: 'unset' })).toEqual(['客户问保修多久，怎么回？']);
    expect(names({ owner: 'company' })).toHaveLength(7);
    expect(names({ tags: ['沙特'] })).toHaveLength(2);
    expect(names({ type: '流程', owner: 'company', tags: ['装柜'] })).toEqual(['装柜前后要检查和留底哪些东西？']);
    expect(names({ sort: 'created_asc' })[0]).toBe(demo.entries[0].question);
    expect(names({ sort: 'created_desc' })[0]).toBe(demo.entries.at(-1)!.question);
    expect(names({ sort: 'updated_desc' })[0]).toBe(demo.entries.at(-1)!.question);
    const byName = names({ sort: 'question_asc' });
    expect(byName).toEqual([...byName].sort((a, b) => a.localeCompare(b, 'zh')));
  });

  it("reuses the app's tags: hierarchy and aliases work, tags used only by entries survive pruning, merge / delete follow", async () => {
    const lib = await demoLibrary();
    seedDemo(lib);
    const s = lib.store;
    const sa = s.resolveTag('沙特')!;
    const me = s.createTag('中东');
    s.updateTag(sa.id, { parentId: me, aliases: ['KSA'] });
    expect(listEntries(s, { tags: ['中东'] })).toHaveLength(2); // parent tag includes the child
    expect(listEntries(s, { tags: ['ksa'] })).toHaveLength(2); // alias
    expect(listEntries(s, { q: 'KSA' })).toHaveLength(2);
    // A file loses its last ad-hoc tag → pruneTags runs; tags only used by knowledge entries must stay.
    const f = lib.file('踩坑记录.txt');
    s.addTags([f.id], ['临时']);
    s.removeTags([f.id], ['临时']);
    expect(s.resolveTag('临时')).toBeUndefined();
    expect(s.resolveTag('售后')).toBeTruthy();
    expect(listEntries(s, { tags: ['售后'] })).toHaveLength(1);
    // Merge 发货 into 装柜: entries that had either now have 装柜 (and find it under the old name as an alias).
    s.mergeTags(s.resolveTag('发货')!.id, s.resolveTag('装柜')!.id);
    expect(listEntries(s, { tags: ['装柜'] })).toHaveLength(2);
    expect(listEntries(s, { tags: ['发货'] })).toHaveLength(2);
    s.deleteTag(s.resolveTag('装柜')!.id);
    expect(listEntries(s, { tags: ['装柜'] })).toHaveLength(0);
    expect(s.all('SELECT * FROM kb_tags kt WHERE tag_id NOT IN (SELECT id FROM tags)')).toHaveLength(0);
    // Dropping the only use of an entry tag removes the tag itself.
    const only = listEntries(s, { tags: ['售后'] })[0];
    saveEntry(s, { id: only.id, question: only.question, tags: [] });
    expect(s.resolveTag('售后')).toBeUndefined();
  });

  it('file → entries: 「引用它的知识 N」 counts confirmed entries only', async () => {
    const lib = await demoLibrary();
    seedDemo(lib);
    const f = lib.file('踩坑记录.txt');
    expect(entriesForFile(lib.store, f.id).map((e) => e.question)).toEqual(['发货和报关上踩过哪些坑？']);
    saveEntry(lib.store, { question: '草稿', sources: [{ fileId: f.id }], status: 'draft', origin: 'ai' });
    expect(entriesForFile(lib.store, f.id)).toHaveLength(1);
    expect(entriesForFile(lib.store, lib.file('供应商档案_铝棒.txt').id)).toEqual([]);
  });
});

describe('可能过期 (staleness)', () => {
  it('flags an entry when a source file changes content; 「确认仍然有效」 re-stamps', async () => {
    const lib = await demoLibrary();
    seedDemo(lib);
    const before = kbCounts(lib.store);
    expect(before).toEqual({ total: demo.entries.length, stale: 0, missing: 0, attention: 0, drafts: 0 });
    changeFile(lib, demo.staleDemo.file, demo.staleDemo.append);
    await lib.rescan();
    const stale = listEntries(lib.store, { state: 'stale' });
    expect(stale.map((e) => e.question)).toEqual(['报价按什么价格条款，有效期多久？']);
    expect(stale[0].sources.map((s) => [s.state, s.stateText])).toEqual([['changed', '文件内容在引用之后改过'], ['changed', '文件内容在引用之后改过']]);
    expect(kbCounts(lib.store)).toMatchObject({ stale: 1, attention: 1, missing: 0 });
    // Touching a file without changing it (same bytes, newer time) is not a content change.
    const other = lib.file('踩坑记录.txt');
    const t = new Date(Date.now() + 9000);
    fs.utimesSync(other.path, t, t);
    await lib.rescan();
    expect(listEntries(lib.store, { state: 'stale' })).toHaveLength(1);
    const ok = confirmEntry(lib.store, stale[0].id, 5000);
    expect([ok.stale, ok.confirmedAt, ok.sources.every((s) => s.state === 'ok')]).toEqual([false, 5000, true]);
    expect(kbCounts(lib.store).stale).toBe(0);
    // …and it is flagged again by the next change.
    changeFile(lib, demo.staleDemo.file, '\n再改一次\n');
    await lib.rescan();
    expect(getEntry(lib.store, stale[0].id)!.stale).toBe(true);
  });

  it('editing: the stamp is kept unless the owner says the entry was checked (restamp)', async () => {
    const lib = await demoLibrary();
    const [e] = seedDemo(lib).filter((x) => x.question.startsWith('报价按什么'));
    changeFile(lib, demo.staleDemo.file, demo.staleDemo.append);
    await lib.rescan();
    const src = getEntry(lib.store, e.id)!.sources;
    const keep = saveEntry(lib.store, { id: e.id, question: e.question, answer: '改了个错字', sources: src.map((s) => ({ id: s.id, fileId: s.fileId, snippet: s.snippet, location: s.location })) });
    expect(keep.stale).toBe(true);
    const done = saveEntry(lib.store, { id: e.id, question: e.question, answer: '有效期改为 10 天', restamp: true, sources: keep.sources.map((s) => ({ id: s.id, fileId: s.fileId, snippet: '报价有效期改为 10 天。', location: s.location })) }, 7000);
    expect([done.stale, done.confirmedAt, done.sources.length]).toEqual([false, 7000, 2]);
  });

  it('flags an entry when its source gets a newer version in its version group; can switch to the new version', async () => {
    const lib = await demoLibrary();
    const s = lib.store;
    const v1 = lib.file('报价规则_2026.txt');
    const e = saveEntry(s, { question: '报价有效期多久？', sources: [{ fileId: v1.id, snippet: '报价有效期 15 天' }] });
    fs.writeFileSync(v1.path.replace('报价规则_2026.txt', '报价规则_2026_修改版.txt'), '报价规则（2026 年修订）\n报价有效期 10 天。\n');
    await lib.rescan();
    const v2 = lib.file('报价规则_2026_修改版.txt');
    expect(getEntry(s, e.id)!.stale).toBe(false);
    const gid = s.createVersionGroup([v1.id, v2.id]);
    let cur = getEntry(s, e.id)!;
    expect([cur.stale, cur.sources[0].state, cur.sources[0].stateText, cur.sources[0].latest]).toEqual([true, 'newer', '有了新版本：报价规则_2026_修改版.txt', { id: v2.id, name: v2.name }]);
    // The owner decides the old version is still the one to quote.
    expect(confirmEntry(s, e.id).stale).toBe(false);
    // A third version arrives → flagged again.
    fs.writeFileSync(v1.path.replace('报价规则_2026.txt', '报价规则_2026_最终版.txt'), '报价规则（2026 年终版）\n报价有效期 7 天。\n');
    await lib.rescan();
    const v3 = lib.file('报价规则_2026_最终版.txt');
    s.createVersionGroup([v1.id, v2.id, v3.id]);
    cur = getEntry(s, e.id)!;
    expect([cur.stale, cur.sources[0].latest?.id]).toEqual([true, v3.id]);
    // Setting the quoted version as current again is not "a newer version".
    s.setCurrentVersion(s.getVersionGroupOf(v1.id)!.id, v1.id);
    expect(getEntry(s, e.id)!.stale).toBe(false);
    s.setCurrentVersion(s.getVersionGroupOf(v1.id)!.id, v3.id);
    const moved = useLatestVersion(s, cur.sources[0].id);
    expect([moved.stale, moved.sources[0].fileId, moved.sources[0].fileName]).toEqual([false, v3.id, '报价规则_2026_最终版.txt']);
    expect(() => useLatestVersion(s, moved.sources[0].id)).toThrow('没有更新的版本');
    // An entry linked to the newest version from the start is never flagged for that.
    expect(saveEntry(s, { question: '新条目', sources: [{ fileId: v3.id }] }).stale).toBe(false);
    expect(gid).toBeGreaterThan(0);
  });

  it('a deleted source file is shown as missing (kept with its last name and path), and comes back when the file returns', async () => {
    const lib = await demoLibrary();
    seedDemo(lib);
    const f = lib.file('踩坑记录.txt');
    // Renamed inside the library: the index follows the file, and so does the source (no false alarm).
    const renamed = f.path.replace('踩坑记录.txt', '踩坑记录_旧.txt');
    fs.renameSync(f.path, renamed);
    await lib.rescan();
    const followed = entriesForFile(lib.store, f.id)[0];
    expect([followed.sources[0].fileName, followed.sources[0].state, followed.missing, followed.stale]).toEqual(['踩坑记录_旧.txt', 'ok', false, false]);
    fs.renameSync(renamed, f.path);
    await lib.rescan();
    // Moved out of the library altogether.
    fs.renameSync(f.path, path.join(tmpDir('suku-kb-out-'), '踩坑记录.txt'));
    await lib.rescan();
    expect(lib.store.getFile(f.id)).toBeUndefined();
    const e = listEntries(lib.store, { state: 'missing' });
    expect(e.map((x) => x.question)).toEqual(['发货和报关上踩过哪些坑？']);
    expect(e[0].sources).toHaveLength(3);
    expect(e[0].sources.map((s) => [s.fileId, s.fileName, s.filePath, s.state])).toEqual(Array(3).fill([null, '踩坑记录.txt', f.path, 'missing']));
    expect(e[0].sources[0].snippet).toContain('熏蒸标识');
    expect([e[0].missing, e[0].stale]).toEqual([true, false]);
    expect(kbCounts(lib.store)).toMatchObject({ missing: 1, attention: 1, stale: 0 });
    expect(listEntries(lib.store, { state: 'attention' })).toHaveLength(1);
    // Editing keeps a missing source (by its id) unless the owner removes it.
    const again = saveEntry(lib.store, { id: e[0].id, question: e[0].question, answer: e[0].answer, sources: e[0].sources.slice(0, 2).map((s) => ({ id: s.id, fileId: null, snippet: s.snippet, location: s.location })) });
    expect(again.sources.map((s) => s.state)).toEqual(['missing', 'missing']);
    expect(confirmEntry(lib.store, again.id).missing).toBe(true); // cannot be confirmed away
    // The file comes back at the same path with different content: linked again, and flagged for the change.
    fs.writeFileSync(f.path, '踩坑记录（重写）\n');
    await lib.rescan();
    expect(relinkMissingSources(lib.store)).toBe(2);
    const back = getEntry(lib.store, again.id)!;
    expect([back.missing, back.stale, back.sources[0].state]).toEqual([false, true, 'changed']);
    expect(relinkMissingSources(lib.store)).toBe(0);
  });

  it('removing a whole folder from the index keeps the entries, with all its sources missing', async () => {
    const lib = await demoLibrary();
    seedDemo(lib);
    lib.store.removeRoot(lib.r.id);
    const all = listEntries(lib.store);
    expect(all).toHaveLength(demo.entries.length);
    expect(all.every((e) => e.missing && e.sources.every((s) => s.state === 'missing' && s.fileName && s.filePath))).toBe(true);
  });
});

describe('drafts (待确认)', () => {
  it('a draft is invisible to the list, counts and file panel until confirmed', async () => {
    const lib = await demoLibrary();
    const f = lib.file('常见问题_售后.md');
    const d = saveEntry(lib.store, { question: '保修多久？', answer: '结构质保 5 年 [1]', type: '常见问答', sources: [{ fileId: f.id, snippet: '结构质保 5 年', location: '提取文字第 3 行' }], status: 'draft', origin: 'ai' });
    expect([d.status, d.origin]).toEqual(['draft', 'ai']);
    expect(listEntries(lib.store)).toHaveLength(0);
    expect(listEntries(lib.store, { status: 'draft' })).toHaveLength(1);
    expect(kbCounts(lib.store)).toMatchObject({ total: 0, drafts: 1 });
    // Editing a draft keeps it a draft unless the status is changed explicitly.
    expect(saveEntry(lib.store, { id: d.id, question: '保修多久？', answer: '改过' }).status).toBe('draft');
    const ok = confirmDraft(lib.store, d.id);
    expect([ok.status, ok.origin, ok.answer]).toEqual(['active', 'ai', '改过']);
    expect(kbCounts(lib.store)).toMatchObject({ total: 1, drafts: 0 });
    expect(() => confirmDraft(lib.store, 999)).toThrow();
  });
});
