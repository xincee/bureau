import React, { useEffect, useState } from 'react';
import type {
  OnboardingResult,
  OnboardingSummary,
  OnboardingTemplate,
  OwnerGuess,
  QuickFolderOption,
} from '../core/onboarding';
import { api, fmtSize, type AppState, type ContentMode } from './api';
import { attempt, Icon, Modal, toast } from './ui';

const OWNER_LABEL: Record<OwnerGuess, string> = {
  company: '公司',
  personal: '个人',
  unset: '未定',
};

export function OnboardingModal({
  state: _state,
  onClose,
  onDone,
}: {
  state: AppState;
  onClose: () => void;
  onDone: () => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [quick, setQuick] = useState<QuickFolderOption[]>([]);
  const [templates, setTemplates] = useState<OnboardingTemplate[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [manualPath, setManualPath] = useState('');
  const [templateId, setTemplateId] = useState<string>('office');
  const [contentMode, setContentMode] = useState<ContentMode>('text');
  const [preview, setPreview] = useState<OnboardingSummary | null>(null);
  const [result, setResult] = useState<OnboardingResult | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void Promise.all([api.onboardingQuickFolders(), api.onboardingTemplates()]).then(([q, t]) => {
      setQuick(q);
      setTemplates(t);
      if (t.length && !t.some((x: OnboardingTemplate) => x.id === templateId)) {
        setTemplateId(t[0].id);
      }
    });
  }, []);

  const addFolder = (p: string) => {
    const clean = p.trim();
    if (!clean) return;
    setFolders((prev) => (prev.some((x) => x.toLowerCase() === clean.toLowerCase()) ? prev : [...prev, clean]));
  };

  const toggleQuick = (q: QuickFolderOption) => {
    if (!q.exists) return;
    setFolders((prev) =>
      prev.some((x) => x.toLowerCase() === q.path.toLowerCase())
        ? prev.filter((x) => x.toLowerCase() !== q.path.toLowerCase())
        : [...prev, q.path],
    );
  };

  const goPreview = async () => {
    if (!folders.length) {
      toast('请至少选择一个文件夹', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await attempt(() => api.onboardingPreview(folders, templateId));
      if (res) {
        setPreview(res);
        setResult(null);
        setStep(3);
      }
    } finally {
      setBusy(false);
    }
  };

  const confirmApply = async () => {
    setBusy(true);
    try {
      const res = await attempt(
        () => api.onboardingApply(folders, templateId, contentMode),
        '已完成索引建立（原文件未移动未改名）',
      );
      if (res) {
        setResult(res);
      }
    } finally {
      setBusy(false);
    }
  };

  const activeSummary = result ?? preview;

  return (
    <Modal
      title={<><Icon name="wand" /> 首次使用十分钟理好</>}
      onClose={result ? onDone : onClose}
      width={780}
      className="v5-onboarding-modal"
      footer={
        result ? (
          <button className="btn btn-primary" onClick={onDone} data-testid="onboarding-finish">
            完成并进入文枢
          </button>
        ) : step === 1 ? (
          <>
            <button className="btn" onClick={onClose}>先跳过</button>
            <button
              className="btn btn-primary"
              disabled={!folders.length}
              onClick={() => setStep(2)}
              data-testid="onboarding-next-1"
            >
              下一步：选现成模板
            </button>
          </>
        ) : step === 2 ? (
          <>
            <button className="btn" onClick={() => setStep(1)} disabled={busy}>上一步</button>
            <button
              className="btn btn-primary"
              disabled={busy || !templateId}
              onClick={() => void goPreview()}
              data-testid="onboarding-next-2"
            >
              {busy ? <><span className="spinner" /> 正在预扫描…</> : '下一步：预览整理效果'}
            </button>
          </>
        ) : (
          <>
            <button className="btn" onClick={() => setStep(2)} disabled={busy}>上一步</button>
            <button className="btn" onClick={onClose} disabled={busy}>取消</button>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void confirmApply()}
              data-testid="onboarding-confirm"
            >
              {busy ? <><span className="spinner" /> 正在建索引…</> : '确认：只建索引不挪文件'}
            </button>
          </>
        )
      }
    >
      <div className="v5-steps" data-testid="onboarding-steps">
        <div className={`v5-step ${step === 1 ? 'on' : 'done'}`}>
          <span className="v5-step-no mono">1</span>
          <span>选文件夹</span>
        </div>
        <div className={`v5-step ${step === 2 ? 'on' : step > 2 ? 'done' : ''}`}>
          <span className="v5-step-no mono">2</span>
          <span>选现成模板</span>
        </div>
        <div className={`v5-step ${step === 3 ? (result ? 'done' : 'on') : ''}`}>
          <span className="v5-step-no mono">3</span>
          <span>确认并看结果</span>
        </div>
      </div>

      {step === 1 && (
        <div className="v5-step-body" data-testid="onboarding-step-1">
          <p className="muted">先挑 1～3 个最常用的工作或日常文件夹。全程只读扫描建索引，原文件不会搬动或改名。</p>

          <div className="v5-subhead">常用位置快捷项</div>
          <div className="v5-quick-folders">
            {quick.map((q) => {
              const picked = folders.some((x) => x.toLowerCase() === q.path.toLowerCase());
              return (
                <button
                  key={q.id}
                  type="button"
                  className={`v5-folder-card ${picked ? 'on' : ''} ${!q.exists ? 'disabled' : ''}`}
                  disabled={!q.exists}
                  onClick={() => toggleQuick(q)}
                  data-testid={`onboarding-quick-${q.id}`}
                >
                  <div className="row between center">
                    <span className="row gap center">
                      <Icon name="folder" size={15} />
                      <b>{q.label}</b>
                    </span>
                    {!q.exists ? (
                      <span className="mini-badge">未找到</span>
                    ) : q.alreadyAdded ? (
                      <span className="mini-badge cur">已关联</span>
                    ) : picked ? (
                      <span className="mini-badge new">已选</span>
                    ) : null}
                  </div>
                  <div className="muted small mono path v5-folder-path">{q.path}</div>
                </button>
              );
            })}
          </div>

          <div className="v5-subhead">添加其他文件夹</div>
          <div className="row gap">
            <input
              className="input grow mono"
              value={manualPath}
              onChange={(e) => setManualPath(e.target.value)}
              placeholder="输入或粘贴文件夹路径，或点右侧浏览…"
              data-testid="onboarding-path-input"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && manualPath.trim()) {
                  addFolder(manualPath);
                  setManualPath('');
                }
              }}
            />
            <button
              type="button"
              className="btn"
              disabled={!manualPath.trim()}
              onClick={() => {
                addFolder(manualPath);
                setManualPath('');
              }}
              data-testid="onboarding-path-add"
            >
              添加路径
            </button>
            <button
              type="button"
              className="btn"
              onClick={async () => {
                const p = await api.pickFolder();
                if (p) addFolder(p);
              }}
              data-testid="onboarding-pick-folder"
            >
              <Icon name="folderPlus" size={14} /> 浏览…
            </button>
          </div>

          <div className="v5-subhead">已选择的文件夹（{folders.length}）</div>
          {folders.length === 0 ? (
            <div className="notice">点击上方「桌面 / 下载 / 文档」快捷项，或浏览选择你要先理好的文件夹。</div>
          ) : (
            <div className="v5-picked-list" data-testid="onboarding-picked-list">
              {folders.map((f) => (
                <div className="v5-picked-row" key={f}>
                  <Icon name="folder" size={14} />
                  <span className="mono path grow">{f}</span>
                  <span className="mini-badge">只读建索引</span>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => setFolders((prev) => prev.filter((x) => x !== f))}
                  >
                    移除
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {step === 2 && (
        <div className="v5-step-body" data-testid="onboarding-step-2">
          <p className="muted">不用自己建字段或写复杂规则，先挑一套最贴合你文件特点的现成模板（之后可在设置里微调）。</p>
          <div className="v5-template-grid">
            {templates.map((t) => {
              const on = templateId === t.id;
              return (
                <label
                  key={t.id}
                  className={`v5-template-card ${on ? 'on' : ''}`}
                  data-testid={`onboarding-tpl-${t.id}`}
                >
                  <div className="row between center">
                    <b>{t.name}</b>
                    <input
                      type="radio"
                      name="onboarding-tpl"
                      checked={on}
                      onChange={() => setTemplateId(t.id)}
                    />
                  </div>
                  <p className="muted small">{t.description}</p>
                  <div className="v5-tpl-cats">
                    {t.categories.map((c) => (
                      <span key={c} className="chip">{c}</span>
                    ))}
                  </div>
                </label>
              );
            })}
          </div>

          <div className="form-row" style={{ marginTop: 14 }}>
            <span>文字搜索（只在本机运行，不联网）</span>
            <select
              className="input"
              value={contentMode}
              onChange={(e) => setContentMode(e.target.value as ContentMode)}
              data-testid="onboarding-content-mode"
            >
              <option value="off">暂不提取文档文字（最快速）</option>
              <option value="text">提取文档文字（Word / Excel / PPT / PDF 文字层）</option>
              <option value="ocr">文档文字 + OCR 识别图片和扫描件</option>
            </select>
          </div>
        </div>
      )}

      {step === 3 && activeSummary && (
        <div className="v5-step-body" data-testid={result ? 'onboarding-result' : 'onboarding-step-3'}>
          <div className="v5-safety-banner" data-testid="onboarding-safety-notice">
            <Icon name="check" size={16} />
            <div>
              <b>{result ? '已完成只读建索引！原文件 0 改动' : '安全承诺：只建索引，绝不移动或改名任何原文件'}</b>
              <div className="small">
                {result
                  ? `已使用「${result.templateName}」模板为 ${result.indexedFiles} 个文件建立索引，所有原始文件都留在原位置。`
                  : `当前为「${activeSummary.templateName}」模板的预扫描预览：确认后仅将索引与分类写入文枢数据库，原文件字节不变。`}
              </div>
            </div>
          </div>

          <div className="v5-result-grid">
            <div className="v5-result-card">
              <span className="muted small">总文件数</span>
              <b className="mono" data-testid="onboarding-total-files">{activeSummary.totalFiles}</b>
              <span className="muted small mono">{fmtSize(activeSummary.totalSize)}</span>
            </div>
            <div className="v5-result-card">
              <span className="muted small">已自动归类</span>
              <b className="mono ok">{activeSummary.totalFiles - activeSummary.uncategorized}</b>
              <span className="muted small">未归类 {activeSummary.uncategorized}</span>
            </div>
            <div className="v5-result-card">
              <span className="muted small">疑似重复</span>
              <b className="mono warn-text" data-testid="onboarding-dupes">{activeSummary.duplicateGroups} 组</b>
              <span className="muted small">冗余副本 {activeSummary.duplicateFiles} 份</span>
            </div>
            <div className="v5-result-card">
              <span className="muted small">未理清数</span>
              <b className="mono warn-text" data-testid="onboarding-unsettled">{activeSummary.unsettled}</b>
              <span className="muted small">归属未定 {activeSummary.unsetOwner} 份</span>
            </div>
          </div>

          <div className="v5-result-cols">
            <div className="v5-result-panel">
              <div className="v5-subhead">各分类数量</div>
              <div className="v5-cat-bars">
                {activeSummary.categories.map((c) => {
                  const pct = activeSummary.totalFiles ? Math.round((c.count / activeSummary.totalFiles) * 100) : 0;
                  return (
                    <div key={c.category} className="v5-cat-bar-row">
                      <span className="v5-cat-name">{c.category}</span>
                      <div className="bar grow"><div style={{ width: `${pct}%` }} /></div>
                      <span className="mono small v5-cat-num">{c.count}</span>
                    </div>
                  );
                })}
                {activeSummary.uncategorized > 0 && (
                  <div className="v5-cat-bar-row">
                    <span className="v5-cat-name muted">未归类</span>
                    <div className="bar grow">
                      <div
                        className="hot"
                        style={{
                          width: `${activeSummary.totalFiles ? Math.round((activeSummary.uncategorized / activeSummary.totalFiles) * 100) : 0}%`,
                        }}
                      />
                    </div>
                    <span className="mono small v5-cat-num">{activeSummary.uncategorized}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="v5-result-panel">
              <div className="v5-subhead">归属初猜分布（可随时调整）</div>
              <div className="v5-owner-pills">
                <div className="v5-owner-box is-company">
                  <span>公司</span>
                  <b className="mono">{activeSummary.owners.company}</b>
                </div>
                <div className="v5-owner-box is-personal">
                  <span>个人</span>
                  <b className="mono">{activeSummary.owners.personal}</b>
                </div>
                <div className="v5-owner-box is-unset">
                  <span>未定</span>
                  <b className="mono">{activeSummary.owners.unset}</b>
                </div>
              </div>
              <p className="muted small" style={{ marginTop: 8 }}>
                按文件夹名和文件线索保守猜测，拿不准的先留在「未定」，绝不乱标。
              </p>
            </div>
          </div>

          {activeSummary.samples.length > 0 && (
            <>
              <div className="v5-subhead">文件归类与归属预览（展示前 {activeSummary.samples.length} 个）</div>
              <div className="plan-body v5-sample-table">
                <table className="plan-table">
                  <thead>
                    <tr>
                      <th>文件名</th>
                      <th>来源文件夹</th>
                      <th>自动归类</th>
                      <th>归属初猜</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeSummary.samples.slice(0, 30).map((s) => (
                      <tr key={s.path}>
                        <td title={s.path}>
                          {s.name}
                          {s.duplicate && <span className="mini-badge off">重复</span>}
                        </td>
                        <td className="small muted">{s.folder}</td>
                        <td>
                          {s.category ? <span className="pill">{s.category}</span> : <span className="muted small">未归类</span>}
                        </td>
                        <td>
                          <span className={`v5-owner-pill is-${s.owner}`} title={s.ownerReason}>
                            {OWNER_LABEL[s.owner]}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
