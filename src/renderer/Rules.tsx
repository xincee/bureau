import React, { useEffect, useState } from 'react';
import { api, fmtDate, type Action, type AppState, type Change, type Condition, type FilePlan, type NewRule, type QueueItem, type Rule, type RuleLogRec, type Trigger } from './api';
import { attempt, confirmDialog, Icon, Modal, toast } from './ui';
import { useLocale } from './i18n';

// ------------------------------------------------------------------ descriptions
export function triggerText(t: Trigger, state: AppState): string {
  if (t.type === 'indexed') return '新文件收录时';
  if (t.type === 'changed') return '文件内容变化时';
  if (t.type === 'contentIndexed') return '正文 / OCR 提取完成时';
  const f = state.fields.find((x) => x.id === t.fieldId);
  return `每天检查：「${f?.name ?? '?'}」前 ${t.daysBefore} 天`;
}
const KIND_NAMES = (state: AppState, kinds: string[]) => kinds.map((k) => state.kindLabels[k] ?? k).join('/');
export function conditionText(c: Condition, state: AppState): string {
  switch (c.type) {
    case 'folder': return c.rootId ? `在文件夹「${state.roots.find((r) => r.id === c.rootId)?.label ?? '?'}」${c.pathContains ? `且路径含「${c.pathContains}」` : ''}` : `路径包含「${c.pathContains ?? ''}」`;
    case 'name': return c.op === 'regex' ? `文件名匹配 /${c.value}/` : `文件名${c.op === 'contains' ? '包含' : '不含'}「${c.value.split('|').join('」或「')}」`;
    case 'content': return c.op === 'regex' ? `文档正文匹配 /${c.value}/` : `文档正文${c.op === 'contains' ? '包含' : '不含'}「${c.value.split('|').join('」或「')}」`;
    case 'kind': return `类型是 ${KIND_NAMES(state, c.kinds)}`;
    case 'ext': return `扩展名是 ${c.exts.join('、')}`;
    case 'size': return `大小 ${c.op === 'gte' ? '≥' : '≤'} ${c.mb} MB`;
    case 'date': return { withinDays: `最近 ${c.value} 天内修改`, olderDays: `${c.value} 天前修改的`, before: `修改日期早于 ${c.value}`, after: `修改日期晚于 ${c.value}` }[c.op];
    case 'tag': return `${c.op === 'has' ? '有' : '没有'}标签「${c.tag}」（含下级标签）`;
    case 'field': {
      const f = state.fields.find((x) => x.id === c.fieldId)?.name ?? '?';
      return { eq: `「${f}」等于 ${c.value}`, contains: `「${f}」包含 ${c.value}`, empty: `「${f}」为空`, notempty: `「${f}」已填`, gte: `「${f}」≥ ${c.value}`, lte: `「${f}」≤ ${c.value}` }[c.op];
    }
    case 'category': return c.op === 'empty' ? '还没分类' : `类别是「${c.value}」`;
  }
}
export function actionText(a: Action, state: AppState): string {
  switch (a.type) {
    case 'setCategory': return `设类别「${a.category}」`;
    case 'addTags': return `加标签 ${a.tags.map((t) => `「${t}」`).join('')}`;
    case 'setField': return `「${state.fields.find((x) => x.id === a.fieldId)?.name ?? '?'}」填 ${a.value}`;
    case 'extractFieldRegex': return `从正文正则提取到「${state.fields.find((x) => x.id === a.fieldId)?.name ?? '?'}」`;
    case 'addReminder': return `加提醒「${a.title}」：${a.fieldId ? `按「${state.fields.find((x) => x.id === a.fieldId)?.name ?? '?'}」的日期` : `${a.days ?? 0} 天后到期`}，提前 ${a.remindDays.join('/')} 天`;
    case 'organize': return `排队整理（预览确认后才改名/移动）${a.keepFolder ? '：留在原文件夹' : a.folder ? `：放到 ${a.folder}` : ''}${a.name ? `，命名 ${a.name}` : ''}`;
  }
}
export function changeText(c: Change): string {
  switch (c.type) {
    case 'category': return `类别 ${c.from ?? '未分类'} → ${c.to}`;
    case 'tags': return `加标签 ${c.add.join('、')}`;
    case 'field': return `${c.field}：${c.from || '空'} → ${c.to}`;
    case 'reminder': return `提醒「${c.title}」${c.dueDate} 到期`;
    case 'organize': return `排队等整理${c.folder ? `（${c.folder}）` : ''}`;
  }
}

