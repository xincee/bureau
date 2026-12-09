import React, { useEffect, useState } from 'react';
import type { DailySummary } from '../core/daily';
import { api, daysText, fmtDate, fmtSize, type AppState, type Dashboard, type UnfinishedKind } from './api';
import { displayUnfinished, useLocale } from './i18n';
import { Thumb } from './Grid';
import { attempt, Icon } from './ui';

export const UNFINISHED_LABEL: Record<UnfinishedKind, string> = {
  untagged: '没打标签',
  'missing-required': '缺必填字段',
  uncategorized: '没分类',
  'missing-dates': '缺到期日',
};

export type HomeGo =
  | { kind: 'inbox' }
  | { kind: 'unfinished'; value: UnfinishedKind }
  | { kind: 'reminders' }
  | { kind: 'social' }
  | { kind: 'rules' }
  | { kind: 'all' }
  | { kind: 'worklog' }
  | { kind: 'onboarding' }
  | { kind: 'projects' }
  | { kind: 'project'; id: number }
  | { kind: 'admin' }
  | { kind: 'settings'; tab?: 'folders' | 'general' | 'backup' }
  | { kind: 'knowledge'; tab?: 'entries' | 'ask' | 'drafts'; state?: 'stale' };

async function fetchDailySummary(): Promise<DailySummary | null> {
  try {
    const fn = (api as unknown as { dailySummary?: () => Promise<DailySummary> }).dailySummary;
    if (typeof fn === 'function') return await fn();
    return (await window.suku.call('dailySummary')) as DailySummary;
  } catch {
    return null;
  }
}

function goForDailyTarget(target: DailySummary['targetAction']): HomeGo {
  switch (target) {
    case 'reminders': return { kind: 'reminders' };
    case 'inbox': return { kind: 'inbox' };
    case 'backup': return { kind: 'settings', tab: 'backup' };
    case 'worklog': return { kind: 'worklog' };
    default: return { kind: 'all' };
  }
}

function dailySentenceEn(d: DailySummary): string {
  const parts: string[] = [];
  if (d.todayNewFiles > 0) parts.push(`${d.todayNewFiles} new file(s) today`);
  else parts.push('No new files today');
  const due = d.overdueReminders + d.dueSoonReminders;
  if (due > 0) parts.push(`${due} reminder(s) need attention`);
  else if (d.nearestReminder) parts.push(`next expiry: ${d.nearestReminder.title} (${daysText(d.nearestReminder.daysLeft)})`);
  else parts.push('no upcoming expiries');
  if (d.inboxCount > 0) parts.push(`${d.inboxCount} waiting in Inbox`);
  return parts.join('; ') + '.';
}

function dailyBackupEn(d: DailySummary): string {
  if (!d.lastBackupAt) return 'Not backed up yet';
  if (d.backupStaleDays !== null && d.backupStaleDays > 0) return `Backup ${d.backupStaleDays}d ago`;
  return 'Backed up today';
}

