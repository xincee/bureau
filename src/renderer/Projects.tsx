import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api, fmtDate, fmtSize, isDerivedCardStale, thumbUrl,
  type AppState, type BoardData, type BoardEdge, type BoardItem, type BoardItemMeta,
  type DiscoverySuggestion, type EdgeKind, type FileRow, type KbCard, type KbEntry,
  type KbPrefill, type ProjectRec, type Viewport,
} from './api';
import { CARD_H, CARD_W, frameOf, KB_CARD_H, KB_CARD_W } from '../core/projects';
import { OWNER_LABEL } from '../core/knowledge';
import { AiModal } from './Ai';
import { BoardDiscoverPanel, BoardHarvestModal, BoardPerspectiveDialog } from './BoardAiModals';
import { canDrop, DRAG_MIME, idsFromDrop, kbIdsFromDrop, setDragIds, setDragKb } from './dnd';
import { Thumb } from './Grid';
import { NoteEditor } from './Notes';
import { PAPER } from './snapshot-colors';
import { attempt, catColor, confirmDialog, Icon, Modal, openContextMenu, promptDialog, toast } from './ui';

/**
 * v0.3 项目画布: a free-form board. Cards reference library files (never copied or moved); notes, text labels, frames
 * (groups) and connectors are the project's own. Every change autosaves; Ctrl+Z / Ctrl+Y undo and redo.
 *
 * v0.5: cards can go into the knowledge base (「加入知识库」 opens the usual knowledge editor, filled in from the
 * cards), and knowledge entries can sit on the canvas as knowledge cards that open the entry when clicked.
 */

/** What the canvas needs from the app to talk to the knowledge base. */
export interface BoardKb {
  /** Open the knowledge editor with this content; `onSaved` gets the new entry. */
  create: (prefill: KbPrefill & { from?: string }, onSaved: (e: KbEntry) => void) => void;
  /** Show a knowledge entry (without leaving the canvas). */
  open: (entryId: number) => void;
}

type Snap = { items: BoardItem[]; edges: BoardEdge[] };
type Tool = 'select' | 'hand' | 'note' | 'text' | 'frame' | 'link';

// On screen the note and group colours are theme variables; the exported picture uses the fixed PAPER colours.
const NOTE_COLORS: Record<string, string> = Object.fromEntries(['yellow', 'green', 'blue', 'pink', 'purple', 'gray', 'ai'].map((c) => [c, `var(--note-${c})`]));
const FRAME_COLORS: Record<string, string> = Object.fromEntries(['gray', 'blue', 'green', 'yellow', 'pink'].map((c) => [c, `var(--frame-${c})`]));
const COLOR_LABEL: Record<string, string> = { yellow: '黄', green: '绿', blue: '蓝', pink: '粉', purple: '紫', gray: '灰' };
let seq = 0;
const newId = (p: string) => `${p}${Date.now().toString(36)}${(seq++ % 1296).toString(36)}${Math.floor(Math.random() * 46656).toString(36)}`;
const clone = (s: Snap): Snap => ({
  items: s.items.map((i) => ({
    ...i,
    meta: i.meta
      ? {
          ...i.meta,
          points: i.meta.points ? [...i.meta.points] : undefined,
          sourceItemIds: i.meta.sourceItemIds ? [...i.meta.sourceItemIds] : undefined,
        }
      : i.meta,
  })),
  edges: s.edges.map((e) => ({ ...e, meta: e.meta ? { ...e.meta } : e.meta })),
});
const center = (i: BoardItem) => ({ x: i.x + i.w / 2, y: i.y + i.h / 2 });

/** Point where the segment from the centre of `r` towards `to` leaves the rectangle. */
function edgePoint(r: BoardItem, to: { x: number; y: number }) {
  const c = center(r);
  const dx = to.x - c.x;
  const dy = to.y - c.y;
  if (!dx && !dy) return c;
  const sx = dx ? r.w / 2 / Math.abs(dx) : Infinity;
  const sy = dy ? r.h / 2 / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  return { x: c.x + dx * s, y: c.y + dy * s };
}

function synthPath(p1: { x: number; y: number }, p2: { x: number; y: number }) {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  if (Math.abs(dy) > Math.abs(dx) * 1.35) {
    const cy = p1.y + dy * 0.55;
    return `M ${p1.x} ${p1.y} C ${p1.x} ${cy}, ${p2.x} ${cy}, ${p2.x} ${p2.y}`;
  }
  const cx = p1.x + dx * 0.55;
  return `M ${p1.x} ${p1.y} C ${cx} ${p1.y}, ${cx} ${p2.y}, ${p2.x} ${p2.y}`;
}

