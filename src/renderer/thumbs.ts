import { api, mediaUrl } from './api';
import { loadPdfjs } from './QuickLook';

const THUMB_W = 360;
const FRAME_W = 192;
const FRAMES = 8;

function wait<T extends Event>(el: EventTarget, ok: string, ms: number, fail = 'error'): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      cleanup();
      reject(new Error('timeout'));
    }, ms);
    const onOk = (e: Event) => {
      cleanup();
      resolve(e as T);
    };
    const onFail = () => {
      cleanup();
      reject(new Error('media-error'));
    };
    const cleanup = () => {
      clearTimeout(t);
      el.removeEventListener(ok, onOk);
      el.removeEventListener(fail, onFail);
    };
    el.addEventListener(ok, onOk, { once: true });
    el.addEventListener(fail, onFail, { once: true });
  });
}

function canvasFor(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

async function imageThumb(id: number) {
  const img = new Image();
  img.decoding = 'async';
  img.src = mediaUrl(id);
  await wait(img, 'load', 20000);
  const w = img.naturalWidth || 1;
  const h = img.naturalHeight || 1;
  const scale = Math.min(1, THUMB_W / w);
  const c = canvasFor(w * scale, h * scale);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return { thumb: c.toDataURL('image/jpeg', 0.82), width: img.naturalWidth, height: img.naturalHeight };
}

async function seek(v: HTMLVideoElement, t: number) {
  v.currentTime = t;
  await wait(v, 'seeked', 8000);
}

async function videoThumb(id: number) {
  const v = document.createElement('video');
  v.muted = true;
  v.preload = 'auto';
  v.playsInline = true;
  v.src = mediaUrl(id);
  try {
    await wait(v, 'loadeddata', 20000);
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    const w = v.videoWidth;
    const h = v.videoHeight;
    if (!w || !h) return { status: 'unsupported', duration: dur };
    await seek(v, Math.min(dur * 0.1, 3));
    const scale = Math.min(1, THUMB_W / w);
    const c = canvasFor(w * scale, h * scale);
    c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
    const thumb = c.toDataURL('image/jpeg', 0.8);
    // Hover-scrub strip: FRAMES frames side by side.
    let strip: string | undefined;
    if (dur > 1) {
      const fh = Math.round((FRAME_W * h) / w);
      const sc = canvasFor(FRAME_W * FRAMES, fh);
      const sctx = sc.getContext('2d')!;
      for (let i = 0; i < FRAMES; i++) {
        await seek(v, (dur * (i + 0.5)) / FRAMES);
        sctx.drawImage(v, i * FRAME_W, 0, FRAME_W, fh);
      }
      strip = sc.toDataURL('image/jpeg', 0.72);
    }
    return { thumb, strip, frames: strip ? FRAMES : 0, width: w, height: h, duration: dur };
  } catch (e: any) {
    // HEVC / ProRes / some MOV variants cannot be decoded by Chromium: show a typed placeholder.
    return { status: e?.message === 'timeout' ? 'error' : 'unsupported' };
  } finally {
    v.removeAttribute('src');
    v.load();
  }
}

async function pdfThumb(id: number, size: number) {
  if (size > 40 * 1024 * 1024) return { status: 'unsupported' };
  let task: any = null;
  const run = (async () => {
    const lib = await loadPdfjs();
    const res = await fetch(mediaUrl(id));
    if (!res.ok) throw new Error('fetch-failed');
    const data = new Uint8Array(await res.arrayBuffer());
    task = lib.getDocument({
      data, isEvalSupported: false, cMapUrl: 'suku://app/vendor/pdfjs/cmaps/', cMapPacked: true,
      standardFontDataUrl: 'suku://app/vendor/pdfjs/standard_fonts/', wasmUrl: 'suku://app/vendor/pdfjs/wasm/',
    });
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const vp1 = page.getViewport({ scale: 1 });
    const scale = Math.min(2, THUMB_W / Math.max(1, vp1.width));
    const vp = page.getViewport({ scale });
    const c = canvasFor(vp.width, vp.height);
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, canvas: c, viewport: vp }).promise;
    return { thumb: c.toDataURL('image/jpeg', 0.82), width: Math.round(vp1.width), height: Math.round(vp1.height) };
  })();
  try {
    return await Promise.race([
      run,
      new Promise<{ status: string }>((resolve) => setTimeout(() => resolve({ status: 'unsupported' }), 15000)),
    ]);
  } catch {
    return { status: 'unsupported' };
  } finally {
    void task?.destroy?.().catch(() => undefined);
  }
}

let running = false;
let stopped = false;

/** Background loop: create thumbnails for files that do not have one yet. */
export async function runThumbWorker(onBatch: (ids: number[]) => void) {
  if (running) return;
  running = true;
  stopped = false;
  try {
    for (;;) {
      if (stopped) break;
      const jobs = await api.thumbJobs(6);
      if (!jobs.length) break;
      const done: number[] = [];
      for (const j of jobs) {
        let data: Record<string, unknown>;
        try {
          if (j.ext?.toLowerCase() === 'pdf') data = await pdfThumb(j.id, j.size ?? 0);
          else data = j.kind === 'image' ? await imageThumb(j.id) : await videoThumb(j.id);
        } catch {
          data = { status: 'unsupported' };
        }
        await api.saveThumb(j.id, data);
        done.push(j.id);
      }
      onBatch(done);
    }
  } finally {
    running = false;
  }
}

export function stopThumbWorker() {
  stopped = true;
}
