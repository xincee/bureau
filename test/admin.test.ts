import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  adjustAdminItem, adminSummary, batchCheckoutAdminItems, batchReturnAdminLoans, buildPersonHandover,
  checkoutAdminItem, deleteAdminItem, deleteAdminPhone, exportSealLedgerMarkdown,
  listAdminItems, listAdminLogs, listAdminPeople, listAdminPhones, listSocialAccountSuggestions,
  recordSealUsage, restockAdminItem, returnAdminLoan, saveAdminItem, saveAdminPhone, saveAdminSocialAccount,
} from '../src/core/admin';
import { savePublish } from '../src/core/publish';
import { listReminders } from '../src/core/reminders';
import { Store } from '../src/core/store';
import { tmpDir, WASM } from './helpers';

async function makeStoreWithFile() {
  const dir = tmpDir();
  const fp = path.join(dir, '购机合同与SIM实名.pdf');
  fs.writeFileSync(fp, 'dummy contract');
  const s = await Store.open(path.join(dir, 'suku.db'), WASM);
  const root = s.addRoot(dir, 'readonly', 'off');
  s.run(
    "INSERT INTO files (root_id, path, rel_path, name, ext, kind, size, mtime, status, added_at) VALUES (?,?,?,?,?,?,?,?, 'active', ?)",
    [root.id, fp, '购机合同与SIM实名.pdf', '购机合同与SIM实名.pdf', 'pdf', 'doc', 14, 1000, 1000],
  );
  const fileId = s.lastId();
  return { s, fileId };
}

