import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type AppState, type ContentStatus, type FileRow, type KbEntry, type ProjectHit, type ProjectRec, type QueryFilter, type FieldDef, type UnfinishedKind } from './api';
import { Detail } from './Detail';
import { HomeView, UNFINISHED_LABEL, type HomeGo } from './Home';
import { AiDraftModal, EntryView, KbEditor, KnowledgeView, type KbDraftInit, type KbEditInit, type KbFocus } from './Knowledge';
import { QuickLook } from './QuickLook';
import { RemindersView } from './Reminders';
import { RulesView } from './Rules';
import { SocialView } from './Social';
import { AdminView } from './Admin';
import { SealStudioModal } from './SealStudioModal';
import { TriageOverlay } from './Triage';
import { VaultView } from './Vault';
import { Grid, ListView } from './Grid';
import { BatchesView, OrganizeModal } from './Organize';
import { SettingsModal } from './Settings';
import { applyTheme } from './theme';
import { runThumbWorker } from './thumbs';
import { AddFolderModal, BatchFieldModal, DupesView, VersionsView } from './Views';
import { FileAiModal } from './FileAiModal';
import { WorkLogView } from './WorkLog';
import { OnboardingModal } from './Onboarding';
import { addToProjectItems, ProjectView } from './Projects';
import { canDrop, idsFromDrop, kbIdsFromDrop } from './dnd';
import { attempt, catColor, ConfirmHost, ContextMenuHost, Icon, Modal, openContextMenu, promptDialog, PromptHost, toast, Toasts, type KbFromAi, type MenuItem } from './ui';

type Nav =
  | { kind: 'all' } | { kind: 'inbox' } | { kind: 'category'; value: string } | { kind: 'uncategorized' } | { kind: 'favorites' } | { kind: 'recent' }
  | { kind: 'smart'; id: number } | { kind: 'root'; id: number } | { kind: 'versions' } | { kind: 'dupes' } | { kind: 'batches' }
  | { kind: 'home' } | { kind: 'unfinished'; value: UnfinishedKind } | { kind: 'reminders' } | { kind: 'rules' } | { kind: 'social' } | { kind: 'admin' } | { kind: 'vault' }
  | { kind: 'projects' } | { kind: 'project'; id: number; item?: string } | { kind: 'knowledge' } | { kind: 'worklog' };

interface Filters {
  q: string;
  kind: string;
  dateFrom: string;
  dateTo: string;
  tags: string[];
  fieldFilters: NonNullable<QueryFilter['fieldFilters']>;
  sort: NonNullable<QueryFilter['sort']>;
  allVersions: boolean;
}
const EMPTY: Filters = { q: '', kind: '', dateFrom: '', dateTo: '', tags: [], fieldFilters: [], sort: 'mtime_desc', allVersions: false };

const OP_LABEL: Record<string, string> = { eq: '等于', contains: '包含', empty: '为空', notempty: '不为空', gte: '≥', lte: '≤' };

