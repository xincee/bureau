import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { fmtDate, fmtSize, type AppState, type FileRow, type KbEntry } from './api';
import { applyLocale, biText, displayCategory, initialLocale, normalizeLocale, type Locale } from './i18n';
import { applyTheme, initialTheme, type ThemeId } from './theme';
import { Icon } from './ui';

type QuickItem =
  | { kind: 'file'; key: string; file: FileRow }
  | { kind: 'kb'; key: string; entry: KbEntry };

interface QuickSearchRes {
  files: FileRow[];
  kb: KbEntry[];
}

async function callSuku<T = any>(method: string, ...args: unknown[]): Promise<T> {
  try {
    return await window.suku.call(method, ...args);
  } catch (e: any) {
    const msg = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    throw new Error(msg);
  }
}

function QuickSearchApp() {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<QuickSearchRes>({ files: [], kb: [] });
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shortcutHint, setShortcutHint] = useState('Alt+Space');
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const seqRef = useRef(0);

  const bi = useCallback((zh: string, en: string) => biText(zh, en, locale), [locale]);

  const runSearch = useCallback(async (keyword: string) => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await callSuku<QuickSearchRes>('quickSearch', keyword);
      if (seq !== seqRef.current) return;
      setRes({ files: data?.files ?? [], kb: data?.kb ?? [] });
      setActive(0);
    } catch (e: any) {
      if (seq !== seqRef.current) return;
      setError(e?.message ?? String(e));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const syncState = (st: AppState | null | undefined) => {
      const cfg = st?.config as (AppState['config'] & { quickSearchShortcut?: string }) | undefined;
      if (cfg?.theme) applyTheme(cfg.theme);
      if (cfg?.locale) {
        const l = normalizeLocale(cfg.locale);
        applyLocale(l);
        setLocaleState(l);
      }
      if (cfg?.quickSearchShortcut) setShortcutHint(cfg.quickSearchShortcut);
    };
    void callSuku<AppState>('getState').then(syncState).catch(() => undefined);
    void runSearch('');
    return window.suku.on((evt: any) => {
      if (evt?.type === 'theme-changed' && evt.theme) {
        applyTheme(evt.theme as ThemeId);
      }
      if (evt?.type === 'locale-changed' && evt.locale) {
        const l = normalizeLocale(evt.locale);
        applyLocale(l);
        setLocaleState(l);
      }
      if (evt?.type === 'quick-search-opened') {
        if (evt.theme) applyTheme(evt.theme as ThemeId);
        if (evt.locale) {
          const l = normalizeLocale(evt.locale);
          applyLocale(l);
          setLocaleState(l);
        }
        setError(null);
        setTimeout(() => {
          inputRef.current?.focus();
          inputRef.current?.select();
        }, 10);
        void callSuku<AppState>('getState').then(syncState).catch(() => undefined);
        void runSearch(inputRef.current?.value ?? '');
      }
    });
  }, [runSearch]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void runSearch(q);
    }, q.trim() ? 90 : 0);
    return () => clearTimeout(timer);
  }, [q, runSearch]);

  const items: QuickItem[] = useMemo(() => {
    const out: QuickItem[] = [];
    for (const file of res.files) out.push({ kind: 'file', key: `f:${file.id}`, file });
    for (const entry of res.kb) out.push({ kind: 'kb', key: `k:${entry.id}`, entry });
    return out;
  }, [res]);

  useEffect(() => {
    if (active >= items.length && items.length > 0) setActive(items.length - 1);
  }, [items.length, active]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('.v5-quick-item.on');
    el?.scrollIntoView({ block: 'nearest' });
  }, [active, items]);

  const hide = useCallback(() => {
    void callSuku('quickSearchHide').catch(() => undefined);
  }, []);

  const activateItem = useCallback(async (item: QuickItem, inApp = false) => {
    setError(null);
    try {
      if (item.kind === 'file') {
        if (inApp) {
          await callSuku('quickSearchOpenFileInApp', item.file.id, item.file.name);
        } else {
          await callSuku('openFile', item.file.id);
          await callSuku('quickSearchHide');
        }
      } else {
        await callSuku('quickSearchOpenKb', item.entry.id);
      }
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      hide();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (items.length) setActive((prev) => (prev + 1) % items.length);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length) setActive((prev) => (prev - 1 + items.length) % items.length);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const target = items[active];
      if (target) void activateItem(target, e.shiftKey);
    }
  };

  const fileItems = items.filter((i): i is Extract<QuickItem, { kind: 'file' }> => i.kind === 'file');
  const kbItems = items.filter((i): i is Extract<QuickItem, { kind: 'kb' }> => i.kind === 'kb');

  return (
    <div className="v5-quick-shell" onKeyDown={onKeyDown} data-testid="quick-search">
      <div className="v5-quick-input-row">
        <Icon name="search" size={18} />
        <input
          ref={inputRef}
          className="v5-quick-input"
          placeholder={bi('搜索文件、标签、文档文字或知识库…', 'Search files, tags, document text, or knowledge base…')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoFocus
          data-testid="quick-search-input"
        />
        {q && (
          <button type="button" className="icon-btn" onClick={() => { setQ(''); inputRef.current?.focus(); }} title={bi('清空', 'Clear')}>
            <Icon name="x" size={14} />
          </button>
        )}
        <span className="v5-kbd">Esc</span>
      </div>

      {error && <div className="notice warn" style={{ margin: '8px 12px 0' }} data-testid="quick-search-error">{error}</div>}

      <div className="v5-quick-results" ref={listRef} data-testid="quick-search-results">
        {!items.length && (
          <div className="v5-quick-empty">
            {loading
              ? bi('正在搜索…', 'Searching…')
              : q.trim()
                ? bi('没有找到匹配的文件或知识条目，换个关键词试试。', 'No matching files or knowledge entries found.')
                : bi('输入关键词搜文件或知识库；最近文件和知识会列在这里。', 'Type keywords to search files and Knowledge Base; recent items appear below.')}
          </div>
        )}

        {fileItems.length > 0 && (
          <>
            <div className="v5-quick-group">{q.trim() ? bi(`文件（${fileItems.length}）`, `Files (${fileItems.length})`) : bi('最近 / 新近文件', 'Recent Files')}</div>
            {fileItems.map((it) => {
              const idx = items.indexOf(it);
              const f = it.file;
              return (
                <div
                  key={it.key}
                  className={`v5-quick-item ${idx === active ? 'on' : ''}`}
                  onMouseEnter={() => setActive(idx)}
                  onClick={() => void activateItem(it, false)}
                  data-testid="quick-search-item"
                  data-kind="file"
                >
                  <span className="v5-quick-kind is-file">{bi('文件', 'File')}</span>
                  <div className="v5-quick-main">
                    <div className="v5-quick-title">{f.name}</div>
                    <div className="v5-quick-sub">
                      {f.category ? displayCategory(f.category, locale) : bi('收件箱', 'Inbox')} · {fmtSize(f.size)} · {fmtDate(f.mtime)} · {f.path}
                    </div>
                  </div>
                  <span className="v5-quick-hint">{idx === active ? bi('Enter 打开', 'Enter Open') : ''}</span>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={(e) => { e.stopPropagation(); void activateItem(it, true); }}
                    title={bi('在文枢主窗口中查看详情', 'Reveal in Bureau main window')}
                  >
                    {bi('定位', 'Locate')}
                  </button>
                </div>
              );
            })}
          </>
        )}

        {kbItems.length > 0 && (
          <>
            <div className="v5-quick-group">{q.trim() ? bi(`知识库（${kbItems.length}）`, `Knowledge (${kbItems.length})`) : bi('常用知识', 'Knowledge Entries')}</div>
            {kbItems.map((it) => {
              const idx = items.indexOf(it);
              const entry = it.entry;
              return (
                <div
                  key={it.key}
                  className={`v5-quick-item ${idx === active ? 'on' : ''}`}
                  onMouseEnter={() => setActive(idx)}
                  onClick={() => void activateItem(it, false)}
                  data-testid="quick-search-item"
                  data-kind="kb"
                >
                  <span className="v5-quick-kind is-kb">{bi('知识', 'KB')}</span>
                  <div className="v5-quick-main">
                    <div className="v5-quick-title">{entry.question}</div>
                    <div className="v5-quick-sub">
                      {entry.type || bi('未分类型', 'Uncategorized')} · {bi(`${entry.sources.length} 个出处`, `${entry.sources.length} source(s)`)}{entry.answer ? ` · ${entry.answer.replace(/\s+/g, ' ').slice(0, 48)}` : ''}
                    </div>
                  </div>
                  <span className="v5-quick-hint">{idx === active ? bi('Enter 跳转', 'Enter Open') : ''}</span>
                </div>
              );
            })}
          </>
        )}
      </div>

      <div className="v5-quick-foot">
        <span><span className="v5-kbd">↑</span> <span className="v5-kbd">↓</span> {bi('选择', 'Select')}</span>
        <span><span className="v5-kbd">Enter</span> {bi('打开文件 / 跳转知识', 'Open')}</span>
        <span><span className="v5-kbd">Shift+Enter</span> {bi('文枢中定位', 'Reveal in App')}</span>
        <span className="spacer" />
        <span className="muted">{bi(`${shortcutHint} 呼出 · Esc 隐藏`, `${shortcutHint} Summon · Esc Hide`)}</span>
      </div>
    </div>
  );
}

applyTheme(initialTheme());
applyLocale(initialLocale());
createRoot(document.getElementById('root')!).render(<QuickSearchApp />);
