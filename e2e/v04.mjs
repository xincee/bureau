// v0.4 part of the headless E2E: 知识库 — create from a file, cite, jump to the source, staleness after a file change,
// missing source, Q&A hit and miss, AI off, AI on against a local mock server (draft → confirm, grounded answer),
// handbook export (checked with python-docx), backup / restore, restart, upgrade of a v0.2 database.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { startMockAi } from './mock-ai.mjs';
import { setThemeAttr } from './theme.mjs';

/** Copy a database fixture, pointing its folders at paths that do not exist (so the app shows them offline and never scans). */
export async function offlineFixture(require, src, dst, base) {
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs({ locateFile: (f) => path.join(path.dirname(require.resolve('sql.js')), f) });
  const db = new SQL.Database(fs.readFileSync(src));
  for (const [id, p] of db.exec('SELECT id, path FROM roots')[0]?.values ?? []) {
    const np = path.join(base, `盘${id}`, path.basename(String(p)));
    db.run('UPDATE roots SET path = ? WHERE id = ?', [np, id]);
    db.run('UPDATE files SET path = ? || substr(path, ?) WHERE root_id = ?', [np, String(p).length + 1, id]);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, Buffer.from(db.export()));
  db.close();
}

function pythonDocx(file) {
  const code = 'import json,sys,docx\nd=docx.Document(sys.argv[1])\nprint(json.dumps({"p":len(d.paragraphs),"t":len(d.tables),"text":"\\n".join(p.text for p in d.paragraphs),"h":[p.text for p in d.paragraphs if p.style.name.startswith("Heading")]}))';
  let lastErr = '';
  for (const cmd of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
    try {
      return JSON.parse(execFileSync(cmd, ['-c', code, file], { encoding: 'utf8' }));
    } catch (e) {
      lastErr = String(e.message).slice(0, 200);
    }
  }
  return { error: lastErr || 'python-docx not available' };
}

