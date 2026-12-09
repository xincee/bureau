import React, { useEffect, useMemo, useState } from 'react';
import {
  api,
  type AppState,
  type ApplyFileAnalysisItem,
  type FileAiConfidence,
  type FileAiOwner,
  type FileAnalysisPreviewItem,
  type FileAnalysisResult,
} from './api';
import { attempt, Icon, Modal, toast } from './ui';

interface EditableRow extends FileAnalysisResult {
  checked: boolean;
  applyCategory: boolean;
  writeNote: boolean;
  queueForOrganize: boolean;
  tagsText: string;
}

const CONF_LABEL: Record<FileAiConfidence, string> = {
  high: '把握高',
  medium: '一般',
  low: '拿不准',
};

export function FileAiModal({
  fileIds,
  state,
  onClose,
  onChanged,
  onSettings,
  onOpenOrganize,
}: {
  fileIds: number[];
  state: AppState;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
  onSettings: () => void;
  onOpenOrganize: (rootId: number) => void;
}) {
  const ready = state.ai.ready;
  const [preview, setPreview] = useState<{ files: FileAnalysisPreviewItem[]; skipped: number; isLocal: boolean } | null>(null);
  const [includeImages, setIncludeImages] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; currentName: string } | null>(null);
  const [rows, setRows] = useState<EditableRow[] | null>(null);
  const [applied, setApplied] = useState<{ applied: number; queued: number; rootIds: number[] } | null>(null);

  useEffect(() => {
    setRows(null);
    setApplied(null);
    setPreview(null);
    if (!ready || !fileIds.length) return;
    void api.aiFileAnalyzePreview(fileIds).then(setPreview).catch((e) => toast(e?.message ?? String(e), 'error'));
  }, [fileIds.join(','), ready]);

  useEffect(() => {
    return window.suku.on((e) => {
      if (e.type === 'file-ai-progress') {
        setProgress({ done: Number(e.done ?? 0), total: Number(e.total ?? 0), currentName: String(e.currentName ?? '') });
      }
    });
  }, []);

  const startAnalyze = async () => {
    if (!preview?.files.length) return;
    setBusy(true);
    setProgress({ done: 0, total: preview.files.length, currentName: preview.files[0]?.name ?? '' });
    const res = await attempt(() => api.aiAnalyzeFiles(preview.files.map((f) => f.id), { includeImages }));
    setBusy(false);
    setProgress(null);
    if (res) {
      setRows(
        res.results.map((r) => ({
          ...r,
          checked: !r.error,
          applyCategory: !r.error && !!r.category,
          writeNote: !r.error && !!r.summary,
          queueForOrganize: !r.error,
          tagsText: r.tags.join(' '),
        })),
      );
    }
  };

  const updateRow = (fileId: number, patch: Partial<EditableRow>) => {
    setRows((prev) => (prev ? prev.map((r) => (r.fileId === fileId ? { ...r, ...patch } : r)) : prev));
  };

  const selectedRows = useMemo(() => (rows ? rows.filter((r) => r.checked) : []), [rows]);

  const readonlyQueuedRoots = useMemo(() => {
    if (!rows) return [];
    const rootById = new Map(state.roots.map((r) => [r.id, r]));
    const seen = new Set<number>();
    const list: { id: number; label: string }[] = [];
    for (const r of rows) {
      if (!r.checked || !r.queueForOrganize) continue;
      const root = rootById.get(r.rootId);
      if (root && root.mode === 'readonly' && !seen.has(root.id)) {
        seen.add(root.id);
        list.push({ id: root.id, label: root.label });
      }
    }
    return list;
  }, [rows, state.roots]);

  const applySelected = async () => {
    if (!selectedRows.length) return;
    const payload: ApplyFileAnalysisItem[] = selectedRows.map((r) => ({
      fileId: r.fileId,
      applyCategory: r.applyCategory && !!r.category,
      category: r.category,
      tags: r.tagsText
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 4),
      summary: r.summary,
      writeNote: r.writeNote,
      owner: r.owner,
      queueForOrganize: r.queueForOrganize,
      suggestedFolder: r.suggestedFolder,
      suggestedName: r.suggestedName,
    }));
    setBusy(true);
    const res = await attempt(() => api.aiApplyFileAnalyses(payload), '已保存 AI 分析建议');
    setBusy(false);
    if (res) {
      setApplied(res);
      await onChanged();
    }
  };

  const switchToManaged = async (rootId: number, label: string) => {
    await attempt(async () => {
      await api.setRootMode(rootId, 'managed');
      await onChanged();
    }, `已将「${label}」切为托管（允许自动整理改位置）`);
  };

  return (
    <Modal
      title={<><Icon name="wand" /> AI 分析文件与归档建议</>}
      onClose={onClose}
      width={980}
      className="v5-fileai-modal"
      footer={
        !ready ? (
          <>
            <button className="btn" onClick={onClose}>关闭</button>
            <button className="btn btn-primary" onClick={onSettings} data-testid="fileai-settings">去设置 → AI 模型</button>
          </>
        ) : applied ? (
          <>
            <button className="btn" onClick={onClose}>完成</button>
            {applied.queued > 0 && applied.rootIds[0] && (
              <button
                className="btn btn-primary"
                onClick={() => onOpenOrganize(applied.rootIds[0])}
                data-testid="fileai-open-organize"
              >
                <Icon name="wand" size={14} /> 去自动整理预览（改动原文件位置）
              </button>
            )}
          </>
        ) : rows ? (
          <>
            <button className="btn" onClick={onClose}>取消</button>
            <button
              className="btn"
              onClick={() => setRows(rows.map((r) => ({ ...r, checked: !r.error })))}
              disabled={busy}
            >
              全选可用项
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !selectedRows.length}
              onClick={applySelected}
              data-testid="fileai-apply"
            >
              <Icon name="check" size={14} /> 采纳选中建议（{selectedRows.length} 个）
            </button>
          </>
        ) : (
          <>
            <button className="btn" onClick={onClose}>取消</button>
            <button
              className="btn btn-primary"
              disabled={busy || !preview || !preview.files.length}
              onClick={startAnalyze}
              data-testid="fileai-start"
            >
              {busy ? <><span className="spinner" /> 正在分析…</> : `开始分析（${preview?.files.length ?? 0} 个文件）`}
            </button>
          </>
        )
      }
    >
      {!ready ? (
        <div className="v5-fileai-off" data-testid="fileai-off">
          <div className="kb-ai off"><Icon name="wand" size={14} /> AI 模型：<b>未开启</b></div>
          <p className="muted">
            开启本机模型（例如 Ollama + qwen2.5vl:7b）后，文枢可以直接读文档内容、看图片/截图，告诉你每个文件是什么，并给出建议目录和新文件名；你点确认后才会写入备注或挪动文件。
          </p>
        </div>
      ) : applied ? (
        <div className="result" data-testid="fileai-applied">
          <h3>已采纳 {applied.applied} 个文件的分析结果</h3>
          <p>
            已更新分类、标签、文件备注和归属记录
            {applied.queued > 0 ? `；其中 ${applied.queued} 个文件已加入「自动整理」队列，可在预览确认后真实移动到建议目录并改名。` : '。'}
          </p>
          {applied.queued > 0 && readonlyQueuedRoots.length > 0 && (
            <div className="notice warn" style={{ marginTop: 12 }}>
              <div>以下文件夹目前是「只读」模式（只建索引、不允许改原文件位置）：{readonlyQueuedRoots.map((r) => r.label).join('、')}</div>
              <div className="row gap" style={{ marginTop: 8 }}>
                {readonlyQueuedRoots.map((r) => (
                  <button key={r.id} className="btn btn-sm" onClick={() => void switchToManaged(r.id, r.label)}>
                    把「{r.label}」切为托管
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : rows ? (
        <div className="v5-fileai-review" data-testid="fileai-review">
          <div className="v5-fileai-toolbar">
            <span>共分析 <b>{rows.length}</b> 个文件，已选 <b>{selectedRows.length}</b> 个待采纳。你可以直接微调分类、目录和新名字：</span>
          </div>
          {readonlyQueuedRoots.length > 0 && (
            <div className="notice warn" style={{ marginBottom: 10 }}>
              <div>提示：{readonlyQueuedRoots.map((r) => `「${r.label}」`).join('、')} 当前是「只读」模式，若希望稍后真正挪动里面的文件，需要先切为托管模式：</div>
              <div className="row gap" style={{ marginTop: 6 }}>
                {readonlyQueuedRoots.map((r) => (
                  <button key={r.id} className="btn btn-xs" onClick={() => void switchToManaged(r.id, r.label)}>
                    将「{r.label}」设为托管
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="v5-fileai-list">
            {rows.map((r) => (
              <div key={r.fileId} className={`v5-fileai-card ${r.checked ? 'on' : ''} ${r.error ? 'has-err' : ''}`} data-testid={`fileai-row-${r.fileId}`}>
                <div className="v5-fileai-card-head">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={r.checked}
                      onChange={(e) => updateRow(r.fileId, { checked: e.target.checked })}
                    />
                    <b>{r.fileName}</b>
                  </label>
                  <div className="row gap center">
                    {r.usedImage && <span className="mini-badge cur">看图</span>}
                    {r.usedTextChars > 0 && <span className="mini-badge">读文 {r.usedTextChars} 字</span>}
                    <span className={`v5-fileai-conf conf-${r.confidence}`}>{CONF_LABEL[r.confidence]}</span>
                  </div>
                </div>
                {r.error ? (
                  <div className="notice warn">分析出错：{r.error}</div>
                ) : (
                  <>
                    <div className="v5-fileai-field">
                      <span>它是什么（写入备注）</span>
                      <input
                        className="input input-sm"
                        value={r.summary}
                        onChange={(e) => updateRow(r.fileId, { summary: e.target.value })}
                      />
                    </div>
                    <div className="v5-fileai-grid">
                      <label className="v5-fileai-field">
                        <span>分类</span>
                        <select
                          className="input input-sm"
                          value={r.category ?? ''}
                          onChange={(e) => updateRow(r.fileId, { category: e.target.value || null, applyCategory: !!e.target.value })}
                        >
                          <option value="">保持未分类</option>
                          {state.categories.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                      </label>
                      <label className="v5-fileai-field">
                        <span>归属初猜</span>
                        <select
                          className="input input-sm"
                          value={r.owner}
                          onChange={(e) => updateRow(r.fileId, { owner: e.target.value as FileAiOwner })}
                        >
                          <option value="company">公司</option>
                          <option value="personal">个人</option>
                          <option value="unset">未定</option>
                        </select>
                      </label>
                      <label className="v5-fileai-field">
                        <span>建议标签</span>
                        <input
                          className="input input-sm"
                          value={r.tagsText}
                          onChange={(e) => updateRow(r.fileId, { tagsText: e.target.value })}
                          placeholder="空格或逗号分隔"
                        />
                      </label>
                    </div>
                    <div className="v5-fileai-move">
                      <label className="checkbox small">
                        <input
                          type="checkbox"
                          checked={r.queueForOrganize}
                          onChange={(e) => updateRow(r.fileId, { queueForOrganize: e.target.checked })}
                        />
                        加入自动整理队列（按以下建议移动位置与改名）
                      </label>
                      {r.queueForOrganize && !r.category && (
                        <span className="muted small">（提示：需先选一个分类才会在自动整理里生效）</span>
                      )}
                    </div>
                    {r.queueForOrganize && (
                      <div className="v5-fileai-grid-2">
                        <label className="v5-fileai-field">
                          <span>建议子目录（相对「{r.rootLabel}」）</span>
                          <input
                            className="input input-sm mono"
                            value={r.suggestedFolder}
                            onChange={(e) => updateRow(r.fileId, { suggestedFolder: e.target.value })}
                          />
                        </label>
                        <label className="v5-fileai-field">
                          <span>建议新文件名（不含 .{r.ext || 'ext'}）</span>
                          <input
                            className="input input-sm mono"
                            value={r.suggestedName}
                            onChange={(e) => updateRow(r.fileId, { suggestedName: e.target.value })}
                          />
                        </label>
                      </div>
                    )}
                    <div className="muted small">依据：{r.reason}</div>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="v5-fileai-prep" data-testid="fileai-prep">
          {!preview ? (
            <div className="muted">正在准备文件清单…</div>
          ) : (
            <>
              <div className="notice">
                {preview.isLocal
                  ? '当前使用的是本机模型（127.0.0.1），文件内容和图片只在本机处理，不会发往外网。'
                  : '当前配置的是远程模型地址，点击「开始分析」后会将下方文件摘要（及所选图片）发往该地址。'}
              </div>
              <label className="form-row checkbox" style={{ marginTop: 10 }}>
                <input type="checkbox" checked={includeImages} onChange={(e) => setIncludeImages(e.target.checked)} />
                同时把图片 / 缩略图发给视觉模型识别画面内容（推荐用于 qwen2.5vl 等视觉模型）
              </label>
              <div className="v5-fileai-scope">
                待分析 <b>{preview.files.length}</b> 个文件{preview.skipped > 0 ? `（已跳过 ${preview.skipped} 个离线/不存在或超出单批 50 个上限的文件）` : ''}：
              </div>
              <div className="v5-fileai-preview-list">
                {preview.files.map((f) => (
                  <div key={f.id} className="v5-fileai-preview-row">
                    <span className="v5-fileai-preview-name" title={f.name}>{f.name}</span>
                    <span className="muted small">{f.rootLabel}（{f.rootMode === 'managed' ? '托管' : '只读'}）</span>
                    <span className="row gap">
                      {f.hasText && <span className="mini-badge">文本</span>}
                      {f.hasImage && includeImages && <span className="mini-badge cur">图片</span>}
                    </span>
                  </div>
                ))}
              </div>
              {busy && progress && (
                <div className="progress" style={{ marginTop: 12 }}>
                  <div style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} />
                  <span>正在分析 {progress.done}/{progress.total}{progress.currentName ? ` · ${progress.currentName}` : ''}</span>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
