import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, protocol, safeStorage, shell } from 'electron';
import { ContentIndex } from '../core/content';
import { ymd } from '../core/reminders';
import { Store } from '../core/store';
import { THEME_WINDOW_BG, type ThemeId } from '../core/theme';
import { Api, type Paths } from './api';

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv',
  mts: 'video/mp2t', m2ts: 'video/mp2t', '3gp': 'video/3gpp', woff2: 'font/woff2', json: 'application/json', wasm: 'application/wasm',
  mjs: 'text/javascript; charset=utf-8', gz: 'application/octet-stream', bcmap: 'application/octet-stream', pfb: 'application/octet-stream', txt: 'text/plain; charset=utf-8',
};

// Portable mode: a "素库数据" folder next to 素库.exe keeps all data beside the program.
const exeDir = path.dirname(app.getPath('exe'));
const portableDir = path.join(exeDir, '素库数据');
if (app.isPackaged && fs.existsSync(portableDir)) app.setPath('userData', portableDir);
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
const APP_ID = 'com.suku.desktop';
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

/** Hidden window that extracts PDF text / runs OCR at low process priority; closes itself when idle. */
function ensureOcr() {
  if (process.env.SUKU_NO_OCR) return;
  if (ocrWin && !ocrWin.isDestroyed()) return;
  ocrWin = new BrowserWindow({
    show: false,
    width: 480,
    height: 320,
    title: '素库 文字识别',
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
    const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', '素库.lnk');
    let ok = false;
    if (fs.existsSync(lnk)) {
      try {
        const cur = shell.readShortcutLink(lnk);
        ok = cur.target === process.execPath && cur.appUserModelId === APP_ID;
      } catch {
        ok = false;
      }
    }
    if (!ok) shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', { target: process.execPath, appUserModelId: APP_ID, description: '素库 素材资料库' });
  } catch {
    /* notifications may not show; the in-app reminder centre still works */
  }
}

function notify(title: string, body: string) {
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
}

async function createWindow(theme: ThemeId) {
  applyWindowTheme(theme);
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 680,
    title: '素库',
    backgroundColor: THEME_WINDOW_BG[theme],
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.once('ready-to-show', () => win?.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('suku://app/')) e.preventDefault();
  });
  // The page reads the theme from the address so the very first paint already has the right colours.
  await win.loadURL(theme === 'standard' ? 'suku://app/index.html' : `suku://app/index.html?theme=${theme}`);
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
  };
  const reopen = async (bytes: Uint8Array) => {
    api!.store.close();
    fs.writeFileSync(paths.db, bytes);
    return Store.open(paths.db, paths.wasm);
  };
  const content = await ContentIndex.open(paths.content, paths.wasm);
  api = new Api(store, paths, emit, reopen, content);
  api.hooks = {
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
  };
  registerProtocol(paths);

  const methods = new Set(
    Object.getOwnPropertyNames(Api.prototype).filter((n) => n !== 'constructor' && !['startAll', 'stopAll', 'checkOnline', 'maybeAutoBackup', 'attachContent', 'afterScan', 'docLoop', 'pendingSql', 'clearClipboardOnQuit', 'vaultIdleCheck', 'watchRoot', 'unwatchRoot', 'applyChanges', 'aiConfig', 'aiKeys', 'aiChat', 'draftFiles'].includes(n)),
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

  await createWindow(store.getConfig().theme ?? 'standard');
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
  win?.on('closed', () => {
    if (ocrWin && !ocrWin.isDestroyed()) ocrWin.destroy();
  });

  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
});

app.on('before-quit', () => {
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

app.on('window-all-closed', async () => {
  if (ocrWin && !ocrWin.isDestroyed()) ocrWin.destroy();
  await api?.stopAll();
  api?.store.save();
  app.quit();
});
