import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { unzipSync } from 'fflate';
import type { Database, SqlValue } from 'sql.js';
import { chunks, loadSql, defaultWasmPath, type ContentMode, type ContentSearch } from './store';

/**
 * Document text index ("内容搜索").
 * Kept in its own database file (content.db) so the main index stays small and fast to save; it can always be
 * rebuilt from the files. Office documents and plain text are read here in the main process; PDFs (text
 * layer) and images / scanned PDFs (OCR) are processed by the low-priority OCR window.
 */

export const MAX_TEXT_CHARS = 60000;
export const DOC_EXT = ['docx', 'xlsx', 'xlsm', 'pptx', 'txt', 'csv', 'md', 'json', 'xml', 'htm', 'html', 'log'];
export const PDF_EXT = ['pdf'];
/** Images Chromium can decode (and therefore OCR). */
export const OCR_IMAGE_EXT = ['jpg', 'jpeg', 'png', 'bmp', 'webp', 'gif'];
const MAX_DOC_BYTES = 60 * 1024 * 1024;
const MAX_TXT_BYTES = 8 * 1024 * 1024;

export type ContentJobKind = 'doc' | 'pdf' | 'image';

/** Which extractor handles a file in a folder with this content mode (null = not indexed). */
export function contentJobKind(ext: string, mode: ContentMode): ContentJobKind | null {
  const e = ext.toLowerCase();
  if (mode === 'off') return null;
  if (DOC_EXT.includes(e)) return 'doc';
  if (PDF_EXT.includes(e)) return 'pdf';
  if (mode === 'ocr' && OCR_IMAGE_EXT.includes(e)) return 'image';
  return null;
}

/** SQL list of extensions eligible for a mode (for job queries). */
export function eligibleExts(mode: ContentMode): string[] {
  if (mode === 'off') return [];
  return [...DOC_EXT, ...PDF_EXT, ...(mode === 'ocr' ? OCR_IMAGE_EXT : [])];
}

/** Collapse whitespace, drop control characters, cap the length. */
/** Whitespace / control clean-up plus {@link foldForSearch} (radicals and full-width Latin). */
export function normalizeText(s: string): string {
  return foldForSearch(s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/[ \t 　]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
    .slice(0, MAX_TEXT_CHARS);
}

export function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k === 'amp') return '&';
    if (k === 'lt') return '<';
    if (k === 'gt') return '>';
    if (k === 'quot') return '"';
    if (k === 'apos') return "'";
    const code = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
  });
}

/** Text runs of an OOXML part: <w:t>, <a:t> or <t> elements; paragraph/row ends become line breaks. */
export function ooxmlText(xml: string): string {
  const withBreaks = xml.replace(/<\/(w:p|a:p|row|si)>/g, '\n').replace(/<(w:tab|w:br|a:br)\b[^>]*\/>/g, ' ');
  const out: string[] = [];
  const re = /<(?:w:t|a:t|t)(?:\s[^>]*)?>([^<]*)<\/(?:w:t|a:t|t)>|\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(withBreaks))) out.push(m[0] === '\n' ? '\n' : decodeXmlEntities(m[1]));
  return out.join('').replace(/[ \t]*\n[ \t]*/g, '\n');
}

function sortedParts(names: string[], re: RegExp): string[] {
  return names.filter((n) => re.test(n)).sort((a, b) => (Number(/(\d+)\.xml$/.exec(a)?.[1] ?? 0) - Number(/(\d+)\.xml$/.exec(b)?.[1] ?? 0)) || a.localeCompare(b));
}

/** Text of a .docx / .xlsx / .pptx (they are zip files of XML). */
export function officeText(buf: Uint8Array, ext: string): string {
  const e = ext.toLowerCase();
  const want =
    e === 'docx' ? /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/
      : e === 'pptx' ? /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/
        : /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/;
  const files = unzipSync(buf, { filter: (f) => want.test(f.name) });
  const td = new TextDecoder('utf-8');
  const names = Object.keys(files);
  const order =
    e === 'docx' ? ['word/document.xml', ...names.filter((n) => n !== 'word/document.xml').sort()]
      : e === 'pptx' ? sortedParts(names, /slide/)
        : ['xl/sharedStrings.xml', ...sortedParts(names, /worksheets/)];
  const parts: string[] = [];
  for (const n of order) {
    if (!files[n]) continue;
    let xml = td.decode(files[n]);
    // Spreadsheet cells: only inline strings carry text (shared strings are read from sharedStrings.xml).
    if (e !== 'docx' && e !== 'pptx' && n.includes('worksheets')) xml = (xml.match(/<is>[\s\S]*?<\/is>/g) ?? []).join('\n');
    parts.push(ooxmlText(xml));
  }
  return parts.join('\n');
}

/** Plain text in UTF-8 / UTF-16 / GB18030 (common for Chinese CSV exported by Excel). */
export function decodeText(buf: Uint8Array): string {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return new TextDecoder('utf-8').decode(buf.subarray(3));
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch {
      return new TextDecoder('utf-8').decode(buf);
    }
  }
}

