import crypto from 'node:crypto';
import type { SqlValue } from 'sql.js';
import {
  ADMIN_ITEM_CATEGORIES, ADMIN_ITEM_STATUS_LABEL, ADMIN_LOG_ACTION_LABEL, ADMIN_PHONE_STATUS_LABEL,
  ADMIN_SOCIAL_PLATFORMS, ADMIN_SOCIAL_STATUS_LABEL, SAMPLE_STATUS_LABEL, formatAdminLogAction, normalizeSampleStatus,
  type AdminItemMode, type AdminItemStatus, type AdminLogAction, type AdminPhoneStatus,
  type AdminSocialStatus, type SampleStatus, type SealMeta, type SealMode,
} from './adminMeta';
import { daysBetween, isYmd, ymd } from './reminders';
import type { Store } from './store';

/**
 * v0.4.5+ Administrative Asset, Seal Stamping & Phone/Social Registry (行政台账).
 * - Physical supplies, exhibition kits & certificates/seals with check-out / return / restock / adjust / seal logs.
 * - Work phone numbers (SIM cards) bound to physical device assets + nested social media accounts.
 * - Per-person handover checklist & seal usage audit ledger export.
 */

export type { AdminItemMode, AdminItemStatus, AdminLogAction, AdminPhoneStatus, AdminSocialStatus, SampleStatus, SealMeta, SealMode };
export { ADMIN_ITEM_CATEGORIES, ADMIN_ITEM_STATUS_LABEL, ADMIN_LOG_ACTION_LABEL, ADMIN_PHONE_STATUS_LABEL, ADMIN_SOCIAL_PLATFORMS, ADMIN_SOCIAL_STATUS_LABEL, SAMPLE_STATUS_LABEL, formatAdminLogAction };

const SEAL_PIN_SALT = 'suku:admin-seal:v1:';
const MAX_SEAL_IMAGE_LEN = 2_800_000;

export function hashSealPin(pin: string): string {
  const cleanPin = String(pin ?? '').trim();
  if (!cleanPin) return '';
  return crypto.createHash('sha256').update(SEAL_PIN_SALT + cleanPin).digest('hex');
}

export function verifySealPin(hash: string, pin?: string): boolean {
  const h = String(hash ?? '').trim();
  if (!h) return true;
  const actual = hashSealPin(pin ?? '');
  if (!actual || actual.length !== h.length) return false;
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(h, 'hex'));
}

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
  supplier: string;
  unitPrice: string;
  sealImage: string;
  sealMm: number;
  hasSealPin: boolean;
  expireDate: string;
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
  supplier?: string;
  unitPrice?: string;
  sealImage?: string;
  sealMm?: number;
  /** undefined = keep existing on update; '' = clear PIN; non-empty = set/replace PIN. */
  sealPin?: string;
  expireDate?: string;
}

export interface AdminLog {
  id: number;
  itemId: number;
  itemName: string;
  itemCode: string;
  itemCategory: string;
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
  fileId: number | null;
  fileName: string;
  batchId: string;
  counterparty: string;
  trackingNo: string;
  sealMeta: SealMeta | null;
  sampleStatus: SampleStatus;
  followUpDate: string;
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
  fileId?: number | null;
  counterparty?: string;
  trackingNo?: string;
  sampleStatus?: SampleStatus;
  followUpDate?: string;
  batchId?: string;
}

export interface AdjustAdminItemInput {
  itemId: number;
  mode: 'set_stock' | 'loss' | 'writeoff_loan';
  newTotalQty?: number;
  newAvailableQty?: number;
  deltaQty?: number;
  closeLoanId?: number;
  person?: string;
  purpose?: string;
  note?: string;
  fileId?: number | null;
}

export interface RecordSealInput {
  itemId: number;
  mode: SealMode;
  person: string;
  department?: string;
  counterparty?: string;
  purpose: string;
  approver?: string;
  copies?: number;
  crossPage?: boolean;
  pages?: number[];
  sourceFileId?: number | null;
  sourceFileName?: string;
  outputSha256?: string;
  auditCode?: string;
  watermarkText?: string;
  extraSeals?: { id: number; name: string }[];
  fileId?: number | null;
  sealPin?: string;
  note?: string;
}

export interface BatchCheckoutInput {
  items: { itemId: number; qty: number }[];
  person: string;
  department?: string;
  purpose?: string;
  dueDate?: string;
  counterparty?: string;
  trackingNo?: string;
  fileId?: number | null;
  note?: string;
}

export interface BatchReturnInput {
  items: { logId: number; qty?: number }[];
  note?: string;
  fileId?: number | null;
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
  sealCount: number;
  sealUsageCount: number;
  expiringSoonCount: number;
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

function normalizeSealImage(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/.test(s)) {
    throw new Error('电子印章底图必须是 PNG 透明底图');
  }
  if (s.length > MAX_SEAL_IMAGE_LEN) {
    throw new Error('电子印章 PNG 图片过大，请裁剪或缩小到 2MB 以内');
  }
  return s;
}

function normalizeSealMm(raw: unknown, fallback = 42): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.max(15, Math.min(120, n)) * 10) / 10;
}

