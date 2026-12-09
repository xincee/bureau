import type { SqlValue } from 'sql.js';
import { SAMPLE_STATUS_LABEL, normalizeSampleStatus } from './adminMeta';
import { normalizeRemindDays } from './fields';
import type { Store } from './store';

/**
 * Expiry reminders.
 * Two sources: (1) any date field that has reminder days configured (到期日, 证书有效期, 商标续展 …) — one
 * reminder per file that has a value; (2) manual reminders attached to a file (from the detail panel or a rule).
 * The state (done / snoozed / last notified threshold) is keyed by source + date, so changing the date
 * (contract renewed) starts a fresh reminder.
 */

export interface ReminderSource {
  key: string;
  fileId: number | null;
  fileName: string;
  fieldId: number | null;
  fieldName: string | null;
  reminderId: number | null;
  title: string;
  /** YYYY-MM-DD */
  dueDate: string;
  /** Days before the date to remind, largest first (e.g. [30, 7, 1]). */
  remindDays: number[];
  note: string;
}

export interface ReminderStateRec {
  key: string;
  status: 'done' | 'snoozed' | null;
  snoozeUntil: string | null;
  /** Smallest threshold already notified (days before; 0 = due/overdue). */
  notified: number | null;
}

export type ReminderStatus = 'overdue' | 'due' | 'active' | 'upcoming' | 'snoozed' | 'done';

export interface ReminderItem extends ReminderSource {
  daysLeft: number;
  /** Threshold the reminder is currently in (30 / 7 / 1 / 0), null when not yet within any. */
  threshold: number | null;
  status: ReminderStatus;
  snoozeUntil: string | null;
}

const DAY = 86400000;

export function isYmd(s: unknown): s is string {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
}

/** Local calendar date as YYYY-MM-DD. */
export function ymd(d: Date | number = new Date()): string {
  const x = typeof d === 'number' ? new Date(d) : d;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
}

/** Whole days from a to b (both YYYY-MM-DD), independent of time zones and DST. */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
}

export function addDays(date: string, n: number): string {
  const t = new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY);
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

/** Current threshold for a reminder `daysLeft` days away: the smallest configured day count it has reached. */
export function currentThreshold(daysLeft: number, remindDays: number[]): number | null {
  if (daysLeft <= 0) return 0;
  const reached = remindDays.filter((d) => daysLeft <= d);
  return reached.length ? Math.min(...reached) : null;
}

export function computeReminders(sources: ReminderSource[], states: Map<string, ReminderStateRec>, today: string): ReminderItem[] {
  const out: ReminderItem[] = [];
  for (const s of sources) {
    if (!isYmd(s.dueDate)) continue;
    const daysLeft = daysBetween(today, s.dueDate);
    const threshold = currentThreshold(daysLeft, s.remindDays);
    const st = states.get(s.key);
    let status: ReminderStatus;
    if (st?.status === 'done') status = 'done';
    else if (st?.status === 'snoozed' && st.snoozeUntil && st.snoozeUntil > today) status = 'snoozed';
    else if (daysLeft < 0) status = 'overdue';
    else if (daysLeft === 0) status = 'due';
    else if (threshold !== null) status = 'active';
    else status = 'upcoming';
    out.push({ ...s, daysLeft, threshold, status, snoozeUntil: status === 'snoozed' ? st!.snoozeUntil : null });
  }
  const rank: Record<ReminderStatus, number> = { overdue: 0, due: 1, active: 2, snoozed: 3, upcoming: 4, done: 5 };
  return out.sort((a, b) => rank[a.status] - rank[b.status] || a.daysLeft - b.daysLeft || a.title.localeCompare(b.title, 'zh'));
}

/** Reminders that need attention now (shown with a badge). */
export function isAttention(i: ReminderItem): boolean {
  return i.status === 'overdue' || i.status === 'due' || i.status === 'active';
}

/**
 * What the home dashboard shows. The badge counts what needs action now (overdue / due / in a reminder
 * window); snoozed items are left out of the badge (that is what snoozing is for) but still listed under
 * 即将到期 with their snooze date, because the contract really does expire — hiding it made the card claim
 * "nothing due in 60 days" while a file was due in 5 days.
 */