function navTitle(nav: Nav, state: AppState | null): string {
  switch (nav.kind) {
    case 'all': return '全部文件';
    case 'inbox': return '收件箱';
    case 'category': return nav.value;
    case 'uncategorized': return '未分类';
    case 'favorites': return '收藏';
    case 'recent': return '最近使用';
    case 'smart': return state?.smartFolders.find((s) => s.id === nav.id)?.name ?? '智能文件夹';
    case 'root': return state?.roots.find((r) => r.id === nav.id)?.label ?? '文件夹';
    case 'versions': return '版本建议';
    case 'dupes': return '查重';
    case 'batches': return '整理记录';
    case 'home': return '首页';
    case 'unfinished': return `未整理完 · ${UNFINISHED_LABEL[nav.value]}`;
    case 'reminders': return '到期提醒';
    case 'rules': return '自动规则';
    case 'social': return '社媒素材';
    case 'admin': return '行政台账';
    case 'vault': return '密码保险箱';
    case 'projects': return '看板';
    case 'project': return state?.projects.find((p) => p.id === nav.id)?.name ?? '项目';
    case 'knowledge': return '知识库';
    case 'worklog': return '工作日志';
  }
}

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const stateRef = useRef<AppState | null>(null);
  stateRef.current = state;
  const [nav, setNav] = useState<Nav>({ kind: 'home' });
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [rows, setRows] = useState<FileRow[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [focusId, setFocusId] = useState<number | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [modal, setModal] = useState<null | { type: 'settings'; tab?: any } | { type: 'organize'; rootId?: number; fromQueue?: boolean } | { type: 'add'; path?: string } | { type: 'batchField' } | { type: 'onboarding' } | { type: 'fileai'; ids: number[] } | { type: 'seal'; file?: FileRow | null; sealId?: number | null }>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [archived, setArchived] = useState<ProjectRec[]>([]);
  const [projectHits, setProjectHits] = useState<ProjectHit[]>([]);
  const [dropProject, setDropProject] = useState<number | null>(null);
  const [triage, setTriage] = useState(false);
  const [qlId, setQlId] = useState<number | null>(null);
  const [content, setContent] = useState<ContentStatus | null>(null);
  const [scanning, setScanning] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(false);
  const [fieldDraft, setFieldDraft] = useState<{ fieldId: number; op: string; value: string }>({ fieldId: 0, op: 'eq', value: '' });
  const [kbFocus, setKbFocus] = useState<KbFocus>({ seq: 0 });
  const [kbEdit, setKbEdit] = useState<KbEditInit | null>(null);
  const [kbPeek, setKbPeek] = useState<number | null>(null);
  const [kbDraft, setKbDraft] = useState<KbDraftInit | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const qSeq = useRef(0);

  const loadState = useCallback(async () => setState(await api.getState()), []);

  const query: QueryFilter | null = useMemo(() => {
    if (!state) return null;
    const base: QueryFilter = {
      q: filters.q, kind: filters.kind || undefined, dateFrom: filters.dateFrom || undefined, dateTo: filters.dateTo || undefined,
      tags: filters.tags, fieldFilters: filters.fieldFilters, sort: filters.sort, allVersions: filters.allVersions,
    };
    switch (nav.kind) {
      case 'inbox': return { ...base, view: 'inbox', allVersions: true };
      case 'category': return { ...base, category: nav.value };
      case 'uncategorized': return { ...base, category: null };
      case 'favorites': return { ...base, view: 'favorites' };
      case 'recent': return { ...base, view: 'recent', sort: 'opened_desc' };
      case 'root': return { ...base, rootId: nav.id };
      case 'unfinished': return { ...base, unfinished: nav.value, allVersions: true };
      case 'smart': {
        const sf = state.smartFolders.find((s) => s.id === nav.id);
        return { ...(sf?.filter ?? {}), ...base, category: sf?.filter.category, view: sf?.filter.view, rootId: sf?.filter.rootId };
      }
      case 'versions': case 'dupes': case 'batches': case 'home': case 'reminders': case 'rules': case 'social': case 'admin': case 'vault': case 'projects': case 'project': case 'knowledge': case 'worklog': return null;
      default: return base;
    }
  }, [nav, filters, state?.smartFolders]);

  const refresh = useCallback(async () => {
    if (!query) return;
    const seq = ++qSeq.current;
    setLoading(true);
    const r = await api.query(query);
    if (seq !== qSeq.current) return;
    setRows(r);
    setLoading(false);
  }, [query]);

  const [dataVersion, setDataVersion] = useState(0);
  const refreshAllRef = useRef<() => void>(() => undefined);
  const refreshAll = useCallback(async () => {
    await loadState();
    await refresh();
    setDataVersion((v) => v + 1);
  }, [loadState, refresh]);
  refreshAllRef.current = () => void refreshAll();

  useEffect(() => {
    void loadState();
  }, []);
  // The saved theme is the source of truth (also after restoring a backup).
  useEffect(() => {
    if (state) applyTheme(state.config.theme);
  }, [state?.config.theme]);
  useEffect(() => {
    const t = setTimeout(() => void refresh(), filters.q ? 180 : 0);
    return () => clearTimeout(t);
  }, [refresh]);

  // Background thumbnails.
  const refreshRef = useRef(refreshAll);
  refreshRef.current = refreshAll;
  const navEvtRef = useRef<(e: any) => void>(() => {});
  const kickThumbs = useCallback(() => {
    void runThumbWorker(() => void refreshRef.current());
  }, []);
  useEffect(() => {
    if (state) kickThumbs();
  }, [state?.counts.all]);

  // Events from the main process.
  useEffect(() => {
    let timer: any = null;
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void refreshRef.current();
        kickThumbs();
      }, 400);
    };
    return window.suku.on((e) => {
      if (e.type === 'scan-start') setScanning((s) => ({ ...s, [e.rootId]: '正在扫描…' }));
      if (e.type === 'scan-progress') setScanning((s) => ({ ...s, [e.rootId]: e.phase === 'walk' ? `已发现 ${e.n} 个文件…` : `正在建立索引 ${e.n}…` }));
      if (e.type === 'scan-done') {
        setScanning((s) => {
          const n = { ...s };
          delete n[e.rootId];
          return n;
        });
        if (e.added) toast(`新收录 ${e.added} 个文件，已放进收件箱`, 'ok');
        if (!e.online) toast('有文件夹当前无法访问，已标记为离线（索引保留）', 'info');
        later();
      }
      if (e.type === 'index-changed') {
        if (e.added) toast(`发现 ${e.added} 个新文件，已放进收件箱`, 'info');
        later();
      }
      if (e.type === 'roots-changed') later();
      if (e.type === 'error') toast(e.message, 'error');
      if (e.type === 'rules-ran') {
        toast(`自动规则处理了 ${e.files} 个文件${e.queued ? `，${e.queued} 个等你确认整理` : ''}（可在「自动规则 → 执行记录」撤销）`, 'info');
        later();
      }
      if (e.type === 'reminders' || e.type === 'kb-changed') later();
      if (e.type === 'notified') toast(`到期提醒 · ${String(e.body).replace(/\n/g, ' · ')}`, 'info');
      if (e.type === 'navigate') navEvtRef.current(e);
      if (e.type === 'content-progress') {
        setContent(e as ContentStatus);
        if (e.total && e.done >= e.total) later();
      }
    });
  }, []);

  useEffect(() => {
    void api.contentStatus().then(setContent);
  }, []);
  useEffect(() => {
    if (!filters.q.trim()) return setProjectHits([]);
    const t = setTimeout(() => void api.searchProjects(filters.q).then(setProjectHits), 200);
    return () => clearTimeout(t);
  }, [filters.q, dataVersion]);
  useEffect(() => {
    if (showArchived) void api.listProjects(true).then(setArchived);
  }, [showArchived, dataVersion, state?.archivedProjects]);

  // Keep focus valid.
  useEffect(() => {
    if (focusId !== null && !rows.some((r) => r.id === focusId)) {
      // keep detail open if it still exists elsewhere
    }
  }, [rows]);

  const select = (id: number, e: React.MouseEvent) => {
    if (e.shiftKey && anchor !== null) {
      const a = rows.findIndex((r) => r.id === anchor);
      const b = rows.findIndex((r) => r.id === id);
      const [s, t] = a < b ? [a, b] : [b, a];
      setSelected(new Set(rows.slice(s, t + 1).map((r) => r.id)));
    } else if (e.ctrlKey || e.metaKey) {
      const n = new Set(selected);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      setSelected(n);
      setAnchor(id);
    } else {
      setSelected(new Set([id]));
      setAnchor(id);
    }
    setFocusId(id);
  };

  const gridCols = () => Number(document.querySelector('.grid-scroll')?.getAttribute('data-cols') ?? 1);

  // Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (document.querySelector('.modal-mask, .triage, .quicklook')) return;
      if (typing) {
        if (e.key === 'Escape') t.blur();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelected(new Set(rows.map((r) => r.id)));
        return;
      }
      if (query && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        toast('文枢不会删除文件。如需删除，请在资源管理器里操作。', 'info');
        return;
      }
      if (e.key === 'Escape') {
        setSelected(new Set());
        return;
      }
      if (e.key === ' ' && focusId !== null && query) {
        e.preventDefault();
        setQlId(focusId);
        return;
      }
      if (e.key === 'Enter' && focusId !== null) {
        void attempt(() => api.openFile(focusId));
        return;
      }
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: view === 'grid' ? gridCols() : 1, ArrowUp: view === 'grid' ? -gridCols() : -1 }[e.key];
      if (step && rows.length) {
        e.preventDefault();
        const i = focusId === null ? -1 : rows.findIndex((r) => r.id === focusId);
        const ni = Math.min(rows.length - 1, Math.max(0, i + step));
        const id = rows[ni].id;
        setFocusId(id);
        if (e.shiftKey) setSelected(new Set([...selected, id]));
        else setSelected(new Set([id]));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rows, focusId, selected, view, query]);

  // Drag folders from Explorer onto the window to add them.
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      const p = window.suku.pathForFile(e.dataTransfer.files[0]);
      if (p) setModal({ type: 'add', path: p });
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);

  const revealRef = useRef<(id: number) => void>(() => undefined);
  revealRef.current = (id: number) => {
    void api.getFile(id).then((d) => {
      if (!d) return;
      setModal(null);
      setNav({ kind: 'all' });
      setFilters({ ...EMPTY, q: d.file.name, allVersions: true });
      setSelected(new Set([id]));
      setFocusId(id);
    });
  };
  useEffect(() => {
    const on = () => refreshAllRef.current();
    window.addEventListener('suku-data-changed', on);
    return () => window.removeEventListener('suku-data-changed', on);
  }, []);
  useEffect(() => {
    const on = (e: Event) => revealRef.current(Number((e as CustomEvent).detail));
    window.addEventListener('suku-reveal', on);
    return () => window.removeEventListener('suku-reveal', on);
  }, []);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail as KbFromAi;
      void api.kbFromText(d.text, d.fileIds, { question: d.question, quote: d.quote }).then(
        (pre) => setKbEdit({ prefill: { ...pre, from: d.from ?? 'AI 结果' }, stay: true }),
        (err) => toast(String(err?.message ?? err), 'error'),
      );
    };
    window.addEventListener('suku-kb-from-ai', on);
    return () => window.removeEventListener('suku-kb-from-ai', on);
  }, []);

  const go = (n: Nav) => {
    setNav(n);
    setSelected(new Set());
    if (n.kind === 'project' && !n.item) setFocusId(null);
    if (n.kind === 'smart') {
      const sf = state?.smartFolders.find((s) => s.id === n.id);
      if (sf) setFilters({ ...EMPTY, q: sf.filter.q ?? '', kind: sf.filter.kind ?? '', dateFrom: sf.filter.dateFrom ?? '', dateTo: sf.filter.dateTo ?? '', tags: sf.filter.tags ?? [], fieldFilters: sf.filter.fieldFilters ?? [], sort: sf.filter.sort ?? 'mtime_desc', allVersions: !!sf.filter.allVersions });
    }
  };

  // ---- v0.4 知识库
  const openKb = (f: Omit<KbFocus, 'seq'> = {}) => {
    setKbFocus((x) => ({ ...f, seq: x.seq + 1 }));
    setNav({ kind: 'knowledge' });
    setSelected(new Set());
    // The page needs the room; a source link opens the file panel again.
    setFocusId(null);
  };
  /** Jump from a knowledge source to the file itself: the library filtered to its name, the file selected, its detail open. */
  const jumpToFile = (id: number, name: string) => {
    setNav({ kind: 'all' });
    setFilters({ ...EMPTY, q: name, allVersions: true });
    setSelected(new Set([id]));
    setAnchor(id);
    setFocusId(id);
  };
  const kbToProject = async (pid: number, entryIds: number[]) => {
    const r = await attempt(() => api.kbAddToProject(pid, entryIds));
    if (!r) return;
    const name = stateRef.current?.projects.find((p) => p.id === pid)?.name ?? '项目';
    toast(r.added ? `已放到「${name}」的画布上` : `这条知识已经在「${name}」的画布上了`, r.added ? 'ok' : 'info');
    await refreshAll();
    setKbPeek(null);
    const item = r.itemIds[0] ?? (await api.projectsForEntry(entryIds[0])).find((x) => x.id === pid)?.itemId;
    go({ kind: 'project', id: pid, item });
  };
  const kbAct = {
    openFile: (id: number, name: string) => { setKbPeek(null); jumpToFile(id, name); },
    edit: (init: KbEditInit) => setKbEdit(init),
    aiDraft: (init: KbDraftInit) => setKbDraft(init),
    settings: () => setModal({ type: 'settings', tab: 'ai' }),
    toProject: (e: React.MouseEvent, entryIds: number[]) => {
      const st = stateRef.current;
      if (!st) return;
      openContextMenu(e, [
        ...st.projects.slice(0, 12).map((p) => ({ label: `放到「${p.name}」的画布`, testid: 'kb-to-project', onClick: () => void kbToProject(p.id, entryIds) })),
        ...(st.projects.length ? [{ label: '', sep: true, onClick: () => {} }] : []),
        { label: '新建项目并放上去…', testid: 'kb-to-new-project', onClick: async () => {
          const name = await promptDialog('新建项目，放上这条知识', '项目名称（例如：RY26-0835 沙特订单、2027 迪拜展、某客户）');
          if (!name) return;
          const p = await attempt(() => api.createProject(name, '', []), `已新建项目「${name}」`);
          if (p) await kbToProject(p.id, entryIds);
        } },
      ]);
    },
    openProject: (pid: number, item?: string) => { setKbPeek(null); go({ kind: 'project', id: pid, item }); },
  };
  const boardKb = {
    create: (prefill: NonNullable<KbEditInit['prefill']>, onSaved: (e: KbEntry) => void) => setKbEdit({ prefill, onSaved, stay: true }),
    open: (entryId: number) => setKbPeek(entryId),
  };

  navEvtRef.current = (e: any) => {
    setModal(null);
    if (e.view === 'reminders') setNav({ kind: 'reminders' });
    else if (e.view === 'inbox') go({ kind: 'inbox' });
    else if (e.view === 'worklog') go({ kind: 'worklog' });
    else if (e.view === 'all') go({ kind: 'all' });
    else if (e.view === 'project' && e.projectId) go({ kind: 'project', id: Number(e.projectId), item: e.item });
    else if (e.view === 'knowledge') openKb({ entryId: e.entryId, tab: e.tab });
    else if (e.view === 'file' && e.fileId) {
      if (e.fileName) jumpToFile(Number(e.fileId), String(e.fileName));
      else {
        void api.getFile(Number(e.fileId)).then((d) => {
          if (d?.file) jumpToFile(d.file.id, d.file.name);
        });
      }
    } else if (e.view === 'settings') setModal({ type: 'settings', tab: e.tab ?? 'general' });
    else if (e.view === 'onboarding') setModal({ type: 'onboarding' });
  };

  const handleHomeGo = (n: HomeGo) => {
    if (n.kind === 'knowledge') openKb({ tab: n.tab, state: n.state });
    else if (n.kind === 'onboarding') setModal({ type: 'onboarding' });
    else if (n.kind === 'settings') setModal({ type: 'settings', tab: n.tab ?? 'general' });
    else go(n as Nav);
  };

  const ids = [...selected];
  const batchIds = ids.length ? ids : focusId !== null ? [focusId] : [];
  const fieldsShown: FieldDef[] = useMemo(() => {
    if (!state) return [];
    const cat = nav.kind === 'category' ? nav.value : null;
    return state.fields.filter((f) => !cat || !f.categories.length || f.categories.includes(cat));
  }, [state, nav]);

  if (!state) return <div className="boot">文枢 · Bureau 正在启动…</div>;

  const newProject = async (fileIds: number[] = []) => {
    const name = await promptDialog(fileIds.length ? `新建项目，放入 ${fileIds.length} 个文件` : '新建项目', '项目名称（例如：RY26-0835 沙特订单、2027 迪拜展、某客户）');
    if (!name) return;
    const p = await attempt(() => api.createProject(name, '', fileIds), `已新建项目「${name}」`);
    if (p) {
      await refreshAll();
      go({ kind: 'project', id: p.id });
    }
  };
  const openProjectsNav = () => {
    if (state.projects.length > 0) go({ kind: 'project', id: state.projects[0].id });
    else go({ kind: 'projects' });
  };
  const fileById = (id: number) => rows.find((r) => r.id === id);
  const fileMenu = (id: number, e: React.MouseEvent) => {
    const f = fileById(id);
    if (!f) return;
    const multi = selected.has(id) && selected.size > 1 ? [...selected] : [id];
    if (!selected.has(id)) {
      setSelected(new Set([id]));
      setAnchor(id);
    }
    setFocusId(id);
    const items: MenuItem[] = [
      { label: '打开', disabled: !f.rootOnline, onClick: () => attempt(() => api.openFile(id)) },
      { label: '在资源管理器中显示', disabled: !f.rootOnline, onClick: () => attempt(() => api.showInFolder(id)) },
      { label: '预览（空格）', onClick: () => setQlId(id) },
      { label: '', sep: true, onClick: () => {} },
      ...addToProjectItems(state, multi, () => void refreshAll(), (pid) => go({ kind: 'project', id: pid })).map((x) => ({ ...x, label: multi.length > 1 ? `${x.label}（${multi.length} 个）` : x.label })),
    ];
    openContextMenu(e, items);
  };
  const dropOn = (pid: number) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!canDrop(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropProject(pid);
    },
    onDragLeave: () => setDropProject(null),
    onDrop: async (e: React.DragEvent) => {
      if (!canDrop(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropProject(null);
      const kbIds = kbIdsFromDrop(e);
      if (kbIds.length) return void kbToProject(pid, kbIds);
      const r = await idsFromDrop(e);
      if (!r.ids.length) return toast('这些文件不在文枢里，先关联它们所在的文件夹', 'info');
      const name = state.projects.find((p) => p.id === pid)?.name ?? '';
      const res = await attempt(() => api.addToProject(pid, r.ids));
      if (res) {
        toast(res.added ? `已加到项目「${name}」：${res.added} 个文件` : `已经在「${name}」里了`, res.added ? 'ok' : 'info');
        await refreshAll();
      }
    },
  });

  const c = state.counts;
  const isFileView = !!query;
  const scanText = Object.values(scanning)[0];
  const managedCount = state.roots.filter((r) => r.mode === 'managed').length;

  const saveSmart = async () => {
    const name = await promptDialog('存为智能文件夹', '名称', filters.q || navTitle(nav, state));
    if (!name || !query) return;
    const f = { ...query };
    await attempt(() => api.saveSmartFolder(name, f), `已保存智能文件夹「${name}」`);
    await loadState();
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="logo">文</span>文枢 · Bureau</div>
        <div className="search">
          <Icon name="search" />
          <input
            ref={searchRef}
            placeholder="搜索文件名、路径、标签、字段、备注…（Ctrl+F）  例：装车 沙特 11月"
            value={filters.q}
            onChange={(e) => {
              setFilters({ ...filters, q: e.target.value });
              if (e.target.value.trim() && !isFileView) setNav({ kind: 'all' });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !isFileView) setNav({ kind: 'all' });
            }}
            data-testid="search"
          />
          {filters.q && <button className="icon-btn" onClick={() => setFilters({ ...filters, q: '' })}><Icon name="x" size={14} /></button>}
        </div>
        <div className="top-actions">
          {scanText && <span className="scan-status"><span className="spinner" /> {scanText}</span>}
          {content && content.total > content.done && (
            <span className="scan-status" title={content.current ? `正在处理：${content.current}` : ''} data-testid="content-progress">
              {!content.paused && <span className="spinner" />} 文字识别 {content.done}/{content.total}
              <button className="link" onClick={() => api.pauseContent(!content.paused)}>{content.paused ? '继续' : '暂停'}</button>
            </span>
          )}
          {c.inbox > 0 && <button className="btn" onClick={() => setTriage(true)} data-testid="triage-open" title="全屏、用键盘快速给收件箱的文件分类和打标签"><Icon name="inbox" size={15} /> 快速整理</button>}
          <button className="btn" onClick={() => setModal({ type: 'add' })} data-testid="add-folder"><Icon name="folderPlus" size={15} /> 添加文件夹</button>
          <button className="btn" onClick={() => attempt(() => api.rescan(), '扫描完成').then(refreshAll)} title="重新扫描所有文件夹"><Icon name="refresh" size={15} /> 扫描</button>
          <button className="btn btn-accent" onClick={() => setModal({ type: 'organize' })} data-testid="organize"><Icon name="wand" size={15} /> 自动整理</button>
          <button className={`btn ${nav.kind === 'vault' ? 'btn-on' : ''}`} onClick={() => go({ kind: 'vault' })} data-testid="vault-open"><Icon name="lock" size={15} /> 保险箱{state.vault.unlocked && <span className="dot-ok" title="已解锁" />}</button>
          <button className="icon-btn" onClick={() => setModal({ type: 'settings' })} title="设置" data-testid="settings"><Icon name="gear" size={18} /></button>
        </div>
      </header>

      <div className="main">
        <nav className="sidebar">
          <div className="side-group">
            <SideItem icon="home" label="首页" on={nav.kind === 'home'} onClick={() => go({ kind: 'home' })} testid="nav-home" />
            <SideItem icon="inbox" label="收件箱" count={c.inbox} on={nav.kind === 'inbox'} onClick={() => go({ kind: 'inbox' })} strong testid="nav-inbox" />
            <SideItem icon="grid" label="全部文件" count={c.all} on={nav.kind === 'all'} onClick={() => go({ kind: 'all' })} testid="nav-all" />
          </div>
          <div className="side-title">未整理完</div>
          <div className="side-group">
            {(Object.keys(UNFINISHED_LABEL) as UnfinishedKind[]).map((k) => (
              <SideItem key={k} icon="check" label={UNFINISHED_LABEL[k]} count={c.unfinished[k]} on={nav.kind === 'unfinished' && nav.value === k} onClick={() => go({ kind: 'unfinished', value: k })} testid={`nav-unfinished-${k}`} />
            ))}
          </div>
          <div className="side-title">工作台</div>
          <div className="side-group">
            <SideItem icon="board" label="看板" count={state.projects.length || undefined} on={nav.kind === 'projects' || nav.kind === 'project'} onClick={openProjectsNav} testid="nav-projects" />
            <SideItem icon="clock" label="工作日志" on={nav.kind === 'worklog'} onClick={() => go({ kind: 'worklog' })} testid="nav-worklog" />
            <SideItem icon="book" label="知识库" count={state.kb.attention + state.kb.drafts || state.kb.total} badge={state.kb.attention + state.kb.drafts > 0} on={nav.kind === 'knowledge'} onClick={() => openKb()} testid="nav-knowledge" title={state.kb.attention ? `知识库（${state.kb.attention} 条可能过期或出处缺失）` : '知识库'} />
            <SideItem icon="bell" label="到期提醒" count={state.reminderBadge} badge={state.reminderBadge > 0} on={nav.kind === 'reminders'} onClick={() => go({ kind: 'reminders' })} testid="nav-reminders" />
            <SideItem icon="wand" label="自动规则" count={state.queueCount} badge={state.queueCount > 0} on={nav.kind === 'rules'} onClick={() => go({ kind: 'rules' })} testid="nav-rules" />
            <SideItem icon="share" label="社媒素材" on={nav.kind === 'social'} onClick={() => go({ kind: 'social' })} testid="nav-social" />
            <SideItem icon="box" label="行政台账" count={(state.admin.openLoanCount + state.admin.lowStockCount) || undefined} badge={state.admin.lowStockCount > 0} on={nav.kind === 'admin'} onClick={() => go({ kind: 'admin' })} testid="nav-admin" title="物料登记领用、工作手机号及名下社媒账号矩阵" />
            <SideItem icon="lock" label="密码保险箱" on={nav.kind === 'vault'} onClick={() => go({ kind: 'vault' })} testid="nav-vault" />
          </div>
          <div className="side-title side-title-row">项目 <button className="link" onClick={() => newProject()} data-testid="new-project" title="新建项目">+ 新建</button></div>
          <div className="side-group" data-testid="side-projects">
            {state.projects.map((p) => (
              <div key={p.id} {...dropOn(p.id)} className={dropProject === p.id ? 'drop-hot' : ''}>
                <SideItem icon="board" label={p.name} count={p.fileCount} on={nav.kind === 'project' && nav.id === p.id} onClick={() => go({ kind: 'project', id: p.id })} title={`${p.name}${p.description ? `\n${p.description}` : ''}\n可以把文件拖到这里加进项目`} testid="nav-project" />
              </div>
            ))}
            {!state.projects.length && <div className="side-empty">把订单、展会、客户的材料放进一个项目画布</div>}
            {state.archivedProjects > 0 && <button className="side-more" onClick={() => setShowArchived(!showArchived)} data-testid="show-archived">{showArchived ? '收起' : '已归档'}（{state.archivedProjects}）</button>}
            {showArchived && archived.map((p) => (
              <SideItem key={p.id} icon="archive" label={p.name} on={nav.kind === 'project' && nav.id === p.id} onClick={() => go({ kind: 'project', id: p.id })} tag="归档" testid="nav-project-archived" />
            ))}
          </div>
          <div className="side-title">分类</div>
          <div className="side-group">
            {state.categories.map((cat) => (
              <SideItem key={cat} dot={catColor(cat)} label={cat} count={c.categories[cat] ?? 0} on={nav.kind === 'category' && nav.value === cat} onClick={() => go({ kind: 'category', value: cat })} />
            ))}
            {c.uncategorized > 0 && <SideItem dot="var(--cat-none)" label="未分类" count={c.uncategorized} on={nav.kind === 'uncategorized'} onClick={() => go({ kind: 'uncategorized' })} />}
          </div>
          <div className="side-title">整理</div>
          <div className="side-group">
            <SideItem icon="layers" label="版本建议" count={c.proposals} on={nav.kind === 'versions'} onClick={() => go({ kind: 'versions' })} badge={c.proposals > 0} testid="nav-versions" />
            <SideItem icon="dup" label="查重" count={c.dupes} on={nav.kind === 'dupes'} onClick={() => go({ kind: 'dupes' })} />
            <SideItem icon="history" label="整理记录" on={nav.kind === 'batches'} onClick={() => go({ kind: 'batches' })} testid="nav-batches" />
          </div>
          <div className="side-title">智能文件夹</div>
          <div className="side-group">
            {state.smartFolders.map((s) => (
              <SideItem key={s.id} icon="smart" label={s.name} on={nav.kind === 'smart' && nav.id === s.id} onClick={() => go({ kind: 'smart', id: s.id })}
                onRemove={async () => { await api.deleteSmartFolder(s.id); if (nav.kind === 'smart' && nav.id === s.id) go({ kind: 'all' }); await loadState(); }} />
            ))}
            {!state.smartFolders.length && <div className="side-empty">筛选后点「存为智能文件夹」</div>}
            <SideItem icon="star" label="收藏" count={c.favorites} on={nav.kind === 'favorites'} onClick={() => go({ kind: 'favorites' })} />
            <SideItem icon="clock" label="最近使用" count={c.recent} on={nav.kind === 'recent'} onClick={() => go({ kind: 'recent' })} />
          </div>
          <div className="side-title">文件夹</div>
          <div className="side-group">
            {state.roots.map((r) => (
              <SideItem key={r.id} icon={r.online ? 'folder' : 'offline'} label={r.label} count={r.fileCount} on={nav.kind === 'root' && nav.id === r.id} onClick={() => go({ kind: 'root', id: r.id })}
                tag={!r.online ? '离线' : r.mode === 'managed' ? '托管' : '只读'} tagClass={!r.online ? 'off' : r.mode} title={`${r.path}${r.online ? '' : '\n（当前未连接，索引和缩略图仍可查看）'}`} />
            ))}
            {!state.roots.length && <button className="side-add" onClick={() => setModal({ type: 'add' })}><Icon name="folderPlus" size={14} /> 关联第一个文件夹</button>}
          </div>
        </nav>

        <section className="content">
          {isFileView ? (
            <>
              <div className="content-head">
                <div className="title-row">
                  <h1>{navTitle(nav, state)}</h1>
                  <span className="count">{loading ? '…' : `${rows.length} 个文件`}</span>
                  <div className="spacer" />
                  {(nav.kind === 'inbox' || nav.kind === 'uncategorized') && rows.length > 0 && (
                    <button
                      className="btn btn-sm"
                      data-testid="inbox-ai-analyze"
                      onClick={() => setModal({ type: 'fileai', ids: (ids.length ? ids : rows.slice(0, 30).map((r) => r.id)) })}
                    >
                      <Icon name="wand" size={14} /> AI 分析{ids.length ? `所选 ${ids.length} 个` : '当前文件'}
                    </button>
                  )}
                  {nav.kind === 'inbox' && rows.length > 0 && (
                    <>
                      <button className="btn btn-sm" data-testid="accept-all" onClick={() => attempt(async () => { const n = await api.acceptSuggestedCategory((ids.length ? ids : rows.map((r) => r.id))); await api.acceptSuggestions(ids.length ? ids : rows.map((r) => r.id)); toast(`已接受 ${n} 个文件的建议类别和字段`, 'ok'); await refreshAll(); })}>
                        <Icon name="check" size={14} /> {ids.length ? `接受所选 ${ids.length} 个的建议` : '全部接受建议'}
                      </button>
                    </>
                  )}
                  <div className="seg">
                    <button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')} title="缩略图"><Icon name="grid" size={15} /></button>
                    <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} title="列表（含自定义字段列）"><Icon name="list" size={15} /></button>
                  </div>
                </div>
                {nav.kind === 'inbox' && <div className="hint">新进来、还没确认类别或缺少必填字段的文件。点卡片上的「建议」接受，或在右侧详情里改；也可以多选后批量处理。</div>}
                <div className="filters">
                  <select className="input input-sm" value={filters.kind} onChange={(e) => setFilters({ ...filters, kind: e.target.value })}>
                    <option value="">全部类型</option>
                    {Object.entries(state.kindLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                  <span className="filter-label">日期</span>
                  <input className="input input-sm" type="date" value={filters.dateFrom} onChange={(e) => setFilters({ ...filters, dateFrom: e.target.value })} />
                  <span className="muted">至</span>
                  <input className="input input-sm" type="date" value={filters.dateTo} onChange={(e) => setFilters({ ...filters, dateTo: e.target.value })} />
                  <select className="input input-sm" value="" onChange={(e) => e.target.value && setFilters({ ...filters, tags: [...new Set([...filters.tags, e.target.value])] })}>
                    <option value="">按标签…</option>
                    {state.tags.map((t) => <option key={t.id} value={t.name}>{'\u3000'.repeat(t.depth)}{t.name}（{t.total}）</option>)}
                  </select>
                  <select className="input input-sm" value={fieldDraft.fieldId} onChange={(e) => setFieldDraft({ ...fieldDraft, fieldId: Number(e.target.value) })}>
                    <option value={0}>按字段…</option>
                    {state.fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                  {fieldDraft.fieldId > 0 && (
                    <>
                      <select className="input input-sm" value={fieldDraft.op} onChange={(e) => setFieldDraft({ ...fieldDraft, op: e.target.value })}>
                        {Object.entries(OP_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </select>
                      {!['empty', 'notempty'].includes(fieldDraft.op) && (
                        <FieldValuePick field={state.fields.find((f) => f.id === fieldDraft.fieldId)!} value={fieldDraft.value} onChange={(v) => setFieldDraft({ ...fieldDraft, value: v })} />
                      )}
                      <button className="btn btn-sm" onClick={() => { setFilters({ ...filters, fieldFilters: [...filters.fieldFilters, { fieldId: fieldDraft.fieldId, op: fieldDraft.op as any, value: fieldDraft.value }] }); setFieldDraft({ fieldId: 0, op: 'eq', value: '' }); }}>添加</button>
                    </>
                  )}
                  <div className="spacer" />
                  <label className="checkbox small"><input type="checkbox" checked={filters.allVersions} onChange={(e) => setFilters({ ...filters, allVersions: e.target.checked })} /> 显示历史版本</label>
                  <select className="input input-sm" value={filters.sort} onChange={(e) => setFilters({ ...filters, sort: e.target.value as Filters['sort'] })}>
                    <option value="mtime_desc">最新修改</option>
                    <option value="mtime_asc">最早修改</option>
                    <option value="added_desc">最近收录</option>
                    <option value="name_asc">名称</option>
                    <option value="size_desc">最大</option>
                  </select>
                  <button className="btn btn-sm" onClick={saveSmart} title="把当前的搜索和筛选存起来"><Icon name="smart" size={14} /> 存为智能文件夹</button>
                </div>
                {(filters.tags.length > 0 || filters.fieldFilters.length > 0) && (
                  <div className="active-filters">
                    {filters.tags.map((t) => (
                      <span className="chip" key={t}>标签：{t}<button className="chip-x" onClick={() => setFilters({ ...filters, tags: filters.tags.filter((x) => x !== t) })}>×</button></span>
                    ))}
                    {filters.fieldFilters.map((ff, i) => (
                      <span className="chip" key={i}>
                        {state.fields.find((f) => f.id === ff.fieldId)?.name} {OP_LABEL[ff.op]} {ff.value}
                        <button className="chip-x" onClick={() => setFilters({ ...filters, fieldFilters: filters.fieldFilters.filter((_, j) => j !== i) })}>×</button>
                      </span>
                    ))}
                    <button className="link" onClick={() => setFilters({ ...filters, tags: [], fieldFilters: [] })}>清除</button>
                  </div>
                )}
              </div>
              {batchIds.length > 1 && (
                <div className="batchbar" data-testid="batchbar">
                  <b>已选 {batchIds.length} 个</b>
                  <select className="input input-sm" value="" onChange={(e) => e.target.value && attempt(async () => { await api.setCategory(batchIds, e.target.value === '__none' ? null : e.target.value); await refreshAll(); }, '已设置类别')}>
                    <option value="">设为类别…</option>
                    {state.categories.map((cat) => <option key={cat} value={cat}>{cat}</option>)}
                    <option value="__none">未分类（回收件箱）</option>
                  </select>
                  <button className="btn btn-sm" onClick={() => attempt(async () => { await api.acceptSuggestedCategory(batchIds); await api.acceptSuggestions(batchIds); await refreshAll(); }, '已接受建议')}>接受建议</button>
                  <button className="btn btn-sm" onClick={async () => { const t = await promptDialog(`给 ${batchIds.length} 个文件打标签`, '标签（多个用逗号或空格分开）'); if (t) await attempt(async () => { await api.addTags(batchIds, t.split(/[,，\s]+/)); await refreshAll(); }, '已打标签'); }} data-testid="batch-tag"><Icon name="tag" size={14} /> 打标签</button>
                  <button className="btn btn-sm" onClick={() => setModal({ type: 'batchField' })}>填字段</button>
                  <button className="btn btn-sm" onClick={() => attempt(async () => { await api.setFavorite(batchIds, true); await refreshAll(); }, '已收藏')}><Icon name="star" size={14} /> 收藏</button>
                  <button className="btn btn-sm" onClick={() => attempt(async () => { await api.createVersionGroup(batchIds); await refreshAll(); }, '已组成版本组（最新修改的为当前版）')}><Icon name="layers" size={14} /> 组成版本组</button>
                  <button className="btn btn-sm" onClick={(e) => openContextMenu(e, addToProjectItems(state, batchIds, () => void refreshAll(), (pid) => go({ kind: 'project', id: pid })))} data-testid="batch-add-project"><Icon name="board" size={14} /> 加到项目</button>
                  <button className="btn btn-sm" onClick={() => setModal({ type: 'fileai', ids: batchIds })} data-testid="batch-ai-analyze"><Icon name="wand" size={14} /> AI 分析文件</button>
                  <div className="spacer" />
                  <button className="btn btn-sm btn-ghost" onClick={() => setSelected(new Set())}>取消选择</button>
                </div>
              )}
              {projectHits.length > 0 && (
                <div className="project-hits" data-testid="project-hits">
                  <span className="muted small">项目里也找到：</span>
                  {projectHits.slice(0, 6).map((h) => (
                    <button key={h.id} className="project-hit" onClick={() => go({ kind: 'project', id: h.id })} title={h.snippet} data-testid="project-hit">
                      <Icon name="board" size={13} /> <b>{h.name}</b>{h.status === 'archived' && <span className="mini-badge off">已归档</span>}
                      <span className="muted small">（{h.where.join('、')}）{h.snippet ? ` ${h.snippet}` : ''}</span>
                    </button>
                  ))}
                </div>
              )}
              {rows.length === 0 && !loading ? (
                <EmptyState nav={nav} state={state} filtered={!!(filters.q || filters.kind || filters.dateFrom || filters.dateTo || filters.tags.length || filters.fieldFilters.length)} onAdd={() => setModal({ type: 'add' })} onOnboarding={() => setModal({ type: 'onboarding' })} />
              ) : view === 'grid' ? (
                <Grid rows={rows} selected={selected} focusId={focusId} onSelect={select} onOpen={(id) => attempt(() => api.openFile(id))} inbox={nav.kind === 'inbox'} q={filters.q} onMenu={fileMenu}
                  onAccept={(id) => attempt(async () => { await api.acceptSuggestedCategory([id]); await api.acceptSuggestions([id]); await refreshAll(); })} />
              ) : (
                <ListView rows={rows} fields={fieldsShown} selected={selected} focusId={focusId} onSelect={select} onOpen={(id) => attempt(() => api.openFile(id))} q={filters.q} onMenu={fileMenu} />
              )}
            </>
          ) : nav.kind === 'versions' ? (
            <VersionsView onChanged={refreshAll} onSelect={(id) => setFocusId(id)} />
          ) : nav.kind === 'dupes' ? (
            <DupesView onSelect={(id) => setFocusId(id)} />
          ) : nav.kind === 'home' && !state.roots.length ? (
            <EmptyState nav={nav} state={state} filtered={false} onAdd={() => setModal({ type: 'add' })} onOnboarding={() => setModal({ type: 'onboarding' })} />
          ) : nav.kind === 'home' ? (
            <HomeView state={state} dataVersion={dataVersion} go={handleHomeGo} onSelect={(id) => setFocusId(id)} onOrganizeQueue={() => setModal({ type: 'organize', fromQueue: true })} onTriage={() => setTriage(true)} onNewProject={() => newProject()} />
          ) : nav.kind === 'worklog' ? (
            <WorkLogView state={state} dataVersion={dataVersion} onSelectFile={(id) => setFocusId(id)} onJumpToFile={jumpToFile} />
          ) : nav.kind === 'reminders' ? (
            <RemindersView dataVersion={dataVersion} onSelect={(id) => setFocusId(id)} onChanged={refreshAll} />
          ) : nav.kind === 'rules' ? (
            <RulesView state={state} dataVersion={dataVersion} onChanged={refreshAll} onSelect={(id) => setFocusId(id)} onOrganizeQueue={() => setModal({ type: 'organize', fromQueue: true })} />
          ) : nav.kind === 'social' ? (
            <SocialView state={state} dataVersion={dataVersion} onSelect={(id) => setFocusId(id)} onChanged={refreshAll} />
          ) : nav.kind === 'admin' ? (
            <AdminView state={state} dataVersion={dataVersion} onSelectFile={(id) => setFocusId(id)} onOpenSocial={() => go({ kind: 'social' })} onOpenVault={() => go({ kind: 'vault' })} onOpenSealStudio={(sealId) => setModal({ type: 'seal', sealId })} onChanged={refreshAll} />
          ) : nav.kind === 'projects' ? (
            <div className="page" data-testid="projects-empty">
              <div className="title-row">
                <h1>看板</h1>
                <div className="spacer" />
                <button className="btn btn-primary" onClick={() => newProject()} data-testid="projects-hub-new"><Icon name="plus" size={14} /> 新建项目</button>
              </div>
              <div className="empty-state">
                <Icon name="board" size={32} />
                <h3>把这个项目的材料放到画布上</h3>
                <p>为每个订单、展会或客户建一个画布，把相关文件、便签和知识摆在一起、连线理清，随时导出 Word。</p>
                <button className="btn btn-primary" onClick={() => newProject()}>新建第一个项目</button>
              </div>
            </div>
          ) : nav.kind === 'project' ? (
            <ProjectView key={nav.id} projectId={nav.id} state={state} dataVersion={dataVersion} onChanged={() => void loadState()} onSelect={(id) => setFocusId(id)} onDeleted={() => { go({ kind: 'home' }); void refreshAll(); }} highlightItem={nav.item} kb={boardKb} />
          ) : nav.kind === 'knowledge' ? (
            <KnowledgeView state={state} dataVersion={dataVersion} focus={kbFocus} onChanged={refreshAll} act={kbAct} />
          ) : nav.kind === 'vault' ? (
            <VaultView onSelectFile={(id) => setFocusId(id)} selectedFile={rows.find((r) => r.id === focusId) ?? null} />
          ) : (
            <BatchesView onChanged={refreshAll} />
          )}
        </section>

        {focusId !== null && <Detail id={focusId} dataVersion={dataVersion} state={state} onChanged={refreshAll} onSelect={(id) => setFocusId(id)} onClose={() => setFocusId(null)}
          onProject={(pid, item) => go({ kind: 'project', id: pid, item })}
          onAddToProject={(e, id) => openContextMenu(e, addToProjectItems(state, [id], () => void refreshAll(), (pid) => go({ kind: 'project', id: pid })))}
          onStampFile={(f) => setModal({ type: 'seal', file: f })}
          kb={{ openEntry: (entryId) => openKb({ entryId }), newFromFile: (f) => setKbEdit({ file: f }), aiDraft: (f) => setKbDraft({ scope: { kind: 'files', ids: [f.id] }, label: f.name }), aiAnalyze: (fileIds) => setModal({ type: 'fileai', ids: fileIds }), settings: kbAct.settings }} />}
      </div>

      <footer className="statusbar">
        <span>{state.roots.length} 个文件夹 · {c.all} 个文件 · 收件箱 {c.inbox}</span>
        <span>{managedCount ? `${managedCount} 个托管文件夹` : '还没有托管文件夹（自动整理需要）'}</span>
        <span className="spacer" />
        <span className="muted">Ctrl+F 搜索 · 空格 预览 · 方向键移动 · Enter 打开 · 文枢从不删除文件</span>
      </footer>

      {modal?.type === 'settings' && <SettingsModal state={state} initialTab={modal.tab} onClose={() => setModal(null)} onChanged={refreshAll} />}
      {modal?.type === 'organize' && <OrganizeModal state={state} initialRoot={modal.rootId} fromQueue={modal.fromQueue} onClose={() => setModal(null)} onDone={refreshAll} />}
      {modal?.type === 'add' && <AddFolderModal initialPath={modal.path} onClose={() => setModal(null)} onAdded={() => { if (nav.kind === 'home') go({ kind: 'inbox' }); void refreshAll(); }} />}
      {modal?.type === 'onboarding' && <OnboardingModal state={state} onClose={() => setModal(null)} onDone={() => { setModal(null); if (nav.kind === 'home') go({ kind: 'home' }); void refreshAll(); }} />}
      {modal?.type === 'batchField' && <BatchFieldModal state={state} ids={batchIds} onClose={() => setModal(null)} onDone={refreshAll} />}
      {modal?.type === 'fileai' && (
        <FileAiModal
          fileIds={modal.ids}
          state={state}
          onClose={() => setModal(null)}
          onChanged={refreshAll}
          onSettings={() => setModal({ type: 'settings', tab: 'ai' })}
          onOpenOrganize={(rootId) => setModal({ type: 'organize', rootId, fromQueue: true })}
        />
      )}
      {modal?.type === 'seal' && (
        <SealStudioModal
          initialFile={modal.file}
          initialSealId={modal.sealId}
          onClose={() => setModal(null)}
          onDone={async (res) => {
            await refreshAll();
            setFocusId(res.file.id);
          }}
        />
      )}
      {triage && <TriageOverlay state={state} onClose={() => { setTriage(false); void refreshAll(); }} onChanged={() => void loadState()} />}
      {qlId !== null && rows.some((r) => r.id === qlId) && (
        <QuickLook f={rows.find((r) => r.id === qlId)!} onClose={() => setQlId(null)} onStep={(d) => {
          const i = rows.findIndex((r) => r.id === qlId);
          const n = rows[Math.min(rows.length - 1, Math.max(0, i + d))];
          if (n) {
            setQlId(n.id);
            setFocusId(n.id);
            setSelected(new Set([n.id]));
          }
        }} />
      )}
      {kbPeek !== null && <KbPeek id={kbPeek} dataVersion={dataVersion} act={kbAct} onChanged={refreshAll} onClose={() => setKbPeek(null)} onOpenInKb={() => { const id = kbPeek; setKbPeek(null); openKb({ entryId: id }); }} />}
      {kbEdit && <KbEditor init={kbEdit} state={state} onClose={() => setKbEdit(null)} onSaved={(e) => {
        const init = kbEdit;
        setKbEdit(null);
        init.onSaved?.(e);
        void refreshAll();
        if (init.stay) { if (!init.onSaved) toast('已加入知识库', 'ok'); } else if (e.status === 'active') openKb({ entryId: e.id });
      }} />}
      {kbDraft && <AiDraftModal init={kbDraft} state={state} onClose={() => setKbDraft(null)} onDone={() => { void refreshAll(); openKb({ tab: 'drafts' }); }} onSettings={() => { setKbDraft(null); kbAct.settings(); }} />}
      <datalist id="tag-list">{state.tags.flatMap((t) => [t.name, ...t.aliases]).map((n) => <option key={n} value={n} />)}</datalist>
      <ContextMenuHost />
      <ConfirmHost />
      <PromptHost />
      <Toasts />
    </div>
  );
}

function FieldValuePick({ field, value, onChange }: { field: FieldDef; value: string; onChange: (v: string) => void }) {
  if (field.type === 'select' || field.type === 'multiselect') {
    return (
      <select className="input input-sm" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">选择…</option>
        {field.options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  if (field.type === 'bool') {
    return (
      <select className="input input-sm" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">选择…</option>
        <option value="是">是</option>
        <option value="否">否</option>
      </select>
    );
  }
  return <input className="input input-sm" style={{ width: 120 }} type={field.type === 'date' ? 'date' : 'text'} value={value} onChange={(e) => onChange(e.target.value)} placeholder="值" />;
}

function SideItem({ icon, dot, label, count, on, onClick, strong, badge, tag, tagClass, title, disabled, onRemove, testid }: {
  icon?: string; dot?: string; label: string; count?: number; on?: boolean; onClick: () => void; strong?: boolean; badge?: boolean; tag?: string; tagClass?: string; title?: string; disabled?: boolean; onRemove?: () => void; testid?: string;
}) {
  return (
    <div className={`side-item ${on ? 'on' : ''} ${strong ? 'strong' : ''} ${disabled ? 'disabled' : ''}`} onClick={onClick} title={title ?? label} data-testid={testid}>
      {icon ? <Icon name={icon} size={15} /> : <span className="cat-dot lg" style={{ background: dot }} />}
      <span className="side-label">{label}</span>
      {tag && <span className={`side-tag ${tagClass ?? ''}`}>{tag}</span>}
      {count !== undefined && count > 0 && <span className={`side-count ${badge ? 'badge' : ''}`}>{count}</span>}
      {onRemove && (
        <button className="side-x" title="删除这个智能文件夹" onClick={(e) => { e.stopPropagation(); onRemove(); }}>×</button>
      )}
    </div>
  );
}

function EmptyState({ nav, state, filtered, onAdd, onOnboarding }: { nav: Nav; state: AppState; filtered: boolean; onAdd: () => void; onOnboarding: () => void }) {
  if (!state.roots.length) {
    return (
      <div className="empty-state big">
        <div className="empty-logo">文</div>
        <h2>欢迎使用文枢 · Bureau</h2>
        <p>先关联一个文件夹：文枢会给里面的文件建索引、生成缩略图、按类别归好，原文件不搬动也不复制。</p>
        <div className="row gap center">
          <button className="btn btn-primary" onClick={onAdd}><Icon name="folderPlus" size={15} /> 关联文件夹</button>
          <button className="btn" onClick={onOnboarding} data-testid="onboarding-open"><Icon name="wand" size={15} /> 十分钟快速理好</button>
        </div>
        <p className="muted small">也可以直接把文件夹从资源管理器拖进窗口。</p>
      </div>
    );
  }
  if (nav.kind === 'inbox') return <div className="empty-state"><h3>收件箱是空的</h3><p>新收录的文件会先放在这里，等你确认类别。</p></div>;
  return <div className="empty-state"><p>{filtered ? '没有符合条件的文件，换个关键词或清除筛选试试。' : '这里还没有文件。'}</p></div>;
}

/** A knowledge entry shown over the current page (a click on a knowledge card on a canvas): the same detail view as in the knowledge base. */
function KbPeek({ id, dataVersion, act, onChanged, onClose, onOpenInKb }: { id: number; dataVersion: number; act: React.ComponentProps<typeof EntryView>['act']; onChanged: () => void; onClose: () => void; onOpenInKb: () => void }) {
  const [e, setE] = useState<KbEntry | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void api.kbGet(id).then((x) => live && setE(x), () => live && setE(null));
    return () => { live = false; };
  }, [id, dataVersion]);
  return (
    <Modal title={<><Icon name="book" /> 知识</>} onClose={onClose} width={720} className="kb-peek"
      footer={<><span className="spacer" /><button className="btn" onClick={onClose}>关闭</button>{e && <button className="btn btn-primary" onClick={onOpenInKb} data-testid="kb-peek-open">在知识库中打开</button>}</>}>
      <div data-testid="kb-peek">
        {e === undefined ? <div className="muted">加载中…</div> : e === null ? <div className="muted">这条知识已经从知识库删除了。</div> : <EntryView e={e} act={act} dataVersion={dataVersion} onChanged={() => { onChanged(); }} />}
      </div>
    </Modal>
  );
}
