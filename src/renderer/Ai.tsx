import React, { useEffect, useRef, useState } from 'react';
import { api, type AiPreview, type AiRequest, type AiResult, type AiStatus } from './api';
import { ConfBadge, Icon, kbFromAi, Modal, notifyDataChanged, openContextMenu, revealFile } from './ui';

/**
 * 问 AI panel for projects & files (optional, off by default). Adapted to A-line's AiStatus (local models need no key).
 */

type Kind = AiRequest['kind'];
const KIND_LABEL: Record<Kind, string> = { ask: '提问', extract: '提取合同/报价要点', classify: 'AI 建议标签和分类', summary: 'AI 总结这个项目' };
const KIND_HINT: Record<Kind, string> = {
  ask: '根据选中文件里识别出的文字回答，回答里会标出出自哪个文件。',
  extract: '读出双方、金额、签约日、到期日、交货期、付款方式，供核对。',
  classify: '给出类别和标签建议。',
  summary: '总结进展、关键数字和日期、没做完的事，做成画布上的一张便签草稿。',
};

export function AiModal({ title, target, initialKind = 'ask', kinds, onSelect, onClose, onSummary, onOpenSettings }: {
  title: string; target: { fileIds?: number[]; projectId?: number }; initialKind?: Kind; kinds: Kind[]; onSelect: (id: number) => void; onClose: () => void;
  onSummary?: (text: string) => void; onOpenSettings?: () => void;
}) {
  return (
    <Modal title={<><Icon name="ai" /> {title}</>} onClose={onClose} width={780} className="ai-modal">
      <AiPanel target={target} kinds={kinds} initialKind={initialKind} onSelect={onSelect} onSummary={(t) => { onSummary?.(t); onClose(); }} onOpenSettings={onOpenSettings} />
    </Modal>
  );
}

