/** Browser-safe helpers shared by the OCR window and the main process. */

/**
 * PDF text layers often map glyphs to Kangxi / CJK radicals or compatibility ideographs (⽅ → 方, ⼨ → 寸),
 * and some documents use full-width Latin (ＡＢＣ１８ → ABC18). Fold just those (NFKC per character) so they
 * match a search; Chinese punctuation such as ：，。 is left alone.
 */
export function foldForSearch(s: string): string {
  return s.replace(/[\u2e80-\u2fdf\uf900-\ufaff\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]/g, (c) => c.normalize('NFKC'));
}

const CJK = '\\u2e80-\\u2fdf\\u3000-\\u303f\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef';
const CJK_GAP = new RegExp(`([${CJK}])[ \\t]+(?=[${CJK}])`, 'g');
const CJK_COLON = new RegExp(`([${CJK}])[ \\t]*:[ \\t]*`, 'g');
const USEFUL = new RegExp(`[${CJK}]|[A-Za-z0-9]{2,}`);

/**
 * Tidy OCR output: Tesseract puts spaces between Chinese characters (so "沙特" would not match),
 * and photos without text produce lines of noise. Lines need a CJK character or a 2+ letter/digit run.
 */
export function cleanOcrText(raw: string): string {
  const lines = raw
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => foldForSearch(l).replace(CJK_GAP, '$1').replace(CJK_COLON, '$1：').replace(/[ \t]+/g, ' ').trim())
    .filter((l) => l.length >= 2 && USEFUL.test(l));
  return lines.join('\n').slice(0, 60000);
}

/** PDFs whose text layer has fewer characters than this per page are treated as scans. */
export const SCAN_CHARS_PER_PAGE = 16;
export function looksScanned(text: string, pages: number): boolean {
  const n = text.replace(/\s+/g, '').length;
  return pages > 0 && n < SCAN_CHARS_PER_PAGE * Math.min(pages, 5);
}
