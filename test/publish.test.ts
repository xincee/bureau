import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/core/store';
import { scanRoot } from '../src/core/indexer';
import { calendarMonth, deletePublish, listPublish, platformLastPublished, savePublish, setPublishStatus, validatePublish } from '../src/core/publish';
import { makeTree, tmpDir, WASM } from './helpers';

describe('social publish records', () => {
  it('board columns, calendar month, file badges, status moves; history survives file removal', async () => {
    const root = path.join(tmpDir(), 'lib');
    fs.mkdirSync(root);
    makeTree(root, { '成品/旋压特写_9x16.mp4': 'a', '成品/海报.jpg': 'b' });
    const store = await Store.open(null, WASM);
    const r = store.addRoot(root, 'readonly');
    await scanRoot(store, r);
    const [video, poster] = ['旋压特写_9x16.mp4', '海报.jpg'].map((n) => store.query({ q: n })[0].id);

    const a = savePublish(store, { fileId: video, platform: 'TikTok', status: '待剪', date: '2026-12-08' });
    const b = savePublish(store, { fileId: video, platform: 'YouTube', status: '待发', date: '2026-12-10', account: 'Rayone Wheels' });
    savePublish(store, { fileId: poster, platform: 'Instagram', status: '已发', date: '2026-11-29', link: 'https://instagram.com/p/xyz' });
    savePublish(store, { fileId: poster, platform: 'Facebook', status: '待发' });

    expect(listPublish(store, { status: '待发' }).map((x) => x.platform)).toEqual(['YouTube', 'Facebook']);
    expect(listPublish(store, { fileId: video })).toHaveLength(2);
    expect(Object.keys(calendarMonth(store, '2026-12')).sort()).toEqual(['2026-12-08', '2026-12-10']);
    expect(calendarMonth(store, '2026-11')['2026-11-29'][0].fileName).toBe('海报.jpg');

    const row = store.getFile(video)!;
    expect(row.publish.map((p) => `${p.platform}:${p.status}`)).toEqual(['TikTok:待剪', 'YouTube:待发']);

    setPublishStatus(store, a.id, '待发', '2026-12-03');
    setPublishStatus(store, b.id, '已发', '2026-12-03');
    expect(listPublish(store, { status: '已发' }).map((x) => x.date).sort()).toEqual(['2026-11-29', '2026-12-10']);
    const noDate = savePublish(store, { fileId: video, platform: '抖音', status: '待发' });
    setPublishStatus(store, noDate.id, '已发', '2026-12-03');
    expect(listPublish(store, { platform: '抖音' })[0].date).toBe('2026-12-03');
    expect(platformLastPublished(store).map((p) => p.platform)).toEqual(['Instagram', '抖音', 'YouTube']);

    deletePublish(store, a.id);
    store.removeRoot(r.id);
    const left = listPublish(store);
    expect(left.length).toBe(4);
    expect(left.every((x) => x.fileId === null && x.fileName)).toBe(true);
  });

  it('validation', () => {
    expect(validatePublish({ fileId: 1, platform: '', status: '待发' })).toContain('请选择平台');
    expect(validatePublish({ fileId: 1, platform: 'TikTok', status: '已发' })).toContain('已发的记录请填写发布日期');
    expect(validatePublish({ fileId: 1, platform: 'TikTok', status: '待发', link: 'tiktok.com/x' })[0]).toMatch(/http/);
    expect(validatePublish({ fileId: 1, platform: 'TikTok', status: '发了' as any })).toContain('状态不正确');
    expect(validatePublish({ fileId: 1, platform: 'TikTok', status: '待发', date: '2026/12/1' })[0]).toMatch(/日期/);
  });
});
