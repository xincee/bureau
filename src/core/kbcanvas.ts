import { findQuote, type TextIndex } from './kbsearch';
import { getBoard, type BoardItem } from './projects';
import type { Store } from './store';

/**
 * v0.5 画布 → 知识库. Turns the cards selected on a canvas (or one item of an AI result) into the starting content of
 * the knowledge editor: question and answer from the card text, sources = the files the cards point to, and for each
 * source a snippet when the card really quotes that file. Nothing is saved here — the owner edits and saves in the
 * same editor as everywhere else; the cards are linked to the new entry afterwards so they are not added twice.
 */

export interface PrefillSource {
  fileId: number;
  name: string;
  snippet: string;
  location: string;
}

export interface KbPrefill {
  question: string;
  answer: string;
  type?: string;
  sources: PrefillSource[];
}

export interface CardPrefill extends KbPrefill {
  /** Cards the new entry will be linked to (the selected ones that are not in the knowledge base yet). */
  itemIds: string[];
  /** Entries some of the selected cards already belong to (knowledge cards, or cards added earlier). */
  existing: { entryId: number; question: string; itemIds: string[] }[];
}

const MAX_QUESTION = 60;

/** First line of a text as a title: citations and list / heading marks removed, cut at a sensible length. */
export function titleFrom(text: string): string {
  const line = text.split('\n').map((l) => l.trim()).find((l) => l && !/^AI 草稿（请核对）$/.test(l)) ?? '';
  const t = line.replace(/\s*\[#?\d+\]/g, '').replace(/\s*（见 [^）]+）/g, '').replace(/^[#>\-*\d.、\s]+/, '').replace(/[。；;，,：:\s]+$/, '').trim();
  if (t.length <= MAX_QUESTION) return t;
  const cut = t.slice(0, MAX_QUESTION);
  const stop = Math.max(cut.lastIndexOf('，'), cut.lastIndexOf('。'), cut.lastIndexOf('；'), cut.lastIndexOf(','), cut.lastIndexOf(' '));
  return (stop >= 12 ? cut.slice(0, stop) : cut).trim();
}

/** Passages a card presents as quotes: text inside 「」 “” "" quotation marks. */
export function quotedParts(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/「([^」\n]{4,200})」|“([^”\n]{4,200})”|"([^"\n]{4,200})"/g)) out.push((m[1] ?? m[2] ?? m[3]).trim());
  return out;
}

/**
 * The part of a card's text that really comes from a file: a quoted passage found in the file's text, or else a whole
 * line of the card found there word for word. '' when the card does not quote the file.
 */
export function snippetFor(cardText: string, fileText: string): { snippet: string; line: number } | null {
  if (!fileText.trim()) return null;
  for (const q of quotedParts(cardText)) {
    const hit = findQuote(fileText, q);
    if (hit) return { snippet: hit.exact, line: hit.line };
  }
  for (const raw of cardText.split('\n')) {
    const l = raw.replace(/\[#?\d+\]/g, '').replace(/（见 [^）]+）/g, '').replace(/^[#>\-*\d.、\s]+/, '').trim();
    if (l.length < 8) continue;
    const hit = findQuote(fileText, l);
    if (hit) return { snippet: hit.exact, line: hit.line };
  }
  return null;
}

interface FileRef { id: number; name: string }

/**
 * Starting content from pieces of text and the files they are about. `[#12]` (an AI answer citing file 12) and
 * `（见 文件名）` (the same citation after it was put on a canvas) become `[n]`, the number of that file among the sources.
 */
export function prefillFromText(texts: string[], files: FileRef[], content: TextIndex | null, known: FileRef[] = [], quote?: string): KbPrefill {
  const sources: PrefillSource[] = [];
  const index = new Map<number, number>();
  const add = (f: FileRef) => {
    if (!index.has(f.id)) {
      sources.push({ fileId: f.id, name: f.name, snippet: '', location: '' });
      index.set(f.id, sources.length);
    }
    return index.get(f.id)!;
  };
  for (const f of files) add(f);
  const byId = new Map([...files, ...known].map((f) => [f.id, f]));
  const byName = new Map([...files, ...known].map((f) => [f.name, f]));
  const body = texts.map((t) => t.replace(/^AI 草稿（请核对）\n/, '').trim()).filter(Boolean).map((t) =>
    t.replace(/\s*\[#(\d+)\]/g, (m, id) => {
      const f = byId.get(Number(id));
      return f ? ` [${add(f)}]` : '';
    }).replace(/\s*（见 ([^）]+)）/g, (m, name) => {
      const f = byName.get(String(name).trim());
      return f ? ` [${add(f)}]` : m;
    }),
  );
  // `quote`: the words the caller already knows were taken from the file (an AI extraction keeps them).
  const all = quote ? `「${quote}」\n${texts.join('\n')}` : texts.join('\n');
  for (const s of sources) {
    const hit = snippetFor(all, content?.get(s.fileId)?.text ?? '');
    if (hit) {
      s.snippet = hit.snippet;
      s.location = `提取文字第 ${hit.line} 行`;
    }
  }
  return { question: titleFrom(body[0] ?? ''), answer: body.join('\n\n'), sources };
}

/**
 * The cards selected on a canvas → editor content. Text comes from notes and labels; sources are the files of the
 * selected file cards, the files those notes cite, and the file cards a selected note is connected to by a line.
 * Frames only group things and are ignored. Cards that already belong to a knowledge entry are reported in
 * `existing` and left out, so the same content is not added twice.
 */
export function prefillFromCards(store: Store, content: TextIndex | null, projectId: number, itemIds: string[]): CardPrefill {
  const board = getBoard(store, projectId);
  const want = new Set(itemIds);
  const chosen = board.items.filter((i) => want.has(i.id) && i.type !== 'frame');
  const live = new Map(board.files.map((f) => [f.id, f]));
  const existing = new Map<number, { entryId: number; question: string; itemIds: string[] }>();
  const fresh: BoardItem[] = [];
  for (const it of chosen) {
    const c = it.kbId !== null ? board.kb.find((k) => k.id === it.kbId) : undefined;
    if (c) {
      if (!existing.has(c.id)) existing.set(c.id, { entryId: c.id, question: c.question, itemIds: [] });
      existing.get(c.id)!.itemIds.push(it.id);
    } else if (it.type !== 'knowledge') fresh.push(it);
  }
  const ref = (i: BoardItem): FileRef | null => (i.type === 'file' && i.fileId !== null && live.has(i.fileId) ? { id: i.fileId, name: live.get(i.fileId)!.name } : null);
  const files: FileRef[] = [];
  const push = (f: FileRef | null) => {
    if (f && !files.some((x) => x.id === f.id)) files.push(f);
  };
  for (const it of fresh) push(ref(it));
  const texts = fresh.filter((i) => i.type === 'note' || i.type === 'text').sort((a, b) => a.y - b.y || a.x - b.x);
  const freshIds = new Set(texts.map((i) => i.id));
  const byId = new Map(board.items.map((i) => [i.id, i]));
  for (const e of board.edges) {
    const other = freshIds.has(e.from) ? byId.get(e.to) : freshIds.has(e.to) ? byId.get(e.from) : undefined;
    if (other) push(ref(other));
  }
  const pre = prefillFromText(texts.map((i) => i.text), files, content, board.files.map((f) => ({ id: f.id, name: f.name })));
  return { ...pre, itemIds: fresh.map((i) => i.id), existing: [...existing.values()] };
}
