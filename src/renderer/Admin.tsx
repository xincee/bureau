import React, { useCallback, useEffect, useState } from 'react';
import {
  ADMIN_ITEM_CATEGORIES, ADMIN_ITEM_STATUS_LABEL, ADMIN_PHONE_STATUS_LABEL, ADMIN_SOCIAL_PLATFORMS, ADMIN_SOCIAL_STATUS_LABEL,
  api, fmtDate, today,
  type AdminItem, type AdminItemInput, type AdminItemMode, type AdminItemStatus, type AdminLog,
  type AdminPhone, type AdminPhoneInput, type AdminPhoneStatus,
  type AdminSocialAccount, type AdminSocialAccountInput, type AdminSocialStatus,
  type AppState, type FileRow, type PersonHandover,
} from './api';
import { attempt, confirmDialog, Icon, Modal, toast } from './ui';

type AdminTab = 'phones' | 'items' | 'handover';

export function AdminView({
  state,
  dataVersion,
  onSelectFile,
  onOpenSocial,
  onOpenVault,
  onChanged,
}: {
  state: AppState;
  dataVersion: number;
  onSelectFile: (id: number) => void;
  onOpenSocial: () => void;
  onOpenVault: () => void;
  onChanged: () => void;
}) {
  const [tab, setTab] = useState<AdminTab>('phones');

  // Phones & nested social accounts
  const [phones, setPhones] = useState<AdminPhone[]>([]);
  const [phoneQ, setPhoneQ] = useState('');
  const [phonePlatform, setPhonePlatform] = useState('');
  const [phoneStatus, setPhoneStatus] = useState('');
  const [editPhone, setEditPhone] = useState<AdminPhoneInput | null>(null);
  const [editSocial, setEditSocial] = useState<(AdminSocialAccountInput & { phoneLabel?: string }) | null>(null);

  // Items & checkout/return logs
  const [items, setItems] = useState<AdminItem[]>([]);
  const [logs, setLogs] = useState<AdminLog[]>([]);
  const [itemQ, setItemQ] = useState('');
  const [itemCat, setItemCat] = useState('');
  const [itemMode, setItemMode] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [onlyOpenLoans, setOnlyOpenLoans] = useState(false);
  const [editItem, setEditItem] = useState<AdminItemInput | null>(null);
  const [checkoutTarget, setCheckoutTarget] = useState<AdminItem | null>(null);
  const [restockTarget, setRestockTarget] = useState<AdminItem | null>(null);
  const [returnTarget, setReturnTarget] = useState<AdminLog | null>(null);

  // Handover
  const [people, setPeople] = useState<string[]>([]);
  const [person, setPerson] = useState('');
  const [handover, setHandover] = useState<PersonHandover | null>(null);

  const loadAll = useCallback(async () => {
    const [pList, iList, lList, ppl] = await Promise.all([
      api.adminListPhones({ q: phoneQ, platform: phonePlatform, status: phoneStatus }),
      api.adminListItems({ q: itemQ, category: itemCat, mode: itemMode, onlyLow }),
      api.adminListLogs({ onlyOpenLoans, limit: 200 }),
      api.adminListPeople(),
    ]);
    setPhones(pList);
    setItems(iList);
    setLogs(lList);
    setPeople(ppl);
    if (!person && ppl.length) setPerson(ppl[0]);
  }, [phoneQ, phonePlatform, phoneStatus, itemQ, itemCat, itemMode, onlyLow, onlyOpenLoans, person]);

  useEffect(() => {
    void loadAll();
  }, [dataVersion, phoneQ, phonePlatform, phoneStatus, itemQ, itemCat, itemMode, onlyLow, onlyOpenLoans]);

  useEffect(() => {
    if (tab !== 'handover') return;
    void api.adminPersonHandover(person).then(setHandover);
  }, [tab, person, dataVersion, phones, items, logs]);

  const refreshAfterMutation = async () => {
    await loadAll();
    onChanged();
  };

  const deviceOptions = items.filter((i) => i.mode === 'reusable' && i.status !== 'retired');
  const allPlatforms = [...new Set([...ADMIN_SOCIAL_PLATFORMS, ...state.platforms, ...phones.flatMap((p) => p.accounts.map((a) => a.platform))])];

  return (
    <div className="page v5-admin" data-testid="admin">
      <div className="row between center">
        <div>
          <h2>行政台账</h2>
          <p className="muted">统一登记公司物料资产领用归还，以及每个工作手机号名下绑定的社媒账号矩阵，按人交接一目了然。</p>
        </div>
        <div className="seg seg-text">
          <button className={tab === 'phones' ? 'on' : ''} onClick={() => setTab('phones')} data-testid="admin-tab-phones">
            手机号与社媒矩阵 ({state.admin.phoneCount})
          </button>
          <button className={tab === 'items' ? 'on' : ''} onClick={() => setTab('items')} data-testid="admin-tab-items">
            物料登记与领用 ({state.admin.itemCount})
          </button>
          <button className={tab === 'handover' ? 'on' : ''} onClick={() => setTab('handover')} data-testid="admin-tab-handover">
            按人交接清单
          </button>
        </div>
      </div>

      <div className="v5-admin-kpis">
        <div className="v5-stat-card">
          <span className="muted small">在用工作手机号</span>
          <b data-testid="admin-kpi-phones">{state.admin.phoneCount} 张</b>
        </div>
        <div className="v5-stat-card">
          <span className="muted small">手机号下社媒账号</span>
          <b data-testid="admin-kpi-social">{state.admin.socialCount} 个</b>
        </div>
        <div className="v5-stat-card">
          <span className="muted small">登记物料 / 资产</span>
          <b data-testid="admin-kpi-items">{state.admin.itemCount} 项</b>
        </div>
        <div className={`v5-stat-card ${(state.admin.openLoanCount + state.admin.lowStockCount) > 0 ? 'has-warn' : ''}`}>
          <span className="muted small">待归还借用 / 库存预警</span>
          <b data-testid="admin-kpi-alerts">{state.admin.openLoanCount} 笔借出 · {state.admin.lowStockCount} 项预警</b>
        </div>
      </div>

      {tab === 'phones' ? (
        <div className="v5-admin-section" data-testid="admin-phones-pane">
          <div className="v5-admin-toolbar">
            <input className="input input-sm" value={phoneQ} onChange={(e) => setPhoneQ(e.target.value)} placeholder="搜手机号、别名、保管人、社媒账号或品牌…" data-testid="admin-phone-q" />
            <select className="input input-sm" value={phonePlatform} onChange={(e) => setPhonePlatform(e.target.value)}>
              <option value="">全部社媒平台</option>
              {allPlatforms.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
            <select className="input input-sm" value={phoneStatus} onChange={(e) => setPhoneStatus(e.target.value)}>
              <option value="">全部卡状态</option>
              {(Object.keys(ADMIN_PHONE_STATUS_LABEL) as AdminPhoneStatus[]).map((k) => (
                <option key={k} value={k}>{ADMIN_PHONE_STATUS_LABEL[k]}</option>
              ))}
            </select>
            <div className="spacer" />
            <button
              className="btn btn-primary"
              onClick={() => setEditPhone({ phoneNumber: '', label: '', carrier: '中国移动', region: '中国大陆', status: 'active' })}
              data-testid="admin-phone-new"
            >
              <Icon name="plus" size={14} /> 登记工作手机号
            </button>
          </div>

          {!phones.length ? (
            <div className="empty-state">
              <Icon name="phone" size={32} />
              <h3>还没有登记工作手机号</h3>
              <p>每张工作手机卡下都可以直接挂多个 TikTok / Instagram / 微信 / 小红书 等社媒账号，并关联插卡的实体工作手机。</p>
              <button className="btn btn-primary" onClick={() => setEditPhone({ phoneNumber: '', label: '', carrier: '中国移动', region: '中国大陆', status: 'active' })}>
                登记第一个工作手机号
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
      ) : tab === 'items' ? (
        <div className="v5-admin-section" data-testid="admin-items-pane">
          <div className="v5-admin-toolbar">
            <input className="input input-sm" value={itemQ} onChange={(e) => setItemQ(e.target.value)} placeholder="搜编号、名称、规格、位置、保管人…" data-testid="admin-item-q" />
            <select className="input input-sm" value={itemCat} onChange={(e) => setItemCat(e.target.value)}>
              <option value="">全部分类</option>
              {ADMIN_ITEM_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <select className="input input-sm" value={itemMode} onChange={(e) => setItemMode(e.target.value)}>
              <option value="">全部类型</option>
              <option value="reusable">可借还资产</option>
              <option value="consumable">消耗领用物料</option>
            </select>
            <label className="checkbox small">
              <input type="checkbox" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} />
              仅看库存预警
            </label>
            <div className="spacer" />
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
              <p>可以登记工作手机、拍摄器材、样品展品、宣传折页与办公耗材，记录领用、借出归还和补货流水。</p>
              <button className="btn btn-primary" onClick={() => setEditItem({ name: '', category: '工作手机', mode: 'reusable', unit: '台', totalQty: 1, minStock: 0, status: 'normal' })}>
                登记第一件物料
              </button>
            </div>
          ) : (
            <div className="v5-item-list">
              {items.map((it) => (
                <div key={it.id} className={`v5-item-card ${it.lowStock ? 'is-low' : ''}`} data-testid="admin-item-row">
                  <div className="row between center">
                    <div className="row gap center wrap">
                      {it.code && <span className="pill mono">{it.code}</span>}
                      <b>{it.name}</b>
                      <span className="pill">{it.category}</span>
                      <span className={`v5-status-pill mode-${it.mode}`}>{it.mode === 'reusable' ? '可借还' : '消耗品'}</span>
                      {it.status !== 'normal' && <span className={`v5-status-pill st-${it.status}`}>{ADMIN_ITEM_STATUS_LABEL[it.status]}</span>}
                      {it.lowStock && <span className="v5-status-pill is-warn">库存低于预警线 ({it.minStock}{it.unit})</span>}
                    </div>
                    <div className="row gap">
                      <button
                        className="btn btn-sm btn-primary"
                        disabled={it.availableQty <= 0 || it.status === 'retired'}
                        onClick={() => setCheckoutTarget(it)}
                        data-testid="admin-item-checkout"
                      >
                        {it.mode === 'reusable' ? '借出登记' : '领用出库'}
                      </button>
                      <button className="btn btn-sm" onClick={() => setRestockTarget(it)} data-testid="admin-item-restock">补货入库</button>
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
                    {it.custodian && <span>责任/最近领用人：<b>{it.custodian}</b></span>}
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
            <div className="row between center">
              <h3>领用 / 借还 / 补货流水</h3>
              <label className="checkbox small">
                <input type="checkbox" checked={onlyOpenLoans} onChange={(e) => setOnlyOpenLoans(e.target.checked)} data-testid="admin-only-open-loans" />
                仅看待归还借用
              </label>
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
                    <th>用途 / 部门</th>
                    <th>状态 / 归还</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {logs.map((l) => (
                    <tr key={l.id} data-testid="admin-log-row">
                      <td className="mono small muted">{fmtDate(l.createdAt, true)}</td>
                      <td>
                        <span className={`v5-status-pill log-${l.action}`}>
                          {l.action === 'checkout' ? (l.itemMode === 'reusable' ? '借出' : '领用') : l.action === 'return' ? '归还' : '补货'}
                        </span>
                      </td>
                      <td><b>{l.itemName}</b>{l.itemCode ? <span className="muted small"> · {l.itemCode}</span> : null}</td>
                      <td className="mono">{l.qty} {l.itemUnit}</td>
                      <td>{l.person}</td>
                      <td className="small muted">{[l.department, l.purpose].filter(Boolean).join(' · ') || '—'}</td>
                      <td className="small">
                        {l.action === 'checkout' && l.itemMode === 'reusable' ? (
                          l.remainingQty > 0 ? (
                            <span className="v5-loan-open">未还 {l.remainingQty}{l.itemUnit}{l.dueDate ? ` · 应还 ${l.dueDate}` : ''}</span>
                          ) : (
                            <span className="muted">已全部归还</span>
                          )
                        ) : (
                          <span className="muted">{l.note || '—'}</span>
                        )}
                      </td>
                      <td>
                        {l.remainingQty > 0 && (
                          <button className="btn btn-xs btn-primary" onClick={() => setReturnTarget(l)} data-testid="admin-loan-return">
                            归还
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : (
        <div className="v5-admin-section" data-testid="admin-handover-pane">
          <div className="v5-admin-toolbar">
            <input
              className="input input-sm"
              value={person}
              onChange={(e) => setPerson(e.target.value)}
              placeholder="输入或点击人员姓名查看名下物料与社媒账号…"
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
                onClick={() => attempt(async () => { await api.copyText(handover.markdown); }, '已复制 Markdown 交接清单')}
                data-testid="admin-handover-copy"
              >
                <Icon name="copy" size={14} /> 复制 Markdown 交接单
              </button>
            )}
          </div>

          {!person.trim() ? (
            <div className="empty-state">
              <Icon name="clipboard" size={32} />
              <h3>选择一位同事生成交接清单</h3>
              <p>汇总此人名下未归还的借出物料、保管的工作手机卡以及绑定运营的全部社媒账号。</p>
            </div>
          ) : handover && (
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

              <div className="v5-result-panel">
                <b>四、Markdown 交接单预览</b>
                <pre className="v5-handover-md" data-testid="admin-handover-preview">{handover.markdown}</pre>
              </div>
            </div>
          )}
        </div>
      )}

      {editPhone && (
        <PhoneModal
          initial={editPhone}
          devices={deviceOptions}
          onClose={() => setEditPhone(null)}
          onSaved={refreshAfterMutation}
        />
      )}
      {editSocial && (
        <SocialAccountModal
          initial={editSocial}
          platforms={allPlatforms}
          onClose={() => setEditSocial(null)}
          onSaved={refreshAfterMutation}
        />
      )}
      {editItem && (
        <ItemModal
          initial={editItem}
          onClose={() => setEditItem(null)}
          onSaved={refreshAfterMutation}
        />
      )}
      {checkoutTarget && (
        <CheckoutModal
          item={checkoutTarget}
          onClose={() => setCheckoutTarget(null)}
          onSaved={refreshAfterMutation}
        />
      )}
      {restockTarget && (
        <RestockModal
          item={restockTarget}
          onClose={() => setRestockTarget(null)}
          onSaved={refreshAfterMutation}
        />
      )}
      {returnTarget && (
        <ReturnModal
          log={returnTarget}
          onClose={() => setReturnTarget(null)}
          onSaved={refreshAfterMutation}
        />
      )}
    </div>
  );
}

function FilePickerField({
  fileId,
  fileName,
  onPick,
  placeholder,
}: {
  fileId?: number | null;
  fileName?: string;
  onPick: (f: { id: number | null; name: string }) => void;
  placeholder: string;
}) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<FileRow[]>([]);
  useEffect(() => {
    if (!q.trim()) return setHits([]);
    const t = setTimeout(() => void api.query({ q, limit: 6 }).then(setHits), 200);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="form-row">
      <span>关联凭证文件（可选，如采购单 / 实名协议 / 照片）</span>
      {fileId ? (
        <div className="row gap center">
          <b>{fileName || `文件 #${fileId}`}</b>
          <button className="link small" type="button" onClick={() => onPick({ id: null, name: '' })}>取消关联</button>
        </div>
      ) : (
        <>
          <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} />
          {hits.length > 0 && (
            <div className="hits">
              {hits.map((h) => (
                <div key={h.id} className="hit" onClick={() => { onPick({ id: h.id, name: h.name }); setQ(''); }}>
                  {h.name}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function PhoneModal({
  initial,
  devices,
  onClose,
  onSaved,
}: {
  initial: AdminPhoneInput & { fileName?: string };
  devices: AdminItem[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [p, setP] = useState<AdminPhoneInput & { fileName?: string }>({ ...initial });
  const save = async () => {
    const res = await attempt(() => api.adminSavePhone(p), '已保存手机号');
    if (res) {
      await onSaved();
      onClose();
    }
  };
  return (
    <Modal
      title={<><Icon name="phone" /> {p.id ? '编辑工作手机号' : '登记工作手机号'}</>}
      onClose={onClose}
      width={560}
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={save} data-testid="admin-phone-save">保存</button>
      </>}
    >
      <div className="row gap">
        <label className="form-row grow"><span>手机号码 *</span>
          <input className="input mono" value={p.phoneNumber} onChange={(e) => setP({ ...p, phoneNumber: e.target.value })} placeholder="如 138-0013-8000 或 +1 310..." autoFocus data-testid="phone-number-input" />
        </label>
        <label className="form-row grow"><span>用途标签</span>
          <input className="input" value={p.label ?? ''} onChange={(e) => setP({ ...p, label: e.target.value })} placeholder="如 北美社媒主号 / 国内行政" data-testid="phone-label-input" />
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>运营商</span>
          <input className="input" value={p.carrier ?? ''} onChange={(e) => setP({ ...p, carrier: e.target.value })} placeholder="中国移动 / 联通 / T-Mobile" data-testid="phone-carrier-input" />
        </label>
        <label className="form-row grow"><span>地区 / 国家</span>
          <input className="input" value={p.region ?? ''} onChange={(e) => setP({ ...p, region: e.target.value })} placeholder="中国大陆 / 美国 / 英国" />
        </label>
        <label className="form-row grow"><span>当前状态</span>
          <select className="input" value={p.status ?? 'active'} onChange={(e) => setP({ ...p, status: e.target.value as AdminPhoneStatus })}>
            {(Object.keys(ADMIN_PHONE_STATUS_LABEL) as AdminPhoneStatus[]).map((k) => (
              <option key={k} value={k}>{ADMIN_PHONE_STATUS_LABEL[k]}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>当前保管人</span>
          <input className="input" value={p.holder ?? ''} onChange={(e) => setP({ ...p, holder: e.target.value })} placeholder="谁拿着这张卡" data-testid="phone-holder-input" />
        </label>
        <label className="form-row grow"><span>实名登记人</span>
          <input className="input" value={p.realName ?? ''} onChange={(e) => setP({ ...p, realName: e.target.value })} placeholder="营业厅实名主体" />
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>关联实体工作手机（来自物料台账）</span>
          <select
            className="input"
            value={p.deviceItemId ?? ''}
            onChange={(e) => {
              const id = e.target.value ? Number(e.target.value) : null;
              const dev = devices.find((d) => d.id === id);
              setP({ ...p, deviceItemId: id, deviceLabel: dev ? dev.name : p.deviceLabel });
            }}
            data-testid="phone-device-select"
          >
            <option value="">不从物料台账选 / 手填型号</option>
            {devices.map((d) => <option key={d.id} value={d.id}>{d.code ? `${d.code} · ` : ''}{d.name}</option>)}
          </select>
        </label>
        <label className="form-row grow"><span>续费/年审提醒日期（同步到期提醒）</span>
          <input className="input" type="date" value={p.renewDate ?? ''} onChange={(e) => setP({ ...p, renewDate: e.target.value })} data-testid="phone-renew-input" />
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>套餐资费</span>
          <input className="input" value={p.planInfo ?? ''} onChange={(e) => setP({ ...p, planInfo: e.target.value })} placeholder="如 39元保号 / 国际漫游包" />
        </label>
        {!p.deviceItemId && (
          <label className="form-row grow"><span>所在手机型号（手填）</span>
            <input className="input" value={p.deviceLabel ?? ''} onChange={(e) => setP({ ...p, deviceLabel: e.target.value })} placeholder="如 iPhone 15 #2" />
          </label>
        )}
      </div>
      <FilePickerField fileId={p.fileId} fileName={p.fileName} onPick={(f) => setP({ ...p, fileId: f.id, fileName: f.name })} placeholder="搜素库内办理单/实名图…" />
      <label className="form-row"><span>备注</span>
        <input className="input" value={p.note ?? ''} onChange={(e) => setP({ ...p, note: e.target.value })} placeholder="PIN 码说明、流量限制、漫游注意事项…" />
      </label>
    </Modal>
  );
}

function SocialAccountModal({
  initial,
  platforms,
  onClose,
  onSaved,
}: {
  initial: AdminSocialAccountInput & { phoneLabel?: string };
  platforms: string[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [a, setA] = useState<AdminSocialAccountInput & { phoneLabel?: string }>({ ...initial });
  const save = async () => {
    const res = await attempt(() => api.adminSaveSocialAccount(a), '已保存社媒账号');
    if (res) {
      await onSaved();
      onClose();
    }
  };
  return (
    <Modal
      title={<><Icon name="share" /> {a.id ? '编辑社媒账号' : '绑定社媒账号'} {a.phoneLabel ? `· ${a.phoneLabel}` : ''}</>}
      onClose={onClose}
      width={560}
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={save} data-testid="social-acc-save">保存</button>
      </>}
    >
      <div className="row gap">
        <label className="form-row grow"><span>平台 *</span>
          <input className="input" list="admin-platform-list" value={a.platform} onChange={(e) => setA({ ...a, platform: e.target.value })} data-testid="social-acc-platform" />
          <datalist id="admin-platform-list">{platforms.map((p) => <option key={p} value={p} />)}</datalist>
        </label>
        <label className="form-row grow"><span>账号名称 / 昵称 *</span>
          <input className="input" value={a.accountName} onChange={(e) => setA({ ...a, accountName: e.target.value })} placeholder="如 Rayone Official" autoFocus data-testid="social-acc-name" />
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>Handle / 账号 ID</span>
          <input className="input mono" value={a.handle ?? ''} onChange={(e) => setA({ ...a, handle: e.target.value })} placeholder="@rayonewheels" data-testid="social-acc-handle" />
        </label>
        <label className="form-row grow"><span>所属品牌 / 业务线</span>
          <input className="input" value={a.brand ?? ''} onChange={(e) => setA({ ...a, brand: e.target.value })} placeholder="如 KS ROCK / 自主品牌" data-testid="social-acc-brand" />
        </label>
        <label className="form-row grow"><span>运营状态</span>
          <select className="input" value={a.status ?? 'active'} onChange={(e) => setA({ ...a, status: e.target.value as AdminSocialStatus })}>
            {(Object.keys(ADMIN_SOCIAL_STATUS_LABEL) as AdminSocialStatus[]).map((k) => (
              <option key={k} value={k}>{ADMIN_SOCIAL_STATUS_LABEL[k]}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>日常运营人</span>
          <input className="input" value={a.operator ?? ''} onChange={(e) => setA({ ...a, operator: e.target.value })} placeholder="实际发帖剪辑同事" data-testid="social-acc-operator" />
        </label>
        <label className="form-row grow"><span>绑定恢复邮箱</span>
          <input className="input mono" value={a.boundEmail ?? ''} onChange={(e) => setA({ ...a, boundEmail: e.target.value })} placeholder="ops@example.com" />
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>主页链接</span>
          <input className="input mono" value={a.profileUrl ?? ''} onChange={(e) => setA({ ...a, profileUrl: e.target.value })} placeholder="https://..." />
        </label>
        <label className="form-row grow"><span>粉丝量级</span>
          <input className="input" value={a.followers ?? ''} onChange={(e) => setA({ ...a, followers: e.target.value })} placeholder="如 12.4k" />
        </label>
      </div>
      <label className="form-row"><span>密码保险箱条目名称（不在此处存明文密码）</span>
        <input className="input" value={a.vaultHint ?? ''} onChange={(e) => setA({ ...a, vaultHint: e.target.value })} placeholder="例如：TikTok北美主号，对应保险箱记录名" />
      </label>
      <label className="form-row"><span>备注</span>
        <input className="input" value={a.note ?? ''} onChange={(e) => setA({ ...a, note: e.target.value })} placeholder="养号注意、风控记录、蓝V认证进度…" />
      </label>
    </Modal>
  );
}

function ItemModal({
  initial,
  onClose,
  onSaved,
}: {
  initial: AdminItemInput & { fileName?: string };
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [it, setIt] = useState<AdminItemInput & { fileName?: string }>({ ...initial });
  const save = async () => {
    const res = await attempt(() => api.adminSaveItem(it), '已保存物料/资产');
    if (res) {
      await onSaved();
      onClose();
    }
  };
  return (
    <Modal
      title={<><Icon name="box" /> {it.id ? '编辑物料 / 资产' : '登记物料 / 资产'}</>}
      onClose={onClose}
      width={560}
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={save} data-testid="admin-item-save">保存</button>
      </>}
    >
      <div className="row gap">
        <label className="form-row grow"><span>物料 / 资产名称 *</span>
          <input className="input" value={it.name} onChange={(e) => setIt({ ...it, name: e.target.value })} placeholder="如 iPhone 15 拍摄机 #2 / 轮毂彩页" autoFocus data-testid="item-name-input" />
        </label>
        <label className="form-row"><span>资产编号</span>
          <input className="input mono" value={it.code ?? ''} onChange={(e) => setIt({ ...it, code: e.target.value })} placeholder="XZ-001" style={{ width: 130 }} data-testid="item-code-input" />
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>分类</span>
          <select className="input" value={it.category ?? '办公耗材'} onChange={(e) => setIt({ ...it, category: e.target.value })} data-testid="item-cat-select">
            {ADMIN_ITEM_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="form-row grow"><span>管理方式</span>
          <select className="input" value={it.mode ?? 'reusable'} onChange={(e) => setIt({ ...it, mode: e.target.value as AdminItemMode })} data-testid="item-mode-select">
            <option value="reusable">可借还资产（设备/器材/样品）</option>
            <option value="consumable">消耗品（领完不还）</option>
          </select>
        </label>
        <label className="form-row grow"><span>状态</span>
          <select className="input" value={it.status ?? 'normal'} onChange={(e) => setIt({ ...it, status: e.target.value as AdminItemStatus })}>
            {(Object.keys(ADMIN_ITEM_STATUS_LABEL) as AdminItemStatus[]).map((k) => (
              <option key={k} value={k}>{ADMIN_ITEM_STATUS_LABEL[k]}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>登记总数</span>
          <input className="input mono" type="number" min={0} value={it.totalQty ?? 1} onChange={(e) => setIt({ ...it, totalQty: Number(e.target.value) })} data-testid="item-total-input" />
        </label>
        <label className="form-row grow"><span>单位</span>
          <input className="input" value={it.unit ?? '件'} onChange={(e) => setIt({ ...it, unit: e.target.value })} placeholder="台 / 盒 / 本" data-testid="item-unit-input" />
        </label>
        <label className="form-row grow"><span>低库存预警阈值（0=不提醒）</span>
          <input className="input mono" type="number" min={0} value={it.minStock ?? 0} onChange={(e) => setIt({ ...it, minStock: Number(e.target.value) })} data-testid="item-min-input" />
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>规格型号</span>
          <input className="input" value={it.spec ?? ''} onChange={(e) => setIt({ ...it, spec: e.target.value })} placeholder="如 256G 美版无锁 / 200g 铜版纸" />
        </label>
        <label className="form-row grow"><span>存放位置</span>
          <input className="input" value={it.location ?? ''} onChange={(e) => setIt({ ...it, location: e.target.value })} placeholder="如 行政柜 2 层" />
        </label>
        <label className="form-row grow"><span>默认保管人</span>
          <input className="input" value={it.custodian ?? ''} onChange={(e) => setIt({ ...it, custodian: e.target.value })} placeholder="行政/个人姓名" />
        </label>
      </div>
      <FilePickerField fileId={it.fileId} fileName={it.fileName} onPick={(f) => setIt({ ...it, fileId: f.id, fileName: f.name })} placeholder="搜素库内发票/说明书/实物照片…" />
      <label className="form-row"><span>备注</span>
        <input className="input" value={it.note ?? ''} onChange={(e) => setIt({ ...it, note: e.target.value })} placeholder="采购日期、序列号、注意事项…" />
      </label>
    </Modal>
  );
}

function CheckoutModal({ item, onClose, onSaved }: { item: AdminItem; onClose: () => void; onSaved: () => Promise<void> }) {
  const [qty, setQty] = useState(1);
  const [person, setPerson] = useState('');
  const [department, setDepartment] = useState('');
  const [purpose, setPurpose] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [note, setNote] = useState('');
  const submit = async () => {
    const res = await attempt(
      () => api.adminCheckoutItem({ itemId: item.id, qty, person, department, purpose, dueDate, note }),
      item.mode === 'reusable' ? '已登记借出' : '已登记领用出库',
    );
    if (res) {
      await onSaved();
      onClose();
    }
  };
  return (
    <Modal
      title={`${item.mode === 'reusable' ? '借出登记' : '领用出库'} · ${item.name}`}
      onClose={onClose}
      width={480}
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={submit} data-testid="checkout-submit">确认{item.mode === 'reusable' ? '借出' : '领用'}</button>
      </>}
    >
      <div className="muted small">当前可用库存：<b>{item.availableQty} {item.unit}</b>（总数 {item.totalQty} {item.unit}）</div>
      <div className="row gap">
        <label className="form-row grow"><span>领用 / 借用人 *</span>
          <input className="input" value={person} onChange={(e) => setPerson(e.target.value)} placeholder="员工姓名" autoFocus data-testid="checkout-person" />
        </label>
        <label className="form-row"><span>数量 *</span>
          <input className="input mono" type="number" min={1} max={item.availableQty} value={qty} onChange={(e) => setQty(Number(e.target.value))} style={{ width: 100 }} data-testid="checkout-qty" />
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>部门 / 小组</span>
          <input className="input" value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="如 海外运营组" />
        </label>
        {item.mode === 'reusable' && (
          <label className="form-row grow"><span>预计归还日（同步到期提醒）</span>
            <input className="input" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} min={today()} data-testid="checkout-due" />
          </label>
        )}
      </div>
      <label className="form-row"><span>用途说明</span>
        <input className="input" value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="如 广交会布展 / 运营TikTok矩阵" data-testid="checkout-purpose" />
      </label>
      <label className="form-row"><span>备注</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
    </Modal>
  );
}

function RestockModal({ item, onClose, onSaved }: { item: AdminItem; onClose: () => void; onSaved: () => Promise<void> }) {
  const [qty, setQty] = useState(1);
  const [person, setPerson] = useState('');
  const [note, setNote] = useState('');
  const submit = async () => {
    const res = await attempt(() => api.adminRestockItem(item.id, qty, person, note), '已补货入库');
    if (res) {
      await onSaved();
      onClose();
    }
  };
  return (
    <Modal
      title={`补货入库 · ${item.name}`}
      onClose={onClose}
      width={420}
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={submit} data-testid="restock-submit">确认入库</button>
      </>}
    >
      <div className="row gap">
        <label className="form-row grow"><span>增加数量 ({item.unit}) *</span>
          <input className="input mono" type="number" min={1} value={qty} onChange={(e) => setQty(Number(e.target.value))} autoFocus />
        </label>
        <label className="form-row grow"><span>经办人</span>
          <input className="input" value={person} onChange={(e) => setPerson(e.target.value)} placeholder="如 行政采购" />
        </label>
      </div>
      <label className="form-row"><span>备注</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="供应商 / 采购批次说明" />
      </label>
    </Modal>
  );
}

function ReturnModal({ log, onClose, onSaved }: { log: AdminLog; onClose: () => void; onSaved: () => Promise<void> }) {
  const [qty, setQty] = useState(log.remainingQty);
  const [note, setNote] = useState('');
  const submit = async () => {
    const res = await attempt(() => api.adminReturnLoan(log.id, qty, note), '已办理归还');
    if (res) {
      await onSaved();
      onClose();
    }
  };
  return (
    <Modal
      title={`办理归还 · ${log.itemName}`}
      onClose={onClose}
      width={420}
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={submit} data-testid="return-submit">确认归还</button>
      </>}
    >
      <div className="muted small">借用人：<b>{log.person}</b> · 尚余未还：<b>{log.remainingQty} {log.itemUnit}</b></div>
      <label className="form-row"><span>本次归还数量 ({log.itemUnit}) *</span>
        <input className="input mono" type="number" min={1} max={log.remainingQty} value={qty} onChange={(e) => setQty(Number(e.target.value))} autoFocus data-testid="return-qty" />
      </label>
      <label className="form-row"><span>归还验收备注</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="配件齐全、屏幕完好…" />
      </label>
    </Modal>
  );
}
