/**
 * v0.3 project notes: a small markdown-like format, parsed the same way for the in-app preview and the Word export.
 *   # / ## / ###  headings        - item / * item   bullet list      1. item   numbered list
 *   - [ ] / - [x] checkboxes      > quote                            ---       rule
 *   **bold**  *italic*  `code`    @[报价单.xlsx](file:12)  mention of a library file (shown as a chip)
 * Browser-safe (no Node imports).
 */

export type Inline =
  | { t: 'text'; s: string; bold?: boolean; italic?: boolean; code?: boolean }
  | { t: 'file'; id: number; name: string };

export type Block =
  | { type: 'h1' | 'h2' | 'h3' | 'p' | 'quote'; inlines: Inline[]; line: number }
  | { type: 'li' | 'oli'; inlines: Inline[]; indent: number; n: number; line: number }
  | { type: 'todo'; inlines: Inline[]; indent: number; checked: boolean; line: number }
  | { type: 'hr'; line: number }
  | { type: 'blank'; line: number };

const MENTION = /@\[([^\]\n]{1,200})\]\(file:(\d+)\)/g;

/** File ids mentioned in a note, in order of first appearance. */
export function mentionedFileIds(body: string): number[] {
  const out: number[] = [];
  for (const m of body.matchAll(MENTION)) {
    const id = Number(m[2]);
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** Markdown for a mention chip (brackets in names are replaced so the syntax stays intact). */
export function mentionText(id: number, name: string): string {
  return `@[${name.replace(/[[\]\n]/g, ' ')}](file:${id})`;
}

/** Plain text of a note (mentions become @name) — used for search and snippets. */
export function notePlainText(body: string): string {
  return body
    .replace(MENTION, (_m, name) => `@${name}`)
    .replace(/\*\*|`/g, '')
    .split('\n')
    .map((l) => l.replace(/^(\s*)- \[[xX]\] /, '$1☑ ').replace(/^(\s*)- \[ \] /, '$1☐ ').replace(/^(\s*)- /, '$1· ').replace(/^#{1,3} /, '').replace(/^> /, ''))
    .join('\n');
}

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  // Tokenise: mentions, **bold**, *italic*, `code`.
  const re = /@\[([^\]\n]{1,200})\]\(file:(\d+)\)|\*\*([^*]+)\*\*|`([^`]+)`|\*([^*\s][^*]*)\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ t: 'text', s: s.slice(last, m.index) });
    if (m[2]) out.push({ t: 'file', id: Number(m[2]), name: m[1] });
    else if (m[3] !== undefined) out.push({ t: 'text', s: m[3], bold: true });
    else if (m[4] !== undefined) out.push({ t: 'text', s: m[4], code: true });
    else if (m[5] !== undefined) out.push({ t: 'text', s: m[5], italic: true });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ t: 'text', s: s.slice(last) });
  return out;
}

export function parseNote(body: string): Block[] {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  lines.forEach((raw, line) => {
    const indent = Math.floor((/^\s*/.exec(raw)?.[0].replace(/\t/g, '  ').length ?? 0) / 2);
    const l = raw.trim();
    let m: RegExpExecArray | null;
    if (!l) out.push({ type: 'blank', line });
    else if (/^(-{3,}|\*{3,})$/.test(l)) out.push({ type: 'hr', line });
    else if ((m = /^(#{1,3})\s+(.*)$/.exec(l))) out.push({ type: (['h1', 'h2', 'h3'] as const)[m[1].length - 1], inlines: parseInline(m[2]), line });
    else if ((m = /^[-*+]\s+\[([ xX✓])\]\s?(.*)$/.exec(l))) out.push({ type: 'todo', checked: m[1] !== ' ', inlines: parseInline(m[2]), indent, line });
    else if ((m = /^[-*+]\s+(.*)$/.exec(l))) out.push({ type: 'li', inlines: parseInline(m[1]), indent, n: 0, line });
    else if ((m = /^(\d+)[.、)]\s+(.*)$/.exec(l))) out.push({ type: 'oli', inlines: parseInline(m[2]), indent, n: Number(m[1]), line });
    else if ((m = /^>\s?(.*)$/.exec(l))) out.push({ type: 'quote', inlines: parseInline(m[1]), line });
    else out.push({ type: 'p', inlines: parseInline(l), line });
  });
  return out;
}

/** Toggle the checkbox on a given source line ("- [ ]" ⇄ "- [x]"). */
export function toggleTodo(body: string, line: number): string {
  const lines = body.split('\n');
  const l = lines[line];
  if (l === undefined) return body;
  lines[line] = l.replace(/^(\s*[-*+]\s+\[)([ xX✓])(\])/, (_m, a, c, b) => `${a}${c === ' ' ? 'x' : ' '}${b}`);
  return lines.join('\n');
}

/** Counts of open / done checkboxes (for the project header). */
export function todoCounts(body: string): { open: number; done: number } {
  let open = 0;
  let done = 0;
  for (const b of parseNote(body)) if (b.type === 'todo') (b.checked ? done++ : open++);
  return { open, done };
}
