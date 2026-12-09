import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, fmtDate, type FileRow } from './api';
import { mentionText, parseNote, todoCounts, toggleTodo, type Inline } from '../core/notes';
import { attempt, Icon, openContextMenu, revealFile, toast } from './ui';

/**
 * v0.3 项目笔记: one markdown-like note per project (headings, lists, **bold**, checkboxes) with @-mentions of library
 * files that show as chips. Autosaves; searchable from the global search.
 */
export function NoteEditor({ projectId, onSelect, onChanged }: { projectId: number; onSelect: (id: number) => void; onChanged: () => void }) {
  const [body, setBody] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<'split' | 'edit' | 'preview'>('split');
  const [live, setLive] = useState<Map<number, FileRow>>(new Map());
  const [mention, setMention] = useState<{ q: string; start: number; items: FileRow[]; idx: number } | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<any>(null);
  const bodyRef = useRef(body);
  bodyRef.current = body;
  const boardFiles = useRef<FileRow[]>([]);
  // Caret to restore right after React re-renders the textarea (before the next keystroke can land at the end).
  const pendingSel = useRef<[number, number] | null>(null);
  useLayoutEffect(() => {
    const el = ta.current;
    if (el && pendingSel.current) {
      el.focus();
      el.setSelectionRange(pendingSel.current[0], pendingSel.current[1]);
      pendingSel.current = null;
    }
  });

  const refreshLive = async () => setLive(new Map((await api.noteFiles(projectId)).map((f) => [f.id, f])));
  useEffect(() => {
    setLoaded(false);
    void (async () => {
      const n = await api.getProjectNote(projectId);
      setBody(n.body);
      setSavedAt(n.updatedAt);
      setLoaded(true);
      setDirty(false);
      await refreshLive();
      boardFiles.current = (await api.getBoard(projectId)).files;
    })();
  }, [projectId]);
  const save = async () => {
    clearTimeout(timer.current);
    timer.current = null;
    const r = await attempt(() => api.saveProjectNote(projectId, bodyRef.current));
    if (r) {
      setSavedAt(r.updatedAt);
      setDirty(false);
      void refreshLive();
      onChanged();
    }
  };
  useEffect(() => () => {
    if (timer.current) {
      clearTimeout(timer.current);
      void api.saveProjectNote(projectId, bodyRef.current);
    }
  }, [projectId]);
  const change = (v: string) => {
    setBody(v);
    bodyRef.current = v;
    setDirty(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 800);
  };

  // ---------------------------------------------------------------- toolbar
  const edit = (fn: (text: string, s: number, e: number) => { text: string; s: number; e: number }) => {
    const el = ta.current;
    if (!el) return;
    const r = fn(el.value, el.selectionStart, el.selectionEnd);
    pendingSel.current = [r.s, r.e];
    change(r.text);
  };
  const linePrefix = (prefix: string) => edit((t, s, e) => {
    const ls = t.lastIndexOf('\n', s - 1) + 1;
    const le = t.indexOf('\n', e);
    const end = le < 0 ? t.length : le;
    const lines = t.slice(ls, end).split('\n').map((l) => (l.startsWith(prefix) ? l.slice(prefix.length) : prefix + l.replace(/^(#{1,3} |- \[[ xX]\] |- |\d+\. |> )/, '')));
    const block = lines.join('\n');
    return { text: t.slice(0, ls) + block + t.slice(end), s: ls, e: ls + block.length };
  });
  const wrapSel = (mark: string) => edit((t, s, e) => {
    const inner = t.slice(s, e) || '文字';
    return { text: `${t.slice(0, s)}${mark}${inner}${mark}${t.slice(e)}`, s: s + mark.length, e: s + mark.length + inner.length };
  });
  const insertAt = (txt: string) => edit((t, s, e) => ({ text: t.slice(0, s) + txt + t.slice(e), s: s + txt.length, e: s + txt.length }));

  // ---------------------------------------------------------------- @-mentions
  const findMention = async (v: string, caret: number) => {
    const before = v.slice(0, caret);
    const m = /(^|[\s(（，,。])@([^\s@\]\[()]{0,24})$/.exec(before);
    if (!m) return setMention(null);
    const q = m[2];
    const start = caret - q.length - 1;
    const onBoard = boardFiles.current.filter((f) => !q || f.name.toLowerCase().includes(q.toLowerCase()));
    const found = q ? await api.query({ q, limit: 8 }) : [];
    // The user may have typed on while the search ran: only show the list if the text before the caret is unchanged.
    const el = ta.current;
    if (!el || el.selectionStart !== caret || el.value.slice(0, caret) !== before) return;
    const items = [...onBoard, ...found.filter((f) => !onBoard.some((x) => x.id === f.id))].slice(0, 8);
    setMention({ q, start, items, idx: 0 });
  };
  const pick = (f: FileRow) => {
    if (!mention) return;
    const el = ta.current!;
    const caret = el.selectionStart;
    const ins = `${mentionText(f.id, f.name)} `;
    const text = el.value.slice(0, mention.start) + ins + el.value.slice(caret);
    const p = mention.start + ins.length;
    pendingSel.current = [p, p];
    change(text);
    setMention(null);
    setLive((m) => new Map(m).set(f.id, f));
  };

  const chipMenu = (e: React.MouseEvent, id: number, name: string) => {
    const f = live.get(id);
    openContextMenu(e, [
      { label: `打开「${f?.name ?? name}」`, disabled: !f, testid: 'mention-open', onClick: () => attempt(() => api.openFile(id)) },
      { label: '在素材库中显示', disabled: !f, testid: 'mention-reveal', onClick: () => revealFile(id) },
    ]);
  };
  const toggle = (line: number) => {
    const next = toggleTodo(bodyRef.current, line);
    change(next);
  };
  const todos = todoCounts(body);
  if (!loaded) return <div className="page muted">加载中…</div>;
  return (
    <div className="note-wrap" data-testid="note-editor">
      <div className="note-toolbar">
        <button className="btn btn-xs" title="大标题" onClick={() => linePrefix('# ')}>H1</button>
        <button className="btn btn-xs" title="小标题" onClick={() => linePrefix('## ')}>H2</button>
        <button className="btn btn-xs" title="加粗" onClick={() => wrapSel('**')}><b>B</b></button>
        <button className="btn btn-xs" title="列表" onClick={() => linePrefix('- ')}>• 列表</button>
        <button className="btn btn-xs" title="编号" onClick={() => linePrefix('1. ')}>1. 编号</button>
        <button className="btn btn-xs" title="待办" onClick={() => linePrefix('- [ ] ')} data-testid="note-todo">☐ 待办</button>
        <button className="btn btn-xs" title="引用" onClick={() => linePrefix('> ')}>“ 引用</button>
        <button className="btn btn-xs" title="引用文枢里的文件（也可以直接输入 @）" onClick={() => { insertAt('@'); setTimeout(() => ta.current && void findMention(ta.current.value, ta.current.selectionStart), 0); }} data-testid="note-mention">@ 文件</button>
        <span className="spacer" />
        {todos.open + todos.done > 0 && <span className="pill">待办 {todos.done}/{todos.open + todos.done}</span>}
        <span className="muted small" data-testid="note-status">{dirty ? '保存中…' : savedAt ? `已保存 ${fmtDate(savedAt, true)}` : ''}</span>
        <div className="seg seg-text">
          <button className={mode === 'edit' ? 'on' : ''} onClick={() => setMode('edit')}>编辑</button>
          <button className={mode === 'split' ? 'on' : ''} onClick={() => setMode('split')}>并排</button>
          <button className={mode === 'preview' ? 'on' : ''} onClick={() => setMode('preview')} data-testid="note-preview-mode">预览</button>
        </div>
      </div>
      <div className={`note-body mode-${mode}`}>
        {mode !== 'preview' && (
          <div className="note-edit">
            <textarea
              ref={ta}
              className="note-textarea"
              value={body}
              placeholder={'# 项目要点\n- [ ] 待办事项\n输入 @ 引用文枢里的文件，比如合同、报价单、视频'}
              onChange={(e) => {
                change(e.target.value);
                void findMention(e.target.value, e.target.selectionStart);
              }}
              onKeyDown={(e) => {
                if (mention && mention.items.length) {
                  if (e.key === 'ArrowDown') { e.preventDefault(); setMention({ ...mention, idx: (mention.idx + 1) % mention.items.length }); return; }
                  if (e.key === 'ArrowUp') { e.preventDefault(); setMention({ ...mention, idx: (mention.idx + mention.items.length - 1) % mention.items.length }); return; }
                  if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(mention.items[mention.idx]); return; }
                }
                if (e.key === 'Escape') setMention(null);
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); toast('笔记已保存', 'ok'); }
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); wrapSel('**'); }
              }}
              onBlur={() => setTimeout(() => setMention(null), 150)}
              data-testid="note-textarea"
            />
            {mention && (
              <div className="mention-pop" data-testid="mention-pop">
                <div className="muted small">引用文件{mention.q ? `：${mention.q}` : '（先列出画布上的文件，继续输入可搜索）'}</div>
                {mention.items.map((f, i) => (
                  <div key={f.id} className={`mention-item ${i === mention.idx ? 'on' : ''}`} onMouseDown={(e) => { e.preventDefault(); pick(f); }} data-testid="mention-item">
                    <Icon name="file" size={13} /> <span className="grow">{f.name}</span> <span className="muted small">{f.category ?? ''}</span>
                  </div>
                ))}
                {!mention.items.length && <div className="muted small pad-s">没有找到，换个关键词</div>}
              </div>
            )}
          </div>
        )}
        {mode !== 'edit' && (
          <div className="note-preview" data-testid="note-preview">
            <NoteView body={body} live={live} onChip={chipMenu} onToggle={toggle} />
            {!body.trim() && <div className="muted">笔记是空的。左边写，右边就能看到效果。</div>}
          </div>
        )}
      </div>
    </div>
  );
}

