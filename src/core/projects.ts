import type { SqlValue } from 'sql.js';
import { answerPlain } from './kbmark';
import { getEntry, type KbOwner } from './knowledge';
import { mentionedFileIds, notePlainText } from './notes';
import type { FileRow, Store } from './store';

/**
 * v0.3 projects (an order, a trade show, a customer …): a free-form canvas plus one note.
 * Canvas cards only *reference* indexed files — nothing is ever copied, moved or deleted on disk. Removing a card
 * removes it from the canvas only. When a file leaves the index the card stays, showing its last known name/path.
 *
 * v0.5: canvas and 知识库 are connected. A `knowledge` card shows one knowledge entry (question, first lines of the
 * answer, status); any other card can remember the entry that was made from it (`kbId`), so it is not added twice.
 * When an entry is deleted its knowledge cards stay as clearly marked dead cards (`kbId` null, the question kept in
 * `text`), and the marks on the cards it was made from disappear.
 */

export type ItemType = 'file' | 'note' | 'text' | 'frame' | 'knowledge';
export type Arrow = 'end' | 'both' | 'none';
export type EdgeKind = 'normal' | 'relation' | 'synthesis';

export const RELATION_TYPES = ['因果', '对比差异', '互补组合', '矛盾冲突', '前置条件', '可迁移复用'] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

export const BOARD_PERSPECTIVES = ['通用洞察', '找商业机会', '复盘找原因', '对比优劣', '提炼成SOP', '给以后自己生意复用'] as const;
export type BoardPerspective = (typeof BOARD_PERSPECTIVES)[number] | (string & {});

export interface BoardItemMeta {
  derivedKind?: 'relation' | 'synthesis';
  collapsed?: boolean;
  locked?: boolean;
  sourceItemIds?: string[];
  sourceHash?: string;
  relationType?: string;
  perspective?: string;
  points?: string[];
  actionHint?: string;
  blindspot?: string;
  groupId?: string;
  updatedAt?: number;
}

export interface BoardEdgeMeta {
  groupId?: string;
  relationType?: string;
  summary?: string;
  suggested?: boolean;
  cardId?: string;
  perspective?: string;
}

export interface BoardItem {
  id: string;
  type: ItemType;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  color: string;
  /** Sticky note / label text, or the frame title. */
  text: string;
  fileId: number | null;
  /** Last known name/path of the file (shown when it is no longer in the index). */
  fileName: string;
  filePath: string;
  /** Knowledge card: the entry it shows (null = that entry was deleted). Other cards: the entry made from this card. */
  kbId: number | null;
  /** Semantic/derived metadata stored in `meta_json`. */
  meta?: BoardItemMeta | null;
}

/** What a canvas needs to draw a knowledge entry. */
export interface KbCard {
  id: number;
  question: string;
  /** First lines of the answer, plain text. */
  excerpt: string;
  type: string;
  owner: KbOwner;
  /** 可能过期 */
  stale: boolean;
  /** 出处缺失 */
  missing: boolean;
  draft: boolean;
}

export interface BoardEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  arrow: Arrow;
  color: string;
  /** Semantic edge kind: normal | relation (cyan) | synthesis (gold). */
  kind?: EdgeKind;
  /** Semantic edge metadata stored in `meta_json`. */
  meta?: BoardEdgeMeta | null;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface Board {
  projectId: number;
  items: BoardItem[];
  edges: BoardEdge[];
  viewport: Viewport | null;
  /** Live index rows for the file cards (missing ids = dangling cards). */
  files: FileRow[];
  /** Live knowledge entries the cards refer to. */
  kb: KbCard[];
}

export interface ProjectRec {
  id: number;
  name: string;
  description: string;
  status: 'active' | 'archived';
  color: string;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  /** Distinct indexed files on the canvas. */
  fileCount: number;
  itemCount: number;
  noteUpdatedAt: number | null;
}

type Row = Record<string, SqlValue>;

export const MAX_ITEMS = 5000;
export const CARD_W = 220;
export const CARD_H = 196;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const TYPES: ItemType[] = ['file', 'note', 'text', 'frame', 'knowledge'];
export const KB_CARD_W = 260;
export const KB_CARD_H = 150;

function mapProject(r: Row): ProjectRec {
  return {
    id: Number(r.id), name: String(r.name), description: String(r.description ?? ''), status: r.status === 'archived' ? 'archived' : 'active',
    color: String(r.color ?? ''), createdAt: Number(r.created_at ?? 0), updatedAt: Number(r.updated_at ?? 0),
    archivedAt: r.archived_at === null || r.archived_at === undefined ? null : Number(r.archived_at),
    fileCount: Number(r.file_count ?? 0), itemCount: Number(r.item_count ?? 0), noteUpdatedAt: r.note_at === null || r.note_at === undefined ? null : Number(r.note_at),
  };
}

