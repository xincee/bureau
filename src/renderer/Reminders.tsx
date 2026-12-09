import React, { useEffect, useState } from 'react';
import { api, daysText, today, type ReminderItem } from './api';
import { useLocale } from './i18n';
import { attempt, confirmDialog, Icon, Modal } from './ui';

const GROUPS: { key: string; zh: string; en: string; match: (r: ReminderItem) => boolean }[] = [
  { key: 'now', zh: '需要处理', en: 'Action Required', match: (r) => r.status === 'overdue' || r.status === 'due' || r.status === 'active' },
  { key: 'upcoming', zh: '以后到期', en: 'Upcoming', match: (r) => r.status === 'upcoming' },
  { key: 'snoozed', zh: '已推迟', en: 'Snoozed', match: (r) => r.status === 'snoozed' },
  { key: 'done', zh: '已处理', en: 'Completed', match: (r) => r.status === 'done' },
];

const STATUS_LABEL: Record<string, [string, string]> = {
  overdue: ['已过期', 'Overdue'],
  due: ['今天到期', 'Due Today'],
  active: ['提醒中', 'Active'],
  upcoming: ['未到提醒期', 'Upcoming'],
  snoozed: ['已推迟', 'Snoozed'],
  done: ['已处理', 'Done'],
};

export function RemindersView({ dataVersion, onSelect, onChanged }: { dataVersion: number; onSelect: (id: number) => void; onChanged: () => void }) {
  const { bi } = useLocale();
  const [list, setList] = useState<ReminderItem[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const load = async () => setList(await api.reminders());
  useEffect(() => {
    void load();
  }, [dataVersion]);
  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    await attempt(fn, ok);
    await load();
    onChanged();
  };
  return (
    <div className="page" data-testid="reminders">
      <div className="row between center">
        <div>
          <h2>{bi('到期提醒', 'Expiry Reminders')}</h2>
          <p className="muted small">{bi('文件到期日与手动提醒 · 自动弹窗预警', 'Date-field & manual reminders with desktop alerts')}</p>
        </div>
        <button className="btn btn-primary" onClick={() => setAdding(true)} data-testid="reminder-add"><Icon name="plus" size={14} /> {bi('手动加提醒', 'Add Reminder')}</button>
      </div>
      {list === null && <div className="muted">{bi('加载中…', 'Loading…')}</div>}
      {list?.length === 0 && (
        <div className="empty-state"><p>{bi('还没有提醒。在 设置 → 自定义字段 里给日期字段（例如「到期日」）设置提醒天数，然后在文件详情里填上日期。', 'No reminders yet. Configure lead days on a Date field in Settings → Custom Fields or add one manually.')}</p></div>
      )}
      {list && GROUPS.map((g) => {
        const items = list.filter(g.match);
        if (!items.length) return null;
        if (g.key === 'done' && !showDone) {
          return <button key={g.key} className="link" onClick={() => setShowDone(true)}>{bi(`显示已处理的 ${items.length} 项`, `Show ${items.length} completed`)}</button>;
        }
        return (
          <div key={g.key} className="rem-group">
            <h3>{bi(g.zh, g.en)} <span className="muted">({items.length})</span></h3>
            <table className="plan-table rem-table">
              <thead><tr><th style={{ width: 120 }}>{bi('到期', 'Due Date')}</th><th>{bi('事项', 'Item')}</th><th>{bi('文件', 'File')}</th><th>{bi('提醒', 'Alert')}</th><th style={{ width: 260 }} /></tr></thead>
              <tbody>
                {items.map((r) => {
                  const stLbl = STATUS_LABEL[r.status];
                  return (
                    <tr key={r.key} className={`st-${r.status}`} data-testid="reminder-row">
                      <td><b>{r.dueDate}</b><div className={`small ${r.daysLeft <= 0 ? 'warn-text' : 'muted'}`}>{daysText(r.daysLeft)}</div></td>
                      <td><b>{r.title}</b><div className="muted small">{r.fieldName ? bi(`字段「${r.fieldName}」`, `Field "${r.fieldName}"`) : bi('手动提醒', 'Manual')}{r.note ? ` · ${r.note}` : ''}</div></td>
                      <td>{r.fileId ? <button className="link" onClick={() => onSelect(r.fileId!)}>{r.fileName}</button> : <span className="muted">{r.fileName || '—'}</span>}</td>
                      <td className="small"><span className={`status-pill s-${r.status}`}>{stLbl ? bi(stLbl[0], stLbl[1]) : r.status}</span><div className="muted">{bi(`提前 ${r.remindDays.join(' / ')} 天`, `${r.remindDays.join(' / ')}d before`)}{r.snoozeUntil ? bi(`，推迟到 ${r.snoozeUntil}`, `, snoozed until ${r.snoozeUntil}`) : ''}</div></td>
                      <td className="nowrap">
                        {r.status === 'done' || r.status === 'snoozed' ? (
                          <button className="btn btn-xs" onClick={() => act(() => api.reminderReopen(r.key))}>{bi('恢复提醒', 'Reopen')}</button>
                        ) : (
                          <>
                            <button className="btn btn-xs btn-accent" onClick={() => act(() => api.reminderDone(r.key), bi('已标为处理完', 'Marked done'))} data-testid="reminder-done"><Icon name="check" size={12} /> {bi('已处理', 'Done')}</button>{' '}
                            <select className="input input-xs" value="" onChange={(e) => e.target.value && act(() => api.reminderSnooze(r.key, Number(e.target.value)), bi('已推迟', 'Snoozed'))} data-testid="reminder-snooze">
                              <option value="">{bi('推迟…', 'Snooze…')}</option>
                              <option value="1">{bi('明天再提醒', 'Tomorrow')}</option>
                              <option value="3">{bi('3 天后', '3 days')}</option>
                              <option value="7">{bi('7 天后', '7 days')}</option>
                              <option value="30">{bi('30 天后', '30 days')}</option>
                            </select>
                          </>
                        )}{' '}
                        {r.reminderId && (
                          <button className="btn btn-xs" onClick={async () => { if (await confirmDialog(bi('删除提醒', 'Delete Reminder'), bi(`删除手动提醒「${r.title}」？`, `Delete reminder "${r.title}"?`), bi('删除', 'Delete'), true)) await act(() => api.deleteReminder(r.reminderId!)); }}>{bi('删除', 'Delete')}</button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
      {adding && <AddReminderModal onClose={() => setAdding(false)} onDone={() => { void load(); onChanged(); }} />}
    </div>
  );
}

export function AddReminderModal({ fileId = null, fileName, onClose, onDone }: { fileId?: number | null; fileName?: string; onClose: () => void; onDone: () => void }) {
  const { bi } = useLocale();
  const [title, setTitle] = useState(fileName ? `${fileName.replace(/\.[^.]+$/, '')}${bi(' 到期', ' Due')}` : '');
  const [date, setDate] = useState('');
  const [days, setDays] = useState('30, 7, 1');
  const [note, setNote] = useState('');
  const save = async () => {
    const r = await attempt(() => api.addReminder({ fileId, title, dueDate: date, remindDays: days.split(/[,，\s]+/).filter(Boolean).map(Number), note }), bi('已添加提醒', 'Reminder added'));
    if (r !== undefined) {
      onDone();
      onClose();
    }
  };
  return (
    <Modal title={<><Icon name="bell" /> {bi('添加提醒', 'Add Reminder')}{fileName ? `：${fileName}` : ''}</>} onClose={onClose} width={480}
      footer={<><button className="btn" onClick={onClose}>{bi('取消', 'Cancel')}</button><button className="btn btn-primary" onClick={save} data-testid="reminder-save">{bi('保存', 'Save')}</button></>}>
      <label className="form-row"><span>{bi('事项', 'Title')}</span><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={bi('如：沙特客户合同续签、营业执照年检', 'e.g. Contract renewal, Business license audit')} autoFocus /></label>
      <label className="form-row"><span>{bi('到期日期', 'Due Date')}</span><input className="input" type="date" min={today()} value={date} onChange={(e) => setDate(e.target.value)} data-testid="reminder-date" /></label>
      <label className="form-row"><span>{bi('提前几天提醒（逗号分开）', 'Lead Days (comma-separated)')}</span><input className="input" value={days} onChange={(e) => setDays(e.target.value)} /></label>
      <label className="form-row"><span>{bi('备注', 'Note')}</span><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></label>
    </Modal>
  );
}
