// E2E for v0.4.6 WenShu · Bureau: offline PDF e-seal stamping, multi-page cross-page seam stamp (骑缝章), cabinet seal, PIN & audit ledger.
import { _electron as electron } from 'playwright-core';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { PDFDocument, rgb } from 'pdf-lib';
import { THEMES, setThemeAttr } from './theme.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runDir = path.join(appDir, 'e2e-tmp', 'seal');
const workDir = path.join(runDir, 'work');
const dataDir = path.join(runDir, 'data');
const shotsDir = process.env.SUKU_SEAL_SHOTS || path.join(runDir, 'shots');

fs.rmSync(runDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(shotsDir, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function makeSealDataUrl(size = 80) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const half = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    const rowOff = y * (1 + size * 4);
    raw[rowOff] = 0;
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - half, y - half);
      const off = rowOff + 1 + x * 4;
      if ((d <= size * 0.44 && d >= size * 0.34) || d <= size * 0.14) {
        raw[off] = 215;
        raw[off + 1] = 28;
        raw[off + 2] = 28;
        raw[off + 3] = 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const buf = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${buf.toString('base64')}`;
}

// Create a real 3-page A4 contract PDF in managed workDir
const pdfDoc = await PDFDocument.create();
for (let i = 0; i < 3; i++) {
  const page = pdfDoc.addPage([595.28, 841.89]);
  page.drawRectangle({ x: 60, y: 740, width: 470, height: 32, color: rgb(0.92, 0.94, 0.97) });
}
const srcPdfPath = path.join(workDir, '出口购销合同-draft.pdf');
const srcPdfBytes = await pdfDoc.save();
fs.writeFileSync(srcPdfPath, srcPdfBytes);
const srcHash = crypto.createHash('sha256').update(srcPdfBytes).digest('hex');

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
};

let app;
try {
  app = await electron.launch({
    executablePath: require('electron'),
    args: ['--no-sandbox', '--disable-dev-shm-usage', appDir],
    env: { ...process.env, SUKU_E2E: '1', SUKU_DATA_DIR: dataDir, SUKU_NO_OCR: '1', LANG: 'zh_CN.UTF-8' },
    timeout: 60000,
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
  await page.getByText(/欢迎使用(文枢|素库)/).first().waitFor({ timeout: 30000 });

  const sealPng = makeSealDataUrl(80);
  await page.evaluate(async ({ dir, png }) => {
    await window.suku.call('addRoot', dir, 'managed', 'off');
    await window.suku.call('rescan');
    await window.suku.call('adminSaveItem', {
      code: 'GZ-01', name: '文枢贸易公章', category: '证件印章', mode: 'reusable',
      unit: '枚', totalQty: 1, location: '财务保险柜 A 格', custodian: '林行政',
      sealImage: png, sealMm: 42, sealPin: '8888',
    });
  }, { dir: workDir, png: sealPng });

  // 1. Navigate to 公章与用印 tab & record cabinet seal
  await page.getByTestId('nav-admin').click();
  await page.getByTestId('admin-tab-seals').click();
  await page.getByTestId('admin-seal-card').filter({ hasText: '文枢贸易公章' }).waitFor({ timeout: 5000 });

  await page.getByTestId('seal-cabinet-btn').first().click();
  await page.getByTestId('cabinet-seal-person').fill('陈采购');
  await page.getByTestId('cabinet-seal-counterparty').fill('宁波宏远汽配');
  await page.getByTestId('cabinet-seal-purpose').fill('供应商年度协议');
  await page.getByTestId('cabinet-seal-approver').fill('王总');
  await page.getByTestId('cabinet-seal-pin').fill('8888');
  await page.getByTestId('cabinet-seal-submit').click();
  await page.getByTestId('admin-seal-log-row').filter({ hasText: '在柜用印' }).waitFor({ timeout: 5000 });
  check('在柜用印：不扣减在库数量并成功登记在柜用印流水', (await page.getByTestId('admin-seal-card').innerText()).includes('在柜可调用'));

  // 2. Open SealStudioModal and verify 3-page PDF render + interactive stamp + 骑缝章 + PIN guard
  await page.getByTestId('seal-apply-btn').first().click();
  await page.getByTestId('seal-studio').waitFor({ timeout: 5000 });
  await page.getByTestId('seal-studio-file-opt').filter({ hasText: '出口购销合同-draft.pdf' }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="seal-page-indicator"]')?.textContent?.includes('第 1 / 3 页'), null, { timeout: 10000 });
  const pgText = await page.getByTestId('seal-page-indicator').innerText();
  check('盖章工作台：pdf.js 成功渲染多页合同 PDF', pgText.includes('3 页'), pgText);

  // Place stamp on page 1 by clicking canvas paper, flip to page 3, enable date stamp + preset placement
  const paper = page.getByTestId('seal-studio-paper');
  const box = await paper.boundingBox();
  await page.mouse.click(box.x + box.width * 0.72, box.y + box.height * 0.78);
  await page.getByTestId('seal-placed-stamp').first().waitFor({ timeout: 3000 });
  await page.getByTestId('seal-page-next').click();
  await page.getByTestId('seal-page-next').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="seal-page-indicator"]')?.textContent?.includes('第 3 / 3 页'));
  await page.getByTestId('seal-date-toggle').check();
  await page.getByTestId('seal-preset-br').click();
  const hasDateOverlay = (await page.getByTestId('seal-date-overlay').count()) >= 1;
  check('盖章工作台：开启印章下方日期 + 一键右下角落款定位预览正常', hasDateOverlay);
  await page.getByTestId('seal-studio-crosspage').check();

  // Fill audit form & test wrong PIN guard first
  await page.getByTestId('seal-studio-person').fill('赵外贸');
  await page.getByTestId('seal-studio-counterparty').fill('KS ROCK LLC');
  await page.getByTestId('seal-studio-purpose').fill('正式出口合同签章');
  await page.getByTestId('seal-studio-approver').fill('王总');
  await page.getByTestId('seal-studio-pin').fill('0000');
  await page.getByTestId('seal-studio-submit').click();
  await page.getByText(/口令不正确/).waitFor({ timeout: 5000 });
  check('口令校验：错误口令被拒绝且原文件未产生任何改动', crypto.createHash('sha256').update(fs.readFileSync(srcPdfPath)).digest('hex') === srcHash);

  // Screenshot SealStudioModal while open
  await page.evaluate(() => document.querySelector('.toasts')?.style.setProperty('visibility', 'hidden'));
  await page.screenshot({ path: path.join(shotsDir, 'seal-studio-modal.png') });
  await page.evaluate(() => document.querySelector('.toasts')?.style.removeProperty('visibility'));

  // Enter valid PIN & submit
  await page.getByTestId('seal-studio-pin').fill('8888');
  await page.getByTestId('seal-studio-submit').click();
  await page.getByTestId('seal-studio').waitFor({ state: 'detached', timeout: 10000 });

  const outPdfPath = path.join(workDir, '出口购销合同-draft-已盖章.pdf');
  const outExists = fs.existsSync(outPdfPath);
  const reloadedOut = outExists ? await PDFDocument.load(fs.readFileSync(outPdfPath)) : null;
  const origUnchanged = crypto.createHash('sha256').update(fs.readFileSync(srcPdfPath)).digest('hex') === srcHash;
  check('非破坏性 PDF 盖章 + 多页骑缝章输出有效副本并保持原文件 0 改动', outExists && origUnchanged && reloadedOut?.getPageCount() === 3 && fs.statSync(outPdfPath).size > srcPdfBytes.length);

  // Check Detail sidebar shows version group & 盖章 button, and audit table shows 软件盖章 with linked file
  await page.getByTestId('detail').waitFor({ timeout: 5000 });
  const detailTxt = await page.getByTestId('detail').innerText();
  check('版本组归档 & 详情页直达：已盖章副本自动归入同版本组并保留「盖章」入口', detailTxt.includes('版本历史') && detailTxt.includes('已盖章') && (await page.getByTestId('detail-stamp-btn').count()) === 1);

  const sealLogRow = page.getByTestId('admin-seal-log-row').filter({ hasText: '软件盖章' });
  await sealLogRow.waitFor({ timeout: 5000 });
  const linkTxt = await sealLogRow.getByTestId('seal-log-file-link').innerText();
  check('用印台账闭环：流水记录自动挂载已盖章副本原件可点击定位', linkTxt === '出口购销合同-draft-已盖章.pdf');

  // Verify per-seal filter, CSV export (BOM + escaping) & Markdown ledger copy
  await page.getByTestId('admin-seal-new').click();
  await page.getByTestId('item-code-input').fill('GZ-02');
  await page.getByTestId('item-name-input').fill('合同专用章');
  await page.getByTestId('admin-item-save').click();
  await page.getByTestId('admin-seal-card').filter({ hasText: '合同专用章' }).waitFor({ timeout: 5000 });
  const secondOptVal = await page.locator('[data-testid="admin-seal-filter"] option').filter({ hasText: '合同专用章' }).getAttribute('value');
  await page.getByTestId('admin-seal-filter').selectOption(secondOptVal);
  await page.waitForTimeout(150);
  const filteredEmptyCount = await page.getByTestId('admin-seal-log-row').count();
  await page.getByTestId('admin-seal-filter').selectOption('0');
  await page.waitForTimeout(150);
  const allSealLogCount = await page.getByTestId('admin-seal-log-row').count();
  check('按印章筛选流水：未用印印章筛选为 0 条、切回全部恢复显示', filteredEmptyCount === 0 && allSealLogCount >= 2, `0 vs ${allSealLogCount}`);

  await page.getByTestId('admin-seal-ledger-copy').click();
  const clip = await page.evaluate(() => navigator.clipboard?.readText?.().catch(() => ''));
  const ledgerViaApi = await page.evaluate(() => window.suku.call('adminExportSealLedger'));
  check('《用印台账》Markdown 导出包含双模式用印与对方单位', ledgerViaApi.includes('软件盖章') && ledgerViaApi.includes('在柜用印') && ledgerViaApi.includes('KS ROCK LLC'), clip ? 'clipboard ok' : 'api ok');

  const sealCsv = await page.evaluate(() => window.suku.call('adminExportSealLedgerCsv'));
  check('用印台账 Excel CSV 导出含 UTF-8 BOM 与完整审计列', typeof sealCsv === 'string' && sealCsv.startsWith('\uFEFF') && sealCsv.includes('KS ROCK LLC') && sealCsv.includes('文枢贸易公章'));

  await page.getByTestId('detail-close').click().catch(() => undefined);
  await page.evaluate(() => document.querySelector('.toasts')?.style.setProperty('visibility', 'hidden'));
  for (const [themeId, label] of THEMES) {
    await setThemeAttr(page, themeId);
    await page.waitForTimeout(180);
    await page.screenshot({ path: path.join(shotsDir, `seals-v0.4.7-${label}.png`) });
  }
  await setThemeAttr(page, 'standard');
} finally {
  if (app) await app.close().catch(() => undefined);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
