import { keywordRegex } from './categories';

export type FieldType = 'text' | 'number' | 'date' | 'select' | 'multiselect' | 'bool';

export const FIELD_TYPE_LABEL: Record<FieldType, string> = {
  text: '文本', number: '数字', date: '日期', select: '单选', multiselect: '多选', bool: '是/否',
};

export interface FieldDef {
  id: number;
  name: string;
  type: FieldType;
  options: string[];
  /** Empty = applies to every category. */
  categories: string[];
  required: boolean;
  /** Regex patterns tried against folder and file names; group 1 is used when present. */
  patterns: string[];
  sort: number;
  /** v0.2 (date fields only): remind this many days before the date, e.g. [30, 7, 1]. Empty = no reminders. */
  remind?: number[];
}

export type NewFieldDef = Omit<FieldDef, 'id'> & { id?: number };

/** Clean a list of "days before" values: whole numbers 0…3650, unique, largest first. */
export function normalizeRemindDays(input: unknown): number[] {
  const arr = Array.isArray(input) ? input : String(input ?? '').split(/[,，、;；\s]+/);
  const out = new Set<number>();
  for (const v of arr) {
    if (v === '' || v === null || v === undefined) continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 3650 || Math.floor(n) !== n) throw new Error(`提醒天数不正确：${v}`);
    out.add(n);
  }
  return [...out].sort((a, b) => b - a);
}

export const DEFAULT_FIELDS: NewFieldDef[] = [
  { name: '订单号', type: 'text', options: [], categories: [], required: false, patterns: ['(?<![A-Za-z0-9])([A-Z]{2,4}\\d{2}-\\d{3,5})(?![0-9])'], sort: 1 },
  { name: '客户', type: 'text', options: [], categories: [], required: false, patterns: ['客户[-_：:]([^/_\\-\\s]{2,20})'], sort: 2 },
  { name: '工序', type: 'select', options: ['锻造', '机加工', '旋压', '涂装', '质检', '装车', '包装', '仓库'], categories: ['原始视频'], required: false, patterns: [], sort: 3 },
  { name: '平台', type: 'select', options: ['TikTok', 'Instagram', 'Facebook', 'YouTube', 'LinkedIn', '抖音', '小红书', '视频号'], categories: ['社媒成品'], required: false, patterns: [], sort: 4 },
  { name: '内容', type: 'text', options: [], categories: [], required: false, patterns: [], sort: 5 },
  { name: '对方', type: 'text', options: [], categories: ['合同单据'], required: false, patterns: [], sort: 6 },
  { name: '状态', type: 'select', options: ['草稿', '定稿', '已发客户', '已签署', '已发布'], categories: [], required: false, patterns: [], sort: 7 },
];

export function fieldApplies(field: FieldDef, category: string | null | undefined): boolean {
  if (!field.categories.length) return true;
  return !!category && field.categories.includes(category);
}

export interface FieldSuggestion {
  fieldId: number;
  fieldName: string;
  value: string;
  source: string;
}

/**
 * Suggest field values from folder and file names (relative path inside the root).
 * Folder names are checked from the deepest one upward; the file name is checked first.
 */
export function extractFieldSuggestions(relPath: string, fields: FieldDef[]): FieldSuggestion[] {
  const parts = relPath.replace(/\\/g, '/').split('/').filter(Boolean);
  const fileName = parts.pop() ?? '';
  const stem = fileName.replace(/\.[^.]+$/, '');
  const candidates = [stem, ...parts.reverse()];
  const out: FieldSuggestion[] = [];
  for (const f of fields) {
    let found: FieldSuggestion | null = null;
    for (const text of candidates) {
      if (found) break;
      for (const p of f.patterns) {
        let re: RegExp;
        try {
          re = new RegExp(p, 'i');
        } catch {
          continue;
        }
        const m = re.exec(text);
        if (m) {
          const v = (m[1] ?? m[0]).trim();
          if (v) {
            found = { fieldId: f.id, fieldName: f.name, value: v, source: text === stem ? `文件名「${fileName}」` : `文件夹「${text}」` };
            break;
          }
        }
      }
      if (!found && (f.type === 'select' || f.type === 'multiselect')) {
        for (const opt of f.options) {
          if (opt.trim() && keywordRegex(opt.trim()).test(text)) {
            found = { fieldId: f.id, fieldName: f.name, value: opt.trim(), source: text === stem ? `文件名「${fileName}」` : `文件夹「${text}」` };
            break;
          }
        }
      }
    }
    if (found) out.push(found);
  }
  return out;
}

/** Suggest field values from extracted document / OCR text (capped to first 24k chars). */
export function extractFieldSuggestionsFromText(text: string, fields: FieldDef[], sourceLabel = '文档正文'): FieldSuggestion[] {
  const sample = String(text ?? '').slice(0, 24000);
  if (!sample.trim()) return [];
  const out: FieldSuggestion[] = [];
  for (const f of fields) {
    let found: FieldSuggestion | null = null;
    for (const p of f.patterns) {
      let re: RegExp;
      try {
        re = new RegExp(p, 'i');
      } catch {
        continue;
      }
      const m = re.exec(sample);
      if (!m) continue;
      const raw = (m[1] ?? m[0]).trim();
      if (!raw) continue;
      const norm = normalizeFieldValue(f, f.type === 'multiselect' ? [raw] : raw);
      if (norm === null || norm === '' || norm === '[]') continue;
      const val = f.type === 'multiselect' ? raw : norm;
      found = { fieldId: f.id, fieldName: f.name, value: val, source: sourceLabel };
      break;
    }
    if (!found && (f.type === 'select' || f.type === 'multiselect')) {
      for (const opt of f.options) {
        const cleanOpt = opt.trim();
        if (cleanOpt && keywordRegex(cleanOpt).test(sample)) {
          found = { fieldId: f.id, fieldName: f.name, value: cleanOpt, source: sourceLabel };
          break;
        }
      }
    }
    if (found) out.push(found);
  }
  return out;
}

/** Normalise a raw value for a field type; returns null when invalid. */
export function normalizeFieldValue(field: Pick<FieldDef, 'type' | 'options'>, raw: unknown): string | null {
  if (raw === null || raw === undefined) return '';
  switch (field.type) {
    case 'number': {
      const s = String(raw).trim();
      if (s === '') return '';
      const n = Number(s.replace(/,/g, ''));
      return Number.isFinite(n) ? String(n) : null;
    }
    case 'date': {
      const s = String(raw).trim();
      if (s === '') return '';
      const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(s) || /^(\d{4})(\d{2})(\d{2})$/.exec(s);
      if (!m) return null;
      const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
      return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    case 'bool': {
      const s = String(raw).trim();
      if (s === '') return '';
      return ['1', 'true', '是', 'yes', 'y'].includes(s.toLowerCase()) ? '是' : '否';
    }
    case 'multiselect': {
      const arr = Array.isArray(raw) ? raw.map(String) : String(raw).split(/[,，、;；]/);
      return JSON.stringify(arr.map((s) => s.trim()).filter(Boolean));
    }
    default:
      return String(raw).trim();
  }
}

/** Value as it appears in names/folders (multiselect joined with "-"). */
export function displayFieldValue(type: FieldType, value: string | undefined | null): string {
  if (!value) return '';
  if (type === 'multiselect') {
    try {
      return (JSON.parse(value) as string[]).join('-');
    } catch {
      return value;
    }
  }
  return value;
}
