import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, fmtDate, type AiAnswer, type AppState, type AskResult, type ContextItem, type DraftResult, type DraftScope, type DraftScopeInfo, type FileRow, type KbEntry, type KbListResult, type KbOwner, type KbPrefill, type KbSort, type KbSource, type ReconcileProposal, type SourceDiff } from './api';
import { setDragKb } from './dnd';
import { KB_OWNERS, OWNER_LABEL, UNTYPED_LABEL } from '../core/knowledge';
import { answerPlain, parseAnswer, type MdInline } from '../core/kbmark';
import { attempt, confirmDialog, Icon, Modal, promptDialog, toast } from './ui';
import { useLocale } from './i18n';

export const NOT_FOUND = '资料里没有找到';
export type KbTab = 'entries' | 'ask' | 'drafts';
/** Where the page should go when it is opened from somewhere else (seq changes on every request). */
export interface KbFocus { seq: number; tab?: KbTab; entryId?: number; state?: 'stale' }
export interface KbEditInit {
  entry?: KbEntry; file?: { id: number; name: string }; activate?: boolean;
  /** Content to start from (canvas cards, an AI answer). `from` is shown in the title. */
  prefill?: KbPrefill & { from?: string };
  /** Called with the saved entry (the canvas links its cards to it). */
  onSaved?: (e: KbEntry) => void;
  /** Stay where you are after saving instead of opening the entry in the knowledge base. */
  stay?: boolean;
}
export interface KbDraftInit { scope?: DraftScope; label?: string }

interface KbActions {
  /** Jump to a file in the library. */
  openFile: (id: number, name: string) => void;
  edit: (init: KbEditInit) => void;
  aiDraft: (init: KbDraftInit) => void;
  settings: () => void;
  /** Menu 「放到画布」 for these entries. */
  toProject?: (e: React.MouseEvent, entryIds: number[]) => void;
  /** Open a project canvas (and show one card). */
  openProject?: (projectId: number, itemId?: string) => void;
}

const SORTS: [KbSort, string][] = [['updated_desc', '最近更新'], ['created_desc', '最新创建'], ['created_asc', '最早创建'], ['question_asc', '按问题名称']];

// ------------------------------------------------------------------------------------------------ small pieces

export function OwnerPill({ owner }: { owner: KbOwner }) {
  return <span className={`kb-pill owner-${owner}`}>{OWNER_LABEL[owner]}</span>;
}

export function StateBadges({ e }: { e: KbEntry }) {
  return (
    <>
      {e.stale && <span className="kb-pill warn" data-testid="kb-stale-badge">可能过期</span>}
      {e.missing && <span className="kb-pill danger" data-testid="kb-missing-badge">出处缺失</span>}
    </>
  );
}

/** Text with the search terms marked. */
function Marked({ text, terms }: { text: string; terms: string[] }) {
  const parts = useMemo(() => {
    const low = text.toLowerCase();
    const on = new Array<boolean>(text.length).fill(false);
    for (const t of terms) {
      if (!t) continue;
      let i = low.indexOf(t);
      while (i >= 0) {
        for (let k = i; k < i + t.length; k++) on[k] = true;
        i = low.indexOf(t, i + 1);
      }
    }
    const out: { s: string; hit: boolean }[] = [];
    for (let i = 0; i < text.length; i++) {
      const last = out[out.length - 1];
      if (last && last.hit === on[i]) last.s += text[i];
      else out.push({ s: text[i], hit: on[i] });
    }
    return out;
  }, [text, terms]);
  return <>{parts.map((p, i) => (p.hit ? <mark key={i}>{p.s}</mark> : <React.Fragment key={i}>{p.s}</React.Fragment>))}</>;
}

/** An answer written in the small Markdown subset; [n] opens the n-th source. */
export function Answer({ text, max, onCite, empty = '（还没有写回答）' }: { text: string; max: number; onCite?: (n: number) => void; empty?: string }) {
  const blocks = useMemo(() => parseAnswer(text), [text]);
  if (!blocks.length) return <div className="kb-answer muted">{empty}</div>;
  const inl = (list: MdInline[]) =>
    list.map((x, i) => {
      if (x.t === 'text') return x.bold ? <b key={i}>{x.s}</b> : <React.Fragment key={i}>{x.s}</React.Fragment>;
      const ok = x.n >= 1 && x.n <= max;
      return (
        <button key={i} className={`kb-cite ${ok ? '' : 'bad'}`} disabled={!ok || !onCite} onClick={() => ok && onCite?.(x.n)} title={ok ? `看第 ${x.n} 个出处` : '没有这个编号的出处'} data-testid="kb-cite">
          {x.n}
        </button>
      );
    });
  const out: React.ReactNode[] = [];
  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i];
    if (b.type === 'li' || b.type === 'oli') {
      const kind = b.type;
      const items: typeof blocks = [];
      while (i < blocks.length && blocks[i].type === kind) items.push(blocks[i++]);
      out.push(kind === 'li'
        ? <ul key={out.length}>{items.map((it, k) => <li key={k}>{inl(it.inlines)}</li>)}</ul>
        : <ol key={out.length} start={items[0].n ?? 1}>{items.map((it, k) => <li key={k}>{inl(it.inlines)}</li>)}</ol>);
      continue;
    }
    out.push(b.type === 'h' ? <div key={out.length} className="kb-answer-h">{inl(b.inlines)}</div> : <p key={out.length}>{inl(b.inlines)}</p>);
    i++;
  }
  return <div className="kb-answer" data-testid="kb-answer">{out}</div>;
}

