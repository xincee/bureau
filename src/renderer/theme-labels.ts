// English sub-labels for headings in the hazard themes. One table instead of touching every heading.
// Keys are the heading's own text (icons, counters in brackets and nested buttons are ignored).

const EXACT: Record<string, string> = {
  // project board / canvas
  看板: 'BOARD',
  项目: 'PROJECTS',
  新建项目: 'NEW PROJECT',
  '导出项目为 Word': 'EXPORT',
  'AI 服务': 'AI SERVICE',
  'API Key': 'CREDENTIAL',
  把这个项目的材料放到画布上: 'EMPTY CANVAS',
  工作日志: 'WORK LOG',
  十分钟理好: 'ONBOARDING',
  // main views
  首页: 'DASHBOARD',
  收件箱: 'INBOX',
  全部文件: 'ALL FILES',
  未分类: 'UNSORTED',
  收藏: 'FAVORITES',
  最近使用: 'RECENT',
  版本建议: 'VERSIONS',
  查重: 'DUPLICATES',
  整理记录: 'HISTORY',
  到期提醒: 'REMINDERS',
  自动规则: 'RULES',
  社媒素材: 'SOCIAL',
  行政台账: 'ADMIN',
  手机号与社媒矩阵: 'PHONES & SOCIAL',
  公章与用印: 'SEALS',
  物料登记与领用: 'SUPPLIES',
  按人交接清单: 'HANDOVER',
  密码保险箱: 'VAULT',
  欢迎使用素库: 'WELCOME',
  '欢迎使用文枢 · Bureau': 'WELCOME',
  收件箱是空的: 'ALL CLEAR',
  // default categories
  原始视频: 'RAW FOOTAGE',
  社媒成品: 'SOCIAL CUTS',
  品牌素材: 'BRAND ASSETS',
  合同单据: 'CONTRACTS',
  工作文件: 'WORK FILES',
  // sidebar sections
  未整理完: 'UNFINISHED',
  工作台: 'WORKBENCH',
  工作台总览: 'WORKBENCH',
  知识与协作: 'KNOWLEDGE',
  行政与运营: 'OPERATIONS',
  整理与工具: 'TOOLS',
  文件分类: 'CATEGORIES',
  文件夹与收藏: 'FOLDERS',
  分类: 'CATEGORIES',
  整理: 'ORGANIZE',
  智能文件夹: 'SMART FOLDERS',
  文件夹: 'FOLDERS',
  // dashboard cards
  待处理提醒: 'ALERTS',
  社媒: 'SOCIAL',
  即将到期: 'EXPIRING',
  最近新素材: 'NEW ASSETS',
  磁盘空间: 'STORAGE',
  备份: 'BACKUP',
  '文档文字 / OCR': 'TEXT INDEX',
  本周发布计划: 'SCHEDULE',
  // dialogs
  设置: 'SETTINGS',
  自动整理: 'ORGANIZE',
  添加文件夹: 'ADD FOLDER',
  修改主密码: 'MASTER KEY',
  新建标签: 'NEW TAG',
  新建字段: 'NEW FIELD',
  关联文件夹: 'ADD FOLDER',
  编辑规则: 'EDIT RULE',
  新建规则: 'NEW RULE',
  发布记录: 'PUBLISH LOG',
  新建发布计划: 'NEW PLAN',
  整理完成: 'DONE',
  已整批撤销: 'UNDONE',
  快速整理模式的字母键: 'HOTKEYS',
  // settings sections
  界面主题: 'THEME',
  界面语言: 'LANGUAGE',
  外观与语言: 'APPEARANCE',
  桌面入口与快捷键: 'DESKTOP ENTRY',
  后续版本计划: 'ROADMAP',
  关联的文件夹: 'FOLDERS',
  自动分类规则: 'AUTO SORT',
  自定义字段: 'FIELDS',
  标签层级与别名: 'TAGS',
  数据存放位置: 'DATA',
  备份与恢复: 'BACKUP',
  开源组件: 'LICENCES',
  // detail panel
  类别: 'CATEGORY',
  标签: 'TAGS',
  字段: 'FIELDS',
  版本历史: 'VERSIONS',
  疑似重复: 'DUPLICATES',
  备注: 'NOTES',
  信息: 'INFO',
  社媒发布: 'PUBLISH',
  文档文字: 'TEXT',
  关联账号: 'ACCOUNTS',
  // vault
  解锁密码库: 'UNLOCK',
  新建密码库: 'NEW VAULT',
  编辑条目: 'EDIT ENTRY',
  新建条目: 'NEW ENTRY',
  // reminders / social
  需要处理: 'ATTENTION',
  以后到期: 'UPCOMING',
  已推迟: 'SNOOZED',
  已处理: 'DONE',
  待剪: 'TO EDIT',
  待发: 'QUEUED',
  已发: 'PUBLISHED',
  // knowledge base
  知识库: 'KNOWLEDGE',
  知识: 'ENTRY',
  知识库还是空的: 'EMPTY',
  新建知识: 'NEW ENTRY',
  编辑知识: 'EDIT ENTRY',
  从此文件新建知识: 'NEW ENTRY',
  '核对草稿，确认后入库': 'REVIEW',
  'AI 起草知识条目': 'AI DRAFT',
  导出岗位手册: 'HANDBOOK',
  删除这条知识: 'DELETE',
  'AI 模型': 'AI MODEL',
  出处: 'SOURCES',
  知识条目: 'ENTRIES',
  文件里的相关段落: 'PASSAGES',
};

