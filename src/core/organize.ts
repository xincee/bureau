import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  dateTokens, fitPath, MAX_PATH, pad2, renderFolderTemplate, renderTemplate, resolveCollision,
  sanitizeSegment, SEQ_PLACEHOLDER, templateHasToken,
} from './naming';
import { isInside, officeLockNames, projectMarker } from './protect';
import { isExcludedDir } from './kinds';
import { cleanBaseName } from './versions';

export interface NamingRule {
  /** Folder template relative to the managed root, e.g. "01原始视频/{年月}/{工序?}". */
  folder: string;
  /** File-name template without extension. */
  name: string;
}

export const HISTORY_DIR = '_历史版本';

export const DEFAULT_NAMING_RULES: Record<string, NamingRule> = {
  原始视频: { folder: '01原始视频/{年月}/{工序?}/{客户?}', name: '{日期}_{工序?}_{客户?}_{订单号?}_{内容?}_{序号}' },
  社媒成品: { folder: '02社媒成品/{平台}/{年月}', name: '{平台}_{日期}_{内容|原名}' },
  品牌素材: { folder: '03品牌素材/{内容?}', name: '{内容|原名}' },
  合同单据: { folder: '04合同单据/{对方|客户?}', name: '{内容|原名}_{对方|客户?}_{日期}_{版本?}_{状态?}' },
  工作文件: { folder: '05工作文件/{年}/{订单号|客户?}', name: '{订单号?}_{内容|原名}_{日期}' },
};

export interface PlanFile {
  id: number;
  path: string;
  name: string;
  size: number;
  mtime: number;
  category: string | null;
  /** First name the file was indexed under (camera name etc.). */
  originalName: string;
  /** Custom field values by field name (display form). */
  fields: Record<string, string>;
  /** v0.2: rule-supplied templates that replace the category rule for this file. */
  rule?: Partial<NamingRule> & { keepFolder?: boolean };
}

export interface PlanVersionGroup {
  id: number;
  /** Clean group name ("报价方案"); used for {原名} and history file names. */
  name?: string;
  currentFileId: number;
  members: { fileId: number; versionNo: number }[];
}

export interface FsSnapshot {
  /** Every file path under the root, including files that are not indexed. */
  files: string[];
  /** Every directory under the root (including the root). */
  dirs: string[];
  /** Folders that contain an editing project, with the marker file name. */
  protectedDirs: { dir: string; marker: string }[];
  /** Paths of files with an Office/LibreOffice lock file next to them. */
  officeLocked: string[];
}

export interface PlanInput {
  root: { id: number; path: string; mode: 'managed' | 'readonly' };
  files: PlanFile[];
  versionGroups: PlanVersionGroup[];
  rules: Record<string, NamingRule>;
  requiredFields: Record<string, string[]>;
  snapshot: FsSnapshot;
  caseInsensitive?: boolean;
  maxPath?: number;
  pathImpl?: typeof path;
  /** v0.2: only plan these files (and their version-group members); others are left alone. */
  onlyIds?: Set<number>;
}

export interface PlanMove {
  fileId: number;
  from: string;
  to: string;
  size: number;
  mtime: number;
  role: 'file' | 'current' | 'history';
  version?: number;
}

export interface PlanSkip {
  fileId: number;
  path: string;
  reason: string;
}

export interface Plan {
  id: string;
  rootId: number;
  rootPath: string;
  createdAt: number;
  dirsToCreate: string[];
  moves: PlanMove[];
  skipped: PlanSkip[];
  unchanged: number;
  /** v0.2: ids of files that already match the rules (nothing to do). */
  unchangedIds?: number[];
}

interface Pending {
  file: PlanFile;
  dir: string; // absolute
  stem: string; // may contain SEQ placeholder
  ext: string;
  role: 'file' | 'current';
  version?: number;
  history?: { file: PlanFile; versionNo: number }[];
  groupName?: string;
}

export function newBatchId(now = new Date()): string {
  const d = dateTokens(now.getTime());
  const t = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return `${d.日期}-${t}-${Math.random().toString(36).slice(2, 6)}`;
}

