import React, { useEffect, useRef, useState } from 'react';
import { api, fmtDate, type FileRow, type VaultEntry, type VaultEntrySummary, type VaultStatus } from './api';
import { attempt, confirmDialog, Icon, Modal, toast } from './ui';

type Detail = VaultEntry & { files: { id: number; name: string }[] };

function Strength({ pw }: { pw: string }) {
  const [s, setS] = useState<{ label: string; bits: number } | null>(null);
  useEffect(() => {
    if (!pw) return setS(null);
    const t = setTimeout(() => void api.vaultStrength(pw).then(setS), 120);
    return () => clearTimeout(t);
  }, [pw]);
  if (!s) return null;
  const pct = Math.min(100, Math.round((s.bits / 100) * 100));
  return <div className="strength"><div className={`strength-bar s-${s.label}`} style={{ width: `${pct}%` }} /><span>强度：{s.label}</span></div>;
}

export function VaultView({ onSelectFile, selectedFile }: { onSelectFile: (id: number) => void; selectedFile: FileRow | null }) {
  const [st, setSt] = useState<VaultStatus | null>(null);
  const load = async () => setSt(await api.vaultStatus());
  useEffect(() => {
    void load();
    return window.suku.on((e) => {
      if (e.type === 'vault-locked') {
        void load();
        if (e.auto) toast('密码库已自动锁定', 'info');
      }
    });
  }, []);
  // Activity in this page keeps the vault open; idle for the configured minutes → locked.
  const lastTouch = useRef(0);
  const touch = () => {
    if (Date.now() - lastTouch.current > 20000) {
      lastTouch.current = Date.now();
      void api.vaultTouch();
    }
  };
  if (!st) return <div className="page"><div className="muted">加载中…</div></div>;
  return (
    <div className="page vault-page" data-testid="vault" onMouseMove={touch} onKeyDown={touch}>
      {st.unlocked ? <VaultOpen st={st} onLocked={load} onSelectFile={onSelectFile} selectedFile={selectedFile} /> : <VaultLocked st={st} onOpened={load} />}
    </div>
  );
}

function VaultLocked({ st, onOpened }: { st: VaultStatus; onOpened: () => void }) {
  const [mode, setMode] = useState<'open' | 'create'>(st.exists ? 'open' : 'create');
  const [file, setFile] = useState(st.file ?? '');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    const ok = mode === 'open'
      ? await attempt(() => api.vaultOpen(file, pw))
      : pw !== pw2 ? (toast('两次输入的主密码不一样', 'error'), undefined) : await attempt(() => api.vaultCreate(file, pw), '密码库已创建');
    setBusy(false);
    setPw('');
    setPw2('');
    if (ok) onOpened();
  };
  return (
    <div className="vault-lock">
      <div className="vault-icon"><Icon name="lock" size={34} /></div>
      <h2>{mode === 'open' ? '解锁密码库' : '新建密码库'}</h2>
      <p className="muted">密码库是标准的 KeePass（.kdbx）文件，可以用 KeePassXC、KeePass 打开。文枢不保存主密码，{mode === 'create' ? <b>主密码忘了就无法找回</b> : '闲置一段时间会自动锁定'}。</p>
      <div className="form-row">
        <span>文件</span>
        <div className="row gap">
          <input className="input grow" value={file} onChange={(e) => setFile(e.target.value)} data-testid="vault-file" />
          <button className="btn" onClick={async () => { const r = await api.vaultPickFile(mode); if (r) setFile(r); }}>浏览…</button>
        </div>
      </div>
      <label className="form-row"><span>主密码{mode === 'create' ? '（至少 8 位，建议用一句话）' : ''}</span>
        <input className="input" type="password" value={pw} autoFocus onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && mode === 'open' && void submit()} data-testid="vault-master" />
      </label>
      {mode === 'create' && (
        <>
          <Strength pw={pw} />
          <label className="form-row"><span>再输一遍</span><input className="input" type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void submit()} data-testid="vault-master2" /></label>
        </>
      )}
      <div className="row gap center" style={{ marginTop: 8 }}>
        <button className="btn btn-primary" disabled={busy || !pw || !file} onClick={submit} data-testid="vault-submit">{busy ? <><span className="spinner" /> 处理中…</> : mode === 'open' ? '解锁' : '创建密码库'}</button>
        <div className="spacer" />
        {mode === 'open' ? <button className="link" onClick={() => setMode('create')}>新建一个密码库</button> : <button className="link" onClick={() => setMode('open')}>打开已有的 KeePass 文件</button>}
      </div>
    </div>
  );
}

