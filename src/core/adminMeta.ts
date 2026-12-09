/** Pure browser-safe constants & labels for Administrative Asset & Phone/Social Registry. */

export type AdminItemMode = 'reusable' | 'consumable';
export type AdminItemStatus = 'normal' | 'repair' | 'retired';
export type AdminLogAction = 'checkout' | 'return' | 'restock' | 'adjust';
export type AdminPhoneStatus = 'active' | 'idle' | 'suspended' | 'canceled';
export type AdminSocialStatus = 'active' | 'warming' | 'limited' | 'banned' | 'handover';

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