describe('admin supplies check-out & phone/social registry', () => {
  it('handles reusable checkout, partial/full return, guards, consumable restock & lowStock', async () => {
    const { s, fileId } = await makeStoreWithFile();
    const cam = saveAdminItem(s, {
      code: 'DEV-01', name: '索尼 A7M4 相机', category: '拍摄器材', mode: 'reusable',
      unit: '台', totalQty: 2, minStock: 1, location: '器材柜 A1', custodian: '小陈', fileId,
    });
    const brochure = saveAdminItem(s, {
      code: 'MAT-09', name: '2026 轮毂画册', category: '宣传物料', mode: 'consumable',
      unit: '本', totalQty: 30, minStock: 15, location: '前台货架',
    });

    expect(cam.availableQty).toBe(2);
    expect(cam.lowStock).toBe(false);

    // Partial checkout 2 units, then fail on 3rd
    const c1 = checkoutAdminItem(s, { itemId: cam.id, qty: 2, person: '李拍摄', department: '内容组', purpose: '新品拍摄', dueDate: '2026-12-20' });
    expect(c1.item.availableQty).toBe(0);
    expect(c1.item.openLoanQty).toBe(2);
    expect(c1.item.lowStock).toBe(true);
    expect(() => checkoutAdminItem(s, { itemId: cam.id, qty: 1, person: '王剪辑' })).toThrow(/不足/);

    // Cannot reduce totalQty below active loaned qty
    expect(() => saveAdminItem(s, { id: cam.id, name: cam.name, totalQty: 1 })).toThrow(/未归还/);

    // Reminders automatically include unreturned due loan
    const rems1 = listReminders(s, '2026-12-19');
    expect(rems1.some((r) => r.key.startsWith(`admin-loan:${c1.log.id}:`) && r.title.includes('索尼 A7M4 相机') && r.title.includes('未还 2台'))).toBe(true);

    // Partial return 1, then full return 1
    const r1 = returnAdminLoan(s, c1.log.id, 1, '主机先回');
    expect(r1.item.availableQty).toBe(1);
    expect(r1.log.remainingQty).toBe(1);
    const r2 = returnAdminLoan(s, c1.log.id, 1, '镜头归还');
    expect(r2.item.availableQty).toBe(2);
    expect(r2.log.remainingQty).toBe(0);
    expect(r2.log.returnedAt).not.toBeNull();
    expect(() => returnAdminLoan(s, c1.log.id, 1)).toThrow(/已经全部归还/);

    // Once fully returned, loan reminder clears automatically
    const rems2 = listReminders(s, '2026-12-19');
    expect(rems2.some((r) => r.key.startsWith(`admin-loan:${c1.log.id}:`))).toBe(false);

    // Consumable checkout cannot be returned; restock increases total and clears lowStock
    const cMat = checkoutAdminItem(s, { itemId: brochure.id, qty: 20, person: '展会组' });
    expect(cMat.item.availableQty).toBe(10);
    expect(cMat.item.lowStock).toBe(true);
    expect(() => returnAdminLoan(s, cMat.log.id, 5)).toThrow(/支持办理归还/);

    const restocked = restockAdminItem(s, brochure.id, 25, '行政采买', '新印一批');
    expect(restocked.totalQty).toBe(55);
    expect(restocked.availableQty).toBe(35);
    expect(restocked.lowStock).toBe(false);

    expect(listAdminLogs(s, { itemId: cam.id }).length).toBe(3); // 1 checkout + 2 returns
    expect(adminSummary(s)).toEqual({ itemCount: 2, lowStockCount: 0, openLoanCount: 0, phoneCount: 0, socialCount: 0, sealCount: 0, sealUsageCount: 0 });
    s.close();
  });

  it('links work phones to devices, nests multiple social accounts, syncs publish counts & builds handover checklist', async () => {
    const { s, fileId } = await makeStoreWithFile();
    const dev = saveAdminItem(s, { code: 'SJ-02', name: 'iPhone 15 美版 #2', category: '工作手机', mode: 'reusable', unit: '台', totalQty: 1 });
    checkoutAdminItem(s, { itemId: dev.id, qty: 1, person: '张运营', purpose: 'TikTok & IG 矩阵', dueDate: '2026-12-30' });

    const phone = saveAdminPhone(s, {
      phoneNumber: '138-0013-8801', label: '北美主号', carrier: '中国移动', region: '中国大陆',
      planInfo: '39元保号+国际短信', realName: '公司对公', holder: '张运营',
      deviceItemId: dev.id, status: 'active', renewDate: '2026-12-28', fileId,
    });
    expect(phone.deviceLabel).toBe('SJ-02 · iPhone 15 美版 #2');

    // Device item now shows linked phone
    const reloadedDev = listAdminItems(s).find((x) => x.id === dev.id)!;
    expect(reloadedDev.linkedPhones).toEqual([{ id: phone.id, phoneNumber: '138-0013-8801', label: '北美主号' }]);

    // Nest multiple social accounts under one phone number
    saveAdminSocialAccount(s, {
      phoneId: phone.id, platform: 'TikTok', accountName: 'KS ROCK Offroad', handle: '@ksrock_offroad',
      brand: 'KS ROCK', boundEmail: 'tt@ksrock.example', status: 'active', followers: '28k', vaultHint: 'TikTok-KSROCK主号',
    });
    saveAdminSocialAccount(s, {
      phoneId: phone.id, platform: 'Instagram', accountName: 'KS ROCK Global', handle: '@ksrock.global',
      brand: 'KS ROCK', operator: '李美编', status: 'warming', vaultHint: 'IG-KSROCK',
    });
    saveAdminSocialAccount(s, {
      phoneId: phone.id, platform: 'YouTube', accountName: 'Rayone Lab', handle: '@rayonelab',
      brand: 'RAYONE', operator: '张运营', status: 'active',
    });

    // Add a publish record matching @ksrock_offroad on TikTok
    savePublish(s, { fileId: null, platform: 'TikTok', account: '@ksrock_offroad', status: '待发', date: '2026-12-10' });

    const phones = listAdminPhones(s, { q: 'ksrock' });
    expect(phones).toHaveLength(1);
    expect(phones[0].accounts).toHaveLength(3);
    expect(phones[0].accounts.find((a) => a.platform === 'TikTok')?.publishCount).toBe(1);
    expect(phones[0].accounts.find((a) => a.platform === 'Instagram')?.operator).toBe('李美编');

    // Autocomplete suggestions for SocialView
    const sug = listSocialAccountSuggestions(s, 'TikTok');
    expect(sug.map((x) => x.handle)).toContain('@ksrock_offroad');

    // Phone renewal reminder surfaces automatically
    expect(listReminders(s, '2026-12-20').some((r) => r.key.startsWith(`admin-phone:${phone.id}:`) && r.title.includes('138-0013-8801'))).toBe(true);

    // People & Handover checklist (sorted alphabetically/pinyin via localeCompare('zh'))
    expect(listAdminPeople(s)).toEqual(['李美编', '张运营']);
    const handoverHolder = buildPersonHandover(s, '张运营');
    expect(handoverHolder.openLoans).toHaveLength(1);
    expect(handoverHolder.phones).toHaveLength(1);
    expect(handoverHolder.phones[0].accounts).toHaveLength(3);
    expect(handoverHolder.markdown).toContain('138-0013-8801');
    expect(handoverHolder.markdown).toContain('@ksrock_offroad');
    expect(handoverHolder.markdown).toContain('iPhone 15 美版 #2');

    const handoverOperator = buildPersonHandover(s, '李美编');
    expect(handoverOperator.phones).toHaveLength(0);
    expect(handoverOperator.operatedAccounts).toHaveLength(1);
    expect(handoverOperator.operatedAccounts[0].phoneHolder).toBe('张运营');

    // Deleting linked file keeps fileName cleanly
    s.deleteFileRecords([fileId]);
    const phoneAfterFileDelete = listAdminPhones(s)[0];
    expect(phoneAfterFileDelete.fileId).toBeNull();
    expect(phoneAfterFileDelete.fileName).toBe('购机合同与SIM实名.pdf');

    // Deleting device unlinks cleanly while preserving deviceLabel on phone; deleting phone cascades social accounts
    deleteAdminItem(s, dev.id);
    expect(listAdminPhones(s)[0].deviceItemId).toBeNull();
    deleteAdminPhone(s, phone.id);
    expect(adminSummary(s)).toEqual({ itemCount: 0, lowStockCount: 0, openLoanCount: 0, phoneCount: 0, socialCount: 0, sealCount: 0, sealUsageCount: 0 });
    s.close();
  });

  it('fixes custodian overwrite, handles stock adjust / loan writeoff / batch kit / seal usage & PIN / legacy v0.4.5 migration', async () => {
    const { s, fileId } = await makeStoreWithFile();

    // 1. Checkout MUST NOT overwrite empty custodian
    const cam = saveAdminItem(s, { name: '公共索尼相机', category: '拍摄器材', mode: 'reusable', totalQty: 3 });
    expect(cam.custodian).toBe('');
    checkoutAdminItem(s, { itemId: cam.id, qty: 1, person: '临时借用人', counterparty: '达人A', trackingNo: 'SF123456', fileId });
    expect(listAdminItems(s).find((x) => x.id === cam.id)!.custodian).toBe('');
    const cLogs = listAdminLogs(s, { itemId: cam.id });
    expect(cLogs[0].counterparty).toBe('达人A');
    expect(cLogs[0].trackingNo).toBe('SF123456');
    expect(cLogs[0].fileId).toBe(fileId);

    // 2. Supplier/unitPrice + adjust loss + writeoff_loan + set_stock
    const flyer = saveAdminItem(s, {
      name: '2026 英文折页', category: '宣传物料', mode: 'consumable', unit: '份', totalQty: 100,
      supplier: '顺达印务', unitPrice: '¥2.5/份 · MOQ 500',
    });
    expect(flyer.supplier).toBe('顺达印务');
    expect(flyer.unitPrice).toBe('¥2.5/份 · MOQ 500');

    const lossAdj = adjustAdminItem(s, { itemId: flyer.id, mode: 'loss', deltaQty: 10, purpose: '受潮报损', fileId });
    expect(lossAdj.item.totalQty).toBe(90);
    expect(lossAdj.item.availableQty).toBe(90);
    expect(lossAdj.log.action).toBe('adjust');

    const camLoans = listAdminLogs(s, { itemId: cam.id, onlyOpenLoans: true });
    const woAdj = adjustAdminItem(s, { itemId: cam.id, mode: 'writeoff_loan', closeLoanId: camLoans[0].id, deltaQty: 1, purpose: '达人测评转赠' });
    expect(woAdj.item.totalQty).toBe(2);
    expect(woAdj.item.availableQty).toBe(2);
    expect(woAdj.item.openLoanQty).toBe(0);

    // 3. Batch checkout & batch return
    const batch = batchCheckoutAdminItems(s, {
      items: [{ itemId: cam.id, qty: 1 }, { itemId: flyer.id, qty: 20 }],
      person: '展会王', department: '市场部', purpose: '春季广交会',
    });
    expect(batch.batchId).toMatch(/^B-/);
    expect(batch.logs).toHaveLength(2);
    const camLoanInBatch = batch.logs.find((l) => l.itemId === cam.id)!;
    batchReturnAdminLoans(s, { items: [{ logId: camLoanInBatch.id }], note: '展会回仓' });
    expect(listAdminItems(s).find((x) => x.id === cam.id)!.availableQty).toBe(2);

    // 4. Seal item + PNG + PIN protection + cabinet & digital seal usage + Markdown ledger
    const sealPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const seal = saveAdminItem(s, {
      code: 'YZ-01', name: '公司公章', category: '证件印章', mode: 'reusable', unit: '枚', totalQty: 1,
      custodian: '刘行政', location: '保险柜1格', sealImage: sealPng, sealMm: 42, sealPin: '8888',
    });
    expect(seal.hasSealPin).toBe(true);
    expect(() => recordSealUsage(s, { itemId: seal.id, mode: 'cabinet', person: '小张', purpose: '盖合同', sealPin: 'wrong' })).toThrow(/口令不正确/);

    const u1 = recordSealUsage(s, {
      itemId: seal.id, mode: 'cabinet', person: '小张', counterparty: '沙特贸易', purpose: '年度经销协议',
      approver: '王总', copies: 3, crossPage: true, sealPin: '8888', fileId,
    });
    expect(u1.item.availableQty).toBe(1); // Does NOT decrement stock
    expect(u1.log.action).toBe('seal');
    expect(u1.log.sealMeta?.approver).toBe('王总');

    const md = exportSealLedgerMarkdown(s);
    expect(md).toContain('公司公章');
    expect(md).toContain('在柜用印');
    expect(md).toContain('沙特贸易');
    expect(md).toContain('购机合同与SIM实名.pdf');

    // 5. attachDerivedVersion & deleteFileRecords clearing admin_logs.file_id cleanly
    const f2Path = path.join(path.dirname(s.getFile(fileId)!.path), '购机合同与SIM实名-已盖章.pdf');
    fs.writeFileSync(f2Path, 'stamped');
    s.run(
      "INSERT INTO files (root_id, path, rel_path, name, ext, kind, size, mtime, status, added_at) VALUES (?,?,?,?,?,?,?,?, 'active', ?)",
      [s.listRoots()[0].id, f2Path, '购机合同与SIM实名-已盖章.pdf', '购机合同与SIM实名-已盖章.pdf', 'pdf', 'doc', 7, 2000, 2000],
    );
    const derivedId = s.lastId();
    const grp = s.attachDerivedVersion(fileId, derivedId, '已盖章', '合同用印');
    expect(grp.members).toHaveLength(2);
    expect(grp.currentFileId).toBe(derivedId);

    s.deleteFileRecords([fileId]);
    const logAfterDel = listAdminLogs(s, { itemId: seal.id })[0];
    expect(logAfterDel.fileId).toBeNull();
    expect(logAfterDel.fileName).toBe('购机合同与SIM实名.pdf');
    s.close();

    // 6. Verify legacy v0.4.5 DB without new columns upgrades cleanly
    const upgDir = tmpDir();
    const upgDb = path.join(upgDir, 'legacy.db');
    const leg = await Store.open(upgDb, WASM);
    leg.db.exec('DROP TABLE IF EXISTS admin_logs; DROP TABLE IF EXISTS admin_items;');
    leg.db.exec(`
      CREATE TABLE admin_items (id INTEGER PRIMARY KEY, code TEXT DEFAULT '', name TEXT NOT NULL, category TEXT NOT NULL DEFAULT '办公耗材', mode TEXT NOT NULL DEFAULT 'reusable', spec TEXT DEFAULT '', unit TEXT DEFAULT '件', total_qty INTEGER NOT NULL DEFAULT 1, available_qty INTEGER NOT NULL DEFAULT 1, min_stock INTEGER DEFAULT 0, location TEXT DEFAULT '', custodian TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'normal', file_id INTEGER, file_name TEXT DEFAULT '', note TEXT DEFAULT '', created_at INTEGER, updated_at INTEGER);
      CREATE TABLE admin_logs (id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL, action TEXT NOT NULL, qty INTEGER NOT NULL, person TEXT NOT NULL DEFAULT '', department TEXT DEFAULT '', purpose TEXT DEFAULT '', due_date TEXT DEFAULT '', returned_qty INTEGER NOT NULL DEFAULT 0, returned_at INTEGER, note TEXT DEFAULT '', created_at INTEGER);
    `);
    leg.dirty = true;
    leg.close();

    const upgraded = await Store.open(upgDb, WASM);
    const s2 = saveAdminItem(upgraded, { name: '升级后印章', category: '证件印章', sealImage: sealPng, supplier: '刻章厂' });
    expect(s2.sealImage).toBe(sealPng);
    expect(s2.supplier).toBe('刻章厂');
    upgraded.close();
  });
});