function SourceCard({ s, n, flash, act, onUseLatest }: { s: KbSource; n: number; flash: boolean; act: KbActions; onUseLatest?: () => void }) {
  return (
    <div className={`kb-src s-${s.state} ${flash ? 'flash' : ''}`} id={`kb-src-${s.id}`} data-testid="kb-source">
      <span className="kb-src-n">{n}</span>
      <div className="kb-src-main">
        <div className="kb-src-head">
          {s.fileId !== null ? (
            <button className="kb-src-file" onClick={() => act.openFile(s.fileId!, s.fileName)} title="在文枢里找到这个文件" data-testid="kb-source-open"><Icon name="file" size={13} /> {s.fileName}</button>
          ) : (
            <span className="kb-src-file gone"><Icon name="file" size={13} /> {s.fileName || '（未知文件）'}</span>
          )}
          {s.location && <span className="kb-pill">{s.location}</span>}
          {s.state === 'missing' && <span className="kb-pill danger" data-testid="kb-source-missing">文件缺失</span>}
          {s.state === 'changed' && <span className="kb-pill warn">内容改过</span>}
          {s.state === 'newer' && <span className="kb-pill warn">有新版本</span>}
          <span className="spacer" />
          {s.fileId !== null && <button className="link" onClick={() => attempt(() => api.openFile(s.fileId!))}>打开文件</button>}
        </div>
        <div className="kb-src-path">{s.state === 'missing' ? `原位置：${s.filePath}` : s.filePath}</div>
        {s.state !== 'ok' && (
          <div className="kb-src-state">
            {s.stateText}
            {s.state === 'newer' && onUseLatest && <button className="link" onClick={onUseLatest} data-testid="kb-use-latest">改为引用新版本</button>}
          </div>
        )}
        {s.snippet && <blockquote className="kb-quote">{s.snippet}</blockquote>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ page

export function KnowledgeView({
  state,
  dataVersion,
  focus,
  onChanged,
  act,
  privacyMode = false,
  onExitPrivacy,
}: {
  state: AppState;
  dataVersion: number;
  focus: KbFocus;
  onChanged: () => void;
  act: KbActions;
  privacyMode?: boolean;
  onExitPrivacy?: () => void;
}) {
  const { bi } = useLocale();
  const [tab, setTab] = useState<KbTab>(focus.tab ?? 'entries');
  const [f, setF] = useState<{ q: string; type: string; owner: '' | KbOwner; state: '' | 'stale' | 'missing' | 'attention'; tag: string; sort: KbSort }>({ q: '', type: '', owner: '', state: focus.state ?? '', tag: '', sort: 'updated_desc' });
  const [data, setData] = useState<KbListResult | null>(null);
  const [drafts, setDrafts] = useState<KbEntry[]>([]);
  const [selId, setSelId] = useState<number | null>(focus.entryId ?? null);
  const [exporting, setExporting] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    if (focus.tab) setTab(focus.tab);
    if (focus.entryId) {
      setTab('entries');
      setF((x) => ({ ...x, q: '', type: '', owner: '', state: '', tag: '' }));
      setSelId(focus.entryId);
    } else if (focus.state) {
      setTab('entries');
      setF((x) => ({ ...x, q: '', type: '', owner: '', tag: '', state: focus.state! }));
    }
  }, [focus.seq]);

  useEffect(() => {
    const n = ++seq.current;
    const t = setTimeout(async () => {
      const r = await api.kbList({ q: f.q, type: f.type || undefined, owner: f.owner || undefined, state: f.state || undefined, tags: f.tag ? [f.tag] : undefined, sort: f.sort });
      const d = await api.kbList({ status: 'draft', sort: 'created_desc' });
      if (n !== seq.current) return;
      setData(r);
      setDrafts(d.entries);
    }, f.q ? 160 : 0);
    return () => clearTimeout(t);
  }, [f, dataVersion]);

  const entries = useMemo(() => {
    const raw = data?.entries ?? [];
    return privacyMode ? raw.filter((e) => e.owner !== 'personal') : raw;
  }, [data?.entries, privacyMode]);
  const counts = data?.counts ?? state.kb;
  const types = data?.types ?? state.kbTypes;
  const sel = entries.find((e) => e.id === selId) ?? entries[0] ?? null;
  const filtered = !!(f.q || f.type || f.owner || f.state || f.tag);
  const usedTags = useMemo(() => state.tags.map((t) => t.name), [state.tags]);

  return (
    <div className="page kb" data-testid="kb-page">
      <div className="kb-head">
        <div>
          <h2>{bi('知识库', 'Knowledge Base')}</h2>
          <p className="muted small">{bi('带原文出处的流程知识 · 出处变更自动提醒', 'Source-cited workflows with automatic staleness alerts')}</p>
        </div>
        <div className="spacer" />
        <button className="btn" onClick={() => act.aiDraft({})} data-testid="kb-ai-draft" title={bi('让 AI 读选定的文件，起草知识条目；草稿先进「待确认」', 'Draft entries from files using AI into Drafts for review')}>
          <Icon name="wand" size={15} /> {bi('AI 起草', 'AI Draft')}{!state.ai.ready && <span className="kb-off">{bi('未开启', 'Off')}</span>}
        </button>
        <button className="btn" onClick={() => setExporting(true)} data-testid="kb-export"><Icon name="open" size={15} /> {bi('导出岗位手册', 'Export Handbook')}</button>
        <button className="btn btn-primary" onClick={() => act.edit({})} data-testid="kb-new"><Icon name="plus" size={15} /> {bi('新建知识', 'New Entry')}</button>
      </div>

      {privacyMode && (
        <div className="kb-banner slim" data-testid="kb-privacy-banner">
          <span><Icon name="eye" size={13} /> {bi('投屏保护模式已开启：已自动隐藏归属为「个人」的知识条目。', 'Screen-Share Privacy Mode active: Personal knowledge entries are hidden.')}</span>
          {onExitPrivacy && <button type="button" className="btn btn-xs" onClick={onExitPrivacy}>{bi('退出保护', 'Exit Privacy')}</button>}
        </div>
      )}

      <div className="tabs kb-tabs">
        <button className={tab === 'entries' ? 'on' : ''} onClick={() => setTab('entries')} data-testid="kb-tab-entries">{bi('条目', 'Entries')}<span className="kb-count">{counts.total}</span></button>
        <button className={tab === 'ask' ? 'on' : ''} onClick={() => setTab('ask')} data-testid="kb-tab-ask">{bi('问答', 'Ask Q&A')}</button>
        <button className={tab === 'drafts' ? 'on' : ''} onClick={() => setTab('drafts')} data-testid="kb-tab-drafts">{bi('待确认', 'Drafts')}{counts.drafts > 0 && <span className="kb-count hot">{counts.drafts}</span>}</button>
      </div>

      {tab === 'entries' && (
        <>
          <div className="kb-filters">
            <div className="search small-search kb-search">
              <Icon name="search" size={14} />
              <input placeholder={bi('搜问题、回答、标签、出处文件名…', 'Search questions, answers, tags, or cited files…')} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} data-testid="kb-search" />
              {f.q && <button className="icon-btn" onClick={() => setF({ ...f, q: '' })}><Icon name="x" size={13} /></button>}
            </div>
            <select className="input input-sm" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} data-testid="kb-filter-type">
              <option value="">{bi('全部类型', 'All Types')}</option>
              {types.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <select className="input input-sm" value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value as '' | KbOwner })} data-testid="kb-filter-owner">
              <option value="">{bi('全部归属', 'All Owners')}</option>
              {KB_OWNERS.filter((o) => !privacyMode || o !== 'personal').map((o) => <option key={o} value={o}>{bi('归属：', 'Owner: ')}{OWNER_LABEL[o]}</option>)}
            </select>
            <select className="input input-sm" value={f.state} onChange={(e) => setF({ ...f, state: e.target.value as typeof f.state })} data-testid="kb-filter-state">
              <option value="">{bi('全部状态', 'All States')}</option>
              <option value="stale">{bi(`可能过期（${counts.stale}）`, `Stale (${counts.stale})`)}</option>
              <option value="missing">{bi(`出处缺失（${counts.missing}）`, `Missing Source (${counts.missing})`)}</option>
            </select>
            <select className="input input-sm" value={f.tag} onChange={(e) => setF({ ...f, tag: e.target.value })} data-testid="kb-filter-tag">
              <option value="">{bi('全部标签', 'All Tags')}</option>
              {usedTags.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <div className="spacer" />
            {filtered && <button className="link" onClick={() => setF({ ...f, q: '', type: '', owner: '', state: '', tag: '' })}>{bi('清除筛选', 'Clear Filters')}</button>}
            <select className="input input-sm" value={f.sort} onChange={(e) => setF({ ...f, sort: e.target.value as KbSort })} data-testid="kb-sort">
              {SORTS.map(([k, v]) => <option key={k} value={k}>{bi(v, k === 'updated_desc' ? 'Recently Updated' : k === 'created_desc' ? 'Newest First' : k === 'created_asc' ? 'Oldest First' : 'By Title')}</option>)}
            </select>
          </div>
          {counts.attention > 0 && !f.state && (
            <div className="kb-banner slim" data-testid="kb-attention">
              {bi(
                `有 ${counts.stale} 条知识可能过期${counts.missing ? `、${counts.missing} 条出处缺失` : ''}：出处文件在引用之后有变化。`,
                `${counts.stale} stale entry(s)${counts.missing ? `, ${counts.missing} missing source(s)` : ''} detected after cited file updates.`,
              )}
              <button className="link" onClick={() => setF({ ...f, state: counts.stale ? 'stale' : 'missing' })}>{bi('只看这些', 'Filter Affected')}</button>
            </div>
          )}
          {!data ? <div className="muted">{bi('加载中…', 'Loading…')}</div> : entries.length === 0 ? (
            <div className="empty-state" data-testid="kb-empty">
              {filtered ? <p>{bi('没有符合条件的知识条目，换个关键词或清除筛选试试。', 'No matching knowledge entries found.')}</p> : (
                <>
                  <h3>{bi('知识库还是空的', 'Knowledge Base is Empty')}</h3>
                  <p>{bi(
                    <>把「这件事怎么干、找谁、注意什么」写成一问一答，并指明出自哪个文件。<br />可以点右上角「新建知识」，也可以在任意文件的详情里点「从此文件新建知识」。</>,
                    <>Capture recurring how-tos as Q&amp;A cards linked directly to source files.<br />Click New Entry above, or create one straight from any file inspector.</>,
                  )}</p>
                </>
              )}
            </div>
          ) : (
            <div className="kb-split">
              <div className="kb-list" data-testid="kb-list">
                {entries.map((e) => (
                  <div key={e.id} className={`kb-item ${sel?.id === e.id ? 'on' : ''} ${e.stale ? 'stale' : ''} ${e.missing ? 'missing' : ''}`} onClick={() => setSelId(e.id)} data-testid="kb-item"
                    draggable onDragStart={(ev) => setDragKb(ev, [e.id])} title="可以拖到左侧的项目上，放到它的画布里">
                    <div className="kb-item-q">{e.question}</div>
                    <div className="kb-item-meta">
                      <span className="kb-pill type">{e.type || UNTYPED_LABEL}</span>
                      <OwnerPill owner={e.owner} />
                      <StateBadges e={e} />
                      <span className="spacer" />
                      <span className="muted small">{e.sources.length} 个出处</span>
                    </div>
                    <div className="kb-item-x">{answerPlain(e.answer)}</div>
                  </div>
                ))}
              </div>
              {sel && <EntryView key={sel.id} e={sel} act={act} aiReady={state.ai.ready} onChanged={onChanged} />}
            </div>
          )}
        </>
      )}
      {tab === 'ask' && <AskTab state={state} act={act} onOpenEntry={(id) => { setF({ ...f, q: '', type: '', owner: '', state: '', tag: '' }); setSelId(id); setTab('entries'); }} />}
      {tab === 'drafts' && <DraftsTab state={state} drafts={drafts} act={act} onChanged={onChanged} />}
      {exporting && <ExportModal state={state} types={types} onClose={() => setExporting(false)} />}
    </div>
  );
}

