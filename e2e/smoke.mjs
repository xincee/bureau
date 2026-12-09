// Headless smoke test of the real Electron app (Linux build) with Playwright.
// Run via: xvfb-run -a node e2e/smoke.mjs
import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runMigration, runV02 } from './v02.mjs';
import { runV04 } from './v04.mjs';
import { runTheme, runThemeRestart, setThemeAttr, themeShooter } from './theme.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runDir = path.join(appDir, 'e2e-tmp', 'run');
// Screenshots of each version go to their own folder (release/shots = v0.1 and release/shots-v0.2 are kept as they are).
const shots = path.join(appDir, 'release', process.env.SUKU_SHOTS_DIR || 'shots-v0.4');
fs.rmSync(runDir, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });
const sample = JSON.parse(execFileSync('node', [path.join(appDir, 'scripts/make-sample.mjs'), path.join(runDir, 'sample')]).toString().trim().split('\n').pop());
const { lib, outside } = sample;

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
};

function listing(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}
function dirList(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) { out.push(path.relative(dir, path.join(d, e.name))); walk(path.join(d, e.name)); }
  };
  walk(dir);
  return out.sort();
}

const app = await electron.launch({
  executablePath: require('electron'),
  // SUKU_E2E_ARGS: extra Chromium switches, e.g. --disable-gpu for fully repeatable rasterisation when comparing screenshots.
  args: ['--no-sandbox', '--disable-dev-shm-usage', ...(process.env.SUKU_E2E_ARGS || '').split(' ').filter(Boolean), process.env.SUKU_APP_PATH || appDir],
  env: { ...process.env, SUKU_E2E: '1', SUKU_DATA_DIR: path.join(runDir, 'data'), LANG: 'zh_CN.UTF-8' },
  timeout: 60000,
});
const page = await app.firstWindow();
let vaultInfo = null;
page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
page.on('console', (m) => m.type() === 'error' && console.log('CONSOLE', m.text()));
await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
const shooter = themeShooter({ check, app });
const shot = async (name) => {
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
  console.log('shot', name);
  await shooter.shoot(page, name, path.join(shots, `${name}.png`));
};
const waitText = (t, timeout = 30000) => page.getByText(t, { exact: false }).first().waitFor({ timeout });

