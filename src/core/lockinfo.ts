import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Which program holds a file open (shown when organizing skips a locked file).
 * Windows only: uses the Restart Manager API (rstrtmgr.dll) through PowerShell's Add-Type, so no native
 * module has to be shipped. Paths go in and names come out base64-encoded (UTF-8) to avoid any quoting or
 * console code-page problems with Chinese names. Everything else falls back to a plain hint.
 */

export interface LockHolder {
  pid: number;
  app: string;
  /** Restart Manager application type (1 main window, 2 other window, 3 service, 4 Explorer, 5 console, 1000 critical). */
  type: number;
}

export const FALLBACK_HINT = '无法确定是哪个程序占用（可关闭可能打开它的程序，如 Premiere、剪映、Excel、播放器后再整理）';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const unb64 = (s: string) => Buffer.from(s, 'base64').toString('utf8');

/** C# glue for RmStartSession / RmRegisterResources / RmGetList (Restart Manager, Windows Vista+). */
const CSHARP = `
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public static class SukuRm {
  [StructLayout(LayoutKind.Sequential)] struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
    public int ApplicationType; public uint AppStatus; public uint TSSessionId; [MarshalAs(UnmanagedType.Bool)] public bool bRestartable; }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint h, int f, string key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint h);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint h, uint nFiles, string[] files, uint nApps, RM_UNIQUE_PROCESS[] apps, uint nSvc, string[] svc);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint h, out uint needed, ref uint n, [In, Out] RM_PROCESS_INFO[] info, ref uint reasons);
  public static List<string> Who(string path) {
    var res = new List<string>(); uint h; string key = Guid.NewGuid().ToString();
    if (RmStartSession(out h, 0, key) != 0) return res;
    try {
      if (RmRegisterResources(h, 1, new string[] { path }, 0, null, 0, null) != 0) return res;
      uint needed = 0, n = 0, reasons = 0;
      int r = RmGetList(h, out needed, ref n, null, ref reasons);
      if (r == 234 && needed > 0) {
        var info = new RM_PROCESS_INFO[needed]; n = needed;
        if (RmGetList(h, out needed, ref n, info, ref reasons) == 0)
          for (int i = 0; i < n; i++) res.Add(info[i].Process.dwProcessId + "|" + info[i].ApplicationType + "|" + Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(info[i].strAppName ?? "")));
      }
    } finally { RmEndSession(h); }
    return res;
  }
}`;

/** PowerShell script that prints one line per holder: SUKU|<b64 path>|<pid>|<type>|<b64 app name>. */
export function buildRmScript(paths: string[]): string {
  const list = paths.map((p) => `'${b64(p)}'`).join(',');
  return [
    '$ErrorActionPreference = "Stop"',
    `Add-Type -TypeDefinition @'\n${CSHARP}\n'@`,
    `foreach ($e in @(${list})) {`,
    '  $p = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($e))',
    '  try { foreach ($l in [SukuRm]::Who($p)) { [Console]::Out.WriteLine("SUKU|" + $e + "|" + $l) } } catch { [Console]::Out.WriteLine("SUKUERR|" + $e) }',
    '}',
  ].join('\n');
}

/** Parse the script output into path → holders. Unknown lines are ignored. */
export function parseRmOutput(stdout: string): Map<string, LockHolder[]> {
  const out = new Map<string, LockHolder[]>();
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('SUKU|')) continue;
    const parts = line.split('|');
    if (parts.length < 5) continue;
    const [, pathB64, pid, type, appB64] = parts;
    let p: string;
    let app: string;
    try {
      p = unb64(pathB64);
      app = unb64(appB64).trim();
    } catch {
      continue;
    }
    const n = Number(pid);
    if (!p || !Number.isInteger(n) || n <= 0) continue;
    if (!out.has(p)) out.set(p, []);
    const list = out.get(p)!;
    if (!list.some((h) => h.pid === n)) list.push({ pid: n, app: app || `进程 ${n}`, type: Number(type) || 0 });
  }
  return out;
}

/** Human text for a skip reason. */
export function describeHolders(holders: LockHolder[] | undefined): string {
  if (!holders?.length) return FALLBACK_HINT;
  const names = holders.slice(0, 3).map((h) => `${h.app}（PID ${h.pid}）`);
  return `被 ${names.join('、')}${holders.length > 3 ? ` 等 ${holders.length} 个程序` : ''} 占用，关闭后再整理`;
}

/** Runs a PowerShell script and returns its stdout. */
export type RunScript = (script: string, timeoutMs: number) => Promise<string>;

/**
 * Default runner: the script (pure ASCII, paths are base64) is written to a temp .ps1 file and run with
 * -File, which handles multi-line here-strings reliably (unlike piping into -Command -).
 */
const defaultRun: RunScript = async (script, timeoutMs) => {
  const file = path.join(os.tmpdir(), `suku-rm-${process.pid}-${Date.now()}.ps1`);
  fs.writeFileSync(file, script, 'ascii');
  try {
    return await new Promise<string>((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        if (err && !stdout) reject(err);
        else resolve(String(stdout));
      });
    });
  } finally {
    fs.rmSync(file, { force: true });
  }
};

/** Look up holders for several files in one PowerShell run. Never throws; returns an empty map on failure. */
export async function whoLocks(paths: string[], opts: { platform?: string; run?: RunScript; timeoutMs?: number } = {}): Promise<Map<string, LockHolder[]>> {
  const platform = opts.platform ?? process.platform;
  if (platform !== 'win32' || !paths.length) return new Map();
  const unique = [...new Set(paths)].slice(0, 50);
  try {
    return parseRmOutput(await (opts.run ?? defaultRun)(buildRmScript(unique), opts.timeoutMs ?? 20000));
  } catch {
    return new Map();
  }
}

/** Skip reasons that mean "another program has the file open". */
export const LOCKED_REASON = /正在被其他程序使用/;

/** Rewrite lock-related skip reasons with the holder (or the fallback hint). */
export async function annotateLockedSkips<T extends { path: string; reason: string }>(skipped: T[], opts: Parameters<typeof whoLocks>[1] = {}): Promise<T[]> {
  const locked = skipped.filter((s) => LOCKED_REASON.test(s.reason));
  if (!locked.length) return skipped;
  const map = await whoLocks(locked.map((s) => s.path), opts);
  return skipped.map((s) => (LOCKED_REASON.test(s.reason) && !s.reason.includes('占用') ? { ...s, reason: `${s.reason}：${describeHolders(map.get(s.path))}` } : s));
}
