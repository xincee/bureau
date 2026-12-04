import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CATEGORIES, DEFAULT_CATEGORY_RULES, classify, type CategoryRule } from './categories';
import { scanRoot } from './indexer';
import { kindOf } from './kinds';
import { isInside } from './protect';
import { partialHash, walkRoot } from './scanner';
import type { ContentMode, RootRec, Store } from './store';

export type OnboardingTemplateId = 'office' | 'product' | 'general';
export type OwnerGuess = 'company' | 'personal' | 'unset';

export interface OnboardingTemplate {
  id: OnboardingTemplateId;
  name: string;
  description: string;
  categories: string[];
  categoryRules: CategoryRule[];
}

export interface QuickFolderOption {
  id: 'desktop' | 'downloads' | 'documents';
  label: string;
  path: string;
  exists: boolean;
  alreadyAdded: boolean;
}

export interface OwnerGuessResult {
  owner: OwnerGuess;
  reason: string;
}

export interface OnboardingFolderStat {
  path: string;
  label: string;
  exists: boolean;
  fileCount: number;
  totalSize: number;
  alreadyAdded: boolean;
}

export interface OnboardingFileSample {
  name: string;
  path: string;
  relPath: string;
  folder: string;
  size: number;
  kind: string;
  category: string | null;
  owner: OwnerGuess;
  ownerReason: string;
  duplicate: boolean;
}

export interface OnboardingSummary {
  templateId: OnboardingTemplateId;
  templateName: string;
  folders: OnboardingFolderStat[];
  totalFiles: number;
  totalSize: number;
  categories: { category: string; count: number }[];
  uncategorized: number;
  duplicateGroups: number;
  duplicateFiles: number;
  /** Files with no category OR owner === 'unset'. */
  unsettled: number;
  unsetOwner: number;
  owners: { company: number; personal: number; unset: number };
  samples: OnboardingFileSample[];
}

export interface OnboardingResult extends OnboardingSummary {
  addedRoots: RootRec[];
  skippedFolders: { path: string; reason: string }[];
  indexedFiles: number;
}

const OFFICE_RULES: CategoryRule[] = [
  {
    category: '合同单据',
    extensions: [],
    keywords: ['合同', '协议', 'contract', 'agreement', '报价', '发票', 'invoice', '对账', '报销', '采购', '订单', '收据', '盖章', '签署', 'PI'],
  },
  {
    category: '工作文档',
    extensions: ['doc', 'docx', 'ppt', 'pptx', 'pdf', 'txt', 'md', 'wps', 'dps', 'rtf', 'key', 'pages'],
    keywords: ['方案', '报告', '总结', '会议', '纪要', '周报', '月报', '计划', '制度', '流程', '通知', '手册', '汇报'],
  },
  {
    category: '数据表格',
    extensions: ['xls', 'xlsx', 'xlsm', 'csv', 'et', 'numbers', 'ods'],
    keywords: ['台账', '明细', '统计', '预算', '考勤', '工资', '清单', '汇总', '报表'],
  },
  {
    category: '图片截图',
    extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'heic'],
    keywords: ['截图', 'screenshot', '微信图片', '照片', '海报', '扫描', '证件'],
    onlyExtensions: true,
  },
  {
    category: '资料归档',
    extensions: ['zip', 'rar', '7z', 'tar', 'gz', 'mp4', 'mov', 'mp3', 'm4a', 'wav'],
    keywords: ['归档', '备份', '压缩包', '安装包', '录音', '录屏'],
  },
];

const GENERAL_RULES: CategoryRule[] = [
  {
    category: '合同与票据',
    extensions: [],
    keywords: ['合同', '协议', '发票', '报价', '收据', '账单', '订单', '报销', '对账', 'invoice', 'contract'],
  },
  {
    category: '文档资料',
    extensions: ['doc', 'docx', 'xls', 'xlsx', 'xlsm', 'ppt', 'pptx', 'pdf', 'txt', 'md', 'csv', 'wps', 'et', 'dps', 'rtf'],
    keywords: ['文档', '资料', '手册', '教程', '笔记', '简历', '方案', '报告', '总结', '表格'],
  },
  {
    category: '图片与设计',
    extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'psd', 'ai', 'eps', 'fig', 'sketch', 'heic'],
    keywords: ['图片', '截图', '海报', '设计', '相册', 'logo', '照片'],
    onlyExtensions: true,
  },
  {
    category: '音视频媒体',
    extensions: ['mp4', 'mov', 'avi', 'mkv', 'wmv', 'webm', 'mp3', 'wav', 'm4a', 'flac', 'aac'],
    keywords: ['视频', '录音', '会议录屏', '演示', '音频'],
    onlyExtensions: true,
  },
  {
    category: '安装包与压缩包',
    extensions: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'exe', 'msi', 'dmg', 'iso'],
    keywords: ['安装', 'setup', '归档', '压缩'],
    onlyExtensions: true,
  },
];

