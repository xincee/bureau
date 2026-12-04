import React, { useEffect, useState } from 'react';
import { api, fmtDate, fmtSize, type AppState, type ContentMode, type FileRow, type Proposal } from './api';
import { Thumb } from './Grid';
import { FieldInput } from './Detail';
import { attempt, Icon, Modal, toast } from './ui';

export function VersionsView({ onChanged, onSelect }: { onChanged: () => void; onSelect: (id: number) => void }) {
  const [list, setList] = useState<Proposal[] | null>(null);
  const load = async () => setList(await api.versionProposals());
  useEffect(() => {
    void load();
  }, []);
  const confirm = async (p: Proposal) => {
    await attempt(() => api.confirmProposal(p.fileIds, p.name));
    await load();
    onChanged();
  };
  return (
    <div className="page">
      <div className="row between center">
        <div>
          <h2>版本建议</h2>
          <p className="muted">这些文件看起来是同一个文件改了几遍（「最终版」「最终版2」「(1)」「v2」「副本」…）。确认后列表里只显示最新版，旧版在详情的「版本历史」里。</p>
        </div>
        {list && list.length > 1 && (
          <button className="btn btn-primary" onClick={async () => { for (const p of list) await api.confirmProposal(p.fileIds, p.name); toast(`已确认 ${list.length} 个版本组`, 'ok'); await load(); onChanged(); }}>全部确认</button>
        )}
      </div>
      {list === null ? <div className="muted">加载中…</div> : list.length === 0 ? <div className="empty-state">暂时没有新的版本建议。</div> : null}
      {list?.map((p) => (
        <div className="proposal" key={p.key} data-testid="proposal">
          <div className="proposal-head">
            <b>{p.name}</b> <span className="muted">· {p.files.length} 个版本</span>
            <div className="spacer" />
            <button className="btn btn-sm" onClick={async () => { await api.dismissProposal(p.key); await load(); onChanged(); }}>不是同一文件</button>
            <button className="btn btn-sm btn-primary" onClick={() => confirm(p)}>确认为版本组</button>
          </div>
          <div className="proposal-files">
            {p.files.map((f, i) => (
              <div key={f.id} className="proposal-file" onClick={() => onSelect(f.id)}>
                <div className="pf-thumb"><Thumb f={f} hover={false} /></div>
                <div>
                  <div className="pf-name">v{i + 1} {i === p.files.length - 1 && <span className="mini-badge cur">将成为当前版</span>}</div>
                  <div className="pf-file" title={f.path}>{f.name}</div>
                  <div className="muted">{fmtDate(f.mtime, true)} · {fmtSize(f.size)}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function DupesView({ onSelect }: { onSelect: (id: number) => void }) {
  const [list, setList] = useState<{ hash: string; confirmed: boolean; files: FileRow[] }[] | null>(null);
  useEffect(() => {
    void api.duplicates().then(setList);
  }, []);
  return (
    <div className="page">
      <h2>查重</h2>
      <p className="muted">按文件指纹（大小 + 开头和结尾的内容）找出的疑似重复。点「核对完整内容」会逐字节计算确认。素库只提示，不会删除任何文件。</p>
      {list === null ? <div className="muted">加载中…</div> : list.length === 0 ? <div className="empty-state">没有发现重复文件。</div> : null}
      {list?.map((g) => (
        <div className="proposal" key={g.hash}>
          <div className="proposal-head">
            <b>{g.files[0]?.name}</b>
            <span className={`mini-badge ${g.confirmed ? 'cur' : ''}`}>{g.confirmed ? '已确认内容完全相同' : '疑似重复'}</span>
            <div className="spacer" />
            {!g.confirmed && (
              <button className="btn btn-sm" onClick={async () => { const r = await attempt(() => api.confirmDuplicates(g.files.map((f) => f.id))); if (r) setList(r); }}>核对完整内容</button>
            )}
          </div>
          {g.files.map((f) => (
            <div key={f.id} className="dupe-link" onClick={() => onSelect(f.id)} title={f.path}>
              {f.path} <span className="muted">· {fmtSize(f.size)} · {fmtDate(f.mtime)}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function AddFolderModal({ initialPath, onClose, onAdded }: { initialPath?: string; onClose: () => void; onAdded: () => void }) {
  const [p, setP] = useState(initialPath ?? '');
  const [mode, setMode] = useState<'managed' | 'readonly'>('readonly');
  const [contentMode, setContentMode] = useState<ContentMode>('text');
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={<><Icon name="folderPlus" /> 关联文件夹</>}
      onClose={onClose}
      width={620}
      footer={
        <>
          <button className="btn" onClick={onClose}>取消</button>
          <button
            className="btn btn-primary"
            disabled={!p || busy}
            data-testid="add-folder-confirm"
            onClick={async () => {
              setBusy(true);
              const r = await attempt(() => api.addRoot(p, mode, contentMode), '已添加，正在建立索引…');
              setBusy(false);
              if (r) {
                onAdded();
                onClose();
              }
            }}
          >
            添加并建立索引
          </button>
        </>
      }
    >
      <div className="form-row">
        <span>文件夹</span>
        <div className="row gap">
          <input className="input grow" value={p} onChange={(e) => setP(e.target.value)} placeholder="例如 D:\素材总库" />
          <button className="btn" onClick={async () => { const r = await api.pickFolder(); if (r) setP(r); }}>浏览…</button>
        </div>
      </div>
      <div className="mode-pick">
        <label className={`mode ${mode === 'readonly' ? 'on' : ''}`}>
          <input type="radio" checked={mode === 'readonly'} onChange={() => setMode('readonly')} />
          <div>
            <b>只读</b>
            <p>只建索引，用来搜和看；不改名、不移动，一个字节都不动。适合桌面、别人共享的文件夹、移动硬盘的老资料。</p>
          </div>
        </label>
        <label className={`mode ${mode === 'managed' ? 'on' : ''}`}>
          <input type="radio" checked={mode === 'managed'} onChange={() => setMode('managed')} data-testid="mode-managed" />
          <div>
            <b>托管</b>
            <p>建索引，并允许「自动整理」在这个文件夹里自动建文件夹、改名、移动、版本命名（每次先预览、可撤销、从不删除）。</p>
          </div>
        </label>
      </div>
      <div className="form-row">
        <span>文字搜索（可以搜文件里面的字）</span>
        <select className="input" value={contentMode} onChange={(e) => setContentMode(e.target.value as ContentMode)} data-testid="add-content-mode">
          <option value="off">不提取</option>
          <option value="text">提取文档文字（Word / Excel / PPT / PDF 文字层）</option>
          <option value="ocr">文档文字 + OCR 识别图片和扫描件（中英文，后台低优先级）</option>
        </select>
      </div>
      <p className="muted small">提示：第一次请用一个测试文件夹试试自动整理，熟悉以后再托管正式的素材库。</p>
    </Modal>
  );
}

export function BatchFieldModal({ state, ids, onClose, onDone }: { state: AppState; ids: number[]; onClose: () => void; onDone: () => void }) {
  const [fieldId, setFieldId] = useState(state.fields[0]?.id ?? 0);
  const [value, setValue] = useState<unknown>('');
  const field = state.fields.find((f) => f.id === fieldId);
  return (
    <Modal
      title={`批量填字段（${ids.length} 个文件）`}
      onClose={onClose}
      width={480}
      footer={
        <>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={async () => { const n = await attempt(() => api.setFieldValue(ids, fieldId, value), `已为 ${ids.length} 个文件填写「${field?.name}」`); if (n !== undefined) { onDone(); onClose(); } }}>填写</button>
        </>
      }
    >
      <label className="form-row">
        <span>字段</span>
        <select className="input" value={fieldId} onChange={(e) => { setFieldId(Number(e.target.value)); setValue(''); }}>
          {state.fields.map((f) => <option key={f.id} value={f.id}>{f.name}（{state.fieldTypeLabels[f.type]}）</option>)}
        </select>
      </label>
      {field && (
        <div className="form-row">
          <span>值（留空 = 清除）</span>
          <FieldInput field={field} value={typeof value === 'string' ? value : JSON.stringify(value)} onSave={setValue} />
        </div>
      )}
    </Modal>
  );
}
