import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { scanRoot } from '../src/core/indexer';
import { mentionedFileIds, mentionText, notePlainText, parseInline, parseNote, todoCounts, toggleTodo } from '../src/core/notes';
import {
  addFilesToProject, createProject, deleteProject, frameOf, getBoard, getNote, getProject, listProjects, placeCards, projectsForFile, saveBoard, saveNote,
  searchProjects, setArchived, updateProject,
} from '../src/core/projects';
import { exportProjectDocx } from '../src/core/exportDocx';
import { KIND_LABEL } from '../src/core/kinds';
import { Store } from '../src/core/store';
import { listing, makeTree, tmpDir, WASM } from './helpers';

async function setup() {
  const base = tmpDir();
  const root = path.join(base, 'lib');
  fs.mkdirSync(root);
  makeTree(root, {
    'RY26-0832/装车/DJI_0042.MP4': 'v42',
    'RY26-0832/装车/DJI_0043.MP4': 'v43',
    '合同/销售合同_沙特ABC.pdf': 'pdf',
    '报价/报价单.xlsx': 'xlsx',
  });
  const store = await Store.open(null, WASM);
  const r = store.addRoot(root, 'managed');
  await scanRoot(store, r);
  const id = (n: string) => store.query({ q: n, allVersions: true })[0].id;
  return { store, root, r, id };
}

