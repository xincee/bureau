import type { SqlValue } from 'sql.js';
import { foldForSearch } from './ocrtext';
import type { Store } from './store';

/**
 * v0.4 知识库. Files say where things are; a knowledge entry says how the job is done:
 * one question, one answer, and the files it was taken from (出处).
 *
 * Each source link remembers the file's content fingerprint and the newest version of its version group at the
 * moment it was linked ("stamp"). When the file content changes later, or the group gets a newer current version,
 * the entry is flagged 「可能过期」 until the owner confirms it is still valid (re-stamp) or edits it. A source
 * whose file left the index is kept and shown as missing — never dropped silently.
 *
 * AI drafts are ordinary entries with status 'draft': they are listed only under 「待确认」 and are invisible to
 * the list, search, Q&A, the file detail panel and exports until the owner confirms them.
 */

export type KbOwner = 'company' | 'personal' | 'unset';
export const KB_OWNERS: KbOwner[] = ['company', 'personal', 'unset'];
export const OWNER_LABEL: Record<KbOwner, string> = { company: '公司', personal: '个人', unset: '未定' };
export const DEFAULT_KB_TYPES = ['流程', '谁对接什么', '产品资料', '客户和供应商档案', '常见问答', '踩过的坑'];
export const UNTYPED_LABEL = '未分类型';

export type SourceState = 'ok' | 'changed' | 'newer' | 'missing';
export type KbStatus = 'active' | 'draft';

export interface KbSource {
  id: number;
  entryId: number;
  /** null once the file is no longer in the index. */
  fileId: number | null;
  fileName: string;
  filePath: string;
  /** Quoted passage from the file (optional). */
  snippet: string;
  /** Free-form location note: page, clause, sheet, line … (optional). */
  location: string;
  state: SourceState;
  /** Plain-words explanation when state is not 'ok'. */
  stateText: string;
  /** The newer current version of the file's version group (state 'newer'). */
  latest: { id: number; name: string } | null;
  linkedAt: number;
}

export interface KbEntry {
  id: number;
  question: string;
  answer: string;
  type: string;
  owner: KbOwner;
  status: KbStatus;
  origin: 'manual' | 'ai';
  tags: string[];
  sources: KbSource[];
  createdAt: number;
  updatedAt: number;
  /** Last time the owner confirmed the sources are still valid. */
  confirmedAt: number | null;
  /** 可能过期: a source file changed or got a newer version since it was linked. */
  stale: boolean;
  /** A source file is no longer in the index. */
  missing: boolean;
}

export interface KbSourceInput {
  /** Existing source row (keeps its stamp unless `restamp`; required to keep a missing source). */
  id?: number;
  fileId: number | null;
  snippet?: string;
  location?: string;
}

export interface KbEntryInput {
  id?: number;
  question: string;
  answer?: string;
  type?: string;
  owner?: KbOwner;
  tags?: string[];
  sources?: KbSourceInput[];
  status?: KbStatus;
  origin?: 'manual' | 'ai';
  /** Take a fresh stamp for every source (the owner checked the entry against the current files). */
  restamp?: boolean;
}

export type KbSort = 'updated_desc' | 'created_desc' | 'created_asc' | 'question_asc';

export interface KbFilter {
  q?: string;
  type?: string;
  owner?: KbOwner;
  /** stale = 可能过期, missing = 出处缺失, attention = either. */
  state?: 'stale' | 'missing' | 'attention';
  tags?: string[];
  /** Default 'active'. */
  status?: KbStatus;
  sort?: KbSort;
  /** Entries citing this file. */
  fileId?: number;
  ids?: number[];
}

export interface KbCounts {
  total: number;
  stale: number;
  missing: number;
  /** Entries that are stale or have a missing source. */
  attention: number;
  drafts: number;
}

type Row = Record<string, SqlValue>;

export function isKbOwner(v: unknown): v is KbOwner {
  return v === 'company' || v === 'personal' || v === 'unset';
}

