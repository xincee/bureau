import type { SqlValue } from 'sql.js';
import {
  ADMIN_ITEM_CATEGORIES, ADMIN_ITEM_STATUS_LABEL, ADMIN_PHONE_STATUS_LABEL, ADMIN_SOCIAL_PLATFORMS, ADMIN_SOCIAL_STATUS_LABEL,
  type AdminItemMode, type AdminItemStatus, type AdminLogAction, type AdminPhoneStatus, type AdminSocialStatus,
} from './adminMeta';
import { isYmd, ymd } from './reminders';
import type { Store } from './store';

/**
 * v0.4.5 Administrative Asset & Phone/Social Registry (行政台账).
 * - Physical supplies & reusable equipment with check-out / partial-return / restock audit logs.
 * - Work phone numbers (SIM cards) bound to physical device assets + nested social media accounts.
 * - Per-person handover checklist uniting open loans, held SIM cards, and operated social accounts.
 */

export type { AdminItemMode, AdminItemStatus, AdminLogAction, AdminPhoneStatus, AdminSocialStatus };
export { ADMIN_ITEM_CATEGORIES, ADMIN_ITEM_STATUS_LABEL, ADMIN_PHONE_STATUS_LABEL, ADMIN_SOCIAL_PLATFORMS, ADMIN_SOCIAL_STATUS_LABEL };

export interface AdminItem {
  id: number;
  code: string;
  name: string;
  category: string;
  mode: AdminItemMode;
  spec: string;
  unit: string;
  totalQty: number;
  availableQty: number;
  minStock: number;
  location: string;
  custodian: string;
  status: AdminItemStatus;
  fileId: number | null;
  fileName: string;
  note: string;
  createdAt: number;
  updatedAt: number;
  /** Live counts computed from related tables. */
  openLoanQty: number;
  linkedPhones: { id: number; phoneNumber: string; label: string }[];
  lowStock: boolean;
}

export interface AdminItemInput {
  id?: number;
  code?: string;
  name: string;
  category?: string;
  mode?: AdminItemMode;
  spec?: string;
  unit?: string;
  totalQty?: number;
  availableQty?: number;
  minStock?: number;
  location?: string;
  custodian?: string;
  status?: AdminItemStatus;
  fileId?: number | null;
  note?: string;
}

export interface AdminLog {
  id: number;
  itemId: number;
  itemName: string;
  itemCode: string;
  itemUnit: string;
  itemMode: AdminItemMode;
  action: AdminLogAction;
  qty: number;
  person: string;
  department: string;
  purpose: string;
  dueDate: string;
  returnedQty: number;
  returnedAt: number | null;
  remainingQty: number;
  note: string;
  createdAt: number;
}

export interface CheckoutInput {
  itemId: number;
  qty: number;
  person: string;
  department?: string;
  purpose?: string;
  dueDate?: string;
  note?: string;
}

export interface AdminSocialAccount {
  id: number;
  phoneId: number;
  platform: string;
  accountName: string;
  handle: string;
  profileUrl: string;
  brand: string;
  boundEmail: string;
  operator: string;
  status: AdminSocialStatus;
  followers: string;
  vaultHint: string;
  note: string;
  createdAt: number;
  updatedAt: number;
  /** Matching records in `publish_records` (社媒素材). */
  publishCount: number;
}

export interface AdminSocialAccountInput {
  id?: number;
  phoneId: number;
  platform: string;
  accountName: string;
  handle?: string;
  profileUrl?: string;
  brand?: string;
  boundEmail?: string;
  operator?: string;
  status?: AdminSocialStatus;
  followers?: string;
  vaultHint?: string;
  note?: string;
}

export interface AdminPhone {
  id: number;
  phoneNumber: string;
  label: string;
  carrier: string;
  region: string;
  planInfo: string;
  realName: string;
  holder: string;
  deviceItemId: number | null;
  deviceLabel: string;
  status: AdminPhoneStatus;
  renewDate: string;
  fileId: number | null;
  fileName: string;
  note: string;
  createdAt: number;
  updatedAt: number;
  accounts: AdminSocialAccount[];
}

export interface AdminPhoneInput {
  id?: number;
  phoneNumber: string;
  label?: string;
  carrier?: string;
  region?: string;
  planInfo?: string;
  realName?: string;
  holder?: string;
  deviceItemId?: number | null;
  deviceLabel?: string;
  status?: AdminPhoneStatus;
  renewDate?: string;
  fileId?: number | null;
  note?: string;
}

export interface AdminSummary {
  itemCount: number;
  lowStockCount: number;
  openLoanCount: number;
  phoneCount: number;
  socialCount: number;
}