export function dashboardReminders(items: ReminderItem[], withinDays = 60, max = 8) {
  const soon = items.filter((i) => i.status !== 'done' && i.daysLeft <= withinDays);
  return {
    list: soon.slice(0, max),
    total: soon.length,
    badge: items.filter(isAttention).length,
    snoozed: soon.filter((i) => i.status === 'snoozed').length,
  };
}

/**
 * Which reminders should pop a notification now: attention items whose current threshold has not been
 * notified yet (each of 30 / 7 / 1 / due fires once).
 */
export function pendingNotifications(items: ReminderItem[], states: Map<string, ReminderStateRec>): ReminderItem[] {
  return items.filter((i) => {
    if (!isAttention(i) || i.threshold === null) return false;
    const n = states.get(i.key)?.notified;
    return n === null || n === undefined || i.threshold < n;
  });
}

export function reminderText(i: Pick<ReminderItem, 'daysLeft' | 'dueDate'>): string {
  if (i.daysLeft < 0) return `已过期 ${-i.daysLeft} 天（${i.dueDate}）`;
  if (i.daysLeft === 0) return `今天到期（${i.dueDate}）`;
  return `还有 ${i.daysLeft} 天到期（${i.dueDate}）`;
}

// ------------------------------------------------------------------------------------------------
// Store access

type Row = Record<string, SqlValue>;

