import fs from 'node:fs';
import path from 'node:path';
import { listBackups } from './backup';
import { isAttention, listReminders, ymd } from './reminders';
import { localDayStart, type Store } from './store';

export interface DailyDriveStat {
  drive: string;
  free: number;
  total: number;
  low: boolean;
}

export interface DailyReminderBrief {
  title: string;
  daysLeft: number;
  dueDate: string;
  status: 'overdue' | 'due' | 'active' | 'upcoming' | 'snoozed' | 'done';
}

export interface DailySummary {
  date: string;
  sentence: string;
  todayNewFiles: number;
  inboxCount: number;
  totalFiles: number;
  overdueReminders: number;
  dueSoonReminders: number;
  attentionReminders: number;
  nearestReminder: DailyReminderBrief | null;
  drives: DailyDriveStat[];
  primaryDrive: DailyDriveStat | null;
  lastBackupAt: number | null;
  backupStaleDays: number | null;
  backupHint: string;
  backupNeedsAction: boolean;
  needsAttention: boolean;
  targetAction: 'inbox' | 'reminders' | 'backup' | 'worklog' | 'all';
}

export interface StatFsLike {
  bavail: number;
  bsize: number;
  blocks: number;
}

export interface DailyOptions {
  now?: number;
  backupsDir?: string;
  userDataDir?: string;
  probePaths?: string[];
  platform?: NodeJS.Platform;
  statfs?: (targetPath: string) => StatFsLike;
}

const DAY_MS = 86_400_000;
const LOW_FREE_BYTES = 20 * 1024 ** 3;
const LOW_FREE_RATIO = 0.1;

/** Human-readable size for daily one-liner and dashboard chips. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function driveKeyFor(targetPath: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    if (/^[a-z]:/i.test(targetPath)) return targetPath.slice(0, 2).toUpperCase() + '\\';
    const parts = path.resolve(targetPath).split('\\').filter(Boolean);
    return parts.length >= 2 ? `\\\\${parts[0]}\\${parts[1]}` : targetPath;
  }
  return path.parse(path.resolve(targetPath)).root || '/';
}

function probeDrives(store: Store, opts: DailyOptions): DailyDriveStat[] {
  const platform = opts.platform ?? process.platform;
  const readStatfs = opts.statfs ?? ((p: string) => fs.statfsSync(p));
  const candidates: string[] = [];
  for (const r of store.listRoots()) candidates.push(r.path);
  if (opts.probePaths) candidates.push(...opts.probePaths);
  if (platform === 'win32') candidates.push('C:\\');
  if (opts.userDataDir) candidates.push(opts.userDataDir);
  if (!candidates.length) candidates.push(process.cwd());

  const seen = new Set<string>();
  const out: DailyDriveStat[] = [];
  for (const p of candidates) {
    if (!p) continue;
    const drive = driveKeyFor(p, platform);
    if (seen.has(drive)) continue;
    try {
      const st = readStatfs(p);
      const bsize = Number(st.bsize) || 0;
      const free = Math.max(0, Number(st.bavail) * bsize);
      const total = Math.max(0, Number(st.blocks) * bsize);
      if (total <= 0) continue;
      seen.add(drive);
      out.push({
        drive,
        free,
        total,
        low: free < LOW_FREE_BYTES || free / total < LOW_FREE_RATIO,
      });
    } catch {
      /* offline or inaccessible path */
    }
  }
  return out;
}