export const ONBOARDING_TEMPLATES: OnboardingTemplate[] = [
  {
    id: 'office',
    name: '通用办公',
    description: '适合日常行政人事、合同发票、会议纪要与表格汇报，按办公文档类型一键理清。',
    categories: OFFICE_RULES.map((r) => r.category),
    categoryRules: OFFICE_RULES,
  },
  {
    id: 'product',
    name: '产品项目素材',
    description: '适合产品研发、品牌设计、视频图片素材、项目文件与商务合同（素库经典方案）。',
    categories: [...CATEGORIES],
    categoryRules: JSON.parse(JSON.stringify(DEFAULT_CATEGORY_RULES)),
  },
  {
    id: 'general',
    name: '综合资料',
    description: '适合桌面、下载等混杂文件夹，快速区分文档、票据、影音图片与压缩包。',
    categories: GENERAL_RULES.map((r) => r.category),
    categoryRules: GENERAL_RULES,
  },
];

export function getOnboardingTemplate(id: string): OnboardingTemplate {
  const tpl = ONBOARDING_TEMPLATES.find((t) => t.id === id);
  if (!tpl) throw new Error(`未知的向导模板：${id}`);
  return tpl;
}

const COMPANY_HINTS = [
  '公司', '工作', '项目', '客户', '合同', '协议', '报价', '发票', '对账', '报销', '采购', '订单',
  '供应商', '投标', '招标', '方案', '周报', '月报', '会议', '纪要', '制度', '流程', '员工',
  '财务', '商务', '办公', '产品', '品牌', '出货', '发货', '质检', '生产', '工厂', '车间',
  'contract', 'invoice', 'quotation', 'project', 'client', 'company', 'work', 'report', 'vendor',
];

const PERSONAL_HINTS = [
  '个人', '私人', '我的', '家庭', '家人', '旅游', '旅行', '相册', '自拍', '日记', '随笔',
  '读书', '学习', '笔记', '健身', '体检', '驾照', '护照', '身份证', '简历', '求职', '电影',
  '音乐', '游戏', '小说', '私房', '装修', '婚礼', '宝宝', '宠物',
  'personal', 'private', 'family', 'travel', 'resume', 'cv', 'diary', 'selfie',
];

const COMPANY_CATEGORY_RE = /合同|票据|单据|品牌|客户/;

/**
 * Heuristic initial ownership guess: 公司 / 个人 / 未定.
 * Leaves ambiguous or conflicting files in 'unset' rather than mislabeling.
 */
export function guessOwner(relPath: string, fileName: string, category?: string | null): OwnerGuessResult {
  const text = `${relPath} ${fileName}`.toLowerCase();
  const companyHit = COMPANY_HINTS.find((k) => text.includes(k.toLowerCase()));
  const personalHit = PERSONAL_HINTS.find((k) => text.includes(k.toLowerCase()));

  if (companyHit && personalHit) {
    return { owner: 'unset', reason: `同时命中「${companyHit}」与「${personalHit}」，留待确认` };
  }
  if (personalHit) {
    return { owner: 'personal', reason: `路径/文件名包含「${personalHit}」` };
  }
  if (companyHit) {
    return { owner: 'company', reason: `路径/文件名包含「${companyHit}」` };
  }
  if (category && COMPANY_CATEGORY_RE.test(category)) {
    return { owner: 'company', reason: `类别「${category}」通常属于公司资料` };
  }
  return { owner: 'unset', reason: '线索不足，暂留未定' };
}

