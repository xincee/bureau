import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fmtDate, fmtDuration, fmtSize, stripUrl, thumbUrl, type FieldDef, type FileRow } from './api';
import { catColor, Icon } from './ui';

const MIN_CARD_W = 190;
const MAX_CARD_W = 250;
const GAP = 14;

/** Snippet with the search terms highlighted. */
export function Snippet({ text, q }: { text: string; q: string }) {
  const terms = q.split(/\s+/).map((t) => t.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!terms.length) return <>{text}</>;
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return <>{text.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : <React.Fragment key={i}>{part}</React.Fragment>))}</>;
}

export function kindIcon(kind: string) {
  return kind === 'video' ? 'video' : kind === 'image' || kind === 'design' ? 'image' : 'file';
}

function Placeholder({ f, note }: { f: FileRow; note?: string }) {
  return (
    <div className={`ph ph-${f.kind}`}>
      <Icon name={kindIcon(f.kind)} size={30} />
      <div className="ph-ext">{(f.ext || '?').toUpperCase()}</div>
      {note && <div className="ph-note">{note}</div>}
    </div>
  );
}

export function Thumb({ f, hover = true }: { f: FileRow; hover?: boolean }) {
  const [frame, setFrame] = useState<number | null>(null);
  const [broken, setBroken] = useState(false);
  const v = `${f.mtime}-${f.thumb}`;
  if (f.thumb === 'ok' && !broken) {
    const scrub = hover && f.kind === 'video' && f.thumbFrames > 0;
    return (
      <div
        className="thumb-box"
        onMouseMove={
          scrub
            ? (e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setFrame(Math.min(f.thumbFrames - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * f.thumbFrames))));
              }
            : undefined
        }
        onMouseLeave={scrub ? () => setFrame(null) : undefined}
      >
        {frame === null ? (
          <img src={thumbUrl(f.id, v)} loading="lazy" draggable={false} onError={() => setBroken(true)} alt="" />
        ) : (
          <div
            className="strip"
            style={{ backgroundImage: `url("${stripUrl(f.id, v)}")`, backgroundSize: `${f.thumbFrames * 100}% auto`, backgroundPosition: `${(frame / (f.thumbFrames - 1)) * 100}% 50%` }}
          />
        )}
        {frame !== null && (
          <div className="scrub-bar">
            <div style={{ width: `${((frame + 1) / f.thumbFrames) * 100}%` }} />
          </div>
        )}
      </div>
    );
  }
  const note = f.thumb === 'unsupported' ? (f.kind === 'video' ? '无法预览此编码（如 HEVC）' : '无法预览此格式') : f.thumb === 'none' && (f.kind === 'video' || f.kind === 'image') ? (f.rootOnline ? '生成缩略图中…' : '') : undefined;
  return <Placeholder f={f} note={note} />;
}

export function Card({ f, selected, focused, onClick, onDoubleClick, inbox, onAccept, q = '', onMenu }: {
  f: FileRow; selected: boolean; focused: boolean; inbox: boolean; q?: string;
  onClick: (e: React.MouseEvent) => void; onDoubleClick: () => void; onAccept: () => void; onMenu?: (e: React.MouseEvent) => void;
}) {
  return (
    <div
      className={`card ${selected ? 'selected' : ''} ${focused ? 'focused' : ''}`}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onMenu}
      draggable={f.rootOnline}
      onDragStart={(e) => {
        e.preventDefault();
        window.suku.startDrag([f.id]);
      }}
      title={f.path}
      data-id={f.id}
    >
      <div className="card-thumb">
        <Thumb f={f} />
        {f.kind === 'video' && f.duration ? <span className="badge-dur">{fmtDuration(f.duration)}</span> : null}
        {f.versionCount > 1 && <span className="badge-ver" title={`共 ${f.versionCount} 个版本`}>v{f.versionCount}</span>}
        {!f.rootOnline && <span className="badge-off" title="所在磁盘未连接">离线</span>}
        {f.favorite && <span className="badge-fav"><Icon name="star" size={12} /></span>}
      </div>
      <div className="card-meta">
        <div className="card-name">{f.name}</div>
        <div className="card-sub">
          {f.category ? (
            <span className="cat-dot" style={{ background: catColor(f.category) }} />
          ) : null}
          <span>{f.category ?? '未分类'}</span>
          <span className="muted">· {fmtSize(f.size)}</span>
        </div>
        {inbox && !f.category && f.suggestedCategory && (
          <button
            className="chip chip-suggest"
            onClick={(e) => {
              e.stopPropagation();
              onAccept();
            }}
            title="接受建议的类别"
          >
            建议：{f.suggestedCategory} <Icon name="check" size={12} />
          </button>
        )}
        {inbox && f.inboxReason && f.category && <div className="card-reason" title={f.inboxReason}>{f.inboxReason}</div>}
        {f.snippet && <div className="card-snippet" title={f.snippet} data-testid="snippet"><Snippet text={f.snippet} q={q} /></div>}
        {!f.snippet && f.publish?.length > 0 && <div className="card-pub">{f.publish.slice(0, 3).map((p, i) => <span key={i} className={`pub-dot pub-${p.status}`}>{p.platform}</span>)}</div>}
      </div>
    </div>
  );
}