export interface PersonHandover {
  person: string;
  openLoans: AdminLog[];
  custodianItems: AdminItem[];
  phones: AdminPhone[];
  operatedAccounts: (AdminSocialAccount & { phoneNumber: string; phoneLabel: string; phoneHolder: string })[];
  markdown: string;
}

type Row = Record<string, SqlValue>;

const clean = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);

function resolveFileName(store: Store, fileId: number | null | undefined, fallback = ''): { fileId: number | null; fileName: string } {
  if (!fileId) return { fileId: null, fileName: '' };
  const row = store.get<Row>('SELECT name FROM files WHERE id = ?', [fileId]);
  if (!row) return { fileId: null, fileName: fallback };
  return { fileId: Number(fileId), fileName: String(row.name ?? '') };
}

function normalizeDateField(raw: unknown, label: string): string {
  const s = clean(raw, 20);
  if (!s) return '';
  if (!isYmd(s)) throw new Error(`${label}格式不正确（应为 YYYY-MM-DD，例如 2026-12-31）`);
  return s;
}

// ------------------------------------------------------------------ Items & Logs

export function listAdminItems(store: Store, filter: { q?: string; category?: string; mode?: string; onlyLow?: boolean } = {}): AdminItem[] {
  const phonesByDevice = new Map<number, { id: number; phoneNumber: string; label: string }[]>();
  for (const p of store.all<Row>('SELECT id, phone_number, label, device_item_id FROM admin_phones WHERE device_item_id IS NOT NULL')) {
    const devId = Number(p.device_item_id);
    const arr = phonesByDevice.get(devId) ?? [];
    arr.push({ id: Number(p.id), phoneNumber: String(p.phone_number), label: String(p.label ?? '') });
    phonesByDevice.set(devId, arr);
  }
  const openLoansByItem = new Map<number, number>();
  for (const r of store.all<Row>(
    "SELECT item_id, SUM(qty - returned_qty) AS n FROM admin_logs WHERE action = 'checkout' AND returned_qty < qty GROUP BY item_id",
  )) {
    openLoansByItem.set(Number(r.item_id), Number(r.n ?? 0));
  }

  let items: AdminItem[] = store
    .all<Row>('SELECT i.*, f.name AS live_fname FROM admin_items i LEFT JOIN files f ON f.id = i.file_id ORDER BY i.updated_at DESC, i.id DESC')
    .map((r) => {
      const id = Number(r.id);
      const mode: AdminItemMode = r.mode === 'consumable' ? 'consumable' : 'reusable';
      const status: AdminItemStatus = r.status === 'repair' || r.status === 'retired' ? r.status : 'normal';
      const totalQty = Math.max(0, Number(r.total_qty ?? 0));
      const availableQty = Math.max(0, Number(r.available_qty ?? 0));
      const minStock = Math.max(0, Number(r.min_stock ?? 0));
      const openLoanQty = mode === 'reusable' ? (openLoansByItem.get(id) ?? 0) : 0;
      return {
        id,
        code: String(r.code ?? ''),
        name: String(r.name),
        category: String(r.category || '办公耗材'),
        mode,
        spec: String(r.spec ?? ''),
        unit: String(r.unit || '件'),
        totalQty,
        availableQty,
        minStock,
        location: String(r.location ?? ''),
        custodian: String(r.custodian ?? ''),
        status,
        fileId: r.file_id === null || r.file_id === undefined ? null : Number(r.file_id),
        fileName: String(r.live_fname ?? r.file_name ?? ''),
        note: String(r.note ?? ''),
        createdAt: Number(r.created_at ?? 0),
        updatedAt: Number(r.updated_at ?? 0),
        openLoanQty,
        linkedPhones: phonesByDevice.get(id) ?? [],
        lowStock: status === 'normal' && minStock > 0 && availableQty <= minStock,
      };
    });

  if (filter.category) items = items.filter((x) => x.category === filter.category);
  if (filter.mode) items = items.filter((x) => x.mode === filter.mode);
  if (filter.onlyLow) items = items.filter((x) => x.lowStock);
  const q = clean(filter.q).toLowerCase();
  if (q) {
    items = items.filter((x) =>
      [x.code, x.name, x.category, x.spec, x.location, x.custodian, x.note, ...x.linkedPhones.map((p) => `${p.phoneNumber} ${p.label}`)]
        .join(' ')
        .toLowerCase()
        .includes(q),
    );
  }
  return items;
}

