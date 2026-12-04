import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/core/store';
import { scanRoot } from '../src/core/indexer';
import { buildPlan, runPlan, undoBatch } from '../src/core/service';
import {
  applyToExisting, conditionMatches, deleteRule, dryRun, evalContext, listQueue, listRuleLog, listRules, ruleTemplates, runSchedules, runTrigger,
  saveRule, setRuleEnabled, undoRuleLog, validateRule, type NewRule,
} from '../src/core/rules';
import { listReminders } from '../src/core/reminders';
import { listing, makeTree, tmpDir, WASM } from './helpers';

async function setup(mode: 'managed' | 'readonly' = 'managed') {
  const base = tmpDir();
  const root = path.join(base, '素材总库');
  fs.mkdirSync(root);
  makeTree(root, {
    '微信文件/销售合同_沙特ABC.pdf': { content: 'contract', mtime: '2026-11-28T10:00:00' },
    '微信文件/PI-RY26-0832.pdf': { content: 'pi', mtime: '2026-11-29T10:00:00' },
    '微信文件/照片.jpg': { content: 'jpg', mtime: '2026-11-29T10:00:00' },
    'RY26-0832/装车/DJI_0042.MP4': { content: 'video-42-long-content', mtime: '2026-11-28T10:00:00' },
    '下载/报价单.xlsx': { content: 'quote', mtime: '2026-10-01T10:00:00' },
  });
  const store = await Store.open(null, WASM);
  const r = store.addRoot(root, mode);
  return { base, root, store, r };
}

const contractRule: NewRule = {
  name: '微信里的合同/PI', enabled: true, trigger: { type: 'indexed' }, match: 'all',
  conditions: [{ type: 'folder', pathContains: '微信' }, { type: 'name', op: 'contains', value: '合同|PI' }, { type: 'ext', exts: ['pdf'] }],
  actions: [{ type: 'setCategory', category: '合同单据' }, { type: 'addTags', tags: ['待确认', '客户 > 沙特'] }, { type: 'addReminder', title: '填对方和金额：{文件名}', days: 3, remindDays: [1] }],
};

describe('rule validation and conditions', () => {
  it('rejects broken rules with readable messages', async () => {
    const { store } = await setup();
    const ctx = evalContext(store);
    expect(validateRule({ ...contractRule, name: '' }, ctx)).toContain('请填写规则名称');
    expect(validateRule({ ...contractRule, actions: [] }, ctx)).toContain('至少要有一个动作');
    expect(validateRule({ ...contractRule, conditions: [{ type: 'name', op: 'regex', value: '([' }] }, ctx)[0]).toMatch(/正则/);
    expect(validateRule({ ...contractRule, actions: [{ type: 'setCategory', category: '不存在' }] }, ctx)[0]).toMatch(/不存在/);
    expect(validateRule({ ...contractRule, trigger: { type: 'schedule', fieldId: 1, daysBefore: 3 } }, ctx)[0]).toMatch(/日期字段/);
    expect(() => saveRule(store, { ...contractRule, name: ' ' })).toThrow(/规则名称/);
  });

  it('evaluates every condition type', async () => {
    const { store, r } = await setup();
    await scanRoot(store, r);
    const ctx = { ...evalContext(store, new Date('2026-12-03T12:00:00').getTime()) };
    const f = store.query({ q: 'DJI_0042' })[0];
    store.addTags([f.id], ['中东 > 沙特']);
    const fresh = store.getFile(f.id)!;
    const order = store.listFields().find((x) => x.name === '订单号')!;
    store.setFieldValue([f.id], order.id, 'RY26-0832');
    const withField = store.getFile(f.id)!;
    const ok = (c: any, file = fresh) => conditionMatches(c, file, evalContext(store, ctx.now));
    expect(ok({ type: 'folder', rootId: r.id, pathContains: '装车' })).toBe(true);
    expect(ok({ type: 'folder', pathContains: '锻造' })).toBe(false);
    expect(ok({ type: 'name', op: 'regex', value: '^DJI_\\d+' })).toBe(true);
    expect(ok({ type: 'name', op: 'notContains', value: 'GX0|VID' })).toBe(true);
    expect(ok({ type: 'kind', kinds: ['video'] })).toBe(true);
    expect(ok({ type: 'ext', exts: ['.MP4'] })).toBe(true);
    expect(ok({ type: 'size', op: 'gte', mb: 1 })).toBe(false);
    expect(ok({ type: 'size', op: 'lte', mb: 1 })).toBe(true);
    expect(ok({ type: 'date', op: 'withinDays', value: '7' })).toBe(true);
    expect(ok({ type: 'date', op: 'olderDays', value: '7' })).toBe(false);
    expect(ok({ type: 'date', op: 'before', value: '2026-11-29' })).toBe(true);
    expect(ok({ type: 'tag', op: 'has', tag: '中东' })).toBe(true);
    expect(ok({ type: 'tag', op: 'notHas', tag: '欧洲' })).toBe(true);
    expect(ok({ type: 'field', fieldId: order.id, op: 'eq', value: 'RY26-0832' }, withField)).toBe(true);
    expect(ok({ type: 'field', fieldId: order.id, op: 'empty' }, fresh)).toBe(true);
    expect(ok({ type: 'category', op: 'empty' })).toBe(true);
  });
});

