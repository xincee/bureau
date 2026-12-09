import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { biText } from './i18n';

const PATHS: Record<string, string> = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 16-4.3-4.3',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  folderPlus: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zm9 3v6m-3-3h6',
  inbox: 'M4 13h4l2 3h4l2-3h4M4 13l2-8h12l2 8v6H4z',
  grid: 'M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  video: 'M4 6h11v12H4zm11 4 5-3v10l-5-3',
  image: 'M4 5h16v14H4zm0 11 5-5 4 4 3-3 4 4M15 9h.01',
  file: 'M7 3h7l5 5v13H7zM14 3v5h5',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm8 3-2-.6-.6-1.5 1-1.8-1.5-1.5-1.8 1-1.5-.6L13 4h-2l-.6 2-1.5.6-1.8-1-1.5 1.5 1 1.8L6 10.4 4 11v2l2 .6.6 1.5-1 1.8 1.5 1.5 1.8-1 1.5.6.6 2h2l.6-2 1.5-.6 1.8 1 1.5-1.5-1-1.8.6-1.5 2-.6z',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  wand: 'M5 19 16 8m-3-3 3 3M18 3v3m-1.5-1.5h3M20 10v2m-1-1h2M9 3v2M8 4h2',
  lock: 'M6 11h12v9H6zm2 0V8a4 4 0 1 1 8 0v3',
  tag: 'M3 12V4h8l9 9-8 8zM7.5 8h.01',
  clock: 'M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
  layers: 'M12 3 3 8l9 5 9-5zM3 13l9 5 9-5',
  copy: 'M8 8h11v11H8zM5 16V5h11',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5m4-1v5l3 2',
  x: 'M6 6l12 12M18 6 6 18',
  check: 'M5 12l5 5 9-10',
  open: 'M14 4h6v6m0-6-9 9M18 14v5H5V6h5',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  smart: 'M4 5h16l-6 8v6l-4-2v-4z',
  bell: 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4zm4 4h4',
  share: 'M16 6l-8 5 8 5M18 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM6 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm12 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  scan: 'M4 8V4h4m8 0h4v4m0 8v4h-4M8 20H4v-4M8 12h8',
  dup: 'M9 9h10v10H9zM5 15V5h10',
  undo: 'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3',
  plus: 'M12 5v14M5 12h14',
  offline: 'M3 3l18 18M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 5-2.7M2 9.5a15 15 0 0 1 4.5-2.8m6-1.2a15 15 0 0 1 9.5 4M12 20h.01',
  drive: 'M3 14h18v5H3zm0 0 3-9h12l3 9M7 17h.01',
  home: 'M4 11 12 4l8 7v9h-5v-6H9v6H4z',
  book: 'M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zm0 13a3 3 0 0 1 3-3h10M9 8h5',
  board: 'M3 4h18v16H3zM7 8h4v3H7zm6 0h4v6h-4zM7 14h4v2H7m4-6.5h2',
  note: 'M5 4h14v11l-5 5H5zm9 16v-5h5',
  review: 'M9 11l2 2 4-4m5 2a8 8 0 1 1-16 0 8 8 0 0 1 16 0z',
  diff: 'M7 3v12m0 0-3-3m3 3 3-3M17 21V9m0 0-3 3m3-3 3 3',
  command: 'M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z',
  word: 'M5 3h10l4 4v14H5zM8 10l1.5 6L11 12l1.5 4L14 10',
  text: 'M5 6V4h14v2M12 4v16m-3 0h6',
  frame: 'M4 7V4h3m10 0h3v3m0 10v3h-3M7 20H4v-3M8 8h8v8H8z',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  hand: 'M8 13V5.5a1.5 1.5 0 0 1 3 0V12m0-7.5a1.5 1.5 0 0 1 3 0V12m0-5.5a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7L3 14.5a1.5 1.5 0 0 1 2.5-1.6L8 15',
  pointer: 'M5 3l14 8-6 2-3 6z',
  archive: 'M3 4h18v4H3zm2 4v12h14V8M10 12h4',
  undoArrow: 'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3',
  redo: 'M15 14l5-5-5-5m5 5H9a5 5 0 0 0 0 10h3',
  fit: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  zoomIn: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 16-4.3-4.3M11 8v6m-3-3h6',
  zoomOut: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 16-4.3-4.3M8 11h6',
  alignLeft: 'M4 3v18M8 7h10v4H8zm0 6h6v4H8z',
  alignTop: 'M3 4h18M7 8v10h4V8zm6 0v6h4V8z',
  alignCx: 'M12 3v18M7 7h10v4H7zm2 6h6v4H9z',
  alignCy: 'M3 12h18M7 7v10h4V7zm6 2v6h4V9z',
  distH: 'M4 3v18m16-18v18M9 8h6v8H9z',
  distV: 'M3 4h18M3 20h18M8 9v6h8V9z',
  ai: 'M12 3l1.8 4.7 4.7 1.8-4.7 1.8L12 16l-1.8-4.7-4.7-1.8 4.7-1.8zM18.5 14l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z',
  box: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  phone: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm4 16h.01',
  clipboard: 'M9 4h6v3H9zm-3 2H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1h-1',
};

