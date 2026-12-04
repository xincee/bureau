import { makeSnippet } from './content';
import { entryHaystack, listEntries, type KbEntry } from './knowledge';
import { foldForSearch } from './ocrtext';
import type { Store } from './store';

/**
 * v0.4 问答 (search-style, works with no AI at all).
 *
 * The content index is plain text searched with LIKE (sql.js has no Chinese tokenizer), which is right for a typed
 * keyword but not for a whole question. So a question is cut into terms — Latin words / numbers and Chinese bigrams,
 * after dropping question words (什么、怎么、多少 …) and particles — and every candidate (knowledge entry, passage of
 * file text) is scored by how much of the question it covers. Terms are weighted by rarity, so a word that appears in
 * every document (「轮毂」 in a wheel factory's library) counts for little and the words that make the question
 * specific count for a lot. When nothing covers enough of the question the answer is 「资料里没有找到」.
 */

/** The document text index as far as this module needs it (ContentIndex satisfies it). */
export interface TextIndex {
  search(term: string): number[];
  get(fileId: number): { text: string } | undefined;
  count(): number;
}

export const NOT_FOUND = '资料里没有找到';
/** Share of the question's (rarity-weighted) terms a candidate must contain to count as a match. */
export const MIN_COVERAGE = 0.45;
const MAX_TERMS = 24;
const MAX_FILES = 30;
const PASSAGE_CHARS = 220;

// Longest first, so 「为什么」 goes before 「什么」.
const STOP_WORDS = [
  '可不可以', '能不能', '有没有', '是不是', '告诉我', '为什么', '是什么', '怎么样', '怎么办', '什么', '怎么', '怎样', '如何', '为何', '哪些', '哪个', '哪里', '哪儿', '哪家', '哪位',
  '多少', '多久', '多长', '多大', '几个', '几天', '是否', '可以', '请问', '一下', '我们', '你们', '他们', '需要', '应该', '还是', '或者', '以及', '谁',
].sort((a, b) => b.length - a.length);
const STOP_CHARS = /[的了吗呢吧啊呀嘛么是在和与及或找]/g;
const CJK_RUN = /[㐀-䶿一-鿿]+/g;
const LATIN = /[a-z0-9][a-z0-9.\-/%]*[a-z0-9%]|[a-z0-9]{2,}/g;

const norm = (s: string) => foldForSearch(s).toLowerCase();

/** Search terms of a question: Latin words / numbers and Chinese bigrams, without question words and particles. */
export function queryTerms(question: string): string[] {
  const q = norm(question);
  const out = new Set<string>();
  for (const w of q.match(LATIN) ?? []) if (w.length >= 2) out.add(w);
  let cjk = q;
  for (const w of STOP_WORDS) cjk = cjk.split(w).join(' ');
  cjk = cjk.replace(STOP_CHARS, ' ');
  for (const run of cjk.match(CJK_RUN) ?? []) {
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  }
  if (!out.size) {
    // A one-character question, or only question words: fall back to what was typed.
    const rest = q.replace(/[\s?？!！。，,.;；:：]+/g, '');
    if (rest) out.add(rest);
  }
  return [...out].slice(0, MAX_TERMS);
}

/** Longer runs of the question (3+ Chinese characters between stop words): matching one whole is a strong signal. */
export function queryPhrases(question: string): string[] {
  let cjk = norm(question);
  for (const w of STOP_WORDS) cjk = cjk.split(w).join(' ');
  cjk = cjk.replace(STOP_CHARS, ' ');
  return [...new Set((cjk.match(CJK_RUN) ?? []).filter((r) => r.length >= 3))];
}

export interface Passage {
  text: string;
  /** 1-based line numbers in the extracted text. */
  lineFrom: number;
  lineTo: number;
}

/** Cut extracted text into passages of a few lines (about PASSAGE_CHARS characters). */
export function splitPassages(text: string, size = PASSAGE_CHARS): Passage[] {
  const out: Passage[] = [];
  const lines = text.split('\n');
  let buf: string[] = [];
  let from = 1;
  let len = 0;
  const flush = (to: number) => {
    if (buf.length) out.push({ text: buf.join('\n'), lineFrom: from, lineTo: to });
    buf = [];
    len = 0;
  };
  lines.forEach((raw, i) => {
    const line = raw.trim();
    const no = i + 1;
    if (!line) return;
    if (line.length > size * 2) {
      // A very long line (a paragraph exported as one line): cut it into pieces of its own.
      flush(no - 1);
      for (let p = 0; p < line.length; p += size * 1.5) out.push({ text: line.slice(p, p + size * 1.5), lineFrom: no, lineTo: no });
      from = no + 1;
      return;
    }
    if (len && len + line.length > size) flush(no - 1);
    if (!buf.length) from = no;
    buf.push(line);
    len += line.length;
  });
  flush(lines.length);
  return out;
}

export function locationText(p: { lineFrom: number; lineTo: number }): string {
  return p.lineFrom === p.lineTo ? `提取文字第 ${p.lineFrom} 行` : `提取文字第 ${p.lineFrom}–${p.lineTo} 行`;
}

export interface EntryHit {
  entry: KbEntry;
  score: number;
  coverage: number;
  /** Part of the answer around the first matching term. */
  excerpt: string;
}

export interface PassageHit {
  fileId: number;
  fileName: string;
  filePath: string;
  text: string;
  lineFrom: number;
  lineTo: number;
  location: string;
  score: number;
  coverage: number;
}

export interface AskResult {
  question: string;
  terms: string[];
  entries: EntryHit[];
  passages: PassageHit[];
  /** false → the UI says 「资料里没有找到」. */
  found: boolean;
}