// SUKU_E2E_THEME=hazard-dark|hazard-light runs the whole flow with that theme on (the theme checks themselves are then skipped).
const e2eTheme = process.env.SUKU_E2E_THEME;
try {
  await waitText(/欢迎使用(文枢|素库)/);
  if (e2eTheme) {
    await page.evaluate((t) => window.suku.call('saveConfig', { theme: t }), e2eTheme);
    await setThemeAttr(page, e2eTheme);
  }
  await shot('01-欢迎页');

  // Stub the folder picker, then add the sample library as a managed folder through the UI.
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
  }, lib);
  await page.getByTestId('add-folder').click();
  await page.getByRole('button', { name: '浏览…' }).click();
  await page.getByTestId('mode-managed').check();
  await shot('02-关联文件夹');
  await page.getByTestId('add-folder-confirm').click();
  await page.waitForFunction(() => /收件箱/.test(document.body.innerText) && document.querySelectorAll('.card').length > 10, null, { timeout: 60000 });
  // Wait for thumbnails (videos decoded in the renderer).
  await page.waitForFunction(() => document.querySelectorAll('.card img').length >= 8 && !document.body.innerText.includes('生成缩略图中'), null, { timeout: 120000 }).catch(() => undefined);
  const state = await page.evaluate(() => window.suku.call('getState'));
  check('索引：样例文件已收录（系统/临时文件已排除）', state.counts.all === 30, `共 ${state.counts.all} 个`);
  check('新文件进入收件箱', state.counts.inbox === state.counts.all);
  const thumbs = await page.evaluate(() => window.suku.call('query', { allVersions: true }));
  const okThumbs = thumbs.filter((f) => f.thumb === 'ok').length;
  const hevc = thumbs.find((f) => f.name === 'DJI_0077.MOV');
  const unplayable = thumbs.find((f) => f.name === 'clip_01.mp4');
  const dji = thumbs.find((f) => f.name === 'DJI_0042.MP4');
  check('缩略图：图片和 H.264 视频已生成', okThumbs >= 12, `${okThumbs} 个`);
  check('视频时长/分辨率由渲染进程读出', dji && Math.round(dji.duration) === 4 && dji.width === 640 && dji.height === 360, dji ? `${dji.duration}s ${dji.width}x${dji.height}` : '');
  check('悬停预览帧条已生成', dji && dji.thumbFrames === 8);
  check('无法解码的视频显示类型占位', unplayable && unplayable.thumb !== 'ok' && (process.platform === 'win32' ? !!hevc : hevc && hevc.thumb !== 'ok'), `unplayable=${unplayable?.thumb}, hevc=${hevc?.thumb}`);
  await page.getByTestId('nav-inbox').click();
  await page.waitForTimeout(500);
  await shot('03-收件箱-自动分类建议');

  // Accept all suggestions (categories + field values).
  await page.getByTestId('accept-all').click();
  await page.waitForFunction(() => !document.querySelector('.card'), null, { timeout: 15000 }).catch(() => undefined);
  const st2 = await page.evaluate(() => window.suku.call('getState'));
  check('收件箱：接受建议后类别已确认', st2.counts.inbox === 0, `收件箱剩 ${st2.counts.inbox}`);
  const cats = st2.counts.categories;
  check('自动分类结果合理', cats['原始视频'] >= 7 && cats['合同单据'] >= 3 && cats['品牌素材'] >= 3 && cats['社媒成品'] >= 3 && cats['工作文件'] >= 4, JSON.stringify(cats));

  // Grid of everything + hover scrub on a video.
  await page.getByTestId('nav-all').click();
  await page.waitForTimeout(600);
  await shot('04-全部文件-缩略图墙');
  const djiCard = page.locator(`.card[data-id="${dji.id}"]`);
  await djiCard.scrollIntoViewIfNeeded();
  const box = await djiCard.locator('.card-thumb').boundingBox();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2);
  await page.waitForTimeout(400);
  check('视频悬停：显示帧条', (await djiCard.locator('.strip').count()) === 1);
  await shot('05-视频悬停预览');
  await djiCard.click();
  await page.getByTestId('detail').waitFor();
  await page.waitForTimeout(400);
  await shot('06-详情面板-字段与建议');
  const detailText = await page.getByTestId('detail').innerText();
  check('详情：订单号/工序已从文件夹名带出', detailText.includes('订单号') && (await page.evaluate((id) => window.suku.call('getFile', id), dji.id)).file.fields);

  // Tags through the batch bar.
  await page.keyboard.press('Control+a');
  await page.getByTestId('batchbar').waitFor();
  check('Ctrl+A 全选', (await page.locator('.card.selected').count()) > 5);
  await page.keyboard.press('Delete');
  await waitText(/不会删除文件/, 5000).then(() => check('Delete 键不做任何删除，只提示', true)).catch(() => check('Delete 键提示', false));
  await page.keyboard.press('Escape');
  await page.locator('.card').first().click();
  await page.locator('.card').nth(1).click({ modifiers: ['Control'] });
  await page.getByTestId('batch-tag').click();
  await page.locator('.modal input').fill('沙特 重点客户');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  const tagged = await page.evaluate(() => window.suku.call('query', { tags: ['沙特'] }));
  check('批量打标签', tagged.length === 2);

  // Search box (Ctrl+F) over name/path/tags/fields.
  await page.keyboard.press('Control+f');
  await page.keyboard.type('装车 RY26-0832');
  await page.waitForTimeout(700);
  const n = await page.locator('.card').count();
  check('搜索「装车 RY26-0832」', n === 2, `${n} 个结果`);
  await shot('07-搜索结果');
  await page.getByTestId('search').fill('');
  await page.waitForTimeout(300);

  // Version proposals.
  if (!(await page.getByTestId('nav-versions').isVisible())) await page.getByTestId('side-toggle-tools').click();
  await page.getByTestId('nav-versions').click();
  await page.locator('[data-testid="proposal"]').first().waitFor();
  const proposals = await page.locator('[data-testid="proposal"]').count();
  check('版本建议：最终版/最终版2/(1)/修改版 识别为版本组', proposals >= 3, `${proposals} 组`);
  await shot('08-版本建议');
  await page.getByRole('button', { name: '全部确认' }).click();
  await page.waitForTimeout(600);
  const groups = await page.evaluate(() => window.suku.call('query', { q: '报价方案' }));
  check('版本组：墙上只显示当前版', groups.filter((g) => g.name.startsWith('报价方案') && g.versionCount === 3).length === 1, groups.map((g) => g.name).join(', '));

  // Detail with version history.
  await page.getByTestId('nav-all').click();
  await page.getByTestId('search').fill('报价方案最终版2');
  await page.waitForTimeout(600);
  await page.locator('.card').first().click();
  await waitText('版本历史');
  await page.locator('.versions').scrollIntoViewIfNeeded();
  await shot('09-版本历史');
  await page.getByTestId('search').fill('');

  // List view with custom field columns.
  await page.locator('.seg button').nth(1).click();
  await page.waitForTimeout(400);
  await shot('10-列表视图-自定义字段列');
  await page.locator('.seg button').nth(0).click();

  // Settings pages.
  await page.getByTestId('settings').click();
  await waitText('关联的文件夹');
  await shot('11-设置-文件夹');
  await page.locator('.settings-nav button', { hasText: '自定义字段' }).click();
  await page.getByRole('button', { name: '新建字段' }).click();
  await page.locator('.modal input').first().fill('货柜号');
  await page.locator('.modal textarea').fill('([A-Z]{4}\\d{7})');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.waitForTimeout(400);
  await shot('12-设置-自定义字段');
  check('新建自定义字段', (await page.evaluate(() => window.suku.call('getState'))).fields.some((f) => f.name === '货柜号'));
  await page.locator('.settings-nav button', { hasText: '命名规则与目录模板' }).click();
  await page.waitForTimeout(600);
  await shot('13-设置-命名规则');
  await page.locator('.settings-nav button', { hasText: '分类规则' }).click();
  await page.waitForTimeout(300);
  await shot('14-设置-分类规则');
  await page.locator('.settings-nav button', { hasText: '数据与备份' }).click();
  // A slow run (theme screenshots, pixel comparison) can reach this point after the app's own first automatic backup (60 s after start).
  const backupsBefore = (await page.evaluate(() => window.suku.call('listAutoBackups'))).length;
  await page.getByRole('button', { name: '立即备份' }).click();
  await page.waitForTimeout(800);
  await shot('15-设置-备份');
  const backups = await page.evaluate(() => window.suku.call('listAutoBackups'));
  check('立即备份生成备份文件', backups.length === backupsBefore + 1 && backups.length <= 2);
  await page.keyboard.press('Escape');

  // ---- Organize: preview → execute → undo ----
  const before = listing(lib);
  const beforeDirs = dirList(lib);
  const outsideBefore = listing(outside);
  // Simulate a document that is open in Excel (Office lock file next to it).
  fs.writeFileSync(path.join(lib, '中东展会', '~$参展计划.pptx'), 'lock');
  await page.getByTestId('organize').click();
  await page.getByRole('button', { name: '生成预览' }).click();
  await page.getByTestId('plan-summary').waitFor();
  await page.waitForTimeout(300);
  await shot('16-整理预览-改名移动表');
  await page.getByRole('button', { name: /整理后的文件夹/ }).click();
  await shot('17-整理预览-文件夹树');
  await page.getByRole('button', { name: /跳过的文件/ }).click();
  const skippedText = await page.locator('.plan-body').innerText();
  check('预览：剪辑工程文件夹被保护', skippedText.includes('剪辑工程文件夹受保护'));
  check('预览：正在编辑的文件被跳过', skippedText.includes('正在被编辑'));
  await shot('18-整理预览-跳过的文件');
  await page.getByTestId('organize-execute').click();
  await page.getByRole('button', { name: '确认执行' }).last().click();
  await page.getByTestId('organize-result').waitFor({ timeout: 60000 });
  await shot('19-整理完成');
  const after = listing(lib);
  const afterKeys = Object.keys(after);
  const afterVals = Object.entries(after).filter(([k]) => !k.endsWith('~$参展计划.pptx')).map(([, v]) => v).sort();
  check('执行：没有删除任何文件（文件数和内容完全一致）', JSON.stringify(afterVals) === JSON.stringify(Object.values(before).sort()), `${afterVals.length} 个文件`);
  check('执行：DJI_0042 按规则改名归位', afterKeys.some((k) => k.includes(path.join('01原始视频', '2026-11', '装车')) && k.includes('RY26-0832_01.mp4')), afterKeys.filter((k) => k.startsWith('01原始视频')).slice(0, 3).join(' | '));
  check('执行：旧版本进入 _历史版本', afterKeys.some((k) => k.includes('_历史版本') && k.includes('报价方案_v1_')));
  check('执行：工程文件夹原样未动', after[path.join('剪辑', '中东展会宣传片', '素材', 'DJI_0100.MP4')] === before[path.join('剪辑', '中东展会宣传片', '素材', 'DJI_0100.MP4')] && !!after[path.join('剪辑', '剪映草稿', 'clip_01.mp4')]);
  check('执行：正在编辑的文件未动', !!after[path.join('中东展会', '参展计划.pptx')]);
  check('执行：托管范围外的文件未动', JSON.stringify(listing(outside)) === JSON.stringify(outsideBefore));
  await page.getByRole('button', { name: '撤销这次整理' }).click();
  await page.waitForFunction(() => document.body.innerText.includes('已整批撤销'), null, { timeout: 60000 });
  await shot('20-整批撤销完成');
  fs.unlinkSync(path.join(lib, '中东展会', '~$参展计划.pptx'));
  const restored = listing(lib);
  check('撤销：所有文件名字和位置完全恢复', JSON.stringify(restored) === JSON.stringify(before));
  check('撤销：整理新建的文件夹已移除', JSON.stringify(dirList(lib)) === JSON.stringify(beforeDirs));
  await page.getByRole('button', { name: '完成' }).click();
  if (!(await page.getByTestId('nav-batches').isVisible())) await page.getByTestId('side-toggle-tools').click();
  await page.getByTestId('nav-batches').click();
  await waitText('整理记录');
  await page.waitForTimeout(300);
  await shot('21-整理记录');
  const oplogs = fs.readdirSync(path.join(runDir, 'data', '整理记录'));
  check('操作日志保存为 JSON 文件', oplogs.length === 1 && oplogs[0].endsWith('.json'));

  // ---- Offline (removable drive unplugged) ----
  const unplugged = lib + '-已拔出';
  fs.renameSync(lib, unplugged);
  await page.evaluate(() => window.suku.call('rescan'));
  await page.getByTestId('nav-all').click();
  await page.waitForTimeout(800);
  const off = await page.evaluate(() => window.suku.call('getState'));
  check('离线：文件夹拔出后索引保留并标为离线', off.roots[0].online === false && off.counts.all === 30);
  await page.locator('.card').first().click();
  await waitText('原文件不可访问');
  await shot('22-离线文件夹-仍可浏览');
  fs.renameSync(unplugged, lib);
  await page.evaluate(() => window.suku.call('rescan'));

  // Watcher: a new file appears in the folder.
  fs.copyFileSync(path.join(lib, 'RY26-0832', '装车', 'DJI_0042.MP4'), path.join(lib, 'RY26-0832', '装车', 'DJI_0044.MP4'));
  const t0 = Date.now();
  let seen = false;
  while (Date.now() - t0 < 30000) {
    const r = await page.evaluate(() => window.suku.call('query', { q: 'DJI_0044' }));
    if (r.length) { seen = true; break; }
    await page.waitForTimeout(1000);
  }
  check('监控：新文件自动出现（进收件箱）', seen, `${((Date.now() - t0) / 1000).toFixed(1)}s`);

  vaultInfo = await runV02({ app, page, check, shot, waitText, lib, runDir });
  if (!e2eTheme) await runTheme({ app, page, check, shot, shooter });
} catch (e) {
  console.error('E2E ERROR', e);
  await shot('99-error').catch(() => undefined);
  check('无异常', false, String(e?.message ?? e));
} finally {
  await app.close().catch(() => undefined);
}

