import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, protocol, safeStorage, shell, Tray } from 'electron';
import { ContentIndex } from '../core/content';
import { listReminders, isAttention, ymd } from '../core/reminders';
import { Store, type AppConfig } from '../core/store';
import { THEME_WINDOW_BG, type ThemeId } from '../core/theme';
import { normalizeLocale, type Locale } from '../core/i18n';
import { Api, type ApiHooks, type LoginItemStatus, type Paths } from './api';
import { QuickSearchController } from './quickSearch';
import { parseInboxArgs, queryShellMenu, setShellMenuEnabled, type ShellMenuStatus } from './shellMenu';

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv',
  mts: 'video/mp2t', m2ts: 'video/mp2t', '3gp': 'video/3gpp', woff2: 'font/woff2', json: 'application/json', wasm: 'application/wasm',
  mjs: 'text/javascript; charset=utf-8', gz: 'application/octet-stream', bcmap: 'application/octet-stream', pfb: 'application/octet-stream', txt: 'text/plain; charset=utf-8',
};

// Portable mode: check "文枢数据" (or legacy "素库数据") beside the exe; otherwise preserve legacy "%APPDATA%\素库" DB when present.
const exeDir = path.dirname(app.getPath('exe'));
const portableDir = path.join(exeDir, '文枢数据');
const legacyPortableDir = path.join(exeDir, '素库数据');
if (app.isPackaged && fs.existsSync(portableDir)) {
  app.setPath('userData', portableDir);
} else if (app.isPackaged && fs.existsSync(legacyPortableDir)) {
  app.setPath('userData', legacyPortableDir);
} else if (!process.env.SUKU_DATA_DIR) {
  const curDb = path.join(app.getPath('userData'), 'suku.db');
  const legacyAppDataDir = path.join(app.getPath('appData'), '素库');
  if (!fs.existsSync(curDb) && fs.existsSync(path.join(legacyAppDataDir, 'suku.db'))) {
    app.setPath('userData', legacyAppDataDir);
  }
}
if (process.env.SUKU_DATA_DIR) app.setPath('userData', process.env.SUKU_DATA_DIR);

// Chinese UI everywhere (date pickers, context menus) regardless of the system locale.
app.commandLine.appendSwitch('lang', 'zh-CN');

protocol.registerSchemesAsPrivileged([
  { scheme: 'suku', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

if (!process.env.SUKU_E2E && !app.requestSingleInstanceLock()) app.quit();

let win: BrowserWindow | null = null;
let api: Api | null = null;
let ocrWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let quickSearch: QuickSearchController | null = null;
let isQuitting = false;
let registeredShortcut: string | null = null;
let shortcutState = { enabled: true, shortcut: 'Alt+Space', registered: false, error: null as string | null };
let e2eShellMenuEnabled = false;
let e2eLoginItemEnabled = false;
let lastTrayBadge = -1;
let trayTimer: NodeJS.Timeout | null = null;
const APP_ID = 'com.suku.desktop';
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

type EntryConfig = AppConfig & {
  quickSearchEnabled?: boolean;
  quickSearchShortcut?: string;
  minimizeToTray?: boolean;
};

type EntryHooks = ApiHooks & {
  configChanged?: (cfg: AppConfig) => void;
  quickSearchShow?: () => void;
  quickSearchHide?: () => void;
  quickSearchToggle?: () => void;
  quickSearchStatus?: () => { enabled: boolean; shortcut: string; registered: boolean; error: string | null };
  quickSearchOpenKb?: (entryId: number) => void;
  quickSearchOpenFileInApp?: (fileId: number, fileName?: string) => void;
  shellMenuStatus?: () => ShellMenuStatus;
  setShellMenuEnabled?: (enabled: boolean) => ShellMenuStatus;
  trayRefresh?: () => void;
};

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([head, data])), 0);
  return Buffer.concat([len, head, data, crcBuf]);
}

