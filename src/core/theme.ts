/** Interface themes. Only the look differs between them: no feature or layout depends on the theme. */
export const THEME_IDS = ['standard', 'hazard-dark', 'hazard-light'] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export const THEME_LABEL: Record<ThemeId, string> = {
  standard: '标准',
  'hazard-dark': 'EVA·深色',
  'hazard-light': 'EVA·白色',
};

export const THEME_HINT: Record<ThemeId, string> = {
  standard: '浅灰底、蓝色按钮，和以前一样。',
  'hazard-dark': '黑底、红色标题条、高对比战术控制台。',
  'hazard-light': '纯白底、橙色标题条、红色警示。',
};

/** Window background painted before the page loads (avoids a flash of the wrong colour on start). */
export const THEME_WINDOW_BG: Record<ThemeId, string> = {
  standard: '#f5f6f8',
  'hazard-dark': '#000000',
  'hazard-light': '#ffffff',
};

export function isThemeId(x: unknown): x is ThemeId {
  return typeof x === 'string' && (THEME_IDS as readonly string[]).includes(x);
}

/**
 * Theme used when the user has not chosen one. Fixed at build time: `SUKU_DEFAULT_THEME=hazard-dark npm run build`
 * (scripts/build.mjs replaces the expression below); a plain build and the unit tests get 'standard'.
 */
export const BUILD_DEFAULT_THEME: ThemeId = isThemeId(process.env.SUKU_DEFAULT_THEME) ? process.env.SUKU_DEFAULT_THEME : 'standard';

/** A saved choice always wins; anything missing or unknown falls back to the build default. */
export function normalizeTheme(x: unknown, fallback: ThemeId = BUILD_DEFAULT_THEME): ThemeId {
  return isThemeId(x) ? x : fallback;
}
