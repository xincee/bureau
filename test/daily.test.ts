import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { autoBackup } from '../src/core/backup';
import { buildDailySummary, formatBytes } from '../src/core/daily';
import { addReminder, ymd } from '../src/core/reminders';
import { scanRoot } from '../src/core/indexer';
import { Store } from '../src/core/store';
import { makeTree, tmpDir, WASM } from './helpers';

describe('daily summary', () => {
  it('counts today new files, upcoming/overdue reminders, disk free space, and backup hints', async () => {
    const dir = tmpDir('suku-daily-');
    const lib = path.join(dir, 'lib');
    const backups = path.join(dir, 'backups');
    fs.mkdirSync(lib, { recursive: true });
    const now = new Date('2026-12-04T10:30:00').getTime();
    const todayStr = ymd(now);
    const yesterday = new Date(now - 86_400_000).toISOString();

    makeTree(lib, {
      '合同/销售合同.pdf': { content: 'pdf', mtime: '2026-12-04T09:00:00' },
      '视频/DJI_001.MP4': { content: 'mp4', mtime: yesterday },
    });

    const store = await Store.open(null, WASM);
    const root = store.addRoot(lib, 'readonly');
    await scanRoot(store, root);

    // Force one file's added_at to today and the other to 3 days ago so we test date filtering accurately.
    const files = store.query({ allVersions: true });
    const pdf = files.find((f) => f.name === '销售合同.pdf')!;
    const mp4 = files.find((f) => f.name === 'DJI_001.MP4')!;
    store.run('UPDATE files SET added_at = ? WHERE id = ?', [now - 60_000, pdf.id]);
    store.run('UPDATE files SET added_at = ? WHERE id = ?', [now - 3 * 86_400_000, mp4.id]);

    // Add one overdue reminder and one active reminder due in 3 days.
    addReminder(store, { fileId: pdf.id, title: '销售合同续签', dueDate: '2026-12-07', remindDays: [7, 1] });
    addReminder(store, { fileId: null, title: '营业执照年检', dueDate: '2026-12-01', remindDays: [7, 1] });

    const sum1 = buildDailySummary(store, {
      now,
      backupsDir: backups,
      probePaths: [lib],
      statfs: () => ({ bsize: 4096, bavail: 10_000_000, blocks: 40_000_000 }),
    });

    expect(sum1.date).toBe(todayStr);
    expect(sum1.todayNewFiles).toBe(1);
    expect(sum1.inboxCount).toBe(2);
    expect(sum1.overdueReminders).toBe(1);
    expect(sum1.dueSoonReminders).toBe(1);
    expect(sum1.nearestReminder?.title).toBe('营业执照年检');
    expect(sum1.drives.length).toBeGreaterThanOrEqual(1);
    expect(sum1.primaryDrive).not.toBeNull();
    expect(sum1.primaryDrive!.free).toBe(40_960_000_000);
    expect(sum1.primaryDrive!.low).toBe(false);
    expect(sum1.backupNeedsAction).toBe(true);
    expect(sum1.backupHint).toContain('尚未备份');
    expect(sum1.sentence).toContain('今日新进 1 个文件');
    expect(sum1.sentence).toContain('已过期');
    expect(sum1.sentence).toContain('剩余');
    expect(sum1.sentence).toContain('尚未备份');
    expect(sum1.targetAction).toBe('reminders');

    // Now create a backup today and verify backup hint & low disk detection via real/mock statfs.
    autoBackup(backups, () => store.export(), '0.4.2', { now, force: true });
    const sum2 = buildDailySummary(store, {
      now,
      backupsDir: backups,
      probePaths: [lib],
      statfs: () => ({ bsize: 4096, bavail: 1_000_000, blocks: 40_000_000 }), // ~4.1 GB -> low
    });
    expect(sum2.backupNeedsAction).toBe(false);
    expect(sum2.backupStaleDays).toBe(0);
    expect(sum2.backupHint).toBe('今天已备份');
    expect(sum2.primaryDrive?.low).toBe(true);
    expect(sum2.sentence).toContain('空间偏紧');
    expect(sum2.sentence).toContain('今天已备份');
    store.close();
  });

  it('works with real fs.statfsSync and an empty store', async () => {
    const dir = tmpDir('suku-daily-real-');
    const store = await Store.open(null, WASM);
    const sum = buildDailySummary(store, { userDataDir: dir, probePaths: [dir] });
    expect(sum.todayNewFiles).toBe(0);
    expect(sum.inboxCount).toBe(0);
    expect(sum.drives.length).toBeGreaterThanOrEqual(1);
    expect(sum.drives[0].total).toBeGreaterThan(0);
    expect(sum.drives[0].free).toBeGreaterThan(0);
    expect(sum.sentence).toContain('今日暂无新文件');
    expect(formatBytes(1536)).toBe('1.5 KB');
    store.close();
  });
});