function makeTrayIcon(hasPending: boolean): Electron.NativeImage {
  const size = 32;
  const raw = Buffer.alloc(size * (1 + size * 4));
  const setPx = (x: number, y: number, r: number, g: number, b: number, a = 255) => {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    const off = y * (1 + size * 4) + 1 + x * 4;
    raw[off] = r;
    raw[off + 1] = g;
    raw[off + 2] = b;
    raw[off + 3] = a;
  };
  for (let y = 0; y < size; y++) {
    raw[y * (1 + size * 4)] = 0;
    for (let x = 0; x < size; x++) {
      const inBox = x >= 2 && x <= 29 && y >= 2 && y <= 29;
      if (!inBox) continue;
      const corner = (x <= 4 || x >= 27) && (y <= 4 || y >= 27);
      if (corner) continue;
      // Teal-blue gradient tile.
      const r = Math.round(37 - (y / size) * 18);
      const g = Math.round(99 + (x / size) * 45);
      const b = Math.round(235 - (y / size) * 85);
      setPx(x, y, r, g, b, 255);
    }
  }
  // White stylized "素" bars inside tile.
  for (let x = 8; x <= 23; x++) {
    setPx(x, 9, 255, 255, 255);
    setPx(x, 10, 255, 255, 255);
    setPx(x, 14, 255, 255, 255);
    setPx(x, 15, 255, 255, 255);
  }
  for (let y = 8; y <= 23; y++) {
    setPx(15, y, 255, 255, 255);
    setPx(16, y, 255, 255, 255);
  }
  for (let x = 10; x <= 21; x++) {
    setPx(x, 19, 255, 255, 255);
    setPx(x, 20, 255, 255, 255);
  }
  if (hasPending) {
    // Attention dot at top-right.
    for (let dy = -5; dy <= 5; dy++) {
      for (let dx = -5; dx <= 5; dx++) {
        const d2 = dx * dx + dy * dy;
        if (d2 <= 25) {
          const px = 25 + dx;
          const py = 7 + dy;
          if (d2 >= 16) setPx(px, py, 255, 255, 255);
          else setPx(px, py, 249, 115, 22);
        }
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
  return nativeImage.createFromBuffer(png);
}

/** Hidden window that extracts PDF text / runs OCR at low process priority; closes itself when idle. */
function ensureOcr() {
  if (process.env.SUKU_NO_OCR) return;
  if (ocrWin && !ocrWin.isDestroyed()) return;
  ocrWin = new BrowserWindow({
    show: false,
    width: 480,
    height: 320,
    title: '文枢 · 文字识别',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false },
  });
  const w = ocrWin;
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.once('did-finish-load', () => {
    try {
      const pid = w.webContents.getOSProcessId();
      const mainPid = win && !win.isDestroyed() ? win.webContents.getOSProcessId() : -1;
      // Only when it really is a separate process (never slow down the main window).
      if (pid > 0 && pid !== mainPid) os.setPriority(pid, os.constants.priority.PRIORITY_LOW);
    } catch {
      /* not allowed on this system: runs at normal priority */
    }
  });
  w.on('closed', () => {
    if (ocrWin === w) ocrWin = null;
  });
  void w.loadURL('suku://app/ocr.html');
}

/** Windows only shows toasts for apps with a Start-menu shortcut carrying the AppUserModelID. */
function ensureNotifyShortcut() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', '文枢.lnk');
    let ok = false;
    if (fs.existsSync(lnk)) {
      try {
        const cur = shell.readShortcutLink(lnk);
        ok = cur.target === process.execPath && cur.appUserModelId === APP_ID;
      } catch {
        ok = false;
      }
    }
    if (!ok) shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', { target: process.execPath, appUserModelId: APP_ID, description: '文枢 · Bureau 本地文件与行政工作台' });
  } catch {
    /* notifications may not show; the in-app reminder centre still works */
  }
}

function notify(title: string, body: string) {
  if (process.env.SUKU_E2E === '1') return;
  if (!Notification.isSupported()) return;
  ensureNotifyShortcut();
  const n = new Notification({ title, body, silent: false });
  n.on('click', () => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send('suku:event', { type: 'navigate', view: 'reminders' });
    }
  });
  n.show();
}

