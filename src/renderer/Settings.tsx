import React, { useEffect, useState } from 'react';
import { api, fmtDate, fmtSize, type AiStatus, type AppState, type ContentMode, type ContentStatus, type FieldDef, type LoginItemStatus, type NamingRule, type NewFieldDef, type StartupView, type TagInfo, type TriageKey } from './api';
import { displayCategory, displayContentMode, displayFieldType, LOCALE_HINT, LOCALE_IDS, LOCALE_LABEL, normalizeLocale, themeDisplayHint, themeDisplayLabel, useLocale, type Locale } from './i18n';
import { applyTheme, THEME_IDS, type ThemeId } from './theme';
import { attempt, confirmDialog, Icon, Modal, toast } from './ui';
import { AddFolderModal } from './Views';

type Tab = 'folders' | 'categories' | 'naming' | 'fields' | 'tags' | 'general' | 'ai' | 'theme' | 'backup' | 'about';

export function SettingsModal({
  state,
  onClose,
  onChanged,
  initialTab = 'folders',
  privacyMode = false,
  onTogglePrivacy,
}: {
  state: AppState;
  onClose: () => void;
  onChanged: () => void;
  initialTab?: Tab;
  privacyMode?: boolean;
  onTogglePrivacy?: (next?: boolean) => void;
}) {
  const { bi } = useLocale();
  const [tab, setTab] = useState<Tab>(initialTab);
  const groups: { title: string; items: [Tab, string][] }[] = [
    {
      title: bi('外观与常规', 'Appearance & General'),
      items: [
        ['theme', bi('外观与语言', 'Theme & Language')],
        ['general', bi('常规与提醒', 'General & Alerts')],
      ],
    },
    {
      title: bi('资产与规则', 'Assets & Rules'),
      items: [
        ['folders', bi('文件夹', 'Folders')],
        ['categories', bi('分类规则', 'Categories')],
        ['naming', bi('命名规则与目录模板', 'Naming & Templates')],
        ['fields', bi('自定义字段', 'Custom Fields')],
        ['tags', bi('标签与快捷键', 'Tags & Hotkeys')],
      ],
    },
    {
      title: bi('AI 与数据', 'AI & Data'),
      items: [
        ['ai', bi('AI 模型', 'AI Model')],
        ['backup', bi('数据与备份', 'Data & Backup')],
      ],
    },
    {
      title: bi('其他', 'More'),
      items: [
        ['about', bi('关于 / 后续功能', 'About & Roadmap')],
      ],
    },
  ];
  return (
    <Modal title={<><Icon name="gear" /> {bi('设置', 'Settings')}</>} onClose={onClose} width={1040} className="settings-modal">
      <div className="settings">
        <nav className="settings-nav">
          {groups.map((g) => (
            <React.Fragment key={g.title}>
              <div className="settings-nav-group">{g.title}</div>
              {g.items.map(([k, label]) => (
                <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)} data-testid={`settings-tab-${k}`}>{label}</button>
              ))}
            </React.Fragment>
          ))}
        </nav>
        <div className="settings-body">
          {tab === 'folders' && <FoldersTab state={state} onChanged={onChanged} />}
          {tab === 'categories' && <CategoriesTab state={state} onChanged={onChanged} />}
          {tab === 'naming' && <NamingTab state={state} onChanged={onChanged} />}
          {tab === 'fields' && <FieldsTab state={state} onChanged={onChanged} />}
          {tab === 'tags' && <TagsTab state={state} onChanged={onChanged} />}
          {tab === 'general' && <GeneralTab state={state} onChanged={onChanged} privacyMode={privacyMode} onTogglePrivacy={onTogglePrivacy} />}
          {tab === 'ai' && <AiTab onChanged={onChanged} platform={state.platform} />}
          {tab === 'theme' && <ThemeTab state={state} onChanged={onChanged} />}
          {tab === 'backup' && <BackupTab state={state} onChanged={onChanged} />}
          {tab === 'about' && <AboutTab state={state} />}
        </div>
      </div>
    </Modal>
  );
}

export const CONTENT_MODE_LABEL: Record<ContentMode, string> = { off: '不提取', text: '文档文字', ocr: '文字 + OCR' };

async function saveLocaleSetting(
  next: Locale,
  cur: Locale,
  setLocale: (loc: Locale) => void | Promise<void>,
  onChanged: () => void,
) {
  if (next === cur) return;
  await setLocale(next);
  const ok = await attempt(
    () => api.saveConfig({ locale: next }),
    next === 'en' ? 'Switched UI language to English' : '已切换界面语言为「简体中文」',
  );
  if (!ok) await setLocale(cur);
  onChanged();
}

function FoldersTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
  const { locale, bi } = useLocale();
  const [adding, setAdding] = useState(false);
  const [cs, setCs] = useState<ContentStatus | null>(null);
  useEffect(() => {
    void api.contentStatus().then(setCs);
    return window.suku.on((e) => e.type === 'content-progress' && setCs(e as ContentStatus));
  }, []);
  const setContent = async (id: number, path: string, mode: ContentMode) => {
    if (
      mode === 'ocr'
      && !(await confirmDialog(
        bi('开启 OCR', 'Enable OCR'),
        bi(
          <>文枢会在后台、以低优先级识别 <b>{path}</b> 里的图片和扫描版 PDF 中的文字（中文 + 英文），识别结果只存在本机。<br />图片多的文件夹第一次会比较慢，可以随时在状态栏暂停。</>,
          <>Bureau will run low-priority offline OCR on images and scanned PDFs in <b>{path}</b> (Chinese + English). Extracted text stays local only.<br />The initial pass may take a while for large image folders and can be paused from the status bar.</>,
        ),
        bi('开启', 'Enable'),
      ))
    ) return;
    if (
      mode === 'off'
      && !(await confirmDialog(
        bi('关闭文字搜索', 'Disable Text Search'),
        bi('关闭后会清掉这个文件夹已提取的文字（原文件不受影响），以后再开要重新提取。', 'Disabling clears previously extracted text for this folder (original files stay untouched). Re-enabling later will re-extract.'),
        bi('关闭', 'Disable'),
        true,
      ))
    ) return;
    await attempt(() => api.setRootContentMode(id, mode));
    onChanged();
    setCs(await api.contentStatus());
  };
  return (
    <div>
      <div className="set-head">
        <h3>{bi('关联的文件夹', 'Linked Folders')}</h3>
        <button className="btn btn-primary" onClick={() => setAdding(true)}><Icon name="folderPlus" size={14} /> {bi('添加文件夹', 'Add Folder')}</button>
      </div>
      <p className="set-sub">{bi('不移动原文件 · 只读仅建索引 · 托管支持自动整理 · 外置盘离线仍可检索。', 'Originals untouched · Read-only indexes · Managed allows auto-organize.')}</p>
      <table className="plan-table">
        <thead>
          <tr>
            <th>{bi('文件夹', 'Folder')}</th>
            <th>{bi('方式', 'Mode')}</th>
            <th>{bi('文字搜索', 'Text Index')}</th>
            <th>{bi('状态', 'Status')}</th>
            <th>{bi('文件数', 'Files')}</th>
            <th>{bi('上次扫描', 'Last Scan')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {state.roots.map((r) => (
            <tr key={r.id}>
              <td title={r.path}><b>{r.label}</b><div className="muted small">{r.path}</div>{r.cloud && <span className="mini-badge">{r.cloud} {bi('同步', 'Sync')}</span>}</td>
              <td>
                <select className="input input-xs" value={r.mode} onChange={async (e) => {
                  const mode = e.target.value as 'managed' | 'readonly';
                  if (
                    mode === 'managed'
                    && !(await confirmDialog(
                      bi('设为托管文件夹', 'Set as Managed Folder'),
                      bi(
                        <>设为托管后，「自动整理」可以在 <b>{r.path}</b> 里建文件夹、改名和移动文件（每次先预览，可撤销，从不删除）。<br />建议先用测试文件夹试一次。</>,
                        <>Once Managed, Auto Organize can create folders, rename, and move files inside <b>{r.path}</b> (always previewed first, undoable, never deletes).<br />Try with a test folder first if unsure.</>,
                      ),
                      bi('设为托管', 'Set Managed'),
                    ))
                  ) return;
                  await attempt(() => api.setRootMode(r.id, mode));
                  onChanged();
                }}>
                  <option value="readonly">{bi('只读', 'Read-only')}</option>
                  <option value="managed">{bi('托管', 'Managed')}</option>
                </select>
              </td>
              <td>
                <select className="input input-xs" value={r.contentMode} onChange={(e) => setContent(r.id, r.path, e.target.value as ContentMode)} data-testid="content-mode">
                  {(Object.keys(CONTENT_MODE_LABEL) as ContentMode[]).map((m) => <option key={m} value={m}>{displayContentMode(m, locale)}</option>)}
                </select>
                {(() => { const x = cs?.roots.find((y) => y.rootId === r.id); return x && x.total ? <div className="muted small">{x.done}/{x.total}{x.errors ? bi(`，${x.errors} 个失败`, `, ${x.errors} failed`) : ''}</div> : null; })()}
              </td>
              <td>{r.scanning ? bi('扫描中…', 'Scanning…') : r.online ? <span className="ok">{bi('在线', 'Online')}</span> : <span className="warn-text">{bi('离线（磁盘未连接）', 'Offline (disconnected)')}</span>}</td>
              <td>{r.fileCount}</td>
              <td>{fmtDate(r.lastScan, true)}</td>
              <td className="nowrap">
                <button className="btn btn-xs" onClick={() => attempt(() => api.rescan(r.id), bi('扫描完成', 'Scan complete')).then(onChanged)}>{bi('重新扫描', 'Rescan')}</button>{' '}
                <button className="btn btn-xs" title={bi('文件夹换了位置或盘符（例如换电脑后恢复备份）', 'Relocate when drive letter or path changed (e.g. restored backup on a new PC)')} onClick={() => attempt(() => api.relocateRoot(r.id)).then(onChanged)}>{bi('重新定位', 'Relocate')}</button>{' '}
                <button className="btn btn-xs" onClick={async () => {
                  if (!(await confirmDialog(bi('移出文枢', 'Remove from Bureau'), bi(<>只是把 <b>{r.path}</b> 从文枢的索引里移除（标签、字段等信息会一起清掉），<b>硬盘上的文件不会有任何改动</b>。</>, <>Removes <b>{r.path}</b> from the Bureau index along with its tags and fields. <b>Files on disk are never touched.</b></>), bi('移出', 'Remove'), true))) return;
                  await attempt(() => api.removeRoot(r.id));
                  onChanged();
                }}>{bi('移出', 'Remove')}</button>
              </td>
            </tr>
          ))}
          {!state.roots.length && <tr><td colSpan={7} className="muted pad">{bi('还没有关联文件夹', 'No folders linked yet')}</td></tr>}
        </tbody>
      </table>
      <details className="set-details">
        <summary>{bi('文字搜索与 OCR 说明', 'About Text Search & OCR')}</summary>
        <div className="set-details-body">
          {bi('文档文字 = 提取 Office / 文本 / 可选文字 PDF；文字 + OCR = 离线识别图片和扫描件（中/英文）。提取文本仅存本机，可随时重建。', 'Document Text extracts Office/plain text/PDFs; Text + OCR also recognizes scans/images offline (ZH + EN). Text stays local only and can be rebuilt anytime.')}
        </div>
      </details>
      {adding && <AddFolderModal onClose={() => setAdding(false)} onAdded={onChanged} />}
    </div>
  );
}

function CategoriesTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
  const { locale, bi } = useLocale();
  const [rules, setRules] = useState(state.config.categoryRules.map((r) => ({ ...r, ext: r.extensions.join(', '), kw: r.keywords.join(', ') })));
  const save = async () => {
    const categoryRules = rules.map((r) => ({
      category: r.category.trim(),
      extensions: r.ext.split(/[,，\s]+/).map((s) => s.trim().replace(/^\./, '').toLowerCase()).filter(Boolean),
      keywords: r.kw.split(/[,，]+/).map((s) => s.trim()).filter(Boolean),
      onlyExtensions: !!r.onlyExtensions,
    })).filter((r) => r.category);
    const categories = [...new Set([...state.categories, ...categoryRules.map((r) => r.category)])];
    await attempt(() => api.saveConfig({ categoryRules, categories }), bi('分类规则已保存（对之后新收录的文件生效）', 'Category rules saved (applies to newly indexed files)'));
    onChanged();
  };
  return (
    <div>
      <div className="set-head"><h3>{bi('自动分类规则', 'Auto-Sort Category Rules')}</h3></div>
      <p className="set-sub">{bi('按路径关键词（+10）与扩展名（+1）打分，在收件箱自动推荐类别。', 'Scores incoming files by path keywords (+10) and extensions (+1) in Inbox.')}</p>
      {rules.map((r, i) => (
        <div className="rule-card" key={i}>
          <div className="row gap center">
            <input className="input rule-cat" value={r.category} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, category: e.target.value } : x)))} />
            <span className="muted small">{bi('类别名', 'Category')} ({displayCategory(r.category, locale)})</span>
          </div>
          <label className="form-row"><span>{bi('扩展名', 'Extensions')}</span><input className="input" value={r.ext} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, ext: e.target.value } : x)))} /></label>
          <label className="form-row"><span>{bi('关键词', 'Keywords')}</span><textarea className="input" rows={2} value={r.kw} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, kw: e.target.value } : x)))} /></label>
          <label className="form-row checkbox small"><input type="checkbox" checked={!!r.onlyExtensions} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, onlyExtensions: e.target.checked } : x)))} /> {bi('仅限上述扩展名匹配此类别', 'Restrict exclusively to extensions above')}</label>
        </div>
      ))}
      <div className="row gap">
        <button className="btn" onClick={() => setRules([...rules, { category: bi('新类别', 'New Category'), extensions: [], keywords: [], ext: '', kw: '' }])}><Icon name="plus" size={14} /> {bi('新增类别', 'Add Category')}</button>
        <button className="btn" onClick={async () => { const d = await api.defaultRules(); setRules(d.categoryRules.map((r) => ({ ...r, ext: r.extensions.join(', '), kw: r.keywords.join(', ') }))); }}>{bi('恢复默认', 'Reset Defaults')}</button>
        <div className="spacer" />
        <button className="btn btn-primary" onClick={save}>{bi('保存', 'Save')}</button>
      </div>
    </div>
  );
}

function NamingTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
  const { locale, bi } = useLocale();
  const [rules, setRules] = useState<Record<string, NamingRule>>(JSON.parse(JSON.stringify(state.config.namingRules)));
  const [examples, setExamples] = useState<Record<string, { ok: boolean; path: string; missing: string[] }>>({});
  const sample: Record<string, string> = { 工序: '装车', 客户: '沙特', 订单号: 'RY26-0832', 平台: 'TikTok', 内容: '40尺柜', 对方: '某某贸易', 状态: '已签署' };
  useEffect(() => {
    const t = setTimeout(async () => {
      const out: typeof examples = {};
      for (const c of state.categories) if (rules[c]) out[c] = await api.renderExample(rules[c], c, sample);
      setExamples(out);
    }, 200);
    return () => clearTimeout(t);
  }, [rules]);
  const tokens = [...state.builtinTokens, ...state.fields.map((f) => f.name)];
  return (
    <div>
      <div className="set-head"><h3>{bi('命名规则与目录模板', 'Naming & Folder Templates')}</h3></div>
      <p className="set-sub">{bi('用于托管文件夹的自动整理重命名。', 'Used by Auto Organize in Managed folders.')}</p>
      <div className="token-help">
        {bi('可用占位符：', 'Tokens: ')}{tokens.map((t) => <code key={t}>{`{${t}}`}</code>)}
        <details className="set-details" style={{ marginTop: 8 }}>
          <summary>{bi('占位符语法说明', 'Token syntax reference')}</summary>
          <div className="set-details-body">
            {bi(
              <><code>{'{客户?}'}</code> = 可选，未填则连分隔符省略；<code>{'{内容|原名}'}</code> = 未填时回退原文件名；<code>{'{版本}'}</code> = 版本组自动加序号，旧版归档至 <code>{state.historyDir}</code>。</>,
              <><code>{'{客户?}'}</code> = optional (drops separator when blank); <code>{'{内容|原名}'}</code> = fallback; <code>{'{版本}'}</code> = appends version suffix and archives prior versions to <code>{state.historyDir}</code>.</>,
            )}
          </div>
        </details>
      </div>
      {state.categories.map((c) => (
        <div className="rule-card" key={c}>
          <b>{displayCategory(c, locale)}</b>
          <label className="form-row"><span>{bi('目录模板', 'Folder template')}</span><input className="input mono" value={rules[c]?.folder ?? ''} onChange={(e) => setRules({ ...rules, [c]: { ...(rules[c] ?? { name: '{原名}' }), folder: e.target.value } })} /></label>
          <label className="form-row"><span>{bi('文件名规则', 'Filename template')}</span><input className="input mono" value={rules[c]?.name ?? ''} onChange={(e) => setRules({ ...rules, [c]: { ...(rules[c] ?? { folder: c }), name: e.target.value } })} /></label>
          {examples[c] && (
            <div className={`example ${examples[c].ok ? '' : 'bad'}`}>
              {bi('例：', 'Preview: ')}{examples[c].path} {examples[c].missing.length > 0 && <span>{bi(`（示例数据缺少：${examples[c].missing.join('、')}）`, ` (missing sample tokens: ${examples[c].missing.join(', ')})`)}</span>}
            </div>
          )}
        </div>
      ))}
      <div className="row gap">
        <button className="btn" onClick={async () => setRules((await api.defaultRules()).namingRules)}>{bi('恢复默认', 'Reset Defaults')}</button>
        <div className="spacer" />
        <button className="btn btn-primary" onClick={async () => { await attempt(() => api.saveConfig({ namingRules: rules }), bi('命名规则已保存', 'Naming rules saved')); onChanged(); }}>{bi('保存', 'Save')}</button>
      </div>
    </div>
  );
}

