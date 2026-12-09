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
  accountId: number | null;
  brand: string;
  caption: string;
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
  /** Live status from joined admin_social_accounts / admin_phones when accountId is bound. */
  accountStatus?: string | null;
  phoneStatus?: string | null;
  operator?: string | null;
}

export type NewPublishRecord = Partial<Omit<PublishRecord, 'createdAt' | 'updatedAt' | 'kind' | 'thumb' | 'mtime' | 'fileName' | 'accountStatus' | 'phoneStatus' | 'operator'>> & { fileId: number | null; platform: string; status: PublishStatus };

type Row = Record<string, SqlValue>;

function map(r: Row): PublishRecord {
  return {
    id: Number(r.id), fileId: r.file_id === null ? null : Number(r.file_id), fileName: String(r.fname ?? r.file_name ?? ''), platform: String(r.platform ?? ''),
    account: String(r.account ?? ''),
    accountId: r.account_id === null || r.account_id === undefined ? null : Number(r.account_id),
    brand: String(r.brand ?? ''),
    caption: String(r.caption ?? ''),
    date: String(r.publish_date ?? ''), link: String(r.link ?? ''), status: String(r.status) as PublishStatus, note: String(r.note ?? ''),
    createdAt: Number(r.created_at ?? 0), updatedAt: Number(r.updated_at ?? 0), kind: (r.kind as string) ?? null, thumb: (r.thumb as string) ?? null,
    mtime: r.mtime === null || r.mtime === undefined ? null : Number(r.mtime),
    accountStatus: r.acc_status ? String(r.acc_status) : null,
    phoneStatus: r.phone_status ? String(r.phone_status) : null,
    operator: r.acc_operator ? String(r.acc_operator) : null,
  };
}

const SELECT = `SELECT p.*, pm.account_id AS account_id, COALESCE(pm.brand, '') AS brand, COALESCE(pm.caption, '') AS caption,
  f.name AS fname, f.kind, f.thumb, f.mtime,
  a.status AS acc_status, a.operator AS acc_operator, ph.status AS phone_status
  FROM publish_records p
  LEFT JOIN publish_meta pm ON pm.publish_id = p.id
  LEFT JOIN files f ON f.id = p.file_id
  LEFT JOIN admin_social_accounts a ON a.id = pm.account_id
  LEFT JOIN admin_phones ph ON ph.id = a.phone_id`;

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
  let accountId: number | null = r.accountId ? Number(r.accountId) : null;
  let account = r.account?.trim() ?? '';
  let brand = r.brand?.trim() ?? '';
  if (accountId) {
    const acc = store.get<Row>('SELECT id, account_name, brand FROM admin_social_accounts WHERE id = ?', [accountId]);
    if (!acc) accountId = null;
    else {
      if (!account) account = String(acc.account_name ?? '');
      if (!brand) brand = String(acc.brand ?? '');
    }
  }
  const caption = r.caption ?? '';
  const now = Date.now();
  let targetId = r.id;
  if (targetId) {
    store.run('UPDATE publish_records SET file_id=?, platform=?, account=?, publish_date=?, link=?, status=?, note=?, updated_at=? WHERE id = ?', [
      r.fileId, r.platform.trim(), account, r.date ?? '', r.link?.trim() ?? '', r.status, r.note ?? '', now, targetId,
    ]);
    if (fname) store.run('UPDATE publish_records SET file_name = ? WHERE id = ?', [fname, targetId]);
  } else {
    store.run('INSERT INTO publish_records (file_id, file_name, platform, account, publish_date, link, status, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', [
      r.fileId, fname, r.platform.trim(), account, r.date ?? '', r.link?.trim() ?? '', r.status, r.note ?? '', now, now,
    ]);
    targetId = store.lastId();
  }
  store.run(
    'INSERT INTO publish_meta (publish_id, account_id, brand, caption) VALUES (?,?,?,?) ON CONFLICT(publish_id) DO UPDATE SET account_id = excluded.account_id, brand = excluded.brand, caption = excluded.caption',
    [targetId, accountId, brand, caption],
  );
  return getPublish(store, targetId)!;
}

