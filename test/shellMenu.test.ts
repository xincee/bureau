import { describe, it, expect } from 'vitest';
import {
  buildRegAddArgs,
  buildRegDeleteArgs,
  buildRegQueryArgs,
  buildShellMenuCommand,
  disableShellMenu,
  enableShellMenu,
  parseInboxArgs,
  parseRegQueryOutput,
  queryShellMenu,
  setShellMenuEnabled,
  SHELL_MENU_CMD_KEY,
  SHELL_MENU_KEY,
  SHELL_MENU_LABEL,
  type RegRunner,
} from '../src/main/shellMenu';

function createFakeRegistry(initial: Map<string, string> = new Map()) {
  const keys = new Map(initial);
  const calls: string[][] = [];
  const runner: RegRunner = (args) => {
    calls.push(args);
    const [op, key] = args;
    if (op === 'query') {
      const val = keys.get(key);
      if (val === undefined) return { ok: false, stdout: '', stderr: 'ERROR: The system was unable to find the specified registry key or value.', code: 1 };
      return { ok: true, stdout: `\r\n${key}\r\n    (默认)    REG_SZ    ${val}\r\n`, stderr: '', code: 0 };
    }
    if (op === 'add') {
      const valIdx = args.indexOf('/d');
      const data = valIdx >= 0 ? args[valIdx + 1] : '';
      const vIdx = args.indexOf('/v');
      const mapKey = vIdx >= 0 ? `${key}::${args[vIdx + 1]}` : key;
      keys.set(mapKey, data);
      return { ok: true, stdout: 'The operation completed successfully.', stderr: '', code: 0 };
    }
    if (op === 'delete') {
      let removed = false;
      for (const k of [...keys.keys()]) {
        if (k === key || k.startsWith(`${key}\\`) || k.startsWith(`${key}::`)) {
          keys.delete(k);
          removed = true;
        }
      }
      if (!removed) return { ok: false, stdout: '', stderr: 'ERROR: The system was unable to find the specified registry key or value.', code: 1 };
      return { ok: true, stdout: 'The operation completed successfully.', stderr: '', code: 0 };
    }
    return { ok: false, stdout: '', stderr: 'unknown op', code: 1 };
  };
  return { keys, calls, runner };
}

describe('shellMenu pure helpers', () => {
  it('parses --inbox arguments cleanly (space, equals, quoted, deduplicated)', () => {
    expect(parseInboxArgs(['素库.exe', '--inbox', 'D:\\资料\\合同.pdf'])).toEqual(['D:\\资料\\合同.pdf']);
    expect(parseInboxArgs(['electron.exe', '.', '--inbox=C:\\Users\\demo\\a b.png'])).toEqual(['C:\\Users\\demo\\a b.png']);
    expect(parseInboxArgs(['素库.exe', '--inbox', '"D:\\a\\b.txt"', '--inbox', 'D:\\a\\b.txt', '--other', 'x'])).toEqual(['D:\\a\\b.txt']);
    expect(parseInboxArgs(['素库.exe', '--inbox', '--second'])).toEqual([]);
    expect(parseInboxArgs(['素库.exe', '--inbox'])).toEqual([]);
  });

  it('builds exact HKCU reg.exe commands without touching real registry', () => {
    expect(buildShellMenuCommand('C:\\Program Files\\Suku\\素库.exe')).toBe('"C:\\Program Files\\Suku\\素库.exe" --inbox "%1"');
    expect(buildShellMenuCommand('C:\\electron.exe', 'D:\\suku')).toBe('"C:\\electron.exe" "D:\\suku" --inbox "%1"');
    const addArgs = buildRegAddArgs('D:\\素库\\素库.exe');
    expect(addArgs).toHaveLength(3);
    expect(addArgs[0]).toEqual(['add', SHELL_MENU_KEY, '/ve', '/t', 'REG_SZ', '/d', SHELL_MENU_LABEL, '/f']);
    expect(addArgs[2]).toEqual(['add', SHELL_MENU_CMD_KEY, '/ve', '/t', 'REG_SZ', '/d', '"D:\\素库\\素库.exe" --inbox "%1"', '/f']);
    expect(buildRegQueryArgs()).toEqual(['query', SHELL_MENU_CMD_KEY, '/ve']);
    expect(buildRegDeleteArgs()).toEqual(['delete', SHELL_MENU_KEY, '/f']);
  });

  it('parses reg query stdout in both English and Chinese Windows locales', () => {
    const zh = '\r\nHKEY_CURRENT_USER\\Software\\Classes\\*\\shell\\SukuInbox\\command\r\n    (默认)    REG_SZ    "D:\\素库.exe" --inbox "%1"\r\n';
    const en = '\r\nHKEY_CURRENT_USER\\Software\\Classes\\*\\shell\\SukuInbox\\command\r\n    (Default)    REG_SZ    "D:\\素库.exe" --inbox "%1"\r\n';
    expect(parseRegQueryOutput(zh)).toEqual({ exists: true, command: '"D:\\素库.exe" --inbox "%1"' });
    expect(parseRegQueryOutput(en)).toEqual({ exists: true, command: '"D:\\素库.exe" --inbox "%1"' });
    expect(parseRegQueryOutput('')).toEqual({ exists: false, command: '' });
  });
});

describe('shellMenu reg.exe runner integration (mocked)', () => {
  it('queries, enables, and disables HKCU shell menu using injected runner only', () => {
    const reg = createFakeRegistry();
    expect(queryShellMenu({ platform: 'win32', runner: reg.runner })).toEqual({
      supported: true,
      enabled: false,
      command: '',
    });

    const on = enableShellMenu({ platform: 'win32', exePath: 'D:\\App\\素库.exe', runner: reg.runner });
    expect(on.supported).toBe(true);
    expect(on.enabled).toBe(true);
    expect(on.command).toBe('"D:\\App\\素库.exe" --inbox "%1"');
    expect(reg.keys.get(SHELL_MENU_KEY)).toBe('收进素库');
    expect(reg.keys.get(SHELL_MENU_CMD_KEY)).toBe('"D:\\App\\素库.exe" --inbox "%1"');

    const queried = queryShellMenu({ platform: 'win32', runner: reg.runner });
    expect(queried).toEqual({ supported: true, enabled: true, command: '"D:\\App\\素库.exe" --inbox "%1"' });

    const off = setShellMenuEnabled(false, { platform: 'win32', runner: reg.runner });
    expect(off).toEqual({ supported: true, enabled: false, command: '' });
    expect(reg.keys.size).toBe(0);

    // Idempotent disable when already absent.
    expect(disableShellMenu({ platform: 'win32', runner: reg.runner })).toEqual({ supported: true, enabled: false, command: '' });
  });

  it('reports unsupported cleanly on non-Windows platforms without calling reg.exe', () => {
    const reg = createFakeRegistry();
    expect(queryShellMenu({ platform: 'linux', runner: reg.runner })).toEqual({ supported: false, enabled: false, command: '' });
    expect(enableShellMenu({ platform: 'linux', runner: reg.runner }).supported).toBe(false);
    expect(reg.calls).toHaveLength(0);
  });
});