export function AiPanel({ target, kinds, initialKind = 'ask', onSelect, onSummary, compact = false, onOpenSettings }: {
  target: { fileIds?: number[]; projectId?: number }; kinds: Kind[]; initialKind?: Kind; onSelect: (id: number) => void; onSummary?: (text: string) => void; compact?: boolean; onOpenSettings?: () => void;
}) {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [kind, setKind] = useState<Kind>(initialKind);
  const [q, setQ] = useState('');
  const [preview, setPreview] = useState<AiPreview | null>(null);
  const [showSample, setShowSample] = useState(false);
  const [showSent, setShowSent] = useState(!compact);
  const [run, setRun] = useState<string | null>(null);
  const [stream, setStream] = useState('');
  const [progress, setProgress] = useState('');
  const [result, setResult] = useState<AiResult | null>(null);
  const [error, setError] = useState('');
  const runRef = useRef<string | null>(null);
  const key = JSON.stringify(target);

  useEffect(() => {
    void api.aiStatus().then(setStatus);
  }, []);
  useEffect(() => {
    setResult(null);
    setStream('');
    setError('');
  }, [key, kind]);
  useEffect(() => {
    const t = setTimeout(() => void api.aiPreview({ kind, ...target, question: q }).then(setPreview).catch(() => setPreview(null)), kind === 'ask' ? 350 : 0);
    return () => clearTimeout(t);
  }, [key, kind, q]);
  useEffect(() => window.suku.on((e) => {
    if (!runRef.current || e.runId !== runRef.current) return;
    if (e.type === 'ai-chunk') setStream((s) => s + e.text);
    if (e.type === 'ai-progress') {
      setProgress(`正在处理第 ${e.done + 1}/${e.total} 个：${e.name}`);
      setStream('');
    }
  }), []);
  useEffect(() => () => {
    if (runRef.current) void api.aiCancel(runRef.current);
  }, []);

  if (!status) return <div className="muted small">…</div>;
  if (!status.ready) {
    return (
      <div className="ai-off" data-testid="ai-not-ready">
        <div className="muted">{!status.config.enabled ? '「问 AI」还没有打开。' : status.problem || '接口地址或模型还没填好。'}</div>
        <div className="muted small">在 设置 → AI 模型 里填好接口地址（支持本地 Ollama / LM Studio 或云端服务）与模型并打开开关。没有开启时文枢不会连接任何 AI 服务。</div>
        {onOpenSettings && <button className="btn btn-sm" onClick={onOpenSettings}>去设置</button>}
      </div>
    );
  }

  const send = async () => {
    if (run) return;
    if (kind === 'ask' && !q.trim()) return setError('请先输入问题');
    const pv = await api.aiPreview({ kind, ...target, question: q }).catch((e) => {
      setError(e.message);
      return null;
    });
    if (!pv) return;
    setPreview(pv);
    if (!pv.files.length && kind !== 'ask' && kind !== 'summary') return setError(pv.excluded.length ? `这些文件都不能发给 AI：${pv.excluded[0].reason}` : '没有可发送的文件');
    const id = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    runRef.current = id;
    setRun(id);
    setStream('');
    setProgress('');
    setResult(null);
    setError('');
    try {
      const r = await api.aiRun(id, { kind, ...target, question: q });
      setResult(r);
      if (kind === 'summary' && r.text) onSummary?.(r.text);
      if (kind === 'extract' || kind === 'classify') notifyDataChanged();
    } catch (e: any) {
      setError(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      runRef.current = null;
      setRun(null);
      setProgress('');
    }
  };
  const cancel = () => run && void api.aiCancel(run);

  const names = new Map<number, string>([...(preview?.files ?? []).map((f) => [f.fileId, f.name] as [number, string]), ...(result?.files ?? []).map((f) => [f.id, f.name] as [number, string])]);
  const text = result?.text ?? stream;
  return (
    <div className={`ai-panel ${compact ? 'compact' : ''}`} data-testid="ai-panel">
      {kinds.length > 1 && (
        <div className="ai-kinds">
          {kinds.map((k) => <button key={k} className={`chip ${kind === k ? 'chip-on' : ''}`} onClick={() => setKind(k)} data-testid={`ai-kind-${k}`}>{KIND_LABEL[k]}</button>)}
        </div>
      )}
      <div className="muted small">{KIND_HINT[kind]}</div>
      {kind === 'ask' && (
        <textarea className="input" rows={compact ? 2 : 3} value={q} onChange={(e) => setQ(e.target.value)} placeholder="例如：这几份合同哪份最先到期？这个报价和上一版比贵了多少？" data-testid="ai-question"
          onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && void send()} />
      )}
      <div className="row center gap">
        {run ? (
          <button className="btn btn-sm" onClick={cancel} data-testid="ai-cancel"><span className="spinner" /> 停止</button>
        ) : (
          <button className="btn btn-sm btn-primary" onClick={send} data-testid="ai-send"><Icon name="ai" size={14} /> {kind === 'ask' ? '发送' : KIND_LABEL[kind]}</button>
        )}
        {preview && (
          <button className="link muted" onClick={() => setShowSent(!showSent)} data-testid="ai-sent-toggle">
            会发送：{preview.files.length} 个文件{preview.project ? ' + 项目笔记' : ''} · 连同问题和说明约 {preview.totalChars.toLocaleString()} 字{preview.excluded.length ? ` · ${preview.excluded.length} 个不发` : ''} {showSent ? '▲' : '▼'}
          </button>
        )}
      </div>
      {preview && showSent && (
        <div className="ai-sent" data-testid="ai-sent">
          <div className="small">发给 <b>{preview.provider || preview.host}</b>（{preview.host} · {preview.model}）{preview.requests > 1 ? `，分 ${preview.requests} 次发送（每个文件一次）` : ''}：</div>
          <SentList pv={preview} />
          <button className="link" onClick={() => setShowSample(!showSample)}>{showSample ? '收起完整内容' : '查看完整的发送内容'}</button>
          {showSample && <pre className="ai-sample" data-testid="ai-sample">{preview.sample}</pre>}
        </div>
      )}
      {progress && <div className="muted small">{progress}</div>}
      {error && <div className="notice warn" data-testid="ai-error">{error}</div>}
      {(text || run) && kind !== 'extract' && kind !== 'classify' && (
        <div className="ai-answer" data-testid="ai-answer">
          <AnswerText text={text} names={names} onSelect={onSelect} />
          {run && <span className="ai-caret" />}
        </div>
      )}
      {result && kind === 'ask' && result.text.trim() && (
        <div className="row center gap">
          <button className="btn btn-sm" data-testid="ai-to-kb" title="把这次的问题和回答放进知识库编辑器，出处是回答里引用的文件；你核对、修改后保存才会入库"
            onClick={() => kbFromAi({ text: result.text, fileIds: result.cites?.length ? result.cites : (result.files ?? []).map((f) => f.id).slice(0, 1), question: q.trim(), from: '问 AI 的回答' })}>
            <Icon name="book" size={14} /> 加入知识库
          </button>
          <span className="muted small">AI 的回答可能有错，入库前请对照原文件核对。</span>
        </div>
      )}
      {result && (kind === 'extract' || kind === 'classify') && (
        <div className="ai-results" data-testid="ai-results">
          {result.results.map((r) => (
            <div key={r.fileId} className="ai-result">
              <div className="row center gap"><button className="link" onClick={() => onSelect(r.fileId)}>{r.name}</button>{r.error ? <span className="warn-text small">{r.error}</span> : <span className="muted small">{r.added ? `${r.added} 条` : `读出 ${r.items.length} 条`}</span>}</div>
              {r.items.length > 0 && compact && (
                <div className="ai-points">
                  {r.items.map((it, i) => (
                    <div key={i} className="ai-point">
                      <div className="row center gap"><span className="muted small">{it.label}</span><b className="grow">{it.value}</b><ConfBadge c={it.confidence} why={[it.reason]} /></div>
                      <div className="muted small">{it.reason}{kind === 'extract' && <> · <PointToKb r={r} it={it} /></>}</div>
                    </div>
                  ))}
                </div>
              )}
              {!compact && r.items.length > 0 && (
                <ul className="ai-point-list">{r.items.map((it, i) => (
                  <li key={i}>{it.label}：<b>{it.value}</b> <ConfBadge c={it.confidence} why={[it.reason]} />
                    <span className="muted small"> — {it.reason}</span>{kind === 'extract' && <> · <PointToKb r={r} it={it} /></>}</li>
                ))}</ul>
              )}
            </div>
          ))}
        </div>
      )}
      {result && result.cites && result.cites.length > 0 && (
        <div className="ai-cites">
          <span className="muted small">提到的文件：</span>
          {result.cites.map((id) => <button key={id} className="chip" onClick={() => onSelect(id)}>[#{id}] {names.get(id) ?? '文件'}</button>)}
        </div>
      )}
    </div>
  );
}

function PointToKb({ r, it }: { r: AiResult['results'][number]; it: AiResult['results'][number]['items'][number] }) {
  return (
    <button className="link" title="以此生成一条知识草稿，进知识库编辑器核对后保存"
      onClick={() => kbFromAi({ text: `${it.label}：${it.value}`, fileIds: [r.fileId], question: `${r.name.replace(/\.[^.]+$/, '')} 的${it.label}是什么？`, quote: it.quote, from: 'AI 提取的要点' })}>
      加入知识库
    </button>
  );
}

function SentList({ pv }: { pv: AiPreview }) {
  return (
    <div className="ai-sent-list">
      {pv.files.map((f) => (
        <div key={f.fileId} className="ai-sent-row">
          <span>[#{f.fileId}] {f.name}</span>
          <span className="muted small">{f.total === 0 ? '没有文字（只发文件名和标签）' : f.truncated ? `截取 ${f.chars.toLocaleString()} / ${f.total.toLocaleString()} 字` : `全文 ${f.chars.toLocaleString()} 字`}</span>
        </div>
      ))}
      {pv.project && (pv.project.noteChars > 0 || pv.project.canvasChars > 0) && (
        <div className="ai-sent-row"><span>项目笔记和画布便签</span><span className="muted small">{(pv.project.noteChars + pv.project.canvasChars).toLocaleString()} 字</span></div>
      )}
      {pv.excluded.map((e) => (
        <div key={e.id} className="ai-sent-row skipped"><span>{e.name}（不会发送）</span><span className="muted small">{e.reason}</span></div>
      ))}
    </div>
  );
}

function AnswerText({ text, names, onSelect }: { text: string; names: Map<number, string>; onSelect: (id: number) => void }) {
  const parts = text.split(/(\[#\d+\])/g);
  return (
    <div className="ai-text">
      {parts.map((p, i) => {
        const m = /^\[#(\d+)\]$/.exec(p);
        if (!m) return <React.Fragment key={i}>{p}</React.Fragment>;
        const id = Number(m[1]);
        const name = names.get(id);
        return (
          <button key={i} className="ai-cite" title={name ?? `文件 #${id}`}
            onClick={() => onSelect(id)}
            onContextMenu={(e) => openContextMenu(e, [
              { label: '在右侧查看属性', onClick: () => onSelect(id) },
              { label: '在文件列表里定位', onClick: () => revealFile(id) },
            ])}>
            {name ? `[${name}]` : p}
          </button>
        );
      })}
    </div>
  );
}
