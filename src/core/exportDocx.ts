import {
  AlignmentType, BorderStyle, Document, HeadingLevel, ImageRun, Packer, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType,
  type IRunOptions, type ParagraphChild,
} from 'docx';
import { displayFieldValue, type FieldDef } from './fields';
import { parseNote, type Inline } from './notes';
import { frameOf, type BoardEdge, type BoardItem, type ProjectRec } from './projects';
import { imageSizeFromBuffer } from './scanner';
import type { FileRow } from './store';

/**
 * v0.3 项目导出 Word (.docx, built with the MIT-licensed "docx" library): project name, the note rendered, the files on
 * the canvas grouped by frame then category with paths, fields and tags, optional thumbnails and a canvas snapshot.
 */

export interface ExportOptions {
  thumbnails: boolean;
  /** PNG of the canvas, rendered by the app. */
  snapshot?: Uint8Array | null;
  /** Thumbnail JPEG for a file id (null when there is none). */
  thumb?: (fileId: number) => Buffer | null;
  now?: Date;
}

export interface ExportInput {
  project: ProjectRec;
  note: string;
  items: BoardItem[];
  edges: BoardEdge[];
  files: FileRow[];
  fields: FieldDef[];
  kindLabels: Record<string, string>;
}

const FONT = { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: '微软雅黑' };
const PAGE_W = 600; // px at 96 dpi inside A4 margins

function fitImage(buf: Buffer, maxW: number, maxH: number): { width: number; height: number } {
  const d = imageSizeFromBuffer(buf) ?? { width: 4, height: 3 };
  const s = Math.min(maxW / d.width, maxH / d.height, 1);
  return { width: Math.max(1, Math.round(d.width * s)), height: Math.max(1, Math.round(d.height * s)) };
}

function inlineRuns(inl: Inline[], fileNames: Map<number, string>): TextRun[] {
  return inl.map((x) => {
    if (x.t === 'file') {
      const name = fileNames.get(x.id) ?? x.name;
      return new TextRun({ text: `📎${name}`, color: '2F6FED', bold: false, shading: { type: ShadingType.CLEAR, fill: 'EEF3FD', color: 'auto' } });
    }
    const o: IRunOptions = { text: x.s, bold: x.bold, italics: x.italic, ...(x.code ? { font: 'Consolas' } : {}) };
    return new TextRun(o);
  });
}

/** The note as Word paragraphs (headings, bullets, numbered items, checkboxes, quotes). */
export function noteParagraphs(body: string, fileNames: Map<number, string>): Paragraph[] {
  const out: Paragraph[] = [];
  for (const b of parseNote(body)) {
    switch (b.type) {
      case 'blank':
        break;
      case 'hr':
        out.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'C9CED8', space: 1 } } }));
        break;
      case 'h1':
      case 'h2':
      case 'h3':
        out.push(new Paragraph({ heading: { h1: HeadingLevel.HEADING_2, h2: HeadingLevel.HEADING_3, h3: HeadingLevel.HEADING_4 }[b.type], children: inlineRuns(b.inlines, fileNames) }));
        break;
      case 'li':
        out.push(new Paragraph({ bullet: { level: Math.min(b.indent, 4) }, children: inlineRuns(b.inlines, fileNames) }));
        break;
      case 'oli':
        out.push(new Paragraph({ indent: { left: 360 + b.indent * 360, hanging: 360 }, children: [new TextRun(`${b.n}. `), ...inlineRuns(b.inlines, fileNames)] }));
        break;
      case 'todo':
        out.push(new Paragraph({ indent: { left: 360 + b.indent * 360, hanging: 360 }, children: [new TextRun({ text: b.checked ? '☑ ' : '☐ ', font: 'Segoe UI Symbol' }), ...inlineRuns(b.inlines, fileNames)] }));
        break;
      case 'quote':
        out.push(new Paragraph({ indent: { left: 360 }, border: { left: { style: BorderStyle.SINGLE, size: 12, color: 'C9CED8', space: 8 } }, children: inlineRuns(b.inlines, fileNames) }));
        break;
      default:
        out.push(new Paragraph({ children: inlineRuns(b.inlines, fileNames) }));
    }
  }
  return out;
}