try {
  await runMigration({ electron, require, appDir, runDir, check, shotsDir: shots, lib });
} catch (e) {
  check('升级测试无异常', false, String(e?.message ?? e));
}

// v0.4: the knowledge base, in a library of its own.
try {
  await runV04({ electron, require, appDir, runDir, check, shotsDir: shots, shooter });
} catch (e) {
  check('知识库测试无异常', false, String(e?.message ?? e));
}
shooter.report();

if (!e2eTheme) {
  try {
    await runThemeRestart({ electron, require, appDir, runDir, check });
  } catch (e) {
    check('主题重启测试无异常', false, String(e?.message ?? e));
  }
}

// Optional: open the vault with an independent KeePass implementation (pykeepass, same format KeePassXC reads).
if (vaultInfo && process.env.PYKEEPASS_PY) {
  try {
    const out = execFileSync(process.env.PYKEEPASS_PY, ['-c', [
      'import sys, json', 'from pykeepass import PyKeePass',
      'kp = PyKeePass(sys.argv[1], password=sys.argv[2])',
      'e = kp.find_entries(title="TikTok 企业号", first=True)',
      'print(json.dumps({"version": list(kp.version), "kdf": kp.kdf_algorithm, "user": e.username, "pw_ok": e.password == sys.argv[3]}))',
    ].join('\n'), vaultInfo.vaultFile, vaultInfo.master, vaultInfo.entryPassword]).toString().trim();
    const r = JSON.parse(out);
    check('v0.2 保险箱：独立的 KeePass 实现（pykeepass）能打开并读出条目', r.version[0] === 4 && r.kdf === 'argon2id' && r.user === 'rayone_official' && r.pw_ok, out);
  } catch (e) {
    check('v0.2 保险箱：pykeepass 校验', false, String(e?.message ?? e).slice(0, 200));
  }
}

const failed = results.filter((r) => !r.ok);
fs.writeFileSync(path.join(appDir, 'e2e-tmp', 'smoke-results.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
