import { createHash } from 'node:crypto';
import path from 'node:path';
import { PDFDocument, type PDFFont, type PDFImage, StandardFonts, clip, degrees, endPath, popGraphicsState, pushGraphicsState, rectangle, rgb } from 'pdf-lib';

/** 1 millimeter in PDF points (72 points per inch). */
export const MM_TO_PT = 72 / 25.4;

export interface StampPlacement {
  /** 0-based page index inside the PDF (or 0 for single images). */
  pageIndex: number;
  /** Normalized center X (0 = left edge, 1 = right edge). */
  xRatio: number;
  /** Normalized center Y (0 = top edge, 1 = bottom edge, HTML canvas top-down convention). */
  yRatio: number;
  /** Physical width of the square/horizontal seal impression in millimeters. */
  widthMm: number;
  /** Counter-clockwise display rotation in degrees (-45..45). */
  rotationDeg?: number;
  /** Stamp ink opacity (0.15..1, defaults to 0.92). */
  opacity?: number;
  /** Optional ASCII date string printed centered below the seal (e.g. '2026-12-09'). */
  dateStamp?: string;
  /** Optional key selecting an entry from `StampPdfOptions.extraSeals` (defaults to primary seal). */
  sealKey?: string;
}

export interface StampPdfOptions {
  /** Additional transparent PNG seals keyed by string id (for multi-seal stamping in one pass). */
  extraSeals?: Record<string, Uint8Array>;
  /** Full-page diagonal anti-misuse watermark PNG overlay (rendered across every page). */
  watermarkPng?: Uint8Array;
  watermarkOpacity?: number;
}

export interface CrossPageStampOption {
  enabled: boolean;
  /** Physical seal diameter/width in millimeters across all pages combined. */
  widthMm: number;
  /** Normalized vertical center (0 = top edge, 1 = bottom edge) on the right page edge. */
  yRatio: number;
  opacity?: number;
}

export interface StampPdfResult {
  bytes: Uint8Array;
  pageCount: number;
  /** 1-based page numbers that received at least one face stamp (or all pages if cross-page applied). */
  stampedPages: number[];
  crossPageApplied: boolean;
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

/** Parse a PNG data URL (e.g. from transparent red-seal cutout) into raw PNG bytes. */
export function parsePngDataUrl(dataUrl: string): Uint8Array {
  const s = String(dataUrl ?? '').trim();
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(s);
  if (!m) throw new Error('印章底图必须是有效的 PNG 透明底图');
  const buf = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
  // Verify PNG magic signature (89 50 4E 47 0D 0A 1A 0A).
  if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
    throw new Error('印章 PNG 数据无效或已损坏');
  }
  return new Uint8Array(buf);
}