const PROJECT_SQL = `SELECT p.*, (SELECT COUNT(DISTINCT file_id) FROM project_items i WHERE i.project_id = p.id AND i.type = 'file' AND i.file_id IS NOT NULL) AS file_count,
  (SELECT COUNT(*) FROM project_items i WHERE i.project_id = p.id) AS item_count, (SELECT updated_at FROM project_notes n WHERE n.project_id = p.id) AS note_at FROM projects p`;

export function listProjects(store: Store, opts: { archived?: boolean } = {}): ProjectRec[] {
  const where = opts.archived === undefined ? '' : opts.archived ? " WHERE p.status = 'archived'" : " WHERE p.status <> 'archived'";
  return store.all<Row>(`${PROJECT_SQL}${where} ORDER BY p.updated_at DESC, p.id DESC`).map(mapProject);
}

export function getProject(store: Store, id: number): ProjectRec | undefined {
  const r = store.get<Row>(`${PROJECT_SQL} WHERE p.id = ?`, [id]);
  return r ? mapProject(r) : undefined;
}

function cleanName(name: string): string {
  const n = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (!n) throw new Error('项目名称不能为空');
  if (n.length > 80) throw new Error('项目名称太长（最多 80 个字）');
  return n;
}

function assertUnique(store: Store, name: string, exceptId?: number) {
  const clash = store.get<Row>("SELECT id FROM projects WHERE lower(name) = lower(?) AND status <> 'archived'", [name]);
  if (clash && Number(clash.id) !== exceptId) throw new Error(`已经有叫「${name}」的项目`);
}

export function createProject(store: Store, name: string, description = ''): ProjectRec {
  const n = cleanName(name);
  assertUnique(store, n);
  const now = Date.now();
  store.run('INSERT INTO projects (name, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [n, description.trim(), 'active', now, now]);
  const id = store.lastId();
  store.run('INSERT INTO project_notes (project_id, body, updated_at) VALUES (?, ?, ?)', [id, '', now]);
  return getProject(store, id)!;
}

export function updateProject(store: Store, id: number, patch: { name?: string; description?: string; color?: string }): ProjectRec {
  const p = getProject(store, id);
  if (!p) throw new Error('项目不存在');
  if (patch.name !== undefined) {
    const n = cleanName(patch.name);
    if (p.status !== 'archived') assertUnique(store, n, id);
    store.run('UPDATE projects SET name = ? WHERE id = ?', [n, id]);
  }
  if (patch.description !== undefined) store.run('UPDATE projects SET description = ? WHERE id = ?', [patch.description.trim(), id]);
  if (patch.color !== undefined) store.run('UPDATE projects SET color = ? WHERE id = ?', [patch.color, id]);
  store.run('UPDATE projects SET updated_at = ? WHERE id = ?', [Date.now(), id]);
  return getProject(store, id)!;
}

/** Archive (hidden from the sidebar list, still searchable and exportable) or bring back. */
export function setArchived(store: Store, id: number, archived: boolean): ProjectRec {
  const p = getProject(store, id);
  if (!p) throw new Error('项目不存在');
  if (!archived) assertUnique(store, p.name, id);
  store.run('UPDATE projects SET status = ?, archived_at = ?, updated_at = ? WHERE id = ?', [archived ? 'archived' : 'active', archived ? Date.now() : null, Date.now(), id]);
  return getProject(store, id)!;
}

/** Delete the project itself (canvas, note). The files it referenced are not touched. */
export function deleteProject(store: Store, id: number) {
  store.transaction(() => {
    store.db.run('DELETE FROM project_items WHERE project_id = ?', [id]);
    store.db.run('DELETE FROM project_edges WHERE project_id = ?', [id]);
    store.db.run('DELETE FROM project_notes WHERE project_id = ?', [id]);
    store.db.run('DELETE FROM projects WHERE id = ?', [id]);
  });
  store.touch();
}

const EDGE_KINDS: EdgeKind[] = ['normal', 'relation', 'synthesis'];

export function parseEdgeKind(raw: unknown): EdgeKind {
  return EDGE_KINDS.includes(raw as EdgeKind) ? (raw as EdgeKind) : 'normal';
}

export function sanitizeItemMeta(raw: unknown): BoardItemMeta | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: BoardItemMeta = {};
  if (r.derivedKind === 'relation' || r.derivedKind === 'synthesis') out.derivedKind = r.derivedKind;
  if (typeof r.collapsed === 'boolean') out.collapsed = r.collapsed;
  if (typeof r.locked === 'boolean') out.locked = r.locked;
  if (Array.isArray(r.sourceItemIds)) {
    const ids = [...new Set(r.sourceItemIds.map((x) => String(x ?? '').trim()).filter((x) => ID_RE.test(x)))].slice(0, 100);
    out.sourceItemIds = ids;
  }
  if (typeof r.sourceHash === 'string' && r.sourceHash.trim()) out.sourceHash = r.sourceHash.trim().slice(0, 64);
  if (typeof r.relationType === 'string' && r.relationType.trim()) out.relationType = r.relationType.trim().slice(0, 40);
  if (typeof r.perspective === 'string' && r.perspective.trim()) out.perspective = r.perspective.trim().slice(0, 80);
  if (Array.isArray(r.points)) {
    out.points = r.points.map((x) => String(x ?? '').trim().slice(0, 500)).filter(Boolean).slice(0, 12);
  }
  if (typeof r.actionHint === 'string' && r.actionHint.trim()) out.actionHint = r.actionHint.trim().slice(0, 500);
  if (typeof r.blindspot === 'string' && r.blindspot.trim()) out.blindspot = r.blindspot.trim().slice(0, 500);
  if (typeof r.groupId === 'string' && r.groupId.trim()) out.groupId = r.groupId.trim().slice(0, 60);
  if (typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt)) out.updatedAt = Math.round(r.updatedAt);
  return Object.keys(out).length ? out : null;
}