// ------------------------------------------------------------------------------------------------ types

export function kbTypes(store: Store): string[] {
  const t = store.getConfig().kbTypes;
  return Array.isArray(t) && t.length ? t.map(String) : [...DEFAULT_KB_TYPES];
}

/** Add a user-defined 类型 (no-op when it exists). Returns the full list. */
export function addKbType(store: Store, name: string): string[] {
  const n = name.trim();
  if (!n) throw new Error('类型名称不能为空');
  if (n.length > 20) throw new Error('类型名称太长了（最多 20 个字）');
  const list = kbTypes(store);
  if (list.includes(n)) return list;
  const next = [...list, n];
  store.setConfig({ kbTypes: next });
  return next;
}

/** A type can be removed from the pick list when no entry uses it; entries are never touched. */
export function removeKbType(store: Store, name: string): string[] {
  const used = Number(store.get<Row>('SELECT COUNT(*) AS n FROM kb_entries WHERE type = ?', [name])!.n);
  if (used) throw new Error(`还有 ${used} 条知识是「${name}」类型，先改掉它们的类型再删`);
  const next = kbTypes(store).filter((t) => t !== name);
  store.setConfig({ kbTypes: next });
  return next;
}

// ------------------------------------------------------------------------------------------------ stamps

interface Stamp {
  name: string;
  path: string;
  fingerprint: string | null;
  size: number;
  mtime: number;
  /** Current file of the file's version group, or the file itself. */
  latestId: number;
}

/** What a source link records about its file right now (null when the file is not in the index). */
export function stampOf(store: Store, fileId: number): Stamp | null {
  const f = store.get<Row>(
    `SELECT f.id, f.name, f.path, f.hash_partial, f.size, f.mtime,
      (SELECT g.current_file_id FROM version_members vm JOIN version_groups g ON g.id = vm.group_id WHERE vm.file_id = f.id) AS cur_id
     FROM files f WHERE f.id = ?`,
    [fileId],
  );
  if (!f) return null;
  return {
    name: String(f.name), path: String(f.path), fingerprint: (f.hash_partial as string) ?? null, size: Number(f.size), mtime: Number(f.mtime),
    latestId: f.cur_id === null || f.cur_id === undefined ? Number(f.id) : Number(f.cur_id),
  };
}

function contentChanged(s: Row): boolean {
  if (s.fingerprint && s.hash_partial) return String(s.fingerprint) !== String(s.hash_partial);
  // No fingerprint on one side (file was locked while scanning): fall back to size and modification time.
  if (s.file_size === null || s.file_size === undefined) return false;
  return Number(s.file_size) !== Number(s.fsize) || Math.abs(Number(s.file_mtime ?? 0) - Number(s.fmtime ?? 0)) > 1000;
}

// ------------------------------------------------------------------------------------------------ reading

