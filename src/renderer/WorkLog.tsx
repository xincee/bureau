import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { WorkLogAction, WorkLogRange, WorkLogResult } from '../core/worklog';
import { api, fmtSize, type AppState } from './api';
import { displayCategory, useLocale } from './i18n';
import { attempt, catColor, Icon, toast } from './ui';

const RANGE_OPTIONS: { id: WorkLogRange; zh: string; en: string }[] = [
  { id: 'today', zh: '今天', en: 'Today' },
  { id: 'week', zh: '本周', en: 'This Week' },
  { id: 'month', zh: '本月', en: 'This Month' },
];

const ACTION_TEXT: Record<WorkLogAction, [string, string]> = {
  created: ['新建', 'Created'],
  modified: ['修改', 'Edited'],
  received: ['收到', 'Received'],
};

export function WorkLogView({
  state,
  dataVersion,
  onSelectFile,
  onJumpToFile,
}: {
  state: AppState;
  dataVersion: number;
  onSelectFile?: (id: number) => void;
  onJumpToFile?: (id: number, name: string) => void;
}) {
  const { bi } = useLocale();
  const [range, setRange] = useState<WorkLogRange>('week');
  const [project, setProject] = useState<string>('');
  const [mode, setMode] = useState<'day' | 'project'>('day');
  const [filterText, setFilterText] = useState('');
  const [data, setData] = useState<WorkLogResult | null>(null);
  const [report, setReport] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const opts = { range, project: project || undefined };
      const [res, md] = await Promise.all([api.worklog(opts), api.worklogReport(opts)]);
      setData(res);
      setReport(md);
    } finally {
      setBusy(false);
    }
  }, [range, project, dataVersion]);

  useEffect(() => {
    void load();
  }, [load]);

  const keyword = filterText.trim().toLowerCase();
  const filteredDays = useMemo(() => {
    if (!data) return [];
    if (!keyword) return data.days;
    return data.days
      .map((day) => {
        const projects = day.projects
          .map((p) => {
            const items = p.items.filter(
              (it) =>
                it.name.toLowerCase().includes(keyword) ||
                it.relPath.toLowerCase().includes(keyword) ||
                it.project.toLowerCase().includes(keyword) ||
                (it.category ?? '').toLowerCase().includes(keyword),
            );
            return items.length ? { ...p, items, count: items.length } : null;
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);
        const items = projects.flatMap((p) => p.items);
        return items.length ? { ...day, projects, items, count: items.length } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [data, keyword]);

  const filteredProjects = useMemo(() => {
    if (!data) return [];
    if (!keyword) return data.projects;
    return data.projects
      .map((p) => {
        const items = p.items.filter(
          (it) =>
            it.name.toLowerCase().includes(keyword) ||
            it.relPath.toLowerCase().includes(keyword) ||
            it.project.toLowerCase().includes(keyword) ||
            (it.category ?? '').toLowerCase().includes(keyword),
        );
        return items.length ? { ...p, items, count: items.length } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [data, keyword]);

  const copyReport = async () => {
    const md = report || (await api.worklogReport({ range, project: project || undefined }));
    const ok = await attempt(async () => {
      await api.copyText(md);
      return true;
    });
    if (ok) {
      toast(bi('已复制 Markdown 周报到剪贴板', 'Copied Markdown report to clipboard'), 'ok');
    } else if (navigator.clipboard) {
      await navigator.clipboard.writeText(md);
      toast(bi('已复制 Markdown 周报到剪贴板', 'Copied Markdown report to clipboard'), 'ok');
    }
  };

  const exportReport = async () => {
    const res = await attempt(() => api.exportWorklogReport({ range, project: project || undefined }));
    if (res?.file) {
      toast(bi(`已导出周报：${res.file}`, `Exported report: ${res.file}`), 'ok');
    }
  };

  const exportLabel =
    range === 'week'
      ? bi('导出「本周做了什么」.md', 'Export Weekly Report .md')
      : range === 'today'
        ? bi('导出「今日工作日志」.md', 'Export Today Log .md')
        : bi('导出「本月工作日志」.md', 'Export Monthly Log .md');

  return (
    <div className="page v5-worklog" data-testid="worklog-page">
      <div className="v5-worklog-head">
        <div>
          <h2>{bi('工作日志', 'Work Log')}</h2>
          <p className="muted small">
            {bi('按日与项目聚合动态 · 一键生成周报', 'Daily & project timeline with one-click Markdown reports')}
          </p>
        </div>
        <div className="row gap center">
          <button
            className="btn"
            onClick={() => setShowPreview((v) => !v)}
            data-testid="worklog-preview-toggle"
          >
            <Icon name="file" size={14} /> {showPreview ? bi('收起周报预览', 'Hide Preview') : bi('预览周报', 'Preview Report')}
          </button>
          <button
            className="btn"
            onClick={() => void copyReport()}
            data-testid="worklog-copy"
          >
            <Icon name="copy" size={14} /> {bi('复制周报', 'Copy Report')}
          </button>
          <button
            className="btn btn-primary"
            onClick={() => void exportReport()}
            data-testid="worklog-export"
          >
            <Icon name="open" size={14} /> {exportLabel}
          </button>
        </div>
      </div>

      <div className="v5-worklog-toolbar">
        <div className="seg seg-text" role="group" aria-label={bi('时间范围', 'Time Range')}>
          {RANGE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              className={range === opt.id ? 'on' : ''}
              onClick={() => setRange(opt.id)}
              data-testid={`worklog-range-${opt.id}`}
            >
              {bi(opt.zh, opt.en)}
            </button>
          ))}
        </div>

        <div className="seg seg-text" role="group" aria-label={bi('聚合方式', 'Group By')}>
          <button
            className={mode === 'day' ? 'on' : ''}
            onClick={() => setMode('day')}
            data-testid="worklog-mode-day"
          >
            {bi('按日时间线', 'By Day')}
          </button>
          <button
            className={mode === 'project' ? 'on' : ''}
            onClick={() => setMode('project')}
            data-testid="worklog-mode-project"
          >
            {bi('按项目分组', 'By Project')}
          </button>
        </div>

        <select
          className="input input-sm"
          value={project}
          onChange={(e) => setProject(e.target.value)}
          data-testid="worklog-project-select"
        >
          <option value="">{bi(`全部项目（${data?.availableProjects.length ?? 0}）`, `All Projects (${data?.availableProjects.length ?? 0})`)}</option>
          {(data?.availableProjects ?? []).map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>

        <div className="search v5-worklog-search">
          <Icon name="search" size={14} />
          <input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={bi('筛选文件名、目录或分类…', 'Filter filename, folder, or category…')}
            data-testid="worklog-filter"
          />
          {filterText && (
            <button className="icon-btn" onClick={() => setFilterText('')}>
              <Icon name="x" size={12} />
            </button>
          )}
        </div>

        {data && (
          <span className="muted small mono v5-worklog-span">
            {data.fromDate === data.toDate ? data.fromDate : `${data.fromDate} ~ ${data.toDate}`}
          </span>
        )}
      </div>

      {data && (
        <div className="v5-stat-strip" data-testid="worklog-stats">
          <div className="v5-stat-card">
            <span className="muted small">{bi('总动态文件', 'Total Events')}</span>
            <b className="mono">{data.totalFiles}</b>
          </div>
          <div className="v5-stat-card">
            <span className="muted small">{bi('新建', 'Created')}</span>
            <b className="mono is-created">{data.counts.created}</b>
          </div>
          <div className="v5-stat-card">
            <span className="muted small">{bi('修改', 'Edited')}</span>
            <b className="mono is-modified">{data.counts.modified}</b>
          </div>
          <div className="v5-stat-card">
            <span className="muted small">{bi('收到', 'Received')}</span>
            <b className="mono is-received">{data.counts.received}</b>
          </div>
        </div>
      )}

      {showPreview && (
        <div className="v5-report-preview" data-testid="worklog-report-preview">
          <div className="v5-report-head">
            <b>{bi('Markdown 周报预览', 'Markdown Report Preview')}</b>
            <span className="muted small">{bi('可直接复制到周报、邮件或飞书/钉钉文档', 'Copy straight into weekly reports, email, or docs')}</span>
            <div className="spacer" />
            <button className="btn btn-xs" onClick={() => void copyReport()}>{bi('复制全文', 'Copy All')}</button>
          </div>
          <pre className="v5-report-pre mono">{report}</pre>
        </div>
      )}

      {busy && !data ? (
        <div className="muted pad">{bi('加载工作日志中…', 'Loading work log…')}</div>
      ) : !state.roots.length ? (
        <div className="empty-state">
          <h3>{bi('还没有关联文件夹', 'No Linked Folders')}</h3>
          <p>{bi('关联工作文件夹或完成「首次十分钟理好」向导后，这里会自动记录每天新建、修改和收到的文件。', 'Link a folder to start recording daily created, edited, and received files automatically.')}</p>
        </div>
      ) : mode === 'day' ? (
        filteredDays.length === 0 ? (
          <div className="empty-state" data-testid="worklog-empty">
            <h3>{bi('该范围内暂无文件动态', 'No File Activity in Range')}</h3>
            <p>{bi('可以切换到「本周」或「本月」，或者在文件夹里新建/修改文件后点右上角「扫描」。', 'Try switching to This Week / This Month, or rescan folders after edits.')}</p>
          </div>
        ) : (
          <div className="v5-timeline" data-testid="worklog-timeline">
            {filteredDays.map((day) => (
              <section className="v5-day-group" key={day.date} data-testid={`worklog-day-${day.date}`}>
                <div className="v5-day-head">
                  <span className="v5-day-dot" aria-hidden />
                  <h3>{day.label}</h3>
                  <span className="mini-badge">{bi(`${day.count} 个文件`, `${day.count} files`)}</span>
                </div>
                <div className="v5-day-projects">
                  {day.projects.map((proj) => (
                    <div className="v5-proj-block" key={`${day.date}-${proj.project}`}>
                      <div className="v5-proj-head">
                        <Icon name="folder" size={14} />
                        <b>{proj.project}</b>
                        {proj.rootLabel !== proj.project && (
                          <span className="muted small"> ({proj.rootLabel})</span>
                        )}
                        <span className="mini-badge">{bi(`${proj.count} 项`, `${proj.count}`)}</span>
                      </div>
                      <div className="v5-log-list">
                        {proj.items.map((item) => (
                          <WorkLogRow
                            key={`${item.fileId}-${item.action}`}
                            item={item}
                            onSelect={() => onSelectFile?.(item.fileId)}
                            onJump={() => onJumpToFile?.(item.fileId, item.name)}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )
      ) : filteredProjects.length === 0 ? (
        <div className="empty-state" data-testid="worklog-empty">
          <h3>{bi('该范围内暂无项目记录', 'No Project Activity in Range')}</h3>
          <p>{bi('尝试切换时间范围或清除筛选关键字。', 'Try changing the time range or clearing filters.')}</p>
        </div>
      ) : (
        <div className="v5-proj-grid" data-testid="worklog-projects">
          {filteredProjects.map((proj) => (
            <section className="v5-proj-card" key={proj.project}>
              <div className="v5-proj-card-head">
                <div className="row gap center">
                  <Icon name="folder" size={15} />
                  <h3>{proj.project}</h3>
                  {proj.rootLabel !== proj.project && (
                    <span className="muted small">· {proj.rootLabel}</span>
                  )}
                </div>
                <div className="row gap center small">
                  <span className="pill">{bi('新建', 'New')} {proj.created}</span>
                  <span className="pill">{bi('修改', 'Edit')} {proj.modified}</span>
                  <span className="pill">{bi('收到', 'Recv')} {proj.received}</span>
                </div>
              </div>
              <div className="v5-log-list">
                {proj.items.map((item) => (
                  <WorkLogRow
                    key={`${item.fileId}-${item.action}`}
                    item={item}
                    showDate
                    onSelect={() => onSelectFile?.(item.fileId)}
                    onJump={() => onJumpToFile?.(item.fileId, item.name)}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function WorkLogRow({
  item,
  showDate = false,
  onSelect,
  onJump,
}: {
  item: WorkLogResult['days'][number]['items'][number];
  showDate?: boolean;
  onSelect: () => void;
  onJump: () => void;
}) {
  const { locale, bi } = useLocale();
  const cat = item.category || item.suggestedCategory;
  const actPair = ACTION_TEXT[item.action];
  return (
    <div
      className="v5-log-row"
      onClick={onSelect}
      onDoubleClick={() => void attempt(() => api.openFile(item.fileId))}
      data-testid="worklog-row"
    >
      <span className={`v5-act-badge is-${item.action}`}>{bi(actPair[0], actPair[1])}</span>
      <span className="v5-log-name" title={item.path}>{item.name}</span>
      {cat && (
        <span className="pill v5-log-cat">
          <span className="cat-dot" style={{ background: catColor(cat) }} />
          {displayCategory(cat, locale)}
        </span>
      )}
      <span className="v5-log-rel muted small" title={item.path}>{item.relPath}</span>
      <span className="muted small mono nowrap">{fmtSize(item.size)}</span>
      <span className="muted small mono nowrap">{showDate ? `${item.date} ${item.time}` : item.time}</span>
      <div className="v5-log-actions" onClick={(e) => e.stopPropagation()}>
        <button className="btn btn-xs" onClick={onSelect} title={bi('在右侧查看详情', 'Inspect Details')}>{bi('详情', 'Info')}</button>
        <button className="btn btn-xs" onClick={onJump} title={bi('在文件库中定位', 'Locate in All Files')}>{bi('定位', 'Locate')}</button>
        <button
          className="btn btn-xs btn-primary"
          onClick={() => void attempt(() => api.openFile(item.fileId))}
          title={bi('用系统默认程序打开', 'Open with default app')}
        >
          {bi('打开', 'Open')}
        </button>
        <button
          className="btn btn-xs"
          onClick={() => void attempt(() => api.showInFolder(item.fileId))}
          title={bi('在资源管理器中显示', 'Show in Explorer')}
        >
          {bi('文件夹', 'Folder')}
        </button>
      </div>
    </div>
  );
}
