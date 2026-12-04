import {
  AlignmentType, Bookmark, BorderStyle, Document, HeadingLevel, InternalHyperlink, Packer, PageBreak, Paragraph, ShadingType, Table, TableCell, TableLayoutType, TableRow, TextRun, WidthType,
  type ParagraphChild,
} from 'docx';
import { kbTypes, listEntries, OWNER_LABEL, UNTYPED_LABEL, type KbEntry, type KbOwner, type KbSource } from './knowledge';
import { parseAnswer, type MdInline } from './kbmark';
import type { Store } from './store';

/**
 * v0.4 导出岗位手册: the knowledge base (or a filtered part of it) as a Word document and as Markdown —
 * title page, table of contents by 类型, every entry with its answer and its 出处 (file name + where it is).
 * Entries flagged 可能过期 are marked. 归属 = 个人 entries are left out unless the owner ticks the box.
 * The .docx is built with the MIT-licensed "docx" library (same as the v0.3 Word export).
 */

export interface HandbookOptions {
  /** Only these 类型 (empty / undefined = all). */
  types?: string[];
  /** Only entries with one of these tags (child tags included). */
  tags?: string[];
  /** Which of 公司 / 未定 to include (default both). 个人 is controlled by `includePersonal` alone. */
  owners?: KbOwner[];
  /** Explicit opt-in for 归属 = 个人 entries. */
  includePersonal?: boolean;
  title?: string;
  now?: Date;
}

export interface Handbook {
  title: string;
  /** YYYY-MM-DD HH:mm */
  generatedAt: string;
  groups: { type: string; entries: KbEntry[] }[];
  total: number;
  stale: number;
  missing: number;
  /** One line describing what was included. */
  scope: string;
}

export const DEFAULT_HANDBOOK_TITLE = '岗位手册';