export function HomeView({ state, dataVersion, go, onSelect, onOrganizeQueue, onTriage, onNewProject }: {
  state: AppState; dataVersion: number; go: (n: HomeGo) => void; onSelect: (id: number) => void; onOrganizeQueue: () => void; onTriage: () => void; onNewProject?: () => void;
}) {
  const { locale, isEn, bi } = useLocale();
  const [d, setD] = useState<Dashboard | null>(null);
  const [daily, setDaily] = useState<DailySummary | null>(null);
  useEffect(() => {
    void api.dashboard().then(setD);
    void fetchDailySummary().then(setDaily);
  }, [dataVersion]);
  if (!d) return <div className="page"><div className="muted">{bi('加载中…', 'Loading…')}</div></div>;
  const c = d.counts;
  const unfinishedTotal = Object.values(c.unfinished).reduce((a, b) => a + b, 0);
  const dueTotal = daily ? daily.overdueReminders + daily.dueSoonReminders : 0;
  const dueTone = !daily ? 'is-ok' : daily.overdueReminders > 0 ? 'is-danger' : daily.dueSoonReminders > 0 ? 'is-warn' : 'is-ok';
  const driveLabel = daily?.primaryDrive
    ? (daily.primaryDrive.drive.endsWith('\\')
      ? (isEn ? daily.primaryDrive.drive.slice(0, 2) : `${daily.primaryDrive.drive.slice(0, 2)} 盘`)
      : daily.primaryDrive.drive)
    : '';
  const adminOpenLoans = d.admin?.openLoanCount ?? 0;
  const adminLowStock = d.admin?.lowStockCount ?? 0;
  const adminExpiringSoon = d.admin?.expiringSoonCount ?? 0;
  const adminAlertCount = adminOpenLoans + adminLowStock + adminExpiringSoon;
  return (
    <div className="page home" data-testid="home">
      <div className="home-head">
        <div>
          <h2>{bi('首页', 'Dashboard')}</h2>
          {state.migratedFrom && (
            <p className="muted small">
              {bi(
                `已从旧版升级至 v${state.version}，原库已保留（旧库另存 .bak）。`,
                `Upgraded library to v${state.version}; previous DB saved as .bak.`,
              )}
            </p>
          )}
        </div>
        <div className="spacer" />
        <button className="btn" onClick={() => go({ kind: 'worklog' })} data-testid="home-worklog"><Icon name="clock" size={15} /> {bi('工作日志', 'Work Log')}</button>
        <button className="btn" onClick={() => go({ kind: 'onboarding' })} data-testid="home-onboarding"><Icon name="wand" size={15} /> {bi('十分钟理好', 'Quick Setup')}</button>
        {c.inbox > 0 && <button className="btn btn-primary" onClick={onTriage} data-testid="home-triage"><Icon name="inbox" size={15} /> {bi(`整理收件箱 (${c.inbox})`, `Triage Inbox (${c.inbox})`)}</button>}
      </div>
      {daily && (
        <div
          className={`v5-daily-banner ${daily.needsAttention ? 'has-warn' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => go(goForDailyTarget(daily.targetAction))}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(goForDailyTarget(daily.targetAction)); } }}
          data-testid="daily-banner"
        >
          <div className="v5-daily-head">
            <div className="v5-daily-main">
              <span className="v5-daily-icon"><Icon name="bell" size={16} /></span>
              <div>
                <div className="muted small">{bi('每日一句话', 'Daily Brief')} · <span className="mono">{daily.date}</span></div>
                <div className="v5-daily-sentence" data-testid="daily-sentence">{isEn ? dailySentenceEn(daily) : daily.sentence}</div>
              </div>
            </div>
            <div className="v5-daily-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={(e) => { e.stopPropagation(); go(goForDailyTarget(daily.targetAction)); }}
              >
                {bi('去处理', 'Review')}
              </button>
            </div>
          </div>
          <div className="v5-daily-stats">
            <button
              type="button"
              className={`v5-daily-stat ${daily.todayNewFiles > 0 ? 'is-info' : 'is-ok'}`}
              onClick={(e) => { e.stopPropagation(); go(daily.inboxCount > 0 ? { kind: 'inbox' } : { kind: 'worklog' }); }}
            >
              {bi(`今日新进 ${daily.todayNewFiles}`, `New today ${daily.todayNewFiles}`)}
            </button>
            <button
              type="button"
              className={`v5-daily-stat ${dueTone}`}
              onClick={(e) => { e.stopPropagation(); go({ kind: 'reminders' }); }}
            >
              {bi(`到期提醒 ${dueTotal}`, `Due alerts ${dueTotal}`)}
            </button>
            {daily.primaryDrive && (
              <button
                type="button"
                className={`v5-daily-stat ${daily.primaryDrive.low ? 'is-warn' : 'is-ok'}`}
                onClick={(e) => { e.stopPropagation(); go({ kind: 'all' }); }}
              >
                {bi(`${driveLabel}剩 ${fmtSize(daily.primaryDrive.free)}`, `${driveLabel} ${fmtSize(daily.primaryDrive.free)} free`)}
              </button>
            )}
            <button
              type="button"
              className={`v5-daily-stat ${daily.backupNeedsAction ? 'is-warn' : 'is-ok'}`}
              onClick={(e) => { e.stopPropagation(); go({ kind: 'settings', tab: 'backup' }); }}
            >
              {isEn ? dailyBackupEn(daily) : daily.backupHint}
            </button>
          </div>
        </div>
      )}
      <div className="dash-kpis">
        <div className="dash-card stat" onClick={() => go({ kind: 'inbox' })} data-testid="dash-inbox">
          <div className="dash-label"><Icon name="inbox" size={15} /> {bi('收件箱', 'Inbox')}</div>
          <div className="dash-num">{c.inbox}</div>
          <div className="dash-meta">{bi('待确认分类', 'Needs review')}</div>
        </div>
        <div className="dash-card stat">
          <div className="dash-label"><Icon name="check" size={15} /> {bi('未整理完', 'Unfinished')}</div>
          <div className="dash-num">{unfinishedTotal}</div>
          <div className="dash-links">
            {(Object.keys(UNFINISHED_LABEL) as UnfinishedKind[]).map((k) => (
              <button key={k} className="link" onClick={() => go({ kind: 'unfinished', value: k })}>{displayUnfinished(k, locale)} {c.unfinished[k]}</button>
            ))}
          </div>
        </div>
        <div className="dash-card stat" onClick={() => go({ kind: 'reminders' })} data-testid="dash-reminders">
          <div className="dash-label"><Icon name="bell" size={15} /> {bi('待处理提醒', 'Alerts')}</div>
          <div className={`dash-num ${d.reminderBadge ? 'warn-text' : ''}`} data-testid="dash-reminder-badge">{d.reminderBadge}</div>
          <div className="dash-meta">
            {d.reminderSnoozed
              ? bi(`另有 ${d.reminderSnoozed} 项已推迟`, `${d.reminderSnoozed} snoozed`)
              : bi('待处理', 'Pending')}
          </div>
        </div>
        <div className="dash-card stat" onClick={() => go({ kind: 'social' })}>
          <div className="dash-label"><Icon name="share" size={15} /> {bi('社媒', 'Social')}</div>
          <div className="dash-num">{d.publish.待剪 + d.publish.待发}</div>
          <div className="dash-meta">{bi(`待剪 ${d.publish.待剪} · 待发 ${d.publish.待发}`, `Edit ${d.publish.待剪} · Queue ${d.publish.待发}`)}</div>
        </div>
        <div className="dash-card stat" onClick={() => go({ kind: 'admin' })} data-testid="dash-admin">
          <div className="dash-label">
            <Icon name="box" size={15} /> {bi('行政与公章', 'Admin & Seals')}
            <span className="dash-pill">{bi(`用印 ${d.admin?.sealUsageCount ?? 0}`, `${d.admin?.sealUsageCount ?? 0} seals`)}</span>
          </div>
          <div className={`dash-num ${adminAlertCount > 0 ? 'warn-text' : ''}`}>
            {adminAlertCount > 0 ? adminAlertCount : (d.admin?.itemCount ?? 0)}
          </div>
          <div className="dash-meta">
            {bi(
              `借出 ${adminOpenLoans} · 低库 ${adminLowStock} · 即将到期 ${adminExpiringSoon}`,
              `Loan ${adminOpenLoans} · Low ${adminLowStock} · Due ${adminExpiringSoon}`,
            )}
          </div>
        </div>
      </div>

      <div className="dash">
        <div className="dash-card wide">
          <div className="dash-title"><Icon name="bell" size={15} /> {bi('即将到期', 'Expiring Soon')}{d.reminderTotal > d.reminders.length ? ` (${d.reminderTotal})` : ''} <button className="link" onClick={() => go({ kind: 'reminders' })}>{bi('全部提醒', 'View All')}</button></div>
          {d.reminders.length === 0 ? <div className="muted small pad-s">{bi('60 天内无到期项', 'Nothing due within 60 days')}</div> : (
            <div className="rem-mini" data-testid="dash-upcoming">
              {d.reminders.map((r) => (
                <div key={r.key} className={`rem-row st-${r.status}`} onClick={() => r.fileId && onSelect(r.fileId)} data-testid="dash-upcoming-row">
                  <span className="rem-days">{daysText(r.daysLeft)}</span>
                  <span className="rem-title">{r.title}</span>
                  {r.status === 'snoozed' && r.snoozeUntil && <span className="rem-snoozed">{bi(`已推迟到 ${r.snoozeUntil.slice(5)}`, `Snoozed to ${r.snoozeUntil.slice(5)}`)}</span>}
                  <span className="muted small">{r.dueDate}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="dash-card wide">
          <div className="dash-title"><Icon name="board" size={15} /> {bi('项目', 'Projects')} {onNewProject && <button className="link" onClick={onNewProject}>{bi('+ 新建项目', '+ New Project')}</button>}</div>
          {(d.projects ?? []).length === 0 ? <div className="muted small pad-s">{bi('将同项目文件与知识聚于同一画布', 'Group project files & notes on one visual canvas')}</div> : (
            <div className="rem-mini" data-testid="dash-projects">
              {d.projects.map((p) => (
                <div key={p.id} className="rem-row" onClick={() => go({ kind: 'project', id: p.id })}>
                  <span className="rem-title"><b>{p.name}</b>{p.description ? <span className="muted"> · {p.description}</span> : null}</span>
                  <span className="muted small nowrap">{bi(`${p.fileCount} 个文件`, `${p.fileCount} files`)} · {fmtDate(p.updatedAt)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="dash-card wide">
          <div className="dash-title"><Icon name="image" size={15} /> {bi('最近新素材（14 天）', 'Recent Media (14d)')} <button className="link" onClick={() => go({ kind: 'all' })}>{bi('全部文件', 'All Files')}</button></div>
          {d.recent.length === 0 ? <div className="muted small pad-s">{bi('近 14 天无新图片或视频', 'No new images or videos in 14d')}</div> : (
            <div className="recent-strip">
              {d.recent.map((f) => (
                <div key={f.id} className="recent-item" onClick={() => onSelect(f.id)} title={f.name}>
                  <div className="recent-thumb"><Thumb f={f} hover={false} /></div>
                  <div className="recent-name">{f.name}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="dash-card">
          <div className="dash-title"><Icon name="drive" size={15} /> {bi('磁盘空间', 'Storage')}</div>
          {d.drives.length === 0 && <div className="muted small">{bi('暂未关联文件夹', 'No linked folders yet')}</div>}
          {d.drives.map((x) => {
            const used = x.total ? 1 - x.free / x.total : 0;
            return (
              <div key={x.drive} className="drive">
                <div className="drive-name" title={x.drive}>{x.drive}</div>
                <div className={`small ${x.online && x.free < 20 * 1024 ** 3 ? 'warn-text' : 'muted'}`}>{x.online ? bi(`剩 ${fmtSize(x.free)} / ${fmtSize(x.total)}`, `${fmtSize(x.free)} free / ${fmtSize(x.total)}`) : bi('离线', 'Offline')}</div>
                <div className="bar"><div style={{ width: `${Math.round(used * 100)}%` }} className={used > 0.9 ? 'hot' : ''} /></div>
                <div className="muted small">{x.labels.join('、')}</div>
              </div>
            );
          })}
        </div>

        <div className="dash-card">
          <div className="dash-title"><Icon name="history" size={15} /> {bi('备份', 'Backup')}</div>
          <div>{d.lastBackup ? <>{bi('上次：', 'Last: ')}<b>{fmtDate(d.lastBackup, true)}</b></> : <span className="warn-text">{bi('尚未备份', 'No backup yet')}</span>}</div>
          <div className="muted small" style={{ margin: '4px 0 8px' }}>{bi('每日自动备份元数据（不含原文件）', 'Daily metadata backup (excludes originals)')}</div>
          <button className="btn btn-sm" onClick={() => attempt(() => api.backupNow(), bi('已备份', 'Backup saved')).then(() => api.dashboard().then(setD))}>{bi('立即备份', 'Backup Now')}</button>
        </div>

        <div className="dash-card">
          <div className="dash-title"><Icon name="scan" size={15} /> {bi('文档文字 / OCR', 'Document Text / OCR')}</div>
          {d.content.roots.length === 0 ? <div className="muted small">{bi('未开启 · 可在 设置 → 文件夹 启用', 'Off · Enable in Settings → Folders')}</div> : (
            <>
              <div>{bi(<>已识别 <b>{d.content.indexed}</b> 个</>, <>Indexed <b>{d.content.indexed}</b> file(s)</>)}{d.content.total > d.content.done ? bi(` · 排队 ${d.content.total - d.content.done}`, ` · ${d.content.total - d.content.done} queued`) : ''}</div>
              <div className="bar"><div style={{ width: `${d.content.total ? Math.round((d.content.done / d.content.total) * 100) : 100}%` }} /></div>
              {d.content.current && <div className="muted small">{bi(`处理中：${d.content.current}`, `Scanning: ${d.content.current}`)}</div>}
            </>
          )}
        </div>

        <div className="dash-card">
          <div className="dash-title"><Icon name="wand" size={15} /> {bi('自动规则', 'Auto Rules')} <button className="link" onClick={() => go({ kind: 'rules' })}>{bi('管理', 'Manage')}</button></div>
          <div>{bi(`${d.rules} 条生效中`, `${d.rules} active`)}</div>
          {d.queue > 0 ? (
            <div style={{ marginTop: 8 }}>
              <div className="warn-text">{bi(`${d.queue} 个待确认整理`, `${d.queue} queued for review`)}</div>
              <button className="btn btn-sm btn-accent" style={{ marginTop: 6 }} onClick={onOrganizeQueue}>{bi('预览并整理', 'Preview & Organize')}</button>
            </div>
          ) : <div className="muted small" style={{ marginTop: 4 }}>{bi('自动打标与归类 · 改名需预览确认', 'Auto-sort & tag · Renames previewed')}</div>}
        </div>

        <div className="dash-card stat wide" onClick={() => go({ kind: 'knowledge' })} data-testid="dash-kb">
          <div className="dash-title"><Icon name="book" size={15} /> {bi('知识库', 'Knowledge Base')} <button className="link" onClick={(e) => { e.stopPropagation(); go({ kind: 'knowledge', tab: 'ask' }); }}>{bi('问答', 'Ask')}</button></div>
          <div>{bi(<><b>{d.kb.total}</b> 条知识</>, <><b>{d.kb.total}</b> entries</>)}</div>
          {d.kb.stale > 0 ? (
            <div style={{ marginTop: 6 }}>
              <button className="link kb-dash-warn" onClick={(e) => { e.stopPropagation(); go({ kind: 'knowledge', state: 'stale' }); }} data-testid="dash-kb-stale">{bi(`${d.kb.stale} 条可能过期`, `${d.kb.stale} may be stale`)}</button>
              <span className="muted small"> · {bi('出处有更新', 'source updated')}</span>
            </div>
          ) : <div className="muted small" style={{ marginTop: 4 }}>{d.kb.total ? bi('出处均正常', 'All sources up to date') : bi('记录带出处的操作规范', 'Document cited workflows')}</div>}
          {d.kb.missing > 0 && <div className="muted small">{bi(`${d.kb.missing} 条出处缺失`, `${d.kb.missing} missing source(s)`)}</div>}
          {d.kb.drafts > 0 && <div className="small"><button className="link" onClick={(e) => { e.stopPropagation(); go({ kind: 'knowledge', tab: 'drafts' }); }}>{bi(`${d.kb.drafts} 条草稿待确认`, `${d.kb.drafts} draft(s) pending`)}</button></div>}
        </div>

        {(d.publish.thisWeek.length > 0 || d.publish.stale.length > 0) && (
          <div className="dash-card wide">
            <div className="dash-title"><Icon name="share" size={15} /> {bi('本周发布计划', 'Weekly Schedule')} <button className="link" onClick={() => go({ kind: 'social' })}>{bi('看板', 'Board')}</button></div>
            {d.publish.thisWeek.map((p) => (
              <div key={p.id} className="rem-row" onClick={() => p.fileId && onSelect(p.fileId)}>
                <span className="rem-days">{p.date}</span><span className="pill">{p.platform}</span><span className="rem-title">{p.fileName}</span><span className="muted small">{p.status}</span>
              </div>
            ))}
            {d.publish.stale.length > 0 && <div className="muted small" style={{ marginTop: 6 }}>{bi('超 14 天未发：', 'No posts >14d: ')}{d.publish.stale.map((s) => `${s.platform} (${s.last})`).join(', ')}</div>}
          </div>
        )}
      </div>
    </div>
  );
}
