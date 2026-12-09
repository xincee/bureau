/** Browser-side white-paper red-seal PNG matting and raster-image seal compositing. */

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('无法加载图片内容'));
    img.src = src;
  });
}

/**
 * Convert a white-background photo/scan of a red physical seal into a clean transparent PNG.
 * Also safely scales already-transparent PNGs if cutout is skipped.
 */
export async function processSealImage(
  dataUrl: string,
  opts: { cutout?: boolean; threshold?: number; enhanceRed?: boolean; trim?: boolean; maxSide?: number } = {},
): Promise<string> {
  const img = await loadImageElement(dataUrl);
  const maxSide = opts.maxSide ?? 900;
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
  const w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
  const h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  if (opts.cutout !== false) {
    const thresh = clamp(Number(opts.threshold ?? 34), 8, 95);
    const lowCut = thresh * 0.65;
    const highCut = thresh * 1.45 + 18;
    const enhance = opts.enhanceRed !== false;

    for (let i = 0; i < d.length; i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      const origA = d[i + 3];
      if (origA < 8) {
        d[i + 3] = 0;
        continue;
      }
      const redness = r - Math.max(g, b);
      let alpha: number;
      if (redness <= lowCut) {
        alpha = 0;
      } else if (redness >= highCut) {
        alpha = origA;
      } else {
        const t = (redness - lowCut) / (highCut - lowCut);
        alpha = Math.min(origA, Math.round(t * 255));
      }
      d[i + 3] = alpha;
      if (alpha > 0 && enhance) {
        const weight = clamp((redness - lowCut) / Math.max(1, 160 - lowCut), 0, 1);
        d[i] = Math.round(r * (1 - 0.35 * weight) + 215 * (0.35 * weight));
        d[i + 1] = Math.round(g * (1 - 0.55 * weight));
        d[i + 2] = Math.round(b * (1 - 0.55 * weight));
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  let outCanvas = c;
  if (opts.trim !== false) {
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (d[(y * w + x) * 4 + 3] > 12) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX >= minX && maxY >= minY) {
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const pad = Math.max(8, Math.round(Math.max(bw, bh) * 0.04));
      const side = Math.max(bw, bh) + pad * 2;
      const trimmed = document.createElement('canvas');
      trimmed.width = side;
      trimmed.height = side;
      const tCtx = trimmed.getContext('2d')!;
      const dx = Math.round((side - bw) / 2);
      const dy = Math.round((side - bh) / 2);
      tCtx.drawImage(c, minX, minY, bw, bh, dx, dy, bw, bh);
      outCanvas = trimmed;
    }
  }

  // Cap payload length cleanly so DB rows remain lightweight.
  let qualityCanvas = outCanvas;
  let result = qualityCanvas.toDataURL('image/png');
  while (result.length > 2_400_000 && Math.max(qualityCanvas.width, qualityCanvas.height) > 360) {
    const down = document.createElement('canvas');
    down.width = Math.round(qualityCanvas.width * 0.72);
    down.height = Math.round(qualityCanvas.height * 0.72);
    down.getContext('2d')!.drawImage(qualityCanvas, 0, 0, down.width, down.height);
    qualityCanvas = down;
    result = qualityCanvas.toDataURL('image/png');
  }
  return result;
}

/** Render a repeating diagonal CJK/EN anti-misuse watermark PNG overlay. */
export function renderWatermarkPng(rawText: string, width = 1240, height = 1754): string {
  const text = String(rawText ?? '').trim().slice(0, 80);
  if (!text) return '';
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, width, height);
  const ink =
    typeof document !== 'undefined'
      ? getComputedStyle(document.documentElement).getPropertyValue('--danger').trim() || 'crimson'
      : 'crimson';
  ctx.fillStyle = ink;
  ctx.font = '600 30px "Microsoft YaHei UI", "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate((-32 * Math.PI) / 180);
  const stepX = Math.max(360, Math.round(text.length * 24 + 90));
  const stepY = 230;
  for (let y = -height; y <= height; y += stepY) {
    for (let x = -width; x <= width; x += stepX) {
      ctx.fillText(text, x + ((Math.round(y / stepY) % 2) * stepX) / 2, y);
    }
  }
  ctx.restore();
  return c.toDataURL('image/png');
}

/** Composite visual seals (supporting multiple seals + optional watermark) onto a raster image file. */
export async function compositeImageWithStamps(
  imgSrc: string,
  sealDataUrl: string,
  placements: { xRatio: number; yRatio: number; widthMm: number; rotationDeg?: number; opacity?: number; dateStamp?: string; sealImage?: string }[],
  nominalWidthMm = 210,
  watermarkDataUrl?: string,
): Promise<string> {
  if (!placements.length) throw new Error('请至少在图片上放置一枚印章');
  const uniqueUrls = [...new Set([sealDataUrl, ...placements.map((p) => p.sealImage).filter((x): x is string => Boolean(x))])];
  const [baseImg, ...sealImgs] = await Promise.all([loadImageElement(imgSrc), ...uniqueUrls.map((u) => loadImageElement(u))]);
  const sealMap = new Map<string, HTMLImageElement>();
  uniqueUrls.forEach((u, idx) => sealMap.set(u, sealImgs[idx]));

  const w = baseImg.naturalWidth || baseImg.width;
  const h = baseImg.naturalHeight || baseImg.height;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(baseImg, 0, 0, w, h);

  if (watermarkDataUrl) {
    const wmImg = await loadImageElement(watermarkDataUrl);
    ctx.save();
    ctx.globalAlpha = 0.24;
    ctx.drawImage(wmImg, 0, 0, w, h);
    ctx.restore();
  }

  for (const pl of placements) {
    const sealImg = sealMap.get(pl.sealImage || sealDataUrl) ?? sealImgs[0];
    const sealAspect = (sealImg.naturalHeight || sealImg.height) / Math.max(1, sealImg.naturalWidth || sealImg.width);
    const sw = clamp((Number(pl.widthMm) || 42) / nominalWidthMm, 0.06, 0.75) * w;
    const sh = sw * sealAspect;
    const cx = clamp(Number(pl.xRatio), 0, 1) * w;
    const cy = clamp(Number(pl.yRatio), 0, 1) * h;
    const rad = ((Number(pl.rotationDeg ?? 0) || 0) * Math.PI) / 180;
    ctx.save();
    ctx.globalAlpha = clamp(Number(pl.opacity ?? 0.92) || 0.92, 0.15, 1);
    ctx.translate(cx, cy);
    ctx.rotate(rad);
    ctx.drawImage(sealImg, -sw / 2, -sh / 2, sw, sh);
    const cleanDate = String(pl.dateStamp ?? '').replace(/[^\x20-\x7E]/g, '').trim().slice(0, 24);
    if (cleanDate) {
      const fontPx = Math.max(12, Math.round(sw * 0.11));
      ctx.font = `700 ${fontPx}px Arial, Helvetica, sans-serif`;
      ctx.fillStyle = 'hsl(0, 73%, 45%)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(cleanDate, 0, sh / 2 + sw * 0.04);
    }
    ctx.restore();
  }
  return c.toDataURL('image/png');
}
