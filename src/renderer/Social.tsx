import React, { useEffect, useState } from 'react';
import { api, today, type AppState, type FileRow, type NewPublishRecord, type PublishRecord, type PublishStatus } from './api';
import { Thumb } from './Grid';
import { attempt, confirmDialog, Icon, Modal } from './ui';

const COLUMNS: PublishStatus[] = ['待剪', '待发', '已发'];
const WEEK = ['一', '二', '三', '四', '五', '六', '日'];

function miniFile(p: PublishRecord): FileRow | null {
  if (!p.fileId) return null;
  return { id: p.fileId, kind: p.kind ?? 'other', thumb: p.thumb ?? 'none', mtime: p.mtime ?? 0, ext: p.fileName.split('.').pop() ?? '', rootOnline: true, thumbFrames: 0 } as unknown as FileRow;
}

export function SocialView({ state, dataVersion, onSelect, onChanged }: { state: AppState; dataVersion: number; onSelect: (id: number) => void; onChanged: () => void }) {
  const [mode, setMode] = useState<'board' | 'calendar'>('board');
  const [platform, setPlatform] = useState('');
  const [list, setList] = useState<PublishRecord[]>([]);
  const [edit, setEdit] = useState<(NewPublishRecord & { fileName?: string }) | null>(null);
  const [month, setMonth] = useState(today().slice(0, 7));
  const [cal, setCal] = useState<Record<string, PublishRecord[]>>({});
  const [dragId, setDragId] = useState<number | null>(null);
  const load = async () => {
    setList(await api.listPublish(platform ? { platform } : {}));
    setCal(await api.calendarMonth(month));
  };
  useEffect(() => {
    void load();
  }, [dataVersion, platform, month]);
  const move = async (id: number, s: PublishStatus) => {
    await attempt(() => api.setPublishStatus(id, s));
    await load();
    onChanged();
  };
  const platforms = [...new Set([...state.platforms, ...list.map((p) => p.platform)])];
  const shift = (n: number) => {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(y, m - 1 + n, 1);
    setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  };
  return (
    <div className="page social" data-testid="social">
      <div className="row between center">
        <div>
          <h2>社媒素材</h2>
          <p className="muted">每个素材在哪个平台、哪天发、链接是什么，一目了然。卡片可以拖到别的列，也可以在文件详情里加发布记录。</p>
        </div>
        <div className="row gap">
          <select className="input" value={platform} onChange={(e) => setPlatform(e.target.value)}>
            <option value="">全部平台</option>
            {platforms.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <div className="seg seg-text">
            <button className={mode === 'board' ? 'on' : ''} onClick={() => setMode('board')} data-testid="social-board">看板</button>
            <button className={mode === 'calendar' ? 'on' : ''} onClick={() => setMode('calendar')} data-testid="social-calendar">日历</button>
          </div>
          <button className="btn btn-primary" onClick={() => setEdit({ fileId: null, platform: platforms[0] ?? 'TikTok', status: '待剪', date: '' })} data-testid="publish-new"><Icon name="plus" size={14} /> 新建发布计划</button>
        </div>
      </div>
      {mode === 'board' ? (
        <div className="board">
          {COLUMNS.map((col) => {
            const items = list.filter((p) => p.status === col);
            return (
              <div key={col} className={`board-col col-${col}`} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (dragId) void move(dragId, col); setDragId(null); }} data-testid={`col-${col}`}>
                <div className="board-head"><b>{col}</b><span className="muted">{items.length}</span></div>
                {items.map((p) => {
                  const mf = miniFile(p);
                  return (
                    <div key={p.id} className="pub-card" draggable onDragStart={() => setDragId(p.id)} onClick={() => setEdit({ ...p })} data-testid="pub-card">
                      <div className="pub-thumb">{mf ? <Thumb f={mf} hover={false} /> : <div className="ph"><Icon name="file" /></div>}</div>
                      <div className="pub-meta">
                        <div className="pub-name" title={p.fileName}>{p.fileName || '（文件已移出文枢）'}</div>
                        <div className="row gap center small"><span className="pill">{p.platform}</span>{p.account && <span className="muted">{p.account}</span>}</div>
                        <div className="small muted">{p.date ? `${col === '已发' ? '发布于' : '计划'} ${p.date}` : '未排期'}{p.link ? ' · 有链接' : ''}</div>
                        <div className="pub-actions" onClick={(e) => e.stopPropagation()}>
                          {COLUMNS.filter((c) => c !== col).map((c) => <button key={c} className="btn btn-xs" onClick={() => move(p.id, c)}>→ {c}</button>)}
                          {p.fileId && <button className="btn btn-xs" onClick={() => onSelect(p.fileId!)}>文件</button>}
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
            <button className="btn btn-sm" onClick={() => shift(-1)}>‹ 上个月</button>
            <b>{month.replace('-', ' 年 ')} 月</b>
            <button className="btn btn-sm" onClick={() => shift(1)}>下个月 ›</button>
            <button className="link" onClick={() => setMonth(today().slice(0, 7))}>本月</button>
          </div>
          <div className="cal-grid">
            {WEEK.map((w) => <div key={w} className="cal-wk">周{w}</div>)}
            {calendarCells(month).map((d, i) => (
              <div key={i} className={`cal-day ${d ? '' : 'blank'} ${d === today() ? 'today' : ''}`}>
                {d && <div className="cal-num">{Number(d.slice(8))}</div>}
                {d && (cal[d] ?? []).filter((p) => !platform || p.platform === platform).map((p) => (
                  <div key={p.id} className={`cal-item st-${p.status}`} title={`${p.platform} · ${p.fileName} · ${p.status}`} onClick={() => setEdit({ ...p })}>
                    <b>{p.platform}</b> {p.fileName}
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
  const [r, setR] = useState<NewPublishRecord & { fileName?: string }>({ account: '', link: '', note: '', date: '', ...initial });
  const [fq, setFq] = useState('');
  const [hits, setHits] = useState<FileRow[]>([]);
  const [accOpts, setAccOpts] = useState<{ platform: string; accountName: string; handle: string; phoneNumber: string; brand: string }[]>([]);
  useEffect(() => {
    if (!fq.trim()) return setHits([]);
    const t = setTimeout(() => void api.query({ q: fq, limit: 8 }).then(setHits), 200);
    return () => clearTimeout(t);
  }, [fq]);
  useEffect(() => {
    void api.adminSocialSuggestions(r.platform).then(setAccOpts).catch(() => setAccOpts([]));
  }, [r.platform]);
  const platforms = [...new Set([...state.platforms, r.platform].filter(Boolean))];
  const save = async () => {
    const res = await attempt(() => api.savePublish({ id: r.id, fileId: r.fileId, platform: r.platform, account: r.account, date: r.date, link: r.link, status: r.status, note: r.note }), '已保存');
    if (res) {
      onSaved();
      onClose();
    }
  };
  return (
    <Modal title={<><Icon name="share" /> {r.id ? '发布记录' : '新建发布计划'}</>} onClose={onClose} width={520}
      footer={<>
        {r.id && <button className="btn" onClick={async () => { if (await confirmDialog('删除发布记录', '只删除这条记录，文件不受影响。', '删除', true)) { await attempt(() => api.deletePublish(r.id!)); onSaved(); onClose(); } }}>删除</button>}
        <div className="spacer" />
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={save} data-testid="publish-save">保存</button>
      </>}>
      <div className="form-row"><span>素材文件</span>
        {r.fileId ? <div className="row gap center"><b>{r.fileName}</b>{!initial.fileId && <button className="link" onClick={() => setR({ ...r, fileId: null, fileName: '' })}>换一个</button>}</div> : (
          <>
            <input className="input" value={fq} onChange={(e) => setFq(e.target.value)} placeholder="搜文件名，如 旋压 9x16" autoFocus data-testid="publish-file-q" />
            {hits.length > 0 && <div className="hits">{hits.map((h) => <div key={h.id} className="hit" onClick={() => { setR({ ...r, fileId: h.id, fileName: h.name }); setFq(''); }}>{h.name}</div>)}</div>}
          </>
        )}
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>平台</span>
          <input className="input" list="platform-list" value={r.platform} onChange={(e) => setR({ ...r, platform: e.target.value })} data-testid="publish-platform" />
          <datalist id="platform-list">{platforms.map((p) => <option key={p} value={p} />)}</datalist>
        </label>
        <label className="form-row grow"><span>账号</span>
          <input className="input" list="social-account-list" value={r.account ?? ''} onChange={(e) => setR({ ...r, account: e.target.value })} placeholder="如 Rayone Wheels（自动联想行政台账账号）" />
          <datalist id="social-account-list">
            {accOpts.map((a, idx) => (
              <option key={idx} value={a.handle || a.accountName}>{`${a.accountName}${a.brand ? ` · ${a.brand}` : ''}（卡 ${a.phoneNumber}）`}</option>
            ))}
          </datalist>
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>状态</span>
          <select className="input" value={r.status} onChange={(e) => setR({ ...r, status: e.target.value as PublishStatus })} data-testid="publish-status">{COLUMNS.map((c) => <option key={c} value={c}>{c}</option>)}</select>
        </label>
        <label className="form-row grow"><span>{r.status === '已发' ? '发布日期' : '计划日期'}</span><input className="input" type="date" value={r.date ?? ''} onChange={(e) => setR({ ...r, date: e.target.value })} data-testid="publish-date" /></label>
      </div>
      <label className="form-row"><span>链接</span><input className="input" value={r.link ?? ''} onChange={(e) => setR({ ...r, link: e.target.value })} placeholder="https://www.tiktok.com/@…" /></label>
      <label className="form-row"><span>备注</span><input className="input" value={r.note ?? ''} onChange={(e) => setR({ ...r, note: e.target.value })} placeholder="文案要点、标签、投放预算…" /></label>
    </Modal>
  );
}
