import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { classifyFromText, DEFAULT_CATEGORY_RULES } from '../src/core/categories';
import { parseSpreadsheetPreview } from '../src/core/content';
import { extractFieldSuggestionsFromText, type FieldDef } from '../src/core/fields';
import {
  checkoutAdminItem, exportAdminPhonesCsv, listAdminLogs, listAdminPhones,
  listCounterpartyDossiers, recordSealUsage, saveAdminItem, saveAdminPhone,
  saveAdminSocialAccount, updateAdminLogSample, verifySealFileHash,
} from '../src/core/admin';
import { scanRoot } from '../src/core/indexer';
import { parseReconcileReply } from '../src/core/kbai';
import { computeSourceDiff } from '../src/core/knowledge';
import {
  accountLastPublished, getPublish, listPublish, savePublishBatch,
  setPublishDate, setPublishStatus,
} from '../src/core/publish';
import { addDays, collectSources, ymd } from '../src/core/reminders';
import { runTrigger, saveRule } from '../src/core/rules';
import { generateAuditCode, sha256Hex, stampPdfBytes } from '../src/core/stamp';
import { Store } from '../src/core/store';
import { makeTree, tmpDir, WASM } from './helpers';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeTinyPng(size = 16): Uint8Array {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    const rowOff = y * (1 + size * 4);
    for (let x = 0; x < size; x++) {
      const off = rowOff + 1 + x * 4;
      raw[off] = 215;
      raw[off + 1] = 28;
      raw[off + 2] = 28;
      raw[off + 3] = 220;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  return new Uint8Array(
    Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]),
  );
}

describe('P0-1: multi-seal, watermark, SHA-256 tamper verification & cabinet receipt reminder', () => {
  it('embeds multiple seals + watermark PNG in one PDF pass and computes verifiable SHA-256 & audit code', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([595, 842]);
    pdf.addPage([595, 842]);
    const pdfBytes = await pdf.save();
    const sealPng = makeTinyPng(24);
    const wmPng = makeTinyPng(32);

    const stamped = await stampPdfBytes(
      pdfBytes,
      sealPng,
      [
        { pageIndex: 0, xRatio: 0.7, yRatio: 0.8, widthMm: 42 },
        { pageIndex: 1, xRatio: 0.3, yRatio: 0.8, widthMm: 22, sealKey: 'legal' },
      ],
      undefined,
      {
        extraSeals: { legal: sealPng },
        watermarkPng: wmPng,
        watermarkOpacity: 0.25,
      },
    );
    expect(stamped.pageCount).toBe(2);
    expect(stamped.stampedPages).toEqual([1, 2]);

    const sha = sha256Hex(stamped.bytes);
    expect(sha).toMatch(/^[a-f0-9]{64}$/);
    const code = generateAuditCode(sha, Date.UTC(2026, 11, 9));
    expect(code).toBe(`SEAL-20261209-${sha.slice(0, 6).toUpperCase()}`);

    const store = await Store.open(null, WASM);
    const seal = saveAdminItem(store, { name: '测试公章', category: '证件印章', mode: 'reusable', totalQty: 1 });
    recordSealUsage(store, {
      itemId: seal.id,
      mode: 'digital',
      person: '王明',
      purpose: '营业执照授权',
      outputSha256: sha,
      auditCode: code,
      watermarkText: '仅供沙特海关清关使用',
      extraSeals: [{ id: 99, name: '法人章' }],
    });
    expect(verifySealFileHash(store, sha)).toHaveLength(1);
    expect(verifySealFileHash(store, '0'.repeat(64))).toHaveLength(0);

    // Cabinet seal log without fileId emits a follow-up receipt reminder after 3 days
    recordSealUsage(store, {
      itemId: seal.id,
      mode: 'cabinet',
      person: '李华',
      purpose: '实体合同签章',
      counterparty: 'KS Rock LLC',
    });
    const receiptSource = collectSources(store).find((s) => s.key.startsWith('admin-seal-receipt:'));
    expect(receiptSource).toBeTruthy();
    expect(receiptSource?.dueDate).toBe(addDays(ymd(), 3));
    store.close();
  });
});

