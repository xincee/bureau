import React, { useEffect, useMemo, useState } from 'react';
import { api, type AppState, type OpLog, type Plan } from './api';
import { attempt, confirmDialog, Icon, Modal, toast } from './ui';

function rel(root: string, p: string) {
  if (p.startsWith(root)) return p.slice(root.length).replace(/^[\\/]+/, '');
  return p;
}
const sepOf = (p: string) => (p.includes('\\') && !p.includes('/') ? '\\' : '/');

interface TreeNode {
  name: string;
  isNew: boolean;
  children: Map<string, TreeNode>;
  files: number;
}

function buildTree(plan: Plan): TreeNode {
  const root: TreeNode = { name: '', isNew: false, children: new Map(), files: 0 };
  const newDirs = new Set(plan.dirsToCreate.map((d) => rel(plan.rootPath, d)));
  const add = (relDir: string, file: boolean) => {
    const parts = relDir.split(/[\\/]+/).filter(Boolean);
    let node = root;
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}${sepOf(plan.rootPath)}${part}` : part;
      if (!node.children.has(part)) node.children.set(part, { name: part, isNew: newDirs.has(acc), children: new Map(), files: 0 });
      node = node.children.get(part)!;
    }
    if (file) node.files++;
  };
  for (const d of newDirs) add(d, false);
  for (const m of plan.moves) {
    const r = rel(plan.rootPath, m.to);
    const idx = Math.max(r.lastIndexOf('/'), r.lastIndexOf('\\'));
    add(idx >= 0 ? r.slice(0, idx) : '', true);
  }
  return root;
}

function Tree({ node, depth = 0 }: { node: TreeNode; depth?: number }) {
  return (
    <>
      {[...node.children.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh')).map((c) => (
        <div key={c.name}>
          <div className="tree-row" style={{ paddingLeft: 8 + depth * 18 }}>
            <Icon name="folder" size={14} /> {c.name}
            {c.isNew && <span className="mini-badge new">新建</span>}
            {c.files > 0 && <span className="muted"> · 放入 {c.files} 个文件</span>}
          </div>
          <Tree node={c} depth={depth + 1} />
        </div>
      ))}
    </>
  );
}

export function OrganizeModal({ state, onClose, onDone, initialRoot, fromQueue: initialQueue = false }: { state: AppState; onClose: () => void; onDone: () => void; initialRoot?: number; fromQueue?: boolean }) {
  const managed = state.roots.filter((r) => r.mode === 'managed');
  const [rootId, setRootId] = useState<number>(initialRoot ?? managed[0]?.id ?? 0);
  const [fromQueue, setFromQueue] = useState(initialQueue && state.queueCount > 0);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [cloud, setCloud] = useState<string | null>(null);
  const [tab, setTab] = useState<'tree' | 'moves' | 'skipped'>('moves');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<OpLog | null>(null);

  useEffect(() => window.suku.on((e) => e.type === 'organize-progress' && setProgress({ done: e.done, total: e.total })), []);
  const tree = useMemo(() => (plan ? buildTree(plan) : null), [plan]);

  const preview = async () => {
    setBusy(true);
    setResult(null);
    const r = await attempt(() => api.previewOrganize(rootId, fromQueue));
    setBusy(false);
    if (r) {
      setPlan(r.plan);
      setCloud(r.cloud);
      setTab(r.plan.moves.length ? 'moves' : 'skipped');
    }
  };
  const execute = async () => {
    if (!plan) return;
    const ok = await confirmDialog('确认执行整理', (
      <>
        <p>将新建 <b>{plan.dirsToCreate.length}</b> 个文件夹，改名/移动 <b>{plan.moves.length}</b> 个文件。</p>
        <p>素库不会删除任何文件；整理完可以在「整理记录」里整批撤销。</p>
      </>
    ), '确认执行');
    if (!ok) return;
    setBusy(true);
    setProgress({ done: 0, total: plan.moves.length });
    const log = await attempt(() => api.executeOrganize(plan.id));
    setBusy(false);
    setProgress(null);
    if (log) {
      setResult(log);
      setPlan(null);
      onDone();
    }
  };
  const undo = async () => {
    if (!result) return;
    setBusy(true);
    const r = await attempt(() => api.undoOrganize(result.batchId));
    setBusy(false);
    if (r) {
      toast(r.status === 'undone' ? `已撤销：${r.undo?.restored ?? 0} 个文件回到原来的名字和位置` : `部分撤销：${r.undo?.skipped.length} 个文件未能恢复，详见整理记录`, r.status === 'undone' ? 'ok' : 'error');
      setResult(r);
      onDone();
    }
  };

  const root = state.roots.find((r) => r.id === rootId);
  return (
    <Modal
      title={<><Icon name="wand" /> 自动整理</>}
      onClose={onClose}
      width={980}
      className="organize-modal"
      footer={
        <>
          {result ? (
            <>
              {result.status === 'done' && result.entries.length > 0 && <button className="btn" disabled={busy} onClick={undo}><Icon name="undo" size={14} /> 撤销这次整理</button>}
              <button className="btn btn-primary" onClick={onClose}>完成</button>
            </>
          ) : (
            <>
              <button className="btn" onClick={onClose}>取消</button>
              <button className="btn" disabled={busy || !rootId} onClick={preview}><Icon name="eye" size={14} /> {plan ? '重新预览' : '生成预览'}</button>
              <button className="btn btn-primary" disabled={busy || !plan || plan.moves.length === 0} onClick={execute} data-testid="organize-execute"><Icon name="check" size={14} /> 确认执行</button>
            </>
          )}
        </>
      }
    >
      {managed.length === 0 ? (
        <div className="empty-state">
          <p>还没有「托管」文件夹。自动整理只会在托管文件夹里动手，只读文件夹一个字节都不动。</p>
          <p>请在「设置 → 文件夹」里把一个文件夹设为托管（建议先用测试文件夹试一次）。</p>
        </div>
      ) : (
        <>
          <div className="row gap center organize-top">
            <span>整理哪个托管文件夹：</span>
            <select className="input" value={rootId} onChange={(e) => { setRootId(Number(e.target.value)); setPlan(null); setResult(null); }}>
              {managed.map((r) => <option key={r.id} value={r.id}>{r.label} — {r.path}</option>)}
            </select>
            {state.queueCount > 0 && (
              <label className="checkbox small" title="自动规则决定要改名/移动的文件"><input type="checkbox" checked={fromQueue} onChange={(e) => { setFromQueue(e.target.checked); setPlan(null); }} data-testid="organize-from-queue" /> 只整理规则排队的文件（{state.queueCount} 个）</label>
            )}
          </div>
          {!plan && !result && (
            <div className="organize-intro">
              <p>先预览，再执行：预览会列出将要新建的文件夹、每个文件的新名字和新位置、以及被跳过的文件和原因。</p>
              <ul>
                <li>只在这个托管文件夹里改名和移动，<b>从不删除</b>；</li>
                <li>正在被打开的文件、剪辑工程（Premiere / 达芬奇 / AE / Vegas / 剪映草稿）所在的文件夹不动；</li>
                <li>同名会自动加序号；非法字符和过长的路径会自动处理；</li>
                <li>每次整理都有记录，可以整批撤销。</li>
              </ul>
              {root?.cloud && <div className="notice warn">这是 {root.cloud} 同步文件夹：执行时会放慢速度、分批进行，避免同步冲突。</div>}
            </div>
          )}
          {busy && progress && <div className="progress"><div style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} /><span>正在整理 {progress.done}/{progress.total}</span></div>}
          {plan && (
            <>
              <div className="plan-summary" data-testid="plan-summary">
                <div><b>{plan.dirsToCreate.length}</b><span>个新文件夹</span></div>
                <div><b>{plan.moves.length}</b><span>个文件改名/移动</span></div>
                <div><b>{plan.skipped.length}</b><span>个跳过</span></div>
                <div><b>{plan.unchanged}</b><span>个已符合规则</span></div>
              </div>
              {cloud && <div className="notice warn">检测到 {cloud} 同步文件夹：将放慢节奏分批执行。</div>}
              <div className="tabs">
                <button className={tab === 'moves' ? 'on' : ''} onClick={() => setTab('moves')}>原路径 → 新路径（{plan.moves.length}）</button>
                <button className={tab === 'tree' ? 'on' : ''} onClick={() => setTab('tree')}>整理后的文件夹（{plan.dirsToCreate.length} 新建）</button>
                <button className={tab === 'skipped' ? 'on' : ''} onClick={() => setTab('skipped')}>跳过的文件（{plan.skipped.length}）</button>
              </div>
              <div className="plan-body">
                {tab === 'tree' && <div className="tree">{tree && tree.children.size ? <Tree node={tree} /> : <div className="muted pad">没有需要新建的文件夹</div>}</div>}
                {tab === 'moves' && (
                  <table className="plan-table">
                    <thead><tr><th>原路径</th><th /><th>新路径</th></tr></thead>
                    <tbody>
                      {plan.moves.map((m) => (
                        <tr key={m.fileId}>
                          <td title={m.from}>{rel(plan.rootPath, m.from)}</td>
                          <td className="arrow">→</td>
                          <td title={m.to}>
                            {rel(plan.rootPath, m.to)}
                            {m.role === 'current' && <span className="mini-badge cur">当前版 v{m.version}</span>}
                            {m.role === 'history' && <span className="mini-badge">历史 v{m.version}</span>}
                          </td>
                        </tr>
                      ))}
                      {plan.moves.length === 0 && <tr><td colSpan={3} className="muted pad">没有需要改动的文件</td></tr>}
                    </tbody>
                  </table>
                )}
                {tab === 'skipped' && (
                  <table className="plan-table">
                    <thead><tr><th>文件</th><th>原因</th></tr></thead>
                    <tbody>
                      {plan.skipped.map((s) => (
                        <tr key={`${s.fileId}-${s.path}`}><td title={s.path}>{rel(plan.rootPath, s.path)}</td><td>{s.reason}</td></tr>
                      ))}
                      {plan.skipped.length === 0 && <tr><td colSpan={2} className="muted pad">没有跳过的文件</td></tr>}
                    </tbody>
                  </table>
                )}
              </div>
              {plan.skipped.some((s) => /^(缺少字段|必填|类别未确认)/.test(s.reason)) && (
                <div className="notice">缺少信息的文件已留在「收件箱」，补全类别或字段后再整理即可。</div>
              )}
            </>
          )}
          {result && (
            <div className="result" data-testid="organize-result">
              <h3>{result.status === 'done' ? '整理完成' : result.status === 'undone' ? '已整批撤销' : result.status === 'undo-partial' ? '部分撤销' : '已结束'}</h3>
              <p>改名/移动 <b>{result.entries.length}</b> 个文件，新建 <b>{result.createdDirs.length}</b> 个文件夹，跳过 <b>{result.skipped.length}</b> 个。</p>
              {result.undo && <p>撤销：恢复 {result.undo.restored} 个文件，移除 {result.undo.removedDirs} 个空文件夹{result.undo.skipped.length ? `，${result.undo.skipped.length} 个未能恢复` : ''}。</p>}
              <p className="muted">记录编号 {result.batchId}，可在左侧「整理记录」里查看或撤销。</p>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

export function BatchesView({ onChanged }: { onChanged: () => void }) {
  const [list, setList] = useState<Awaited<ReturnType<typeof api.listBatches>>>([]);
  const [open, setOpen] = useState<OpLog | null>(null);
  const load = async () => setList(await api.listBatches());
  useEffect(() => {
    void load();
  }, []);
  const statusText: Record<string, string> = { done: '已执行', undone: '已撤销', 'undo-partial': '部分撤销', running: '未完成' };
  return (
    <div className="page">
      <h2>整理记录</h2>
      <p className="muted">每次自动整理都会记下每个文件原来的名字和位置（同时保存为 JSON 文件），可以整批撤销。</p>
      <table className="plan-table">
        <thead><tr><th>时间</th><th>文件夹</th><th>改名/移动</th><th>跳过</th><th>状态</th><th /></tr></thead>
        <tbody>
          {list.map((b) => (
            <tr key={b.id}>
              <td>{new Date(b.createdAt).toLocaleString('zh-CN')}</td>
              <td title={b.rootPath}>{b.rootPath}</td>
              <td>{b.moved}</td>
              <td>{b.skipped}</td>
              <td>{statusText[b.status] ?? b.status}</td>
              <td className="nowrap">
                <button className="btn btn-xs" onClick={async () => setOpen(await api.getBatch(b.id))}>查看</button>{' '}
                {(b.status === 'done' || b.status === 'running') && b.moved > 0 && (
                  <button
                    className="btn btn-xs"
                    onClick={async () => {
                      if (!(await confirmDialog('整批撤销', `把这次整理改动的 ${b.moved} 个文件全部改回原来的名字和位置？`, '撤销'))) return;
                      const r = await attempt(() => api.undoOrganize(b.id));
                      if (r) toast(r.status === 'undone' ? `已撤销 ${r.undo?.restored} 个文件` : `部分撤销，${r.undo?.skipped.length} 个未能恢复`, r.status === 'undone' ? 'ok' : 'error');
                      await load();
                      onChanged();
                    }}
                  >
                    整批撤销
                  </button>
                )}
              </td>
            </tr>
          ))}
          {!list.length && <tr><td colSpan={6} className="muted pad">还没有整理过</td></tr>}
        </tbody>
      </table>
      {open && (
        <Modal title={`整理记录 ${open.batchId}`} onClose={() => setOpen(null)} width={900}>
          <h4>改名/移动（{open.entries.length}）</h4>
          <table className="plan-table">
            <tbody>
              {open.entries.map((e) => (
                <tr key={e.fileId + e.to}><td>{rel(open.rootPath, e.from)}</td><td className="arrow">→</td><td>{rel(open.rootPath, e.to)}</td></tr>
              ))}
            </tbody>
          </table>
          <h4>跳过（{open.skipped.length}）</h4>
          <table className="plan-table">
            <tbody>
              {open.skipped.map((s, i) => (<tr key={i}><td>{rel(open.rootPath, s.path)}</td><td>{s.reason}</td></tr>))}
            </tbody>
          </table>
          {open.undo && (
            <>
              <h4>撤销结果</h4>
              <p>恢复 {open.undo.restored} 个；未恢复 {open.undo.skipped.length} 个</p>
              {open.undo.skipped.map((s, i) => <div key={i} className="muted">{s.path}：{s.reason}</div>)}
            </>
          )}
        </Modal>
      )}
    </div>
  );
}