/** Generate the 「每日一句话」 and structured daily summary without mutating store or disk. */
export function buildDailySummary(store: Store, opts: DailyOptions = {}): DailySummary {
  const now = opts.now ?? Date.now();
  const date = ymd(now);
  const dayStart = localDayStart(date);
  const dayEnd = dayStart + DAY_MS;

  const todayNewFiles = Number(
    store.get<{ n: number }>('SELECT COUNT(*) AS n FROM files WHERE added_at >= ? AND added_at < ?', [dayStart, dayEnd])?.n ?? 0,
  );
  const inboxCount = Number(
    store.get<{ n: number }>("SELECT COUNT(*) AS n FROM files WHERE status = 'inbox'")?.n ?? 0,
  );
  const totalFiles = Number(
    store.get<{ n: number }>('SELECT COUNT(*) AS n FROM files')?.n ?? 0,
  );

  const allReminders = listReminders(store, date);
  const activeReminders = allReminders.filter((r) => r.status !== 'done' && r.status !== 'snoozed');
  const overdueReminders = activeReminders.filter((r) => r.status === 'overdue').length;
  const dueSoonList = activeReminders.filter((r) => r.status !== 'overdue' && (isAttention(r) || r.daysLeft <= 30));
  const dueSoonReminders = dueSoonList.length;
  const attentionReminders = allReminders.filter(isAttention).length;
  const topReminder = activeReminders.find((r) => r.status === 'overdue' || isAttention(r) || r.daysLeft <= 30) ?? null;
  const nearestReminder: DailyReminderBrief | null = topReminder
    ? { title: topReminder.title, daysLeft: topReminder.daysLeft, dueDate: topReminder.dueDate, status: topReminder.status }
    : null;

  const drives = probeDrives(store, opts);
  const primaryDrive =
    drives.find((d) => d.low) ??
    drives.find((d) => d.drive.toUpperCase().startsWith('C:')) ??
    drives[0] ??
    null;

  const backups = opts.backupsDir ? listBackups(opts.backupsDir) : [];
  const lastBackupAt = Math.max(backups[0]?.at ?? 0, store.getConfig().lastAutoBackupAt ?? 0) || null;
  let backupStaleDays: number | null = null;
  let backupHint: string;
  let backupNeedsAction = false;
  if (!lastBackupAt) {
    if (totalFiles > 0) {
      backupHint = '尚未备份索引，建议立即备份';
      backupNeedsAction = true;
    } else {
      backupHint = '暂无索引备份（关联文件夹后会自动保护）';
    }
  } else {
    const days = Math.floor(Math.max(0, now - lastBackupAt) / DAY_MS);
    backupStaleDays = days;
    if (days === 0) {
      backupHint = '今天已备份';
    } else if (days <= 2) {
      backupHint = `${days} 天前已备份`;
    } else {
      backupHint = `已 ${days} 天未备份，建议立即备份`;
      backupNeedsAction = true;
    }
  }

  const parts: string[] = [];
  if (todayNewFiles > 0) {
    parts.push(`今日新进 ${todayNewFiles} 个文件${inboxCount > 0 ? `（收件箱共 ${inboxCount} 个待理）` : ''}`);
  } else if (inboxCount > 0) {
    parts.push(`今日暂无新文件，收件箱有 ${inboxCount} 个待理`);
  } else {
    parts.push('今日暂无新文件');
  }

  if (nearestReminder) {
    const totalDue = overdueReminders + dueSoonReminders;
    if (nearestReminder.daysLeft < 0) {
      parts.push(`有 ${overdueReminders} 项已过期（${nearestReminder.title}）`);
    } else if (nearestReminder.daysLeft === 0) {
      parts.push(`「${nearestReminder.title}」今天到期${totalDue > 1 ? `（共 ${totalDue} 项到期提醒）` : ''}`);
    } else {
      parts.push(`有 ${totalDue} 项即将到期（${nearestReminder.title} 还有 ${nearestReminder.daysLeft} 天）`);
    }
  } else {
    parts.push('近期无到期提醒');
  }

  if (primaryDrive) {
    const label = primaryDrive.drive.endsWith('\\') ? `${primaryDrive.drive.slice(0, 2)} 盘` : primaryDrive.drive;
    parts.push(`${label}剩余 ${formatBytes(primaryDrive.free)}${primaryDrive.low ? '（空间偏紧）' : ''}`);
  }

  parts.push(backupHint);

  let targetAction: DailySummary['targetAction'] = 'all';
  if (overdueReminders > 0 || dueSoonReminders > 0) targetAction = 'reminders';
  else if (inboxCount > 0) targetAction = 'inbox';
  else if (backupNeedsAction) targetAction = 'backup';
  else if (todayNewFiles > 0) targetAction = 'worklog';

  const needsAttention =
    inboxCount > 0 ||
    overdueReminders > 0 ||
    dueSoonReminders > 0 ||
    Boolean(primaryDrive?.low) ||
    backupNeedsAction;

  return {
    date,
    sentence: `${parts.join('；')}。`,
    todayNewFiles,
    inboxCount,
    totalFiles,
    overdueReminders,
    dueSoonReminders,
    attentionReminders,
    nearestReminder,
    drives,
    primaryDrive,
    lastBackupAt,
    backupStaleDays,
    backupHint,
    backupNeedsAction,
    needsAttention,
    targetAction,
  };
}
