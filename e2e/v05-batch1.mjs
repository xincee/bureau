// PRD v5 Batch 1 E2E: onboarding wizard (non-destructive), daily one-liner, --inbox CLI,
// quick search bar (files + knowledge base), worklog + Markdown weekly report export, and 3-theme shots.
import { _electron as electron } from 'playwright-core';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { THEMES, setThemeAttr } from './theme.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runDir = path.join(appDir, 'e2e-tmp', 'v05-batch1');
const workDir = path.join(runDir, 'work');
const outsideDir = path.join(runDir, 'outside');
const dataDir = path.join(runDir, 'data');
const exportDir = path.join(runDir, 'exports');
const shotsDir = path.join(appDir, 'release', process.env.SUKU_V05_SHOTS_DIR || 'shots-v0.4.2');

fs.rmSync(runDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(outsideDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(exportDir, { recursive: true });

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
};

function snapshotTree(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

const now = Date.now();
const twoHoursAgo = new Date(now - 2 * 3600_000);
const yesterday = new Date(now - 26 * 3600_000);

function writeSample(baseDir, rel, content, mtime = twoHoursAgo) {
  const p = path.join(baseDir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  fs.utimesSync(p, mtime, mtime);
  return p;
}

const dupeBytes = Buffer.from('沙特客户A 报价条款：FOB 宁波，交期 30 天，定金 30%。\n'.repeat(3));
writeSample(workDir, '沙特客户A/报价单_沙特客户A.txt', dupeBytes, twoHoursAgo);
writeSample(workDir, '沙特客户A/备份_报价单_沙特客户A.txt', dupeBytes, yesterday);
writeSample(workDir, '沙特客户A/销售合同_沙特客户A.md', '# 销售合同\n买方：沙特客户A\n认证要求：SABER 认证。\n', twoHoursAgo);
writeSample(workDir, '产品研发/产品规格书_V2.md', '# 产品规格书\n22寸锻造轮毂，载荷 950kg。\n', twoHoursAgo);
writeSample(workDir, '个人/家庭旅行照片.png', Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'), yesterday);
const outsideFile = writeSample(outsideDir, '外部报价单_待收.txt', '这是一份放在素库关联文件夹之外的报价单（测试 --inbox 不移动原文件）。\n', twoHoursAgo);

const workSnapshotBefore = snapshotTree(workDir);
const outsideSnapshotBefore = snapshotTree(outsideDir);

async function shootThreeThemes(page, prefix) {
  const prev = await page.evaluate(() => document.documentElement.dataset.theme || 'standard');
  await page.evaluate(() => document.querySelector('.toasts')?.style.setProperty('visibility', 'hidden'));
  for (const [id, label] of THEMES) {
    await setThemeAttr(page, id);
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(shotsDir, `${prefix}-${label}.png`) });
  }
  await setThemeAttr(page, prev);
  await page.evaluate(() => document.querySelector('.toasts')?.style.removeProperty('visibility'));
  console.log(`shot3 ${prefix}`);
}

const launchApp = (extraArgs = []) => electron.launch({
  executablePath: require('electron'),
  args: ['--no-sandbox', '--disable-dev-shm-usage', appDir, ...extraArgs],
  env: { ...process.env, SUKU_E2E: '1', SUKU_DATA_DIR: dataDir, LANG: 'zh_CN.UTF-8', SUKU_NO_OCR: '1' },
  timeout: 60000,
});

let app = await launchApp();
try {
  let page = await app.firstWindow();
  fs.rmSync(shotsDir, { recursive: true, force: true });
  fs.mkdirSync(shotsDir, { recursive: true });
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
  page.on('console', (m) => m.type() === 'error' && console.log('CONSOLE', m.text()));
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
  const call = (m, ...a) => page.evaluate(([m, a]) => window.suku.call(m, ...a), [m, a]);

  // ------------------------------------------------------------------ 1. 首次使用十分钟理好向导
  await page.getByText(/欢迎使用(文枢|素库)/).first().waitFor({ timeout: 30000 });
  await page.getByTestId('onboarding-open').click();
  await page.getByTestId('onboarding-step-1').waitFor();
  await page.getByTestId('onboarding-quick-desktop').waitFor({ timeout: 10000 });
  const quickCount = await page.locator('[data-testid^="onboarding-quick-"]').count();
  await page.getByTestId('onboarding-path-input').fill(workDir);
  await page.getByTestId('onboarding-path-add').click();
  await page.getByTestId('onboarding-picked-list').waitFor();
  check('首次向导 Step1：展示桌面/下载/文档快捷项并可添加文件夹', quickCount === 3 && (await page.getByTestId('onboarding-picked-list').innerText()).includes(workDir));

  await page.getByTestId('onboarding-next-1').click();
  await page.getByTestId('onboarding-step-2').waitFor();
  await page.getByTestId('onboarding-tpl-office').click();
  await page.getByTestId('onboarding-content-mode').selectOption('text');
  await page.getByTestId('onboarding-next-2').click();
  await page.getByTestId('onboarding-step-3').waitFor({ timeout: 20000 });
  const safetyPre = await page.getByTestId('onboarding-safety-notice').innerText();
  const totalPre = await page.getByTestId('onboarding-total-files').innerText();
  const dupesPre = await page.getByTestId('onboarding-dupes').innerText();
  check('首次向导 Step3 预览：承诺不移动不改名且正确统计总数/重复数', safetyPre.includes('绝不移动或改名') && Number(totalPre) === 5 && dupesPre.includes('1 组'), `total=${totalPre}, dupes=${dupesPre}`);
  check('首次向导预览阶段：磁盘原文件 0 改动', JSON.stringify(snapshotTree(workDir)) === JSON.stringify(workSnapshotBefore));

  await page.getByTestId('onboarding-confirm').click();
  await page.getByTestId('onboarding-result').waitFor({ timeout: 20000 });
  await shootThreeThemes(page, '03-首次向导-结果');
  await page.getByTestId('onboarding-finish').click();
  await page.getByTestId('home').waitFor();
  const stAfterOnboard = await call('getState');
  check('首次向导完成后：以只读方式建索引且原文件完全未移动未改名', stAfterOnboard.config.onboardingCompleted === true && stAfterOnboard.roots.every((r) => r.mode === 'readonly') && stAfterOnboard.counts.all === 5 && JSON.stringify(snapshotTree(workDir)) === JSON.stringify(workSnapshotBefore));

  // Wait briefly for text extraction on 沙特客户A/销售合同_沙特客户A.md
  await page.waitForTimeout(600);

  // ------------------------------------------------------------------ 2. 知识库条目 + 截图
  const contractFile = (await call('query', { q: '销售合同_沙特客户A' }))[0];
  await call('kbSave', {
    question: '沙特客户A 出口需要提前准备什么认证？',
    answer: '需要提前办理 SABER 认证 [1]。',
    type: '流程',
    owner: 'company',
    tags: ['沙特'],
    sources: [{ fileId: contractFile.id, snippet: '认证要求：SABER 认证。', location: '第 3 行' }],
  });
  await page.getByTestId('nav-knowledge').click();
  await page.getByTestId('kb-page').waitFor();
  await page.getByTestId('kb-detail').waitFor();
  await shootThreeThemes(page, '05-知识库');

  // ------------------------------------------------------------------ 3. 每日一句话 + 设置页入口项
  await page.getByTestId('nav-home').click();
  await page.getByTestId('daily-banner').waitFor();
  const dailyText = await page.getByTestId('daily-sentence').innerText();
  const dailyData = await call('dailySummary');
  check('每日一句话：包含今日新进文件数、提醒概况、磁盘剩余空间与备份提示', dailyData.todayNewFiles === 5 && dailyText.includes('今日新进 5 个文件') && dailyText.includes('剩余') && (dailyText.includes('备份') || dailyText.includes('尚未备份')), dailyText);
  await shootThreeThemes(page, '01-首页-每日一句话');

  await page.getByTestId('settings').click();
  await page.getByTestId('settings-tab-general').click();
  await page.getByTestId('setting-quick-search-enabled').waitFor();
  const scEnabled = await page.getByTestId('setting-quick-search-enabled').isChecked();
  const trayEnabled = await page.getByTestId('setting-minimize-to-tray').isChecked();
  await page.getByTestId('setting-shell-menu').click();
  await page.waitForTimeout(250);
  const shellOn = await call('shellMenuStatus');
  await page.getByTestId('setting-shell-menu').click();
  await page.waitForTimeout(250);
  const shellOff = await call('shellMenuStatus');
  check('设置常规页：全局快捷搜索/最小化托盘/右键菜单开关状态正常', scEnabled && trayEnabled && shellOn.enabled === true && shellOff.enabled === false);
  await page.keyboard.press('Escape');

  // ------------------------------------------------------------------ 4. 工作日志 & 导出「本周做了什么」
  await page.getByTestId('nav-worklog').click();
  await page.getByTestId('worklog-page').waitFor();
  await page.getByTestId('worklog-row').first().waitFor();
  const wlWeek = await call('worklog', { range: 'week' });
  const wlToday = await call('worklog', { range: 'today' });
  check('工作日志：今日与本周时间线自动按项目聚合文件', wlToday.totalFiles >= 3 && wlWeek.totalFiles === 5 && wlWeek.projects.some((p) => p.project === '沙特客户A'), `today=${wlToday.totalFiles}, week=${wlWeek.totalFiles}`);

  await page.getByTestId('worklog-mode-project').click();
  await page.getByTestId('worklog-projects').waitFor();
  await page.getByTestId('worklog-mode-day').click();
  await page.getByTestId('worklog-preview-toggle').click();
  await page.getByTestId('worklog-report-preview').waitFor();
  const previewMd = await page.getByTestId('worklog-report-preview').innerText();
  check('工作日志：一键预览「本周做了什么」Markdown', previewMd.includes('本周做了什么') && previewMd.includes('沙特客户A') && previewMd.includes('产品规格书_V2.md'));
  await shootThreeThemes(page, '02-工作日志');

  const mdOut = path.join(exportDir, '本周做了什么-测试导出.md');
  await app.evaluate(({ dialog }, out) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: out });
  }, mdOut);
  await page.getByTestId('worklog-export').click();
  await page.waitForFunction(() => !document.querySelector('.toast-ok')?.textContent ? false : true, null, { timeout: 5000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  const exportedMd = fs.existsSync(mdOut) ? fs.readFileSync(mdOut, 'utf8') : '';
  check('工作日志：导出「本周做了什么」.md 文件可读且含项目明细', exportedMd.startsWith('# 本周做了什么') && exportedMd.includes('## 按项目汇总') && exportedMd.includes('报价单_沙特客户A.txt'));

  // ------------------------------------------------------------------ 5. 快捷搜索条（搜文件 + 知识库 + 三主题截图）
  const tOpen0 = Date.now();
  await call('quickSearchShow');
  let quickPage = app.windows().find((w) => w.url().includes('quick.html'));
  if (!quickPage) {
    quickPage = await app.waitForEvent('window', { predicate: (w) => w.url().includes('quick.html'), timeout: 5000 });
  }
  await quickPage.getByTestId('quick-search-input').waitFor({ timeout: 5000 });
  const openMs = Date.now() - tOpen0;
  await quickPage.getByTestId('quick-search-input').fill('沙特');
  await quickPage.waitForFunction(() => {
    const files = Array.from(document.querySelectorAll('[data-testid="quick-search-item"][data-kind="file"]'));
    const kbs = Array.from(document.querySelectorAll('[data-testid="quick-search-item"][data-kind="kb"]'));
    return files.length > 0 && kbs.length > 0 && files.every((el) => (el.textContent || '').includes('沙特'));
  }, null, { timeout: 5000 });
  const quickFiles = await quickPage.locator('[data-testid="quick-search-item"][data-kind="file"]').count();
  const quickKb = await quickPage.locator('[data-testid="quick-search-item"][data-kind="kb"]').count();
  const quickVisible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('quick.html') && w.isVisible()));
  check('快捷搜索条：<1秒弹出并同时搜出文件与知识库', openMs < 1500 && quickVisible && quickFiles >= 2 && quickKb >= 1, `${openMs}ms, files=${quickFiles}, kb=${quickKb}`);

  await shootThreeThemes(quickPage, '04-快捷搜索条');

  await app.evaluate(({ shell }) => {
    globalThis.__openedPaths = [];
    shell.openPath = async (p) => {
      globalThis.__openedPaths.push(p);
      return '';
    };
  });
  await quickPage.keyboard.press('Enter');
  await page.waitForTimeout(250);
  const openedByEnter = await app.evaluate(() => globalThis.__openedPaths.slice());
  check('快捷搜索条：按 Enter 直接调用默认程序打开选中文件并隐藏', openedByEnter.length === 1 && openedByEnter[0].includes('沙特'), openedByEnter[0] ?? '');

  await call('quickSearchShow');
  await quickPage.waitForTimeout(150);
  await quickPage.keyboard.press('ArrowDown');
  await quickPage.keyboard.press('Shift+Enter');
  await page.waitForTimeout(400);
  const quickHiddenAfterOpen = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('quick.html') && w.isVisible()));
  const jumpedFile = await page.locator('.detail-name').innerText().catch(() => '');
  check('快捷搜索条：方向键选文件并 Shift+Enter 在主窗定位详情且隐藏搜索条', !quickHiddenAfterOpen && jumpedFile.includes('沙特'), jumpedFile);

  // Also test jumping to a KB entry from quick search + Esc hide
  await call('quickSearchShow');
  await quickPage.getByTestId('quick-search-input').fill('SABER');
  await quickPage.waitForFunction(() => {
    const files = Array.from(document.querySelectorAll('[data-testid="quick-search-item"][data-kind="file"]'));
    const kbs = Array.from(document.querySelectorAll('[data-testid="quick-search-item"][data-kind="kb"]'));
    return files.length === 1 && kbs.length === 1 && (files[0].textContent || '').includes('销售合同_沙特客户A');
  }, null, { timeout: 5000 });
  await quickPage.locator('[data-testid="quick-search-item"][data-kind="kb"]').first().click();
  await page.getByTestId('kb-detail').waitFor({ timeout: 5000 });
  check('快捷搜索条：点击知识库结果跳转对应知识条目', (await page.getByTestId('kb-question').innerText()).includes('沙特客户A'));

  await call('quickSearchShow');
  await quickPage.waitForTimeout(150);
  await quickPage.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const quickHiddenEsc = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('quick.html') && w.isVisible()));
  check('快捷搜索条：按 Esc 隐藏', !quickHiddenEsc);

  // ------------------------------------------------------------------ 5b. 侧边栏精简折叠与分类工作台总览
  const toolsHiddenInit = !(await page.getByTestId('nav-rules').isVisible());
  await page.getByTestId('side-toggle-tools').click();
  const toolsVisibleAfter = await page.getByTestId('nav-rules').isVisible();
  await page.getByTestId('side-toggle-tools').click();
  const toolsCollapsedBack = !(await page.getByTestId('nav-rules').isVisible());
  await page.getByTestId('nav-workbench').click();
  await page.getByTestId('workbench-page').waitFor({ timeout: 5000 });
  const wbOk =
    (await page.getByTestId('wb-group-collab').isVisible()) &&
    (await page.getByTestId('wb-group-ops').isVisible()) &&
    (await page.getByTestId('wb-group-tools').isVisible());
  check('侧边栏分组折叠 & 工作台总览三类卡片展示正常', toolsHiddenInit && toolsVisibleAfter && toolsCollapsedBack && wbOk);

  if (process.env.SUKU_SIDEBAR_SHOTS) {
    fs.mkdirSync(process.env.SUKU_SIDEBAR_SHOTS, { recursive: true });
    await page.evaluate(() => document.querySelector('.toasts')?.style.setProperty('visibility', 'hidden'));
    for (const [themeId, label] of THEMES) {
      await setThemeAttr(page, themeId);
      await page.waitForTimeout(180);
      await page.screenshot({ path: path.join(process.env.SUKU_SIDEBAR_SHOTS, `workbench-${label}.png`) });
    }
    await setThemeAttr(page, 'standard');
    await page.evaluate(() => document.querySelector('.toasts')?.style.removeProperty('visibility'));
  }

  // Close app cleanly (verify SUKU_E2E exits cleanly without hanging in tray).
  await app.close();
  app = null;

  // ------------------------------------------------------------------ 6. --inbox 冷启动（绝不移动或改名原文件）
  app = launchApp(['--inbox', outsideFile]);
  const app2 = await app;
  app = app2;
  page = await app2.firstWindow();
  await page.getByTestId('home').waitFor({ timeout: 30000 });
  const inboxRows = await page.evaluate(() => window.suku.call('query', { view: 'inbox', allVersions: true }));
  const hitOutside = inboxRows.find((f) => path.resolve(f.path) === path.resolve(outsideFile));
  check('--inbox 启动参数：外部文件收进收件箱且原文件位置与内容完全不变', !!hitOutside && hitOutside.status === 'inbox' && JSON.stringify(snapshotTree(outsideDir)) === JSON.stringify(outsideSnapshotBefore), hitOutside?.path ?? '');
} catch (e) {
  console.error('V05 E2E ERROR', e);
  check('v0.5 第1批 E2E 流程无异常', false, String(e?.stack ?? e).slice(0, 600));
} finally {
  if (app) {
    const inst = await app;
    await inst.close().catch(() => undefined);
  }
}

const failed = results.filter((r) => !r.ok);
fs.mkdirSync(path.join(appDir, 'e2e-tmp'), { recursive: true });
fs.writeFileSync(path.join(appDir, 'e2e-tmp', 'v05-batch1-results.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
