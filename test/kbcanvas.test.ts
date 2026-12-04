import { describe, it, expect } from 'vitest';
import { prefillFromCards, prefillFromText, quotedParts, snippetFor, titleFrom } from '../src/core/kbcanvas';
import { deleteEntry, getEntry, listEntries, saveEntry } from '../src/core/knowledge';
import * as projects from '../src/core/projects';
import { exportProjectDocx } from '../src/core/exportDocx';
import { changeFile, demoLibrary, seedDemo, type DemoLib } from './kbhelpers';

/** v0.5 画布 ↔ 知识库: cards → an entry (once), entries → knowledge cards, and what happens when an entry is deleted. */

const card = (id: string, type: projects.ItemType, p: Partial<projects.BoardItem> = {}): Partial<projects.BoardItem> => ({ id, type, x: 0, y: 0, w: 200, h: 160, z: 1, ...p });

async function setup(): Promise<{ lib: DemoLib; pid: number; a: number; b: number }> {
  const lib = await demoLibrary();
  const a = lib.file('客户档案_沙特客户A.md').id;
  const b = lib.file('踩坑记录.txt').id;
  const pid = projects.createProject(lib.store, '沙特客户A 订单').id;
  projects.saveBoard(lib.store, pid, {
    items: [
      card('f1', 'file', { fileId: a }),
      card('f2', 'file', { fileId: b, x: 260 }),
      card('n1', 'note', { y: 240, text: '进沙特要 SABER 认证\n原文写的是「要在装柜前两周开始办」' }),
      card('n2', 'note', { y: 440, text: '外箱要加阿拉伯语标签' }),
      card('t1', 'text', { x: 260, y: 240, text: '出货前检查' }),
      card('r1', 'frame', { x: -40, y: -60, w: 600, h: 700, z: -1, text: '资料' }),
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'f1', label: '依据', arrow: 'end' }],
  });
  return { lib, pid, a, b };
}

describe('text helpers', () => {
  it('makes a title from the first line of a card', () => {
    expect(titleFrom('进沙特要 SABER 认证。\n第二行')).toBe('进沙特要 SABER 认证');
    expect(titleFrom('- 付款方式：T/T [#12]（见 报价规则_2026.txt）')).toBe('付款方式：T/T');
    expect(titleFrom('AI 草稿（请核对）\n项目进展顺利')).toBe('项目进展顺利');
    expect(titleFrom(`${'很长的一句话'.repeat(20)}`).length).toBeLessThanOrEqual(60);
    expect(titleFrom('')).toBe('');
  });

  it('a snippet is only taken when the card really quotes the file', () => {
    const file = '# 客户档案\n进沙特要 SABER 认证，装柜前两周就要开始办。\n付款方式按公司标准。';
    expect(quotedParts('他说「装柜前两周就要开始办」，还有“付款方式按公司标准”')).toEqual(['装柜前两周就要开始办', '付款方式按公司标准']);
    expect(snippetFor('原文写的是「装柜前两周就要开始办」', file)).toEqual({ snippet: '装柜前两周就要开始办', line: 2 });
    // No quotation marks, but a whole line of the card is in the file word for word.
    expect(snippetFor('备注\n付款方式按公司标准', file)).toEqual({ snippet: '付款方式按公司标准', line: 3 });
    // The card's own words (not in the file) are never passed off as a quote from it.
    expect(snippetFor('这个客户很重要，要盯紧', file)).toBeNull();
    expect(snippetFor('「这句话文件里没有的」', file)).toBeNull();
    expect(snippetFor('「装柜前两周就要开始办」', '')).toBeNull();
  });

  it('AI citations become numbered sources', () => {
    const p = prefillFromText(['付款是 30% 定金 [#7]，尾款见提单副本 [#9]。\n另见 [#7]'], [{ id: 7, name: '报价.txt' }, { id: 9, name: '合同.docx' }], null);
    expect(p.answer).toBe('付款是 30% 定金 [1]，尾款见提单副本 [2]。\n另见 [1]');
    expect(p.sources.map((s) => [s.fileId, s.name, s.snippet])).toEqual([[7, '报价.txt', ''], [9, '合同.docx', '']]);
    // On a canvas the same citation reads （见 文件名）; a name that is not a known file is left as it is.
    const q = prefillFromText(['AI 草稿（请核对）\n进展顺利（见 合同.docx），风险见（见 不认识.txt）'], [], null, [{ id: 9, name: '合同.docx' }]);
    expect(q.answer).toBe('进展顺利 [1]，风险见（见 不认识.txt）');
    expect([q.question, q.sources.map((s) => s.fileId)]).toEqual(['进展顺利，风险见', [9]]);
  });
});

