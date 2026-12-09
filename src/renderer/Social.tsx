import React, { useEffect, useMemo, useState } from 'react';
import {
  ADMIN_PHONE_STATUS_LABEL, ADMIN_SOCIAL_STATUS_LABEL, api, today,
  type AppState, type FileRow, type NewPublishRecord, type PublishRecord,
  type PublishStatus, type SocialAccountSuggestion, type StaleSocialAccount,
} from './api';
import { Thumb } from './Grid';
import { useLocale } from './i18n';
import { attempt, confirmDialog, Icon, Modal } from './ui';

const COLUMNS: PublishStatus[] = ['待剪', '待发', '已发'];
const COL_LABEL: Record<PublishStatus, [string, string]> = { 待剪: ['待剪', 'To Edit'], 待发: ['待发', 'Queued'], 已发: ['已发', 'Published'] };
const WEEK_ZH = ['一', '二', '三', '四', '五', '六', '日'];
const WEEK_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const RISKY_SOCIAL = new Set(['limited', 'banned', 'handover']);
const RISKY_PHONE = new Set(['suspended', 'canceled']);

function accountRiskText(accStatus?: string | null, phoneStatus?: string | null): string | null {
  const parts: string[] = [];
  if (accStatus && RISKY_SOCIAL.has(accStatus)) {
    parts.push(`账号${ADMIN_SOCIAL_STATUS_LABEL[accStatus as keyof typeof ADMIN_SOCIAL_STATUS_LABEL] ?? accStatus}`);
  }
  if (phoneStatus && RISKY_PHONE.has(phoneStatus)) {
    parts.push(`卡${ADMIN_PHONE_STATUS_LABEL[phoneStatus as keyof typeof ADMIN_PHONE_STATUS_LABEL] ?? phoneStatus}`);
  }
  return parts.length ? parts.join(' / ') : null;
}

function miniFile(p: PublishRecord): FileRow | null {
  if (!p.fileId) return null;
  return { id: p.fileId, kind: p.kind ?? 'other', thumb: p.thumb ?? 'none', mtime: p.mtime ?? 0, ext: p.fileName.split('.').pop() ?? '', rootOnline: true, thumbFrames: 0 } as unknown as FileRow;
}