describe('projects', () => {
  it('create / rename / unique names / archive / delete (files untouched)', async () => {
    const { store, root, id } = await setup();
    const before = listing(root);
    const p = createProject(store, '  RY26-0832 沙特订单 ');
    expect(p.name).toBe('RY26-0832 沙特订单');
    expect(() => createProject(store, 'ry26-0832 沙特订单')).toThrow('已经有叫');
    expect(() => createProject(store, ' ')).toThrow('不能为空');
    updateProject(store, p.id, { name: '沙特订单', description: '40 尺柜两个' });
    expect(getProject(store, p.id)).toMatchObject({ name: '沙特订单', description: '40 尺柜两个', status: 'active' });
    addFilesToProject(store, p.id, [id('DJI_0042')]);
    setArchived(store, p.id, true);
    expect(listProjects(store, { archived: false })).toHaveLength(0);
    expect(listProjects(store, { archived: true })[0].fileCount).toBe(1);
    // An archived name can be reused by a new project; bringing the old one back then clashes.
    createProject(store, '沙特订单');
    expect(() => setArchived(store, p.id, false)).toThrow('已经有叫');
    deleteProject(store, p.id);
    expect(getProject(store, p.id)).toBeUndefined();
    expect(store.all('SELECT * FROM project_items WHERE project_id = ?', [p.id])).toHaveLength(0);
    expect(listing(root)).toEqual(before);
  });

  it('canvas: add files (grid placement, no duplicates), notes, labels, frames, edges; save/load round-trip', async () => {
    const { store, id } = await setup();
    const p = createProject(store, '中东展会');
    const r1 = addFilesToProject(store, p.id, [id('DJI_0042'), id('DJI_0043'), id('DJI_0042')]);
    expect(r1).toMatchObject({ added: 2, skipped: 1 });
    expect(addFilesToProject(store, p.id, [id('DJI_0042')]).added).toBe(0);
    let b = getBoard(store, p.id);
    expect(b.items.map((i) => [i.type, i.x, i.y])).toEqual([['file', 0, 0], ['file', 244, 0]]);
    expect(b.files.map((f) => f.name).sort()).toEqual(['DJI_0042.MP4', 'DJI_0043.MP4']);
    const [a, c] = b.items;
    saveBoard(store, p.id, {
      items: [...b.items, { id: 'n1', type: 'note', x: 0, y: 300, w: 200, h: 140, text: '记得拍轮毂特写', color: 'yellow' }, { id: 'fr1', type: 'frame', x: -20, y: -40, w: 520, h: 260, text: '装车视频' }, { id: 't1', type: 'text', x: 600, y: 0, text: '标题' }],
      edges: [{ id: 'e1', from: a.id, to: c.id, label: '先后', arrow: 'end' }, { id: 'e2', from: a.id, to: 'gone', label: '' }],
      viewport: { x: 10, y: 20, zoom: 0.8 },
    });
    b = getBoard(store, p.id);
    expect(b.items).toHaveLength(5);
    expect(b.edges).toEqual([{ id: 'e1', from: a.id, to: c.id, label: '先后', arrow: 'end', color: '', kind: 'normal', meta: null }]); // edge to a missing card dropped
    expect(b.viewport).toEqual({ x: 10, y: 20, zoom: 0.8 });
    expect(frameOf(b.items.find((i) => i.id === a.id)!, b.items.filter((i) => i.type === 'frame'))?.text).toBe('装车视频');
    expect(() => saveBoard(store, p.id, { items: [{ id: 'bad id!', type: 'note' }], edges: [] })).toThrow('卡片编号');
    expect(() => saveBoard(store, p.id, { items: [{ id: 'x', type: 'video' as any }], edges: [] })).toThrow('卡片类型');
    // New cards go to the right of what is there.
    const r2 = addFilesToProject(store, p.id, [id('报价单')]);
    const q = getBoard(store, p.id).items.find((i) => i.id === r2.itemIds[0])!;
    expect(q.x).toBeGreaterThan(600);
    expect(placeCards([], 5, { x: 100, y: 50 })[4]).toEqual({ x: 100, y: 50 + 196 + 24 });
  });

  it('a file can be in several projects; the detail panel lists them', async () => {
    const { store, id } = await setup();
    const p1 = createProject(store, 'A');
    const p2 = createProject(store, 'B');
    addFilesToProject(store, p1.id, [id('销售合同')]);
    addFilesToProject(store, p2.id, [id('销售合同'), id('报价单')]);
    expect(projectsForFile(store, id('销售合同')).map((x) => x.name).sort()).toEqual(['A', 'B']);
    expect(projectsForFile(store, id('报价单')).map((x) => x.name)).toEqual(['B']);
  });

  it('dangling cards: a file that leaves the index stays on the canvas with its last name/path, and relinks when it is back', async () => {
    const { store, root, r, id } = await setup();
    const p = createProject(store, 'X');
    const fid = id('报价单');
    addFilesToProject(store, p.id, [fid]);
    const moved = path.join(path.dirname(root), '报价单.xlsx');
    fs.renameSync(path.join(root, '报价', '报价单.xlsx'), moved);
    await scanRoot(store, r);
    let b = getBoard(store, p.id);
    expect(b.items[0]).toMatchObject({ type: 'file', fileId: null, fileName: '报价单.xlsx', filePath: path.join(root, '报价', '报价单.xlsx') });
    expect(b.files).toHaveLength(0);
    expect(projectsForFile(store, fid)).toEqual([]);
    // Saving the board keeps the dangling card.
    saveBoard(store, p.id, { items: b.items, edges: [] });
    fs.renameSync(moved, path.join(root, '报价', '报价单.xlsx'));
    await scanRoot(store, r);
    b = getBoard(store, p.id);
    expect(b.items[0].fileId).toBe(id('报价单'));
    expect(b.files[0].name).toBe('报价单.xlsx');
  });

  it('cards follow files renamed / moved by organize (same index id)', async () => {
    const { store, root, id } = await setup();
    const p = createProject(store, 'X');
    const fid = id('DJI_0042');
    addFilesToProject(store, p.id, [fid]);
    store.applyMoves(root, [{ fileId: fid, to: path.join(root, '01原始视频', 'RY26-0832_01.mp4') }]);
    const b = getBoard(store, p.id);
    expect(b.files[0].name).toBe('RY26-0832_01.mp4');
    expect(b.items[0].fileName).toBe('RY26-0832_01.mp4');
  });

  it('project note with @mentions is stored and searchable; global search also sees canvas notes', async () => {
    const { store, id } = await setup();
    const p = createProject(store, '沙特订单');
    const body = `# 待办\n- [ ] 确认 ${mentionText(id('报价单'), '报价单.xlsx')} 的单价\n- [x] 发合同\n\n客户要求 **两周内** 交样品`;
    saveNote(store, p.id, body);
    expect(getNote(store, p.id).body).toBe(body);
    saveBoard(store, p.id, { items: [{ id: 'n1', type: 'note', text: '展位号 B12' }], edges: [] });
    expect(searchProjects(store, '交样品')).toMatchObject([{ id: p.id, where: ['笔记'] }]);
    expect(searchProjects(store, '展位号')[0].where).toEqual(['画布']);
    expect(searchProjects(store, '沙特 报价单')[0].where).toEqual(['名称', '笔记']);
    expect(searchProjects(store, '不存在的词')).toEqual([]);
    setArchived(store, p.id, true);
    expect(searchProjects(store, '交样品')[0].status).toBe('archived');
  });
});

