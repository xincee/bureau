/**
 * The small subset of Markdown a knowledge answer may use (browser-safe: shared by the page and the exports):
 * paragraphs, "- " bullets, "1. " / "1、" numbered items, "# " headings, **bold**, and [n] = the entry's n-th source.
 */

export type MdInline = { t: 'text'; s: string; bold?: boolean } | { t: 'cite'; n: number };

export interface MdBlock {
  type: 'p' | 'li' | 'oli' | 'h';
  /** Number of an ordered item. */
  n?: number;
  inlines: MdInline[];
}

export function parseInline(s: string): MdInline[] {
  const out: MdInline[] = [];
  const re = /\*\*([^*\n]+)\*\*|\[(\d{1,3})\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ t: 'text', s: s.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ t: 'text', s: m[1], bold: true });
    else out.push({ t: 'cite', n: Number(m[2]) });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ t: 'text', s: s.slice(last) });
  return out;
}

export function parseAnswer(src: string): MdBlock[] {
  const out: MdBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ type: 'p', inlines: parseInline(para.join('\n')) });
    para = [];
  };
  for (const raw of src.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = /^#{1,4}\s+(.*)$/.exec(line))) {
      flush();
      out.push({ type: 'h', inlines: parseInline(m[1]) });
    } else if ((m = /^[-*•]\s+(.*)$/.exec(line))) {
      flush();
      out.push({ type: 'li', inlines: parseInline(m[1]) });
    } else if ((m = /^(\d{1,3})[.、)）]\s*(.*)$/.exec(line))) {
      flush();
      out.push({ type: 'oli', n: Number(m[1]), inlines: parseInline(m[2]) });
    } else para.push(line);
  }
  flush();
  return out;
}

/** Plain text of an answer (markers removed) — for excerpts. */
export function answerPlain(src: string): string {
  return parseAnswer(src).map((b) => b.inlines.map((i) => (i.t === 'text' ? i.s : '')).join('')).join(' ').replace(/\s+/g, ' ').trim();
}
