import React, { useEffect, useRef, useState } from 'react';
import { api, fmtDuration, fmtSize, mediaUrl, type FileRow } from './api';
import { Thumb } from './Grid';
import { attempt, Icon } from './ui';

const TEXT_EXT = new Set(['txt', 'md', 'csv', 'tsv', 'json', 'log', 'xml', 'ini', 'srt', 'yaml', 'yml', 'htm', 'html']);
const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'svg', 'ico']);
const VIDEO_EXT = new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv', 'ogv']);
const AUDIO_EXT = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac']);

let pdfjsPromise: Promise<any> | null = null;
export function loadPdfjs() {
  if (!pdfjsPromise) {
    const url = ['suku://app', 'vendor/pdfjs/pdf.min.mjs'].join('/');
    pdfjsPromise = import(url).then((m: any) => {
      m.GlobalWorkerOptions.workerSrc = 'suku://app/vendor/pdfjs/pdf.worker.min.mjs';
      return m;
    });
  }
  return pdfjsPromise;
}

function PdfView({ f }: { f: FileRow }) {
  const ref = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState('正在打开 PDF…');
  useEffect(() => {
    let task: any = null;
    let cancelled = false;
    (async () => {
      try {
        const lib = await loadPdfjs();
        if (f.size > 200 * 1024 * 1024) throw new Error('文件太大，请用默认程序打开');
        const data = new Uint8Array(await (await fetch(mediaUrl(f.id))).arrayBuffer());
        if (cancelled) return;
        task = lib.getDocument({
          data, isEvalSupported: false, cMapUrl: 'suku://app/vendor/pdfjs/cmaps/', cMapPacked: true,
          standardFontDataUrl: 'suku://app/vendor/pdfjs/standard_fonts/', wasmUrl: 'suku://app/vendor/pdfjs/wasm/',
        });
        const doc = await task.promise;
        const pages = Math.min(doc.numPages, 20);
        setInfo(`${doc.numPages} 页${doc.numPages > pages ? `（预览前 ${pages} 页）` : ''}`);
        const box = ref.current!;
        const width = Math.min(box.clientWidth - 24, 1000);
        for (let i = 1; i <= pages && !cancelled; i++) {
          const page = await doc.getPage(i);
          const vp1 = page.getViewport({ scale: 1 });
          const scale = (width / vp1.width) * (window.devicePixelRatio || 1);
          const vp = page.getViewport({ scale });
          const c = document.createElement('canvas');
          c.width = Math.round(vp.width);
          c.height = Math.round(vp.height);
          c.style.width = `${Math.round(vp.width / (window.devicePixelRatio || 1))}px`;
          c.className = 'ql-page';
          box.appendChild(c);
          await page.render({ canvasContext: c.getContext('2d')!, canvas: c, viewport: vp }).promise;
        }
      } catch (e: any) {
        if (!cancelled) setInfo(`无法预览这个 PDF：${e?.message ?? e}`);
      }
    })();
    return () => {
      cancelled = true;
      void task?.destroy().catch(() => undefined);
    };
  }, [f.id]);
  return (
    <div className="ql-pdf" data-testid="ql-pdf">
      <div className="ql-info">{info}</div>
      <div ref={ref} className="ql-pages" />
    </div>
  );
}

function TextView({ f }: { f: FileRow }) {
  const [t, setT] = useState<{ text: string; note: string } | null>(null);
  useEffect(() => {
    setT(null);
    (async () => {
      if (TEXT_EXT.has(f.ext.toLowerCase())) {
        const r = await attempt(() => api.previewText(f.id));
        setT(r ? { text: r.text, note: r.truncated ? '只显示开头 256 KB' : '' } : { text: '', note: '无法读取' });
      } else {
        const r = await api.getFileText(f.id);
        setT({ text: r.text, note: r.text ? `提取的文字（${r.method === 'ocr' ? 'OCR 识别' : '文档文字'}）` : '' });
      }
    })();
  }, [f.id]);
  if (!t) return <div className="ql-info">加载中…</div>;
  if (!t.text) return null;
  return (
    <div className="ql-text-wrap">
      {t.note && <div className="ql-info">{t.note}</div>}
      <pre className="ql-text" data-testid="ql-text">{t.text}</pre>
    </div>
  );
}

/** Spacebar quick preview (image / video / PDF / text), like Finder's Quick Look. ←/→ switch, Space/Esc close. */
export function QuickLook({ f, onClose, onStep }: { f: FileRow; onClose: () => void; onStep: (d: number) => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === ' ' || e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        onStep(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        onStep(-1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        void attempt(() => api.openFile(f.id));
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [f.id, onClose, onStep]);
  const ext = f.ext.toLowerCase();
  const offline = !f.rootOnline;
  let body: React.ReactNode;
  if (offline) body = <div className="ql-fallback"><Thumb f={f} hover={false} /><div className="ql-info">所在磁盘未连接，只能看缩略图</div></div>;
  else if (IMAGE_EXT.has(ext)) body = <img className="ql-media" src={mediaUrl(f.id)} alt="" data-testid="ql-image" />;
  else if (VIDEO_EXT.has(ext) || f.kind === 'video') body = <video className="ql-media" src={mediaUrl(f.id)} autoPlay controls data-testid="ql-video" />;
  else if (AUDIO_EXT.has(ext)) body = <audio src={mediaUrl(f.id)} autoPlay controls />;
  else if (ext === 'pdf') body = <PdfView f={f} />;
  else
    body = (
      <div className="ql-docs">
        <TextView f={f} />
        <div className="ql-fallback small-thumb"><Thumb f={f} hover={false} /><div className="ql-info">这种格式不能直接预览，按 Enter 用默认程序打开</div></div>
      </div>
    );
  return (
    <div className="quicklook" data-testid="quicklook" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ql-box">
        <div className="ql-head">
          <b className="ql-name">{f.name}</b>
          <span className="muted small">{fmtSize(f.size)}{f.width ? ` · ${f.width}×${f.height}` : ''}{f.duration ? ` · ${fmtDuration(f.duration)}` : ''}</span>
          <div className="spacer" />
          <span className="muted small">←/→ 切换 · Enter 打开 · 空格/Esc 关闭</span>
          <button className="icon-btn" onClick={() => attempt(() => api.openFile(f.id))} title="用默认程序打开"><Icon name="open" /></button>
          <button className="icon-btn" onClick={onClose} title="关闭"><Icon name="x" /></button>
        </div>
        <div className="ql-body">{body}</div>
      </div>
    </div>
  );
}