// ------------------------------------------------------------------ page
export function RulesView({ state, dataVersion, onChanged, onSelect, onOrganizeQueue }: {
  state: AppState; dataVersion: number; onChanged: () => void; onSelect: (id: number) => void; onOrganizeQueue: () => void;
}) {
  const { bi } = useLocale();
  const [tab, setTab] = useState<'rules' | 'log' | 'queue'>('rules');
  const [rules, setRules] = useState<Rule[]>([]);
  const [log, setLog] = useState<RuleLogRec[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [templates, setTemplates] = useState<NewRule[]>([]);
  const [edit, setEdit] = useState<NewRule | null>(null);
  const [dry, setDry] = useState<{ rule: NewRule; matched: number; plans: FilePlan[] } | null>(null);
  const load = async () => {
    setRules(await api.listRules());
    setLog(await api.ruleLog());
    setQueue(await api.organizeQueue());
    setTemplates(await api.ruleTemplates());
  };
  useEffect(() => {
    void load();
  }, [dataVersion]);
  const changed = async () => {
    await load();
    onChanged();
  };
  const testRun = async (r: NewRule) => {
    const res = await attempt(() => api.dryRunRule(r));
    if (res) setDry({ rule: r, ...res });
  };
  return (
    <div className="page" data-testid="rules">
      <div className="row between center">
        <div>
          <h2>{bi('自动规则', 'Auto Rules')}</h2>
          <p className="muted small">{bi('自动分类与打标签 · 改名需预览确认 · 永不删文件', 'Auto-tag & categorize · Renames queued for preview · Never deletes')}</p>
        </div>
        <div className="row gap">
          <select className="input" value="" onChange={(e) => { const t = templates[Number(e.target.value)]; if (t) setEdit({ ...t, enabled: true }); }}>
            <option value="">{bi('从模板新建…', 'From Template…')}</option>
            {templates.map((t, i) => <option key={i} value={i}>{t.name}</option>)}
          </select>
          <button className="btn btn-primary" onClick={() => setEdit({ name: '', enabled: true, trigger: { type: 'indexed' }, match: 'all', conditions: [], actions: [] })} data-testid="rule-new"><Icon name="plus" size={14} /> {bi('新建规则', 'New Rule')}</button>
        </div>
      </div>
      <div className="tabs" style={{ margin: '10px 0 12px' }}>
        <button className={tab === 'rules' ? 'on' : ''} onClick={() => setTab('rules')}>{bi(`规则（${rules.length}）`, `Rules (${rules.length})`)}</button>
        <button className={tab === 'log' ? 'on' : ''} onClick={() => setTab('log')} data-testid="rule-log-tab">{bi('执行记录', 'Run Log')}</button>
        <button className={tab === 'queue' ? 'on' : ''} onClick={() => setTab('queue')}>{bi(`等待整理（${queue.length}）`, `Organize Queue (${queue.length})`)}</button>
      </div>
      {tab === 'rules' && (
        <>
          {rules.length === 0 && <div className="empty-state"><p>{bi('还没有规则。可以从模板开始，例如「合同/PI 自动归类」「无人机素材加标签」。', 'No rules configured yet. Start from a template or create one.')}</p></div>}
          {rules.map((r) => (
            <div key={r.id} className={`rule-item ${r.enabled ? '' : 'off'}`} data-testid="rule-item">
              <label className="switch" title={r.enabled ? bi('点击停用', 'Click to disable') : bi('点击启用', 'Click to enable')}>
                <input type="checkbox" checked={r.enabled} onChange={(e) => attempt(async () => { await api.setRuleEnabled(r.id, e.target.checked); await changed(); })} />
                <span />
              </label>
              <div className="grow">
                <div className="rule-name">{r.name}{!r.enabled && <span className="mini-badge">{bi('已停用', 'Disabled')}</span>}</div>
                <div className="rule-flow">
                  <span className="flow-step when">{triggerText(r.trigger, state)}</span>
                  <span className="flow-arrow">→</span>
                  <span className="flow-step if">{r.conditions.length ? r.conditions.map((c) => conditionText(c, state)).join(r.match === 'all' ? bi(' 且 ', ' AND ') : bi(' 或 ', ' OR ')) : bi('所有文件', 'All files')}</span>
                  <span className="flow-arrow">→</span>
                  <span className="flow-step then">{r.actions.map((a) => actionText(a, state)).join('; ')}</span>
                </div>
                <div className="muted small">{bi(`已执行 ${r.runCount} 次`, `Ran ${r.runCount} time(s)`)}{r.lastRunAt ? ` · ${bi('上次', 'Last')} ${fmtDate(r.lastRunAt, true)}` : ''}</div>
              </div>
              <div className="rule-btns">
                <button className="btn btn-sm" onClick={() => testRun(r)} data-testid="rule-dry"><Icon name="eye" size={14} /> {bi('试运行', 'Dry Run')}</button>
                <button className="btn btn-sm" onClick={() => setEdit(r)}>{bi('编辑', 'Edit')}</button>
                <button className="btn btn-sm" onClick={async () => { if (await confirmDialog(bi('删除规则', 'Delete Rule'), bi(`删除规则「${r.name}」？已经做过的改动不受影响。`, `Delete rule "${r.name}"? Past changes stay intact.`), bi('删除', 'Delete'), true)) await attempt(async () => { await api.deleteRule(r.id); await changed(); }); }}>{bi('删除', 'Delete')}</button>
              </div>
            </div>
          ))}
        </>
      )}
      {tab === 'log' && (
        <table className="plan-table">
          <thead><tr><th>{bi('时间', 'Time')}</th><th>{bi('规则', 'Rule')}</th><th>{bi('触发', 'Trigger')}</th><th>{bi('文件', 'Files')}</th><th>{bi('改动', 'Changes')}</th><th /></tr></thead>
          <tbody>
            {log.map((l) => (
              <tr key={l.id} data-testid="rule-log-row">
                <td className="nowrap">{fmtDate(l.at, true)}</td>
                <td><b>{l.ruleName}</b></td>
                <td className="small">{l.trigger}</td>
                <td>{l.files}</td>
                <td className="small">{l.changes.slice(0, 3).map((p) => <div key={p.fileId}><button className="link" onClick={() => onSelect(p.fileId)}>{p.name}</button>：{p.changes.map(changeText).join('；')}</div>)}{l.changes.length > 3 && <div className="muted">… 共 {l.changes.length} 个文件</div>}</td>
                <td className="nowrap">{l.undoneAt ? <span className="muted small">已撤销</span> : <button className="btn btn-xs" onClick={() => attempt(async () => { const n = await api.undoRuleLog(l.id); toast(`已撤销 ${n} 个文件的改动`, 'ok'); await changed(); })} data-testid="rule-undo"><Icon name="undo" size={12} /> 撤销</button>}</td>
              </tr>
            ))}
            {!log.length && <tr><td colSpan={6} className="muted pad">还没有执行记录</td></tr>}
          </tbody>
        </table>
      )}
      {tab === 'queue' && (
        <>
          <div className="row gap center" style={{ marginBottom: 10 }}>
            <span className="muted">规则决定要整理（改名/移动）的文件，等你预览确认：</span>
            <div className="spacer" />
            <button className="btn btn-sm" disabled={!queue.length} onClick={() => attempt(async () => { await api.clearOrganizeQueue(); await changed(); }, '已清空队列（文件不动）')}>清空队列</button>
            <button className="btn btn-sm btn-accent" disabled={!queue.length} onClick={onOrganizeQueue}><Icon name="wand" size={14} /> 预览并整理</button>
          </div>
          <table className="plan-table">
            <thead><tr><th>文件</th><th>规则</th><th>目标</th><th /></tr></thead>
            <tbody>
              {queue.map((q) => (
                <tr key={q.fileId}>
                  <td><button className="link" onClick={() => onSelect(q.fileId)}>{q.fileName}</button><div className="muted small path">{q.path}</div></td>
                  <td>{q.ruleName}</td>
                  <td className="small mono">{q.keepFolder ? '（原文件夹）' : q.folder ?? '（按分类规则）'} {q.name ? `/ ${q.name}` : ''}</td>
                  <td><button className="btn btn-xs" onClick={() => attempt(async () => { await api.clearOrganizeQueue([q.fileId]); await changed(); })}>移出队列</button></td>
                </tr>
              ))}
              {!queue.length && <tr><td colSpan={4} className="muted pad">队列是空的</td></tr>}
            </tbody>
          </table>
        </>
      )}
      {edit && <RuleEditor state={state} initial={edit} onClose={() => setEdit(null)} onSaved={changed} onTest={testRun} />}
      {dry && <DryRunModal state={state} dry={dry} onClose={() => setDry(null)} onApplied={changed} />}
    </div>
  );
}

function DryRunModal({ state, dry, onClose, onApplied }: { state: AppState; dry: { rule: NewRule; matched: number; plans: FilePlan[] }; onClose: () => void; onApplied: () => void }) {
  const id = dry.rule.id;
  return (
    <Modal title={<><Icon name="eye" /> 试运行：{dry.rule.name || '未命名规则'}</>} onClose={onClose} width={860}
      footer={<>
        <span className="muted small grow">试运行不改任何东西。{id ? '' : '先保存规则才能对现有文件执行。'}</span>
        <button className="btn" onClick={onClose}>关闭</button>
        {id ? <button className="btn btn-primary" disabled={!dry.plans.length} data-testid="rule-apply" onClick={async () => {
          if (!(await confirmDialog('对现有文件执行', <>对 <b>{dry.plans.length}</b> 个文件执行上面的改动？执行后可以在「执行记录」里撤销。</>, '执行'))) return;
          const r = await attempt(() => api.applyRule(id));
          if (r) {
            toast(`已对 ${r.files} 个文件执行`, 'ok');
            onApplied();
            onClose();
          }
        }}>对这 {dry.plans.length} 个文件执行</button> : null}
      </>}>
      <p className="muted" data-testid="dry-summary">符合条件 <b>{dry.matched}</b> 个文件，其中 <b>{dry.plans.length}</b> 个会有改动（已经符合的不重复改）。</p>
      <div className="plan-body">
        <table className="plan-table">
          <thead><tr><th>文件</th><th>会做的改动</th></tr></thead>
          <tbody>
            {dry.plans.slice(0, 300).map((p) => (
              <tr key={p.fileId} data-testid="dry-row"><td title={p.path}>{p.name}</td><td>{p.changes.map(changeText).join('；')}</td></tr>
            ))}
            {!dry.plans.length && <tr><td colSpan={2} className="muted pad">没有文件需要改动</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="muted small" style={{ marginTop: 6 }}>{triggerText(dry.rule.trigger, state)}自动执行；这里是对现有文件的模拟。</div>
    </Modal>
  );
}

// ------------------------------------------------------------------ editor
const COND_TYPES: [Condition['type'], string][] = [
  ['name', '文件名'], ['content', '文档正文/OCR'], ['folder', '所在文件夹/路径'], ['kind', '文件类型'], ['ext', '扩展名'], ['size', '大小'], ['date', '修改日期'], ['tag', '标签'], ['field', '字段值'], ['category', '类别'],
];
const ACTION_TYPES: [Action['type'], string][] = [
  ['setCategory', '设类别'], ['addTags', '加标签'], ['setField', '填字段'], ['extractFieldRegex', '从正文提取字段'], ['addReminder', '加提醒'], ['organize', '排队整理（改名/移动）'],
];

function defaultCondition(t: Condition['type'], state: AppState): Condition {
  switch (t) {
    case 'name': return { type: 'name', op: 'contains', value: '' };
    case 'content': return { type: 'content', op: 'contains', value: '' };
    case 'folder': return { type: 'folder', rootId: state.roots[0]?.id, pathContains: '' };
    case 'kind': return { type: 'kind', kinds: ['video'] };
    case 'ext': return { type: 'ext', exts: ['pdf'] };
    case 'size': return { type: 'size', op: 'gte', mb: 100 };
    case 'date': return { type: 'date', op: 'withinDays', value: '7' };
    case 'tag': return { type: 'tag', op: 'has', tag: '' };
    case 'field': return { type: 'field', fieldId: state.fields[0]?.id ?? 0, op: 'notempty', value: '' };
    case 'category': return { type: 'category', op: 'empty' };
  }
}
function defaultAction(t: Action['type'], state: AppState): Action {
  const dateField = state.fields.find((f) => f.type === 'date');
  switch (t) {
    case 'setCategory': return { type: 'setCategory', category: state.categories[0] ?? '' };
    case 'addTags': return { type: 'addTags', tags: [] };
    case 'setField': return { type: 'setField', fieldId: state.fields[0]?.id ?? 0, value: '' };
    case 'extractFieldRegex': return { type: 'extractFieldRegex', fieldId: state.fields[0]?.id ?? 0, pattern: '' };
    case 'addReminder': return { type: 'addReminder', title: '{文件名} 到期', fieldId: dateField?.id, remindDays: [30, 7, 1] };
    case 'organize': return { type: 'organize', keepFolder: true, name: '' };
  }
}

function RuleEditor({ state, initial, onClose, onSaved, onTest }: { state: AppState; initial: NewRule; onClose: () => void; onSaved: () => void; onTest: (r: NewRule) => void }) {
  const [r, setR] = useState<NewRule>(JSON.parse(JSON.stringify(initial)));
  const setCond = (i: number, c: Condition) => setR({ ...r, conditions: r.conditions.map((x, j) => (j === i ? c : x)) });
  const setAct = (i: number, a: Action) => setR({ ...r, actions: r.actions.map((x, j) => (j === i ? a : x)) });
  const dateFields = state.fields.filter((f) => f.type === 'date');
  const save = async () => {
    const id = await attempt(() => api.saveRule(r), '规则已保存');
    if (id !== undefined) {
      onSaved();
      onClose();
    }
  };
  return (
    <Modal title={<><Icon name="wand" /> {r.id ? '编辑规则' : '新建规则'}</>} onClose={onClose} width={900} className="rule-editor"
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn" onClick={() => onTest(r)} data-testid="rule-editor-dry"><Icon name="eye" size={14} /> 对现有文件试运行</button>
        <button className="btn btn-primary" onClick={save} data-testid="rule-save">保存</button>
      </>}>
      <label className="form-row"><span>规则名称</span><input className="input" value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} placeholder="如：合同 PDF 自动归类" data-testid="rule-name" autoFocus /></label>

      <div className="flow-block when">
        <div className="flow-head">① 什么时候</div>
        <div className="row gap center">
          <select className="input" value={r.trigger.type} onChange={(e) => {
            const t = e.target.value as Trigger['type'];
            setR({ ...r, trigger: t === 'schedule' ? { type: 'schedule', fieldId: dateFields[0]?.id ?? 0, daysBefore: 30 } : { type: t } });
          }} data-testid="rule-trigger">
            <option value="indexed">新文件收录时</option>
            <option value="changed">文件内容变化时</option>
            <option value="contentIndexed">正文 / OCR 提取完成时</option>
            <option value="schedule" disabled={!dateFields.length}>按日期字段（每天检查）</option>
          </select>
          {r.trigger.type === 'schedule' && (
            <>
              <select className="input" value={r.trigger.fieldId} onChange={(e) => setR({ ...r, trigger: { ...(r.trigger as any), fieldId: Number(e.target.value) } })}>
                {dateFields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
              <span>的日期前</span>
              <input className="input" style={{ width: 70 }} type="number" min={0} value={r.trigger.daysBefore} onChange={(e) => setR({ ...r, trigger: { ...(r.trigger as any), daysBefore: Number(e.target.value) } })} />
              <span>天（每个文件只执行一次）</span>
            </>
          )}
        </div>
      </div>

      <div className="flow-block if">
        <div className="flow-head">② 满足条件
          <select className="input input-xs" value={r.match} onChange={(e) => setR({ ...r, match: e.target.value as 'all' | 'any' })}>
            <option value="all">全部满足</option>
            <option value="any">满足任意一条</option>
          </select>
          <span className="muted small">{r.conditions.length ? '' : '（没有条件 = 所有文件）'}</span>
        </div>
        {r.conditions.map((c, i) => (
          <div key={i} className="cond-row" data-testid="cond-row">
            <select className="input input-sm" value={c.type} onChange={(e) => setCond(i, defaultCondition(e.target.value as Condition['type'], state))}>
              {COND_TYPES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <ConditionParams c={c} state={state} onChange={(nc) => setCond(i, nc)} />
            <button className="icon-btn" onClick={() => setR({ ...r, conditions: r.conditions.filter((_, j) => j !== i) })} title="删除条件"><Icon name="x" size={14} /></button>
          </div>
        ))}
        <button className="btn btn-sm" onClick={() => setR({ ...r, conditions: [...r.conditions, defaultCondition('name', state)] })} data-testid="cond-add"><Icon name="plus" size={13} /> 加条件</button>
      </div>

      <div className="flow-block then">
        <div className="flow-head">③ 自动做</div>
        {r.actions.map((a, i) => (
          <div key={i} className="cond-row" data-testid="action-row">
            <select className="input input-sm" value={a.type} onChange={(e) => setAct(i, defaultAction(e.target.value as Action['type'], state))}>
              {ACTION_TYPES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <ActionParams a={a} state={state} onChange={(na) => setAct(i, na)} />
            <button className="icon-btn" onClick={() => setR({ ...r, actions: r.actions.filter((_, j) => j !== i) })} title="删除动作"><Icon name="x" size={14} /></button>
          </div>
        ))}
        <button className="btn btn-sm" onClick={() => setR({ ...r, actions: [...r.actions, defaultAction('addTags', state)] })} data-testid="action-add"><Icon name="plus" size={13} /> 加动作</button>
        <div className="muted small" style={{ marginTop: 6 }}>规则从不删除文件；「排队整理」只把文件放进待整理队列，真正改名/移动要你在「自动整理」里预览后确认，并且可以撤销。</div>
      </div>
      <label className="form-row checkbox" style={{ marginTop: 10 }}><input type="checkbox" checked={r.enabled} onChange={(e) => setR({ ...r, enabled: e.target.checked })} /> 启用</label>
    </Modal>
  );
}

const csv = (s: string) => s.split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean);

function ConditionParams({ c, state, onChange }: { c: Condition; state: AppState; onChange: (c: Condition) => void }) {
  switch (c.type) {
    case 'name':
      return (
        <>
          <select className="input input-sm" value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as any })}>
            <option value="contains">包含</option><option value="notContains">不含</option><option value="regex">匹配正则</option>
          </select>
          <input className="input input-sm grow" value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })} placeholder={c.op === 'regex' ? '如 ^DJI_\\d+' : '多个词用 | 分开，如 合同|PI|contract'} data-testid="cond-value" />
        </>
      );
    case 'content':
      return (
        <>
          <select className="input input-sm" value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as any })}>
            <option value="contains">正文包含</option><option value="notContains">正文不含</option><option value="regex">正文匹配正则</option>
          </select>
          <input className="input input-sm grow" value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })} placeholder={c.op === 'regex' ? '如 有效期至\\s*\\d{4}' : '多个词用 | 分开，如 合同|有效期至|发票'} />
        </>
      );
    case 'folder':
      return (
        <>
          <select className="input input-sm" value={c.rootId ?? ''} onChange={(e) => onChange({ ...c, rootId: e.target.value ? Number(e.target.value) : undefined })}>
            <option value="">任意文件夹</option>
            {state.roots.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
          <input className="input input-sm grow" value={c.pathContains ?? ''} onChange={(e) => onChange({ ...c, pathContains: e.target.value })} placeholder="且路径包含（可空），如 \装车\" />
        </>
      );
    case 'kind':
      return (
        <div className="multi grow">
          {Object.entries(state.kindLabels).map(([k, v]) => (
            <button key={k} type="button" className={`chip ${c.kinds.includes(k) ? 'chip-on' : ''}`} onClick={() => onChange({ ...c, kinds: c.kinds.includes(k) ? c.kinds.filter((x) => x !== k) : [...c.kinds, k] })}>{v}</button>
          ))}
        </div>
      );
    case 'ext':
      return <input className="input input-sm grow" defaultValue={c.exts.join(', ')} onBlur={(e) => onChange({ ...c, exts: csv(e.target.value.toLowerCase()).map((x) => x.replace(/^\./, '')) })} placeholder="pdf, docx, xlsx" />;
    case 'size':
      return (
        <>
          <select className="input input-sm" value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as any })}><option value="gte">≥</option><option value="lte">≤</option></select>
          <input className="input input-sm" type="number" min={0} style={{ width: 90 }} value={c.mb} onChange={(e) => onChange({ ...c, mb: Number(e.target.value) })} /> <span>MB</span>
        </>
      );
    case 'date':
      return (
        <>
          <select className="input input-sm" value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as any, value: ['before', 'after'].includes(e.target.value) ? '' : '7' })}>
            <option value="withinDays">最近 N 天内</option><option value="olderDays">N 天以前</option><option value="before">早于日期</option><option value="after">晚于日期</option>
          </select>
          <input className="input input-sm" type={['before', 'after'].includes(c.op) ? 'date' : 'number'} style={{ width: 150 }} value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })} />
        </>
      );
    case 'tag':
      return (
        <>
          <select className="input input-sm" value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as any })}><option value="has">有</option><option value="notHas">没有</option></select>
          <input className="input input-sm grow" list="tag-list" value={c.tag} onChange={(e) => onChange({ ...c, tag: e.target.value })} placeholder="标签名或别名（含下级标签）" />
        </>
      );
    case 'field': {
      const fd = state.fields.find((f) => f.id === c.fieldId);
      return (
        <>
          <select className="input input-sm" value={c.fieldId} onChange={(e) => onChange({ ...c, fieldId: Number(e.target.value) })}>
            {state.fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          <select className="input input-sm" value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as any })}>
            <option value="eq">等于</option><option value="contains">包含</option><option value="empty">为空</option><option value="notempty">已填</option><option value="gte">≥</option><option value="lte">≤</option>
          </select>
          {!['empty', 'notempty'].includes(c.op) && <input className="input input-sm grow" type={fd?.type === 'date' ? 'date' : 'text'} value={c.value ?? ''} onChange={(e) => onChange({ ...c, value: e.target.value })} />}
        </>
      );
    }
    case 'category':
      return (
        <>
          <select className="input input-sm" value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as any, value: e.target.value === 'is' ? state.categories[0] : undefined })}><option value="empty">还没分类</option><option value="is">是</option></select>
          {c.op === 'is' && <select className="input input-sm" value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })}>{state.categories.map((x) => <option key={x} value={x}>{x}</option>)}</select>}
        </>
      );
  }
}

