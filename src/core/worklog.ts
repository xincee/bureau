import fs from 'node:fs';
import path from 'node:path';
import type { SqlValue } from 'sql.js';
import { ymd } from './reminders';
import { localDayStart, type RootRec, type Store } from './store';

export type WorkLogRange = 'today' | 'week' | 'month';
export type WorkLogAction = 'created' | 'modified' | 'received';

export interface WorkLogOptions {
  range?: WorkLogRange;
  project?: string;
  /** Override current timestamp (ms) for deterministic tests. */
  now?: number;
}

export interface WorkLogItem {
  fileId: number;
  name: string;
  path: string;
  relPath: string;
  rootId: number;
  rootLabel: string;
  /** Project name: top-level subdirectory under root, or root.label when directly in root. */
  project: string;
  ext: string;
  kind: string;
  size: number;
  category: string | null;
  suggestedCategory: string | null;
  status: 'inbox' | 'filed';
  action: WorkLogAction;
  /** Activity timestamp (ms). */
  at: number;
  /** YYYY-MM-DD (local calendar date). */
  date: string;
  /** HH:mm (local time). */
  time: string;
  mtime: number;
  addedAt: number;
  note: string;
  tags: string[];
  rootOnline: boolean;
}

export interface WorkLogProjectGroup {
  project: string;
  rootId: number;
  rootLabel: string;
  count: number;
  created: number;
  modified: number;
  received: number;
  latestAt: number;
  items: WorkLogItem[];
}

export interface WorkLogDay {
  date: string;
  label: string;
  count: number;
  projects: WorkLogProjectGroup[];
  items: WorkLogItem[];
}

export interface WorkLogResult {
  range: WorkLogRange;
  fromDate: string;
  toDate: string;
  totalFiles: number;
  counts: { created: number; modified: number; received: number };
  availableProjects: string[];
  project: string | null;
  days: WorkLogDay[];
  projects: WorkLogProjectGroup[];
}

const DAY_MS = 86400000;
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const ACTION_LABEL: Record<WorkLogAction, string> = {
  created: '新建',
  modified: '修改',
  received: '收到',
};

const RECEIVED_REASON_RE = /收进素库|右键|托盘|收到|微信|钉钉|下载/;
const RECEIVED_PATH_RE = /(^|[\\/])(收件箱|inbox|微信|wechat|钉钉|dingtalk|downloads|下载)([\\/]|$)/i;

/** Derive project name from the root folder label and file's relative path (top-level dir or root). */
export function projectOfFile(rootLabel: string, relPath: string, fullPath = ''): string {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = norm.split('/').filter(Boolean);
  if (parts.length > 1 && parts[0] !== '.' && parts[0] !== '..') {
    return parts[0];
  }
  if ((parts[0] === '.' || parts[0] === '..') && fullPath) {
    const parent = path.basename(path.dirname(fullPath));
    if (parent) return parent;
  }
  return rootLabel || '未命名文件夹';
}

/** Compute inclusive local YYYY-MM-DD bounds and [startMs, endMs) for a range. */
export function rangeBounds(range: WorkLogRange, now = Date.now()): { fromDate: string; toDate: string; startMs: number; endMs: number } {
  const d = new Date(now);
  if (range === 'today') {
    const today = ymd(d);
    const startMs = localDayStart(today);
    return { fromDate: today, toDate: today, startMs, endMs: startMs + DAY_MS };
  }
  if (range === 'month') {
    const first = new Date(d.getFullYear(), d.getMonth(), 1);
    const nextFirst = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    const last = new Date(nextFirst.getTime() - DAY_MS);
    return { fromDate: ymd(first), toDate: ymd(last), startMs: first.getTime(), endMs: nextFirst.getTime() };
  }
  // Default 'week': Monday 00:00 through Sunday 23:59:59.999 (local).
  const diffToMon = (d.getDay() + 6) % 7;
  const mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() - diffToMon);
  const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
  return { fromDate: ymd(mon), toDate: ymd(sun), startMs: mon.getTime(), endMs: sun.getTime() + DAY_MS };
}