describe('note format', () => {
  it('parses headings, lists, checkboxes, quotes, bold and mention chips', () => {
    const b = parseNote('# 标题\n## 二级\n- 列表 **粗体**\n  - [x] 已做\n1. 第一\n> 引用\n---\n普通 @[报价单.xlsx](file:12) 文本');
    expect(b.map((x) => x.type)).toEqual(['h1', 'h2', 'li', 'todo', 'oli', 'quote', 'hr', 'p']);
    expect(b[3]).toMatchObject({ type: 'todo', checked: true, indent: 1 });
    expect((b[2] as any).inlines).toEqual([{ t: 'text', s: '列表 ' }, { t: 'text', s: '粗体', bold: true }]);
    expect((b[7] as any).inlines[1]).toEqual({ t: 'file', id: 12, name: '报价单.xlsx' });
    expect(parseInline('`代码` 和 *斜体*')).toEqual([{ t: 'text', s: '代码', code: true }, { t: 'text', s: ' 和 ' }, { t: 'text', s: '斜体', italic: true }]);
  });
  it('mentions, checkbox toggling, plain text', () => {
    const body = `- [ ] 看 ${mentionText(3, '合同[终版].pdf')}\n- [x] 完成 ${mentionText(5, 'a')} ${mentionText(3, 'x')}`;
    expect(mentionedFileIds(body)).toEqual([3, 5]);
    expect(toggleTodo(body, 0).split('\n')[0]).toBe('- [x] 看 @[合同 终版 .pdf](file:3)');
    expect(todoCounts(body)).toEqual({ open: 1, done: 1 });
    expect(notePlainText(body)).toContain('@合同 终版 .pdf');
    expect(notePlainText(`# 标题\n${body}`).split('\n')).toEqual(['标题', '☐ 看 @合同 终版 .pdf', '☑ 完成 @a @x']);
  });
});

describe('project export to Word', () => {
  it('writes a .docx with the note, files grouped by frame/category, thumbnails and the canvas snapshot', async () => {
    const { store, id } = await setup();
    const p = createProject(store, '沙特订单');
    const v = id('DJI_0042');
    store.setCategory([v], '原始视频');
    store.addTags([v], ['沙特']);
    addFilesToProject(store, p.id, [v, id('报价单'), id('销售合同')]);
    const b = getBoard(store, p.id);
    saveBoard(store, p.id, { items: [...b.items, { id: 'fr', type: 'frame', x: -10, y: -10, w: 240, h: 220, text: '装车视频' }, { id: 'n', type: 'note', x: 0, y: 500, text: '注意 40 尺柜' }], edges: [{ id: 'e', from: b.items[0].id, to: b.items[1].id, label: '对应' }] });
    saveNote(store, p.id, `# 进度\n- [x] 合同 ${mentionText(id('销售合同'), '销售合同_沙特ABC.pdf')}\n- [ ] 装车`);
    const board = getBoard(store, p.id);
    // 1x1 JPEG
    const jpg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const out = await exportProjectDocx(
      { project: getProject(store, p.id)!, note: getNote(store, p.id).body, items: board.items, edges: board.edges, files: board.files, fields: store.listFields(), kindLabels: KIND_LABEL },
      { thumbnails: true, snapshot: png, thumb: (fid) => (fid === v ? jpg : null) },
    );
    const z = unzipSync(new Uint8Array(out));
    const xml = new TextDecoder().decode(z['word/document.xml']);
    for (const t of ['沙特订单', '项目笔记', '进度', '☑', '☐', '📎销售合同_沙特ABC.pdf', '文件清单', '装车视频（1）', 'DJI_0042.MP4', '标签：沙特', '其它 · 未分类（2）', '画布上的便签', '注意 40 尺柜', '连线关系', '对应']) expect(xml).toContain(t);
    const media = Object.keys(z).filter((k) => k.startsWith('word/media/'));
    expect(media.length).toBe(2); // one thumbnail + the canvas snapshot
    // Without thumbnails/snapshot: no images.
    const plain = await exportProjectDocx({ project: getProject(store, p.id)!, note: '', items: board.items, edges: [], files: board.files, fields: store.listFields(), kindLabels: KIND_LABEL }, { thumbnails: false });
    expect(Object.keys(unzipSync(new Uint8Array(plain))).filter((k) => k.startsWith('word/media/'))).toHaveLength(0);
  });

  it('provisions Wave 1 board columns (kb_id, meta_json, edge kind/meta_json) idempotently on fresh and existing v4 databases', async () => {
    const fresh = await Store.open(null, WASM);
    const itemCols = fresh.all<{ name: string }>('PRAGMA table_info(project_items)').map((c) => c.name);
    const edgeCols = fresh.all<{ name: string }>('PRAGMA table_info(project_edges)').map((c) => c.name);
    expect(itemCols).toEqual(expect.arrayContaining(['kb_id', 'meta_json']));
    expect(edgeCols).toEqual(expect.arrayContaining(['kind', 'meta_json']));
    const bytes = fresh.export();
    fresh.close();
    const reopened = await Store.open(null, WASM, bytes);
    const edgeCols2 = reopened.all<{ name: string }>('PRAGMA table_info(project_edges)').map((c) => c.name);
    expect(edgeCols2).toEqual(expect.arrayContaining(['kind', 'meta_json']));
    reopened.close();
  });
});
