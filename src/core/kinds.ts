import path from 'node:path';

export type Kind = 'video' | 'image' | 'doc' | 'audio' | 'archive' | 'design' | 'other';

const KIND_EXT: Record<Kind, string[]> = {
  video: ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'mts', 'm2ts', 'wmv', 'flv', 'webm', 'mxf', '3gp', 'insv', 'mpg', 'mpeg'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'svg', 'avif', 'raw', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'ico'],
  design: ['psd', 'ai', 'eps', 'cdr', 'indd', 'sketch', 'fig', 'xd'],
  doc: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'xlsm', 'ppt', 'pptx', 'txt', 'csv', 'md', 'wps', 'et', 'dps', 'rtf', 'odt', 'ods', 'odp', 'key', 'numbers', 'pages', 'ofd'],
  audio: ['mp3', 'wav', 'aac', 'm4a', 'flac', 'ogg', 'wma', 'amr'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso'],
  other: [],
};

const EXT_TO_KIND = new Map<string, Kind>();
for (const [k, exts] of Object.entries(KIND_EXT)) for (const e of exts) EXT_TO_KIND.set(e, k as Kind);

export const KIND_LABEL: Record<Kind, string> = {
  video: '视频', image: '图片', design: '设计稿', doc: '文档', audio: '音频', archive: '压缩包', other: '其他',
};

export function extOf(name: string): string {
  const e = path.extname(name);
  return e ? e.slice(1).toLowerCase() : '';
}

export function kindOf(name: string): Kind {
  return EXT_TO_KIND.get(extOf(name)) ?? 'other';
}

/** Images the Chromium renderer can draw into a canvas. */
export const BROWSER_IMAGE = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico']);

const EXCLUDED_NAMES = new Set([
  'thumbs.db', 'desktop.ini', '.ds_store', 'ehthumbs.db', 'ehthumbs_vista.db', 'icon\r', '.localized',
]);
const EXCLUDED_DIRS = new Set([
  '$recycle.bin', 'system volume information', '.git', '.svn', 'node_modules', '.trash', '.trashes',
  '.spotlight-v100', '.fseventsd', '$windows.~bt', '$windows.~ws', 'found.000', '.temporaryitems',
]);
const EXCLUDED_EXT = new Set(['tmp', 'temp', 'crdownload', 'part', 'partial', 'download', 'lnk', 'bak~', 'swp', 'lock', 'baiduyun', 'td', 'xltd', '!qb']);

/** System, temp and lock files are never indexed. */
export function isExcludedFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (EXCLUDED_NAMES.has(lower)) return true;
  if (lower.startsWith('~$') || lower.startsWith('.~lock') || lower.startsWith('._')) return true;
  if (lower.startsWith('.')) return true; // hidden dot files
  if (lower.endsWith('~')) return true;
  if (EXCLUDED_EXT.has(extOf(lower))) return true;
  if (lower.endsWith('.baiduyun.uploading.cfg') || lower.endsWith('.baiduyun.p.downloading')) return true;
  return false;
}

export function isExcludedDir(name: string): boolean {
  const lower = name.toLowerCase();
  if (EXCLUDED_DIRS.has(lower)) return true;
  if (lower.startsWith('.')) return true;
  return false;
}