export async function runV04({ electron, require, appDir, runDir, check, shotsDir, shooter }) {
  const demo = JSON.parse(fs.readFileSync(path.join(appDir, 'scripts', 'kb-demo.json'), 'utf8'));
  const { dir } = JSON.parse(execFileSync('node', [path.join(appDir, 'scripts/make-kb-sample.mjs'), path.join(runDir, 'kb')]).toString().trim().split('\n').pop());
  const dataDir = path.join(runDir, 'kb-data');
  const outDir = path.join(runDir, 'kb-out');
  fs.mkdirSync(outDir, { recursive: true });
  const mock = await startMockAi();
  const KEY = 'sk-e2e-secret-1234567890';
  const launch = (data = dataDir) => electron.launch({
    executablePath: require('electron'),
    args: ['--no-sandbox', '--disable-dev-shm-usage', process.env.SUKU_APP_PATH || appDir],
    env: { ...process.env, SUKU_E2E: '1', SUKU_DATA_DIR: data, LANG: 'zh_CN.UTF-8', SUKU_NO_OCR: '1' },
    timeout: 60000,
  });

  let app = await launch();
  try {
    let page = await app.firstWindow();
    page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
    page.on('console', (m) => m.type() === 'error' && console.log('CONSOLE', m.text()));
    await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
    const call = (m, ...a) => page.evaluate(([m, a]) => window.suku.call(m, ...a), [m, a]);
    // Theme screenshots / pixel comparison follow this app; SUKU_E2E_THEME runs this flow in that theme as well.
    shooter?.useApp(app);
    if (process.env.SUKU_E2E_THEME) {
      await page.waitForFunction(() => !!window.suku && !!document.querySelector('#root > *'), null, { timeout: 30000 });
      await call('saveConfig', { theme: process.env.SUKU_E2E_THEME });
      await setThemeAttr(page, process.env.SUKU_E2E_THEME);
    }
    const shot = async (name) => {
      await page.waitForTimeout(350);
      // Toasts of earlier steps would cover the corner of the picture.
      await page.evaluate(() => document.querySelector('.toasts')?.style.setProperty('visibility', 'hidden'));
      await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
      console.log('shot', name);
      await shooter?.shoot(page, name, path.join(shotsDir, `${name}.png`));
      await page.evaluate(() => document.querySelector('.toasts')?.style.removeProperty('visibility'));
    };
    const until = async (fn, timeout = 20000, step = 250) => {
      const t0 = Date.now();
      for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() - t0 > timeout) return v;
        await page.waitForTimeout(step);
      }
    };
    const closeModals = async () => {
      for (let i = 0; i < 4 && (await page.locator('.modal-mask').count()); i++) {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(150);
      }
    };
    const fileByName = async (name) => (await call('query', { q: name, allVersions: true })).find((f) => f.name === name);
    const gotoKb = async (tab) => {
      await closeModals();
      await page.getByTestId('nav-home').click();
      await page.getByTestId('nav-knowledge').click();
      await page.getByTestId('kb-page').waitFor();
      if (tab) await page.getByTestId(`kb-tab-${tab}`).click();
      await page.waitForTimeout(300);
    };
    const kb = async () => (await call('getState')).kb;

    // Every http(s) request the app makes, from the main process (fetch) or from any window.
    await app.evaluate(({ session }) => {
      globalThis.__net = [];
      const orig = globalThis.fetch;
      globalThis.fetch = (...a) => {
        globalThis.__net.push(String(a[0]?.url ?? a[0]));
        return orig(...a);
      };
      session.defaultSession.webRequest.onBeforeRequest((d, cb) => {
        if (/^(https?|wss?):/.test(d.url)) globalThis.__net.push(d.url);
        cb({});
      });
    });
    const net = () => app.evaluate(() => globalThis.__net.slice());

    // ---- folder with document text
    await page.getByText(/欢迎使用(文枢|素库)/).first().waitFor({ timeout: 30000 });
    await call('addRoot', dir, 'readonly', 'text');
    const cs = await until(async () => {
      const s = await call('contentStatus');
      return s.indexed >= demo.docs.length ? s : null;
    }, 60000);
    check('知识库准备：岗位资料文件夹已收录并提取文字', !!cs && (await call('getState')).counts.all === demo.docs.length, `${cs?.indexed} 个文件有文字`);
    await page.getByTestId('nav-home').click();
    await page.getByTestId('home').waitFor();
    const st0 = await call('getState');
    check('知识库：新库里没有条目，AI 默认关闭', st0.kb.total === 0 && st0.ai.enabled === false && st0.ai.ready === false && st0.kbTypes.length === 6, JSON.stringify(st0.ai));

    // ---- sidebar entry + empty page
    await page.getByTestId('nav-knowledge').click();
    await page.getByTestId('kb-empty').waitFor();
    check('知识库：左侧有「知识库」入口，空库有引导', (await page.getByTestId('kb-empty').innerText()).includes('知识库还是空的'));
    await shot('kb-01-空知识库');

    // ---- create from a file: pre-filled source, pick a passage from its extracted text, add a second citation
    const d0 = demo.entries.find((e) => e.question.startsWith('沙特客户A'));
    const saudi = await fileByName('客户档案_沙特客户A.md');
    await page.getByTestId('nav-all').click();
    await page.locator(`.card[data-id="${saudi.id}"]`).click();
    await page.getByTestId('detail-kb').waitFor();
    check('文件详情：显示「引用它的知识 0」和「从此文件新建知识」', (await page.getByTestId('detail-kb-count').innerText()).trim() === '引用它的知识 0' && (await page.getByTestId('detail-kb-new').innerText()).includes('从此文件新建知识'));
    check('文件详情：AI 起草显示「未开启」并带去设置的链接', (await page.getByTestId('detail-kb-ai-off').innerText()).includes('未开启'));
    await page.getByTestId('detail-kb-new').click();
    await page.getByTestId('kb-f-question').fill(d0.question);
    await page.getByTestId('kb-f-answer').fill(d0.answer);
    await page.getByTestId('kb-f-type').selectOption(d0.type);
    await page.getByTestId('kb-f-owner-company').click();
    for (const t of d0.tags) {
      await page.getByTestId('kb-f-tag').fill(t);
      await page.getByTestId('kb-f-tag').press('Enter');
    }
    const prefilled = await page.getByTestId('kb-f-source').count();
    await page.waitForFunction(() => !document.querySelector('[data-testid="kb-f-pick"]')?.disabled, null, { timeout: 10000 });
    await page.getByTestId('kb-f-pick').first().click();
    await page.getByTestId('kb-pick-text').waitFor();
    await page.getByTestId('kb-pick-line').filter({ hasText: '喜欢亮黑和枪灰' }).click();
    await page.getByTestId('kb-pick-line').filter({ hasText: '阿拉伯语标签' }).click({ modifiers: ['Shift'] });
    await shot('kb-02-从文件文字里选一段原文');
    await page.getByTestId('kb-pick-line').filter({ hasText: '阿拉伯语标签' }).click(); // back to the single line
    await page.getByTestId('kb-pick-ok').click();
    const snip1 = await page.getByTestId('kb-f-snippet').first().inputValue();
    const loc1 = await page.getByTestId('kb-f-location').first().inputValue();
    check('新建知识：出处已预填为这个文件，可从提取的文字里选一段作原文摘录', prefilled === 1 && snip1 === d0.sources[0].snippet && /^提取文字第 \d+ 行$/.test(loc1), `${snip1} @ ${loc1}`);
    // second citation of the same file, found by name, with a hand-written location
    await page.getByTestId('kb-f-source-search').fill('沙特客户A');
    await page.getByTestId('kb-f-source-hits').locator('.hit').first().click();
    await page.getByTestId('kb-f-location').nth(1).fill(d0.sources[1].location);
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="kb-f-pick"]')].every((b) => !b.disabled), null, { timeout: 10000 });
    await page.getByTestId('kb-f-pick').nth(1).click();
    await page.getByTestId('kb-pick-search').fill('SABER');
    await page.getByTestId('kb-pick-line').first().click();
    await page.getByTestId('kb-pick-ok').click();
    await shot('kb-03-新建知识-问题回答类型归属出处');
    await page.getByTestId('kb-save').click();
    await page.getByTestId('kb-detail').waitFor();
    const made = (await call('kbList', {})).entries[0];
    check('新建知识：保存后进入知识库并打开这条（类型、归属、标签、两个出处及摘录/位置）',
      (await page.getByTestId('kb-question').innerText()) === d0.question && made.type === d0.type && made.owner === 'company' && made.tags.join() === d0.tags.join() && made.sources.length === 2
      && made.sources[1].snippet === d0.sources[1].snippet && made.sources[1].location === d0.sources[1].location && made.sources.every((s) => s.state === 'ok'),
      JSON.stringify(made.sources.map((s) => [s.fileName, s.location])));

    // ---- the rest of the demo entries (same data the screenshots show)
    for (const e of demo.entries) {
      if (e.question === d0.question) continue;
      const sources = [];
      for (const s of e.sources) sources.push({ fileId: (await fileByName(s.file)).id, snippet: s.snippet, location: s.location });
      await call('kbSave', { question: e.question, answer: e.answer, type: e.type, owner: e.owner, tags: e.tags, sources });
    }
    await gotoKb();
    const items = () => page.getByTestId('kb-item').count();
    check('条目列表：示例知识 9 条都在', (await items()) === demo.entries.length && (await kb()).total === demo.entries.length, `${await items()} 条`);
    await page.getByTestId('kb-filter-type').selectOption('产品资料');
    await page.waitForTimeout(300);
    const byType = await items();
    await page.getByTestId('kb-filter-type').selectOption('');
    await page.getByTestId('kb-filter-owner').selectOption('personal');
    await page.waitForTimeout(300);
    const byOwner = await items();
    const personalQ = await page.getByTestId('kb-item').first().locator('.kb-item-q').innerText();
    await page.getByTestId('kb-filter-owner').selectOption('');
    await page.getByTestId('kb-search').fill('熏蒸');
    await page.waitForTimeout(500);
    const bySearch = await items();
    await page.getByTestId('kb-search').fill('');
    await page.getByTestId('kb-filter-tag').selectOption('沙特');
    await page.waitForTimeout(300);
    const byTag = await items();
    await page.getByTestId('kb-filter-tag').selectOption('');
    await page.getByTestId('kb-sort').selectOption('question_asc');
    await page.waitForTimeout(300);
    const sorted = await page.locator('[data-testid="kb-item"] .kb-item-q').allInnerTexts();
    await page.getByTestId('kb-sort').selectOption('updated_desc');
    check('条目列表：按类型 / 归属 / 标签筛选、搜索、排序', byType === 2 && byOwner === 1 && personalQ === '我自己每周跟单的固定动作' && bySearch === 3 && byTag === 2 && sorted.join() === [...sorted].sort((a, b) => a.localeCompare(b, 'zh')).join(),
      `类型 ${byType} 归属 ${byOwner} 搜索 ${bySearch} 标签 ${byTag}`);
    check('标签：知识条目用的是素库同一套标签', (await call('getState')).tags.some((t) => t.name === '沙特') && (await call('kbList', { tags: ['沙特'] })).entries.length === 2);

    // ---- cite → jump to the source file in the library
    await page.getByTestId('kb-item').filter({ hasText: d0.question }).click();
    await page.getByTestId('kb-cite').nth(1).click();
    await page.waitForTimeout(400);
    check('回答里的 [n] 指向对应的出处', (await page.locator('.kb-src.flash').count()) === 1 && (await page.locator('.kb-src.flash').innerText()).includes('SABER'));
    await page.getByTestId('kb-source-open').first().click();
    await page.getByTestId('detail-kb').waitFor();
    await page.waitForFunction((id) => !!document.querySelector(`.card[data-id="${id}"].selected, .card[data-id="${id}"].focused`), saudi.id, { timeout: 10000 }).catch(() => undefined);
    const jumped = await page.evaluate((id) => ({ title: document.querySelector('.title-row h1')?.textContent, card: !!document.querySelector(`.card[data-id="${id}"].selected, .card[data-id="${id}"].focused`), name: document.querySelector('.detail-name')?.textContent }), saudi.id);
    check('点出处：跳到库里的这个文件（选中并打开详情）', jumped.title === '全部文件' && jumped.card && jumped.name === saudi.name, JSON.stringify(jumped));
    await page.waitForFunction(() => document.querySelector('[data-testid="detail-kb-count"]')?.textContent?.trim() === '引用它的知识 1', null, { timeout: 5000 }).catch(() => undefined);
    check('文件详情：「引用它的知识 N」列出引用它的条目', (await page.getByTestId('detail-kb-count').innerText()).trim() === '引用它的知识 1' && (await page.getByTestId('detail-kb-entry').count()) === 1, await page.getByTestId('detail-kb-count').innerText());
    await page.getByTestId('detail-kb').scrollIntoViewIfNeeded();
    await shot('kb-05-文件详情-引用它的知识');
    await page.getByTestId('detail-kb-entry').filter({ hasText: d0.question }).click();
    await page.getByTestId('kb-detail').waitFor();
    check('文件详情：点条目回到知识库里的这条', (await page.getByTestId('kb-question').innerText()) === d0.question);

    // ---- 可能过期: the source file changes on disk
    const quoteFile = await fileByName(demo.staleDemo.file);
    const quoteQ = '报价按什么价格条款，有效期多久？';
    const touch = (p, text) => {
      fs.appendFileSync(p, text);
      const t = new Date(Date.now() + 2000);
      fs.utimesSync(p, t, t);
    };
    touch(quoteFile.path, demo.staleDemo.append);
    let how = '文件监视自动发现';
    if (!(await until(async () => (await kb()).stale === 1, 12000))) {
      how = '手动点扫描后发现';
      await call('rescan');
    }
    await until(async () => (await kb()).stale === 1, 15000);
    const afterChange = (await call('kbList', { state: 'stale' })).entries;
    check('可能过期：出处文件内容改了以后，引用它的条目被标记', afterChange.length === 1 && afterChange[0].question === quoteQ && afterChange[0].sources.every((s) => s.state === 'changed'), `${how}；${afterChange.map((e) => e.question).join()}`);
    await gotoKb();
    await page.waitForFunction(() => document.querySelector('[data-testid="nav-knowledge"] .side-count.badge')?.textContent === '1', null, { timeout: 8000 }).catch(() => undefined);
    const badge = await page.locator('[data-testid="nav-knowledge"] .side-count.badge').innerText().catch(() => '');
    await page.getByTestId('kb-filter-state').selectOption('stale');
    await page.waitForTimeout(400);
    check('可能过期：侧栏角标、状态筛选、条目上的标记', badge === '1' && (await items()) === 1 && (await page.getByTestId('kb-stale-badge').count()) >= 1 && (await page.getByTestId('kb-stale-banner').count()) === 1, `角标 ${badge}`);
    await page.getByTestId('kb-confirm').click();
    await until(async () => (await kb()).stale === 0, 8000);
    const confirmed = await call('kbGet', afterChange[0].id);
    check('可能过期：点「确认仍然有效」后标记消失（重新记下文件指纹）', (await kb()).stale === 0 && confirmed.stale === false && confirmed.confirmedAt > 0);
    touch(quoteFile.path, '报价有效期以最新通知为准。\n');
    if (!(await until(async () => (await kb()).stale === 1, 12000))) await call('rescan');
    await until(async () => (await kb()).stale === 1, 15000);
    check('可能过期：文件再改一次，会重新提醒', (await kb()).stale === 1);
    // editing without ticking "checked" keeps the flag; ticking it clears it
    await gotoKb();
    await page.getByTestId('kb-filter-state').selectOption('stale');
    await page.waitForTimeout(400);
    await shot('kb-06-可能过期-提醒与确认');
    {
      // EVA themes: 「可能过期」 is an amber reminder (no danger stripes), the page heading carries its English label.
      const seen = {};
      for (const id of ['hazard-dark', 'hazard-light']) {
        await setThemeAttr(page, id);
        seen[id] = await page.evaluate(() => {
          const cs = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el) : null; };
          const probe = document.createElement('i');
          probe.style.cssText = 'background: var(--hz-amber); color: var(--hz-amber-text)';
          document.body.appendChild(probe);
          const amber = getComputedStyle(probe).backgroundColor, amberText = getComputedStyle(probe).color;
          probe.remove();
          const pill = cs('.kb-detail .kb-pill.warn'), banner = cs('[data-testid="kb-stale-banner"]') ?? cs('.kb-banner');
          return {
            pill: pill?.backgroundColor === amber,
            banner: banner?.color === amberText && !/repeating/.test(banner.backgroundImage),
            label: document.querySelector('.kb-head h2')?.getAttribute('data-en'),
            sub: document.querySelector('.kb-sub')?.getAttribute('data-en'),
          };
        });
      }
      await setThemeAttr(page, process.env.SUKU_E2E_THEME || 'standard');
      const okT = (v) => v.pill && v.banner && v.label === 'KNOWLEDGE' && v.sub === 'SOURCES';
      check('主题：知识库在两个 EVA 主题里「可能过期」是琥珀色提醒（不用警示斜纹），标题带英文小标', okT(seen['hazard-dark']) && okT(seen['hazard-light']), JSON.stringify(seen));
    }
    await page.getByTestId('kb-edit').click();
    const restampDefault = await page.getByTestId('kb-f-restamp').isChecked();
    await page.getByTestId('kb-f-restamp').uncheck();
    await page.getByTestId('kb-save').click();
    await page.waitForTimeout(600);
    const keptStale = (await kb()).stale;
    check('可能过期：编辑时可选「已核对」；不勾则保留标记', restampDefault === true && keptStale === 1);
    await page.getByTestId('nav-home').click();
    await page.getByTestId('dash-kb').waitFor();
    check('首页：知识库卡片显示条数和「可能过期」数', (await page.getByTestId('dash-kb').innerText()).includes(`${demo.entries.length} 条知识`) && (await page.getByTestId('dash-kb-stale').innerText()).includes('1 条可能过期'));
    await page.getByTestId('dash-kb').scrollIntoViewIfNeeded();
    await shot('kb-07-首页-知识库卡片');
    await page.getByTestId('dash-kb-stale').click();
    await page.getByTestId('kb-page').waitFor();
    await page.waitForTimeout(400);
    check('首页：点「可能过期」直接到筛好的列表', (await items()) === 1 && (await page.getByTestId('kb-filter-state').inputValue()) === 'stale');

    // ---- missing source: the file is deleted
    const tmpFile = path.join(dir, '临时', '临时通知_停电安排.txt');
    fs.mkdirSync(path.dirname(tmpFile), { recursive: true });
    fs.writeFileSync(tmpFile, '临时通知\n本周六车间停电检修，周五下班前把在制品清点入库。\n');
    await call('rescan');
    const tmp = await until(() => fileByName('临时通知_停电安排.txt'), 10000);
    const tmpEntry = await call('kbSave', { question: '周六停电前要做什么？', answer: '周五下班前把在制品清点入库 [1]', type: '流程', owner: 'unset', sources: [{ fileId: tmp.id, snippet: '周五下班前把在制品清点入库。', location: '第 2 行' }] });
    fs.rmSync(tmpFile);
    await call('rescan');
    await until(async () => (await kb()).missing === 1, 15000);
    const gone = await call('kbGet', tmpEntry.id);
    check('出处缺失：文件删掉后条目和出处都还在，标为缺失（保留文件名、原路径、摘录）', gone.missing && gone.sources.length === 1 && gone.sources[0].state === 'missing' && gone.sources[0].fileId === null && gone.sources[0].fileName === '临时通知_停电安排.txt' && gone.sources[0].filePath === tmpFile && gone.sources[0].snippet.includes('清点入库'));
    await gotoKb();
    await page.getByTestId('kb-filter-state').selectOption('missing');
    await page.waitForTimeout(400);
    check('出处缺失：界面显示「出处缺失」和「文件缺失」，不能点开', (await page.getByTestId('kb-missing-banner').count()) === 1 && (await page.getByTestId('kb-source-missing').count()) === 1 && (await page.getByTestId('kb-source-open').count()) === 0);
    await shot('kb-08-出处缺失');
    fs.writeFileSync(tmpFile, '临时通知\n本周六车间停电检修，周五下班前把在制品清点入库。\n');
    await call('rescan');
    await until(async () => (await kb()).missing === 0, 15000);
    check('出处缺失：文件放回原位置后自动接上', (await call('kbGet', tmpEntry.id)).missing === false);
    await call('kbDelete', tmpEntry.id);
    fs.rmSync(path.dirname(tmpFile), { recursive: true, force: true });
    await call('rescan');
    await until(async () => (await call('getState')).counts.all === demo.docs.length, 10000);

    // ---- 问答 with AI off
    await gotoKb('ask');
    const askQ = async (q) => {
      await page.getByTestId('kb-ask-input').fill(q);
      await page.getByTestId('kb-ask-input').press('Enter');
      await page.waitForFunction(() => document.querySelector('[data-testid="kb-notfound"], [data-testid="kb-hit-entry"], [data-testid="kb-hit-passage"]'), null, { timeout: 10000 });
      await page.waitForTimeout(250);
    };
    await askQ(demo.questions.hit[0]);
    const hitEntry = await page.getByTestId('kb-hit-entry').first().innerText();
    const hitPassage = await page.getByTestId('kb-hit-passage').first().innerText();
    check('问答（不用 AI）：先列最相关的知识条目，再列文件里的相关段落（带文件名和位置）',
      hitEntry.includes(d0.question) && hitPassage.includes('客户档案_沙特客户A.md') && /提取文字第 \d+/.test(hitPassage) && hitPassage.includes('付款方式按公司标准') && (await page.getByTestId('kb-ask').locator('mark').count()) > 0,
      hitPassage.split('\n')[0]);
    check('问答：AI 回答显示「未开启」并带去设置的链接', (await page.getByTestId('kb-ai-off').innerText()).includes('未开启') && (await page.getByTestId('kb-ai-settings').count()) === 1 && (await page.getByTestId('kb-ai-run').count()) === 0);
    await shot('kb-09-问答-找到-AI未开启');
    let allHit = true;
    for (const q of demo.questions.hit) allHit = allHit && (await call('kbAsk', q)).found;
    check('问答：示例里的 5 个中文问句都能找到依据', allHit);
    await askQ(demo.questions.miss[0]);
    check('问答：资料里没有时直说「资料里没有找到」，不编答案', (await page.getByTestId('kb-notfound').innerText()).includes('资料里没有找到') && (await page.getByTestId('kb-hit-entry').count()) === 0 && (await page.getByTestId('kb-hit-passage').count()) === 0);
    await shot('kb-10-问答-资料里没有找到');
    await askQ(demo.questions.hit[4]);
    await page.getByTestId('kb-passage-open').first().click();
    await page.getByTestId('detail-kb').waitFor();
    check('问答：点段落的文件名跳到这个文件', (await page.locator('.detail-name').innerText()) === '踩坑记录.txt', await page.locator('.detail-name').innerText());

    // ---- AI off: drafting says 未开启; nothing has gone out so far
    await gotoKb();
    await page.getByTestId('kb-ai-draft').click();
    await page.getByTestId('kb-draft-off').waitFor();
    check('AI 起草：未配置时显示「未开启」和去设置的入口', (await page.getByTestId('kb-draft-off').innerText()).includes('未开启') && (await page.getByTestId('kb-draft-start').count()) === 0);
    await shot('kb-11-AI起草-未开启');
    let refused = '';
    try {
      await call('kbAiAnswer', demo.questions.hit[0]);
    } catch (e) {
      refused = String(e.message);
    }
    const netOff = await net();
    check('AI 关闭时：没有任何网络请求（主进程 fetch 和窗口请求都是 0），直接调用接口也被拒绝', netOff.length === 0 && mock.requests.length === 0 && refused.includes('未开启'), `请求 ${netOff.length} 个；${refused.slice(0, 30)}`);

    // ---- settings → AI 模型
    await page.getByTestId('kb-draft-settings').click();
    await page.getByTestId('ai-tab').waitFor();
    check('设置：「AI 模型」页默认未开启，并说明会发送什么', (await page.getByTestId('ai-state').innerText()) === 'AI 未开启' && (await page.getByTestId('ai-sent-note').innerText()).includes('不会发送') && !(await page.getByTestId('ai-enabled').isChecked()));
    await page.getByTestId('ai-url').fill(mock.baseUrl);
    await page.getByTestId('ai-model').fill('mock-model');
    await page.getByTestId('ai-key').fill(KEY);
    await page.getByTestId('ai-test').click();
    await page.getByTestId('ai-test-result').waitFor({ timeout: 15000 });
    const testText = await page.getByTestId('ai-test-result').innerText();
    const t1 = mock.requests[0];
    check('设置：「测试连接」只发一句固定的话，带上填写的 Key', testText.includes('连接成功') && testText.includes('收到') && mock.requests.length === 1 && t1.kind === 'test' && t1.auth === `Bearer ${KEY}` && t1.model === 'mock-model' && t1.url === '/v1/chat/completions' && t1.user === '请只回复两个字：收到', testText);
    await page.getByTestId('ai-save').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="ai-key"]')?.getAttribute('placeholder')?.includes('已保存'), null, { timeout: 8000 });
    await page.locator('.ai-switch .switch').click();
    await page.getByRole('button', { name: '打开', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="ai-state"]')?.textContent === 'AI 已开启', null, { timeout: 8000 });
    await shot('kb-12-设置-AI模型');
    await call('exportBackup', path.join(outDir, '开启AI后.sukubak'));
    const keyFile = path.join(dataDir, 'ai-key.bin');
    const dbBytes = fs.readFileSync(path.join(dataDir, 'suku.db'));
    const aiSt = await call('aiStatus');
    check('设置：API Key 加密后单独存放，不在数据库里，界面也不回显', aiSt.ready && aiSt.hasKey && aiSt.local && fs.existsSync(keyFile) && !fs.readFileSync(keyFile).includes(KEY) && !dbBytes.includes(KEY) && dbBytes.includes('mock-model') && (await page.getByTestId('ai-key').inputValue()) === '' && !JSON.stringify(aiSt).includes(KEY));
    await closeModals();

    // ---- AI 起草 → 待确认 → 确认 / 修改 / 丢弃
    await gotoKb();
    const totalBefore = (await kb()).total;
    await page.getByTestId('kb-ai-draft').click();
    await page.getByTestId('kb-draft-files').waitFor({ timeout: 10000 });
    const sendNote = await page.getByTestId('kb-draft-send').innerText();
    check('AI 起草：开始前列出要发送的文件清单和发往的地址', (await page.locator('.kb-send-file').count()) === demo.docs.length && sendNote.includes(mock.baseUrl) && sendNote.includes('不发原文件'), sendNote.split('\n')[1]);
    await shot('kb-13-AI起草-发送清单');
    const before = mock.requests.length;
    await page.getByTestId('kb-draft-start').click();
    await page.getByTestId('kb-draft-result').waitFor({ timeout: 30000 });
    const resultText = await page.getByTestId('kb-draft-result').innerText();
    const dr = mock.requests[mock.requests.length - 1];
    check('AI 起草：只发了一次请求，内容是所选文件的文字（不含路径）', mock.requests.length === before + 1 && dr.kind === 'draft' && dr.auth === `Bearer ${KEY}` && dr.user.includes('【文件') && dr.user.includes('月结 30 天') && !dr.user.includes(dir));
    check('AI 起草：模型编的要点（原文里找不到依据）被丢掉，只留下有原文的', resultText.includes('3 条草稿') && resultText.includes('丢掉了 2 个') && resultText.includes('1 条因此没有内容'), resultText.replace(/\n/g, ' '));
    await shot('kb-14-AI起草-结果');
    await page.getByTestId('kb-draft-close').click();
    await page.getByTestId('kb-drafts').waitFor();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="kb-draft"]').length === 3, null, { timeout: 8000 }).catch(() => undefined);
    const draftsText = await page.getByTestId('kb-drafts').innerText();
    const k1 = await kb();
    check('AI 起草：草稿进「待确认」，不进知识库；每个要点都带原文摘录', (await page.getByTestId('kb-draft').count()) === 3 && k1.drafts === 3 && k1.total === totalBefore && draftsText.includes('结算方式：月结 30 天') && !draftsText.includes('5000 万') && !draftsText.includes('全额赔付')
      && (await call('kbAsk', '铝棒供应商的结算方式')).entries.every((h) => !h.entry.question.includes('铝棒')), `草稿 ${k1.drafts}，条目 ${k1.total}`);
    await shot('kb-15-待确认草稿');
    await page.getByTestId('kb-draft').filter({ hasText: '铝棒供应商' }).getByTestId('kb-draft-confirm').click();
    await until(async () => (await kb()).total === totalBefore + 1, 8000);
    const k2 = await kb();
    const viaAi = (await call('kbList', { q: '铝棒供应商' })).entries[0];
    check('待确认：点「确认入库」后才进入知识库', k2.total === totalBefore + 1 && k2.drafts === 2 && viaAi?.origin === 'ai' && viaAi.sources.length === 2 && viaAi.sources.every((s) => s.state === 'ok' && s.snippet));
    await page.getByTestId('kb-draft').filter({ hasText: '质检报告' }).getByTestId('kb-draft-edit').click();
    await page.getByTestId('kb-f-question').fill('质检报告找谁要？什么时候出？');
    await page.getByTestId('kb-f-owner-company').click();
    await page.getByTestId('kb-save').click();
    await page.getByTestId('kb-detail').waitFor();
    const k3 = await kb();
    check('待确认：可以改一改再入库', k3.total === totalBefore + 2 && k3.drafts === 1 && (await page.getByTestId('kb-question').innerText()) === '质检报告找谁要？什么时候出？');
    await gotoKb('drafts');
    await page.getByTestId('kb-draft-discard').first().click();
    await until(async () => (await kb()).drafts === 0, 8000);
    check('待确认：可以丢弃', (await kb()).drafts === 0 && (await kb()).total === totalBefore + 2);

    // ---- AI 回答: only from what the search found, with numbered citations
    await gotoKb('ask');
    await askQ(demo.questions.hit[0]);
    const n0 = mock.requests.length;
    await page.getByTestId('kb-ai-run').click();
    await page.getByTestId('kb-ai-answer').getByTestId('kb-answer').waitFor({ timeout: 20000 });
    const ar = mock.requests[mock.requests.length - 1];
    const aiText = await page.getByTestId('kb-ai-answer').innerText();
    check('AI 回答：只把搜到的几段资料和问题发给模型', mock.requests.length === n0 + 1 && ar.kind === 'answer' && ar.user.includes(`问题：${demo.questions.hit[0]}`) && ar.user.includes('[1] 知识条目') && !ar.user.includes('我的跟单备忘') && !ar.user.includes('供应商档案：铝棒供应商戊'));
    check('AI 回答：回答带编号引用，下面列出每个编号对应的出处', (await page.getByTestId('kb-ai-answer').getByTestId('kb-cite').count()) >= 2 && (await page.getByTestId('kb-ai-cite').count()) >= 1 && aiText.includes('知识：'), aiText.replace(/\n/g, ' ').slice(0, 90));
    await shot('kb-16-AI回答-带编号引用');
    await page.getByTestId('kb-ai-cite').first().click();
    await page.getByTestId('kb-detail').waitFor();
    check('AI 回答：点引用编号打开对应的知识条目 / 出处', (await page.getByTestId('kb-question').innerText()).length > 0 && (await page.getByTestId('kb-source').count()) >= 1, await page.getByTestId('kb-question').innerText());
    await gotoKb('ask');
    const n1 = mock.requests.length;
    await askQ(demo.questions.miss[1]);
    const missAi = await call('kbAiAnswer', demo.questions.miss[1]);
    check('AI 回答：搜不到依据时直接答「资料里没有找到」，不调用模型', (await page.getByTestId('kb-notfound').innerText()).includes('资料里没有找到') && (await page.getByTestId('kb-ai-run').count()) === 0 && missAi.found === false && missAi.called === false && mock.requests.length === n1);
    const netOn = await net();
    check('AI 开启后：所有网络请求都只发往填写的那个地址', netOn.length === mock.requests.length && netOn.every((u) => u.startsWith(mock.baseUrl)), `${netOn.length} 个请求`);

    // ---- 导出岗位手册
    await app.evaluate(({ dialog }, out) => {
      dialog.showSaveDialog = async (...a) => {
        const o = a[a.length - 1];
        return { canceled: false, filePath: `${out}/岗位手册-界面导出.${o.filters[0].extensions[0]}` };
      };
    }, outDir);
    await gotoKb();
    const expected = (await call('kbList', {})).entries.filter((e) => e.owner !== 'personal').length;
    await page.getByTestId('kb-export').click();
    await page.waitForFunction(() => /将导出 \d+ 条/.test(document.querySelector('[data-testid="kb-export-count"]')?.textContent ?? ''), null, { timeout: 8000 });
    const countText = await page.getByTestId('kb-export-count').innerText();
    check('导出岗位手册：默认不含归属「个人」的条目，要明确勾选才包含', countText.includes(`将导出 ${expected} 条`) && countText.includes('1 条标为「可能过期」') && !(await page.getByTestId('kb-export-personal').isChecked()), countText);
    await shot('kb-17-导出岗位手册');
    await page.getByTestId('kb-export-docx').click();
    await page.getByTestId('kb-export-done').waitFor({ timeout: 20000 });
    await page.getByTestId('kb-export-md').click();
    const mdFile = path.join(outDir, '岗位手册-界面导出.md');
    const docxFile = path.join(outDir, '岗位手册-界面导出.docx');
    await until(() => fs.existsSync(mdFile), 10000);
    const md = fs.readFileSync(mdFile, 'utf8');
    check('导出 Markdown：封面信息、按类型的目录、每条的回答和出处（文件名 + 位置）、标出「可能过期」',
      md.startsWith('# 岗位手册') && md.includes('## 目录') && md.includes('- 流程（') && md.includes(`${quoteQ}【可能过期】`) && md.includes('客户档案_沙特客户A.md — ') && md.includes('位置：认证和清关') && !md.includes('我自己每周跟单的固定动作') && (md.match(/^### /gm) ?? []).length === expected,
      `${(md.match(/^### /gm) ?? []).length} 条`);
    const api1 = await call('kbExport', 'docx', {}, path.join(outDir, '岗位手册-核对.docx'));
    const py1 = pythonDocx(path.join(outDir, '岗位手册-核对.docx'));
    const py2 = pythonDocx(docxFile);
    check('导出 Word：python-docx 能打开，段落数和表格数与生成时一致', !py1.error && py1.p === api1.paragraphs && py1.t === api1.tables && py2.p === api1.paragraphs && py2.t === api1.tables && api1.total === expected && api1.tables === expected,
      py1.error ?? `段落 ${py1.p}/${api1.paragraphs}，表格 ${py1.t}/${api1.tables}`);
    check('导出 Word：有封面、目录、按类型的标题，标出「可能过期」，不含个人条目', !py2.error && py2.text.includes('岗位手册') && py2.h.includes('目录') && py2.h.some((h) => h.endsWith('、流程')) && py2.h.some((h) => h.includes(quoteQ) && h.includes('可能过期')) && !py2.text.includes('我自己每周跟单的固定动作'));
    await page.getByTestId('kb-export-personal').check();
    await page.waitForFunction((n) => document.querySelector('[data-testid="kb-export-count"]')?.textContent?.includes(`将导出 ${n} 条`), expected + 1, { timeout: 8000 });
    await page.getByTestId('kb-export-type').filter({ hasText: /^流程$/ }).click();
    await page.waitForTimeout(400);
    const filteredCount = await page.getByTestId('kb-export-count').innerText();
    await page.getByTestId('kb-export-md').click();
    await until(() => fs.readFileSync(mdFile, 'utf8').includes('我自己每周跟单的固定动作'), 10000);
    const md2 = fs.readFileSync(mdFile, 'utf8');
    check('导出：可按类型筛选；勾选后才包含「个人」条目', filteredCount.includes('将导出 3 条') && md2.includes('我自己每周跟单的固定动作') && (md2.match(/^## /gm) ?? []).length === 2 && !md2.includes('## 产品资料'), filteredCount);
    await closeModals();

    // ---- list screenshot with everything in place
    await gotoKb();
    await page.getByTestId('kb-item').filter({ hasText: quoteQ }).click();
    await shot('kb-04-知识库-条目列表与详情');

    // ---- backup / restore carries the knowledge base
    const bak = path.join(outDir, '知识库测试.sukubak');
    await call('exportBackup', bak);
    const snapshot = JSON.stringify((await call('kbList', { sort: 'created_asc' })).entries.map((e) => [e.question, e.type, e.owner, e.tags, e.stale, e.sources.map((s) => [s.fileName, s.snippet, s.location, s.state])]));
    const victim = (await call('kbList', {})).entries[0];
    await call('kbDelete', victim.id);
    await call('kbSave', { question: '恢复后应该消失的条目', answer: 'x' });
    await call('importBackup', bak);
    const restored = JSON.stringify((await call('kbList', { sort: 'created_asc' })).entries.map((e) => [e.question, e.type, e.owner, e.tags, e.stale, e.sources.map((s) => [s.fileName, s.snippet, s.location, s.state])]));
    check('备份恢复：知识条目、出处、标签、「可能过期」状态都随备份回来；备份文件里没有 API Key', restored === snapshot && !fs.readFileSync(bak).includes(KEY) && (await kb()).total === totalBefore + 2);

    // ---- restart: everything is still there, the key can still be used
    const totalNow = (await kb()).total;
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
    await page.getByTestId('home').waitFor({ timeout: 30000 });
    const st9 = await page.evaluate(() => window.suku.call('getState'));
    const n9 = mock.requests.length;
    const again = await page.evaluate(() => window.suku.call('aiTest'));
    check('重启后：知识库和 AI 设置都在，保存的 Key 还能用', st9.kb.total === totalNow && st9.kb.stale === 1 && st9.ai.ready && again.reply === '收到' && mock.requests.length === n9 + 1 && mock.requests[n9].auth === `Bearer ${KEY}`, `${st9.kb.total} 条`);
    await app.close();

    // ---- an existing v0.2 database is upgraded in place
    const upDir = path.join(runDir, 'kb-upgrade', 'data');
    await offlineFixture(require, path.join(appDir, 'test', 'fixtures', 'v0.2-app-e2e.db'), path.join(upDir, 'suku.db'), path.join(runDir, 'kb-upgrade', '已拔出'));
    app = await launch(upDir);
    page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
    await page.getByTestId('home').waitFor({ timeout: 30000 });
    const up = await page.evaluate(() => window.suku.call('getState'));
    const upCall = (m, ...a) => page.evaluate(([m, a]) => window.suku.call(m, ...a), [m, a]);
    const upFiles = await upCall('query', { allVersions: true });
    const upRules = await upCall('listRules');
    const upPub = await upCall('listPublish');
    check('升级：v0.2 的数据库原地升级到 v0.4，原有文件、规则、发布记录、标签都在，另存了升级前的 .bak',
      up.migratedFrom?.schema === 2 && upFiles.length === 36 && upRules.length === 2 && upPub.length === 3 && up.tags.length === 4 && up.kb.total === 0 && up.ai.enabled === false && fs.existsSync(path.join(upDir, 'suku.db.v2-before-upgrade.bak')),
      `schema ${up.migratedFrom?.schema}，${upFiles.length} 个文件`);
    const e1 = await upCall('kbSave', { question: '升级后新建的知识', answer: '可以正常使用 [1]', type: '流程', sources: [{ fileId: upFiles[0].id }] });
    await page.getByTestId('nav-knowledge').click();
    await page.getByTestId('kb-detail').waitFor();
    check('升级：升级后的库里知识库可用', e1.sources[0].state === 'ok' && (await page.getByTestId('kb-question').innerText()) === '升级后新建的知识');
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shotsDir, 'kb-18-从v0.2升级后的知识库.png') });
  } catch (e) {
    check('知识库 E2E 流程没有中断', false, String(e?.stack ?? e).slice(0, 600));
  } finally {
    await app.close().catch(() => undefined);
    await mock.close();
  }
}
