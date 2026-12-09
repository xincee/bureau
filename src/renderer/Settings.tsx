import React, { useEffect, useState } from 'react';
import { api, fmtDate, fmtSize, type AiStatus, type AppState, type ContentMode, type ContentStatus, type FieldDef, type NamingRule, type NewFieldDef, type TagInfo, type TriageKey } from './api';
import { applyTheme, THEME_HINT, THEME_IDS, THEME_LABEL, type ThemeId } from './theme';
import { attempt, confirmDialog, Icon, Modal, toast } from './ui';
import { AddFolderModal } from './Views';

type Tab = 'folders' | 'categories' | 'naming' | 'fields' | 'tags' | 'general' | 'ai' | 'theme' | 'backup' | 'about';

export function SettingsModal({ state, onClose, onChanged, initialTab = 'folders' }: { state: AppState; onClose: () => void; onChanged: () => void; initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const tabs: [Tab, string][] = [
    ['folders', '文件夹'], ['categories', '分类规则'], ['naming', '命名规则与目录模板'], ['fields', '自定义字段'], ['tags', '标签与快捷键'], ['general', '常规与提醒'], ['ai', 'AI 模型'], ['theme', '界面主题'], ['backup', '数据与备份'], ['about', '关于 / 后续功能'],
  ];
  return (
    <Modal title={<><Icon name="gear" /> 设置</>} onClose={onClose} width={1040} className="settings-modal">
      <div className="settings">
        <nav className="settings-nav">
          {tabs.map(([k, label]) => (
            <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)} data-testid={`settings-tab-${k}`}>{label}</button>
          ))}
        </nav>
        <div className="settings-body">
          {tab === 'folders' && <FoldersTab state={state} onChanged={onChanged} />}
          {tab === 'categories' && <CategoriesTab state={state} onChanged={onChanged} />}
          {tab === 'naming' && <NamingTab state={state} onChanged={onChanged} />}
          {tab === 'fields' && <FieldsTab state={state} onChanged={onChanged} />}
          {tab === 'tags' && <TagsTab state={state} onChanged={onChanged} />}
          {tab === 'general' && <GeneralTab state={state} onChanged={onChanged} />}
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

function FoldersTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
  const [adding, setAdding] = useState(false);
  const [cs, setCs] = useState<ContentStatus | null>(null);
  useEffect(() => {
    void api.contentStatus().then(setCs);
    return window.suku.on((e) => e.type === 'content-progress' && setCs(e as ContentStatus));
  }, []);
  const setContent = async (id: number, path: string, mode: ContentMode) => {
    if (mode === 'ocr' && !(await confirmDialog('开启 OCR', <>文枢会在后台、以低优先级识别 <b>{path}</b> 里的图片和扫描版 PDF 中的文字（中文 + 英文），识别结果只存在本机。<br />图片多的文件夹第一次会比较慢，可以随时在状态栏暂停。</>, '开启'))) return;
    if (mode === 'off' && !(await confirmDialog('关闭文字搜索', '关闭后会清掉这个文件夹已提取的文字（原文件不受影响），以后再开要重新提取。', '关闭', true))) return;
    await attempt(() => api.setRootContentMode(id, mode));
    onChanged();
    setCs(await api.contentStatus());
  };
  return (
    <div>
      <div className="row between center">
        <h3>关联的文件夹</h3>
        <button className="btn btn-primary" onClick={() => setAdding(true)}><Icon name="folderPlus" size={14} /> 添加文件夹</button>
      </div>
      <p className="muted">文枢不搬动、不复制原文件。「只读」只建索引；「托管」才允许自动整理。移动硬盘拔掉后索引和缩略图仍保留，会显示「离线」。</p>
      <table className="plan-table">
        <thead><tr><th>文件夹</th><th>方式</th><th>文字搜索</th><th>状态</th><th>文件数</th><th>上次扫描</th><th /></tr></thead>
        <tbody>
          {state.roots.map((r) => (
            <tr key={r.id}>
              <td title={r.path}><b>{r.label}</b><div className="muted small">{r.path}</div>{r.cloud && <span className="mini-badge">{r.cloud} 同步</span>}</td>
              <td>
                <select className="input input-xs" value={r.mode} onChange={async (e) => {
                  const mode = e.target.value as 'managed' | 'readonly';
                  if (mode === 'managed' && !(await confirmDialog('设为托管文件夹', <>设为托管后，「自动整理」可以在 <b>{r.path}</b> 里建文件夹、改名和移动文件（每次先预览，可撤销，从不删除）。<br />建议先用测试文件夹试一次。</>, '设为托管'))) return;
                  await attempt(() => api.setRootMode(r.id, mode));
                  onChanged();
                }}>
                  <option value="readonly">只读</option>
                  <option value="managed">托管</option>
                </select>
              </td>
              <td>
                <select className="input input-xs" value={r.contentMode} onChange={(e) => setContent(r.id, r.path, e.target.value as ContentMode)} data-testid="content-mode">
                  {(Object.keys(CONTENT_MODE_LABEL) as ContentMode[]).map((m) => <option key={m} value={m}>{CONTENT_MODE_LABEL[m]}</option>)}
                </select>
                {(() => { const x = cs?.roots.find((y) => y.rootId === r.id); return x && x.total ? <div className="muted small">{x.done}/{x.total}{x.errors ? `，${x.errors} 个失败` : ''}</div> : null; })()}
              </td>
              <td>{r.scanning ? '扫描中…' : r.online ? <span className="ok">在线</span> : <span className="warn-text">离线（磁盘未连接）</span>}</td>
              <td>{r.fileCount}</td>
              <td>{fmtDate(r.lastScan, true)}</td>
              <td className="nowrap">
                <button className="btn btn-xs" onClick={() => attempt(() => api.rescan(r.id), '扫描完成').then(onChanged)}>重新扫描</button>{' '}
                <button className="btn btn-xs" title="文件夹换了位置或盘符（例如换电脑后恢复备份）" onClick={() => attempt(() => api.relocateRoot(r.id)).then(onChanged)}>重新定位</button>{' '}
                <button className="btn btn-xs" onClick={async () => {
                  if (!(await confirmDialog('移出文枢', <>只是把 <b>{r.path}</b> 从文枢的索引里移除（标签、字段等信息会一起清掉），<b>硬盘上的文件不会有任何改动</b>。</>, '移出', true))) return;
                  await attempt(() => api.removeRoot(r.id));
                  onChanged();
                }}>移出</button>
              </td>
            </tr>
          ))}
          {!state.roots.length && <tr><td colSpan={7} className="muted pad">还没有关联文件夹</td></tr>}
        </tbody>
      </table>
      <div className="notice">「文字搜索」：<b>文档文字</b> = 提取 Word / Excel / PPT / 文本 / 带文字层 PDF 里的字；<b>文字 + OCR</b> = 另外识别图片和扫描件（中文 + 英文，在后台低优先级运行，不联网）。提取的文字只存在本机，不进备份，随时可以重建。</div>
      {adding && <AddFolderModal onClose={() => setAdding(false)} onAdded={onChanged} />}
    </div>
  );
}

function CategoriesTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
  const [rules, setRules] = useState(state.config.categoryRules.map((r) => ({ ...r, ext: r.extensions.join(', '), kw: r.keywords.join(', ') })));
  const save = async () => {
    const categoryRules = rules.map((r) => ({
      category: r.category.trim(),
      extensions: r.ext.split(/[,，\s]+/).map((s) => s.trim().replace(/^\./, '').toLowerCase()).filter(Boolean),
      keywords: r.kw.split(/[,，]+/).map((s) => s.trim()).filter(Boolean),
      onlyExtensions: !!r.onlyExtensions,
    })).filter((r) => r.category);
    const categories = [...new Set([...state.categories, ...categoryRules.map((r) => r.category)])];
    await attempt(() => api.saveConfig({ categoryRules, categories }), '分类规则已保存（对之后新收录的文件生效）');
    onChanged();
  };
  return (
    <div>
      <h3>自动分类规则</h3>
      <p className="muted">新文件进来时，按「文件夹名 + 文件名里的关键词」（每命中一个 +10 分）和「扩展名」（+1 分）打分，分最高的类别作为建议，放在收件箱里等你确认。</p>
      {rules.map((r, i) => (
        <div className="rule-card" key={i}>
          <div className="row gap center">
            <input className="input rule-cat" value={r.category} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, category: e.target.value } : x)))} />
            <span className="muted small">类别名</span>
          </div>
          <label className="form-row"><span>扩展名</span><input className="input" value={r.ext} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, ext: e.target.value } : x)))} /></label>
          <label className="form-row"><span>关键词</span><textarea className="input" rows={2} value={r.kw} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, kw: e.target.value } : x)))} /></label>
          <label className="form-row checkbox small"><input type="checkbox" checked={!!r.onlyExtensions} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, onlyExtensions: e.target.checked } : x)))} /> 只给上面这些扩展名的文件用这个类别（例如「原始视频」只认视频文件）</label>
        </div>
      ))}
      <div className="row gap">
        <button className="btn" onClick={() => setRules([...rules, { category: '新类别', extensions: [], keywords: [], ext: '', kw: '' }])}><Icon name="plus" size={14} /> 新增类别</button>
        <button className="btn" onClick={async () => { const d = await api.defaultRules(); setRules(d.categoryRules.map((r) => ({ ...r, ext: r.extensions.join(', '), kw: r.keywords.join(', ') }))); }}>恢复默认</button>
        <div className="spacer" />
        <button className="btn btn-primary" onClick={save}>保存</button>
      </div>
    </div>
  );
}

function NamingTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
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
      <h3>命名规则与目录模板（托管文件夹的自动整理用）</h3>
      <div className="token-help">
        可用字段：{tokens.map((t) => <code key={t}>{`{${t}}`}</code>)}
        <p className="muted small">
          <code>{'{客户?}'}</code> 带问号 = 可选，没填就连同分隔符一起省略；<code>{'{内容|原名}'}</code> = 先用「内容」，没有就用原文件名。
          不带问号的字段没填时，文件会留在收件箱并注明缺什么。<code>{'{版本}'}</code> 只对版本组有效，没写的话当前版会自动加 _v序号；旧版本自动移到同目录的 <code>{state.historyDir}</code> 文件夹，命名为「组名_v版本_日期」。
        </p>
      </div>
      {state.categories.map((c) => (
        <div className="rule-card" key={c}>
          <b>{c}</b>
          <label className="form-row"><span>目录模板</span><input className="input mono" value={rules[c]?.folder ?? ''} onChange={(e) => setRules({ ...rules, [c]: { ...(rules[c] ?? { name: '{原名}' }), folder: e.target.value } })} /></label>
          <label className="form-row"><span>文件名规则</span><input className="input mono" value={rules[c]?.name ?? ''} onChange={(e) => setRules({ ...rules, [c]: { ...(rules[c] ?? { folder: c }), name: e.target.value } })} /></label>
          {examples[c] && (
            <div className={`example ${examples[c].ok ? '' : 'bad'}`}>
              例：{examples[c].path} {examples[c].missing.length > 0 && <span>（示例数据缺少：{examples[c].missing.join('、')}）</span>}
            </div>
          )}
        </div>
      ))}
      <div className="row gap">
        <button className="btn" onClick={async () => setRules((await api.defaultRules()).namingRules)}>恢复默认</button>
        <div className="spacer" />
        <button className="btn btn-primary" onClick={async () => { await attempt(() => api.saveConfig({ namingRules: rules }), '命名规则已保存'); onChanged(); }}>保存</button>
      </div>
    </div>
  );
}

