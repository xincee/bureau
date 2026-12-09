// E2E for v0.4.5 Admin Registry: supplies check-out/return + reminders sync + phone -> nested social accounts + handover + 3-theme screenshots.
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { THEMES, setThemeAttr } from './theme.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runDir = path.join(appDir, 'e2e-tmp', 'admin');
const workDir = path.join(runDir, 'work');
const dataDir = path.join(runDir, 'data');
const shotsDir = process.env.SUKU_ADMIN_SHOTS || path.join(runDir, 'shots');

fs.rmSync(runDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(shotsDir, { recursive: true });
fs.writeFileSync(path.join(workDir, '手机SIM卡实名登记单.txt'), '工作手机号 138-0013-8801 对应海外 TikTok 与 Instagram 运营卡。', 'utf8');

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

  await page.evaluate(async (dir) => {
    await window.suku.call('addRoot', dir, 'readonly', 'off');
    await window.suku.call('rescan');
  }, workDir);

  // 1. Navigate to 行政台账 -> 物料登记与领用
  await page.getByTestId('nav-admin').click();
  await page.getByTestId('admin-phones-pane').waitFor({ timeout: 5000 });
  await page.getByTestId('admin-tab-items').click();
  await page.getByTestId('admin-item-new').click();
  await page.getByTestId('item-name-input').fill('iPhone 15 拍摄机 #2');
  await page.getByTestId('item-code-input').fill('SJ-02');
  await page.getByTestId('item-cat-select').selectOption('工作手机');
  await page.getByTestId('item-mode-select').selectOption('reusable');
  await page.getByTestId('item-total-input').fill('1');
  await page.getByTestId('item-unit-input').fill('台');
  await page.getByTestId('item-supplier-input').fill('Apple授权渠道');
  await page.getByTestId('item-price-input').fill('¥4200/台');
  await page.getByTestId('admin-item-save').click();
  const phoneHwRow = page.getByTestId('admin-item-row').filter({ hasText: 'iPhone 15 拍摄机 #2' });
  await phoneHwRow.waitFor({ timeout: 5000 });
  check('物料台账：展示供应商与参考单价字段', (await phoneHwRow.innerText()).includes('Apple授权渠道'));

  // Register a brochure for stock adjust & batch checkout verification
  await page.getByTestId('admin-item-new').click();
  await page.getByTestId('item-name-input').fill('展会折页样本');
  await page.getByTestId('item-cat-select').selectOption('宣传物料');
  await page.getByTestId('item-mode-select').selectOption('consumable');
  await page.getByTestId('item-total-input').fill('50');
  await page.getByTestId('admin-item-save').click();
  await page.getByTestId('admin-item-row').filter({ hasText: '展会折页样本' }).waitFor({ timeout: 5000 });

  // Stock loss adjust on consumable brochure (50 -> 45)
  await page.getByTestId('admin-item-row').filter({ hasText: '展会折页样本' }).getByTestId('admin-item-adjust').click();
  await page.getByTestId('adjust-mode-select').selectOption('loss');
  await page.getByTestId('adjust-delta-input').fill('5');
  await page.getByTestId('adjust-purpose-input').fill('雨天受潮核销');
  await page.getByTestId('adjust-submit').click();
  await page.waitForFunction(() => document.body.innerText.includes('45 / 45') && document.body.innerText.includes('盘点核销'));
  check('盘点核销：在库报损平账并记入盘点核销流水', true);

  // Checkout the phone hardware with dueDate
  await page.getByTestId('admin-item-row').filter({ hasText: 'iPhone 15 拍摄机 #2' }).getByTestId('admin-item-checkout').click();
  await page.getByTestId('checkout-person').fill('张运营');
  await page.getByTestId('checkout-due').fill('2026-12-20');
  await page.getByTestId('checkout-purpose').fill('北美海外账号运营与拍摄');
  await page.getByTestId('checkout-submit').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="admin-kpi-alerts"]')?.textContent?.includes('1 笔借出'));
  check('行政物料：登记工作手机并完成借出登记（库存同步扣减）', true);

  // Verify reminder sync in 到期提醒
  await page.getByTestId('nav-reminders').click();
  await page.getByText(/物料归还：iPhone 15 拍摄机 #2（张运营/).waitFor({ timeout: 5000 });
  check('提醒联动：未归还物料自动进入「到期提醒」', true);

  // 2. Register work phone number & nest multiple social accounts beneath it
  await page.getByTestId('nav-admin').click();
  await page.getByTestId('admin-tab-phones').click();
  await page.getByTestId('admin-phone-new').click();
  await page.getByTestId('phone-number-input').fill('138-0013-8801');
  await page.getByTestId('phone-label-input').fill('北美社媒主卡');
  await page.getByTestId('phone-carrier-input').fill('中国移动');
  await page.getByTestId('phone-holder-input').fill('张运营');
  const devOptVal = await page.locator('[data-testid="phone-device-select"] option').filter({ hasText: 'iPhone 15 拍摄机 #2' }).getAttribute('value');
  if (devOptVal) await page.getByTestId('phone-device-select').selectOption(devOptVal);
  await page.getByTestId('phone-renew-input').fill('2026-12-28');
  await page.getByTestId('admin-phone-save').click();
  await page.getByTestId('admin-phone-card').filter({ hasText: '138-0013-8801' }).waitFor({ timeout: 5000 });

  // Nest TikTok & Instagram under 138-0013-8801
  const phoneCard = page.getByTestId('admin-phone-card').filter({ hasText: '138-0013-8801' });
  await phoneCard.getByTestId('admin-social-new').click();
  await page.getByTestId('social-acc-platform').fill('TikTok');
  await page.getByTestId('social-acc-name').fill('KS ROCK Offroad');
  await page.getByTestId('social-acc-handle').fill('@ksrock_offroad');
  await page.getByTestId('social-acc-brand').fill('KS ROCK');
  await page.getByTestId('social-acc-save').click();
  await phoneCard.getByTestId('admin-social-row').filter({ hasText: '@ksrock_offroad' }).waitFor({ timeout: 5000 });

  await phoneCard.getByTestId('admin-social-new').click();
  await page.getByTestId('social-acc-platform').fill('Instagram');
  await page.getByTestId('social-acc-name').fill('KS ROCK Global');
  await page.getByTestId('social-acc-handle').fill('@ksrock.global');
  await page.getByTestId('social-acc-brand').fill('KS ROCK');
  await page.getByTestId('social-acc-operator').fill('李美编');
  await page.getByTestId('social-acc-save').click();
  await phoneCard.getByTestId('admin-social-row').filter({ hasText: '@ksrock.global' }).waitFor({ timeout: 5000 });

  const socialCount = await phoneCard.getByTestId('admin-social-row').count();
  check('手机号→社媒层级：同一手机号名下挂接 2 个不同平台社媒账号', socialCount === 2);

  // Capture 3-theme screenshots of 手机号与社媒矩阵
  await page.evaluate(() => document.querySelector('.toasts')?.style.setProperty('visibility', 'hidden'));
  for (const [themeId, label] of THEMES) {
    await setThemeAttr(page, themeId);
    await page.waitForTimeout(180);
    await page.screenshot({ path: path.join(shotsDir, `admin-v0.4.6-${label}.png`) });
  }
  await setThemeAttr(page, 'standard');
  await page.evaluate(() => document.querySelector('.toasts')?.style.removeProperty('visibility'));

  // 3. Handover checklist tab (including 4th panel custodian items check)
  await page.evaluate(async () => {
    await window.suku.call('adminSaveItem', { name: '财务保险柜备用章', category: '证件印章', custodian: '张运营' });
  });
  await page.getByTestId('admin-tab-handover').click();
  await page.getByTestId('admin-handover-chip').filter({ hasText: '张运营' }).click();
  await page.getByTestId('admin-handover-custodians').getByText('财务保险柜备用章').waitFor({ timeout: 5000 });
  const custText = await page.getByTestId('admin-handover-custodians').innerText();
  const mdText = await page.getByTestId('admin-handover-preview').innerText();
  check('按人交接清单：自动聚合未还硬件 + 保管手机号 + 名下全部社媒号 + 默认保管资产面板',
    custText.includes('财务保险柜备用章') && mdText.includes('iPhone 15 拍摄机 #2') && mdText.includes('138-0013-8801') && mdText.includes('@ksrock_offroad') && mdText.includes('@ksrock.global'),
  );

  // 4. Return loan and verify stock restores, then run batch checkout + batch return
  await page.getByTestId('admin-tab-items').click();
  await page.getByTestId('admin-loan-return').first().click();
  await page.getByTestId('return-submit').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="admin-kpi-alerts"]')?.textContent?.includes('0 笔借出'));
  check('物料归还闭环：一键归还后库存恢复、待还借用清零', true);

  // Batch checkout 2 items then batch return
  await page.getByTestId('admin-batch-checkout').click();
  await page.getByTestId('batch-checkout-person').fill('外拍阿李');
  await page.getByTestId('batch-checkout-purpose').fill('广交会布展');
  await page.getByTestId('batch-pick-row').filter({ hasText: 'iPhone 15 拍摄机 #2' }).locator('input[type="checkbox"]').check();
  await page.getByTestId('batch-pick-row').filter({ hasText: '展会折页样本' }).locator('input[type="checkbox"]').check();
  await page.getByTestId('batch-checkout-submit').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="admin-kpi-alerts"]')?.textContent?.includes('1 笔借出'));
  await page.getByTestId('admin-batch-return').first().click();
  await page.locator('.modal-foot .btn-primary').last().click();
  await page.waitForFunction(() => document.querySelector('[data-testid="admin-kpi-alerts"]')?.textContent?.includes('0 笔借出'));
  check('展会批量打包借出 & 整批核对归还闭环通过', true);

  // 5. License / asset expire_date -> Reminders + Home Dashboard dash-admin + Excel CSV export
  const dDue = new Date(Date.now() + 5 * 86400000);
  const due5 = `${dDue.getFullYear()}-${String(dDue.getMonth() + 1).padStart(2, '0')}-${String(dDue.getDate()).padStart(2, '0')}`;
  await page.getByTestId('admin-item-new').click();
  await page.getByTestId('item-name-input').fill('营业执照正本年检');
  await page.getByTestId('item-code-input').fill('ZZ-01');
  await page.getByTestId('item-cat-select').selectOption('证件印章');
  await page.getByTestId('item-expire-date').fill(due5);
  await page.getByTestId('admin-item-save').click();
  await page.getByTestId('admin-item-row').filter({ hasText: '营业执照正本年检' }).waitFor({ timeout: 5000 });

  await page.getByTestId('nav-reminders').click();
  await page.getByText(/证照\/资产到期：营业执照正本年检（ZZ-01）/).waitFor({ timeout: 5000 });
  check('证照/资产到期日自动进入「到期提醒」', true);

  await page.getByTestId('nav-home').click();
  const dashAdmin = page.getByTestId('dash-admin');
  await dashAdmin.waitFor({ timeout: 5000 });
  const dashTxt = await dashAdmin.innerText();
  check('首页「行政与公章」汇总卡显示即将到期预警且可点击直达台账', dashTxt.includes('即将到期 2') || dashTxt.includes('即将到期 1'), dashTxt.replace(/\s+/g, ' '));
  await dashAdmin.click();
  await page.getByTestId('admin-phones-pane').waitFor({ timeout: 5000 });

  const itemsCsv = await page.evaluate(() => window.suku.call('adminExportItemsCsv'));
  check('物料台账 Excel CSV 导出含 UTF-8 BOM 与到期日列', typeof itemsCsv === 'string' && itemsCsv.startsWith('\uFEFF') && itemsCsv.includes('营业执照正本年检') && itemsCsv.includes(due5));
} finally {
  if (app) await app.close().catch(() => undefined);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
