import React, { useEffect, useState } from 'react';
import { api, daysText, fmtDate, fmtDuration, fmtSize, mediaUrl, type AppState, type FieldDef, type FileDetail, type FileRow, type ReminderItem, type VaultEntrySummary } from './api';
import { Thumb } from './Grid';
import { AddReminderModal } from './Reminders';
import { PublishModal } from './Social';
import { attempt, catColor, Icon, toast } from './ui';
import { displayCategory, useLocale } from './i18n';
import { KbFileSection } from './Knowledge';

export interface DetailKb { openEntry: (id: number) => void; newFromFile: (f: { id: number; name: string }) => void; aiDraft: (f: { id: number; name: string }) => void; aiAnalyze?: (ids: number[]) => void; settings: () => void }

export function FieldInput({ field, value, onSave, compact = false }: { field: FieldDef; value: string | undefined; onSave: (v: unknown) => void; compact?: boolean }) {
  const [v, setV] = useState(value ?? '');
  useEffect(() => setV(value ?? ''), [value, field.id]);
  const commit = (nv: unknown) => {
    if ((nv ?? '') !== (value ?? '')) onSave(nv);
  };
  switch (field.type) {
    case 'select':
      return (
        <select className="input" value={v} onChange={(e) => { setV(e.target.value); commit(e.target.value); }}>
          <option value="">{compact ? '（选择）' : '—'}</option>
          {field.options.map((o) => <option key={o} value={o}>{o}</option>)}
          {v && !field.options.includes(v) && <option value={v}>{v}</option>}
        </select>
      );
    case 'multiselect': {
      let arr: string[] = [];
      try {
        arr = v ? JSON.parse(v) : [];
      } catch {
        arr = [];
      }
      const toggle = (o: string) => {
        const next = arr.includes(o) ? arr.filter((x) => x !== o) : [...arr, o];
        const s = JSON.stringify(next);
        setV(s);
        onSave(next);
      };
      return (
        <div className="multi">
          {field.options.map((o) => (
            <button key={o} type="button" className={`chip ${arr.includes(o) ? 'chip-on' : ''}`} onClick={() => toggle(o)}>{o}</button>
          ))}
        </div>
      );
    }
    case 'bool':
      return (
        <select className="input" value={v} onChange={(e) => { setV(e.target.value); commit(e.target.value); }}>
          <option value="">—</option>
          <option value="是">是</option>
          <option value="否">否</option>
        </select>
      );
    case 'date':
      return <input className="input" type="date" value={v} onChange={(e) => setV(e.target.value)} onBlur={() => commit(v)} />;
    case 'number':
      return <input className="input" inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} onBlur={() => commit(v)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
    default:
      return <input className="input" value={v} onChange={(e) => setV(e.target.value)} onBlur={() => commit(v)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} placeholder={compact ? field.name : ''} />;
  }
}