export function planOrganize(input: PlanInput): Plan {
  const P = input.pathImpl ?? path;
  const ci = input.caseInsensitive ?? process.platform === 'win32';
  const maxPath = input.maxPath ?? MAX_PATH;
  const key = (p: string) => (ci ? P.normalize(p).toLowerCase() : P.normalize(p));
  const rootPath = P.resolve(input.root.path);
  const plan: Plan = {
    id: newBatchId(), rootId: input.root.id, rootPath, createdAt: Date.now(), dirsToCreate: [], moves: [], skipped: [], unchanged: 0, unchangedIds: [],
  };
  if (input.root.mode !== 'managed') {
    for (const f of input.files) plan.skipped.push({ fileId: f.id, path: f.path, reason: '只读文件夹，不做任何改动' });
    return plan;
  }
  const skip = (f: PlanFile, reason: string) => plan.skipped.push({ fileId: f.id, path: f.path, reason });

  const protectedDirs = input.snapshot.protectedDirs.map((d) => ({ key: key(d.dir), marker: d.marker }));
  const protectedReason = (p: string): string | null => {
    const k = key(p);
    for (const d of protectedDirs) {
      if (k === d.key || k.startsWith(d.key + P.sep)) return `剪辑工程文件夹受保护（含 ${d.marker}），不改名不移动`;
    }
    return null;
  };
  const officeLocked = new Set(input.snapshot.officeLocked.map(key));
  const fileById = new Map(input.files.map((f) => [f.id, f]));

  // Version groups that have members in this root.
  const groupOf = new Map<number, PlanVersionGroup>();
  for (const g of input.versionGroups) for (const m of g.members) groupOf.set(m.fileId, g);

  const pending: Pending[] = [];
  const handledHistory = new Set<number>();

  const tokensFor = (f: PlanFile, category: string, version: string, groupName?: string): Record<string, string> => {
    const vals: Record<string, string> = {
      ...dateTokens(f.mtime),
      类别: category,
      原名: groupName || f.originalName.replace(/\.[^.]+$/, ''),
      扩展名: P.extname(f.name).slice(1).toLowerCase(),
      版本: version,
    };
    for (const [k, v] of Object.entries(f.fields)) if (v) vals[k] = v;
    return vals;
  };

  const preCheck = (f: PlanFile): string | null => {
    if (!isInside(rootPath, f.path, P)) return '不在托管文件夹内';
    const pr = protectedReason(P.dirname(f.path));
    if (pr) return pr;
    if (projectMarker(f.name)) return '剪辑工程文件，不改名不移动';
    if (officeLocked.has(key(f.path))) return '文件正在被编辑（检测到 Office 锁文件），下次再整理';
    return null;
  };

  const wanted = (f: PlanFile) => {
    if (!input.onlyIds) return true;
    if (input.onlyIds.has(f.id)) return true;
    const g = groupOf.get(f.id);
    return !!g && g.members.some((m) => input.onlyIds!.has(m.fileId));
  };
  for (const f of input.files) {
    if (!wanted(f)) continue;
    const g = groupOf.get(f.id);
    if (g && g.currentFileId !== f.id) {
      // Non-current versions are handled together with their current version.
      if (!fileById.has(g.currentFileId)) skip(f, '版本组的当前版不在这个托管文件夹里');
      continue;
    }
    const pre = preCheck(f);
    if (pre) {
      skip(f, pre);
      if (g) for (const m of g.members) if (m.fileId !== f.id && fileById.has(m.fileId)) { skip(fileById.get(m.fileId)!, '所在版本组的当前版被跳过'); handledHistory.add(m.fileId); }
      continue;
    }
    if (!f.category) {
      skip(f, '类别未确认：请在收件箱确认类别后再整理');
      continue;
    }
    const base = input.rules[f.category];
    if (!base && !(f.rule?.name && (f.rule.folder !== undefined || f.rule.keepFolder))) {
      skip(f, `「${f.category}」没有设置命名规则`);
      continue;
    }
    const rule: NamingRule = { folder: f.rule?.folder ?? base?.folder ?? '', name: f.rule?.name ?? base?.name ?? '{原名}' };
    const keepFolder = !!f.rule?.keepFolder;
    const required = (input.requiredFields[f.category] ?? []).filter((n) => !f.fields[n]);
    if (required.length) {
      skip(f, `必填字段未填：${required.join('、')}`);
      continue;
    }
    const isGroup = !!g && g.members.length > 1;
    const myVersion = isGroup ? g!.members.find((m) => m.fileId === f.id)!.versionNo : 0;
    const groupName = isGroup ? sanitizeSegment(g!.name || cleanBaseName(f.originalName)) || undefined : undefined;
    const vals = tokensFor(f, f.category, isGroup ? `v${myVersion}` : '', groupName);
    const folder = keepFolder ? { ok: true, text: '', missing: [] as string[] } : renderFolderTemplate(rule.folder, vals);
    const name = renderTemplate(rule.name, vals);
    const missing = [...new Set([...folder.missing, ...name.missing])];
    if (missing.length || !name.ok) {
      skip(f, `缺少字段：${missing.join('、') || '文件名为空'}（补填后再整理）`);
      continue;
    }
    let stem = name.text;
    if (isGroup && !templateHasToken(rule.name, '版本')) stem = `${stem}_v${myVersion}`;
    const ext = P.extname(f.name).toLowerCase();
    const dir = keepFolder ? P.dirname(f.path) : folder.text ? P.join(rootPath, ...folder.text.split('/')) : rootPath;
    const p: Pending = { file: f, dir, stem, ext, role: isGroup ? 'current' : 'file', version: isGroup ? myVersion : undefined, groupName };
    if (isGroup) {
      p.history = [];
      for (const m of g!.members) {
        if (m.fileId === f.id) continue;
        const hf = fileById.get(m.fileId);
        if (!hf) continue;
        const hpre = preCheck(hf);
        handledHistory.add(hf.id);
        if (hpre) {
          skip(hf, hpre);
          continue;
        }
        p.history.push({ file: hf, versionNo: m.versionNo });
      }
    }
    pending.push(p);
  }

  // Sequence numbers: files sharing the same target folder and name pattern get 01, 02, …
  const seqGroups = new Map<string, Pending[]>();
  for (const p of pending) {
    if (!p.stem.includes(SEQ_PLACEHOLDER)) continue;
    const k = key(P.join(p.dir, p.stem + p.ext));
    if (!seqGroups.has(k)) seqGroups.set(k, []);
    seqGroups.get(k)!.push(p);
  }
  for (const list of seqGroups.values()) {
    list.sort((a, b) => a.file.mtime - b.file.mtime || a.file.originalName.localeCompare(b.file.originalName) || a.file.id - b.file.id);
    list.forEach((p, i) => (p.stem = p.stem.split(SEQ_PLACEHOLDER).join(pad2(i + 1))));
  }

  // Collision handling against everything on disk plus every target already assigned.
  const occupied = new Map<string, number>(); // key -> count of on-disk files at that path
  for (const fp of input.snapshot.files) occupied.set(key(fp), 1);
  const assigned = new Set<string>();
  const dirSet = new Set(input.snapshot.dirs.map(key));
  const newDirs = new Set<string>();

  const place = (f: PlanFile, dir: string, stem: string, ext: string, role: PlanMove['role'], version?: number): boolean => {
    const fitted = fitPath(dir, stem, ext, maxPath);
    if (!fitted) {
      skip(f, '目标路径太长（超过 Windows 路径长度限制），请缩短文件夹模板');
      return false;
    }
    const own = key(f.path);
    const taken = (cand: string) => {
      const k = key(cand);
      if (k === own) return false;
      return occupied.has(k) || assigned.has(k);
    };
    let to = resolveCollision(dir, fitted, ext, taken, P.join);
    if (to.length > maxPath) {
      skip(f, '目标路径太长（超过 Windows 路径长度限制）');
      return false;
    }
    if (!isInside(rootPath, to, P)) {
      skip(f, '目标位置不在托管文件夹内');
      return false;
    }
    assigned.add(key(to));
    if (to === f.path) {
      plan.unchanged++;
      plan.unchangedIds!.push(f.id);
      return true;
    }
    // Directories to create.
    let d = P.dirname(to);
    while (isInside(rootPath, d, P) && !dirSet.has(key(d)) && key(d) !== key(rootPath)) {
      newDirs.add(d);
      d = P.dirname(d);
    }
    plan.moves.push({ fileId: f.id, from: f.path, to, size: f.size, mtime: f.mtime, role, version });
    return true;
  };

  for (const p of pending) {
    if (!place(p.file, p.dir, p.stem, p.ext, p.role, p.version)) {
      for (const h of p.history ?? []) skip(h.file, '所在版本组的当前版被跳过');
      continue;
    }
    if (p.history?.length) {
      // History copies: "<组名>_v<n>_<日期>" in the _历史版本 folder next to the current version.
      const base = p.groupName || '文件';
      const hdir = P.join(p.dir, HISTORY_DIR);
      for (const h of [...p.history].sort((a, b) => a.versionNo - b.versionNo)) {
        const hstem = `${base}_v${h.versionNo}_${dateTokens(h.file.mtime).日期}`;
        place(h.file, hdir, hstem, P.extname(h.file.name).toLowerCase(), 'history', h.versionNo);
      }
    }
  }
  // Files in this root that belong to a group whose current version lives elsewhere were skipped above.
  plan.dirsToCreate = [...newDirs].sort((a, b) => a.length - b.length || a.localeCompare(b));
  return plan;
}