export function parseItemMeta(raw: unknown): BoardItemMeta | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return sanitizeItemMeta(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function sanitizeEdgeMeta(raw: unknown): BoardEdgeMeta | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: BoardEdgeMeta = {};
  if (typeof r.groupId === 'string' && r.groupId.trim()) out.groupId = r.groupId.trim().slice(0, 60);
  if (typeof r.relationType === 'string' && r.relationType.trim()) out.relationType = r.relationType.trim().slice(0, 40);
  if (typeof r.summary === 'string' && r.summary.trim()) out.summary = r.summary.trim().slice(0, 500);
  if (typeof r.suggested === 'boolean') out.suggested = r.suggested;
  if (typeof r.cardId === 'string' && r.cardId.trim()) out.cardId = r.cardId.trim().slice(0, 40);
  if (typeof r.perspective === 'string' && r.perspective.trim()) out.perspective = r.perspective.trim().slice(0, 80);
  return Object.keys(out).length ? out : null;
}

export function parseEdgeMeta(raw: unknown): BoardEdgeMeta | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return sanitizeEdgeMeta(JSON.parse(raw));
  } catch {
    return null;
  }
}

function mapItem(r: Row): BoardItem {
  return {
    id: String(r.id), type: (TYPES.includes(r.type as ItemType) ? r.type : 'note') as ItemType, x: Number(r.x), y: Number(r.y), w: Number(r.w), h: Number(r.h),
    z: Number(r.z ?? 0), color: String(r.color ?? ''), text: String(r.text ?? ''), fileId: r.file_id === null || r.file_id === undefined ? null : Number(r.file_id),
    fileName: String(r.file_name ?? ''), filePath: String(r.file_path ?? ''),
    kbId: r.kb_id === null || r.kb_id === undefined ? null : Number(r.kb_id),
    meta: parseItemMeta(r.meta_json),
  };
}

export function kbCard(store: Store, id: number): KbCard | null {
  const e = getEntry(store, id);
  if (!e) return null;
  const excerpt = answerPlain(e.answer).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 4).join('\n').slice(0, 240);
  return { id: e.id, question: e.question, excerpt, type: e.type, owner: e.owner, stale: e.stale, missing: e.sources.some((x) => x.state === 'missing'), draft: e.status === 'draft' };
}

export function getBoard(store: Store, projectId: number): Board {
  const p = store.get<Row>('SELECT viewport FROM projects WHERE id = ?', [projectId]);
  if (!p) throw new Error('项目不存在');
  // A dangling card whose file is back in the index at the same path (re-added after removing a folder) is re-linked.
  for (const r of store.all<Row>("SELECT i.id, f.id AS fid FROM project_items i JOIN files f ON f.path = i.file_path WHERE i.project_id = ? AND i.type = 'file' AND i.file_id IS NULL AND i.file_path <> ''", [projectId])) {
    store.run('UPDATE project_items SET file_id = ? WHERE project_id = ? AND id = ?', [r.fid, projectId, r.id]);
  }
  const items = store.all<Row>('SELECT * FROM project_items WHERE project_id = ? ORDER BY z, rowid', [projectId]).map(mapItem);
  const edges = store.all<Row>('SELECT * FROM project_edges WHERE project_id = ?', [projectId]).map((r) => ({
    id: String(r.id), from: String(r.from_id), to: String(r.to_id), label: String(r.label ?? ''), arrow: (['end', 'both', 'none'].includes(String(r.arrow)) ? r.arrow : 'end') as Arrow, color: String(r.color ?? ''),
    kind: parseEdgeKind(r.kind), meta: parseEdgeMeta(r.meta_json),
  }));
  const ids = [...new Set(items.filter((i) => i.type === 'file' && i.fileId !== null).map((i) => i.fileId!))];
  const files = ids.length ? store.query({ ids, allVersions: true, content: false }) : [];
  // Keep the cached name/path current (so a later dangling card still says what it was).
  const byId = new Map(files.map((f) => [f.id, f]));
  for (const it of items) {
    const f = it.fileId !== null ? byId.get(it.fileId) : undefined;
    if (f && (f.name !== it.fileName || f.path !== it.filePath)) {
      store.run('UPDATE project_items SET file_name = ?, file_path = ? WHERE project_id = ? AND id = ?', [f.name, f.path, projectId, it.id]);
      it.fileName = f.name;
      it.filePath = f.path;
    }
  }
  // Knowledge: live entries for the cards. A card whose entry is gone loses the link (a knowledge card is then a dead
  // card that still shows the question it had; a note / file card simply loses its 「已入知识库」 mark).
  const kb: KbCard[] = [];
  const seenKb = new Set<number>();
  for (const it of items) {
    if (it.kbId === null) continue;
    if (!seenKb.has(it.kbId)) {
      seenKb.add(it.kbId);
      const c = kbCard(store, it.kbId);
      if (c) kb.push(c);
    }
    const c = kb.find((x) => x.id === it.kbId);
    if (!c) {
      store.run('UPDATE project_items SET kb_id = NULL WHERE project_id = ? AND id = ?', [projectId, it.id]);
      it.kbId = null;
    } else if (it.type === 'knowledge' && it.text !== c.question) {
      store.run('UPDATE project_items SET text = ? WHERE project_id = ? AND id = ?', [c.question, projectId, it.id]);
      it.text = c.question;
    }
  }
  let viewport: Viewport | null = null;
  try {
    const v = JSON.parse(String(p.viewport || 'null'));
    if (v && [v.x, v.y, v.zoom].every((n: unknown) => typeof n === 'number' && Number.isFinite(n))) viewport = v;
  } catch {
    viewport = null;
  }
  return { projectId, items, edges, viewport, files, kb };
}

