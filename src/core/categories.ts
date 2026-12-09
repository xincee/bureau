import { extOf } from './kinds';

export const CATEGORIES = ['原始视频', '社媒成品', '品牌素材', '合同单据', '工作文件'] as const;
export type Category = string;

export interface CategoryRule {
  category: Category;
  /** Extensions (without dot). A match adds 1 point. */
  extensions: string[];
  /** Keywords matched against folder names and file name. Each hit adds 10 points. */
  keywords: string[];
  /** Only files with one of the extensions above can get this category (e.g. 原始视频 = videos only). */
  onlyExtensions?: boolean;
}

export const DEFAULT_CATEGORY_RULES: CategoryRule[] = [
  {
    category: '原始视频',
    extensions: ['mp4', 'mov', 'mts', 'm2ts', 'avi', 'mkv', 'mxf', 'insv', 'wmv', '3gp'],
    keywords: ['DJI_', 'GOPR', 'GX0', 'GH0', 'VID_', 'MVI_', 'DSC_', '原始', '原片', '素材', '拍摄', '车间', '锻造', '机加工', '涂装', '质检', '装车', '发货', '工厂', '生产'],
    onlyExtensions: true,
  },
  {
    category: '社媒成品',
    extensions: ['mp4', 'jpg', 'jpeg', 'png', 'webp', 'gif'],
    keywords: ['成品', '社媒', '发布', '海报', '封面', '轮播', 'TikTok', '抖音', 'Instagram', 'Facebook', 'YouTube', 'LinkedIn', '小红书', '视频号', '9x16', '1x1', '16x9', '文案', '剪辑', 'Reels', 'Shorts'],
  },
  {
    category: '品牌素材',
    extensions: ['ai', 'eps', 'svg', 'psd', 'cdr'],
    keywords: ['logo', '标志', 'VI', '品牌', '白底', '透明底', '产品图', '证书', '目录册', '产品目录', 'catalog', 'brochure', '认证', '商标', '宣传册'],
  },
  {
    category: '合同单据',
    extensions: [],
    keywords: ['合同', '协议', 'contract', 'agreement', '报价单', '发票', 'invoice', 'PI', '形式发票', '订单确认', '采购单', '对账单', '收据', '提单', 'B/L', '报关'],
  },
  {
    category: '工作文件',
    extensions: ['doc', 'docx', 'xls', 'xlsx', 'xlsm', 'ppt', 'pptx', 'pdf', 'txt', 'csv', 'md', 'wps', 'et', 'dps', 'key', 'numbers', 'pages', 'rtf'],
    keywords: ['方案', '计划', '报告', '总结', '汇总', '表格', '会议', '项目', '展会'],
  },
];

const ASCII_WORD = /^[a-z0-9_ ./-]+$/i;

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const reCache = new Map<string, RegExp>();
/** ASCII keywords need letter boundaries ("PI" must not match "PIC"); CJK keywords are substrings. */
export function keywordRegex(kw: string): RegExp {
  let re = reCache.get(kw);
  if (!re) {
    re = ASCII_WORD.test(kw)
      ? new RegExp(`(^|[^a-z])${escapeRe(kw)}(?=[^a-z]|$)`, 'i')
      : new RegExp(escapeRe(kw), 'i');
    reCache.set(kw, re);
  }
  return re;
}

export interface ClassifyResult {
  category: Category | null;
  score: number;
  reasons: string[];
}

/**
 * Suggest a category from the file's path relative to its root folder.
 * Keywords in folder names / file name weigh 10, an extension match weighs 1.
 */
export function classify(relPath: string, rules: CategoryRule[]): ClassifyResult {
  const norm = relPath.replace(/\\/g, '/');
  const name = norm.split('/').pop() || norm;
  const ext = extOf(name);
  let best: ClassifyResult = { category: null, score: 0, reasons: [] };
  for (const rule of rules) {
    const extOk = rule.extensions.some((e) => e.trim().toLowerCase().replace(/^\./, '') === ext);
    if (rule.onlyExtensions && rule.extensions.length && !extOk) continue;
    let score = 0;
    const reasons: string[] = [];
    for (const kw of rule.keywords) {
      if (!kw.trim()) continue;
      if (keywordRegex(kw.trim()).test(norm)) {
        score += 10;
        reasons.push(`关键词「${kw.trim()}」`);
      }
    }
    if (ext && extOk) {
      score += 1;
      reasons.push(`扩展名 .${ext}`);
    }
    if (score > best.score) best = { category: rule.category, score, reasons };
  }
  return best;
}

/** Suggest a category from extracted document / OCR text (requires at least 1 keyword match). */
export function classifyFromText(text: string, ext: string, rules: CategoryRule[]): ClassifyResult {
  const sample = String(text ?? '').slice(0, 16000);
  const cleanExt = String(ext ?? '').trim().toLowerCase().replace(/^\./, '');
  let best: ClassifyResult = { category: null, score: 0, reasons: [] };
  if (!sample.trim()) return best;
  for (const rule of rules) {
    const extOk = rule.extensions.some((e) => e.trim().toLowerCase().replace(/^\./, '') === cleanExt);
    if (rule.onlyExtensions && rule.extensions.length && !extOk) continue;
    let kwHits = 0;
    const reasons: string[] = [];
    for (const kw of rule.keywords) {
      const k = kw.trim();
      if (!k) continue;
      if (keywordRegex(k).test(sample)) {
        kwHits++;
        reasons.push(`正文关键词「${k}」`);
      }
    }
    if (!kwHits) continue;
    const score = kwHits * 10 + (cleanExt && extOk ? 1 : 0);
    if (score > best.score) best = { category: rule.category, score, reasons };
  }
  return best;
}
