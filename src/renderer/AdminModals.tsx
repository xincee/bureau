import React, { useEffect, useState } from 'react';
import {
  ADMIN_ITEM_CATEGORIES, ADMIN_ITEM_STATUS_LABEL, ADMIN_PHONE_STATUS_LABEL, ADMIN_SOCIAL_STATUS_LABEL,
  SAMPLE_STATUS_LABEL, api, today,
  type AdminItem, type AdminItemInput, type AdminItemMode, type AdminItemStatus, type AdminLog,
  type AdminPhoneInput, type AdminPhoneStatus, type AdminSocialAccountInput, type AdminSocialStatus,
  type FileRow, type SampleStatus,
} from './api';
import { processSealImage } from './sealCutout';
import { attempt, Icon, Modal, toast } from './ui';

export function FilePickerField({
  label = '关联凭证文件（可选，如采购单 / 实名协议 / 照片）',
  fileId,
  fileName,
  onPick,
  placeholder,
}: {
  label?: string;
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
      <span>{label}</span>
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

export function PhoneModal({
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
      <FilePickerField fileId={p.fileId} fileName={p.fileName} onPick={(f) => setP({ ...p, fileId: f.id, fileName: f.name })} placeholder="搜文枢内办理单/实名图…" />
      <label className="form-row"><span>备注</span>
        <input className="input" value={p.note ?? ''} onChange={(e) => setP({ ...p, note: e.target.value })} placeholder="PIN 码说明、流量限制、漫游注意事项…" />
      </label>
    </Modal>
  );
}

export function SocialAccountModal({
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

export function ItemModal({
  initial,
  onClose,
  onSaved,
}: {
  initial: AdminItemInput & { fileName?: string; hasSealPin?: boolean };
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [it, setIt] = useState<AdminItemInput & { fileName?: string; hasSealPin?: boolean }>({
    sealMm: 42,
    ...initial,
    sealPin: undefined,
  });
  const [rawSealSrc, setRawSealSrc] = useState<string>(initial.sealImage ?? '');
  const [cutout, setCutout] = useState(false);
  const [threshold, setThreshold] = useState(34);
  const [clearPin, setClearPin] = useState(false);

  useEffect(() => {
    if (!rawSealSrc) return;
    let alive = true;
    if (!cutout && rawSealSrc.startsWith('data:image/png;base64,')) {
      setIt((prev) => ({ ...prev, sealImage: rawSealSrc }));
      return;
    }
    void processSealImage(rawSealSrc, { cutout, threshold, enhanceRed: true, trim: true })
      .then((png) => {
        if (alive) setIt((prev) => ({ ...prev, sealImage: png }));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [rawSealSrc, cutout, threshold]);

  const pickSealImg = async () => {
    const picked = await attempt(() => api.adminPickImageFile());
    if (!picked) return;
    const isPng = picked.dataUrl.startsWith('data:image/png;base64,');
    setCutout(!isPng);
    setRawSealSrc(picked.dataUrl);
  };

  const save = async () => {
    const payload: AdminItemInput = {
      ...it,
      sealPin: clearPin ? '' : it.sealPin && it.sealPin.trim() ? it.sealPin.trim() : undefined,
    };
    const res = await attempt(() => api.adminSaveItem(payload), '已保存物料/资产');
    if (res) {
      await onSaved();
      onClose();
    }
  };

  const isSealCat = it.category === '证件印章';

  return (
    <Modal
      title={<><Icon name="box" /> {it.id ? '编辑物料 / 资产' : '登记物料 / 资产'}</>}
      onClose={onClose}
      width={600}
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={save} data-testid="admin-item-save">保存</button>
      </>}
    >
      <div className="row gap">
        <label className="form-row grow"><span>物料 / 资产名称 *</span>
          <input className="input" value={it.name} onChange={(e) => setIt({ ...it, name: e.target.value })} placeholder="如 公司公章 / iPhone 15 / 轮毂彩页" autoFocus data-testid="item-name-input" />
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
            <option value="reusable">可借还资产（设备/印章/样品）</option>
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
          <input className="input" value={it.unit ?? '件'} onChange={(e) => setIt({ ...it, unit: e.target.value })} placeholder="台 / 盒 / 枚" data-testid="item-unit-input" />
        </label>
        <label className="form-row grow"><span>低库存预警阈值（0=不提醒）</span>
          <input className="input mono" type="number" min={0} value={it.minStock ?? 0} onChange={(e) => setIt({ ...it, minStock: Number(e.target.value) })} data-testid="item-min-input" />
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>规格型号</span>
          <input className="input" value={it.spec ?? ''} onChange={(e) => setIt({ ...it, spec: e.target.value })} placeholder="如 256G 美版 / 42mm 铜质" />
        </label>
        <label className="form-row grow"><span>存放位置</span>
          <input className="input" value={it.location ?? ''} onChange={(e) => setIt({ ...it, location: e.target.value })} placeholder="如 保险柜 1 格 / 货架 B2" />
        </label>
        <label className="form-row grow"><span>默认保管人</span>
          <input className="input" value={it.custodian ?? ''} onChange={(e) => setIt({ ...it, custodian: e.target.value })} placeholder="行政/法人/固定保管人" />
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>供应商 / 印刷厂（可选）</span>
          <input className="input" value={it.supplier ?? ''} onChange={(e) => setIt({ ...it, supplier: e.target.value })} placeholder="如 义乌XX印刷厂 / 京东企业购" data-testid="item-supplier-input" />
        </label>
        <label className="form-row grow"><span>参考单价 / 起订量（可选）</span>
          <input className="input" value={it.unitPrice ?? ''} onChange={(e) => setIt({ ...it, unitPrice: e.target.value })} placeholder="如 ¥18/本 · MOQ 500" data-testid="item-price-input" />
        </label>
      </div>
      <label className="form-row"><span>到期 / 年检 / 复审日（营业执照/车检/灭火器）</span>
        <input className="input" type="date" value={it.expireDate ?? ''} onChange={(e) => setIt({ ...it, expireDate: e.target.value })} data-testid="item-expire-date" />
      </label>

      {isSealCat && (
        <div className="v5-seal-config-box">
          <div className="row between center">
            <b>电子印章底图与口令（用于软件内直接盖章）</b>
            <div className="row gap">
              <button type="button" className="btn btn-xs" onClick={pickSealImg} data-testid="item-seal-pick">导入印章图 / 白底拍照</button>
              {it.sealImage && (
                <button type="button" className="btn btn-xs" onClick={() => { setRawSealSrc(''); setIt({ ...it, sealImage: '' }); }}>
                  清空图
                </button>
              )}
            </div>
          </div>
          {rawSealSrc && (
            <div className="v5-cutout-row">
              <div className="v5-cutout-preview">
                <img src={it.sealImage || rawSealSrc} alt="seal-preview" />
              </div>
              <div className="grow" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label className="checkbox small">
                  <input type="checkbox" checked={cutout} onChange={(e) => setCutout(e.target.checked)} data-testid="seal-cutout-toggle" />
                  白底红章自动抠图去背景（如果是现成透明 PNG 可关闭）
                </label>
                {cutout && (
                  <label className="form-row small">
                    <span>去底灵敏度 ({threshold})</span>
                    <input type="range" min={12} max={75} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} />
                  </label>
                )}
              </div>
            </div>
          )}
          <div className="row gap">
            <label className="form-row grow"><span>默认印章直径 (mm)</span>
              <input className="input mono" type="number" min={15} max={120} value={it.sealMm ?? 42} onChange={(e) => setIt({ ...it, sealMm: Number(e.target.value) })} />
            </label>
            <label className="form-row grow"><span>{initial.hasSealPin ? '更新用印口令（留空保持不变）' : '用印口令保护（可选）'}</span>
              <input
                className="input"
                type="password"
                disabled={clearPin}
                value={it.sealPin ?? ''}
                onChange={(e) => setIt({ ...it, sealPin: e.target.value })}
                placeholder={initial.hasSealPin ? '已设口令；输入新值可修改' : '不设则直接用印'}
                data-testid="item-seal-pin"
              />
            </label>
          </div>
          {initial.hasSealPin && (
            <label className="checkbox small">
              <input type="checkbox" checked={clearPin} onChange={(e) => setClearPin(e.target.checked)} />
              清除当前用印口令
            </label>
          )}
        </div>
      )}

      <FilePickerField fileId={it.fileId} fileName={it.fileName} onPick={(f) => setIt({ ...it, fileId: f.id, fileName: f.name })} placeholder="搜文枢内备案回执/发票/设计源文件…" />
      <label className="form-row"><span>备注</span>
        <input className="input" value={it.note ?? ''} onChange={(e) => setIt({ ...it, note: e.target.value })} placeholder="采购日期、序列号、注意事项…" />
      </label>
    </Modal>
  );
}

export function CheckoutModal({ item, onClose, onSaved }: { item: AdminItem; onClose: () => void; onSaved: () => Promise<void> }) {
  const [qty, setQty] = useState(1);
  const [person, setPerson] = useState('');
  const [department, setDepartment] = useState('');
  const [purpose, setPurpose] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [counterparty, setCounterparty] = useState('');
  const [trackingNo, setTrackingNo] = useState('');
  const [sampleStatus, setSampleStatus] = useState<SampleStatus>('');
  const [followUpDate, setFollowUpDate] = useState('');
  const [fileId, setFileId] = useState<number | null>(null);
  const [fileName, setFileName] = useState('');
  const [note, setNote] = useState('');
  const submit = async () => {
    const res = await attempt(
      () => api.adminCheckoutItem({ itemId: item.id, qty, person, department, purpose, dueDate, counterparty, trackingNo, sampleStatus, followUpDate, fileId, note }),
      item.mode === 'reusable' ? '已登记借出' : '已登记领用出库',
    );
    if (res) {
      await onSaved();
      onClose();
    }
  };
  return (
    <Modal
      title={`${item.mode === 'reusable' ? '借出 / 外带登记' : '领用 / 寄样出库'} · ${item.name}`}
      onClose={onClose}
      width={520}
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={submit} data-testid="checkout-submit">确认{item.mode === 'reusable' ? '借出' : '领用'}</button>
      </>}
    >
      <div className="muted small">当前可用库存：<b>{item.availableQty} {item.unit}</b>（总数 {item.totalQty} {item.unit}）</div>
      <div className="row gap">
        <label className="form-row grow"><span>内部领用 / 经办人 *</span>
          <input className="input" value={person} onChange={(e) => setPerson(e.target.value)} placeholder="同事姓名" autoFocus data-testid="checkout-person" />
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
        <input className="input" value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="如 广交会布展 / 达人寄样评测" data-testid="checkout-purpose" />
      </label>
      <div className="row gap">
        <label className="form-row grow"><span>外部收件方 / 达人 / 单位（可选，不污染员工名）</span>
          <input className="input" value={counterparty} onChange={(e) => setCounterparty(e.target.value)} placeholder="外部客户或达人昵称" data-testid="checkout-counterparty" />
        </label>
        <label className="form-row grow"><span>快递单号（可选）</span>
          <input className="input mono" value={trackingNo} onChange={(e) => setTrackingNo(e.target.value)} placeholder="顺丰 / DHL 单号" data-testid="checkout-tracking" />
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>寄样状态（寄样时选填）</span>
          <select className="input" value={sampleStatus} onChange={(e) => setSampleStatus(e.target.value as SampleStatus)} data-testid="checkout-sample-status">
            {(Object.keys(SAMPLE_STATUS_LABEL) as SampleStatus[]).map((k) => (
              <option key={k || 'none'} value={k}>{SAMPLE_STATUS_LABEL[k]}</option>
            ))}
          </select>
        </label>
        <label className="form-row grow"><span>跟进 / 催片提醒日</span>
          <input className="input" type="date" value={followUpDate} onChange={(e) => setFollowUpDate(e.target.value)} data-testid="checkout-followup" />
        </label>
      </div>
      <FilePickerField label="外带审批截图 / 快递面单（可选）" fileId={fileId} fileName={fileName} onPick={(f) => { setFileId(f.id); setFileName(f.name); }} placeholder="搜文枢内快递单/审批图…" />
      <label className="form-row"><span>备注</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
    </Modal>
  );
}

export function RestockModal({ item, onClose, onSaved }: { item: AdminItem; onClose: () => void; onSaved: () => Promise<void> }) {
  const [qty, setQty] = useState(1);
  const [person, setPerson] = useState('');
  const [supplier, setSupplier] = useState(item.supplier || '');
  const [unitPrice, setUnitPrice] = useState(item.unitPrice || '');
  const [fileId, setFileId] = useState<number | null>(null);
  const [fileName, setFileName] = useState('');
  const [note, setNote] = useState('');
  const submit = async () => {
    const res = await attempt(() => api.adminRestockItem(item.id, qty, person, note, { fileId, supplier, unitPrice }), '已补货入库');
    if (res) {
      await onSaved();
      onClose();
    }
  };
  return (
    <Modal
      title={`补货入库 · ${item.name}`}
      onClose={onClose}
      width={460}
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
      <div className="row gap">
        <label className="form-row grow"><span>供应商</span>
          <input className="input" value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="同步更新物料供应商" />
        </label>
        <label className="form-row grow"><span>采购单价</span>
          <input className="input" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} placeholder="如 ¥16/份" />
        </label>
      </div>
      <FilePickerField label="采购清单 / 发票文件（可选）" fileId={fileId} fileName={fileName} onPick={(f) => { setFileId(f.id); setFileName(f.name); }} placeholder="搜文枢内发票/送货单…" />
      <label className="form-row"><span>备注</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="采购批次说明" />
      </label>
    </Modal>
  );
}

export function ReturnModal({ log, onClose, onSaved }: { log: AdminLog; onClose: () => void; onSaved: () => Promise<void> }) {
  const [qty, setQty] = useState(log.remainingQty);
  const [fileId, setFileId] = useState<number | null>(null);
  const [fileName, setFileName] = useState('');
  const [note, setNote] = useState('');
  const submit = async () => {
    const res = await attempt(() => api.adminReturnLoan(log.id, qty, note, { fileId }), '已办理归还');
    if (res) {
      await onSaved();
      onClose();
    }
  };
  return (
    <Modal
      title={`办理归还 · ${log.itemName}`}
      onClose={onClose}
      width={460}
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={submit} data-testid="return-submit">确认归还</button>
      </>}
    >
      <div className="muted small">借用人：<b>{log.person}</b> · 尚余未还：<b>{log.remainingQty} {log.itemUnit}</b></div>
      <label className="form-row"><span>本次归还数量 ({log.itemUnit}) *</span>
        <input className="input mono" type="number" min={1} max={log.remainingQty} value={qty} onChange={(e) => setQty(Number(e.target.value))} autoFocus data-testid="return-qty" />
      </label>
      <FilePickerField label="归还验收图 / 外出用印底单（可选）" fileId={fileId} fileName={fileName} onPick={(f) => { setFileId(f.id); setFileName(f.name); }} placeholder="搜文枢内归还回执…" />
      <label className="form-row"><span>归还验收备注</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="配件齐全、屏幕完好…" />
      </label>
    </Modal>
  );
}

export function AdjustModal({
  item,
  openLoans,
  onClose,
  onSaved,
}: {
  item: AdminItem;
  openLoans: AdminLog[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [mode, setMode] = useState<'set_stock' | 'loss' | 'writeoff_loan'>(openLoans.length ? 'loss' : 'set_stock');
  const [newTotalQty, setNewTotalQty] = useState(item.totalQty);
  const [deltaQty, setDeltaQty] = useState(1);
  const [closeLoanId, setCloseLoanId] = useState<number>(openLoans[0]?.id ?? 0);
  const [person, setPerson] = useState('');
  const [purpose, setPurpose] = useState('');
  const [fileId, setFileId] = useState<number | null>(null);
  const [fileName, setFileName] = useState('');
  const [note, setNote] = useState('');

  const submit = async () => {
    const res = await attempt(
      () =>
        api.adminAdjustItem({
          itemId: item.id,
          mode,
          newTotalQty: mode === 'set_stock' ? newTotalQty : undefined,
          deltaQty: mode !== 'set_stock' ? deltaQty : undefined,
          closeLoanId: mode === 'writeoff_loan' ? closeLoanId : undefined,
          person,
          purpose,
          note,
          fileId,
        }),
      '已完成盘点 / 核销记账',
    );
    if (res) {
      await onSaved();
      onClose();
    }
  };

  return (
    <Modal
      title={<><Icon name="clipboard" /> 盘点 / 报损核销 · {item.name}</>}
      onClose={onClose}
      width={500}
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={submit} data-testid="adjust-submit">确认平账</button>
      </>}
    >
      <div className="muted small">当前台账：在库 <b>{item.availableQty}</b> / 总数 <b>{item.totalQty}</b> {item.unit}{item.openLoanQty > 0 ? `（外借未还 ${item.openLoanQty}${item.unit}）` : ''}</div>
      <label className="form-row"><span>调整方式</span>
        <select className="input" value={mode} onChange={(e) => setMode(e.target.value as any)} data-testid="adjust-mode-select">
          <option value="set_stock">实盘校准总库存（盘盈 / 盘亏 / 核对一致）</option>
          <option value="loss">在库损坏 / 丢卡 / 过期报损核销</option>
          {openLoans.length > 0 && <option value="writeoff_loan">外借转赠 / 现场损毁平账（消掉未还借出）</option>}
        </select>
      </label>
      {mode === 'set_stock' && (
        <label className="form-row"><span>实盘后资产总数 ({item.unit}) *</span>
          <input className="input mono" type="number" min={item.openLoanQty} value={newTotalQty} onChange={(e) => setNewTotalQty(Number(e.target.value))} data-testid="adjust-total-input" />
        </label>
      )}
      {mode === 'loss' && (
        <label className="form-row"><span>报损 / 核销数量 ({item.unit}) *</span>
          <input className="input mono" type="number" min={1} max={Math.max(1, item.availableQty)} value={deltaQty} onChange={(e) => setDeltaQty(Number(e.target.value))} data-testid="adjust-delta-input" />
        </label>
      )}
      {mode === 'writeoff_loan' && (
        <>
          <label className="form-row"><span>选择要核销的外借记录 *</span>
            <select className="input" value={closeLoanId} onChange={(e) => setCloseLoanId(Number(e.target.value))} data-testid="adjust-loan-select">
              {openLoans.map((l) => (
                <option key={l.id} value={l.id}>{l.person} · 未还 {l.remainingQty}{l.itemUnit} ({l.purpose || '借出'})</option>
              ))}
            </select>
          </label>
          <label className="form-row"><span>核销数量 ({item.unit}) *</span>
            <input className="input mono" type="number" min={1} value={deltaQty} onChange={(e) => setDeltaQty(Number(e.target.value))} data-testid="adjust-delta-input" />
          </label>
        </>
      )}
      <div className="row gap">
        <label className="form-row grow"><span>经办盘点人</span>
          <input className="input" value={person} onChange={(e) => setPerson(e.target.value)} placeholder="如 行政盘点" />
        </label>
        <label className="form-row grow"><span>原因说明</span>
          <input className="input" value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="如 展会现场赠客户 / 丢卡注销" data-testid="adjust-purpose-input" />
        </label>
      </div>
      <FilePickerField label="报损拍照 / 盘点表（可选）" fileId={fileId} fileName={fileName} onPick={(f) => { setFileId(f.id); setFileName(f.name); }} placeholder="搜文枢内盘点照片…" />
      <label className="form-row"><span>备注</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
    </Modal>
  );
}

export function CabinetSealModal({ seal, onClose, onSaved }: { seal: AdminItem; onClose: () => void; onSaved: () => Promise<void> }) {
  const [person, setPerson] = useState('');
  const [department, setDepartment] = useState('');
  const [counterparty, setCounterparty] = useState('');
  const [purpose, setPurpose] = useState('');
  const [approver, setApprover] = useState('');
  const [copies, setCopies] = useState(2);
  const [crossPage, setCrossPage] = useState(false);
  const [sealPin, setSealPin] = useState('');
  const [fileId, setFileId] = useState<number | null>(null);
  const [fileName, setFileName] = useState('');
  const [note, setNote] = useState('');

  const submit = async () => {
    const res = await attempt(
      () =>
        api.adminRecordSeal({
          itemId: seal.id,
          mode: 'cabinet',
          person,
          department,
          counterparty,
          purpose,
          approver,
          copies,
          crossPage,
          fileId,
          sealPin: seal.hasSealPin ? sealPin : undefined,
          note,
        }),
      '已记入在柜用印台账',
    );
    if (res) {
      await onSaved();
      onClose();
    }
  };

  return (
    <Modal
      title={<><Icon name="review" /> 在柜用印登记 · {seal.name}</>}
      onClose={onClose}
      width={520}
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={submit} data-testid="cabinet-seal-submit">确认用印</button>
      </>}
    >
      <div className="muted small">登记实体印章在公司内盖章流水（不扣减在库数量，建议同步关联用印后扫描件或骑缝照）。</div>
      <div className="row gap">
        <label className="form-row grow"><span>申请人 *</span>
          <input className="input" value={person} onChange={(e) => setPerson(e.target.value)} placeholder="员工姓名" autoFocus data-testid="cabinet-seal-person" />
        </label>
        <label className="form-row grow"><span>部门</span>
          <input className="input" value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="业务 / 财务 / 采购" />
        </label>
      </div>
      <label className="form-row"><span>对方单位</span>
        <input className="input" value={counterparty} onChange={(e) => setCounterparty(e.target.value)} placeholder="如 XX有限公司" data-testid="cabinet-seal-counterparty" />
      </label>
      <div className="row gap">
        <label className="form-row grow"><span>用印文件与事由 *</span>
          <input className="input" value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="如 年度购销合同" data-testid="cabinet-seal-purpose" />
        </label>
        <label className="form-row"><span>批准人</span>
          <input className="input" value={approver} onChange={(e) => setApprover(e.target.value)} placeholder="审批人" style={{ width: 120 }} data-testid="cabinet-seal-approver" />
        </label>
      </div>
      <div className="row gap center">
        <label className="form-row grow"><span>盖章份数</span>
          <input className="input mono" type="number" min={1} value={copies} onChange={(e) => setCopies(Number(e.target.value))} data-testid="cabinet-seal-copies" />
        </label>
        <label className="checkbox small" style={{ marginTop: 18 }}>
          <input type="checkbox" checked={crossPage} onChange={(e) => setCrossPage(e.target.checked)} data-testid="cabinet-seal-crosspage" />
          已加盖骑缝章
        </label>
      </div>
      {seal.hasSealPin && (
        <label className="form-row"><span>用印口令 *</span>
          <input className="input" type="password" value={sealPin} onChange={(e) => setSealPin(e.target.value)} placeholder="输入该印章保护口令" data-testid="cabinet-seal-pin" />
        </label>
      )}
      <FilePickerField label="用印后合同扫描件 / 审批截图（强烈建议关联）" fileId={fileId} fileName={fileName} onPick={(f) => { setFileId(f.id); setFileName(f.name); }} placeholder="搜文枢内盖章扫描件/审批图…" />
      <label className="form-row"><span>备注</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
    </Modal>
  );
}

export function BatchCheckoutModal({
  items,
  onClose,
  onSaved,
}: {
  items: AdminItem[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const availableItems = items.filter((i) => i.status !== 'retired' && i.availableQty > 0);
  const [selectedQty, setSelectedQty] = useState<Record<number, number>>({});
  const [person, setPerson] = useState('');
  const [department, setDepartment] = useState('');
  const [purpose, setPurpose] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [counterparty, setCounterparty] = useState('');
  const [note, setNote] = useState('');

  const togglePick = (it: AdminItem, checked: boolean) => {
    setSelectedQty((prev) => {
      const next = { ...prev };
      if (checked) next[it.id] = 1;
      else delete next[it.id];
      return next;
    });
  };

  const picks = Object.entries(selectedQty)
    .map(([id, qty]) => ({ itemId: Number(id), qty }))
    .filter((x) => x.qty > 0);

  const submit = async () => {
    if (!picks.length) return toast('请先勾选至少一件要打包领用的物料', 'error');
    const res = await attempt(
      () => api.adminBatchCheckout({ items: picks, person, department, purpose, dueDate, counterparty, note }),
      `已完成 ${picks.length} 项物料批量打包出库`,
    );
    if (res) {
      await onSaved();
      onClose();
    }
  };

  return (
    <Modal
      title={<><Icon name="layers" /> 展会 / 外拍批量打包借出</>}
      onClose={onClose}
      width={620}
      footer={<>
        <span className="muted small">已选 {picks.length} 项物料（将生成同一批号，支持后续整批核对归还）</span>
        <span className="spacer" />
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={submit} data-testid="batch-checkout-submit">确认打包借出</button>
      </>}
    >
      <div className="row gap">
        <label className="form-row grow"><span>领用人 / 带队人 *</span>
          <input className="input" value={person} onChange={(e) => setPerson(e.target.value)} placeholder="员工姓名" autoFocus data-testid="batch-checkout-person" />
        </label>
        <label className="form-row grow"><span>部门 / 活动组</span>
          <input className="input" value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="展会组 / 外拍组" />
        </label>
        <label className="form-row grow"><span>统一预计归还日</span>
          <input className="input" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} min={today()} data-testid="batch-checkout-due" />
        </label>
      </div>
      <div className="row gap">
        <label className="form-row grow"><span>活动 / 用途说明 *</span>
          <input className="input" value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="如 2026 秋季广交会 / 户外轮毂拍摄" data-testid="batch-checkout-purpose" />
        </label>
        <label className="form-row grow"><span>外部接收方（可选）</span>
          <input className="input" value={counterparty} onChange={(e) => setCounterparty(e.target.value)} />
        </label>
      </div>
      <div className="v5-batch-pick-list">
        {!availableItems.length ? (
          <div className="muted small">暂无可领用的在库物料。</div>
        ) : (
          availableItems.map((it) => {
            const checked = selectedQty[it.id] !== undefined;
            return (
              <div key={it.id} className={`v5-batch-pick-row ${checked ? 'is-on' : ''}`} data-testid="batch-pick-row">
                <label className="checkbox grow">
                  <input type="checkbox" checked={checked} onChange={(e) => togglePick(it, e.target.checked)} />
                  <b>{it.name}</b>
                  <span className="pill">{it.category}</span>
                  <span className="muted small">可用 {it.availableQty} {it.unit}</span>
                </label>
                {checked && (
                  <input
                    className="input input-sm mono"
                    type="number"
                    min={1}
                    max={it.availableQty}
                    value={selectedQty[it.id]}
                    onChange={(e) => setSelectedQty((prev) => ({ ...prev, [it.id]: Number(e.target.value) }))}
                    style={{ width: 78 }}
                  />
                )}
              </div>
            );
          })
        )}
      </div>
      <label className="form-row"><span>装箱备注</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="箱号、配件核对说明…" />
      </label>
    </Modal>
  );
}
