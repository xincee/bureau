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
import { WorkbenchView, type WorkbenchTarget } from './Workbench';
import { TriageOverlay } from './Triage';
import { VaultView } from './Vault';
import { Grid, ListView } from './Grid';
import { BatchesView, OrganizeModal } from './Organize';
import { SettingsModal } from './Settings';
import { applyTheme, THEME_IDS } from './theme';
import { applyLocale, biText, displayCategory, displayKind, displayOp, displayUnfinished, initialLocale, LocaleProvider, normalizeLocale, themeDisplayLabel, useLocale, type Locale } from './i18n';
import { CommandPalette, type PaletteAction } from './CommandPalette';
import { runThumbWorker } from './thumbs';
import { AddFolderModal, BatchFieldModal, DupesView, VersionsView } from './Views';
import { FileAiModal } from './FileAiModal';
import { WorkLogView } from './WorkLog';
import { OnboardingModal } from './Onboarding';
import { addToProjectItems, ProjectView } from './Projects';
import { canDrop, idsFromDrop, kbIdsFromDrop } from './dnd';
import { attempt, catColor, ConfirmHost, ContextMenuHost, Icon, Modal, openContextMenu, promptDialog, PromptHost, toast, Toasts, type KbFromAi, type MenuItem } from './ui';

type SideSectionKey = 'collab' | 'ops' | 'tools' | 'unfinished' | 'categories' | 'folders';
const SIDE_SECTIONS_KEY = 'bureau:sidebar-sections:v1';
const DEFAULT_SIDE_OPEN: Record<SideSectionKey, boolean> = {
  collab: true,
  ops: true,
  tools: false,
  unfinished: false,
  categories: false,
  folders: false,
};

function loadSideSections(): Record<SideSectionKey, boolean> {
  try {
    const raw = localStorage.getItem(SIDE_SECTIONS_KEY);
    if (!raw) return { ...DEFAULT_SIDE_OPEN };
    const parsed = JSON.parse(raw) as Partial<Record<SideSectionKey, unknown>>;
    return {
      collab: typeof parsed.collab === 'boolean' ? parsed.collab : DEFAULT_SIDE_OPEN.collab,
      ops: typeof parsed.ops === 'boolean' ? parsed.ops : DEFAULT_SIDE_OPEN.ops,
      tools: typeof parsed.tools === 'boolean' ? parsed.tools : DEFAULT_SIDE_OPEN.tools,
      unfinished: typeof parsed.unfinished === 'boolean' ? parsed.unfinished : DEFAULT_SIDE_OPEN.unfinished,
      categories: typeof parsed.categories === 'boolean' ? parsed.categories : DEFAULT_SIDE_OPEN.categories,
      folders: typeof parsed.folders === 'boolean' ? parsed.folders : DEFAULT_SIDE_OPEN.folders,
    };
  } catch {
    return { ...DEFAULT_SIDE_OPEN };
  }
}

