import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  BOARD_PERSPECTIVES,
  type AppState,
  type BoardItem,
  type ConflictResolution,
  type DiscoverySuggestion,
  type HarvestApplyItem,
  type HarvestApplyResult,
  type HarvestCandidate,
  type HarvestScope,
} from './api';
import { frameOf } from '../core/projects';
import { attempt, Icon, Modal, toast } from './ui';

interface EditableHarvestRow extends HarvestCandidate {
  checked: boolean;
  resolution: ConflictResolution;
}

const ACTION_LABEL: Record<HarvestCandidate['action'], string> = {
  create: '新建',
  merge: '合并补充',
  conflict: '口径冲突',
};

const ACTION_ORDER: HarvestCandidate['action'][] = ['conflict', 'merge', 'create'];

const PERSPECTIVE_HINT: Record<string, string> = {
  通用洞察: '提取核心逻辑、关键支撑与下一步建议',
  找商业机会: '关注客户需求、报价空间与可拓展的成交机会',
  复盘找原因: '追问问题根因、卡点链路与后续防错机制',
  对比优劣: '比较方案差异、成本取舍与适用边界',
  提炼成SOP: '沉淀成标准步骤、交接清单与检查要点',
  给以后自己生意复用: '提炼跨项目可复用的规律、经验与避坑点',
};

