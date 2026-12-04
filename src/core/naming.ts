import path from 'node:path';

/** Characters Windows does not allow in file or folder names. */
const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

export const SEQ_PLACEHOLDER = '⦃序号⦄';
export const MAX_STEM = 120;
/** Conservative total path length so Explorer and old programs (MAX_PATH = 260) still work. */
export const MAX_PATH = 250;

/** Make one path segment (folder or file stem) valid on Windows. Returns '' if nothing usable is left. */
export function sanitizeSegment(input: string): string {
  let s = String(input ?? '').replace(ILLEGAL, '');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/[. ]+$/g, '');
  if (RESERVED.test(s.split('.')[0])) s = `${s}_`;
  return s;
}

/** Same as sanitizeSegment but for a full file name: the extension is kept. */
export function sanitizeFileName(name: string): string {
  const ext = path.extname(name);
  const stem = sanitizeSegment(ext ? name.slice(0, -ext.length) : name);
  const cleanExt = ext.replace(ILLEGAL, '').replace(/[. ]+$/g, '');
  return (stem || '未命名') + (cleanExt.length > 1 ? cleanExt : '');
}

export interface Token {
  /** Alternatives: the first one with a value wins ({内容|原名}). */
  names: string[];
  optional: boolean;
}

export type TemplatePart = string | Token;

export function parseTemplate(tpl: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  const re = /\{([^{}]+)\}/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tpl))) {
    if (m.index > last) parts.push(tpl.slice(last, m.index));
    let body = m[1].trim();
    const optional = body.endsWith('?');
    if (optional) body = body.slice(0, -1);
    parts.push({ names: body.split('|').map((s) => s.trim()).filter(Boolean), optional });
    last = re.lastIndex;
  }
  if (last < tpl.length) parts.push(tpl.slice(last));
  return parts;
}

export function templateTokens(tpl: string): string[] {
  const out: string[] = [];
  for (const p of parseTemplate(tpl)) if (typeof p !== 'string') out.push(...p.names);
  return out;
}

export function templateHasToken(tpl: string, name: string): boolean {
  return templateTokens(tpl).includes(name);
}

export interface RenderResult {
  ok: boolean;
  text: string;
  missing: string[];
}

function cleanSeparators(s: string): string {
  return s
    .replace(/([_\-])[\s_\-]*[_\-]/g, '$1')
    .replace(/^[\s_\-.]+/, '')
    .replace(/[\s_\-]+$/, '');
}

/**
 * Render a name template. Values are sanitised; empty optional tokens disappear together with the
 * separator next to them. {序号} renders as a placeholder that the caller replaces later.
 */
export function renderTemplate(tpl: string, values: Record<string, string | undefined | null>): RenderResult {
  const missing: string[] = [];
  let text = '';
  for (const part of parseTemplate(tpl)) {
    if (typeof part === 'string') {
      text += part.replace(ILLEGAL, '');
      continue;
    }
    let v = '';
    for (const n of part.names) {
      if (n === '序号') {
        v = SEQ_PLACEHOLDER;
        break;
      }
      const raw = values[n];
      const s = raw === undefined || raw === null ? '' : sanitizeSegment(String(raw));
      if (s) {
        v = s;
        break;
      }
    }
    if (!v && !part.optional) missing.push(part.names[0]);
    text += v;
  }
  text = cleanSeparators(text.replace(/\s+/g, ' '));
  return { ok: missing.length === 0 && text.length > 0, text, missing };
}

/** Render a folder template ("01原始视频/{年月}/{工序?}"); empty segments are dropped. */
export function renderFolderTemplate(tpl: string, values: Record<string, string | undefined | null>): RenderResult {
  const segs: string[] = [];
  const missing: string[] = [];
  for (const seg of tpl.split(/[\\/]+/)) {
    if (!seg.trim()) continue;
    const r = renderTemplate(seg, values);
    missing.push(...r.missing);
    const s = sanitizeSegment(r.text);
    if (s && s !== '..' && s !== '.') segs.push(s);
  }
  return { ok: missing.length === 0, text: segs.join('/'), missing };
}

/** Cut a stem to a maximum number of characters (code points). */
export function truncateStem(stem: string, max: number): string {
  const chars = Array.from(stem);
  if (chars.length <= max) return stem;
  return chars.slice(0, max).join('').replace(/[\s_\-.]+$/, '');
}

/**
 * Fit "dir/stem+ext" into maxPath characters by shortening the stem.
 * Returns null when even a short stem does not fit (caller skips the file).
 */
export function fitPath(dir: string, stem: string, ext: string, maxPath = MAX_PATH, minStem = 8): string | null {
  let s = truncateStem(stem, MAX_STEM);
  const fixed = dir.length + 1 + ext.length;
  const room = maxPath - fixed;
  if (Array.from(s).length > room) {
    if (room < Math.min(minStem, Array.from(s).length)) return null;
    s = truncateStem(s, room);
  }
  if (!s) return null;
  return s;
}

/** Find a free path by appending _2, _3 … before the extension. */
export function resolveCollision(dir: string, stem: string, ext: string, isTaken: (p: string) => boolean, join = path.join): string {
  let p = join(dir, stem + ext);
  for (let i = 2; isTaken(p); i++) p = join(dir, `${stem}_${i}${ext}`);
  return p;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function dateTokens(ms: number): Record<string, string> {
  const d = new Date(ms);
  const y = String(d.getFullYear());
  const m = pad2(d.getMonth() + 1);
  const day = pad2(d.getDate());
  return { 日期: `${y}${m}${day}`, 年月: `${y}-${m}`, 年: y, 月: m, 日: day };
}

export const BUILTIN_TOKENS = ['日期', '年月', '年', '月', '类别', '原名', '版本', '序号', '扩展名'];