/** Headings whose text starts with one of these (longer titles with a name or number after them). */
const PREFIX: [string, string][] = [
  ['问 AI', 'ASK AI'],
  ['未整理完', 'UNFINISHED'],
  ['整理记录', 'HISTORY'],
  ['编辑标签', 'EDIT TAG'],
  ['编辑字段', 'EDIT FIELD'],
  ['命名规则与目录模板', 'NAMING'],
  ['每日自动备份', 'AUTO BACKUP'],
  ['密码保险箱', 'VAULT'],
  ['试运行', 'DRY RUN'],
  ['添加提醒', 'ADD REMINDER'],
  ['填字段', 'FILL FIELDS'],
  ['素库 v', 'ABOUT'],
  ['文枢 · Bureau', 'ABOUT'],
  ['选一段原文', 'PICK TEXT'],
  ['引用它的知识', 'CITED BY'],
];

/** Elements that can carry an English label. */
export const LABEL_SELECTOR = '.title-row h1, .page h2, .project-title, .pb-empty h3, .vault-lock h2, .empty-state h2, .empty-state h3, .triage-empty h2, .modal-title, .side-title, .dash-label, .dash-title, .settings-body h3, .detail h4, .rem-group h3, .entry h3, .result h3, .board-head b, .kb-sub';

/** The element's own words: direct text only, without counters like （3） or (12). */
export function ownText(el: Element): string {
  let s = '';
  for (const n of el.childNodes) if (n.nodeType === 3) s += n.nodeValue ?? '';
  return s.replace(/[（(][^）)]*[）)]/g, '').replace(/\s+/g, ' ').trim();
}

export function labelForText(text: string): string | null {
  if (!text) return null;
  if (EXACT[text]) return EXACT[text];
  for (const [p, en] of PREFIX) if (text.startsWith(p)) return en;
  return null;
}

export function englishLabelFor(el: Element): string | null {
  const hit = labelForText(ownText(el));
  if (hit) return hit;
  // A file view named by the user (smart folder, folder, custom category).
  if (el.matches('.title-row h1')) return 'FILES';
  // A project: its name is the user's. The label sits on the title row, beside the name (which may be cut short).
  if (el.matches('.project-title')) return 'PROJECT';
  // 「引用它的知识 3」 keeps its words and counter in a child element.
  if (el.matches('.detail h4') && !ownText(el)) return labelForText((el.textContent ?? '').replace(/\d+/g, '').trim());
  return null;
}