/** The confirmed entries a handbook with these options contains (drafts never; 个人 only on request). */
export function selectForHandbook(store: Store, opts: HandbookOptions = {}): KbEntry[] {
  const owners = new Set<KbOwner>((opts.owners ?? ['company', 'unset']).filter((o) => o !== 'personal'));
  if (opts.includePersonal) owners.add('personal');
  let list = listEntries(store, { status: 'active', sort: 'question_asc' }).filter((e) => owners.has(e.owner));
  if (opts.types?.length) {
    const want = new Set(opts.types);
    list = list.filter((e) => want.has(e.type || UNTYPED_LABEL));
  }
  if (opts.tags?.length) {
    const names = new Set<string>();
    for (const t of opts.tags) for (const n of store.expandTagNames([t])) names.add(n);
    list = list.filter((e) => e.tags.some((t) => names.has(t)));
  }
  return list;
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
const day = (ms: number) => (ms ? stamp(new Date(ms)).slice(0, 10) : '');

export function buildHandbook(store: Store, opts: HandbookOptions = {}): Handbook {
  const entries = selectForHandbook(store, opts);
  const order = [...kbTypes(store)];
  for (const e of entries) if (e.type && !order.includes(e.type)) order.push(e.type);
  order.push('');
  const groups = order.map((t) => ({ type: t || UNTYPED_LABEL, entries: entries.filter((e) => e.type === t) })).filter((g) => g.entries.length);
  const owners = (opts.owners ?? ['company', 'unset']).filter((o) => o !== 'personal').map((o) => OWNER_LABEL[o]);
  const scope = [
    opts.types?.length ? `类型：${opts.types.join('、')}` : '全部类型',
    opts.tags?.length ? `标签：${opts.tags.join('、')}` : '',
    `归属：${[...owners, ...(opts.includePersonal ? ['个人'] : [])].join('、') || '（无）'}${opts.includePersonal ? '' : '（不含归属为「个人」的条目）'}`,
  ].filter(Boolean).join('；');
  return {
    title: (opts.title ?? '').trim() || DEFAULT_HANDBOOK_TITLE, generatedAt: stamp(opts.now ?? new Date()), groups, total: entries.length,
    stale: entries.filter((e) => e.stale).length, missing: entries.filter((e) => e.missing).length, scope,
  };
}

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十'];
const cn = (i: number) => CN_NUM[i] ?? String(i + 1);

function metaLine(e: KbEntry): string {
  return [`归属：${OWNER_LABEL[e.owner]}`, e.tags.length ? `标签：${e.tags.join('、')}` : '', `更新于 ${day(e.updatedAt)}`].filter(Boolean).join('　');
}

function staleLine(e: KbEntry): string {
  const why = [...new Set(e.sources.filter((s) => s.state === 'changed' || s.state === 'newer').map((s) => `${s.fileName}（${s.stateText}）`))];
  return `可能过期：出处文件在引用之后有变化，使用前请核对。${why.join('；')}`;
}

function missingLine(e: KbEntry): string {
  return `出处缺失：${e.sources.filter((s) => s.state === 'missing').map((s) => s.fileName).join('、')} 已不在库里。`;
}

function sourceWhere(s: KbSource): string {
  return [s.state === 'missing' ? `（文件已不在库里）原位置：${s.filePath}` : s.filePath, s.location ? `位置：${s.location}` : ''].filter(Boolean).join('\n');
}

// ------------------------------------------------------------------------------------------------ Markdown

export function handbookMarkdown(h: Handbook): string {
  const out: string[] = [];
  out.push(`# ${h.title}`, '');
  out.push(`> 导出时间：${h.generatedAt}（素库 知识库）`);
  out.push(`> 共 ${h.total} 条知识，${h.groups.length} 个类型${h.stale ? `；其中 ${h.stale} 条标为「可能过期」` : ''}${h.missing ? `；${h.missing} 条有出处缺失` : ''}`);
  out.push(`> 范围：${h.scope}`, '');
  out.push('## 目录', '');
  for (const g of h.groups) {
    out.push(`- ${g.type}（${g.entries.length}）`);
    g.entries.forEach((e, i) => out.push(`  - ${i + 1}. ${e.question}${e.stale ? '【可能过期】' : ''}`));
  }
  if (!h.groups.length) out.push('（没有符合条件的知识条目）');
  out.push('');
  for (const g of h.groups) {
    out.push(`## ${g.type}`, '');
    g.entries.forEach((e, i) => {
      out.push(`### ${i + 1}. ${e.question}${e.stale ? '【可能过期】' : ''}`, '');
      out.push(metaLine(e), '');
      if (e.stale) out.push(`> ${staleLine(e)}`, '');
      if (e.missing) out.push(`> ${missingLine(e)}`, '');
      out.push(e.answer.trim() || '（还没有写回答）', '');
      out.push('出处：', '');
      if (!e.sources.length) out.push('（没有登记出处）');
      e.sources.forEach((s, k) => {
        out.push(`${k + 1}. ${s.fileName} — ${sourceWhere(s).replace(/\n/g, '；')}`);
        if (s.snippet) out.push(`   > ${s.snippet.replace(/\s*\n\s*/g, ' ')}`);
      });
      out.push('');
    });
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

// ------------------------------------------------------------------------------------------------ Word

const FONT = { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: '微软雅黑' };
const GREY = '5B6475';
const WARN = 'B45309';
const CELL_MARGIN = { top: 60, bottom: 60, left: 100, right: 100 };
/** 序号 | 文件 | 位置 | 引用的原文 — twentieths of a point, 9700 in all (A4 minus margins). */
const COLS = [700, 2600, 3000, 3400];

function inlineRuns(inl: MdInline[]): TextRun[] {
  return inl.map((x) => (x.t === 'cite' ? new TextRun({ text: `[${x.n}]`, color: '2F6FED' }) : new TextRun({ text: x.s, bold: x.bold })));
}

function answerParagraphs(answer: string): Paragraph[] {
  const blocks = parseAnswer(answer);
  if (!blocks.length) return [new Paragraph({ children: [new TextRun({ text: '（还没有写回答）', color: GREY })] })];
  return blocks.map((b) => {
    switch (b.type) {
      case 'h': return new Paragraph({ spacing: { before: 120 }, children: inlineRuns(b.inlines).map((r) => r), run: { bold: true } });
      case 'li': return new Paragraph({ bullet: { level: 0 }, children: inlineRuns(b.inlines) });
      case 'oli': return new Paragraph({ indent: { left: 420, hanging: 420 }, children: [new TextRun(`${b.n}. `), ...inlineRuns(b.inlines)] });
      default: return new Paragraph({ spacing: { after: 80 }, children: inlineRuns(b.inlines) });
    }
  });
}

function cell(width: number, children: Paragraph[], header = false): TableCell {
  return new TableCell({
    width: { size: width, type: WidthType.DXA }, margins: CELL_MARGIN, children,
    ...(header ? { shading: { type: ShadingType.CLEAR, fill: 'EEF1F5', color: 'auto' } } : {}),
  });
}

function sourceTable(sources: KbSource[]): Table {
  const head = new TableRow({ tableHeader: true, children: ['序号', '文件', '位置', '引用的原文'].map((t, i) => cell(COLS[i], [new Paragraph({ children: [new TextRun({ text: t, bold: true, size: 18 })] })], true)) });
  const rows = sources.map((s, k) =>
    new TableRow({
      cantSplit: true,
      children: [
        cell(COLS[0], [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: String(k + 1), size: 18 })] })]),
        cell(COLS[1], [
          new Paragraph({ children: [new TextRun({ text: s.fileName || '（未知文件）', size: 18, bold: true })] }),
          ...(s.state !== 'ok' ? [new Paragraph({ children: [new TextRun({ text: s.stateText, size: 16, color: WARN })] })] : []),
        ]),
        cell(COLS[2], sourceWhere(s).split('\n').map((l) => new Paragraph({ children: [new TextRun({ text: l, size: 17, color: GREY })] }))),
        cell(COLS[3], [new Paragraph({ children: [new TextRun({ text: s.snippet || '—', size: 18 })] })]),
      ],
    }),
  );
  return new Table({ width: { size: COLS.reduce((a, b) => a + b, 0), type: WidthType.DXA }, columnWidths: COLS, layout: TableLayoutType.FIXED, rows: [head, ...rows] });
}