function loadSources(store: Store, entryIds?: number[]): Map<number, KbSource[]> {
  const where = entryIds ? `WHERE s.entry_id IN (${entryIds.map(() => '?').join(',') || 'NULL'})` : '';
  const rows = store.all<Row>(
    `SELECT s.*, f.id AS fid, f.name AS fname, f.path AS fpath, f.hash_partial, f.size AS fsize, f.mtime AS fmtime,
      (SELECT g.current_file_id FROM version_members vm JOIN version_groups g ON g.id = vm.group_id WHERE vm.file_id = f.id) AS cur_id
     FROM kb_sources s LEFT JOIN files f ON f.id = s.file_id ${where} ORDER BY s.entry_id, s.sort, s.id`,
    entryIds ?? [],
  );
  const latestIds = [...new Set(rows.filter((r) => r.cur_id !== null && r.cur_id !== undefined).map((r) => Number(r.cur_id)))];
  const names = new Map<number, string>();
  for (let i = 0; i < latestIds.length; i += 500) {
    const part = latestIds.slice(i, i + 500);
    for (const n of store.all<Row>(`SELECT id, name FROM files WHERE id IN (${part.map(() => '?').join(',')})`, part)) names.set(Number(n.id), String(n.name));
  }
  const out = new Map<number, KbSource[]>();
  for (const r of rows) {
    const fid = r.fid === null || r.fid === undefined ? null : Number(r.fid);
    let state: SourceState = 'ok';
    let stateText = '';
    let latest: KbSource['latest'] = null;
    if (fid === null) {
      state = 'missing';
      stateText = '文件已不在库里（被删除、移走，或所在文件夹取消了关联）';
    } else {
      const nowLatest = r.cur_id === null || r.cur_id === undefined ? fid : Number(r.cur_id);
      const stamped = r.latest_id === null || r.latest_id === undefined ? fid : Number(r.latest_id);
      if (nowLatest !== fid && nowLatest !== stamped) {
        state = 'newer';
        latest = { id: nowLatest, name: names.get(nowLatest) ?? '' };
        stateText = `有了新版本：${latest.name}`;
      } else if (contentChanged(r)) {
        state = 'changed';
        stateText = '文件内容在引用之后改过';
      }
    }
    const src: KbSource = {
      id: Number(r.id), entryId: Number(r.entry_id), fileId: fid, fileName: String(fid === null ? r.file_name ?? '' : r.fname), filePath: String(fid === null ? r.file_path ?? '' : r.fpath),
      snippet: String(r.snippet ?? ''), location: String(r.location ?? ''), state, stateText, latest, linkedAt: Number(r.linked_at ?? 0),
    };
    if (!out.has(src.entryId)) out.set(src.entryId, []);
    out.get(src.entryId)!.push(src);
  }
  return out;
}

function loadTags(store: Store): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const r of store.all<Row>('SELECT kt.entry_id, t.name FROM kb_tags kt JOIN tags t ON t.id = kt.tag_id ORDER BY t.name')) {
    const id = Number(r.entry_id);
    if (!out.has(id)) out.set(id, []);
    out.get(id)!.push(String(r.name));
  }
  return out;
}

function mapEntry(r: Row, sources: KbSource[], tags: string[]): KbEntry {
  return {
    id: Number(r.id), question: String(r.question), answer: String(r.answer ?? ''), type: String(r.type ?? ''), owner: isKbOwner(r.owner) ? r.owner : 'unset',
    status: r.status === 'draft' ? 'draft' : 'active', origin: r.origin === 'ai' ? 'ai' : 'manual', tags, sources,
    createdAt: Number(r.created_at ?? 0), updatedAt: Number(r.updated_at ?? 0), confirmedAt: r.confirmed_at === null || r.confirmed_at === undefined ? null : Number(r.confirmed_at),
    stale: sources.some((s) => s.state === 'changed' || s.state === 'newer'), missing: sources.some((s) => s.state === 'missing'),
  };
}

const norm = (s: string) => foldForSearch(s).toLowerCase();

/** Text an entry is searched in (question, answer, type, owner, tags, source names and snippets). */
export function entryHaystack(e: KbEntry): string {
  return norm([e.question, e.answer, e.type, OWNER_LABEL[e.owner], e.tags.join(' '), ...e.sources.flatMap((s) => [s.fileName, s.snippet, s.location])].join('\n'));
}