function fmtHm(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatDayLabel(dateYmd: string, now = Date.now()): string {
  const today = ymd(now);
  const yesterday = ymd(now - DAY_MS);
  const [y, m, dd] = dateYmd.split('-').map(Number);
  const wk = WEEKDAYS[new Date(y, (m || 1) - 1, dd || 1).getDay()];
  if (dateYmd === today) return `${dateYmd}（今天 · ${wk}）`;
  if (dateYmd === yesterday) return `${dateYmd}（昨天 · ${wk}）`;
  return `${dateYmd}（${wk}）`;
}

function readBirthMs(filePath: string, online: boolean): number | null {
  if (!online || !filePath) return null;
  try {
    const st = fs.statSync(filePath);
    return Number.isFinite(st.birthtimeMs) && st.birthtimeMs > 0 ? Math.round(st.birthtimeMs) : null;
  } catch {
    return null;
  }
}

interface RawFile {
  id: number;
  root_id: number;
  path: string;
  rel_path: string;
  name: string;
  ext: string;
  kind: string;
  size: number;
  mtime: number;
  category: string | null;
  suggested_category: string | null;
  status: string;
  inbox_reason: string | null;
  note: string;
  added_at: number;
  root_online: number | null;
}

function classifyActivity(
  f: RawFile,
  root: RootRec | undefined,
  startMs: number,
  endMs: number,
): { action: WorkLogAction; at: number } | null {
  const mtime = Number(f.mtime) || 0;
  const addedAt = Number(f.added_at) || 0;
  const reason = String(f.inbox_reason ?? '');
  const relPath = String(f.rel_path ?? '');
  const rootLabel = root?.label ?? '';
  const inRange = (t: number) => t >= startMs && t < endMs;

  const explicitReceived =
    RECEIVED_REASON_RE.test(reason) ||
    RECEIVED_PATH_RE.test(relPath) ||
    RECEIVED_PATH_RE.test(rootLabel);

  // If the file was modified noticeably after being indexed, it is a modification at mtime.
  if (mtime > addedAt + 1000) {
    return inRange(mtime) ? { action: 'modified', at: mtime } : null;
  }

  // Files explicitly received (e.g. Explorer context menu / tray / chat inbox) use addedAt if mtime is older.
  if (explicitReceived) {
    const at = inRange(addedAt) ? addedAt : mtime;
    if (!inRange(at)) return null;
    return { action: 'received', at };
  }

  // Files added to an already-established folder later with an older mtime count as received at addedAt.
  const rootAdded = root?.addedAt ?? addedAt;
  const addedLater = addedAt - rootAdded > 60_000;
  if (addedLater && inRange(addedAt) && addedAt - mtime > 5 * 60_000) {
    return { action: 'received', at: addedAt };
  }

  // Otherwise evaluate activity by the file's mtime.
  if (!inRange(mtime)) return null;

  // Distinguish created vs modified using filesystem birthtime when trustworthy (birthtime <= mtime).
  const online = f.root_online === null || f.root_online === undefined ? true : !!f.root_online;
  const birth = readBirthMs(String(f.path), online);
  if (birth !== null && birth <= mtime && mtime - birth > 60_000) {
    return { action: 'modified', at: mtime };
  }

  return { action: 'created', at: mtime };
}

function groupByProject(items: WorkLogItem[]): WorkLogProjectGroup[] {
  const byProj = new Map<string, WorkLogProjectGroup>();
  for (const item of items) {
    let g = byProj.get(item.project);
    if (!g) {
      g = {
        project: item.project,
        rootId: item.rootId,
        rootLabel: item.rootLabel,
        count: 0,
        created: 0,
        modified: 0,
        received: 0,
        latestAt: 0,
        items: [],
      };
      byProj.set(item.project, g);
    }
    g.items.push(item);
    g.count += 1;
    g[item.action] += 1;
    if (item.at > g.latestAt) g.latestAt = item.at;
  }
  const list = [...byProj.values()];
  for (const g of list) {
    g.items.sort((a, b) => b.at - a.at || b.fileId - a.fileId);
  }
  return list.sort((a, b) => b.latestAt - a.latestAt || b.count - a.count || a.project.localeCompare(b.project, 'zh'));
}

/** Build worklog timeline aggregated by day and by project. */
export function buildWorkLog(store: Store, opts: WorkLogOptions = {}): WorkLogResult {
  const range: WorkLogRange = opts.range ?? 'week';
  const now = opts.now ?? Date.now();
  const { fromDate, toDate, startMs, endMs } = rangeBounds(range, now);
  const projectFilter = opts.project?.trim() || null;

  const roots = new Map(store.listRoots().map((r) => [r.id, r]));
  const rawFiles = store.all<RawFile>(
    `SELECT f.id, f.root_id, f.path, f.rel_path, f.name, f.ext, f.kind, f.size, f.mtime,
            f.category, f.suggested_category, f.status, f.inbox_reason, f.note, f.added_at, r.online AS root_online
     FROM files f LEFT JOIN roots r ON r.id = f.root_id`,
  );

  // Load tags once for all files.
  const tagMap = new Map<number, string[]>();
  for (const tr of store.all<{ file_id: SqlValue; name: SqlValue }>(
    'SELECT ft.file_id, t.name FROM file_tags ft JOIN tags t ON t.id = ft.tag_id ORDER BY t.name',
  )) {
    const fid = Number(tr.file_id);
    let arr = tagMap.get(fid);
    if (!arr) {
      arr = [];
      tagMap.set(fid, arr);
    }
    arr.push(String(tr.name));
  }

  const allItems: WorkLogItem[] = [];
  for (const f of rawFiles) {
    const root = roots.get(Number(f.root_id));
    const act = classifyActivity(f, root, startMs, endMs);
    if (!act) continue;
    const rootLabel = root?.label ?? '未命名文件夹';
    const proj = projectOfFile(rootLabel, String(f.rel_path ?? ''), String(f.path ?? ''));
    const fid = Number(f.id);
    allItems.push({
      fileId: fid,
      name: String(f.name ?? ''),
      path: String(f.path ?? ''),
      relPath: String(f.rel_path ?? ''),
      rootId: Number(f.root_id),
      rootLabel,
      project: proj,
      ext: String(f.ext ?? ''),
      kind: String(f.kind ?? 'other'),
      size: Number(f.size ?? 0),
      category: (f.category as string) ?? null,
      suggestedCategory: (f.suggested_category as string) ?? null,
      status: f.status === 'filed' ? 'filed' : 'inbox',
      action: act.action,
      at: act.at,
      date: ymd(act.at),
      time: fmtHm(act.at),
      mtime: Number(f.mtime ?? 0),
      addedAt: Number(f.added_at ?? 0),
      note: String(f.note ?? ''),
      tags: tagMap.get(fid) ?? [],
      rootOnline: f.root_online === null || f.root_online === undefined ? true : !!f.root_online,
    });
  }

  const availableProjects = [...new Set(allItems.map((i) => i.project))].sort((a, b) => a.localeCompare(b, 'zh'));
  const items = projectFilter ? allItems.filter((i) => i.project === projectFilter) : allItems;
  items.sort((a, b) => b.at - a.at || b.fileId - a.fileId);

  const counts = { created: 0, modified: 0, received: 0 };
  const byDay = new Map<string, WorkLogItem[]>();
  for (const item of items) {
    counts[item.action] += 1;
    let arr = byDay.get(item.date);
    if (!arr) {
      arr = [];
      byDay.set(item.date, arr);
    }
    arr.push(item);
  }

  const days: WorkLogDay[] = [...byDay.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, dayItems]) => ({
      date,
      label: formatDayLabel(date, now),
      count: dayItems.length,
      projects: groupByProject(dayItems),
      items: dayItems,
    }));

  const projects = groupByProject(items);

  return {
    range,
    fromDate,
    toDate,
    totalFiles: items.length,
    counts,
    availableProjects,
    project: projectFilter,
    days,
    projects,
  };
}