function saveSideSections(next: Record<SideSectionKey, boolean>) {
  try {
    localStorage.setItem(SIDE_SECTIONS_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage unavailable */
  }
}

function sectionForNav(nav: Nav): SideSectionKey | null {
  switch (nav.kind) {
    case 'projects': case 'project': case 'knowledge': case 'worklog': return 'collab';
    case 'admin': case 'social': case 'reminders': return 'ops';
    case 'rules': case 'versions': case 'dupes': case 'batches': case 'vault': return 'tools';
    case 'unfinished': return 'unfinished';
    case 'category': case 'uncategorized': return 'categories';
    case 'root': case 'smart': case 'favorites': case 'recent': return 'folders';
    default: return null;
  }
}

type Nav =
  | { kind: 'all' } | { kind: 'inbox' } | { kind: 'category'; value: string } | { kind: 'uncategorized' } | { kind: 'favorites' } | { kind: 'recent' }
  | { kind: 'smart'; id: number } | { kind: 'root'; id: number } | { kind: 'versions' } | { kind: 'dupes' } | { kind: 'batches' }
  | { kind: 'home' } | { kind: 'workbench' } | { kind: 'unfinished'; value: UnfinishedKind } | { kind: 'reminders' } | { kind: 'rules' } | { kind: 'social' } | { kind: 'admin' } | { kind: 'vault' }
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

function navTitle(nav: Nav, state: AppState | null, locale: Locale = 'zh'): string {
  const bi = (zh: string, en: string) => biText(zh, en, locale);
  switch (nav.kind) {
    case 'all': return bi('全部文件', 'All Files');
    case 'inbox': return bi('收件箱', 'Inbox');
    case 'category': return displayCategory(nav.value, locale);
    case 'uncategorized': return bi('未分类', 'Uncategorized');
    case 'favorites': return bi('收藏', 'Favorites');
    case 'recent': return bi('最近使用', 'Recent');
    case 'smart': return state?.smartFolders.find((s) => s.id === nav.id)?.name ?? bi('智能文件夹', 'Smart Folder');
    case 'root': return state?.roots.find((r) => r.id === nav.id)?.label ?? bi('文件夹', 'Folder');
    case 'versions': return bi('版本建议', 'Version Groups');
    case 'dupes': return bi('查重', 'Duplicates');
    case 'batches': return bi('整理记录', 'Organize History');
    case 'home': return bi('首页', 'Dashboard');
    case 'workbench': return bi('工作台', 'Workbench');
    case 'unfinished': return `${bi('未整理完', 'Unfinished')} · ${displayUnfinished(nav.value, locale)}`;
    case 'reminders': return bi('到期提醒', 'Reminders');
    case 'rules': return bi('自动规则', 'Auto Rules');
    case 'social': return bi('社媒素材', 'Social Media');
    case 'admin': return bi('行政台账', 'Admin Registry');
    case 'vault': return bi('密码保险箱', 'Password Vault');
    case 'projects': return bi('看板', 'Boards');
    case 'project': return state?.projects.find((p) => p.id === nav.id)?.name ?? bi('项目', 'Project');
    case 'knowledge': return bi('知识库', 'Knowledge Base');
    case 'worklog': return bi('工作日志', 'Work Log');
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
  const [sideOpen, setSideOpen] = useState<Record<SideSectionKey, boolean>>(loadSideSections);
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const [privacyMode, setPrivacyMode] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const startupAppliedRef = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const qSeq = useRef(0);

  const bi = useCallback((<T,>(zh: T, en: T): T => (locale === 'en' ? en : zh)) as { (zh: string, en: string): string; <T>(zh: T, en: T): T }, [locale]);
  const setLocale = useCallback((next: Locale) => {
    const n = normalizeLocale(next);
    applyLocale(n);
    setLocaleState(n);
  }, []);

  const togglePrivacyMode = useCallback((next?: boolean) => {
    setPrivacyMode((prev) => {
      const target = typeof next === 'boolean' ? next : !prev;
      if (target === prev) return prev;
      if (target) {
        void api.vaultLock().catch(() => undefined);
        setNav((cur) => (cur.kind === 'vault' ? { kind: 'home' } : cur));
        toast(biText('已开启投屏保护（已锁定保险箱并隐藏个人知识）', 'Screen-Share Mode ON (Vault locked, personal KB hidden)'), 'info');
      } else {
        toast(biText('已关闭投屏保护', 'Screen-Share Mode OFF'), 'ok');
      }
      return target;
    });
  }, []);
  const togglePrivacyRef = useRef(togglePrivacyMode);
  togglePrivacyRef.current = togglePrivacyMode;

  const toggleSideSection = (k: SideSectionKey) => {
    setSideOpen((prev) => {
      const next = { ...prev, [k]: !prev[k] };
      saveSideSections(next);
      return next;
    });
  };
  useEffect(() => {
    const sec = sectionForNav(nav);
    if (!sec) return;
    setSideOpen((prev) => {
      if (prev[sec]) return prev;
      const next = { ...prev, [sec]: true };
      saveSideSections(next);
      return next;
    });
  }, [nav.kind]);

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
      case 'versions': case 'dupes': case 'batches': case 'home': case 'workbench': case 'reminders': case 'rules': case 'social': case 'admin': case 'vault': case 'projects': case 'project': case 'knowledge': case 'worklog': return null;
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
  // The saved theme & locale are the source of truth (also after restoring a backup).
  useEffect(() => {
    if (state) {
      applyTheme(state.config.theme);
      setLocale(normalizeLocale(state.config.locale));
      if (!startupAppliedRef.current) {
        startupAppliedRef.current = true;
        const sv = state.config.startupView;
        if (state.roots.length > 0 && sv && sv !== 'home') setNav({ kind: sv });
      }
    }
  }, [state?.config.theme, state?.config.locale, state?.config.startupView, state?.roots.length, setLocale]);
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
      if (e.type === 'scan-start') setScanning((s) => ({ ...s, [e.rootId]: biText('正在扫描…', 'Scanning…') }));
      if (e.type === 'scan-progress') setScanning((s) => ({ ...s, [e.rootId]: e.phase === 'walk' ? biText(`已发现 ${e.n} 个文件…`, `Found ${e.n} files…`) : biText(`正在建立索引 ${e.n}…`, `Indexing ${e.n}…`) }));
      if (e.type === 'scan-done') {
        setScanning((s) => {
          const n = { ...s };
          delete n[e.rootId];
          return n;
        });
        if (e.added) toast(biText(`新收录 ${e.added} 个文件，已放进收件箱`, `Indexed ${e.added} new file(s) into Inbox`), 'ok');
        if (!e.online) toast(biText('有文件夹当前无法访问，已标记为离线（索引保留）', 'A linked folder is unreachable and marked Offline (index retained)'), 'info');
        later();
      }
      if (e.type === 'index-changed') {
        if (e.added) toast(biText(`发现 ${e.added} 个新文件，已放进收件箱`, `Detected ${e.added} new file(s) in Inbox`), 'info');
        later();
      }
      if (e.type === 'roots-changed') later();
      if (e.type === 'error') toast(e.message, 'error');
      if (e.type === 'rules-ran') {
        toast(biText(`自动规则处理了 ${e.files} 个文件${e.queued ? `，${e.queued} 个等你确认整理` : ''}（可在「自动规则 → 执行记录」撤销）`, `Auto rules processed ${e.files} file(s)${e.queued ? `, ${e.queued} queued for review` : ''}`), 'info');
        later();
      }
      if (e.type === 'reminders' || e.type === 'kb-changed') later();
      if (e.type === 'notified') toast(biText(`到期提醒 · ${String(e.body).replace(/\n/g, ' · ')}`, `Reminder · ${String(e.body).replace(/\n/g, ' · ')}`), 'info');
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
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        togglePrivacyRef.current();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (document.querySelector('.modal-mask, .palette-mask, .triage, .quicklook')) return;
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
        toast(biText('文枢不会删除文件。如需删除，请在资源管理器里操作。', 'Bureau never deletes files from disk. Use File Explorer if needed.'), 'info');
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
        (pre) => setKbEdit({ prefill: { ...pre, from: d.from ?? biText('AI 结果', 'AI Result') }, stay: true }),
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
    const name = stateRef.current?.projects.find((p) => p.id === pid)?.name ?? biText('项目', 'Project');
    toast(r.added ? biText(`已放到「${name}」的画布上`, `Added to "${name}" canvas`) : biText(`这条知识已经在「${name}」的画布上了`, `Already on "${name}" canvas`), r.added ? 'ok' : 'info');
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
        ...st.projects.slice(0, 12).map((p) => ({ label: biText(`放到「${p.name}」的画布`, `Add to "${p.name}" canvas`), testid: 'kb-to-project', onClick: () => void kbToProject(p.id, entryIds) })),
        ...(st.projects.length ? [{ label: '', sep: true, onClick: () => {} }] : []),
        { label: biText('新建项目并放上去…', 'New Project & Add…'), testid: 'kb-to-new-project', onClick: async () => {
          const name = await promptDialog(biText('新建项目，放上这条知识', 'New Project with Knowledge'), biText('项目名称（例如：RY26-0835 沙特订单、2027 迪拜展、某客户）', 'Project name (e.g., RY26-0835 Order, Expo 2027, Client)'));
          if (!name) return;
          const p = await attempt(() => api.createProject(name, '', []), biText(`已新建项目「${name}」`, `Created project "${name}"`));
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

  if (!state) return <div className="boot">{bi('文枢 · Bureau 正在启动…', 'Starting Bureau…')}</div>;

  const toggleLocale = async () => {
    const next: Locale = locale === 'en' ? 'zh' : 'en';
    const prev = locale;
    setLocale(next);
    const ok = await attempt(
      () => api.saveConfig({ locale: next }),
      next === 'en' ? 'Switched UI language to English' : '已切换界面语言为「简体中文」',
    );
    if (!ok) setLocale(prev);
    await refreshAll();
  };

  const newProject = async (fileIds: number[] = []) => {
    const name = await promptDialog(
      fileIds.length ? bi(`新建项目，放入 ${fileIds.length} 个文件`, `New Project (${fileIds.length} files)`) : bi('新建项目', 'New Project'),
      bi('项目名称（例如：RY26-0835 沙特订单、2027 迪拜展、某客户）', 'Project name (e.g., RY26-0835 Order, Expo 2027, Client)'),
    );
    if (!name) return;
    const p = await attempt(() => api.createProject(name, '', fileIds), bi(`已新建项目「${name}」`, `Created project "${name}"`));
    if (p) {
      await refreshAll();
      go({ kind: 'project', id: p.id });
    }
  };
  const openProjectsNav = () => {
    if (state.projects.length > 0) go({ kind: 'project', id: state.projects[0].id });
    else go({ kind: 'projects' });
  };
  const onWorkbenchGo = (target: WorkbenchTarget) => {
    if (target === 'projects') openProjectsNav();
    else if (target === 'knowledge') openKb();
    else go({ kind: target });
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
      { label: bi('打开', 'Open'), disabled: !f.rootOnline, onClick: () => attempt(() => api.openFile(id)) },
      { label: bi('在资源管理器中显示', 'Show in Explorer'), disabled: !f.rootOnline, onClick: () => attempt(() => api.showInFolder(id)) },
      { label: bi('预览（空格）', 'Quick Look (Space)'), onClick: () => setQlId(id) },
      { label: '', sep: true, onClick: () => {} },
      ...addToProjectItems(state, multi, () => void refreshAll(), (pid) => go({ kind: 'project', id: pid })).map((x) => ({ ...x, label: multi.length > 1 ? `${x.label} (${multi.length})` : x.label })),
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
      if (!r.ids.length) return toast(bi('这些文件不在文枢里，先关联它们所在的文件夹', 'Files are not indexed yet — link their folder first'), 'info');
      const name = state.projects.find((p) => p.id === pid)?.name ?? '';
      const res = await attempt(() => api.addToProject(pid, r.ids));
      if (res) {
        toast(res.added ? bi(`已加到项目「${name}」：${res.added} 个文件`, `Added ${res.added} file(s) to "${name}"`) : bi(`已经在「${name}」里了`, `Already in "${name}"`), res.added ? 'ok' : 'info');
        await refreshAll();
      }
    },
  });

  const c = state.counts;
  const isFileView = !!query;
  const scanText = Object.values(scanning)[0];
  const managedCount = state.roots.filter((r) => r.mode === 'managed').length;

  const saveSmart = async () => {
    const name = await promptDialog(bi('存为智能文件夹', 'Save as Smart Folder'), bi('名称', 'Name'), filters.q || navTitle(nav, state, locale));
    if (!name || !query) return;
    const f = { ...query };
    await attempt(() => api.saveSmartFolder(name, f), bi(`已保存智能文件夹「${name}」`, `Saved Smart Folder "${name}"`));
    await loadState();
  };

  return (
    <LocaleProvider value={{ locale, isEn: locale === 'en', bi, setLocale }}>
      <div className="app">
        <header className="topbar">
          <div className="brand"><span className="logo">{bi('文', 'B')}</span>{bi('文枢 · Bureau', 'Bureau')}</div>
          <span className="hz-telemetry" aria-hidden>
            <span className="hz-tel-cell">SYS</span>
            <span className="hz-tel-cell is-on"><i className="hz-led" />NOMINAL</span>
            <span className="hz-tel-cell">LOCAL</span>
          </span>
          <div className="search">
            <Icon name="search" />
            <input
              ref={searchRef}
              placeholder={bi('搜索文件名、路径、标签、字段、备注…（Ctrl+F）  例：装车 沙特 11月', 'Search filenames, paths, tags, fields, notes… (Ctrl+F)')}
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
              <span className="scan-status" title={content.current ? bi(`正在处理：${content.current}`, `Processing: ${content.current}`) : ''} data-testid="content-progress">
                {!content.paused && <span className="spinner" />} {bi('文字识别', 'OCR')} {content.done}/{content.total}
                <button className="link" onClick={() => api.pauseContent(!content.paused)}>{content.paused ? bi('继续', 'Resume') : bi('暂停', 'Pause')}</button>
              </span>
            )}
            {c.inbox > 0 && <button className="btn" onClick={() => setTriage(true)} data-testid="triage-open" title={bi('全屏、用键盘快速给收件箱的文件分类和打标签', 'Fullscreen keyboard triage for Inbox files')}><Icon name="inbox" size={15} /> {bi('快速整理', 'Triage')}</button>}
            <button className="btn" onClick={() => setModal({ type: 'add' })} data-testid="add-folder"><Icon name="folderPlus" size={15} /> {bi('添加文件夹', 'Add Folder')}</button>
            <button className="btn" onClick={() => attempt(() => api.rescan(), bi('扫描完成', 'Scan complete')).then(refreshAll)} title={bi('重新扫描所有文件夹', 'Rescan all linked folders')}><Icon name="refresh" size={15} /> {bi('扫描', 'Scan')}</button>
            <button className="btn btn-accent" onClick={() => setModal({ type: 'organize' })} data-testid="organize"><Icon name="wand" size={15} /> {bi('自动整理', 'Organize')}</button>
            {!privacyMode && (
              <button className={`btn ${nav.kind === 'vault' ? 'btn-on' : ''}`} onClick={() => go({ kind: 'vault' })} data-testid="vault-open"><Icon name="lock" size={15} /> {bi('保险箱', 'Vault')}{state.vault.unlocked && <span className="dot-ok" title={bi('已解锁', 'Unlocked')} />}</button>
            )}
            <button
              type="button"
              className="btn icon-btn"
              onClick={() => setPaletteOpen(true)}
              title={bi('命令面板 (Ctrl+K)', 'Command Palette (Ctrl+K)')}
              data-testid="palette-open"
            >
              <Icon name="command" size={15} />
            </button>
            <button
              type="button"
              className={`btn privacy-pill ${privacyMode ? 'on' : ''}`}
              onClick={() => togglePrivacyMode()}
              title={bi('投屏保护模式 (Ctrl+Shift+P)：锁定保险箱并隐藏个人知识', 'Screen-Share Privacy Mode (Ctrl+Shift+P)')}
              data-testid="privacy-toggle"
            >
              <Icon name="eye" size={14} /> {privacyMode ? bi('投屏中', 'Private') : ''}
            </button>
            <button
              type="button"
              className="btn lang-pill"
              onClick={() => void toggleLocale()}
              title={bi('切换为 English', '切换为简体中文')}
              data-testid="lang-toggle"
            >
              {locale === 'en' ? '中' : 'EN'}
            </button>
            <button className="icon-btn" onClick={() => setModal({ type: 'settings' })} title={bi('设置', 'Settings')} data-testid="settings"><Icon name="gear" size={18} /></button>
          </div>
        </header>

        <div className="main">
          <nav className="sidebar">
            <div className="side-group">
              <SideItem icon="home" label={bi('首页', 'Dashboard')} on={nav.kind === 'home'} onClick={() => go({ kind: 'home' })} testid="nav-home" />
              <SideItem icon="grid" label={bi('工作台', 'Workbench')} on={nav.kind === 'workbench'} onClick={() => go({ kind: 'workbench' })} testid="nav-workbench" />
              <SideItem icon="inbox" label={bi('收件箱', 'Inbox')} count={c.inbox} on={nav.kind === 'inbox'} onClick={() => go({ kind: 'inbox' })} strong testid="nav-inbox" />
              <SideItem icon="folder" label={bi('全部文件', 'All Files')} count={c.all} on={nav.kind === 'all'} onClick={() => go({ kind: 'all' })} testid="nav-all" />
            </div>

            <SideSection
              id="collab"
              label={bi('知识与协作', 'Knowledge & Collab')}
              open={sideOpen.collab}
              onToggle={() => toggleSideSection('collab')}
              count={(state.kb.attention + state.kb.drafts) || state.projects.length}
              badge={(state.kb.attention + state.kb.drafts) > 0}
              action={
                <button
                  type="button"
                  className="link"
                  onClick={(e) => {
                    e.stopPropagation();
                    void newProject();
                  }}
                  data-testid="new-project"
                  title={bi('新建项目', 'New Project')}
                >
                  {bi('+ 新建', '+ New')}
                </button>
              }
            >
              <SideItem icon="board" label={bi('看板', 'Boards')} count={state.projects.length || undefined} on={nav.kind === 'projects' || nav.kind === 'project'} onClick={openProjectsNav} testid="nav-projects" />
              {(state.projects.length > 0 || state.archivedProjects > 0) && (
                <div className="side-sub-list" data-testid="side-projects">
                  {state.projects.map((p) => (
                    <div key={p.id} {...dropOn(p.id)} className={dropProject === p.id ? 'drop-hot' : ''}>
                      <SideItem icon="board" label={p.name} count={p.fileCount} on={nav.kind === 'project' && nav.id === p.id} onClick={() => go({ kind: 'project', id: p.id })} title={bi(`${p.name}${p.description ? `\n${p.description}` : ''}\n可以把文件拖到这里加进项目`, `${p.name}${p.description ? `\n${p.description}` : ''}\nDrop files here to add to project`)} testid="nav-project" />
                    </div>
                  ))}
                  {state.archivedProjects > 0 && <button className="side-more" onClick={() => setShowArchived(!showArchived)} data-testid="show-archived">{showArchived ? bi('收起', 'Collapse') : bi('已归档', 'Archived')} ({state.archivedProjects})</button>}
                  {showArchived && archived.map((p) => (
                    <SideItem key={p.id} icon="archive" label={p.name} on={nav.kind === 'project' && nav.id === p.id} onClick={() => go({ kind: 'project', id: p.id })} tag={bi('归档', 'Archived')} testid="nav-project-archived" />
                  ))}
                </div>
              )}
              <SideItem icon="book" label={bi('知识库', 'Knowledge')} count={state.kb.attention + state.kb.drafts || state.kb.total} badge={state.kb.attention + state.kb.drafts > 0} on={nav.kind === 'knowledge'} onClick={() => openKb()} testid="nav-knowledge" title={state.kb.attention ? bi(`知识库（${state.kb.attention} 条可能过期或出处缺失）`, `Knowledge Base (${state.kb.attention} stale or missing source)`) : bi('知识库', 'Knowledge Base')} />
              <SideItem icon="clock" label={bi('工作日志', 'Work Log')} on={nav.kind === 'worklog'} onClick={() => go({ kind: 'worklog' })} testid="nav-worklog" />
            </SideSection>

            <SideSection
              id="ops"
              label={bi('行政与运营', 'Admin & Ops')}
              open={sideOpen.ops}
              onToggle={() => toggleSideSection('ops')}
              count={(state.admin.openLoanCount + state.admin.lowStockCount + (state.admin.expiringSoonCount ?? 0)) + state.reminderBadge}
              badge={state.admin.lowStockCount > 0 || (state.admin.expiringSoonCount ?? 0) > 0 || state.reminderBadge > 0}
            >
              <SideItem icon="box" label={bi('行政台账', 'Admin Registry')} count={(state.admin.openLoanCount + state.admin.lowStockCount + (state.admin.expiringSoonCount ?? 0)) || undefined} badge={state.admin.lowStockCount > 0 || (state.admin.expiringSoonCount ?? 0) > 0} on={nav.kind === 'admin'} onClick={() => go({ kind: 'admin' })} testid="nav-admin" title={bi('公章软件盖章、物料登记领用、工作手机号及名下社媒账号矩阵', 'In-app seal stamping, supplies ledger, work SIMs & social account matrix')} />
              <SideItem icon="share" label={bi('社媒素材', 'Social Media')} on={nav.kind === 'social'} onClick={() => go({ kind: 'social' })} testid="nav-social" />
              <SideItem icon="bell" label={bi('到期提醒', 'Reminders')} count={state.reminderBadge} badge={state.reminderBadge > 0} on={nav.kind === 'reminders'} onClick={() => go({ kind: 'reminders' })} testid="nav-reminders" />
            </SideSection>

            <SideSection
              id="tools"
              label={bi('整理与工具', 'Rules & Tools')}
              open={sideOpen.tools}
              onToggle={() => toggleSideSection('tools')}
              count={state.queueCount + c.proposals}
              badge={state.queueCount > 0 || c.proposals > 0}
            >
              <SideItem icon="wand" label={bi('自动规则', 'Auto Rules')} count={state.queueCount} badge={state.queueCount > 0} on={nav.kind === 'rules'} onClick={() => go({ kind: 'rules' })} testid="nav-rules" />
              <SideItem icon="layers" label={bi('版本建议', 'Versions')} count={c.proposals} on={nav.kind === 'versions'} onClick={() => go({ kind: 'versions' })} badge={c.proposals > 0} testid="nav-versions" />
              <SideItem icon="dup" label={bi('查重', 'Duplicates')} count={c.dupes} on={nav.kind === 'dupes'} onClick={() => go({ kind: 'dupes' })} />
              <SideItem icon="history" label={bi('整理记录', 'History')} on={nav.kind === 'batches'} onClick={() => go({ kind: 'batches' })} testid="nav-batches" />
              {!privacyMode && <SideItem icon="lock" label={bi('密码保险箱', 'Vault')} on={nav.kind === 'vault'} onClick={() => go({ kind: 'vault' })} testid="nav-vault" />}
            </SideSection>

            <SideSection
              id="unfinished"
              label={bi('未整理完', 'Unfinished')}
              open={sideOpen.unfinished}
              onToggle={() => toggleSideSection('unfinished')}
              count={Object.values(c.unfinished).reduce((a, b) => a + b, 0)}
            >
              {(Object.keys(UNFINISHED_LABEL) as UnfinishedKind[]).map((k) => (
                <SideItem key={k} icon="check" label={displayUnfinished(k, locale)} count={c.unfinished[k]} on={nav.kind === 'unfinished' && nav.value === k} onClick={() => go({ kind: 'unfinished', value: k })} testid={`nav-unfinished-${k}`} />
              ))}
            </SideSection>

            <SideSection
              id="categories"
              label={bi('文件分类', 'Categories')}
              open={sideOpen.categories}
              onToggle={() => toggleSideSection('categories')}
              count={state.categories.length}
            >
              {state.categories.map((cat) => (
                <SideItem key={cat} dot={catColor(cat)} label={displayCategory(cat, locale)} count={c.categories[cat] ?? 0} on={nav.kind === 'category' && nav.value === cat} onClick={() => go({ kind: 'category', value: cat })} />
              ))}
              {c.uncategorized > 0 && <SideItem dot="var(--cat-none)" label={bi('未分类', 'Uncategorized')} count={c.uncategorized} on={nav.kind === 'uncategorized'} onClick={() => go({ kind: 'uncategorized' })} />}
            </SideSection>

            <SideSection
              id="folders"
              label={bi('文件夹与收藏', 'Folders & Saved')}
              open={sideOpen.folders}
              onToggle={() => toggleSideSection('folders')}
              count={state.roots.length}
            >
              <SideItem icon="star" label={bi('收藏', 'Favorites')} count={c.favorites} on={nav.kind === 'favorites'} onClick={() => go({ kind: 'favorites' })} />
              <SideItem icon="clock" label={bi('最近使用', 'Recent')} count={c.recent} on={nav.kind === 'recent'} onClick={() => go({ kind: 'recent' })} />
              {state.smartFolders.map((s) => (
                <SideItem key={s.id} icon="smart" label={s.name} on={nav.kind === 'smart' && nav.id === s.id} onClick={() => go({ kind: 'smart', id: s.id })}
                  onRemove={async () => { await api.deleteSmartFolder(s.id); if (nav.kind === 'smart' && nav.id === s.id) go({ kind: 'all' }); await loadState(); }} />
              ))}
              {state.roots.map((r) => (
                <SideItem key={r.id} icon={r.online ? 'folder' : 'offline'} label={r.label} count={r.fileCount} on={nav.kind === 'root' && nav.id === r.id} onClick={() => go({ kind: 'root', id: r.id })}
                  tag={!r.online ? bi('离线', 'Offline') : r.mode === 'managed' ? bi('托管', 'Managed') : bi('只读', 'Read-only')} tagClass={!r.online ? 'off' : r.mode} title={`${r.path}${r.online ? '' : bi('\n（当前未连接，索引和缩略图仍可查看）', '\n(Disconnected — cached index and thumbnails remain browsable)')}`} />
              ))}
              {!state.roots.length && <button className="side-add" onClick={() => setModal({ type: 'add' })}><Icon name="folderPlus" size={14} /> {bi('关联第一个文件夹', 'Link First Folder')}</button>}
            </SideSection>
          </nav>

          <section className="content">
            {isFileView ? (
              <>
                <div className="content-head">
                  <div className="title-row">
                    <h1>{navTitle(nav, state, locale)}</h1>
                    <span className="count">{loading ? '…' : bi(`${rows.length} 个文件`, `${rows.length} files`)}</span>
                    <div className="spacer" />
                    {(nav.kind === 'inbox' || nav.kind === 'uncategorized') && rows.length > 0 && (
                      <button
                        className="btn btn-sm"
                        data-testid="inbox-ai-analyze"
                        onClick={() => setModal({ type: 'fileai', ids: (ids.length ? ids : rows.slice(0, 30).map((r) => r.id)) })}
                      >
                        <Icon name="wand" size={14} /> {ids.length ? bi(`AI 分析所选 ${ids.length} 个`, `AI Analyze (${ids.length})`) : bi('AI 分析当前文件', 'AI Analyze')}
                      </button>
                    )}
                    {nav.kind === 'inbox' && rows.length > 0 && (
                      <>
                        <button className="btn btn-sm" data-testid="accept-all" onClick={() => attempt(async () => { const n = await api.acceptSuggestedCategory((ids.length ? ids : rows.map((r) => r.id))); await api.acceptSuggestions(ids.length ? ids : rows.map((r) => r.id)); toast(bi(`已接受 ${n} 个文件的建议类别和字段`, `Accepted suggestions for ${n} file(s)`), 'ok'); await refreshAll(); })}>
                          <Icon name="check" size={14} /> {ids.length ? bi(`接受所选 ${ids.length} 个的建议`, `Accept Selected (${ids.length})`) : bi('全部接受建议', 'Accept All Suggestions')}
                        </button>
                      </>
                    )}
                    <div className="seg">
                      <button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')} title={bi('缩略图', 'Grid')}><Icon name="grid" size={15} /></button>
                      <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} title={bi('列表（含自定义字段列）', 'List (with custom fields)')}><Icon name="list" size={15} /></button>
                    </div>
                  </div>
                  {nav.kind === 'inbox' && <div className="hint">{bi('待确认类别或补全字段 · 点建议可一键确认', 'Needs category or required fields · Click suggestion to confirm')}</div>}
                  <div className="filters">
                    <select className="input input-sm" value={filters.kind} onChange={(e) => setFilters({ ...filters, kind: e.target.value })}>
                      <option value="">{bi('全部类型', 'All Types')}</option>
                      {Object.entries(state.kindLabels).map(([k, v]) => <option key={k} value={k}>{displayKind(k, v, locale)}</option>)}
                    </select>
                    <span className="filter-label">{bi('日期', 'Date')}</span>
                    <input className="input input-sm" type="date" value={filters.dateFrom} onChange={(e) => setFilters({ ...filters, dateFrom: e.target.value })} />
                    <span className="muted">{bi('至', 'to')}</span>
                    <input className="input input-sm" type="date" value={filters.dateTo} onChange={(e) => setFilters({ ...filters, dateTo: e.target.value })} />
                    <select className="input input-sm" value="" onChange={(e) => e.target.value && setFilters({ ...filters, tags: [...new Set([...filters.tags, e.target.value])] })}>
                      <option value="">{bi('按标签…', 'By tag…')}</option>
                      {state.tags.map((t) => <option key={t.id} value={t.name}>{'\u3000'.repeat(t.depth)}{t.name} ({t.total})</option>)}
                    </select>
                    <select className="input input-sm" value={fieldDraft.fieldId} onChange={(e) => setFieldDraft({ ...fieldDraft, fieldId: Number(e.target.value) })}>
                      <option value={0}>{bi('按字段…', 'By field…')}</option>
                      {state.fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </select>
                    {fieldDraft.fieldId > 0 && (
                      <>
                        <select className="input input-sm" value={fieldDraft.op} onChange={(e) => setFieldDraft({ ...fieldDraft, op: e.target.value })}>
                          {Object.keys(OP_LABEL).map((k) => <option key={k} value={k}>{displayOp(k, locale)}</option>)}
                        </select>
                        {!['empty', 'notempty'].includes(fieldDraft.op) && (
                          <FieldValuePick field={state.fields.find((f) => f.id === fieldDraft.fieldId)!} value={fieldDraft.value} onChange={(v) => setFieldDraft({ ...fieldDraft, value: v })} />
                        )}
                        <button className="btn btn-sm" onClick={() => { setFilters({ ...filters, fieldFilters: [...filters.fieldFilters, { fieldId: fieldDraft.fieldId, op: fieldDraft.op as any, value: fieldDraft.value }] }); setFieldDraft({ fieldId: 0, op: 'eq', value: '' }); }}>{bi('添加', 'Add')}</button>
                      </>
                    )}
                    <div className="spacer" />
                    <label className="checkbox small"><input type="checkbox" checked={filters.allVersions} onChange={(e) => setFilters({ ...filters, allVersions: e.target.checked })} /> {bi('显示历史版本', 'Show history versions')}</label>
                    <select className="input input-sm" value={filters.sort} onChange={(e) => setFilters({ ...filters, sort: e.target.value as Filters['sort'] })}>
                      <option value="mtime_desc">{bi('最新修改', 'Newest Modified')}</option>
                      <option value="mtime_asc">{bi('最早修改', 'Oldest Modified')}</option>
                      <option value="added_desc">{bi('最近收录', 'Recently Added')}</option>
                      <option value="name_asc">{bi('名称', 'Name A–Z')}</option>
                      <option value="size_desc">{bi('最大', 'Largest Size')}</option>
                    </select>
                    <button className="btn btn-sm" onClick={saveSmart} title={bi('把当前的搜索和筛选存起来', 'Save current search and filters as Smart Folder')}><Icon name="smart" size={14} /> {bi('存为智能文件夹', 'Save Smart Folder')}</button>
                  </div>
                  {(filters.tags.length > 0 || filters.fieldFilters.length > 0) && (
                    <div className="active-filters">
                      {filters.tags.map((t) => (
                        <span className="chip" key={t}>{bi(`标签：${t}`, `Tag: ${t}`)}<button className="chip-x" onClick={() => setFilters({ ...filters, tags: filters.tags.filter((x) => x !== t) })}>×</button></span>
                      ))}
                      {filters.fieldFilters.map((ff, i) => (
                        <span className="chip" key={i}>
                          {state.fields.find((f) => f.id === ff.fieldId)?.name} {displayOp(ff.op, locale)} {ff.value}
                          <button className="chip-x" onClick={() => setFilters({ ...filters, fieldFilters: filters.fieldFilters.filter((_, j) => j !== i) })}>×</button>
                        </span>
                      ))}
                      <button className="link" onClick={() => setFilters({ ...filters, tags: [], fieldFilters: [] })}>{bi('清除', 'Clear')}</button>
                    </div>
                  )}
                </div>
                {batchIds.length > 1 && (
                  <div className="batchbar" data-testid="batchbar">
                    <b>{bi(`已选 ${batchIds.length} 个`, `${batchIds.length} selected`)}</b>
                    <select className="input input-sm" value="" onChange={(e) => e.target.value && attempt(async () => { await api.setCategory(batchIds, e.target.value === '__none' ? null : e.target.value); await refreshAll(); }, bi('已设置类别', 'Category updated'))}>
                      <option value="">{bi('设为类别…', 'Set Category…')}</option>
                      {state.categories.map((cat) => <option key={cat} value={cat}>{displayCategory(cat, locale)}</option>)}
                      <option value="__none">{bi('未分类（回收件箱）', 'Uncategorized (back to Inbox)')}</option>
                    </select>
                    <button className="btn btn-sm" onClick={() => attempt(async () => { await api.acceptSuggestedCategory(batchIds); await api.acceptSuggestions(batchIds); await refreshAll(); }, bi('已接受建议', 'Suggestions accepted'))}>{bi('接受建议', 'Accept Suggestions')}</button>
                    <button className="btn btn-sm" onClick={async () => { const t = await promptDialog(bi(`给 ${batchIds.length} 个文件打标签`, `Tag ${batchIds.length} Files`), bi('标签（多个用逗号或空格分开）', 'Tags (comma or space separated)')); if (t) await attempt(async () => { await api.addTags(batchIds, t.split(/[,，\s]+/)); await refreshAll(); }, bi('已打标签', 'Tagged')); }} data-testid="batch-tag"><Icon name="tag" size={14} /> {bi('打标签', 'Tag')}</button>
                    <button className="btn btn-sm" onClick={() => setModal({ type: 'batchField' })}>{bi('填字段', 'Set Fields')}</button>
                    <button className="btn btn-sm" onClick={() => attempt(async () => { await api.setFavorite(batchIds, true); await refreshAll(); }, bi('已收藏', 'Favorited'))}><Icon name="star" size={14} /> {bi('收藏', 'Favorite')}</button>
                    <button className="btn btn-sm" onClick={() => attempt(async () => { await api.createVersionGroup(batchIds); await refreshAll(); }, bi('已组成版本组（最新修改的为当前版）', 'Grouped versions (newest set as current)'))}><Icon name="layers" size={14} /> {bi('组成版本组', 'Group Versions')}</button>
                    <button className="btn btn-sm" onClick={(e) => openContextMenu(e, addToProjectItems(state, batchIds, () => void refreshAll(), (pid) => go({ kind: 'project', id: pid })))} data-testid="batch-add-project"><Icon name="board" size={14} /> {bi('加到项目', 'Add to Project')}</button>
                    <button className="btn btn-sm" onClick={() => setModal({ type: 'fileai', ids: batchIds })} data-testid="batch-ai-analyze"><Icon name="wand" size={14} /> {bi('AI 分析文件', 'AI Analyze')}</button>
                    <div className="spacer" />
                    <button className="btn btn-sm btn-ghost" onClick={() => setSelected(new Set())}>{bi('取消选择', 'Clear Selection')}</button>
                  </div>
                )}
                {projectHits.length > 0 && (
                  <div className="project-hits" data-testid="project-hits">
                    <span className="muted small">{bi('项目里也找到：', 'Also matched in projects:')}</span>
                    {projectHits.slice(0, 6).map((h) => (
                      <button key={h.id} className="project-hit" onClick={() => go({ kind: 'project', id: h.id })} title={h.snippet} data-testid="project-hit">
                        <Icon name="board" size={13} /> <b>{h.name}</b>{h.status === 'archived' && <span className="mini-badge off">{bi('已归档', 'Archived')}</span>}
                        <span className="muted small"> ({h.where.join(', ')}){h.snippet ? ` ${h.snippet}` : ''}</span>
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
            ) : nav.kind === 'workbench' ? (
              <WorkbenchView state={state} onGo={onWorkbenchGo} onNewProject={() => void newProject()} onOpenSealStudio={() => setModal({ type: 'seal' })} privacyMode={privacyMode} />
            ) : nav.kind === 'worklog' ? (
              <WorkLogView state={state} dataVersion={dataVersion} onSelectFile={(id) => setFocusId(id)} onJumpToFile={jumpToFile} />
            ) : nav.kind === 'reminders' ? (
              <RemindersView dataVersion={dataVersion} onSelect={(id) => setFocusId(id)} onChanged={refreshAll} />
            ) : nav.kind === 'rules' ? (
              <RulesView state={state} dataVersion={dataVersion} onChanged={refreshAll} onSelect={(id) => setFocusId(id)} onOrganizeQueue={() => setModal({ type: 'organize', fromQueue: true })} />
            ) : nav.kind === 'social' ? (
              <SocialView state={state} dataVersion={dataVersion} onSelect={(id) => setFocusId(id)} onChanged={refreshAll} />
            ) : nav.kind === 'admin' ? (
              <AdminView state={state} dataVersion={dataVersion} onSelectFile={(id) => setFocusId(id)} onOpenSocial={() => go({ kind: 'social' })} onOpenVault={() => privacyMode ? toast(bi('投屏保护开启期间已隐藏密码库', 'Vault disabled during Privacy Mode'), 'info') : go({ kind: 'vault' })} onOpenSealStudio={(sealId) => setModal({ type: 'seal', sealId })} onChanged={refreshAll} />
            ) : nav.kind === 'projects' ? (
              <div className="page" data-testid="projects-empty">
                <div className="title-row">
                  <h1>{bi('看板', 'Boards')}</h1>
                  <div className="spacer" />
                  <button className="btn btn-primary" onClick={() => newProject()} data-testid="projects-hub-new"><Icon name="plus" size={14} /> {bi('新建项目', 'New Project')}</button>
                </div>
                <div className="empty-state">
                  <Icon name="board" size={32} />
                  <h3>{bi('把这个项目的材料放到画布上', 'Drop project assets onto this canvas')}</h3>
                  <p>{bi('为每个订单、展会或客户建一个画布，把相关文件、便签和知识摆在一起、连线理清，随时导出 Word。', 'Organize files, sticky notes, and knowledge cards for orders, events, or clients on a freeform canvas, and export to Word anytime.')}</p>
                  <button className="btn btn-primary" onClick={() => newProject()}>{bi('新建第一个项目', 'Create First Project')}</button>
                </div>
              </div>
            ) : nav.kind === 'project' ? (
              <ProjectView key={nav.id} projectId={nav.id} state={state} dataVersion={dataVersion} onChanged={() => void loadState()} onSelect={(id) => setFocusId(id)} onDeleted={() => { go({ kind: 'home' }); void refreshAll(); }} highlightItem={nav.item} kb={boardKb} />
            ) : nav.kind === 'knowledge' ? (
              <KnowledgeView state={state} dataVersion={dataVersion} focus={kbFocus} onChanged={refreshAll} act={kbAct} privacyMode={privacyMode} onExitPrivacy={() => togglePrivacyMode(false)} />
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
          {privacyMode && <span className="mini-badge off" data-testid="status-privacy">{bi('投屏保护中', 'PRIVATE')}</span>}
          <span>{bi(`${state.roots.length} 个文件夹 · ${c.all} 个文件 · 收件箱 ${c.inbox}`, `${state.roots.length} folders · ${c.all} files · Inbox ${c.inbox}`)}</span>
          <span>{managedCount ? bi(`托管 ${managedCount}`, `${managedCount} managed`) : bi('暂无托管目录', 'No managed dirs')}</span>
          <span className="spacer" />
          <span className="muted">{bi('Ctrl+K 命令 · Ctrl+F 搜索 · 空格 预览', 'Ctrl+K Palette · Ctrl+F Search · Space Quick Look')}</span>
        </footer>

        {modal?.type === 'settings' && <SettingsModal state={state} initialTab={modal.tab} onClose={() => setModal(null)} onChanged={refreshAll} privacyMode={privacyMode} onTogglePrivacy={togglePrivacyMode} />}
        {paletteOpen && (
          <CommandPalette
            onClose={() => setPaletteOpen(false)}
            actions={[
              { id: 'go-home', group: bi('页面导航', 'Navigation'), icon: 'home', label: bi('首页看板', 'Dashboard'), keywords: '首页 dashboard home', run: () => go({ kind: 'home' }) },
              { id: 'go-workbench', group: bi('页面导航', 'Navigation'), icon: 'grid', label: bi('工作台总览', 'Workbench Overview'), keywords: '工作台 workbench overview modules', run: () => go({ kind: 'workbench' }) },
              { id: 'go-inbox', group: bi('页面导航', 'Navigation'), icon: 'inbox', label: bi('收件箱', 'Inbox'), hint: bi(`${c.inbox} 待理`, `${c.inbox} pending`), keywords: '收件箱 inbox triage', run: () => go({ kind: 'inbox' }) },
              { id: 'go-all', group: bi('页面导航', 'Navigation'), icon: 'folder', label: bi('全部文件', 'All Files'), hint: bi(`${c.all} 个`, `${c.all}`), keywords: '全部文件 all files library', run: () => go({ kind: 'all' }) },
              { id: 'go-kb', group: bi('页面导航', 'Navigation'), icon: 'book', label: bi('知识库', 'Knowledge Base'), hint: `${state.kb.total}`, keywords: '知识库 knowledge wiki qa', run: () => openKb() },
              { id: 'go-worklog', group: bi('页面导航', 'Navigation'), icon: 'clock', label: bi('工作日志', 'Work Log'), keywords: '工作日志 worklog report', run: () => go({ kind: 'worklog' }) },
              { id: 'go-admin', group: bi('页面导航', 'Navigation'), icon: 'box', label: bi('行政台账', 'Admin Registry'), keywords: '行政 物料 手机 社媒 admin supplies phone', run: () => go({ kind: 'admin' }) },
              { id: 'open-seal', group: bi('页面导航', 'Navigation'), icon: 'review', label: bi('软件内盖章工作室', 'In-App Seal Studio'), keywords: '公章 盖章 seal stamp pdf', run: () => setModal({ type: 'seal' }) },
              { id: 'go-social', group: bi('页面导航', 'Navigation'), icon: 'share', label: bi('社媒素材', 'Social Media'), keywords: '社媒 social media publish', run: () => go({ kind: 'social' }) },
              { id: 'go-reminders', group: bi('页面导航', 'Navigation'), icon: 'bell', label: bi('到期提醒', 'Expiry Reminders'), keywords: '提醒 到期 reminders expire', run: () => go({ kind: 'reminders' }) },
              { id: 'go-rules', group: bi('页面导航', 'Navigation'), icon: 'wand', label: bi('自动规则', 'Auto Rules'), keywords: '规则 auto rules', run: () => go({ kind: 'rules' }) },
              { id: 'go-versions', group: bi('页面导航', 'Navigation'), icon: 'layers', label: bi('版本建议', 'Version Groups'), keywords: '版本 versions', run: () => go({ kind: 'versions' }) },
              { id: 'go-dupes', group: bi('页面导航', 'Navigation'), icon: 'dup', label: bi('查重', 'Duplicates'), keywords: '查重 duplicates dedup', run: () => go({ kind: 'dupes' }) },
              ...(!privacyMode ? [{ id: 'go-vault', group: bi('页面导航', 'Navigation'), icon: 'lock', label: bi('密码保险箱', 'Password Vault'), keywords: '密码 保险箱 vault keepass password', run: () => go({ kind: 'vault' }) } satisfies PaletteAction] : []),
              ...state.projects.map((p): PaletteAction => ({
                id: `proj-${p.id}`,
                group: bi('项目看板', 'Projects'),
                icon: 'board',
                label: p.name,
                hint: bi(`${p.fileCount} 文件`, `${p.fileCount} files`),
                keywords: `项目 看板 project board ${p.name} ${p.description ?? ''}`,
                run: () => go({ kind: 'project', id: p.id }),
              })),
              ...state.roots.map((r): PaletteAction => ({
                id: `root-${r.id}`,
                group: bi('文件夹', 'Folders'),
                icon: r.online ? 'folder' : 'offline',
                label: r.label,
                hint: r.path,
                keywords: `文件夹 folder ${r.label} ${r.path}`,
                run: () => go({ kind: 'root', id: r.id }),
              })),
              { id: 'act-privacy', group: bi('快捷操作', 'Quick Actions'), icon: 'eye', label: privacyMode ? bi('退出投屏保护模式', 'Exit Privacy Mode') : bi('开启投屏保护模式', 'Enable Privacy Mode'), shortcut: 'Ctrl+Shift+P', keywords: '投屏 隐私 隐藏 privacy screen share', run: () => togglePrivacyMode() },
              { id: 'act-lang', group: bi('快捷操作', 'Quick Actions'), icon: 'gear', label: bi('切换界面语言 (中/EN)', 'Switch Language (ZH/EN)'), keywords: '语言 中英文 language english chinese locale', run: () => void toggleLocale() },
              { id: 'act-rescan', group: bi('快捷操作', 'Quick Actions'), icon: 'refresh', label: bi('立即扫描所有文件夹', 'Rescan All Folders'), keywords: '扫描 刷新 scan refresh', run: () => void attempt(() => api.rescan(), bi('扫描完成', 'Scan complete')).then(refreshAll) },
              { id: 'act-organize', group: bi('快捷操作', 'Quick Actions'), icon: 'wand', label: bi('打开自动整理', 'Open Auto Organize'), keywords: '整理 organize', run: () => setModal({ type: 'organize' }) },
              { id: 'act-backup', group: bi('快捷操作', 'Quick Actions'), icon: 'history', label: bi('立即备份数据库', 'Backup Database Now'), keywords: '备份 backup', run: () => void attempt(() => api.backupNow(), bi('已备份', 'Backup created')).then(refreshAll) },
              { id: 'act-settings', group: bi('快捷操作', 'Quick Actions'), icon: 'gear', label: bi('打开设置', 'Open Settings'), keywords: '设置 settings preferences', run: () => setModal({ type: 'settings' }) },
              ...THEME_IDS.map((t): PaletteAction => ({
                id: `theme-${t}`,
                group: bi('界面主题', 'Themes'),
                icon: 'grid',
                label: `${bi('切换主题：', 'Switch Theme: ')}${themeDisplayLabel(t, locale)}`,
                keywords: `主题 theme ${t} ${themeDisplayLabel(t, 'zh')} ${themeDisplayLabel(t, 'en')}`,
                run: () => void (async () => {
                  applyTheme(t);
                  await attempt(() => api.saveConfig({ theme: t }), bi(`已切换为「${themeDisplayLabel(t, locale)}」`, `Switched theme to ${themeDisplayLabel(t, locale)}`));
                  await refreshAll();
                })(),
              })),
            ]}
          />
        )}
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
          <QuickLook f={rows.find((r) => r.id === qlId)!} onClose={() => setQlId(null)} onStamp={(file) => { setQlId(null); setModal({ type: 'seal', file }); }} onStep={(d) => {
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
          if (init.stay) { if (!init.onSaved) toast(bi('已加入知识库', 'Added to Knowledge Base'), 'ok'); } else if (e.status === 'active') openKb({ entryId: e.id });
        }} />}
        {kbDraft && <AiDraftModal init={kbDraft} state={state} onClose={() => setKbDraft(null)} onDone={() => { void refreshAll(); openKb({ tab: 'drafts' }); }} onSettings={() => { setKbDraft(null); kbAct.settings(); }} />}
        <datalist id="tag-list">{state.tags.flatMap((t) => [t.name, ...t.aliases]).map((n) => <option key={n} value={n} />)}</datalist>
        <ContextMenuHost />
        <ConfirmHost />
        <PromptHost />
        <Toasts />
      </div>
    </LocaleProvider>
  );
}

function FieldValuePick({ field, value, onChange }: { field: FieldDef; value: string; onChange: (v: string) => void }) {
  if (field.type === 'select' || field.type === 'multiselect') {
    return (
      <select className="input input-sm" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{biText('选择…', 'Select…')}</option>
        {field.options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  if (field.type === 'bool') {
    return (
      <select className="input input-sm" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{biText('选择…', 'Select…')}</option>
        <option value="是">{biText('是', 'Yes')}</option>
        <option value="否">{biText('否', 'No')}</option>
      </select>
    );
  }
  return <input className="input input-sm" style={{ width: 120 }} type={field.type === 'date' ? 'date' : 'text'} value={value} onChange={(e) => onChange(e.target.value)} placeholder={biText('值', 'Value')} />;
}

function SideSection({
  id,
  label,
  open,
  onToggle,
  count,
  badge,
  action,
  children,
}: {
  id: SideSectionKey;
  label: string;
  open: boolean;
  onToggle: () => void;
  count?: number;
  badge?: boolean;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        className={`side-title side-toggle ${open ? 'open' : ''}`}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle();
          }
        }}
        data-testid={`side-toggle-${id}`}
      >
        <span className="side-chev" aria-hidden>{open ? '▾' : '▸'}</span>
        {label}
        {(action || (!open && count !== undefined && count > 0)) && (
          <span className="side-toggle-end">
            {action}
            {!open && count !== undefined && count > 0 && (
              <span className={`side-sec-count ${badge ? 'badge' : ''}`}>{count}</span>
            )}
          </span>
        )}
      </div>
      {open && <div className="side-group">{children}</div>}
    </>
  );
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
        <button className="side-x" title={biText('删除这个智能文件夹', 'Delete Smart Folder')} onClick={(e) => { e.stopPropagation(); onRemove(); }}>×</button>
      )}
    </div>
  );
}

function EmptyState({ nav, state, filtered, onAdd, onOnboarding }: { nav: Nav; state: AppState; filtered: boolean; onAdd: () => void; onOnboarding: () => void }) {
  const { bi } = useLocale();
  if (!state.roots.length) {
    return (
      <div className="empty-state big">
        <div className="empty-logo">{bi('文', 'B')}</div>
        <h2>{bi('欢迎使用文枢 · Bureau', 'Welcome to Bureau')}</h2>
        <p>{bi('先关联一个文件夹：文枢会给里面的文件建索引、生成缩略图、按类别归好，原文件不搬动也不复制。', 'Link a folder to start indexing files, generating thumbnails, and organizing by category without moving originals.')}</p>
        <div className="row gap center">
          <button className="btn btn-primary" onClick={onAdd}><Icon name="folderPlus" size={15} /> {bi('关联文件夹', 'Link Folder')}</button>
          <button className="btn" onClick={onOnboarding} data-testid="onboarding-open"><Icon name="wand" size={15} /> {bi('十分钟快速理好', '10-Min Quick Setup')}</button>
        </div>
        <p className="muted small">{bi('也可以直接把文件夹从资源管理器拖进窗口。', 'Or drag and drop a folder directly from Explorer.')}</p>
      </div>
    );
  }
  if (nav.kind === 'inbox') return <div className="empty-state"><h3>{bi('收件箱是空的', 'Inbox is Empty')}</h3><p>{bi('新收录的文件会先放在这里，等你确认类别。', 'Newly indexed files appear here for category confirmation.')}</p></div>;
  return <div className="empty-state"><p>{filtered ? bi('没有符合条件的文件，换个关键词或清除筛选试试。', 'No matching files. Adjust keywords or clear filters.') : bi('这里还没有文件。', 'No files here yet.')}</p></div>;
}

/** A knowledge entry shown over the current page (a click on a knowledge card on a canvas): the same detail view as in the knowledge base. */
function KbPeek({ id, dataVersion, act, onChanged, onClose, onOpenInKb }: { id: number; dataVersion: number; act: React.ComponentProps<typeof EntryView>['act']; onChanged: () => void; onClose: () => void; onOpenInKb: () => void }) {
  const { bi } = useLocale();
  const [e, setE] = useState<KbEntry | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void api.kbGet(id).then((x) => live && setE(x), () => live && setE(null));
    return () => { live = false; };
  }, [id, dataVersion]);
  return (
    <Modal title={<><Icon name="book" /> {bi('知识', 'Knowledge')}</>} onClose={onClose} width={720} className="kb-peek"
      footer={<><span className="spacer" /><button className="btn" onClick={onClose}>{bi('关闭', 'Close')}</button>{e && <button className="btn btn-primary" onClick={onOpenInKb} data-testid="kb-peek-open">{bi('在知识库中打开', 'Open in Knowledge Base')}</button>}</>}>
      <div data-testid="kb-peek">
        {e === undefined ? <div className="muted">{bi('加载中…', 'Loading…')}</div> : e === null ? <div className="muted">{bi('这条知识已经从知识库删除了。', 'This knowledge entry has been deleted.')}</div> : <EntryView e={e} act={act} dataVersion={dataVersion} onChanged={() => { onChanged(); }} />}
      </div>
    </Modal>
  );
}
