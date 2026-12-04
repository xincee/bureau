import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, fmtDate, fmtDuration, fmtSize, mediaUrl, type AppState, type FileRow, type MetaSnapshot, type TriageKey } from './api';
import { Thumb } from './Grid';
import { catColor, Icon, toast } from './ui';

interface UndoStep { label: string; index: number; snaps: MetaSnapshot[] }

/**
 * Full-screen keyboard triage over the inbox: 1–9 category, letters tags / quick field values,
 * ← → move, Enter accept suggestions, Z (or Ctrl+Z) undo the last action, Esc exit.
 */
export function TriageOverlay({ state, onClose, onChanged }: { state: AppState; onClose: () => void; onChanged: () => void }) {
  const [ids, setIds] = useState<number[] | null>(null);
  const [index, setIndex] = useState(0);
  const [file, setFile] = useState<FileRow | null>(null);
  const [undo, setUndo] = useState<UndoStep[]>([]);
  const [flash, setFlash] = useState<string>('');
  const [done, setDone] = useState(0);
  const [playing, setPlaying] = useState(false);
  const busy = useRef(false);
  const keys: TriageKey[] = state.config.triageKeys ?? [];

  useEffect(() => {
    void api.query({ view: 'inbox', allVersions: true, sort: 'added_desc' }).then((rows) => setIds(rows.map((r) => r.id)));
  }, []);
  const id = ids?.[index] ?? null;
  const reload = useCallback(async () => {
    if (id === null) return setFile(null);
    const d = await api.getFile(id);
    setFile(d?.file ?? null);
  }, [id]);
  useEffect(() => {
    setPlaying(false);
    void reload();
  }, [reload]);

  const show = (s: string) => {
    setFlash(s);
    setTimeout(() => setFlash((x) => (x === s ? '' : x)), 1200);
  };
  const act = async (label: string, fn: (id: number) => Promise<unknown>, advance: boolean) => {
    if (id === null || busy.current) return;
    busy.current = true;
    try {
      const snaps = await api.snapshotMeta([id]);
      await fn(id);
      setUndo((u) => [...u.slice(-49), { label, index, snaps }]);
      show(label);
      if (advance) {
        setDone((n) => n + 1);
        if (ids && index < ids.length - 1) setIndex(index + 1);
        else await reload();
      } else await reload();
      onChanged();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'error');
    } finally {
      busy.current = false;
    }
  };
  const doUndo = async () => {
    const last = undo[undo.length - 1];
    if (!last || busy.current) return;
    busy.current = true;
    try {
      await api.restoreMeta(last.snaps);
      setUndo(undo.slice(0, -1));
      setIndex(last.index);
      show(`已撤销：${last.label}`);
      if (last.index === index) await reload();
      onChanged();
    } finally {
      busy.current = false;
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      e.stopPropagation();
      const k = e.key;
      if (k === 'Escape') return onClose();
      if ((k === 'z' || k === 'Z') && !e.altKey) {
        e.preventDefault();
        return void doUndo();
      }
      if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'PageDown') {
        e.preventDefault();
        if (ids && index < ids.length - 1) setIndex(index + 1);
        return;
      }
      if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp') {
        e.preventDefault();
        if (index > 0) setIndex(index - 1);
        return;
      }
      if (k === ' ') {
        e.preventDefault();
        if (file?.kind === 'video') setPlaying((p) => !p);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[0-9]$/.test(k)) {
        e.preventDefault();
        const n = Number(k);
        if (n === 0) return void act('未分类', (fid) => api.setCategory([fid], null), false);
        const cat = state.categories[n - 1];
        if (cat) void act(`类别：${cat}`, (fid) => api.setCategory([fid], cat), true);
        return;
      }
      if (k === 'Enter') {
        e.preventDefault();
        return void act('接受建议', async (fid) => { await api.acceptSuggestedCategory([fid]); await api.acceptSuggestions([fid]); }, true);
      }
      const tk = keys.find((x) => x.key.toLowerCase() === k.toLowerCase());
      if (tk) {
        e.preventDefault();
        if (tk.type === 'tag' && tk.tag) {
          const has = file?.tags.includes(tk.tag);
          void act(has ? `去掉标签：${tk.tag}` : `标签：${tk.tag}`, (fid) => (has ? api.removeTags([fid], [tk.tag!]) : api.addTags([fid], [tk.tag!])), false);
        } else if (tk.type === 'field' && tk.fieldId) {
          const fd = state.fields.find((f) => f.id === tk.fieldId);
          void act(`${fd?.name ?? '字段'}：${tk.value}`, (fid) => api.setFieldValue([fid], tk.fieldId!, fd?.type === 'multiselect' ? [tk.value] : tk.value), false);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const total = ids?.length ?? 0;
  return (
    <div className="triage" data-testid="triage">
      <div className="triage-top">
        <b>快速整理 · 收件箱</b>
        <span className="muted">{total ? `${index + 1} / ${total}` : ''} · 本轮已处理 {done}</span>
        <div className="spacer" />
        <button className="btn btn-sm" disabled={!undo.length} onClick={() => void doUndo()}><Icon name="undo" size={14} /> 撤销（Z）</button>
        <button className="btn btn-sm" onClick={onClose}>退出（Esc）</button>
      </div>
      {ids === null ? <div className="triage-empty">加载中…</div> : !total ? (
        <div className="triage-empty"><h2>收件箱是空的</h2><p>新收录的文件会先放在这里。</p><button className="btn" onClick={onClose}>返回</button></div>
      ) : (
        <div className="triage-body">
          <div className="triage-stage">
            {file && (file.kind === 'video' && playing ? (
              <video src={mediaUrl(file.id)} autoPlay controls className="triage-media" />
            ) : file.kind === 'image' && file.rootOnline ? (
              <img src={mediaUrl(file.id)} className="triage-media" alt="" />
            ) : (
              <div className="triage-thumb"><Thumb f={file} hover={false} />{file.kind === 'video' && <div className="play-btn">▶</div>}</div>
            ))}
            {flash && <div className="triage-flash" data-testid="triage-flash">{flash}</div>}
          </div>
          <div className="triage-side">
            {file && (
              <>
                <div className="detail-name" data-testid="triage-name">{file.name}</div>
                <div className="muted small path">{file.path}</div>
                <div className="small" style={{ margin: '6px 0' }}>{fmtSize(file.size)} · {fmtDate(file.mtime, true)}{file.duration ? ` · ${fmtDuration(file.duration)}` : ''}{file.width ? ` · ${file.width}×${file.height}` : ''}</div>
                <div className="triage-cur">
                  <div>类别：{file.category ? <b style={{ color: catColor(file.category) }}>{file.category}</b> : <span className="muted">未分类</span>}{!file.category && file.suggestedCategory && <span className="chip chip-suggest" style={{ marginLeft: 6 }}>建议 {file.suggestedCategory}（Enter）</span>}</div>
                  <div className="tags" style={{ marginTop: 6 }}>标签：{file.tags.length ? file.tags.map((t) => <span key={t} className="chip">{t}</span>) : <span className="muted">无</span>}</div>
                  {file.inboxReason && <div className="notice">{file.inboxReason}</div>}
                </div>
              </>
            )}
            <div className="keys">
              <div className="keys-title">数字键 · 类别（设完自动下一个）</div>
              {state.categories.slice(0, 9).map((c, i) => (
                <div key={c} className={`key-row ${file?.category === c ? 'on' : ''}`}><kbd>{i + 1}</kbd><span className="cat-dot" style={{ background: catColor(c) }} />{c}</div>
              ))}
              <div className="key-row"><kbd>0</kbd>未分类</div>
              <div className="keys-title">字母键 · 标签 / 快填（再按一次去掉标签）</div>
              {keys.map((k) => {
                const fd = k.type === 'field' ? state.fields.find((f) => f.id === k.fieldId) : null;
                const on = k.type === 'tag' ? file?.tags.includes(k.tag ?? '') : false;
                return <div key={k.key} className={`key-row ${on ? 'on' : ''}`}><kbd>{k.key.toUpperCase()}</kbd>{k.type === 'tag' ? `标签「${k.tag}」` : `${fd?.name ?? '字段'} = ${k.value}`}</div>;
              })}
              {!keys.length && <div className="muted small">在 设置 → 标签 里配置字母键</div>}
              <div className="keys-title">其它</div>
              <div className="key-row"><kbd>←</kbd><kbd>→</kbd>上一个 / 下一个</div>
              <div className="key-row"><kbd>Enter</kbd>接受建议的类别和字段</div>
              <div className="key-row"><kbd>Z</kbd>撤销上一步</div>
              <div className="key-row"><kbd>空格</kbd>播放 / 暂停视频</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
