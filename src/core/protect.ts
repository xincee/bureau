import path from 'node:path';

/** Editing-project markers: a folder containing one of these is protected as a whole. */
export const PROJECT_EXT = ['prproj', 'drp', 'drt', 'aep', 'aepx', 'veg', 'vf', 'fcpbundle', 'fcpxml', 'mlt', 'kdenlive', 'camproj', 'tscproj'];
export const PROJECT_NAMES = ['draft_content.json', 'draft_meta_info.json', 'draft_info.json'];

export function projectMarker(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  if (PROJECT_NAMES.includes(lower)) return true;
  const ext = path.extname(lower).slice(1);
  return PROJECT_EXT.includes(ext);
}

const CLOUD_PATTERNS: [RegExp, string][] = [
  [/onedrive/i, 'OneDrive'],
  [/baidunetdisk|百度网盘|baiduyun/i, '百度网盘'],
  [/坚果云|nutstore/i, '坚果云'],
  [/dropbox/i, 'Dropbox'],
  [/google ?drive|我的云端硬盘/i, 'Google Drive'],
  [/icloud ?drive|iclouddrive/i, 'iCloud'],
  [/weiyun|微云/i, '腾讯微云'],
  [/阿里云盘|aliyundrive|alipan/i, '阿里云盘'],
  [/feishu|飞书|lark/i, '飞书'],
  [/wps ?cloud|wps网盘|wps云/i, 'WPS 云'],
  [/seafile|synologydrive|synology drive/i, '同步盘'],
];

/** Detect cloud-sync folders so organising slows down and batches. */
export function detectCloudSync(p: string): string | null {
  for (const [re, name] of CLOUD_PATTERNS) if (re.test(p)) return name;
  return null;
}

/** Is `child` equal to or inside `root`? Works for both posix and win32 path flavours. */
export function isInside(root: string, child: string, p: typeof path = path): boolean {
  const rel = p.relative(p.resolve(root), p.resolve(child));
  if (rel === '') return true;
  return !!rel && !rel.startsWith('..') && !p.isAbsolute(rel);
}

/** Office / LibreOffice lock file names for a document (present while it is being edited). */
export function officeLockNames(fileName: string): string[] {
  const out = [`~$${fileName}`, `.~lock.${fileName}#`];
  const stem = fileName.replace(/\.[^.]+$/, '');
  if (stem.length > 6) out.push(`~$${fileName.slice(2)}`);
  if (stem.length > 7) out.push(`~$${fileName.slice(1)}`);
  return out;
}
