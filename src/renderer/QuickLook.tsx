import React, { useEffect, useRef, useState } from 'react';
import { api, fmtDuration, fmtSize, mediaUrl, type FileRow, type SpreadsheetPreview } from './api';
import { Thumb } from './Grid';
import { useLocale } from './i18n';
import { attempt, Icon } from './ui';

const TEXT_EXT = new Set(['txt', 'md', 'json', 'log', 'xml', 'ini', 'srt', 'yaml', 'yml', 'htm', 'html']);
const TABLE_EXT = new Set(['csv', 'tsv', 'xlsx', 'xlsm']);
const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'svg', 'ico']);
const STAMPABLE_EXT = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp']);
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
  const { bi } = useLocale();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const docRef = useRef<any>(null);
  const textCacheRef = useRef<Map<number, string>>(new Map());
  const [info, setInfo] = useState(() => bi('正在打开 PDF…', 'Loading PDF…'));
  const [numPages, setNumPages] = useState(0);
  const [pageNo, setPageNo] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [rotateDeg, setRotateDeg] = useState(0);
  const [findQ, setFindQ] = useState('');
  const [hits, setHits] = useState<{ page: number; excerpt: string }[]>([]);
  const [hitIdx, setHitIdx] = useState(0);

  useEffect(() => {
    let task: any = null;
    let cancelled = false;
    setNumPages(0);
    setPageNo(1);
    setZoom(1);
    setRotateDeg(0);
    setHits([]);
    setHitIdx(0);
    textCacheRef.current = new Map();
    setInfo(bi('正在打开 PDF…', 'Loading PDF…'));
    (async () => {
      try {
        const lib = await loadPdfjs();
        if (f.size > 200 * 1024 * 1024) throw new Error(bi('文件太大，请用默认程序打开', 'File too large — open in default app'));
        const data = new Uint8Array(await (await fetch(mediaUrl(f.id))).arrayBuffer());
        if (cancelled) return;
        task = lib.getDocument({
          data, isEvalSupported: false, cMapUrl: 'suku://app/vendor/pdfjs/cmaps/', cMapPacked: true,
          standardFontDataUrl: 'suku://app/vendor/pdfjs/standard_fonts/', wasmUrl: 'suku://app/vendor/pdfjs/wasm/',
        });
        const doc = await task.promise;
        if (cancelled) {
          void doc.destroy().catch(() => undefined);
          return;
        }
        docRef.current = doc;
        setNumPages(doc.numPages);
        setInfo('');
      } catch (e: any) {
        if (!cancelled) setInfo(bi(`无法预览这个 PDF：${e?.message ?? e}`, `Unable to preview PDF: ${e?.message ?? e}`));
      }
    })();
    return () => {
      cancelled = true;
      const oldDoc = docRef.current;
      docRef.current = null;
      void oldDoc?.destroy?.().catch(() => undefined);
      void task?.destroy?.().catch(() => undefined);
    };
  }, [f.id]);

  useEffect(() => {
    const doc = docRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || !numPages) return;
    let cancelled = false;
    let renderTask: any = null;
    (async () => {
      try {
        const page = await doc.getPage(pageNo);
        if (cancelled) return;
        const vp1 = page.getViewport({ scale: 1, rotation: rotateDeg });
        const containerW = Math.min(Math.max(520, (canvas.parentElement?.clientWidth ?? 900) - 48), 1100);
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const scale = (containerW / Math.max(1, vp1.width)) * zoom * dpr;
        const vp = page.getViewport({ scale, rotation: rotateDeg });
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        canvas.style.width = `${Math.round(vp.width / dpr)}px`;
        canvas.style.height = `${Math.round(vp.height / dpr)}px`;
        renderTask = page.render({ canvasContext: canvas.getContext('2d')!, canvas, viewport: vp });
        await renderTask.promise;
      } catch (e: any) {
        if (!cancelled && !/cancelled/i.test(String(e?.message ?? e))) {
          setInfo(bi(`渲染第 ${pageNo} 页失败`, `Failed to render page ${pageNo}`));
        }
      }
    })();
    return () => {
      cancelled = true;
      renderTask?.cancel?.();
    };
  }, [numPages, pageNo, zoom, rotateDeg]);

  const runSearch = async (dir = 1) => {
    const doc = docRef.current;
    const q = findQ.trim().toLowerCase();
    if (!doc || !q) {
      setHits([]);
      return;
    }
    if (hits.length && dir !== 0) {
      const next = (hitIdx + dir + hits.length) % hits.length;
      setHitIdx(next);
      setPageNo(hits[next].page);
      return;
    }
    const found: { page: number; excerpt: string }[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const cached = textCacheRef.current.get(i);
      let pageText: string;
      if (cached !== undefined) {
        pageText = cached;
      } else {
        const p = await doc.getPage(i);
        const tc = await p.getTextContent();
        pageText = (tc.items as any[]).map((it) => String(it?.str ?? '')).join(' ');
        textCacheRef.current.set(i, pageText);
      }
      const pos = pageText.toLowerCase().indexOf(q);
      if (pos >= 0) {
        found.push({ page: i, excerpt: pageText.slice(Math.max(0, pos - 24), pos + q.length + 36) });
      }
    }
    setHits(found);
    setHitIdx(0);
    if (found.length) setPageNo(found[0].page);
  };

  return (
    <div className="ql-pdf" data-testid="ql-pdf">
      <div className="ql-pdf-bar">
        <button type="button" className="btn btn-xs" disabled={pageNo <= 1} onClick={() => setPageNo((p) => Math.max(1, p - 1))} data-testid="ql-pdf-prev">◀</button>
        <input
          type="number"
          className="input input-xs mono"
          style={{ width: 54, textAlign: 'center' }}
          min={1}
          max={Math.max(1, numPages)}
          value={pageNo}
          onChange={(e) => {
            const v = Math.floor(Number(e.target.value));
            if (v >= 1 && v <= numPages) setPageNo(v);
          }}
        />
        <span className="mono small muted">/ {numPages || '—'} {bi('页', 'p')}</span>
        <button type="button" className="btn btn-xs" disabled={!numPages || pageNo >= numPages} onClick={() => setPageNo((p) => Math.min(numPages, p + 1))} data-testid="ql-pdf-next">▶</button>
        <span className="pb-sep" />
        <button type="button" className="btn btn-xs" onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.2).toFixed(2)))}>-</button>
        <span className="mono small">{Math.round(zoom * 100)}%</span>
        <button type="button" className="btn btn-xs" onClick={() => setZoom((z) => Math.min(2.4, +(z + 0.2).toFixed(2)))}>+</button>
        <button type="button" className="btn btn-xs" onClick={() => setRotateDeg((d) => (d + 90) % 360)} title={bi('旋转 90°', 'Rotate 90°')}>↻</button>
        <span className="pb-sep" />
        <input
          className="input input-xs"
          style={{ width: 170 }}
          value={findQ}
          onChange={(e) => { setFindQ(e.target.value); setHits([]); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void runSearch(hits.length ? 1 : 0); } }}
          placeholder={bi('PDF 内搜词 (Enter)…', 'Find in PDF…')}
          data-testid="ql-pdf-search"
        />
        <button type="button" className="btn btn-xs" disabled={!numPages || !findQ.trim()} onClick={() => void runSearch(hits.length ? 1 : 0)}>
          {bi('查找', 'Find')}
        </button>
        {hits.length > 0 && <span className="mono small">{hitIdx + 1}/{hits.length} · P{hits[hitIdx].page}</span>}
      </div>
      {info && <div className="ql-info">{info}</div>}
      {hits[hitIdx] && <div className="ql-info">…{hits[hitIdx].excerpt}…</div>}
      <div className="ql-pages">
        <canvas ref={canvasRef} className="ql-page" />
      </div>
    </div>
  );
}

