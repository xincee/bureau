import { describe, it, expect } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { annotateLockedSkips, buildRmScript, describeHolders, FALLBACK_HINT, parseRmOutput, whoLocks } from '../src/core/lockinfo';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

describe('Restart Manager output parsing', () => {
  it('decodes paths and Chinese program names, de-duplicates pids, ignores noise', () => {
    const p1 = 'D:\\素材总库\\装车\\DJI_0042.MP4';
    const p2 = 'D:\\合同\\报价单.xlsx';
    const out = [
      'Windows PowerShell banner noise',
      `SUKU|${b64(p1)}|4120|1|${b64('Adobe Premiere Pro 2025')}`,
      `SUKU|${b64(p1)}|4120|1|${b64('Adobe Premiere Pro 2025')}`,
      `SUKU|${b64(p1)}|880|1|${b64('剪映专业版')}`,
      `SUKU|${b64(p2)}|77|1|${b64('Microsoft Excel')}\r`,
      `SUKU|${b64(p2)}|0|1|${b64('bad pid')}`,
      `SUKU|${b64(p2)}|abc|1|${b64('bad pid')}`,
      'SUKU|broken',
      `SUKUERR|${b64(p2)}`,
      '',
    ].join('\r\n');
    const m = parseRmOutput(out);
    expect([...m.keys()]).toEqual([p1, p2]);
    expect(m.get(p1)).toEqual([{ pid: 4120, app: 'Adobe Premiere Pro 2025', type: 1 }, { pid: 880, app: '剪映专业版', type: 1 }]);
    expect(m.get(p2)).toEqual([{ pid: 77, app: 'Microsoft Excel', type: 1 }]);
  });

  it('empty app names fall back to the pid', () => {
    const m = parseRmOutput(`SUKU|${b64('C:\\a.mp4')}|12|5|${b64('')}`);
    expect(m.get('C:\\a.mp4')![0].app).toBe('进程 12');
  });

  it('describes holders for the skip reason', () => {
    expect(describeHolders([{ pid: 4120, app: 'Adobe Premiere Pro', type: 1 }])).toBe('被 Adobe Premiere Pro（PID 4120） 占用，关闭后再整理');
    expect(describeHolders([])).toBe(FALLBACK_HINT);
    const many = [1, 2, 3, 4, 5].map((n) => ({ pid: n, app: `app${n}`, type: 1 }));
    expect(describeHolders(many)).toContain('等 5 个程序');
  });
});

describe('PowerShell script', () => {
  it('passes paths base64-encoded (no quoting issues) and uses the Restart Manager API', () => {
    const tricky = "D:\\客户's 文件\\a $b `c\".mp4";
    const s = buildRmScript([tricky]);
    expect(s).toContain(`'${b64(tricky)}'`);
    expect(s).not.toContain(tricky);
    expect(s).toContain('RmStartSession');
    expect(s).toContain('RmGetList');
    expect(s).toMatch(/Add-Type -TypeDefinition @'\n/);
    expect(s).toMatch(/\n'@/);
    // Pure ASCII so it can be written without a BOM for Windows PowerShell 5.1.
    expect(/^[\x00-\x7f]*$/.test(s)).toBe(true);
  });
});

describe('whoLocks / annotateLockedSkips', () => {
  it('is a no-op off Windows and never throws', async () => {
    expect((await whoLocks([path.join(os.tmpdir(), 'a')], { platform: 'linux' })).size).toBe(0);
    const failing = await whoLocks(['C:\\a'], { platform: 'win32', run: async () => { throw new Error('powershell missing'); } });
    expect(failing.size).toBe(0);
  });

  it('rewrites only lock-related reasons, with the holder or the fallback hint', async () => {
    const skipped = [
      { fileId: 1, path: 'C:\\a.mp4', reason: '文件正在被其他程序使用或为只读' },
      { fileId: 2, path: 'C:\\b.xlsx', reason: '文件正在被其他程序使用，已跳过' },
      { fileId: 3, path: 'C:\\c.pdf', reason: '缺少字段：对方' },
    ];
    let scriptSeen = '';
    const res = await annotateLockedSkips(skipped, {
      platform: 'win32',
      run: async (script) => {
        scriptSeen = script;
        return `SUKU|${b64('C:\\a.mp4')}|4120|1|${b64('Adobe Premiere Pro')}\n`;
      },
    });
    expect(scriptSeen).toContain(b64('C:\\a.mp4'));
    expect(scriptSeen).toContain(b64('C:\\b.xlsx'));
    expect(scriptSeen).not.toContain(b64('C:\\c.pdf'));
    expect(res[0].reason).toBe('文件正在被其他程序使用或为只读：被 Adobe Premiere Pro（PID 4120） 占用，关闭后再整理');
    expect(res[1].reason).toBe(`文件正在被其他程序使用，已跳过：${FALLBACK_HINT}`);
    expect(res[2].reason).toBe('缺少字段：对方');
    const linux = await annotateLockedSkips(skipped, { platform: 'linux' });
    expect(linux[0].reason).toContain(FALLBACK_HINT);
  });
});
