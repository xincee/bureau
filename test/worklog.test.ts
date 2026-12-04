import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanRoot } from '../src/core/indexer';
import { applyOnboarding } from '../src/core/onboarding';
import { Store } from '../src/core/store';
import { buildWeeklyReportMarkdown, buildWorkLog, projectOfFile } from '../src/core/worklog';
import { makeTree, tmpDir, WASM } from './helpers';

describe('worklog', () => {
  it('extracts project name from top-level subdir, root label, or external path parent', () => {
    expect(projectOfFile('工作区', '项目A/文档/需求.docx')).toBe('项目A');
    expect(projectOfFile('工作区', '项目B\\预算.xlsx')).toBe('项目B');
    expect(projectOfFile('客户资料', '报价单.pdf')).toBe('客户资料');
    expect(projectOfFile('外部收件箱', '../../Users/Demo/Desktop/报价.pdf', 'C:\\Users\\Demo\\Desktop\\报价.pdf')).toBe('Desktop');
  });

  it('aggregates created, modified, and received files across today / week / month', async () => {
    const dir = tmpDir('suku-worklog-');
    // Reference point: 2026-11-18 (Wednesday) 15:00 local time.
    const now = new Date(2026, 10, 18, 15, 0, 0).getTime();

    makeTree(dir, {
      '项目Alpha/需求说明书.docx': { content: 'v1', mtime: '2026-11-18T09:30:00' },
      '项目Alpha/周一下发文件.pdf': { content: 'mon', mtime: '2026-11-16T11:00:00' },
      '项目Beta/月初方案.pptx': { content: 'early-nov', mtime: '2026-11-03T14:00:00' },
      '项目Beta/上月归档.txt': { content: 'oct', mtime: '2026-10-10T10:00:00' },
      '合同汇总.xlsx': { content: 'root-level', mtime: '2026-11-18T10:15:00' },
    });

    const store = await Store.open(null, WASM);
    const root = store.addRoot(dir, 'readonly', '工作盘');
    // Align root addedAt with reference day so initial scan doesn't misclassify historical mtimes as received today.
    store.run('UPDATE roots SET added_at = ? WHERE id = ?', [now - 3600_000, root.id]);
    await scanRoot(store, store.getRoot(root.id)!);

    // Align added_at of seeded files to their mtime for deterministic created vs modified test.
    for (const r of store.all<{ id: number; mtime: number }>('SELECT id, mtime FROM files')) {
      store.run('UPDATE files SET added_at = ? WHERE id = ?', [Number(r.mtime), Number(r.id)]);
    }

    // Simulate a file modified later today after it was indexed earlier.
    const modTarget = path.join(dir, '项目Alpha', '需求说明书.docx');
    fs.writeFileSync(modTarget, 'v2 updated content');
    const modTime = new Date(2026, 10, 18, 14, 20, 0);
    fs.utimesSync(modTarget, modTime, modTime);
    await scanRoot(store, store.getRoot(root.id)!);

    // Simulate a file received today via context menu (older original mtime, received at `now`).
    store.run(
      `INSERT INTO files (root_id, path, rel_path, name, ext, kind, size, mtime, category, status, inbox_reason, original_name, added_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'inbox', '右键收进素库', ?, ?)`,
      [
        root.id,
        path.join(dir, '项目Gamma', '客户确认函.pdf'),
        '项目Gamma/客户确认函.pdf',
        '客户确认函.pdf',
        'pdf',
        'doc',
        2048,
        new Date(2026, 9, 20, 12, 0, 0).getTime(),
        '合同单据',
        '客户确认函.pdf',
        now - 1000,
      ],
    );

    const todayLog = buildWorkLog(store, { range: 'today', now });
    expect(todayLog.fromDate).toBe('2026-11-18');
    expect(todayLog.totalFiles).toBe(3);
    expect(todayLog.counts).toEqual({ created: 1, modified: 1, received: 1 });
    expect(todayLog.days).toHaveLength(1);
    expect(todayLog.days[0].projects.map((p) => p.project).sort()).toEqual(['工作盘', '项目Alpha', '项目Gamma']);

    const weekLog = buildWorkLog(store, { range: 'week', now });
    expect(weekLog.fromDate).toBe('2026-11-16');
    expect(weekLog.toDate).toBe('2026-11-22');
    expect(weekLog.totalFiles).toBe(4);
    expect(weekLog.days.map((d) => d.date)).toEqual(['2026-11-18', '2026-11-16']);

    const monthLog = buildWorkLog(store, { range: 'month', now });
    expect(monthLog.fromDate).toBe('2026-11-01');
    expect(monthLog.toDate).toBe('2026-11-30');
    expect(monthLog.totalFiles).toBe(5);
    expect(monthLog.days.some((d) => d.date === '2026-10-10')).toBe(false);

    const alphaOnly = buildWorkLog(store, { range: 'week', project: '项目Alpha', now });
    expect(alphaOnly.totalFiles).toBe(2);
    expect(alphaOnly.availableProjects).toContain('项目Gamma');
    expect(alphaOnly.projects).toHaveLength(1);
    expect(alphaOnly.projects[0].project).toBe('项目Alpha');

    store.close();
  });

  it('generates readable weekly Markdown report and exports cleanly to disk', async () => {
    const dir = tmpDir('suku-worklog-md-');
    const outDir = tmpDir('suku-worklog-out-');
    const now = new Date(2026, 10, 18, 15, 0, 0).getTime();

    makeTree(dir, {
      '新品发布会/主视觉海报.png': { content: 'png-bytes', mtime: '2026-11-18T11:05:00' },
      '新品发布会/供应商合同.pdf': { content: 'pdf-bytes', mtime: '2026-11-17T16:40:00' },
    });

    const store = await Store.open(null, WASM);
    const root = store.addRoot(dir, 'readonly', '市场部');
    store.run('UPDATE roots SET added_at = ? WHERE id = ?', [now - 7200_000, root.id]);
    await scanRoot(store, store.getRoot(root.id)!);
    for (const r of store.all<{ id: number; mtime: number }>('SELECT id, mtime FROM files')) {
      store.run('UPDATE files SET added_at = ? WHERE id = ?', [Number(r.mtime), Number(r.id)]);
    }
    const f = store.getFileByPath(path.join(dir, '新品发布会', '供应商合同.pdf'))!;
    store.setCategory([f.id], '合同单据');
    store.setNote(f.id, '已完成法务复核');

    const res = buildWorkLog(store, { range: 'week', now });
    const md = buildWeeklyReportMarkdown(res);
    const outFile = path.join(outDir, '本周做了什么.md');
    fs.writeFileSync(outFile, md, 'utf8');
    const readBack = fs.readFileSync(outFile, 'utf8');

    expect(readBack).toContain('# 本周做了什么（2026-11-16 ~ 2026-11-22）');
    expect(readBack).toContain('## 按项目汇总');
    expect(readBack).toContain('## 按日时间线');
    expect(readBack).toContain('新品发布会');
    expect(readBack).toContain('供应商合同.pdf');
    expect(readBack).toContain('已完成法务复核');
    expect(readBack).toContain('主视觉海报.png');

    // Empty report should also be readable without crashing.
    const emptyMd = buildWeeklyReportMarkdown(buildWorkLog(store, { range: 'today', now: new Date(2026, 0, 1).getTime() }));
    expect(emptyMd).toContain('暂未记录到新建、修改或收到的文件');

    store.close();
  });

  it('does not misclassify historical files scanned during multi-root onboarding as received today', async () => {
    const dirA = tmpDir('suku-onb-wl-a-');
    const dirB = tmpDir('suku-onb-wl-b-');
    makeTree(dirA, { '旧项目/照片A.jpg': { content: 'a', mtime: '2026-05-15T10:00:00' } });
    makeTree(dirB, { '旧项目/照片B.jpg': { content: 'b', mtime: '2026-05-16T10:00:00' } });

    const store = await Store.open(null, WASM);
    await applyOnboarding(store, [dirA, dirB], 'product', 'off');
    // Simulate a slow initial scan where rootA had an older added_at > 60s before scan finished.
    const roots = store.listRoots();
    expect(roots).toHaveLength(2);
    const todayLog = buildWorkLog(store, { range: 'today' });
    expect(todayLog.counts.received).toBe(0);
    expect(todayLog.totalFiles).toBe(0);
    store.close();
  });
});