export function SocialView({ state, dataVersion, onSelect, onChanged }: { state: AppState; dataVersion: number; onSelect: (id: number) => void; onChanged: () => void }) {
  const { isEn, bi } = useLocale();
  const [mode, setMode] = useState<'board' | 'calendar'>('board');
  const [platform, setPlatform] = useState('');
  const [brand, setBrand] = useState('');
  const [accountId, setAccountId] = useState(0);
  const [list, setList] = useState<PublishRecord[]>([]);
  const [staleAccounts, setStaleAccounts] = useState<StaleSocialAccount[]>([]);
  const [allAccounts, setAllAccounts] = useState<SocialAccountSuggestion[]>([]);
  const [edit, setEdit] = useState<(NewPublishRecord & { fileName?: string }) | null>(null);
  const [month, setMonth] = useState(today().slice(0, 7));
  const [cal, setCal] = useState<Record<string, PublishRecord[]>>({});
  const [dragId, setDragId] = useState<number | null>(null);
  const [calDragId, setCalDragId] = useState<number | null>(null);
  const [calHoverDate, setCalHoverDate] = useState<string | null>(null);

  const load = async () => {
    const [records, monthMap, stale, accs] = await Promise.all([
      api.listPublish({
        ...(platform ? { platform } : {}),
        ...(brand ? { brand } : {}),
        ...(accountId ? { accountId } : {}),
      }),
      api.calendarMonth(month),
      api.staleSocialAccounts(14).catch(() => [] as StaleSocialAccount[]),
      api.adminSocialSuggestions().catch(() => [] as SocialAccountSuggestion[]),
    ]);
    setList(records);
    setCal(monthMap);
    setStaleAccounts(stale);
    setAllAccounts(accs);
  };
  useEffect(() => {
    void load();
  }, [dataVersion, platform, brand, accountId, month]);

  const move = async (id: number, s: PublishStatus) => {
    await attempt(() => api.setPublishStatus(id, s));
    await load();
    onChanged();
  };
  const moveToDate = async (id: number, date: string) => {
    await attempt(() => api.setPublishDate(id, date), bi(`已排期到 ${date}`, `Scheduled for ${date}`));
    await load();
    onChanged();
  };

  const platforms = useMemo(() => [...new Set([...state.platforms, ...allAccounts.map((a) => a.platform), ...list.map((p) => p.platform)].filter(Boolean))], [state.platforms, allAccounts, list]);
  const brands = useMemo(() => [...new Set([...allAccounts.map((a) => a.brand), ...list.map((p) => p.brand)].filter(Boolean))], [allAccounts, list]);
  const unscheduled = useMemo(() => list.filter((p) => !p.date), [list]);

  const shift = (n: number) => {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(y, m - 1 + n, 1);
    setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  };
  return (
    <div className="page social" data-testid="social">
      <div className="row between center wrap gap">
        <div className="social-head-title">
          <h2>{bi('社媒素材', 'Social Media')}</h2>
          <p className="muted small">{bi('绑定行政台账账号 · 拖拽排期与 14 天断更预警', 'Linked to Admin SIM/Social Matrix · Drag to reschedule & 14d inactivity alerts')}</p>
        </div>
        <div className="row gap wrap social-head-actions">
          <select className="input" value={platform} onChange={(e) => setPlatform(e.target.value)}>
            <option value="">{bi('全部平台', 'All Platforms')}</option>
            {platforms.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <select className="input" value={brand} onChange={(e) => setBrand(e.target.value)} data-testid="social-brand-filter">
            <option value="">{bi('全部品牌', 'All Brands')}</option>
            {brands.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
          <select className="input" value={accountId} onChange={(e) => setAccountId(Number(e.target.value))} data-testid="social-account-filter">
            <option value={0}>{bi('全部绑定账号', 'All Accounts')}</option>
            {allAccounts.filter((a) => (!platform || a.platform === platform) && (!brand || a.brand === brand)).map((a) => (
              <option key={a.id} value={a.id}>{`【${a.platform}】${a.accountName}${a.handle ? ` (${a.handle})` : ''}`}</option>
            ))}
          </select>
          <div className="seg seg-text">
            <button className={mode === 'board' ? 'on' : ''} onClick={() => setMode('board')} data-testid="social-board">{bi('看板', 'Board')}</button>
            <button className={mode === 'calendar' ? 'on' : ''} onClick={() => setMode('calendar')} data-testid="social-calendar">{bi('日历', 'Calendar')}</button>
          </div>
          <button className="btn btn-primary" onClick={() => setEdit({ fileId: null, platform: platform || platforms[0] || 'TikTok', accountId: accountId || null, status: '待剪', date: '' })} data-testid="publish-new"><Icon name="plus" size={14} /> {bi('新建发布计划', 'New Plan')}</button>
        </div>
      </div>

      {staleAccounts.length > 0 && (
        <div className="social-stale-bar" data-testid="social-stale-bar">
          <span className="small"><b>{bi(`断更预警（${staleAccounts.length} 个在营账号超过 14 天未发）：`, `${staleAccounts.length} active account(s) stale ≥14d:`)}</b></span>
          {staleAccounts.slice(0, 6).map((s) => (
            <button
              key={s.id}
              type="button"
              className="btn btn-xs"
              onClick={() => setEdit({ fileId: null, platform: s.platform, accountId: s.id, account: s.handle || s.accountName, brand: s.brand, status: '待发', date: today() })}
            >
              【{s.platform}】{s.accountName} · {s.daysSince === null ? bi('从未发布', 'Never') : `${s.daysSince}d`}
            </button>
          ))}
        </div>
      )}

      {mode === 'board' ? (
        <div className="board">
          {COLUMNS.map((col) => {
            const items = list.filter((p) => p.status === col);
            return (
              <div key={col} className={`board-col col-${col}`} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (dragId) void move(dragId, col); setDragId(null); }} data-testid={`col-${col}`}>
                <div className="board-head"><b>{bi(COL_LABEL[col][0], COL_LABEL[col][1])}</b><span className="muted">{items.length}</span></div>
                {items.map((p) => {
                  const mf = miniFile(p);
                  const risk = accountRiskText(p.accountStatus, p.phoneStatus);
                  return (
                    <div key={p.id} className="pub-card" draggable onDragStart={() => setDragId(p.id)} onClick={() => setEdit({ ...p })} data-testid="pub-card">
                      <div className="pub-thumb">{mf ? <Thumb f={mf} hover={false} /> : <div className="ph"><Icon name="file" /></div>}</div>
                      <div className="pub-meta">
                        <div className="pub-name" title={p.fileName}>{p.fileName || bi('（文件已移出文枢）', '(Removed from Bureau)')}</div>
                        <div className="row gap center small wrap">
                          <span className="pill">{p.platform}</span>
                          {p.brand && <span className="pill">{p.brand}</span>}
                          {p.account && <span className="muted">{p.account}</span>}
                          {risk && <span className="v5-status-pill is-warn">{risk}</span>}
                        </div>
                        {p.caption && <div className="pub-caption small muted" title={p.caption}>{p.caption}</div>}
                        <div className="small muted">{p.date ? `${col === '已发' ? bi('发布于', 'Published') : bi('计划', 'Scheduled')} ${p.date}` : bi('未排期', 'Unscheduled')}{p.link ? bi(' · 有链接', ' · Has URL') : ''}</div>
                        <div className="pub-actions" onClick={(e) => e.stopPropagation()}>
                          {COLUMNS.filter((c) => c !== col).map((c) => <button key={c} className="btn btn-xs" onClick={() => move(p.id, c)}>→ {bi(COL_LABEL[c][0], COL_LABEL[c][1])}</button>)}
                          {p.fileId && <button className="btn btn-xs" onClick={() => onSelect(p.fileId!)}>{bi('文件', 'File')}</button>}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="calendar" data-testid="calendar">
          <div className="row gap center cal-nav">
            <button className="btn btn-sm" onClick={() => shift(-1)}>{bi('‹ 上个月', '‹ Prev')}</button>
            <b>{isEn ? month : month.replace('-', ' 年 ') + ' 月'}</b>
            <button className="btn btn-sm" onClick={() => shift(1)}>{bi('下个月 ›', 'Next ›')}</button>
            <button className="link" onClick={() => setMonth(today().slice(0, 7))}>{bi('本月', 'This Month')}</button>
          </div>
          {unscheduled.length > 0 && (
            <div className="cal-unscheduled" data-testid="cal-unscheduled">
              <span className="small muted"><b>{bi(`未排期（${unscheduled.length} 条，拖入下方日期格子）：`, `Unscheduled (${unscheduled.length}, drag onto a day):`)}</b></span>
              {unscheduled.map((p) => (
                <div
                  key={p.id}
                  className={`cal-item st-${p.status}`}
                  draggable
                  onDragStart={() => setCalDragId(p.id)}
                  onDragEnd={() => { setCalDragId(null); setCalHoverDate(null); }}
                  onClick={() => setEdit({ ...p })}
                  data-testid="cal-unscheduled-item"
                >
                  <b>{p.platform}</b> {p.account || p.fileName || bi('未命名', 'Untitled')}
                </div>
              ))}
            </div>
          )}
          <div className="cal-grid">
            {(isEn ? WEEK_EN : WEEK_ZH.map((w) => `周${w}`)).map((w) => <div key={w} className="cal-wk">{w}</div>)}
            {calendarCells(month).map((d, i) => (
              <div
                key={i}
                className={`cal-day ${d ? '' : 'blank'} ${d === today() ? 'today' : ''} ${d && calHoverDate === d ? 'is-drop' : ''}`}
                data-testid={d ? `cal-day-${d}` : undefined}
                onDragOver={d ? (e) => { e.preventDefault(); if (calHoverDate !== d) setCalHoverDate(d); } : undefined}
                onDragLeave={d ? () => { if (calHoverDate === d) setCalHoverDate(null); } : undefined}
                onDrop={d ? () => { if (calDragId) void moveToDate(calDragId, d); setCalDragId(null); setCalHoverDate(null); } : undefined}
              >
                {d && (
                  <div className="cal-day-head">
                    <div className="cal-num">{Number(d.slice(8))}</div>
                    <button
                      type="button"
                      className="cal-add"
                      title={bi(`在 ${d} 新建排期`, `New plan on ${d}`)}
                      onClick={() => setEdit({ fileId: null, platform: platform || platforms[0] || 'TikTok', accountId: accountId || null, status: '待发', date: d })}
                      data-testid={`cal-add-${d}`}
                    >
                      +
                    </button>
                  </div>
                )}
                {d && (cal[d] ?? []).filter((p) => (!platform || p.platform === platform) && (!brand || p.brand === brand) && (!accountId || p.accountId === accountId)).map((p) => (
                  <div
                    key={p.id}
                    className={`cal-item st-${p.status}`}
                    draggable
                    onDragStart={() => setCalDragId(p.id)}
                    onDragEnd={() => { setCalDragId(null); setCalHoverDate(null); }}
                    title={`${p.platform}${p.account ? ` · ${p.account}` : ''} · ${p.fileName} · ${p.status}`}
                    onClick={() => setEdit({ ...p })}
                    data-testid="cal-item"
                  >
                    <b>{p.platform}</b> {p.account ? `${p.account} · ` : ''}{p.fileName}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
      {edit && <PublishModal state={state} initial={edit} onClose={() => setEdit(null)} onSaved={async () => { await load(); onChanged(); }} />}
    </div>
  );
}

function calendarCells(month: string): (string | null)[] {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const days = new Date(y, m, 0).getDate();
  const lead = (first.getDay() + 6) % 7;
  const out: (string | null)[] = Array(lead).fill(null);
  for (let d = 1; d <= days; d++) out.push(`${month}-${String(d).padStart(2, '0')}`);
  while (out.length % 7) out.push(null);
  return out;
}

export function PublishModal({ state, initial, onClose, onSaved }: { state: AppState; initial: NewPublishRecord & { fileName?: string }; onClose: () => void; onSaved: () => void }) {
  const { bi } = useLocale();
  const [r, setR] = useState<NewPublishRecord & { fileName?: string }>({ account: '', accountId: null, brand: '', caption: '', link: '', note: '', date: '', ...initial });
  const [fq, setFq] = useState('');
  const [hits, setHits] = useState<FileRow[]>([]);
  const [allAccs, setAllAccs] = useState<SocialAccountSuggestion[]>([]);
  const [batchIds, setBatchIds] = useState<number[]>([]);

  useEffect(() => {
    if (!fq.trim()) return setHits([]);
    const t = setTimeout(() => void api.query({ q: fq, limit: 8 }).then(setHits), 200);
    return () => clearTimeout(t);
  }, [fq]);

  useEffect(() => {
    void api.adminSocialSuggestions().then(setAllAccs).catch(() => setAllAccs([]));
  }, []);

  const accOpts = useMemo(() => {
    const plat = r.platform?.trim().toLowerCase();
    return plat ? allAccs.filter((a) => a.platform.toLowerCase() === plat) : allAccs;
  }, [allAccs, r.platform]);

  const selectedAcc = useMemo(() => allAccs.find((a) => a.id === r.accountId) ?? null, [allAccs, r.accountId]);
  const riskMsg = selectedAcc ? accountRiskText(selectedAcc.status, selectedAcc.phoneStatus) : null;
  const platforms = [...new Set([...state.platforms, ...allAccs.map((a) => a.platform), r.platform].filter(Boolean))];

  const toggleBatchId = (id: number) => {
    setBatchIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const save = async () => {
    const basePayload: NewPublishRecord = {
      id: r.id,
      fileId: r.fileId,
      platform: r.platform,
      account: r.account,
      accountId: r.accountId ?? null,
      brand: r.brand,
      caption: r.caption,
      date: r.date,
      link: r.link,
      status: r.status,
      note: r.note,
    };
    const batchTargets = !r.id
      ? batchIds
          .filter((id) => id !== r.accountId)
          .map((id) => allAccs.find((a) => a.id === id))
          .filter((a): a is SocialAccountSuggestion => Boolean(a))
      : [];
    const res = batchTargets.length
      ? await attempt(
          () =>
            api.savePublishBatch(basePayload, [
              { accountId: r.accountId ?? null, platform: r.platform, account: r.account, brand: r.brand },
              ...batchTargets.map((a) => ({ accountId: a.id, platform: a.platform, account: a.handle || a.accountName, brand: a.brand || r.brand })),
            ]),
          bi(`已同步创建 ${batchTargets.length + 1} 条排期`, `Created ${batchTargets.length + 1} schedules`),
        )
      : await attempt(() => api.savePublish(basePayload), bi('已保存', 'Saved'));
    if (res) {
      onSaved();
      onClose();
    }
  };

  return (
    <Modal title={<><Icon name="share" /> {r.id ? bi('发布记录', 'Publish Record') : bi('新建发布计划', 'New Publish Plan')}</>} onClose={onClose} width={560}
      footer={<>
        {r.id && <button className="btn" onClick={async () => { if (await confirmDialog(bi('删除发布记录', 'Delete Publish Record'), bi('只删除这条记录，文件不受影响。', 'Only deletes this schedule record; disk file is untouched.'), bi('删除', 'Delete'), true)) { await attempt(() => api.deletePublish(r.id!)); onSaved(); onClose(); } }}>{bi('删除', 'Delete')}</button>}
        <div className="spacer" />
        <button className="btn" onClick={onClose}>{bi('取消', 'Cancel')}</button>
        <button className="btn btn-primary" onClick={save} data-testid="publish-save">{bi('保存', 'Save')}</button>
      </>}>
      <div className="form-row"><span>{bi('素材文件', 'Asset File')}</span>
        {r.fileId ? <div className="row gap center"><b>{r.fileName}</b>{!initial.fileId && <button className="link" onClick={() => setR({ ...r, fileId: null, fileName: '' })}>{bi('换一个', 'Change')}</button>}</div> : (
          <>
            <input className="input" value={fq} onChange={(e) => setFq(e.target.value)} placeholder={bi('搜文件名，如 旋压 9x16', 'Search file name…')} autoFocus data-testid="publish-file-q" />
            {hits.length > 0 && <div className="hits">{hits.map((h) => <div key={h.id} className="hit" onClick={() => { setR({ ...r, fileId: h.id, fileName: h.name }); setFq(''); }}>{h.name}</div>)}</div>}
          </>
        )}
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>平台</span>
          <input className="input" list="platform-list" value={r.platform} onChange={(e) => setR({ ...r, platform: e.target.value })} data-testid="publish-platform" />
          <datalist id="platform-list">{platforms.map((p) => <option key={p} value={p} />)}</datalist>
        </label>
        <label className="form-row grow"><span>绑定行政台账账号</span>
          <select
            className="input"
            value={r.accountId ?? ''}
            onChange={(e) => {
              const id = e.target.value ? Number(e.target.value) : null;
              const acc = id ? allAccs.find((a) => a.id === id) : null;
              if (acc) {
                setR({ ...r, accountId: acc.id, platform: acc.platform, account: acc.handle || acc.accountName, brand: acc.brand || r.brand || '' });
              } else {
                setR({ ...r, accountId: null });
              }
            }}
            data-testid="publish-account-select"
          >
            <option value="">{bi('手填账号 / 不关联台账', 'Manual / Unlinked')}</option>
            {allAccs.map((a) => (
              <option key={a.id} value={a.id}>{`【${a.platform}】${a.accountName}${a.handle ? ` (${a.handle})` : ''} · 卡 ${a.phoneNumber}`}</option>
            ))}
          </select>
        </label>
      </div>
      {riskMsg && (
        <div className="social-risk-warn small" data-testid="publish-account-risk">
          <Icon name="alert" size={14} /> <span>注意：所选账号处于异常状态（{riskMsg}），请确认能否正常发布。</span>
        </div>
      )}
      <div className="row gap">
        <label className="form-row grow"><span>账号显示名 / Handle</span>
          <input className="input" list="social-account-list" value={r.account ?? ''} onChange={(e) => setR({ ...r, account: e.target.value })} placeholder="如 @RayoneOfficial" />
          <datalist id="social-account-list">
            {accOpts.map((a) => (
              <option key={a.id} value={a.handle || a.accountName}>{`${a.accountName}${a.brand ? ` · ${a.brand}` : ''}（卡 ${a.phoneNumber}）`}</option>
            ))}
          </datalist>
        </label>
        <label className="form-row grow"><span>品牌 / 产线</span>
          <input className="input" value={r.brand ?? ''} onChange={(e) => setR({ ...r, brand: e.target.value })} placeholder="如 Rayone" data-testid="publish-brand" />
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>状态</span>
          <select className="input" value={r.status} onChange={(e) => setR({ ...r, status: e.target.value as PublishStatus })} data-testid="publish-status">{COLUMNS.map((c) => <option key={c} value={c}>{c}</option>)}</select>
        </label>
        <label className="form-row grow"><span>{r.status === '已发' ? '发布日期' : '计划日期'}</span><input className="input" type="date" value={r.date ?? ''} onChange={(e) => setR({ ...r, date: e.target.value })} data-testid="publish-date" /></label>
      </div>
      <label className="form-row"><span>文案 / Caption（可选）</span>
        <textarea className="input" rows={2} value={r.caption ?? ''} onChange={(e) => setR({ ...r, caption: e.target.value })} placeholder="各平台通用文案草稿、Hashtag、挂车/锚点说明…" data-testid="publish-caption" />
      </label>
      {!r.id && allAccs.length > 1 && (
        <div className="form-row">
          <span>同时同步排期到其它台账账号（可选，一素材多号分发）</span>
          <div className="row gap wrap">
            {allAccs.filter((a) => a.id !== r.accountId).map((a) => (
              <label key={a.id} className="checkbox small">
                <input
                  type="checkbox"
                  checked={batchIds.includes(a.id)}
                  onChange={() => toggleBatchId(a.id)}
                  data-testid="publish-batch-acc"
                />
                {`【${a.platform}】${a.accountName}`}
              </label>
            ))}
          </div>
        </div>
      )}
      <label className="form-row"><span>链接</span><input className="input" value={r.link ?? ''} onChange={(e) => setR({ ...r, link: e.target.value })} placeholder="https://www.tiktok.com/@…" /></label>
      <label className="form-row"><span>备注</span><input className="input" value={r.note ?? ''} onChange={(e) => setR({ ...r, note: e.target.value })} placeholder="投放预算、配合达人…" /></label>
    </Modal>
  );
}