// ---------------------------------------------------------------------------------------------
// File-system snapshot for planning

export async function snapshotRoot(rootPath: string): Promise<FsSnapshot> {
  const snap: FsSnapshot = { files: [], dirs: [], protectedDirs: [], officeLocked: [] };
  const walk = async (dir: string) => {
    snap.dirs.push(dir);
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const names = new Set(entries.map((e) => e.name));
    let marker: string | null = null;
    for (const e of entries) {
      if (e.isFile()) {
        const fp = path.join(dir, e.name);
        snap.files.push(fp);
        if (!marker && projectMarker(e.name)) marker = e.name;
        if (officeLockNames(e.name).some((n) => names.has(n))) snap.officeLocked.push(fp);
      }
    }
    if (marker) snap.protectedDirs.push({ dir, marker });
    for (const e of entries) {
      if (e.isDirectory() && !isExcludedDir(e.name)) await walk(path.join(dir, e.name));
    }
  };
  await walk(path.resolve(rootPath));
  return snap;
}

// ---------------------------------------------------------------------------------------------
// Execute and undo

export interface OpEntry {
  fileId: number;
  from: string;
  to: string;
  size: number;
  at: number;
}

export interface OpLog {
  batchId: string;
  rootId: number;
  rootPath: string;
  createdAt: number;
  finishedAt?: number;
  status: 'running' | 'done' | 'undone' | 'undo-partial';
  createdDirs: string[];
  entries: OpEntry[];
  skipped: PlanSkip[];
  undo?: { at: number; restored: number; skipped: { path: string; reason: string }[]; removedDirs: number };
}

