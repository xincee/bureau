import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/core/store';
import { saveAdminItem } from '../src/core/admin';
import { scanRoot } from '../src/core/indexer';
import {
  addDays, addReminder, computeReminders, currentThreshold, dashboardReminders, daysBetween, deleteReminder, listReminders, loadStates, markDone, markNotified,
  pendingNotifications, reminderText, remindersForFile, reopen, snooze, type ReminderSource,
} from '../src/core/reminders';
import { makeTree, tmpDir, WASM } from './helpers';

const src = (over: Partial<ReminderSource> = {}): ReminderSource => ({
  key: 'k1', fileId: 1, fileName: '合同.pdf', fieldId: 9, fieldName: '到期日', reminderId: null, title: '到期日：合同.pdf', dueDate: '2027-01-15',
  remindDays: [30, 7, 1], note: '', ...over,
});

describe('date math', () => {
  it('counts calendar days across DST, month and year ends', () => {
    expect(daysBetween('2026-12-03', '2027-01-15')).toBe(43);
    expect(daysBetween('2027-03-27', '2027-03-29')).toBe(2);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });
  it('threshold = smallest configured day count reached; 0 on/after the date', () => {
    expect(currentThreshold(43, [30, 7, 1])).toBeNull();
    expect(currentThreshold(30, [30, 7, 1])).toBe(30);
    expect(currentThreshold(8, [30, 7, 1])).toBe(30);
    expect(currentThreshold(7, [30, 7, 1])).toBe(7);
    expect(currentThreshold(1, [30, 7, 1])).toBe(1);
    expect(currentThreshold(0, [30, 7, 1])).toBe(0);
    expect(currentThreshold(-3, [])).toBe(0);
  });
});

describe('reminder computation', () => {
  it('status by date and state; sorting puts overdue first', () => {
    const items = computeReminders(
      [src({ key: 'a', dueDate: '2027-02-01', title: 'A' }), src({ key: 'b', dueDate: '2026-12-01', title: 'B' }), src({ key: 'c', dueDate: '2026-12-10', title: 'C' }),
        src({ key: 'd', dueDate: '2026-12-03', title: 'D' }), src({ key: 'e', dueDate: 'bad', title: 'E' })],
      new Map(),
      '2026-12-03',
    );
    expect(items.map((i) => [i.title, i.status])).toEqual([['B', 'overdue'], ['D', 'due'], ['C', 'active'], ['A', 'upcoming']]);
    expect(reminderText(items[0])).toBe('已过期 2 天（2026-12-01）');
    expect(reminderText(items[2])).toBe('还有 7 天到期（2026-12-10）');
  });

  it('notifies once per threshold: 30 → 7 → 1 → due', () => {
    const states = new Map();
    const at = (today: string) => {
      const items = computeReminders([src()], states, today);
      const due = pendingNotifications(items, states);
      for (const i of due) states.set(i.key, { key: i.key, status: null, snoozeUntil: null, notified: i.threshold });
      return due.map((i) => i.threshold);
    };
    expect(at('2026-12-10')).toEqual([]); // 36 days left
    expect(at('2026-12-16')).toEqual([30]);
    expect(at('2026-12-17')).toEqual([]);
    expect(at('2027-01-08')).toEqual([7]);
    expect(at('2027-01-14')).toEqual([1]);
    expect(at('2027-01-15')).toEqual([0]);
    expect(at('2027-01-20')).toEqual([]);
  });

  it('done and snoozed reminders leave the attention list', () => {
    const states = new Map([
      ['a', { key: 'a', status: 'done' as const, snoozeUntil: null, notified: null }],
      ['b', { key: 'b', status: 'snoozed' as const, snoozeUntil: '2026-12-06', notified: null }],
    ]);
    const items = computeReminders([src({ key: 'a', dueDate: '2026-12-04' }), src({ key: 'b', dueDate: '2026-12-04' })], states, '2026-12-03');
    expect(items.map((i) => i.status)).toEqual(['snoozed', 'done']);
    expect(pendingNotifications(items, states)).toEqual([]);
    const later = computeReminders([src({ key: 'b', dueDate: '2026-12-04' })], states, '2026-12-06');
    expect(later[0].status).toBe('overdue');
  });
});