describe('P0-2: post-OCR text classification, field extraction & contentIndexed rules', () => {
  it('classifies and extracts fields from extracted document text and runs contentIndexed rules', async () => {
    const cls = classifyFromText('兹有买卖双方签订正式销售合同（Contract），有效期至 2027-06-30。', 'pdf', DEFAULT_CATEGORY_RULES);
    expect(cls.category).toBe('合同单据');

    const fields: FieldDef[] = [
      { id: 1, name: '客户', type: 'select', options: ['沙特', '阿联酋'], categories: [], required: false, patterns: [], sort: 1, remind: [] },
      { id: 2, name: '到期日', type: 'date', options: [], categories: [], required: false, patterns: ['有效期至[:：\\s]*(\\d{4}[-/.年]\\d{1,2}[-/.月]\\d{1,2})'], sort: 2, remind: [30, 7] },
    ];
    const sugs = extractFieldSuggestionsFromText('沙特客户采购合同\n有效期至：2027/6/30', fields, 'OCR 识别');
    expect(sugs.map((s) => [s.fieldName, s.value, s.source])).toEqual([
      ['客户', '沙特', 'OCR 识别'],
      ['到期日', '2027-06-30', 'OCR 识别'],
    ]);

    const dir = tmpDir();
    const docsDir = path.join(dir, 'docs');
    fs.mkdirSync(docsDir);
    makeTree(docsDir, { 'scan_001.pdf': 'pdf' });
    const store = await Store.open(null, WASM);
    const root = store.addRoot(docsDir, 'readonly', 'docs', 'ocr');
    const scan = await scanRoot(store, root);
    const fid = scan.newIds[0];
    const expField = store.listFields().find((f) => f.name === '到期日')!;
    const textMap = new Map<number, { text: string; method: string }>([
      [fid, { text: '代理授权协议\n有效期至：2028-03-15\n客户编号：RY-99', method: 'ocr' }],
    ]);
    store.content = {
      search: () => [],
      snippets: () => new Map(),
      remove: () => {},
      get: (id: number) => textMap.get(id) ?? null,
    };
    saveRule(store, {
      name: 'OCR 协议提取到期日',
      enabled: true,
      trigger: { type: 'contentIndexed' },
      match: 'all',
      conditions: [{ type: 'content', op: 'contains', value: '协议|有效期至' }],
      actions: [
        { type: 'setCategory', category: '合同单据' },
        { type: 'extractFieldRegex', fieldId: expField.id, pattern: '有效期至[:：\\s]*(\\d{4}-\\d{2}-\\d{2})' },
      ],
    });
    const sum = runTrigger(store, 'contentIndexed', [fid]);
    expect(sum.rules).toBe(1);
    const file = store.getFile(fid)!;
    expect(file.category).toBe('合同单据');
    expect(file.fields[String(expField.id)]).toBe('2028-03-15');
    store.close();
  });
});

describe('P0-3: stale KB source diff & AI reconcile parsing', () => {
  it('locates changed passage in updated text, diffs numbers, and parses reconcile JSON safely', () => {
    const oldSnippet = '标准起订量（MOQ）为 500 只，交期 30 天。';
    const newText = [
      '第一条 总则',
      '本公司出口标准流程如下：',
      '第三条 商务条款',
      '标准起订量（MOQ）为 300 只，交期 21 天。',
      '付款方式保持 T/T 30% 预付。',
    ].join('\n');
    const diff = computeSourceDiff(oldSnippet, newText, '起订量与交期');
    expect(diff.matchedPassage).toContain('300 只');
    expect(diff.line).toBeGreaterThan(0);
    expect(diff.changedNums).toContainEqual({ old: '500', now: '300' });
    expect(diff.changedNums).toContainEqual({ old: '30', now: '21' });

    const parsed = parseReconcileReply(
      JSON.stringify({
        changedSummary: 'MOQ 从 500 只降至 300 只，交期缩短为 21 天',
        updatedAnswer: '当前标准起订量为 300 只，交期 21 天 [1]。',
        updatedSnippets: [{ sourceIndex: 1, snippet: '标准起订量（MOQ）为 300 只，交期 21 天。', location: '提取文字第 4 行' }],
      }),
      [{ sourceIndex: 1, newPassage: diff.matchedPassage, line: diff.line }],
    );
    expect(parsed.changedSummary).toContain('300');
    expect(parsed.updatedSnippets[0].snippet).toContain('300 只');
  });
});

