import type { SqlValue } from 'sql.js';
import { isYmd } from './reminders';
import type { Store } from './store';

/** Social-media publish records: one per (asset, platform, date). Board columns are the statuses. */

export const PUBLISH_STATUSES = ['待剪', '待发', '已发'] as const;
export type PublishStatus = (typeof PUBLISH_STATUSES)[number];
export const DEFAULT_PLATFORMS = ['TikTok', 'Instagram', 'Facebook', 'YouTube', 'LinkedIn', '抖音', '小红书', '视频号', 'WhatsApp'];

export interface PublishRecord {
  id: number;
  fileId: number | null;
  fileName: string;
  platform: string;
  account: string;
  /** YYYY-MM-DD (planned date for 待剪/待发, actual date for 已发); '' = not scheduled. */
  date: string;
  link: string;
  status: PublishStatus;
  note: string;
  createdAt: number;
  updatedAt: number;
  /** Asset info for cards (null when the file is no longer indexed). */
  kind: string | null;
  thumb: string | null;
  mtime: number | null;
}

export type NewPublishRecord = Partial<Omit<PublishRecord, 'createdAt' | 'updatedAt' | 'kind' | 'thumb' | 'mtime' | 'fileName'>> & { fileId: number | null; platform: string; status: PublishStatus };

type Row = Record<string, SqlValue>;

function map(r: Row): PublishRecord {
  return {
    id: Number(r.id), fileId: r.file_id === null ? null : Number(r.file_id), fileName: String(r.fname ?? r.file_name ?? ''), platform: String(r.platform ?? ''),
    account: String(r.account ?? ''), date: String(r.publish_date ?? ''), link: String(r.link ?? ''), status: String(r.status) as PublishStatus, note: String(r.note ?? ''),
    createdAt: Number(r.created_at ?? 0), updatedAt: Number(r.updated_at ?? 0), kind: (r.kind as string) ?? null, thumb: (r.thumb as string) ?? null,
    mtime: r.mtime === null || r.mtime === undefined ? null : Number(r.mtime),
  };
}

const SELECT = 'SELECT p.*, f.name AS fname, f.kind, f.thumb, f.mtime FROM publish_records p LEFT JOIN files f ON f.id = p.file_id';

export function validatePublish(r: NewPublishRecord): string[] {
  const errs: string[] = [];
  if (!r.platform?.trim()) errs.push('请选择平台');
  if (!PUBLISH_STATUSES.includes(r.status)) errs.push('状态不正确');
  if (r.date && !isYmd(r.date)) errs.push('日期格式应为 2026-12-01');
  if (r.status === '已发' && !r.date) errs.push('已发的记录请填写发布日期');
  if (r.link && !/^https?:\/\//i.test(r.link.trim())) errs.push('链接需要以 http:// 或 https:// 开头');
  return errs;
}

export function savePublish(store: Store, r: NewPublishRecord): PublishRecord {
  const errs = validatePublish(r);
  if (errs.length) throw new Error(errs.join('；'));
  const fname = r.fileId ? String(store.get<Row>('SELECT name FROM files WHERE id = ?', [r.fileId])?.name ?? '') : '';
  const now = Date.now();
  if (r.id) {
    store.run('UPDATE publish_records SET file_id=?, platform=?, account=?, publish_date=?, link=?, status=?, note=?, updated_at=? WHERE id = ?', [
      r.fileId, r.platform.trim(), r.account?.trim() ?? '', r.date ?? '', r.link?.trim() ?? '', r.status, r.note ?? '', now, r.id,
    ]);
    if (fname) store.run('UPDATE publish_records SET file_name = ? WHERE id = ?', [fname, r.id]);
    return getPublish(store, r.id)!;
  }
  store.run('INSERT INTO publish_records (file_id, file_name, platform, account, publish_date, link, status, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', [
    r.fileId, fname, r.platform.trim(), r.account?.trim() ?? '', r.date ?? '', r.link?.trim() ?? '', r.status, r.note ?? '', now, now,
  ]);
  return getPublish(store, store.lastId())!;
}

export function getPublish(store: Store, id: number): PublishRecord | undefined {
  const r = store.get<Row>(`${SELECT} WHERE p.id = ?`, [id]);
  return r ? map(r) : undefined;
}

/** Move a card to another column; moving to 已发 without a date stamps today. */
export function setPublishStatus(store: Store, id: number, status: PublishStatus, today: string) {
  const r = getPublish(store, id);
  if (!r) throw new Error('发布记录不存在');
  if (!PUBLISH_STATUSES.includes(status)) throw new Error('状态不正确');
  store.run('UPDATE publish_records SET status = ?, publish_date = ?, updated_at = ? WHERE id = ?', [status, status === '已发' && !r.date ? today : r.date, Date.now(), id]);
}

export function deletePublish(store: Store, id: number) {
  store.run('DELETE FROM publish_records WHERE id = ?', [id]);
}

export function listPublish(store: Store, f: { from?: string; to?: string; status?: string; fileId?: number; platform?: string } = {}): PublishRecord[] {
  const where: string[] = ['1=1'];
  const ps: SqlValue[] = [];
  if (f.from) {
    where.push('p.publish_date >= ?');
    ps.push(f.from);
  }
  if (f.to) {
    where.push("p.publish_date <= ? AND p.publish_date <> ''");
    ps.push(f.to);
  }
  if (f.status) {
    where.push('p.status = ?');
    ps.push(f.status);
  }
  if (f.fileId) {
    where.push('p.file_id = ?');
    ps.push(f.fileId);
  }
  if (f.platform) {
    where.push('p.platform = ?');
    ps.push(f.platform);
  }
  return store.all<Row>(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY CASE WHEN p.publish_date = '' THEN 1 ELSE 0 END, p.publish_date, p.id`, ps).map(map);
}

/** Records grouped by day for a month view (YYYY-MM). */
export function calendarMonth(store: Store, month: string): Record<string, PublishRecord[]> {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('月份格式不正确');
  const out: Record<string, PublishRecord[]> = {};
  for (const r of listPublish(store, { from: `${month}-01`, to: `${month}-31` })) (out[r.date] ??= []).push(r);
  return out;
}

/** Platforms not published to for a while ("哪个平台很久没更新"). */
export function platformLastPublished(store: Store): { platform: string; last: string }[] {
  return store
    .all<Row>("SELECT platform, MAX(publish_date) AS last FROM publish_records WHERE status = '已发' AND publish_date <> '' GROUP BY platform ORDER BY last")
    .map((r) => ({ platform: String(r.platform), last: String(r.last) }));
}
