import { execFileSync } from 'node:child_process';

export const SHELL_MENU_KEY = 'HKCU\\Software\\Classes\\*\\shell\\SukuInbox';
export const SHELL_MENU_CMD_KEY = `${SHELL_MENU_KEY}\\command`;
export const SHELL_MENU_LABEL = '收进素库';

export interface ShellMenuStatus {
  supported: boolean;
  enabled: boolean;
  command: string;
  error?: string;
}

export interface RegExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code?: number;
}

export type RegRunner = (args: string[]) => RegExecResult;

export interface ShellMenuOptions {
  platform?: NodeJS.Platform;
  exePath?: string;
  appPath?: string;
  runner?: RegRunner;
}

/** Pure parser for `--inbox <path>` and `--inbox=<path>` command-line arguments. */
export function parseInboxArgs(argv: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const clean = raw.trim().replace(/^"(.*)"$/, '$1').trim();
    if (!clean || clean.startsWith('--')) return;
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] ?? '');
    if (arg === '--inbox') {
      if (i + 1 < argv.length) {
        const next = String(argv[i + 1] ?? '');
        if (!next.startsWith('--')) {
          push(next);
          i++;
        }
      }
      continue;
    }
    if (arg.startsWith('--inbox=')) {
      push(arg.slice('--inbox='.length));
    }
  }
  return out;
}

/** Build the command stored under HKCU\Software\Classes\*\shell\SukuInbox\command. */
export function buildShellMenuCommand(exePath: string, appPath?: string): string {
  const exe = exePath.trim();
  if (appPath && appPath.trim()) {
    return `"${exe}" "${appPath.trim()}" --inbox "%1"`;
  }
  return `"${exe}" --inbox "%1"`;
}

/** Build the reg.exe argument lists required to register the Explorer context menu under HKCU. */
export function buildRegAddArgs(exePath: string, appPath?: string): string[][] {
  const cmd = buildShellMenuCommand(exePath, appPath);
  return [
    ['add', SHELL_MENU_KEY, '/ve', '/t', 'REG_SZ', '/d', SHELL_MENU_LABEL, '/f'],
    ['add', SHELL_MENU_KEY, '/v', 'Icon', '/t', 'REG_SZ', '/d', `${exePath.trim()},0`, '/f'],
    ['add', SHELL_MENU_CMD_KEY, '/ve', '/t', 'REG_SZ', '/d', cmd, '/f'],
  ];
}

export function buildRegDeleteArgs(): string[] {
  return ['delete', SHELL_MENU_KEY, '/f'];
}

export function buildRegQueryArgs(): string[] {
  return ['query', SHELL_MENU_CMD_KEY, '/ve'];
}

/** Parse `reg.exe query` stdout for the `(Default)` REG_SZ command string. */
export function parseRegQueryOutput(stdout: string): { exists: boolean; command: string } {
  const lines = stdout.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const m = /REG_(?:SZ|EXPAND_SZ)\s+(.+)$/i.exec(line);
    if (m) {
      return { exists: true, command: m[1].trim() };
    }
  }
  return { exists: false, command: '' };
}

export function defaultRegRunner(args: string[]): RegExecResult {
  try {
    const stdout = execFileSync('reg.exe', args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, stdout: stdout ?? '', stderr: '', code: 0 };
  } catch (e: any) {
    return {
      ok: false,
      stdout: String(e?.stdout ?? ''),
      stderr: String(e?.stderr ?? e?.message ?? ''),
      code: typeof e?.status === 'number' ? e.status : 1,
    };
  }
}

export function queryShellMenu(opts: ShellMenuOptions = {}): ShellMenuStatus {
  const platform = opts.platform ?? process.platform;
  if (platform !== 'win32') return { supported: false, enabled: false, command: '' };
  const runner = opts.runner ?? defaultRegRunner;
  const res = runner(buildRegQueryArgs());
  if (!res.ok) return { supported: true, enabled: false, command: '' };
  const parsed = parseRegQueryOutput(res.stdout);
  const enabled = parsed.exists && parsed.command.includes('--inbox');
  return { supported: true, enabled, command: parsed.command };
}

export function enableShellMenu(opts: ShellMenuOptions = {}): ShellMenuStatus {
  const platform = opts.platform ?? process.platform;
  if (platform !== 'win32') {
    return { supported: false, enabled: false, command: '', error: '仅支持 Windows 资源管理器右键菜单' };
  }
  const exePath = opts.exePath ?? process.execPath;
  const runner = opts.runner ?? defaultRegRunner;
  const calls = buildRegAddArgs(exePath, opts.appPath);
  for (const args of calls) {
    const res = runner(args);
    if (!res.ok) {
      return {
        supported: true,
        enabled: false,
        command: '',
        error: res.stderr.trim() || '写入注册表失败',
      };
    }
  }
  return {
    supported: true,
    enabled: true,
    command: buildShellMenuCommand(exePath, opts.appPath),
  };
}

export function disableShellMenu(opts: ShellMenuOptions = {}): ShellMenuStatus {
  const platform = opts.platform ?? process.platform;
  if (platform !== 'win32') {
    return { supported: false, enabled: false, command: '', error: '仅支持 Windows 资源管理器右键菜单' };
  }
  const runner = opts.runner ?? defaultRegRunner;
  const cur = queryShellMenu(opts);
  if (!cur.enabled && !cur.command) {
    return { supported: true, enabled: false, command: '' };
  }
  const res = runner(buildRegDeleteArgs());
  if (!res.ok) {
    // Re-check whether key is actually gone (reg delete returns 1 when key does not exist).
    const after = queryShellMenu(opts);
    if (!after.enabled) return { supported: true, enabled: false, command: '' };
    return {
      supported: true,
      enabled: after.enabled,
      command: after.command,
      error: res.stderr.trim() || '移除注册表项失败',
    };
  }
  return { supported: true, enabled: false, command: '' };
}

export function setShellMenuEnabled(enabled: boolean, opts: ShellMenuOptions = {}): ShellMenuStatus {
  return enabled ? enableShellMenu(opts) : disableShellMenu(opts);
}
