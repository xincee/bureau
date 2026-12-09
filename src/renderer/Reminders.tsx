import React, { useEffect, useState } from 'react';
import { api, daysText, today, type ReminderItem } from './api';
import { attempt, confirmDialog, Icon, Modal } from './ui';

const GROUPS: { key: string; title: string; match: (r: ReminderItem) => boolean }[] = [
  { key: 'now', title: '需要处理', match: (r) => r.status === 'overdue' || r.status === 'due' || r.status === 'active' },
  { key: 'upcoming', title: '以后到期', match: (r) => r.status === 'upcoming' },
  { key: 'snoozed', title: '已推迟', match: (r) => r.status === 'snoozed' },
  { key: 'done', title: '已处理', match: (r) => r.status === 'done' },
];

const STATUS_LABEL: Record<string, string> = { overdue: '已过期', due: '今天到期', active: '提醒中', upcoming: '未到提醒期', snoozed: '已推迟', done: '已处理' };

export function RemindersView({ dataVersion, onSelect, onChanged }: { dataVersion: number; onSelect: (id: number) => void; onChanged: () => void }) {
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
          <h2>到期提醒</h2>
          <p className="muted">日期字段（如「到期日」）设了提醒天数后，文件填了日期就会自动出现在这里；也可以手动加。到期前按设定的天数（如 30 / 7 / 1 天）弹 Windows 通知，打开文枢时和每天也会提醒一次。</p>
        </div>
        <button className="btn btn-primary" onClick={() => setAdding(true)} data-testid="reminder-add"><Icon name="plus" size={14} /> 手动加提醒</button>
      </div>
      {list === null && <div className="muted">加载中…</div>}
      {list?.length === 0 && (
        <div className="empty-state"><p>还没有提醒。在 设置 → 自定义字段 里给日期字段（例如「到期日」）设置提醒天数，然后在文件详情里填上日期。</p></div>
      )}
      {list && GROUPS.map((g) => {
        const items = list.filter(g.match);
        if (!items.length) return null;
        if (g.key === 'done' && !showDone) {
          return <button key={g.key} className="link" onClick={() => setShowDone(true)}>显示已处理的 {items.length} 项</button>;
        }
        return (
          <div key={g.key} className="rem-group">
            <h3>{g.title} <span className="muted">（{items.length}）</span></h3>
            <table className="plan-table rem-table">
              <thead><tr><th style={{ width: 120 }}>到期</th><th>事项</th><th>文件</th><th>提醒</th><th style={{ width: 260 }} /></tr></thead>
              <tbody>
                {items.map((r) => (
                  <tr key={r.key} className={`st-${r.status}`} data-testid="reminder-row">
                    <td><b>{r.dueDate}</b><div className={`small ${r.daysLeft <= 0 ? 'warn-text' : 'muted'}`}>{daysText(r.daysLeft)}</div></td>
                    <td><b>{r.title}</b><div className="muted small">{r.fieldName ? `字段「${r.fieldName}」` : '手动提醒'}{r.note ? ` · ${r.note}` : ''}</div></td>
                    <td>{r.fileId ? <button className="link" onClick={() => onSelect(r.fileId!)}>{r.fileName}</button> : <span className="muted">{r.fileName || '—'}</span>}</td>
                    <td className="small"><span className={`status-pill s-${r.status}`}>{STATUS_LABEL[r.status]}</span><div className="muted">提前 {r.remindDays.join(' / ')} 天{r.snoozeUntil ? `，推迟到 ${r.snoozeUntil}` : ''}</div></td>
                    <td className="nowrap">
                      {r.status === 'done' || r.status === 'snoozed' ? (
                        <button className="btn btn-xs" onClick={() => act(() => api.reminderReopen(r.key))}>恢复提醒</button>
                      ) : (
                        <>
                          <button className="btn btn-xs btn-accent" onClick={() => act(() => api.reminderDone(r.key), '已标为处理完')} data-testid="reminder-done"><Icon name="check" size={12} /> 已处理</button>{' '}
                          <select className="input input-xs" value="" onChange={(e) => e.target.value && act(() => api.reminderSnooze(r.key, Number(e.target.value)), '已推迟')} data-testid="reminder-snooze">
                            <option value="">推迟…</option>
                            <option value="1">明天再提醒</option>
                            <option value="3">3 天后</option>
                            <option value="7">7 天后</option>
                            <option value="30">30 天后</option>
                          </select>
                        </>
                      )}{' '}
                      {r.reminderId && (
                        <button className="btn btn-xs" onClick={async () => { if (await confirmDialog('删除提醒', `删除手动提醒「${r.title}」？`, '删除', true)) await act(() => api.deleteReminder(r.reminderId!)); }}>删除</button>
                      )}
                    </td>
                  </tr>
                ))}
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
  const [title, setTitle] = useState(fileName ? `${fileName.replace(/\.[^.]+$/, '')} 到期` : '');
  const [date, setDate] = useState('');
  const [days, setDays] = useState('30, 7, 1');
  const [note, setNote] = useState('');
  const save = async () => {
    const r = await attempt(() => api.addReminder({ fileId, title, dueDate: date, remindDays: days.split(/[,，\s]+/).filter(Boolean).map(Number), note }), '已添加提醒');
    if (r !== undefined) {
      onDone();
      onClose();
    }
  };
  return (
    <Modal title={<><Icon name="bell" /> 添加提醒{fileName ? `：${fileName}` : ''}</>} onClose={onClose} width={480}
      footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" onClick={save} data-testid="reminder-save">保存</button></>}>
      <label className="form-row"><span>事项</span><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="如：沙特客户合同续签、营业执照年检" autoFocus /></label>
      <label className="form-row"><span>到期日期</span><input className="input" type="date" min={today()} value={date} onChange={(e) => setDate(e.target.value)} data-testid="reminder-date" /></label>
      <label className="form-row"><span>提前几天提醒（逗号分开）</span><input className="input" value={days} onChange={(e) => setDays(e.target.value)} /></label>
      <label className="form-row"><span>备注</span><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></label>
    </Modal>
  );
}