function ActionParams({ a, state, onChange }: { a: Action; state: AppState; onChange: (a: Action) => void }) {
  switch (a.type) {
    case 'setCategory':
      return <select className="input input-sm" value={a.category} onChange={(e) => onChange({ ...a, category: e.target.value })}>{state.categories.map((x) => <option key={x} value={x}>{x}</option>)}</select>;
    case 'addTags':
      return <input className="input input-sm grow" list="tag-list" defaultValue={a.tags.join('，')} onBlur={(e) => onChange({ ...a, tags: csv(e.target.value) })} placeholder="多个标签用逗号分开；「中东 > 沙特」可建层级" data-testid="action-tags" />;
    case 'setField':
      return (
        <>
          <select className="input input-sm" value={a.fieldId} onChange={(e) => onChange({ ...a, fieldId: Number(e.target.value), value: '' })}>{state.fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
          <input className="input input-sm grow" value={a.value} onChange={(e) => onChange({ ...a, value: e.target.value })} placeholder="值" />
        </>
      );
    case 'extractFieldRegex':
      return (
        <>
          <select className="input input-sm" value={a.fieldId} onChange={(e) => onChange({ ...a, fieldId: Number(e.target.value) })}>{state.fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
          <input className="input input-sm mono grow" value={a.pattern} onChange={(e) => onChange({ ...a, pattern: e.target.value })} placeholder="正则（用括号捕获值），如 有效期至[:：\\s]*(\\d{4}-\\d{2}-\\d{2})" />
        </>
      );
    case 'addReminder': {
      const dateFields = state.fields.filter((f) => f.type === 'date');
      return (
        <>
          <input className="input input-sm" style={{ width: 170 }} value={a.title} onChange={(e) => onChange({ ...a, title: e.target.value })} placeholder="{文件名} 到期" title="可以用 {文件名}" />
          <select className="input input-sm" value={a.fieldId ? `f${a.fieldId}` : 'days'} onChange={(e) => onChange(e.target.value === 'days' ? { ...a, fieldId: undefined, days: 30 } : { ...a, fieldId: Number(e.target.value.slice(1)), days: undefined })}>
            {dateFields.map((f) => <option key={f.id} value={`f${f.id}`}>按「{f.name}」的日期</option>)}
            <option value="days">N 天后到期</option>
          </select>
          {!a.fieldId && <input className="input input-sm" type="number" min={0} style={{ width: 70 }} value={a.days ?? 30} onChange={(e) => onChange({ ...a, days: Number(e.target.value) })} />}
          <span className="small">提前</span>
          <input className="input input-sm" style={{ width: 90 }} defaultValue={a.remindDays.join(',')} onBlur={(e) => onChange({ ...a, remindDays: csv(e.target.value).map(Number).filter((n) => Number.isFinite(n)) })} />
          <span className="small">天</span>
        </>
      );
    }
    case 'organize':
      return (
        <>
          <label className="checkbox small"><input type="checkbox" checked={!!a.keepFolder} onChange={(e) => onChange({ ...a, keepFolder: e.target.checked, folder: e.target.checked ? undefined : a.folder })} /> 留在原文件夹</label>
          {!a.keepFolder && <input className="input input-sm" style={{ width: 200 }} value={a.folder ?? ''} onChange={(e) => onChange({ ...a, folder: e.target.value })} placeholder="目录模板（空=按分类规则）" />}
          <input className="input input-sm grow" value={a.name ?? ''} onChange={(e) => onChange({ ...a, name: e.target.value })} placeholder="命名模板（空=按分类规则），如 {日期}_{客户}_{原名}" />
        </>
      );
  }
}