function rendererDir() {
  return path.join(__dirname, 'renderer');
}

async function serveFile(file: string, req: Request, type?: string): Promise<Response> {
  let st: fs.Stats;
  try {
    st = await fs.promises.stat(file);
  } catch {
    return new Response('not found', { status: 404 });
  }
  const mime = type ?? MIME[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream';
  const range = req.headers.get('range');
  const headers: Record<string, string> = { 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? Number(m[1]) : 0;
    let end = m && m[2] ? Number(m[2]) : st.size - 1;
    if (m && !m[1] && m[2]) {
      start = Math.max(0, st.size - Number(m[2]));
      end = st.size - 1;
    }
    end = Math.min(end, st.size - 1);
    if (start > end || start >= st.size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${st.size}` } });
    const stream = fs.createReadStream(file, { start, end });
    return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
      status: 206,
      headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': String(end - start + 1) },
    });
  }
  const stream = fs.createReadStream(file);
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream, { status: 200, headers: { ...headers, 'Content-Length': String(st.size) } });
}

function registerProtocol(paths: Paths) {
  protocol.handle('suku', async (req) => {
    const url = new URL(req.url);
    const p = decodeURIComponent(url.pathname);
    if (url.host !== 'app') return new Response('forbidden', { status: 403 });
    // Indexed files only (no arbitrary path access from the page).
    let m = /^\/media\/(\d+)$/.exec(p);
    if (m) {
      const f = api?.store.getFile(Number(m[1]));
      if (!f) return new Response('not found', { status: 404 });
      return serveFile(f.path, req);
    }
    m = /^\/(thumb|strip)\/(\d+)\.jpg$/.exec(p);
    if (m) return serveFile(path.join(paths.thumbs, m[1] === 'thumb' ? `${m[2]}.jpg` : `${m[2]}_strip.jpg`), req, 'image/jpeg');
    const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
    const file = path.normalize(path.join(rendererDir(), rel));
    if (!file.startsWith(rendererDir())) return new Response('forbidden', { status: 403 });
    return serveFile(file, req);
  });
}

/** Window chrome follows the theme: native title bar / scrollbars dark or light, and the colour behind the page. */
function applyWindowTheme(theme: ThemeId) {
  // The standard theme keeps following the system, exactly as before themes existed.
  nativeTheme.themeSource = theme === 'hazard-dark' ? 'dark' : theme === 'hazard-light' ? 'light' : 'system';
  if (win && !win.isDestroyed()) win.setBackgroundColor(THEME_WINDOW_BG[theme]);
  quickSearch?.setTheme(theme);
}

function currentEntryConfig(): Partial<EntryConfig> {
  return (api?.store.getConfig() as EntryConfig | undefined) ?? {};
}

function getPendingSummary() {
  try {
    const inbox = Number(api?.store.get<{ n: number }>("SELECT COUNT(*) AS n FROM files WHERE status = 'inbox'")?.n ?? 0);
    const rem = api ? listReminders(api.store).filter(isAttention).length : 0;
    return { inbox, rem, total: inbox + rem };
  } catch {
    return { inbox: 0, rem: 0, total: 0 };
  }
}

function refreshTray() {
  if (!tray || tray.isDestroyed()) return;
  const { inbox, rem, total } = getPendingSummary();
  const en = normalizeLocale(api?.store.getConfig().locale) === 'en';
  const hasBadge = total > 0 ? 1 : 0;
  if (hasBadge !== lastTrayBadge) {
    lastTrayBadge = hasBadge;
    try {
      tray.setImage(makeTrayIcon(total > 0));
    } catch {
      /* ignore */
    }
  }
  const tip = en
    ? (total > 0 ? `Bureau · ${total} pending (${inbox} inbox, ${rem} reminders)` : 'Bureau · Local Asset & Admin Workspace')
    : (total > 0 ? `文枢 · Bureau · 待处理 ${total} 项（收件箱 ${inbox}，到期提醒 ${rem}）` : '文枢 · Bureau · 本地文件与行政工作台');
  tray.setToolTip(tip);
  const sc = shortcutState.enabled ? ` (${shortcutState.shortcut})` : '';
  const scZh = shortcutState.enabled ? `（${shortcutState.shortcut}）` : '';
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: en ? 'Show Window' : '显示主窗口', click: () => void showMainWindow() },
      { label: en ? `Quick Search${sc}` : `快捷搜索${scZh}`, click: () => void quickSearch?.show() },
      { type: 'separator' },
      { label: en ? `Inbox: ${inbox}` : `收件箱待理：${inbox} 个`, click: () => void showMainWindow({ type: 'navigate', view: 'inbox' }) },
      { label: en ? `Reminders: ${rem}` : `到期提醒：${rem} 项`, click: () => void showMainWindow({ type: 'navigate', view: 'reminders' }) },
      { label: en ? 'Work Log' : '工作日志', click: () => void showMainWindow({ type: 'navigate', view: 'worklog' }) },
      { type: 'separator' },
      { label: en ? 'Rescan Folders' : '立即扫描文件夹', click: () => void api?.rescan() },
      {
        label: en ? 'Quit Bureau' : '退出文枢',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function scheduleTrayRefresh() {
  if (trayTimer) return;
  trayTimer = setTimeout(() => {
    trayTimer = null;
    refreshTray();
  }, 250);
}

function applyQuickShortcut(cfgRaw?: AppConfig) {
  const cfg = (cfgRaw as EntryConfig | undefined) ?? currentEntryConfig();
  if (registeredShortcut) {
    try {
      globalShortcut.unregister(registeredShortcut);
    } catch {
      /* ignore */
    }
    registeredShortcut = null;
  }
  const enabled = cfg.quickSearchEnabled !== false;
  const accel = (cfg.quickSearchShortcut || 'Alt+Space').trim() || 'Alt+Space';
  const en = normalizeLocale(cfg.locale) === 'en';
  if (!enabled) {
    shortcutState = { enabled: false, shortcut: accel, registered: false, error: null };
    refreshTray();
    return;
  }
  try {
    const ok = globalShortcut.register(accel, () => {
      void quickSearch?.toggle();
    });
    if (ok) {
      registeredShortcut = accel;
      shortcutState = { enabled: true, shortcut: accel, registered: true, error: null };
    } else {
      shortcutState = {
        enabled: true,
        shortcut: accel,
        registered: false,
        error: en
          ? `Shortcut "${accel}" failed to register (invalid or in use by another app)`
          : `快捷键「${accel}」注册失败，可能无效或已被其他程序占用`,
      };
    }
  } catch (e: any) {
    shortcutState = {
      enabled: true,
      shortcut: accel,
      registered: false,
      error: en ? `Shortcut "${accel}" is invalid: ${e?.message ?? e}` : `快捷键「${accel}」无效：${e?.message ?? e}`,
    };
  }
  refreshTray();
}

function setupTray() {
  if (tray && !tray.isDestroyed()) return;
  try {
    tray = new Tray(makeTrayIcon(false));
    tray.on('click', () => void showMainWindow());
    tray.on('double-click', () => void showMainWindow());
    (tray as unknown as NodeJS.EventEmitter).on('drop-files', (_e: unknown, files: string[]) => {
      if (Array.isArray(files) && files.length) void handleInboxPaths(files, true);
    });
    refreshTray();
  } catch {
    tray = null;
  }
}

async function handleInboxPaths(pathsList: readonly string[], showToastOrNotify: boolean): Promise<number> {
  if (!pathsList.length || !api) return 0;
  const inboxFn = (api as unknown as { inboxFromPath?: (p: string) => Promise<{ file?: { name?: string }; added?: boolean }> }).inboxFromPath;
  if (typeof inboxFn !== 'function') return 0;
  let okCount = 0;
  let addedCount = 0;
  for (const p of pathsList) {
    try {
      const r = await inboxFn.call(api, p);
      okCount++;
      if (r?.added) addedCount++;
    } catch (e: any) {
      const msg = `收进文枢失败（${path.basename(p)}）：${e?.message ?? e}`;
      if (win && !win.isDestroyed()) win.webContents.send('suku:event', { type: 'error', message: msg });
      else if (showToastOrNotify && !process.env.SUKU_E2E) notify('文枢 · 收进失败', msg);
    }
  }
  if (okCount > 0) {
    refreshTray();
    if (win && !win.isDestroyed()) {
      win.webContents.send('suku:event', { type: 'index-changed', added: addedCount });
    }
    if (showToastOrNotify && !process.env.SUKU_E2E) {
      notify('文枢 · 已收进收件箱', `已将 ${okCount} 个文件收进收件箱（原文件位置不变）`);
    }
  }
  return okCount;
}

async function showMainWindow(navEvt?: Record<string, unknown>) {
  if (!win || win.isDestroyed()) {
    await createWindow(api?.store.getConfig().theme ?? 'standard', normalizeLocale(api?.store.getConfig().locale));
  }
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
  if (navEvt) {
    if (win.webContents.isLoading()) {
      win.webContents.once('did-finish-load', () => {
        if (win && !win.isDestroyed()) win.webContents.send('suku:event', navEvt);
      });
    } else {
      win.webContents.send('suku:event', navEvt);
    }
  }
}

async function createWindow(theme: ThemeId, locale: Locale = 'zh', showOnReady = true) {
  applyWindowTheme(theme);
  const w = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 680,
    title: locale === 'en' ? 'Bureau · Local Asset & Admin Workspace' : '文枢 · Bureau',
    backgroundColor: THEME_WINDOW_BG[theme],
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win = w;
  w.once('ready-to-show', () => {
    if (showOnReady) w.show();
  });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('suku://app/')) e.preventDefault();
  });
  w.on('close', (e) => {
    const keepInTray = !isQuitting && !process.env.SUKU_E2E && currentEntryConfig().minimizeToTray !== false;
    if (keepInTray && tray && !tray.isDestroyed()) {
      e.preventDefault();
      w.hide();
      refreshTray();
    }
  });
  w.on('closed', () => {
    if (win === w) win = null;
    if (ocrWin && !ocrWin.isDestroyed()) ocrWin.destroy();
    if (isQuitting || process.env.SUKU_E2E || !tray) {
      quickSearch?.destroy();
    }
  });
  // The page reads the theme and locale from the address so the very first paint already has the right setup.
  const qs = new URLSearchParams();
  if (theme !== 'standard') qs.set('theme', theme);
  if (locale !== 'zh') qs.set('lang', locale);
  const qStr = qs.toString();
  await w.loadURL(qStr ? `suku://app/index.html?${qStr}` : 'suku://app/index.html');
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  // Headless Linux test runs have no keyring; the encrypted-key code path is then exercised with Chromium's
  // built-in key. Never on Windows (DPAPI) and never outside the E2E harness.
  if (process.env.SUKU_E2E && process.platform === 'linux') (safeStorage as any).setUsePlainTextEncryption?.(true);
  const userData = app.getPath('userData');
  const paths: Paths = {
    userData,
    db: path.join(userData, 'suku.db'),
    thumbs: path.join(userData, 'thumbs'),
    oplogs: path.join(userData, '整理记录'),
    backups: path.join(userData, 'backups'),
    wasm: path.join(__dirname, 'sql-wasm.wasm'),
    content: path.join(userData, 'content.db'),
  };
  fs.mkdirSync(userData, { recursive: true });
  const store = await Store.open(paths.db, paths.wasm);
  const emit = (evt: Record<string, unknown>) => {
    if (win && !win.isDestroyed()) win.webContents.send('suku:event', evt);
    scheduleTrayRefresh();
  };
  const reopen = async (bytes: Uint8Array) => {
    api!.store.close();
    fs.writeFileSync(paths.db, bytes);
    return Store.open(paths.db, paths.wasm);
  };
  const content = await ContentIndex.open(paths.content, paths.wasm);
  api = new Api(store, paths, emit, reopen, content);
  const hooks: EntryHooks = {
    ensureOcr,
    notify: (title, body) => {
      emit({ type: 'notified', title, body });
      notify(title, body);
    },
    // v0.4: the AI API key is encrypted by the operating system (DPAPI on Windows).
    crypt: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    },
    themeChanged: applyWindowTheme,
    configChanged: (cfg) => {
      const loc = normalizeLocale(cfg.locale);
      quickSearch?.setLocale(loc);
      if (win && !win.isDestroyed()) win.setTitle(loc === 'en' ? 'Bureau · Local Asset & Admin Workspace' : '文枢 · Bureau');
      applyQuickShortcut(cfg);
      refreshTray();
    },
    quickSearchShow: () => {
      void quickSearch?.show();
    },
    quickSearchHide: () => {
      quickSearch?.hide();
    },
    quickSearchToggle: () => {
      void quickSearch?.toggle();
    },
    quickSearchStatus: () => ({ ...shortcutState }),
    quickSearchOpenKb: (entryId: number) => {
      quickSearch?.hide();
      void showMainWindow({ type: 'navigate', view: 'knowledge', entryId });
    },
    quickSearchOpenFileInApp: (fileId: number, fileName?: string) => {
      quickSearch?.hide();
      void showMainWindow({ type: 'navigate', view: 'file', fileId, fileName });
    },
    shellMenuStatus: () => {
      if (process.env.SUKU_E2E && process.env.SUKU_E2E_REAL_REG !== '1') {
        return { supported: process.platform === 'win32', enabled: e2eShellMenuEnabled, command: '' };
      }
      return queryShellMenu();
    },
    setShellMenuEnabled: (enabled: boolean) => {
      if (process.env.SUKU_E2E && process.env.SUKU_E2E_REAL_REG !== '1') {
        if (process.platform !== 'win32') return { supported: false, enabled: false, command: '', error: '仅支持 Windows 资源管理器右键菜单' };
        e2eShellMenuEnabled = enabled;
        return { supported: true, enabled, command: enabled ? `"${process.execPath}" --inbox "%1"` : '' };
      }
      return setShellMenuEnabled(enabled, {
        exePath: process.execPath,
        appPath: app.isPackaged ? undefined : app.getAppPath(),
      });
    },
    loginItemStatus: (): LoginItemStatus => {
      const supported = process.platform === 'win32' || process.platform === 'darwin';
      if (!supported) return { supported: false, enabled: false };
      if (process.env.SUKU_E2E) return { supported: true, enabled: e2eLoginItemEnabled };
      try {
        const s = app.getLoginItemSettings();
        return { supported: true, enabled: Boolean(s.openAtLogin) };
      } catch (e: any) {
        return { supported: true, enabled: false, error: e?.message ?? String(e) };
      }
    },
    setLoginItemEnabled: (enabled: boolean): LoginItemStatus => {
      const supported = process.platform === 'win32' || process.platform === 'darwin';
      if (!supported) return { supported: false, enabled: false, error: 'Unsupported platform' };
      if (process.env.SUKU_E2E) {
        e2eLoginItemEnabled = enabled;
        return { supported: true, enabled: e2eLoginItemEnabled };
      }
      try {
        app.setLoginItemSettings({
          openAtLogin: enabled,
          path: process.execPath,
          args: app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden'],
        });
        return { supported: true, enabled: Boolean(app.getLoginItemSettings().openAtLogin) };
      } catch (e: any) {
        return { supported: true, enabled: false, error: e?.message ?? String(e) };
      }
    },
    trayRefresh: () => scheduleTrayRefresh(),
  };
  api.hooks = hooks;
  registerProtocol(paths);

  const methods = new Set(
    Object.getOwnPropertyNames(Api.prototype).filter((n) => n !== 'constructor' && !['startAll', 'stopAll', 'checkOnline', 'maybeAutoBackup', 'attachContent', 'afterScan', 'onContentIndexed', 'docLoop', 'pendingSql', 'clearClipboardOnQuit', 'vaultIdleCheck', 'watchRoot', 'unwatchRoot', 'applyChanges', 'aiConfig', 'aiKeys', 'aiChat', 'draftFiles'].includes(n)),
  );
  ipcMain.handle('suku:call', async (_e, method: string, ...args: unknown[]) => {
    if (!methods.has(method)) throw new Error(`unknown method ${method}`);
    return (api as any)[method](...args);
  });
  ipcMain.on('suku:drag', (e, ids: number[]) => {
    const files = ids.map((id) => api!.store.getFile(id)).filter((f) => f && fs.existsSync(f.path)).map((f) => f!.path);
    if (!files.length) return;
    const thumb = path.join(paths.thumbs, `${ids[0]}.jpg`);
    let icon = fs.existsSync(thumb) ? nativeImage.createFromPath(thumb).resize({ width: 96 }) : nativeImage.createEmpty();
    if (icon.isEmpty()) icon = nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKElEQVR42mNkYPhfz0AEYBxVSF+FjP8Z/jMwMDAwMjAwMjIyMjIyMgAAWjoEEW1qZeAAAAAASUVORK5CYII=');
    e.sender.startDrag({ file: files[0], files, icon });
  });

  const initTheme = store.getConfig().theme ?? 'standard';
  const initLocale = normalizeLocale(store.getConfig().locale);
  quickSearch = new QuickSearchController(initTheme, initLocale);
  setupTray();
  applyQuickShortcut(store.getConfig());

  const startHidden = !process.env.SUKU_E2E && process.argv.includes('--hidden');
  await createWindow(initTheme, initLocale, !startHidden);
  // Pre-warm hidden quick search bar after main window loads so global shortcut responds in <1s.
  quickSearch.ensure();

  // Cold start `--inbox <path>`: index into inbox without moving or renaming the original file.
  const coldInbox = parseInboxArgs(process.argv);
  if (coldInbox.length) {
    await handleInboxPaths(coldInbox, false);
  }

  void api.startAll();
  setInterval(() => void api?.checkOnline(), 30_000);
  setTimeout(() => api?.maybeAutoBackup(), 60_000);
  setInterval(() => api?.maybeAutoBackup(), 3600_000);

  // v0.2: reminders + date rules on start and once a day while running.
  let lastDaily = '';
  const daily = () => {
    lastDaily = ymd();
    try {
      api?.dailyCheck(true);
      refreshTray();
    } catch {
      /* reported in the app */
    }
  };
  setTimeout(daily, process.env.SUKU_E2E ? 1500 : 8000);
  setInterval(() => {
    if (ymd() !== lastDaily) daily();
  }, 10 * 60_000);
  setTimeout(() => api?.kickContent(), 5000);
  // Password vault: lock when idle, on screen lock and on sleep.
  setInterval(() => api?.vaultIdleCheck(), 15_000);
  powerMonitor.on('lock-screen', () => api?.vaultLock(true));
  powerMonitor.on('suspend', () => api?.vaultLock(true));

  app.on('second-instance', (_event, commandLine) => {
    const inboxPaths = parseInboxArgs(commandLine);
    if (inboxPaths.length) {
      void handleInboxPaths(inboxPaths, true).then((n) => {
        if (n > 0 && win && !win.isDestroyed() && win.isVisible()) {
          win.webContents.send('suku:event', { type: 'navigate', view: 'inbox' });
        }
      });
      return;
    }
    void showMainWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  quickSearch?.destroy();
  try {
    api?.clearClipboardOnQuit();
    api?.vault.lock();
    api?.content?.close();
  } catch {
    /* ignore */
  }
  try {
    api?.store.save();
  } catch {
    /* ignore */
  }
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  quickSearch?.destroy();
  if (tray && !tray.isDestroyed()) tray.destroy();
  tray = null;
});

app.on('window-all-closed', async () => {
  if (ocrWin && !ocrWin.isDestroyed()) ocrWin.destroy();
  if (isQuitting || process.env.SUKU_E2E || !tray) {
    globalShortcut.unregisterAll();
    quickSearch?.destroy();
    if (tray && !tray.isDestroyed()) tray.destroy();
    tray = null;
    await api?.stopAll();
    api?.store.save();
    app.quit();
  }
});