/** Generate a non-destructive output path (`原名-已盖章.ext`, `-已盖章-2.ext`…). */
export function nextStampedPath(dir: string, sourceName: string, extOverride?: string, existsFn?: (p: string) => boolean): string {
  const rawExt = path.extname(sourceName);
  const stem = (rawExt ? sourceName.slice(0, -rawExt.length) : sourceName) || 'document';
  const ext = extOverride ? (extOverride.startsWith('.') ? extOverride : `.${extOverride}`) : (rawExt || '.pdf');
  const cleanStem = stem.replace(/-已盖章(?:-\d+)?$/, '');
  const has = existsFn ?? (() => false);
  for (let i = 1; i < 1000; i++) {
    const suffix = i === 1 ? '-已盖章' : `-已盖章-${i}`;
    const candidate = path.join(dir, `${cleanStem}${suffix}${ext}`);
    if (!has(candidate)) return candidate;
  }
  return path.join(dir, `${cleanStem}-已盖章-${Date.now()}${ext}`);
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function generateAuditCode(sha256: string, now = Date.now()): string {
  const d = new Date(now);
  const ymdTag = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `SEAL-${ymdTag}-${sha256.slice(0, 6).toUpperCase()}`;
}

/**
 * Render visual e-seals (and optional multi-page right-edge 骑缝章 + anti-misuse watermark)
 * onto a PDF without rasterizing the original vector text/graphics. Purely offline using pdf-lib.
 */
export async function stampPdfBytes(
  pdfBytes: Uint8Array,
  sealPngBytes: Uint8Array,
  placements: StampPlacement[],
  crossPage?: CrossPageStampOption,
  options?: StampPdfOptions,
): Promise<StampPdfResult> {
  if (!placements.length && !crossPage?.enabled) {
    throw new Error('请至少在文档上放置一枚印章或开启骑缝章');
  }

  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: false });
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    if (/encrypt/i.test(msg)) {
      throw new Error('该 PDF 已加密受保护，暂不支持直接在软件内盖章');
    }
    throw new Error(`无法读取 PDF 文件：${msg}`);
  }

  const pages = doc.getPages();
  if (!pages.length) throw new Error('该 PDF 没有可用页面');

  const sealMap = new Map<string, { img: PDFImage; aspect: number }>();
  const primaryImg = await doc.embedPng(sealPngBytes);
  sealMap.set('__primary', {
    img: primaryImg,
    aspect: primaryImg.height > 0 && primaryImg.width > 0 ? primaryImg.height / primaryImg.width : 1,
  });
  for (const [k, raw] of Object.entries(options?.extraSeals ?? {})) {
    const extraImg = await doc.embedPng(raw);
    sealMap.set(k, {
      img: extraImg,
      aspect: extraImg.height > 0 && extraImg.width > 0 ? extraImg.height / extraImg.width : 1,
    });
  }

  const wmImg = options?.watermarkPng ? await doc.embedPng(options.watermarkPng) : null;
  const pageSet = new Set<number>();
  let dateFont: PDFFont | null = null;

  for (const pl of placements) {
    if (!Number.isInteger(pl.pageIndex) || pl.pageIndex < 0 || pl.pageIndex >= pages.length) {
      throw new Error(`盖章页码超出范围：第 ${(pl.pageIndex ?? 0) + 1} 页（共 ${pages.length} 页）`);
    }
    const chosen = sealMap.get(pl.sealKey || '__primary') ?? sealMap.get('__primary')!;
    const page = pages[pl.pageIndex];
    const box = page.getCropBox();
    const wPt = clamp(Number(pl.widthMm) || 42, 12, 160) * MM_TO_PT;
    const hPt = wPt * chosen.aspect;
    const cx = box.x + box.width * clamp(Number(pl.xRatio), 0, 1);
    // HTML canvas is Y-down from top edge; PDF coordinates grow upward from bottom-left.
    const cy = box.y + box.height * (1 - clamp(Number(pl.yRatio), 0, 1));
    // pdf-lib rotates around the image's bottom-left anchor (x, y); offset so rotation stays centered at (cx, cy).
    const rotDeg = clamp(Number(pl.rotationDeg ?? 0) || 0, -180, 180);
    const pdfRotDeg = -rotDeg;
    const rad = (pdfRotDeg * Math.PI) / 180;
    const dx = -wPt / 2;
    const dy = -hPt / 2;
    const x = cx + dx * Math.cos(rad) - dy * Math.sin(rad);
    const y = cy + dx * Math.sin(rad) + dy * Math.cos(rad);
    const opacity = clamp(Number(pl.opacity ?? 0.92) || 0.92, 0.15, 1);

    page.drawImage(chosen.img, {
      x,
      y,
      width: wPt,
      height: hPt,
      rotate: degrees(pdfRotDeg),
      opacity,
    });

    const cleanDate = String(pl.dateStamp ?? '').replace(/[^\x20-\x7E]/g, '').trim().slice(0, 24);
    if (cleanDate) {
      if (!dateFont) dateFont = await doc.embedFont(StandardFonts.HelveticaBold);
      const fontSize = clamp(wPt * 0.11, 7, 13);
      const tw = dateFont.widthOfTextAtSize(cleanDate, fontSize);
      const lx = -tw / 2;
      const ly = -hPt / 2 - fontSize * 1.15;
      const tx = cx + lx * Math.cos(rad) - ly * Math.sin(rad);
      const ty = cy + lx * Math.sin(rad) + ly * Math.cos(rad);
      page.drawText(cleanDate, {
        x: tx,
        y: ty,
        size: fontSize,
        font: dateFont,
        color: rgb(0.78, 0.12, 0.12),
        rotate: degrees(pdfRotDeg),
        opacity,
      });
    }

    pageSet.add(pl.pageIndex + 1);
  }

  let crossPageApplied = false;
  if (crossPage?.enabled && pages.length >= 2) {
    crossPageApplied = true;
    const primary = sealMap.get('__primary')!;
    const n = pages.length;
    const wTotal = clamp(Number(crossPage.widthMm) || 42, 15, 160) * MM_TO_PT;
    const hTotal = wTotal * primary.aspect;
    const sliceW = wTotal / n;
    const opacity = clamp(Number(crossPage.opacity ?? 0.9) || 0.9, 0.15, 1);

    for (let i = 0; i < n; i++) {
      const page = pages[i];
      const box = page.getCropBox();
      const rawBottom = box.y + box.height * (1 - clamp(Number(crossPage.yRatio ?? 0.5), 0.05, 0.95)) - hTotal / 2;
      const yBottom = clamp(rawBottom, box.y + 4, Math.max(box.y + 4, box.y + box.height - hTotal - 4));
      const clipX = box.x + box.width - sliceW;
      // Slice index i shows slice [i*sliceW .. (i+1)*sliceW] aligned to the right edge across pages 1..N.
      const drawX = box.x + box.width - ((i + 1) / n) * wTotal;

      page.pushOperators(pushGraphicsState(), rectangle(clipX, yBottom, sliceW, hTotal), clip(), endPath());
      page.drawImage(primary.img, {
        x: drawX,
        y: yBottom,
        width: wTotal,
        height: hTotal,
        opacity,
      });
      page.pushOperators(popGraphicsState());
      pageSet.add(i + 1);
    }
  }

  if (wmImg) {
    const wmOpacity = clamp(Number(options?.watermarkOpacity ?? 0.24) || 0.24, 0.06, 0.65);
    const wmAspect = wmImg.height > 0 && wmImg.width > 0 ? wmImg.height / wmImg.width : 1.4;
    for (const page of pages) {
      const box = page.getCropBox();
      const wmW = box.width * 0.9;
      const wmH = Math.min(box.height * 0.9, wmW * wmAspect);
      const adjW = wmH / wmAspect;
      page.drawImage(wmImg, {
        x: box.x + (box.width - adjW) / 2,
        y: box.y + (box.height - wmH) / 2,
        width: adjW,
        height: wmH,
        opacity: wmOpacity,
      });
    }
  }

  if (!pageSet.size) {
    throw new Error('骑缝章至少需要 2 页 PDF；单页文档请在正文上点击放置印章');
  }

  const outBytes = await doc.save();
  return {
    bytes: outBytes,
    pageCount: pages.length,
    stampedPages: [...pageSet].sort((a, b) => a - b),
    crossPageApplied,
  };
}