export function savePublishBatch(
  store: Store,
  base: NewPublishRecord,
  targets: { accountId?: number | null; platform?: string; account?: string; brand?: string }[],
): PublishRecord[] {
  if (!targets.length) return [savePublish(store, base)];
  return targets.map((t) =>
    savePublish(store, {
      ...base,
      id: undefined,
      platform: t.platform ?? base.platform,
      accountId: t.accountId === undefined ? base.accountId : t.accountId,
      account: t.account ?? base.account,
      brand: t.brand ?? base.brand,
    }),
  );
}

export function setPublishDate(store: Store, id: number, date: string): PublishRecord {
  const r = getPublish(store, id);
  if (!r) throw new Error('发布记录不存在');
  const next = date.trim();
  if (next && !isYmd(next)) throw new Error('日期格式应为 2026-12-01');
  if (r.status === '已发' && !next) throw new Error('已发的记录请填写发布日期');
  store.run('UPDATE publish_records SET publish_date = ?, updated_at = ? WHERE id = ?', [next, Date.now(), id]);
  return getPublish(store, id)!;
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
  store.run('DELETE FROM publish_meta WHERE publish_id = ?', [id]);
  store.run('DELETE FROM publish_records WHERE id = ?', [id]);
}

export function listPublish(
  store: Store,
  f: { from?: string; to?: string; status?: string; fileId?: number; platform?: string; accountId?: number; brand?: string; operator?: string } = {},
): PublishRecord[] {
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
  if (f.accountId) {
    where.push('pm.account_id = ?');
    ps.push(f.accountId);
  }
  if (f.brand?.trim()) {
    where.push("lower(COALESCE(pm.brand, '')) = ?");
    ps.push(f.brand.trim().toLowerCase());
  }
  if (f.operator?.trim()) {
    where.push("lower(COALESCE(a.operator, '')) = ?");
    ps.push(f.operator.trim().toLowerCase());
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

export interface StaleSocialAccount {
  id: number;
  platform: string;
  accountName: string;
  handle: string;
  brand: string;
  operator: string;
  status: string;
  phoneNumber: string;
  lastPublished: string | null;
  daysSince: number | null;
}

/** Active/warming bound social accounts that have never published or exceeded `staleDays` since last `已发`. */
export function accountLastPublished(store: Store, staleDays = 14, todayStr?: string): StaleSocialAccount[] {
  const ref = todayStr && isYmd(todayStr) ? todayStr : new Date().toISOString().slice(0, 10);
  const refMs = Date.parse(`${ref}T00:00:00Z`);
  const rows = store.all<Row>(
    `SELECT a.id, a.platform, a.account_name, a.handle, a.brand, a.operator, a.status, ph.phone_number,
      (SELECT MAX(p.publish_date) FROM publish_records p
       LEFT JOIN publish_meta pm ON pm.publish_id = p.id
       WHERE p.status = '已发' AND p.publish_date <> ''
         AND (pm.account_id = a.id OR (pm.account_id IS NULL AND lower(p.platform) = lower(a.platform) AND (lower(p.account) = lower(a.account_name) OR (a.handle <> '' AND lower(p.account) = lower(a.handle)))))) AS last_pub
     FROM admin_social_accounts a
     JOIN admin_phones ph ON ph.id = a.phone_id
     WHERE a.status IN ('active', 'warming') AND ph.status = 'active'
     ORDER BY a.platform, a.account_name`,
  );
  const out: StaleSocialAccount[] = [];
  for (const r of rows) {
    const last = r.last_pub ? String(r.last_pub) : null;
    let daysSince: number | null = null;
    if (last && isYmd(last)) {
      daysSince = Math.round((refMs - Date.parse(`${last}T00:00:00Z`)) / 86400000);
    }
    if (daysSince === null || daysSince >= staleDays) {
      out.push({
        id: Number(r.id),
        platform: String(r.platform),
        accountName: String(r.account_name),
        handle: String(r.handle ?? ''),
        brand: String(r.brand ?? ''),
        operator: String(r.operator ?? ''),
        status: String(r.status ?? 'active'),
        phoneNumber: String(r.phone_number ?? ''),
        lastPublished: last,
        daysSince,
      });
    }
  }
  return out.sort((a, b) => (b.daysSince ?? 99999) - (a.daysSince ?? 99999));
}