describe('画布 → 知识库', () => {
  it('selected cards fill in the editor: text → question / answer, files → sources, quoted text → snippet', async () => {
    const { lib, pid, a, b } = await setup();
    const pre = prefillFromCards(lib.store, lib.content, pid, ['n1', 'f2', 'r1']);
    expect(pre.question).toBe('进沙特要 SABER 认证');
    expect(pre.answer).toBe('进沙特要 SABER 认证\n原文写的是「要在装柜前两周开始办」');
    // f2 was selected; f1 comes in because the note is connected to it by a line. The frame is ignored.
    expect(pre.sources.map((s) => s.fileId)).toEqual([b, a]);
    const sa = pre.sources.find((s) => s.fileId === a)!;
    expect(sa.snippet).toBe('要在装柜前两周开始办');
    expect(sa.location).toMatch(/^提取文字第 \d+ 行$/);
    expect(pre.sources.find((s) => s.fileId === b)!.snippet).toBe('');
    expect(pre.itemIds.sort()).toEqual(['f2', 'n1']);
    expect(pre.existing).toEqual([]);
  });

  it('several notes make ONE entry, in reading order; a file card alone gives a source and nothing else', async () => {
    const { lib, pid, a } = await setup();
    const pre = prefillFromCards(lib.store, lib.content, pid, ['n2', 'n1', 't1']);
    expect(pre.answer.split('\n\n')).toEqual(['进沙特要 SABER 认证\n原文写的是「要在装柜前两周开始办」', '出货前检查', '外箱要加阿拉伯语标签']);
    expect(pre.itemIds.sort()).toEqual(['n1', 'n2', 't1']);
    const only = prefillFromCards(lib.store, lib.content, pid, ['f1']);
    expect([only.question, only.answer, only.sources.map((s) => s.fileId), only.itemIds]).toEqual(['', '', [a], ['f1']]);
  });

  it('saving links the cards; linked cards are reported as existing and not added a second time', async () => {
    const { lib, pid } = await setup();
    const s = lib.store;
    const pre = prefillFromCards(s, lib.content, pid, ['n1', 'f2']);
    const e = saveEntry(s, { question: pre.question, answer: pre.answer, sources: pre.sources.map((x) => ({ fileId: x.fileId, snippet: x.snippet, location: x.location })) });
    expect(e.sources.map((x) => x.state)).toEqual(['ok', 'ok']);
    // What the canvas does after the editor saved: remember the entry on the cards (through the normal board save).
    const b0 = projects.getBoard(s, pid);
    projects.saveBoard(s, pid, { items: b0.items.map((i) => (pre.itemIds.includes(i.id) ? { ...i, kbId: e.id } : i)), edges: b0.edges });
    const b1 = projects.getBoard(s, pid);
    expect(b1.items.filter((i) => i.kbId === e.id).map((i) => i.id).sort()).toEqual(['f2', 'n1']);
    expect(b1.kb).toMatchObject([{ id: e.id, question: '进沙特要 SABER 认证', owner: 'unset', stale: false, missing: false, draft: false }]);
    // Asking again for the same cards: nothing new to add, the existing entry is offered instead.
    const again = prefillFromCards(s, lib.content, pid, ['n1', 'f2']);
    expect(again.itemIds).toEqual([]);
    expect(again.existing).toEqual([{ entryId: e.id, question: '进沙特要 SABER 认证', itemIds: expect.arrayContaining(['n1', 'f2']) }]);
    // A mixed selection only uses the cards that are not in the knowledge base yet.
    const mixed = prefillFromCards(s, lib.content, pid, ['n1', 'n2']);
    expect([mixed.itemIds, mixed.answer, mixed.existing.length]).toEqual([['n2'], '外箱要加阿拉伯语标签', 1]);
    expect(listEntries(s)).toHaveLength(1);
    // A link to an entry that does not exist is refused by the board save.
    projects.saveBoard(s, pid, { items: projects.getBoard(s, pid).items.map((i) => (i.id === 'n2' ? { ...i, kbId: 9999 } : i)), edges: [] });
    expect(projects.getBoard(s, pid).items.find((i) => i.id === 'n2')!.kbId).toBeNull();
  });
});

