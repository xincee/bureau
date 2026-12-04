import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { fitPath, renderFolderTemplate, renderTemplate, resolveCollision, sanitizeFileName, sanitizeSegment, SEQ_PLACEHOLDER, truncateStem, parseTemplate } from '../src/core/naming';

describe('sanitize (Windows rules)', () => {
  it('removes illegal characters', () => expect(sanitizeSegment('a<b>c:d"e/f\\g|h?i*j')).toBe('abcdefghij'));
  it('removes control characters and trailing dots/spaces', () => expect(sanitizeSegment('name\u0001.. ')).toBe('name'));
  it('reserved device names get a suffix', () => {
    expect(sanitizeSegment('CON')).toBe('CON_');
    expect(sanitizeSegment('com1')).toBe('com1_');
    expect(sanitizeSegment('console')).toBe('console');
  });
  it('file names keep their extension', () => {
    expect(sanitizeFileName('报价:方案?.xlsx')).toBe('报价方案.xlsx');
    expect(sanitizeFileName('???.pdf')).toBe('未命名.pdf');
  });
});

describe('renderTemplate', () => {
  const v = { 日期: '20261128', 工序: '装车', 客户: '沙特', 内容: '40尺柜', 原名: 'DJI_0042' };
  it('renders tokens with separators', () => {
    expect(renderTemplate('{日期}_{工序}_{客户}_{内容}', v)).toEqual({ ok: true, text: '20261128_装车_沙特_40尺柜', missing: [] });
  });
  it('missing required tokens are reported', () => {
    const r = renderTemplate('{日期}_{订单号}_{平台}', v);
    expect(r.ok).toBe(false);
    expect(r.missing).toEqual(['订单号', '平台']);
  });
  it('optional tokens vanish with their separator', () => {
    expect(renderTemplate('{日期}_{订单号?}_{工序}', v).text).toBe('20261128_装车');
    expect(renderTemplate('{订单号?}_{日期}', v).text).toBe('20261128');
    expect(renderTemplate('{日期}_{订单号?}', v).text).toBe('20261128');
  });
  it('alternatives use the first value present', () => {
    expect(renderTemplate('{内容|原名}', { 原名: 'DJI_0042' }).text).toBe('DJI_0042');
    expect(renderTemplate('{内容|原名}', v).text).toBe('40尺柜');
    expect(renderTemplate('{对方|客户?}', {}).text).toBe('');
  });
  it('values are sanitised', () => expect(renderTemplate('{客户}', { 客户: 'A/B:C' }).text).toBe('ABC'));
  it('sequence placeholder', () => expect(renderTemplate('{日期}_{序号}', v).text).toBe(`20261128_${SEQ_PLACEHOLDER}`));
  it('custom field tokens work like built-ins', () => expect(renderTemplate('{货柜号}', { 货柜号: 'MSCU1234567' }).text).toBe('MSCU1234567'));
  it('parseTemplate', () => expect(parseTemplate('a{b|c?}d')).toEqual(['a', { names: ['b', 'c'], optional: true }, 'd']));
});

describe('renderFolderTemplate', () => {
  it('drops empty optional segments', () => {
    expect(renderFolderTemplate('01原始视频/{年月}/{工序?}/{客户?}', { 年月: '2026-12', 工序: '装车' }).text).toBe('01原始视频/2026-12/装车');
  });
  it('cannot escape with ..', () => {
    expect(renderFolderTemplate('{a}/{b}', { a: '..', b: 'x' }).text).toBe('x');
  });
});

describe('length limits', () => {
  it('truncates long stems by characters', () => expect(Array.from(truncateStem('长'.repeat(300), 120))).toHaveLength(120));
  it('fits within the total path limit', () => {
    const dir = 'C:\\' + 'd'.repeat(200);
    const s = fitPath(dir, 'x'.repeat(100), '.mp4', 250)!;
    expect(dir.length + 1 + s.length + 4).toBeLessThanOrEqual(250);
  });
  it('returns null when nothing fits', () => expect(fitPath('C:\\' + 'd'.repeat(245), 'abcdefghij', '.mp4', 250)).toBeNull());
});

describe('resolveCollision', () => {
  it('appends _2, _3 …', () => {
    const taken = new Set(['/r/a.pdf', '/r/a_2.pdf']);
    expect(resolveCollision('/r', 'a', '.pdf', (p) => taken.has(p), path.posix.join)).toBe('/r/a_3.pdf');
    expect(resolveCollision('/r', 'b', '.pdf', (p) => taken.has(p), path.posix.join)).toBe('/r/b.pdf');
  });
});