function SpreadsheetView({ f }: { f: FileRow }) {
  const { bi } = useLocale();
  const [data, setData] = useState<SpreadsheetPreview | null>(null);
  const [err, setErr] = useState('');
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    setData(null);
    setErr('');
    setIdx(0);
    void api.previewTable(f.id).then(setData, (e: any) => setErr(String(e?.message ?? e)));
  }, [f.id]);
  if (err) return <div className="ql-info">{err}</div>;
  if (!data) return <div className="ql-info">{bi('正在解析表格…', 'Loading spreadsheet…')}</div>;
  const sheet = data.sheets[idx] ?? data.sheets[0];
  const header = sheet?.rows[0] ?? [];
  const body = sheet?.rows.slice(1) ?? [];
  return (
    <div className="ql-table-wrap" data-testid="ql-table">
      <div className="ql-pdf-bar">
        {data.sheets.map((s, i) => (
          <button key={s.name} type="button" className={`btn btn-xs ${i === idx ? 'btn-primary' : ''}`} onClick={() => setIdx(i)}>
            {s.name} ({s.rows.length})
          </button>
        ))}
        <span className="spacer" />
        {data.truncated && <span className="muted small">{bi('已截取前 200 行 × 30 列预览', 'Showing first 200 rows × 30 cols')}</span>}
      </div>
      <div className="ql-table-scroll">
        {!sheet || !sheet.rows.length ? (
          <div className="ql-info">{bi('工作表为空', 'Empty sheet')}</div>
        ) : (
          <table className="list ql-table">
            <thead>
              <tr>{header.map((c, ci) => <th key={ci}>{c || `C${ci + 1}`}</th>)}</tr>
            </thead>
            <tbody>
              {body.map((r, ri) => (
                <tr key={ri}>{header.map((_, ci) => <td key={ci}>{r[ci] ?? ''}</td>)}</tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function TextView({ f }: { f: FileRow }) {
  const { bi } = useLocale();
  const [t, setT] = useState<{ text: string; note: string } | null>(null);
  useEffect(() => {
    setT(null);
    (async () => {
      if (TEXT_EXT.has(f.ext.toLowerCase())) {
        const r = await attempt(() => api.previewText(f.id));
        setT(r ? { text: r.text, note: r.truncated ? bi('只显示开头 256 KB', 'Showing first 256 KB') : '' } : { text: '', note: bi('无法读取', 'Unreadable') });
      } else {
        const r = await api.getFileText(f.id);
        setT({ text: r.text, note: r.text ? bi(`提取的文字（${r.method === 'ocr' ? 'OCR 识别' : '文档文字'}）`, `Extracted text (${r.method === 'ocr' ? 'OCR' : 'Document'})`) : '' });
      }
    })();
  }, [f.id]);
  if (!t) return <div className="ql-info">{bi('加载中…', 'Loading…')}</div>;
  if (!t.text) return null;
  return (
    <div className="ql-text-wrap">
      {t.note && <div className="ql-info">{t.note}</div>}
      <pre className="ql-text" data-testid="ql-text">{t.text}</pre>
    </div>
  );
}

/** Spacebar quick preview (image / video / PDF / spreadsheets / text), like Finder's Quick Look. */
export function QuickLook({ f, onClose, onStep, onStamp }: { f: FileRow; onClose: () => void; onStep: (d: number) => void; onStamp?: (f: FileRow) => void }) {
  const { bi } = useLocale();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (inInput) {
        return;
      } else if (e.key === ' ') {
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
  if (offline) body = <div className="ql-fallback"><Thumb f={f} hover={false} /><div className="ql-info">{bi('所在磁盘未连接，只能看缩略图', 'Drive offline — showing cached thumbnail only')}</div></div>;
  else if (IMAGE_EXT.has(ext)) body = <img className="ql-media" src={mediaUrl(f.id)} alt="" data-testid="ql-image" />;
  else if (VIDEO_EXT.has(ext) || f.kind === 'video') body = <video className="ql-media" src={mediaUrl(f.id)} autoPlay controls data-testid="ql-video" />;
  else if (AUDIO_EXT.has(ext)) body = <audio src={mediaUrl(f.id)} autoPlay controls />;
  else if (ext === 'pdf') body = <PdfView f={f} />;
  else if (TABLE_EXT.has(ext)) body = <SpreadsheetView f={f} />;
  else
    body = (
      <div className="ql-docs">
        <TextView f={f} />
        <div className="ql-fallback small-thumb"><Thumb f={f} hover={false} /><div className="ql-info">{bi('这种格式不能直接预览，按 Enter 用默认程序打开', 'Inline preview unavailable — press Enter to open with default app')}</div></div>
      </div>
    );
  return (
    <div className="quicklook" data-testid="quicklook" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ql-box">
        <div className="ql-head">
          <b className="ql-name">{f.name}</b>
          <span className="muted small">{fmtSize(f.size)}{f.width ? ` · ${f.width}×${f.height}` : ''}{f.duration ? ` · ${fmtDuration(f.duration)}` : ''}</span>
          <div className="spacer" />
          <span className="muted small">{bi('←/→ 切换 · Enter 打开 · 空格/Esc 关闭', '←/→ Step · Enter Open · Space/Esc Close')}</span>
          {!offline && onStamp && STAMPABLE_EXT.has(ext) && (
            <button className="btn btn-xs btn-primary" onClick={() => onStamp(f)} data-testid="ql-stamp"><Icon name="review" size={13} /> {bi('盖章', 'Stamp')}</button>
          )}
          <button className="icon-btn" onClick={() => attempt(() => api.openFile(f.id))} title={bi('用默认程序打开', 'Open with default app')}><Icon name="open" /></button>
          <button className="icon-btn" onClick={onClose} title={bi('关闭', 'Close')}><Icon name="x" /></button>
        </div>
        <div className="ql-body">{body}</div>
      </div>
    </div>
  );
}