/** Build quick-select presets for Desktop / Downloads / Documents. */
export function getQuickFolders(
  resolvePath?: (id: 'desktop' | 'downloads' | 'documents') => string,
  existingRoots: RootRec[] = [],
): QuickFolderOption[] {
  const home = os.homedir();
  const fallback: Record<'desktop' | 'downloads' | 'documents', string> = {
    desktop: path.join(home, 'Desktop'),
    downloads: path.join(home, 'Downloads'),
    documents: path.join(home, 'Documents'),
  };
  const defs: { id: 'desktop' | 'downloads' | 'documents'; label: string }[] = [
    { id: 'desktop', label: '桌面' },
    { id: 'downloads', label: '下载' },
    { id: 'documents', label: '文档' },
  ];
  const seen = new Set<string>();
  const out: QuickFolderOption[] = [];
  for (const d of defs) {
    let p = '';
    try {
      p = resolvePath ? resolvePath(d.id) : fallback[d.id];
    } catch {
      p = fallback[d.id];
    }
    const abs = path.resolve(p || fallback[d.id]);
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(key)) continue;
    seen.add(key);
    let exists = false;
    try {
      exists = fs.existsSync(abs) && fs.statSync(abs).isDirectory();
    } catch {
      exists = false;
    }
    const alreadyAdded = existingRoots.some((r) => isInside(r.path, abs) || isInside(abs, r.path));
    out.push({ id: d.id, label: d.label, path: abs, exists, alreadyAdded });
  }
  return out;
}

function normalizeSelectedFolders(folders: string[]): string[] {
  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const raw of folders) {
    const t = String(raw ?? '').trim();
    if (!t) continue;
    const abs = path.resolve(t);
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(key)) continue;
    seen.add(key);
    resolved.push(abs);
  }
  // Keep top-most folders first when one selected folder is nested inside another.
  resolved.sort((a, b) => a.length - b.length);
  const kept: string[] = [];
  for (const abs of resolved) {
    if (kept.some((p) => isInside(p, abs))) continue;
    kept.push(abs);
  }
  return kept;
}

/**
 * Non-destructive pre-scan of selected folders with a chosen template.
 * Never moves, renames, writes, or modifies any source file or database table.
 */
export async function previewOnboarding(
  folders: string[],
  templateId: string,
  existingRoots: RootRec[] = [],
): Promise<OnboardingSummary> {
  const tpl = getOnboardingTemplate(templateId);
  const list = normalizeSelectedFolders(folders);
  if (!list.length) throw new Error('请至少选择一个文件夹');

  const folderStats: OnboardingFolderStat[] = [];
  const entries: { path: string; relPath: string; folder: string; size: number }[] = [];
  const seenFiles = new Set<string>();

  for (const abs of list) {
    let exists = false;
    try {
      exists = fs.existsSync(abs) && fs.statSync(abs).isDirectory();
    } catch {
      exists = false;
    }
    const alreadyAdded = existingRoots.some((r) => isInside(r.path, abs) || isInside(abs, r.path));
    const label = path.basename(abs) || abs;
    if (!exists) {
      folderStats.push({ path: abs, label, exists: false, fileCount: 0, totalSize: 0, alreadyAdded });
      continue;
    }
    const walked = await walkRoot(abs);
    let folderBytes = 0;
    let folderCount = 0;
    for (const w of walked) {
      const fkey = process.platform === 'win32' ? w.path.toLowerCase() : w.path;
      if (seenFiles.has(fkey)) continue;
      seenFiles.add(fkey);
      folderCount += 1;
      folderBytes += w.size;
      entries.push({
        path: w.path,
        relPath: path.relative(abs, w.path),
        folder: label,
        size: w.size,
      });
    }
    folderStats.push({ path: abs, label, exists: true, fileCount: folderCount, totalSize: folderBytes, alreadyAdded });
  }

  // Detect duplicates read-only via size bucket -> partialHash.
  const bySize = new Map<number, number[]>();
  entries.forEach((e, i) => {
    let arr = bySize.get(e.size);
    if (!arr) {
      arr = [];
      bySize.set(e.size, arr);
    }
    arr.push(i);
  });

  const dupFlags = new Array<boolean>(entries.length).fill(false);
  let duplicateGroups = 0;
  let duplicateFiles = 0;
  for (const idxs of bySize.values()) {
    if (idxs.length < 2) continue;
    const byHash = new Map<string, number[]>();
    for (const i of idxs) {
      try {
        const h = await partialHash(entries[i].path, entries[i].size);
        let arr = byHash.get(h);
        if (!arr) {
          arr = [];
          byHash.set(h, arr);
        }
        arr.push(i);
      } catch {
        /* unreadable file skipped from duplicate check */
      }
    }
    for (const group of byHash.values()) {
      if (group.length > 1) {
        duplicateGroups += 1;
        duplicateFiles += group.length - 1;
        for (const i of group) dupFlags[i] = true;
      }
    }
  }

  const catCounts = new Map<string, number>();
  for (const c of tpl.categories) catCounts.set(c, 0);
  let uncategorized = 0;
  let unsettled = 0;
  let unsetOwner = 0;
  let totalSize = 0;
  const owners = { company: 0, personal: 0, unset: 0 };
  const samples: OnboardingFileSample[] = [];

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    totalSize += e.size;
    const name = path.basename(e.path);
    const cls = classify(e.relPath, tpl.categoryRules);
    const category = cls.category;
    if (category) {
      catCounts.set(category, (catCounts.get(category) ?? 0) + 1);
    } else {
      uncategorized += 1;
    }
    const own = guessOwner(e.relPath, name, category);
    owners[own.owner] += 1;
    if (own.owner === 'unset') unsetOwner += 1;
    if (!category || own.owner === 'unset') unsettled += 1;

    if (samples.length < 80) {
      samples.push({
        name,
        path: e.path,
        relPath: e.relPath,
        folder: e.folder,
        size: e.size,
        kind: kindOf(name),
        category,
        owner: own.owner,
        ownerReason: own.reason,
        duplicate: dupFlags[i],
      });
    }
  }

  return {
    templateId: tpl.id,
    templateName: tpl.name,
    folders: folderStats,
    totalFiles: entries.length,
    totalSize,
    categories: tpl.categories.map((category) => ({ category, count: catCounts.get(category) ?? 0 })),
    uncategorized,
    duplicateGroups,
    duplicateFiles,
    unsettled,
    unsetOwner,
    owners,
    samples,
  };
}