const num = (v: unknown, def: number, min = -1e7, max = 1e7) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

/** Replace the whole canvas (the renderer autosaves the full board; boards are small). */
/** Remember where the canvas was looking (pan/zoom) without touching the cards. */
export function saveViewport(store: Store, projectId: number, vp: Viewport | null) {
  const ok = vp && [vp.x, vp.y, vp.zoom].every((n) => typeof n === 'number' && Number.isFinite(n));
  store.run('UPDATE projects SET viewport = ? WHERE id = ?', [ok ? JSON.stringify({ x: vp!.x, y: vp!.y, zoom: vp!.zoom }) : '', projectId]);
}

export function saveBoard(store: Store, projectId: number, board: { items: Partial<BoardItem>[]; edges: Partial<BoardEdge>[]; viewport?: Viewport | null }) {
  if (!store.get('SELECT 1 FROM projects WHERE id = ?', [projectId])) throw new Error('项目不存在');
  if (board.items.length > MAX_ITEMS) throw new Error(`画布上最多 ${MAX_ITEMS} 个卡片`);
  const now = Date.now();
  const created = new Map(store.all<Row>('SELECT id, created_at FROM project_items WHERE project_id = ?', [projectId]).map((r) => [String(r.id), Number(r.created_at)]));
  const seen = new Set<string>();
  const items: BoardItem[] = [];
  for (const it of board.items) {
    const id = String(it.id ?? '');
    if (!ID_RE.test(id) || seen.has(id)) throw new Error('画布数据不正确（卡片编号）');
    seen.add(id);
    const type = TYPES.includes(it.type as ItemType) ? (it.type as ItemType) : null;
    if (!type) throw new Error('画布数据不正确（卡片类型）');
    let fileId = type === 'file' && it.fileId !== null && it.fileId !== undefined ? Number(it.fileId) : null;
    let fileName = String(it.fileName ?? '');
    let filePath = String(it.filePath ?? '');
    if (fileId !== null) {
      const f = store.get<Row>('SELECT name, path FROM files WHERE id = ?', [fileId]);
      if (f) {
        fileName = String(f.name);
        filePath = String(f.path);
      } else fileId = null;
    }
    let kbId = it.kbId !== null && it.kbId !== undefined && Number.isInteger(Number(it.kbId)) ? Number(it.kbId) : null;
    let text = String(it.text ?? '').slice(0, 20000);
    if (kbId !== null) {
      const e = store.get<Row>('SELECT question FROM kb_entries WHERE id = ?', [kbId]);
      if (!e) kbId = null;
      else if (type === 'knowledge') text = String(e.question);
    }
    items.push({
      id, type, x: num(it.x, 0), y: num(it.y, 0), w: num(it.w, CARD_W, 20, 20000), h: num(it.h, CARD_H, 20, 20000), z: Math.round(num(it.z, 0, -1e6, 1e6)),
      color: String(it.color ?? '').slice(0, 20), text, fileId, fileName, filePath, kbId,
      meta: sanitizeItemMeta(it.meta),
    });
  }
  const edges: BoardEdge[] = [];
  const eseen = new Set<string>();
  for (const e of board.edges) {
    const id = String(e.id ?? '');
    if (!ID_RE.test(id) || eseen.has(id)) throw new Error('画布数据不正确（连线编号）');
    // A line whose card was removed goes with it.
    if (!seen.has(String(e.from)) || !seen.has(String(e.to)) || e.from === e.to) continue;
    eseen.add(id);
    edges.push({
      id, from: String(e.from), to: String(e.to), label: String(e.label ?? '').slice(0, 200),
      arrow: (['end', 'both', 'none'].includes(String(e.arrow)) ? e.arrow : 'end') as Arrow,
      color: String(e.color ?? '').slice(0, 20),
      kind: parseEdgeKind(e.kind),
      meta: sanitizeEdgeMeta(e.meta),
    });
  }
  store.transaction(() => {
    store.db.run('DELETE FROM project_items WHERE project_id = ?', [projectId]);
    store.db.run('DELETE FROM project_edges WHERE project_id = ?', [projectId]);
    for (const it of items) {
      store.db.run(
        'INSERT INTO project_items (id, project_id, type, file_id, file_name, file_path, x, y, w, h, z, color, text, kb_id, meta_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [it.id, projectId, it.type, it.fileId, it.fileName, it.filePath, it.x, it.y, it.w, it.h, it.z, it.color, it.text, it.kbId, it.meta ? JSON.stringify(it.meta) : '', created.get(it.id) ?? now, now],
      );
    }
    for (const e of edges) {
      store.db.run(
        'INSERT INTO project_edges (id, project_id, from_id, to_id, label, arrow, color, kind, meta_json) VALUES (?,?,?,?,?,?,?,?,?)',
        [e.id, projectId, e.from, e.to, e.label, e.arrow, e.color, e.kind ?? 'normal', e.meta ? JSON.stringify(e.meta) : ''],
      );
    }
    if (board.viewport !== undefined) store.db.run('UPDATE projects SET viewport = ? WHERE id = ?', [board.viewport ? JSON.stringify(board.viewport) : '', projectId]);
    store.db.run('UPDATE projects SET updated_at = ? WHERE id = ?', [now, projectId]);
  });
  store.touch();
  return { items: items.length, edges: edges.length };
}