describe('rules on new files', () => {
  it('dry run shows the changes without writing; the indexer trigger applies them and logs an undo', async () => {
    const { store, r } = await setup();
    const rule = saveRule(store, contractRule);
    const res = await scanRoot(store, r);
    const preview = dryRun(store, rule, { now: new Date('2026-12-03T12:00:00').getTime() });
    expect(preview.matched).toBe(2);
    expect(preview.plans.map((p) => p.name).sort()).toEqual(['PI-RY26-0832.pdf', '销售合同_沙特ABC.pdf']);
    expect(preview.plans[0].changes.map((c) => c.type)).toEqual(['category', 'tags', 'reminder']);
    expect(store.query({ category: '合同单据' })).toHaveLength(0); // dry run wrote nothing

    const sum = runTrigger(store, 'indexed', res.newIds, new Date('2026-12-03T12:00:00').getTime());
    expect(sum).toMatchObject({ rules: 1, files: 2 });
    const contracts = store.query({ category: '合同单据' });
    expect(contracts.map((f) => f.tags)).toEqual([['待确认', '沙特'], ['待确认', '沙特']]);
    expect(store.listTags().find((t) => t.name === '沙特')!.path).toBe('客户 > 沙特');
    const rem = listReminders(store, '2026-12-05').filter((i) => i.title.startsWith('填对方和金额'));
    expect(rem).toHaveLength(2);
    expect(rem[0].dueDate).toBe('2026-12-06');
    // Running again changes nothing (idempotent).
    expect(runTrigger(store, 'indexed', res.newIds).files).toBe(0);
    expect(listRules(store)[0].runCount).toBe(2);

    const [log] = listRuleLog(store);
    expect(log.files).toBe(2);
    undoRuleLog(store, log.id);
    expect(store.query({ category: '合同单据' })).toHaveLength(0);
    expect(store.query({ tags: ['待确认'] })).toHaveLength(0);
    expect(listReminders(store).filter((i) => i.title.startsWith('填对方和金额'))).toHaveLength(0);
    expect(() => undoRuleLog(store, log.id)).toThrow(/撤销过/);
  });

  it('disabled rules do nothing; "any" match; apply-to-existing; delete', async () => {
    const { store, r } = await setup();
    const res = await scanRoot(store, r);
    const rule = saveRule(store, { ...contractRule, match: 'any', conditions: [{ type: 'ext', exts: ['xlsx'] }, { type: 'kind', kinds: ['image'] }], actions: [{ type: 'addTags', tags: ['待整理'] }] });
    setRuleEnabled(store, rule.id, false);
    expect(runTrigger(store, 'indexed', res.newIds).files).toBe(0);
    const out = applyToExisting(store, rule.id);
    expect(out.files).toBe(2);
    expect(store.query({ tags: ['待整理'] }).map((f) => f.name).sort()).toEqual(['报价单.xlsx', '照片.jpg']);
    deleteRule(store, rule.id);
    expect(listRules(store)).toHaveLength(0);
  });

  it('setField action and the changed-file trigger', async () => {
    const { store, r, root } = await setup();
    await scanRoot(store, r);
    const status = store.listFields().find((f) => f.name === '状态')!;
    saveRule(store, { name: '改过的报价单标草稿', enabled: true, trigger: { type: 'changed' }, match: 'all', conditions: [{ type: 'ext', exts: ['xlsx'] }], actions: [{ type: 'setField', fieldId: status.id, value: '草稿' }] });
    fs.writeFileSync(path.join(root, '下载', '报价单.xlsx'), 'quote changed');
    const res = await scanRoot(store, store.getRoot(r.id)!);
    expect(res.updatedIds).toHaveLength(1);
    runTrigger(store, 'changed', res.updatedIds);
    expect(store.query({ q: '报价单' })[0].fields[String(status.id)]).toBe('草稿');
  });
});