export function collectSources(store: Store): ReminderSource[] {
  const out: ReminderSource[] = [];
  for (const f of store.listFields()) {
    if (f.type !== 'date' || !f.remind?.length) continue;
    const rows = store.all<Row>(
      "SELECT fv.file_id, fv.value, fl.name FROM field_values fv JOIN files fl ON fl.id = fv.file_id WHERE fv.field_id = ? AND fv.value <> ''",
      [f.id],
    );
    for (const r of rows) {
      const due = String(r.value);
      out.push({
        key: `f:${r.file_id}:${f.id}:${due}`, fileId: Number(r.file_id), fileName: String(r.name), fieldId: f.id, fieldName: f.name, reminderId: null,
        title: `${f.name}：${String(r.name)}`, dueDate: due, remindDays: f.remind, note: '',
      });
    }
  }
  for (const r of store.all<Row>('SELECT r.*, f.name AS fname FROM reminders r LEFT JOIN files f ON f.id = r.file_id')) {
    const due = String(r.due_date);
    out.push({
      key: `r:${r.id}:${due}`, fileId: r.file_id === null ? null : Number(r.file_id), fileName: String(r.fname ?? r.file_name ?? ''), fieldId: null, fieldName: null,
      reminderId: Number(r.id), title: String(r.title), dueDate: due, remindDays: JSON.parse(String(r.remind || '[]')), note: String(r.note ?? ''),
    });
  }
  // v0.4.5: unreturned administrative equipment loans with due dates.
  for (const r of store.all<Row>(
    "SELECT l.id, l.qty, l.returned_qty, l.person, l.purpose, l.due_date, i.name AS item_name, i.unit, i.file_id, i.file_name FROM admin_logs l JOIN admin_items i ON i.id = l.item_id WHERE l.action = 'checkout' AND i.mode = 'reusable' AND l.returned_qty < l.qty AND l.due_date <> ''",
  )) {
    const due = String(r.due_date);
    const remain = Number(r.qty) - Number(r.returned_qty);
    out.push({
      key: `admin-loan:${r.id}:${due}`,
      fileId: r.file_id === null ? null : Number(r.file_id),
      fileName: String(r.file_name ?? ''),
      fieldId: null,
      fieldName: '行政归还',
      reminderId: null,
      title: `物料归还：${String(r.item_name)}（${String(r.person)}，未还 ${remain}${String(r.unit || '件')}）`,
      dueDate: due,
      remindDays: [7, 1],
      note: String(r.purpose ?? ''),
    });
  }
  // v0.4.5: work phone SIM renewal / billing reminders.
  for (const r of store.all<Row>(
    "SELECT id, phone_number, label, holder, carrier, renew_date, file_id, file_name FROM admin_phones WHERE status IN ('active', 'idle', 'suspended') AND renew_date <> ''",
  )) {
    const due = String(r.renew_date);
    const tag = String(r.label || '').trim() ? `${String(r.phone_number)}（${String(r.label)}）` : String(r.phone_number);
    out.push({
      key: `admin-phone:${r.id}:${due}`,
      fileId: r.file_id === null ? null : Number(r.file_id),
      fileName: String(r.file_name ?? ''),
      fieldId: null,
      fieldName: '手机号续费',
      reminderId: null,
      title: `手机号续费：${tag}${String(r.holder || '').trim() ? ` · 保管人 ${String(r.holder)}` : ''}`,
      dueDate: due,
      remindDays: [14, 3, 1],
      note: String(r.carrier ?? ''),
    });
  }
  // v0.4.7: certificate / asset expiry & annual inspection reminders on admin_items.
  for (const r of store.all<Row>(
    "SELECT id, code, name, category, custodian, location, expire_date, file_id, file_name FROM admin_items WHERE status <> 'retired' AND expire_date <> ''",
  )) {
    const due = String(r.expire_date);
    const name = String(r.name ?? '');
    const code = String(r.code ?? '').trim();
    const cat = String(r.category ?? '').trim();
    const custodian = String(r.custodian ?? '').trim();
    const location = String(r.location ?? '').trim();
    const note = [cat, custodian ? `保管人 ${custodian}` : '', location].filter(Boolean).join(' · ');
    out.push({
      key: `admin-item-expire:${r.id}:${due}`,
      fileId: r.file_id === null || r.file_id === undefined ? null : Number(r.file_id),
      fileName: String(r.file_name ?? ''),
      fieldId: null,
      fieldName: '证照/资产到期',
      reminderId: null,
      title: `证照/资产到期：${name}${code ? `（${code}）` : ''}`,
      dueDate: due,
      remindDays: [30, 7, 1],
      note,
    });
  }
  // v0.4.9: cabinet seal logs without attached signed copy remind owner to upload receipt after 3 days.
  for (const r of store.all<Row>(
    "SELECT l.id, l.purpose, l.counterparty, l.seal_meta, l.created_at, i.name AS seal_name FROM admin_logs l JOIN admin_items i ON i.id = l.item_id WHERE l.action = 'seal' AND l.file_id IS NULL",
  )) {
    try {
      const meta = JSON.parse(String(r.seal_meta || '{}')) as { mode?: string };
      if (meta.mode !== 'cabinet') continue;
    } catch {
      continue;
    }
    const due = addDays(ymd(Number(r.created_at ?? 0)), 3);
    const cp = String(r.counterparty ?? '').trim();
    const purpose = String(r.purpose ?? '').trim();
    out.push({
      key: `admin-seal-receipt:${r.id}:${due}`,
      fileId: null,
      fileName: '',
      fieldId: null,
      fieldName: '用印底单',
      reminderId: null,
      title: `补传用印底单：${String(r.seal_name ?? '')}${purpose ? ` · ${purpose}` : ''}`,
      dueDate: due,
      remindDays: [0],
      note: cp ? `对方：${cp}` : '在柜用印尚未回传扫描件',
    });
  }
  // P0-5: follow-up reminders for active customer / creator sample dispatches.
  for (const r of store.all<Row>(
    "SELECT l.id, l.follow_up_date, l.counterparty, l.sample_status, l.tracking_no, l.person, i.name AS item_name FROM admin_logs l JOIN admin_items i ON i.id = l.item_id WHERE l.action = 'checkout' AND l.sample_status IN ('shipped', 'delivered', 'awaiting_content') AND l.follow_up_date <> ''",
  )) {
    const due = String(r.follow_up_date);
    if (!isYmd(due)) continue;
    const cp = String(r.counterparty ?? '').trim() || String(r.person ?? '').trim() || '客户/达人';
    const st = normalizeSampleStatus(r.sample_status);
    const trk = String(r.tracking_no ?? '').trim();
    out.push({
      key: `admin-sample:${r.id}:${due}`,
      fileId: null,
      fileName: '',
      fieldId: null,
      fieldName: '寄样跟进',
      reminderId: null,
      title: `寄样跟进：${cp} · ${String(r.item_name ?? '')}（${SAMPLE_STATUS_LABEL[st]}）`,
      dueDate: due,
      remindDays: [3, 1],
      note: trk ? `单号 ${trk}` : '',
    });
  }
  // P0-6: social publishing due-date reminders for queued posts (`待发`).
  for (const r of store.all<Row>(
    "SELECT p.id, p.file_id, p.file_name, p.platform, p.account, COALESCE(pm.brand, '') AS brand, p.publish_date FROM publish_records p LEFT JOIN publish_meta pm ON pm.publish_id = p.id WHERE p.status = '待发' AND p.publish_date <> ''",
  )) {
    const due = String(r.publish_date);
    if (!isYmd(due)) continue;
    const acct = String(r.account ?? '').trim();
    const fname = String(r.file_name ?? '').trim();
    const brand = String(r.brand ?? '').trim();
    out.push({
      key: `social-due:${r.id}:${due}`,
      fileId: r.file_id === null || r.file_id === undefined ? null : Number(r.file_id),
      fileName: fname,
      fieldId: null,
      fieldName: '社媒待发',
      reminderId: null,
      title: `社媒待发：${String(r.platform ?? '')}${acct ? ` · ${acct}` : ''}${fname ? `（${fname}）` : ''}`,
      dueDate: due,
      remindDays: [1, 0],
      note: brand ? `品牌：${brand}` : '',
    });
  }
  return out;
}