const EMPTY_FIELD: NewFieldDef = { name: '', type: 'text', options: [], categories: [], required: false, patterns: [], sort: 50 };

function FieldsTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
  const { locale, bi } = useLocale();
  const [edit, setEdit] = useState<(NewFieldDef & { optText: string; patText: string; remindText: string }) | null>(null);
  const startEdit = (f: FieldDef | NewFieldDef) => setEdit({ ...f, optText: f.options.join('，'), patText: f.patterns.join('\n'), remindText: (f.remind ?? []).join(', ') });
  const save = async () => {
    if (!edit) return;
    const def: NewFieldDef = {
      ...edit,
      options: edit.optText.split(/[,，、\n]+/).map((s) => s.trim()).filter(Boolean),
      patterns: edit.patText.split('\n').map((s) => s.trim()).filter(Boolean),
      remind: edit.type === 'date' ? edit.remindText.split(/[,，、\s]+/).filter(Boolean).map(Number) : [],
    };
    const r = await attempt(() => api.upsertField(def), bi('字段已保存', 'Field saved'));
    if (r) {
      setEdit(null);
      onChanged();
    }
  };
  return (
    <div>
      <div className="set-head">
        <h3>{bi('自定义字段', 'Custom Fields')}</h3>
        <button className="btn btn-primary" onClick={() => startEdit({ ...EMPTY_FIELD, sort: state.fields.length + 1 })}><Icon name="plus" size={14} /> {bi('新建字段', 'New Field')}</button>
      </div>
      <p className="set-sub">{bi('用于详情编辑、自动带出、筛选、智能目录与命名模板；改名不影响历史值。', 'Powers detail edits, auto-match, search filters & naming rules; renames keep existing values.')}</p>
      <table className="plan-table">
        <thead>
          <tr>
            <th>{bi('名称', 'Name')}</th>
            <th>{bi('类型', 'Type')}</th>
            <th>{bi('可选值', 'Options')}</th>
            <th>{bi('适用类别', 'Categories')}</th>
            <th>{bi('必填', 'Required')}</th>
            <th>{bi('到期提醒', 'Reminders')}</th>
            <th>{bi('自动带出', 'Auto-Match')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {state.fields.map((f) => (
            <tr key={f.id}>
              <td><b>{f.name}</b></td>
              <td>{displayFieldType(f.type, state.fieldTypeLabels[f.type], locale)}</td>
              <td className="small">{f.options.join('、')}</td>
              <td className="small">{f.categories.length ? f.categories.map((c) => displayCategory(c, locale)).join(', ') : bi('全部', 'All')}</td>
              <td>{f.required ? bi('是', 'Yes') : ''}</td>
              <td className="small">{f.type === 'date' && f.remind?.length ? bi(`提前 ${f.remind.join(' / ')} 天`, `${f.remind.join(' / ')}d before`) : ''}</td>
              <td className="small mono">{f.patterns.join(' ')}{(f.type === 'select' || f.type === 'multiselect') && <span className="muted">{bi('按可选值匹配', 'Match by option')}</span>}</td>
              <td className="nowrap">
                <button className="btn btn-xs" onClick={() => startEdit(f)}>{bi('编辑', 'Edit')}</button>{' '}
                <button className="btn btn-xs" onClick={async () => {
                  const n = await api.fieldUsage(f.id);
                  if (!(await confirmDialog(bi('删除字段', 'Delete Field'), n ? bi(<>有 <b>{n}</b> 个文件填过「{f.name}」，删除后这些值会一起清掉（文件本身不受影响）。</>, <><b>{n}</b> files use &ldquo;{f.name}&rdquo;. Deleting clears these field values (files on disk are untouched).</>) : bi(`删除字段「${f.name}」？`, `Delete field "${f.name}"?`), bi('删除', 'Delete'), true))) return;
                  await attempt(() => api.deleteField(f.id), bi('已删除', 'Deleted'));
                  onChanged();
                }}>{bi('删除', 'Delete')}</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {edit && (
        <Modal title={edit.id ? bi(`编辑字段「${edit.name}」`, `Edit Field "${edit.name}"`) : bi('新建字段', 'New Field')} onClose={() => setEdit(null)} width={600} footer={<><button className="btn" onClick={() => setEdit(null)}>{bi('取消', 'Cancel')}</button><button className="btn btn-primary" onClick={save}>{bi('保存', 'Save')}</button></>}>
          <label className="form-row"><span>{bi('名称', 'Name')}</span><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder={bi('如：货柜号、车型、轮毂型号', 'e.g., Container No., Client, Model')} autoFocus /></label>
          <label className="form-row"><span>{bi('类型', 'Type')}</span>
            <select className="input" value={edit.type} onChange={(e) => setEdit({ ...edit, type: e.target.value as FieldDef['type'] })}>
              {Object.entries(state.fieldTypeLabels).map(([k, v]) => <option key={k} value={k}>{displayFieldType(k, v, locale)}</option>)}
            </select>
          </label>
          {(edit.type === 'select' || edit.type === 'multiselect') && (
            <label className="form-row"><span>{bi('可选值', 'Options')}</span><input className="input" value={edit.optText} onChange={(e) => setEdit({ ...edit, optText: e.target.value })} placeholder={bi('用逗号分开，如：锻造，机加工，涂装', 'Comma-separated options')} /></label>
          )}
          <div className="form-row"><span>{bi('适用类别', 'Categories')}</span>
            <div className="multi">
              {state.categories.map((c) => (
                <button key={c} type="button" className={`chip ${edit.categories.includes(c) ? 'chip-on' : ''}`} onClick={() => setEdit({ ...edit, categories: edit.categories.includes(c) ? edit.categories.filter((x) => x !== c) : [...edit.categories, c] })}>{displayCategory(c, locale)}</button>
              ))}
              <span className="muted small">{edit.categories.length ? '' : bi('（不选 = 所有类别）', '(None = all categories)')}</span>
            </div>
          </div>
          {edit.type === 'date' && (
            <label className="form-row"><span>{bi('到期提醒：提前几天提醒（逗号分开，留空 = 不提醒）', 'Expiry reminder days before due (comma-separated, blank = off)')}</span>
              <input className="input" value={edit.remindText} onChange={(e) => setEdit({ ...edit, remindText: e.target.value })} placeholder={bi('如 30, 7, 1', 'e.g. 30, 7, 1')} data-testid="field-remind" />
            </label>
          )}
          <label className="form-row checkbox"><input type="checkbox" checked={edit.required} onChange={(e) => setEdit({ ...edit, required: e.target.checked })} /> {bi('必填（没填的文件留在收件箱，自动整理会跳过）', 'Required (files without this stay in Inbox and skip auto-organize)')}</label>
          <label className="form-row"><span>{bi('自动带出规则（可选）', 'Auto-match regex patterns (optional)')}</span>
            <textarea className="input mono" rows={3} value={edit.patText} onChange={(e) => setEdit({ ...edit, patText: e.target.value })} placeholder={bi('每行一个正则表达式，括号里的部分作为值，例如：\n([A-Z]{4}\\d{7})   ← 货柜号 MSCU1234567', 'One regex per line; first capture group sets value:\n([A-Z]{4}\\d{7})')} />
          </label>
        </Modal>
      )}
    </div>
  );
}

function BackupTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
  const { locale, bi } = useLocale();
  const [list, setList] = useState<Awaited<ReturnType<typeof api.listAutoBackups>>>([]);
  const load = async () => setList(await api.listAutoBackups());
  useEffect(() => {
    void load();
  }, []);
  const copyDiag = async () => {
    const summary = [
      `Bureau v${state.version} (${state.platform})`,
      `Theme: ${state.config.theme ?? 'standard'} | Locale: ${locale} | Startup: ${state.config.startupView ?? 'home'}`,
      `Roots: ${state.roots.length} | Files: ${state.counts.all} | Inbox: ${state.counts.inbox}`,
      `KB Entries: ${state.kb.total} | Projects: ${state.projects.length} | Admin Items: ${state.admin.itemCount} | Seals: ${state.admin.sealCount}`,
      `AI Enabled: ${state.ai.ready ? 'yes' : 'no'} | Auto Backups: ${list.length}`,
      `Data Dir: ${state.dataDir}`,
    ].join('\n');
    await attempt(() => api.copyText(summary), bi('已复制诊断信息（不含密码或敏感凭据）', 'Copied diagnostics summary (no secrets included)'));
  };
  return (
    <div>
      <div className="set-head"><h3>{bi('数据与备份', 'Data & Backup')}</h3></div>
      <div className="set-card">
        <div className="set-row">
          <div className="set-row-info">
            <div className="set-row-title">{bi('数据目录', 'Data Directory')}</div>
            <div className="set-row-desc mono path">{state.dataDir}</div>
          </div>
          <div className="set-row-ctrl">
            <button className="btn btn-sm" onClick={() => api.openDataDir()}>{bi('打开目录', 'Open')}</button>
          </div>
        </div>
        <div className="set-row">
          <div className="set-row-info">
            <div className="set-row-title">{bi('导出与恢复', 'Backup & Restore')}</div>
            <div className="set-row-desc">{bi('仅含索引、标签、规则与设置，原文件不受影响。', 'Exports/restores metadata and rules only; originals stay untouched.')}</div>
          </div>
          <div className="set-row-ctrl">
            <button className="btn btn-sm btn-primary" onClick={() => attempt(async () => { const f = await api.exportBackup(); if (f) toast(bi(`已导出：${f}`, `Exported: ${f}`), 'ok'); })}>{bi('导出备份…', 'Export…')}</button>
            <button className="btn btn-sm" onClick={async () => {
              if (!(await confirmDialog(bi('从备份恢复', 'Restore Backup'), bi('恢复会替换当前索引、标签、字段与设置（恢复前会自动备份当前库），原文件不受影响。', 'Replaces current indexes, tags, fields, and settings (an automatic snapshot is saved first). Original files remain untouched.'), bi('选择备份文件', 'Choose File')))) return;
              const r = await attempt(() => api.importBackup());
              if (r) {
                toast(bi(`已恢复备份（${fmtDate(r.createdAt, true)}）。如盘符变动，请点「重新定位」。`, `Restored (${fmtDate(r.createdAt, true)}). Use Relocate if drive letters changed.`), 'ok');
                onChanged();
              }
            }}>{bi('从备份恢复…', 'Restore…')}</button>
          </div>
        </div>
        <div className="set-row">
          <div className="set-row-info">
            <div className="set-row-title">{bi('每日自动备份', 'Daily Auto-Backup')}</div>
            <div className="set-row-desc">{bi('自动保留最近 7 份快照。', 'Keeps last 7 snapshots automatically.')}</div>
          </div>
          <div className="set-row-ctrl">
            <button className="btn btn-sm" onClick={() => attempt(async () => { await api.backupNow(); await load(); }, bi('已备份', 'Backup created'))}>{bi('立即备份', 'Backup Now')}</button>
            <button className="btn btn-sm" onClick={() => api.openDataDir('backups')}>{bi('备份目录', 'Open Folder')}</button>
          </div>
        </div>
      </div>

      <table className="plan-table">
        <tbody>
          {list.map((b) => <tr key={b.path}><td>{b.name}</td><td>{fmtSize(b.size)}</td></tr>)}
          {!list.length && <tr><td className="muted pad">{bi('暂无自动备份（运行 1 分钟后自动生成）', 'No automatic backups yet (created after 1 min uptime)')}</td></tr>}
        </tbody>
      </table>

      <div className="diag-card" data-testid="diagnostics-card">
        <div className="row between center">
          <b>{bi('系统诊断与环境概览', 'System Diagnostics')}</b>
          <button type="button" className="btn btn-xs" onClick={() => void copyDiag()} data-testid="copy-diagnostics">
            <Icon name="copy" size={12} /> {bi('复制诊断信息', 'Copy Diagnostics')}
          </button>
        </div>
        <div className="diag-grid">
          <span>{bi('版本', 'Version')}: <b className="mono">v{state.version}</b> ({state.platform})</span>
          <span>{bi('主题 / 语言', 'Theme / Language')}: <b className="mono">{state.config.theme ?? 'standard'} / {locale}</b></span>
          <span>{bi('索引统计', 'Index')}: <b>{state.roots.length}</b> {bi('目录', 'dirs')} · <b>{state.counts.all}</b> {bi('文件', 'files')}</span>
          <span>{bi('知识与行政', 'KB & Admin')}: <b>{state.kb.total}</b> {bi('知识', 'KB')} · <b>{state.admin.sealCount}</b> {bi('印章', 'seals')}</span>
        </div>
        <div className="muted small">{bi('仅包含版本号与计数，不含文件路径隐私或密码。', 'Version & aggregate counts only — no paths or secrets.')}</div>
      </div>
    </div>
  );
}

function AboutTab({ state }: { state: AppState }) {
  const { bi } = useLocale();
  const releases = [
    ['v0.4.8', bi('工作台按场景分组、折叠侧栏、深色战术红、分组设置与即时中英文切换。', 'Grouped Workbench, collapsible sidebar, Crimson Dark theme, grouped Settings & instant ZH/EN toggle.')],
    ['v0.4.6–0.4.7', bi('更名「文枢 · Bureau」；行政台账（软件内盖章/骑缝章/白底抠图）、物料与手机号矩阵。', 'Renamed Bureau; Admin ledger with in-app PDF/image seal stamping, supplies inventory & phone/social matrix.')],
    ['v0.4', bi('循证知识库（出处变更预警）、可选 AI 起草/问答、导出岗位手册、画布双色语义连线。', 'Cited Knowledge Base with staleness alerts, optional AI Q&A, handbook export & canvas semantic links.')],
    ['v0.2', bi('首页看板、到期桌面通知、自动规则、快速整理、文档全文与 OCR、KeePass 保险箱、社媒日历。', 'Dashboard, expiry toasts, auto rules, Quick Triage, text + OCR index, KeePass vault & social calendar.')],
    ['v0.1', bi('本地索引与收件箱分类、标签与自定义字段、缩略图墙、版本组、自动整理与撤销、查重备份。', 'Local indexing, Inbox sorting, tags & fields, thumbnail wall, versions, undoable organize & backups.')],
  ];
  return (
    <div>
      <div className="set-head"><h3>{bi(`文枢 · Bureau v${state.version}`, `Bureau v${state.version}`)}</h3></div>
      <div className="about-list">
        {releases.map(([ver, desc]) => (
          <div key={ver} className="about-item">
            <span className="about-ver">{ver}</span>
            <span>{desc}</span>
          </div>
        ))}
      </div>
      <h3>{bi('后续规划', 'Roadmap')}</h3>
      <ul className="about-roadmap">
        <li><Icon name="dup" size={14} /> {bi('相似视频画面查重', 'Perceptual video deduplication')}</li>
        <li><Icon name="video" size={14} /> {bi('视频压缩与片段截取', 'Video compression & trimming')}</li>
        <li><Icon name="scan" size={14} /> {bi('语音转字幕与 AI 识别', 'Speech-to-text & visual tagging')}</li>
        <li><Icon name="share" size={14} /> {bi('外链分享与多人权限', 'Share links & permissions')}</li>
      </ul>
      <p className="muted small">{bi('基于 React、sql.js、pdf-lib、chokidar、kdbxweb、tesseract.js、pdf.js、docx 等开源组件（详情见 THIRD-PARTY-LICENSES.txt）。', 'Powered by React, sql.js, pdf-lib, chokidar, kdbxweb, tesseract.js, pdf.js, docx (see THIRD-PARTY-LICENSES.txt).')}</p>
    </div>
  );
}

function TagsTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
  const { bi } = useLocale();
  const [edit, setEdit] = useState<{ id?: number; name: string; parentId: number | null; aliases: string } | null>(null);
  const [mergeFrom, setMergeFrom] = useState<TagInfo | null>(null);
  const [keys, setKeys] = useState<TriageKey[]>(state.config.triageKeys ?? []);
  const tags = state.tags;
  const save = async () => {
    if (!edit) return;
    const aliases = edit.aliases.split(/[,，、]+/).map((x) => x.trim()).filter(Boolean);
    const ok = await attempt(async () => {
      if (edit.id) await api.updateTag(edit.id, { name: edit.name, parentId: edit.parentId, aliases });
      else {
        const id = await api.createTag(edit.name, edit.parentId);
        if (aliases.length) await api.updateTag(id, { aliases });
      }
      return true;
    }, bi('标签已保存', 'Tag saved'));
    if (ok) {
      setEdit(null);
      onChanged();
    }
  };
  return (
    <div>
      <div className="set-head">
        <h3>{bi('标签层级与别名', 'Tag Hierarchy & Aliases')}</h3>
        <button className="btn btn-primary" onClick={() => setEdit({ name: '', parentId: null, aliases: '' })} data-testid="tag-new"><Icon name="plus" size={14} /> {bi('新建标签', 'New Tag')}</button>
      </div>
      <p className="set-sub">{bi('支持「父 > 子」分层及别名；搜索父标签会自动包含下级文件。', 'Supports "Parent > Child" nesting and aliases; parent searches include child tags.')}</p>
      <table className="plan-table" data-testid="tag-table">
        <thead><tr><th>{bi('标签', 'Tag')}</th><th>{bi('别名', 'Aliases')}</th><th>{bi('文件数（含下级）', 'Files (incl. children)')}</th><th /></tr></thead>
        <tbody>
          {tags.map((t) => (
            <tr key={t.id}>
              <td><span style={{ paddingLeft: t.depth * 18 }}>{t.depth > 0 && <span className="muted">└ </span>}<b>{t.name}</b></span></td>
              <td className="small">{t.aliases.join('、')}</td>
              <td>{t.count}{t.total !== t.count && <span className="muted"> ({t.total})</span>}</td>
              <td className="nowrap">
                <button className="btn btn-xs" onClick={() => setEdit({ id: t.id, name: t.name, parentId: t.parentId, aliases: t.aliases.join('，') })}>{bi('编辑', 'Edit')}</button>{' '}
                <button className="btn btn-xs" onClick={() => setMergeFrom(t)}>{bi('合并到…', 'Merge into…')}</button>{' '}
                <button className="btn btn-xs" onClick={async () => {
                  if (!(await confirmDialog(bi('删除标签', 'Delete Tag'), bi(<>删除「{t.name}」？{t.count ? <> 会从 <b>{t.count}</b> 个文件上去掉这个标签（文件不受影响）。</> : ''}下级标签会挂到上一级。</>, <>Delete &ldquo;{t.name}&rdquo;?{t.count ? <> Will untag <b>{t.count}</b> files (disk files untouched).</> : ''} Child tags move up one level.</>), bi('删除', 'Delete'), true))) return;
                  await attempt(() => api.deleteTag(t.id));
                  onChanged();
                }}>{bi('删除', 'Delete')}</button>
              </td>
            </tr>
          ))}
          {!tags.length && <tr><td colSpan={4} className="muted pad">{bi('还没有标签', 'No tags yet')}</td></tr>}
        </tbody>
      </table>

      <div className="set-head" style={{ marginTop: 18 }}><h3>{bi('快速整理快捷键', 'Quick Triage Hotkeys')}</h3></div>
      <p className="set-sub">{bi('快速整理中按 A–Y 切换标签或填字段（1–9 为类别，Z 为撤销）。', 'Press A–Y in Quick Triage for tags or fields (1–9 category, Z undo).')}</p>
      <table className="plan-table">
        <thead><tr><th style={{ width: 60 }}>{bi('按键', 'Key')}</th><th>{bi('做什么', 'Action')}</th><th /></tr></thead>
        <tbody>
          {keys.map((k, i) => (
            <tr key={i}>
              <td><input className="input input-xs" style={{ width: 40 }} maxLength={1} value={k.key} onChange={(e) => setKeys(keys.map((x, j) => (j === i ? { ...x, key: e.target.value.toLowerCase() } : x)))} /></td>
              <td className="row gap center">
                <select className="input input-xs" value={k.type} onChange={(e) => setKeys(keys.map((x, j) => (j === i ? { key: x.key, type: e.target.value as 'tag' | 'field', tag: '', fieldId: state.fields[0]?.id, value: '' } : x)))}>
                  <option value="tag">{bi('加标签', 'Toggle Tag')}</option><option value="field">{bi('填字段', 'Set Field')}</option>
                </select>
                {k.type === 'tag' ? (
                  <input className="input input-xs" list="tag-list" value={k.tag ?? ''} onChange={(e) => setKeys(keys.map((x, j) => (j === i ? { ...x, tag: e.target.value } : x)))} />
                ) : (
                  <>
                    <select className="input input-xs" value={k.fieldId} onChange={(e) => setKeys(keys.map((x, j) => (j === i ? { ...x, fieldId: Number(e.target.value) } : x)))}>
                      {state.fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </select>
                    <input className="input input-xs" value={k.value ?? ''} placeholder={bi('值', 'Value')} onChange={(e) => setKeys(keys.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
                  </>
                )}
              </td>
              <td><button className="btn btn-xs" onClick={() => setKeys(keys.filter((_, j) => j !== i))}>{bi('删除', 'Remove')}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row gap" style={{ marginTop: 8 }}>
        <button className="btn btn-sm" onClick={() => setKeys([...keys, { key: '', type: 'tag', tag: '' }])}><Icon name="plus" size={13} /> {bi('加一个键', 'Add Key')}</button>
        <button className="btn btn-sm btn-primary" onClick={async () => {
          const bad = keys.find((k) => !/^[a-y]$/.test(k.key) || k.key === 'z');
          if (bad) return toast(bi('按键只能用一个英文字母（Z 用于撤销）', 'Hotkey must be a single letter A–Y (Z is reserved for Undo)'), 'error');
          if (new Set(keys.map((k) => k.key)).size !== keys.length) return toast(bi('有重复的按键', 'Duplicate hotkeys detected'), 'error');
          await attempt(() => api.saveConfig({ triageKeys: keys.filter((k) => (k.type === 'tag' ? k.tag : k.fieldId && k.value)) }), bi('已保存', 'Saved'));
          onChanged();
        }}>{bi('保存按键', 'Save Hotkeys')}</button>
      </div>

      {edit && (
        <Modal title={edit.id ? bi(`编辑标签「${edit.name}」`, `Edit Tag "${edit.name}"`) : bi('新建标签', 'New Tag')} onClose={() => setEdit(null)} width={480} footer={<><button className="btn" onClick={() => setEdit(null)}>{bi('取消', 'Cancel')}</button><button className="btn btn-primary" onClick={save} data-testid="tag-save">{bi('保存', 'Save')}</button></>}>
          <label className="form-row"><span>{bi('名称', 'Name')}</span><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} autoFocus data-testid="tag-name" /></label>
          <label className="form-row"><span>{bi('上级标签', 'Parent Tag')}</span>
            <select className="input" value={edit.parentId ?? ''} onChange={(e) => setEdit({ ...edit, parentId: e.target.value ? Number(e.target.value) : null })} data-testid="tag-parent">
              <option value="">{bi('（无，顶级标签）', '(None, top-level)')}</option>
              {tags.filter((t) => t.id !== edit.id).map((t) => <option key={t.id} value={t.id}>{t.path}</option>)}
            </select>
          </label>
          <label className="form-row"><span>{bi('别名（逗号分开）', 'Aliases (comma-separated)')}</span><input className="input" value={edit.aliases} onChange={(e) => setEdit({ ...edit, aliases: e.target.value })} placeholder={bi('如：KSA，Saudi，Saudi Arabia', 'e.g. KSA, Saudi, Saudi Arabia')} data-testid="tag-aliases" /></label>
        </Modal>
      )}
      {mergeFrom && (
        <Modal title={bi(`把「${mergeFrom.name}」合并到…`, `Merge "${mergeFrom.name}" into…`)} onClose={() => setMergeFrom(null)} width={440}>
          <p className="muted">{bi(`合并后「${mergeFrom.name}」的文件都改成目标标签，「${mergeFrom.name}」变成目标标签的别名。`, `All files tagged "${mergeFrom.name}" will switch to the target tag, and "${mergeFrom.name}" becomes an alias.`)}</p>
          <div className="multi">
            {tags.filter((t) => t.id !== mergeFrom.id).map((t) => (
              <button key={t.id} className="chip" onClick={async () => { await attempt(() => api.mergeTags(mergeFrom.id, t.id), bi(`已合并到「${t.name}」`, `Merged into "${t.name}"`)); setMergeFrom(null); onChanged(); }}>{t.path}</button>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}

type EntryConfigPatch = Partial<AppState['config']> & {
  quickSearchEnabled?: boolean;
  quickSearchShortcut?: string;
  minimizeToTray?: boolean;
  startupView?: StartupView;
};

interface ShortcutStatus {
  enabled: boolean;
  shortcut: string;
  registered: boolean;
  error: string | null;
}

interface ShellMenuState {
  supported: boolean;
  enabled: boolean;
  command: string;
  error?: string;
}

async function callEntryApi<T = any>(method: string, ...args: unknown[]): Promise<T> {
  const fn = (api as unknown as Record<string, ((...a: unknown[]) => Promise<T>) | undefined>)[method];
  if (typeof fn === 'function') return fn(...args);
  try {
    return (await window.suku.call(method, ...args)) as T;
  } catch (e: any) {
    const msg = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    throw new Error(msg);
  }
}

function GeneralTab({
  state,
  onChanged,
  privacyMode = false,
  onTogglePrivacy,
}: {
  state: AppState;
  onChanged: () => void;
  privacyMode?: boolean;
  onTogglePrivacy?: (next?: boolean) => void;
}) {
  const { locale, bi, setLocale } = useLocale();
  const c = state.config as AppState['config'] & {
    quickSearchEnabled?: boolean;
    quickSearchShortcut?: string;
    minimizeToTray?: boolean;
    startupView?: StartupView;
  };
  const [shortcut, setShortcut] = useState(c.quickSearchShortcut || 'Alt+Space');
  const [scStatus, setScStatus] = useState<ShortcutStatus | null>(null);
  const [shellMenu, setShellMenu] = useState<ShellMenuState | null>(null);
  const [loginItem, setLoginItem] = useState<LoginItemStatus | null>(null);

  const loadEntryState = () => {
    void callEntryApi<ShortcutStatus>('quickSearchStatus').then(setScStatus).catch(() => undefined);
    void callEntryApi<ShellMenuState>('shellMenuStatus').then(setShellMenu).catch(() => undefined);
    void callEntryApi<LoginItemStatus>('loginItemStatus').then(setLoginItem).catch(() => undefined);
  };

  useEffect(() => {
    setShortcut(c.quickSearchShortcut || 'Alt+Space');
  }, [c.quickSearchShortcut]);

  useEffect(() => {
    loadEntryState();
  }, []);

  const set = async (patch: EntryConfigPatch, okText = bi('已保存', 'Saved')) => {
    await attempt(() => api.saveConfig(patch as Partial<AppState['config']>), okText);
    onChanged();
    loadEntryState();
  };

  const applyShortcut = async (next: string) => {
    const clean = next.trim() || 'Alt+Space';
    setShortcut(clean);
    await set({ quickSearchShortcut: clean }, bi(`全局快捷键已设为 ${clean}`, `Global shortcut set to ${clean}`));
  };

  const toggleShellMenu = async (enabled: boolean) => {
    const res = await attempt(async () => {
      const r = await callEntryApi<ShellMenuState>('setShellMenuEnabled', enabled);
      if (r.error) throw new Error(r.error);
      return r;
    }, enabled ? bi('已开启资源管理器右键「收进文枢」', 'Enabled Explorer context menu "Add to Bureau"') : bi('已关闭资源管理器右键「收进文枢」', 'Disabled Explorer context menu'));
    if (res) setShellMenu(res);
  };

  const toggleLoginItem = async (enabled: boolean) => {
    const res = await attempt(async () => {
      const r = await callEntryApi<LoginItemStatus>('setLoginItemEnabled', enabled);
      if (r.error) throw new Error(r.error);
      return r;
    }, enabled ? bi('已设置开机静默自启（驻留系统托盘）', 'Launch at login enabled (starts minimized to tray)') : bi('已关闭开机自启', 'Launch at login disabled'));
    if (res) setLoginItem(res);
  };

  const curLang = normalizeLocale(state.config.locale, locale);

  return (
    <div>
      <div className="set-head"><h3>{bi('入口与启动', 'Entry & Startup')}</h3></div>
      <div className="set-card">
        <div className="set-row">
          <div className="set-row-info">
            <div className="set-row-title">{bi('界面语言', 'Interface Language')}</div>
            <div className="set-row-desc">{bi('即时切换中英文，数据不受影响。', 'Switch ZH / EN instantly without altering files.')}</div>
          </div>
          <div className="set-row-ctrl">
            <div className="seg seg-text" role="group" aria-label={bi('界面语言', 'Interface Language')}>
              <button
                type="button"
                className={locale === 'zh' ? 'on' : ''}
                onClick={() => void saveLocaleSetting('zh', curLang, setLocale, onChanged)}
                data-testid="general-lang-zh"
              >
                简体中文
              </button>
              <button
                type="button"
                className={locale === 'en' ? 'on' : ''}
                onClick={() => void saveLocaleSetting('en', curLang, setLocale, onChanged)}
                data-testid="general-lang-en"
              >
                English
              </button>
            </div>
          </div>
        </div>

        <label className="set-row">
          <span className="set-row-info">
            <span className="set-row-title">{bi('默认启动页', 'Startup View')}</span>
            <span className="set-row-desc">{bi('打开文枢时进入的首个页面。', 'Initial view opened on launch.')}</span>
          </span>
          <span className="set-row-ctrl">
            <select
              className="input input-sm"
              style={{ width: 190 }}
              value={c.startupView ?? 'home'}
              onChange={(e) => void set({ startupView: e.target.value as StartupView })}
              data-testid="setting-startup-view"
            >
              <option value="home">{bi('首页看板', 'Dashboard')}</option>
              <option value="workbench">{bi('工作台总览', 'Workbench Overview')}</option>
              <option value="inbox">{bi('收件箱', 'Inbox')}</option>
              <option value="all">{bi('全部文件', 'All Files')}</option>
            </select>
          </span>
        </label>

        <label className="set-row">
          <span className="set-row-info">
            <span className="set-row-title">{bi('全局快捷搜索', 'Global Quick Search')}</span>
            <span className="set-row-desc">{bi('随时按热键呼出，搜文件与知识库。', 'Summon anywhere to search files and KB.')}</span>
          </span>
          <span className="set-row-ctrl">
            <input
              type="checkbox"
              checked={c.quickSearchEnabled !== false}
              onChange={(e) => void set({ quickSearchEnabled: e.target.checked })}
              data-testid="setting-quick-search-enabled"
            />
          </span>
        </label>

        <div className="set-row stack">
          <div className="row between center" style={{ gap: 12 }}>
            <span className="set-row-title">
              {bi('全局快捷键', 'Global Hotkey')}
              {scStatus && (
                <span className={`mini-badge ${scStatus.registered ? 'cur' : scStatus.enabled ? 'off' : ''}`}>
                  {!scStatus.enabled ? bi('已关闭', 'Disabled') : scStatus.registered ? bi('已生效', 'Active') : bi('未注册', 'Not Registered')}
                </span>
              )}
            </span>
            <div className="row gap center small muted">
              <span>{bi('预设:', 'Presets:')}</span>
              {['Alt+Space', 'Alt+K', 'Ctrl+Shift+Space'].map((preset) => (
                <button key={preset} type="button" className="link mono" onClick={() => void applyShortcut(preset)}>{preset}</button>
              ))}
            </div>
          </div>
          <div className="row gap center">
            <input
              className="input input-sm mono"
              style={{ width: 200 }}
              value={shortcut}
              disabled={c.quickSearchEnabled === false}
              onChange={(e) => setShortcut(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void applyShortcut(shortcut); }}
              placeholder="Alt+Space"
              data-testid="setting-quick-search-shortcut"
            />
            <button type="button" className="btn btn-sm" disabled={c.quickSearchEnabled === false} onClick={() => void applyShortcut(shortcut)} data-testid="setting-quick-search-save">{bi('应用热键', 'Apply Hotkey')}</button>
            <button type="button" className="btn btn-sm" onClick={() => void callEntryApi('quickSearchShow').catch(() => undefined)} data-testid="setting-quick-search-open">{bi('立即呼出', 'Open Now')}</button>
          </div>
          {scStatus?.error && <div className="notice warn">{scStatus.error}</div>}
        </div>
      </div>

      <div className="set-head"><h3>{bi('系统与隐私', 'System & Privacy')}</h3></div>
      <div className="set-card">
        <label className="set-row">
          <span className="set-row-info">
            <span className="set-row-title">{bi('关闭时最小化到托盘', 'Minimize to Tray on Close')}</span>
            <span className="set-row-desc">{bi('保持全局热键与到期提醒在线。', 'Keeps hotkeys and reminders active in background.')}</span>
          </span>
          <span className="set-row-ctrl">
            <input
              type="checkbox"
              checked={c.minimizeToTray !== false}
              onChange={(e) => void set({ minimizeToTray: e.target.checked })}
              data-testid="setting-minimize-to-tray"
            />
          </span>
        </label>

        <label className="set-row">
          <span className="set-row-info">
            <span className="set-row-title">{bi('资源管理器右键「收进文枢」', 'Explorer Context Menu')}</span>
            <span className="set-row-desc">
              {shellMenu && !shellMenu.supported
                ? bi('仅支持 Windows 系统。', 'Available on Windows only.')
                : bi('右键文件直达收件箱，不移动原文件。', 'Right-click any file to index into Inbox.')}
            </span>
          </span>
          <span className="set-row-ctrl">
            <input
              type="checkbox"
              checked={Boolean(shellMenu?.enabled)}
              disabled={shellMenu ? !shellMenu.supported : state.platform !== 'win32'}
              onChange={(e) => void toggleShellMenu(e.target.checked)}
              data-testid="setting-shell-menu"
            />
          </span>
        </label>

        <label className="set-row">
          <span className="set-row-info">
            <span className="set-row-title">{bi('开机静默自启', 'Launch at Login')}</span>
            <span className="set-row-desc">{bi('开机自动驻留托盘，随时按热键搜索。', 'Start minimized to system tray.')}</span>
          </span>
          <span className="set-row-ctrl">
            <input
              type="checkbox"
              checked={Boolean(loginItem?.enabled)}
              disabled={loginItem ? !loginItem.supported : (state.platform !== 'win32' && state.platform !== 'darwin')}
              onChange={(e) => void toggleLoginItem(e.target.checked)}
              data-testid="setting-login-item"
            />
          </span>
        </label>

        <label className="set-row">
          <span className="set-row-info">
            <span className="set-row-title">{bi('投屏保护模式', 'Screen-Share Privacy Mode')} <span className="v5-kbd">Ctrl+Shift+P</span></span>
            <span className="set-row-desc">{bi('锁定密码库并隐藏「个人」知识条目。', 'Lock Vault and hide personal knowledge entries.')}</span>
          </span>
          <span className="set-row-ctrl">
            <input
              type="checkbox"
              checked={Boolean(privacyMode)}
              onChange={(e) => onTogglePrivacy?.(e.target.checked)}
              data-testid="setting-privacy-mode"
            />
          </span>
        </label>
      </div>

      <div className="set-head"><h3>{bi('提醒与保险箱', 'Alerts & Vault')}</h3></div>
      <div className="set-card">
        <div className="set-row">
          <div className="set-row-info">
            <div className="set-row-title">{bi('Windows 到期桌面通知', 'Windows Expiry Toasts')}</div>
            <div className="set-row-desc">{bi('启动、每日及 30 / 7 / 1 天提醒窗口触发。', 'Fires on launch, daily & 30/7/1d windows.')}</div>
          </div>
          <div className="set-row-ctrl">
            <button type="button" className="btn btn-xs" onClick={() => attempt(async () => { const n = await api.dailyCheck(true); toast(n ? bi(`有 ${n} 项提醒`, `${n} active reminder(s)`) : bi('现在没有需要提醒的事项', 'No reminders need attention right now'), 'info'); })}>{bi('立即检查', 'Check Now')}</button>
            <input type="checkbox" checked={c.notifyReminders !== false} onChange={(e) => void set({ notifyReminders: e.target.checked })} />
          </div>
        </div>

        <div className="set-row">
          <div className="set-row-info">
            <div className="set-row-title">{bi('密码保险箱安全策略', 'Vault Auto-Lock')}</div>
            <div className="set-row-desc mono path">{state.vault.file ?? bi('（尚未创建 .kdbx 文件）', '(no .kdbx created yet)')}</div>
          </div>
          <div className="set-row-ctrl">
            <span className="muted small">{bi('闲置', 'Idle')}</span>
            <select className="input input-sm" value={c.vaultIdleMinutes ?? 5} onChange={(e) => void set({ vaultIdleMinutes: Number(e.target.value) })}>
              {[1, 3, 5, 10, 15, 30].map((n) => <option key={n} value={n}>{n} {bi('分钟', 'min')}</option>)}
            </select>
            <span className="muted small">{bi('剪贴板', 'Clear')}</span>
            <select className="input input-sm" value={c.vaultClipboardSeconds ?? 30} onChange={(e) => void set({ vaultClipboardSeconds: Number(e.target.value) })}>
              {[10, 20, 30, 60, 90].map((n) => <option key={n} value={n}>{n} {bi('秒', 's')}</option>)}
            </select>
          </div>
        </div>
      </div>
    </div>
  );
}

/** v0.4: optional AI model (OpenAI-compatible endpoint). Off by default; nothing is sent anywhere until it is switched on. */
function AiTab({ onChanged, platform }: { onChanged: () => void; platform: string }) {
  const { bi } = useLocale();
  const [st, setSt] = useState<AiStatus | null>(null);
  const [f, setF] = useState({ baseUrl: '', model: '' });
  const [key, setKey] = useState('');
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [models, setModels] = useState<string[] | null>(null);
  const [detecting, setDetecting] = useState(false);
  const load = (s: AiStatus) => {
    setSt(s);
    setF({ baseUrl: s.config.baseUrl, model: s.config.model });
  };
  useEffect(() => {
    void api.aiStatus().then(load);
  }, []);
  if (!st) return <div className="muted">{bi('加载中…', 'Loading…')}</div>;
  const dirty = f.baseUrl.trim() !== st.config.baseUrl || f.model.trim() !== st.config.model || !!key.trim();
  /** Save address, model and (when typed) the key. Returns the new status, or undefined when something was refused. */
  const save = async (enabled = st.config.enabled, quiet = false) => {
    const r = await attempt(async () => {
      if (key.trim()) await api.aiSetKey(key.trim());
      return api.aiSaveConfig({ ...f, enabled });
    }, quiet ? undefined : bi('已保存', 'Saved'));
    if (r) {
      setKey('');
      load(r);
      onChanged();
    }
    return r;
  };
  const toggle = async (on: boolean) => {
    if (
      on
      && !(await confirmDialog(
        bi('打开 AI', 'Enable AI'),
        bi(
          <>打开后，只有在你点「AI 起草」或「AI 回答」时，文枢才会把<b>相关的文字</b>发送到你填写的地址：<br /><span className="mono">{f.baseUrl || '（还没填）'}</span><br />其它时候不联网。随时可以再关掉。</>,
          <>When enabled, Bureau sends <b>selected relevant text</b> only when you click AI Analyze, AI Draft, or AI Ask to:<br /><span className="mono">{f.baseUrl || '(not configured)'}</span><br />No background traffic otherwise. You can turn it off anytime.</>,
        ),
        bi('打开', 'Enable'),
      ))
    ) return;
    await save(on, true);
  };
  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      const r = await api.aiTest(f, key);
      setTest({ ok: true, text: bi(`连接成功（${r.ms} 毫秒）。模型 ${r.model} 回复：${r.reply || '（空）'}`, `Connected (${r.ms} ms). Model ${r.model} replied: ${r.reply || '(empty)'}`) });
    } catch (e: any) {
      setTest({ ok: false, text: bi(`连接失败：${e?.message ?? e}`, `Connection failed: ${e?.message ?? e}`) });
    }
    setTesting(false);
  };
  const preset = (baseUrl: string, model: string, replaceModel = false) =>
    setF({ baseUrl, model: replaceModel ? model : f.model || model });
  const detectModels = async () => {
    setDetecting(true);
    setModels(null);
    const res = await attempt(() => api.aiListModels({ baseUrl: f.baseUrl }, key));
    setDetecting(false);
    if (res) {
      setModels(res);
      if (!res.length) toast(bi('连上了服务，但还没有拉取任何模型', 'Connected to server, but no models are pulled yet'), 'info');
    }
  };
  return (
    <div className="ai-form" data-testid="ai-tab">
      <div className="set-head"><h3>{bi('AI 模型（可选）', 'AI Model (Optional)')}</h3></div>
      <p className="set-sub">{bi('默认关闭且不联网 · 支持 Ollama / LM Studio / OpenAI 兼容接口。', 'Off & offline by default · Supports Ollama, LM Studio & OpenAI-compatible APIs.')}</p>
      <div className={`ai-switch ${st.config.enabled ? 'on' : ''}`}>
        <label className="switch"><input type="checkbox" checked={st.config.enabled} onChange={(e) => toggle(e.target.checked)} data-testid="ai-enabled" /><span /></label>
        <div>
          <b data-testid="ai-state">{st.config.enabled ? (st.ready ? bi('AI 已开启', 'AI Enabled') : bi('AI 已开启，但设置不完整', 'AI Enabled (incomplete config)')) : bi('AI 未开启', 'AI Disabled')}</b>
          <div className="muted small">{st.config.enabled ? bi('仅在手动触发 AI 分析 / 起草 / 问答时发送请求。', 'Requests fire only on manual AI actions.') : bi('未联网，不向外部发送任何内容。', 'Offline; zero external data sent.')}</div>
        </div>
      </div>
      <label className="form-row"><span>{bi('接口地址（Base URL）', 'Endpoint Base URL')}</span>
        <input className="input mono" value={f.baseUrl} onChange={(e) => setF({ ...f, baseUrl: e.target.value })} placeholder="http://127.0.0.1:11434/v1" data-testid="ai-url" />
      </label>
      <div className="muted small" style={{ margin: '-6px 0 12px' }}>
        {bi('常用：', 'Presets: ')}
        <button className="link" onClick={() => preset('http://127.0.0.1:11434/v1', 'qwen2.5vl:7b', true)} data-testid="ai-preset-ollama-vl">{bi('Ollama 视觉版 (qwen2.5vl:7b)', 'Ollama Vision (qwen2.5vl:7b)')}</button>
        <button className="link" onClick={() => preset('http://127.0.0.1:11434/v1', 'qwen2.5:7b')}>{bi('Ollama 纯文字 (qwen2.5:7b)', 'Ollama Text (qwen2.5:7b)')}</button>
        <button className="link" onClick={() => preset('http://127.0.0.1:1234/v1', '')}>{bi('LM Studio（本机）', 'LM Studio (Local)')}</button>
      </div>
      <label className="form-row"><span>{bi('模型名称', 'Model Name')}</span>
        <div className="row gap center">
          <input className="input mono" style={{ flex: 1 }} value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} placeholder={bi('例如 qwen2.5vl:7b、qwen2.5:7b', 'e.g. qwen2.5vl:7b, qwen2.5:7b')} data-testid="ai-model" />
          <button type="button" className="btn btn-sm" onClick={() => void detectModels()} disabled={detecting || !f.baseUrl.trim()} data-testid="ai-detect-models">
            {detecting ? bi('检测中…', 'Detecting…') : bi('检测本机模型', 'Detect Models')}
          </button>
        </div>
      </label>
      {models && models.length > 0 && (
        <div className="row gap center" style={{ flexWrap: 'wrap', margin: '-6px 0 12px' }} data-testid="ai-detected-models">
          <span className="muted small">{bi('已检测到模型：', 'Detected: ')}</span>
          {models.map((m) => (
            <button key={m} type="button" className={`chip ${f.model === m ? 'chip-on' : ''}`} onClick={() => setF({ ...f, model: m })}>
              {m}
            </button>
          ))}
        </div>
      )}
      <label className="form-row"><span>API Key <span className="muted">{bi('（本机通常留空）', '(optional for local)')}</span></span>
        <input className="input mono" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={st.hasKey ? bi('已加密保存，输入新值可覆盖', 'Saved (hidden); enter new key to replace') : bi('留空即无 Key', 'Leave blank if none')} autoComplete="off" data-testid="ai-key" />
      </label>
      <div className="muted small" style={{ margin: '-6px 0 12px' }}>
        {st.encryption
          ? bi(`Key 经${platform === 'win32' ? ' DPAPI ' : '系统'}加密存储，不进库与备份。`, `Encrypted via ${platform === 'win32' ? 'Windows DPAPI' : 'OS keychain'}; excluded from DB & backups.`)
          : <span className="warn-text">{bi('系统加密不可用，仅可使用免 Key 本机模型。', 'OS keychain unavailable; use keyless local models only.')}</span>}
        {st.hasKey && <button className="link" onClick={() => attempt(async () => load(await api.aiClearKey()), bi('已删除保存的 Key', 'Saved key cleared'))} data-testid="ai-key-clear">{bi('清除 Key', 'Clear Key')}</button>}
      </div>
      {st.problem && (f.baseUrl || f.model) && <div className="notice warn">{st.problem}</div>}
      <div className="row gap center">
        <button className="btn btn-primary" onClick={() => save()} disabled={!dirty} data-testid="ai-save">{bi('保存', 'Save')}</button>
        <button className="btn" onClick={runTest} disabled={testing || !f.baseUrl.trim() || !f.model.trim()} data-testid="ai-test">{testing ? <><span className="spinner" /> {bi('连接中…', 'Connecting…')}</> : bi('测试连接', 'Test Connection')}</button>
        <span className="muted small">{bi('仅发送连通性测试，不含文件内容。', 'Minimal connectivity ping only; zero file data.')}</span>
      </div>
      {test && <div className={`ai-test ${test.ok ? 'ok' : 'bad'}`} data-testid="ai-test-result">{test.text}</div>}
      <details className="set-details ai-sent" data-testid="ai-sent-note">
        <summary>{bi('隐私说明：仅发选中相关摘录，绝不会发送原文件与保险箱', 'Privacy: Sends selected snippets only — never originals or Vault')}</summary>
        <div className="set-details-body">
          <ul>
            <li>{bi('AI 分析文件：选中文件名、相对路径、文本摘录与缩略图（确认后生效）。', 'AI Analyze: selected names, relative paths, text excerpts, and thumbnails (applied after review).')}</li>
            <li>{bi('AI 起草：选中文件前 6000 字提取文本与文件名（需确认清单）。', 'AI Draft: up to 6,000 chars of extracted text from your confirmed file list.')}</li>
            <li>{bi('AI 回答：问题 + 本机命中的知识/段落（未命中不发请求）。', 'AI Ask: your question + locally matched snippets (skipped if no local matches).')}</li>
            <li>{bi('本机地址（127.0.0.1 / localhost）内容完全不出本机。', 'Local endpoints stay 100% on-device.')}</li>
          </ul>
        </div>
      </details>
    </div>
  );
}

/** 界面主题与语言: instant switch (no restart) saved with config. */
function ThemeTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
  const { locale, bi, setLocale } = useLocale();
  const cur: ThemeId = state.config.theme ?? 'standard';
  const curLang = normalizeLocale(state.config.locale, locale);
  const pickTheme = async (t: ThemeId) => {
    if (t === cur) return;
    applyTheme(t);
    const label = themeDisplayLabel(t, locale);
    const saved = await attempt(() => api.saveConfig({ theme: t }), bi(`已切换为「${label}」`, `Switched theme to ${label}`));
    if (!saved) applyTheme(cur);
    onChanged();
  };
  return (
    <div>
      <h3>{bi('界面主题', 'Interface Theme')}</h3>
      <p className="set-sub">{bi('即时切换外观，无需重启。', 'Applies immediately with no restart.')}</p>
      <div className="theme-pick" role="radiogroup" aria-label={bi('界面主题', 'Interface Theme')} data-testid="theme-pick">
        {THEME_IDS.map((t) => (
          <label key={t} className={`theme-opt ${t === cur ? 'on' : ''}`} data-testid={`theme-${t}`}>
            <input type="radio" name="theme" checked={t === cur} onChange={() => void pickTheme(t)} />
            <span className={`theme-swatch sw-${t}`} aria-hidden><i /><b /><em /></span>
            <span className="theme-name">{themeDisplayLabel(t, locale)}</span>
            <span className="muted small">{themeDisplayHint(t, locale)}</span>
          </label>
        ))}
      </div>

      <h3 style={{ marginTop: 22 }}>{bi('界面语言', 'Interface Language')}</h3>
      <p className="set-sub">{bi('即时切换中英文，原有数据不受影响。', 'Switch Chinese / English instantly without changing your data.')}</p>
      <div className="lang-pick" role="radiogroup" aria-label={bi('界面语言', 'Interface Language')} data-testid="lang-pick">
        {LOCALE_IDS.map((loc) => (
          <label key={loc} className={`lang-opt ${loc === locale ? 'on' : ''}`} data-testid={`lang-${loc}`}>
            <input type="radio" name="locale" checked={loc === locale} onChange={() => void saveLocaleSetting(loc, curLang, setLocale, onChanged)} />
            <div className="lang-opt-head">
              <span className="lang-code">{loc.toUpperCase()}</span>
              <span className="theme-name">{LOCALE_LABEL[loc]}</span>
            </div>
            <span className="muted small">{LOCALE_HINT[loc]}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