export interface HandbookDocx {
  buffer: Buffer;
  /** Body-level paragraphs and tables written (what python-docx reports as doc.paragraphs / doc.tables). */
  paragraphs: number;
  tables: number;
}

export async function handbookDocx(h: Handbook): Promise<HandbookDocx> {
  const children: (Paragraph | Table)[] = [];
  const P = (o: ConstructorParameters<typeof Paragraph>[0]) => children.push(new Paragraph(o));
  const grey = (text: string) => P({ alignment: AlignmentType.CENTER, children: [new TextRun({ text, color: GREY, size: 20 })] });

  // ---- title page
  P({ spacing: { before: 2800 }, children: [] });
  P({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER, children: [new TextRun(h.title)] });
  grey('素库 · 知识库导出');
  grey(`导出时间 ${h.generatedAt}`);
  grey(`共 ${h.total} 条知识，${h.groups.length} 个类型${h.stale ? `；其中 ${h.stale} 条标为「可能过期」` : ''}${h.missing ? `；${h.missing} 条有出处缺失` : ''}`);
  grey(`范围：${h.scope}`);
  P({ children: [new PageBreak()] });

  // ---- table of contents by 类型
  P({ heading: HeadingLevel.HEADING_1, children: [new TextRun('目录')] });
  if (!h.groups.length) P({ children: [new TextRun({ text: '（没有符合条件的知识条目）', color: GREY })] });
  h.groups.forEach((g, gi) => {
    P({ spacing: { before: 160 }, children: [new TextRun({ text: `${cn(gi)}、${g.type}（${g.entries.length} 条）`, bold: true })] });
    g.entries.forEach((e, i) => {
      const kids: ParagraphChild[] = [
        new InternalHyperlink({ anchor: `kb_${e.id}`, children: [new TextRun({ text: `${i + 1}. ${e.question}` })] }),
        ...(e.stale ? [new TextRun({ text: '  可能过期', color: WARN, size: 18 })] : []),
      ];
      P({ indent: { left: 420 }, children: kids });
    });
  });
  P({ children: [new PageBreak()] });

  // ---- entries
  let tables = 0;
  h.groups.forEach((g, gi) => {
    P({ heading: HeadingLevel.HEADING_1, children: [new TextRun(`${cn(gi)}、${g.type}`)] });
    g.entries.forEach((e, i) => {
      P({
        heading: HeadingLevel.HEADING_2,
        children: [new Bookmark({ id: `kb_${e.id}`, children: [new TextRun(`${i + 1}. ${e.question}`)] }), ...(e.stale ? [new TextRun({ text: '（可能过期）', color: WARN })] : [])],
      });
      P({ children: [new TextRun({ text: metaLine(e), color: GREY, size: 18 })] });
      const warn = (text: string) =>
        P({ border: { left: { style: BorderStyle.SINGLE, size: 12, color: WARN, space: 8 } }, indent: { left: 200 }, children: [new TextRun({ text, color: WARN, size: 19 })] });
      if (e.stale) warn(staleLine(e));
      if (e.missing) warn(missingLine(e));
      children.push(...answerParagraphs(e.answer));
      P({ spacing: { before: 120 }, children: [new TextRun({ text: '出处', bold: true, size: 19 })] });
      if (!e.sources.length) P({ children: [new TextRun({ text: '（没有登记出处）', color: GREY, size: 18 })] });
      else {
        children.push(sourceTable(e.sources));
        tables++;
        // Word needs a paragraph between a table and the next heading (and after the last table of the body).
        P({ children: [] });
      }
    });
  });

  const doc = new Document({
    creator: '素库',
    title: h.title,
    description: '素库 知识库导出的岗位手册',
    styles: { default: { document: { run: { font: FONT, size: 21 } } } },
    sections: [{ properties: { page: { margin: { top: 1100, bottom: 1100, left: 1100, right: 1100 } } }, children }],
  });
  const buffer = await Packer.toBuffer(doc);
  return { buffer, paragraphs: children.filter((c) => c instanceof Paragraph).length, tables };
}