let idSeq = 0;
export function newItemId(prefix = 'i'): string {
  idSeq = (idSeq + 1) % 1e6;
  return `${prefix}${Date.now().toString(36)}${idSeq.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

/** Where new cards go: a grid to the right of what is already on the canvas (or at `at`). */
export function placeCards(existing: Pick<BoardItem, 'x' | 'y' | 'w' | 'h'>[], n: number, at?: { x: number; y: number }, cols = 4): { x: number; y: number }[] {
  const gap = 24;
  let x0: number;
  let y0: number;
  if (at) {
    x0 = at.x;
    y0 = at.y;
  } else if (existing.length) {
    x0 = Math.max(...existing.map((i) => i.x + i.w)) + 60;
    y0 = Math.min(...existing.map((i) => i.y));
  } else {
    x0 = 0;
    y0 = 0;
  }
  return Array.from({ length: n }, (_, k) => ({ x: x0 + (k % cols) * (CARD_W + gap), y: y0 + Math.floor(k / cols) * (CARD_H + gap) }));
}

/** Add file cards to a project ("加到项目"). Files already on that canvas are skipped. */
export function addFilesToProject(store: Store, projectId: number, fileIds: number[], at?: { x: number; y: number }): { added: number; skipped: number; itemIds: string[] } {
  if (!store.get('SELECT 1 FROM projects WHERE id = ?', [projectId])) throw new Error('项目不存在');
  const board = getBoard(store, projectId);
  const onBoard = new Set(board.items.filter((i) => i.type === 'file').map((i) => i.fileId));
  const files = store.query({ ids: [...new Set(fileIds)], allVersions: true, content: false });
  const order = new Map(fileIds.map((id, i) => [id, i]));
  const fresh = files.filter((f) => !onBoard.has(f.id)).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const spots = placeCards(board.items.filter((i) => i.type !== 'frame' || true), fresh.length, at);
  const z = board.items.reduce((m, i) => Math.max(m, i.z), 0);
  const itemIds: string[] = [];
  const items: BoardItem[] = fresh.map((f, k) => {
    const id = newItemId('f');
    itemIds.push(id);
    return { id, type: 'file', x: spots[k].x, y: spots[k].y, w: CARD_W, h: CARD_H, z: z + k + 1, color: '', text: '', fileId: f.id, fileName: f.name, filePath: f.path, kbId: null, meta: null };
  });
  if (items.length) saveBoard(store, projectId, { items: [...board.items, ...items], edges: board.edges });
  return { added: items.length, skipped: fileIds.length - items.length, itemIds };
}

/** Put knowledge entries on a canvas as knowledge cards (「放到画布」). Entries already on that canvas are skipped. */
export function addKnowledgeToProject(store: Store, projectId: number, entryIds: number[], at?: { x: number; y: number }): { added: number; skipped: number; itemIds: string[] } {
  if (!store.get('SELECT 1 FROM projects WHERE id = ?', [projectId])) throw new Error('项目不存在');
  const board = getBoard(store, projectId);
  const onBoard = new Set(board.items.filter((i) => i.type === 'knowledge' && i.kbId !== null).map((i) => i.kbId));
  const ids = [...new Set(entryIds)];
  const fresh = ids.filter((id) => !onBoard.has(id)).map((id) => kbCard(store, id)).filter((c): c is KbCard => !!c && !c.draft);
  // Knowledge cards are wider than file cards: same starting corner as other new cards, their own grid.
  const corner = at ?? placeCards(board.items, 1)[0];
  const spots = fresh.map((_, k) => ({ x: corner.x + (k % 3) * (KB_CARD_W + 24), y: corner.y + Math.floor(k / 3) * (KB_CARD_H + 24) }));
  const z = board.items.reduce((m, i) => Math.max(m, i.z), 0);
  const itemIds: string[] = [];
  const items: BoardItem[] = fresh.map((c, k) => {
    const id = newItemId('k');
    itemIds.push(id);
    return { id, type: 'knowledge', x: spots[k].x, y: spots[k].y, w: KB_CARD_W, h: KB_CARD_H, z: z + k + 1, color: '', text: c.question, fileId: null, fileName: '', filePath: '', kbId: c.id, meta: null };
  });
  if (items.length) saveBoard(store, projectId, { items: [...board.items, ...items], edges: board.edges });
  return { added: items.length, skipped: ids.length - items.length, itemIds };
}

/** Canvases that show this knowledge entry as a card (for the entry's detail view). */
export function projectsForEntry(store: Store, entryId: number): { id: number; name: string; status: string; itemId: string }[] {
  return store.all<Row>("SELECT p.id, p.name, p.status, MIN(i.id) AS item_id FROM project_items i JOIN projects p ON p.id = i.project_id WHERE i.kb_id = ? AND i.type = 'knowledge' GROUP BY p.id ORDER BY p.status, p.updated_at DESC", [entryId]).map((r) => ({
    id: Number(r.id), name: String(r.name), status: String(r.status), itemId: String(r.item_id),
  }));
}

/** Projects whose canvas shows this file (for the detail panel). */
export function projectsForFile(store: Store, fileId: number): { id: number; name: string; status: string; itemId: string }[] {
  return store.all<Row>("SELECT p.id, p.name, p.status, MIN(i.id) AS item_id FROM project_items i JOIN projects p ON p.id = i.project_id WHERE i.file_id = ? AND i.type = 'file' GROUP BY p.id ORDER BY p.status, p.updated_at DESC", [fileId]).map((r) => ({
    id: Number(r.id), name: String(r.name), status: String(r.status), itemId: String(r.item_id),
  }));
}

export function getNote(store: Store, projectId: number): { body: string; updatedAt: number | null } {
  const r = store.get<Row>('SELECT body, updated_at FROM project_notes WHERE project_id = ?', [projectId]);
  return { body: String(r?.body ?? ''), updatedAt: r ? Number(r.updated_at) : null };
}

export function saveNote(store: Store, projectId: number, body: string) {
  if (!store.get('SELECT 1 FROM projects WHERE id = ?', [projectId])) throw new Error('项目不存在');
  if (body.length > 500000) throw new Error('笔记太长了');
  const now = Date.now();
  store.run('INSERT INTO project_notes (project_id, body, updated_at) VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at', [projectId, body, now]);
  store.run('UPDATE projects SET updated_at = ? WHERE id = ?', [now, projectId]);
}

/** Files mentioned in the note (live rows; ids no longer indexed are left out). */
export function noteFiles(store: Store, projectId: number): FileRow[] {
  const ids = mentionedFileIds(getNote(store, projectId).body);
  if (!ids.length) return [];
  const rows = store.query({ ids, allVersions: true, content: false });
  const by = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => by.get(id)).filter((x): x is FileRow => !!x);
}

export interface ProjectHit {
  id: number;
  name: string;
  status: string;
  /** Where the words were found. */
  where: ('名称' | '说明' | '笔记' | '画布')[];
  snippet: string;
}

function excerpt(text: string, term: string, radius = 30): string {
  const i = text.toLowerCase().indexOf(term.toLowerCase());
  if (i < 0) return '';
  const s = Math.max(0, i - radius);
  const e = Math.min(text.length, i + term.length + radius);
  return `${s > 0 ? '…' : ''}${text.slice(s, e).replace(/\s+/g, ' ')}${e < text.length ? '…' : ''}`;
}

/** Global search over project names, descriptions, notes and canvas texts. Every word must appear somewhere. */
export function searchProjects(store: Store, q: string, limit = 20): ProjectHit[] {
  const terms = q.trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const rows = store.all<Row>(`SELECT p.id, p.name, p.description, p.status, n.body,
      (SELECT group_concat(text, '\n') FROM project_items i WHERE i.project_id = p.id AND i.text <> '') AS canvas
    FROM projects p LEFT JOIN project_notes n ON n.project_id = p.id ORDER BY p.status, p.updated_at DESC`);
  const out: ProjectHit[] = [];
  for (const r of rows) {
    const parts = { 名称: String(r.name), 说明: String(r.description ?? ''), 笔记: notePlainText(String(r.body ?? '')), 画布: String(r.canvas ?? '') } as const;
    const all = Object.values(parts).join('\n').toLowerCase();
    if (!terms.every((t) => all.includes(t.toLowerCase()))) continue;
    const where = (Object.keys(parts) as (keyof typeof parts)[]).filter((k) => terms.some((t) => parts[k].toLowerCase().includes(t.toLowerCase())));
    const src = where.includes('笔记') ? parts.笔记 : where.includes('画布') ? parts.画布 : where.includes('说明') ? parts.说明 : '';
    out.push({ id: Number(r.id), name: String(r.name), status: String(r.status), where, snippet: src ? excerpt(src, terms.find((t) => src.toLowerCase().includes(t.toLowerCase())) ?? terms[0]) : '' });
    if (out.length >= limit) break;
  }
  return out;
}

/** The frame a card belongs to: the smallest frame that contains its centre. */
export function frameOf(item: BoardItem, frames: BoardItem[]): BoardItem | null {
  const cx = item.x + item.w / 2;
  const cy = item.y + item.h / 2;
  let best: BoardItem | null = null;
  for (const f of frames) {
    if (f.id === item.id) continue;
    if (cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h && (!best || f.w * f.h < best.w * best.h)) best = f;
  }
  return best;
}

// ------------------------------------------------------------------------------------------------ derived cards & semantic edges

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Browser-safe FIPS 180-4 SHA-256 hex digest (works identically in Node main and Electron renderer). */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, '0')).join('');
}

/** Short SHA-256 digest over upstream cards (texts, KB excerpts, file mtimes/paths/hashes) for staleness detection. */
export function computeSourceHash(board: Pick<Board, 'items' | 'files' | 'kb'>, itemIds: string[]): string {
  const byId = new Map(board.items.map((i) => [i.id, i]));
  const fileById = new Map(board.files.map((f) => [f.id, f]));
  const kbById = new Map(board.kb.map((k) => [k.id, k]));
  const ids = [...new Set(itemIds)].sort();
  const snapshot = ids.map((id) => {
    const it = byId.get(id);
    if (!it) return { id, missing: true };
    const f = it.fileId !== null ? fileById.get(it.fileId) : undefined;
    const k = it.kbId !== null ? kbById.get(it.kbId) : undefined;
    return {
      id: it.id,
      type: it.type,
      text: it.text,
      fileId: it.fileId,
      fileName: f?.name ?? it.fileName,
      filePath: f?.path ?? it.filePath,
      fileMtime: f?.mtime ?? null,
      fileSize: f?.size ?? null,
      fileHash: f?.hashPartial ?? null,
      fileNote: f?.note ?? '',
      kbId: it.kbId,
      kbQuestion: k?.question ?? '',
      kbExcerpt: k?.excerpt ?? '',
      kbStale: k?.stale ?? false,
      kbMissing: k?.missing ?? false,
      derivedHash: it.meta?.sourceHash ?? '',
      derivedPoints: it.meta?.points ?? [],
      derivedHint: it.meta?.actionHint ?? '',
      derivedBlindspot: it.meta?.blindspot ?? '',
    };
  });
  return sha256Hex(JSON.stringify(snapshot)).slice(0, 16);
}

/** True when any upstream source card of a derived card was edited, deleted, or its underlying file/KB changed. */
export function isDerivedCardStale(board: Pick<Board, 'items' | 'files' | 'kb'>, item: BoardItem): boolean {
  const m = item.meta;
  if (!m?.derivedKind || !m.sourceHash || !m.sourceItemIds?.length) return false;
  return computeSourceHash(board, m.sourceItemIds) !== m.sourceHash;
}

/** Merge a partial metadata update into a single board item (`collapsed`, `locked`, etc.). */
export function updateBoardItemMeta(store: Store, projectId: number, itemId: string, patch: Partial<BoardItemMeta>): BoardItem {
  const board = getBoard(store, projectId);
  const idx = board.items.findIndex((i) => i.id === itemId);
  if (idx < 0) throw new Error('卡片不存在');
  const cur = board.items[idx];
  const merged = sanitizeItemMeta({ ...(cur.meta ?? {}), ...patch });
  const now = Date.now();
  store.transaction(() => {
    store.db.run(
      'UPDATE project_items SET meta_json = ?, updated_at = ? WHERE project_id = ? AND id = ?',
      [merged ? JSON.stringify(merged) : '', now, projectId, itemId],
    );
    store.db.run('UPDATE projects SET updated_at = ? WHERE id = ?', [now, projectId]);
  });
  store.touch();
  return { ...cur, meta: merged };
}

/** Create or update a derived analysis/synthesis card on the board. */
export function upsertDerivedCard(
  store: Store,
  projectId: number,
  input: Partial<BoardItem> & { id?: string; meta: BoardItemMeta },
): BoardItem {
  const board = getBoard(store, projectId);
  const existing = input.id ? board.items.find((i) => i.id === input.id) : undefined;
  const maxZ = board.items.reduce((m, i) => Math.max(m, i.z), 0);
  const id = existing?.id ?? (input.id && ID_RE.test(input.id) ? input.id : newItemId(input.meta.derivedKind === 'synthesis' ? 's' : 'r'));
  const item: BoardItem = {
    id,
    type: input.type ?? existing?.type ?? 'note',
    x: input.x ?? existing?.x ?? 0,
    y: input.y ?? existing?.y ?? 0,
    w: input.w ?? existing?.w ?? (input.meta.derivedKind === 'synthesis' ? 320 : 280),
    h: input.h ?? existing?.h ?? (input.meta.derivedKind === 'synthesis' ? 230 : 196),
    z: input.z ?? existing?.z ?? maxZ + 1,
    color: input.color ?? existing?.color ?? 'ai',
    text: input.text ?? existing?.text ?? '',
    fileId: null,
    fileName: '',
    filePath: '',
    kbId: input.kbId !== undefined ? input.kbId : (existing?.kbId ?? null),
    meta: sanitizeItemMeta(input.meta),
  };
  const nextItems = existing
    ? board.items.map((i) => (i.id === id ? item : i))
    : [...board.items, item];
  saveBoard(store, projectId, { items: nextItems, edges: board.edges });
  return getBoard(store, projectId).items.find((i) => i.id === id)!;
}

/** Create or update one board edge cleanly (persisting `kind` and `meta_json`). */
export function upsertBoardEdge(
  store: Store,
  projectId: number,
  input: Partial<BoardEdge> & { from: string; to: string },
): BoardEdge {
  const board = getBoard(store, projectId);
  const byId = new Set(board.items.map((i) => i.id));
  if (!byId.has(input.from) || !byId.has(input.to) || input.from === input.to) {
    throw new Error('连线两端卡片不存在或相同');
  }
  const existing = input.id ? board.edges.find((e) => e.id === input.id) : undefined;
  const id = existing?.id ?? (input.id && ID_RE.test(input.id) ? input.id : newItemId('e'));
  const edge: BoardEdge = {
    id,
    from: input.from,
    to: input.to,
    label: input.label !== undefined ? input.label : (existing?.label ?? ''),
    arrow: input.arrow ?? existing?.arrow ?? 'end',
    color: input.color !== undefined ? input.color : (existing?.color ?? ''),
    kind: parseEdgeKind(input.kind ?? existing?.kind ?? 'normal'),
    meta: sanitizeEdgeMeta(input.meta !== undefined ? input.meta : (existing?.meta ?? null)),
  };
  const nextEdges = existing
    ? board.edges.map((e) => (e.id === id ? edge : e))
    : [...board.edges, edge];
  saveBoard(store, projectId, { items: board.items, edges: nextEdges });
  return getBoard(store, projectId).edges.find((e) => e.id === id)!;
}

/**
 * Create/update converging `synthesis` hub edges from every `sourceItemId` into `hubId` sharing `groupId`,
 * removing any stale `synthesis` edges pointing at `hubId` whose source was dropped.
 */
export function upsertSynthesisHubEdges(
  store: Store,
  projectId: number,
  opts: { hubId: string; sourceItemIds: string[]; groupId: string; perspective?: string; summary?: string },
): BoardEdge[] {
  const board = getBoard(store, projectId);
  const validIds = new Set(board.items.map((i) => i.id));
  if (!validIds.has(opts.hubId)) throw new Error('综合洞察卡不存在');
  const wanted = [...new Set(opts.sourceItemIds)].filter((id) => id !== opts.hubId && validIds.has(id));
  const wantedSet = new Set(wanted);

  const kept: BoardEdge[] = [];
  const existingByFrom = new Map<string, BoardEdge>();
  for (const e of board.edges) {
    const isHubSyn = e.kind === 'synthesis' && (e.to === opts.hubId || e.meta?.cardId === opts.hubId);
    if (!isHubSyn) {
      kept.push(e);
      continue;
    }
    if (e.to === opts.hubId && wantedSet.has(e.from) && !existingByFrom.has(e.from)) {
      existingByFrom.set(e.from, e);
    }
  }
  const hubEdges: BoardEdge[] = wanted.map((srcId) => {
    const prev = existingByFrom.get(srcId);
    return {
      id: prev?.id ?? newItemId('s'),
      from: srcId,
      to: opts.hubId,
      label: prev?.label ?? '',
      arrow: 'end',
      color: '',
      kind: 'synthesis',
      meta: sanitizeEdgeMeta({
        groupId: opts.groupId,
        cardId: opts.hubId,
        perspective: opts.perspective,
        summary: opts.summary,
      }),
    };
  });
  saveBoard(store, projectId, { items: board.items, edges: [...kept, ...hubEdges] });
  const after = getBoard(store, projectId);
  const hubSet = new Set(hubEdges.map((e) => e.id));
  return after.edges.filter((e) => hubSet.has(e.id));
}