/** Generate a readable Markdown report suitable for weekly status updates (「本周做了什么」). */
export function buildWeeklyReportMarkdown(result: WorkLogResult, opts: { title?: string } = {}): string {
  const defaultTitle =
    result.range === 'today'
      ? `今日做了什么（${result.fromDate}）`
      : result.range === 'month'
        ? `本月做了什么（${result.fromDate} ~ ${result.toDate}）`
        : `本周做了什么（${result.fromDate} ~ ${result.toDate}）`;
  const title = opts.title?.trim() || defaultTitle;

  const lines: string[] = [`# ${title}`, ''];
  const scopeDesc = result.project ? ` · 项目：${result.project}` : '';
  lines.push(
    `> 统计范围：${result.fromDate} 至 ${result.toDate}${scopeDesc} · 共涉及 ${result.projects.length} 个项目、${result.totalFiles} 个文件（新建 ${result.counts.created} · 修改 ${result.counts.modified} · 收到 ${result.counts.received}）`,
  );
  lines.push('');

  if (result.totalFiles === 0) {
    lines.push('该时间段内暂未记录到新建、修改或收到的文件。');
    lines.push('');
    return lines.join('\n');
  }

  lines.push('## 按项目汇总', '');
  for (const proj of result.projects) {
    lines.push(`### ${proj.project}（${proj.count} 个文件：新建 ${proj.created} / 修改 ${proj.modified} / 收到 ${proj.received}）`);
    for (const item of proj.items) {
      const cat = item.category || item.suggestedCategory || '未分类';
      const note = item.note ? ` —— ${item.note}` : '';
      lines.push(`- [${item.date} ${item.time}] ${ACTION_LABEL[item.action]} · **${item.name}**（${cat}）${note}`);
    }
    lines.push('');
  }

  lines.push('## 按日时间线', '');
  for (const day of result.days) {
    lines.push(`### ${day.label}（${day.count} 项）`);
    for (const item of day.items) {
      const cat = item.category || item.suggestedCategory || '未分类';
      lines.push(`- [${item.project}] ${ACTION_LABEL[item.action]}：${item.name}（${item.time} · ${cat}）`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