export function EntryView({ e, act, onChanged, dataVersion = 0, aiReady = false }: { e: KbEntry; act: KbActions; onChanged: () => void; dataVersion?: number; aiReady?: boolean }) {
  const [flash, setFlash] = useState<number | null>(null);
  const [boards, setBoards] = useState<{ id: number; name: string; status: string; itemId: string }[]>([]);
  const [diffs, setDiffs] = useState<SourceDiff[] | null>(null);
  const [diffBusy, setDiffBusy] = useState(false);
  const [reconcile, setReconcile] = useState<ReconcileProposal | null>(null);
  const [recBusy, setRecBusy] = useState(false);
  useEffect(() => {
    setDiffs(null);
    setReconcile(null);
  }, [e.id, e.updatedAt]);
  useEffect(() => {
    let live = true;
    void api.projectsForEntry(e.id).then((r) => live && setBoards(r), () => undefined);
    return () => { live = false; };
  }, [e.id, e.updatedAt, dataVersion]);
  const cite = (n: number) => {
    const s = e.sources[n - 1];
    if (!s) return;
    setFlash(s.id);
    document.getElementById(`kb-src-${s.id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    setTimeout(() => setFlash((x) => (x === s.id ? null : x)), 1600);
  };
  const remove = async () => {
    if (!(await confirmDialog('删除这条知识', <>删除「{e.question}」？只删这条知识本身，出处文件不受影响。{boards.length > 0 && <><br />它在 {boards.length} 个项目的画布上有卡片，卡片会留着并标明「这条知识已删除」。</>}</>, '删除', true))) return;
    await attempt(() => api.kbDelete(e.id), '已删除');
    onChanged();
  };
  const toggleDiff = async () => {
    if (diffs) return setDiffs(null);
    setDiffBusy(true);
    const r = await attempt(() => api.kbSourceDiff(e.id));
    setDiffBusy(false);
    if (r) setDiffs(r);
  };
  const runReconcile = async () => {
    setRecBusy(true);
    if (!diffs) {
      const d = await attempt(() => api.kbSourceDiff(e.id));
      if (d) setDiffs(d);
    }
    const r = await attempt(() => api.kbAiReconcile(e.id));
    setRecBusy(false);
    if (r) setReconcile(r);
  };
  const applyReconcile = async () => {
    if (!reconcile) return;
    const ok = await attempt(async () => {
      const updatedSources = e.sources.map((s, idx) => {
        const nextFileId = s.latest?.id ?? s.fileId;
        const patch = reconcile.updatedSnippets.find((u) => u.sourceIndex === idx + 1);
        return {
          ...(nextFileId === s.fileId ? { id: s.id } : {}),
          fileId: nextFileId,
          snippet: patch?.snippet ?? s.snippet,
          location: patch?.location || s.location,
        };
      });
      await api.kbSave({
        id: e.id,
        question: e.question,
        answer: reconcile.updatedAnswer || e.answer,
        type: e.type,
        owner: e.owner,
        tags: e.tags,
        sources: updatedSources,
        restamp: true,
      });
      return true;
    }, '已采纳 AI 修订并更新出处印记');
    if (ok) {
      setReconcile(null);
      setDiffs(null);
      onChanged();
    }
  };
  const canConfirm = e.sources.some((s) => s.state === 'changed' || s.state === 'newer');
  return (
    <div className="kb-detail" data-testid="kb-detail">
      <div className="row gap center">
        <span className="kb-pill type">{e.type || UNTYPED_LABEL}</span>
        <OwnerPill owner={e.owner} />
        <StateBadges e={e} />
        {e.origin === 'ai' && <span className="kb-pill" title="由 AI 起草、经你确认后入库">AI 起草</span>}
        <span className="spacer" />
        {act.toProject && e.status === 'active' && <button className="btn btn-sm" onClick={(ev) => act.toProject!(ev, [e.id])} data-testid="kb-to-canvas" title="在项目画布上放一张这条知识的卡片"><Icon name="board" size={14} /> 放到画布</button>}
        <button className="btn btn-sm" onClick={() => act.edit({ entry: e })} data-testid="kb-edit">编辑</button>
        <button className="btn btn-sm btn-ghost" onClick={remove} data-testid="kb-delete">删除</button>
      </div>
      <h3 className="kb-q" data-testid="kb-question">{e.question}</h3>
      {e.stale && (
        <div className="kb-banner" data-testid="kb-stale-banner">
          <b>可能过期</b>：出处文件在你引用之后有变化，这条知识可能已经不对了。请对照现在的文件看一遍。
          <div className="row gap wrap" style={{ marginTop: 6 }}>
            {canConfirm && (
              <button className="btn btn-sm" onClick={() => void toggleDiff()} disabled={diffBusy} data-testid="kb-stale-diff">
                <Icon name="eye" size={14} /> {diffBusy ? '比对中…' : diffs ? '收起原文对照' : '新旧原文对照'}
              </button>
            )}
            {canConfirm && aiReady && (
              <button className="btn btn-sm" onClick={() => void runReconcile()} disabled={recBusy} data-testid="kb-ai-reconcile">
                <Icon name="wand" size={14} /> {recBusy ? '生成修订中…' : 'AI 生成修订稿'}
              </button>
            )}
            {canConfirm && <button className="btn btn-sm btn-accent" onClick={() => attempt(async () => { await api.kbConfirm(e.id); onChanged(); }, '已确认，不再提示（出处再变时会重新提醒）')} data-testid="kb-confirm"><Icon name="check" size={14} /> 确认仍然有效</button>}
            <button className="btn btn-sm" onClick={() => act.edit({ entry: e })}>去修改</button>
          </div>
          {diffs && diffs.length > 0 && (
            <div className="kb-diff-panel" data-testid="kb-diff-panel">
              {diffs.map((d) => (
                <div key={d.sourceId} className="kb-diff-item">
                  <div className="row between center gap">
                    <b>{d.latestFileName || d.fileName}{d.line ? `（约第 ${d.line} 行）` : ''}</b>
                    {d.changedNums.length > 0 && (
                      <div className="row gap wrap">
                        {d.changedNums.map((cn, idx) => (
                          <span key={idx} className="kb-diff-num">{cn.old} → {cn.now}</span>
                        ))}
                      </div>
                    )}
                  </div>
                  {d.noText ? (
                    <div className="muted small">最新文件尚未提取正文，请在 设置 → 文件夹 开启文字搜索并扫描。</div>
                  ) : (
                    <div className="kb-diff-cols">
                      <div className="kb-diff-col del">
                        <div className="kb-diff-col-head">原摘录（引用时）</div>
                        <pre>{d.oldSnippet || '（原条目未摘录段落）'}</pre>
                      </div>
                      <div className="kb-diff-col add">
                        <div className="kb-diff-col-head">最新版对应段落</div>
                        <pre>{d.matchedPassage}</pre>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {reconcile && (
            <div className="kb-reconcile-preview" data-testid="kb-reconcile-preview">
              <div className="row between center gap">
                <b>AI 修订建议：{reconcile.changedSummary}</b>
                <div className="row gap">
                  <button type="button" className="btn btn-xs btn-primary" onClick={() => void applyReconcile()} data-testid="kb-apply-reconcile">采纳修订并更新出处</button>
                  <button type="button" className="btn btn-xs" onClick={() => setReconcile(null)}>放弃</button>
                </div>
              </div>
              {reconcile.updatedAnswer && <div className="kb-reconcile-ans">{reconcile.updatedAnswer}</div>}
            </div>
          )}
        </div>
      )}
      {e.missing && (
        <div className="kb-banner danger" data-testid="kb-missing-banner">
          <b>出处缺失</b>：有出处文件已经不在库里（被删除、移走，或所在文件夹取消了关联）。知识内容还在，但没法再对照原文件。文件放回原位置后会自动恢复；也可以编辑这条知识，换一个出处。
        </div>
      )}
      <Answer text={e.answer} max={e.sources.length} onCite={cite} />
      {e.tags.length > 0 && <div className="tags">{e.tags.map((t) => <span key={t} className="chip">{t}</span>)}</div>}
      <div className="kb-sub"><Icon name="file" size={14} /> 出处（{e.sources.length}）</div>
      {e.sources.length === 0 && <div className="muted small">还没有登记出处。建议点「编辑」补上，这样文件变了才会提醒你。</div>}
      {e.sources.map((s, i) => (
        <SourceCard key={s.id} s={s} n={i + 1} flash={flash === s.id} act={act} onUseLatest={() => attempt(async () => { await api.kbUseLatest(s.id); onChanged(); }, '已改为引用新版本')} />
      ))}
      {boards.length > 0 && (
        <div className="kb-boards" data-testid="kb-boards">
          <Icon name="board" size={14} /> 在画布上：
          {boards.map((b) => <button key={b.id} className="link" onClick={() => act.openProject?.(b.id, b.itemId)} data-testid="kb-board-link">{b.name}{b.status === 'archived' ? '（已归档）' : ''}</button>)}
        </div>
      )}
      <div className="kb-foot">
        创建于 {fmtDate(e.createdAt, true)} · 更新于 {fmtDate(e.updatedAt, true)}{e.confirmedAt ? ` · 上次确认有效 ${fmtDate(e.confirmedAt, true)}` : ''}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ 问答

function AiOff({ what, act }: { what: string; act: KbActions }) {
  return (
    <div className="kb-ai off" data-testid="kb-ai-off">
      <Icon name="wand" size={14} /> {what}：<b>未开启</b>
      <span className="muted">　文枢默认不联网、不用 AI。想用的话先在设置里填好模型地址。</span>
      <button className="link" onClick={act.settings} data-testid="kb-ai-settings">去设置 → AI 模型</button>
    </div>
  );
}

function AskTab({ state, act, onOpenEntry }: { state: AppState; act: KbActions; onOpenEntry: (id: number) => void }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<AskResult | null>(null);
  const [ai, setAi] = useState<AiAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const run = async () => {
    if (!q.trim()) return;
    setBusy(true);
    setAi(null);
    const r = await attempt(() => api.kbAsk(q));
    setBusy(false);
    if (r) setRes(r);
  };
  const askAi = async () => {
    if (!res) return;
    setAiBusy(true);
    const a = await attempt(() => api.kbAiAnswer(res.question));
    setAiBusy(false);
    if (a) setAi(a);
  };
  const openItem = (it: ContextItem) => {
    if (it.kind === 'entry' && it.entryId) onOpenEntry(it.entryId);
    else if (it.fileId) act.openFile(it.fileId, it.title);
  };
  return (
    <div className="kb-ask" data-testid="kb-ask">
      <div className="kb-ask-box">
        <input className="input kb-ask-input" placeholder="直接问一句，例如：沙特客户的付款方式是什么" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void run()} data-testid="kb-ask-input" autoFocus />
        <button className="btn btn-primary kb-ask-btn" onClick={run} disabled={busy || !q.trim()} data-testid="kb-ask-run"><Icon name="search" size={15} /> 查找</button>
      </div>
      <div className="muted small kb-ask-hint">先在知识条目里找，再到文件的文字里找（需要文件夹开了「文字搜索」）。只列出资料里真有的内容，找不到就直说。</div>

      {res && !res.found && (
        <div className="kb-notfound" data-testid="kb-notfound">
          <b>{NOT_FOUND}</b>
          <span className="muted">知识条目和已提取文字的文件里，都没有和「{res.question}」对得上的内容。换个说法再试，或者把它补成一条知识。</span>
          {state.ai.ready && <div className="muted small" style={{ marginTop: 6 }}>没有找到依据，所以没有调用 AI。</div>}
        </div>
      )}

      {res && res.found && (
        <>
          {!state.ai.ready ? <AiOff what="AI 回答" act={act} /> : (
            <div className="kb-ai" data-testid="kb-ai-answer">
              <div className="row gap center">
                <b><Icon name="wand" size={14} /> AI 回答</b>
                <span className="muted small">只根据下面找到的 {res.entries.length + res.passages.length} 段资料回答，每句都标编号</span>
                <span className="spacer" />
                <button className="btn btn-sm" onClick={askAi} disabled={aiBusy} data-testid="kb-ai-run">{aiBusy ? <><span className="spinner" /> 正在回答…</> : ai ? '重新回答' : '让 AI 归纳回答'}</button>
              </div>
              {ai && !ai.found && <div className="kb-ai-none" data-testid="kb-ai-none"><b>{NOT_FOUND}</b><span className="muted small">{ai.reason === 'uncited' ? '（AI 的回答没有标明依据，已丢弃）' : ''}</span></div>}
              {ai && ai.found && (
                <>
                  <Answer text={ai.text} max={ai.items.length} onCite={(n) => { const it = ai.items.find((x) => x.n === n); if (it) openItem(it); }} />
                  <div className="kb-ai-cites">
                    {ai.cited.map((n) => {
                      const it = ai.items.find((x) => x.n === n);
                      if (!it) return null;
                      return (
                        <button key={n} className="kb-ai-cite" onClick={() => openItem(it)} data-testid="kb-ai-cite">
                          <span className="kb-cite">{n}</span>{it.kind === 'entry' ? `知识：${it.title}` : `${it.title} · ${it.location}`}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {res.entries.length > 0 && <div className="kb-sub"><Icon name="book" size={14} /> 知识条目（{res.entries.length}）</div>}
          {res.entries.map((h, i) => (
            <div key={h.entry.id} className="kb-hit click" onClick={() => onOpenEntry(h.entry.id)} data-testid="kb-hit-entry">
              <div className="kb-hit-head">
                <span className="kb-hit-n">{i + 1}</span>
                <b><Marked text={h.entry.question} terms={res.terms} /></b>
                <span className="kb-pill type">{h.entry.type || UNTYPED_LABEL}</span>
                <StateBadges e={h.entry} />
              </div>
              <div className="kb-hit-text"><Marked text={answerPlain(h.entry.answer)} terms={res.terms} /></div>
              <div className="muted small kb-hit-src">出处：{h.entry.sources.length ? h.entry.sources.map((s) => `${s.fileName}${s.location ? `（${s.location}）` : ''}`).join('；') : '没有登记'}</div>
            </div>
          ))}

          {res.passages.length > 0 && <div className="kb-sub"><Icon name="scan" size={14} /> 文件里的相关段落（{res.passages.length}）</div>}
          {res.passages.map((p, i) => (
            <div key={`${p.fileId}-${p.lineFrom}`} className="kb-hit" data-testid="kb-hit-passage">
              <div className="kb-hit-head">
                <span className="kb-hit-n">{res.entries.length + i + 1}</span>
                <button className="kb-src-file" onClick={() => act.openFile(p.fileId, p.fileName)} title={p.filePath} data-testid="kb-passage-open"><Icon name="file" size={13} /> {p.fileName}</button>
                <span className="kb-pill">{p.location}</span>
                <span className="spacer" />
                <button className="link" onClick={() => act.edit({ file: { id: p.fileId, name: p.fileName } })}>据此新建知识</button>
              </div>
              <div className="kb-hit-text"><Marked text={p.text} terms={res.terms} /></div>
            </div>
          ))}
        </>
      )}
      {!res && (
        <div className="kb-ask-empty muted">
          <p>这里不会编答案：每条结果都带着出处，点文件名就能回到原文件核对。</p>
          {!state.ai.ready && <AiOff what="AI 回答" act={act} />}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ 待确认

function DraftsTab({ state, drafts, act, onChanged }: { state: AppState; drafts: KbEntry[]; act: KbActions; onChanged: () => void }) {
  const noop: KbActions = act;
  return (
    <div className="kb-drafts" data-testid="kb-drafts">
      <div className="notice">
        AI 起草的条目先放在这里，<b>你确认之后才进知识库</b>。每个要点后面的编号对应它引用的原文——没有原文依据的要点，文枢在收下草稿前就已经丢掉了。
      </div>
      {!state.ai.ready && <AiOff what="AI 起草" act={act} />}
      {drafts.length === 0 && <div className="empty-state"><p>没有待确认的草稿。{state.ai.ready ? '点右上角「AI 起草」，选一个文件夹或类别试试。' : ''}</p></div>}
      {drafts.map((d) => (
        <div key={d.id} className="kb-draft" data-testid="kb-draft">
          <div className="row gap center">
            <span className="kb-pill type">{d.type || UNTYPED_LABEL}</span>
            <span className="kb-pill">AI 起草</span>
            <span className="muted small">{fmtDate(d.createdAt, true)}</span>
            <span className="spacer" />
            <button className="btn btn-sm btn-accent" onClick={() => attempt(async () => { await api.kbDraftConfirm(d.id); onChanged(); }, '已确认，进了知识库')} data-testid="kb-draft-confirm"><Icon name="check" size={14} /> 确认入库</button>
            <button className="btn btn-sm" onClick={() => act.edit({ entry: d, activate: true })} data-testid="kb-draft-edit">改一改再入库</button>
            <button className="btn btn-sm btn-ghost" onClick={() => attempt(async () => { await api.kbDelete(d.id); onChanged(); }, '已丢弃')} data-testid="kb-draft-discard">丢弃</button>
          </div>
          <h3 className="kb-q">{d.question}</h3>
          <Answer text={d.answer} max={d.sources.length} />
          {d.sources.map((s, i) => <SourceCard key={s.id} s={s} n={i + 1} flash={false} act={noop} />)}
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ editor

interface SrcDraft { key: string; id?: number; fileId: number | null; fileName: string; filePath: string; state: KbSource['state']; snippet: string; location: string }
let srcSeq = 0;

export function KbEditor({ init, state, onClose, onSaved }: { init: KbEditInit; state: AppState; onClose: () => void; onSaved: (e: KbEntry) => void }) {
  const e0 = init.entry;
  const pre = e0 ? undefined : init.prefill;
  const [question, setQuestion] = useState(e0?.question ?? pre?.question ?? '');
  const [answer, setAnswer] = useState(e0?.answer ?? pre?.answer ?? '');
  const [types, setTypes] = useState<string[]>(state.kbTypes);
  const [type, setType] = useState(e0?.type ?? (pre?.type && state.kbTypes.includes(pre.type) ? pre.type : ''));
  const [owner, setOwner] = useState<KbOwner>(e0?.owner ?? 'unset');
  const [tags, setTags] = useState<string[]>(e0?.tags ?? []);
  const [tagInput, setTagInput] = useState('');
  const [sources, setSources] = useState<SrcDraft[]>(() => [
    ...(e0?.sources ?? []).map((s) => ({ key: `s${s.id}`, id: s.id, fileId: s.fileId, fileName: s.fileName, filePath: s.filePath, state: s.state, snippet: s.snippet, location: s.location })),
    ...(init.file && !e0 ? [{ key: `n${++srcSeq}`, fileId: init.file.id, fileName: init.file.name, filePath: '', state: 'ok' as const, snippet: '', location: '' }] : []),
    ...(pre?.sources ?? []).filter((p) => p.fileId !== init.file?.id).map((p) => ({ key: `n${++srcSeq}`, fileId: p.fileId, fileName: p.name, filePath: '', state: 'ok' as const, snippet: p.snippet, location: p.location })),
  ]);
  const [restamp, setRestamp] = useState(!!e0?.stale);
  const [fq, setFq] = useState('');
  const [hits, setHits] = useState<FileRow[]>([]);
  const [texts, setTexts] = useState<Record<number, string>>({});
  const [pick, setPick] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!fq.trim()) return setHits([]);
    const t = setTimeout(() => void api.query({ q: fq, limit: 8, allVersions: true }).then(setHits), 200);
    return () => clearTimeout(t);
  }, [fq]);

  // Which source files have extracted text (so a passage can be picked from it).
  const fileIds = sources.map((s) => s.fileId).filter((x): x is number => x !== null).join(',');
  useEffect(() => {
    for (const id of fileIds.split(',').filter(Boolean).map(Number)) {
      if (id in texts) continue;
      void api.getFileText(id).then((t) => setTexts((m) => ({ ...m, [id]: t.status === 'ok' ? t.text : '' })), () => setTexts((m) => ({ ...m, [id]: '' })));
    }
  }, [fileIds]);

  const patch = (key: string, p: Partial<SrcDraft>) => setSources((list) => list.map((s) => (s.key === key ? { ...s, ...p } : s)));
  const addTag = () => {
    const names = tagInput.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean);
    if (names.length) setTags([...new Set([...tags, ...names])]);
    setTagInput('');
  };
  const newType = async () => {
    const name = await promptDialog('新增类型', '类型名称（例如：报关资料）');
    if (!name) return;
    const list = await attempt(() => api.kbAddType(name));
    if (list) {
      setTypes(list);
      setType(name.trim());
    }
  };
  const save = async () => {
    const pending = tagInput.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean);
    setSaving(true);
    const saved = await attempt(() => api.kbSave({
      id: e0?.id, question, answer, type, owner, tags: [...new Set([...tags, ...pending])],
      sources: sources.map((s) => ({ id: s.id, fileId: s.fileId, snippet: s.snippet, location: s.location })),
      ...(init.activate ? { status: 'active' as const } : {}),
      restamp: e0?.stale ? restamp : undefined,
    }), init.activate ? '已确认，进了知识库' : e0 ? '已保存' : '已新建知识');
    setSaving(false);
    if (saved) onSaved(saved);
  };
  const picking = sources.find((s) => s.key === pick);
  const title = init.activate ? '核对草稿，确认后入库' : e0 ? '编辑知识' : pre?.from ? `加入知识库（${pre.from}）` : init.file ? '从此文件新建知识' : '新建知识';
  return (
    <>
      <Modal
        title={<><Icon name="book" /> {title}</>} onClose={onClose} width={760} className="kb-editor"
        footer={<>
          <span className="muted small kb-editor-hint">回答里可以用 <code>- </code> 列点、<code>**加粗**</code>，用 <code>[1]</code> 指向第 1 个出处</span>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={save} disabled={saving || !question.trim()} data-testid="kb-save">{init.activate ? '确认入库' : '保存'}</button>
        </>}
      >
        <label className="form-row"><span>问题</span>
          <input className="input" value={question} onChange={(x) => setQuestion(x.target.value)} placeholder="例如：沙特客户下单有哪些固定要求？" autoFocus data-testid="kb-f-question" />
        </label>
        <label className="form-row"><span>回答</span>
          <textarea className="input" rows={7} value={answer} onChange={(x) => setAnswer(x.target.value)} placeholder={'把做法写清楚，接手的人照着就能干。\n- 付款：30% 定金，尾款见提单副本 [1]\n- 发货前要办好 SABER 证书 [2]'} data-testid="kb-f-answer" />
        </label>
        <div className="kb-form-2">
          <div className="form-row"><span>类型</span>
            <div className="row gap">
              <select className="input grow" value={type} onChange={(x) => setType(x.target.value)} data-testid="kb-f-type">
                <option value="">（先不选）</option>
                {[...new Set([...types, ...(type ? [type] : [])])].map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <button className="btn" onClick={newType} title="加一个自己的类型" data-testid="kb-f-type-new"><Icon name="plus" size={14} /> 新类型</button>
            </div>
          </div>
          <div className="form-row"><span>归属 <span className="muted">（这条知识是公司的，还是你个人的经验；拿不准就先「未定」）</span></span>
            <div className="seg seg-text kb-owner" data-testid="kb-f-owner">
              {KB_OWNERS.map((o) => <button key={o} type="button" className={owner === o ? 'on' : ''} onClick={() => setOwner(o)} data-testid={`kb-f-owner-${o}`}>{OWNER_LABEL[o]}</button>)}
            </div>
          </div>
        </div>
        <div className="form-row"><span>标签 <span className="muted">（和文件用的是同一套标签）</span></span>
          <div className="tags">
            {tags.map((t) => <span className="chip" key={t}>{t}<button className="chip-x" onClick={() => setTags(tags.filter((x) => x !== t))}>×</button></span>)}
            <input className="input tag-input" placeholder="加标签，回车确认" list="tag-list" value={tagInput} onChange={(x) => setTagInput(x.target.value)} onKeyDown={(x) => { if (x.key === 'Enter') { x.preventDefault(); addTag(); } }} onBlur={addTag} data-testid="kb-f-tag" />
          </div>
        </div>
        <div className="form-row"><span>出处 <span className="muted">（这条知识出自哪些文件；可以摘一段原文、写明页码或位置）</span></span>
          {sources.length === 0 && <div className="muted small">还没有出处。在下面搜文件名添加。</div>}
          {sources.map((s, i) => (
            <div key={s.key} className={`kb-src-edit s-${s.state}`} data-testid="kb-f-source">
              <div className="row gap center">
                <span className="kb-src-n">{i + 1}</span>
                <b className="kb-src-edit-name" title={s.filePath}>{s.fileName}</b>
                {s.state === 'missing' && <span className="kb-pill danger">文件缺失</span>}
                {s.state === 'changed' && <span className="kb-pill warn">内容改过</span>}
                {s.state === 'newer' && <span className="kb-pill warn">有新版本</span>}
                <span className="spacer" />
                {s.fileId !== null && (
                  <button className="btn btn-xs" disabled={!texts[s.fileId]} onClick={() => setPick(s.key)} title={texts[s.fileId] ? '从这个文件提取出的文字里选一段作为原文摘录' : '这个文件还没有提取到文字（所在文件夹要打开「文字搜索」）'} data-testid="kb-f-pick">
                    <Icon name="scan" size={13} /> {texts[s.fileId] ? '从文件文字里选一段' : s.fileId in texts ? '没有提取到文字' : '读取中…'}
                  </button>
                )}
                <button className="icon-btn" title="去掉这个出处" onClick={() => setSources(sources.filter((x) => x.key !== s.key))} data-testid="kb-f-source-remove"><Icon name="x" size={14} /></button>
              </div>
              <input className="input input-sm" placeholder="位置（可不填）：第 3 页 / 第 5 条 / Sheet2 第 12 行…" value={s.location} onChange={(x) => patch(s.key, { location: x.target.value })} data-testid="kb-f-location" />
              <textarea className="input" rows={2} placeholder="原文摘录（可不填）" value={s.snippet} onChange={(x) => patch(s.key, { snippet: x.target.value })} data-testid="kb-f-snippet" />
            </div>
          ))}
          <input className="input input-sm" value={fq} onChange={(x) => setFq(x.target.value)} placeholder="搜文件名添加出处，如 报价规则" data-testid="kb-f-source-search" />
          {hits.length > 0 && (
            <div className="hits" data-testid="kb-f-source-hits">
              {hits.map((h) => (
                <div key={h.id} className="hit" onClick={() => { setSources([...sources, { key: `n${++srcSeq}`, fileId: h.id, fileName: h.name, filePath: h.path, state: 'ok', snippet: '', location: '' }]); setFq(''); }}>
                  {h.name} <span className="muted small">{h.relPath}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        {e0?.stale && (
          <label className="form-row checkbox kb-restamp">
            <input type="checkbox" checked={restamp} onChange={(x) => setRestamp(x.target.checked)} data-testid="kb-f-restamp" />
            我已对照现在的文件核对过，保存后去掉「可能过期」
          </label>
        )}
      </Modal>
      {picking && picking.fileId !== null && (
        <SnippetPicker
          name={picking.fileName} text={texts[picking.fileId] ?? ''} onClose={() => setPick(null)}
          onPick={(snippet, location) => { patch(picking.key, { snippet, location: picking.location.trim() ? picking.location : location }); setPick(null); }}
        />
      )}
    </>
  );
}

/** Pick a passage of a file's extracted text: click a line, Shift+click another to take the lines in between. */
function SnippetPicker({ name, text, onClose, onPick }: { name: string; text: string; onClose: () => void; onPick: (snippet: string, location: string) => void }) {
  const lines = useMemo(() => text.split('\n'), [text]);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [q, setQ] = useState('');
  const click = (i: number, shift: boolean) => {
    if (shift && range) setRange([Math.min(range[0], i), Math.max(range[1], i)]);
    else setRange(range && range[0] === i && range[1] === i ? null : [i, i]);
  };
  const chosen = range ? lines.slice(range[0], range[1] + 1).map((l) => l.trim()).filter(Boolean).join('\n') : '';
  const low = q.trim().toLowerCase();
  return (
    <Modal
      title={<><Icon name="scan" /> 选一段原文 · {name}</>} onClose={onClose} width={720}
      footer={<>
        <span className="muted small">{range ? `已选第 ${range[0] + 1}${range[1] > range[0] ? `–${range[1] + 1}` : ''} 行，${chosen.length} 个字` : '点一行选中；按住 Shift 再点另一行，可以选中间的几行'}</span>
        <span className="spacer" />
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" disabled={!chosen} data-testid="kb-pick-ok"
          onClick={() => range && onPick(chosen.slice(0, 600), range[0] === range[1] ? `提取文字第 ${range[0] + 1} 行` : `提取文字第 ${range[0] + 1}–${range[1] + 1} 行`)}>用这一段</button>
      </>}
    >
      <div className="search small-search kb-pick-search"><Icon name="search" size={14} /><input placeholder="在文字里找…" value={q} onChange={(e) => setQ(e.target.value)} data-testid="kb-pick-search" /></div>
      <div className="kb-pick-text" data-testid="kb-pick-text">
        {lines.map((l, i) => {
          if (low && !l.toLowerCase().includes(low)) return null;
          const on = !!range && i >= range[0] && i <= range[1];
          return (
            <div key={i} className={`kb-line ${on ? 'on' : ''}`} onClick={(e) => click(i, e.shiftKey)} data-testid="kb-pick-line" data-line={i + 1}>
              <span className="kb-line-no">{i + 1}</span><span className="kb-line-text">{low ? <Marked text={l} terms={[low]} /> : l || ' '}</span>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ AI 起草

export function AiDraftModal({ init, state, onClose, onDone, onSettings }: { init: KbDraftInit; state: AppState; onClose: () => void; onDone: () => void; onSettings: () => void }) {
  const fixed = init.scope?.kind === 'files';
  const [kind, setKind] = useState<'root' | 'category'>(init.scope?.kind === 'category' ? 'category' : 'root');
  const [rootId, setRootId] = useState<number>(init.scope?.kind === 'root' ? init.scope.rootId : state.roots.find((r) => r.contentMode !== 'off')?.id ?? state.roots[0]?.id ?? 0);
  const [category, setCategory] = useState<string>(init.scope?.kind === 'category' ? init.scope.category : state.categories[0] ?? '');
  const [info, setInfo] = useState<DraftScopeInfo | null>(null);
  const [ai, setAi] = useState<{ baseUrl: string; model: string; local: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<DraftResult | null>(null);
  const scope: DraftScope | null = useMemo(() => (fixed ? init.scope! : kind === 'root' ? (rootId ? { kind: 'root', rootId } : null) : category ? { kind: 'category', category } : null), [fixed, kind, rootId, category]);
  const ready = state.ai.ready;

  useEffect(() => {
    if (!ready) return;
    void api.aiStatus().then((s) => setAi({ baseUrl: s.config.baseUrl, model: s.config.model, local: s.local }));
  }, [ready]);
  useEffect(() => {
    setInfo(null);
    if (!ready || !scope) return;
    void api.kbDraftScope(scope).then(setInfo);
  }, [scope, ready]);
  useEffect(() => window.suku.on((e) => e.type === 'kb-draft-progress' && setProgress({ done: e.done, total: e.total })), []);

  const start = async () => {
    if (!scope) return;
    setBusy(true);
    setProgress({ done: 0, total: info?.requests ?? 1 });
    const r = await attempt(() => api.kbAiDraft(scope));
    setBusy(false);
    setProgress(null);
    if (r) {
      setResult(r);
      onDone();
    }
  };
  return (
    <Modal
      title={<><Icon name="wand" /> AI 起草知识条目</>} onClose={onClose} width={640}
      footer={result ? <button className="btn btn-primary" onClick={onClose} data-testid="kb-draft-close">去「待确认」看草稿</button> : (
        <>
          <button className="btn" onClick={onClose}>取消</button>
          {ready && <button className="btn btn-primary" onClick={start} disabled={busy || !info || !info.files.length} data-testid="kb-draft-start">{busy ? <><span className="spinner" /> 正在起草…</> : '开始起草'}</button>}
        </>
      )}
    >
      {!ready ? (
        <div data-testid="kb-draft-off">
          <div className="kb-ai off"><Icon name="wand" size={14} /> AI 起草：<b>未开启</b></div>
          <p className="kb-p">文枢默认不联网、不用 AI。打开之后，AI 起草会把你选的文件里提取出的文字发给你填写的模型地址，让它整理成一问一答的草稿；草稿要你确认才进知识库。</p>
          <button className="btn btn-primary" onClick={onSettings} data-testid="kb-draft-settings">去设置 → AI 模型</button>
        </div>
      ) : result ? (
        <div className="result" data-testid="kb-draft-result">
          <h3>起草完成：{result.created} 条草稿已放进「待确认」</h3>
          <p>发送了 {result.filesSent} 个文件的文字，共 {result.requests} 次请求。</p>
          {(result.droppedClaims > 0 || result.droppedEntries > 0) && <p>丢掉了 {result.droppedClaims} 个在原文里找不到依据的要点{result.droppedEntries ? `，${result.droppedEntries} 条因此没有内容的条目也一并丢掉` : ''}。</p>}
          {result.badReplies > 0 && <p>有 {result.badReplies} 次请求的回答格式不对，没有采用。</p>}
          {result.duplicates > 0 && <p>{result.duplicates} 条和已有的问题重复，没有再加。</p>}
          {result.filesSkipped > 0 && <p>还有 {result.filesSkipped} 个文件超出了一次起草的上限，没有发送，可以缩小范围再来一次。</p>}
          {result.created === 0 && <p>没有得到可用的草稿。可以换个文件夹，或换一个能力强些的模型再试。</p>}
        </div>
      ) : (
        <>
          {fixed ? <div className="form-row"><span>起草范围</span><div><b>{init.label ?? '选中的文件'}</b></div></div> : (
            <div className="form-row"><span>让 AI 读哪些文件</span>
              <div className="row gap">
                <div className="seg seg-text">
                  <button type="button" className={kind === 'root' ? 'on' : ''} onClick={() => setKind('root')} data-testid="kb-draft-kind-root">按文件夹</button>
                  <button type="button" className={kind === 'category' ? 'on' : ''} onClick={() => setKind('category')} data-testid="kb-draft-kind-category">按类别</button>
                </div>
                {kind === 'root' ? (
                  <select className="input grow" value={rootId} onChange={(e) => setRootId(Number(e.target.value))} data-testid="kb-draft-root">
                    {state.roots.map((r) => <option key={r.id} value={r.id}>{r.label}{r.contentMode === 'off' ? '（没开文字搜索）' : ''}</option>)}
                  </select>
                ) : (
                  <select className="input grow" value={category} onChange={(e) => setCategory(e.target.value)} data-testid="kb-draft-category">
                    {state.categories.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                )}
              </div>
            </div>
          )}
          <div className="notice warn kb-send" data-testid="kb-draft-send">
            <b>将要发送的内容</b>
            {!info ? <div>正在统计…</div> : info.files.length === 0 ? (
              <div>这个范围里没有提取到文字的文件{info.noText ? `（${info.noText} 个文件没有文字）` : ''}。先在 设置 → 文件夹 里给文件夹打开「文字搜索」。</div>
            ) : (
              <>
                <div>下面 <b>{info.files.length}</b> 个文件提取出的文字（每个文件最多前 6000 字，共约 <b>{info.chars}</b> 字，分 {info.requests} 次请求）会发送到：</div>
                <div className="mono kb-send-to">{ai?.baseUrl}　模型 {ai?.model}{ai?.local ? '（本机，不出这台电脑）' : ''}</div>
                <div>只发文字和文件名；不发原文件、不发路径、不发其它文件、标签或密码保险箱里的任何东西。</div>
                {(info.noText > 0 || info.skipped > 0) && <div className="small">{info.noText ? `另有 ${info.noText} 个文件没有提取到文字，不发送。` : ''}{info.skipped ? `还有 ${info.skipped} 个文件超出一次起草的上限，这次不发送。` : ''}</div>}
              </>
            )}
          </div>
          {info && info.files.length > 0 && (
            <div className="kb-send-files" data-testid="kb-draft-files">
              {info.files.map((x) => <div key={x.id} className="kb-send-file"><Icon name="file" size={13} /> <span className="grow">{x.name}</span><span className="muted small">{x.total > x.chars ? `前 ${x.chars} 字（共 ${x.total}）` : `${x.chars} 字`}</span></div>)}
            </div>
          )}
          {progress && <div className="progress" style={{ marginTop: 10 }}><div style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} /><span>正在起草 {Math.min(progress.done + 1, progress.total)} / {progress.total}…</span></div>}
          <p className="muted small kb-p" style={{ marginTop: 10, marginBottom: 0 }}>起草结果不会直接进知识库：先放在「待确认」，每个要点都带着它引用的原文，你确认或修改后才入库。</p>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ 导出岗位手册

function ExportModal({ state, types, onClose }: { state: AppState; types: string[]; onClose: () => void }) {
  const [title, setTitle] = useState('岗位手册');
  const [selTypes, setSelTypes] = useState<string[]>([]);
  const [selTags, setSelTags] = useState<string[]>([]);
  const [owners, setOwners] = useState<KbOwner[]>(['company', 'unset']);
  const [personal, setPersonal] = useState(false);
  const [preview, setPreview] = useState<{ total: number; stale: number; personal: number } | null>(null);
  const [done, setDone] = useState<{ file: string; total: number; format: string } | null>(null);
  const opts = useMemo(() => ({ title, types: selTypes, tags: selTags, owners, includePersonal: personal }), [title, selTypes, selTags, owners, personal]);
  useEffect(() => {
    void api.kbExportPreview(opts).then(setPreview);
  }, [selTypes, selTags, owners, personal]);
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const run = async (format: 'docx' | 'md') => {
    const r = await attempt(() => api.kbExport(format, opts));
    if (r) {
      setDone({ file: r.file, total: r.total, format });
      toast(`已导出 ${r.total} 条知识`, 'ok');
    }
  };
  const hiddenPersonal = preview ? preview.personal : 0;
  return (
    <Modal
      title={<><Icon name="open" /> 导出岗位手册</>} onClose={onClose} width={620}
      footer={<>
        <span className="muted small" data-testid="kb-export-count">{preview ? `将导出 ${preview.total} 条${preview.stale ? `，其中 ${preview.stale} 条标为「可能过期」` : ''}` : ''}</span>
        <span className="spacer" />
        <button className="btn" onClick={onClose}>关闭</button>
        <button className="btn" onClick={() => run('md')} disabled={!preview?.total} data-testid="kb-export-md">导出 Markdown</button>
        <button className="btn btn-primary" onClick={() => run('docx')} disabled={!preview?.total} data-testid="kb-export-docx">导出 Word</button>
      </>}
    >
      <p className="kb-p muted">把知识库整理成一份可以交接、可以打印的手册：封面、按类型排的目录、每条的回答和出处（文件名 + 位置）。标了「可能过期」的会在手册里注明。</p>
      <label className="form-row"><span>手册标题</span><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} data-testid="kb-export-title" /></label>
      <div className="form-row"><span>类型 <span className="muted">（不选 = 全部）</span></span>
        <div className="multi">{types.map((t) => <button key={t} type="button" className={`chip ${selTypes.includes(t) ? 'chip-on' : ''}`} onClick={() => setSelTypes(toggle(selTypes, t))} data-testid="kb-export-type">{t}</button>)}</div>
      </div>
      <div className="form-row"><span>标签 <span className="muted">（不选 = 不按标签筛）</span></span>
        <div className="multi">
          {selTags.map((t) => <span key={t} className="chip chip-on">{t}<button className="chip-x" onClick={() => setSelTags(selTags.filter((x) => x !== t))}>×</button></span>)}
          <select className="input input-sm" value="" onChange={(e) => e.target.value && setSelTags([...new Set([...selTags, e.target.value])])} data-testid="kb-export-tag">
            <option value="">加一个标签…</option>
            {state.tags.map((t) => <option key={t.id} value={t.name}>{'　'.repeat(t.depth)}{t.name}</option>)}
          </select>
        </div>
      </div>
      <div className="form-row"><span>归属</span>
        <div className="row gap center">
          {(['company', 'unset'] as KbOwner[]).map((o) => (
            <label key={o} className="checkbox"><input type="checkbox" checked={owners.includes(o)} onChange={() => setOwners(toggle(owners, o))} data-testid={`kb-export-owner-${o}`} /> {OWNER_LABEL[o]}</label>
          ))}
        </div>
      </div>
      <label className="form-row checkbox kb-personal">
        <input type="checkbox" checked={personal} onChange={(e) => setPersonal(e.target.checked)} data-testid="kb-export-personal" />
        <span>包含归属为「个人」的条目{hiddenPersonal ? `（${hiddenPersonal} 条）` : ''}<span className="muted">　默认不包含：个人经验由你自己决定要不要写进交接手册</span></span>
      </label>
      {done && <div className="result" data-testid="kb-export-done"><h3>已导出 {done.total} 条</h3><p className="path">{done.file}</p></div>}
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ file detail panel

/** The 知识库 section of a file's detail panel: 「引用它的知识 N」 and 「从此文件新建知识」. */
export function KbFileSection({ file, state, dataVersion, onOpenEntry, onNew, onAiDraft, onSettings }: {
  file: { id: number; name: string }; state: AppState; dataVersion: number; onOpenEntry: (id: number) => void; onNew: () => void; onAiDraft: () => void; onSettings: () => void;
}) {
  const [list, setList] = useState<KbEntry[]>([]);
  useEffect(() => {
    let live = true;
    void api.kbForFile(file.id).then((r) => live && setList(r), () => undefined);
    return () => {
      live = false;
    };
  }, [file.id, dataVersion]);
  return (
    <section data-testid="detail-kb">
      <h4><Icon name="book" size={14} /> <span data-testid="detail-kb-count">引用它的知识 {list.length}</span></h4>
      {list.length === 0 ? <div className="muted small">还没有知识条目引用这个文件。</div> : list.map((e) => (
        <div key={e.id} className="kb-ref" onClick={() => onOpenEntry(e.id)} title="打开这条知识" data-testid="detail-kb-entry">
          <span className="kb-ref-q">{e.question}</span>
          {e.stale && <span className="kb-pill warn">可能过期</span>}
        </div>
      ))}
      <div className="row gap center kb-file-actions">
        <button className="btn btn-xs" onClick={onNew} data-testid="detail-kb-new"><Icon name="plus" size={13} /> 从此文件新建知识</button>
        {state.ai.ready ? (
          <button className="btn btn-xs" onClick={onAiDraft} data-testid="detail-kb-ai"><Icon name="wand" size={13} /> AI 起草</button>
        ) : (
          <span className="muted small" data-testid="detail-kb-ai-off">AI 起草：未开启 <button className="link" onClick={onSettings}>去设置</button></span>
        )}
      </div>
    </section>
  );
}
