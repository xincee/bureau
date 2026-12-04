import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { planOrganize, DEFAULT_NAMING_RULES, HISTORY_DIR, type PlanFile, type PlanInput, type FsSnapshot } from '../src/core/organize';

const P = path.posix;
const ROOT = '/lib';
const t = (s: string) => new Date(s).getTime();

function file(id: number, rel: string, over: Partial<PlanFile> = {}): PlanFile {
  const name = P.basename(rel);
  return { id, path: P.join(ROOT, rel), name, size: 100 + id, mtime: t('2026-11-28T10:00:00'), category: '原始视频', originalName: name, fields: {}, ...over };
}

function input(files: PlanFile[], over: Partial<PlanInput> = {}, snap: Partial<FsSnapshot> = {}): PlanInput {
  const snapshot: FsSnapshot = {
    files: files.map((f) => f.path),
    dirs: [ROOT, ...new Set(files.map((f) => P.dirname(f.path)))],
    protectedDirs: [],
    officeLocked: [],
    ...snap,
  };
  return {
    root: { id: 1, path: ROOT, mode: 'managed' }, files, versionGroups: [], rules: DEFAULT_NAMING_RULES, requiredFields: {},
    snapshot, caseInsensitive: false, pathImpl: P, ...over,
  };
}

const rel = (p: string) => P.relative(ROOT, p);