export function loadStates(store: Store): Map<string, ReminderStateRec> {
  return new Map(
    store.all<Row>('SELECT key, status, snooze_until, notified FROM reminder_state').map((r) => [
      String(r.key),
      { key: String(r.key), status: (r.status as ReminderStateRec['status']) ?? null, snoozeUntil: (r.snooze_until as string) ?? null, notified: r.notified === null ? null : Number(r.notified) },
    ]),
  );
}

function upsertState(store: Store, key: string, patch: Partial<Omit<ReminderStateRec, 'key'>>) {
  const cur = loadStates(store).get(key) ?? { key, status: null, snoozeUntil: null, notified: null };
  const next = { ...cur, ...patch };
  store.run(
    'INSERT INTO reminder_state (key, status, snooze_until, notified, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET status = excluded.status, snooze_until = excluded.snooze_until, notified = excluded.notified, updated_at = excluded.updated_at',
    [key, next.status, next.snoozeUntil, next.notified, Date.now()],
  );
}

export function listReminders(store: Store, today = ymd()): ReminderItem[] {
  return computeReminders(collectSources(store), loadStates(store), today);
}

export function markDone(store: Store, key: string) {
  upsertState(store, key, { status: 'done' });
}
export function reopen(store: Store, key: string) {
  upsertState(store, key, { status: null, snoozeUntil: null, notified: null });
}
/** Snooze for `days` days: hidden until then, and notifies again afterwards. */
export function snooze(store: Store, key: string, days: number, today = ymd()) {
  if (!Number.isFinite(days) || days < 1 || days > 365) throw new Error('推迟天数不正确');
  upsertState(store, key, { status: 'snoozed', snoozeUntil: addDays(today, Math.floor(days)), notified: null });
}
export function markNotified(store: Store, items: ReminderItem[]) {
  for (const i of items) if (i.threshold !== null) upsertState(store, i.key, { notified: i.threshold });
}

export interface NewReminder {
  fileId: number | null;
  title: string;
  dueDate: string;
  remindDays?: number[];
  note?: string;
  source?: string;
}

export function addReminder(store: Store, r: NewReminder): number {
  if (!r.title?.trim()) throw new Error('提醒标题不能为空');
  if (!isYmd(r.dueDate)) throw new Error('到期日期不正确（格式 2027-01-15）');
  const days = normalizeRemindDays(r.remindDays ?? [7, 1]);
  const fname = r.fileId ? String(store.get<Row>('SELECT name FROM files WHERE id = ?', [r.fileId])?.name ?? '') : '';
  store.run('INSERT INTO reminders (file_id, file_name, title, due_date, remind, note, source, created_at) VALUES (?,?,?,?,?,?,?,?)', [
    r.fileId, fname, r.title.trim(), r.dueDate, JSON.stringify(days), r.note ?? '', r.source ?? '', Date.now(),
  ]);
  return store.lastId();
}

export function deleteReminder(store: Store, id: number) {
  store.run('DELETE FROM reminders WHERE id = ?', [id]);
}

export function remindersForFile(store: Store, fileId: number, today = ymd()): ReminderItem[] {
  return listReminders(store, today).filter((i) => i.fileId === fileId);
}
