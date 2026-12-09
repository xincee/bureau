import React, { useEffect, useMemo, useState } from 'react';
import { api, type AppState, type OpLog, type Plan } from './api';
import { useLocale } from './i18n';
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
  const { bi } = useLocale();
  return (
    <>
      {[...node.children.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh')).map((c) => (
        <div key={c.name}>
          <div className="tree-row" style={{ paddingLeft: 8 + depth * 18 }}>
            <Icon name="folder" size={14} /> {c.name}
            {c.isNew && <span className="mini-badge new">{bi('新建', 'New')}</span>}
            {c.files > 0 && <span className="muted"> · {bi(`放入 ${c.files} 个文件`, `${c.files} files`)}</span>}
          </div>
          <Tree node={c} depth={depth + 1} />
        </div>
      ))}
    </>
  );
}

export function OrganizeModal({ state, onClose, onDone, initialRoot, fromQueue: initialQueue = false }: { state: AppState; onClose: () => void; onDone: () => void; initialRoot?: number; fromQueue?: boolean }) {
  const { bi } = useLocale();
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
    const ok = await confirmDialog(bi('确认执行整理', 'Confirm Auto-Organize'), (
      <>
        <p>{bi(
          <>将新建 <b>{plan.dirsToCreate.length}</b> 个文件夹，改名/移动 <b>{plan.moves.length}</b> 个文件。</>,
          <>Creates <b>{plan.dirsToCreate.length}</b> folder(s) and renames/moves <b>{plan.moves.length}</b> file(s).</>,
        )}</p>
        <p>{bi('文枢不会删除任何文件；整理完可以在「整理记录」里整批撤销。', 'Bureau never deletes files; every batch can be undone in Organize History.')}</p>
      </>
    ), bi('确认执行', 'Run'));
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
      toast(
        r.status === 'undone'
          ? bi(`已撤销：${r.undo?.restored ?? 0} 个文件回到原来的名字和位置`, `Undone: restored ${r.undo?.restored ?? 0} file(s)`)
          : bi(`部分撤销：${r.undo?.skipped.length} 个文件未能恢复，详见整理记录`, `Partial undo: ${r.undo?.skipped.length} file(s) skipped`),
        r.status === 'undone' ? 'ok' : 'error',
      );
      setResult(r);
      onDone();
    }
  };

  const root = state.roots.find((r) => r.id === rootId);
  return (
    <Modal
      title={<><Icon name="wand" /> {bi('自动整理', 'Auto Organize')}</>}
      onClose={onClose}
      width={980}
      className="organize-modal"
      footer={
        <>
          {result ? (
            <>
              {result.status === 'done' && result.entries.length > 0 && <button className="btn" disabled={busy} onClick={undo}><Icon name="undo" size={14} /> {bi('撤销这次整理', 'Undo Batch')}</button>}
              <button className="btn btn-primary" onClick={onClose}>{bi('完成', 'Done')}</button>
            </>
          ) : (
            <>
              <button className="btn" onClick={onClose}>{bi('取消', 'Cancel')}</button>
              <button className="btn" disabled={busy || !rootId} onClick={preview}><Icon name="eye" size={14} /> {plan ? bi('重新预览', 'Refresh Preview') : bi('生成预览', 'Preview')}</button>
              <button className="btn btn-primary" disabled={busy || !plan || plan.moves.length === 0} onClick={execute} data-testid="organize-execute"><Icon name="check" size={14} /> {bi('确认执行', 'Execute')}</button>
            </>
          )}
        </>
      }
    >
      {managed.length === 0 ? (
        <div className="empty-state">
          <p>{bi('还没有「托管」文件夹。自动整理只会在托管文件夹里动手，只读文件夹一个字节都不动。', 'No Managed folders linked yet. Auto Organize only runs on Managed folders; Read-only folders remain untouched.')}</p>
          <p>{bi('请在「设置 → 文件夹」里把一个文件夹设为托管（建议先用测试文件夹试一次）。', 'Set a folder to Managed in Settings → Folders first.')}</p>
        </div>
      ) : (
        <>
          <div className="row gap center organize-top">
            <span>{bi('整理哪个托管文件夹：', 'Target Managed Folder:')}</span>
            <select className="input" value={rootId} onChange={(e) => { setRootId(Number(e.target.value)); setPlan(null); setResult(null); }}>
              {managed.map((r) => <option key={r.id} value={r.id}>{r.label} — {r.path}</option>)}
            </select>
            {state.queueCount > 0 && (
              <label className="checkbox small" title={bi('自动规则决定要改名/移动的文件', 'Files queued by automation rules')}><input type="checkbox" checked={fromQueue} onChange={(e) => { setFromQueue(e.target.checked); setPlan(null); }} data-testid="organize-from-queue" /> {bi(`只整理规则排队的文件（${state.queueCount} 个）`, `Rule-queued only (${state.queueCount})`)}</label>
            )}
          </div>
          {!plan && !result && (
            <div className="organize-intro">
              <p>{bi('先预览，再执行：预览会列出将要新建的文件夹、每个文件的新名字和新位置、以及被跳过的文件和原因。', 'Preview first, then apply: inspects new directories, target filenames, and skipped items with reasons before touching disk.')}</p>
              <ul>
                <li>{bi(<>只在这个托管文件夹里改名和移动，<b>从不删除</b>；</>, <>Renames and moves within this folder only — <b>never deletes</b>;</>)}</li>
                <li>{bi('正在被打开的文件、剪辑工程（Premiere / 达芬奇 / AE / Vegas / 剪映草稿）所在的文件夹不动；', 'Open files and active NLE project folders are safely skipped;')}</li>
                <li>{bi('同名会自动加序号；非法字符和过长的路径会自动处理；', 'Collisions auto-suffix; invalid characters/long paths are sanitized;')}</li>
                <li>{bi('每次整理都有记录，可以整批撤销。', 'Every batch is logged for full undo.')}</li>
              </ul>
              {root?.cloud && <div className="notice warn">{bi(`这是 ${root.cloud} 同步文件夹：执行时会放慢速度、分批进行，避免同步冲突。`, `${root.cloud} sync folder detected: throttled batch execution enabled.`)}</div>}
            </div>
          )}
          {busy && progress && <div className="progress"><div style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} /><span>{bi('正在整理', 'Organizing')} {progress.done}/{progress.total}</span></div>}
          {plan && (
            <>
              <div className="plan-summary" data-testid="plan-summary">
                <div><b>{plan.dirsToCreate.length}</b><span>{bi('个新文件夹', 'New Folders')}</span></div>
                <div><b>{plan.moves.length}</b><span>{bi('个文件改名/移动', 'Files to Move')}</span></div>
                <div><b>{plan.skipped.length}</b><span>{bi('个跳过', 'Skipped')}</span></div>
                <div><b>{plan.unchanged}</b><span>{bi('个已符合规则', 'Already Organized')}</span></div>
              </div>
              {cloud && <div className="notice warn">{bi(`检测到 ${cloud} 同步文件夹：将放慢节奏分批执行。`, `${cloud} sync folder detected: throttled execution enabled.`)}</div>}
              <div className="tabs">
                <button className={tab === 'moves' ? 'on' : ''} onClick={() => setTab('moves')}>{bi('原路径 → 新路径', 'Moves')} ({plan.moves.length})</button>
                <button className={tab === 'tree' ? 'on' : ''} onClick={() => setTab('tree')}>{bi(`整理后的文件夹（${plan.dirsToCreate.length} 新建）`, `Folder Tree (${plan.dirsToCreate.length} new)`)}</button>
                <button className={tab === 'skipped' ? 'on' : ''} onClick={() => setTab('skipped')}>{bi('跳过的文件', 'Skipped')} ({plan.skipped.length})</button>
              </div>
              <div className="plan-body">
                {tab === 'tree' && <div className="tree">{tree && tree.children.size ? <Tree node={tree} /> : <div className="muted pad">{bi('没有需要新建的文件夹', 'No new folders needed')}</div>}</div>}
                {tab === 'moves' && (
                  <table className="plan-table">
                    <thead><tr><th>{bi('原路径', 'Source')}</th><th /><th>{bi('新路径', 'Target')}</th></tr></thead>
                    <tbody>
                      {plan.moves.map((m) => (
                        <tr key={m.fileId}>
                          <td title={m.from}>{rel(plan.rootPath, m.from)}</td>
                          <td className="arrow">→</td>
                          <td title={m.to}>
                            {rel(plan.rootPath, m.to)}
                            {m.role === 'current' && <span className="mini-badge cur">{bi(`当前版 v${m.version}`, `Latest v${m.version}`)}</span>}
                            {m.role === 'history' && <span className="mini-badge">{bi(`历史 v${m.version}`, `History v${m.version}`)}</span>}
                          </td>
                        </tr>
                      ))}
                      {plan.moves.length === 0 && <tr><td colSpan={3} className="muted pad">{bi('没有需要改动的文件', 'No moves needed')}</td></tr>}
                    </tbody>
                  </table>
                )}
                {tab === 'skipped' && (
                  <table className="plan-table">
                    <thead><tr><th>{bi('文件', 'File')}</th><th>{bi('原因', 'Reason')}</th></tr></thead>
                    <tbody>
                      {plan.skipped.map((s) => (
                        <tr key={`${s.fileId}-${s.path}`}><td title={s.path}>{rel(plan.rootPath, s.path)}</td><td>{s.reason}</td></tr>
                      ))}
                      {plan.skipped.length === 0 && <tr><td colSpan={2} className="muted pad">{bi('没有跳过的文件', 'No skipped files')}</td></tr>}
                    </tbody>
                  </table>
                )}
              </div>
              {plan.skipped.some((s) => /^(缺少字段|必填|类别未确认)/.test(s.reason)) && (
                <div className="notice">{bi('缺少信息的文件已留在「收件箱」，补全类别或字段后再整理即可。', 'Files missing metadata stay in Inbox; complete category or fields and retry.')}</div>
              )}
            </>
          )}
          {result && (
            <div className="result" data-testid="organize-result">
              <h3>{result.status === 'done' ? bi('整理完成', 'Organize Complete') : result.status === 'undone' ? bi('已整批撤销', 'Batch Undone') : result.status === 'undo-partial' ? bi('部分撤销', 'Partial Undo') : bi('已结束', 'Finished')}</h3>
              <p>{bi(
                <>改名/移动 <b>{result.entries.length}</b> 个文件，新建 <b>{result.createdDirs.length}</b> 个文件夹，跳过 <b>{result.skipped.length}</b> 个。</>,
                <>Moved <b>{result.entries.length}</b> file(s), created <b>{result.createdDirs.length}</b> folder(s), skipped <b>{result.skipped.length}</b>.</>,
              )}</p>
              {result.undo && <p>{bi(`撤销：恢复 ${result.undo.restored} 个文件，移除 ${result.undo.removedDirs} 个空文件夹${result.undo.skipped.length ? `，${result.undo.skipped.length} 个未能恢复` : ''}。`, `Undo: restored ${result.undo.restored} file(s), removed ${result.undo.removedDirs} empty dir(s)${result.undo.skipped.length ? `, ${result.undo.skipped.length} failed` : ''}.`)}</p>}
              <p className="muted">{bi(`记录编号 ${result.batchId}，可在左侧「整理记录」里查看或撤销。`, `Batch ${result.batchId} saved in Organize History.`)}</p>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

export function BatchesView({ onChanged }: { onChanged: () => void }) {
  const { locale, bi } = useLocale();
  const [list, setList] = useState<Awaited<ReturnType<typeof api.listBatches>>>([]);
  const [open, setOpen] = useState<OpLog | null>(null);
  const load = async () => setList(await api.listBatches());
  useEffect(() => {
    void load();
  }, []);
  const statusText: Record<string, [string, string]> = {
    done: ['已执行', 'Completed'],
    undone: ['已撤销', 'Undone'],
    'undo-partial': ['部分撤销', 'Partial Undo'],
    running: ['未完成', 'Incomplete'],
  };
  return (
    <div className="page">
      <h2>{bi('整理记录', 'Organize History')}</h2>
      <p className="muted">{bi('每次自动整理都会记下每个文件原来的名字和位置（同时保存为 JSON 文件），可以整批撤销。', 'Every batch records before/after filenames and paths so you can undo an entire run at any time.')}</p>
      <table className="plan-table">
        <thead><tr><th>{bi('时间', 'Time')}</th><th>{bi('文件夹', 'Folder')}</th><th>{bi('改名/移动', 'Moved')}</th><th>{bi('跳过', 'Skipped')}</th><th>{bi('状态', 'Status')}</th><th /></tr></thead>
        <tbody>
          {list.map((b) => {
            const stPair = statusText[b.status];
            return (
              <tr key={b.id}>
                <td>{new Date(b.createdAt).toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN')}</td>
                <td title={b.rootPath}>{b.rootPath}</td>
                <td>{b.moved}</td>
                <td>{b.skipped}</td>
                <td>{stPair ? bi(stPair[0], stPair[1]) : b.status}</td>
                <td className="nowrap">
                  <button className="btn btn-xs" onClick={async () => setOpen(await api.getBatch(b.id))}>{bi('查看', 'Details')}</button>{' '}
                  {(b.status === 'done' || b.status === 'running') && b.moved > 0 && (
                    <button
                      className="btn btn-xs"
                      onClick={async () => {
                        if (!(await confirmDialog(bi('整批撤销', 'Undo Batch'), bi(`把这次整理改动的 ${b.moved} 个文件全部改回原来的名字和位置？`, `Restore all ${b.moved} file(s) from this batch back to their original locations?`), bi('撤销', 'Undo')))) return;
                        const r = await attempt(() => api.undoOrganize(b.id));
                        if (r) toast(r.status === 'undone' ? bi(`已撤销 ${r.undo?.restored} 个文件`, `Undone ${r.undo?.restored} file(s)`) : bi(`部分撤销，${r.undo?.skipped.length} 个未能恢复`, `Partial undo: ${r.undo?.skipped.length} failed`), r.status === 'undone' ? 'ok' : 'error');
                        await load();
                        onChanged();
                      }}
                    >
                      {bi('整批撤销', 'Undo Batch')}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
          {!list.length && <tr><td colSpan={6} className="muted pad">{bi('还没有整理过', 'No organize batches yet')}</td></tr>}
        </tbody>
      </table>
      {open && (
        <Modal title={bi(`整理记录 ${open.batchId}`, `Batch ${open.batchId}`)} onClose={() => setOpen(null)} width={900}>
          <h4>{bi(`改名/移动（${open.entries.length}）`, `Moved (${open.entries.length})`)}</h4>
          <table className="plan-table">
            <tbody>
              {open.entries.map((e) => (
                <tr key={e.fileId + e.to}><td>{rel(open.rootPath, e.from)}</td><td className="arrow">→</td><td>{rel(open.rootPath, e.to)}</td></tr>
              ))}
            </tbody>
          </table>
          <h4>{bi(`跳过（${open.skipped.length}）`, `Skipped (${open.skipped.length})`)}</h4>
          <table className="plan-table">
            <tbody>
              {open.skipped.map((s, i) => (<tr key={i}><td>{rel(open.rootPath, s.path)}</td><td>{s.reason}</td></tr>))}
            </tbody>
          </table>
          {open.undo && (
            <>
              <h4>{bi('撤销结果', 'Undo Summary')}</h4>
              <p>{bi(`恢复 ${open.undo.restored} 个；未恢复 ${open.undo.skipped.length} 个`, `Restored ${open.undo.restored}; skipped ${open.undo.skipped.length}`)}</p>
              {open.undo.skipped.map((s, i) => <div key={i} className="muted">{s.path}: {s.reason}</div>)}
            </>
          )}
        </Modal>
      )}
    </div>
  );
}