describe('planOrganize', () => {
  it('builds folders and names from tokens with sequence numbers', () => {
    const files = [
      file(1, 'RY26-0832/装车/DJI_0042.MP4', { fields: { 工序: '装车', 客户: '沙特', 订单号: 'RY26-0832' } }),
      file(2, 'RY26-0832/装车/DJI_0043.MP4', { fields: { 工序: '装车', 客户: '沙特', 订单号: 'RY26-0832' }, mtime: t('2026-11-28T11:00:00') }),
    ];
    const plan = planOrganize(input(files));
    expect(plan.skipped).toEqual([]);
    expect(plan.moves.map((m) => rel(m.to))).toEqual([
      '01原始视频/2026-11/装车/沙特/20261128_装车_沙特_RY26-0832_01.mp4',
      '01原始视频/2026-11/装车/沙特/20261128_装车_沙特_RY26-0832_02.mp4',
    ]);
    expect(plan.dirsToCreate.map(rel)).toEqual(['01原始视频', '01原始视频/2026-11', '01原始视频/2026-11/装车', '01原始视频/2026-11/装车/沙特']);
  });

  it('keeps files with missing tokens / unconfirmed category / missing required fields out, with reasons', () => {
    const files = [
      file(1, 'a.mp4', { category: '社媒成品' }), // needs 平台
      file(2, 'b.mp4', { category: null }),
      file(3, 'c.pdf', { category: '合同单据' }),
    ];
    const plan = planOrganize(input(files, { requiredFields: { 合同单据: ['对方'] } }));
    expect(plan.moves).toEqual([]);
    const reasons = Object.fromEntries(plan.skipped.map((s) => [s.fileId, s.reason]));
    expect(reasons[1]).toContain('缺少字段：平台');
    expect(reasons[2]).toContain('类别未确认');
    expect(reasons[3]).toContain('必填字段未填：对方');
  });

  it('avoids collisions with existing files and with each other', () => {
    const files = [
      file(1, 'x/1.mp4', { category: '社媒成品', fields: { 平台: 'TikTok', 内容: '旋压' } }),
      file(2, 'y/2.mp4', { category: '社媒成品', fields: { 平台: 'TikTok', 内容: '旋压' } }),
    ];
    const existing = '/lib/02社媒成品/TikTok/2026-11/TikTok_20261128_旋压.mp4';
    const plan = planOrganize(input(files, {}, { files: [...files.map((f) => f.path), existing], dirs: [ROOT, '/lib/x', '/lib/y', '/lib/02社媒成品', '/lib/02社媒成品/TikTok', '/lib/02社媒成品/TikTok/2026-11'] }));
    expect(plan.moves.map((m) => P.basename(m.to))).toEqual(['TikTok_20261128_旋压_2.mp4', 'TikTok_20261128_旋压_3.mp4']);
    expect(plan.dirsToCreate).toEqual([]);
  });

  it('case-insensitive collision detection on Windows', () => {
    const files = [file(1, 'a/b.MP4', { category: '品牌素材', fields: { 内容: 'logo' } })];
    const plan = planOrganize(input(files, { caseInsensitive: true }, { files: [files[0].path, '/lib/03品牌素材/logo/LOGO.mp4'] }));
    expect(P.basename(plan.moves[0].to)).toBe('logo_2.mp4');
  });

  it('is idempotent: already organised files are unchanged', () => {
    const f = file(1, '01原始视频/2026-11/装车/20261128_装车_01.mp4', { originalName: 'DJI_0042.MP4', fields: { 工序: '装车' } });
    const plan = planOrganize(input([f]));
    expect(plan.moves).toEqual([]);
    expect(plan.unchanged).toBe(1);
  });

  it('version groups: current gets _vN, older versions go to _历史版本 with version and date', () => {
    const files = [
      file(1, '报价方案.xlsx', { category: '工作文件', mtime: t('2026-11-20T09:00:00') }),
      file(2, '报价方案最终版.xlsx', { category: '工作文件', mtime: t('2026-11-25T09:00:00') }),
      file(3, '报价方案最终版2.xlsx', { category: '工作文件', mtime: t('2026-12-01T09:00:00') }),
    ];
    const plan = planOrganize(input(files, {
      versionGroups: [{ id: 1, currentFileId: 3, members: [{ fileId: 1, versionNo: 1 }, { fileId: 2, versionNo: 2 }, { fileId: 3, versionNo: 3 }] }],
    }));
    expect(plan.skipped).toEqual([]);
    const byId = Object.fromEntries(plan.moves.map((m) => [m.fileId, rel(m.to)]));
    expect(byId[3]).toBe('05工作文件/2026/报价方案_20261201_v3.xlsx');
    expect(byId[1]).toBe(`05工作文件/2026/${HISTORY_DIR}/报价方案_v1_20261120.xlsx`);
    expect(byId[2]).toBe(`05工作文件/2026/${HISTORY_DIR}/报价方案_v2_20261125.xlsx`);
  });

  it('uses {内容} for a clean version name when filled; set-current changes which file is current', () => {
    const files = [
      file(1, '合同.pdf', { category: '合同单据', mtime: t('2026-11-20T09:00:00'), fields: { 内容: '销售合同', 对方: '某某贸易' } }),
      file(2, '合同(1).pdf', { category: '合同单据', mtime: t('2026-11-25T09:00:00'), fields: { 内容: '销售合同', 对方: '某某贸易' } }),
    ];
    const plan = planOrganize(input(files, {
      versionGroups: [{ id: 1, name: '销售合同', currentFileId: 1, members: [{ fileId: 1, versionNo: 1 }, { fileId: 2, versionNo: 2 }] }],
    }));
    const byId = Object.fromEntries(plan.moves.map((m) => [m.fileId, rel(m.to)]));
    expect(byId[1]).toBe('04合同单据/某某贸易/销售合同_某某贸易_20261120_v1.pdf');
    expect(byId[2]).toBe(`04合同单据/某某贸易/${HISTORY_DIR}/销售合同_v2_20261125.pdf`);
  });

  it('protected editing-project folders, project files and Office-locked files are skipped', () => {
    const files = [
      file(1, '剪辑/工程A/素材1.mp4', { fields: { 工序: '装车' } }),
      file(2, '剪辑/工程A/子目录/素材2.mp4', { fields: { 工序: '装车' } }),
      file(3, '剪辑/工程A/项目.prproj', { category: '工作文件' }),
      file(4, '报价.xlsx', { category: '工作文件' }),
      file(5, '其他/DJI_1.MP4', { fields: { 工序: '装车' } }),
    ];
    const plan = planOrganize(input(files, {}, { protectedDirs: [{ dir: '/lib/剪辑/工程A', marker: '项目.prproj' }], officeLocked: ['/lib/报价.xlsx'] }));
    const reasons = Object.fromEntries(plan.skipped.map((s) => [s.fileId, s.reason]));
    expect(reasons[1]).toContain('剪辑工程文件夹受保护');
    expect(reasons[2]).toContain('剪辑工程文件夹受保护');
    expect(reasons[3]).toContain('剪辑工程');
    expect(reasons[4]).toContain('正在被编辑');
    expect(plan.moves.map((m) => m.fileId)).toEqual([5]);
  });

  it('read-only roots never produce moves', () => {
    const plan = planOrganize(input([file(1, 'a.mp4', { fields: { 工序: '装车' } })], { root: { id: 1, path: ROOT, mode: 'readonly' } }));
    expect(plan.moves).toEqual([]);
    expect(plan.skipped[0].reason).toContain('只读');
  });

  it('skips when the target path would be too long; long stems are truncated', () => {
    const longFolder = '很长的文件夹名'.repeat(40);
    const rules = { ...DEFAULT_NAMING_RULES, 品牌素材: { folder: longFolder, name: '{原名}' } };
    const p1 = planOrganize(input([file(1, 'logo.png', { category: '品牌素材' })], { rules }));
    expect(p1.skipped[0].reason).toContain('路径太长');
    const rules2 = { ...DEFAULT_NAMING_RULES, 品牌素材: { folder: '品牌', name: '{内容}' } };
    const p2 = planOrganize(input([file(1, 'logo.png', { category: '品牌素材', fields: { 内容: '长'.repeat(300) } })], { rules: rules2 }));
    expect(Array.from(P.basename(p2.moves[0].to, '.png')).length).toBeLessThanOrEqual(120);
  });

  it('never targets anything outside the root and sanitises illegal characters', () => {
    const rules = { ...DEFAULT_NAMING_RULES, 品牌素材: { folder: '../../etc/{内容}', name: '{内容}' } };
    const plan = planOrganize(input([file(1, 'a.png', { category: '品牌素材', fields: { 内容: 'a:b*c?' } })], { rules }));
    expect(plan.moves).toHaveLength(1);
    expect(plan.moves[0].to).toBe('/lib/etc/abc/abc.png');
  });
});
