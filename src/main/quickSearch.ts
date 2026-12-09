import path from 'node:path';
import { BrowserWindow, screen } from 'electron';
import { THEME_WINDOW_BG, type ThemeId } from '../core/theme';
import type { Locale } from '../core/i18n';

const QUICK_WIDTH = 680;
const QUICK_HEIGHT = 460;

export class QuickSearchController {
  private win: BrowserWindow | null = null;
  private theme: ThemeId;
  private locale: Locale;
  private disposing = false;
  private lastShownAt = 0;
  private hadFocusSinceShow = false;
  private readyPromise: Promise<void> | null = null;

  constructor(initialTheme: ThemeId = 'standard', initialLocale: Locale = 'zh') {
    this.theme = initialTheme;
    this.locale = initialLocale;
  }

  /** Pre-warm the hidden frameless window so pressing the global shortcut shows it in <1s. */
  ensure(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const w = new BrowserWindow({
      width: QUICK_WIDTH,
      height: QUICK_HEIGHT,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      backgroundColor: THEME_WINDOW_BG[this.theme],
      title: '文枢 · Bureau 快捷搜索',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    this.win = w;
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith('suku://app/')) e.preventDefault();
    });
    w.on('focus', () => {
      this.hadFocusSinceShow = true;
    });
    w.on('blur', () => {
      // Only auto-hide when the window had focus (prevents immediate hide if OS/locked screen refuses focus).
      if (this.hadFocusSinceShow && Date.now() - this.lastShownAt > 150) {
        this.hide();
      }
    });
    w.on('close', (e) => {
      if (!this.disposing) {
        e.preventDefault();
        this.hide();
      }
    });
    w.on('closed', () => {
      if (this.win === w) {
        this.win = null;
        this.readyPromise = null;
      }
    });
    const qs = new URLSearchParams();
    if (this.theme !== 'standard') qs.set('theme', this.theme);
    if (this.locale !== 'zh') qs.set('lang', this.locale);
    const qStr = qs.toString();
    const url = qStr ? `suku://app/quick.html?${qStr}` : 'suku://app/quick.html';
    this.readyPromise = w.loadURL(url).catch(() => undefined);
    return w;
  }

  private positionOnActiveDisplay(w: BrowserWindow) {
    try {
      const pt = screen.getCursorScreenPoint();
      const wa = screen.getDisplayNearestPoint(pt).workArea;
      const x = Math.round(wa.x + (wa.width - QUICK_WIDTH) / 2);
      const y = Math.round(wa.y + Math.max(40, Math.round(wa.height * 0.16)));
      w.setBounds({ x, y, width: QUICK_WIDTH, height: QUICK_HEIGHT });
    } catch {
      w.center();
    }
  }

  async show() {
    const w = this.ensure();
    if (this.readyPromise) await this.readyPromise;
    if (w.isDestroyed()) return;
    this.positionOnActiveDisplay(w);
    this.lastShownAt = Date.now();
    this.hadFocusSinceShow = false;
    w.setAlwaysOnTop(true, 'floating');
    w.show();
    w.focus();
    w.webContents.send('suku:event', { type: 'quick-search-opened', theme: this.theme, locale: this.locale });
  }

  hide() {
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      this.win.hide();
    }
  }

  async toggle() {
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      this.hide();
    } else {
      await this.show();
    }
  }

  setTheme(theme: ThemeId) {
    this.theme = theme;
    if (this.win && !this.win.isDestroyed()) {
      this.win.setBackgroundColor(THEME_WINDOW_BG[theme]);
      this.win.webContents.send('suku:event', { type: 'theme-changed', theme });
    }
  }

  setLocale(locale: Locale) {
    this.locale = locale;
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send('suku:event', { type: 'locale-changed', locale });
    }
  }

  isVisible(): boolean {
    return Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
  }

  window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  destroy() {
    this.disposing = true;
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
    this.win = null;
    this.readyPromise = null;
  }
}