function parseSealMeta(raw: unknown): SealMeta | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  try {
    const o = JSON.parse(s);
    if (o && typeof o === 'object') return o as SealMeta;
  } catch {
    /* ignore malformed meta */
  }
  return null;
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
        supplier: String(r.supplier ?? ''),
        unitPrice: String(r.unit_price ?? ''),
        sealImage: String(r.seal_image ?? ''),
        sealMm: normalizeSealMm(r.seal_mm, 42),
        hasSealPin: !!String(r.seal_pin_hash ?? '').trim(),
        expireDate: String(r.expire_date ?? ''),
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
      [x.code, x.name, x.category, x.spec, x.location, x.custodian, x.supplier, x.unitPrice, x.note, ...x.linkedPhones.map((p) => `${p.phoneNumber} ${p.label}`)]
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
  const supplier = clean(input.supplier, 120);
  const unitPrice = clean(input.unitPrice, 80);
  const expireDateRaw = input.expireDate === undefined ? undefined : clean(input.expireDate, 20);
  if (expireDateRaw && !isYmd(expireDateRaw)) {
    throw new Error('到期/年检日期格式应为 YYYY-MM-DD');
  }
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
    const nextSealImage = input.sealImage === undefined ? String(existing.seal_image ?? '') : normalizeSealImage(input.sealImage);
    const nextSealMm = input.sealMm === undefined ? normalizeSealMm(existing.seal_mm, 42) : normalizeSealMm(input.sealMm, 42);
    const nextSealPinHash =
      input.sealPin === undefined ? String(existing.seal_pin_hash ?? '') : input.sealPin === '' ? '' : hashSealPin(input.sealPin);
    const nextExpireDate = expireDateRaw === undefined ? String(existing.expire_date ?? '') : expireDateRaw;
    store.run(
      `UPDATE admin_items SET code=?, name=?, category=?, mode=?, spec=?, unit=?, total_qty=?, available_qty=?, min_stock=?, location=?, custodian=?, status=?, file_id=?, file_name=?, note=?, supplier=?, unit_price=?, seal_image=?, seal_mm=?, seal_pin_hash=?, expire_date=?, updated_at=? WHERE id=?`,
      [code, name, category, mode, spec, unit, totalQty, nextAvail, minStock, location, custodian, status, fileId, fileName, note, supplier, unitPrice, nextSealImage, nextSealMm, nextSealPinHash, nextExpireDate, now, input.id],
    );
    return listAdminItems(store).find((x) => x.id === input.id)!;
  }

  const availableQty = input.availableQty !== undefined ? Math.max(0, Math.min(totalQty, Math.floor(Number(input.availableQty)))) : totalQty;
  const { fileId, fileName } = resolveFileName(store, input.fileId);
  const sealImage = input.sealImage ? normalizeSealImage(input.sealImage) : '';
  const sealMm = normalizeSealMm(input.sealMm, 42);
  const sealPinHash = input.sealPin ? hashSealPin(input.sealPin) : '';
  const expireDate = expireDateRaw ?? '';
  store.run(
    `INSERT INTO admin_items (code, name, category, mode, spec, unit, total_qty, available_qty, min_stock, location, custodian, status, file_id, file_name, note, supplier, unit_price, seal_image, seal_mm, seal_pin_hash, expire_date, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [code, name, category, mode, spec, unit, totalQty, availableQty, minStock, location, custodian, status, fileId, fileName, note, supplier, unitPrice, sealImage, sealMm, sealPinHash, expireDate, now, now],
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

export function listAdminLogs(
  store: Store,
  opts: {
    itemId?: number;
    person?: string;
    onlyOpenLoans?: boolean;
    action?: AdminLogAction;
    category?: string;
    batchId?: string;
    counterparty?: string;
    trackingNo?: string;
    q?: string;
    onlySamples?: boolean;
    limit?: number;
  } = {},
): AdminLog[] {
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
  if (opts.action) {
    where.push('l.action = ?');
    params.push(opts.action);
  }
  if (opts.category) {
    where.push('i.category = ?');
    params.push(opts.category);
  }
  if (opts.batchId) {
    where.push('l.batch_id = ?');
    params.push(opts.batchId);
  }
  if (opts.counterparty?.trim()) {
    where.push('lower(l.counterparty) LIKE ?');
    params.push(`%${opts.counterparty.trim().toLowerCase()}%`);
  }
  if (opts.trackingNo?.trim()) {
    where.push('lower(l.tracking_no) LIKE ?');
    params.push(`%${opts.trackingNo.trim().toLowerCase()}%`);
  }
  if (opts.onlySamples) {
    where.push("(l.counterparty <> '' OR l.tracking_no <> '' OR l.sample_status <> '')");
  }
  if (opts.q?.trim()) {
    const qq = `%${opts.q.trim().toLowerCase()}%`;
    where.push(
      '(lower(l.counterparty) LIKE ? OR lower(l.tracking_no) LIKE ? OR lower(l.person) LIKE ? OR lower(l.purpose) LIKE ? OR lower(l.note) LIKE ? OR lower(i.name) LIKE ? OR lower(i.code) LIKE ? OR lower(l.file_name) LIKE ?)',
    );
    params.push(qq, qq, qq, qq, qq, qq, qq, qq);
  }
  const sql = `SELECT l.*, i.name AS item_name, i.code AS item_code, i.category AS item_category, i.unit AS item_unit, i.mode AS item_mode, f.name AS live_fname
    FROM admin_logs l
    JOIN admin_items i ON i.id = l.item_id
    LEFT JOIN files f ON f.id = l.file_id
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
      itemCategory: String(r.item_category ?? ''),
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
      fileId: r.file_id === null || r.file_id === undefined ? null : Number(r.file_id),
      fileName: String(r.live_fname ?? r.file_name ?? ''),
      batchId: String(r.batch_id ?? ''),
      counterparty: String(r.counterparty ?? ''),
      trackingNo: String(r.tracking_no ?? ''),
      sealMeta: parseSealMeta(r.seal_meta),
      sampleStatus: normalizeSampleStatus(r.sample_status),
      followUpDate: String(r.follow_up_date ?? ''),
      createdAt: Number(r.created_at ?? 0),
    };
  });
}