export function listEntries(store: Store, filter: KbFilter = {}): KbEntry[] {
  const where: string[] = ['status = ?'];
  const params: SqlValue[] = [filter.status ?? 'active'];
  if (filter.type !== undefined && filter.type !== '') {
    where.push('type = ?');
    params.push(filter.type === UNTYPED_LABEL ? '' : filter.type);
  }
  if (filter.owner) {
    where.push('owner = ?');
    params.push(filter.owner);
  }
  if (filter.ids) {
    if (!filter.ids.length) return [];
    where.push(`id IN (${filter.ids.map(() => '?').join(',')})`);
    params.push(...filter.ids);
  }
  if (filter.fileId !== undefined) {
    where.push('id IN (SELECT entry_id FROM kb_sources WHERE file_id = ?)');
    params.push(filter.fileId);
  }
  const rows = store.all<Row>(`SELECT * FROM kb_entries WHERE ${where.join(' AND ')}`, params);
  if (!rows.length) return [];
  const sources = loadSources(store);
  const tags = loadTags(store);
  let list = rows.map((r) => mapEntry(r, sources.get(Number(r.id)) ?? [], tags.get(Number(r.id)) ?? []));
  if (filter.state === 'stale') list = list.filter((e) => e.stale);
  if (filter.state === 'missing') list = list.filter((e) => e.missing);
  if (filter.state === 'attention') list = list.filter((e) => e.stale || e.missing);
  for (const t of filter.tags ?? []) {
    // A parent tag includes its children; aliases resolve to their tag (same rule as file filters).
    const names = store.expandTagNames([t]);
    list = list.filter((e) => e.tags.some((x) => names.has(x)));
  }
  const terms = norm(filter.q ?? '').trim().split(/\s+/).filter(Boolean);
  if (terms.length) {
    const tagSets = terms.map((t) => store.expandTagNames([t]));
    list = list.filter((e) => {
      const hay = entryHaystack(e);
      return terms.every((t, i) => hay.includes(t) || e.tags.some((x) => tagSets[i].has(x)));
    });
  }
  const sort = filter.sort ?? 'updated_desc';
  list.sort((a, b) => {
    switch (sort) {
      case 'created_desc': return b.createdAt - a.createdAt || b.id - a.id;
      case 'created_asc': return a.createdAt - b.createdAt || a.id - b.id;
      case 'question_asc': return a.question.localeCompare(b.question, 'zh') || a.id - b.id;
      default: return b.updatedAt - a.updatedAt || b.id - a.id;
    }
  });
  return list;
}

export function getEntry(store: Store, id: number): KbEntry | null {
  const r = store.get<Row>('SELECT * FROM kb_entries WHERE id = ?', [id]);
  if (!r) return null;
  return mapEntry(r, loadSources(store, [id]).get(id) ?? [], loadTags(store).get(id) ?? []);
}

/** Confirmed entries that cite a file (for the file detail panel). */
export function entriesForFile(store: Store, fileId: number): KbEntry[] {
  return listEntries(store, { fileId, status: 'active' });
}

export function kbCounts(store: Store): KbCounts {
  const active = listEntries(store, { status: 'active' });
  const drafts = Number(store.get<Row>("SELECT COUNT(*) AS n FROM kb_entries WHERE status = 'draft'")!.n);
  return {
    total: active.length, stale: active.filter((e) => e.stale).length, missing: active.filter((e) => e.missing).length,
    attention: active.filter((e) => e.stale || e.missing).length, drafts,
  };
}

// ------------------------------------------------------------------------------------------------ writing

function setEntryTags(store: Store, entryId: number, names: string[]) {
  store.db.run('DELETE FROM kb_tags WHERE entry_id = ?', [entryId]);
  const clean = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  for (const name of clean) {
    const tid = store.ensureTag(name);
    if (tid !== null) store.db.run('INSERT OR IGNORE INTO kb_tags (entry_id, tag_id) VALUES (?, ?)', [entryId, tid]);
  }
  store.pruneTags();
}