function VaultOpen({ st, onLocked, onSelectFile, selectedFile }: { st: VaultStatus; onLocked: () => void; onSelectFile: (id: number) => void; selectedFile: FileRow | null }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<VaultEntrySummary[]>([]);
  const [cur, setCur] = useState<string | null>(null);
  const [editing, setEditing] = useState<Partial<Detail> | null>(null);
  const [changing, setChanging] = useState(false);
  const reload = async () => {
    const r = await attempt(() => api.vaultList(q));
    if (r) setList(r);
    else onLocked();
  };
  useEffect(() => {
    void reload();
  }, [q]);
  const lock = async () => {
    await api.vaultLock();
    onLocked();
  };
  return (
    <div className="vault-open">
      <div className="row between center">
        <div>
          <h2>密码保险箱 <span className="muted small">{st.file}</span></h2>
          <p className="muted">复制的密码 {st.clipboardSeconds} 秒后自动从剪贴板清除；{st.idleMinutes} 分钟不操作、锁屏或睡眠时自动锁定。</p>
        </div>
        <div className="row gap">
          <button className="btn" onClick={() => setChanging(true)}>修改主密码</button>
          <button className="btn" onClick={lock} data-testid="vault-lock"><Icon name="lock" size={14} /> 锁定</button>
          <button className="btn btn-primary" onClick={() => { setCur(null); setEditing({ title: '', username: '', url: '', notes: '', linkedFiles: selectedFile ? [selectedFile.id] : [], files: selectedFile ? [{ id: selectedFile.id, name: selectedFile.name }] : [], linkedEntries: [] }); }} data-testid="vault-new"><Icon name="plus" size={14} /> 新建条目</button>
        </div>
      </div>
      <div className="vault-split">
        <div className="vault-list">
          <div className="search small-search"><Icon name="search" size={14} /><input placeholder="搜索标题、账号、网址…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {list.map((e) => (
            <div key={e.uuid} className={`vault-item ${cur === e.uuid ? 'on' : ''}`} onClick={() => { setCur(e.uuid); setEditing(null); }} data-testid="vault-item">
              <div className="vault-avatar">{e.title.slice(0, 1)}</div>
              <div className="grow"><b>{e.title}</b><div className="muted small">{e.username || e.url || '—'}</div></div>
              {e.linkedFiles.length > 0 && <span className="mini-badge" title="关联了文件"><Icon name="file" size={11} /> {e.linkedFiles.length}</span>}
            </div>
          ))}
          {!list.length && <div className="muted small pad">{q ? '没有匹配的条目' : '还没有条目，点「新建条目」'}</div>}
        </div>
        <div className="vault-detail">
          {editing ? (
            <EntryEditor initial={editing} all={list} onCancel={() => setEditing(null)} onSaved={async (uuid) => { setEditing(null); setCur(uuid); await reload(); }} />
          ) : cur ? (
            <EntryView uuid={cur} all={list} onEdit={(d) => setEditing(d)} onDeleted={async () => { setCur(null); await reload(); }} onSelectFile={onSelectFile} onLocked={onLocked} />
          ) : (
            <div className="empty-state"><p>选择左边的条目查看；账号可以关联素材文件（如营业执照、授权书），在文件详情里也能看到。</p></div>
          )}
        </div>
      </div>
      {changing && <ChangeMaster onClose={() => setChanging(false)} />}
    </div>
  );
}

