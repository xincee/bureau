import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ADMIN_ITEM_CATEGORIES, ADMIN_ITEM_STATUS_LABEL, ADMIN_PHONE_STATUS_LABEL, ADMIN_SOCIAL_PLATFORMS,
  ADMIN_SOCIAL_STATUS_LABEL, SAMPLE_STATUS_LABEL, api, fmtDate, formatAdminLogAction, today,
  type AdminItem, type AdminItemInput, type AdminLog, type AdminPhone, type AdminPhoneInput,
  type AdminPhoneStatus, type AdminSocialAccountInput, type AppState, type CounterpartyDossier,
  type NewPublishRecord, type PersonHandover, type SampleStatus,
} from './api';
import {
  AdjustModal, BatchCheckoutModal, CabinetSealModal, CheckoutModal, ItemModal,
  PhoneModal, RestockModal, ReturnModal, SocialAccountModal,
} from './AdminModals';
import { PublishModal } from './Social';
import { attempt, confirmDialog, Icon, toast } from './ui';
import { useLocale } from './i18n';

type AdminTab = 'phones' | 'seals' | 'items' | 'counterparties' | 'handover';

function expireDaysLeft(expireDate: string, todayStr: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expireDate)) return null;
  const target = Date.parse(`${expireDate}T00:00:00Z`);
  const base = Date.parse(`${todayStr}T00:00:00Z`);
  if (Number.isNaN(target) || Number.isNaN(base)) return null;
  return Math.round((target - base) / 86400000);
}

