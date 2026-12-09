import React from 'react';
import type { AppState } from './api';
import { useLocale } from './i18n';
import { Icon } from './ui';

export type WorkbenchTarget =
  | 'projects'
  | 'knowledge'
  | 'worklog'
  | 'admin'
  | 'social'
  | 'reminders'
  | 'rules'
  | 'versions'
  | 'dupes'
  | 'batches'
  | 'vault';

interface WbCard {
  id: WorkbenchTarget | 'seal-studio';
  icon: string;
  title: string;
  desc: string;
  badge?: string;
  warn?: boolean;
  onClick: () => void;
  extra?: React.ReactNode;
}

export function WorkbenchView({
  state,
  onGo,
  onNewProject,
  onOpenSealStudio,
  privacyMode = false,
}: {
  state: AppState;
  onGo: (target: WorkbenchTarget) => void;
  onNewProject: () => void;
  onOpenSealStudio: () => void;
  privacyMode?: boolean;
}) {
  const { bi } = useLocale();
  const kbAttn = (state.kb.attention ?? 0) + (state.kb.drafts ?? 0);
  const adminAlerts =
    (state.admin.openLoanCount ?? 0) +
    (state.admin.lowStockCount ?? 0) +
    (state.admin.expiringSoonCount ?? 0);

  const groups: { id: string; title: string; subtitle: string; cards: WbCard[] }[] = [
    {
      id: 'collab',
      title: bi('知识与协作', 'Knowledge & Collaboration'),
      subtitle: '',
      cards: [
        {
          id: 'projects',
          icon: 'board',
          title: bi('项目看板', 'Project Boards'),
          desc: bi(
            `${state.projects.length} 个项目 · 画布与语义连线`,
            `${state.projects.length} projects · Canvas & links`,
          ),
          badge: state.projects.length ? String(state.projects.length) : undefined,
          onClick: () => onGo('projects'),
          extra: (
            <button
              type="button"
              className="btn btn-xs"
              onClick={(e) => {
                e.stopPropagation();
                onNewProject();
              }}
              data-testid="wb-new-project"
            >
              {bi('+ 新建', '+ New')}
            </button>
          ),
        },
        {
          id: 'knowledge',
          icon: 'book',
          title: bi('知识库', 'Knowledge Base'),
          desc: bi(
            `${state.kb.total} 条知识 · 循证问答与起草`,
            `${state.kb.total} entries · Cited Q&A`,
          ),
          badge: kbAttn > 0 ? bi(`${kbAttn} 待核对`, `${kbAttn} review`) : bi(`${state.kb.total} 条`, `${state.kb.total}`),
          warn: kbAttn > 0,
          onClick: () => onGo('knowledge'),
        },
        {
          id: 'worklog',
          icon: 'clock',
          title: bi('工作日志', 'Work Log'),
          desc: bi('按日时间线 · 一键导出周报', 'Daily timeline · Weekly report'),
          onClick: () => onGo('worklog'),
        },
      ],
    },
    {
      id: 'ops',
      title: bi('行政与运营', 'Admin & Operations'),
      subtitle: '',
      cards: [
        {
          id: 'admin',
          icon: 'box',
          title: bi('行政台账', 'Admin Registry'),
          desc: bi(
            `${state.admin.itemCount} 物料 · ${state.admin.phoneCount} 卡 · ${state.admin.sealCount} 印章`,
            `${state.admin.itemCount} items · ${state.admin.phoneCount} SIMs · ${state.admin.sealCount} seals`,
          ),
          badge: adminAlerts > 0 ? bi(`${adminAlerts} 项预警`, `${adminAlerts} alerts`) : state.admin.sealUsageCount ? bi(`用印 ${state.admin.sealUsageCount}`, `${state.admin.sealUsageCount} seals`) : undefined,
          warn: adminAlerts > 0,
          onClick: () => onGo('admin'),
        },
        {
          id: 'seal-studio',
          icon: 'review',
          title: bi('软件内盖章', 'In-App Seal Studio'),
          desc: bi('PDF / 图片放章与骑缝章', 'Stamp PDFs, images & split seals'),
          badge: state.admin.sealCount ? bi(`${state.admin.sealCount} 枚公章`, `${state.admin.sealCount}`) : undefined,
          onClick: onOpenSealStudio,
        },
        {
          id: 'social',
          icon: 'share',
          title: bi('社媒素材', 'Social Media'),
          desc: bi('素材排期与发布日历', 'Pipeline & publish calendar'),
          onClick: () => onGo('social'),
        },
        {
          id: 'reminders',
          icon: 'bell',
          title: bi('到期提醒', 'Reminders'),
          desc: bi('合同、证照与物料到期预警', 'Contracts, licenses & supply alerts'),
          badge: state.reminderBadge > 0 ? bi(`${state.reminderBadge} 项待处理`, `${state.reminderBadge} due`) : undefined,
          warn: state.reminderBadge > 0,
          onClick: () => onGo('reminders'),
        },
      ],
    },
    {
      id: 'tools',
      title: bi('整理与工具', 'Rules & Utilities'),
      subtitle: '',
      cards: [
        {
          id: 'rules',
          icon: 'wand',
          title: bi('自动规则', 'Auto Rules'),
          desc: bi('按条件自动分类、打标签', 'Auto-categorize & tag by rules'),
          badge: state.queueCount > 0 ? bi(`${state.queueCount} 待整理`, `${state.queueCount} queued`) : undefined,
          warn: state.queueCount > 0,
          onClick: () => onGo('rules'),
        },
        {
          id: 'versions',
          icon: 'layers',
          title: bi('版本建议', 'Version Groups'),
          desc: bi('归并同组多版本文稿', 'Group multi-version drafts'),
          badge: state.counts.proposals > 0 ? bi(`${state.counts.proposals} 组`, `${state.counts.proposals}`) : undefined,
          warn: state.counts.proposals > 0,
          onClick: () => onGo('versions'),
        },
        {
          id: 'dupes',
          icon: 'dup',
          title: bi('查重', 'Duplicates'),
          desc: bi('指纹查重 · 仅提示不删除', 'Hash scan · Never auto-deletes'),
          badge: state.counts.dupes > 0 ? bi(`${state.counts.dupes} 组`, `${state.counts.dupes}`) : undefined,
          onClick: () => onGo('dupes'),
        },
        {
          id: 'batches',
          icon: 'history',
          title: bi('整理记录', 'Organize History'),
          desc: bi('路径对照与整批一键撤销', 'Path diff & one-click undo'),
          onClick: () => onGo('batches'),
        },
        ...(!privacyMode
          ? [
              {
                id: 'vault' as const,
                icon: 'lock',
                title: bi('密码保险箱', 'Password Vault'),
                desc: bi('KeePass 离线加密保管', 'Offline KeePass (.kdbx) vault'),
                badge: state.vault.unlocked ? bi('已解锁', 'Unlocked') : state.vault.exists ? bi('已锁定', 'Locked') : bi('未创建', 'Empty'),
                onClick: () => onGo('vault'),
              },
            ]
          : []),
      ],
    },
  ];

  return (
    <div className="page v5-workbench" data-testid="workbench-page">
      <div className="home-head">
        <div>
          <h2>{bi('工作台总览', 'Workbench Overview')}</h2>
          <p className="muted small">{bi('按场景分组的常用模块', 'Modules grouped by workflow')}</p>
        </div>
      </div>

      {groups.map((g) => (
        <section key={g.id} className="v5-wb-section" data-testid={`wb-group-${g.id}`}>
          <div className="v5-wb-head">
            <h3>{g.title}</h3>
          </div>
          <div className="v5-wb-grid">
            {g.cards.map((c) => (
              <div
                key={c.id}
                role="button"
                tabIndex={0}
                className={`v5-wb-card ${c.warn ? 'has-warn' : ''}`}
                onClick={c.onClick}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    c.onClick();
                  }
                }}
                data-testid={`wb-card-${c.id}`}
              >
                <div className="v5-wb-card-top">
                  <span className="v5-wb-icon">
                    <Icon name={c.icon} size={17} />
                  </span>
                  <b className="v5-wb-title">{c.title}</b>
                  <span className="spacer" />
                  {c.extra}
                  {c.badge && (
                    <span className={`v5-wb-badge ${c.warn ? 'is-warn' : ''}`}>{c.badge}</span>
                  )}
                </div>
                <div className="v5-wb-desc">{c.desc}</div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