const EMPTY_FIELD: NewFieldDef = { name: '', type: 'text', options: [], categories: [], required: false, patterns: [], sort: 50 };

function FieldsTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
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
    const r = await attempt(() => api.upsertField(def), '字段已保存');
    if (r) {
      setEdit(null);
      onChanged();
    }
  };
  return (
    <div>
      <div className="row between center">
        <h3>自定义字段</h3>
        <button className="btn btn-primary" onClick={() => startEdit({ ...EMPTY_FIELD, sort: state.fields.length + 1 })}><Icon name="plus" size={14} /> 新建字段</button>
      </div>
      <p className="muted">字段可以在详情里填、批量填、按文件夹名/文件名自动带出（作为建议，要你确认），也能用在搜索、筛选、智能文件夹、命名规则和目录模板里。改名不影响已填的值。</p>
      <table className="plan-table">
        <thead><tr><th>名称</th><th>类型</th><th>可选值</th><th>适用类别</th><th>必填</th><th>到期提醒</th><th>自动带出</th><th /></tr></thead>
        <tbody>
          {state.fields.map((f) => (
            <tr key={f.id}>
              <td><b>{f.name}</b></td>
              <td>{state.fieldTypeLabels[f.type]}</td>
              <td className="small">{f.options.join('、')}</td>
              <td className="small">{f.categories.length ? f.categories.join('、') : '全部'}</td>
              <td>{f.required ? '是' : ''}</td>
              <td className="small">{f.type === 'date' && f.remind?.length ? `提前 ${f.remind.join(' / ')} 天` : ''}</td>
              <td className="small mono">{f.patterns.join(' ')}{(f.type === 'select' || f.type === 'multiselect') && <span className="muted">按可选值匹配</span>}</td>
              <td className="nowrap">
                <button className="btn btn-xs" onClick={() => startEdit(f)}>编辑</button>{' '}
                <button className="btn btn-xs" onClick={async () => {
                  const n = await api.fieldUsage(f.id);
                  if (!(await confirmDialog('删除字段', n ? <>有 <b>{n}</b> 个文件填过「{f.name}」，删除后这些值会一起清掉（文件本身不受影响）。</> : `删除字段「${f.name}」？`, '删除', true))) return;
                  await attempt(() => api.deleteField(f.id), '已删除');
                  onChanged();
                }}>删除</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {edit && (
        <Modal title={edit.id ? `编辑字段「${edit.name}」` : '新建字段'} onClose={() => setEdit(null)} width={600} footer={<><button className="btn" onClick={() => setEdit(null)}>取消</button><button className="btn btn-primary" onClick={save}>保存</button></>}>
          <label className="form-row"><span>名称</span><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="如：货柜号、车型、轮毂型号" autoFocus /></label>
          <label className="form-row"><span>类型</span>
            <select className="input" value={edit.type} onChange={(e) => setEdit({ ...edit, type: e.target.value as FieldDef['type'] })}>
              {Object.entries(state.fieldTypeLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          {(edit.type === 'select' || edit.type === 'multiselect') && (
            <label className="form-row"><span>可选值</span><input className="input" value={edit.optText} onChange={(e) => setEdit({ ...edit, optText: e.target.value })} placeholder="用逗号分开，如：锻造，机加工，涂装" /></label>
          )}
          <div className="form-row"><span>适用类别</span>
            <div className="multi">
              {state.categories.map((c) => (
                <button key={c} type="button" className={`chip ${edit.categories.includes(c) ? 'chip-on' : ''}`} onClick={() => setEdit({ ...edit, categories: edit.categories.includes(c) ? edit.categories.filter((x) => x !== c) : [...edit.categories, c] })}>{c}</button>
              ))}
              <span className="muted small">{edit.categories.length ? '' : '（不选 = 所有类别）'}</span>
            </div>
          </div>
          {edit.type === 'date' && (
            <label className="form-row"><span>到期提醒：提前几天提醒（逗号分开，留空 = 不提醒）</span>
              <input className="input" value={edit.remindText} onChange={(e) => setEdit({ ...edit, remindText: e.target.value })} placeholder="如 30, 7, 1" data-testid="field-remind" />
            </label>
          )}
          <label className="form-row checkbox"><input type="checkbox" checked={edit.required} onChange={(e) => setEdit({ ...edit, required: e.target.checked })} /> 必填（没填的文件留在收件箱，自动整理会跳过）</label>
          <label className="form-row"><span>自动带出规则（可选）</span>
            <textarea className="input mono" rows={3} value={edit.patText} onChange={(e) => setEdit({ ...edit, patText: e.target.value })} placeholder={'每行一个正则表达式，括号里的部分作为值，例如：\n([A-Z]{4}\\d{7})   ← 货柜号 MSCU1234567'} />
          </label>
        </Modal>
      )}
    </div>
  );
}

function BackupTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
  const [list, setList] = useState<Awaited<ReturnType<typeof api.listAutoBackups>>>([]);
  const load = async () => setList(await api.listAutoBackups());
  useEffect(() => {
    void load();
  }, []);
  return (
    <div>
      <h3>数据存放位置</h3>
      <p><code className="path">{state.dataDir}</code> <button className="btn btn-xs" onClick={() => api.openDataDir()}>打开</button></p>
      <p className="muted">这里存的是索引、标签、字段、版本、智能文件夹、设置、整理记录和缩略图——你的原文件始终留在原来的文件夹里。</p>
      <h3>备份与恢复</h3>
      <div className="row gap">
        <button className="btn btn-primary" onClick={() => attempt(async () => { const f = await api.exportBackup(); if (f) toast(`已导出：${f}`, 'ok'); })}>导出备份文件…</button>
        <button className="btn" onClick={async () => {
          if (!(await confirmDialog('从备份恢复', '恢复会用备份里的数据替换当前的索引、标签、字段和设置（恢复前会自动给当前数据做一份备份）。原文件不受影响。', '选择备份文件'))) return;
          const r = await attempt(() => api.importBackup());
          if (r) {
            toast(`已从备份恢复（备份时间 ${fmtDate(r.createdAt, true)}）。如果文件夹换了盘符，请在「文件夹」里点「重新定位」。`, 'ok');
            onChanged();
          }
        }}>从备份恢复…</button>
      </div>
      <h3>每日自动备份（保留最近 7 份）</h3>
      <div className="row gap">
        <button className="btn btn-sm" onClick={() => attempt(async () => { await api.backupNow(); await load(); }, '已备份')}>立即备份</button>
        <button className="btn btn-sm" onClick={() => api.openDataDir('backups')}>打开备份文件夹</button>
      </div>
      <table className="plan-table">
        <tbody>
          {list.map((b) => <tr key={b.path}><td>{b.name}</td><td>{fmtSize(b.size)}</td></tr>)}
          {!list.length && <tr><td className="muted pad">还没有自动备份（软件运行一分钟后会自动做第一份）</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function AboutTab({ state }: { state: AppState }) {
  return (
    <div>
      <h3>文枢 · Bureau v{state.version}</h3>
      <p>v0.1：关联文件夹与索引、收件箱与自动分类、标签、自定义字段、搜索筛选与智能文件夹、缩略图墙与视频悬停预览、版本组、托管文件夹自动整理（预览 / 执行 / 整批撤销）、查重、备份恢复。</p>
      <p>v0.2：首页看板、到期提醒（Windows 通知）、自动规则、快速整理模式、文档文字搜索与 OCR、标签层级与别名、「未整理完」清单、密码保险箱（KeePass 格式）、社媒素材看板与发布日历、空格键快速预览、被占用文件提示占用程序。</p>
      <p>v0.4：知识库（一问一答 + 出处文件、类型和归属、出处变化时提示「可能过期」）、不用 AI 也能用的问答、可选的 AI 模型（默认关闭：AI 起草、AI 回答，都必须带出处）、导出岗位手册（Word / Markdown）、画布看板与双色语义连线。</p>
      <p>v0.4.6：更名「文枢 · Bureau」；行政台账支持公章软件内视觉盖章（PDF / 图片、多页自动骑缝章、白底红章一键抠图、自动归档版本组并记入用印流水）、盘点/报损核销与展会批量借还。</p>
      <p>v0.4.7：支持从电脑直接选 PDF / 图片并盖章、印章下方可选红色日期、用印台账按印章筛选、用印与物料导出 Excel CSV、证照/资产到期提醒及首页行政公章汇总卡。</p>
      <h3>后续版本计划</h3>
      <ul className="v02">
        <li><Icon name="dup" size={14} /> 相似视频查重（画面相似，不只是同一个文件）</li>
        <li><Icon name="video" size={14} /> 视频压缩、截取片段</li>
        <li><Icon name="scan" size={14} /> 语音转文字、AI 画面识别</li>
        <li><Icon name="share" size={14} /> 分享链接、多人权限</li>
      </ul>
      <h3>开源组件</h3>
      <p className="muted small">文枢使用了 React、sql.js、pdf-lib、chokidar、kdbxweb、hash-wasm、tesseract.js、pdf.js、fflate、docx 等开源组件（MIT / Apache-2.0 / BSD 许可），许可全文见程序目录下的 THIRD-PARTY-LICENSES.txt。</p>
    </div>
  );
}

function TagsTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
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
    }, '标签已保存');
    if (ok) {
      setEdit(null);
      onChanged();
    }
  };
  return (
    <div>
      <div className="row between center">
        <h3>标签层级与别名</h3>
        <button className="btn btn-primary" onClick={() => setEdit({ name: '', parentId: null, aliases: '' })} data-testid="tag-new"><Icon name="plus" size={14} /> 新建标签</button>
      </div>
      <p className="muted">标签可以分层：搜「中东」会把「沙特」「阿联酋」等下级标签的文件一起找出来。别名用来统一叫法：「KSA」「Saudi」都算「沙特」。打标签时直接写「中东 &gt; 沙特」也会自动建层级。</p>
      <table className="plan-table" data-testid="tag-table">
        <thead><tr><th>标签</th><th>别名</th><th>文件数（含下级）</th><th /></tr></thead>
        <tbody>
          {tags.map((t) => (
            <tr key={t.id}>
              <td><span style={{ paddingLeft: t.depth * 18 }}>{t.depth > 0 && <span className="muted">└ </span>}<b>{t.name}</b></span></td>
              <td className="small">{t.aliases.join('、')}</td>
              <td>{t.count}{t.total !== t.count && <span className="muted">（{t.total}）</span>}</td>
              <td className="nowrap">
                <button className="btn btn-xs" onClick={() => setEdit({ id: t.id, name: t.name, parentId: t.parentId, aliases: t.aliases.join('，') })}>编辑</button>{' '}
                <button className="btn btn-xs" onClick={() => setMergeFrom(t)}>合并到…</button>{' '}
                <button className="btn btn-xs" onClick={async () => {
                  if (!(await confirmDialog('删除标签', <>删除「{t.name}」？{t.count ? <> 会从 <b>{t.count}</b> 个文件上去掉这个标签（文件不受影响）。</> : ''}下级标签会挂到上一级。</>, '删除', true))) return;
                  await attempt(() => api.deleteTag(t.id));
                  onChanged();
                }}>删除</button>
              </td>
            </tr>
          ))}
          {!tags.length && <tr><td colSpan={4} className="muted pad">还没有标签</td></tr>}
        </tbody>
      </table>

      <h3 style={{ marginTop: 18 }}>快速整理模式的字母键</h3>
      <p className="muted">在「快速整理」里按字母给当前文件加标签（再按一次去掉）或填字段。数字键 1–9 固定是类别。</p>
      <table className="plan-table">
        <thead><tr><th style={{ width: 60 }}>按键</th><th>做什么</th><th /></tr></thead>
        <tbody>
          {keys.map((k, i) => (
            <tr key={i}>
              <td><input className="input input-xs" style={{ width: 40 }} maxLength={1} value={k.key} onChange={(e) => setKeys(keys.map((x, j) => (j === i ? { ...x, key: e.target.value.toLowerCase() } : x)))} /></td>
              <td className="row gap center">
                <select className="input input-xs" value={k.type} onChange={(e) => setKeys(keys.map((x, j) => (j === i ? { key: x.key, type: e.target.value as 'tag' | 'field', tag: '', fieldId: state.fields[0]?.id, value: '' } : x)))}>
                  <option value="tag">加标签</option><option value="field">填字段</option>
                </select>
                {k.type === 'tag' ? (
                  <input className="input input-xs" list="tag-list" value={k.tag ?? ''} onChange={(e) => setKeys(keys.map((x, j) => (j === i ? { ...x, tag: e.target.value } : x)))} />
                ) : (
                  <>
                    <select className="input input-xs" value={k.fieldId} onChange={(e) => setKeys(keys.map((x, j) => (j === i ? { ...x, fieldId: Number(e.target.value) } : x)))}>
                      {state.fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </select>
                    <input className="input input-xs" value={k.value ?? ''} placeholder="值" onChange={(e) => setKeys(keys.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
                  </>
                )}
              </td>
              <td><button className="btn btn-xs" onClick={() => setKeys(keys.filter((_, j) => j !== i))}>删除</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row gap" style={{ marginTop: 8 }}>
        <button className="btn btn-sm" onClick={() => setKeys([...keys, { key: '', type: 'tag', tag: '' }])}><Icon name="plus" size={13} /> 加一个键</button>
        <button className="btn btn-sm btn-primary" onClick={async () => {
          const bad = keys.find((k) => !/^[a-y]$/.test(k.key) || k.key === 'z');
          if (bad) return toast('按键只能用一个英文字母（Z 用于撤销）', 'error');
          if (new Set(keys.map((k) => k.key)).size !== keys.length) return toast('有重复的按键', 'error');
          await attempt(() => api.saveConfig({ triageKeys: keys.filter((k) => (k.type === 'tag' ? k.tag : k.fieldId && k.value)) }), '已保存');
          onChanged();
        }}>保存按键</button>
      </div>

      {edit && (
        <Modal title={edit.id ? `编辑标签「${edit.name}」` : '新建标签'} onClose={() => setEdit(null)} width={480} footer={<><button className="btn" onClick={() => setEdit(null)}>取消</button><button className="btn btn-primary" onClick={save} data-testid="tag-save">保存</button></>}>
          <label className="form-row"><span>名称</span><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} autoFocus data-testid="tag-name" /></label>
          <label className="form-row"><span>上级标签</span>
            <select className="input" value={edit.parentId ?? ''} onChange={(e) => setEdit({ ...edit, parentId: e.target.value ? Number(e.target.value) : null })} data-testid="tag-parent">
              <option value="">（无，顶级标签）</option>
              {tags.filter((t) => t.id !== edit.id).map((t) => <option key={t.id} value={t.id}>{t.path}</option>)}
            </select>
          </label>
          <label className="form-row"><span>别名（逗号分开）</span><input className="input" value={edit.aliases} onChange={(e) => setEdit({ ...edit, aliases: e.target.value })} placeholder="如：KSA，Saudi，Saudi Arabia" data-testid="tag-aliases" /></label>
        </Modal>
      )}
      {mergeFrom && (
        <Modal title={`把「${mergeFrom.name}」合并到…`} onClose={() => setMergeFrom(null)} width={440}>
          <p className="muted">合并后「{mergeFrom.name}」的文件都改成目标标签，「{mergeFrom.name}」变成目标标签的别名。</p>
          <div className="multi">
            {tags.filter((t) => t.id !== mergeFrom.id).map((t) => (
              <button key={t.id} className="chip" onClick={async () => { await attempt(() => api.mergeTags(mergeFrom.id, t.id), `已合并到「${t.name}」`); setMergeFrom(null); onChanged(); }}>{t.path}</button>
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

function GeneralTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
  const c = state.config as AppState['config'] & {
    quickSearchEnabled?: boolean;
    quickSearchShortcut?: string;
    minimizeToTray?: boolean;
  };
  const [shortcut, setShortcut] = useState(c.quickSearchShortcut || 'Alt+Space');
  const [scStatus, setScStatus] = useState<ShortcutStatus | null>(null);
  const [shellMenu, setShellMenu] = useState<ShellMenuState | null>(null);

  const loadEntryState = () => {
    void callEntryApi<ShortcutStatus>('quickSearchStatus').then(setScStatus).catch(() => undefined);
    void callEntryApi<ShellMenuState>('shellMenuStatus').then(setShellMenu).catch(() => undefined);
  };

  useEffect(() => {
    setShortcut(c.quickSearchShortcut || 'Alt+Space');
  }, [c.quickSearchShortcut]);

  useEffect(() => {
    loadEntryState();
  }, []);

  const set = async (patch: EntryConfigPatch, okText = '已保存') => {
    await attempt(() => api.saveConfig(patch as Partial<AppState['config']>), okText);
    onChanged();
    loadEntryState();
  };

  const applyShortcut = async (next: string) => {
    const clean = next.trim() || 'Alt+Space';
    setShortcut(clean);
    await set({ quickSearchShortcut: clean }, `全局快捷键已设为 ${clean}`);
  };

  const toggleShellMenu = async (enabled: boolean) => {
    const res = await attempt(async () => {
      const r = await callEntryApi<ShellMenuState>('setShellMenuEnabled', enabled);
      if (r.error) throw new Error(r.error);
      return r;
    }, enabled ? '已开启资源管理器右键「收进素库」' : '已关闭资源管理器右键「收进素库」');
    if (res) setShellMenu(res);
  };

  return (
    <div>
      <h3>桌面入口与快捷键</h3>
      <label className="form-row checkbox">
        <input
          type="checkbox"
          checked={c.quickSearchEnabled !== false}
          onChange={(e) => void set({ quickSearchEnabled: e.target.checked })}
          data-testid="setting-quick-search-enabled"
        />
        启用全局快捷搜索条（在任何窗口随时呼出，搜文件和知识库）
      </label>
      <div className="form-row">
        <span>全局快捷键</span>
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
          <button type="button" className="btn btn-sm" disabled={c.quickSearchEnabled === false} onClick={() => void applyShortcut(shortcut)} data-testid="setting-quick-search-save">应用热键</button>
          <button type="button" className="btn btn-sm" onClick={() => void callEntryApi('quickSearchShow').catch(() => undefined)} data-testid="setting-quick-search-open">立即呼出</button>
          {scStatus && (
            <span className={`mini-badge ${scStatus.registered ? 'cur' : scStatus.enabled ? 'off' : ''}`}>
              {!scStatus.enabled ? '已关闭' : scStatus.registered ? '已生效' : '未注册'}
            </span>
          )}
        </div>
        <div className="row gap center small muted" style={{ marginTop: 4 }}>
          <span>常用组合：</span>
          {['Alt+Space', 'Alt+K', 'Ctrl+Shift+Space'].map((preset) => (
            <button key={preset} type="button" className="link mono" onClick={() => void applyShortcut(preset)}>{preset}</button>
          ))}
        </div>
        {scStatus?.error && <div className="notice warn">{scStatus.error}</div>}
      </div>

      <label className="form-row checkbox">
        <input
          type="checkbox"
          checked={c.minimizeToTray !== false}
          onChange={(e) => void set({ minimizeToTray: e.target.checked })}
          data-testid="setting-minimize-to-tray"
        />
        关闭主窗口时最小化到系统托盘（保留全局快捷键与后台提醒；托盘菜单可彻底退出）
      </label>

      <label className="form-row checkbox">
        <input
          type="checkbox"
          checked={Boolean(shellMenu?.enabled)}
          disabled={shellMenu ? !shellMenu.supported : state.platform !== 'win32'}
          onChange={(e) => void toggleShellMenu(e.target.checked)}
          data-testid="setting-shell-menu"
        />
        在 Windows 资源管理器右键菜单添加「收进素库」（无需管理员权限，只建索引不移动原文件）
      </label>
      <p className="muted small">
        {shellMenu && !shellMenu.supported
          ? '当前系统不是 Windows，资源管理器右键菜单仅在 Windows 可用。'
          : '开启后可在任意文件上点右键 →「收进素库」直接进收件箱。'}
      </p>

      <h3 style={{ marginTop: 18 }}>到期提醒</h3>
      <label className="form-row checkbox"><input type="checkbox" checked={c.notifyReminders !== false} onChange={(e) => void set({ notifyReminders: e.target.checked })} /> 弹出 Windows 通知（打开文枢时、每天一次、以及进入 30 / 7 / 1 天提醒期时）</label>
      <p className="muted small">Windows 需要开始菜单里有文枢的快捷方式才会显示通知，第一次提醒时会自动建一个（只是快捷方式）。如果没看到通知，检查 Windows 设置 → 系统 → 通知 里是否打开。</p>
      <div className="row gap"><button className="btn btn-sm" onClick={() => attempt(async () => { const n = await api.dailyCheck(true); toast(n ? `有 ${n} 项提醒` : '现在没有需要提醒的事项', 'info'); })}>现在检查一次</button></div>
      <h3 style={{ marginTop: 18 }}>密码保险箱</h3>
      <div className="row gap center">
        <span>闲置</span>
        <select className="input input-sm" value={c.vaultIdleMinutes ?? 5} onChange={(e) => void set({ vaultIdleMinutes: Number(e.target.value) })}>
          {[1, 3, 5, 10, 15, 30].map((n) => <option key={n} value={n}>{n} 分钟</option>)}
        </select>
        <span>后自动锁定；复制的密码</span>
        <select className="input input-sm" value={c.vaultClipboardSeconds ?? 30} onChange={(e) => void set({ vaultClipboardSeconds: Number(e.target.value) })}>
          {[10, 20, 30, 60, 90].map((n) => <option key={n} value={n}>{n} 秒</option>)}
        </select>
        <span>后从剪贴板清除</span>
      </div>
      <p className="muted small">密码库文件：<code className="path">{state.vault.file ?? '（还没有建）'}</code>。文枢从不保存主密码，也不会把密码写进日志或备份。电脑锁屏、睡眠时也会立即锁定。</p>
    </div>
  );
}

/** v0.4: optional AI model (OpenAI-compatible endpoint). Off by default; nothing is sent anywhere until it is switched on. */
function AiTab({ onChanged, platform }: { onChanged: () => void; platform: string }) {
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
  if (!st) return <div className="muted">加载中…</div>;
  const dirty = f.baseUrl.trim() !== st.config.baseUrl || f.model.trim() !== st.config.model || !!key.trim();
  /** Save address, model and (when typed) the key. Returns the new status, or undefined when something was refused. */
  const save = async (enabled = st.config.enabled, quiet = false) => {
    const r = await attempt(async () => {
      if (key.trim()) await api.aiSetKey(key.trim());
      return api.aiSaveConfig({ ...f, enabled });
    }, quiet ? undefined : '已保存');
    if (r) {
      setKey('');
      load(r);
      onChanged();
    }
    return r;
  };
  const toggle = async (on: boolean) => {
    if (on && !(await confirmDialog('打开 AI', <>打开后，只有在你点「AI 起草」或「AI 回答」时，文枢才会把<b>相关的文字</b>发送到你填写的地址：<br /><span className="mono">{f.baseUrl || '（还没填）'}</span><br />其它时候不联网。随时可以再关掉。</>, '打开'))) return;
    await save(on, true);
  };
  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      const r = await api.aiTest(f, key);
      setTest({ ok: true, text: `连接成功（${r.ms} 毫秒）。模型 ${r.model} 回复：${r.reply || '（空）'}` });
    } catch (e: any) {
      setTest({ ok: false, text: `连接失败：${e?.message ?? e}` });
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
      if (!res.length) toast('连上了服务，但还没有拉取任何模型', 'info');
    }
  };
  return (
    <div className="ai-form" data-testid="ai-tab">
      <h3>AI 模型（可选，默认关闭）</h3>
      <p className="muted">文枢的全部功能不用 AI 都能用，默认也不联网。想让 AI 帮忙分析乱文件、起草知识条目、归纳回答，可以在这里接一个模型：本机的（Ollama、LM Studio）或云上的都行，只要是 OpenAI 兼容的接口。</p>
      <div className={`ai-switch ${st.config.enabled ? 'on' : ''}`}>
        <label className="switch"><input type="checkbox" checked={st.config.enabled} onChange={(e) => toggle(e.target.checked)} data-testid="ai-enabled" /><span /></label>
        <div>
          <b data-testid="ai-state">{st.config.enabled ? (st.ready ? 'AI 已开启' : 'AI 已开启，但设置不完整') : 'AI 未开启'}</b>
          <div className="muted small">{st.config.enabled ? '只在你点「AI 分析文件」「AI 起草」「AI 回答」「测试连接」时才发送请求。' : '现在文枢不会向任何地址发送任何内容。'}</div>
        </div>
      </div>
      <label className="form-row"><span>接口地址（Base URL）</span>
        <input className="input mono" value={f.baseUrl} onChange={(e) => setF({ ...f, baseUrl: e.target.value })} placeholder="http://127.0.0.1:11434/v1" data-testid="ai-url" />
      </label>
      <div className="muted small" style={{ margin: '-6px 0 12px' }}>
        常用：
        <button className="link" onClick={() => preset('http://127.0.0.1:11434/v1', 'qwen2.5vl:7b', true)} data-testid="ai-preset-ollama-vl">Ollama 视觉版 (qwen2.5vl:7b)</button>
        <button className="link" onClick={() => preset('http://127.0.0.1:11434/v1', 'qwen2.5:7b')}>Ollama 纯文字 (qwen2.5:7b)</button>
        <button className="link" onClick={() => preset('http://127.0.0.1:1234/v1', '')}>LM Studio（本机）</button>
        云服务填服务商给的 https 地址，一般以 /v1 结尾。
      </div>
      <label className="form-row"><span>模型名称</span>
        <div className="row gap center">
          <input className="input mono" style={{ flex: 1 }} value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} placeholder="例如 qwen2.5vl:7b、qwen2.5:7b" data-testid="ai-model" />
          <button type="button" className="btn btn-sm" onClick={() => void detectModels()} disabled={detecting || !f.baseUrl.trim()} data-testid="ai-detect-models">
            {detecting ? '检测中…' : '检测本机模型'}
          </button>
        </div>
      </label>
      {models && models.length > 0 && (
        <div className="row gap center" style={{ flexWrap: 'wrap', margin: '-6px 0 12px' }} data-testid="ai-detected-models">
          <span className="muted small">已检测到模型：</span>
          {models.map((m) => (
            <button key={m} type="button" className={`chip ${f.model === m ? 'chip-on' : ''}`} onClick={() => setF({ ...f, model: m })}>
              {m}
            </button>
          ))}
        </div>
      )}
      <label className="form-row"><span>API Key <span className="muted">（本机模型一般不用填）</span></span>
        <input className="input mono" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={st.hasKey ? '已保存（不显示）。要换的话在这里填新的' : '没有就留空'} autoComplete="off" data-testid="ai-key" />
      </label>
      <div className="muted small" style={{ margin: '-6px 0 12px' }}>
        {st.encryption ? `Key 用${platform === 'win32' ? ' Windows 的加密功能（DPAPI）' : '系统自带的加密功能'}加密后单独存在本机，不进数据库，也不进备份文件。` : <span className="warn-text">这台电脑的系统加密服务不可用，文枢不会保存 Key（只能用不需要 Key 的本机模型）。</span>}
        {st.hasKey && <button className="link" onClick={() => attempt(async () => load(await api.aiClearKey()), '已删除保存的 Key')} data-testid="ai-key-clear">删除已保存的 Key</button>}
      </div>
      {st.problem && (f.baseUrl || f.model) && <div className="notice warn">{st.problem}</div>}
      <div className="row gap center">
        <button className="btn btn-primary" onClick={() => save()} disabled={!dirty} data-testid="ai-save">保存</button>
        <button className="btn" onClick={runTest} disabled={testing || !f.baseUrl.trim() || !f.model.trim()} data-testid="ai-test">{testing ? <><span className="spinner" /> 正在连接…</> : '测试连接'}</button>
        <span className="muted small">测试只发一句「请只回复两个字：收到」，不发任何文件内容。</span>
      </div>
      {test && <div className={`ai-test ${test.ok ? 'ok' : 'bad'}`} data-testid="ai-test-result">{test.text}</div>}
      <div className="notice ai-sent" data-testid="ai-sent-note">
        <b>打开后，会发送什么</b>
        <ul>
          <li>AI 分析文件：你选的那些文件的文件名、所在相对路径、文本摘录和（如勾选）图片缩略图；分析完由你确认后才修改分类/备注或加入整理队列。</li>
          <li>AI 起草：你选的那些文件里<b>提取出的文字</b>和文件名（每个文件最多前 6000 字）。开始前会列出清单让你确认。</li>
          <li>AI 回答：你的问题，加上本机搜索找到的那几条知识和文件段落。没搜到内容时不发请求，直接告诉你「资料里没有找到」。</li>
          <li>不会发送：原文件本身、文件路径、没被选中或没被搜到的内容、标签和字段、密码保险箱里的任何东西。</li>
          <li>用本机模型（地址是 127.0.0.1 / localhost）时，内容不出这台电脑；用云服务时，内容会到服务商那里，请按公司的要求决定哪些资料可以发。</li>
        </ul>
      </div>
    </div>
  );
}

/** 界面主题: three looks, applied at once (no restart) and saved with the other settings. */
function ThemeTab({ state, onChanged }: { state: AppState; onChanged: () => void }) {
  const cur: ThemeId = state.config.theme ?? 'standard';
  const pick = async (t: ThemeId) => {
    if (t === cur) return;
    applyTheme(t);
    const saved = await attempt(() => api.saveConfig({ theme: t }), `已切换为「${THEME_LABEL[t]}」`);
    if (!saved) applyTheme(cur);
    onChanged();
  };
  return (
    <div>
      <h3>界面主题</h3>
      <p className="muted">只换外观，功能和布局都不变。点一下立即生效，不用重启；下次打开还是你选的这个。</p>
      <div className="theme-pick" role="radiogroup" aria-label="界面主题" data-testid="theme-pick">
        {THEME_IDS.map((t) => (
          <label key={t} className={`theme-opt ${t === cur ? 'on' : ''}`} data-testid={`theme-${t}`}>
            <input type="radio" name="theme" checked={t === cur} onChange={() => void pick(t)} />
            <span className={`theme-swatch sw-${t}`} aria-hidden><i /><b /><em /></span>
            <span className="theme-name">{THEME_LABEL[t]}</span>
            <span className="muted small">{THEME_HINT[t]}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