export function AdminView({
  state,
  dataVersion,
  onSelectFile,
  onOpenSocial,
  onOpenVault,
  onOpenSealStudio,
  onChanged,
}: {
  state: AppState;
  dataVersion: number;
  onSelectFile: (id: number) => void;
  onOpenSocial: () => void;
  onOpenVault: () => void;
  onOpenSealStudio: (sealId?: number) => void;
  onChanged: () => void;
}) {
  const { bi } = useLocale();
  const [tab, setTab] = useState<AdminTab>('phones');

  // Phones & nested social accounts
  const [phones, setPhones] = useState<AdminPhone[]>([]);
  const [phoneQ, setPhoneQ] = useState('');
  const [phonePlatform, setPhonePlatform] = useState('');
  const [phoneStatus, setPhoneStatus] = useState('');
  const [editPhone, setEditPhone] = useState<AdminPhoneInput | null>(null);
  const [editSocial, setEditSocial] = useState<(AdminSocialAccountInput & { phoneLabel?: string }) | null>(null);

  // All items & logs (filtered cleanly in memory for instant switching across 物料 / 公章 / 设备)
  const [allItems, setAllItems] = useState<AdminItem[]>([]);
  const [allLogs, setAllLogs] = useState<AdminLog[]>([]);
  const [itemQ, setItemQ] = useState('');
  const [itemCat, setItemCat] = useState('');
  const [itemMode, setItemMode] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [onlyOpenLoans, setOnlyOpenLoans] = useState(false);
  const [logQ, setLogQ] = useState('');
  const [onlySamples, setOnlySamples] = useState(false);
  const [sealQ, setSealQ] = useState('');
  const [sealFilterId, setSealFilterId] = useState(0);

  // Modals
  const [editItem, setEditItem] = useState<(AdminItemInput & { fileName?: string; hasSealPin?: boolean }) | null>(null);
  const [checkoutTarget, setCheckoutTarget] = useState<AdminItem | null>(null);
  const [restockTarget, setRestockTarget] = useState<AdminItem | null>(null);
  const [returnTarget, setReturnTarget] = useState<AdminLog | null>(null);
  const [adjustTarget, setAdjustTarget] = useState<AdminItem | null>(null);
  const [cabinetSealTarget, setCabinetSealTarget] = useState<AdminItem | null>(null);
  const [batchCheckoutOpen, setBatchCheckoutOpen] = useState(false);
  const [verifyRes, setVerifyRes] = useState<{ fileName: string; sha256: string; matches: AdminLog[] } | null>(null);
  const [publishDraft, setPublishDraft] = useState<(NewPublishRecord & { fileName?: string }) | null>(null);

  // Counterparty dossiers
  const [cpQ, setCpQ] = useState('');
  const [dossiers, setDossiers] = useState<CounterpartyDossier[]>([]);

  // Handover
  const [people, setPeople] = useState<string[]>([]);
  const [person, setPerson] = useState('');
  const [handover, setHandover] = useState<PersonHandover | null>(null);

  const loadAll = useCallback(async () => {
    const [pList, iList, lList, ppl] = await Promise.all([
      api.adminListPhones({ q: phoneQ, platform: phonePlatform, status: phoneStatus }),
      api.adminListItems({}),
      api.adminListLogs({ limit: 350 }),
      api.adminListPeople(),
    ]);
    setPhones(pList);
    setAllItems(iList);
    setAllLogs(lList);
    setPeople(ppl);
    if (!person && ppl.length) setPerson(ppl[0]);
  }, [phoneQ, phonePlatform, phoneStatus, person]);

  useEffect(() => {
    void loadAll();
  }, [dataVersion, phoneQ, phonePlatform, phoneStatus]);

  useEffect(() => {
    if (tab !== 'handover') return;
    const target = person.trim();
    if (!target) {
      setHandover(null);
      return;
    }
    let alive = true;
    void api.adminPersonHandover(target).then((res) => {
      if (alive) setHandover(res);
    });
    return () => {
      alive = false;
    };
  }, [tab, person, dataVersion, phones, allItems, allLogs]);

  useEffect(() => {
    if (tab !== 'counterparties') return;
    let alive = true;
    void api.adminCounterparties(cpQ).then((res) => {
      if (alive) setDossiers(res);
    });
    return () => {
      alive = false;
    };
  }, [tab, cpQ, dataVersion, allLogs]);

  const refreshAfterMutation = async () => {
    await loadAll();
    onChanged();
  };

  const items = useMemo(() => {
    let list = allItems;
    if (itemCat) list = list.filter((x) => x.category === itemCat);
    if (itemMode) list = list.filter((x) => x.mode === itemMode);
    if (onlyLow) list = list.filter((x) => x.lowStock);
    const q = itemQ.trim().toLowerCase();
    if (q) {
      list = list.filter((x) =>
        [x.code, x.name, x.category, x.spec, x.location, x.custodian, x.supplier, x.unitPrice, x.note, ...x.linkedPhones.map((p) => `${p.phoneNumber} ${p.label}`)]
          .join(' ')
          .toLowerCase()
          .includes(q),
      );
    }
    return list;
  }, [allItems, itemCat, itemMode, onlyLow, itemQ]);

  const logs = useMemo(() => {
    let out = allLogs;
    if (onlyOpenLoans) out = out.filter((l) => l.action === 'checkout' && l.itemMode === 'reusable' && l.remainingQty > 0);
    if (onlySamples) out = out.filter((l) => Boolean(l.counterparty || l.trackingNo || l.sampleStatus));
    const q = logQ.trim().toLowerCase();
    if (q) {
      out = out.filter((l) =>
        [l.counterparty, l.trackingNo, l.person, l.purpose, l.note, l.itemName, l.itemCode, l.fileName]
          .join(' ')
          .toLowerCase()
          .includes(q),
      );
    }
    return out;
  }, [allLogs, onlyOpenLoans, onlySamples, logQ]);

  const allSealItems = useMemo(() => allItems.filter((x) => x.category === '证件印章'), [allItems]);

  const sealItems = useMemo(() => {
    const q = sealQ.trim().toLowerCase();
    if (!q) return allSealItems;
    return allSealItems.filter((x) => [x.code, x.name, x.spec, x.location, x.custodian, x.note].join(' ').toLowerCase().includes(q));
  }, [allSealItems, sealQ]);

  const sealLogs = useMemo(
    () => allLogs.filter((l) => (l.action === 'seal' || l.itemCategory === '证件印章') && (!sealFilterId || l.itemId === sealFilterId)),
    [allLogs, sealFilterId],
  );

  const exportCsv = (
    kind: 'seals' | 'items' | 'phones',
    opts: { itemId?: number; q?: string; status?: string; platform?: string; holder?: string } = {},
  ) =>
    attempt(async () => {
      const res = await api.adminSaveCsv(kind, opts);
      if (res) toast(`已导出 ${res.rows} 条记录到 ${res.file}`, 'ok');
      return res;
    });

  const todayStr = today();
  const renderExpireMeta = (it: AdminItem) => {
    if (!it.expireDate) return null;
    const daysLeft = expireDaysLeft(it.expireDate, todayStr);
    const isWarn = it.status !== 'retired' && daysLeft !== null && daysLeft <= 30;
    const warnText = daysLeft === null ? '' : daysLeft < 0 ? `已过期 ${-daysLeft} 天` : daysLeft === 0 ? '今天到期' : `${daysLeft} 天后到期`;
    return (
      <span>
        到期日：<b className="mono">{it.expireDate}</b>
        {isWarn && <span className="v5-status-pill is-warn" style={{ marginLeft: 4 }}>{warnText}</span>}
      </span>
    );
  };

  const deviceOptions = allItems.filter((i) => i.mode === 'reusable' && i.status !== 'retired');
  const allPlatforms = [...new Set([...ADMIN_SOCIAL_PLATFORMS, ...state.platforms, ...phones.flatMap((p) => p.accounts.map((a) => a.platform))])];

  const batchReturnAll = async (batchId: string) => {
    const openBatchLoans = allLogs.filter((l) => l.batchId === batchId && l.action === 'checkout' && l.remainingQty > 0);
    if (!openBatchLoans.length) return;
    const ok = await confirmDialog('整批核对归还', `将归还批号 ${batchId} 下的 ${openBatchLoans.length} 项未还物料全部剩余数量。`);
    if (!ok) return;
    await attempt(
      () => api.adminBatchReturn({ items: openBatchLoans.map((l) => ({ logId: l.id })), note: `整批归还 (${batchId})` }),
      `已归还批号 ${batchId} 全部物料`,
    );
    await refreshAfterMutation();
  };

  return (
    <div className="page v5-admin" data-testid="admin">
      <div className="row between center wrap gap">
        <div>
          <h2>{bi('行政台账', 'Admin Registry')}</h2>
          <p className="muted small">{bi('公章用印、物料借还与工作号矩阵', 'Seals & stamping, supplies ledger, work SIMs & social accounts')}</p>
        </div>
        <div className="seg seg-text">
          <button className={tab === 'phones' ? 'on' : ''} onClick={() => setTab('phones')} data-testid="admin-tab-phones">
            {bi('手机号与社媒', 'Phones & Social')} ({state.admin.phoneCount})
          </button>
          <button className={tab === 'seals' ? 'on' : ''} onClick={() => setTab('seals')} data-testid="admin-tab-seals">
            {bi('公章与用印', 'Seals & Stamping')} ({state.admin.sealCount})
          </button>
          <button className={tab === 'items' ? 'on' : ''} onClick={() => setTab('items')} data-testid="admin-tab-items">
            {bi('物料登记与领用', 'Supplies & Assets')} ({state.admin.itemCount})
          </button>
          <button className={tab === 'counterparties' ? 'on' : ''} onClick={() => setTab('counterparties')} data-testid="admin-tab-counterparties">
            {bi('客户/达人往来', 'Counterparties')}
          </button>
          <button className={tab === 'handover' ? 'on' : ''} onClick={() => setTab('handover')} data-testid="admin-tab-handover">
            {bi('按人交接清单', 'Handover')}
          </button>
        </div>
      </div>

      <div className="v5-admin-kpis">
        <div className="v5-stat-card">
          <span className="muted small">{bi('在用工作手机号', 'Work SIM Cards')}</span>
          <b data-testid="admin-kpi-phones">{bi(`${state.admin.phoneCount} 张`, `${state.admin.phoneCount} SIMs`)}</b>
        </div>
        <div className="v5-stat-card">
          <span className="muted small">{bi('手机号下社媒账号', 'Bound Social Accounts')}</span>
          <b data-testid="admin-kpi-social">{bi(`${state.admin.socialCount} 个`, `${state.admin.socialCount} Accounts`)}</b>
        </div>
        <div className="v5-stat-card">
          <span className="muted small">{bi(`登记物料 / 印章（用印 ${state.admin.sealUsageCount} 次）`, `Items / Seals (${state.admin.sealUsageCount} uses)`)}</span>
          <b data-testid="admin-kpi-items">{bi(`${state.admin.itemCount} 项 · ${state.admin.sealCount} 枚印章`, `${state.admin.itemCount} Items · ${state.admin.sealCount} Seals`)}</b>
        </div>
        <div className={`v5-stat-card ${(state.admin.openLoanCount + state.admin.lowStockCount) > 0 ? 'has-warn' : ''}`}>
          <span className="muted small">{bi('待归还借用 / 库存预警', 'Open Loans / Low Stock')}</span>
          <b data-testid="admin-kpi-alerts">{bi(`${state.admin.openLoanCount} 笔借出 · ${state.admin.lowStockCount} 项预警`, `${state.admin.openLoanCount} Loan(s) · ${state.admin.lowStockCount} Low`)}</b>
        </div>
      </div>

      {tab === 'phones' ? (
        <div className="v5-admin-section" data-testid="admin-phones-pane">
          <div className="v5-admin-toolbar">
            <input className="input input-sm" value={phoneQ} onChange={(e) => setPhoneQ(e.target.value)} placeholder={bi('搜手机号、别名、保管人、社媒账号或品牌…', 'Search phone, label, holder, or social handle…')} data-testid="admin-phone-q" />
            <select className="input input-sm" value={phonePlatform} onChange={(e) => setPhonePlatform(e.target.value)}>
              <option value="">{bi('全部社媒平台', 'All Platforms')}</option>
              {allPlatforms.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
            <select className="input input-sm" value={phoneStatus} onChange={(e) => setPhoneStatus(e.target.value)}>
              <option value="">{bi('全部卡状态', 'All Statuses')}</option>
              {(Object.keys(ADMIN_PHONE_STATUS_LABEL) as AdminPhoneStatus[]).map((k) => (
                <option key={k} value={k}>{ADMIN_PHONE_STATUS_LABEL[k]}</option>
              ))}
            </select>
            <div className="spacer" />
            <button
              className="btn"
              onClick={() => exportCsv('phones', { q: phoneQ, platform: phonePlatform, status: phoneStatus })}
              data-testid="admin-phones-csv"
            >
              <Icon name="share" size={14} /> {bi('导出 CSV', 'Export CSV')}
            </button>
            <button
              className="btn btn-primary"
              onClick={() => setEditPhone({ phoneNumber: '', label: '', carrier: '中国移动', region: '中国大陆', status: 'active' })}
              data-testid="admin-phone-new"
            >
              <Icon name="plus" size={14} /> {bi('登记工作手机号', 'Register Work SIM')}
            </button>
          </div>

          {!phones.length ? (
            <div className="empty-state">
              <Icon name="phone" size={32} />
              <h3>{bi('还没有登记工作手机号', 'No Work SIMs Registered')}</h3>
              <p>{bi('每张工作手机卡下都可以直接挂多个 TikTok / Instagram / 微信 / 小红书 等社媒账号，并关联插卡的实体工作手机。', 'Bind social accounts (TikTok, Instagram, WeChat, etc.) and device hardware directly under each work phone line.')}</p>
              <button className="btn btn-primary" onClick={() => setEditPhone({ phoneNumber: '', label: '', carrier: '中国移动', region: '中国大陆', status: 'active' })}>
                {bi('登记第一个工作手机号', 'Register First SIM')}
              </button>
            </div>
          ) : (
            <div className="v5-phone-list">
              {phones.map((p) => (
                <div key={p.id} className="v5-phone-card" data-testid="admin-phone-card">
                  <div className="v5-phone-head">
                    <div className="v5-phone-title">
                      <Icon name="phone" size={16} />
                      <b className="mono">{p.phoneNumber}</b>
                      {p.label && <span className="pill">{p.label}</span>}
                      <span className={`v5-status-pill st-${p.status}`}>{ADMIN_PHONE_STATUS_LABEL[p.status]}</span>
                      <span className="muted small">名下 {p.accounts.length} 个社媒账号</span>
                    </div>
                    <div className="row gap">
                      <button
                        className="btn btn-sm btn-primary"
                        onClick={() => setEditSocial({ phoneId: p.id, phoneLabel: p.label ? `${p.phoneNumber}（${p.label}）` : p.phoneNumber, platform: 'TikTok', accountName: '', operator: p.holder, status: 'active' })}
                        data-testid="admin-social-new"
                      >
                        <Icon name="plus" size={13} /> 挂社媒账号
                      </button>
                      <button className="btn btn-sm" onClick={() => setEditPhone({ ...p })} data-testid="admin-phone-edit">编辑</button>
                      <button
                        className="btn btn-sm"
                        onClick={async () => {
                          if (!await confirmDialog('删除手机号', `将删除 ${p.phoneNumber} 及其名下 ${p.accounts.length} 个社媒账号记录。`, '删除', true)) return;
                          await attempt(() => api.adminDeletePhone(p.id), '已删除手机号');
                          await refreshAfterMutation();
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </div>

                  <div className="v5-phone-meta">
                    {p.carrier && <span>运营商：<b>{p.carrier}</b>{p.region ? `（${p.region}）` : ''}</span>}
                    {p.planInfo && <span>套餐：<b>{p.planInfo}</b></span>}
                    {p.holder && <span>保管人：<b>{p.holder}</b></span>}
                    {p.realName && <span>实名主体：<b>{p.realName}</b></span>}
                    {p.deviceLabel && <span className="v5-device-chip" title="关联的实体手机物料"><Icon name="box" size={12} /> 所在设备：{p.deviceLabel}</span>}
                    {p.renewDate && <span>续费日：<b className="mono">{p.renewDate}</b></span>}
                    {p.fileId && <button className="link small" onClick={() => onSelectFile(p.fileId!)}>凭证：{p.fileName}</button>}
                  </div>
                  {p.note && <div className="muted small">{p.note}</div>}

                  <div className="v5-social-nested">
                    <div className="v5-social-nested-head">
                      <span className="small muted">名下关联社媒 / 运营账号</span>
                    </div>
                    {!p.accounts.length ? (
                      <div className="muted small">暂未挂载社媒账号，点右上角「+ 挂社媒账号」添加。</div>
                    ) : (
                      <div className="v5-social-grid">
                        {p.accounts.map((a) => (
                          <div key={a.id} className="v5-social-row" data-testid="admin-social-row">
                            <div className="row between center">
                              <div className="row gap center">
                                <span className="pill">{a.platform}</span>
                                <b>{a.accountName}</b>
                                {a.handle && <span className="mono small muted">{a.handle}</span>}
                                <span className={`v5-status-pill st-${a.status}`}>{ADMIN_SOCIAL_STATUS_LABEL[a.status]}</span>
                              </div>
                              <div className="row gap">
                                {a.publishCount > 0 && (
                                  <button className="btn btn-xs" onClick={onOpenSocial} title="在社媒素材看该账号排期">
                                    社媒排期 {a.publishCount}
                                  </button>
                                )}
                                {a.vaultHint && (
                                  <button className="btn btn-xs" onClick={onOpenVault} title={`密码保险箱条目提示：${a.vaultHint}`}>
                                    <Icon name="lock" size={11} /> 保险箱
                                  </button>
                                )}
                                <button
                                  className="btn btn-xs"
                                  onClick={() => setEditSocial({ ...a, phoneLabel: p.label ? `${p.phoneNumber}（${p.label}）` : p.phoneNumber })}
                                  data-testid="admin-social-edit"
                                >
                                  编辑
                                </button>
                                <button
                                  className="btn btn-xs"
                                  onClick={async () => {
                                    if (!await confirmDialog('删除社媒账号', `确认从 ${p.phoneNumber} 名下移除【${a.platform}】${a.accountName}？`, '删除', true)) return;
                                    await attempt(() => api.adminDeleteSocialAccount(a.id), '已移除账号');
                                    await refreshAfterMutation();
                                  }}
                                >
                                  删除
                                </button>
                              </div>
                            </div>
                            <div className="v5-social-sub">
                              {a.brand && <span>品牌/业务：<b>{a.brand}</b></span>}
                              {a.operator && <span>运营人：<b>{a.operator}</b></span>}
                              {a.boundEmail && <span>绑定邮箱：<b className="mono">{a.boundEmail}</b></span>}
                              {a.followers && <span>体量：<b>{a.followers}</b></span>}
                              {a.vaultHint && <span>保险箱对应条目：<b>{a.vaultHint}</b></span>}
                              {a.profileUrl && <span className="mono small muted">{a.profileUrl}</span>}
                            </div>
                            {a.note && <div className="small muted">{a.note}</div>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : tab === 'seals' ? (
        <div className="v5-admin-section" data-testid="admin-seals-pane">
          <div className="v5-admin-toolbar">
            <input className="input input-sm" value={sealQ} onChange={(e) => setSealQ(e.target.value)} placeholder="搜印章名称、编号、保管人、格口位置…" />
            <select
              className="input input-sm"
              value={sealFilterId}
              onChange={(e) => setSealFilterId(Number(e.target.value))}
              data-testid="admin-seal-filter"
            >
              <option value={0}>全部印章</option>
              {allSealItems.map((s) => (
                <option key={s.id} value={s.id}>{s.code ? `${s.code} · ${s.name}` : s.name}</option>
              ))}
            </select>
            <div className="spacer" />
            <button
              className="btn btn-sm"
              onClick={() => void attempt(async () => {
                const res = await api.adminPickAndVerifySealFile();
                if (res) setVerifyRes(res);
              })}
              data-testid="admin-verify-seal"
            >
              <Icon name="check" size={14} /> {bi('文件验真', 'Verify File')}
            </button>
            <button
              className="btn btn-sm"
              onClick={() => attempt(async () => { const md = await api.adminExportSealLedger({ itemId: sealFilterId || undefined }); await api.copyText(md); }, '已复制《用印审计台账》Markdown')}
              data-testid="admin-seal-ledger-copy"
            >
              <Icon name="copy" size={14} /> {bi('复制《用印台账》', 'Copy Seal Ledger')}
            </button>
            <button
              className="btn btn-sm"
              onClick={() => void exportCsv('seals', { itemId: sealFilterId || undefined })}
              data-testid="admin-seal-csv-export"
            >
              <Icon name="file" size={14} /> {bi('导出 CSV', 'Export CSV')}
            </button>
            <button
              className="btn btn-sm"
              onClick={() => setEditItem({ name: '', category: '证件印章', mode: 'reusable', unit: '枚', totalQty: 1, minStock: 0, status: 'normal', sealMm: 42 })}
              data-testid="admin-seal-new"
            >
              <Icon name="plus" size={14} /> {bi('登记公章 / 证照', 'Register Seal / License')}
            </button>
            <button className="btn btn-primary" onClick={() => onOpenSealStudio()} data-testid="admin-seal-studio-btn">
              <Icon name="review" size={14} /> {bi('软件内盖章', 'In-App Seal Studio')}
            </button>
          </div>

          {verifyRes && (
            <div className={`notice ${verifyRes.matches.length ? '' : 'warn'}`} data-testid="seal-verify-result" style={{ marginBottom: 10 }}>
              <div className="row between center gap">
                <b>
                  {verifyRes.matches.length
                    ? bi(`验真通过：${verifyRes.fileName} 匹配 ${verifyRes.matches.length} 条用印记录`, `Verified: ${verifyRes.fileName} matches ${verifyRes.matches.length} seal log(s)`)
                    : bi(`未匹配：${verifyRes.fileName} 在本机用印台账中无此 SHA-256 哈希（可能经二次修改或非本软件盖章）`, `No match: ${verifyRes.fileName} SHA-256 does not match any seal log here`)}
                </b>
                <button type="button" className="btn btn-xs" onClick={() => setVerifyRes(null)}>{bi('关闭', 'Dismiss')}</button>
              </div>
              <div className="mono small muted">SHA-256: {verifyRes.sha256}</div>
              {verifyRes.matches.map((m) => (
                <div key={m.id} className="small" style={{ marginTop: 4 }}>
                  <span className="pill mono">{m.sealMeta?.auditCode || `#${m.id}`}</span>{' '}
                  <b>{[m.itemName, ...(m.sealMeta?.extraSeals ?? []).map((x) => x.name)].join(' + ')}</b> · {m.person} · {m.counterparty || '—'} · {m.purpose} · {fmtDate(m.createdAt, true)}
                </div>
              ))}
            </div>
          )}

          {!sealItems.length ? (
            <div className="empty-state">
              <Icon name="review" size={32} />
              <h3>{bi('还没有登记公章或重要证照', 'No Seals or Licenses Registered')}</h3>
              <p>{bi('登记公司公章、合同章、财务章或营业执照：上传 PNG 透明章图（或用内置工具从白纸红章自动抠图），就能直接在 PDF 报价单/PI/合同上盖章与加盖骑缝章并留存台账。', 'Register official seals to stamp PDFs/images directly with transparent cutouts, date marks, and cross-page split seals while logging an audit trail.')}</p>
              <button
                className="btn btn-primary"
                onClick={() => setEditItem({ name: '', category: '证件印章', mode: 'reusable', unit: '枚', totalQty: 1, minStock: 0, status: 'normal', sealMm: 42 })}
              >
                {bi('登记第一枚印章', 'Register First Seal')}
              </button>
            </div>
          ) : (
            <div className="v5-seal-grid">
              {sealItems.map((seal) => (
                <div key={seal.id} className="v5-seal-card" data-testid="admin-seal-card">
                  <div className="v5-seal-thumb">
                    {seal.sealImage ? <img src={seal.sealImage} alt={seal.name} /> : <span className="muted small">无章图</span>}
                  </div>
                  <div className="grow" style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                    <div className="row between center wrap gap">
                      <div className="row gap center wrap">
                        {seal.code && <span className="pill mono">{seal.code}</span>}
                        <b>{seal.name}</b>
                        {seal.hasSealPin && <span className="pill" title="已启用用印口令保护"><Icon name="lock" size={11} /> 口令保护</span>}
                        {seal.openLoanQty > 0 ? (
                          <span className="v5-status-pill is-warn">外带未还 ({seal.openLoanQty}{seal.unit})</span>
                        ) : (
                          <span className="v5-status-pill st-active">在柜可调用</span>
                        )}
                      </div>
                      <div className="row gap wrap">
                        <button
                          className="btn btn-xs btn-primary"
                          disabled={seal.status === 'retired' || !seal.sealImage}
                          title={seal.sealImage ? '在 PDF / 图片上视觉盖章' : '请先点「编辑」上传或抠图印章 PNG'}
                          onClick={() => onOpenSealStudio(seal.id)}
                          data-testid="seal-apply-btn"
                        >
                          软件盖章
                        </button>
                        <button className="btn btn-xs" disabled={seal.status === 'retired'} onClick={() => setCabinetSealTarget(seal)} data-testid="seal-cabinet-btn">
                          在柜用印
                        </button>
                        <button className="btn btn-xs" disabled={seal.availableQty <= 0 || seal.status === 'retired'} onClick={() => setCheckoutTarget(seal)} data-testid="seal-checkout-btn">
                          外带借出
                        </button>
                        <button className="btn btn-xs" onClick={() => setEditItem({ ...seal })} data-testid="seal-edit-btn">编辑</button>
                      </div>
                    </div>
                    <div className="v5-item-meta">
                      <span>尺寸：<b className="mono">{seal.sealMm} mm</b></span>
                      {seal.custodian && <span>保管人：<b>{seal.custodian}</b></span>}
                      {seal.location && <span>存放格口：<b>{seal.location}</b></span>}
                      {renderExpireMeta(seal)}
                      {seal.fileId && <button className="link small" onClick={() => onSelectFile(seal.fileId!)}>备案件：{seal.fileName}</button>}
                    </div>
                    {seal.note && <div className="muted small">{seal.note}</div>}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="v5-admin-logs-panel">
            <h3>{bi('用印与印章外带审计流水', 'Seal Usage & Loan Audit Log')}</h3>
            {!sealLogs.length ? (
              <div className="muted small" style={{ padding: '8px 0' }}>{bi('暂无用印或外带记录。', 'No seal logs recorded yet.')}</div>
            ) : (
              <table className="table v5-admin-log-table" data-testid="admin-seal-log-table">
                <thead>
                  <tr>
                    <th>{bi('时间', 'Time')}</th>
                    <th>{bi('方式', 'Method')}</th>
                    <th>{bi('印章 / 证照', 'Seal / License')}</th>
                    <th>{bi('申请人', 'Applicant')}</th>
                    <th>{bi('对方单位', 'Counterparty')}</th>
                    <th>{bi('事由 / 批准人', 'Purpose / Approver')}</th>
                    <th>{bi('份数 / 骑缝', 'Copies / Split')}</th>
                    <th>{bi('留档扫描件 / 成品', 'Output File')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {sealLogs.map((l) => (
                    <tr key={l.id} data-testid="admin-seal-log-row">
                      <td className="mono small muted">{fmtDate(l.createdAt, true)}</td>
                      <td>
                        <span className={`v5-status-pill log-${l.action}`}>
                          {formatAdminLogAction(l.action, l.itemMode, l.sealMeta?.mode)}
                        </span>
                      </td>
                      <td>
                        <b>{l.itemName}</b>
                        {l.sealMeta?.extraSeals?.length ? <span className="muted small"> + {l.sealMeta.extraSeals.map((x) => x.name).join(' + ')}</span> : null}
                      </td>
                      <td>{l.person}</td>
                      <td>{l.counterparty || <span className="muted">—</span>}</td>
                      <td className="small">
                        {l.purpose || '—'}
                        {l.sealMeta?.approver && <span className="muted"> · 批：{l.sealMeta.approver}</span>}
                        {l.sealMeta?.auditCode && <span className="pill mono" style={{ marginLeft: 4 }}>{l.sealMeta.auditCode}</span>}
                        {l.sealMeta?.watermarkText && <div className="muted small">水印：{l.sealMeta.watermarkText}</div>}
                      </td>
                      <td className="small">
                        {l.action === 'seal'
                          ? `${l.sealMeta?.copies ?? l.qty} 份${l.sealMeta?.crossPage ? ' · 含骑缝' : ''}`
                          : `${l.qty}${l.itemUnit}${l.remainingQty > 0 ? `（未还 ${l.remainingQty}）` : ''}`}
                      </td>
                      <td className="small">
                        {l.fileId ? (
                          <button className="link small" onClick={() => onSelectFile(l.fileId!)} data-testid="seal-log-file-link">{l.fileName}</button>
                        ) : l.fileName ? (
                          <span className="muted">{l.fileName}（已移出索引）</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        {l.remainingQty > 0 && (
                          <button className="btn btn-xs btn-primary" onClick={() => setReturnTarget(l)}>归还</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : tab === 'items' ? (
        <div className="v5-admin-section" data-testid="admin-items-pane">
          <div className="v5-admin-toolbar">
            <input className="input input-sm" value={itemQ} onChange={(e) => setItemQ(e.target.value)} placeholder={bi('搜编号、名称、规格、位置、供应商…', 'Search code, name, spec, location, supplier…')} data-testid="admin-item-q" />
            <select className="input input-sm" value={itemCat} onChange={(e) => setItemCat(e.target.value)}>
              <option value="">{bi('全部分类', 'All Categories')}</option>
              {ADMIN_ITEM_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <select className="input input-sm" value={itemMode} onChange={(e) => setItemMode(e.target.value)}>
              <option value="">{bi('全部类型', 'All Modes')}</option>
              <option value="reusable">{bi('可借还资产', 'Reusable Loan')}</option>
              <option value="consumable">{bi('消耗领用物料', 'Consumable')}</option>
            </select>
            <label className="checkbox small">
              <input type="checkbox" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} />
              {bi('仅看库存预警', 'Low Stock Only')}
            </label>
            <div className="spacer" />
            <button className="btn btn-sm" onClick={() => void exportCsv('items')} data-testid="admin-items-csv-export">
              <Icon name="file" size={14} /> {bi('导出 CSV', 'Export CSV')}
            </button>
            <button className="btn btn-sm" onClick={() => setBatchCheckoutOpen(true)} data-testid="admin-batch-checkout">
              <Icon name="layers" size={14} /> {bi('批量打包借出', 'Batch Checkout')}
            </button>
            <button
              className="btn btn-primary"
              onClick={() => setEditItem({ name: '', category: '工作手机', mode: 'reusable', unit: '台', totalQty: 1, minStock: 0, status: 'normal' })}
              data-testid="admin-item-new"
            >
              <Icon name="plus" size={14} /> 登记物料 / 资产
            </button>
          </div>

          {!items.length ? (
            <div className="empty-state">
              <Icon name="box" size={32} />
              <h3>还没有登记物料或设备</h3>
              <p>可以登记工作手机、拍摄器材、样品展品、宣传折页、印章证照与办公耗材，记录领用、借出归还、盘点核销和补货流水。</p>
              <button className="btn btn-primary" onClick={() => setEditItem({ name: '', category: '工作手机', mode: 'reusable', unit: '台', totalQty: 1, minStock: 0, status: 'normal' })}>
                登记第一件物料
              </button>
            </div>
          ) : (
            <div className="v5-item-list">
              {items.map((it) => (
                <div key={it.id} className={`v5-item-card ${it.lowStock ? 'is-low' : ''}`} data-testid="admin-item-row">
                  <div className="row between center wrap gap">
                    <div className="row gap center wrap">
                      {it.code && <span className="pill mono">{it.code}</span>}
                      <b>{it.name}</b>
                      <span className="pill">{it.category}</span>
                      <span className={`v5-status-pill mode-${it.mode}`}>{it.mode === 'reusable' ? '可借还' : '消耗品'}</span>
                      {it.status !== 'normal' && <span className={`v5-status-pill st-${it.status}`}>{ADMIN_ITEM_STATUS_LABEL[it.status]}</span>}
                      {it.lowStock && <span className="v5-status-pill is-warn">库存低于预警线 ({it.minStock}{it.unit})</span>}
                    </div>
                    <div className="row gap wrap">
                      <button
                        className="btn btn-sm btn-primary"
                        disabled={it.availableQty <= 0 || it.status === 'retired'}
                        onClick={() => setCheckoutTarget(it)}
                        data-testid="admin-item-checkout"
                      >
                        {it.mode === 'reusable' ? '借出登记' : '领用出库'}
                      </button>
                      <button className="btn btn-sm" onClick={() => setRestockTarget(it)} data-testid="admin-item-restock">补货入库</button>
                      <button className="btn btn-sm" onClick={() => setAdjustTarget(it)} data-testid="admin-item-adjust">盘点/核销</button>
                      <button className="btn btn-sm" onClick={() => setEditItem({ ...it })}>编辑</button>
                      <button
                        className="btn btn-sm"
                        onClick={async () => {
                          if (!await confirmDialog('删除物料台账', `确认删除「${it.name}」及其所有领用流水？`, '删除', true)) return;
                          await attempt(() => api.adminDeleteItem(it.id), '已删除物料');
                          await refreshAfterMutation();
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                  <div className="v5-item-meta">
                    <span>库存：<b>{it.availableQty}</b> / {it.totalQty} {it.unit}{it.openLoanQty > 0 ? `（借出未还 ${it.openLoanQty}${it.unit}）` : ''}</span>
                    {it.spec && <span>规格：<b>{it.spec}</b></span>}
                    {it.location && <span>存放点：<b>{it.location}</b></span>}
                    {it.custodian && <span>默认保管人：<b>{it.custodian}</b></span>}
                    {renderExpireMeta(it)}
                    {it.supplier && <span>供应商：<b>{it.supplier}</b></span>}
                    {it.unitPrice && <span>单价/MOQ：<b>{it.unitPrice}</b></span>}
                    {it.linkedPhones.map((ph) => (
                      <span key={ph.id} className="v5-device-chip" onClick={() => setTab('phones')} style={{ cursor: 'pointer' }}>
                        <Icon name="phone" size={12} /> 绑定手机号：{ph.phoneNumber}{ph.label ? `（${ph.label}）` : ''}
                      </span>
                    ))}
                    {it.fileId && <button className="link small" onClick={() => onSelectFile(it.fileId!)}>关联文件：{it.fileName}</button>}
                  </div>
                  {it.note && <div className="muted small">{it.note}</div>}
                </div>
              ))}
            </div>
          )}

          <div className="v5-admin-logs-panel">
            <div className="row between center wrap gap">
              <h3>领用 / 借还 / 盘点 / 用印全流水</h3>
              <div className="row center gap wrap">
                <input
                  className="input input-sm"
                  style={{ width: 210 }}
                  value={logQ}
                  onChange={(e) => setLogQ(e.target.value)}
                  placeholder={bi('搜客户 / 快递单号 / 经办人…', 'Search party, tracking, person…')}
                  data-testid="admin-log-q"
                />
                <label className="checkbox small">
                  <input type="checkbox" checked={onlySamples} onChange={(e) => setOnlySamples(e.target.checked)} data-testid="admin-only-samples" />
                  仅看寄样/外部往来
                </label>
                <label className="checkbox small">
                  <input type="checkbox" checked={onlyOpenLoans} onChange={(e) => setOnlyOpenLoans(e.target.checked)} data-testid="admin-only-open-loans" />
                  仅看待归还借用
                </label>
              </div>
            </div>
            {!logs.length ? (
              <div className="muted small" style={{ padding: '8px 0' }}>暂无登记流水。</div>
            ) : (
              <table className="table v5-admin-log-table" data-testid="admin-log-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>动作</th>
                    <th>物料</th>
                    <th>数量</th>
                    <th>经办/领用人</th>
                    <th>用途 / 对方 / 快递</th>
                    <th>状态 / 留档文件</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {logs.map((l) => (
                    <tr key={l.id} data-testid="admin-log-row">
                      <td className="mono small muted">{fmtDate(l.createdAt, true)}</td>
                      <td>
                        <span className={`v5-status-pill log-${l.action}`}>
                          {formatAdminLogAction(l.action, l.itemMode, l.sealMeta?.mode)}
                        </span>
                      </td>
                      <td>
                        <b>{l.itemName}</b>
                        {l.batchId && <span className="pill mono" style={{ marginLeft: 4 }}>批 {l.batchId.slice(0, 8)}</span>}
                      </td>
                      <td className="mono">{l.qty} {l.itemUnit}</td>
                      <td>{l.person}</td>
                      <td className="small muted">
                        {[l.department, l.purpose, l.counterparty ? `对象:${l.counterparty}` : '', l.trackingNo ? `快递:${l.trackingNo}` : ''].filter(Boolean).join(' · ') || '—'}
                      </td>
                      <td className="small">
                        {l.action === 'checkout' && l.itemMode === 'reusable' ? (
                          l.remainingQty > 0 ? (
                            <span className="v5-loan-open">未还 {l.remainingQty}{l.itemUnit}{l.dueDate ? ` · 应还 ${l.dueDate}` : ''}</span>
                          ) : (
                            <span className="muted">已全部归还/平账</span>
                          )
                        ) : (
                          <span className="muted">{l.note || '—'}</span>
                        )}
                        {l.action === 'checkout' && (l.sampleStatus || l.counterparty || l.trackingNo) && (
                          <span className="row center gap" style={{ display: 'inline-flex', marginLeft: 6 }}>
                            <select
                              className="input input-xs"
                              value={l.sampleStatus}
                              onChange={async (e) => {
                                await attempt(() => api.adminUpdateSample(l.id, { sampleStatus: e.target.value as SampleStatus }), '已更新寄样状态');
                                await refreshAfterMutation();
                              }}
                              data-testid="admin-log-sample-status"
                            >
                              {(Object.keys(SAMPLE_STATUS_LABEL) as SampleStatus[]).map((k) => (
                                <option key={k || 'none'} value={k}>{SAMPLE_STATUS_LABEL[k]}</option>
                              ))}
                            </select>
                            {l.followUpDate && <span className="v5-status-pill">跟进 {l.followUpDate}</span>}
                          </span>
                        )}
                        {l.fileId && (
                          <>
                            {' · '}
                            <button className="link small" onClick={() => onSelectFile(l.fileId!)}>{l.fileName}</button>
                          </>
                        )}
                      </td>
                      <td className="row gap">
                        {l.remainingQty > 0 && (
                          <>
                            <button className="btn btn-xs btn-primary" onClick={() => setReturnTarget(l)} data-testid="admin-loan-return">
                              归还
                            </button>
                            {l.batchId && (
                              <button className="btn btn-xs" onClick={() => void batchReturnAll(l.batchId)} data-testid="admin-batch-return">
                                整批还
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : tab === 'counterparties' ? (
        <div className="v5-admin-section" data-testid="admin-counterparties-pane">
          <div className="v5-admin-toolbar">
            <input
              className="input input-sm"
              value={cpQ}
              onChange={(e) => setCpQ(e.target.value)}
              placeholder={bi('搜客户 / 达人名称、快递单号、物料、印章…', 'Search customer, creator, tracking no, item…')}
              data-testid="admin-cp-q"
            />
            <span className="pill">{bi(`共 ${dossiers.length} 个往来档案`, `${dossiers.length} dossier(s)`)}</span>
            <div className="spacer" />
            <span className="muted small">{bi('按对方单位/达人自动归集寄样、用印、文件与社媒排期', 'Aggregates sample dispatches, seals, indexed files & social schedules')}</span>
          </div>

          {!dossiers.length ? (
            <div className="empty-state">
              <Icon name="clipboard" size={32} />
              <h3>{bi('暂无外部客户 / 达人往来记录', 'No External Counterparty Records')}</h3>
              <p>{bi('在“物料借还/领用”或“公章用印”登记时填写“外部收件方 / 对方单位”，这里会自动汇总该对象的全部寄样进度、快递单号、盖章底单与关联文件。', 'Fill in Counterparty / External Recipient during item checkout or seal stamping to track sample status, seal history, linked files, and social schedules in one place.')}</p>
            </div>
          ) : (
            <div className="v5-cp-list">
              {dossiers.map((d) => (
                <div key={d.name} className="v5-cp-card" data-testid="admin-cp-card">
                  <div className="v5-cp-head">
                    <div className="row center gap wrap">
                      <b>{d.name}</b>
                      {d.activeSampleCount > 0 && <span className="v5-status-pill is-warn">{d.activeSampleCount} 笔跟进中</span>}
                      <span className="muted small">
                        寄样/领用 {d.sampleLogs.length} · 用印 {d.sealLogs.length} · 关联文件 {d.files.length} · 社媒排期 {d.publishRecords.length}
                      </span>
                    </div>
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() =>
                        setPublishDraft({
                          fileId: d.files[0]?.id ?? null,
                          fileName: d.files[0]?.name ?? '',
                          platform: state.platforms[0] ?? 'TikTok',
                          status: '待剪',
                          date: '',
                          note: `客户/达人：${d.name}`,
                        })
                      }
                      data-testid="admin-cp-to-social"
                    >
                      <Icon name="share" size={13} /> {bi('转建社媒排期', 'Create Social Plan')}
                    </button>
                  </div>

                  {d.sampleLogs.length > 0 && (
                    <div className="v5-cp-section">
                      <span className="small muted">寄样 / 物料往来</span>
                      <div className="v5-cp-rows">
                        {d.sampleLogs.map((l) => (
                          <div key={l.id} className="v5-cp-row">
                            <span>
                              <b>{l.itemName}</b> × {l.qty}{l.itemUnit}
                              {l.trackingNo && <span className="pill mono" style={{ marginLeft: 6 }}>单号 {l.trackingNo}</span>}
                              {l.purpose && <span className="muted small"> · {l.purpose}</span>}
                            </span>
                            <div className="row center gap wrap">
                              <select
                                className="input input-xs"
                                value={l.sampleStatus}
                                onChange={async (e) => {
                                  await attempt(() => api.adminUpdateSample(l.id, { sampleStatus: e.target.value as SampleStatus }), '已更新寄样状态');
                                  await refreshAfterMutation();
                                }}
                                data-testid="admin-cp-sample-status"
                              >
                                {(Object.keys(SAMPLE_STATUS_LABEL) as SampleStatus[]).map((k) => (
                                  <option key={k || 'none'} value={k}>{SAMPLE_STATUS_LABEL[k]}</option>
                                ))}
                              </select>
                              <input
                                className="input input-xs"
                                type="date"
                                value={l.followUpDate}
                                title="寄样跟进 / 催片提醒日"
                                onChange={async (e) => {
                                  await attempt(() => api.adminUpdateSample(l.id, { followUpDate: e.target.value }), '已更新跟进日');
                                  await refreshAfterMutation();
                                }}
                                data-testid="admin-cp-followup"
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {d.sealLogs.length > 0 && (
                    <div className="v5-cp-section">
                      <span className="small muted">用印记录</span>
                      <div className="row gap wrap">
                        {d.sealLogs.map((s) => (
                          <span key={s.id} className="pill">
                            {[s.itemName, ...(s.sealMeta?.extraSeals ?? []).map((x) => x.name)].join(' + ')}
                            {s.purpose ? ` · ${s.purpose}` : ''}
                            {s.sealMeta?.auditCode ? ` · ${s.sealMeta.auditCode}` : ''}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {d.files.length > 0 && (
                    <div className="v5-cp-section">
                      <span className="small muted">关联文件</span>
                      <div className="row gap wrap">
                        {d.files.map((f) => (
                          <button key={f.id} className="link small" onClick={() => onSelectFile(f.id)}>{f.name}</button>
                        ))}
                      </div>
                    </div>
                  )}

                  {d.publishRecords.length > 0 && (
                    <div className="v5-cp-section">
                      <div className="row between center">
                        <span className="small muted">关联社媒排期</span>
                        <button className="link small" onClick={onOpenSocial}>{bi('前往社媒看板', 'Open Social Board')}</button>
                      </div>
                      <div className="row gap wrap">
                        {d.publishRecords.map((p) => (
                          <span key={p.id} className="pill">
                            【{p.platform}】{p.account || p.brand || '未指定账号'} · {p.status}{p.date ? ` · ${p.date}` : ''}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="v5-admin-section" data-testid="admin-handover-pane">
          <div className="v5-admin-toolbar">
            <input
              className="input input-sm"
              value={person}
              onChange={(e) => setPerson(e.target.value)}
              placeholder={bi('输入或点击人员姓名查看名下物料与社媒账号…', 'Type or pick a teammate to build their handover list…')}
              data-testid="admin-handover-person"
            />
            <div className="row gap wrap">
              {people.map((p) => (
                <button key={p} className={`btn btn-sm ${person === p ? 'btn-primary' : ''}`} onClick={() => setPerson(p)} data-testid="admin-handover-chip">
                  {p}
                </button>
              ))}
            </div>
            <div className="spacer" />
            {handover && (
              <button
                className="btn btn-primary"
                onClick={() => attempt(async () => { await api.copyText(handover.markdown); }, bi('已复制 Markdown 交接清单', 'Copied handover Markdown'))}
                data-testid="admin-handover-copy"
              >
                <Icon name="copy" size={14} /> {bi('复制 Markdown 交接单', 'Copy Markdown Handover')}
              </button>
            )}
          </div>

          {!person.trim() ? (
            <div className="empty-state">
              <Icon name="clipboard" size={32} />
              <h3>{bi('选择一位同事生成交接清单', 'Select a Person for Handover')}</h3>
              <p>{bi('汇总此人名下未归还借出物料、保管的工作手机卡、运营社媒账号以及默认保管印章/资产。', 'Aggregates unreturned loans, managed work SIM cards, operated social accounts, and custodian seals/assets.')}</p>
            </div>
          ) : handover && handover.person.toLowerCase() === person.trim().toLowerCase() && (
            <div className="v5-handover-grid">
              <div className="v5-result-panel">
                <div className="row between center">
                  <b>一、未归还借用物料（{handover.openLoans.length} 笔）</b>
                </div>
                {!handover.openLoans.length ? (
                  <p className="muted small">无未归还借用。</p>
                ) : (
                  <div className="v5-handover-list">
                    {handover.openLoans.map((l) => (
                      <div key={l.id} className="row between center v5-handover-item">
                        <span><b>{l.itemName}</b> · 未还 {l.remainingQty}{l.itemUnit}{l.dueDate ? `（应还 ${l.dueDate}）` : ''}</span>
                        <button className="btn btn-xs btn-primary" onClick={() => setReturnTarget(l)}>办理归还</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="v5-result-panel">
                <b>二、保管工作手机号及绑定社媒账号（{handover.phones.length} 张卡）</b>
                {!handover.phones.length ? (
                  <p className="muted small">名下暂无保管的工作手机号。</p>
                ) : (
                  <div className="v5-handover-list">
                    {handover.phones.map((p) => (
                      <div key={p.id} className="v5-handover-phone">
                        <div><b className="mono">{p.phoneNumber}</b> {p.label && <span className="pill">{p.label}</span>} {p.deviceLabel && <span className="muted small">· {p.deviceLabel}</span>}</div>
                        <div className="v5-handover-sub">
                          {p.accounts.length ? p.accounts.map((a) => (
                            <span key={a.id} className="pill">【{a.platform}】{a.accountName}{a.handle ? ` (${a.handle})` : ''}</span>
                          )) : <span className="muted small">暂无挂载社媒账号</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="v5-result-panel">
                <b>三、参与运营的其它社媒账号（{handover.operatedAccounts.length} 个）</b>
                {!handover.operatedAccounts.length ? (
                  <p className="muted small">无。</p>
                ) : (
                  <div className="v5-handover-list">
                    {handover.operatedAccounts.map((a) => (
                      <div key={a.id} className="v5-handover-item">
                        <b>【{a.platform}】{a.accountName}</b> · 绑卡 <span className="mono">{a.phoneNumber}</span>（保管人：{a.phoneHolder || '未填'}）
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="v5-result-panel" data-testid="admin-handover-custodians">
                <b>四、作为默认责任人保管的资产 / 印章（{handover.custodianItems.length} 项）</b>
                {!handover.custodianItems.length ? (
                  <p className="muted small">无默认保管资产。</p>
                ) : (
                  <div className="v5-handover-list">
                    {handover.custodianItems.map((i) => (
                      <div key={i.id} className="v5-handover-item">
                        <b>{i.name}</b>{i.code ? `（${i.code}）` : ''} · {i.category} · 在库 {i.availableQty}/{i.totalQty}{i.unit}{i.location ? ` · 位置：${i.location}` : ''}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="v5-result-panel" style={{ gridColumn: '1 / -1' }}>
                <b>五、Markdown 交接单预览</b>
                <pre className="v5-handover-md" data-testid="admin-handover-preview">{handover.markdown}</pre>
              </div>
            </div>
          )}
        </div>
      )}

      {editPhone && <PhoneModal initial={editPhone} devices={deviceOptions} onClose={() => setEditPhone(null)} onSaved={refreshAfterMutation} />}
      {editSocial && <SocialAccountModal initial={editSocial} platforms={allPlatforms} onClose={() => setEditSocial(null)} onSaved={refreshAfterMutation} />}
      {editItem && <ItemModal initial={editItem} onClose={() => setEditItem(null)} onSaved={refreshAfterMutation} />}
      {checkoutTarget && <CheckoutModal item={checkoutTarget} onClose={() => setCheckoutTarget(null)} onSaved={refreshAfterMutation} />}
      {restockTarget && <RestockModal item={restockTarget} onClose={() => setRestockTarget(null)} onSaved={refreshAfterMutation} />}
      {returnTarget && <ReturnModal log={returnTarget} onClose={() => setReturnTarget(null)} onSaved={refreshAfterMutation} />}
      {adjustTarget && (
        <AdjustModal
          item={adjustTarget}
          openLoans={allLogs.filter((l) => l.itemId === adjustTarget.id && l.action === 'checkout' && l.remainingQty > 0)}
          onClose={() => setAdjustTarget(null)}
          onSaved={refreshAfterMutation}
        />
      )}
      {cabinetSealTarget && <CabinetSealModal seal={cabinetSealTarget} onClose={() => setCabinetSealTarget(null)} onSaved={refreshAfterMutation} />}
      {batchCheckoutOpen && <BatchCheckoutModal items={allItems} onClose={() => setBatchCheckoutOpen(false)} onSaved={refreshAfterMutation} />}
      {publishDraft && <PublishModal state={state} initial={publishDraft} onClose={() => setPublishDraft(null)} onSaved={refreshAfterMutation} />}
    </div>
  );
}
