import fs from 'node:fs';
import path from 'node:path';
import { AiError, parseJsonReply, type ChatContentPart, type ChatMessage } from './ai';
import type { Store } from './store';

export type FileChatFn = (messages: ChatMessage[]) => Promise<string>;
export type FileAiConfidence = 'high' | 'medium' | 'low';
export type FileAiOwner = 'company' | 'personal' | 'unset';

export interface FileAnalysisInput {
  id: number;
  name: string;
  path: string;
  relPath: string;
  ext: string;
  kind: string;
  size: number;
  category: string | null;
  rootId: number;
  rootLabel: string;
  rootMode: 'managed' | 'readonly';
  note: string;
  tags: string[];
  textSnippet?: string;
  thumbPath?: string;
}

export interface FileAnalysisPreviewItem {
  id: number;
  name: string;
  kind: string;
  rootId: number;
  rootLabel: string;
  rootMode: 'managed' | 'readonly';
  hasText: boolean;
  hasImage: boolean;
}

export interface FileAnalysisResult {
  fileId: number;
  fileName: string;
  filePath: string;
  rootId: number;
  rootLabel: string;
  rootMode: 'managed' | 'readonly';
  ext: string;
  kind: string;
  summary: string;
  category: string | null;
  owner: FileAiOwner;
  tags: string[];
  suggestedFolder: string;
  suggestedName: string;
  confidence: FileAiConfidence;
  reason: string;
  usedImage: boolean;
  usedTextChars: number;
  error?: string;
}

export interface FileAnalysisBatchResult {
  results: FileAnalysisResult[];
  analyzed: number;
  failed: number;
  local: boolean;
}

export interface ApplyFileAnalysisItem {
  fileId: number;
  applyCategory: boolean;
  category: string | null;
  tags: string[];
  summary: string;
  writeNote: boolean;
  owner: FileAiOwner;
  queueForOrganize: boolean;
  suggestedFolder: string;
  suggestedName: string;
}

export const TEXT_READABLE_EXTS = new Set([
  'txt', 'md', 'markdown', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'json', 'xml', 'svg', 'csv', 'tsv', 'yaml', 'yml', 'ini', 'cfg', 'conf', 'log', 'sql', 'py', 'sh', 'bat', 'ps1',
]);

export const RASTER_IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp']);

const MAX_TEXT_READ_BYTES = 2 * 1024 * 1024;
const MAX_SNIPPET_CHARS = 2500;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

function decodeSafeText(buf: Buffer): string {
  if (buf.includes(0)) return '';
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch {
      return buf.toString('utf8');
    }
  }
}

function imageMime(ext: string): string {
  const e = ext.toLowerCase();
  if (e === 'jpg' || e === 'jpeg') return 'image/jpeg';
  if (e === 'png') return 'image/png';
  if (e === 'webp') return 'image/webp';
  if (e === 'gif') return 'image/gif';
  if (e === 'bmp') return 'image/bmp';
  return 'image/jpeg';
}

export interface FileContextData {
  text: string;
  imageDataUrl: string | null;
}

/** Extract safe text preview and/or vision data URL (preferring generated JPEG thumbnail to keep payload small). */
export function buildFileContext(
  file: Pick<FileAnalysisInput, 'path' | 'ext' | 'size' | 'textSnippet' | 'thumbPath'>,
  opts: { includeImages?: boolean } = {},
): FileContextData {
  let text = String(file.textSnippet ?? '').trim();
  const ext = String(file.ext ?? '').toLowerCase().replace(/^\./, '');

  if (!text && TEXT_READABLE_EXTS.has(ext) && file.path && fs.existsSync(file.path)) {
    try {
      const st = fs.statSync(file.path);
      if (st.isFile() && st.size > 0 && st.size <= MAX_TEXT_READ_BYTES) {
        const len = Math.min(st.size, 16 * 1024);
        const buf = Buffer.alloc(len);
        const fd = fs.openSync(file.path, 'r');
        try {
          const read = fs.readSync(fd, buf, 0, len, 0);
          text = decodeSafeText(buf.subarray(0, read)).trim();
        } finally {
          fs.closeSync(fd);
        }
      }
    } catch {
      text = '';
    }
  }
  if (text.length > MAX_SNIPPET_CHARS) text = `${text.slice(0, MAX_SNIPPET_CHARS)}…`;

  let imageDataUrl: string | null = null;
  if (opts.includeImages !== false) {
    const thumb = file.thumbPath;
    if (thumb && fs.existsSync(thumb)) {
      try {
        const st = fs.statSync(thumb);
        if (st.isFile() && st.size > 0 && st.size <= MAX_IMAGE_BYTES) {
          imageDataUrl = `data:image/jpeg;base64,${fs.readFileSync(thumb).toString('base64')}`;
        }
      } catch {
        imageDataUrl = null;
      }
    }
    if (!imageDataUrl && RASTER_IMAGE_EXTS.has(ext) && file.path && fs.existsSync(file.path)) {
      try {
        const st = fs.statSync(file.path);
        if (st.isFile() && st.size > 0 && st.size <= MAX_IMAGE_BYTES) {
          imageDataUrl = `data:${imageMime(ext)};base64,${fs.readFileSync(file.path).toString('base64')}`;
        }
      } catch {
        imageDataUrl = null;
      }
    }
  }

  return { text, imageDataUrl };
}