describe('home dashboard reminders', () => {
  it('a reminder due in N days shows in both cards: the pending badge and the 即将到期 list', async () => {
    const root = path.join(tmpDir(), 'lib');
    fs.mkdirSync(root);
    makeTree(root, { '合同/PI-RY26-0832.pdf': 'x', '合同/框架协议.pdf': 'y', '证书/ISO9001.jpg': 'z' });
    const store = await Store.open(null, WASM);
    await scanRoot(store, store.addRoot(root, 'readonly'));
    const [pi, frame, cert] = ['PI-RY26-0832.pdf', '框架协议.pdf', 'ISO9001.jpg'].map((n) => store.query({ q: n })[0].id);
    const due = store.listFields().find((f) => f.name === '到期日')!;
    const today = '2026-12-03';
    for (const n of [0, 1, 5, 7, 30]) {
      store.setFieldValue([pi], due.id, addDays(today, n));
      const d = dashboardReminders(listReminders(store, today));
      expect(d.badge, `due in ${n} days`).toBe(1);
      expect(d.list.map((i) => i.fileId), `due in ${n} days`).toEqual([pi]);
      expect(d.list[0].daysLeft).toBe(n);
    }
    // Due in 45 days: before the first 30-day window, so not pending yet, but listed as coming up within 60 days.
    store.setFieldValue([pi], due.id, addDays(today, 45));
    let d = dashboardReminders(listReminders(store, today));
    expect([d.badge, d.list.length, d.list[0].status]).toEqual([0, 1, 'upcoming']);
    // Further than 60 days: neither card.
    store.setFieldValue([pi], due.id, addDays(today, 61));
    expect(dashboardReminders(listReminders(store, today))).toMatchObject({ badge: 0, total: 0, list: [] });
    // Overdue still counts.
    store.setFieldValue([pi], due.id, addDays(today, -2));
    expect(dashboardReminders(listReminders(store, today)).badge).toBe(1);

    // The bug in the v2-22 screenshot: a snoozed contract due in 5 days vanished from both cards. It stays out of
    // the badge (that is what snoozing means) but is still listed, with its snooze date.
    store.setFieldValue([pi], due.id, addDays(today, 5));
    snooze(store, listReminders(store, today)[0].key, 7, today);
    d = dashboardReminders(listReminders(store, today));
    expect(d.badge).toBe(0);
    expect(d.snoozed).toBe(1);
    expect(d.list.map((i) => [i.fileId, i.status, i.daysLeft, i.snoozeUntil])).toEqual([[pi, 'snoozed', 5, '2026-12-10']]);
    // Done items leave both cards; overdue/active sort before snoozed.
    store.setFieldValue([frame], due.id, addDays(today, 3));
    markDone(store, listReminders(store, today).find((i) => i.fileId === frame)!.key);
    addReminder(store, { fileId: cert, title: '证书年审', dueDate: addDays(today, 2), remindDays: [7] });
    d = dashboardReminders(listReminders(store, today));
    expect(d.list.map((i) => i.title)).toEqual(['证书年审', '到期日：PI-RY26-0832.pdf']);
    expect([d.badge, d.total, d.snoozed]).toEqual([1, 2, 1]);
    // The list is capped; the total is not.
    for (let i = 0; i < 10; i++) addReminder(store, { fileId: null, title: `批量${i}`, dueDate: addDays(today, 10 + i) });
    d = dashboardReminders(listReminders(store, today));
    expect([d.list.length, d.total]).toEqual([8, 12]);
  });
});