describe('P0-4: CSV, TSV & XLSX spreadsheet preview parsing', () => {
  it('parses quoted CSV, TSV, and minimal XLSX workbooks', () => {
    const csv = parseSpreadsheetPreview(Buffer.from('\uFEFF型号,数量,备注\n"RX-18,哑光黑",200,"Saudi"', 'utf8'), 'csv');
    expect(csv.sheets).toHaveLength(1);
    expect(csv.sheets[0].rows).toEqual([
      ['型号', '数量', '备注'],
      ['RX-18,哑光黑', '200', 'Saudi'],
    ]);

    const tsv = parseSpreadsheetPreview(Buffer.from('SKU\tPrice\nA1\t99.5', 'utf8'), 'tsv');
    expect(tsv.sheets[0].rows).toEqual([
      ['SKU', 'Price'],
      ['A1', '99.5'],
    ]);

    const xlsxBytes = zipSync({
      'xl/workbook.xml': strToU8('<?xml version="1.0"?><workbook><sheets><sheet name="报价单" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      'xl/sharedStrings.xml': strToU8('<?xml version="1.0"?><sst><si><t>轮毂型号</t></si><si><t>F01-18</t></si></sst>'),
      'xl/worksheets/sheet1.xml': strToU8(
        '<?xml version="1.0"?><worksheet><sheetData>' +
          '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>数量</t></is></c></row>' +
          '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>500</v></c></row>' +
        '</sheetData></worksheet>',
      ),
    });
    const xlsx = parseSpreadsheetPreview(xlsxBytes, 'xlsx');
    expect(xlsx.sheets[0].name).toBe('报价单');
    expect(xlsx.sheets[0].rows).toEqual([
      ['轮毂型号', '数量'],
      ['F01-18', '500'],
    ]);
  });
});

describe('P0-5: sample tracking lifecycle, follow-up reminders & counterparty dossiers', () => {
  it('tracks sample status & reminders and aggregates counterparty dossiers across logs, seals, files & social', async () => {
    const dir = tmpDir();
    const docsDir = path.join(dir, 'docs');
    fs.mkdirSync(docsDir);
    makeTree(docsDir, { 'KS-Rock-报价单.pdf': 'pdf' });

    const store = await Store.open(null, WASM);
    const root = store.addRoot(docsDir, 'readonly', 'docs', 'off');
    const scan = await scanRoot(store, root);
    const fid = scan.newIds[0];
    const custField = store.listFields().find((f) => f.name === '客户')!;
    store.setFieldValue([fid], custField.id, 'KS Rock达人');

    const sampleItem = saveAdminItem(store, { name: '18寸样品轮毂', category: '展示样品', mode: 'consumable', unit: '只', totalQty: 10 });
    const sealItem = saveAdminItem(store, { name: '外贸合同章', category: '证件印章', mode: 'reusable', totalQty: 1 });
    const followUp = addDays(ymd(), 2);

    const { log } = checkoutAdminItem(store, {
      itemId: sampleItem.id,
      qty: 2,
      person: '张运营',
      counterparty: 'KS Rock达人',
      trackingNo: 'SF123456789',
      sampleStatus: 'shipped',
      followUpDate: followUp,
      purpose: '中东测评寄样',
    });
    expect(log.sampleStatus).toBe('shipped');
    expect(log.followUpDate).toBe(followUp);

    expect(listAdminLogs(store, { onlySamples: true })).toHaveLength(1);
    expect(listAdminLogs(store, { trackingNo: 'SF1234' })).toHaveLength(1);
    expect(collectSources(store).some((s) => s.key === `admin-sample:${log.id}:${followUp}`)).toBe(true);

    recordSealUsage(store, { itemId: sealItem.id, mode: 'digital', person: '李行政', purpose: '寄样签收协议', counterparty: 'KS Rock达人' });
    savePublishBatch(store, { fileId: fid, platform: 'TikTok', status: '待剪', note: 'KS Rock达人 返片预排' }, [{ account: '@ksrock' }]);

    const dossiers = listCounterpartyDossiers(store, 'KS Rock');
    expect(dossiers).toHaveLength(1);
    expect(dossiers[0].sampleLogs).toHaveLength(1);
    expect(dossiers[0].sealLogs).toHaveLength(1);
    expect(dossiers[0].files.map((f) => f.id)).toContain(fid);
    expect(dossiers[0].publishRecords).toHaveLength(1);
    expect(dossiers[0].activeSampleCount).toBe(1);

    const closed = updateAdminLogSample(store, log.id, { sampleStatus: 'closed' });
    expect(closed.sampleStatus).toBe('closed');
    expect(collectSources(store).some((s) => s.key === `admin-sample:${log.id}:${followUp}`)).toBe(false);
    expect(listCounterpartyDossiers(store)[0].activeSampleCount).toBe(0);
    store.close();
  });
});

describe('P0-6: bound social scheduling, calendar drag-date, 14d inactivity & SIM/social CSV', () => {
  it('binds publish records to admin accounts, flags stale accounts, schedules dates, emits social-due reminders & exports CSV', async () => {
    const store = await Store.open(null, WASM);
    const p1 = saveAdminPhone(store, { phoneNumber: '138-0001-1001', label: '北美主机', holder: '张运营', status: 'active' });
    const p2 = saveAdminPhone(store, { phoneNumber: '138-0002-2002', label: '停机备用卡', holder: '李运营', status: 'suspended' });
    const acc1 = saveAdminSocialAccount(store, { phoneId: p1.id, platform: 'TikTok', accountName: 'Rayone主号', handle: '@rayone_us', brand: 'Rayone', operator: '张运营', status: 'active' });
    const acc2 = saveAdminSocialAccount(store, { phoneId: p2.id, platform: 'TikTok', accountName: 'Rayone备用', status: 'limited' });
    const acc3 = saveAdminSocialAccount(store, { phoneId: p1.id, platform: 'Instagram', accountName: 'RayoneIG', handle: '@rayone_ig', brand: 'Rayone', operator: '张运营', status: 'active' });

    const dueTomorrow = addDays(ymd(), 1);
    const created = savePublishBatch(
      store,
      { fileId: null, platform: 'TikTok', status: '待发', date: dueTomorrow, caption: '2026 新款旋压轮毂' },
      [
        { accountId: acc1.id, platform: 'TikTok' },
        { accountId: acc3.id, platform: 'Instagram' },
      ],
    );
    expect(created).toHaveLength(2);
    expect(created[0].accountId).toBe(acc1.id);
    expect(created[0].brand).toBe('Rayone');
    expect(created[0].caption).toBe('2026 新款旋压轮毂');
    expect(created[0].accountStatus).toBe('active');
    expect(created[0].phoneStatus).toBe('active');
    expect(listPublish(store, { accountId: acc1.id })).toHaveLength(1);
    expect(listPublish(store, { brand: 'Rayone' })).toHaveLength(2);

    expect(collectSources(store).filter((s) => s.key.startsWith('social-due:'))).toHaveLength(2);

    const moved = setPublishDate(store, created[0].id, addDays(ymd(), 4));
    expect(moved.date).toBe(addDays(ymd(), 4));

    const phones = listAdminPhones(store);
    const reloadedP1 = phones.find((p) => p.id === p1.id)!;
    expect(reloadedP1.accounts.find((a) => a.id === acc1.id)?.publishCount).toBe(1);
    expect(reloadedP1.accounts.find((a) => a.id === acc3.id)?.publishCount).toBe(1);

    setPublishStatus(store, created[0].id, '已发', ymd());
    setPublishDate(store, created[0].id, addDays(ymd(), -20));
    expect(() => setPublishDate(store, created[0].id, '')).toThrow('已发的记录请填写发布日期');
    expect(getPublish(store, created[0].id)?.status).toBe('已发');

    const stale = accountLastPublished(store, 14, ymd());
    expect(stale.some((s) => s.id === acc3.id && s.daysSince === null)).toBe(true);
    expect(stale.some((s) => s.id === acc1.id && s.daysSince === 20)).toBe(true);
    expect(stale.some((s) => s.id === acc2.id)).toBe(false);

    const csv = exportAdminPhonesCsv(store);
    expect(csv.startsWith('\uFEFF手机号,卡别名')).toBe(true);
    expect(csv).toContain('138-0001-1001');
    expect(csv).toContain('Rayone主号');
    expect(csv).toContain('@rayone_ig');
    store.close();
  });
});