/** Clean an AI-suggested relative folder path (safe on Windows, max depth 4, no `{token}` injection). */
export function sanitizeFolderPath(raw: string, fallback = '待整理'): string {
  const segs = String(raw ?? '')
    .replace(/^[A-Za-z]:/, '')
    .replace(/\\/g, '/')
    .split('/')
    .map((s) =>
      s
        .replace(/[<>:"/\\|?*\x00-\x1f{}]/g, '')
        .replace(/^\.+|\.+$/g, '')
        .trim()
        .slice(0, 40),
    )
    .filter((s) => s && s !== '.' && s !== '..');
  const limited = segs.slice(0, 4);
  return limited.length ? limited.join('/') : fallback;
}

/** Clean an AI-suggested file stem (strips duplicate extension, Windows illegal chars, and template braces). */
export function sanitizeFileStem(raw: string, ext: string, fallbackName: string): string {
  const cleanExt = ext.toLowerCase().replace(/^\./, '');
  let s = String(raw ?? '').trim();
  if (cleanExt && s.toLowerCase().endsWith(`.${cleanExt}`)) {
    s = s.slice(0, -(cleanExt.length + 1));
  }
  s = s
    .replace(/[<>:"/\\|?*\x00-\x1f{}]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.\s]+|[_.\s]+$/g, '')
    .slice(0, 80);
  if (s) return s;

  const fbStem = cleanExt && fallbackName.toLowerCase().endsWith(`.${cleanExt}`)
    ? fallbackName.slice(0, -(cleanExt.length + 1))
    : fallbackName;
  const safeFb = fbStem.replace(/[<>:"/\\|?*\x00-\x1f{}]/g, '_').replace(/^[_.\s]+|[_.\s]+$/g, '').slice(0, 80);
  return safeFb || '未命名文件';
}

function normalizeOwner(raw: unknown): FileAiOwner {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'company' || v === '公司') return 'company';
  if (v === 'personal' || v === '个人') return 'personal';
  return 'unset';
}

function normalizeConfidence(raw: unknown): FileAiConfidence {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'high' || v === '高') return 'high';
  if (v === 'low' || v === '低') return 'low';
  return 'medium';
}

function normalizeCategory(raw: unknown, categories: string[], fallback: string | null): string | null {
  const v = String(raw ?? '').trim();
  if (!v || v === 'null' || v === 'none' || v === '未分类') return fallback;
  const exact = categories.find((c) => c === v);
  if (exact) return exact;
  const loose = categories.find((c) => c.includes(v) || v.includes(c));
  return loose ?? fallback;
}

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const t = String(item ?? '').trim().replace(/[#，,]/g, '').slice(0, 20);
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= 4) break;
  }
  return out;
}

export function buildFileAnalysisMessages(
  file: FileAnalysisInput,
  categories: string[],
  ctx: FileContextData,
): ChatMessage[] {
  const catList = categories.length ? categories.join('、') : '工作文件、品牌素材、社媒成品、合同单据、原始视频';
  const promptText = [
    '你是个人工作资料管家「素库」的文件整理助手。请根据文件名、所在路径、文本摘要和图片（若有），判断这个文件是什么，并给出归类与重命名建议。',
    '要求：只输出一个 JSON 对象，不要 markdown 代码块，不要任何多余解释文字。',
    'JSON 字段定义：',
    '{',
    '  "summary": "用15~60字中文具体说明这个文件是什么、核心内容是什么（不要只重复文件名）",',
    `  "category": "从可选分类 [${catList}] 中选最合适的一个；都不匹配填 null",`,
    '  "owner": "company | personal | unset（工作/客户/产品/经营相关选 company，明显私人/家庭照片选 personal，拿不准选 unset）",',
    '  "tags": ["最多4个简短中文标签"],',
    '  "suggestedFolder": "建议归档相对子目录（1~2级，如 品牌素材/轮毂产品图 或 公司资料/证照），不要带盘符和..",',
    '  "suggestedName": "建议的新主文件名（简明易懂的中文名，不含扩展名，不含非法字符）",',
    '  "confidence": "high | medium | low",',
    '  "reason": "10~30字简要说明判断依据"',
    '}',
    '',
    `文件名：${file.name}`,
    `扩展名：.${file.ext || '无'} · 类型：${file.kind} · 大小：${file.size} B`,
    `所在目录：${file.rootLabel} / ${file.relPath}`,
    file.category ? `当前分类：${file.category}` : '当前分类：未分类',
    file.tags.length ? `已有标签：${file.tags.join('、')}` : '',
    file.note ? `已有备注：${file.note}` : '',
    ctx.text ? `文件内容摘录：\n"""\n${ctx.text}\n"""` : '文件内容摘录：（暂无提取文本）',
  ]
    .filter(Boolean)
    .join('\n');

  const sys: ChatMessage = {
    role: 'system',
    content: '你是一个严谨的中文文件归档与内容识别助手，严格返回单个合法 JSON 对象。',
  };

  if (ctx.imageDataUrl) {
    const parts: ChatContentPart[] = [
      { type: 'text', text: promptText },
      { type: 'image_url', image_url: { url: ctx.imageDataUrl } },
    ];
    return [sys, { role: 'user', content: parts }];
  }
  return [sys, { role: 'user', content: promptText }];
}

/** Analyze a single file with optional image-to-text fallback when a text-only endpoint rejects image_url. */
export async function analyzeSingleFile(
  file: FileAnalysisInput,
  categories: string[],
  chatFn: FileChatFn,
  opts: { includeImages?: boolean } = {},
): Promise<FileAnalysisResult> {
  const ctx = buildFileContext(file, opts);
  let usedImage = !!ctx.imageDataUrl;
  let reply: string;
  try {
    reply = await chatFn(buildFileAnalysisMessages(file, categories, ctx));
  } catch (e: any) {
    if (usedImage && e instanceof AiError && e.code === 'bad') {
      usedImage = false;
      reply = await chatFn(buildFileAnalysisMessages(file, categories, { text: ctx.text, imageDataUrl: null }));
    } else {
      throw e;
    }
  }

  const parsed = parseJsonReply(reply);
  const category = normalizeCategory(parsed?.category, categories, file.category);
  const folderFallback = category || '待整理';
  const suggestedFolder = sanitizeFolderPath(String(parsed?.suggestedFolder ?? ''), folderFallback);
  const suggestedName = sanitizeFileStem(String(parsed?.suggestedName ?? ''), file.ext, file.name);
  const summary = String(parsed?.summary ?? '').trim().slice(0, 160) || `${file.name}（${category || '未分类'}）`;
  const reason = String(parsed?.reason ?? '').trim().slice(0, 120) || '依据文件名与路径特征判断';

  return {
    fileId: file.id,
    fileName: file.name,
    filePath: file.path,
    rootId: file.rootId,
    rootLabel: file.rootLabel,
    rootMode: file.rootMode,
    ext: file.ext,
    kind: file.kind,
    summary,
    category,
    owner: normalizeOwner(parsed?.owner),
    tags: normalizeTags(parsed?.tags),
    suggestedFolder,
    suggestedName,
    confidence: normalizeConfidence(parsed?.confidence),
    reason,
    usedImage,
    usedTextChars: ctx.text.length,
  };
}

export async function runFileAnalysisBatch(
  files: FileAnalysisInput[],
  categories: string[],
  chatFn: FileChatFn,
  opts: { includeImages?: boolean; local?: boolean; onProgress?: (done: number, total: number, currentName: string) => void } = {},
): Promise<FileAnalysisBatchResult> {
  const results: FileAnalysisResult[] = [];
  let analyzed = 0;
  let failed = 0;

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    opts.onProgress?.(i, files.length, f.name);
    try {
      const r = await analyzeSingleFile(f, categories, chatFn, { includeImages: opts.includeImages });
      results.push(r);
      analyzed += 1;
    } catch (e: any) {
      if (e instanceof AiError && (e.code === 'off' || e.code === 'auth')) {
        throw e;
      }
      failed += 1;
      const fallbackFolder = f.category || '待整理';
      results.push({
        fileId: f.id,
        fileName: f.name,
        filePath: f.path,
        rootId: f.rootId,
        rootLabel: f.rootLabel,
        rootMode: f.rootMode,
        ext: f.ext,
        kind: f.kind,
        summary: '分析失败，可重试或更换模型',
        category: f.category,
        owner: 'unset',
        tags: [],
        suggestedFolder: fallbackFolder,
        suggestedName: sanitizeFileStem('', f.ext, f.name),
        confidence: 'low',
        reason: '未能成功解析模型返回',
        usedImage: false,
        usedTextChars: 0,
        error: e?.message ?? String(e),
      });
    }
  }
  opts.onProgress?.(files.length, files.length, '');

  return { results, analyzed, failed, local: !!opts.local };
}

/** Persist accepted AI file analyses (category, tags, note summary, owner guess, and optional organize queue entries). */
export function applyFileAnalyses(
  store: Store,
  items: ApplyFileAnalysisItem[],
): { applied: number; queued: number; rootIds: number[] } {
  let applied = 0;
  let queued = 0;
  const rootIds = new Set<number>();

  const existingGuessesRaw = store.getKv('onboarding_owner_guesses');
  let guessMap: Record<string, { owner: FileAiOwner; reason: string }> = {};
  if (existingGuessesRaw) {
    try {
      guessMap = JSON.parse(existingGuessesRaw) as Record<string, { owner: FileAiOwner; reason: string }>;
    } catch {
      guessMap = {};
    }
  }
  let guessDirty = false;
  const now = Date.now();

  for (const item of items) {
    const f = store.getFile(item.fileId);
    if (!f) continue;
    let touched = false;

    if (item.applyCategory && item.category !== undefined && item.category !== f.category) {
      store.setCategory([f.id], item.category);
      touched = true;
    }

    const cleanTags = normalizeTags(item.tags);
    if (cleanTags.length) {
      store.addTags([f.id], cleanTags);
      touched = true;
    }

    const summary = String(item.summary ?? '').trim();
    if (item.writeNote && summary) {
      const cur = String(f.note ?? '').trim();
      const next = !cur ? summary : cur.includes(summary) ? cur : `${cur}\n${summary}`;
      if (next !== cur) {
        store.setNote(f.id, next);
        touched = true;
      }
    }

    if (item.owner) {
      guessMap[String(f.id)] = {
        owner: item.owner,
        reason: 'AI 文件分析判断',
      };
      guessDirty = true;
      touched = true;
    }

    if (item.queueForOrganize) {
      const latest = store.getFile(f.id);
      const effectiveCat = latest?.category ?? item.category ?? '待整理';
      const folder = sanitizeFolderPath(item.suggestedFolder, effectiveCat);
      const stem = sanitizeFileStem(item.suggestedName, f.ext, f.name);
      store.run(
        `INSERT OR REPLACE INTO organize_queue (file_id, rule_id, rule_name, folder, name, keep_folder, created_at)
         VALUES (?, 0, 'AI 文件分析', ?, ?, 0, ?)`,
        [f.id, folder, stem, now],
      );
      queued += 1;
      rootIds.add(f.rootId);
      touched = true;
    }

    if (touched) applied += 1;
  }

  if (guessDirty) {
    store.setKv('onboarding_owner_guesses', JSON.stringify(guessMap));
  }
  store.save();

  return { applied, queued, rootIds: [...rootIds] };
}