export interface AskOptions {
  maxEntries?: number;
  maxPassages?: number;
  perFile?: number;
}

/** Find the knowledge entries and file passages that best match a question. Never invents anything. */
export function ask(store: Store, content: TextIndex | null, question: string, opts: AskOptions = {}): AskResult {
  const terms = queryTerms(question);
  const res: AskResult = { question: question.trim(), terms, entries: [], passages: [], found: false };
  if (!terms.length) return res;
  const phrases = queryPhrases(question);
  const entries = listEntries(store, { status: 'active' });
  const hays = entries.map((e) => ({ e, hay: entryHaystack(e), q: norm(e.question), meta: norm(`${e.type} ${e.tags.join(' ')}`) }));

  // Rarity of each term over everything searchable: knowledge entries + files with extracted text.
  const fileHits = new Map<string, number[]>();
  for (const t of terms) fileHits.set(t, content ? content.search(t) : []);
  const total = entries.length + (content?.count() ?? 0);
  const weight = new Map<string, number>();
  for (const t of terms) {
    const df = hays.filter((h) => h.hay.includes(t)).length + fileHits.get(t)!.length;
    weight.set(t, Math.log(1 + total / (1 + df)));
  }
  const all = terms.reduce((a, t) => a + weight.get(t)!, 0) || 1;
  const cover = (has: (t: string) => boolean) => terms.reduce((a, t) => a + (has(t) ? weight.get(t)! : 0), 0) / all;

  for (const h of hays) {
    const coverage = cover((t) => h.hay.includes(t));
    if (coverage < MIN_COVERAGE) continue;
    let score = 0;
    for (const t of terms) {
      if (!h.hay.includes(t)) continue;
      score += weight.get(t)! * (h.q.includes(t) ? 3 : h.meta.includes(t) ? 2 : 1);
    }
    for (const p of phrases) if (h.hay.includes(p)) score += all * (h.q.includes(p) ? 1 : 0.5);
    res.entries.push({ entry: h.e, score, coverage, excerpt: makeSnippet(h.e.answer, terms, 60) ?? h.e.answer.slice(0, 120) });
  }
  res.entries.sort((a, b) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt);
  res.entries = res.entries.slice(0, opts.maxEntries ?? 5);

  if (content) {
    // Files containing the most (weighted) terms first; passages are then scored inside those.
    const perFile = new Map<number, number>();
    for (const t of terms) for (const id of fileHits.get(t)!) perFile.set(id, (perFile.get(id) ?? 0) + weight.get(t)!);
    const candidates = [...perFile.entries()].filter(([, w]) => w / all >= MIN_COVERAGE).sort((a, b) => b[1] - a[1]).slice(0, MAX_FILES);
    const hits: PassageHit[] = [];
    for (const [fileId] of candidates) {
      const f = store.get<{ name: string; path: string }>('SELECT name, path FROM files WHERE id = ?', [fileId]);
      const text = content.get(fileId)?.text;
      if (!f || !text) continue;
      const mine: PassageHit[] = [];
      for (const p of splitPassages(text)) {
        const low = p.text.toLowerCase();
        const coverage = cover((t) => low.includes(t));
        if (coverage < MIN_COVERAGE) continue;
        let score = terms.reduce((a, t) => a + (low.includes(t) ? weight.get(t)! : 0), 0);
        for (const ph of phrases) if (low.includes(ph)) score += all * 0.5;
        mine.push({ fileId, fileName: String(f.name), filePath: String(f.path), text: p.text, lineFrom: p.lineFrom, lineTo: p.lineTo, location: locationText(p), score, coverage });
      }
      mine.sort((a, b) => b.score - a.score || a.lineFrom - b.lineFrom);
      hits.push(...mine.slice(0, opts.perFile ?? 2));
    }
    hits.sort((a, b) => b.score - a.score || a.fileName.localeCompare(b.fileName, 'zh') || a.lineFrom - b.lineFrom);
    res.passages = hits.slice(0, opts.maxPassages ?? 8);
  }
  res.found = res.entries.length > 0 || res.passages.length > 0;
  return res;
}

// ------------------------------------------------------------------------------------------------ quotes

const SKIP = /[\s　-〿＀-／：-＠［-｀｛-･!-/:-@[-`{-~—…·“”‘’]/;

function squashWithMap(s: string): { text: string; map: number[] } {
  const src = norm(s);
  let text = '';
  const map: number[] = [];
  for (let i = 0; i < src.length; i++) {
    if (SKIP.test(src[i])) continue;
    text += src[i];
    map.push(i);
  }
  return { text, map };
}

/** Text with whitespace and punctuation removed, lower-cased — for "is this quote really in the document?". */
export function squash(s: string): string {
  return squashWithMap(s).text;
}

/**
 * Where a quoted passage occurs in a document's text, ignoring whitespace and punctuation differences
 * (models tidy up spaces and commas when they quote). null → the quote is not in the text.
 */
export function findQuote(text: string, quote: string): { line: number; exact: string } | null {
  const q = squash(quote);
  if (q.length < 4) return null;
  const t = squashWithMap(text);
  const i = t.text.indexOf(q);
  if (i < 0) return null;
  const start = t.map[i];
  const end = t.map[i + q.length - 1] + 1;
  // Positions refer to the folded text; it has the same length as the original except for a few exotic letters.
  const base = norm(text).length === text.length ? text : norm(text);
  const line = base.slice(0, start).split('\n').length;
  return { line, exact: base.slice(start, end).replace(/\s*\n\s*/g, ' ') };
}