export function NoteView({ body, live, onChip, onToggle }: { body: string; live: Map<number, FileRow>; onChip: (e: React.MouseEvent, id: number, name: string) => void; onToggle?: (line: number) => void }) {
  const inl = (xs: Inline[]) => xs.map((x, i) => {
    if (x.t === 'file') {
      const f = live.get(x.id);
      return (
        <button key={i} className={`mention ${f ? '' : 'gone'}`} title={f ? f.path : '这个文件已不在文枢里'} onClick={(e) => onChip(e, x.id, x.name)} data-testid="mention-chip">
          <Icon name="file" size={12} />{f?.name ?? x.name}
        </button>
      );
    }
    let n: React.ReactNode = x.s;
    if (x.code) n = <code>{n}</code>;
    if (x.italic) n = <i>{n}</i>;
    if (x.bold) n = <b>{n}</b>;
    return <React.Fragment key={i}>{n}</React.Fragment>;
  });
  return (
    <div className="note-render">
      {parseNote(body).map((b) => {
        switch (b.type) {
          case 'h1': return <h1 key={b.line}>{inl(b.inlines)}</h1>;
          case 'h2': return <h2 key={b.line}>{inl(b.inlines)}</h2>;
          case 'h3': return <h3 key={b.line}>{inl(b.inlines)}</h3>;
          case 'quote': return <blockquote key={b.line}>{inl(b.inlines)}</blockquote>;
          case 'hr': return <hr key={b.line} />;
          case 'blank': return <div key={b.line} className="note-gap" />;
          case 'li': return <div key={b.line} className="note-li" style={{ paddingLeft: 18 + b.indent * 18 }}><span className="note-bullet">•</span>{inl(b.inlines)}</div>;
          case 'oli': return <div key={b.line} className="note-li" style={{ paddingLeft: 18 + b.indent * 18 }}><span className="note-bullet num">{b.n}.</span>{inl(b.inlines)}</div>;
          case 'todo': return (
            <label key={b.line} className={`note-todo ${b.checked ? 'done' : ''}`} style={{ paddingLeft: 18 + b.indent * 18 }}>
              <input type="checkbox" checked={b.checked} onChange={() => onToggle?.(b.line)} disabled={!onToggle} data-testid="note-check" />
              <span>{inl(b.inlines)}</span>
            </label>
          );
          default: return <p key={b.line}>{inl(b.inlines)}</p>;
        }
      })}
    </div>
  );
}