describe('知识库 → 画布', () => {
  it('an entry becomes a knowledge card with question, first lines of the answer, 归属 and 可能过期', async () => {
    const { lib, pid } = await setup();
    const s = lib.store;
    const entries = seedDemo(lib);
    const personal = entries.find((e) => e.owner === 'personal')!;
    const co = entries.find((e) => e.owner === 'company' && e.sources.some((x) => x.fileName === '报价规则_2026.txt'))!;
    const r = projects.addKnowledgeToProject(s, pid, [co.id, personal.id, co.id]);
    expect(r).toMatchObject({ added: 2, skipped: 0 });
    const b = projects.getBoard(s, pid);
    const cards = b.items.filter((i) => i.type === 'knowledge');
    expect(cards.map((c) => [c.kbId, c.text])).toEqual([[co.id, co.question], [personal.id, personal.question]]);
    expect(cards.every((c) => c.w === projects.KB_CARD_W && c.h === projects.KB_CARD_H)).toBe(true);
    // New cards sit to the right of what was there and do not overlap each other.
    expect(cards[0].x).toBeGreaterThan(260 + 200);
    expect(cards[1].x - cards[0].x).toBeGreaterThanOrEqual(projects.KB_CARD_W);
    const kc = b.kb.find((k) => k.id === co.id)!;
    expect(kc).toMatchObject({ question: co.question, owner: 'company', stale: false, missing: false, draft: false, type: co.type });
    expect(kc.excerpt.length).toBeGreaterThan(5);
    expect(kc.excerpt).not.toMatch(/\*\*|^- /m); // plain text, no markup
    expect(b.kb.find((k) => k.id === personal.id)!.owner).toBe('personal');
    // Already on this canvas → skipped; drafts are not put on a canvas.
    expect(projects.addKnowledgeToProject(s, pid, [co.id])).toMatchObject({ added: 0, skipped: 1 });
    const draft = saveEntry(s, { question: '草稿', status: 'draft' });
    expect(projects.addKnowledgeToProject(s, pid, [draft.id])).toMatchObject({ added: 0 });
    expect(projects.projectsForEntry(s, co.id)).toEqual([{ id: pid, name: '沙特客户A 订单', status: 'active', itemId: cards[0].id }]);

    // The source file changes → the card shows 可能过期; the question is edited → the card follows.
    changeFile(lib, '报价规则_2026.txt', '\n2027 年起定金改为 40%。\n');
    await lib.rescan();
    saveEntry(s, { ...getEntry(s, personal.id)!, id: personal.id, question: '我的备忘（改过名）', sources: undefined, tags: undefined });
    const b2 = projects.getBoard(s, pid);
    expect(b2.kb.find((k) => k.id === co.id)!.stale).toBe(true);
    expect(b2.items.find((i) => i.kbId === personal.id)!.text).toBe('我的备忘（改过名）');
  });

  it('a knowledge card can be connected like any card; deleting the entry leaves a marked dead card and the canvas intact', async () => {
    const { lib, pid } = await setup();
    const s = lib.store;
    const e = saveEntry(s, { question: '沙特订单的固定要求？', answer: 'SABER 认证' });
    const made = saveEntry(s, { question: '由便签生成的知识' });
    const k = projects.addKnowledgeToProject(s, pid, [e.id]).itemIds[0];
    const b = projects.getBoard(s, pid);
    projects.saveBoard(s, pid, {
      items: b.items.map((i) => (i.id === 'n2' ? { ...i, kbId: made.id } : i)),
      edges: [...b.edges, { id: 'e2', from: k, to: 'f1', label: '出处', arrow: 'end' }, { id: 'e3', from: 'n2', to: k, label: '', arrow: 'none' }],
    });
    expect(projects.getBoard(s, pid).edges).toHaveLength(3);

    deleteEntry(s, e.id);
    deleteEntry(s, made.id);
    const after = projects.getBoard(s, pid);
    expect(after.items).toHaveLength(7); // nothing disappeared from the canvas
    expect(after.edges.map((x) => x.id).sort()).toEqual(['e1', 'e2', 'e3']);
    // Dead knowledge card: no entry any more, still says what it was.
    expect(after.items.find((i) => i.id === k)).toMatchObject({ type: 'knowledge', kbId: null, text: '沙特订单的固定要求？' });
    // The note that an entry was made from just loses its mark and can be added again.
    expect(after.items.find((i) => i.id === 'n2')!.kbId).toBeNull();
    expect(after.kb).toEqual([]);
    expect(prefillFromCards(s, lib.content, pid, ['n2', k])).toMatchObject({ itemIds: ['n2'], existing: [] });
    // A new entry that happens to reuse the deleted entry's id does not bring the dead card back to life.
    const reused = saveEntry(s, { question: '完全无关的新知识' });
    const again = projects.getBoard(s, pid);
    expect(again.items.find((i) => i.id === k)!.kbId).toBeNull();
    expect(again.kb.some((c) => c.id === reused.id)).toBe(false);
    // The board still saves and loads; the dead card survives a save as it is.
    projects.saveBoard(s, pid, { items: again.items, edges: again.edges });
    expect(projects.getBoard(s, pid).items.find((i) => i.id === k)).toMatchObject({ type: 'knowledge', kbId: null, text: '沙特订单的固定要求？' });
    expect(projects.projectsForEntry(s, e.id)).toEqual([]);
  });

  it('deleting a project or a file does not touch knowledge entries; the project export lists knowledge cards', async () => {
    const { lib, pid } = await setup();
    const s = lib.store;
    const e = saveEntry(s, { question: '导出里的知识', answer: 'x' });
    const gone = saveEntry(s, { question: '已删的知识' });
    projects.addKnowledgeToProject(s, pid, [e.id, gone.id]);
    deleteEntry(s, gone.id);
    const b = projects.getBoard(s, pid);
    const buf = await exportProjectDocx({
      project: projects.getProject(s, pid)!, note: '', items: b.items, edges: b.edges, files: b.files, noteFiles: [], fields: s.listFields(), kindLabels: {}, values: new Map(),
    } as any, { thumbnails: false } as any);
    const { unzipSync, strFromU8 } = await import('fflate');
    const xml = strFromU8(unzipSync(new Uint8Array(buf))['word/document.xml']);
    expect(xml).toContain('画布上的知识');
    expect(xml).toContain('导出里的知识');
    expect(xml).toContain('这条知识已从知识库删除');
    projects.deleteProject(s, pid);
    expect(getEntry(s, e.id)?.question).toBe('导出里的知识');
  });
});
