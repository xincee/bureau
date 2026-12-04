/**
 * Hidden low-priority window: pulls PDF / image jobs from the main process, extracts the PDF text layer
 * (pdf.js) and runs OCR (tesseract.js, chi_sim + eng, bundled — nothing is downloaded), then reports the text.
 * Closes itself when there is nothing left to do.
 */
import { createWorker, type Worker } from 'tesseract.js';
import { cleanOcrText, looksScanned } from '../core/ocrtext';

const bridge = (window as unknown as { suku: { call: (method: string, ...args: unknown[]) => Promise<any> } }).suku;

interface Job { id: number; ext: string; name: string; size: number; kind: 'pdf' | 'image'; ocr: boolean }

const BASE = 'suku://app/vendor';
const MAX_PDF_TEXT_PAGES = 200;
const MAX_OCR_PAGES = 15;
const MAX_IMAGE_SIDE = 2400;
const MAX_BYTES = 150 * 1024 * 1024;

let worker: Worker | null = null;
let pdfjs: any = null;

const status = (s: string) => {
  document.getElementById('s')!.textContent = s;
};

async function getWorker() {
  if (!worker) {
    worker = await createWorker(['chi_sim', 'eng'], 1, {
      workerPath: `${BASE}/tesseract/worker.min.js`,
      corePath: `${BASE}/tesseract/tesseract-core-simd-lstm.wasm.js`,
      langPath: `${BASE}/tessdata`,
      cacheMethod: 'none',
      workerBlobURL: false,
      gzip: true,
    });
  }
  return worker;
}

async function getPdfjs() {
  if (!pdfjs) {
    // Plain static file served by the app; loaded on first use only.
    const url = [BASE, 'pdfjs/pdf.min.mjs'].join('/');
    pdfjs = await import(url);
    pdfjs.GlobalWorkerOptions.workerSrc = `${BASE}/pdfjs/pdf.worker.min.mjs`;
  }
  return pdfjs;
}

async function fetchBytes(id: number) {
  const r = await fetch(`suku://app/media/${id}`);
  if (!r.ok) throw new Error(`读取失败 ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

async function ocrCanvas(c: HTMLCanvasElement | OffscreenCanvas) {
  const w = await getWorker();
  const { data } = await w.recognize(c as any);
  // Photos without text give low confidence noise.
  if ((data.confidence ?? 0) < 40) return '';
  return cleanOcrText(data.text ?? '');
}

function toCanvas(src: ImageBitmap) {
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(src.width * scale));
  c.height = Math.max(1, Math.round(src.height * scale));
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

async function doImage(job: Job) {
  const bytes = await fetchBytes(job.id);
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart]));
  const c = toCanvas(bmp);
  bmp.close();
  const text = await ocrCanvas(c);
  return { status: 'ok', text, method: 'ocr' };
}

async function doPdf(job: Job) {
  const lib = await getPdfjs();
  const data = await fetchBytes(job.id);
  const task = lib.getDocument({
    data,
    isEvalSupported: false,
    cMapUrl: `${BASE}/pdfjs/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${BASE}/pdfjs/standard_fonts/`,
    wasmUrl: `${BASE}/pdfjs/wasm/`,
    useSystemFonts: false,
  });
  try {
    const doc = await task.promise;
    const parts: string[] = [];
    const pages = Math.min(doc.numPages, MAX_PDF_TEXT_PAGES);
    for (let i = 1; i <= pages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      parts.push(tc.items.map((it: any) => (it.str ?? '') + (it.hasEOL ? '\n' : '')).join(''));
      page.cleanup();
    }
    const layer = parts.join('\n');
    if (!looksScanned(layer, pages)) return { status: 'ok', text: layer, method: 'pdf-text' };
    if (!job.ocr) return { status: 'skipped', text: '', method: '' };
    const out: string[] = [];
    for (let i = 1; i <= Math.min(doc.numPages, MAX_OCR_PAGES); i++) {
      status(`识别 ${job.name} 第 ${i} 页`);
      const page = await doc.getPage(i);
      const vp1 = page.getViewport({ scale: 1 });
      const scale = Math.min(3, 2000 / Math.max(vp1.width, vp1.height));
      const vp = page.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.round(vp.width);
      c.height = Math.round(vp.height);
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, canvas: c, viewport: vp }).promise;
      out.push(await ocrCanvas(c));
      page.cleanup();
    }
    return { status: 'ok', text: [layer.trim(), ...out].filter(Boolean).join('\n'), method: 'ocr' };
  } finally {
    // pdf.js 6: the loading task owns the document and its worker.
    await task.destroy().catch(() => undefined);
  }
}

async function loop() {
  let idleRounds = 0;
  for (;;) {
    const jobs: Job[] = await bridge.call('contentJobs', 1);
    if (!jobs.length) {
      if (++idleRounds >= 3) break;
      await new Promise((r) => setTimeout(r, 4000));
      continue;
    }
    idleRounds = 0;
    for (const job of jobs) {
      status(`处理 ${job.name}`);
      let res: { status: string; text?: string; method?: string };
      try {
        if (job.size > MAX_BYTES) res = { status: 'skipped' };
        else res = job.kind === 'pdf' ? await doPdf(job) : await doImage(job);
      } catch (e: any) {
        console.warn('content job failed', job.id, String(e?.message ?? e).slice(0, 200));
        res = { status: 'error' };
      }
      await bridge.call('saveContentResult', job.id, res);
      // Leave CPU to the rest of the machine between files.
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  status('空闲');
  try {
    await worker?.terminate();
  } catch {
    /* ignore */
  }
  window.close();
}

void loop();