function fileFacts(f: FileRow, fields: FieldDef[], kindLabels: Record<string, string>): string[] {
  const facts: string[] = [];
  facts.push(`类别：${f.category ?? '未分类'} · ${kindLabels[f.kind] ?? f.kind}`);
  const fv = fields
    .map((fd) => [fd.name, displayFieldValue(fd.type, f.fields[String(fd.id)])] as const)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}：${v}`);
  if (fv.length) facts.push(fv.join('；'));
  if (f.tags.length) facts.push(`标签：${f.tags.join('、')}`);
  return facts;
}

const CELL_MARGIN = { top: 60, bottom: 60, left: 100, right: 100 };

function fileTable(files: FileRow[], input: ExportInput, opts: ExportOptions): Table {
  const withThumb = opts.thumbnails;
  const rows = files.map((f) => {
    const cells: TableCell[] = [];
    if (withThumb) {
      const buf = (f.kind === 'image' || f.kind === 'video') ? opts.thumb?.(f.id) ?? null : null;
      const kids: ParagraphChild[] = buf ? [new ImageRun({ type: 'jpg', data: buf, transformation: fitImage(buf, 110, 80) })] : [new TextRun({ text: (f.ext || '?').toUpperCase(), color: '7A8394', size: 18 })];
      cells.push(new TableCell({ width: { size: 1900, type: WidthType.DXA }, margins: CELL_MARGIN, children: [new Paragraph({ alignment: AlignmentType.CENTER, children: kids })] }));
    }
    cells.push(new TableCell({
      margins: CELL_MARGIN,
      children: [
        new Paragraph({ children: [new TextRun({ text: f.name, bold: true })] }),
        new Paragraph({ children: [new TextRun({ text: f.path, color: '5B6475', size: 17 })] }),
        ...fileFacts(f, input.fields, input.kindLabels).map((t) => new Paragraph({ children: [new TextRun({ text: t, size: 18 })] })),
        ...(!f.rootOnline ? [new Paragraph({ children: [new TextRun({ text: '（所在磁盘导出时未连接）', color: 'B45309', size: 17 })] })] : []),
      ],
    }));
    return new TableRow({ children: cells, cantSplit: true });
  });
  return new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows });
}

export async function exportProjectDocx(input: ExportInput, opts: ExportOptions): Promise<Buffer> {
  const { project } = input;
  const now = opts.now ?? new Date();
  const p2 = (n: number) => String(n).padStart(2, '0');
  const when = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())}`;
  const byId = new Map(input.files.map((f) => [f.id, f]));
  const fileNames = new Map(input.files.map((f) => [f.id, f.name]));
  const frames = input.items.filter((i) => i.type === 'frame');
  const fileItems = input.items.filter((i) => i.type === 'file');
  const live = fileItems.filter((i) => i.fileId !== null && byId.has(i.fileId));
  const dangling = fileItems.filter((i) => i.fileId === null || !byId.has(i.fileId));
  const notes = input.items.filter((i) => (i.type === 'note' || i.type === 'text') && i.text.trim());

  const children: (Paragraph | Table)[] = [];
  children.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(project.name)] }));
  const uniq = new Set(live.map((i) => i.fileId));
  children.push(new Paragraph({ children: [new TextRun({ text: `素库项目 · 导出时间 ${when} · ${project.status === 'archived' ? '已归档' : '进行中'} · 画布上 ${uniq.size} 个文件${notes.length ? `、${notes.length} 张便签/文字` : ''}`, color: '5B6475', size: 18 })] }));
  if (project.description) children.push(new Paragraph({ children: [new TextRun(project.description)] }));

  if (opts.snapshot && opts.snapshot.length) {
    const buf = Buffer.from(opts.snapshot);
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('画布')] }));
    children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ type: 'png', data: buf, transformation: fitImage(buf, PAGE_W, 820) })] }));
  }

  children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('项目笔记')] }));
  const np = noteParagraphs(input.note, fileNames);
  children.push(...(np.length ? np : [new Paragraph({ children: [new TextRun({ text: '（没有笔记）', color: '7A8394' })] })]));

  children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('文件清单')] }));
  if (!live.length) children.push(new Paragraph({ children: [new TextRun({ text: '（画布上没有文件）', color: '7A8394' })] }));
  // Group by frame (frames sorted top-to-bottom, left-to-right), then the rest by category.
  const groups = new Map<string, { title: string; ids: number[] }>();
  const order = [...frames].sort((a, b) => a.y - b.y || a.x - b.x);
  for (const f of order) groups.set(f.id, { title: f.text.trim() || '未命名分组', ids: [] });
  const loose: number[] = [];
  const seen = new Set<number>();
  for (const it of [...live].sort((a, b) => a.y - b.y || a.x - b.x)) {
    if (seen.has(it.fileId!)) continue;
    seen.add(it.fileId!);
    const fr = frameOf(it, frames);
    if (fr) groups.get(fr.id)!.ids.push(it.fileId!);
    else loose.push(it.fileId!);
  }
  for (const g of groups.values()) {
    if (!g.ids.length) continue;
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(`${g.title}（${g.ids.length}）`)] }));
    children.push(fileTable(g.ids.map((id) => byId.get(id)!), input, opts));
  }
  if (loose.length) {
    const byCat = new Map<string, number[]>();
    for (const id of loose) {
      const c = byId.get(id)!.category ?? '未分类';
      if (!byCat.has(c)) byCat.set(c, []);
      byCat.get(c)!.push(id);
    }
    const hasFrames = [...groups.values()].some((g) => g.ids.length);
    for (const [cat, ids] of byCat) {
      children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(`${hasFrames ? '其它 · ' : ''}${cat}（${ids.length}）`)] }));
      children.push(fileTable(ids.map((id) => byId.get(id)!), input, opts));
    }
  }
  if (dangling.length) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(`已不在索引中的文件（${dangling.length}）`)] }));
    for (const d of dangling) children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(d.fileName || '（未知文件）'), new TextRun({ text: d.filePath ? `  ${d.filePath}` : '', color: '7A8394', size: 17 })] }));
  }

  if (notes.length) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('画布上的便签')] }));
    for (const n of [...notes].sort((a, b) => a.y - b.y || a.x - b.x)) {
      const fr = frameOf(n, frames);
      const lines = n.text.trim().split('\n');
      children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun({ text: fr ? `［${fr.text.trim() || '分组'}］` : '', color: '7A8394' }), new TextRun(lines[0])] }));
      for (const l of lines.slice(1)) children.push(new Paragraph({ indent: { left: 720 }, children: [new TextRun(l)] }));
    }
  }
  // Knowledge cards on the canvas (the entries themselves are exported from the knowledge base as 岗位手册).
  const kbItems = input.items.filter((i) => i.type === 'knowledge' && i.text.trim());
  if (kbItems.length) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('画布上的知识')] }));
    for (const k of [...kbItems].sort((a, b) => a.y - b.y || a.x - b.x)) {
      const fr = frameOf(k, frames);
      children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun({ text: fr ? `［${fr.text.trim() || '分组'}］` : '', color: '7A8394' }), new TextRun(k.text.trim()), ...(k.kbId === null ? [new TextRun({ text: '（这条知识已从知识库删除）', color: '7A8394' })] : [])] }));
    }
  }
  const label = (id: string) => {
    const it = input.items.find((x) => x.id === id);
    if (!it) return '?';
    if (it.type === 'file') return (it.fileId !== null && byId.get(it.fileId)?.name) || it.fileName || '文件';
    return (it.text.trim().split('\n')[0] || (it.type === 'frame' ? '分组' : '便签')).slice(0, 30);
  };
  if (input.edges.length) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('连线关系')] }));
    for (const e of input.edges) {
      const arrow = e.arrow === 'both' ? ' ↔ ' : e.arrow === 'none' ? ' — ' : ' → ';
      children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(`${label(e.from)}${arrow}${label(e.to)}`), new TextRun({ text: e.label ? `（${e.label}）` : '', color: '5B6475' })] }));
    }
  }
  const doc = new Document({
    creator: '素库',
    title: project.name,
    description: '素库项目导出',
    styles: { default: { document: { run: { font: FONT, size: 21 } } } },
    sections: [{ properties: { page: { margin: { top: 1000, bottom: 1000, left: 1100, right: 1100 } } }, children }],
  });
  return Packer.toBuffer(doc);
}
