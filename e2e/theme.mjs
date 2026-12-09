// Theme part of the headless E2E.
//  - themeShooter: with SUKU_THEME_SHOTS=<dir> every screenshot state of the normal run is also saved in the three themes
//    (<dir>/<name>-标准.png, -EVA深色.png, -EVA白色.png). Only the theme attribute is flipped for the picture; the app's setting is not touched.
//    With SUKU_AB_CSS=<original styles.css> the standard theme is compared, pixel for pixel and on the same DOM, with that stylesheet.
//  - runTheme: the 界面主题 setting (three options, instant switch, saved).
//  - runThemeRestart: the choice survives a restart and is there on the first paint.
import fs from 'node:fs';
import path from 'node:path';

export const THEMES = [['standard', '标准'], ['hazard-dark', 'EVA深色'], ['hazard-light', 'EVA白色']];

const settle = async (page) => {
  // Fonts load on first use; afterwards a theme switch is one style recalculation.
  await page.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForFunction(() => document.fonts.status === 'loaded');
  await page.waitForTimeout(80);
};
export const setThemeAttr = async (page, id) => {
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, id);
  await settle(page);
};

export function themeShooter({ dir = process.env.SUKU_THEME_SHOTS, abCss = process.env.SUKU_AB_CSS, check, app } = {}) {
  const outDir = dir ? path.resolve(dir) : null;
  const original = abCss ? fs.readFileSync(abCss, 'utf8') : null;
  if (outDir) fs.mkdirSync(outDir, { recursive: true });
  const ab = { exact: 0, jitter: 0, noise: 0, noisePx: 0, moving: [], different: [], unstable: [], worst: 0 };
  // Variables the components now use for colours that used to be written inline (same values as before).
  const shim = ':root{--cat-1:#2f6fed;--cat-2:#d9468f;--cat-3:#e08a00;--cat-4:#1d9a6c;--cat-5:#7b5cd6;--cat-other:#7a8394;--cat-none:#c3c8d2}';
  // Both sides of the comparison: no blinking caret, no running animation.
  // Toasts come and go on a timer, so they are left out of the comparison.
  const freeze = '*,*::before,*::after{caret-color:transparent!important;animation-play-state:paused!important;transition:none!important}.toasts{visibility:hidden!important}';
  const useOriginal = async (page, on) => {
    await page.evaluate(async ([on, css]) => {
      const link = document.querySelector('link[href="styles.css"]');
      let st = document.getElementById('ab-original-css');
      if (on) {
        if (!st) {
          st = document.createElement('style');
          st.id = 'ab-original-css';
          st.textContent = css;
          document.head.insertBefore(st, link);
        }
        link.disabled = true;
      } else {
        link.disabled = false;
        st?.remove();
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, [on, `${original}\n${shim}`]);
    await page.waitForTimeout(120);
  };
  const setFreeze = (page, on) => page.evaluate(([on, css]) => {
    let st = document.getElementById('ab-freeze');
    if (on && !st) {
      st = document.createElement('style');
      st.id = 'ab-freeze';
      st.textContent = css;
      document.head.appendChild(st);
    } else if (!on) st?.remove();
  }, [on, freeze]);
  /**
   * Pixel comparison in the main process. `as` and `bs` are screenshots taken with the current and with the original stylesheet.
   * any / beyond / max: first pair only: pixels that differ at all, by more than the anti-aliasing jitter, and the largest difference.
   * steady: pixels where every current shot differs from every original shot by more than the jitter. A pixel that the same
   * stylesheet renders both ways in repeated shots (edge rasterisation noise) is not a difference between the stylesheets.
   */
  let curApp = app;
  const compare = (as, bs) => curApp.evaluate(({ nativeImage }, [xs, ys]) => {
    const dec = (l) => l.map((x) => nativeImage.createFromBuffer(Buffer.from(x, 'base64')).toBitmap());
    const ps = dec(xs), qs = dec(ys);
    const len = ps[0].length;
    if ([...ps, ...qs].some((b) => b.length !== len)) return { any: -1, beyond: -1, max: 255, steady: -1 };
    const dist = (p, q, i) => Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]));
    let any = 0, beyond = 0, max = 0, steady = 0;
    for (let i = 0; i < len; i += 4) {
      const d = dist(ps[0], qs[0], i);
      if (!d) continue;
      any++;
      if (d > max) max = d;
      if (d <= 2) continue;
      beyond++;
      let least = d;
      for (const p of ps) for (const q of qs) least = Math.min(least, dist(p, q, i));
      if (least > 2) steady++;
    }
    return { any, beyond, max, steady };
  }, [as.map((x) => x.toString('base64')), bs.map((x) => x.toString('base64'))]);
  const t0 = Date.now();
  const shoot = async (page, name, standardShot) => {
    if (!outDir && !original) return;
    const before = await page.evaluate(() => document.documentElement.dataset.theme || 'standard');
    if (original) {
      await setThemeAttr(page, 'standard');
      await setFreeze(page, true);
      let verdict = 'different';
      const as = [], bs = [];
      let r = null;
      const pair = async () => {
        as.push(await page.screenshot());
        await useOriginal(page, true);
        bs.push(await page.screenshot());
        await useOriginal(page, false);
      };
      await pair();
      r = as[0].equals(bs[0]) ? { any: 0, beyond: 0, max: 0, steady: 0 } : await compare(as, bs);
      if (r.beyond === 0) verdict = r.any === 0 ? 'exact' : 'jitter';
      else {
        // More shots of both: is every differing pixel one that a single stylesheet renders both ways?
        for (let i = 0; i < 7 && r.steady > 0; i++) {
          await page.waitForTimeout(80);
          await pair();
          r = await compare(as, bs);
        }
        if (r.steady === 0) verdict = 'noise';
        else {
          // Is the picture itself moving (video, countdown)? Then two fresh shots of the same stylesheet differ as well.
          const x = await page.screenshot();
          await page.waitForTimeout(400);
          const again = await compare([x], [await page.screenshot()]);
          verdict = again.beyond > 0 ? 'unstable' : 'different';
        }
      }
      const a = as[0], b = bs[0];
      await setFreeze(page, false);
      ab.worst = Math.max(ab.worst, verdict === 'jitter' ? r.max : 0);
      if (verdict === 'exact' || verdict === 'jitter') ab[verdict]++;
      else if (verdict === 'noise' && r.beyond > 50) ab.moving.push(name); // a playing video, a countdown: no steady difference either
      else if (verdict === 'noise') { ab.noise++; ab.noisePx = Math.max(ab.noisePx, r.beyond); }
      else {
        ab[verdict].push(name);
        const d = path.join(outDir ?? path.dirname(abCss), 'ab-diff');
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, `${name}-现在.png`), a);
        fs.writeFileSync(path.join(d, `${name}-原样式.png`), b);
      }
      console.log(`ab ${verdict}  ${name}  ${JSON.stringify(r)}  +${((Date.now() - t0) / 1000).toFixed(0)}s`);
    }
    if (outDir) {
      for (const [id, label] of THEMES) {
        const file = path.join(outDir, `${name}-${label}.png`);
        // The picture just taken by the normal run is the standard one when the app is on the standard theme.
        if (id === before && standardShot) { fs.copyFileSync(standardShot, file); continue; }
        await setThemeAttr(page, id);
        await page.screenshot({ path: file });
      }
      console.log(`themes  ${name}  +${((Date.now() - t0) / 1000).toFixed(0)}s`);
    }
    if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== before) await setThemeAttr(page, before);
  };
  const report = () => {
    if (!original || !check) return;
    const n = ab.exact + ab.jitter + ab.noise + ab.moving.length + ab.different.length + ab.unstable.length;
    check(`主题：标准主题与原样式表逐像素一致（${n} 个画面）`, ab.different.length === 0,
      `完全相同 ${ab.exact}，只有抗锯齿抖动（单通道差 ≤ ${ab.worst}/255）${ab.jitter}，只有边缘像素不稳定（同一份样式表重复截图也会两样，每张最多 ${ab.noisePx} 个像素）${ab.noise}，画面里有在动的内容（视频、倒计时）${ab.moving.length}，稳定的差异 ${ab.different.length}${ab.different.length ? `：${ab.different.join('、')}` : ''}${ab.unstable.length ? `，画面本身在动无法比较 ${ab.unstable.length}：${ab.unstable.join('、')}` : ''}`);
  };
  /** Screenshots of another app instance from now on (each part of the E2E that launches its own app calls this). */
  const useApp = (a) => { curApp = a; };
  return { shoot, report, useApp, enabled: !!(outDir || original), dir: outDir };
}