export interface SpreadsheetPreview {
  sheets: { name: string; rows: string[][] }[];
  truncated: boolean;
}

function parseDelimitedRows(text: string, sep: string, maxRows: number, maxCols: number): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQ = false;
  let truncated = false;
  const pushCell = () => {
    if (row.length < maxCols) row.push(cur);
    else truncated = true;
    cur = '';
  };
  const pushRow = () => {
    if (row.length === 1 && row[0] === '' && rows.length === 0) {
      row = [];
      return;
    }
    if (rows.length < maxRows) rows.push(row);
    else truncated = true;
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') inQ = false;
      else cur += ch;
      continue;
    }
    if (ch === '"') inQ = true;
    else if (ch === sep) pushCell();
    else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      pushCell();
      pushRow();
      if (rows.length >= maxRows) {
        truncated = true;
        break;
      }
    } else if (ch === '\n') {
      pushCell();
      pushRow();
      if (rows.length >= maxRows) {
        truncated = true;
        break;
      }
    } else cur += ch;
  }
  if ((cur !== '' || row.length > 0) && rows.length < maxRows) {
    pushCell();
    pushRow();
  }
  return { rows, truncated };
}

function colRefToIndex(ref: string): number {
  const m = /^([A-Z]+)/i.exec(ref);
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Parse CSV/TSV/XLSX/XLSM into structured per-sheet tables for QuickLook preview. */
export function parseSpreadsheetPreview(buf: Uint8Array, ext: string, maxRows = 200, maxCols = 30): SpreadsheetPreview {
  const e = ext.toLowerCase().replace(/^\./, '');
  if (e === 'csv' || e === 'tsv') {
    const { rows, truncated } = parseDelimitedRows(decodeText(buf), e === 'tsv' ? '\t' : ',', maxRows, maxCols);
    return { sheets: [{ name: e.toUpperCase(), rows }], truncated };
  }
  const files = unzipSync(buf, { filter: (f) => /^xl\/(workbook\.xml|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(f.name) });
  const td = new TextDecoder('utf-8');

  const shared: string[] = [];
  if (files['xl/sharedStrings.xml']) {
    const ssXml = td.decode(files['xl/sharedStrings.xml']);
    for (const m of ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      const parts = [...m[1].matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((x) => decodeXmlEntities(x[1]));
      shared.push(parts.join(''));
    }
  }

  const sheetNames: string[] = [];
  if (files['xl/workbook.xml']) {
    const wbXml = td.decode(files['xl/workbook.xml']);
    for (const m of wbXml.matchAll(/<sheet\b[^>]*\bname="([^"]+)"[^>]*\/?>/g)) {
      sheetNames.push(decodeXmlEntities(m[1]));
    }
  }

  const sheetPaths = sortedParts(Object.keys(files), /^xl\/worksheets\/sheet\d+\.xml$/);
  const sheets: { name: string; rows: string[][] }[] = [];
  let truncated = false;

  sheetPaths.forEach((sp, idx) => {
    const xml = td.decode(files[sp]);
    const rows: string[][] = [];
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      if (rows.length >= maxRows) {
        truncated = true;
        break;
      }
      const rowCells: string[] = [];
      let maxSeenCol = -1;
      for (const cm of rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cm[1];
        const body = cm[2];
        const ref = /\br="([A-Z]+\d+)"/i.exec(attrs)?.[1] ?? '';
        const col = ref ? colRefToIndex(ref) : rowCells.length;
        if (col < 0 || col >= maxCols) {
          if (col >= maxCols) truncated = true;
          continue;
        }
        const typeAttr = /\bt="([^"]+)"/i.exec(attrs)?.[1] ?? '';
        let val = '';
        if (typeAttr === 'inlineStr') {
          val = [...body.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((x) => decodeXmlEntities(x[1])).join('');
        } else {
          const v = /<v(?:\s[^>]*)?>([^<]*)<\/v>/.exec(body)?.[1] ?? '';
          if (typeAttr === 's') {
            val = shared[Number(v)] ?? '';
          } else if (typeAttr === 'b') {
            val = v === '1' ? 'TRUE' : 'FALSE';
          } else {
            val = decodeXmlEntities(v);
          }
        }
        while (rowCells.length <= col) rowCells.push('');
        rowCells[col] = val;
        if (col > maxSeenCol) maxSeenCol = col;
      }
      if (maxSeenCol >= 0 || rowCells.length) rows.push(rowCells);
    }
    const maxW = rows.reduce((m, r) => Math.max(m, r.length), 0);
    for (const r of rows) while (r.length < maxW) r.push('');
    sheets.push({ name: sheetNames[idx] || `Sheet${idx + 1}`, rows });
  });

  if (!sheets.length) sheets.push({ name: 'Sheet1', rows: [] });
  return { sheets, truncated };
}

export function htmlText(s: string): string {
  return decodeXmlEntities(s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' '));
}