export function BoardHarvestModal({
  projectId,
  state,
  items,
  selectedIds,
  initialScopeKind,
  onClose,
  onApplied,
  onSettings,
}: {
  projectId: number;
  state: AppState;
  items: BoardItem[];
  selectedIds: string[];
  initialScopeKind?: 'board' | 'frame' | 'selection';
  onClose: () => void;
  onApplied: (res: HarvestApplyResult) => Promise<void> | void;
  onSettings?: () => void;
}) {
  const frames = useMemo(() => items.filter((i) => i.type === 'frame'), [items]);
  const nonFrameSelected = useMemo(() => {
    const valid = new Set(items.filter((i) => i.type !== 'frame').map((i) => i.id));
    return selectedIds.filter((id) => valid.has(id));
  }, [items, selectedIds]);

  const initialFrameId = useMemo(() => {
    const pickedFrame = frames.find((f) => selectedIds.includes(f.id));
    if (pickedFrame) return pickedFrame.id;
    const firstCard = items.find((i) => nonFrameSelected.includes(i.id));
    if (firstCard) {
      const parent = frameOf(firstCard, frames);
      if (parent) return parent.id;
    }
    return frames[0]?.id ?? '';
  }, [frames, items, nonFrameSelected, selectedIds]);

  const [scopeKind, setScopeKind] = useState<'board' | 'frame' | 'selection'>(
    initialScopeKind ?? (nonFrameSelected.length ? 'selection' : 'board'),
  );
  const [frameId, setFrameId] = useState<string>(initialFrameId);
  const [analyzing, setAnalyzing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [meta, setMeta] = useState<{ skippedLinkedCount: number; sourceItemCount: number } | null>(null);
  const [rows, setRows] = useState<EditableHarvestRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const ready = state.ai.ready;

  const currentScope = (kind = scopeKind, fid = frameId): HarvestScope | null => {
    if (kind === 'board') return { kind: 'board' };
    if (kind === 'frame') return fid ? { kind: 'frame', frameId: fid } : null;
    return nonFrameSelected.length ? { kind: 'selection', itemIds: nonFrameSelected } : null;
  };

  const runAnalyze = async (kind = scopeKind, fid = frameId) => {
    if (!ready) return;
    const scope = currentScope(kind, fid);
    if (!scope) {
      setRows([]);
      setMeta({ skippedLinkedCount: 0, sourceItemCount: 0 });
      setError(kind === 'frame' ? '请先在画布上创建并选择一个分组框' : '当前没有选中的卡片');
      return;
    }
    const seq = ++seqRef.current;
    setAnalyzing(true);
    setError(null);
    try {
      const res = await api.boardHarvestAnalyze(projectId, scope);
      if (seq !== seqRef.current) return;
      setMeta({ skippedLinkedCount: res.skippedLinkedCount, sourceItemCount: res.sourceItemCount });
      setRows(
        res.candidates.map((c) => ({
          ...c,
          checked: true,
          resolution: 'keep_old',
        })),
      );
    } catch (e: any) {
      if (seq !== seqRef.current) return;
      setRows(null);
      setError(e?.message ?? String(e));
    } finally {
      if (seq === seqRef.current) setAnalyzing(false);
    }
  };

  useEffect(() => {
    if (ready) void runAnalyze(scopeKind, frameId);
  }, [projectId, ready]);

  const switchScope = (next: 'board' | 'frame' | 'selection') => {
    setScopeKind(next);
    if (ready) void runAnalyze(next, frameId);
  };

  const changeFrame = (fid: string) => {
    setFrameId(fid);
    setScopeKind('frame');
    if (ready) void runAnalyze('frame', fid);
  };

  const updateRow = (id: string, patch: Partial<EditableHarvestRow>) => {
    setRows((prev) => (prev ? prev.map((r) => (r.id === id ? { ...r, ...patch } : r)) : prev));
  };

  const checkedRows = useMemo(() => (rows ? rows.filter((r) => r.checked) : []), [rows]);

  const grouped = useMemo(() => {
    if (!rows) return [];
    return ACTION_ORDER.map((action) => ({
      action,
      label: ACTION_LABEL[action],
      items: rows.filter((r) => r.action === action),
    })).filter((g) => g.items.length > 0);
  }, [rows]);

  const handleApply = async () => {
    if (!checkedRows.length) return;
    const payload: HarvestApplyItem[] = checkedRows.map((r) => ({
      action: r.action,
      resolution: r.action === 'conflict' ? r.resolution : undefined,
      targetEntryId: r.targetEntryId,
      question: r.question,
      answer: r.answer,
      type: r.type,
      sources: r.sources,
      sourceItemIds: r.sourceItemIds,
    }));
    setApplying(true);
    const res = await attempt(() => api.boardHarvestApply(projectId, payload));
    setApplying(false);
    if (res) {
      const parts = [
        res.created ? `新建 ${res.created}` : '',
        res.merged ? `合并 ${res.merged}` : '',
        res.replaced ? `覆盖 ${res.replaced}` : '',
        res.keptOld ? `保留旧条 ${res.keptOld}` : '',
      ].filter(Boolean);
      toast(parts.length ? `知识整合完成：${parts.join(' · ')}` : '已处理所选条目', 'ok');
      await onApplied(res);
      onClose();
    }
  };

  return (
    <Modal
      title={<><Icon name="book" /> 看板摘取知识整合</>}
      onClose={onClose}
      width={980}
      className="v5-harvest-modal"
      footer={
        !ready ? (
          <>
            <button className="btn" onClick={onClose}>关闭</button>
            {onSettings && (
              <button className="btn btn-primary" onClick={onSettings} data-testid="board-harvest-settings">
                去设置 → AI 模型
              </button>
            )}
          </>
        ) : (
          <>
            <button className="btn" onClick={onClose} disabled={applying}>取消</button>
            {rows && rows.length > 0 && (
              <button
                className="btn"
                onClick={() => setRows(rows.map((r) => ({ ...r, checked: checkedRows.length < rows.length })))}
                disabled={analyzing || applying}
              >
                {checkedRows.length < rows.length ? '全选' : '全不选'}
              </button>
            )}
            <button
              className="btn"
              onClick={() => void runAnalyze(scopeKind, frameId)}
              disabled={analyzing || applying}
              data-testid="board-harvest-analyze"
            >
              <Icon name="refresh" size={14} /> 重新分析
            </button>
            <button
              className="btn btn-primary"
              disabled={analyzing || applying || !checkedRows.length}
              onClick={() => void handleApply()}
              data-testid="board-harvest-apply"
            >
              {applying ? <><span className="spinner" /> 正在入库…</> : <><Icon name="check" size={14} /> 采纳选中并入库（{checkedRows.length}）</>}
            </button>
          </>
        )
      }
    >
      {!ready ? (
        <div className="v5-fileai-off" data-testid="board-harvest-ai-off">
          <div className="kb-ai off"><Icon name="wand" size={14} /> AI 模型：<b>未开启</b></div>
          <p className="muted">
            开启本机或云端 AI 模型后，文枢会自动梳理看板上的文件、便签与分析洞察卡，对照已有知识库识别「新建 / 合并补充 / 口径冲突」并附带完整文件出处。
          </p>
        </div>
      ) : (
        <div className="v5-harvest-wrap" data-testid="board-harvest-modal">
          <div className="v5-harvest-scope-bar">
            <span className="muted small">摘取范围：</span>
            <div className="seg seg-text">
              <button
                className={scopeKind === 'board' ? 'on' : ''}
                onClick={() => switchScope('board')}
                disabled={analyzing || applying}
                data-testid="harvest-scope-board"
              >
                整张看板
              </button>
              <button
                className={scopeKind === 'frame' ? 'on' : ''}
                onClick={() => switchScope('frame')}
                disabled={analyzing || applying || !frames.length}
                data-testid="harvest-scope-frame"
              >
                当前分组框{frames.length ? '' : '（无）'}
              </button>
              <button
                className={scopeKind === 'selection' ? 'on' : ''}
                onClick={() => switchScope('selection')}
                disabled={analyzing || applying || !nonFrameSelected.length}
                data-testid="harvest-scope-selection"
              >
                已选卡片（{nonFrameSelected.length}）
              </button>
            </div>
            {scopeKind === 'frame' && frames.length > 0 && (
              <select
                className="input input-sm"
                value={frameId}
                onChange={(e) => changeFrame(e.target.value)}
                disabled={analyzing || applying}
                data-testid="harvest-frame-select"
              >
                {frames.map((f) => (
                  <option key={f.id} value={f.id}>{f.text || '未命名分组'}</option>
                ))}
              </select>
            )}
            <span className="spacer" />
            {meta && !analyzing && (
              <span className="muted small" data-testid="harvest-meta">
                待审 {rows?.length ?? 0} 条 · 扫描 {meta.sourceItemCount} 张卡
                {meta.skippedLinkedCount > 0 ? ` · 已跳过 ${meta.skippedLinkedCount} 张已入库卡` : ''}
              </span>
            )}
          </div>

          {analyzing && (
            <div className="v5-harvest-loading" data-testid="harvest-loading">
              <span className="spinner" /> 正在梳理画布卡片内容并比对知识库…
            </div>
          )}

          {error && !analyzing && (
            <div className="notice warn" data-testid="harvest-error">{error}</div>
          )}

          {!analyzing && rows && rows.length === 0 && !error && (
            <div className="empty-state" data-testid="harvest-empty">
              <h3>没有新的可摘取知识</h3>
              <p className="muted">
                {meta?.skippedLinkedCount
                  ? `范围内 ${meta.skippedLinkedCount} 张卡片已经关联到知识库（不重复摘取）；你可以调整范围或新增笔记后再试。`
                  : '当前范围内没有足够的文件、便签或衍生洞察卡片。'}
              </p>
            </div>
          )}

          {!analyzing && grouped.length > 0 && (
            <div className="v5-harvest-groups" data-testid="harvest-review-list">
              {grouped.map((g) => (
                <div key={g.action} className="v5-harvest-group" data-testid={`harvest-group-${g.action}`}>
                  <div className="v5-harvest-group-head">
                    <span className={`v5-harvest-badge is-${g.action}`}>{g.label}</span>
                    <span className="muted small">{g.items.length} 条</span>
                  </div>
                  <div className="v5-harvest-cards">
                    {g.items.map((r) => (
                      <div
                        key={r.id}
                        className={`v5-harvest-card is-${r.action} ${r.checked ? 'on' : 'off'}`}
                        data-testid="harvest-candidate"
                        data-harvest-action={r.action}
                      >
                        <div className="v5-harvest-card-head">
                          <label className="checkbox">
                            <input
                              type="checkbox"
                              checked={r.checked}
                              onChange={(e) => updateRow(r.id, { checked: e.target.checked })}
                              data-testid="harvest-item-check"
                            />
                            <span className={`v5-harvest-badge is-${r.action}`} data-testid={`harvest-badge-${r.action}`}>
                              {ACTION_LABEL[r.action]}
                            </span>
                          </label>
                          <select
                            className="input input-xs"
                            value={r.type}
                            onChange={(e) => updateRow(r.id, { type: e.target.value })}
                            data-testid="harvest-item-type"
                          >
                            <option value="">未分类型</option>
                            {state.kbTypes.map((t) => (
                              <option key={t} value={t}>{t}</option>
                            ))}
                          </select>
                          <span className="muted small">来源 {r.sourceItemIds.length} 张卡</span>
                          {r.action === 'conflict' && (
                            <div className="v5-harvest-resolution-wrap">
                              <span className="small muted">冲突处理：</span>
                              <select
                                className="input input-xs"
                                value={r.resolution}
                                onChange={(e) => updateRow(r.id, { resolution: e.target.value as ConflictResolution })}
                                data-testid="harvest-conflict-resolution"
                              >
                                <option value="replace">replace · 用新内容覆盖旧条</option>
                                <option value="merge">merge · 合并保留双方</option>
                                <option value="keep_old">keep_old · 保留旧条仅做关联</option>
                              </select>
                            </div>
                          )}
                        </div>

                        {r.action === 'conflict' || r.action === 'merge' ? (
                          <div className="v5-harvest-compare">
                            <div className="v5-harvest-existing">
                              <div className="v5-harvest-pane-title">
                                已有知识 #{r.targetEntryId}
                              </div>
                              <div className="v5-harvest-existing-q">{r.targetQuestion || '（无标题）'}</div>
                              <div className="v5-harvest-existing-a">{r.targetAnswer || '（暂无回答正文）'}</div>
                              {r.conflictNote && (
                                <div className="v5-harvest-conflict-note" data-testid="harvest-conflict-note">
                                  冲突点：{r.conflictNote}
                                </div>
                              )}
                            </div>
                            <div className="v5-harvest-incoming">
                              <div className="v5-harvest-pane-title">本次看板提炼（可编辑）</div>
                              <label className="v5-fileai-field">
                                <span>问题</span>
                                <input
                                  className="input input-sm"
                                  value={r.question}
                                  onChange={(e) => updateRow(r.id, { question: e.target.value })}
                                  data-testid="harvest-item-question"
                                />
                              </label>
                              <label className="v5-fileai-field">
                                <span>回答</span>
                                <textarea
                                  className="input"
                                  rows={4}
                                  value={r.answer}
                                  onChange={(e) => updateRow(r.id, { answer: e.target.value })}
                                  data-testid="harvest-item-answer"
                                />
                              </label>
                            </div>
                          </div>
                        ) : (
                          <div className="v5-harvest-create-fields">
                            <label className="v5-fileai-field">
                              <span>问题</span>
                              <input
                                className="input input-sm"
                                value={r.question}
                                onChange={(e) => updateRow(r.id, { question: e.target.value })}
                                data-testid="harvest-item-question"
                              />
                            </label>
                            <label className="v5-fileai-field">
                              <span>回答</span>
                              <textarea
                                className="input"
                                rows={3}
                                value={r.answer}
                                onChange={(e) => updateRow(r.id, { answer: e.target.value })}
                                data-testid="harvest-item-answer"
                              />
                            </label>
                          </div>
                        )}

                        {r.sources.length > 0 && (
                          <div className="v5-harvest-sources">
                            <span className="muted small">文件出处：</span>
                            {r.sources.map((s) => (
                              <span key={`${s.fileId}-${s.location}`} className="chip" title={s.snippet || s.location}>
                                <Icon name="file" size={12} /> {s.name}{s.location ? ` · ${s.location}` : ''}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

export function BoardPerspectiveDialog({
  title,
  subtitle,
  kind,
  defaultPerspective = '通用洞察',
  busy = false,
  onClose,
  onSubmit,
}: {
  title: string;
  subtitle: string;
  kind: 'relation' | 'synthesis';
  defaultPerspective?: string;
  busy?: boolean;
  onClose: () => void;
  onSubmit: (perspective: string, customPrompt: string) => Promise<void> | void;
}) {
  const [perspective, setPerspective] = useState<string>(defaultPerspective || '通用洞察');
  const [customPrompt, setCustomPrompt] = useState('');

  const handleGo = () => {
    if (busy) return;
    void onSubmit(perspective, customPrompt.trim());
  };

  return (
    <Modal
      title={<><Icon name="ai" /> {title}</>}
      onClose={busy ? () => {} : onClose}
      width={560}
      className={`v5-persp-modal is-${kind}`}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button
            className="btn btn-primary"
            onClick={handleGo}
            disabled={busy}
            data-testid="board-perspective-submit"
          >
            {busy ? <><span className="spinner" /> 正在分析生卡…</> : <><Icon name="wand" size={14} /> 开始分析生卡</>}
          </button>
        </>
      }
    >
      <div className="v5-persp-body" data-testid="board-perspective-dialog">
        <div className={`v5-persp-banner is-${kind}`}>{subtitle}</div>
        <div className="v5-subhead">选择分析视角</div>
        <div className="v5-persp-grid">
          {BOARD_PERSPECTIVES.map((p) => (
            <button
              key={p}
              type="button"
              className={`v5-persp-opt ${perspective === p ? 'on' : ''}`}
              onClick={() => setPerspective(p)}
              disabled={busy}
              data-testid={`perspective-opt-${p}`}
            >
              <b>{p}</b>
              <span className="muted small">{PERSPECTIVE_HINT[p] ?? ''}</span>
            </button>
          ))}
        </div>
        <label className="form-row" style={{ marginTop: 12, marginBottom: 0 }}>
          <span>补充追问（可选，1 句话）</span>
          <input
            className="input"
            placeholder="例如：重点看看对交期、报价和后续复购有什么影响？"
            value={customPrompt}
            onChange={(e) => setCustomPrompt(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleGo()}
            disabled={busy}
            data-testid="board-perspective-custom"
          />
        </label>
      </div>
    </Modal>
  );
}

export function BoardDiscoverPanel({
  suggestions,
  busy,
  busyId,
  onRefresh,
  onAccept,
  onDismiss,
  onFocus,
  onClose,
}: {
  suggestions: DiscoverySuggestion[];
  busy: boolean;
  busyId: string | null;
  onRefresh: () => void;
  onAccept: (s: DiscoverySuggestion) => void;
  onDismiss: (id: string) => void;
  onFocus: (s: DiscoverySuggestion) => void;
  onClose: () => void;
}) {
  return (
    <div className="pb-drawer v5-discover-panel" onMouseDown={(e) => e.stopPropagation()} data-testid="board-discover-panel">
      <div className="row center gap" style={{ marginBottom: 2 }}>
        <Icon name="ai" size={15} />
        <b>发现隐藏关联</b>
        {suggestions.length > 0 && <span className="pill">{suggestions.length}</span>}
        <span className="spacer" />
        <button className="icon-btn" title="重新扫描发现" onClick={onRefresh} disabled={busy || busyId !== null} data-testid="discover-refresh">
          <Icon name="refresh" size={14} />
        </button>
        <button className="icon-btn" title="关闭" onClick={onClose} data-testid="discover-close">
          <Icon name="x" size={14} />
        </button>
      </div>
      <div className="muted small">画布上已同步标出虚线预览；点击建议可定位卡片，采纳后立即生卡。</div>

      {busy && !suggestions.length ? (
        <div className="v5-discover-loading" data-testid="discover-loading">
          <span className="spinner" /> 正在梳理画布卡片间的潜在关联…
        </div>
      ) : !suggestions.length ? (
        <div className="muted small pad-s" data-testid="discover-empty">
          暂未发现新的高价值关联建议。可以多放几张资料卡后再点右上角刷新。
        </div>
      ) : (
        <div className="pb-drawer-list v5-discover-list">
          {suggestions.map((s) => {
            const working = busyId === s.id;
            return (
              <div
                key={s.id}
                className={`v5-discover-card is-${s.kind}`}
                data-testid="discover-item"
                data-discover-kind={s.kind}
                onClick={() => onFocus(s)}
              >
                <div className="v5-discover-card-head">
                  <span className={`v5-edge-tag is-${s.kind}`}>
                    {s.kind === 'relation'
                      ? `关联 · ${s.relationType || '潜在联系'}`
                      : `多点综合 · ${s.sourceItemIds.length} 张卡`}
                  </span>
                </div>
                <div className="v5-discover-title">{s.title}</div>
                <div className="v5-discover-reason">{s.reason}</div>
                <div className="v5-discover-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    className="btn btn-xs btn-primary"
                    disabled={busyId !== null}
                    onClick={() => onAccept(s)}
                    data-testid="discover-accept"
                  >
                    {working ? <><span className="spinner" /> 生卡中…</> : '采纳并生卡'}
                  </button>
                  <button
                    className="btn btn-xs"
                    disabled={working}
                    onClick={() => onDismiss(s.id)}
                    data-testid="discover-dismiss"
                  >
                    忽略
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