const probe = (page) => page.evaluate(() => {
  const cs = getComputedStyle(document.body);
  const h = document.querySelector('.settings-body h3') ?? document.querySelector('.page h2, .title-row h1');
  return {
    theme: document.documentElement.dataset.theme,
    bg: cs.backgroundColor,
    text: getComputedStyle(document.documentElement).color,
    headingFont: h ? getComputedStyle(h).fontFamily : '',
    label: h ? getComputedStyle(h, '::after').content : '',
    en: h?.dataset.en ?? null,
    radius: getComputedStyle(document.documentElement).getPropertyValue('--radius').trim(),
  };
});

export async function runTheme({ app, page, check, shot, shooter }) {
  const call = (m, ...a) => page.evaluate(([m, a]) => window.suku.call(m, ...a), [m, a]);
  for (let i = 0; i < 4 && (await page.locator('.modal-mask').count()); i++) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
  await page.getByTestId('nav-home').click();
  await page.getByTestId('home').waitFor();
  const before = await probe(page);
  check('主题：默认是「标准」，外观变量是原来的值', before.theme === 'standard' && before.bg === 'rgb(245, 246, 248)' && before.radius === '8px' && !/Suku Heading/.test(before.headingFont) && (before.label === 'none' || before.label === ''), JSON.stringify(before));

  await page.getByTestId('settings').click();
  await page.getByTestId('settings-tab-theme').click();
  await page.getByTestId('theme-pick').waitFor();
  const names = await page.locator('.theme-opt .theme-name').allInnerTexts();
  check('主题：设置里有「界面主题」，三个选项 标准 / EVA·深色 / EVA·白色', names.join('|') === '标准|EVA·深色|EVA·白色' && (await page.getByTestId('theme-standard').locator('input').isChecked()), names.join('|'));
  await page.waitForTimeout(300);
  if (shooter?.dir) await page.screenshot({ path: path.join(shooter.dir, '主题-设置里的界面主题-标准.png') });

  await page.getByTestId('theme-hazard-dark').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'hazard-dark');
  await settle(page);
  const dark = await probe(page);
  const savedDark = (await call('getState')).config.theme;
  check('主题：选 EVA·深色 立即生效（黑底、衬线标题、英文小标），不用重启', dark.bg === 'rgb(0, 0, 0)' && /Suku Heading/.test(dark.headingFont) && /THEME/.test(dark.label) && dark.radius === '0px', JSON.stringify(dark));
  check('主题：选择已保存到设置', savedDark === 'hazard-dark' && (await page.getByTestId('theme-hazard-dark').locator('input').isChecked()), savedDark);
  if (shooter?.dir) await page.screenshot({ path: path.join(shooter.dir, '主题-设置里的界面主题-EVA深色.png') });

  await page.getByTestId('theme-hazard-light').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'hazard-light');
  await settle(page);
  const light = await probe(page);
  check('主题：选 EVA·白色 立即生效（纯白底、同一套标题和英文小标）', light.bg === 'rgb(255, 255, 255)' && /Suku Heading/.test(light.headingFont) && /THEME/.test(light.label) && (await call('getState')).config.theme === 'hazard-light', JSON.stringify(light));
  if (shooter?.dir) await page.screenshot({ path: path.join(shooter.dir, '主题-设置里的界面主题-EVA白色.png') });

  // Contrast of ordinary text against the page in both hazard themes (WCAG ratio, ≥ 4.5).
  const ratios = {};
  for (const id of ['hazard-dark', 'hazard-light']) {
    await setThemeAttr(page, id);
    ratios[id] = await page.evaluate(() => {
      const lum = (c) => {
        const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map((v) => { const x = Number(v) / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const el = document.createElement('div');
      document.body.appendChild(el);
      const col = (v) => { el.style.color = `var(${v})`; return getComputedStyle(el).color; };
      const bgs = ['--bg', '--panel', '--raised', '--inset-bg'].map(col);
      const fgs = ['--text', '--text-2', '--text-3', '--muted', '--primary', '--accent', '--warn', '--danger'].map(col);
      el.remove();
      return Math.min(...fgs.flatMap((f) => bgs.map((b) => ratio(f, b))));
    });
  }
  check('主题：两个 EVA 主题里正文、次要文字、强调色对各层底色的对比度都 ≥ 4.5', ratios['hazard-dark'] >= 4.5 && ratios['hazard-light'] >= 4.5, `最低 深色 ${ratios['hazard-dark'].toFixed(2)} / 白色 ${ratios['hazard-light'].toFixed(2)}`);
  await setThemeAttr(page, 'hazard-light');

  await page.getByTestId('theme-standard').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'standard');
  await settle(page);
  const back = await probe(page);
  check('主题：切回「标准」恢复原样', back.bg === before.bg && back.radius === '8px' && (back.label === 'none' || back.label === '') && (await call('getState')).config.theme === 'standard', JSON.stringify(back));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  try {
    await shootGallery({ app, page, shooter });
  } catch (e) {
    check('主题：状态截图无异常', false, String(e?.message ?? e).slice(0, 300));
  }
}

export async function runThemeRestart({ electron, require, appDir, runDir, check }) {
  const dataDir = path.join(runDir, 'theme', 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const launch = () => electron.launch({
    executablePath: require('electron'),
    args: ['--no-sandbox', '--disable-dev-shm-usage', process.env.SUKU_APP_PATH || appDir],
    env: { ...process.env, SUKU_E2E: '1', SUKU_DATA_DIR: dataDir, LANG: 'zh_CN.UTF-8', SUKU_NO_OCR: '1' },
    timeout: 60000,
  });
  const expected = process.env.SUKU_EXPECT_DEFAULT_THEME || 'standard';
  let app = await launch();
  try {
    const page = await app.firstWindow();
    await page.getByText(/欢迎使用(文枢|素库)/, { exact: false }).first().waitFor({ timeout: 30000 });
    const first = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, search: location.search }));
    const cfg = await page.evaluate(() => window.suku.call('getState').then((s) => s.config.theme));
    check(`主题：全新的数据目录用这个安装包的默认主题（${expected}）`, first.theme === expected && cfg === expected, JSON.stringify({ ...first, cfg }));
    await page.getByTestId('settings').click();
    await page.getByTestId('settings-tab-theme').click();
    await page.getByTestId('theme-hazard-light').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'hazard-light');
    await page.waitForTimeout(300);
  } finally {
    await app.close().catch(() => undefined);
  }
  app = await launch();
  try {
    const page = await app.firstWindow();
    // Read as soon as <body> exists, i.e. before the app bundle at the end of <body> has run: theme/boot.js in <head>
    // must already have put the theme on <html>.
    await page.waitForFunction(() => location.protocol === 'suku:' && !!document.body, null, { polling: 5, timeout: 30000 });
    const early = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, search: location.search }));
    await page.getByText(/欢迎使用(文枢|素库)/, { exact: false }).first().waitFor({ timeout: 30000 });
    const st = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor }));
    const cfg = await page.evaluate(() => window.suku.call('getState').then((s) => s.config.theme));
    const winBg = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible())?.getBackgroundColor());
    check('主题：重启后还是上次选的主题（第一帧就是，不闪一下标准主题）', early.theme === 'hazard-light' && early.search === '?theme=hazard-light' && st.theme === 'hazard-light' && st.bg === 'rgb(255, 255, 255)' && cfg === 'hazard-light' && /^#fff/i.test(String(winBg)), JSON.stringify({ early, st, cfg, winBg }));
  } finally {
    await app.close().catch(() => undefined);
  }
}

