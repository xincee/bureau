import { describe, it, expect } from 'vitest';
import { classify, DEFAULT_CATEGORY_RULES } from '../src/core/categories';

const c = (p: string) => classify(p, DEFAULT_CATEGORY_RULES).category;

describe('classify (default rules)', () => {
  it('camera video in a loading folder → 原始视频', () => expect(c('RY26-0832/装车/DJI_0042.MP4')).toBe('原始视频'));
  it('plain mp4 with no hints → 原始视频 (first rule wins on ties)', () => expect(c('random/clip.mp4')).toBe('原始视频'));
  it('finished TikTok video → 社媒成品', () => expect(c('成品/TikTok/旋压特写.mp4')).toBe('社媒成品'));
  it('logo png → 品牌素材', () => expect(c('品牌/Rayone_logo_白色.png')).toBe('品牌素材'));
  it('svg → 品牌素材 by extension', () => expect(c('x/icon.svg')).toBe('品牌素材'));
  it('contract pdf → 合同单据', () => expect(c('合同(1).pdf')).toBe('合同单据'));
  it('invoice keyword case-insensitive → 合同单据', () => expect(c('docs/Invoice_2026.pdf')).toBe('合同单据'));
  it('ASCII keyword needs boundaries: PIC does not match PI', () => expect(c('PICTURES/report.docx')).toBe('工作文件'));
  it('PI as a word matches', () => expect(c('单据/PI-RY26-0832.pdf')).toBe('合同单据'));
  it('quote plan spreadsheet → 工作文件', () => expect(c('报价方案最终版.xlsx')).toBe('工作文件'));
  it('unknown extension and no keywords → null', () => expect(c('stuff/file.xyz')).toBeNull());
  it('Windows separators work', () => expect(c('RY26-0832\\装车\\DJI_0042.MP4')).toBe('原始视频'));
  it('video-only category ignores non-video files with factory keywords', () => {
    expect(c('杂项/机加工参数.csv')).toBe('工作文件');
    expect(c('装车/装车照片.jpg')).toBe('社媒成品');
  });
  it('custom rules are honoured', () => {
    const r = classify('a/b.dwg', [...DEFAULT_CATEGORY_RULES, { category: '图纸', extensions: ['dwg'], keywords: [] }]);
    expect(r.category).toBe('图纸');
    expect(r.reasons).toContain('扩展名 .dwg');
  });
});