/** Extract text from an Office / text file. Throws for unreadable files; returns '' when there is no text. */
export async function extractDocText(filePath: string, ext: string): Promise<string> {
  const e = ext.toLowerCase();
  const st = await fsp.stat(filePath);
  if (['docx', 'xlsx', 'xlsm', 'pptx'].includes(e)) {
    if (st.size > MAX_DOC_BYTES) throw new Error('too-large');
    return normalizeText(officeText(new Uint8Array(await fsp.readFile(filePath)), e === 'xlsm' ? 'xlsx' : e));
  }
  const fh = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(Math.min(st.size, MAX_TXT_BYTES));
    await fh.read(buf, 0, buf.length, 0);
    const text = decodeText(new Uint8Array(buf));
    return normalizeText(e === 'htm' || e === 'html' || e === 'xml' ? htmlText(text) : text);
  } finally {
    await fh.close();
  }
}

/** A short excerpt around the first hit of any term (case-insensitive). */
export function makeSnippet(text: string, terms: string[], radius = 36): string | null {
  const lower = text.toLowerCase();
  let best = -1;
  let len = 0;
  for (const t of terms) {
    const i = lower.indexOf(t.toLowerCase());
    if (i >= 0 && (best < 0 || i < best)) {
      best = i;
      len = t.length;
    }
  }
  if (best < 0) return null;
  const start = Math.max(0, best - radius);
  const end = Math.min(text.length, best + len + radius);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ')}${end < text.length ? '…' : ''}`;
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export class ContentIndex implements ContentSearch {
  private timer: NodeJS.Timeout | null = null;
  private dirty = false;

  private constructor(private db: Database, private dbPath: string | null) {}

  static async open(dbPath: string | null, wasmPath = defaultWasmPath()): Promise<ContentIndex> {
    const SQL = await loadSql(wasmPath);
    let data: Uint8Array | undefined;
    if (dbPath && fs.existsSync(dbPath)) {
      try {
        data = fs.readFileSync(dbPath);
      } catch {
        data = undefined;
      }
    }
    let db: Database;
    try {
      db = new SQL.Database(data);
      db.exec('SELECT 1');
    } catch {
      // A damaged content index is only a cache: start over.
      db = new SQL.Database();
    }
    db.exec('CREATE TABLE IF NOT EXISTS texts (file_id INTEGER PRIMARY KEY, text TEXT NOT NULL, method TEXT, updated_at INTEGER)');
    return new ContentIndex(db, dbPath);
  }

  private all(sql: string, params: SqlValue[] = []): Record<string, SqlValue>[] {
    const st = this.db.prepare(sql);
    try {
      st.bind(params);
      const out: Record<string, SqlValue>[] = [];
      while (st.step()) out.push(st.getAsObject());
      return out;
    } finally {
      st.free();
    }
  }

  private touch() {
    this.dirty = true;
    if (this.dbPath && !this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.save();
      }, 5000);
    }
  }

  save() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.dbPath || !this.dirty) return;
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    const tmp = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmp, this.db.export());
    fs.renameSync(tmp, this.dbPath);
    this.dirty = false;
  }

  close() {
    this.save();
    this.db.close();
  }

  set(fileId: number, text: string, method: string) {
    const t = normalizeText(text);
    this.db.run('INSERT INTO texts (file_id, text, method, updated_at) VALUES (?,?,?,?) ON CONFLICT(file_id) DO UPDATE SET text = excluded.text, method = excluded.method, updated_at = excluded.updated_at', [fileId, t, method, Date.now()]);
    this.touch();
  }

  get(fileId: number): { text: string; method: string; updatedAt: number } | undefined {
    const r = this.all('SELECT text, method, updated_at FROM texts WHERE file_id = ?', [fileId])[0];
    return r ? { text: String(r.text), method: String(r.method ?? ''), updatedAt: Number(r.updated_at) } : undefined;
  }

  ids(): number[] {
    return this.all('SELECT file_id FROM texts').map((r) => Number(r.file_id));
  }

  count(): number {
    return Number(this.all('SELECT COUNT(*) AS n FROM texts')[0].n);
  }

  remove(ids: number[]) {
    if (!ids.length) return;
    for (const c of chunks(ids, 500)) this.db.run(`DELETE FROM texts WHERE file_id IN (${c.map(() => '?').join(',')})`, c);
    this.touch();
  }

  clear() {
    this.db.run('DELETE FROM texts');
    this.touch();
  }

  /** File ids whose text contains the term (ASCII case-insensitive). */
  search(term: string): number[] {
    const t = foldForSearch(term.trim());
    if (!t) return [];
    return this.all("SELECT file_id FROM texts WHERE text LIKE ? ESCAPE '\\'", [`%${likeEscape(t)}%`]).map((r) => Number(r.file_id));
  }

  snippets(ids: number[], terms: string[]): Map<number, string> {
    const out = new Map<number, string>();
    for (const c of chunks(ids, 300)) {
      for (const r of this.all(`SELECT file_id, text FROM texts WHERE file_id IN (${c.map(() => '?').join(',')})`, c)) {
        const s = makeSnippet(String(r.text), terms.map(foldForSearch));
        if (s) out.set(Number(r.file_id), s);
      }
    }
    return out;
  }
}

import { foldForSearch } from './ocrtext';
export { cleanOcrText, foldForSearch, looksScanned, SCAN_CHARS_PER_PAGE } from './ocrtext';