function EntryView({ uuid, all, onEdit, onDeleted, onSelectFile, onLocked }: { uuid: string; all: VaultEntrySummary[]; onEdit: (d: Detail) => void; onDeleted: () => void; onSelectFile: (id: number) => void; onLocked: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(0);
  useEffect(() => {
    setShown(null);
    void attempt(() => api.vaultGet(uuid)).then((r) => (r ? setD(r) : onLocked()));
  }, [uuid]);
  useEffect(() => {
    if (countdown <= 0) return;
    const t = setTimeout(() => setCountdown(countdown - 1), 1000);
    return () => clearTimeout(t);
  }, [countdown]);
  // Hide a revealed password again after 20 s.
  useEffect(() => {
    if (shown === null) return;
    const t = setTimeout(() => setShown(null), 20000);
    return () => clearTimeout(t);
  }, [shown]);
  if (!d) return null;
  const copy = async (field: 'Password' | 'UserName' | 'URL') => {
    const secs = await attempt(() => api.vaultCopy(uuid, field));
    if (secs === undefined) return;
    if (field === 'Password') {
      setCountdown(secs);
      toast(`密码已复制，${secs} 秒后自动清除`, 'ok');
    } else toast('已复制', 'ok');
  };
  return (
    <div className="entry" data-testid="vault-entry">
      <div className="row between center"><h3>{d.title}</h3>
        <div className="row gap">
          <button className="btn btn-sm" onClick={() => onEdit(d)}>编辑</button>
          <button className="btn btn-sm" onClick={async () => { if (await confirmDialog('删除条目', `把「${d.title}」移到密码库的回收站？（KeePass 里仍可找回）`, '删除', true)) await attempt(async () => { await api.vaultDelete(uuid); onDeleted(); }); }}>删除</button>
        </div>
      </div>
      <dl className="entry-dl">
        <dt>账号</dt><dd>{d.username || <span className="muted">—</span>} {d.username && <button className="link" onClick={() => copy('UserName')}>复制</button>}</dd>
        <dt>密码</dt>
        <dd>
          <span className="mono" data-testid="vault-pw">{shown ?? (d.hasPassword ? '••••••••••' : '—')}</span>
          {d.hasPassword && (
            <>
              <button className="link" onClick={async () => { if (shown !== null) return setShown(null); const r = await attempt(() => api.vaultReveal(uuid)); if (r !== undefined) setShown(r); }}>{shown === null ? '显示' : '隐藏'}</button>
              <button className="btn btn-xs btn-primary" onClick={() => copy('Password')} data-testid="vault-copy"><Icon name="copy" size={12} /> 复制密码</button>
              {countdown > 0 && <span className="muted small" data-testid="vault-countdown"> {countdown} 秒后清除剪贴板</span>}
            </>
          )}
        </dd>
        <dt>网址</dt><dd>{d.url || <span className="muted">—</span>} {d.url && <button className="link" onClick={() => copy('URL')}>复制</button>}</dd>
        <dt>备注</dt><dd className="pre">{d.notes || <span className="muted">—</span>}</dd>
        <dt>关联文件</dt><dd>{d.files.length ? d.files.map((f) => <button key={f.id} className="chip" onClick={() => onSelectFile(f.id)}><Icon name="file" size={11} /> {f.name}</button>) : <span className="muted">—</span>}</dd>
        <dt>关联账号</dt><dd>{d.linkedEntries.length ? d.linkedEntries.map((u) => <span key={u} className="chip">{all.find((x) => x.uuid === u)?.title ?? '（已删除）'}</span>) : <span className="muted">—</span>}</dd>
        <dt>修改时间</dt><dd className="muted">{fmtDate(d.modified, true)}</dd>
      </dl>
    </div>
  );
}

function EntryEditor({ initial, all, onCancel, onSaved }: { initial: Partial<Detail>; all: VaultEntrySummary[]; onCancel: () => void; onSaved: (uuid: string) => void }) {
  const [e, setE] = useState({ title: initial.title ?? '', username: initial.username ?? '', url: initial.url ?? '', notes: initial.notes ?? '' });
  const [pw, setPw] = useState<string | null>(initial.uuid ? null : '');
  const [files, setFiles] = useState<{ id: number; name: string }[]>(initial.files ?? []);
  const [links, setLinks] = useState<string[]>(initial.linkedEntries ?? []);
  const [fq, setFq] = useState('');
  const [hits, setHits] = useState<FileRow[]>([]);
  const [gen, setGen] = useState({ length: 20, upper: true, lower: true, digits: true, symbols: true });
  const [showPw, setShowPw] = useState(false);
  useEffect(() => {
    if (!fq.trim()) return setHits([]);
    const t = setTimeout(() => void api.query({ q: fq, limit: 8, allVersions: true }).then(setHits), 200);
    return () => clearTimeout(t);
  }, [fq]);
  const save = async () => {
    const uuid = await attempt(() => api.vaultSave({ uuid: initial.uuid, ...e, password: pw === null ? undefined : pw, linkedFiles: files.map((f) => f.id), linkedEntries: links }), '已保存到密码库');
    if (uuid) onSaved(uuid);
  };
  return (
    <div className="entry">
      <h3>{initial.uuid ? '编辑条目' : '新建条目'}</h3>
      <label className="form-row"><span>标题</span><input className="input" value={e.title} onChange={(x) => setE({ ...e, title: x.target.value })} placeholder="如：TikTok 企业号、阿里巴巴国际站" autoFocus data-testid="vault-title" /></label>
      <label className="form-row"><span>账号</span><input className="input" value={e.username} onChange={(x) => setE({ ...e, username: x.target.value })} data-testid="vault-username" /></label>
      <div className="form-row"><span>密码{initial.uuid && pw === null ? '（不改就留空）' : ''}</span>
        <div className="row gap">
          <input className="input grow mono" type={showPw ? 'text' : 'password'} value={pw ?? ''} placeholder={pw === null ? '••••••（保持原密码）' : ''} onChange={(x) => setPw(x.target.value)} data-testid="vault-password" />
          <button className="btn btn-sm" onClick={() => setShowPw(!showPw)}>{showPw ? '隐藏' : '显示'}</button>
          <button className="btn btn-sm" onClick={async () => { const p = await attempt(() => api.vaultGenerate(gen)); if (p) { setPw(p); setShowPw(true); } }} data-testid="vault-gen"><Icon name="refresh" size={13} /> 生成</button>
        </div>
        {pw ? <Strength pw={pw} /> : null}
        <div className="gen-opts small">
          长度 <input type="range" min={8} max={64} value={gen.length} onChange={(x) => setGen({ ...gen, length: Number(x.target.value) })} /> {gen.length}
          {(['upper', 'lower', 'digits', 'symbols'] as const).map((k) => (
            <label key={k} className="checkbox"><input type="checkbox" checked={gen[k]} onChange={(x) => setGen({ ...gen, [k]: x.target.checked })} />{{ upper: 'A-Z', lower: 'a-z', digits: '0-9', symbols: '符号' }[k]}</label>
          ))}
        </div>
      </div>
      <label className="form-row"><span>网址</span><input className="input" value={e.url} onChange={(x) => setE({ ...e, url: x.target.value })} placeholder="https://" /></label>
      <label className="form-row"><span>备注</span><textarea className="input" rows={3} value={e.notes} onChange={(x) => setE({ ...e, notes: x.target.value })} placeholder="绑定手机、密保问题提示等" /></label>
      <div className="form-row"><span>关联素材文件</span>
        <div className="tags">{files.map((f) => <span key={f.id} className="chip">{f.name}<button className="chip-x" onClick={() => setFiles(files.filter((x) => x.id !== f.id))}>×</button></span>)}</div>
        <input className="input input-sm" value={fq} onChange={(x) => setFq(x.target.value)} placeholder="搜文件名添加，如 营业执照" />
        {hits.length > 0 && <div className="hits">{hits.map((h) => <div key={h.id} className="hit" onClick={() => { if (!files.some((f) => f.id === h.id)) setFiles([...files, { id: h.id, name: h.name }]); setFq(''); }}>{h.name}</div>)}</div>}
      </div>
      <div className="form-row"><span>关联账号</span>
        <div className="multi">{all.filter((a) => a.uuid !== initial.uuid).map((a) => <button key={a.uuid} type="button" className={`chip ${links.includes(a.uuid) ? 'chip-on' : ''}`} onClick={() => setLinks(links.includes(a.uuid) ? links.filter((x) => x !== a.uuid) : [...links, a.uuid])}>{a.title}</button>)}</div>
      </div>
      <div className="row gap"><div className="spacer" /><button className="btn" onClick={onCancel}>取消</button><button className="btn btn-primary" onClick={save} data-testid="vault-save">保存</button></div>
    </div>
  );
}

function ChangeMaster({ onClose }: { onClose: () => void }) {
  const [o, setO] = useState('');
  const [n, setN] = useState('');
  const [n2, setN2] = useState('');
  return (
    <Modal title="修改主密码" onClose={onClose} width={440} footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" onClick={async () => { if (n !== n2) return toast('两次输入的新主密码不一样', 'error'); const r = await attempt(() => api.vaultChangeMaster(o, n), '主密码已修改'); if (r !== undefined) onClose(); }}>修改</button></>}>
      <label className="form-row"><span>原主密码</span><input className="input" type="password" value={o} onChange={(e) => setO(e.target.value)} autoFocus /></label>
      <label className="form-row"><span>新主密码</span><input className="input" type="password" value={n} onChange={(e) => setN(e.target.value)} /></label>
      <Strength pw={n} />
      <label className="form-row"><span>再输一遍</span><input className="input" type="password" value={n2} onChange={(e) => setN2(e.target.value)} /></label>
    </Modal>
  );
}
