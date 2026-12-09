import React, { useEffect, useState } from 'react';
import type { DailySummary } from '../core/daily';
import { api, daysText, fmtDate, fmtSize, type AppState, type Dashboard, type UnfinishedKind } from './api';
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

export function HomeView({ state, dataVersion, go, onSelect, onOrganizeQueue, onTriage, onNewProject }: {
  state: AppState; dataVersion: number; go: (n: HomeGo) => void; onSelect: (id: number) => void; onOrganizeQueue: () => void; onTriage: () => void; onNewProject?: () => void;
}) {
  const [d, setD] = useState<Dashboard | null>(null);
  const [daily, setDaily] = useState<DailySummary | null>(null);
  useEffect(() => {
    void api.dashboard().then(setD);
    void fetchDailySummary().then(setDaily);
  }, [dataVersion]);
  if (!d) return <div className="page"><div className="muted">加载中…</div></div>;
  const c = d.counts;
  const unfinishedTotal = Object.values(c.unfinished).reduce((a, b) => a + b, 0);
  const dueTotal = daily ? daily.overdueReminders + daily.dueSoonReminders : 0;
  const dueTone = !daily ? 'is-ok' : daily.overdueReminders > 0 ? 'is-danger' : daily.dueSoonReminders > 0 ? 'is-warn' : 'is-ok';
  const driveLabel = daily?.primaryDrive
    ? (daily.primaryDrive.drive.endsWith('\\') ? `${daily.primaryDrive.drive.slice(0, 2)} 盘` : daily.primaryDrive.drive)
    : '';
  const adminOpenLoans = d.admin?.openLoanCount ?? 0;
  const adminLowStock = d.admin?.lowStockCount ?? 0;
  const adminExpiringSoon = d.admin?.expiringSoonCount ?? 0;
  const adminAlertCount = adminOpenLoans + adminLowStock + adminExpiringSoon;
  return (
    <div className="page home" data-testid="home">
      <div className="home-head">
        <div>
          <h2>首页</h2>
          <p className="muted">今天要处理的事都在这里。{state.migratedFrom ? `（资料库已从旧版升级到 v${state.version}，原有数据都保留了，升级前的数据库另存了一份 .bak）` : ''}</p>
        </div>
        <div className="spacer" />
        <button className="btn" onClick={() => go({ kind: 'worklog' })} data-testid="home-worklog"><Icon name="clock" size={15} /> 工作日志</button>
        <button className="btn" onClick={() => go({ kind: 'onboarding' })} data-testid="home-onboarding"><Icon name="wand" size={15} /> 十分钟理好</button>
        {c.inbox > 0 && <button className="btn btn-primary" onClick={onTriage} data-testid="home-triage"><Icon name="inbox" size={15} /> 快速整理收件箱（{c.inbox}）</button>}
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
                <div className="muted small">每日一句话 · <span className="mono">{daily.date}</span></div>
                <div className="v5-daily-sentence" data-testid="daily-sentence">{daily.sentence}</div>
              </div>
            </div>
            <div className="v5-daily-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={(e) => { e.stopPropagation(); go(goForDailyTarget(daily.targetAction)); }}
              >
                去处理
              </button>
            </div>
          </div>
          <div className="v5-daily-stats">
            <button
              type="button"
              className={`v5-daily-stat ${daily.todayNewFiles > 0 ? 'is-info' : 'is-ok'}`}
              onClick={(e) => { e.stopPropagation(); go(daily.inboxCount > 0 ? { kind: 'inbox' } : { kind: 'worklog' }); }}
            >
              今日新进 {daily.todayNewFiles}
            </button>
            <button
              type="button"
              className={`v5-daily-stat ${dueTone}`}
              onClick={(e) => { e.stopPropagation(); go({ kind: 'reminders' }); }}
            >
              到期提醒 {dueTotal}
            </button>
            {daily.primaryDrive && (
              <button
                type="button"
                className={`v5-daily-stat ${daily.primaryDrive.low ? 'is-warn' : 'is-ok'}`}
                onClick={(e) => { e.stopPropagation(); go({ kind: 'all' }); }}
              >
                {driveLabel}剩 {fmtSize(daily.primaryDrive.free)}
              </button>
            )}
            <button
              type="button"
              className={`v5-daily-stat ${daily.backupNeedsAction ? 'is-warn' : 'is-ok'}`}
              onClick={(e) => { e.stopPropagation(); go({ kind: 'settings', tab: 'backup' }); }}
            >
              {daily.backupHint}
            </button>
          </div>
        </div>
      )}
      <div className="dash">
        <div className="dash-card stat" onClick={() => go({ kind: 'inbox' })} data-testid="dash-inbox">
          <div className="dash-label"><Icon name="inbox" size={15} /> 收件箱</div>
          <div className="dash-num">{c.inbox}</div>
          <div className="muted small">新进来、等你确认类别的文件</div>
        </div>
        <div className="dash-card stat">
          <div className="dash-label"><Icon name="check" size={15} /> 未整理完</div>
          <div className="dash-num">{unfinishedTotal}</div>
          <div className="dash-links">
            {(Object.keys(UNFINISHED_LABEL) as UnfinishedKind[]).map((k) => (
              <button key={k} className="link" onClick={() => go({ kind: 'unfinished', value: k })}>{UNFINISHED_LABEL[k]} {c.unfinished[k]}</button>
            ))}
          </div>
        </div>
        <div className="dash-card stat" onClick={() => go({ kind: 'reminders' })} data-testid="dash-reminders">
          <div className="dash-label"><Icon name="bell" size={15} /> 待处理提醒</div>
          <div className={`dash-num ${d.reminderBadge ? 'warn-text' : ''}`} data-testid="dash-reminder-badge">{d.reminderBadge}</div>
          <div className="muted small">到期或进入提醒期、还没点「已处理」的{d.reminderSnoozed ? `；另有 ${d.reminderSnoozed} 项已推迟` : ''}</div>
        </div>
        <div className="dash-card stat" onClick={() => go({ kind: 'social' })}>
          <div className="dash-label"><Icon name="share" size={15} /> 社媒</div>
          <div className="dash-num">{d.publish.待剪 + d.publish.待发}</div>
          <div className="muted small">待剪 {d.publish.待剪} · 待发 {d.publish.待发}</div>
        </div>
        <div className="dash-card stat" onClick={() => go({ kind: 'admin' })} data-testid="dash-admin">
          <div className="dash-label"><Icon name="box" size={15} /> 行政与公章</div>
          <div className={`dash-num ${adminAlertCount > 0 ? 'warn-text' : ''}`}>
            {adminAlertCount > 0 ? adminAlertCount : (d.admin?.itemCount ?? 0)}
          </div>
          <div className="muted small">
            借出未还 {adminOpenLoans} · 低库存 {adminLowStock} · 即将到期 {adminExpiringSoon} · 用印 {d.admin?.sealUsageCount ?? 0} 次
          </div>
        </div>

        <div className="dash-card wide">
          <div className="dash-title"><Icon name="bell" size={15} /> 即将到期{d.reminderTotal > d.reminders.length ? `（${d.reminderTotal}）` : ''} <button className="link" onClick={() => go({ kind: 'reminders' })}>全部提醒</button></div>
          {d.reminders.length === 0 ? <div className="muted small pad-s">60 天内没有要到期的合同、证书或报价。</div> : (
            <div className="rem-mini" data-testid="dash-upcoming">
              {d.reminders.map((r) => (
                <div key={r.key} className={`rem-row st-${r.status}`} onClick={() => r.fileId && onSelect(r.fileId)} data-testid="dash-upcoming-row">
                  <span className="rem-days">{daysText(r.daysLeft)}</span>
                  <span className="rem-title">{r.title}</span>
                  {r.status === 'snoozed' && r.snoozeUntil && <span className="rem-snoozed">已推迟到 {r.snoozeUntil.slice(5)}</span>}
                  <span className="muted small">{r.dueDate}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="dash-card wide">
          <div className="dash-title"><Icon name="board" size={15} /> 项目 {onNewProject && <button className="link" onClick={onNewProject}>+ 新建项目</button>}</div>
          {(d.projects ?? []).length === 0 ? <div className="muted small pad-s">把一个订单、一场展会或一个客户的视频、海报、合同、报价单放到一块画布上，一眼看全。</div> : (
            <div className="rem-mini" data-testid="dash-projects">
              {d.projects.map((p) => (
                <div key={p.id} className="rem-row" onClick={() => go({ kind: 'project', id: p.id })}>
                  <span className="rem-title"><b>{p.name}</b>{p.description ? <span className="muted"> · {p.description}</span> : null}</span>
                  <span className="muted small nowrap">{p.fileCount} 个文件 · {fmtDate(p.updatedAt)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="dash-card wide">
          <div className="dash-title"><Icon name="image" size={15} /> 最近新素材（14 天） <button className="link" onClick={() => go({ kind: 'all' })}>全部文件</button></div>
          {d.recent.length === 0 ? <div className="muted small pad-s">最近两周没有新的视频或图片。</div> : (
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
          <div className="dash-title"><Icon name="drive" size={15} /> 磁盘空间</div>
          {d.drives.length === 0 && <div className="muted small">还没有关联文件夹。</div>}
          {d.drives.map((x) => {
            const used = x.total ? 1 - x.free / x.total : 0;
            return (
              <div key={x.drive} className="drive">
                <div className="drive-name" title={x.drive}>{x.drive}</div>
                <div className={`small ${x.online && x.free < 20 * 1024 ** 3 ? 'warn-text' : 'muted'}`}>{x.online ? `剩余 ${fmtSize(x.free)}，共 ${fmtSize(x.total)}` : '未连接'}</div>
                <div className="bar"><div style={{ width: `${Math.round(used * 100)}%` }} className={used > 0.9 ? 'hot' : ''} /></div>
                <div className="muted small">{x.labels.join('、')}</div>
              </div>
            );
          })}
        </div>

        <div className="dash-card">
          <div className="dash-title"><Icon name="history" size={15} /> 备份</div>
          <div>{d.lastBackup ? <>上次备份：<b>{fmtDate(d.lastBackup, true)}</b></> : <span className="warn-text">还没有备份过</span>}</div>
          <div className="muted small" style={{ margin: '4px 0 8px' }}>每天自动备份一次标签、字段、版本等整理信息（不含原文件）。</div>
          <button className="btn btn-sm" onClick={() => attempt(() => api.backupNow(), '已备份').then(() => api.dashboard().then(setD))}>立即备份</button>
        </div>

        <div className="dash-card">
          <div className="dash-title"><Icon name="scan" size={15} /> 文档文字 / OCR</div>
          {d.content.roots.length === 0 ? <div className="muted small">没有开启。在 设置 → 文件夹 里给文件夹打开「文字搜索」，就能搜 PDF、Word、扫描件里的字。</div> : (
            <>
              <div>已识别 <b>{d.content.indexed}</b> 个文件{d.content.total > d.content.done ? `，排队 ${d.content.total - d.content.done} 个` : ''}</div>
              <div className="bar"><div style={{ width: `${d.content.total ? Math.round((d.content.done / d.content.total) * 100) : 100}%` }} /></div>
              {d.content.current && <div className="muted small">正在处理：{d.content.current}</div>}
            </>
          )}
        </div>

        <div className="dash-card">
          <div className="dash-title"><Icon name="wand" size={15} /> 自动规则 <button className="link" onClick={() => go({ kind: 'rules' })}>管理</button></div>
          <div>{d.rules} 条规则在用</div>
          {d.queue > 0 ? (
            <div style={{ marginTop: 8 }}>
              <div className="warn-text">{d.queue} 个文件等你确认整理（改名/移动）</div>
              <button className="btn btn-sm btn-accent" style={{ marginTop: 6 }} onClick={onOrganizeQueue}>预览并整理</button>
            </div>
          ) : <div className="muted small">规则只改类别、标签、字段和提醒；改名/移动会先排队，由你预览后确认。</div>}
        </div>

        <div className="dash-card stat" onClick={() => go({ kind: 'knowledge' })} data-testid="dash-kb">
          <div className="dash-title"><Icon name="book" size={15} /> 知识库 <button className="link" onClick={(e) => { e.stopPropagation(); go({ kind: 'knowledge', tab: 'ask' }); }}>问答</button></div>
          <div><b>{d.kb.total}</b> 条知识</div>
          {d.kb.stale > 0 ? (
            <div style={{ marginTop: 6 }}>
              <button className="link kb-dash-warn" onClick={(e) => { e.stopPropagation(); go({ kind: 'knowledge', state: 'stale' }); }} data-testid="dash-kb-stale">{d.kb.stale} 条可能过期</button>
              <span className="muted small">出处文件有变化，等你核对</span>
            </div>
          ) : <div className="muted small" style={{ marginTop: 4 }}>{d.kb.total ? '出处文件都没有变化。' : '把「这件事怎么干」记下来，并指明出自哪个文件。'}</div>}
          {d.kb.missing > 0 && <div className="muted small">{d.kb.missing} 条出处缺失</div>}
          {d.kb.drafts > 0 && <div className="small"><button className="link" onClick={(e) => { e.stopPropagation(); go({ kind: 'knowledge', tab: 'drafts' }); }}>{d.kb.drafts} 条草稿待确认</button></div>}
        </div>

        {(d.publish.thisWeek.length > 0 || d.publish.stale.length > 0) && (
          <div className="dash-card wide">
            <div className="dash-title"><Icon name="share" size={15} /> 本周发布计划 <button className="link" onClick={() => go({ kind: 'social' })}>看板</button></div>
            {d.publish.thisWeek.map((p) => (
              <div key={p.id} className="rem-row" onClick={() => p.fileId && onSelect(p.fileId)}>
                <span className="rem-days">{p.date}</span><span className="pill">{p.platform}</span><span className="rem-title">{p.fileName}</span><span className="muted small">{p.status}</span>
              </div>
            ))}
            {d.publish.stale.length > 0 && <div className="muted small" style={{ marginTop: 6 }}>超过两周没发：{d.publish.stale.map((s) => `${s.platform}（上次 ${s.last}）`).join('、')}</div>}
          </div>
        )}
      </div>
    </div>
  );
}
