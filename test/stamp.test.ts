import path from 'node:path';
import zlib from 'node:zlib';
import { PDFDocument, rgb } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { nextStampedPath, parsePngDataUrl, stampPdfBytes } from '../src/core/stamp';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function makeRedSealPng(size = 64): Uint8Array {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const half = (size - 1) / 2;
  const outer = size * 0.44;
  const inner = size * 0.34;
  for (let y = 0; y < size; y++) {
    const rowOff = y * (1 + size * 4);
    raw[rowOff] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - half;
      const dy = y - half;
      const d = Math.hypot(dx, dy);
      const off = rowOff + 1 + x * 4;
      const inRing = (d <= outer && d >= inner) || d <= size * 0.14;
      if (inRing) {
        raw[off] = 215;
        raw[off + 1] = 28;
        raw[off + 2] = 28;
        raw[off + 3] = 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return new Uint8Array(
    Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]),
  );
}

async function makePdf(numPages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < numPages; i++) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawRectangle({ x: 40, y: 740, width: 200, height: 24, color: rgb(0.9, 0.9, 0.95) });
  }
  return await doc.save();
}

describe('offline PDF e-seal stamping engine', () => {
  it('embeds face stamps + multi-page cross-page seam stamp (骑缝章) cleanly', async () => {
    const srcPdf = await makePdf(3);
    const pngBytes = makeRedSealPng(64);
    const dataUrl = `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`;
    const parsed = parsePngDataUrl(dataUrl);
    expect(parsed.length).toBe(pngBytes.length);

    const res = await stampPdfBytes(
      srcPdf,
      parsed,
      [
        { pageIndex: 0, xRatio: 0.72, yRatio: 0.78, widthMm: 42, rotationDeg: -10, opacity: 0.9 },
        { pageIndex: 2, xRatio: 0.5, yRatio: 0.5, widthMm: 42 },
      ],
      { enabled: true, widthMm: 42, yRatio: 0.5, opacity: 0.9 },
    );

    expect(res.pageCount).toBe(3);
    expect(res.crossPageApplied).toBe(true);
    expect(res.stampedPages).toEqual([1, 2, 3]);
    expect(Buffer.from(res.bytes.slice(0, 5)).toString('ascii')).toBe('%PDF-');
    expect(res.bytes.length).toBeGreaterThan(srcPdf.length);

    const reloaded = await PDFDocument.load(res.bytes);
    expect(reloaded.getPageCount()).toBe(3);
  });

  it('rejects empty placements / single-page crossPage / invalid PNG / out-of-range pages', async () => {
    const onePage = await makePdf(1);
    const pngBytes = makeRedSealPng(32);

    await expect(stampPdfBytes(onePage, pngBytes, [])).rejects.toThrow(/至少/);
    await expect(stampPdfBytes(onePage, pngBytes, [], { enabled: true, widthMm: 42, yRatio: 0.5 })).rejects.toThrow(/至少需要 2 页/);
    await expect(stampPdfBytes(onePage, pngBytes, [{ pageIndex: 1, xRatio: 0.5, yRatio: 0.5, widthMm: 42 }])).rejects.toThrow(/超出范围/);
    expect(() => parsePngDataUrl('data:image/jpeg;base64,AAAA')).toThrow(/PNG/);
    expect(() => parsePngDataUrl('data:image/png;base64,bm90LXBuZw==')).toThrow(/无效/);
  });

  it('generates non-destructive suffixed output paths without overwriting', () => {
    const dir = path.join('D:', 'docs');
    const first = nextStampedPath(dir, '形式发票-PI2026.pdf', '.pdf', () => false);
    expect(path.basename(first)).toBe('形式发票-PI2026-已盖章.pdf');

    const taken = new Set([path.join(dir, '形式发票-PI2026-已盖章.pdf')]);
    const second = nextStampedPath(dir, '形式发票-PI2026-已盖章.pdf', '.pdf', (p) => taken.has(p));
    expect(path.basename(second)).toBe('形式发票-PI2026-已盖章-2.pdf');
  });
});