/**
 * Apply onboarding template and index selected folders in strictly READONLY mode.
 * Never moves, renames, copies, or deletes any source file on disk.
 */
export async function applyOnboarding(
  store: Store,
  folders: string[],
  templateId: string,
  contentMode: ContentMode = 'off',
): Promise<OnboardingResult> {
  const tpl = getOnboardingTemplate(templateId);
  const list = normalizeSelectedFolders(folders);
  if (!list.length) throw new Error('请至少选择一个文件夹');

  const usedCats = store
    .all<{ category: string }>('SELECT DISTINCT category FROM files WHERE category IS NOT NULL')
    .map((r) => String(r.category));

  // Persist template classification rules and mark onboarding completed.
  store.setConfig({
    categories: [...new Set([...tpl.categories, ...usedCats])],
    categoryRules: JSON.parse(JSON.stringify(tpl.categoryRules)),
    onboardingCompleted: true,
    onboardingTemplate: tpl.id,
  });

  const addedRoots: RootRec[] = [];
  const targetRoots: RootRec[] = [];
  const skippedFolders: { path: string; reason: string }[] = [];

  for (const abs of list) {
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
      skippedFolders.push({ path: abs, reason: '文件夹不存在或无法访问' });
      continue;
    }
    const existing = store.listRoots();
    const same = existing.find((r) => path.resolve(r.path) === abs);
    if (same) {
      targetRoots.push(same);
      continue;
    }
    const overlap = existing.find((r) => isInside(r.path, abs) || isInside(abs, r.path));
    if (overlap) {
      skippedFolders.push({ path: abs, reason: `与已关联文件夹「${overlap.label}」重叠` });
      continue;
    }
    const root = store.addRoot(abs, 'readonly', undefined, contentMode);
    addedRoots.push(root);
    targetRoots.push(root);
  }

  if (!targetRoots.length) {
    throw new Error(skippedFolders[0]?.reason || '没有可关联的有效文件夹');
  }

  for (const r of targetRoots) {
    await scanRoot(store, r);
    // Align root.added_at with the end of its initial scan so historical files in a large/multi-root import
    // are not misclassified as "received today" in the worklog.
    store.run('UPDATE roots SET added_at = ? WHERE id = ?', [Date.now(), r.id]);
  }

  // Gather indexed files from the target roots and confirm suggested categories in the index only.
  const targetIds = targetRoots.map((r) => r.id);
  const ph = targetIds.map(() => '?').join(',');
  const needAccept = store
    .all<{ id: number }>(
      `SELECT id FROM files WHERE root_id IN (${ph}) AND category IS NULL AND suggested_category IS NOT NULL`,
      targetIds,
    )
    .map((r) => Number(r.id));
  if (needAccept.length) {
    store.acceptSuggestedCategory(needAccept);
  }

  // Record initial owner guesses in kv without touching files on disk.
  const existingGuessesRaw = store.getKv('onboarding_owner_guesses');
  const guessMap: Record<string, { owner: OwnerGuess; reason: string }> = existingGuessesRaw
    ? (() => {
        try {
          return JSON.parse(existingGuessesRaw) as Record<string, { owner: OwnerGuess; reason: string }>;
        } catch {
          return {};
        }
      })()
    : {};

  const indexedRows = store.all<{
    id: number;
    root_id: number;
    path: string;
    rel_path: string;
    name: string;
    size: number;
    kind: string;
    category: string | null;
    hash_partial: string | null;
  }>(
    `SELECT id, root_id, path, rel_path, name, size, kind, category, hash_partial FROM files WHERE root_id IN (${ph}) ORDER BY id`,
    targetIds,
  );

  const rootById = new Map(store.listRoots().map((r) => [r.id, r]));
  const hashCounts = new Map<string, number>();
  for (const r of indexedRows) {
    if (!r.hash_partial) continue;
    hashCounts.set(r.hash_partial, (hashCounts.get(r.hash_partial) ?? 0) + 1);
  }

  let duplicateGroups = 0;
  let duplicateFiles = 0;
  for (const n of hashCounts.values()) {
    if (n > 1) {
      duplicateGroups += 1;
      duplicateFiles += n - 1;
    }
  }

  const catCounts = new Map<string, number>();
  for (const c of tpl.categories) catCounts.set(c, 0);
  let uncategorized = 0;
  let unsetOwner = 0;
  let unsettled = 0;
  let totalSize = 0;
  const owners = { company: 0, personal: 0, unset: 0 };
  const samples: OnboardingFileSample[] = [];
  const folderBytes = new Map<number, { count: number; size: number }>();

  for (const r of indexedRows) {
    const size = Number(r.size ?? 0);
    totalSize += size;
    const fb = folderBytes.get(Number(r.root_id)) ?? { count: 0, size: 0 };
    fb.count += 1;
    fb.size += size;
    folderBytes.set(Number(r.root_id), fb);

    const category = r.category ? String(r.category) : null;
    if (category) {
      catCounts.set(category, (catCounts.get(category) ?? 0) + 1);
    } else {
      uncategorized += 1;
    }

    const own = guessOwner(String(r.rel_path ?? ''), String(r.name ?? ''), category);
    guessMap[String(r.id)] = own;
    owners[own.owner] += 1;
    if (own.owner === 'unset') unsetOwner += 1;
    if (!category || own.owner === 'unset') unsettled += 1;

    if (samples.length < 80) {
      samples.push({
        name: String(r.name),
        path: String(r.path),
        relPath: String(r.rel_path ?? ''),
        folder: rootById.get(Number(r.root_id))?.label ?? '',
        size,
        kind: String(r.kind ?? 'other'),
        category,
        owner: own.owner,
        ownerReason: own.reason,
        duplicate: !!(r.hash_partial && (hashCounts.get(r.hash_partial) ?? 0) > 1),
      });
    }
  }

  store.setKv('onboarding_owner_guesses', JSON.stringify(guessMap));
  store.save();

  const foldersOut: OnboardingFolderStat[] = targetRoots.map((r) => {
    const fb = folderBytes.get(r.id) ?? { count: 0, size: 0 };
    return {
      path: r.path,
      label: r.label,
      exists: true,
      fileCount: fb.count,
      totalSize: fb.size,
      alreadyAdded: !addedRoots.some((a) => a.id === r.id),
    };
  });

  // Ensure any extra matched categories outside template list also appear cleanly.
  const categoriesOut = [...catCounts.entries()].map(([category, count]) => ({ category, count }));

  return {
    templateId: tpl.id,
    templateName: tpl.name,
    folders: foldersOut,
    totalFiles: indexedRows.length,
    totalSize,
    categories: categoriesOut,
    uncategorized,
    duplicateGroups,
    duplicateFiles,
    unsettled,
    unsetOwner,
    owners,
    samples,
    addedRoots,
    skippedFolders,
    indexedFiles: indexedRows.length,
  };
}