describe('scheduled (date field) rules', () => {
  it('fires once per file and date when the date comes within N days', async () => {
    const { store, r } = await setup();
    await scanRoot(store, r);
    const due = store.listFields().find((f) => f.name === '到期日')!;
    const c = store.query({ q: '销售合同' })[0];
    store.setCategory([c.id], '合同单据');
    store.setFieldValue([c.id], due.id, '2027-01-15');
    const [tpl] = ruleTemplates(store.listFields()).filter((t) => t.trigger.type === 'schedule');
    saveRule(store, tpl);
    expect(runSchedules(store, new Date('2026-12-01T09:00:00').getTime()).files).toBe(0);
    expect(runSchedules(store, new Date('2026-12-16T09:00:00').getTime()).files).toBe(1);
    expect(store.getFile(c.id)!.tags).toContain('即将到期');
    store.removeTags([c.id], ['即将到期']);
    expect(runSchedules(store, new Date('2026-12-17T09:00:00').getTime()).files).toBe(0);
    // Renewed contract → new date → fires again when that date approaches.
    store.setFieldValue([c.id], due.id, '2027-12-15');
    expect(runSchedules(store, new Date('2027-11-20T09:00:00').getTime()).files).toBe(1);
  });
});

describe('rule organize action goes through preview → confirm → undo', () => {
  it('queues files, plans only them with the rule templates, executes, and the batch undoes cleanly', async () => {
    const { store, r, root, base } = await setup();
    const res = await scanRoot(store, r);
    saveRule(store, {
      name: '合同改名归档', enabled: true, trigger: { type: 'indexed' }, match: 'all', conditions: [{ type: 'name', op: 'contains', value: '合同' }],
      actions: [{ type: 'setCategory', category: '合同单据' }, { type: 'organize', folder: '04合同单据/{年}', name: '{原名}_{日期}' }],
    });
    saveRule(store, {
      name: '视频原地改名', enabled: true, trigger: { type: 'indexed' }, match: 'all', conditions: [{ type: 'kind', kinds: ['video'] }],
      actions: [{ type: 'setCategory', category: '原始视频' }, { type: 'organize', keepFolder: true, name: '{日期}_{原名}' }],
    });
    const before = listing(root);
    const sum = runTrigger(store, 'indexed', res.newIds);
    expect(sum.queued).toBe(2);
    expect(listing(root)).toEqual(before); // nothing moved yet
    expect(listQueue(store).map((q) => q.fileName).sort()).toEqual(['DJI_0042.MP4', '销售合同_沙特ABC.pdf']);

    const plan = await buildPlan(store, r.id, { fromQueue: true });
    expect(plan.moves.map((m) => path.relative(root, m.to)).sort()).toEqual([
      path.join('04合同单据', '2026', '销售合同_沙特ABC_20261128.pdf'),
      path.join('RY26-0832', '装车', '20261128_DJI_0042.mp4'),
    ]);
    expect(listing(root)).toEqual(before); // preview writes nothing

    const log = await runPlan(store, plan, { isLocked: async () => null });
    expect(log.entries).toHaveLength(2);
    expect(listQueue(store)).toHaveLength(0);
    expect(Object.values(listing(root)).sort()).toEqual(Object.values(before).sort()); // nothing deleted
    await undoBatch(store, log.batchId);
    expect(listing(root)).toEqual(before);
    expect(fs.existsSync(path.join(root, '04合同单据'))).toBe(false);
    void base;
  });

  it('read-only folders never move: queued files are reported as skipped', async () => {
    const { store, r } = await setup('readonly');
    const res = await scanRoot(store, r);
    saveRule(store, { name: 'x', enabled: true, trigger: { type: 'indexed' }, match: 'all', conditions: [], actions: [{ type: 'organize', name: '{原名}_x' }] });
    runTrigger(store, 'indexed', res.newIds);
    const plan = await buildPlan(store, r.id, { fromQueue: true });
    expect(plan.moves).toHaveLength(0);
    expect(plan.skipped.every((s) => s.reason.includes('只读'))).toBe(true);
  });
});
