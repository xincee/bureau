// Interface theme: one attribute on <html>; every colour, font and decoration follows from it in CSS
// (styles.css = standard values, theme/hazard.css = the two hazard themes).
import { BUILD_DEFAULT_THEME, isThemeId, normalizeTheme, type ThemeId } from '../core/theme';
import { englishLabelFor, LABEL_SELECTOR } from './theme-labels';

export { THEME_HINT, THEME_IDS, THEME_LABEL, type ThemeId } from '../core/theme';

export function currentTheme(): ThemeId {
  return normalizeTheme(document.documentElement.dataset.theme, 'standard');
}

/** Switch instantly; nothing is reloaded. */
export function applyTheme(theme: ThemeId | undefined | null) {
  const t = normalizeTheme(theme);
  if (document.documentElement.dataset.theme !== t) document.documentElement.dataset.theme = t;
}

/** Theme for the first paint: the main process puts the saved choice in the address (see main.ts). */
export function initialTheme(): ThemeId {
  const q = new URLSearchParams(location.search).get('theme');
  return isThemeId(q) ? q : q === null && location.protocol !== 'suku:' ? BUILD_DEFAULT_THEME : 'standard';
}

/**
 * Small English labels beside the Chinese headings (「首页 / DASHBOARD」). The text comes from a label map and is put
 * on the heading as a data attribute; CSS shows it only in the hazard themes, so the standard theme is untouched.
 */
export function startHeadingLabels(root: ParentNode = document) {
  let queued = false;
  const run = () => {
    queued = false;
    for (const el of root.querySelectorAll<HTMLElement>(LABEL_SELECTOR)) {
      const en = englishLabelFor(el);
      if (en) {
        if (el.dataset.en !== en) el.dataset.en = en;
      } else if (el.dataset.en !== undefined) delete el.dataset.en;
    }
  };
  const later = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(run);
  };
  // Attribute changes are not observed, so writing data-en never re-triggers the observer.
  new MutationObserver(later).observe(document.body, { childList: true, subtree: true, characterData: true });
  run();
}