export function Grid({ rows, selected, focusId, onSelect, onOpen, inbox, onAccept, q = '', onMenu }: {
  rows: FileRow[]; selected: Set<number>; focusId: number | null; inbox: boolean; q?: string;
  onSelect: (id: number, e: React.MouseEvent) => void; onOpen: (id: number) => void; onAccept: (id: number) => void; onMenu?: (id: number, e: React.MouseEvent) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [scroll, setScroll] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);
  const inner = size.w - 24;
  const cols = Math.max(1, Math.floor((inner + GAP) / (MIN_CARD_W + GAP)));
  const CARD_W = Math.min(MAX_CARD_W, Math.floor((inner - (cols - 1) * GAP) / cols));
  const thumbH = Math.round(CARD_W * 0.64);
  const CARD_H = thumbH + 100;
  const rowCount = Math.ceil(rows.length / cols);
  const rowH = CARD_H + GAP;
  const first = Math.max(0, Math.floor(scroll / rowH) - 2);
  const last = Math.min(rowCount, Math.ceil((scroll + size.h) / rowH) + 2);
  useEffect(() => {
    if (focusId === null || !ref.current) return;
    const idx = rows.findIndex((r) => r.id === focusId);
    if (idx < 0) return;
    const top = Math.floor(idx / cols) * rowH;
    const el = ref.current;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + rowH > el.scrollTop + el.clientHeight) el.scrollTop = top + rowH - el.clientHeight + 12;
  }, [focusId]);
  const items: React.ReactNode[] = [];
  for (let r = first; r < last; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (i >= rows.length) break;
      const f = rows[i];
      items.push(
        <div key={f.id} className="cell" style={{ transform: `translate(${12 + c * (CARD_W + GAP)}px, ${12 + r * rowH}px)`, width: CARD_W, height: CARD_H, ['--thumb-h' as any]: `${thumbH}px` }}>
          <Card f={f} selected={selected.has(f.id)} focused={focusId === f.id} inbox={inbox} onClick={(e) => onSelect(f.id, e)} onDoubleClick={() => onOpen(f.id)} onAccept={() => onAccept(f.id)} q={q} onMenu={onMenu ? (e) => onMenu(f.id, e) : undefined} />
        </div>,
      );
    }
  }
  return (
    <div className="grid-scroll" ref={ref} onScroll={(e) => setScroll(e.currentTarget.scrollTop)} data-cols={cols}>
      <div style={{ height: rowCount * rowH + 24, position: 'relative' }}>{items}</div>
    </div>
  );
}

export function ListView({ rows, fields, selected, focusId, onSelect, onOpen, q = '', onMenu }: {
  rows: FileRow[]; fields: FieldDef[]; selected: Set<number>; focusId: number | null; q?: string;
  onSelect: (id: number, e: React.MouseEvent) => void; onOpen: (id: number) => void; onMenu?: (id: number, e: React.MouseEvent) => void;
}) {
  const shown = rows.slice(0, 3000);
  const display = (f: FieldDef, v: string | undefined) => {
    if (!v) return '';
    if (f.type === 'multiselect') {
      try {
        return (JSON.parse(v) as string[]).join('、');
      } catch {
        return v;
      }
    }
    return v;
  };
  return (
    <div className="list-scroll">
      <table className="list">
        <thead>
          <tr>
            <th style={{ minWidth: 260 }}>名称</th>
            <th>类别</th>
            <th>大小</th>
            <th>修改日期</th>
            <th>尺寸/时长</th>
            <th>标签</th>
            {fields.map((f) => (
              <th key={f.id}>{f.name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id} className={`${selected.has(r.id) ? 'selected' : ''} ${focusId === r.id ? 'focused' : ''}`} onClick={(e) => onSelect(r.id, e)} onDoubleClick={() => onOpen(r.id)} data-id={r.id}
              onContextMenu={onMenu ? (e) => onMenu(r.id, e) : undefined} draggable={r.rootOnline}
              onDragStart={(e) => { e.preventDefault(); window.suku.startDrag(selected.has(r.id) ? [...selected] : [r.id]); }}>
              <td className="name-cell" title={r.path}>
                <Icon name={kindIcon(r.kind)} size={14} /> {r.name}
                {r.versionCount > 1 && <span className="mini-badge">v{r.versionCount}</span>}
                {!r.rootOnline && <span className="mini-badge off">离线</span>}
                {r.snippet && <div className="list-snippet"><Snippet text={r.snippet} q={q} /></div>}
              </td>
              <td>
                {r.category ? <span className="cat-dot" style={{ background: catColor(r.category) }} /> : null}
                {r.category ?? <span className="muted">未分类</span>}
              </td>
              <td className="num">{fmtSize(r.size)}</td>
              <td>{fmtDate(r.mtime)}</td>
              <td>{[r.width && r.height ? `${r.width}×${r.height}` : '', fmtDuration(r.duration)].filter(Boolean).join(' · ')}</td>
              <td>{r.tags.join('、')}</td>
              {fields.map((f) => (
                <td key={f.id}>{display(f, r.fields[String(f.id)])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > shown.length && <div className="list-more">只显示前 {shown.length} 条，请用搜索或筛选缩小范围（共 {rows.length} 条）</div>}
    </div>
  );
}
