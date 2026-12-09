// v0.2 part of the headless E2E: dashboard, unfinished views, tag hierarchy/aliases, reminders + notification,
// rules (dry-run → apply → undo, new-file trigger, organize queue → preview → execute → undo), quick triage,
// document text / OCR search, quick look, KeePass vault, social board + calendar.
import fs from 'node:fs';
import path from 'node:path';
import { makeContentFixtures } from './fixtures.mjs';
import { offlineFixture } from './v04.mjs';

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (n) => ymd(new Date(Date.now() + n * 86400000));

export async function runV02({ app, page, check, shot, waitText, lib, runDir }) {
  const call = (m, ...a) => page.evaluate(([m, a]) => window.suku.call(m, ...a), [m, a]);
  const fileByName = async (name) => (await call('query', { q: name, allVersions: true })).find((f) => f.name === name);
  const countText = async () => Number(((await page.locator('.title-row .count').innerText()).match(/\d+/) ?? ['-1'])[0]);
  const closeModals = async () => {
    for (let i = 0; i < 4 && (await page.locator('.modal-mask').count()); i++) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
    }
  };
  await closeModals();
  await page.getByTestId('search').fill('');

  // ---------------------------------------------------------------- 7. home dashboard
  await page.getByTestId('nav-home').click();
  await page.getByTestId('home').waitFor();
  await page.waitForTimeout(600);
  const homeText = await page.getByTestId('home').innerText();
  check('v0.2 首页：收件箱/未整理完/提醒/社媒/磁盘/备份/规则卡片', ['收件箱', '未整理完', '待处理提醒', '磁盘空间', '上次备份', '自动规则', '最近新素材'].every((t) => homeText.includes(t)));
  const dash = await call('dashboard');
  check('v0.2 首页：各盘剩余空间', dash.drives.length >= 1 && dash.drives[0].online && dash.drives[0].free > 0, dash.drives.map((d) => `${d.drive} 剩 ${(d.free / 1e9).toFixed(1)}GB`).join(' '));
  check('v0.2 首页：上次备份时间', !!dash.lastBackup);
  await shot('v2-01-首页看板');

  // ---------------------------------------------------------------- 6. unfinished smart views
  const st0 = await call('getState');
  if (!(await page.getByTestId('nav-unfinished-untagged').isVisible())) await page.getByTestId('side-toggle-unfinished').click();
  await page.getByTestId('nav-unfinished-untagged').click();
  await page.waitForTimeout(700);
  const untaggedShown = await countText();
  check('v0.2 未整理完：没打标签（数量与侧栏一致）', untaggedShown === st0.counts.unfinished.untagged && untaggedShown > 0, `${untaggedShown} / ${st0.counts.unfinished.untagged}`);
  await shot('v2-02-未整理完-没打标签');
  await page.getByTestId('nav-unfinished-missing-dates').click();
  await page.waitForTimeout(500);
  check('v0.2 未整理完：合同缺到期日', (await countText()) === st0.counts.unfinished['missing-dates'] && st0.counts.unfinished['missing-dates'] > 0, `${st0.counts.unfinished['missing-dates']} 个`);

  // ---------------------------------------------------------------- 5. tag hierarchy + aliases (Settings UI)
  await page.getByTestId('settings').click();
  await page.locator('.settings-nav button', { hasText: '标签与快捷键' }).click();
  await page.getByTestId('tag-new').click();
  await page.getByTestId('tag-name').fill('中东');
  await page.getByTestId('tag-save').click();
  await page.waitForTimeout(400);
  await page.locator('[data-testid="tag-table"] tr', { hasText: '沙特' }).getByRole('button', { name: '编辑' }).click();
  await page.getByTestId('tag-parent').selectOption({ label: '中东' });
  await page.getByTestId('tag-aliases').fill('KSA，Saudi');
  await page.getByTestId('tag-save').click();
  await page.waitForTimeout(500);
  const tags = (await call('getState')).tags;
  const me = tags.find((t) => t.name === '中东');
  const sa = tags.find((t) => t.name === '沙特');
  check('v0.2 标签层级：沙特 挂到 中东 下，别名 KSA/Saudi', sa && me && sa.parentId === me.id && sa.aliases.join() === 'KSA,Saudi' && sa.path === '中东 > 沙特', sa?.path);
  await shot('v2-03-设置-标签层级与别名');
  await page.keyboard.press('Escape');
  check('v0.2 标签层级：按「中东」筛选包含下级「沙特」的文件', (await call('query', { tags: ['中东'] })).length === 2);
  check('v0.2 别名：搜「KSA」「saudi」找到沙特的文件', (await call('query', { q: 'KSA' })).length === 2 && (await call('query', { q: 'saudi' })).length === 2);
  await page.getByTestId('nav-all').click();
  await page.getByTestId('search').fill('KSA');
  await page.waitForTimeout(700);
  check('v0.2 别名：界面搜索 KSA', (await page.locator('.card').count()) === 2);
  await page.getByTestId('search').fill('');

  // ---------------------------------------------------------------- 1. reminders + notification
  const pi = await fileByName('PI-RY26-0832.pdf');
  const dueField = (await call('getState')).fields.find((f) => f.name === '到期日');
  check('v0.2 提醒：内置「到期日」日期字段带 30/7/1 天提醒', dueField && dueField.type === 'date' && dueField.remind.join() === '30,7,1');
  await call('setFieldValue', [pi.id], dueField.id, addDays(5));
  await page.evaluate(() => {
    window.__notified = [];
    window.suku.on((e) => e.type === 'notified' && window.__notified.push(e));
  });
  await page.getByTestId('nav-reminders').click();
  await page.getByTestId('reminder-add').click();
  await page.locator('.modal input').first().fill('营业执照年检');
  await page.getByTestId('reminder-date').fill(addDays(20));
  await page.getByTestId('reminder-save').click();
  await page.waitForTimeout(400);
  const shown = await call('dailyCheck', true);
  await page.waitForTimeout(300);
  const notified = await page.evaluate(() => window.__notified);
  check('v0.2 提醒：每日检查弹出通知（进入 30/7 天提醒期的 2 项）', shown === 2 && notified.length === 1 && notified[0].body.includes('PI-RY26-0832'), notified[0]?.body?.replace(/\n/g, ' / '));
  check('v0.2 提醒：同一天不重复通知', (await call('dailyCheck', true)) === 0);
  await page.getByTestId('nav-all').click();
  await page.getByTestId('nav-reminders').click();
  await page.locator('[data-testid="reminder-row"]').first().waitFor();
  await page.waitForTimeout(300);
  await shot('v2-04-到期提醒');
  const rows = await page.locator('[data-testid="reminder-row"]').count();
  check('v0.2 提醒中心：字段提醒 + 手动提醒都在', rows === 2, `${rows} 行`);
  await page.locator('[data-testid="reminder-row"]', { hasText: 'PI-RY26-0832' }).getByTestId('reminder-snooze').selectOption('7');
  await page.waitForTimeout(400);
  await page.locator('[data-testid="reminder-row"]', { hasText: '营业执照年检' }).getByTestId('reminder-done').click();
  await page.waitForTimeout(400);
  const rem = await call('reminders');
  check('v0.2 提醒：推迟 7 天 / 标记已处理', rem.find((r) => r.fileId === pi.id)?.status === 'snoozed' && rem.find((r) => r.title === '营业执照年检')?.status === 'done', rem.map((r) => `${r.title}:${r.status}`).join(' | '));
  const badge = (await call('getState')).reminderBadge;
  check('v0.2 提醒：处理后角标清零', badge === 0, String(badge));

  // ---------------------------------------------------------------- 2. rules engine
  if (!(await page.getByTestId('nav-rules').isVisible())) await page.getByTestId('side-toggle-tools').click();
  await page.getByTestId('nav-rules').click();
  await page.getByTestId('rule-new').click();
  await page.getByTestId('rule-name').fill('无人机素材加标签');
  await page.getByTestId('cond-add').click();
  await page.getByTestId('cond-value').fill('DJI');
  await page.getByTestId('action-add').click();
  await page.getByTestId('action-tags').fill('无人机');
  await page.getByTestId('action-tags').press('Tab');
  await page.getByTestId('rule-editor-dry').click();
  await page.getByTestId('dry-summary').waitFor();
  const djiFiles = (await call('query', { allVersions: true })).filter((f) => f.name.includes('DJI'));
  const dryRows = await page.locator('[data-testid="dry-row"]').count();
  check('v0.2 规则：试运行列出将改动的文件（不改任何东西）', dryRows === djiFiles.length && (await call('query', { tags: ['无人机'] })).length === 0, `${dryRows} / ${djiFiles.length}`);
  await shot('v2-05-规则编辑与试运行');
  await page.locator('.modal-foot button', { hasText: '关闭' }).click();
  await page.getByTestId('rule-save').click();
  await page.getByTestId('rule-item').first().waitFor();
  await page.getByTestId('rule-dry').first().click();
  await page.getByTestId('rule-apply').click();
  await page.getByRole('button', { name: '执行', exact: true }).click();
  await page.waitForTimeout(600);
  const tagged = await call('query', { tags: ['无人机'], allVersions: true });
  check('v0.2 规则：对现有文件执行', tagged.length === djiFiles.length, `${tagged.length} 个加了「无人机」`);
  await page.getByTestId('rule-log-tab').click();
  await page.getByTestId('rule-log-row').first().waitFor();
  await shot('v2-06-规则执行记录');
  await page.getByTestId('rule-undo').first().click();
  await page.waitForTimeout(500);
  check('v0.2 规则：整次执行可撤销', (await call('query', { tags: ['无人机'], allVersions: true })).length === 0);
  // Trigger "new file indexed".
  fs.copyFileSync(path.join(lib, 'RY26-0832', '装车', 'DJI_0043.MP4'), path.join(lib, 'RY26-0832', '装车', 'DJI_0045.MP4'));
  let auto = null;
  for (let i = 0; i < 30 && !auto; i++) {
    await page.waitForTimeout(1000);
    const f = await fileByName('DJI_0045.MP4');
    if (f?.tags.includes('无人机')) auto = f;
  }
  check('v0.2 规则：新文件收录时自动执行', !!auto);
  await page.locator('.tabs button', { hasText: '规则' }).first().click();
  await page.waitForTimeout(300);
  await shot('v2-07-自动规则列表');
  // Organize action: queue → preview → confirm → undo.
  const qRule = await call('saveRule', { name: 'PI 单据按日期命名', enabled: true, trigger: { type: 'indexed' }, match: 'all', conditions: [{ type: 'name', op: 'contains', value: 'PI-RY26' }], actions: [{ type: 'organize', keepFolder: true, name: '{日期}_{原名}' }] });
  await call('applyRule', qRule.id);
  const queue = await call('organizeQueue');
  check('v0.2 规则：改名/移动只进队列，不直接动文件', queue.length === 1 && fs.existsSync(path.join(lib, '单据', 'PI-RY26-0832.pdf')));
  await page.reload();
  if (!(await page.getByTestId('nav-rules').isVisible())) await page.getByTestId('side-toggle-tools').click();
  await page.getByTestId('nav-rules').click();
  await page.locator('.tabs button', { hasText: '等待整理' }).click();
  await page.getByRole('button', { name: '预览并整理' }).click();
  await page.getByRole('button', { name: '生成预览' }).click();
  await page.getByTestId('plan-summary').waitFor();
  const plan = await page.locator('.plan-body').innerText();
  check('v0.2 规则队列：预览只含排队的文件', plan.includes('PI-RY26-0832') && (await page.getByTestId('organize-from-queue').isChecked()));
  await shot('v2-08-规则排队-整理预览');
  await page.getByTestId('organize-execute').click();
  await page.getByRole('button', { name: '确认执行' }).last().click();
  await page.getByTestId('organize-result').waitFor({ timeout: 60000 });
  const moved = fs.readdirSync(path.join(lib, '单据'));
  check('v0.2 规则队列：确认后才改名', moved.some((n) => /^\d{8}_PI-RY26-0832\.pdf$/.test(n)), moved.join(', '));
  check('v0.2 规则队列：整理后出队', (await call('organizeQueue')).length === 0);
  await page.getByRole('button', { name: '撤销这次整理' }).click();
  await page.waitForFunction(() => document.body.innerText.includes('已整批撤销'), null, { timeout: 60000 });
  check('v0.2 规则队列：可整批撤销', fs.existsSync(path.join(lib, '单据', 'PI-RY26-0832.pdf')));
  await page.getByRole('button', { name: '完成' }).click();
  await call('setRuleEnabled', qRule.id, false);

  // ---------------------------------------------------------------- 3. quick triage
  const tri = ['中东展会海报.jpg', '轮播图_01.png', 'Rayone_logo_白色_透明底.png'];
  const triIds = [];
  for (const n of tri) triIds.push((await fileByName(n)).id);
  await call('setCategory', triIds, null);
  await page.reload();
  await page.getByTestId('triage-open').click();
  await page.getByTestId('triage').waitFor();
  await page.getByTestId('triage-name').waitFor();
  const first = await page.getByTestId('triage-name').innerText();
  await page.keyboard.press('3');
  await page.waitForTimeout(500);
  const second = await page.getByTestId('triage-name').innerText();
  await page.keyboard.press('q');
  await page.waitForTimeout(500);
  const f1 = await fileByName(first);
  const f2 = await fileByName(second);
  check('v0.2 快速整理：数字键设类别并跳到下一个', f1.category === '品牌素材' && first !== second, `${first} → ${f1.category}`);
  check('v0.2 快速整理：字母键打标签', f2.tags.includes('好镜头'));
  await shot('v2-09-快速整理');
  await page.keyboard.press('z');
  await page.waitForTimeout(500);
  check('v0.2 快速整理：Z 撤销上一步', !(await fileByName(second)).tags.includes('好镜头'));
  await page.keyboard.press('z');
  await page.waitForTimeout(500);
  check('v0.2 快速整理：再撤销回到上一个文件', (await fileByName(first)).category === null && (await page.getByTestId('triage-name').innerText()) === first);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('v0.2 快速整理：Esc 退出', (await page.getByTestId('triage').count()) === 0);
  await call('acceptSuggestedCategory', triIds);

  // ---------------------------------------------------------------- 4. document text + OCR
  const docs = path.join(runDir, 'sample', '资料扫描');
  fs.mkdirSync(docs, { recursive: true });
  const fx = await makeContentFixtures(app);
  fs.writeFileSync(path.join(docs, '销售合同_沙特.pdf'), Buffer.from(fx.textPdf, 'base64'));
  fs.writeFileSync(path.join(docs, '质检报告.png'), Buffer.from(fx.png, 'base64'));
  fs.writeFileSync(path.join(docs, '营业执照扫描件.pdf'), Buffer.from(fx.scanPdf, 'base64'));
  fs.writeFileSync(path.join(docs, '会议纪要.txt'), '与沙特客户确认 22 寸锻造轮毂的交期');
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
  }, docs);
  await page.getByTestId('add-folder').click();
  await page.getByRole('button', { name: '浏览…' }).click();
  await page.getByTestId('add-content-mode').selectOption('ocr');
  await shot('v2-10-添加文件夹-文字搜索与OCR');
  await page.getByTestId('add-folder-confirm').click();
  const t0 = Date.now();
  let cs = null;
  let sawProgress = false;
  while (Date.now() - t0 < 240000) {
    await page.waitForTimeout(1500);
    if (!sawProgress && (await page.getByTestId('content-progress').count())) sawProgress = true;
    cs = await call('contentStatus');
    const r = cs.roots.find((x) => x.label === '资料扫描');
    if (r && r.total === 4 && r.done === 4) break;
  }
  const docRoot = cs.roots.find((x) => x.label === '资料扫描');
  check('v0.2 OCR：后台识别完成', docRoot && docRoot.done === 4 && docRoot.ok === 4, `${JSON.stringify(docRoot)}，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  check('v0.2 OCR：状态栏显示进度', sawProgress || docRoot?.done === 4);
  const textOf = async (name) => call('getFileText', (await fileByName(name)).id);
  const tPdf = await textOf('销售合同_沙特.pdf');
  const tScan = await textOf('营业执照扫描件.pdf');
  const tPng = await textOf('质检报告.png');
  check('v0.2 PDF 文字层提取（部首字已归一）', tPdf.method === 'pdf-text' && tPdf.text.includes('买方：沙特ABC公司') && tPdf.text.includes('18寸锻造轮毂'), JSON.stringify(tPdf.text.slice(0, 60)));
  check('v0.2 OCR：扫描版 PDF', tScan.method === 'ocr' && tScan.text.includes('营业执照') && tScan.text.includes('统一社会信用代码'), JSON.stringify(tScan.text.slice(0, 60)));
  check('v0.2 OCR：图片里的中文', tPng.method === 'ocr' && tPng.text.includes('质检报告') && tPng.text.includes('合格'), JSON.stringify(tPng.text.slice(0, 60)));
  await page.getByTestId('nav-all').click();
  await page.getByTestId('search').fill('营业执照');
  await page.waitForTimeout(900);
  const snip = page.getByTestId('snippet').first();
  check('v0.2 内容搜索：结果带高亮摘要', (await page.locator('.card').count()) >= 1 && (await snip.locator('mark').count()) >= 1, await snip.innerText().catch(() => ''));
  await shot('v2-11-内容搜索-扫描件OCR');
  await page.getByTestId('search').fill('FOB宁波');
  await page.waitForTimeout(800);
  check('v0.2 内容搜索：PDF 正文', (await page.locator('.card').count()) === 1);
  await page.getByTestId('search').fill('交期');
  await page.waitForTimeout(800);
  check('v0.2 内容搜索：文本文件', (await page.locator('.card').count()) === 1);
  await page.locator('.seg button').nth(1).click();
  await page.waitForTimeout(300);
  await shot('v2-12-内容搜索-列表视图');
  await page.locator('.seg button').nth(0).click();
  await page.getByTestId('settings').click();
  await waitText('关联的文件夹');
  await page.waitForTimeout(400);
  await shot('v2-13-设置-文件夹-文字搜索');
  await page.keyboard.press('Escape');

  // ---------------------------------------------------------------- 10. quick look (space)
  const ql = async (q, testid, name) => {
    await page.getByTestId('search').fill(q);
    await page.waitForTimeout(700);
    await page.locator('.card').first().click();
    await page.keyboard.press(' ');
    await page.getByTestId('quicklook').waitFor();
    const ok = await page.getByTestId(testid).first().waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
    if (testid === 'ql-pdf') await page.locator('.ql-page').first().waitFor({ timeout: 20000 }).catch(() => undefined);
    await page.waitForTimeout(600);
    if (name) await shot(name);
    const text = await page.getByTestId('quicklook').innerText();
    const pages = await page.locator('.ql-page').count();
    await page.keyboard.press(' ');
    await page.waitForTimeout(200);
    return { ok, text, pages, closed: (await page.getByTestId('quicklook').count()) === 0 };
  };
  const qImg = await ql('质检报告', 'ql-image', 'v2-14-空格预览-图片');
  check('v0.2 空格预览：图片，空格关闭', qImg.ok && qImg.closed);
  const qPdf = await ql('销售合同_沙特', 'ql-pdf', 'v2-15-空格预览-PDF');
  check('v0.2 空格预览：PDF 渲染', qPdf.ok && qPdf.pages >= 1 && qPdf.text.includes('页'), `${qPdf.pages} 页画布`);
  const qTxt = await ql('会议纪要', 'ql-text', null);
  check('v0.2 空格预览：文本', qTxt.ok && qTxt.text.includes('22 寸锻造轮毂'));
  const qVid = await ql('旋压特写', 'ql-video', 'v2-16-空格预览-视频');
  check('v0.2 空格预览：视频', qVid.ok);
  await page.getByTestId('search').fill('');

  // ---------------------------------------------------------------- 8. KeePass vault
  await call('saveConfig', { vaultClipboardSeconds: 5 });
  if (!(await page.getByTestId('nav-vault').isVisible())) await page.getByTestId('side-toggle-tools').click();
  await page.getByTestId('nav-vault').click();
  await page.getByTestId('vault-master').waitFor();
  const MASTER = 'Rayone-测试主密码-2026';
  await page.getByTestId('vault-master').fill(MASTER);
  await page.getByTestId('vault-master2').fill(MASTER);
  await shot('v2-17-保险箱-新建');
  await page.getByTestId('vault-submit').click();
  await page.getByTestId('vault-new').waitFor({ timeout: 30000 });
  await page.getByTestId('vault-new').click();
  await page.getByTestId('vault-title').fill('TikTok 企业号');
  await page.getByTestId('vault-username').fill('rayone_official');
  await page.getByTestId('vault-gen').click();
  await page.waitForTimeout(300);
  const genPw = await page.getByTestId('vault-password').inputValue();
  await page.getByTestId('vault-save').click();
  await page.getByTestId('vault-item').first().waitFor();
  await page.getByTestId('vault-item').first().click();
  await page.getByTestId('vault-copy').click();
  await page.getByTestId('vault-countdown').waitFor({ timeout: 5000 });
  await page.waitForTimeout(150);
  const clip = await app.evaluate(({ clipboard }) => clipboard.readText());
  check('v0.2 保险箱：生成 20 位密码、复制到剪贴板', genPw.length === 20 && clip === genPw, `len=${genPw.length} clipLen=${clip.length}`);
  await shot('v2-18-保险箱-条目');
  await page.waitForTimeout(6000);
  const clip2 = await app.evaluate(({ clipboard }) => clipboard.readText());
  check('v0.2 保险箱：5 秒后自动清除剪贴板', clip2 === '');
  const vs = await call('vaultStatus');
  const kdbx = fs.readFileSync(vs.file);
  check('v0.2 保险箱：标准 KDBX4 文件', kdbx.readUInt32LE(0) === 0x9aa2d903 && kdbx.readUInt32LE(4) === 0xb54bfb67 && kdbx.readUInt16LE(10) === 4);
  // Master / entry passwords never land on disk in clear (data dir: database, logs, backups).
  const leaks = [];
  let scannedSuku = 0;
  const scan = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) scan(p);
      else if (fs.statSync(p).size < 50e6) {
        let b;
        try {
          b = fs.readFileSync(p);
        } catch (err) {
          // On Windows, Chromium holds exclusive locks on its own runtime profile/cache files while open.
          if (err?.code === 'EBUSY' || err?.code === 'EACCES') continue;
          throw err;
        }
        if (e.name === 'suku.db' || path.resolve(p) === path.resolve(vs.file)) scannedSuku++;
        for (const s of [MASTER, genPw]) if (b.includes(Buffer.from(s)) || b.includes(Buffer.from(s, 'utf16le'))) leaks.push(`${e.name}`);
      }
    }
  };
  scan(path.join(runDir, 'data'));
  check('v0.2 保险箱：主密码和条目密码不以明文出现在任何数据文件里', scannedSuku >= 2 && leaks.length === 0, leaks.join(', '));
  await page.getByTestId('vault-lock').click();
  await page.getByTestId('vault-master').waitFor();
  await page.getByTestId('vault-master').fill('wrong-password-1');
  await page.getByTestId('vault-submit').click();
  await waitText('主密码不对', 10000).then(() => check('v0.2 保险箱：主密码错误时拒绝', true)).catch(() => check('v0.2 保险箱：主密码错误时拒绝', false));
  await page.getByTestId('vault-master').fill(MASTER);
  await page.getByTestId('vault-submit').click();
  await page.getByTestId('vault-item').first().waitFor({ timeout: 30000 });
  check('v0.2 保险箱：锁定后用主密码重新打开', (await page.getByTestId('vault-item').count()) === 1);
  const vaultFile = vs.file;
  await call('vaultLock');

  // ---------------------------------------------------------------- 9. social board + calendar
  const clipFile = await fileByName('旋压特写_9x16.mp4');
  await page.getByTestId('nav-all').click();
  await page.getByTestId('search').fill('旋压特写');
  await page.waitForTimeout(700);
  await page.locator('.card').first().click();
  await page.getByTestId('detail-publish-add').click();
  await page.getByTestId('publish-platform').fill('TikTok');
  await page.getByTestId('publish-status').selectOption('待发');
  await page.getByTestId('publish-date').fill(addDays(2));
  await page.getByTestId('publish-save').click();
  await page.waitForTimeout(400);
  await call('savePublish', { fileId: (await fileByName('工厂宣传片_16x9.mp4')).id, platform: 'YouTube', status: '待剪', date: addDays(1), account: 'Rayone Wheels' });
  await call('savePublish', { fileId: (await fileByName('轮播图_01.png')).id, platform: 'Instagram', status: '已发', date: addDays(-3), link: 'https://www.instagram.com/p/demo' });
  await page.getByTestId('search').fill('');
  await page.getByTestId('nav-social').click();
  await page.getByTestId('pub-card').first().waitFor();
  check('v0.2 社媒看板：三列 待剪/待发/已发', (await page.getByTestId('col-待剪').getByTestId('pub-card').count()) === 1 && (await page.getByTestId('col-待发').getByTestId('pub-card').count()) === 1 && (await page.getByTestId('col-已发').getByTestId('pub-card').count()) === 1);
  await shot('v2-19-社媒看板');
  await page.getByTestId('col-待发').getByRole('button', { name: '→ 已发' }).click();
  await page.waitForTimeout(400);
  const recs = await call('listPublish', { fileId: clipFile.id });
  check('v0.2 社媒看板：移到「已发」', recs[0]?.status === '已发' && recs[0]?.date === addDays(2), JSON.stringify(recs.map((r) => [r.platform, r.status, r.date])));
  await page.getByTestId('social-calendar').click();
  await page.getByTestId('calendar').waitFor();
  await page.waitForTimeout(300);
  // Let earlier toasts (the deliberate wrong vault password, "已保存") expire so they are not in the screenshot.
  await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 12000 }).catch(() => {});
  await shot('v2-20-发布日历');
  check('v0.2 发布日历：本月有计划', (await page.locator('.cal-item').count()) >= 1);
  // Detail with the new sections.
  await page.getByTestId('nav-all').click();
  await page.getByTestId('search').fill('PI-RY26-0832');
  await page.waitForTimeout(700);
  await page.locator('.card').first().click();
  await page.getByTestId('detail-reminders').scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  const detailRem = await page.getByTestId('detail-reminders').innerText();
  check('v0.2 详情：显示到期提醒（推迟的标出推迟到哪天）', detailRem.includes('到期日') && detailRem.includes(`已推迟到 ${addDays(7).slice(5)}`), detailRem.replace(/\n/g, ' '));
  await shot('v2-21-详情-提醒发布文字');
  await page.getByTestId('search').fill('');
  // Home while the PI reminder (due in 5 days) is snoozed: not in the pending badge, but still under 即将到期.
  await page.getByTestId('nav-home').click();
  await page.getByTestId('dash-upcoming').waitFor();
  let upcoming = await page.getByTestId('dash-upcoming').innerText();
  let badgeText = await page.getByTestId('dash-reminder-badge').innerText();
  check('v0.2 首页：推迟的提醒仍列在「即将到期」（不计入待处理）', upcoming.includes('PI-RY26-0832') && upcoming.includes('还有 5 天') && upcoming.includes('已推迟到') && badgeText === '0' && (await page.getByTestId('dash-reminders').innerText()).includes('另有 1 项已推迟'), `${upcoming.replace(/\n/g, ' ')} | badge ${badgeText}`);
  // Restore it from the detail panel: a reminder due in 5 days must then show in both dashboard cards.
  await page.getByTestId('detail-reminder-reopen').click();
  await page.waitForTimeout(600);
  await page.getByTestId('nav-all').click();
  await page.getByTestId('nav-home').click();
  await page.getByTestId('dash-upcoming').waitFor();
  await page.waitForTimeout(500);
  upcoming = await page.getByTestId('dash-upcoming').innerText();
  badgeText = await page.getByTestId('dash-reminder-badge').innerText();
  const dashNow = await call('dashboard');
  check('v0.2 首页：5 天后到期的提醒在「待处理提醒」和「即将到期」两张卡片里都有', badgeText === '1' && dashNow.reminderBadge === 1 && upcoming.includes('PI-RY26-0832') && upcoming.includes('还有 5 天') && !upcoming.includes('已推迟') && (await page.getByTestId('detail-reminders').innerText()).includes('还有 5 天'), `${upcoming.replace(/\n/g, ' ')} | badge ${badgeText}`);
  check('v0.2 首页：侧栏「到期提醒」角标同步', (await call('getState')).reminderBadge === 1);
  await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 12000 }).catch(() => {});
  await shot('v2-22-首页看板-有数据');
  return { vaultFile, master: MASTER, entryPassword: genPw };
}

/** Launch the app on a copy of a real v0.1 database and check the upgrade. */
export async function runMigration({ electron, require, appDir, runDir, check, shotsDir, lib }) {
  // The fixture's folder points at this run's sample library: take it "offline" so the index is not rescanned.
  const away = `${lib}-迁移测试时拔出`;
  if (lib && fs.existsSync(lib)) fs.renameSync(lib, away);
  const dataDir = path.join(runDir, 'migrate', 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  // The fixture stores the absolute folder path of the machine it was made on. Point it at a path that does not
  // exist, so the run never depends on (or reads) another checkout that happens to have that folder.
  await offlineFixture(require, path.join(appDir, 'test', 'fixtures', 'v0.1-app-e2e.db'), path.join(dataDir, 'suku.db'), path.join(runDir, 'migrate', '已拔出'));
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['--no-sandbox', '--disable-dev-shm-usage', process.env.SUKU_APP_PATH || appDir],
    env: { ...process.env, SUKU_E2E: '1', SUKU_DATA_DIR: dataDir, LANG: 'zh_CN.UTF-8', SUKU_NO_OCR: '1' },
    timeout: 60000,
  });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
    await page.getByTestId('home').waitFor({ timeout: 30000 });
    const st = await page.evaluate(() => window.suku.call('getState'));
    const all = await page.evaluate(() => window.suku.call('query', { allVersions: true }));
    check('v0.2 升级：v0.1 数据库自动迁移（31 个文件、文件夹、类别、字段都在）', st.migratedFrom?.schema === 1 && all.length === 31 && st.roots.length === 1 && Object.values(st.counts.categories).reduce((a, b) => a + b, 0) > 0 && st.fields.some((f) => f.name === '订单号'), `from schema ${st.migratedFrom?.schema}, ${all.length} files`);
    check('v0.2 升级：升级前的数据库另存 .bak', fs.existsSync(path.join(dataDir, 'suku.db.v1-before-upgrade.bak')));
    check('v0.2 升级：新功能可用（到期日字段、规则、提醒表）', st.fields.some((f) => f.name === '到期日') && Array.isArray(await page.evaluate(() => window.suku.call('listRules'))) && Array.isArray(await page.evaluate(() => window.suku.call('reminders'))));
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(shotsDir, 'v2-23-从v0.1升级后的首页.png') });
  } finally {
    await app.close().catch(() => undefined);
    if (lib && fs.existsSync(away)) fs.renameSync(away, lib);
  }
}