function checkoutOneInTx(store: Store, input: CheckoutInput, now: number, batchId: string): number {
  const person = clean(input.person, 60);
  if (!person) throw new Error('请填写领用人姓名');
  const qty = Math.floor(Number(input.qty));
  if (!Number.isFinite(qty) || qty <= 0) throw new Error('领用数量必须大于 0');
  const item = store.get<Row>('SELECT * FROM admin_items WHERE id = ?', [input.itemId]);
  if (!item) throw new Error('物料不存在');
  if (item.status === 'retired') throw new Error(`「${String(item.name)}」已标记报废，无法领用`);
  const avail = Number(item.available_qty ?? 0);
  const unit = String(item.unit || '件');
  if (qty > avail) throw new Error(`「${String(item.name)}」当前在库仅剩 ${avail}${unit}，不足以领用 ${qty}${unit}`);
  const dueDate = normalizeDateField(input.dueDate, '预计归还日期');
  const sampleStatus = normalizeSampleStatus(input.sampleStatus);
  const followUpDate = normalizeDateField(input.followUpDate, '寄样跟进日');
  const { fileId, fileName } = resolveFileName(store, input.fileId);
  const nextAvail = avail - qty;
  // Never overwrite admin_items.custodian on temporary checkout: temporary borrowers are tracked on admin_logs.
  store.db.run('UPDATE admin_items SET available_qty = ?, updated_at = ? WHERE id = ?', [nextAvail, now, input.itemId]);
  store.db.run(
    `INSERT INTO admin_logs (item_id, action, qty, person, department, purpose, due_date, returned_qty, note, file_id, file_name, batch_id, counterparty, tracking_no, sample_status, follow_up_date, created_at)
     VALUES (?, 'checkout', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.itemId,
      qty,
      person,
      clean(input.department, 60),
      clean(input.purpose, 160),
      dueDate,
      clean(input.note, 300),
      fileId,
      fileName,
      clean(batchId, 60),
      clean(input.counterparty, 120),
      clean(input.trackingNo, 80),
      sampleStatus,
      followUpDate,
      now,
    ],
  );
  return store.lastId();
}

export function checkoutAdminItem(store: Store, input: CheckoutInput): { item: AdminItem; log: AdminLog } {
  const now = Date.now();
  let logId = 0;
  store.transaction(() => {
    logId = checkoutOneInTx(store, input, now, clean(input.batchId, 60));
  });
  store.touch();
  return {
    item: listAdminItems(store).find((x) => x.id === input.itemId)!,
    log: listAdminLogs(store, { itemId: input.itemId, limit: 50 }).find((x) => x.id === logId)!,
  };
}

function returnOneInTx(store: Store, logId: number, qtyInput: number | undefined, note: string, fileIdInput: number | null | undefined, now: number): { itemId: number } {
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
  const nextReturned = Number(row.returned_qty) + qty;
  const fullyReturned = nextReturned >= Number(row.qty);
  const nextAvail = Math.min(Number(row.total_qty), Number(row.available_qty) + qty);
  const itemId = Number(row.item_id);
  const { fileId, fileName } = resolveFileName(store, fileIdInput);
  store.db.run('UPDATE admin_logs SET returned_qty = ?, returned_at = ? WHERE id = ?', [nextReturned, fullyReturned ? now : null, logId]);
  store.db.run('UPDATE admin_items SET available_qty = ?, updated_at = ? WHERE id = ?', [nextAvail, now, itemId]);
  store.db.run(
    `INSERT INTO admin_logs (item_id, action, qty, person, department, purpose, due_date, returned_qty, note, file_id, file_name, batch_id, counterparty, created_at)
     VALUES (?, 'return', ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`,
    [
      itemId,
      qty,
      String(row.person ?? ''),
      String(row.department ?? ''),
      `归还：${String(row.purpose || '借用归还')}`,
      qty,
      clean(note, 300),
      fileId,
      fileName,
      String(row.batch_id ?? ''),
      String(row.counterparty ?? ''),
      now,
    ],
  );
  return { itemId };
}

export function returnAdminLoan(store: Store, logId: number, qtyInput?: number, note = '', opts: { fileId?: number | null } = {}): { item: AdminItem; log: AdminLog } {
  const now = Date.now();
  let itemId = 0;
  store.transaction(() => {
    itemId = returnOneInTx(store, logId, qtyInput, note, opts.fileId, now).itemId;
  });
  store.touch();
  return {
    item: listAdminItems(store).find((x) => x.id === itemId)!,
    log: listAdminLogs(store, { itemId, limit: 50 }).find((x) => x.id === logId)!,
  };
}

export function restockAdminItem(
  store: Store,
  itemId: number,
  qtyInput: number,
  person = '',
  note = '',
  opts: { fileId?: number | null; supplier?: string; unitPrice?: string } = {},
): AdminItem {
  const qty = Math.floor(Number(qtyInput));
  if (!Number.isFinite(qty) || qty <= 0) throw new Error('入库补货数量必须大于 0');
  const row = store.get<Row>('SELECT total_qty, available_qty, supplier, unit_price FROM admin_items WHERE id = ?', [itemId]);
  if (!row) throw new Error('物料不存在');
  const now = Date.now();
  const { fileId, fileName } = resolveFileName(store, opts.fileId);
  const nextSupplier = opts.supplier !== undefined && opts.supplier.trim() ? clean(opts.supplier, 120) : String(row.supplier ?? '');
  const nextPrice = opts.unitPrice !== undefined && opts.unitPrice.trim() ? clean(opts.unitPrice, 80) : String(row.unit_price ?? '');
  store.transaction(() => {
    store.db.run(
      'UPDATE admin_items SET total_qty = total_qty + ?, available_qty = available_qty + ?, supplier = ?, unit_price = ?, updated_at = ? WHERE id = ?',
      [qty, qty, nextSupplier, nextPrice, now, itemId],
    );
    store.db.run(
      `INSERT INTO admin_logs (item_id, action, qty, person, department, purpose, due_date, returned_qty, note, file_id, file_name, counterparty, created_at)
       VALUES (?, 'restock', ?, ?, '', '补货入库', '', 0, ?, ?, ?, ?, ?)`,
      [itemId, qty, clean(person, 60) || '行政入库', clean(note, 300), fileId, fileName, clean(opts.supplier, 120), now],
    );
  });
  store.touch();
  return listAdminItems(store).find((x) => x.id === itemId)!;
}

export function adjustAdminItem(store: Store, input: AdjustAdminItemInput): { item: AdminItem; log: AdminLog } {
  const item = store.get<Row>('SELECT * FROM admin_items WHERE id = ?', [input.itemId]);
  if (!item) throw new Error('物料不存在');
  const oldTotal = Math.max(0, Number(item.total_qty ?? 0));
  const oldAvail = Math.max(0, Number(item.available_qty ?? 0));
  const unit = String(item.unit || '件');
  const person = clean(input.person, 60) || '行政盘点';
  const now = Date.now();
  const { fileId, fileName } = resolveFileName(store, input.fileId);
  let logId = 0;

  store.transaction(() => {
    let nextTotal = oldTotal;
    let nextAvail = oldAvail;
    let loggedQty = 0;
    let purpose = clean(input.purpose, 160);

    if (input.mode === 'loss') {
      const qty = Math.floor(Number(input.deltaQty ?? 0));
      if (!Number.isFinite(qty) || qty <= 0) throw new Error('报损 / 核销数量必须大于 0');
      if (qty > oldAvail) throw new Error(`当前在库仅剩 ${oldAvail}${unit}，不能核销 ${qty}${unit}`);
      nextTotal = oldTotal - qty;
      nextAvail = oldAvail - qty;
      loggedQty = qty;
      if (!purpose) purpose = '在库盘亏 / 报损核销';
    } else if (input.mode === 'writeoff_loan') {
      if (!input.closeLoanId) throw new Error('请选择要核销的借出记录');
      const loan = store.get<Row>(
        "SELECT * FROM admin_logs WHERE id = ? AND item_id = ? AND action = 'checkout'",
        [input.closeLoanId, input.itemId],
      );
      if (!loan) throw new Error('找不到对应的借出记录');
      const remain = Math.max(0, Number(loan.qty) - Number(loan.returned_qty));
      if (remain <= 0) throw new Error('这条借出记录已经全部归还或核销');
      const qty = input.deltaQty === undefined ? remain : Math.floor(Number(input.deltaQty));
      if (!Number.isFinite(qty) || qty <= 0 || qty > remain) throw new Error(`核销数量应在 1~${remain} 之间`);
      if (oldTotal < qty) throw new Error(`资产总数小于要核销的数量 ${qty}`);
      const nextReturned = Number(loan.returned_qty) + qty;
      const fullyClosed = nextReturned >= Number(loan.qty);
      store.db.run('UPDATE admin_logs SET returned_qty = ?, returned_at = ? WHERE id = ?', [nextReturned, fullyClosed ? now : null, input.closeLoanId]);
      nextTotal = oldTotal - qty;
      nextAvail = Math.min(nextTotal, oldAvail);
      loggedQty = qty;
      if (!purpose) purpose = `外借转赠 / 报损平账（原借用人：${String(loan.person ?? '')}）`;
    } else {
      const targetTotal = Math.floor(Number(input.newTotalQty ?? oldTotal));
      if (!Number.isFinite(targetTotal) || targetTotal < 0) throw new Error('实盘总数不能为负数');
      const loaned = item.mode === 'reusable'
        ? Number(store.get<Row>("SELECT COALESCE(SUM(qty - returned_qty), 0) AS n FROM admin_logs WHERE item_id = ? AND action = 'checkout' AND returned_qty < qty", [input.itemId])?.n ?? 0)
        : 0;
      if (targetTotal < loaned) throw new Error(`当前仍有 ${loaned}${unit}在外借中，实盘总数不能低于 ${loaned}`);
      nextTotal = targetTotal;
      if (input.newAvailableQty !== undefined) {
        const av = Math.floor(Number(input.newAvailableQty));
        if (!Number.isFinite(av) || av < 0 || av > nextTotal) throw new Error(`在库可用数应在 0~${nextTotal} 之间`);
        nextAvail = av;
      } else {
        nextAvail = item.mode === 'reusable' ? nextTotal - loaned : Math.max(0, Math.min(nextTotal, oldAvail + (nextTotal - oldTotal)));
      }
      loggedQty = Math.abs(nextTotal - oldTotal) || Math.abs(nextAvail - oldAvail);
      if (!purpose) {
        if (nextTotal === oldTotal && nextAvail === oldAvail) purpose = '抽盘核对一致';
        else purpose = `盘点平账（总数 ${oldTotal} → ${nextTotal}${unit}，在库 ${oldAvail} → ${nextAvail}${unit}）`;
      }
    }

    store.db.run('UPDATE admin_items SET total_qty = ?, available_qty = ?, updated_at = ? WHERE id = ?', [nextTotal, nextAvail, now, input.itemId]);
    store.db.run(
      `INSERT INTO admin_logs (item_id, action, qty, person, department, purpose, due_date, returned_qty, note, file_id, file_name, created_at)
       VALUES (?, 'adjust', ?, ?, '', ?, '', 0, ?, ?, ?, ?)`,
      [input.itemId, loggedQty, person, purpose, clean(input.note, 300), fileId, fileName, now],
    );
    logId = store.lastId();
  });

  store.touch();
  return {
    item: listAdminItems(store).find((x) => x.id === input.itemId)!,
    log: listAdminLogs(store, { itemId: input.itemId, limit: 50 }).find((x) => x.id === logId)!,
  };
}

export function verifyAdminSealPin(store: Store, itemId: number, sealPin?: string): void {
  const item = store.get<Row>('SELECT seal_pin_hash FROM admin_items WHERE id = ?', [itemId]);
  if (!item) throw new Error('印章不存在');
  if (!verifySealPin(String(item.seal_pin_hash ?? ''), sealPin)) {
    throw new Error('印章用印口令不正确');
  }
}

export function recordSealUsage(store: Store, input: RecordSealInput): { item: AdminItem; log: AdminLog } {
  const person = clean(input.person, 60);
  if (!person) throw new Error('请填写用印申请人');
  const purpose = clean(input.purpose, 160);
  if (!purpose) throw new Error('请填写用印事由');
  const item = store.get<Row>('SELECT * FROM admin_items WHERE id = ?', [input.itemId]);
  if (!item) throw new Error('印章不存在');
  if (item.status === 'retired') throw new Error('该印章已标记停用/报废，无法用印');
  if (!verifySealPin(String(item.seal_pin_hash ?? ''), input.sealPin)) {
    throw new Error('印章用印口令不正确');
  }

  const copies = Math.max(1, Math.floor(Number(input.copies ?? 1)) || 1);
  const mode: SealMode = input.mode === 'digital' ? 'digital' : 'cabinet';
  const sealMeta: SealMeta = {
    mode,
    approver: clean(input.approver, 60) || undefined,
    copies,
    crossPage: !!input.crossPage,
    pages: input.pages?.filter((n) => Number.isInteger(n) && n > 0),
    sourceFileId: input.sourceFileId ?? undefined,
    sourceFileName: input.sourceFileName ? clean(input.sourceFileName, 160) : undefined,
    outputSha256: clean(input.outputSha256, 80) || undefined,
    auditCode: clean(input.auditCode, 40) || undefined,
    watermarkText: clean(input.watermarkText, 120) || undefined,
    extraSeals: input.extraSeals?.length ? input.extraSeals : undefined,
  };
  const { fileId, fileName } = resolveFileName(store, input.fileId);
  const now = Date.now();
  let logId = 0;

  store.transaction(() => {
    // Seal usage does NOT decrement available_qty so the physical seal stays in cabinet until checked out.
    store.db.run(
      `INSERT INTO admin_logs (item_id, action, qty, person, department, purpose, due_date, returned_qty, note, file_id, file_name, counterparty, seal_meta, created_at)
       VALUES (?, 'seal', ?, ?, ?, ?, '', 0, ?, ?, ?, ?, ?, ?)`,
      [
        input.itemId,
        copies,
        person,
        clean(input.department, 60),
        purpose,
        clean(input.note, 300),
        fileId,
        fileName,
        clean(input.counterparty, 120),
        JSON.stringify(sealMeta),
        now,
      ],
    );
    logId = store.lastId();
    store.db.run('UPDATE admin_items SET updated_at = ? WHERE id = ?', [now, input.itemId]);
  });

  store.touch();
  return {
    item: listAdminItems(store).find((x) => x.id === input.itemId)!,
    log: listAdminLogs(store, { itemId: input.itemId, limit: 50 }).find((x) => x.id === logId)!,
  };
}

export function batchCheckoutAdminItems(store: Store, input: BatchCheckoutInput): { batchId: string; logs: AdminLog[] } {
  const picks = (input.items ?? []).filter((x) => Number(x.itemId) > 0 && Math.floor(Number(x.qty)) > 0);
  if (!picks.length) throw new Error('请至少选择一件物料并填写领用数量');
  const person = clean(input.person, 60);
  if (!person) throw new Error('请填写领用人姓名');
  const now = Date.now();
  const batchId = `B-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const logIds: number[] = [];

  store.transaction(() => {
    for (const p of picks) {
      logIds.push(
        checkoutOneInTx(
          store,
          {
            itemId: p.itemId,
            qty: p.qty,
            person,
            department: input.department,
            purpose: input.purpose,
            dueDate: input.dueDate,
            counterparty: input.counterparty,
            trackingNo: input.trackingNo,
            fileId: input.fileId,
            note: input.note,
          },
          now,
          batchId,
        ),
      );
    }
  });
  store.touch();
  const idSet = new Set(logIds);
  return {
    batchId,
    logs: listAdminLogs(store, { batchId, limit: 200 }).filter((l) => idSet.has(l.id)),
  };
}

export function batchReturnAdminLoans(store: Store, input: BatchReturnInput): { returnedCount: number } {
  const picks = (input.items ?? []).filter((x) => Number(x.logId) > 0);
  if (!picks.length) throw new Error('没有需要归还的借出记录');
  const now = Date.now();
  store.transaction(() => {
    for (const p of picks) {
      returnOneInTx(store, p.logId, p.qty, input.note ?? '', input.fileId, now);
    }
  });
  store.touch();
  return { returnedCount: picks.length };
}

function fmtTimestamp(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function sealLedgerLogs(store: Store, opts: { itemId?: number } = {}): AdminLog[] {
  return listAdminLogs(store, { itemId: opts.itemId, limit: 500 }).filter(
    (l) => l.action === 'seal' || l.itemCategory === '证件印章',
  );
}

export function csvCell(v: unknown): string {
  const s = String(v ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvCell).join(','));
  }
  return `\uFEFF${lines.join('\n')}`;
}

export function verifySealFileHash(store: Store, sha256: string): AdminLog[] {
  const target = String(sha256 ?? '').trim().toLowerCase();
  if (!target) return [];
  return sealLedgerLogs(store).filter((l) => l.action === 'seal' && (l.sealMeta?.outputSha256 ?? '').toLowerCase() === target);
}

export function exportSealLedgerMarkdown(store: Store, opts: { itemId?: number } = {}): string {
  const all = sealLedgerLogs(store, opts);
  const lines = [
    `# 公章与证照用印 / 外带审计台账`,
    `导出时间：${ymd()} · 共 ${all.length} 条记录`,
    '',
    '| 时间 | 印章 / 证照 | 方式 | 申请人 | 对方单位 | 事由 / 批准人 | 份数 / 骑缝 | 防伪编号 | 关联留档文件 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const l of all) {
    const modeLabel = formatAdminLogAction(l.action, l.itemMode, l.sealMeta?.mode);
    const approverPart = l.sealMeta?.approver ? `${l.purpose || '—'}（批准：${l.sealMeta.approver}）` : l.purpose || '—';
    const copyPart =
      l.action === 'seal'
        ? `${l.sealMeta?.copies ?? l.qty} 份${l.sealMeta?.crossPage ? ' · 含骑缝' : ''}`
        : `${l.qty}${l.itemUnit}${l.dueDate ? ` · 应还 ${l.dueDate}` : ''}`;
    const sealNames = [l.itemName, ...(l.sealMeta?.extraSeals ?? []).map((x) => x.name)].join(' + ');
    const cell = (v: string) => (v || '—').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    lines.push(
      `| ${fmtTimestamp(l.createdAt)} | ${cell(sealNames)} | ${modeLabel} | ${cell(l.person)} | ${cell(l.counterparty)} | ${cell(approverPart)} | ${copyPart} | ${cell(l.sealMeta?.auditCode ?? '')} | ${cell(l.fileName)} |`,
    );
  }
  if (!all.length) lines.push('| — | 暂无记录 | — | — | — | — | — | — | — |');
  return lines.join('\n');
}

export function exportSealLedgerCsv(store: Store, opts: { itemId?: number } = {}): string {
  const all = sealLedgerLogs(store, opts);
  const headers = ['时间', '印章/证照', '方式', '申请人', '部门', '对方单位', '事由', '批准人', '份数', '含骑缝', '留档文件', '备注'];
  const rows = all.map((l) => [
    fmtTimestamp(l.createdAt),
    [l.itemName, ...(l.sealMeta?.extraSeals ?? []).map((x) => x.name)].join(' + '),
    formatAdminLogAction(l.action, l.itemMode, l.sealMeta?.mode),
    l.person,
    l.department,
    l.counterparty,
    l.purpose,
    l.sealMeta?.approver ?? '',
    l.action === 'seal' ? (l.sealMeta?.copies ?? l.qty) : l.qty,
    l.action === 'seal' ? (l.sealMeta?.crossPage ? '是' : '否') : '',
    l.fileName,
    [l.note, l.sealMeta?.auditCode ? `防伪:${l.sealMeta.auditCode}` : '', l.sealMeta?.watermarkText ? `水印:${l.sealMeta.watermarkText}` : ''].filter(Boolean).join(' · '),
  ]);
  return buildCsv(headers, rows);
}

export function exportAdminItemsCsv(store: Store): string {
  const items = listAdminItems(store);
  const headers = ['编号', '名称', '分类', '类型', '规格', '单位', '在库数', '总数', '借出未还', '预警线', '存放位置', '保管人', '到期/年检日', '供应商', '参考单价', '状态', '备注'];
  const rows = items.map((it) => [
    it.code,
    it.name,
    it.category,
    it.mode === 'reusable' ? '可借还' : '消耗品',
    it.spec,
    it.unit,
    it.availableQty,
    it.totalQty,
    it.openLoanQty,
    it.minStock,
    it.location,
    it.custodian,
    it.expireDate,
    it.supplier,
    it.unitPrice,
    ADMIN_ITEM_STATUS_LABEL[it.status],
    it.note,
  ]);
  return buildCsv(headers, rows);
}

// ------------------------------------------------------------------ Work Phones & Nested Social Accounts

export function listAdminPhones(store: Store, filter: { q?: string; status?: string; platform?: string; holder?: string } = {}): AdminPhone[] {
  const pubById = new Map<number, number>();
  for (const r of store.all<Row>('SELECT pm.account_id, COUNT(*) AS n FROM publish_meta pm JOIN publish_records p ON p.id = pm.publish_id WHERE pm.account_id IS NOT NULL GROUP BY pm.account_id')) {
    pubById.set(Number(r.account_id), Number(r.n ?? 0));
  }
  const pubRows = store.all<Row>("SELECT p.platform, p.account, COUNT(*) AS n FROM publish_records p LEFT JOIN publish_meta pm ON pm.publish_id = p.id WHERE pm.account_id IS NULL AND p.account <> '' GROUP BY lower(p.platform), lower(p.account)");
  const pubMap = new Map<string, number>();
  for (const r of pubRows) {
    pubMap.set(`${String(r.platform ?? '').toLowerCase()}::${String(r.account ?? '').toLowerCase()}`, Number(r.n ?? 0));
  }

  const accByPhone = new Map<number, AdminSocialAccount[]>();
  for (const r of store.all<Row>('SELECT * FROM admin_social_accounts ORDER BY id ASC')) {
    const id = Number(r.id);
    const phoneId = Number(r.phone_id);
    const platform = String(r.platform);
    const accountName = String(r.account_name);
    const handle = String(r.handle ?? '');
    const keyName = `${platform.toLowerCase()}::${accountName.toLowerCase()}`;
    const keyHandle = handle ? `${platform.toLowerCase()}::${handle.toLowerCase()}` : '';
    const publishCount = (pubById.get(id) ?? 0) + (pubMap.get(keyName) ?? 0) + (keyHandle && keyHandle !== keyName ? (pubMap.get(keyHandle) ?? 0) : 0);
    const st = String(r.status || 'active');
    const status: AdminSocialStatus = st === 'warming' || st === 'limited' || st === 'banned' || st === 'handover' ? st : 'active';
    const acc: AdminSocialAccount = {
      id,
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

export interface SocialAccountSuggestion {
  id: number;
  platform: string;
  accountName: string;
  handle: string;
  phoneNumber: string;
  brand: string;
  status: AdminSocialStatus;
  phoneStatus: AdminPhoneStatus;
  operator: string;
}

export function listSocialAccountSuggestions(store: Store, platform?: string): SocialAccountSuggestion[] {
  const rows = platform?.trim()
    ? store.all<Row>(
        'SELECT a.id, a.platform, a.account_name, a.handle, a.brand, a.status, a.operator, p.phone_number, p.status AS phone_status FROM admin_social_accounts a JOIN admin_phones p ON p.id = a.phone_id WHERE lower(a.platform) = lower(?) ORDER BY a.account_name',
        [platform.trim()],
      )
    : store.all<Row>(
        'SELECT a.id, a.platform, a.account_name, a.handle, a.brand, a.status, a.operator, p.phone_number, p.status AS phone_status FROM admin_social_accounts a JOIN admin_phones p ON p.id = a.phone_id ORDER BY a.platform, a.account_name',
      );
  return rows.map((r) => {
    const st = String(r.status || 'active');
    const pst = String(r.phone_status || 'active');
    return {
      id: Number(r.id),
      platform: String(r.platform),
      accountName: String(r.account_name),
      handle: String(r.handle ?? ''),
      phoneNumber: String(r.phone_number ?? ''),
      brand: String(r.brand ?? ''),
      status: st === 'warming' || st === 'limited' || st === 'banned' || st === 'handover' ? st : 'active',
      phoneStatus: pst === 'idle' || pst === 'suspended' || pst === 'canceled' ? pst : 'active',
      operator: String(r.operator ?? ''),
    };
  });
}

// ------------------------------------------------------------------ Summary & Handover

export function adminSummary(store: Store): AdminSummary {
  const items = listAdminItems(store);
  const openLoanCount = Number(
    store.get<Row>("SELECT COUNT(*) AS n FROM admin_logs l JOIN admin_items i ON i.id = l.item_id WHERE l.action = 'checkout' AND i.mode = 'reusable' AND l.returned_qty < l.qty")?.n ?? 0,
  );
  const phoneCount = Number(store.get<Row>("SELECT COUNT(*) AS n FROM admin_phones WHERE status <> 'canceled'")?.n ?? 0);
  const socialCount = Number(store.get<Row>('SELECT COUNT(*) AS n FROM admin_social_accounts')?.n ?? 0);
  const sealCount = items.filter((i) => i.category === '证件印章').length;
  const sealUsageCount = Number(store.get<Row>("SELECT COUNT(*) AS n FROM admin_logs WHERE action = 'seal'")?.n ?? 0);
  const today = ymd();
  const expiringSoonCount = items.filter((i) => i.status !== 'retired' && !!i.expireDate && daysBetween(today, i.expireDate) <= 30).length;
  return {
    itemCount: items.length,
    lowStockCount: items.filter((i) => i.lowStock).length,
    openLoanCount,
    phoneCount,
    socialCount,
    sealCount,
    sealUsageCount,
    expiringSoonCount,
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

export function updateAdminLogSample(
  store: Store,
  logId: number,
  patch: { sampleStatus?: SampleStatus; followUpDate?: string; trackingNo?: string; counterparty?: string; note?: string },
): AdminLog {
  const existing = store.get<Row>('SELECT id FROM admin_logs WHERE id = ?', [logId]);
  if (!existing) throw new Error('领用/寄样记录不存在');
  const sets: string[] = [];
  const params: SqlValue[] = [];
  if (patch.sampleStatus !== undefined) {
    sets.push('sample_status = ?');
    params.push(normalizeSampleStatus(patch.sampleStatus));
  }
  if (patch.followUpDate !== undefined) {
    sets.push('follow_up_date = ?');
    params.push(normalizeDateField(patch.followUpDate, '寄样跟进日'));
  }
  if (patch.trackingNo !== undefined) {
    sets.push('tracking_no = ?');
    params.push(clean(patch.trackingNo, 80));
  }
  if (patch.counterparty !== undefined) {
    sets.push('counterparty = ?');
    params.push(clean(patch.counterparty, 120));
  }
  if (patch.note !== undefined) {
    sets.push('note = ?');
    params.push(clean(patch.note, 300));
  }
  if (sets.length) {
    params.push(logId);
    store.run(`UPDATE admin_logs SET ${sets.join(', ')} WHERE id = ?`, params);
  }
  const updated = listAdminLogs(store, { limit: 500 }).find((l) => l.id === logId);
  if (!updated) throw new Error('读取更新后的记录失败');
  return updated;
}

export interface CounterpartyDossier {
  name: string;
  sampleLogs: AdminLog[];
  sealLogs: AdminLog[];
  files: { id: number; name: string; path: string; kind: string; mtime: number }[];
  publishRecords: { id: number; platform: string; account: string; brand: string; date: string; status: string; fileId: number | null; fileName: string; note: string }[];
  activeSampleCount: number;
  lastActivityAt: number;
}

export function listCounterpartyDossiers(store: Store, q?: string): CounterpartyDossier[] {
  const allLogs = listAdminLogs(store, { limit: 500 });
  const byKey = new Map<string, { name: string; sampleLogs: AdminLog[]; sealLogs: AdminLog[]; lastAt: number }>();
  for (const l of allLogs) {
    const cp = l.counterparty.trim();
    if (!cp) continue;
    const key = cp.toLowerCase();
    let g = byKey.get(key);
    if (!g) {
      g = { name: cp, sampleLogs: [], sealLogs: [], lastAt: 0 };
      byKey.set(key, g);
    }
    if (l.action === 'seal') g.sealLogs.push(l);
    else g.sampleLogs.push(l);
    if (l.createdAt > g.lastAt) g.lastAt = l.createdAt;
  }
  if (!byKey.size) return [];

  const fvRows = store.all<Row>(
    `SELECT fv.file_id, lower(trim(fv.value)) AS val, f.name, f.path, f.kind, f.mtime
     FROM field_values fv
     JOIN fields fd ON fd.id = fv.field_id
     JOIN files f ON f.id = fv.file_id
     WHERE fd.name IN ('客户', '对方', '收件方', '达人', '订单号', '快递单号') AND trim(COALESCE(fv.value, '')) <> ''`,
  );
  const pubRows = store.all<Row>(
    "SELECT p.id, p.file_id, p.file_name, p.platform, p.account, COALESCE(pm.brand, '') AS brand, p.publish_date, p.status, p.note FROM publish_records p LEFT JOIN publish_meta pm ON pm.publish_id = p.id ORDER BY p.id DESC",
  );

  const fileMeta = new Map<number, { id: number; name: string; path: string; kind: string; mtime: number }>();
  for (const r of store.all<Row>('SELECT id, name, path, kind, mtime FROM files')) {
    fileMeta.set(Number(r.id), {
      id: Number(r.id),
      name: String(r.name ?? ''),
      path: String(r.path ?? ''),
      kind: String(r.kind ?? ''),
      mtime: Number(r.mtime ?? 0),
    });
  }

  let out: CounterpartyDossier[] = [];
  for (const [key, g] of byKey.entries()) {
    const fileMap = new Map<number, { id: number; name: string; path: string; kind: string; mtime: number }>();
    const trackSet = new Set<string>();
    for (const l of [...g.sampleLogs, ...g.sealLogs]) {
      if (l.fileId && fileMeta.has(l.fileId)) fileMap.set(l.fileId, fileMeta.get(l.fileId)!);
      const t = l.trackingNo.trim().toLowerCase();
      if (t) trackSet.add(t);
    }
    for (const fv of fvRows) {
      const val = String(fv.val ?? '');
      if (!val) continue;
      if (val.includes(key) || trackSet.has(val)) {
        const fid = Number(fv.file_id);
        fileMap.set(fid, {
          id: fid,
          name: String(fv.name ?? ''),
          path: String(fv.path ?? ''),
          kind: String(fv.kind ?? ''),
          mtime: Number(fv.mtime ?? 0),
        });
      }
    }
    const publishRecords: CounterpartyDossier['publishRecords'] = [];
    for (const pr of pubRows) {
      const fid = pr.file_id === null || pr.file_id === undefined ? null : Number(pr.file_id);
      const textHit = `${String(pr.note ?? '')} ${String(pr.account ?? '')} ${String(pr.brand ?? '')} ${String(pr.file_name ?? '')}`.toLowerCase();
      if ((fid && fileMap.has(fid)) || textHit.includes(key)) {
        publishRecords.push({
          id: Number(pr.id),
          platform: String(pr.platform ?? ''),
          account: String(pr.account ?? ''),
          brand: String(pr.brand ?? ''),
          date: String(pr.publish_date ?? ''),
          status: String(pr.status ?? ''),
          fileId: fid,
          fileName: String(pr.file_name ?? ''),
          note: String(pr.note ?? ''),
        });
      }
    }
    const activeSampleCount = g.sampleLogs.filter(
      (l) => l.action === 'checkout' && (l.sampleStatus === 'shipped' || l.sampleStatus === 'delivered' || l.sampleStatus === 'awaiting_content'),
    ).length;
    out.push({
      name: g.name,
      sampleLogs: g.sampleLogs,
      sealLogs: g.sealLogs,
      files: [...fileMap.values()],
      publishRecords,
      activeSampleCount,
      lastActivityAt: g.lastAt,
    });
  }

  const qq = clean(q).toLowerCase();
  if (qq) {
    out = out.filter((d) =>
      [
        d.name,
        ...d.sampleLogs.map((l) => `${l.itemName} ${l.trackingNo} ${l.person} ${l.purpose} ${l.note}`),
        ...d.sealLogs.map((l) => `${l.itemName} ${l.purpose} ${l.sealMeta?.auditCode ?? ''}`),
        ...d.files.map((f) => f.name),
        ...d.publishRecords.map((p) => `${p.platform} ${p.account} ${p.brand} ${p.note}`),
      ]
        .join(' ')
        .toLowerCase()
        .includes(qq),
    );
  }
  return out.sort((a, b) => b.activeSampleCount - a.activeSampleCount || b.lastActivityAt - a.lastActivityAt || a.name.localeCompare(b.name, 'zh'));
}

export function exportAdminPhonesCsv(
  store: Store,
  filter: { q?: string; status?: string; platform?: string; holder?: string } = {},
): string {
  const phones = listAdminPhones(store, filter);
  const headers = [
    '手机号', '卡别名', '运营商', '地区', '状态', '保管人', '所在设备', '续费日',
    '社媒平台', '社媒账号', 'Handle', '品牌', '运营人', '账号状态', '粉丝数', '累计排期数', '绑定邮箱', '备注',
  ];
  const rows: unknown[][] = [];
  for (const p of phones) {
    const phoneStatus = ADMIN_PHONE_STATUS_LABEL[p.status] ?? p.status;
    if (!p.accounts.length) {
      rows.push([
        p.phoneNumber, p.label, p.carrier, p.region, phoneStatus, p.holder, p.deviceLabel, p.renewDate,
        '', '', '', '', '', '', '', 0, '', p.note,
      ]);
      continue;
    }
    for (const a of p.accounts) {
      rows.push([
        p.phoneNumber, p.label, p.carrier, p.region, phoneStatus, p.holder, p.deviceLabel, p.renewDate,
        a.platform, a.accountName, a.handle, a.brand, a.operator, ADMIN_SOCIAL_STATUS_LABEL[a.status] ?? a.status,
        a.followers, a.publishCount, a.boundEmail, a.note || p.note,
      ]);
    }
  }
  return buildCsv(headers, rows);
}