/** Create or update an entry. Sources are written in the given order. */
export function saveEntry(store: Store, input: KbEntryInput, now = Date.now()): KbEntry {
  const question = String(input.question ?? '').trim();
  if (!question) throw new Error('问题不能为空');
  if (question.length > 300) throw new Error('问题太长了（最多 300 个字），细节请写在回答里');
  const answer = String(input.answer ?? '').replace(/\r\n/g, '\n').trim();
  const type = String(input.type ?? '').trim();
  const owner: KbOwner = isKbOwner(input.owner) ? input.owner : 'unset';
  const existing = input.id ? store.get<Row>('SELECT * FROM kb_entries WHERE id = ?', [input.id]) : undefined;
  if (input.id && !existing) throw new Error('这条知识已经不存在了');
  const status: KbStatus = input.status ?? (existing?.status === 'draft' ? 'draft' : 'active');
  const origin = input.origin ?? (existing?.origin === 'ai' ? 'ai' : 'manual');
  if (type && !kbTypes(store).includes(type)) addKbType(store, type);

  const old = new Map<number, Row>();
  if (input.id) for (const r of store.all<Row>('SELECT * FROM kb_sources WHERE entry_id = ?', [input.id])) old.set(Number(r.id), r);
  // Resolve every source before touching anything, so a bad one leaves the entry as it was.
  const rows: SqlValue[][] = [];
  const seen = new Set<string>();
  for (const s of input.sources ?? []) {
    const snippet = String(s.snippet ?? '').trim().slice(0, 2000);
    const location = String(s.location ?? '').trim().slice(0, 200);
    const prev = s.id ? old.get(s.id) : undefined;
    if (s.fileId === null || s.fileId === undefined) {
      // A source whose file is gone can only be carried over, not created.
      if (!prev) continue;
      const key = `x:${prev.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push([null, String(prev.file_name ?? ''), String(prev.file_path ?? ''), snippet, location, prev.fingerprint ?? null, prev.file_size ?? null, prev.file_mtime ?? null, prev.latest_id ?? null, Number(prev.linked_at ?? now)]);
      continue;
    }
    const key = `${s.fileId}|${snippet}|${location}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const st = stampOf(store, s.fileId);
    if (!st) throw new Error('出处里有一个文件已经不在库里了，请去掉它或重新选择');
    if (prev && Number(prev.file_id) === s.fileId && !input.restamp) {
      rows.push([s.fileId, st.name, st.path, snippet, location, prev.fingerprint ?? null, prev.file_size ?? null, prev.file_mtime ?? null, prev.latest_id ?? null, Number(prev.linked_at ?? now)]);
    } else {
      rows.push([s.fileId, st.name, st.path, snippet, location, st.fingerprint, st.size, st.mtime, st.latestId, now]);
    }
  }

  let id = input.id ?? 0;
  store.transaction(() => {
    if (id) {
      store.db.run('UPDATE kb_entries SET question = ?, answer = ?, type = ?, owner = ?, status = ?, origin = ?, updated_at = ? WHERE id = ?', [question, answer, type, owner, status, origin, now, id]);
      if (input.restamp) store.db.run('UPDATE kb_entries SET confirmed_at = ? WHERE id = ?', [now, id]);
    } else {
      store.db.run('INSERT INTO kb_entries (question, answer, type, owner, status, origin, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)', [question, answer, type, owner, status, origin, now, now]);
      id = store.lastId();
    }
    if (input.sources !== undefined || !input.id) {
      store.db.run('DELETE FROM kb_sources WHERE entry_id = ?', [id]);
      rows.forEach((r, i) =>
        store.db.run('INSERT INTO kb_sources (entry_id, file_id, file_name, file_path, snippet, location, fingerprint, file_size, file_mtime, latest_id, linked_at, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', [id, ...r, i]),
      );
    }
    if (input.tags !== undefined || !input.id) setEntryTags(store, id, input.tags ?? []);
  });
  store.touch();
  return getEntry(store, id)!;
}

export function deleteEntry(store: Store, id: number) {
  store.transaction(() => {
    // Canvas: knowledge cards of this entry stay as dead cards that keep the question; cards the entry was made
    // from lose their 「已入知识库」 mark (they can be added again).
    store.db.run("UPDATE project_items SET text = COALESCE((SELECT question FROM kb_entries WHERE id = ?), text), kb_id = NULL WHERE kb_id = ? AND type = 'knowledge'", [id, id]);
    store.db.run('UPDATE project_items SET kb_id = NULL WHERE kb_id = ?', [id]);
    store.db.run('DELETE FROM kb_sources WHERE entry_id = ?', [id]);
    store.db.run('DELETE FROM kb_tags WHERE entry_id = ?', [id]);
    store.db.run('DELETE FROM kb_entries WHERE id = ?', [id]);
    store.pruneTags();
  });
  store.touch();
}

/**
 * 「确认仍然有效」: the owner checked the entry against the files as they are now. Every source takes a fresh stamp
 * (missing files cannot be stamped and stay missing).
 */
export function confirmEntry(store: Store, id: number, now = Date.now()): KbEntry {
  if (!store.get('SELECT 1 FROM kb_entries WHERE id = ?', [id])) throw new Error('这条知识已经不存在了');
  store.transaction(() => {
    for (const s of store.all<Row>('SELECT id, file_id FROM kb_sources WHERE entry_id = ? AND file_id IS NOT NULL', [id])) {
      const st = stampOf(store, Number(s.file_id));
      if (!st) continue;
      store.db.run('UPDATE kb_sources SET fingerprint = ?, file_size = ?, file_mtime = ?, latest_id = ?, file_name = ?, file_path = ? WHERE id = ?', [st.fingerprint, st.size, st.mtime, st.latestId, st.name, st.path, Number(s.id)]);
    }
    store.db.run('UPDATE kb_entries SET confirmed_at = ? WHERE id = ?', [now, id]);
  });
  store.touch();
  return getEntry(store, id)!;
}

/** Point a source at the newer current version of its file and stamp it. */
export function useLatestVersion(store: Store, sourceId: number, now = Date.now()): KbEntry {
  const s = store.get<Row>('SELECT id, entry_id, file_id FROM kb_sources WHERE id = ?', [sourceId]);
  if (!s || s.file_id === null) throw new Error('这个出处已经不存在了');
  const cur = stampOf(store, Number(s.file_id));
  if (!cur || cur.latestId === Number(s.file_id)) throw new Error('这个文件没有更新的版本');
  const st = stampOf(store, cur.latestId);
  if (!st) throw new Error('新版本的文件不在库里');
  store.run('UPDATE kb_sources SET file_id = ?, file_name = ?, file_path = ?, fingerprint = ?, file_size = ?, file_mtime = ?, latest_id = ?, linked_at = ? WHERE id = ?', [cur.latestId, st.name, st.path, st.fingerprint, st.size, st.mtime, st.latestId, now, sourceId]);
  store.run('UPDATE kb_entries SET updated_at = ? WHERE id = ?', [now, Number(s.entry_id)]);
  return getEntry(store, Number(s.entry_id))!;
}

/** 待确认 → 入库. */
export function confirmDraft(store: Store, id: number, now = Date.now()): KbEntry {
  const r = store.get<Row>('SELECT status FROM kb_entries WHERE id = ?', [id]);
  if (!r) throw new Error('这条草稿已经不存在了');
  store.run("UPDATE kb_entries SET status = 'active', updated_at = ? WHERE id = ?", [now, id]);
  return getEntry(store, id)!;
}

/**
 * Sources whose file left the index and came back at the same path (folder unlinked and linked again, drive
 * re-attached under a new index) are connected again. The old stamp is kept, so a file that changed meanwhile is
 * flagged 可能过期 rather than silently accepted. Returns the number of links repaired.
 */
export function relinkMissingSources(store: Store): number {
  const rows = store.all<Row>("SELECT s.id, f.id AS fid FROM kb_sources s JOIN files f ON f.path = s.file_path WHERE s.file_id IS NULL AND s.file_path <> ''");
  if (!rows.length) return 0;
  store.transaction(() => {
    for (const r of rows) store.db.run('UPDATE kb_sources SET file_id = ? WHERE id = ?', [Number(r.fid), Number(r.id)]);
  });
  store.touch();
  return rows.length;
}

export interface SourceDiff {
  sourceId: number;
  fileId: number;
  fileName: string;
  latestFileId: number | null;
  latestFileName: string;
  oldSnippet: string;
  matchedPassage: string;
  line: number | null;
  changedNums: { old: string; now: string }[];
  addedLines: string[];
  removedLines: string[];
  noText: boolean;
}

function diffTokens(s: string): string[] {
  const out = new Set<string>();
  const folded = foldForSearch(s).toLowerCase();
  for (const m of folded.match(/[a-z0-9._-]+/g) ?? []) if (m.length >= 2) out.add(m);
  for (const seg of folded.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (seg.length === 1) out.add(seg);
    for (let i = 0; i < seg.length - 1; i++) out.add(seg.slice(i, i + 2));
  }
  return [...out];
}

function numTokens(s: string): string[] {
  return [...(foldForSearch(s).match(/\d+(?:[./:-]\d+)*(?:%|元|美元|天|日|USD|RMB)?/gi) ?? [])];
}

/** Locate the matching passage in updated file text for a stale source snippet and compute diff hints. */
export function computeSourceDiff(
  oldSnippet: string,
  newText: string,
  queryHint = '',
): { matchedPassage: string; line: number | null; changedNums: { old: string; now: string }[]; addedLines: string[]; removedLines: string[] } {
  const cleanNew = String(newText ?? '').replace(/\r\n/g, '\n').trim();
  const cleanOld = String(oldSnippet ?? '').replace(/\r\n/g, '\n').trim();
  if (!cleanNew) {
    return { matchedPassage: '', line: null, changedNums: [], addedLines: [], removedLines: cleanOld ? cleanOld.split('\n').filter(Boolean) : [] };
  }
  const lines = cleanNew.split('\n');
  const needle = diffTokens(cleanOld || queryHint);
  let bestStart = 0;
  let bestScore = -1;
  const winSize = Math.min(4, Math.max(1, lines.length));
  for (let i = 0; i <= Math.max(0, lines.length - winSize); i++) {
    const chunk = lines.slice(i, i + winSize).join('\n');
    const chunkLow = foldForSearch(chunk).toLowerCase();
    let score = 0;
    for (const tk of needle) if (chunkLow.includes(tk)) score += tk.length > 2 ? 2 : 1;
    if (score > bestScore) {
      bestScore = score;
      bestStart = i;
    }
  }
  const from = bestScore > 0 ? Math.max(0, bestStart - 1) : 0;
  const to = bestScore > 0 ? Math.min(lines.length, bestStart + winSize + 1) : Math.min(lines.length, 6);
  const matchedPassage = lines.slice(from, to).join('\n').trim();
  const line = from + 1;

  const oldNums = numTokens(cleanOld);
  const newNums = numTokens(matchedPassage);
  const changedNums: { old: string; now: string }[] = [];
  const oldSet = new Set(oldNums);
  const newSet = new Set(newNums);
  const removedNums = oldNums.filter((x) => !newSet.has(x));
  const addedNums = newNums.filter((x) => !oldSet.has(x));
  const maxPairs = Math.min(6, Math.max(removedNums.length, addedNums.length));
  for (let i = 0; i < maxPairs; i++) {
    if (removedNums[i] || addedNums[i]) {
      changedNums.push({ old: removedNums[i] ?? '—', now: addedNums[i] ?? '—' });
    }
  }

  const oldLines = cleanOld.split('\n').map((l) => l.trim()).filter(Boolean);
  const newLines = matchedPassage.split('\n').map((l) => l.trim()).filter(Boolean);
  const oldLineSet = new Set(oldLines);
  const newLineSet = new Set(newLines);
  const removedLines = oldLines.filter((l) => !newLineSet.has(l));
  const addedLines = newLines.filter((l) => !oldLineSet.has(l));
  return { matchedPassage, line, changedNums, addedLines, removedLines };
}