export function Icon({ name, size = 16, className = '' }: { name: keyof typeof PATHS | string; size?: number; className?: string }) {
  return (
    <svg className={`icon ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name] ?? PATHS.file} />
    </svg>
  );
}

export function Modal({ title, onClose, children, footer, width = 640, className = '' }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; width?: number; className?: string }) {
  const mask = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Only the top-most dialog closes (nested dialogs, e.g. a confirm over an editor).
      const all = document.querySelectorAll('.modal-mask');
      if (all[all.length - 1] !== mask.current) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div className="modal-mask" ref={mask} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${className}`} style={{ width }} role="dialog">
        <div className="modal-head">
          <div className="modal-title">{title}</div>
          <button className="icon-btn" onClick={onClose} title={biText('关闭 (Esc)', 'Close (Esc)')}>
            <Icon name="x" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'ok' | 'error';
}

let toastSeq = 0;
const listeners = new Set<(t: Toast[]) => void>();
let toasts: Toast[] = [];
export function toast(text: string, kind: Toast['kind'] = 'info') {
  const t = { id: ++toastSeq, text, kind };
  toasts = [...toasts, t].slice(-4);
  listeners.forEach((l) => l(toasts));
  setTimeout(() => {
    toasts = toasts.filter((x) => x.id !== t.id);
    listeners.forEach((l) => l(toasts));
  }, kind === 'error' ? 7000 : 3500);
}
export function Toasts() {
  const [list, setList] = useState<Toast[]>([]);
  useEffect(() => {
    listeners.add(setList);
    return () => void listeners.delete(setList);
  }, []);
  return (
    <div className="toasts">
      {list.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

/** Run an async action and report errors as a toast. */
export async function attempt<T>(fn: () => Promise<T>, okText?: string): Promise<T | undefined> {
  try {
    const r = await fn();
    if (okText) toast(okText, 'ok');
    return r;
  } catch (e: any) {
    toast(e?.message ?? String(e), 'error');
    return undefined;
  }
}

type ConfirmReq = { title: string; body: React.ReactNode; ok: string; danger?: boolean; resolve: (v: boolean) => void };
let confirmSetter: ((r: ConfirmReq | null) => void) | null = null;
export function confirmDialog(title: string, body: React.ReactNode, ok?: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => confirmSetter?.({ title, body, ok: ok ?? biText('确定', 'Confirm'), danger, resolve }));
}
export function ConfirmHost() {
  const [req, setReq] = useState<ConfirmReq | null>(null);
  useEffect(() => {
    confirmSetter = setReq;
    return () => {
      confirmSetter = null;
    };
  }, []);
  if (!req) return null;
  const done = (v: boolean) => {
    req.resolve(v);
    setReq(null);
  };
  return (
    <Modal
      title={req.title}
      onClose={() => done(false)}
      width={460}
      footer={
        <>
          <button className="btn" onClick={() => done(false)}>{biText('取消', 'Cancel')}</button>
          <button className={`btn ${req.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => done(true)} autoFocus>
            {req.ok}
          </button>
        </>
      }
    >
      <div className="confirm-body">{req.body}</div>
    </Modal>
  );
}

type PromptReq = { title: string; label: string; value: string; resolve: (v: string | null) => void };
let promptSetter: ((r: PromptReq | null) => void) | null = null;
export function promptDialog(title: string, label: string, value = ''): Promise<string | null> {
  return new Promise((resolve) => promptSetter?.({ title, label, value, resolve }));
}
export function PromptHost() {
  const [req, setReq] = useState<PromptReq | null>(null);
  const [v, setV] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    promptSetter = (r) => {
      setReq(r);
      setV(r?.value ?? '');
    };
    return () => {
      promptSetter = null;
    };
  }, []);
  useEffect(() => {
    if (req) setTimeout(() => ref.current?.select(), 30);
  }, [req]);
  if (!req) return null;
  const done = (val: string | null) => {
    req.resolve(val);
    setReq(null);
  };
  return (
    <Modal
      title={req.title}
      onClose={() => done(null)}
      width={440}
      footer={
        <>
          <button className="btn" onClick={() => done(null)}>{biText('取消', 'Cancel')}</button>
          <button className="btn btn-primary" onClick={() => done(v.trim() || null)}>{biText('确定', 'Confirm')}</button>
        </>
      }
    >
      <label className="form-row">
        <span>{req.label}</span>
        <input ref={ref} className="input" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && done(v.trim() || null)} />
      </label>
    </Modal>
  );
}

/** Category colours are theme variables (styles.css / theme/hazard.css), so every theme can pick readable ones. */
export const CATEGORY_COLORS: Record<string, string> = {
  原始视频: 'var(--cat-1)',
  社媒成品: 'var(--cat-2)',
  品牌素材: 'var(--cat-3)',
  合同单据: 'var(--cat-4)',
  工作文件: 'var(--cat-5)',
};
export function catColor(c: string | null | undefined) {
  return (c && CATEGORY_COLORS[c]) || 'var(--cat-other)';
}

const CONF_TEXT: Record<string, [string, string]> = { high: ['高', 'High'], medium: ['中', 'Med'], low: ['低', 'Low'] };
/** Confidence badge (高/中/低) with the reasons as tooltip. */
export function ConfBadge({ c, why, label = true }: { c: 'high' | 'medium' | 'low' | null | undefined; why?: string[]; label?: boolean }) {
  if (!c) return null;
  const text = biText(CONF_TEXT[c][0], CONF_TEXT[c][1]);
  const tipPrefix = label ? biText('把握程度：', 'Confidence: ') : '';
  const whyPrefix = why?.length ? biText(`\n依据：${why.join('；')}`, `\nBasis: ${why.join('; ')}`) : '';
  return (
    <span className={`conf conf-${c}`} title={`${tipPrefix}${text}${whyPrefix}`} data-testid="conf-badge">
      {label ? biText('把握', 'Conf ') : ''}{text}
    </span>
  );
}

/** Small right-click menu. */
export interface MenuItem { label: string; onClick: () => void; disabled?: boolean; testid?: string; sep?: boolean }
let menuSetter: ((m: { x: number; y: number; items: MenuItem[] } | null) => void) | null = null;
export function openContextMenu(e: { clientX: number; clientY: number; preventDefault: () => void }, items: MenuItem[]) {
  e.preventDefault();
  menuSetter?.({ x: e.clientX, y: e.clientY, items });
}
export function ContextMenuHost() {
  const [m, setM] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  useEffect(() => {
    menuSetter = setM;
    const close = () => setM(null);
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setM(null);
    window.addEventListener('keydown', key);
    return () => {
      menuSetter = null;
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', key);
    };
  }, []);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.right > window.innerWidth - 8) el.style.left = `${Math.max(8, window.innerWidth - 8 - r.width)}px`;
    if (r.bottom > window.innerHeight - 8) el.style.top = `${Math.max(8, window.innerHeight - 8 - r.height)}px`;
  }, [m]);
  if (!m) return null;
  const x = Math.min(m.x, window.innerWidth - 220);
  const y = Math.min(m.y, window.innerHeight - m.items.length * 32 - 16);
  return (
    <div className="ctx-menu" ref={box} style={{ left: x, top: y }} onMouseDown={(e) => e.stopPropagation()} data-testid="ctx-menu">
      {m.items.map((it, i) => (it.sep ? <div key={i} className="ctx-sep" /> : (
        <button key={i} disabled={it.disabled} data-testid={it.testid} onClick={() => { setM(null); it.onClick(); }}>{it.label}</button>
      )))}
    </div>
  );
}

/** 「加入知识库」 from an AI result — the app opens the knowledge editor filled in from this text and these files. */
export interface KbFromAi { text: string; fileIds: number[]; question?: string; quote?: string; from?: string }
export function kbFromAi(detail: KbFromAi) {
  window.dispatchEvent(new CustomEvent('suku-kb-from-ai', { detail }));
}

/** Show a file in the library (all files, filtered to its name, selected, detail open). Handled by App. */
export function revealFile(id: number) {
  window.dispatchEvent(new CustomEvent('suku-reveal', { detail: id }));
}

/** Something changed outside the usual callbacks: App refreshes counts and lists. */
export function notifyDataChanged() {
  window.dispatchEvent(new Event('suku-data-changed'));
}
