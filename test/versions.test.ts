import { describe, it, expect } from 'vitest';
import { normalizeBaseName, proposeVersionGroups, versionHint } from '../src/core/versions';

describe('normalizeBaseName', () => {
  const cases: [string, string][] = [
    ['报价方案最终版.xlsx', '报价方案'],
    ['报价方案最终版2.xlsx', '报价方案'],
    ['报价方案真的最终版.xlsx', '报价方案'],
    ['报价方案_v3.xlsx', '报价方案'],
    ['报价方案V12.xlsx', '报价方案'],
    ['合同(1).pdf', '合同'],
    ['合同（2）.pdf', '合同'],
    ['合同.pdf', '合同'],
    ['销售合同 - 副本.docx', '销售合同'],
    ['销售合同 - 副本 (2).docx', '销售合同'],
    ['销售合同 copy.docx', '销售合同'],
    ['方案定稿.pptx', '方案'],
    ['方案_修改版.pptx', '方案'],
    ['方案_改.pptx', '方案'],
    ['方案-新.pptx', '方案'],
    ['展会方案_20261201.pptx', '展会方案'],
    ['展会方案_2026-12-01_v2.pptx', '展会方案'],
    ['更新说明.docx', '更新说明'],
    ['新闻稿.docx', '新闻稿'],
    ['DJI_0042.MP4', 'dji_0042'],
  ];
  for (const [input, expected] of cases) {
    it(`${input} → ${expected}`, () => expect(normalizeBaseName(input)).toBe(expected));
  }
});

describe('versionHint', () => {
  it('orders explicit versions', () => {
    expect(versionHint('a_v3.xlsx')).toBe(3);
    expect(versionHint('a(2).xlsx')).toBe(3);
    expect(versionHint('a最终版2.xlsx')).toBeGreaterThan(versionHint('a最终版.xlsx'));
    expect(versionHint('a.xlsx')).toBe(0);
  });
});

describe('proposeVersionGroups', () => {
  const f = (id: number, p: string, mtime: number, category: string | null = null) => ({
    id, path: p, name: p.split('/').pop()!, ext: p.split('.').pop()!, mtime, category,
  });
  it('groups revisions in the same folder, oldest first', () => {
    const groups = proposeVersionGroups([
      f(1, '/r/a/报价方案最终版.xlsx', 100),
      f(2, '/r/a/报价方案最终版2.xlsx', 200),
      f(3, '/r/a/报价方案.xlsx', 50),
      f(4, '/r/a/合同(1).pdf', 300),
      f(5, '/r/a/合同.pdf', 250),
      f(6, '/r/a/其他.xlsx', 10),
      f(7, '/r/b/报价方案.xlsx', 10),
    ]);
    expect(groups).toHaveLength(2);
    const quote = groups.find((g) => g.fileIds.includes(1))!;
    expect(quote.fileIds).toEqual([3, 1, 2]);
    expect(quote.name).toBe('报价方案');
    expect(groups.find((g) => g.fileIds.includes(4))!.fileIds).toEqual([5, 4]);
  });
  it('groups across folders only within the same category', () => {
    const g = proposeVersionGroups([
      f(1, '/r/a/方案.pptx', 1, '工作文件'),
      f(2, '/r/b/方案_v2.pptx', 2, '工作文件'),
      f(3, '/r/c/方案_v3.pptx', 3, null),
    ]);
    expect(g).toHaveLength(1);
    expect(g[0].fileIds).toEqual([1, 2]);
  });
  it('does not group different extensions; honours exclusions and dismissals', () => {
    expect(proposeVersionGroups([f(1, '/r/方案.pptx', 1), f(2, '/r/方案.pdf', 2)])).toHaveLength(0);
    const files = [f(1, '/r/x.docx', 1), f(2, '/r/x(1).docx', 2)];
    expect(proposeVersionGroups(files, { excludeIds: new Set([1]) })).toHaveLength(0);
    expect(proposeVersionGroups(files, { dismissed: new Set(['1,2']) })).toHaveLength(0);
  });
});