export function Detail({ id, state, onChanged, onSelect, dataVersion = 0, onClose, onProject, onAddToProject, onStampFile, kb }: {
  id: number; state: AppState; onChanged: () => void; onSelect: (id: number) => void; dataVersion?: number;
  onClose?: () => void; onProject?: (projectId: number, itemId?: string) => void; onAddToProject?: (e: React.MouseEvent, fileId: number) => void;
  onStampFile?: (f: FileRow) => void;
  kb?: DetailKb;
}) {
  const { bi } = useLocale();
  const [d, setD] = useState<FileDetail | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [note, setNote] = useState('');
  const [playing, setPlaying] = useState(false);
  const load = async () => {
    const r = await api.getFile(id);
    setD(r);
    setNote(r?.file.note ?? '');
  };
  useEffect(() => {
    setPlaying(false);
    void load();
  }, [id]);
  useEffect(() => {
    if (dataVersion) void load();
  }, [dataVersion]);
  if (!d) return <aside className="detail" />;
  const f = d.file;
  const changed = async () => {
    await load();
    onChanged();
  };
  const fields = state.fields.filter((x) => !x.categories.length || (f.category ? x.categories.includes(f.category) : true));
  const offline = !f.rootOnline || !d.exists;
  return (
    <aside className="detail" data-testid="detail">
      <div className={`detail-preview ${f.kind === 'video' || f.kind === 'image' || f.kind === 'design' ? '' : 'small'}`}>
        {f.kind === 'video' && playing && !offline ? (
          <video src={mediaUrl(f.id)} controls autoPlay className="preview-video" onError={() => { toast(bi('这个视频的编码无法在文枢里播放，请用默认程序打开', 'Video codec unsupported inline; open with default player'), 'error'); setPlaying(false); }} />
        ) : (
          <div className="preview-thumb" onClick={() => f.kind === 'video' && !offline && setPlaying(true)}>
            <Thumb f={f} hover={false} />
            {f.kind === 'video' && !offline && f.thumb !== 'unsupported' && <div className="play-btn">▶</div>}
          </div>
        )}
      </div>
      <div className="detail-body">
        <div className="row center"><div className="detail-name grow" title={f.name}>{f.name}</div>{onClose && <button className="icon-btn" title={bi('关闭详情', 'Close Inspector')} onClick={onClose} data-testid="detail-close"><Icon name="x" size={14} /></button>}</div>
        {offline ? (
          <div className="notice warn">
            <Icon name="offline" size={14} /> {bi('原文件不可访问（磁盘未连接或已被移走）。原片位置：', 'File unavailable (drive offline or moved). Original path: ')}<span className="path">{f.path}</span>
          </div>
        ) : (
          <div className="detail-path" title={f.path}>{f.path}</div>
        )}
        <div className="detail-actions">
          <button className="btn btn-primary btn-sm" disabled={offline} onClick={() => attempt(() => api.openFile(f.id))}><Icon name="open" size={14} /> {bi('用默认程序打开', 'Open')}</button>
          <button className="btn btn-sm" disabled={offline} onClick={() => attempt(() => api.showInFolder(f.id))}><Icon name="folder" size={14} /> {bi('在资源管理器中显示', 'Explorer')}</button>
          {kb?.aiAnalyze && (
            <button className="btn btn-sm" disabled={offline} onClick={() => kb.aiAnalyze!([f.id])} data-testid="detail-ai-analyze"><Icon name="wand" size={14} /> {bi('AI 分析', 'AI Analyze')}</button>
          )}
          {onStampFile && (f.ext.toLowerCase() === 'pdf' || f.kind === 'image') && (
            <button className="btn btn-sm" disabled={offline} onClick={() => onStampFile(f)} data-testid="detail-stamp-btn"><Icon name="review" size={14} /> 盖章</button>
          )}
          <button className={`btn btn-sm ${f.favorite ? 'btn-on' : ''}`} onClick={() => attempt(async () => { await api.setFavorite([f.id], !f.favorite); await changed(); })} title="收藏"><Icon name="star" size={14} /></button>
        </div>

        <section>
          <h4>类别</h4>
          <div className="row gap">
            <select className="input" value={f.category ?? ''} onChange={(e) => attempt(async () => { await api.setCategory([f.id], e.target.value || null); await changed(); })} style={{ borderLeft: `4px solid ${catColor(f.category)}` }}>
              <option value="">未分类（在收件箱）</option>
              {state.categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            {!f.category && f.suggestedCategory && (
              <button className="chip chip-suggest" onClick={() => attempt(async () => { await api.acceptSuggestedCategory([f.id]); await changed(); })}>建议：{f.suggestedCategory} <Icon name="check" size={12} /></button>
            )}
          </div>
          {f.inboxReason && <div className="notice">{f.inboxReason}</div>}
        </section>

        {d.group && (
          <section>
            <h4><Icon name="history" size={14} /> 版本历史（{d.group.members.length}）</h4>
            <div className="versions">
              {d.group.members.map((m) => (
                <div key={m.fileId} className={`ver ${m.fileId === d.group!.currentFileId ? 'ver-current' : ''} ${m.fileId === f.id ? 'ver-me' : ''}`}>
                  <div className="ver-head">
                    <b>v{m.versionNo}</b>
                    {m.fileId === d.group!.currentFileId && <span className="mini-badge cur">当前版</span>}
                    <span className="muted">{fmtDate(m.mtime, true)} · {fmtSize(m.size)}</span>
                  </div>
                  <div className="ver-name" title={m.path} onClick={() => onSelect(m.fileId)}>{m.name}</div>
                  <div className="ver-actions">
                    <select className="input input-xs" value={m.mark} onChange={(e) => attempt(async () => { await api.setVersionMeta(m.fileId, { mark: e.target.value }); await changed(); })}>
                      <option value="">无标记</option>
                      <option value="定稿">定稿</option>
                      <option value="已发客户">已发客户</option>
                      <option value="已签署">已签署</option>
                    </select>
                    {m.fileId !== d.group!.currentFileId && (
                      <button className="btn btn-xs" onClick={() => attempt(async () => { await api.setCurrentVersion(d.group!.id, m.fileId); await changed(); }, `已把 v${m.versionNo} 设为当前版`)}>设为当前版</button>
                    )}
                    <button className="btn btn-xs" onClick={() => attempt(async () => { await api.removeFromGroup(m.fileId); await changed(); })}>移出</button>
                  </div>
                  <input className="input input-xs ver-note" placeholder="这一版改了什么…" defaultValue={m.note} onBlur={(e) => e.target.value !== m.note && attempt(async () => { await api.setVersionMeta(m.fileId, { note: e.target.value }); })} />
                </div>
              ))}
            </div>
          </section>
        )}

        <section>
          <h4>标签</h4>
          <div className="tags">
            {f.tags.map((t) => (
              <span className="chip" key={t}>
                {t}
                <button className="chip-x" onClick={() => attempt(async () => { await api.removeTags([f.id], [t]); await changed(); })} title="去掉标签">×</button>
              </span>
            ))}
            <input
              className="input tag-input"
              placeholder="加标签，回车确认"
              value={tagInput}
              list="tag-list"
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && tagInput.trim()) {
                  const names = tagInput.split(/[,，\s]+/).filter(Boolean);
                  setTagInput('');
                  void attempt(async () => { await api.addTags([f.id], names); await changed(); });
                }
              }}
            />
          </div>
        </section>

        <section>
          <h4>
            字段
            {d.suggestions.length > 0 && (
              <button className="link" onClick={() => attempt(async () => { await api.acceptSuggestions([f.id]); await changed(); }, '已采用全部建议')}>全部采用建议</button>
            )}
          </h4>
          <div className="fields">
            {fields.map((fd) => {
              const s = d.suggestions.find((x) => x.fieldId === fd.id);
              return (
                <div className="field-row" key={fd.id}>
                  <label>{fd.name}{fd.required && <span className="req">*</span>}</label>
                  <div>
                    <FieldInput field={fd} value={f.fields[String(fd.id)]} onSave={(v) => attempt(async () => { await api.setFieldValue([f.id], fd.id, v); await changed(); })} />
                    {s && (
                      <div className="suggest">
                        建议：<b>{s.value}</b> <span className="muted">（来自{s.source}）</span>
                        <button className="link" onClick={() => attempt(async () => { await api.acceptSuggestions([f.id], fd.id); await changed(); })}>采用</button>
                        <button className="link muted" onClick={() => attempt(async () => { await api.dismissSuggestion(f.id, fd.id); await changed(); })}>忽略</button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section data-testid="detail-projects">
          <h4><Icon name="board" size={14} /> 所在项目{onAddToProject && <button className="link" onClick={(e) => onAddToProject(e, f.id)} data-testid="detail-add-project">+ 加到项目</button>}</h4>
          {(d.projects ?? []).length === 0 ? <div className="muted small">还没有放进任何项目。</div> : (
            <div className="tags">{d.projects.map((p) => (
              <button key={p.id} className="chip" onClick={() => onProject?.(p.id, p.itemId)} data-testid="detail-project-chip">{p.name}{p.status === 'archived' ? '（已归档）' : ''}</button>
            ))}</div>
          )}
        </section>

        <DetailExtras f={f} state={state} dataVersion={dataVersion} onChanged={changed} />
        {kb && <KbFileSection file={f} state={state} dataVersion={dataVersion} onOpenEntry={kb.openEntry} onNew={() => kb.newFromFile({ id: f.id, name: f.name })} onAiDraft={() => kb.aiDraft({ id: f.id, name: f.name })} onSettings={kb.settings} />}

        {d.dupes.length > 0 && (
          <section>
            <h4><Icon name="dup" size={14} /> 疑似重复（内容指纹相同）</h4>
            {d.dupes.map((x) => (
              <div key={x.id} className="dupe-link" onClick={() => onSelect(x.id)} title={x.path}>{x.path}</div>
            ))}
          </section>
        )}

        <section>
          <h4>备注</h4>
          <textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => note !== f.note && attempt(async () => { await api.setNote(f.id, note); onChanged(); })} placeholder="写点说明，搜索时也能搜到" />
        </section>

        <section className="meta">
          <h4>信息</h4>
          <dl>
            <dt>类型</dt><dd>{state.kindLabels[f.kind] ?? f.kind} · .{f.ext}</dd>
            <dt>大小</dt><dd>{fmtSize(f.size)}</dd>
            {f.width && f.height ? (<><dt>分辨率</dt><dd>{f.width} × {f.height}</dd></>) : null}
            {f.duration ? (<><dt>时长</dt><dd>{fmtDuration(f.duration)}</dd></>) : null}
            <dt>修改时间</dt><dd>{fmtDate(f.mtime, true)}</dd>
            <dt>收录时间</dt><dd>{fmtDate(f.addedAt, true)}</dd>
            <dt>原始文件名</dt><dd>{f.originalName}</dd>
            <dt>所在文件夹</dt><dd>{d.root ? `${d.root.label}（${d.root.mode === 'managed' ? '托管' : '只读'}${d.root.online ? '' : '，离线'}）` : ''}</dd>
          </dl>
        </section>
      </div>
    </aside>
  );
}

const TEXT_STATUS: Record<string, string> = { ok: '已提取', empty: '没有识别到文字', error: '提取失败', skipped: '跳过（扫描件需要开 OCR，或文件太大）', unsupported: '不支持' };

/** v0.2 sections: reminders, social publish records, document text, linked vault accounts. */
function DetailExtras({ f, state, dataVersion, onChanged }: { f: FileRow; state: AppState; dataVersion: number; onChanged: () => void }) {
  const [rems, setRems] = useState<ReminderItem[]>([]);
  const [text, setText] = useState<{ status: string | null; text: string; method: string } | null>(null);
  const [accounts, setAccounts] = useState<VaultEntrySummary[]>([]);
  const [addRem, setAddRem] = useState(false);
  const [pub, setPub] = useState<any>(null);
  const [full, setFull] = useState(false);
  const load = async () => {
    setRems(await api.remindersForFile(f.id));
    setText(f.textStatus ? await api.getFileText(f.id) : null);
    setAccounts(state.vault.unlocked ? await api.vaultForFile(f.id).catch(() => []) : []);
  };
  useEffect(() => {
    setFull(false);
    void load();
  }, [f.id, f.textStatus, dataVersion, state.vault.unlocked]);
  const records = f.publish ?? [];
  return (
    <>
      <section data-testid="detail-reminders">
        <h4><Icon name="bell" size={14} /> 到期提醒 <button className="link" onClick={() => setAddRem(true)}>+ 加提醒</button></h4>
        {rems.length === 0 ? <div className="muted small">没有提醒。日期字段（如「到期日」）填了日期会自动提醒。</div> : rems.map((r) => (
          <React.Fragment key={r.key}>
          <div className={`rem-row st-${r.status}`}>
            <span className="rem-days">{r.status === 'done' ? '已处理' : daysText(r.daysLeft)}</span>
            <span className="rem-title">{r.title}</span>
            <span className="muted small nowrap">{r.dueDate}</span>
            {r.status === 'snoozed' || r.status === 'done' ? (
              <button className="link" onClick={() => attempt(async () => { await api.reminderReopen(r.key); await load(); onChanged(); })} data-testid="detail-reminder-reopen">恢复提醒</button>
            ) : (
              <button className="link" onClick={() => attempt(async () => { await api.reminderDone(r.key); await load(); onChanged(); })}>已处理</button>
            )}
          </div>
          {r.status === 'snoozed' && r.snoozeUntil && <div className="rem-sub muted small">已推迟到 {r.snoozeUntil.slice(5)}，到时再提醒</div>}
          </React.Fragment>
        ))}
      </section>
      <section data-testid="detail-publish">
        <h4><Icon name="share" size={14} /> 社媒发布 <button className="link" onClick={() => setPub({ fileId: f.id, fileName: f.name, platform: state.platforms[0] ?? 'TikTok', status: '待发', date: '' })} data-testid="detail-publish-add">+ 加记录</button></h4>
        {records.length === 0 ? <div className="muted small">还没有发布记录。</div> : (
          <div className="tags">{records.map((p, i) => <span key={i} className={`chip pub-${p.status}`}>{p.platform} · {p.status}{p.date ? ` ${p.date.slice(5)}` : ''}</span>)}</div>
        )}
      </section>
      {text && (
        <section data-testid="detail-text">
          <h4><Icon name="scan" size={14} /> 文档文字
            {text.status !== 'ok' && <button className="link" onClick={() => attempt(async () => { await api.redoContent(f.id); toast('已重新排队识别', 'ok'); })}>重新识别</button>}
          </h4>
          <div className="muted small">{TEXT_STATUS[text.status ?? ''] ?? ''}{text.method === 'ocr' ? '（OCR 识别）' : text.method === 'pdf-text' ? '（PDF 文字层）' : ''}</div>
          {text.text && <div className={`doc-text ${full ? 'full' : ''}`}>{full ? text.text : text.text.slice(0, 280)}{!full && text.text.length > 280 && '…'}</div>}
          {text.text.length > 280 && <button className="link" onClick={() => setFull(!full)}>{full ? '收起' : '展开全文'}</button>}
        </section>
      )}
      {accounts.length > 0 && (
        <section>
          <h4><Icon name="lock" size={14} /> 关联账号（保险箱）</h4>
          <div className="tags">{accounts.map((a) => <span key={a.uuid} className="chip">{a.title}{a.username ? ` · ${a.username}` : ''}</span>)}</div>
        </section>
      )}
      {addRem && <AddReminderModal fileId={f.id} fileName={f.name} onClose={() => setAddRem(false)} onDone={() => { void load(); onChanged(); }} />}
      {pub && <PublishModal state={state} initial={pub} onClose={() => setPub(null)} onSaved={() => { void load(); onChanged(); }} />}
    </>
  );
}