describe('reminders in the store', () => {
  it('date fields with reminder days + manual reminders; done / snooze / reopen; changing the date starts over', async () => {
    const root = path.join(tmpDir(), 'lib');
    fs.mkdirSync(root);
    makeTree(root, { '合同/销售合同.pdf': 'x', '证书/ISO9001.jpg': 'y' });
    const store = await Store.open(null, WASM);
    await scanRoot(store, store.addRoot(root, 'readonly'));
    const [contract, cert] = ['销售合同.pdf', 'ISO9001.jpg'].map((n) => store.query({ q: n })[0].id);
    const due = store.listFields().find((f) => f.name === '到期日')!;
    store.setFieldValue([contract], due.id, '2027-01-02');
    const certField = store.upsertField({ name: '证书有效期', type: 'date', options: [], categories: [], required: false, patterns: [], sort: 30, remind: [60, 30] });
    store.setFieldValue([cert], certField.id, '2027-01-20');
    const rid = addReminder(store, { fileId: contract, title: '续签谈判', dueDate: '2026-12-20', remindDays: [7] });

    let items = listReminders(store, '2026-12-03');
    expect(items.map((i) => i.title)).toEqual(['到期日：销售合同.pdf', '证书有效期：ISO9001.jpg', '续签谈判']);
    expect(items.map((i) => i.status)).toEqual(['active', 'active', 'upcoming']);
    expect(remindersForFile(store, contract, '2026-12-03')).toHaveLength(2);

    markNotified(store, items);
    expect(pendingNotifications(listReminders(store, '2026-12-03'), loadStates(store))).toEqual([]);

    const certKey = items[1].key;
    markDone(store, items[0].key);
    snooze(store, certKey, 7, '2026-12-03');
    items = listReminders(store, '2026-12-03');
    expect(items.find((i) => i.fieldName === '到期日')!.status).toBe('done');
    expect(items.find((i) => i.fieldName === '证书有效期')!.snoozeUntil).toBe('2026-12-10');

    // Contract renewed: a new date is a new reminder.
    store.setFieldValue([contract], due.id, '2028-01-02');
    expect(listReminders(store, '2026-12-03').find((i) => i.fieldName === '到期日')!.status).toBe('upcoming');

    reopen(store, certKey);
    expect(listReminders(store, '2026-12-03').find((i) => i.fieldName === '证书有效期')!.status).toBe('active');
    expect(() => addReminder(store, { fileId: null, title: 'x', dueDate: '2026-13-01' })).toThrow();
    deleteReminder(store, rid);
    expect(listReminders(store, '2026-12-03').some((i) => i.title === '续签谈判')).toBe(false);
  });

  it('turning reminders off on a field removes its reminders; manual reminders survive file removal', async () => {
    const root = path.join(tmpDir(), 'lib');
    fs.mkdirSync(root);
    makeTree(root, { 'a.pdf': 'x' });
    const store = await Store.open(null, WASM);
    const r = store.addRoot(root, 'readonly');
    await scanRoot(store, r);
    const f = store.query({})[0].id;
    const due = store.listFields().find((x) => x.name === '到期日')!;
    store.setFieldValue([f], due.id, '2027-01-02');
    addReminder(store, { fileId: f, title: '手动', dueDate: '2027-01-01' });
    store.upsertField({ ...due, remind: [] });
    expect(listReminders(store).map((i) => i.title)).toEqual(['手动']);
    store.removeRoot(r.id);
    const left = listReminders(store);
    expect(left).toHaveLength(1);
    expect(left[0].fileId).toBeNull();
    expect(left[0].fileName).toBe('a.pdf');
  });

  it('collects admin_items expire_date reminders, excludes retired items, and supports done / snooze / renewal', async () => {
    const store = await Store.open(null, WASM);
    const lic = saveAdminItem(store, {
      code: 'ZZ-01',
      name: '营业执照正本',
      category: '证件印章',
      custodian: '刘行政',
      location: '保险柜1格',
      expireDate: '2026-12-20',
    });
    saveAdminItem(store, {
      code: 'OLD-01',
      name: '作废许可证',
      category: '证件印章',
      status: 'retired',
      expireDate: '2026-12-10',
    });

    const items = listReminders(store, '2026-12-03');
    expect(items).toHaveLength(1);
    const r = items[0];
    expect(r.key).toBe(`admin-item-expire:${lic.id}:2026-12-20`);
    expect(r.fieldName).toBe('证照/资产到期');
    expect(r.remindDays).toEqual([30, 7, 1]);
    expect(r.title).toBe('证照/资产到期：营业执照正本（ZZ-01）');
    expect(r.note).toBe('证件印章 · 保管人 刘行政 · 保险柜1格');
    expect(r.status).toBe('active');
    expect(r.threshold).toBe(30);

    // Snooze hides from attention until snoozeUntil, then reactivates; markDone completes it
    snooze(store, r.key, 5, '2026-12-03');
    expect(listReminders(store, '2026-12-05')[0].status).toBe('snoozed');
    expect(listReminders(store, '2026-12-08')[0].status).toBe('active');

    markDone(store, r.key);
    expect(listReminders(store, '2026-12-19')[0].status).toBe('done');

    reopen(store, r.key);
    expect(listReminders(store, '2026-12-21')[0].status).toBe('overdue');

    // Updating expireDate creates a fresh key and reminder cycle
    saveAdminItem(store, { id: lic.id, name: lic.name, expireDate: '2027-12-20' });
    const renewed = listReminders(store, '2026-12-21');
    expect(renewed).toHaveLength(1);
    expect(renewed[0].key).toBe(`admin-item-expire:${lic.id}:2027-12-20`);
    expect(renewed[0].status).toBe('upcoming');
    store.close();
  });
});