/**
 * Extra states for the theme pictures only (SUKU_THEME_SHOTS): things the normal flow never stops on —
 * a dangerous confirm, the three kinds of toast, an overdue reminder, multi-selection, keyboard focus,
 * disabled buttons, an empty result, the locked vault. Runs last; it adds one manual reminder.
 */
export async function shootGallery({ app, page, shooter }) {
  if (!shooter?.dir) return;
  const call = (m, ...a) => page.evaluate(([m, a]) => window.suku.call(m, ...a), [m, a]);
  const emit = (evt) => app.evaluate(({ BrowserWindow }, e) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.isVisible()) w.webContents.send('suku:event', e);
  }, evt);
  const snap = async (name) => {
    await page.waitForTimeout(250);
    for (const [id, label] of THEMES) {
      await setThemeAttr(page, id);
      await page.screenshot({ path: path.join(shooter.dir, `${name}-${label}.png`) });
    }
    await setThemeAttr(page, 'standard');
    console.log('gallery', name);
  };
  const closeModals = async () => {
    for (let i = 0; i < 4 && (await page.locator('.modal-mask').count()); i++) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
    }
  };
  await closeModals();

  // 1. dangerous confirm (remove a folder from the index) — cancelled afterwards
  await page.getByTestId('settings').click();
  await page.getByTestId('settings-tab-folders').click();
  await page.getByRole('button', { name: '移出', exact: true }).first().click();
  await page.locator('.modal .btn-danger').waitFor();
  await snap('状态-危险操作确认框');
  await closeModals();

  // 2. toasts: ok / info / error, sent the way the main process sends them
  await page.getByTestId('nav-all').click();
  await page.waitForTimeout(300);
  await emit({ type: 'scan-done', rootId: -1, added: 3, online: true });
  await emit({ type: 'index-changed', added: 2 });
  await emit({ type: 'error', message: '无法访问 E:\\素材备份：设备未就绪（示例）' });
  await page.locator('.toast-error').waitFor();
  await snap('状态-三种提示条');
  await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 12000 }).catch(() => undefined);

  // 3. multi-selection with the batch bar, a hovered card, then the same selection as a list
  const cards = page.locator('.card');
  await cards.nth(0).click();
  await cards.nth(2).click({ modifiers: ['Shift'] });
  await cards.nth(5).hover();
  await page.getByTestId('batchbar').waitFor();
  await snap('状态-多选与批量栏');
  await page.locator('.seg button[title^="列表"]').click();
  await page.waitForTimeout(300);
  await page.locator('.list tbody tr').nth(6).hover().catch(() => undefined);
  await snap('状态-列表选中行');
  await page.locator('.seg button[title="缩略图"]').click();
  await page.keyboard.press('Escape');

  // 4. keyboard focus ring + disabled buttons (organize dialog before a preview exists)
  await page.getByTestId('organize').click();
  await page.locator('.organize-modal').waitFor();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await snap('状态-键盘焦点与不可用按钮');
  await closeModals();

  // 5. empty result
  await page.getByTestId('search').fill('这个词一定搜不到 zzqx');
  await page.locator('.empty-state').waitFor();
  await snap('状态-空结果');
  await page.getByTestId('search').fill('');

  // 6. overdue reminder: reminders page and dashboard
  const past = new Date(Date.now() - 6 * 86400000);
  const ymd = `${past.getFullYear()}-${String(past.getMonth() + 1).padStart(2, '0')}-${String(past.getDate()).padStart(2, '0')}`;
  await call('addReminder', { fileId: null, title: '特种设备年检（示例：已过期）', dueDate: ymd, remindDays: [30, 7, 1], note: '' }).catch((e) => console.log('gallery: addReminder', String(e)));
  await page.getByTestId('nav-home').click();
  await page.getByTestId('nav-reminders').click();
  await page.locator('.rem-table').first().waitFor();
  await snap('状态-过期提醒');
  await page.getByTestId('nav-home').click();
  await page.getByTestId('home').waitFor();
  await page.waitForTimeout(500);
  await snap('状态-首页看板-有过期提醒');

  // 7. locked vault
  if (!(await page.getByTestId('nav-vault').isVisible())) await page.getByTestId('side-toggle-tools').click();
  await page.getByTestId('nav-vault').click();
  await page.getByTestId('vault').waitFor();
  const lock = page.getByTestId('vault-lock');
  if (await lock.count()) await lock.click();
  await page.locator('.vault-lock').waitFor();
  await snap('状态-保险箱已锁定');
  await page.getByTestId('nav-home').click();
}
