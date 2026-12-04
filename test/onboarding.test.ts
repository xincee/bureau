import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ONBOARDING_TEMPLATES,
  applyOnboarding,
  getQuickFolders,
  guessOwner,
  previewOnboarding,
} from '../src/core/onboarding';
import { Store } from '../src/core/store';
import { dirs, listing, makeTree, tmpDir, WASM } from './helpers';

describe('onboarding wizard', () => {
  it('provides 3 built-in templates and quick-folder presets', () => {
    expect(ONBOARDING_TEMPLATES).toHaveLength(3);
    expect(ONBOARDING_TEMPLATES.map((t) => t.id)).toEqual(['office', 'product', 'general']);
    for (const t of ONBOARDING_TEMPLATES) {
      expect(t.name.length).toBeGreaterThan(0);
      expect(t.categories.length).toBeGreaterThanOrEqual(4);
      expect(t.categoryRules.length).toBeGreaterThanOrEqual(4);
    }

    const base = tmpDir('suku-quick-');
    const desktop = path.join(base, 'Desktop');
    const downloads = path.join(base, 'Downloads');
    const documents = path.join(base, 'Documents');
    fs.mkdirSync(desktop);
    fs.mkdirSync(downloads);

    const quick = getQuickFolders((id) => ({ desktop, downloads, documents }[id]));
    expect(quick).toHaveLength(3);
    expect(quick.find((q) => q.id === 'desktop')?.exists).toBe(true);
    expect(quick.find((q) => q.id === 'downloads')?.exists).toBe(true);
    expect(quick.find((q) => q.id === 'documents')?.exists).toBe(false);
  });

  it('guesses ownership conservatively into company / personal / unset', () => {
    expect(guessOwner('客户资料/沙特合同.pdf', '沙特合同.pdf', '合同单据').owner).toBe('company');
    expect(guessOwner('家庭相册/云南旅游.jpg', '云南旅游.jpg', '图片截图').owner).toBe('personal');
    expect(guessOwner('临时/notes.bin', 'notes.bin', null).owner).toBe('unset');
    expect(guessOwner('个人项目/公司发票.pdf', '公司发票.pdf', '合同单据').owner).toBe('unset');
  });

  it('previews and applies index-only onboarding without ever moving or renaming any original file', async () => {
    const dirA = tmpDir('suku-onb-a-');
    const dirB = tmpDir('suku-onb-b-');

    makeTree(dirA, {
      '客户项目/2026年度销售合同.pdf': 'contract-same-bytes-123456',
      '客户项目/Q4预算明细表.xlsx': 'xlsx-bytes',
      '会议纪要/周会总结.docx': 'docx-bytes',
      '杂项/unknown_blob.xyz': 'opaque-binary-data',
    });
    makeTree(dirB, {
      '个人照片/海边旅游.jpg': 'photo-bytes',
      '下载副本/2026年度销售合同_副本.pdf': 'contract-same-bytes-123456',
    });

    const beforeFilesA = listing(dirA);
    const beforeDirsA = dirs(dirA);
    const beforeFilesB = listing(dirB);
    const beforeDirsB = dirs(dirB);

    // Step 2 -> 3 preview (purely read-only).
    const preview = await previewOnboarding([dirA, dirB], 'office');
    expect(preview.totalFiles).toBe(6);
    expect(preview.duplicateGroups).toBe(1);
    expect(preview.duplicateFiles).toBe(1);
    expect(preview.uncategorized).toBe(1);
    expect(preview.owners.company).toBeGreaterThanOrEqual(3);
    expect(preview.owners.personal).toBeGreaterThanOrEqual(1);
    expect(preview.unsettled).toBeGreaterThanOrEqual(1);

    // Assert zero filesystem mutations after preview.
    expect(listing(dirA)).toEqual(beforeFilesA);
    expect(dirs(dirA)).toEqual(beforeDirsA);
    expect(listing(dirB)).toEqual(beforeFilesB);
    expect(dirs(dirB)).toEqual(beforeDirsB);

    // Step 3 confirm (builds index in readonly mode only).
    const store = await Store.open(null, WASM);
    const result = await applyOnboarding(store, [dirA, dirB], 'office', 'off');

    expect(result.indexedFiles).toBe(6);
    expect(result.addedRoots).toHaveLength(2);
    expect(result.addedRoots.every((r) => r.mode === 'readonly')).toBe(true);
    expect(result.duplicateGroups).toBe(1);
    expect(result.uncategorized).toBe(1);
    expect(result.unsettled).toBeGreaterThanOrEqual(1);

    const cfg = store.getConfig();
    expect(cfg.onboardingCompleted).toBe(true);
    expect(cfg.onboardingTemplate).toBe('office');

    const counts = store.counts();
    expect(counts.all).toBe(6);
    expect(counts.uncategorized).toBe(1);
    expect(counts.dupes).toBe(1);
    expect(store.getKv('onboarding_owner_guesses')).toBeTruthy();

    // Critical assertion: original files on disk are completely untouched (not moved, renamed, or altered).
    expect(listing(dirA)).toEqual(beforeFilesA);
    expect(dirs(dirA)).toEqual(beforeDirsA);
    expect(listing(dirB)).toEqual(beforeFilesB);
    expect(dirs(dirB)).toEqual(beforeDirsB);

    // Re-applying with an overlapping child folder should not fail or duplicate roots.
    const nestedChild = path.join(dirA, '客户项目');
    const rerun = await applyOnboarding(store, [dirA, nestedChild], 'product', 'off');
    expect(rerun.indexedFiles).toBe(4);
    expect(store.listRoots()).toHaveLength(2);
    expect(listing(dirA)).toEqual(beforeFilesA);
    expect(dirs(dirA)).toEqual(beforeDirsA);

    store.close();
  });
});