export function saveAdminItem(store: Store, input: AdminItemInput): AdminItem {
  const name = clean(input.name, 120);
  if (!name) throw new Error('物料/资产名称不能为空');
  const code = clean(input.code, 40);
  const category = clean(input.category, 40) || '办公耗材';
  const mode: AdminItemMode = input.mode === 'consumable' ? 'consumable' : 'reusable';
  const spec = clean(input.spec, 120);
  const unit = clean(input.unit, 20) || '件';
  const totalQty = Math.max(0, Math.floor(Number(input.totalQty ?? 1)));
  const minStock = Math.max(0, Math.floor(Number(input.minStock ?? 0)));
  const location = clean(input.location, 100);
  const custodian = clean(input.custodian, 60);
  const status: AdminItemStatus = input.status === 'repair' || input.status === 'retired' ? input.status : 'normal';
  const note = clean(input.note, 500);
  const now = Date.now();

  if (input.id) {
    const existing = store.get<Row>('SELECT * FROM admin_items WHERE id = ?', [input.id]);
    if (!existing) throw new Error('找不到这条物料记录');
    const oldTotal = Math.max(0, Number(existing.total_qty ?? 0));
    const oldAvail = Math.max(0, Number(existing.available_qty ?? 0));
    let nextAvail =
      input.availableQty !== undefined
        ? Math.max(0, Math.min(totalQty, Math.floor(Number(input.availableQty))))
        : Math.max(0, Math.min(totalQty, oldAvail + (totalQty - oldTotal)));
    if (mode === 'reusable') {
      const loaned = Number(
        store.get<Row>("SELECT COALESCE(SUM(qty - returned_qty), 0) AS n FROM admin_logs WHERE item_id = ? AND action = 'checkout' AND returned_qty < qty", [input.id])?.n ?? 0,
      );
      if (totalQty < loaned) throw new Error(`当前仍有 ${loaned}${unit}未归还，登记总数不能小于 ${loaned}`);
      if (input.availableQty === undefined) nextAvail = Math.max(0, totalQty - loaned);
    }
    const { fileId, fileName } = resolveFileName(store, input.fileId === undefined ? (existing.file_id as number | null) : input.fileId, String(existing.file_name ?? ''));
    store.run(
      `UPDATE admin_items SET code=?, name=?, category=?, mode=?, spec=?, unit=?, total_qty=?, available_qty=?, min_stock=?, location=?, custodian=?, status=?, file_id=?, file_name=?, note=?, updated_at=? WHERE id=?`,
      [code, name, category, mode, spec, unit, totalQty, nextAvail, minStock, location, custodian, status, fileId, fileName, note, now, input.id],
    );
    return listAdminItems(store).find((x) => x.id === input.id)!;
  }

  const availableQty = input.availableQty !== undefined ? Math.max(0, Math.min(totalQty, Math.floor(Number(input.availableQty)))) : totalQty;
  const { fileId, fileName } = resolveFileName(store, input.fileId);
  store.run(
    `INSERT INTO admin_items (code, name, category, mode, spec, unit, total_qty, available_qty, min_stock, location, custodian, status, file_id, file_name, note, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [code, name, category, mode, spec, unit, totalQty, availableQty, minStock, location, custodian, status, fileId, fileName, note, now, now],
  );
  const id = store.lastId();
  return listAdminItems(store).find((x) => x.id === id)!;
}

export function deleteAdminItem(store: Store, id: number) {
  const existing = store.get<Row>('SELECT name FROM admin_items WHERE id = ?', [id]);
  if (!existing) return;
  store.transaction(() => {
    store.db.run("UPDATE admin_phones SET device_label = CASE WHEN device_label = '' THEN ? ELSE device_label END, device_item_id = NULL WHERE device_item_id = ?", [
      String(existing.name ?? ''),
      id,
    ]);
    store.db.run('DELETE FROM admin_logs WHERE item_id = ?', [id]);
    store.db.run('DELETE FROM admin_items WHERE id = ?', [id]);
  });
  store.touch();
}

export function listAdminLogs(store: Store, opts: { itemId?: number; person?: string; onlyOpenLoans?: boolean; limit?: number } = {}): AdminLog[] {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (opts.itemId) {
    where.push('l.item_id = ?');
    params.push(opts.itemId);
  }
  if (opts.person?.trim()) {
    where.push('lower(l.person) LIKE ?');
    params.push(`%${opts.person.trim().toLowerCase()}%`);
  }
  if (opts.onlyOpenLoans) {
    where.push("l.action = 'checkout' AND i.mode = 'reusable' AND l.returned_qty < l.qty");
  }
  const sql = `SELECT l.*, i.name AS item_name, i.code AS item_code, i.unit AS item_unit, i.mode AS item_mode
    FROM admin_logs l JOIN admin_items i ON i.id = l.item_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY l.created_at DESC, l.id DESC LIMIT ?`;
  params.push(Math.max(1, Math.min(500, opts.limit ?? 200)));

  return store.all<Row>(sql, params).map((r) => {
    const qty = Number(r.qty ?? 0);
    const returnedQty = Number(r.returned_qty ?? 0);
    const itemMode: AdminItemMode = r.item_mode === 'consumable' ? 'consumable' : 'reusable';
    const action = String(r.action) as AdminLogAction;
    const remainingQty = action === 'checkout' && itemMode === 'reusable' ? Math.max(0, qty - returnedQty) : 0;
    return {
      id: Number(r.id),
      itemId: Number(r.item_id),
      itemName: String(r.item_name ?? ''),
      itemCode: String(r.item_code ?? ''),
      itemUnit: String(r.item_unit || '件'),
      itemMode,
      action,
      qty,
      person: String(r.person ?? ''),
      department: String(r.department ?? ''),
      purpose: String(r.purpose ?? ''),
      dueDate: String(r.due_date ?? ''),
      returnedQty,
      returnedAt: r.returned_at === null || r.returned_at === undefined ? null : Number(r.returned_at),
      remainingQty,
      note: String(r.note ?? ''),
      createdAt: Number(r.created_at ?? 0),
    };
  });
}

export function checkoutAdminItem(store: Store, input: CheckoutInput): { item: AdminItem; log: AdminLog } {
  const person = clean(input.person, 60);
  if (!person) throw new Error('请填写领用人姓名');
  const qty = Math.floor(Number(input.qty));
  if (!Number.isFinite(qty) || qty <= 0) throw new Error('领用数量必须大于 0');
  const item = store.get<Row>('SELECT * FROM admin_items WHERE id = ?', [input.itemId]);
  if (!item) throw new Error('物料不存在');
  if (item.status === 'retired') throw new Error('该物料已标记报废，无法领用');
  const avail = Number(item.available_qty ?? 0);
  const unit = String(item.unit || '件');
  if (qty > avail) throw new Error(`当前在库仅剩 ${avail}${unit}，不足以领用 ${qty}${unit}`);
  const dueDate = normalizeDateField(input.dueDate, '预计归还日期');
  const now = Date.now();
  const nextAvail = avail - qty;
  const nextCustodian = String(item.custodian ?? '').trim() || person;
  let logId = 0;
  store.transaction(() => {
    store.db.run('UPDATE admin_items SET available_qty = ?, custodian = ?, updated_at = ? WHERE id = ?', [nextAvail, nextCustodian, now, input.itemId]);
    store.db.run(
      `INSERT INTO admin_logs (item_id, action, qty, person, department, purpose, due_date, returned_qty, note, created_at)
       VALUES (?, 'checkout', ?, ?, ?, ?, ?, 0, ?, ?)`,
      [input.itemId, qty, person, clean(input.department, 60), clean(input.purpose, 160), dueDate, clean(input.note, 300), now],
    );
    logId = store.lastId();
  });
  store.touch();
  return {
    item: listAdminItems(store).find((x) => x.id === input.itemId)!,
    log: listAdminLogs(store, { itemId: input.itemId, limit: 50 }).find((x) => x.id === logId)!,
  };
}

export function returnAdminLoan(store: Store, logId: number, qtyInput?: number, note = ''): { item: AdminItem; log: AdminLog } {
  const row = store.get<Row>(
    'SELECT l.*, i.mode, i.total_qty, i.available_qty, i.unit FROM admin_logs l JOIN admin_items i ON i.id = l.item_id WHERE l.id = ?',
    [logId],
  );
  if (!row) throw new Error('借出记录不存在');
  if (row.action !== 'checkout' || row.mode !== 'reusable') throw new Error('只有可归还的借出记录支持办理归还');
  const remain = Number(row.qty) - Number(row.returned_qty);
  if (remain <= 0) throw new Error('这条借出记录已经全部归还');
  const qty = qtyInput === undefined ? remain : Math.floor(Number(qtyInput));
  if (!Number.isFinite(qty) || qty <= 0 || qty > remain) throw new Error(`归还数量应在 1~${remain} 之间`);
  const now = Date.now();
  const nextReturned = Number(row.returned_qty) + qty;
  const fullyReturned = nextReturned >= Number(row.qty);
  const nextAvail = Math.min(Number(row.total_qty), Number(row.available_qty) + qty);
  const itemId = Number(row.item_id);
  store.transaction(() => {
    store.db.run('UPDATE admin_logs SET returned_qty = ?, returned_at = ? WHERE id = ?', [nextReturned, fullyReturned ? now : null, logId]);
    store.db.run('UPDATE admin_items SET available_qty = ?, updated_at = ? WHERE id = ?', [nextAvail, now, itemId]);
    store.db.run(
      `INSERT INTO admin_logs (item_id, action, qty, person, department, purpose, due_date, returned_qty, note, created_at)
       VALUES (?, 'return', ?, ?, ?, ?, '', ?, ?, ?)`,
      [itemId, qty, String(row.person ?? ''), String(row.department ?? ''), `归还：${String(row.purpose || '借用归还')}`, qty, clean(note, 300), now],
    );
  });
  store.touch();
  return {
    item: listAdminItems(store).find((x) => x.id === itemId)!,
    log: listAdminLogs(store, { itemId, limit: 50 }).find((x) => x.id === logId)!,
  };
}

export function restockAdminItem(store: Store, itemId: number, qtyInput: number, person = '', note = ''): AdminItem {
  const qty = Math.floor(Number(qtyInput));
  if (!Number.isFinite(qty) || qty <= 0) throw new Error('入库补货数量必须大于 0');
  const row = store.get<Row>('SELECT total_qty, available_qty FROM admin_items WHERE id = ?', [itemId]);
  if (!row) throw new Error('物料不存在');
  const now = Date.now();
  store.transaction(() => {
    store.db.run('UPDATE admin_items SET total_qty = total_qty + ?, available_qty = available_qty + ?, updated_at = ? WHERE id = ?', [qty, qty, now, itemId]);
    store.db.run(
      `INSERT INTO admin_logs (item_id, action, qty, person, department, purpose, due_date, returned_qty, note, created_at)
       VALUES (?, 'restock', ?, ?, '', '补货入库', '', 0, ?, ?)`,
      [itemId, qty, clean(person, 60) || '行政入库', clean(note, 300), now],
    );
  });
  store.touch();
  return listAdminItems(store).find((x) => x.id === itemId)!;
}

// ------------------------------------------------------------------ Work Phones & Nested Social Accounts

export function listAdminPhones(store: Store, filter: { q?: string; status?: string; platform?: string; holder?: string } = {}): AdminPhone[] {
  const pubRows = store.all<Row>("SELECT platform, account, COUNT(*) AS n FROM publish_records WHERE account <> '' GROUP BY lower(platform), lower(account)");
  const pubMap = new Map<string, number>();
  for (const r of pubRows) {
    pubMap.set(`${String(r.platform ?? '').toLowerCase()}::${String(r.account ?? '').toLowerCase()}`, Number(r.n ?? 0));
  }

  const accByPhone = new Map<number, AdminSocialAccount[]>();
  for (const r of store.all<Row>('SELECT * FROM admin_social_accounts ORDER BY id ASC')) {
    const phoneId = Number(r.phone_id);
    const platform = String(r.platform);
    const accountName = String(r.account_name);
    const handle = String(r.handle ?? '');
    const keyName = `${platform.toLowerCase()}::${accountName.toLowerCase()}`;
    const keyHandle = handle ? `${platform.toLowerCase()}::${handle.toLowerCase()}` : '';
    const publishCount = (pubMap.get(keyName) ?? 0) + (keyHandle && keyHandle !== keyName ? (pubMap.get(keyHandle) ?? 0) : 0);
    const st = String(r.status || 'active');
    const status: AdminSocialStatus = st === 'warming' || st === 'limited' || st === 'banned' || st === 'handover' ? st : 'active';
    const acc: AdminSocialAccount = {
      id: Number(r.id),
      phoneId,
      platform,
      accountName,
      handle,
      profileUrl: String(r.profile_url ?? ''),
      brand: String(r.brand ?? ''),
      boundEmail: String(r.bound_email ?? ''),
      operator: String(r.operator ?? ''),
      status,
      followers: String(r.followers ?? ''),
      vaultHint: String(r.vault_hint ?? ''),
      note: String(r.note ?? ''),
      createdAt: Number(r.created_at ?? 0),
      updatedAt: Number(r.updated_at ?? 0),
      publishCount,
    };
    const arr = accByPhone.get(phoneId) ?? [];
    arr.push(acc);
    accByPhone.set(phoneId, arr);
  }

  let phones: AdminPhone[] = store
    .all<Row>(
      `SELECT p.*, i.name AS dev_name, i.code AS dev_code, f.name AS live_fname
       FROM admin_phones p
       LEFT JOIN admin_items i ON i.id = p.device_item_id
       LEFT JOIN files f ON f.id = p.file_id
       ORDER BY p.updated_at DESC, p.id DESC`,
    )
    .map((r) => {
      const id = Number(r.id);
      const st = String(r.status || 'active');
      const status: AdminPhoneStatus = st === 'idle' || st === 'suspended' || st === 'canceled' ? st : 'active';
      const devLabel = r.dev_name
        ? (String(r.dev_code ?? '').trim() ? `${String(r.dev_code)} · ${String(r.dev_name)}` : String(r.dev_name))
        : String(r.device_label ?? '');
      return {
        id,
        phoneNumber: String(r.phone_number),
        label: String(r.label ?? ''),
        carrier: String(r.carrier ?? ''),
        region: String(r.region || '中国大陆'),
        planInfo: String(r.plan_info ?? ''),
        realName: String(r.real_name ?? ''),
        holder: String(r.holder ?? ''),
        deviceItemId: r.device_item_id === null || r.device_item_id === undefined ? null : Number(r.device_item_id),
        deviceLabel: devLabel,
        status,
        renewDate: String(r.renew_date ?? ''),
        fileId: r.file_id === null || r.file_id === undefined ? null : Number(r.file_id),
        fileName: String(r.live_fname ?? r.file_name ?? ''),
        note: String(r.note ?? ''),
        createdAt: Number(r.created_at ?? 0),
        updatedAt: Number(r.updated_at ?? 0),
        accounts: accByPhone.get(id) ?? [],
      };
    });

  if (filter.status) phones = phones.filter((p) => p.status === filter.status);
  if (filter.platform) phones = phones.filter((p) => p.accounts.some((a) => a.platform === filter.platform));
  if (filter.holder?.trim()) {
    const h = filter.holder.trim().toLowerCase();
    phones = phones.filter((p) => p.holder.toLowerCase().includes(h) || p.accounts.some((a) => a.operator.toLowerCase().includes(h)));
  }
  const q = clean(filter.q).toLowerCase();
  if (q) {
    phones = phones.filter((p) =>
      [
        p.phoneNumber,
        p.label,
        p.carrier,
        p.region,
        p.planInfo,
        p.realName,
        p.holder,
        p.deviceLabel,
        p.note,
        ...p.accounts.map((a) => `${a.platform} ${a.accountName} ${a.handle} ${a.brand} ${a.boundEmail} ${a.operator} ${a.note}`),
      ]
        .join(' ')
        .toLowerCase()
        .includes(q),
    );
  }
  return phones;
}

export function saveAdminPhone(store: Store, input: AdminPhoneInput): AdminPhone {
  const phoneNumber = clean(input.phoneNumber, 40);
  if (!phoneNumber) throw new Error('手机号不能为空');
  const label = clean(input.label, 80);
  const carrier = clean(input.carrier, 40);
  const region = clean(input.region, 40) || '中国大陆';
  const planInfo = clean(input.planInfo, 80);
  const realName = clean(input.realName, 60);
  const holder = clean(input.holder, 60);
  const status: AdminPhoneStatus = input.status === 'idle' || input.status === 'suspended' || input.status === 'canceled' ? input.status : 'active';
  const renewDate = normalizeDateField(input.renewDate, '续费提醒日期');
  const note = clean(input.note, 500);
  let deviceItemId: number | null = input.deviceItemId ? Number(input.deviceItemId) : null;
  let deviceLabel = clean(input.deviceLabel, 100);
  if (deviceItemId) {
    const dev = store.get<Row>('SELECT name FROM admin_items WHERE id = ?', [deviceItemId]);
    if (!dev) deviceItemId = null;
    else if (!deviceLabel) deviceLabel = String(dev.name ?? '');
  }
  const now = Date.now();

  if (input.id) {
    const existing = store.get<Row>('SELECT * FROM admin_phones WHERE id = ?', [input.id]);
    if (!existing) throw new Error('手机号记录不存在');
    const { fileId, fileName } = resolveFileName(store, input.fileId === undefined ? (existing.file_id as number | null) : input.fileId, String(existing.file_name ?? ''));
    store.run(
      `UPDATE admin_phones SET phone_number=?, label=?, carrier=?, region=?, plan_info=?, real_name=?, holder=?, device_item_id=?, device_label=?, status=?, renew_date=?, file_id=?, file_name=?, note=?, updated_at=? WHERE id=?`,
      [phoneNumber, label, carrier, region, planInfo, realName, holder, deviceItemId, deviceLabel, status, renewDate, fileId, fileName, note, now, input.id],
    );
    return listAdminPhones(store).find((x) => x.id === input.id)!;
  }

  const { fileId, fileName } = resolveFileName(store, input.fileId);
  store.run(
    `INSERT INTO admin_phones (phone_number, label, carrier, region, plan_info, real_name, holder, device_item_id, device_label, status, renew_date, file_id, file_name, note, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [phoneNumber, label, carrier, region, planInfo, realName, holder, deviceItemId, deviceLabel, status, renewDate, fileId, fileName, note, now, now],
  );
  const id = store.lastId();
  return listAdminPhones(store).find((x) => x.id === id)!;
}

export function deleteAdminPhone(store: Store, id: number) {
  store.transaction(() => {
    store.db.run('DELETE FROM admin_social_accounts WHERE phone_id = ?', [id]);
    store.db.run('DELETE FROM admin_phones WHERE id = ?', [id]);
  });
  store.touch();
}

export function saveAdminSocialAccount(store: Store, input: AdminSocialAccountInput): AdminSocialAccount {
  const phone = store.get<Row>('SELECT id, holder FROM admin_phones WHERE id = ?', [input.phoneId]);
  if (!phone) throw new Error('关联的手机号不存在');
  const platform = clean(input.platform, 40);
  if (!platform) throw new Error('请选择或填写社媒平台');
  const accountName = clean(input.accountName, 100);
  if (!accountName) throw new Error('账号名称不能为空');
  const handle = clean(input.handle, 100);
  const profileUrl = clean(input.profileUrl, 300);
  const brand = clean(input.brand, 80);
  const boundEmail = clean(input.boundEmail, 120);
  const operator = clean(input.operator, 60) || String(phone.holder ?? '');
  const st = input.status ?? 'active';
  const status: AdminSocialStatus = st === 'warming' || st === 'limited' || st === 'banned' || st === 'handover' ? st : 'active';
  const followers = clean(input.followers, 40);
  const vaultHint = clean(input.vaultHint, 120);
  const note = clean(input.note, 500);
  const now = Date.now();

  if (input.id) {
    const existing = store.get<Row>('SELECT id FROM admin_social_accounts WHERE id = ?', [input.id]);
    if (!existing) throw new Error('社媒账号记录不存在');
    store.run(
      `UPDATE admin_social_accounts SET phone_id=?, platform=?, account_name=?, handle=?, profile_url=?, brand=?, bound_email=?, operator=?, status=?, followers=?, vault_hint=?, note=?, updated_at=? WHERE id=?`,
      [input.phoneId, platform, accountName, handle, profileUrl, brand, boundEmail, operator, status, followers, vaultHint, note, now, input.id],
    );
    store.run('UPDATE admin_phones SET updated_at = ? WHERE id = ?', [now, input.phoneId]);
    const refreshed = listAdminPhones(store).find((p) => p.id === input.phoneId)!;
    return refreshed.accounts.find((a) => a.id === input.id)!;
  }

  store.run(
    `INSERT INTO admin_social_accounts (phone_id, platform, account_name, handle, profile_url, brand, bound_email, operator, status, followers, vault_hint, note, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [input.phoneId, platform, accountName, handle, profileUrl, brand, boundEmail, operator, status, followers, vaultHint, note, now, now],
  );
  const id = store.lastId();
  store.run('UPDATE admin_phones SET updated_at = ? WHERE id = ?', [now, input.phoneId]);
  const refreshed = listAdminPhones(store).find((p) => p.id === input.phoneId)!;
  return refreshed.accounts.find((a) => a.id === id)!;
}

export function deleteAdminSocialAccount(store: Store, id: number) {
  store.run('DELETE FROM admin_social_accounts WHERE id = ?', [id]);
}

export function listSocialAccountSuggestions(store: Store, platform?: string): { platform: string; accountName: string; handle: string; phoneNumber: string; brand: string }[] {
  const rows = platform?.trim()
    ? store.all<Row>(
        'SELECT a.platform, a.account_name, a.handle, a.brand, p.phone_number FROM admin_social_accounts a JOIN admin_phones p ON p.id = a.phone_id WHERE lower(a.platform) = lower(?) ORDER BY a.account_name',
        [platform.trim()],
      )
    : store.all<Row>(
        'SELECT a.platform, a.account_name, a.handle, a.brand, p.phone_number FROM admin_social_accounts a JOIN admin_phones p ON p.id = a.phone_id ORDER BY a.platform, a.account_name',
      );
  return rows.map((r) => ({
    platform: String(r.platform),
    accountName: String(r.account_name),
    handle: String(r.handle ?? ''),
    phoneNumber: String(r.phone_number ?? ''),
    brand: String(r.brand ?? ''),
  }));
}

// ------------------------------------------------------------------ Summary & Handover

export function adminSummary(store: Store): AdminSummary {
  const items = listAdminItems(store);
  const openLoanCount = Number(
    store.get<Row>("SELECT COUNT(*) AS n FROM admin_logs l JOIN admin_items i ON i.id = l.item_id WHERE l.action = 'checkout' AND i.mode = 'reusable' AND l.returned_qty < l.qty")?.n ?? 0,
  );
  const phoneCount = Number(store.get<Row>("SELECT COUNT(*) AS n FROM admin_phones WHERE status <> 'canceled'")?.n ?? 0);
  const socialCount = Number(store.get<Row>('SELECT COUNT(*) AS n FROM admin_social_accounts')?.n ?? 0);
  return {
    itemCount: items.length,
    lowStockCount: items.filter((i) => i.lowStock).length,
    openLoanCount,
    phoneCount,
    socialCount,
  };
}

export function listAdminPeople(store: Store): string[] {
  const set = new Set<string>();
  const add = (v: unknown) => {
    const s = String(v ?? '').trim();
    if (s && s !== '行政入库') set.add(s);
  };
  for (const r of store.all<Row>("SELECT DISTINCT person FROM admin_logs WHERE person <> ''")) add(r.person);
  for (const r of store.all<Row>("SELECT DISTINCT custodian FROM admin_items WHERE custodian <> ''")) add(r.custodian);
  for (const r of store.all<Row>("SELECT DISTINCT holder FROM admin_phones WHERE holder <> ''")) add(r.holder);
  for (const r of store.all<Row>("SELECT DISTINCT operator FROM admin_social_accounts WHERE operator <> ''")) add(r.operator);
  return [...set].sort((a, b) => a.localeCompare(b, 'zh'));
}

export function buildPersonHandover(store: Store, personInput: string): PersonHandover {
  const person = clean(personInput, 60);
  const pLow = person.toLowerCase();
  const openLoans = person ? listAdminLogs(store, { onlyOpenLoans: true, limit: 300 }).filter((l) => l.person.toLowerCase() === pLow) : [];
  const custodianItems = person ? listAdminItems(store).filter((i) => i.custodian.toLowerCase() === pLow) : [];
  const allPhones = listAdminPhones(store);
  const phones = person ? allPhones.filter((p) => p.holder.toLowerCase() === pLow) : [];
  const heldPhoneIds = new Set(phones.map((p) => p.id));
  const operatedAccounts: PersonHandover['operatedAccounts'] = [];
  if (person) {
    for (const p of allPhones) {
      for (const a of p.accounts) {
        if (a.operator.toLowerCase() === pLow && !heldPhoneIds.has(p.id)) {
          operatedAccounts.push({ ...a, phoneNumber: p.phoneNumber, phoneLabel: p.label, phoneHolder: p.holder });
        }
      }
    }
  }

  const lines: string[] = [`# 行政资产与社媒账号交接清单 — ${person || '未指定人员'}`, `生成日期：${ymd()}`, ''];
  lines.push(`## 一、未归还借用物料（${openLoans.length} 笔）`);
  if (!openLoans.length) lines.push('- 无未归还借用物料');
  for (const l of openLoans) {
    lines.push(`- [ ] **${l.itemName}**${l.itemCode ? `（${l.itemCode}）` : ''}：未还 ${l.remainingQty}${l.itemUnit}${l.dueDate ? ` · 应还日期 ${l.dueDate}` : ''}${l.purpose ? ` · 用途：${l.purpose}` : ''}`);
  }
  lines.push('');
  lines.push(`## 二、名下保管的工作手机号与绑定社媒账号（${phones.length} 张卡）`);
  if (!phones.length) lines.push('- 名下无保管的工作手机号');
  for (const p of phones) {
    lines.push(`- [ ] **${p.phoneNumber}**${p.label ? `（${p.label}）` : ''} · ${p.carrier || '未填运营商'} · ${ADMIN_PHONE_STATUS_LABEL[p.status]}${p.deviceLabel ? ` · 所在设备：${p.deviceLabel}` : ''}`);
    if (!p.accounts.length) {
      lines.push('  - 暂无登记的社媒账号');
    } else {
      for (const a of p.accounts) {
        lines.push(`  - [ ] 【${a.platform}】**${a.accountName}**${a.handle ? ` (${a.handle})` : ''}${a.brand ? ` · 品牌 ${a.brand}` : ''} · ${ADMIN_SOCIAL_STATUS_LABEL[a.status]}${a.boundEmail ? ` · 邮箱 ${a.boundEmail}` : ''}${a.vaultHint ? ` · 密码库：${a.vaultHint}` : ''}`);
      }
    }
  }
  if (operatedAccounts.length) {
    lines.push('');
    lines.push(`## 三、参与运营但手机卡由他人保管的社媒账号（${operatedAccounts.length} 个）`);
    for (const a of operatedAccounts) {
      lines.push(`- [ ] 【${a.platform}】**${a.accountName}**${a.handle ? ` (${a.handle})` : ''} · 绑定卡 ${a.phoneNumber}（保管人：${a.phoneHolder || '未填'}）· ${ADMIN_SOCIAL_STATUS_LABEL[a.status]}`);
    }
  }
  lines.push('');
  lines.push(`## ${operatedAccounts.length ? '四' : '三'}、作为默认责任人登记的物料/资产（${custodianItems.length} 项）`);
  if (!custodianItems.length) lines.push('- 无');
  for (const i of custodianItems) {
    lines.push(`- [ ] **${i.name}**${i.code ? `（${i.code}）` : ''} · ${i.category} · 在库 ${i.availableQty}/${i.totalQty}${i.unit}${i.location ? ` · 位置：${i.location}` : ''}`);
  }

  return { person, openLoans, custodianItems, phones, operatedAccounts, markdown: lines.join('\n') };
}