export type LockProbe = (p: string) => Promise<string | null>;

/**
 * Default lock probe: Office lock file next to it, or the file cannot be opened for writing
 * (on Windows a file opened by Excel/Premiere without sharing fails here).
 */
export const defaultLockProbe: LockProbe = async (p) => {
  const dir = path.dirname(p);
  const name = path.basename(p);
  for (const n of officeLockNames(name)) {
    if (fs.existsSync(path.join(dir, n))) return '文件正在被编辑（检测到锁文件）';
  }
  let fh: fsp.FileHandle | undefined;
  try {
    fh = await fsp.open(p, 'r+');
  } catch (e: any) {
    if (e?.code === 'EBUSY' || e?.code === 'EPERM' || e?.code === 'EACCES') return '文件正在被其他程序使用或为只读';
    if (e?.code === 'ENOENT') return '文件已不存在';
    return `无法访问文件（${e?.code ?? e}）`;
  } finally {
    await fh?.close().catch(() => undefined);
  }
  return null;
};

export interface ExecOptions {
  isLocked?: LockProbe;
  /** Pause after each move (cloud-sync folders). */
  delayMs?: number;
  batchSize?: number;
  batchPauseMs?: number;
  onProgress?: (done: number, total: number) => void;
  /** Called with the log after every change so a crash never loses it. */
  persist?: (log: OpLog) => void | Promise<void>;
  rename?: (from: string, to: string) => Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function exists(p: string): Promise<boolean> {
  try {
    await fsp.lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function mkdirTracked(dir: string, root: string, created: string[]): Promise<void> {
  const chain: string[] = [];
  let d = dir;
  while (isInside(root, d) && path.resolve(d) !== path.resolve(root) && !(await exists(d))) {
    chain.unshift(d);
    d = path.dirname(d);
  }
  for (const c of chain) {
    await fsp.mkdir(c);
    created.push(c);
  }
}

/** Execute a plan. Never deletes, never overwrites, never touches anything outside the root. */
export async function executePlan(plan: Plan, opts: ExecOptions = {}): Promise<OpLog> {
  const probe = opts.isLocked ?? defaultLockProbe;
  const rename = opts.rename ?? ((a, b) => fsp.rename(a, b));
  const root = plan.rootPath;
  const log: OpLog = {
    batchId: plan.id, rootId: plan.rootId, rootPath: root, createdAt: Date.now(), status: 'running',
    createdDirs: [], entries: [], skipped: [...plan.skipped],
  };
  await opts.persist?.(log);
  const total = plan.moves.length;
  let n = 0;
  for (const mv of plan.moves) {
    n++;
    const skip = async (reason: string) => {
      log.skipped.push({ fileId: mv.fileId, path: mv.from, reason });
    };
    if (!isInside(root, mv.from) || !isInside(root, mv.to)) {
      await skip('不在托管文件夹内，已拒绝');
      continue;
    }
    let st: fs.Stats;
    try {
      st = await fsp.stat(mv.from);
    } catch {
      await skip('文件已不存在（预览后被移动或删除）');
      continue;
    }
    if (st.size !== mv.size) {
      await skip('文件在预览后被修改过，请重新预览');
      continue;
    }
    if (await exists(mv.to)) {
      // Only a case-only rename on a case-insensitive disk may target an "existing" path.
      if (!(await sameInode(mv.from, mv.to))) {
        await skip('目标位置已有同名文件，未覆盖');
        continue;
      }
    }
    const locked = await probe(mv.from);
    if (locked) {
      await skip(locked);
      continue;
    }
    try {
      await mkdirTracked(path.dirname(mv.to), root, log.createdDirs);
      await rename(mv.from, mv.to);
    } catch (e: any) {
      const code = e?.code;
      await skip(
        code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
          ? '文件正在被其他程序使用，已跳过'
          : code === 'EXDEV'
            ? '不能跨磁盘移动，已跳过'
            : `移动失败（${code ?? e?.message ?? e}）`,
      );
      continue;
    }
    log.entries.push({ fileId: mv.fileId, from: mv.from, to: mv.to, size: mv.size, at: Date.now() });
    opts.onProgress?.(n, total);
    if (log.entries.length % 20 === 0) await opts.persist?.(log);
    if (opts.delayMs) await sleep(opts.delayMs);
    if (opts.batchSize && opts.batchPauseMs && log.entries.length % opts.batchSize === 0) await sleep(opts.batchPauseMs);
  }
  log.status = 'done';
  log.finishedAt = Date.now();
  await opts.persist?.(log);
  return log;
}

/** Undo a whole batch: move every file back and remove the (empty) folders the batch created. */
export async function undoLog(log: OpLog, opts: Pick<ExecOptions, 'persist' | 'delayMs' | 'rename' | 'onProgress'> = {}): Promise<OpLog> {
  const rename = opts.rename ?? ((a, b) => fsp.rename(a, b));
  const skipped: { path: string; reason: string }[] = [];
  let restored = 0;
  const entries = [...log.entries].reverse();
  let n = 0;
  const recreated: string[] = [];
  for (const e of entries) {
    n++;
    if (!isInside(log.rootPath, e.from) || !isInside(log.rootPath, e.to)) {
      skipped.push({ path: e.to, reason: '不在托管文件夹内，已拒绝' });
      continue;
    }
    let st: fs.Stats;
    try {
      st = await fsp.stat(e.to);
    } catch {
      skipped.push({ path: e.to, reason: '整理后的文件已不在原处，无法撤销这一项' });
      continue;
    }
    if (st.size !== e.size) {
      skipped.push({ path: e.to, reason: '文件在整理后被修改过（大小变化），为安全起见未撤销' });
      continue;
    }
    if ((await exists(e.from)) && !(await sameInode(e.from, e.to))) {
      skipped.push({ path: e.to, reason: '原位置已经有同名文件，未覆盖' });
      continue;
    }
    try {
      await mkdirTracked(path.dirname(e.from), log.rootPath, recreated);
      await rename(e.to, e.from);
      restored++;
    } catch (err: any) {
      skipped.push({ path: e.to, reason: `移回失败（${err?.code ?? err}）` });
      continue;
    }
    opts.onProgress?.(n, entries.length);
    if (opts.delayMs) await sleep(opts.delayMs);
  }
  // Remove folders the batch created, deepest first, only when empty (never removes files).
  let removedDirs = 0;
  for (const d of [...log.createdDirs].sort((a, b) => b.length - a.length)) {
    try {
      const left = await fsp.readdir(d);
      if (left.length === 0) {
        await fsp.rmdir(d);
        removedDirs++;
      }
    } catch {
      /* already gone or not empty */
    }
  }
  log.undo = { at: Date.now(), restored, skipped, removedDirs };
  log.status = skipped.length ? 'undo-partial' : 'undone';
  await opts.persist?.(log);
  return log;
}

/** Convenience used by tests and the app: snapshot + plan in one call. */
export async function previewOrganize(input: Omit<PlanInput, 'snapshot'>): Promise<Plan> {
  const snapshot = await snapshotRoot(input.root.path);
  return planOrganize({ ...input, snapshot });
}

async function sameInode(a: string, b: string): Promise<boolean> {
  try {
    const [x, y] = await Promise.all([fsp.stat(a), fsp.stat(b)]);
    return x.ino === y.ino && x.dev === y.dev && x.ino !== 0;
  } catch {
    return false;
  }
}
