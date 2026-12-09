/** Pure browser-safe constants, types & labels for Administrative Asset, E-Seal Stamping & Phone/Social Registry. */

export type AdminItemMode = 'reusable' | 'consumable';
export type AdminItemStatus = 'normal' | 'repair' | 'retired';
export type AdminLogAction = 'checkout' | 'return' | 'restock' | 'adjust' | 'seal';
export type AdminPhoneStatus = 'active' | 'idle' | 'suspended' | 'canceled';
export type AdminSocialStatus = 'active' | 'warming' | 'limited' | 'banned' | 'handover';
export type SealMode = 'digital' | 'cabinet';
export type SampleStatus = '' | 'shipped' | 'delivered' | 'awaiting_content' | 'closed';

export const SAMPLE_STATUS_LABEL: Record<SampleStatus, string> = {
  '': '普通领用',
  shipped: '寄样在途',
  delivered: '对方已签收',
  awaiting_content: '待返图/视频',
  closed: '已完结',
};

export function normalizeSampleStatus(v: unknown): SampleStatus {
  return v === 'shipped' || v === 'delivered' || v === 'awaiting_content' || v === 'closed' ? v : '';
}

export interface SealMeta {
  mode: SealMode;
  approver?: string;
  copies?: number;
  crossPage?: boolean;
  pages?: number[];
  sourceFileId?: number | null;
  sourceFileName?: string;
  outputSha256?: string;
  auditCode?: string;
  watermarkText?: string;
  extraSeals?: { id: number; name: string }[];
}

export const ADMIN_ITEM_CATEGORIES = ['工作手机', '拍摄器材', '展品样品', '宣传物料', '办公设备', '办公耗材', '证件印章', '其他'] as const;
export const ADMIN_SOCIAL_PLATFORMS = ['TikTok', 'Instagram', 'YouTube', 'Facebook', 'X', '小红书', '抖音', '视频号', '微信', 'WhatsApp', 'LinkedIn', '独立站/邮箱'] as const;

export const ADMIN_PHONE_STATUS_LABEL: Record<AdminPhoneStatus, string> = {
  active: '使用中',
  idle: '闲置备用',
  suspended: '停机保号',
  canceled: '已注销',
};

export const ADMIN_SOCIAL_STATUS_LABEL: Record<AdminSocialStatus, string> = {
  active: '正常运营',
  warming: '养号中',
  limited: '限流/风控',
  banned: '已封禁',
  handover: '待交接',
};

export const ADMIN_ITEM_STATUS_LABEL: Record<AdminItemStatus, string> = {
  normal: '正常',
  repair: '维修中',
  retired: '已报废',
};

export const ADMIN_LOG_ACTION_LABEL: Record<AdminLogAction, string> = {
  checkout: '借出',
  return: '归还',
  restock: '补货',
  adjust: '盘点核销',
  seal: '用印',
};

export function formatAdminLogAction(action: AdminLogAction, itemMode?: AdminItemMode, sealMode?: SealMode): string {
  if (action === 'checkout') return itemMode === 'reusable' ? '借出' : '领用';
  if (action === 'return') return '归还';
  if (action === 'restock') return '补货';
  if (action === 'adjust') return '盘点核销';
  if (action === 'seal') return sealMode === 'digital' ? '软件盖章' : '在柜用印';
  return ADMIN_LOG_ACTION_LABEL[action] ?? action;
}
