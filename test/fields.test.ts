import { describe, it, expect } from 'vitest';
import { DEFAULT_FIELDS, extractFieldSuggestions, normalizeFieldValue, displayFieldValue, fieldApplies, type FieldDef } from '../src/core/fields';

const fields: FieldDef[] = DEFAULT_FIELDS.map((f, i) => ({ ...f, id: i + 1 }));
const byName = (s: ReturnType<typeof extractFieldSuggestions>) => Object.fromEntries(s.map((x) => [x.fieldName, x.value]));

describe('extractFieldSuggestions', () => {
  it('order number from folder and 工序 from folder name', () => {
    const s = byName(extractFieldSuggestions('RY26-0832/装车/DJI_0042.MP4', fields));
    expect(s['订单号']).toBe('RY26-0832');
    expect(s['工序']).toBe('装车');
  });
  it('platform option from file name, case-insensitive', () => {
    const s = byName(extractFieldSuggestions('成品/tiktok_旋压特写_9x16.mp4', fields));
    expect(s['平台']).toBe('TikTok');
  });
  it('client via 客户- pattern', () => {
    expect(byName(extractFieldSuggestions('客户-沙特ABC/合同.pdf', fields))['客户']).toBe('沙特ABC');
  });
  it('file name wins over folder and reports the source', () => {
    const s = extractFieldSuggestions('RY26-0001/RY26-0832_报价.xlsx', fields);
    const o = s.find((x) => x.fieldName === '订单号')!;
    expect(o.value).toBe('RY26-0832');
    expect(o.source).toContain('文件名');
  });
  it('no match → no suggestion; bad regex ignored', () => {
    const bad: FieldDef = { id: 99, name: 'x', type: 'text', options: [], categories: [], required: false, patterns: ['(['], sort: 0 };
    expect(extractFieldSuggestions('a/b.txt', [bad])).toEqual([]);
  });
});

describe('normalizeFieldValue', () => {
  it('number', () => {
    expect(normalizeFieldValue({ type: 'number', options: [] }, '1,200.5')).toBe('1200.5');
    expect(normalizeFieldValue({ type: 'number', options: [] }, 'abc')).toBeNull();
  });
  it('date accepts several formats', () => {
    expect(normalizeFieldValue({ type: 'date', options: [] }, '2026/1/5')).toBe('2026-01-05');
    expect(normalizeFieldValue({ type: 'date', options: [] }, '2026年12月3日')).toBe('2026-12-03');
    expect(normalizeFieldValue({ type: 'date', options: [] }, '20261203')).toBe('2026-12-03');
    expect(normalizeFieldValue({ type: 'date', options: [] }, '2026-13-01')).toBeNull();
  });
  it('bool and multiselect', () => {
    expect(normalizeFieldValue({ type: 'bool', options: [] }, 'yes')).toBe('是');
    expect(normalizeFieldValue({ type: 'bool', options: [] }, '0')).toBe('否');
    const v = normalizeFieldValue({ type: 'multiselect', options: [] }, 'TikTok，抖音、 YouTube')!;
    expect(JSON.parse(v)).toEqual(['TikTok', '抖音', 'YouTube']);
    expect(displayFieldValue('multiselect', v)).toBe('TikTok-抖音-YouTube');
  });
  it('fieldApplies by category', () => {
    const f = fields.find((x) => x.name === '工序')!;
    expect(fieldApplies(f, '原始视频')).toBe(true);
    expect(fieldApplies(f, '合同单据')).toBe(false);
    expect(fieldApplies(fields[0], null)).toBe(true);
  });
});
