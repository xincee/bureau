/** Interface language options. Default is Simplified Chinese ('zh'). */
export const LOCALE_IDS = ['zh', 'en'] as const;
export type Locale = (typeof LOCALE_IDS)[number];

export const LOCALE_LABEL: Record<Locale, string> = {
  zh: '简体中文',
  en: 'English',
};

export const LOCALE_HINT: Record<Locale, string> = {
  zh: '默认中文界面（含完整中文业务术语与提示）',
  en: 'English UI for navigation, workbench, settings, and quick search',
};

export function isLocale(v: unknown): v is Locale {
  return v === 'zh' || v === 'en';
}

export function normalizeLocale(v: unknown, fallback: Locale = 'zh'): Locale {
  return isLocale(v) ? v : fallback;
}