function bbox(items: BoardItem[]) {
  const x1 = Math.min(...items.map((i) => i.x));
  const y1 = Math.min(...items.map((i) => i.y));
  const x2 = Math.max(...items.map((i) => i.x + i.w));
  const y2 = Math.max(...items.map((i) => i.y + i.h));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export function ProjectView({ projectId, state, dataVersion, onChanged, onSelect, onDeleted, highlightItem, kb }: {
  projectId: number; state: AppState; dataVersion: number; onChanged: () => void; onSelect: (fileId: number) => void; onDeleted: () => void; highlightItem?: string | null; kb?: BoardKb;
}) {
  const [project, setProject] = useState<ProjectRec | null>(null);
  const [tab, setTab] = useState<'canvas' | 'note' | 'files'>('canvas');
  const [exporting, setExporting] = useState(false);
  const [ai, setAi] = useState<null | 'ask' | 'summary'>(null);
  const boardApi = useRef<{ addNote: (text: string, color?: string) => void; snapshot: () => Promise<string | null>; flush: () => Promise<void> } | null>(null);
  const load = useCallback(async () => setProject(await api.getProject(projectId)), [projectId]);
  useEffect(() => {
    setTab('canvas');
    void load();
  }, [projectId]);
  useEffect(() => {
    if (dataVersion) void load();
  }, [dataVersion]);
  if (!project) return <div className="page"><div className="muted">加载中…</div></div>;
  const archived = project.status === 'archived';
  const rename = async () => {
    const n = await promptDialog('项目名称', '名称', project.name);
    if (n && n !== project.name) await attempt(async () => { setProject(await api.updateProject(project.id, { name: n })); onChanged(); }, '已改名');
  };
  const describe = async () => {
    const d = await promptDialog('项目说明', '一句话说明（客户、订单号、时间…）', project.description);
    if (d !== null) await attempt(async () => { setProject(await api.updateProject(project.id, { description: d })); onChanged(); });
  };
  return (
    <div className="project" data-testid="project-view">
      <div className="project-head">
        <div className="project-title">
          <h2 onDoubleClick={rename} title="双击改名" data-testid="project-name">{project.name}</h2>
          {archived && <span className="mini-badge off">已归档</span>}
          <button className="link muted" onClick={describe}>{project.description || '+ 添加说明'}</button>
        </div>
        <div className="tabs project-tabs">
          <button className={tab === 'canvas' ? 'on' : ''} onClick={() => setTab('canvas')} data-testid="ptab-canvas"><Icon name="board" size={14} /> 画布</button>
          <button className={tab === 'note' ? 'on' : ''} onClick={async () => { await boardApi.current?.flush(); setTab('note'); }} data-testid="ptab-note"><Icon name="note" size={14} /> 笔记</button>
          <button className={tab === 'files' ? 'on' : ''} onClick={async () => { await boardApi.current?.flush(); setTab('files'); }} data-testid="ptab-files"><Icon name="list" size={14} /> 文件清单（{project.fileCount}）</button>
        </div>
        <div className="spacer" />
        {state.ai.enabled && (
          <>
            <button className="btn btn-sm" onClick={async () => { await boardApi.current?.flush(); setAi('ask'); }} data-testid="project-ai"><Icon name="ai" size={14} /> 问 AI</button>
            <button className="btn btn-sm" onClick={async () => { await boardApi.current?.flush(); setAi('summary'); }} data-testid="project-ai-summary">AI 总结这个项目</button>
          </>
        )}
        <button className="btn btn-sm" onClick={async () => { await boardApi.current?.flush(); setExporting(true); }} data-testid="project-export"><Icon name="word" size={14} /> 导出 Word</button>
        <button className="icon-btn" title="更多" data-testid="project-more" onClick={(e) => openContextMenu(e, [
          { label: '改名', onClick: rename },
          { label: archived ? '恢复（取消归档）' : '归档（从侧边栏收起）', testid: 'project-archive', onClick: () => attempt(async () => { setProject(await api.archiveProject(project.id, !archived)); onChanged(); }, archived ? '已恢复' : '已归档，可在侧边栏「已归档」里找到') },
          { label: '', sep: true, onClick: () => {} },
          { label: '删除项目…', testid: 'project-delete', onClick: async () => {
            if (await confirmDialog('删除项目', <p>删除「{project.name}」的画布和笔记？<br />画布上引用的文件<b>不会</b>被删除或移动。</p>, '删除项目', true)) {
              await attempt(() => api.deleteProject(project.id), '项目已删除');
              onDeleted();
            }
          } },
        ])}>⋯</button>
      </div>
      {tab === 'canvas' && <BoardCanvas key={project.id} projectId={project.id} state={state} dataVersion={dataVersion} onSelect={onSelect} onChanged={() => { void load(); onChanged(); }} apiRef={boardApi} highlightItem={highlightItem} kb={kb} />}
      {tab === 'note' && <NoteEditor projectId={project.id} onSelect={onSelect} onChanged={() => { void load(); onChanged(); }} />}
      {tab === 'files' && <ProjectFiles projectId={project.id} state={state} onSelect={onSelect} />}
      {exporting && <ExportModal project={project} onClose={() => setExporting(false)} snapshot={() => boardApi.current?.snapshot() ?? renderSnapshotFor(project.id)} />}
      {ai && (
        <AiModal
          title={ai === 'summary' ? `AI 总结项目「${project.name}」` : `问 AI · 项目「${project.name}」`}
          target={{ projectId: project.id }}
          initialKind={ai === 'summary' ? 'summary' : 'ask'}
          kinds={['ask', 'summary']}
          onSelect={onSelect}
          onClose={() => setAi(null)}
          onSummary={async (text) => {
            if (tab !== 'canvas') setTab('canvas');
            setTimeout(() => {
              boardApi.current?.addNote(`AI 草稿（请核对）\n${text}`, 'ai');
              toast('已在画布上放了一张「AI 草稿」便签，可以改或删', 'ok');
            }, 60);
          }}
        />
      )}
    </div>
  );
}

// ================================================================================================ canvas

function BoardCanvas({ projectId, state, dataVersion, onSelect, onChanged, apiRef, highlightItem, kb }: {
  projectId: number; state: AppState; dataVersion: number; onSelect: (id: number) => void; onChanged: () => void;
  apiRef: React.MutableRefObject<{ addNote: (text: string, color?: string) => void; snapshot: () => Promise<string | null>; flush: () => Promise<void> } | null>;
  highlightItem?: string | null; kb?: BoardKb;
}) {
  const [board, setBoard] = useState<Snap>({ items: [], edges: [] });
  const [kbCards, setKbCards] = useState<Map<number, KbCard>>(new Map());
  const [kbDrawer, setKbDrawer] = useState(false);
  const [files, setFiles] = useState<Map<number, FileRow>>(new Map());
  const [fileState, setFileState] = useState<Record<number, string>>({});
  const [vp, setVp] = useState<Viewport>({ x: 40, y: 40, zoom: 1 });
  const [loaded, setLoaded] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [selEdge, setSelEdge] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [edgeMode, setEdgeMode] = useState<EdgeKind>('normal');
  const [edgeFilter, setEdgeFilter] = useState<'all' | 'relation' | 'synthesis'>('all');
  const [focusChain, setFocusChain] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [box, setBox] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [linkDraft, setLinkDraft] = useState<{ from: string; x: number; y: number } | null>(null);
  const [saving, setSaving] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved');
  const [drawer, setDrawer] = useState(false);
  const [dropHot, setDropHot] = useState(false);
  const [harvestModal, setHarvestModal] = useState<null | { scopeKind: 'board' | 'frame' | 'selection' }>(null);
  const [perspModal, setPerspModal] = useState<
    | null
    | { kind: 'relation'; fromId: string; toId: string; edgeId?: string; defaultPerspective?: string; force?: boolean; title: string; subtitle: string }
    | { kind: 'synthesis'; sourceItemIds: string[]; existingCardId?: string; defaultPerspective?: string; force?: boolean; title: string; subtitle: string }
  >(null);
  const [perspBusy, setPerspBusy] = useState(false);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [discoverBusy, setDiscoverBusy] = useState(false);
  const [discoverBusyId, setDiscoverBusyId] = useState<string | null>(null);
  const [discoverList, setDiscoverList] = useState<DiscoverySuggestion[]>([]);
  const [pendingResynthId, setPendingResynthId] = useState<string | null>(null);
  const [, force] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const hist = useRef<{ past: Snap[]; future: Snap[] }>({ past: [], future: [] });
  const boardRef = useRef(board);
  boardRef.current = board;
  const vpRef = useRef(vp);
  vpRef.current = vp;
  const edgeModeRef = useRef(edgeMode);
  edgeModeRef.current = edgeMode;
  const saveTimer = useRef<any>(null);
  const savePromise = useRef<Promise<void> | null>(null);
  const space = useRef(false);

  // ---------------------------------------------------------------- load / save
  const applyData = (b: BoardData) => {
    setFiles(new Map(b.files.map((f) => [f.id, f])));
    setFileState(b.fileState);
    setKbCards(new Map(b.kb.map((k) => [k.id, k])));
    setBoard({ items: b.items, edges: b.edges });
  };
  const reload = async (keepView = true) => {
    const b = await api.getBoard(projectId);
    applyData(b);
    if (!keepView) {
      if (b.viewport) setVp(b.viewport);
      else setTimeout(() => fit(b.items), 0);
    }
    setLoaded(true);
  };
  useEffect(() => {
    hist.current = { past: [], future: [] };
    setDiscoverOpen(false);
    setDiscoverList([]);
    setPendingResynthId(null);
    void reload(false);
  }, [projectId]);
  useEffect(() => {
    // Library changes (renames, files gone): refresh card info without touching the history.
    // Cards added from elsewhere (detail panel「加到项目」) show up too, as long as nothing here is waiting to be saved.
    if (dataVersion && loaded && saving === 'saved') {
      void api.getBoard(projectId).then((b) => {
        if (saveTimer.current) return;
        // (a knowledge entry deleted elsewhere also changes the cards: the links are gone)
        const links = (list: BoardItem[]) => list.map((i) => `${i.id}:${i.kbId ?? ''}`).join(',');
        if (b.items.length !== boardRef.current.items.length || b.edges.length !== boardRef.current.edges.length || links(b.items) !== links(boardRef.current.items)) applyData(b);
        else { setFiles(new Map(b.files.map((f) => [f.id, f]))); setFileState(b.fileState); setKbCards(new Map(b.kb.map((k) => [k.id, k]))); }
      });
    }
  }, [dataVersion]);
  useEffect(() => {
    if (highlightItem && loaded) {
      const it = boardRef.current.items.find((i) => i.id === highlightItem);
      if (it) {
        setSel(new Set([it.id]));
        centerOn(it);
      }
    }
  }, [highlightItem, loaded]);

  const doSave = async () => {
    clearTimeout(saveTimer.current);
    saveTimer.current = null;
    setSaving('saving');
    const b = boardRef.current;
    const p = api.saveBoard(projectId, { items: b.items, edges: b.edges, viewport: vpRef.current }).then(
      () => setSaving((s) => (s === 'saving' ? 'saved' : s)),
      (e) => {
        setSaving('error');
        toast(`画布保存失败：${e?.message ?? e}`, 'error');
      },
    );
    savePromise.current = p;
    await p;
    onChanged();
  };
  const scheduleSave = () => {
    setSaving('dirty');
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void doSave(), 600);
  };
  const flush = async () => {
    if (saveTimer.current) await doSave();
    else if (savePromise.current) await savePromise.current;
  };
  useEffect(() => () => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      const b = boardRef.current;
      void api.saveBoard(projectId, { items: b.items, edges: b.edges, viewport: vpRef.current });
    }
  }, [projectId]);
  // Viewport changes are saved quietly (no history entry).
  const vpTimer = useRef<any>(null);
  useEffect(() => {
    if (!loaded) return;
    clearTimeout(vpTimer.current);
    vpTimer.current = setTimeout(() => {
      if (!saveTimer.current) void api.saveViewport(projectId, vpRef.current);
    }, 1200);
  }, [vp]);
  useEffect(() => () => clearTimeout(vpTimer.current), []);

  /** Apply a change: remember the previous board for undo, then autosave. */
  const commit = (next: Snap, before: Snap = boardRef.current) => {
    hist.current.past.push(clone(before));
    if (hist.current.past.length > 100) hist.current.past.shift();
    hist.current.future = [];
    setBoard(next);
    boardRef.current = next;
    scheduleSave();
  };
  const undo = () => {
    const prev = hist.current.past.pop();
    if (!prev) return toast('没有可以撤销的操作', 'info');
    hist.current.future.push(clone(boardRef.current));
    setBoard(prev);
    boardRef.current = prev;
    setSel(new Set());
    scheduleSave();
  };
  const redo = () => {
    const nx = hist.current.future.pop();
    if (!nx) return;
    hist.current.past.push(clone(boardRef.current));
    setBoard(nx);
    boardRef.current = nx;
    scheduleSave();
  };

  // ---------------------------------------------------------------- geometry
  const toWorld = (cx: number, cy: number) => {
    const r = wrap.current!.getBoundingClientRect();
    return { x: (cx - r.left - vpRef.current.x) / vpRef.current.zoom, y: (cy - r.top - vpRef.current.y) / vpRef.current.zoom };
  };
  const viewCenter = () => {
    const r = wrap.current!.getBoundingClientRect();
    return toWorld(r.left + r.width / 2, r.top + r.height / 2);
  };
  const fit = (items = boardRef.current.items) => {
    const el = wrap.current;
    if (!el) return;
    if (!items.length) return setVp({ x: 60, y: 60, zoom: 1 });
    const b = bbox(items);
    const zoom = Math.max(0.1, Math.min(1.25, Math.min((el.clientWidth - 80) / b.w, (el.clientHeight - 80) / b.h)));
    setVp({ zoom, x: (el.clientWidth - b.w * zoom) / 2 - b.x * zoom, y: (el.clientHeight - b.h * zoom) / 2 - b.y * zoom });
  };
  const centerOn = (it: BoardItem) => {
    const el = wrap.current;
    if (!el) return;
    const z = Math.max(vpRef.current.zoom, 0.8);
    setVp({ zoom: z, x: el.clientWidth / 2 - (it.x + it.w / 2) * z, y: el.clientHeight / 2 - (it.y + it.h / 2) * z });
  };
  const zoomAt = (factor: number, cx?: number, cy?: number) => {
    const el = wrap.current!;
    const r = el.getBoundingClientRect();
    const px = cx ?? r.left + r.width / 2;
    const py = cy ?? r.top + r.height / 2;
    const v = vpRef.current;
    const z = Math.max(0.1, Math.min(3, v.zoom * factor));
    const wx = (px - r.left - v.x) / v.zoom;
    const wy = (py - r.top - v.y) / v.zoom;
    setVp({ zoom: z, x: px - r.left - wx * z, y: py - r.top - wy * z });
  };
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.pb-drawer, textarea')) return;
      e.preventDefault();
      if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
      else setVp((v) => ({ ...v, x: v.x - e.deltaX }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // ---------------------------------------------------------------- item helpers
  const maxZ = () => boardRef.current.items.reduce((m, i) => Math.max(m, i.z), 0);
  const addItem = (type: BoardItem['type'], at: { x: number; y: number }, patch: Partial<BoardItem> = {}) => {
    const size = type === 'note' ? { w: 200, h: 160 } : type === 'text' ? { w: 240, h: 44 } : { w: 520, h: 360 };
    const it: BoardItem = {
      id: newId(type[0]), type, x: Math.round(at.x - (type === 'frame' ? 0 : size.w / 2)), y: Math.round(at.y - (type === 'frame' ? 0 : size.h / 2)), ...size,
      z: type === 'frame' ? -1 : maxZ() + 1, color: type === 'note' ? 'yellow' : type === 'frame' ? 'gray' : '', text: type === 'frame' ? '分组' : type === 'text' ? '文字' : '',
      fileId: null, fileName: '', filePath: '', kbId: null, ...patch,
    };
    commit({ ...boardRef.current, items: [...boardRef.current.items, it] });
    setSel(new Set([it.id]));
    setSelEdge(null);
    setEditing(type === 'frame' ? null : it.id);
    setTool('select');
    return it;
  };
  const deleteSel = () => {
    const ids = sel;
    if (selEdge && !ids.size) {
      commit({ ...boardRef.current, edges: boardRef.current.edges.filter((e) => e.id !== selEdge) });
      setSelEdge(null);
      return;
    }
    if (!ids.size) return;
    const b = boardRef.current;
    const n = b.items.filter((i) => ids.has(i.id)).length;
    const nf = b.items.filter((i) => ids.has(i.id) && i.type === 'file').length;
    commit({ items: b.items.filter((i) => !ids.has(i.id)), edges: b.edges.filter((e) => !ids.has(e.from) && !ids.has(e.to)) });
    setSel(new Set());
    toast(`已从画布移除 ${n} 个卡片${nf ? '（原文件没有动）' : ''}，Ctrl+Z 可撤销`, 'info');
  };
  const align = (how: 'left' | 'top' | 'cx' | 'cy' | 'dh' | 'dv') => {
    const b = boardRef.current;
    const chosen = b.items.filter((i) => sel.has(i.id));
    if (chosen.length < 2) return;
    const bb = bbox(chosen);
    const pos = new Map<string, { x: number; y: number }>();
    if (how === 'left') chosen.forEach((i) => pos.set(i.id, { x: bb.x, y: i.y }));
    if (how === 'top') chosen.forEach((i) => pos.set(i.id, { x: i.x, y: bb.y }));
    if (how === 'cx') chosen.forEach((i) => pos.set(i.id, { x: Math.round(bb.x + bb.w / 2 - i.w / 2), y: i.y }));
    if (how === 'cy') chosen.forEach((i) => pos.set(i.id, { x: i.x, y: Math.round(bb.y + bb.h / 2 - i.h / 2) }));
    if (how === 'dh' || how === 'dv') {
      const h = how === 'dh';
      const sorted = [...chosen].sort((a, c) => (h ? a.x - c.x : a.y - c.y));
      const total = sorted.reduce((s, i) => s + (h ? i.w : i.h), 0);
      const gap = ((h ? bb.w : bb.h) - total) / Math.max(1, sorted.length - 1);
      let at = h ? bb.x : bb.y;
      for (const i of sorted) {
        pos.set(i.id, h ? { x: Math.round(at), y: i.y } : { x: i.x, y: Math.round(at) });
        at += (h ? i.w : i.h) + gap;
      }
    }
    commit({ ...b, items: b.items.map((i) => (pos.has(i.id) ? { ...i, ...pos.get(i.id)! } : i)) });
  };
  const group = () => {
    const b = boardRef.current;
    const chosen = b.items.filter((i) => sel.has(i.id) && i.type !== 'frame');
    if (!chosen.length) return;
    const bb = bbox(chosen);
    const pad = 28;
    const fr: BoardItem = { id: newId('g'), type: 'frame', x: bb.x - pad, y: bb.y - pad - 18, w: bb.w + pad * 2, h: bb.h + pad * 2 + 18, z: Math.min(...b.items.map((i) => i.z)) - 1, color: 'blue', text: '新分组', fileId: null, fileName: '', filePath: '', kbId: null };
    commit({ ...b, items: [...b.items, fr] });
    setSel(new Set([fr.id]));
    setEditing(fr.id);
  };
  const setColor = (color: string) => {
    const b = boardRef.current;
    commit({ ...b, items: b.items.map((i) => (sel.has(i.id) && (i.type === 'note' || i.type === 'frame') ? { ...i, color } : i)) });
  };
  const setText = (id: string, text: string) => {
    const b = boardRef.current;
    const it = b.items.find((i) => i.id === id);
    if (!it || it.text === text) return;
    commit({ ...b, items: b.items.map((i) => (i.id === id ? { ...i, text } : i)) });
  };
  const addFiles = async (ids: number[], at?: { x: number; y: number }) => {
    if (!ids.length) return;
    await flush();
    const before = clone(boardRef.current);
    const r = await attempt(() => api.addToProject(projectId, ids, at ? { x: Math.round(at.x), y: Math.round(at.y) } : undefined));
    if (!r) return;
    if (r.added) {
      hist.current.past.push(before);
      hist.current.future = [];
      await reload();
      setSel(new Set(r.itemIds));
      onChanged();
    }
    toast(r.added ? `已加到画布：${r.added} 个文件${r.skipped ? `（${r.skipped} 个已经在画布上）` : ''}` : '这些文件已经在画布上了', r.added ? 'ok' : 'info');
  };

  // ---------------------------------------------------------------- 知识库
  /** Knowledge cards for entries (from the drawer, a drop, or 「放到画布」). */
  const addKnowledge = async (ids: number[], at?: { x: number; y: number }) => {
    if (!ids.length) return;
    await flush();
    const before = clone(boardRef.current);
    const r = await attempt(() => api.kbAddToProject(projectId, ids, at ? { x: Math.round(at.x), y: Math.round(at.y) } : undefined));
    if (!r) return;
    if (r.added) {
      hist.current.past.push(before);
      hist.current.future = [];
      await reload();
      setSel(new Set(r.itemIds));
      onChanged();
    }
    toast(r.added ? `已放到画布：${r.added} 条知识${r.skipped ? `（${r.skipped} 条已经在画布上）` : ''}` : '这些知识已经在画布上了', r.added ? 'ok' : 'info');
  };
  /** The entry a card already belongs to (a knowledge card's own entry, or the entry made from a note / file card). */
  const linked = (it: BoardItem) => (it.kbId !== null ? kbCards.get(it.kbId) : undefined);
  /** 「加入知识库」 for these cards: the knowledge editor opens filled in; saving creates ONE entry and marks the cards. */
  const toKnowledge = async (ids: string[]) => {
    if (!kb) return;
    await flush();
    const pre = await attempt(() => api.kbFromCards(projectId, ids));
    if (!pre) return;
    if (!pre.itemIds.length) {
      if (pre.existing.length) kb.open(pre.existing[0].entryId);
      else toast('选中的卡片里没有可以加入知识库的内容（分组框不算）', 'info');
      return;
    }
    if (pre.existing.length) toast(`${pre.existing.reduce((n, x) => n + x.itemIds.length, 0)} 张卡片已经在知识库里，这次不重复加`, 'info');
    const marked = new Set(pre.itemIds);
    kb.create({ question: pre.question, answer: pre.answer, sources: pre.sources, from: `画布上的 ${pre.itemIds.length} 张卡片` }, (e) => {
      const b = boardRef.current;
      commit({ ...b, items: b.items.map((i) => (marked.has(i.id) ? { ...i, kbId: e.id } : i)) });
      setKbCards((m) => new Map(m).set(e.id, { id: e.id, question: e.question, excerpt: '', type: e.type, owner: e.owner, stale: e.stale, missing: e.missing, draft: e.status === 'draft' }));
      toast('已加入知识库，卡片上有了「知识」标记', 'ok');
      void flush().then(() => reload());
    });
  };
  /** Menu entries about the knowledge base for a set of cards. */
  const kbMenu = (ids: string[]) => {
    if (!kb) return [];
    const cards = boardRef.current.items.filter((i) => ids.includes(i.id) && i.type !== 'frame');
    if (!cards.length) return [];
    const have = cards.map(linked).filter((c): c is KbCard => !!c);
    const freshN = cards.filter((i) => !linked(i) && i.type !== 'knowledge').length;
    return [
      ...(freshN ? [{ label: cards.length > 1 ? `加入知识库（${freshN} 张卡片合成一条）` : '加入知识库', testid: 'card-to-kb', onClick: () => void toKnowledge(ids) }] : []),
      ...(have.length ? [{ label: `打开已有知识「${have[0].question.slice(0, 18)}${have[0].question.length > 18 ? '…' : ''}」`, testid: 'card-open-kb', onClick: () => kb.open(have[0].id) }] : []),
    ];
  };

  const onLinkCompleteRef = useRef<(fromId: string, toId: string) => void>(() => undefined);
  onLinkCompleteRef.current = (fromId, toId) => {
    const b = boardRef.current;
    const fromItem = b.items.find((i) => i.id === fromId);
    const toItem = b.items.find((i) => i.id === toId);
    if (!fromItem || !toItem) return;
    const mode = edgeModeRef.current;

    if (mode === 'normal') {
      if (!b.edges.some((x) => (x.from === fromId && x.to === toId) || (x.from === toId && x.to === fromId))) {
        const edge: BoardEdge = { id: newId('e'), from: fromId, to: toId, label: '', arrow: 'end', color: '', kind: 'normal' };
        commit({ ...b, edges: [...b.edges, edge] });
        setSelEdge(edge.id);
        setSel(new Set());
      }
      return;
    }

    if (fromItem.type === 'frame' || toItem.type === 'frame') {
      toast('分组框不能参与 AI 语义连线，请连接具体卡片', 'info');
      return;
    }

    if (mode === 'relation') {
      const existing = b.edges.find(
        (x) => (x.kind ?? 'normal') === 'relation' && ((x.from === fromId && x.to === toId) || (x.from === toId && x.to === fromId)),
      );
      let edgeId = existing?.id;
      if (!existing) {
        const edge: BoardEdge = {
          id: newId('e'),
          from: fromId,
          to: toId,
          label: '待分析',
          arrow: 'end',
          color: '',
          kind: 'relation',
          meta: { relationType: '' },
        };
        edgeId = edge.id;
        commit({ ...b, edges: [...b.edges, edge] });
      }
      setSelEdge(edgeId ?? null);
      setSel(new Set());
      setPerspModal({
        kind: 'relation',
        fromId,
        toId,
        edgeId,
        title: '青蓝·两两关联分析',
        subtitle: `分析「${itemSummaryName(fromItem)}」与「${itemSummaryName(toItem)}」的关系，生成关联分析卡`,
      });
      return;
    }

    // mode === 'synthesis'
    const toIsSyn = toItem.meta?.derivedKind === 'synthesis';
    const fromIsSyn = fromItem.meta?.derivedKind === 'synthesis';
    if (toIsSyn || fromIsSyn) {
      const hub = toIsSyn ? toItem : fromItem;
      const src = toIsSyn ? fromItem : toItem;
      const curSources = hub.meta?.sourceItemIds ?? [];
      const nextSources = curSources.includes(src.id) ? curSources : [...curSources, src.id];
      const hasEdge = b.edges.some((x) => x.kind === 'synthesis' && x.from === src.id && x.to === hub.id);
      const nextEdge: BoardEdge | null = hasEdge
        ? null
        : {
            id: newId('s'),
            from: src.id,
            to: hub.id,
            label: '',
            arrow: 'end',
            color: '',
            kind: 'synthesis',
            meta: {
              groupId: hub.meta?.groupId,
              cardId: hub.id,
              perspective: hub.meta?.perspective,
            },
          };
      const nextItems = b.items.map((it) =>
        it.id === hub.id ? { ...it, meta: { ...(it.meta ?? {}), sourceItemIds: nextSources } } : it,
      );
      const nextEdges = nextEdge ? [...b.edges, nextEdge] : b.edges;
      commit({ items: nextItems, edges: nextEdges });
      setSel(new Set([hub.id]));
      setSelEdge(null);
      setPendingResynthId(hub.id);
      toast('已追加到综合洞察卡，点击卡片上的「重新综合」即可更新洞察', 'ok');
      return;
    }

    // Neither card is a synthesis card yet: create a golden synthesis edge (and trigger synthesis if one is a derived card).
    if (!b.edges.some((x) => x.kind === 'synthesis' && ((x.from === fromId && x.to === toId) || (x.from === toId && x.to === fromId)))) {
      const edge: BoardEdge = { id: newId('s'), from: fromId, to: toId, label: '', arrow: 'end', color: '', kind: 'synthesis' };
      commit({ ...b, edges: [...b.edges, edge] });
      setSelEdge(edge.id);
    }
    if (fromItem.meta?.derivedKind || toItem.meta?.derivedKind) {
      setPerspModal({
        kind: 'synthesis',
        sourceItemIds: [fromId, toId],
        title: '金橙·多点综合洞察',
        subtitle: '将选中的分析结果与其他卡片综合提炼为高阶洞察卡',
      });
    } else {
      toast('已画出金橙综合线；多选 3 张以上卡片点「金橙多点综合（生卡）」，或连向已有综合洞察卡', 'info');
    }
  };

  function itemSummaryName(it: BoardItem): string {
    if (it.type === 'file') return files.get(it.fileId ?? -1)?.name ?? (it.fileName || '文件卡');
    if (it.type === 'knowledge') return kbCards.get(it.kbId ?? -1)?.question ?? (it.text || '知识卡');
    return (it.text.split('\n')[0] || (it.meta?.derivedKind === 'synthesis' ? '综合洞察卡' : it.meta?.derivedKind === 'relation' ? '关联分析卡' : '便签')).slice(0, 22);
  }

  // ---------------------------------------------------------------- pointer interactions
  type Drag =
    | { t: 'pan'; sx: number; sy: number; vx: number; vy: number }
    | { t: 'box'; sx: number; sy: number; add: Set<string> }
    | { t: 'move'; sx: number; sy: number; start: Map<string, { x: number; y: number }>; before: Snap; moved: boolean; click?: string }
    | { t: 'resize'; id: string; sx: number; sy: number; w: number; h: number; before: Snap }
    | { t: 'link'; from: string };
  const drag = useRef<Drag | null>(null);

  const onBgDown = (e: React.MouseEvent) => {
    if (e.button === 2) return;
    setEditing(null);
    const w = toWorld(e.clientX, e.clientY);
    if (e.button === 1 || tool === 'hand' || space.current) {
      drag.current = { t: 'pan', sx: e.clientX, sy: e.clientY, vx: vp.x, vy: vp.y };
      return;
    }
    if (tool === 'note' || tool === 'text' || tool === 'frame') {
      // Keep the focus in the new item's editor (the default mousedown would blur it right away).
      e.preventDefault();
      addItem(tool, w);
      return;
    }
    setSelEdge(null);
    const keep = e.shiftKey || e.ctrlKey ? new Set(sel) : new Set<string>();
    if (!e.shiftKey && !e.ctrlKey) setSel(new Set());
    drag.current = { t: 'box', sx: w.x, sy: w.y, add: keep };
    setBox({ x1: w.x, y1: w.y, x2: w.x, y2: w.y });
  };
  const onItemDown = (e: React.MouseEvent, it: BoardItem) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (editing === it.id) return;
    // With the note / text / frame tool, a click on a card places the new item there (like on the empty canvas).
    if ((tool === 'note' || tool === 'text' || tool === 'frame') && !space.current) {
      e.preventDefault();
      setEditing(null);
      addItem(tool, toWorld(e.clientX, e.clientY));
      return;
    }
    if (tool === 'hand' || space.current) {
      drag.current = { t: 'pan', sx: e.clientX, sy: e.clientY, vx: vp.x, vy: vp.y };
      return;
    }
    if (tool === 'link') {
      drag.current = { t: 'link', from: it.id };
      const w = toWorld(e.clientX, e.clientY);
      setLinkDraft({ from: it.id, x: w.x, y: w.y });
      return;
    }
    setSelEdge(null);
    let next = new Set(sel);
    if (e.shiftKey || e.ctrlKey) {
      if (next.has(it.id)) next.delete(it.id);
      else next.add(it.id);
    } else if (!next.has(it.id)) next = new Set([it.id]);
    setSel(next);
    if (it.type === 'file' && it.fileId && files.has(it.fileId) && !e.shiftKey && !e.ctrlKey) onSelect(it.fileId);
    const b = boardRef.current;
    const moving = new Set([...next].filter((id) => b.items.some((x) => x.id === id)));
    // Moving a frame moves what is inside it.
    const frames = b.items.filter((x) => x.type === 'frame');
    for (const fr of b.items.filter((x) => moving.has(x.id) && x.type === 'frame')) {
      for (const x of b.items) if (!moving.has(x.id) && frameOf(x, frames)?.id === fr.id) moving.add(x.id);
    }
    const start = new Map(b.items.filter((x) => moving.has(x.id)).map((x) => [x.id, { x: x.x, y: x.y }]));
    const w = toWorld(e.clientX, e.clientY);
    // A plain click (no drag, no Shift / Ctrl) on a knowledge card opens the entry.
    drag.current = { t: 'move', sx: w.x, sy: w.y, start, before: clone(b), moved: false, click: it.type === 'knowledge' && !e.shiftKey && !e.ctrlKey ? it.id : undefined };
  };
  const onResizeDown = (e: React.MouseEvent, it: BoardItem) => {
    e.stopPropagation();
    const w = toWorld(e.clientX, e.clientY);
    drag.current = { t: 'resize', id: it.id, sx: w.x, sy: w.y, w: it.w, h: it.h, before: clone(boardRef.current) };
  };
  const onLinkHandleDown = (e: React.MouseEvent, it: BoardItem) => {
    e.stopPropagation();
    drag.current = { t: 'link', from: it.id };
    const w = toWorld(e.clientX, e.clientY);
    setLinkDraft({ from: it.id, x: w.x, y: w.y });
  };
  useEffect(() => {
    const move = (e: MouseEvent) => {
      const d = drag.current;
      if (!d) return;
      if (d.t === 'pan') {
        setVp((v) => ({ ...v, x: d.vx + e.clientX - d.sx, y: d.vy + e.clientY - d.sy }));
        return;
      }
      const w = toWorld(e.clientX, e.clientY);
      if (d.t === 'box') setBox({ x1: d.sx, y1: d.sy, x2: w.x, y2: w.y });
      if (d.t === 'move') {
        const dx = Math.round(w.x - d.sx);
        const dy = Math.round(w.y - d.sy);
        if (!d.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
        d.moved = true;
        const b = boardRef.current;
        const next = { ...b, items: b.items.map((i) => (d.start.has(i.id) ? { ...i, x: d.start.get(i.id)!.x + dx, y: d.start.get(i.id)!.y + dy } : i)) };
        boardRef.current = next;
        setBoard(next);
      }
      if (d.t === 'resize') {
        const b = boardRef.current;
        const next = { ...b, items: b.items.map((i) => (i.id === d.id ? { ...i, w: Math.max(60, Math.round(d.w + w.x - d.sx)), h: Math.max(32, Math.round(d.h + w.y - d.sy)) } : i)) };
        boardRef.current = next;
        setBoard(next);
      }
      if (d.t === 'link') setLinkDraft((l) => (l ? { ...l, x: w.x, y: w.y } : l));
    };
    const up = (e: MouseEvent) => {
      const d = drag.current;
      drag.current = null;
      if (!d) return;
      if (d.t === 'box') {
        setBox(null);
        const w = toWorld(e.clientX, e.clientY);
        const x1 = Math.min(d.sx, w.x);
        const x2 = Math.max(d.sx, w.x);
        const y1 = Math.min(d.sy, w.y);
        const y2 = Math.max(d.sy, w.y);
        if (x2 - x1 < 3 && y2 - y1 < 3) return;
        const hit = boardRef.current.items.filter((i) => i.x < x2 && i.x + i.w > x1 && i.y < y2 && i.y + i.h > y1 && (i.type !== 'frame' || (i.x >= x1 && i.x + i.w <= x2 && i.y >= y1 && i.y + i.h <= y2)));
        setSel(new Set([...d.add, ...hit.map((i) => i.id)]));
      }
      if (d.t === 'move' && d.moved) commit(boardRef.current, d.before);
      if (d.t === 'move' && !d.moved && d.click) openKbCard.current(d.click);
      if (d.t === 'resize') commit(boardRef.current, d.before);
      if (d.t === 'link') {
        setLinkDraft(null);
        const target = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest('[data-item]')?.getAttribute('data-item');
        if (target && target !== d.from) onLinkCompleteRef.current(d.from, target);
        setTool('select');
      }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [projectId]);

  const openKbCard = useRef<(itemId: string) => void>(() => undefined);
  openKbCard.current = (itemId) => {
    const it = boardRef.current.items.find((i) => i.id === itemId);
    const c = it ? linked(it) : undefined;
    if (c) kb?.open(c.id);
    else if (it?.type === 'knowledge') toast('这条知识已经从知识库删除了，卡片只是留个记号。可以从画布移除它。', 'info');
  };

  // ---------------------------------------------------------------- keyboard
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (document.querySelector('.modal-mask, .palette-mask')) return;
      const k = e.key.toLowerCase();
      if (e.key === ' ') {
        space.current = true;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); undo(); return; }
      if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); e.stopPropagation(); redo(); return; }
      if ((e.ctrlKey || e.metaKey) && k === 'a') { e.preventDefault(); e.stopPropagation(); setSel(new Set(boardRef.current.items.map((i) => i.id))); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); deleteSel(); return; }
      if (e.key === 'Escape') { setSel(new Set()); setSelEdge(null); setTool('select'); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tk: Record<string, Tool> = { v: 'select', h: 'hand', n: 'note', t: 'text', f: 'frame', l: 'link' };
      if (tk[k]) setTool(tk[k]);
      if (k === '0' || e.key === 'Home') fit();
    };
    const upk = (e: KeyboardEvent) => {
      if (e.key === ' ') space.current = false;
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', upk);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', upk);
    };
  });

  apiRef.current = {
    addNote: (raw, color = 'yellow') => {
      // AI answers cite files as [#id]: in a note that becomes the file's name.
      const text = raw.replace(/\[#(\d+)\]/g, (_m, id) => {
        const f = files.get(Number(id));
        return f ? `（见 ${f.name}）` : '';
      });
      const lines = Math.min(30, Math.ceil(text.length / 22) + text.split('\n').length);
      const w = 320;
      const h = Math.max(160, Math.min(560, 24 + lines * 19));
      // Next to everything already on the canvas, so it covers nothing.
      const cur = boardRef.current.items;
      const b = cur.length ? bbox(cur) : null;
      const c = b ? { x: b.x + b.w + 60 + w / 2, y: b.y + h / 2 } : viewCenter();
      const it = addItem('note', c, { text, color, w, h });
      setEditing(null);
      setTimeout(() => centerOn(it), 0);
    },
    snapshot: () => renderSnapshot(boardRef.current, files),
    flush,
  };

  // ---------------------------------------------------------------- render
  const items = board.items;
  const byId = new Map(items.map((i) => [i.id, i]));
  const framesList = useMemo(() => items.filter((i) => i.type === 'frame'), [items]);
  const ordered = [...items].sort((a, b) => (a.type === 'frame' ? 0 : 1) - (b.type === 'frame' ? 0 : 1) || a.z - b.z);
  const selItems = items.filter((i) => sel.has(i.id));
  const selNonFrame = selItems.filter((i) => i.type !== 'frame');
  const edge = board.edges.find((e) => e.id === selEdge) ?? null;
  const single = selItems.length === 1 ? selItems[0] : null;
  const counts = useMemo(() => ({ files: items.filter((i) => i.type === 'file').length, dangling: items.filter((i) => i.type === 'file' && (i.fileId === null || !files.has(i.fileId))).length, kb: items.filter((i) => i.type === 'knowledge').length }), [items, files]);

  const canPairAnalyze = selNonFrame.length === 2;
  const canMultiSynthesis = selNonFrame.length >= 3 || (selNonFrame.length >= 2 && selNonFrame.some((i) => !!i.meta?.derivedKind));

  const kbSnapshotList = useMemo(() => [...kbCards.values()], [kbCards]);
  const fileSnapshotList = useMemo(() => [...files.values()], [files]);
  const staleById = useMemo(() => {
    const map = new Map<string, boolean>();
    const snap = { items, files: fileSnapshotList, kb: kbSnapshotList };
    for (const it of items) {
      if (it.meta?.derivedKind) map.set(it.id, isDerivedCardStale(snap, it));
    }
    return map;
  }, [items, fileSnapshotList, kbSnapshotList]);

  const focusActiveIds = useMemo(() => {
    if (!focusChain || (!sel.size && !selEdge)) return null;
    const active = new Set<string>(sel);
    if (selEdge) {
      const se = board.edges.find((e) => e.id === selEdge);
      if (se) {
        active.add(se.from);
        active.add(se.to);
      }
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const e of board.edges) {
        if (active.has(e.from) && !active.has(e.to)) {
          active.add(e.to);
          changed = true;
        }
        if (active.has(e.to) && !active.has(e.from)) {
          active.add(e.from);
          changed = true;
        }
      }
      for (const it of items) {
        const srcs = it.meta?.sourceItemIds ?? [];
        if (!srcs.length) continue;
        if (active.has(it.id)) {
          for (const sid of srcs) {
            if (!active.has(sid)) {
              active.add(sid);
              changed = true;
            }
          }
        } else if (srcs.some((sid) => active.has(sid))) {
          active.add(it.id);
          changed = true;
        }
      }
    }
    return active;
  }, [focusChain, sel, selEdge, board.edges, items]);

  const isItemDimmed = (it: BoardItem) => {
    if (!focusActiveIds) return false;
    if (focusActiveIds.has(it.id)) return false;
    if (it.type === 'frame') {
      return !items.some((x) => x.type !== 'frame' && focusActiveIds.has(x.id) && frameOf(x, framesList)?.id === it.id);
    }
    return true;
  };

  const visibleEdges = useMemo(
    () => board.edges.filter((e) => edgeFilter === 'all' || (e.kind ?? 'normal') === edgeFilter),
    [board.edges, edgeFilter],
  );

  // ---------------------------------------------------------------- AI actions (relation / synthesis / discover / harvest / promote)
  const toggleDerivedMeta = async (it: BoardItem, patch: Partial<BoardItemMeta>) => {
    const nextMeta: BoardItemMeta = { ...(it.meta ?? {}), ...patch };
    const nextBoard = {
      ...boardRef.current,
      items: boardRef.current.items.map((x) => (x.id === it.id ? { ...x, meta: nextMeta } : x)),
    };
    boardRef.current = nextBoard;
    setBoard(nextBoard);
    if (saveTimer.current) {
      await flush();
    } else {
      await attempt(() => api.boardUpdateItemMeta(projectId, it.id, patch));
    }
  };

  const openPairDialog = (a: BoardItem, b: BoardItem, edgeId?: string, force = false, defaultPerspective?: string) => {
    setPerspModal({
      kind: 'relation',
      fromId: a.id,
      toId: b.id,
      edgeId,
      force,
      defaultPerspective,
      title: force ? '重算关联分析卡' : '青蓝·两两关联分析',
      subtitle: `分析「${itemSummaryName(a)}」与「${itemSummaryName(b)}」之间的业务关联并生成分析卡`,
    });
  };

  const openSynthesisDialog = (cards: BoardItem[], existingCardId?: string, force = false, defaultPerspective?: string) => {
    setPerspModal({
      kind: 'synthesis',
      sourceItemIds: cards.map((c) => c.id),
      existingCardId,
      force,
      defaultPerspective,
      title: existingCardId ? '重算综合洞察卡' : '金橙·多点综合洞察',
      subtitle: `跨 ${cards.length} 张卡片提炼共性规律、信息盲区与可执行延伸建议`,
    });
  };

  const recomputeDerivedCard = (it: BoardItem) => {
    if (it.meta?.locked) {
      toast('卡片已锁定，请先点击「已锁定」解锁后再重算', 'info');
      return;
    }
    const srcs = (it.meta?.sourceItemIds ?? []).map((id) => boardRef.current.items.find((x) => x.id === id)).filter((x): x is BoardItem => !!x);
    if (it.meta?.derivedKind === 'relation') {
      if (srcs.length < 2) {
        toast('原始卡片已不在画布上，无法重算', 'info');
        return;
      }
      const linkedEdge = boardRef.current.edges.find(
        (e) => (e.kind ?? 'normal') === 'relation' && (e.meta?.cardId === it.id || ((e.from === srcs[0].id && e.to === srcs[1].id) || (e.from === srcs[1].id && e.to === srcs[0].id))),
      );
      openPairDialog(srcs[0], srcs[1], linkedEdge?.id, true, it.meta.perspective);
      return;
    }
    if (it.meta?.derivedKind === 'synthesis') {
      if (srcs.length < 2) {
        toast('综合来源卡片不足 2 张，无法重算', 'info');
        return;
      }
      openSynthesisDialog(srcs, it.id, true, it.meta.perspective);
    }
  };

  const submitPerspective = async (perspective: string, customPrompt: string) => {
    if (!perspModal) return;
    await flush();
    setPerspBusy(true);
    if (perspModal.kind === 'relation') {
      const res = await attempt(() =>
        api.boardAnalyzeRelation(projectId, perspModal.fromId, perspModal.toId, {
          edgeId: perspModal.edgeId,
          perspective,
          customPrompt: customPrompt || undefined,
          force: perspModal.force,
        }),
      );
      setPerspBusy(false);
      if (res) {
        setPerspModal(null);
        if (res.locked) toast('关联分析卡已锁定，未覆盖原内容', 'info');
        else toast(`已生成关联分析卡（${res.result.relationType}）`, 'ok');
        await reload(true);
        setSel(new Set([res.card.id]));
        setSelEdge(null);
        onChanged();
      }
      return;
    }

    const res = await attempt(() =>
      api.boardAnalyzeSynthesis(projectId, perspModal.sourceItemIds, {
        existingCardId: perspModal.existingCardId,
        perspective,
        customPrompt: customPrompt || undefined,
        force: perspModal.force,
      }),
    );
    setPerspBusy(false);
    if (res) {
      setPerspModal(null);
      setPendingResynthId(null);
      if (res.locked) toast('综合洞察卡已锁定，未覆盖原内容', 'info');
      else toast(`已生成综合洞察卡（综合 ${res.result.sourceItemIds.length} 张卡）`, 'ok');
      await reload(true);
      setSel(new Set([res.card.id]));
      setSelEdge(null);
      onChanged();
    }
  };

  const promoteDerivedCard = async (it: BoardItem) => {
    if (!kb) return;
    await flush();
    const pre = await attempt(() => api.boardPromoteCardPrefill(projectId, it.id));
    if (!pre) return;
    if (!pre.itemIds.length && pre.existing.length) {
      kb.open(pre.existing[0].entryId);
      return;
    }
    kb.create(
      {
        question: pre.question,
        answer: pre.answer,
        type: pre.type,
        sources: pre.sources,
        from: it.meta?.derivedKind === 'relation' ? '关联分析卡升格' : '综合洞察卡升格',
      },
      (e) => {
        const b = boardRef.current;
        commit({ ...b, items: b.items.map((i) => (i.id === it.id ? { ...i, kbId: e.id } : i)) });
        setKbCards((m) =>
          new Map(m).set(e.id, {
            id: e.id,
            question: e.question,
            excerpt: '',
            type: e.type,
            owner: e.owner,
            stale: e.stale,
            missing: e.missing,
            draft: e.status === 'draft',
          }),
        );
        toast('已升格进知识库，已自动带上溯源出处', 'ok');
        void flush().then(() => reload());
      },
    );
  };

  const runDiscover = async () => {
    await flush();
    setDiscoverBusy(true);
    const list = await attempt(() => api.boardDiscoverConnections(projectId));
    setDiscoverBusy(false);
    if (list) setDiscoverList(list);
  };

  const openDiscover = () => {
    setDiscoverOpen(true);
    setDrawer(false);
    setKbDrawer(false);
    void runDiscover();
  };

  const acceptSuggestion = async (s: DiscoverySuggestion) => {
    await flush();
    setDiscoverBusyId(s.id);
    if (s.kind === 'relation') {
      const res = await attempt(() =>
        api.boardAnalyzeRelation(projectId, s.sourceItemIds[0], s.sourceItemIds[1], { perspective: s.perspective }),
      );
      setDiscoverBusyId(null);
      if (res) {
        setDiscoverList((prev) => prev.filter((x) => x.id !== s.id));
        await reload(true);
        setSel(new Set([res.card.id]));
        setSelEdge(null);
        onChanged();
        toast(`已采纳关联建议并生成「${res.result.relationType}」分析卡`, 'ok');
      }
      return;
    }
    const res = await attempt(() =>
      api.boardAnalyzeSynthesis(projectId, s.sourceItemIds, { perspective: s.perspective }),
    );
    setDiscoverBusyId(null);
    if (res) {
      setDiscoverList((prev) => prev.filter((x) => x.id !== s.id));
      await reload(true);
      setSel(new Set([res.card.id]));
      setSelEdge(null);
      onChanged();
      toast('已采纳综合建议并生成综合洞察卡', 'ok');
    }
  };

  const dismissSuggestion = (id: string) => {
    setDiscoverList((prev) => prev.filter((x) => x.id !== id));
  };

  const focusSuggestion = (s: DiscoverySuggestion) => {
    const targets = boardRef.current.items.filter((i) => s.sourceItemIds.includes(i.id));
    if (!targets.length) return;
    setSel(new Set(targets.map((t) => t.id)));
    setSelEdge(null);
    centerOn(targets[0]);
  };

  const fileMenu = (e: React.MouseEvent, it: BoardItem) => {
    const f = it.fileId !== null ? files.get(it.fileId) : undefined;
    openContextMenu(e, [
      { label: '打开', disabled: !f || fileState[f.id] !== 'ok', onClick: () => attempt(() => api.openFile(f!.id)) },
      { label: '在资源管理器中显示', disabled: !f || fileState[f.id] !== 'ok', onClick: () => attempt(() => api.showInFolder(f!.id)) },
      { label: '在素材库中显示详情', disabled: !f, onClick: () => f && onSelect(f.id) },
      ...(f ? kbMenu([it.id]) : []),
      { label: '', sep: true, onClick: () => {} },
      { label: '从画布移除（文件不动）', testid: 'card-remove', onClick: () => { setSel(new Set([it.id])); setTimeout(() => deleteSel(), 0); } },
    ]);
  };

  return (
    <div className="pb-wrap">
      <div className="pb-toolbar" data-testid="board-toolbar">
        {([['select', 'pointer', '选择（V）'], ['hand', 'hand', '拖动画面（H，或按住空格）'], ['note', 'note', '便签（N）'], ['text', 'text', '文字（T）'], ['frame', 'frame', '框 / 分组（F）'], ['link', 'link', '连线（L）：从一张卡片拖到另一张']] as [Tool, string, string][]).map(([t, icon, title]) => (
          <button key={t} className={`pb-tool ${tool === t ? 'on' : ''}`} title={title} onClick={() => setTool(t)} data-testid={`tool-${t}`}><Icon name={icon} size={16} /></button>
        ))}
        <div className="pb-edge-modes" title="选择连线模式后再拖卡片连线">
          <button
            className={`pb-mode-pill ${edgeMode === 'normal' ? 'on' : ''}`}
            onClick={() => setEdgeMode('normal')}
            data-testid="edge-mode-normal"
          >
            普通连线
          </button>
          <button
            className={`pb-mode-pill is-relation ${edgeMode === 'relation' ? 'on' : ''}`}
            onClick={() => { setEdgeMode('relation'); setTool('link'); }}
            data-testid="edge-mode-relation"
          >
            青蓝·两两关联
          </button>
          <button
            className={`pb-mode-pill is-synthesis ${edgeMode === 'synthesis' ? 'on' : ''}`}
            onClick={() => { setEdgeMode('synthesis'); setTool('link'); }}
            data-testid="edge-mode-synthesis"
          >
            金橙·多点综合
          </button>
        </div>
        <span className="pb-sep" />
        <button className="pb-tool" title="撤销（Ctrl+Z）" onClick={undo} data-testid="board-undo"><Icon name="undoArrow" size={16} /></button>
        <button className="pb-tool" title="重做（Ctrl+Y）" onClick={redo} data-testid="board-redo"><Icon name="redo" size={16} /></button>
        <span className="pb-sep" />
        <button className="pb-tool" title="缩小" onClick={() => zoomAt(1 / 1.2)}><Icon name="zoomOut" size={16} /></button>
        <span className="pb-zoom" data-testid="board-zoom">{Math.round(vp.zoom * 100)}%</span>
        <button className="pb-tool" title="放大" onClick={() => zoomAt(1.2)}><Icon name="zoomIn" size={16} /></button>
        <button className="pb-tool" title="适应画面（0）" onClick={() => fit()} data-testid="board-fit"><Icon name="fit" size={16} /></button>
        <span className="pb-sep" />
        <button className={`btn btn-sm ${drawer ? 'btn-on' : ''}`} onClick={() => { setDrawer(!drawer); setKbDrawer(false); setDiscoverOpen(false); }} data-testid="board-add-files"><Icon name="plus" size={14} /> 添加文件</button>
        {kb && <button className={`btn btn-sm ${kbDrawer ? 'btn-on' : ''}`} onClick={() => { setKbDrawer(!kbDrawer); setDrawer(false); setDiscoverOpen(false); }} data-testid="board-add-kb" title="把知识库里的条目放到画布上"><Icon name="book" size={14} /> 添加知识</button>}
        <span className="pb-sep" />
        <button className="btn btn-sm" onClick={() => setHarvestModal({ scopeKind: 'board' })} data-testid="board-harvest-open" title="从看板自动梳理提炼知识条目并检查重复与冲突">
          <Icon name="book" size={14} /> 摘取知识整合
        </button>
        <button className={`btn btn-sm ${discoverOpen ? 'btn-on' : ''}`} onClick={() => (discoverOpen ? setDiscoverOpen(false) : openDiscover())} data-testid="board-discover-open" title="让 AI 在画布卡片中发现未连线的潜在关联与综合簇">
          <Icon name="ai" size={14} /> 发现隐藏关联
        </button>
        <span className="pb-sep" />
        <div className="pb-edge-filters">
          <button className={`pb-filter-pill ${edgeFilter === 'all' ? 'on' : ''}`} onClick={() => setEdgeFilter('all')} data-testid="edge-filter-all">全部连线</button>
          <button className={`pb-filter-pill is-relation ${edgeFilter === 'relation' ? 'on' : ''}`} onClick={() => setEdgeFilter('relation')} data-testid="edge-filter-relation">仅关联线</button>
          <button className={`pb-filter-pill is-synthesis ${edgeFilter === 'synthesis' ? 'on' : ''}`} onClick={() => setEdgeFilter('synthesis')} data-testid="edge-filter-synthesis">仅综合线</button>
        </div>
        <button
          className={`btn btn-sm ${focusChain ? 'btn-on' : ''}`}
          onClick={() => setFocusChain(!focusChain)}
          data-testid="board-focus-chain"
          title="开启后，选中任意卡片或连线只高亮其上下游链路，其余虚化"
        >
          <Icon name="eye" size={14} /> 链路聚焦
        </button>
        <span className="spacer" />
        <span className="muted small" data-testid="board-status">
          {counts.files - counts.dangling} 个文件{counts.dangling ? <span className="warn-text"> · 另有 {counts.dangling} 张卡片的文件已不在素库</span> : null}{counts.kb ? ` · ${counts.kb} 张知识卡` : ''} · {board.edges.length} 条连线 ·{' '}
          {saving === 'saved' ? '已自动保存' : saving === 'error' ? <span className="warn-text">保存失败</span> : '保存中…'}
        </span>
      </div>

      <div
        ref={wrap}
        className={`pb-canvas tool-${tool} edge-mode-${edgeMode} ${dropHot ? 'drop-hot' : ''}`}
        onMouseDown={onBgDown}
        onDragOver={(e) => {
          if (!canDrop(e)) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'copy';
          setDropHot(true);
        }}
        onDragLeave={() => setDropHot(false)}
        onDrop={async (e) => {
          if (!canDrop(e)) return;
          e.preventDefault();
          e.stopPropagation();
          setDropHot(false);
          const at = toWorld(e.clientX, e.clientY);
          const kbIds = kbIdsFromDrop(e);
          if (kbIds.length) return void addKnowledge(kbIds, { x: at.x - KB_CARD_W / 2, y: at.y - KB_CARD_H / 2 });
          const r = await idsFromDrop(e);
          if (r.missing.length && !r.ids.length) toast('这些文件还不在素库里。先把所在文件夹关联进来，再拖到画布上。', 'info');
          else if (r.missing.length) toast(`${r.missing.length} 个文件不在素库里，没有加到画布`, 'info');
          await addFiles(r.ids, { x: at.x - CARD_W / 2, y: at.y - CARD_H / 2 });
        }}
        data-testid="board-canvas"
      >
        {(selItems.length > 0 || edge) && (
          <div className="pb-selbar" onMouseDown={(e) => e.stopPropagation()} data-testid="board-selbar">
            {selItems.length > 0 && <b>已选 {selItems.length}</b>}
            {selItems.length >= 2 && (
              <>
                <button className="pb-tool" title="左对齐" onClick={() => align('left')} data-testid="align-left"><Icon name="alignLeft" size={15} /></button>
                <button className="pb-tool" title="顶端对齐" onClick={() => align('top')} data-testid="align-top"><Icon name="alignTop" size={15} /></button>
                <button className="pb-tool" title="水平居中" onClick={() => align('cx')}><Icon name="alignCx" size={15} /></button>
                <button className="pb-tool" title="垂直居中" onClick={() => align('cy')}><Icon name="alignCy" size={15} /></button>
                {selItems.length >= 3 && <button className="pb-tool" title="水平等距" onClick={() => align('dh')}><Icon name="distH" size={15} /></button>}
                {selItems.length >= 3 && <button className="pb-tool" title="垂直等距" onClick={() => align('dv')}><Icon name="distV" size={15} /></button>}
              </>
            )}
            {canPairAnalyze && (
              <button
                className="btn btn-xs v5-btn-relation"
                onClick={() => openPairDialog(selNonFrame[0], selNonFrame[1])}
                data-testid="board-pair-analyze"
              >
                <Icon name="ai" size={13} /> 青蓝关联分析（生卡）
              </button>
            )}
            {canMultiSynthesis && (
              <button
                className="btn btn-xs v5-btn-synthesis"
                onClick={() => openSynthesisDialog(selNonFrame)}
                data-testid="board-multi-synthesis"
              >
                <Icon name="ai" size={13} /> 金橙多点综合（生卡）
              </button>
            )}
            {selNonFrame.length >= 1 && (
              <button
                className="btn btn-xs"
                onClick={() => setHarvestModal({ scopeKind: 'selection' })}
                data-testid="board-harvest-selection"
              >
                <Icon name="book" size={13} /> 摘取所选入知识库
              </button>
            )}
            {selItems.some((i) => i.type !== 'frame') && <button className="btn btn-xs" onClick={group} data-testid="board-group"><Icon name="frame" size={13} /> 成组</button>}
            {kb && selItems.some((i) => i.type !== 'frame' && i.type !== 'knowledge' && !linked(i)) && (
              <button className="btn btn-xs" onClick={() => void toKnowledge(selItems.map((i) => i.id))} data-testid="board-to-kb" title="用选中的卡片新建一条知识：文字进问题和回答，文件卡片成为出处"><Icon name="book" size={13} /> 加入知识库</button>
            )}
            {kb && selItems.some((i) => linked(i)) && !selItems.some((i) => i.type !== 'frame' && i.type !== 'knowledge' && !linked(i)) && (
              <button className="btn btn-xs" onClick={() => kb.open(selItems.map(linked).find((c) => c)!.id)} data-testid="board-open-kb"><Icon name="book" size={13} /> 打开已有知识</button>
            )}
            {selItems.some((i) => (i.type === 'note' && !i.meta?.derivedKind) || i.type === 'frame') && (
              <span className="pb-colors">
                {Object.keys(selItems.some((i) => i.type === 'note' && !i.meta?.derivedKind) ? COLOR_LABEL : FRAME_COLORS).map((c) => (
                  <button key={c} className="pb-color" title={COLOR_LABEL[c] ?? c} style={{ background: NOTE_COLORS[c] ?? FRAME_COLORS[c] }} onClick={() => setColor(c)} />
                ))}
              </span>
            )}
            {edge && (
              <>
                <b>{edge.kind === 'relation' ? '青蓝关联线' : edge.kind === 'synthesis' ? '金橙综合线' : '连线'}</b>
                {(() => {
                  const ea = byId.get(edge.from);
                  const eb = byId.get(edge.to);
                  if (!ea || !eb || ea.type === 'frame' || eb.type === 'frame' || edge.kind === 'synthesis') return null;
                  return (
                    <button
                      className="btn btn-xs v5-btn-relation"
                      data-testid="edge-analyze-relation"
                      onClick={() => openPairDialog(ea, eb, edge.id, !!edge.meta?.cardId, edge.meta?.perspective)}
                    >
                      <Icon name="ai" size={13} /> {edge.meta?.cardId ? '重算关联' : 'AI 分析关联'}
                    </button>
                  );
                })()}
                <select className="input input-xs" value={edge.arrow} onChange={(e) => commit({ ...board, edges: board.edges.map((x) => (x.id === edge.id ? { ...x, arrow: e.target.value as BoardEdge['arrow'] } : x)) })} data-testid="edge-arrow">
                  <option value="end">单向箭头 →</option>
                  <option value="both">双向 ↔</option>
                  <option value="none">无箭头 —</option>
                </select>
                <button className="btn btn-xs" data-testid="edge-label" onClick={async () => { const l = await promptDialog('连线上的文字', '例如：依据、改版、发给客户', edge.label); if (l !== null) commit({ ...boardRef.current, edges: boardRef.current.edges.map((x) => (x.id === edge.id ? { ...x, label: l } : x)) }); }}>标注文字</button>
              </>
            )}
            <button className="btn btn-xs" onClick={deleteSel} data-testid="board-delete"><Icon name="x" size={13} /> {edge && !selItems.length ? '删除连线' : '从画布移除'}</button>
          </div>
        )}

        <div className="pb-world" style={{ transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})` }}>
          <svg className="pb-edges" width="1" height="1" overflow="visible">
            <defs>
              <marker id="pb-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" style={{ fill: 'var(--pb-arrow)' }} /></marker>
              <marker id="pb-arrow-sel" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" style={{ fill: 'var(--pb-arrow-on)' }} /></marker>
              <marker id="pb-arrow-relation" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" style={{ fill: 'var(--edge-relation)' }} /></marker>
              <marker id="pb-arrow-synthesis" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" style={{ fill: 'var(--edge-synthesis)' }} /></marker>
            </defs>
            {visibleEdges.map((e) => {
              const a = byId.get(e.from);
              const b = byId.get(e.to);
              if (!a || !b) return null;
              const kind: EdgeKind = e.kind ?? 'normal';
              const p1 = edgePoint(a, center(b));
              const p2 = edgePoint(b, center(a));
              const on = e.id === selEdge;
              const dimmed = !!focusActiveIds && !(focusActiveIds.has(e.from) && focusActiveIds.has(e.to)) && !on;
              const mk = on
                ? 'url(#pb-arrow-sel)'
                : kind === 'relation'
                  ? 'url(#pb-arrow-relation)'
                  : kind === 'synthesis'
                    ? 'url(#pb-arrow-synthesis)'
                    : 'url(#pb-arrow)';
              const mx = (p1.x + p2.x) / 2;
              const my = (p1.y + p2.y) / 2;
              const dPath = kind === 'synthesis' ? synthPath(p1, p2) : null;
              const showInlineAnalyze = kind === 'relation' && !e.meta?.cardId && a.type !== 'frame' && b.type !== 'frame';
              return (
                <g
                  key={e.id}
                  className={`pb-edge kind-${kind} ${on ? 'on' : ''} ${dimmed ? 'dimmed' : ''}`}
                  data-testid="board-edge"
                  data-edge-kind={kind}
                  onMouseDown={(ev) => { ev.stopPropagation(); setSelEdge(e.id); setSel(new Set()); }}
                  onDoubleClick={async () => { const l = await promptDialog('连线上的文字', '例如：依据、改版、发给客户', e.label); if (l !== null) commit({ ...boardRef.current, edges: boardRef.current.edges.map((x) => (x.id === e.id ? { ...x, label: l } : x)) }); }}
                >
                  {dPath ? (
                    <>
                      <path d={dPath} className="pb-edge-hit" fill="none" />
                      <path d={dPath} className="pb-edge-line" markerEnd={e.arrow !== 'none' ? mk : undefined} markerStart={e.arrow === 'both' ? mk : undefined} />
                    </>
                  ) : (
                    <>
                      <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} className="pb-edge-hit" />
                      <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} className="pb-edge-line" markerEnd={e.arrow !== 'none' ? mk : undefined} markerStart={e.arrow === 'both' ? mk : undefined} />
                    </>
                  )}
                  {(e.label || showInlineAnalyze) && (
                    <foreignObject x={mx - 90} y={my - 14} width="180" height="28" style={{ overflow: 'visible' }}>
                      <div className={`pb-edge-label ${kind !== 'normal' ? `is-${kind}` : ''}`} data-testid="edge-label-text">
                        {e.label && <span>{e.label}</span>}
                        {showInlineAnalyze && (
                          <button
                            className="pb-edge-ai-btn"
                            data-testid="edge-inline-analyze"
                            onMouseDown={(ev) => ev.stopPropagation()}
                            onClick={(ev) => { ev.stopPropagation(); openPairDialog(a, b, e.id); }}
                          >
                            AI 分析关联
                          </button>
                        )}
                      </div>
                    </foreignObject>
                  )}
                </g>
              );
            })}
            {discoverList.map((s) => {
              const srcs = s.sourceItemIds.map((id) => byId.get(id)).filter((x): x is BoardItem => !!x);
              if (srcs.length < 2) return null;
              if (s.kind === 'relation') {
                const p1 = edgePoint(srcs[0], center(srcs[1]));
                const p2 = edgePoint(srcs[1], center(srcs[0]));
                const mx = (p1.x + p2.x) / 2;
                const my = (p1.y + p2.y) / 2;
                return (
                  <g key={s.id} className="pb-edge-suggested is-relation" data-testid="suggested-edge" data-discover-kind="relation">
                    <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} className="pb-edge-line suggested" markerEnd="url(#pb-arrow-relation)" />
                    <foreignObject x={mx - 120} y={my - 16} width="240" height="32" style={{ overflow: 'visible' }}>
                      <div className="pb-suggest-pill is-relation" onMouseDown={(ev) => ev.stopPropagation()}>
                        <span>{s.relationType || '发现关联'}</span>
                        <button onClick={() => void acceptSuggestion(s)} disabled={discoverBusyId !== null} data-testid="canvas-discover-accept">采纳</button>
                        <button onClick={() => dismissSuggestion(s.id)} disabled={discoverBusyId === s.id} data-testid="canvas-discover-dismiss">忽略</button>
                      </div>
                    </foreignObject>
                  </g>
                );
              }
              const cx = Math.round(srcs.reduce((sum, x) => sum + x.x + x.w / 2, 0) / srcs.length);
              const cy = Math.round(srcs.reduce((sum, x) => sum + x.y + x.h / 2, 0) / srcs.length);
              return (
                <g key={s.id} className="pb-edge-suggested is-synthesis" data-testid="suggested-edge" data-discover-kind="synthesis">
                  {srcs.map((src) => {
                    const p1 = edgePoint(src, { x: cx, y: cy });
                    return <path key={src.id} d={synthPath(p1, { x: cx, y: cy })} className="pb-edge-line suggested" />;
                  })}
                  <foreignObject x={cx - 130} y={cy - 18} width="260" height="36" style={{ overflow: 'visible' }}>
                    <div className="pb-suggest-pill is-synthesis" onMouseDown={(ev) => ev.stopPropagation()}>
                      <span>{s.title}</span>
                      <button onClick={() => void acceptSuggestion(s)} disabled={discoverBusyId !== null} data-testid="canvas-discover-accept">采纳</button>
                      <button onClick={() => dismissSuggestion(s.id)} disabled={discoverBusyId === s.id} data-testid="canvas-discover-dismiss">忽略</button>
                    </div>
                  </foreignObject>
                </g>
              );
            })}
            {linkDraft && byId.get(linkDraft.from) && (() => {
              const a = byId.get(linkDraft.from)!;
              const p = edgePoint(a, linkDraft);
              const mk = edgeMode === 'relation' ? 'url(#pb-arrow-relation)' : edgeMode === 'synthesis' ? 'url(#pb-arrow-synthesis)' : 'url(#pb-arrow-sel)';
              return <line x1={p.x} y1={p.y} x2={linkDraft.x} y2={linkDraft.y} className={`pb-edge-line draft mode-${edgeMode}`} markerEnd={mk} />;
            })()}
          </svg>
          {ordered.map((it) => (
            <BoardItemView
              key={it.id}
              it={it}
              file={it.fileId !== null ? files.get(it.fileId) : undefined}
              fstate={it.fileId !== null ? fileState[it.fileId] : undefined}
              kbCard={linked(it)}
              selected={sel.has(it.id)}
              single={single?.id === it.id}
              editing={editing === it.id}
              dimmed={isItemDimmed(it)}
              stale={staleById.get(it.id) ?? false}
              pendingResynth={pendingResynthId === it.id}
              canPromote={!!kb}
              onDown={(e) => onItemDown(e, it)}
              onResize={(e) => onResizeDown(e, it)}
              onLink={(e) => onLinkHandleDown(e, it)}
              onEdit={() => (it.type === 'knowledge' ? undefined : it.type === 'file' ? it.fileId && fileState[it.fileId] === 'ok' && attempt(() => api.openFile(it.fileId!)) : setEditing(it.id))}
              onText={(t) => { setText(it.id, t); setEditing(null); }}
              onToggleCollapse={() => void toggleDerivedMeta(it, { collapsed: !it.meta?.collapsed })}
              onToggleLock={() => void toggleDerivedMeta(it, { locked: !it.meta?.locked })}
              onRecompute={() => recomputeDerivedCard(it)}
              onPromoteKb={() => void promoteDerivedCard(it)}
              onOpenKb={(id) => kb?.open(id)}
              onMenu={(e) => (it.type === 'file' ? fileMenu(e, it) : it.type === 'knowledge'
                ? openContextMenu(e, [...(linked(it) ? [{ label: '打开这条知识', testid: 'card-open-kb', onClick: () => kb?.open(it.kbId!) }] : []), { label: '从画布移除（知识库里的条目不动）', onClick: () => { setSel(new Set([it.id])); setTimeout(() => deleteSel(), 0); } }])
                : openContextMenu(e, [
                  { label: '编辑文字', onClick: () => setEditing(it.id) },
                  ...(it.meta?.derivedKind ? [{ label: '升格进知识库', testid: 'card-promote-kb-menu', onClick: () => void promoteDerivedCard(it) }] : it.type === 'frame' ? [] : kbMenu(sel.has(it.id) && sel.size > 1 ? [...sel] : [it.id])),
                  { label: '从画布移除', onClick: () => { setSel(new Set([it.id])); setTimeout(() => deleteSel(), 0); } },
                ]))}
            />
          ))}
        </div>
        {box && (
          <div className="pb-box" style={{
            left: Math.min(box.x1, box.x2) * vp.zoom + vp.x, top: Math.min(box.y1, box.y2) * vp.zoom + vp.y,
            width: Math.abs(box.x2 - box.x1) * vp.zoom, height: Math.abs(box.y2 - box.y1) * vp.zoom,
          }} />
        )}
        {loaded && !items.length && (
          <div className="pb-empty">
            <div className="empty-logo"><Icon name="board" size={30} /></div>
            <h3>把这个项目的材料放到画布上</h3>
            <p>点上面的「添加文件」，或从素材库把文件拖到这里；也可以从文件详情、右键菜单「加到项目」。<br />卡片只是引用原文件，不会复制或移动文件。按 N 加便签，F 加框，L 连线。</p>
          </div>
        )}
        {drawer && <LibraryDrawer state={state} onClose={() => setDrawer(false)} onAdd={(ids) => addFiles(ids, viewCenter())} onSelect={onSelect} />}
        {kbDrawer && kb && <KnowledgeDrawer onBoard={new Set(items.filter((i) => i.type === 'knowledge' && i.kbId !== null).map((i) => i.kbId!))} dataVersion={dataVersion} onClose={() => setKbDrawer(false)} onAdd={(ids) => addKnowledge(ids)} onOpen={kb.open} />}
        {discoverOpen && (
          <BoardDiscoverPanel
            suggestions={discoverList}
            busy={discoverBusy}
            busyId={discoverBusyId}
            onRefresh={() => void runDiscover()}
            onAccept={(s) => void acceptSuggestion(s)}
            onDismiss={dismissSuggestion}
            onFocus={focusSuggestion}
            onClose={() => setDiscoverOpen(false)}
          />
        )}
      </div>

      {harvestModal && (
        <BoardHarvestModal
          projectId={projectId}
          state={state}
          items={items}
          selectedIds={[...sel]}
          initialScopeKind={harvestModal.scopeKind}
          onClose={() => setHarvestModal(null)}
          onApplied={async () => {
            await reload(true);
            onChanged();
          }}
        />
      )}

      {perspModal && (
        <BoardPerspectiveDialog
          title={perspModal.title}
          subtitle={perspModal.subtitle}
          kind={perspModal.kind}
          defaultPerspective={perspModal.defaultPerspective}
          busy={perspBusy}
          onClose={() => setPerspModal(null)}
          onSubmit={submitPerspective}
        />
      )}
    </div>
  );
}

function BoardItemView({
  it, file, fstate, kbCard, selected, single, editing, dimmed, stale, pendingResynth, canPromote,
  onDown, onResize, onLink, onEdit, onText, onToggleCollapse, onToggleLock, onRecompute, onPromoteKb, onOpenKb, onMenu,
}: {
  it: BoardItem; file?: FileRow; fstate?: string; kbCard?: KbCard; selected: boolean; single: boolean; editing: boolean;
  dimmed: boolean; stale: boolean; pendingResynth: boolean; canPromote: boolean;
  onDown: (e: React.MouseEvent) => void; onResize: (e: React.MouseEvent) => void; onLink: (e: React.MouseEvent) => void;
  onEdit: () => void; onText: (t: string) => void;
  onToggleCollapse: () => void; onToggleLock: () => void; onRecompute: () => void; onPromoteKb: () => void; onOpenKb?: (id: number) => void;
  onMenu: (e: React.MouseEvent) => void;
}) {
  const [draft, setDraft] = useState(it.text);
  useEffect(() => setDraft(it.text), [it.text, editing]);
  // Editing can also end by clicking elsewhere on the canvas, which unmounts the editor without a blur event:
  // keep what was typed.
  const live = useRef({ draft, text: it.text, onText });
  live.current = { draft, text: it.text, onText };
  useEffect(() => {
    if (!editing) return undefined;
    return () => {
      if (live.current.draft !== live.current.text) live.current.onText(live.current.draft);
    };
  }, [editing]);

  const derivedKind = it.meta?.derivedKind;
  const collapsed = !!it.meta?.collapsed;
  const locked = !!it.meta?.locked;
  const style: React.CSSProperties = { left: it.x, top: it.y, width: it.w };
  if (derivedKind) {
    if (!collapsed) style.minHeight = it.h;
  } else {
    style.height = it.h;
    if (it.type === 'note') style.background = NOTE_COLORS[it.color] ?? NOTE_COLORS.yellow;
    if (it.type === 'frame') style.background = FRAME_COLORS[it.color] ?? FRAME_COLORS.gray;
  }

  const stop = (e: React.MouseEvent) => e.stopPropagation();

  const editor = (
    <textarea
      className="pb-edit"
      autoFocus
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => onText(draft)}
      onKeyDown={(e) => {
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || it.type !== 'note'))) {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        }
      }}
      onMouseDown={stop}
    />
  );

  let body: React.ReactNode;
  if (derivedKind) {
    const m = it.meta!;
    body = (
      <div className={`pb-derived-inner is-${derivedKind} ${collapsed ? 'is-collapsed' : ''}`}>
        <div className={`pb-derived-head is-${derivedKind}`}>
          <span className="pb-derived-kind">{derivedKind === 'relation' ? '关联分析卡' : '综合洞察卡'}</span>
          <span className="pb-derived-badge" data-testid="derived-type-badge">
            {derivedKind === 'relation' ? (m.relationType || '关联') : `综合 ${m.sourceItemIds?.length ?? 0} 张卡`}
          </span>
          {m.perspective && m.perspective !== '通用洞察' && (
            <span className="pb-derived-persp" title={`视角：${m.perspective}`}>{m.perspective}</span>
          )}
          <span className="spacer" />
          <button
            className="pb-derived-toggle"
            onMouseDown={stop}
            onDoubleClick={stop}
            onClick={(e) => { e.stopPropagation(); onToggleCollapse(); }}
            data-testid="card-toggle-collapse"
          >
            {collapsed ? '展开' : '收起'}
          </button>
        </div>

        {(pendingResynth || stale) && (
          <div className="pb-derived-alert-row" onMouseDown={stop} onDoubleClick={stop}>
            {pendingResynth && derivedKind === 'synthesis' ? (
              <button className="pb-derived-stale" onClick={onRecompute} data-testid="card-resynthesize">
                <Icon name="refresh" size={11} /> 已接入新卡片 · 重新综合
              </button>
            ) : (
              <button className="pb-derived-stale" onClick={onRecompute} data-testid="card-recompute-stale">
                <Icon name="refresh" size={11} /> {locked ? '源资料已变（已锁定）' : '源资料已变 · 重算'}
              </button>
            )}
          </div>
        )}

        <div className="pb-derived-body">
          {editing ? editor : (
            <div className={`pb-derived-conclusion ${collapsed ? 'clamp' : ''}`} data-testid="derived-conclusion">
              {it.text || '（暂无结论）'}
            </div>
          )}

          {!collapsed && !editing && (
            <div className="pb-derived-details" data-testid="derived-details">
              {m.points && m.points.length > 0 && (
                <ul className="pb-derived-points">
                  {m.points.map((pt, idx) => <li key={idx}>{pt}</li>)}
                </ul>
              )}
              {m.blindspot && (
                <div className="pb-derived-block is-blindspot">
                  <b>盲区风险：</b>{m.blindspot}
                </div>
              )}
              {m.actionHint && (
                <div className="pb-derived-block is-hint">
                  <b>{derivedKind === 'synthesis' ? '延伸建议：' : '建议动作：'}</b>{m.actionHint}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="pb-derived-foot" onMouseDown={stop} onDoubleClick={stop}>
          <button
            className={`pb-derived-pill ${locked ? 'is-locked' : ''}`}
            onClick={(e) => { e.stopPropagation(); onToggleLock(); }}
            data-testid="card-toggle-lock"
            title={locked ? '已锁定：重算或自动刷新不会覆盖；点击解锁' : '可重算：允许AI更新结论；点击锁定'}
          >
            <Icon name="lock" size={11} /> {locked ? '已锁定' : '可重算'}
          </button>
          <button
            className="pb-derived-pill"
            onClick={(e) => { e.stopPropagation(); onRecompute(); }}
            disabled={locked}
            data-testid="card-reanalyze"
          >
            重算
          </button>
          <span className="spacer" />
          {kbCard ? (
            <button
              className="pb-derived-pill is-kb"
              onClick={(e) => { e.stopPropagation(); onOpenKb?.(kbCard.id); }}
              data-testid="card-open-promoted-kb"
            >
              <Icon name="book" size={11} /> 已入知识库
            </button>
          ) : canPromote ? (
            <button
              className="pb-derived-pill is-promote"
              onClick={(e) => { e.stopPropagation(); onPromoteKb(); }}
              data-testid="card-promote-kb"
            >
              <Icon name="book" size={11} /> 升格进知识库
            </button>
          ) : null}
        </div>
      </div>
    );
  } else if (it.type === 'file') {
    const dangling = !file;
    body = (
      <div className={`pb-file ${dangling ? 'dangling' : ''}`} title={file?.path ?? it.filePath}>
        <div className="pb-thumb">
          {file ? <Thumb f={file} hover={false} /> : <div className="ph"><Icon name="file" size={28} /><div className="ph-note">文件已不在素库里</div></div>}
          {fstate === 'offline' && <span className="badge-off">离线</span>}
          {fstate === 'missing' && <span className="badge-off">找不到原文件</span>}
        </div>
        <div className="pb-fname">{file?.name ?? it.fileName}</div>
        <div className="pb-fsub">
          {dangling ? <span className="warn-text">已移出素库 · 原位置 {it.filePath}</span> : (
            <>
              <span className="cat-dot" style={{ background: catColor(file!.category) }} />
              {file!.category ?? '未分类'}<span className="muted"> · {fmtSize(file!.size)}</span>
            </>
          )}
        </div>
      </div>
    );
  } else if (it.type === 'knowledge') {
    body = kbCard ? (
      <div className="pb-kb" title="点一下打开这条知识">
        <div className="pb-kb-head">
          <Icon name="book" size={13} /><span className="pb-kb-tag">知识</span>
          {kbCard.type && <span className="kb-pill type">{kbCard.type}</span>}
          <span className={`kb-pill owner-${kbCard.owner}`} data-testid="kbcard-owner">{OWNER_LABEL[kbCard.owner]}</span>
          {kbCard.stale && <span className="kb-pill warn" data-testid="kbcard-stale">可能过期</span>}
          {kbCard.missing && <span className="kb-pill danger">出处缺失</span>}
        </div>
        <div className="pb-kb-q" data-testid="kbcard-question">{kbCard.question}</div>
        <div className="pb-kb-a">{kbCard.excerpt || <span className="muted">（还没有写回答）</span>}</div>
      </div>
    ) : (
      <div className="pb-kb dead" title="这条知识已经从知识库删除，卡片留作记号" data-testid="kbcard-dead">
        <div className="pb-kb-head"><Icon name="book" size={13} /><span className="kb-pill danger">这条知识已删除</span></div>
        <div className="pb-kb-q">{it.text || '（没有留下问题）'}</div>
        <div className="pb-kb-a muted">知识库里已经没有这一条了。画布上的连线还在；不需要的话可以把这张卡片移除。</div>
      </div>
    );
  } else if (it.type === 'frame') {
    body = <div className="pb-frame-title" onDoubleClick={(e) => { e.stopPropagation(); onEdit(); }}>{editing ? <input className="input input-xs" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => onText(draft)} onKeyDown={(e) => (e.key === 'Enter' || e.key === 'Escape') && (e.target as HTMLInputElement).blur()} onMouseDown={stop} /> : it.text || '分组'}</div>;
  } else {
    body = editing ? editor : <div className={`pb-text-body ${it.type === 'text' ? 'label' : ''}`}>{it.text || <span className="muted">{it.type === 'note' ? '双击写点什么' : '双击编辑'}</span>}</div>;
  }

  return (
    <div
      className={`pb-item pb-${it.type} ${derivedKind ? `pb-derived is-${derivedKind}` : ''} ${selected ? 'sel' : ''} ${dimmed ? 'dimmed' : ''} ${stale ? 'is-stale' : ''} ${collapsed ? 'is-collapsed' : ''} ${it.color === 'ai' && !derivedKind ? 'ai' : ''}`}
      style={style}
      data-item={it.id}
      data-testid={`board-item-${it.type}`}
      data-derived-kind={derivedKind ?? undefined}
      onMouseDown={onDown}
      onDoubleClick={(e) => { e.stopPropagation(); onEdit(); }}
      onContextMenu={(e) => { e.stopPropagation(); onMenu(e); }}
    >
      {body}
      {kbCard && it.type !== 'knowledge' && !derivedKind && <span className="pb-kbmark" title={`已在知识库：${kbCard.question}`} data-testid="card-kb-mark"><Icon name="book" size={11} /> 知识</span>}
      {single && !editing && (
        <>
          <div className="pb-resize" onMouseDown={onResize} title="拖动改变大小" />
          <div className="pb-linkh" onMouseDown={onLink} title="拖到另一张卡片：连线" data-testid="link-handle"><Icon name="link" size={11} /></div>
        </>
      )}
    </div>
  );
}

function LibraryDrawer({ state, onClose, onAdd, onSelect }: { state: AppState; onClose: () => void; onAdd: (ids: number[]) => void; onSelect: (id: number) => void }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<FileRow[]>([]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  useEffect(() => {
    const t = setTimeout(() => void api.query({ q, sort: 'mtime_desc', limit: 80 }).then(setRows), q ? 180 : 0);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="pb-drawer" onMouseDown={(e) => e.stopPropagation()} data-testid="board-drawer">
      <div className="row center gap" style={{ marginBottom: 6 }}>
        <b>素材库</b>
        <span className="muted small">拖到画布上，或选中后点「加到画布」</span>
        <span className="spacer" />
        <button className="icon-btn" onClick={onClose}><Icon name="x" size={14} /></button>
      </div>
      <input className="input input-sm" placeholder="搜索文件…" value={q} onChange={(e) => setQ(e.target.value)} data-testid="drawer-search" style={{ width: '100%' }} />
      <div className="pb-drawer-list">
        {rows.map((f) => (
          <div
            key={f.id}
            className={`pb-drawer-row ${picked.has(f.id) ? 'on' : ''}`}
            draggable
            onDragStart={(e) => setDragIds(e, picked.has(f.id) ? [...picked] : [f.id])}
            onClick={(e) => {
              const n = new Set(e.ctrlKey || e.shiftKey ? picked : []);
              if (n.has(f.id)) n.delete(f.id);
              else n.add(f.id);
              setPicked(n);
            }}
            onDoubleClick={() => onSelect(f.id)}
            title={f.path}
            data-testid="drawer-row"
          >
            <div className="pb-drawer-thumb"><Thumb f={f} hover={false} /></div>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="pb-fname">{f.name}</div>
              <div className="muted small">{f.category ?? '未分类'} · {fmtDate(f.mtime)}</div>
            </div>
          </div>
        ))}
        {!rows.length && <div className="muted small pad-s">没有找到文件。</div>}
      </div>
      <button className="btn btn-sm btn-primary" disabled={!picked.size} onClick={() => { onAdd([...picked]); setPicked(new Set()); }} data-testid="drawer-add">加到画布{picked.size ? `（${picked.size}）` : ''}</button>
      <div className="muted small" style={{ marginTop: 4 }}>{state.counts.all} 个文件可选 · 按住 Ctrl 多选</div>
    </div>
  );
}

/** 「添加知识」: knowledge entries to drag onto the canvas (or pick and add). */
function KnowledgeDrawer({ onBoard, dataVersion, onClose, onAdd, onOpen }: { onBoard: Set<number>; dataVersion: number; onClose: () => void; onAdd: (ids: number[]) => void; onOpen: (id: number) => void }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<KbEntry[]>([]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  useEffect(() => {
    const t = setTimeout(() => void api.kbList({ q, sort: 'updated_desc' }).then((r) => setRows(r.entries.slice(0, 80))), q ? 180 : 0);
    return () => clearTimeout(t);
  }, [q, dataVersion]);
  return (
    <div className="pb-drawer" onMouseDown={(e) => e.stopPropagation()} data-testid="board-kb-drawer">
      <div className="row center gap" style={{ marginBottom: 6 }}>
        <b style={{ whiteSpace: 'nowrap' }}>知识库</b>
        <span className="muted small">拖到画布，或选中后点下方按钮</span>
        <span className="spacer" />
        <button className="icon-btn" onClick={onClose}><Icon name="x" size={14} /></button>
      </div>
      <input className="input input-sm" placeholder="搜索知识…" value={q} onChange={(e) => setQ(e.target.value)} data-testid="kb-drawer-search" style={{ width: '100%' }} />
      <div className="pb-drawer-list">
        {rows.map((e) => (
          <div
            key={e.id}
            className={`pb-drawer-row pb-kb-row ${picked.has(e.id) ? 'on' : ''}`}
            draggable
            onDragStart={(ev) => setDragKb(ev, picked.has(e.id) ? [...picked] : [e.id])}
            onClick={(ev) => {
              const n = new Set(ev.ctrlKey || ev.shiftKey ? picked : []);
              if (n.has(e.id)) n.delete(e.id);
              else n.add(e.id);
              setPicked(n);
            }}
            onDoubleClick={() => onOpen(e.id)}
            title={e.question}
            data-testid="kb-drawer-row"
          >
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="pb-fname">{e.question}</div>
              <div className="muted small">{e.type || '未分类型'} · {OWNER_LABEL[e.owner]}{e.stale ? ' · 可能过期' : ''}{onBoard.has(e.id) ? ' · 已在画布上' : ''}</div>
            </div>
          </div>
        ))}
        {!rows.length && <div className="muted small pad-s">{q ? '没有找到知识。' : '知识库里还没有条目。'}</div>}
      </div>
      <button className="btn btn-sm btn-primary" disabled={!picked.size} onClick={() => { onAdd([...picked]); setPicked(new Set()); }} data-testid="kb-drawer-add">放到画布{picked.size ? `（${picked.size}）` : ''}</button>
      <div className="muted small" style={{ marginTop: 4 }}>卡片只是指向知识库里的条目，不会复制内容 · 按住 Ctrl 多选</div>
    </div>
  );
}

// ================================================================================================ file list

function ProjectFiles({ projectId, state, onSelect }: { projectId: number; state: AppState; onSelect: (id: number) => void }) {
  const [b, setB] = useState<BoardData | null>(null);
  const [noteFiles, setNoteFiles] = useState<FileRow[]>([]);
  useEffect(() => {
    void api.getBoard(projectId).then(setB);
    void api.noteFiles(projectId).then(setNoteFiles);
  }, [projectId]);
  if (!b) return <div className="page muted">加载中…</div>;
  const files = new Map(b.files.map((f) => [f.id, f]));
  const frames = b.items.filter((i) => i.type === 'frame');
  const cards = b.items.filter((i) => i.type === 'file');
  const groups = new Map<string, BoardItem[]>();
  for (const c of cards) {
    const fr = frameOf(c, frames);
    const f = c.fileId !== null ? files.get(c.fileId) : undefined;
    const key = fr ? `分组「${fr.text || '未命名'}」` : `${f?.category ?? (f ? '未分类' : '已不在素库')}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(c);
  }
  const extra = noteFiles.filter((f) => !cards.some((c) => c.fileId === f.id));
  return (
    <div className="page" data-testid="project-files">
      {!cards.length && !extra.length && <div className="empty-state"><p>画布上还没有文件。</p></div>}
      {[...groups.entries()].map(([g, list]) => (
        <div key={g} className="rem-group">
          <h3>{g}（{list.length}）</h3>
          <table className="plan-table">
            <thead><tr><th style={{ width: '28%' }}>文件</th><th>位置</th><th>类别</th><th>字段</th><th>标签</th></tr></thead>
            <tbody>
              {list.map((c) => {
                const f = c.fileId !== null ? files.get(c.fileId) : undefined;
                return (
                  <tr key={c.id} onClick={() => f && onSelect(f.id)} style={{ cursor: f ? 'pointer' : 'default' }}>
                    <td>{f?.name ?? c.fileName}{!f && <span className="mini-badge off">已不在素库</span>}{f && b.fileState[f.id] === 'offline' && <span className="mini-badge off">离线</span>}</td>
                    <td className="muted small path">{f?.path ?? c.filePath}</td>
                    <td>{f?.category ?? ''}</td>
                    <td className="small">{f ? state.fields.filter((fd) => f.fields[String(fd.id)]).map((fd) => `${fd.name}：${fieldText(f.fields[String(fd.id)])}`).join('；') : ''}</td>
                    <td className="small">{f?.tags.join('、')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      {extra.length > 0 && (
        <div className="rem-group">
          <h3>只在笔记里提到（{extra.length}）</h3>
          {extra.map((f) => <div key={f.id} className="dupe-link" onClick={() => onSelect(f.id)}>{f.name} <span className="muted small">{f.path}</span></div>)}
        </div>
      )}
    </div>
  );
}

function fieldText(v: string) {
  if (v.startsWith('[')) {
    try {
      return (JSON.parse(v) as string[]).join('、');
    } catch {
      return v;
    }
  }
  return v;
}

// ================================================================================================ export + snapshot

function ExportModal({ project, onClose, snapshot }: { project: ProjectRec; onClose: () => void; snapshot: () => Promise<string | null> }) {
  const [thumbs, setThumbs] = useState(true);
  const [snap, setSnap] = useState(true);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    const s = snap ? await snapshot().catch(() => null) : null;
    const file = await attempt(() => api.exportProject(project.id, { thumbnails: thumbs, snapshot: s }));
    setBusy(false);
    if (file) {
      toast(`已导出：${file}`, 'ok');
      onClose();
    }
  };
  return (
    <Modal title={<><Icon name="word" /> 导出项目为 Word</>} onClose={onClose} width={480} footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" disabled={busy} onClick={go} data-testid="export-go">{busy ? '正在生成…' : '导出 .docx'}</button></>}>
      <p style={{ marginTop: 0 }}>文档里会有：项目名称和说明、笔记（标题、列表、待办、引用的文件）、画布上的文件清单（按分组和类别排列，带路径、字段和标签）。</p>
      <label className="form-row checkbox"><input type="checkbox" checked={thumbs} onChange={(e) => setThumbs(e.target.checked)} data-testid="export-thumbs" /> 文件清单带缩略图</label>
      <label className="form-row checkbox"><input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} data-testid="export-snapshot" /> 附上画布截图</label>
      <div className="notice">文档只包含文件的名称、位置和资料，不会把原文件打包进去。</div>
    </Modal>
  );
}

async function renderSnapshotFor(projectId: number) {
  const b = await api.getBoard(projectId);
  return renderSnapshot(b, new Map(b.files.map((f) => [f.id, f])));
}

/** PNG of the whole canvas (drawn with a 2D canvas: frames, lines, notes, labels and file cards with thumbnails). */
export async function renderSnapshot(board: Snap, files: Map<number, FileRow>): Promise<string | null> {
  if (!board.items.length) return null;
  const pad = 30;
  const bb = bbox(board.items);
  const scale = Math.min(2, 1800 / (bb.w + pad * 2), 1800 / (bb.h + pad * 2));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round((bb.w + pad * 2) * scale));
  c.height = Math.max(1, Math.round((bb.h + pad * 2) * scale));
  const g = c.getContext('2d')!;
  g.fillStyle = PAPER.page;
  g.fillRect(0, 0, c.width, c.height);
  g.scale(scale, scale);
  g.translate(pad - bb.x, pad - bb.y);
  const font = '"Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
  const wrapText = (text: string, x: number, y: number, w: number, maxY: number, lh: number) => {
    for (const para of text.split('\n')) {
      let line = '';
      for (const ch of para) {
        if (g.measureText(line + ch).width > w && line) {
          if (y > maxY) return;
          g.fillText(line, x, y);
          y += lh;
          line = ch;
        } else line += ch;
      }
      if (y > maxY) return;
      g.fillText(line, x, y);
      y += lh;
    }
  };
  const rr = (x: number, y: number, w: number, h: number, r: number) => {
    g.beginPath();
    g.roundRect(x, y, w, h, r);
  };
  const imgs = new Map<number, HTMLImageElement>();
  await Promise.all(board.items.filter((i) => i.type === 'file' && i.fileId !== null && files.get(i.fileId!)?.thumb === 'ok').map((i) => new Promise<void>((res) => {
    const im = new Image();
    const t = setTimeout(res, 3000);
    im.onload = () => { imgs.set(i.fileId!, im); clearTimeout(t); res(); };
    im.onerror = () => { clearTimeout(t); res(); };
    im.src = thumbUrl(i.fileId!, files.get(i.fileId!)!.mtime);
  })));
  const ordered = [...board.items].sort((a, b) => (a.type === 'frame' ? 0 : 1) - (b.type === 'frame' ? 0 : 1) || a.z - b.z);
  for (const it of ordered.filter((i) => i.type === 'frame')) {
    g.fillStyle = PAPER.frame[it.color] ?? PAPER.frame.gray;
    g.strokeStyle = PAPER.frameLine;
    g.setLineDash([6, 4]);
    rr(it.x, it.y, it.w, it.h, 10);
    g.fill();
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = PAPER.label;
    g.font = `600 14px ${font}`;
    g.fillText(it.text || '分组', it.x + 12, it.y + 22);
  }
  const byId = new Map(board.items.map((i) => [i.id, i]));
  g.strokeStyle = PAPER.line;
  g.fillStyle = PAPER.line;
  g.lineWidth = 1.5;
  for (const e of board.edges) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) continue;
    const edgeColor = e.kind === 'relation' ? PAPER.category['原始视频'] : e.kind === 'synthesis' ? PAPER.category['品牌素材'] : PAPER.line;
    g.strokeStyle = edgeColor;
    g.fillStyle = edgeColor;
    g.lineWidth = e.kind === 'normal' || !e.kind ? 1.5 : 2.2;
    const p1 = edgePoint(a, center(b));
    const p2 = edgePoint(b, center(a));
    g.beginPath();
    g.moveTo(p1.x, p1.y);
    if (e.kind === 'synthesis') {
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      if (Math.abs(dy) > Math.abs(dx) * 1.35) {
        const cy = p1.y + dy * 0.55;
        g.bezierCurveTo(p1.x, cy, p2.x, cy, p2.x, p2.y);
      } else {
        const cx = p1.x + dx * 0.55;
        g.bezierCurveTo(cx, p1.y, cx, p2.y, p2.x, p2.y);
      }
    } else {
      g.lineTo(p2.x, p2.y);
    }
    g.stroke();
    const head = (from: { x: number; y: number }, to: { x: number; y: number }) => {
      const ang = Math.atan2(to.y - from.y, to.x - from.x);
      g.beginPath();
      g.moveTo(to.x, to.y);
      g.lineTo(to.x - 10 * Math.cos(ang - 0.4), to.y - 10 * Math.sin(ang - 0.4));
      g.lineTo(to.x - 10 * Math.cos(ang + 0.4), to.y - 10 * Math.sin(ang + 0.4));
      g.closePath();
      g.fill();
    };
    if (e.arrow !== 'none') head(p1, p2);
    if (e.arrow === 'both') head(p2, p1);
    if (e.label) {
      g.font = `12px ${font}`;
      const w = g.measureText(e.label).width + 10;
      const mx = (p1.x + p2.x) / 2;
      const my = (p1.y + p2.y) / 2;
      g.fillStyle = PAPER.page;
      g.fillRect(mx - w / 2, my - 10, w, 20);
      g.fillStyle = PAPER.label;
      g.fillText(e.label, mx - w / 2 + 5, my + 4);
      g.fillStyle = PAPER.line;
    }
  }
  for (const it of ordered.filter((i) => i.type !== 'frame')) {
    if (it.type === 'note') {
      g.fillStyle = PAPER.note[it.color] ?? PAPER.note.yellow;
      rr(it.x, it.y, it.w, it.h, 6);
      g.fill();
      g.fillStyle = PAPER.ink;
      g.font = `13px ${font}`;
      wrapText(it.text, it.x + 10, it.y + 22, it.w - 20, it.y + it.h - 8, 18);
    } else if (it.type === 'text') {
      g.fillStyle = PAPER.ink;
      g.font = `600 18px ${font}`;
      wrapText(it.text, it.x + 4, it.y + 24, it.w - 8, it.y + it.h, 24);
    } else {
      // File card; a knowledge card is drawn on the same paper with the same inks: a 「知识」 line, then the question.
      const kn = it.type === 'knowledge';
      const f = it.fileId !== null ? files.get(it.fileId) : undefined;
      g.fillStyle = PAPER.page;
      g.strokeStyle = PAPER.cardLine;
      rr(it.x, it.y, it.w, it.h, 8);
      g.fill();
      g.stroke();
      const th = kn ? 0 : it.h - 56;
      const im = f ? imgs.get(f.id) : undefined;
      g.save();
      rr(it.x + 1, it.y + 1, it.w - 2, th, 7);
      g.clip();
      if (im) {
        const s = Math.max((it.w - 2) / im.width, th / im.height);
        g.drawImage(im, it.x + 1 + (it.w - 2 - im.width * s) / 2, it.y + 1 + (th - im.height * s) / 2, im.width * s, im.height * s);
      } else {
        g.fillStyle = PAPER.placeholder;
        g.fillRect(it.x, it.y, it.w, th);
        g.fillStyle = PAPER.placeholderInk;
        g.font = `700 16px ${font}`;
        const ext = kn ? '' : (f?.ext ?? it.fileName.split('.').pop() ?? '').toUpperCase();
        g.fillText(ext, it.x + it.w / 2 - g.measureText(ext).width / 2, it.y + th / 2 + 6);
      }
      g.restore();
      g.fillStyle = PAPER.ink;
      g.font = `500 13px ${font}`;
      if (kn) wrapText(it.text, it.x + 10, it.y + 42, it.w - 20, it.y + it.h - 8, 19);
      else wrapText(f?.name ?? it.fileName, it.x + 10, it.y + th + 20, it.w - 20, it.y + th + 22, 16);
      g.fillStyle = f || kn ? (f?.category && PAPER.category[f.category]) || PAPER.categoryOther : PAPER.missing;
      g.font = `12px ${font}`;
      g.fillText(kn ? (it.kbId === null ? '知识（已删除）' : '知识') : f ? f.category ?? '未分类' : '已不在素库', it.x + 10, it.y + (kn ? 20 : th + 42));
    }
  }
  return c.toDataURL('image/png');
}

// ================================================================================================ "加到项目" picker

/** Menu entries for "加到项目" (existing projects + 新建项目…). */
export function addToProjectItems(state: AppState, ids: number[], onDone: () => void, go?: (projectId: number) => void) {
  const add = async (pid: number, name: string) => {
    const r = await attempt(() => api.addToProject(pid, ids));
    if (r) {
      toast(r.added ? `已加到项目「${name}」：${r.added} 个文件${r.skipped ? `（${r.skipped} 个原来就在）` : ''}` : `这些文件已经在「${name}」里了`, r.added ? 'ok' : 'info');
      onDone();
    }
  };
  return [
    ...state.projects.slice(0, 10).map((p) => ({ label: `加到项目：${p.name}`, onClick: () => void add(p.id, p.name), testid: 'add-to-project-item' })),
    {
      label: '加到新项目…', testid: 'add-to-new-project', onClick: async () => {
        const name = await promptDialog(`新建项目，放入 ${ids.length} 个文件`, '项目名称（例如：RY26-0835 沙特订单、2027 迪拜展）');
        if (!name) return;
        const p = await attempt(() => api.createProject(name, '', ids), `已新建项目「${name}」`);
        if (p) {
          onDone();
          go?.(p.id);
        }
      },
    },
  ];
}
