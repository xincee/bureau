import React, { createContext, useContext } from 'react';
import { LOCALE_HINT, LOCALE_IDS, LOCALE_LABEL, isLocale, normalizeLocale, type Locale } from '../core/i18n';
import { THEME_HINT, THEME_LABEL, type ThemeId } from '../core/theme';
import type { ContentMode, UnfinishedKind } from '../core/store';

export { LOCALE_HINT, LOCALE_IDS, LOCALE_LABEL, isLocale, normalizeLocale, type Locale };

const LOCALE_STORAGE_KEY = 'bureau:locale:v1';
let currentLocale: Locale = 'zh';

export function getCurrentLocale(): Locale {
  return currentLocale;
}

export function biText(zh: string, en: string, loc?: Locale): string;
export function biText<T>(zh: T, en: T, loc?: Locale): T;
export function biText<T>(zh: T, en: T, loc: Locale = currentLocale): T {
  return loc === 'en' ? en : zh;
}

export function applyLocale(locale: Locale | undefined | null) {
  const l = normalizeLocale(locale);
  currentLocale = l;
  if (typeof document !== 'undefined') {
    if (document.documentElement.dataset.lang !== l) document.documentElement.dataset.lang = l;
    const htmlLang = l === 'en' ? 'en' : 'zh-CN';
    if (document.documentElement.lang !== htmlLang) document.documentElement.lang = htmlLang;
  }
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, l);
  } catch {
    /* ignore storage unavailable */
  }
}

export function initialLocale(): Locale {
  if (typeof location !== 'undefined') {
    const q = new URLSearchParams(location.search).get('lang');
    if (isLocale(q)) return q;
  }
  return 'zh';
}

export interface LocaleCtxValue {
  locale: Locale;
  isEn: boolean;
  bi: {
    (zh: string, en: string): string;
    <T>(zh: T, en: T): T;
  };
  setLocale: (next: Locale) => void | Promise<void>;
}

const LocaleContext = createContext<LocaleCtxValue>({
  locale: 'zh',
  isEn: false,
  bi: biText,
  setLocale: () => undefined,
});

export const LocaleProvider = LocaleContext.Provider;

export function useLocale(): LocaleCtxValue {
  return useContext(LocaleContext);
}

const EN_THEME_LABEL: Record<ThemeId, string> = {
  standard: 'Standard',
  'hazard-dark': 'EVA · Crimson Dark',
  'hazard-light': 'EVA · Tactical White',
};

const EN_THEME_HINT: Record<ThemeId, string> = {
  standard: 'Clean neutral palette with soft shadows for everyday office work.',
  'hazard-dark': 'Pitch-black canvas with crimson tactical bars and high-contrast HUD.',
  'hazard-light': 'Pure white canvas with bold tactical bars and sharp corner geometry.',
};

export function themeDisplayLabel(id: ThemeId, locale: Locale): string {
  return locale === 'en' ? EN_THEME_LABEL[id] : THEME_LABEL[id];
}

export function themeDisplayHint(id: ThemeId, locale: Locale): string {
  return locale === 'en' ? EN_THEME_HINT[id] : THEME_HINT[id];
}

const EN_CATEGORY: Record<string, string> = {
  原始视频: 'Raw Footage',
  社媒成品: 'Social Cuts',
  品牌素材: 'Brand Assets',
  合同单据: 'Contracts',
  工作文件: 'Work Files',
};

export function displayCategory(cat: string, locale: Locale): string {
  return locale === 'en' ? (EN_CATEGORY[cat] ?? cat) : cat;
}

const EN_KIND: Record<string, string> = {
  video: 'Video',
  image: 'Image',
  doc: 'Document',
  audio: 'Audio',
  archive: 'Archive',
  other: 'Other',
};

export function displayKind(kind: string, zhLabel: string, locale: Locale): string {
  return locale === 'en' ? (EN_KIND[kind] ?? zhLabel) : zhLabel;
}

const EN_FIELD_TYPE: Record<string, string> = {
  text: 'Text',
  select: 'Single Select',
  multiselect: 'Multi Select',
  date: 'Date',
  number: 'Number',
  bool: 'Yes / No',
};

export function displayFieldType(type: string, zhLabel: string, locale: Locale): string {
  return locale === 'en' ? (EN_FIELD_TYPE[type] ?? zhLabel) : zhLabel;
}

const EN_UNFINISHED: Record<UnfinishedKind, string> = {
  untagged: 'Untagged',
  'missing-required': 'Missing Required',
  uncategorized: 'Uncategorized',
  'missing-dates': 'Missing Dates',
};

const ZH_UNFINISHED: Record<UnfinishedKind, string> = {
  untagged: '没打标签',
  'missing-required': '缺必填字段',
  uncategorized: '没分类',
  'missing-dates': '缺到期日',
};

export function displayUnfinished(k: UnfinishedKind, locale: Locale): string {
  return locale === 'en' ? EN_UNFINISHED[k] : ZH_UNFINISHED[k];
}

const EN_OP: Record<string, string> = {
  eq: 'Equals',
  contains: 'Contains',
  empty: 'Empty',
  notempty: 'Not Empty',
  gte: '≥',
  lte: '≤',
};

const ZH_OP: Record<string, string> = {
  eq: '等于',
  contains: '包含',
  empty: '为空',
  notempty: '不为空',
  gte: '≥',
  lte: '≤',
};

export function displayOp(op: string, locale: Locale): string {
  return locale === 'en' ? (EN_OP[op] ?? op) : (ZH_OP[op] ?? op);
}

const EN_CONTENT_MODE: Record<ContentMode, string> = {
  off: 'Off',
  text: 'Document Text',
  ocr: 'Text + OCR',
};

const ZH_CONTENT_MODE: Record<ContentMode, string> = {
  off: '不提取',
  text: '文档文字',
  ocr: '文字 + OCR',
};

export function displayContentMode(m: ContentMode, locale: Locale): string {
  return locale === 'en' ? EN_CONTENT_MODE[m] : ZH_CONTENT_MODE[m];
}
