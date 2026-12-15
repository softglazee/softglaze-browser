import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, Trash2, CalendarClock, ListChecks } from 'lucide-react';
import Button from '@/components/ui/Button.jsx';
import { teamCall } from '@/lib/useTeam.js';
import { teamErrorText, dayBoundary } from '@/lib/teamUi.mjs';
import { fmtDate } from '@/lib/intl.mjs';
import { Avatar } from './parts.jsx';

export const LIST_KEYS = ['warmup', 'verify', 'appeal', 'replaceProxy'];
const STATUSES = ['todo', 'doing', 'done'];
const STATUS_TONE = { todo: 'var(--muted-foreground)', doing: 'var(--primary)', done: 'var(--success)' };

export function TaskRow({ task, onChange, showSubject = true, canDelete = false }) {
  const { t } = useTranslation('team');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function setStatus(status) {
    setBusy(true); setErr('');
    try { await teamCall('task-update', { id: task.id, status }); if (onChange) onChange(); } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); } finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true);
    try { await teamCall('task-delete', { id: task.id }); if (onChange) onChange(); } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); } finally { setBusy(false); }
  }
  const done = task.status === 'done';
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-border bg-card px-3 py-2.5">
      <input type="checkbox" checked={done} disabled={busy} onChange={(e) => setStatus(e.target.checked ? 'done' : 'todo')} aria-label={t('tasks.status.done')} className="h-4 w-4 accent-blue-500" />
      <div className="min-w-0 flex-1 basis-56">
        <p className={`text-[13.5px] ${done ? 'text-muted-foreground line-through' : 'text-foreground'} [overflow-wrap:anywhere]`}>{task.title}</p>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] text-muted-foreground">
          {showSubject && task.subject && task.subject.state === 'ok' && <span className="truncate">{t(`card.${task.subject.type}`)}: {task.subject.title}</span>}
          {showSubject && task.subject && task.subject.state === 'noaccess' && <span>{t('card.noAccess', { type: t(`card.${task.subject.type}`).toLowerCase() })}</span>}
          {task.dueAt ? <span className={`inline-flex items-center gap-1 ${task.overdue ? 'font-medium text-red-400' : ''}`}><CalendarClock className="h-3 w-3" aria-hidden="true" />{task.overdue ? `${t('tasks.overdue')}: ` : ''}{fmtDate(task.dueAt)}</span> : null}
        </p>
      </div>
      {task.assignee && <span className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground"><Avatar person={task.assignee} size={20} />{task.assignee.name}</span>}
      <select value={task.status} disabled={busy} onChange={(e) => setStatus(e.target.value)} aria-label={t('tasks.title')} className="rounded-md border border-border bg-input-background px-2 py-1 text-[12px]" style={{ color: STATUS_TONE[task.status] }}>
        {STATUSES.map((s) => <option key={s} value={s}>{t(`tasks.status.${s}`)}</option>)}
      </select>
      {canDelete && <button type="button" onClick={remove} disabled={busy} title={t('tasks.delete')} aria-label={t('tasks.delete')} className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-red-400"><Trash2 className="h-3.5 w-3.5" /></button>}
      {err ? <p className="basis-full text-[12px] text-red-400">{err}</p> : null}
    </li>
  );
}

// New task, or a ready-made list, on `subject` ({ subjectType, subjectId }) or on nothing.
export function NewTask({ subject, people, me, canAssign, onCreated, withLists = true }) {
  const { t } = useTranslation('team');
  const [title, setTitle] = useState('');
  const [assignee, setAssignee] = useState(me ? String(me.id) : '');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const base = () => ({ ...(subject || {}), assigneeId: assignee ? Number(assignee) : null, dueAt: dayBoundary(due, true) });
  async function add(e) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true); setErr('');
    try { await teamCall('task-create', { ...base(), title }); setTitle(''); setDue(''); if (onCreated) onCreated(); } catch (x) { setErr(teamErrorText(x, (k, o) => t(k, o))); } finally { setBusy(false); }
  }
  async function addList(key) {
    setBusy(true); setErr('');
    try { await teamCall('task-list-create', { ...base(), listKey: key, titles: [1, 2, 3, 4].map((n) => t(`tasks.lists.${key}.step${n}`)) }); if (onCreated) onCreated(); } catch (x) { setErr(teamErrorText(x, (k, o) => t(k, o))); } finally { setBusy(false); }
  }
  const options = canAssign ? people : people.filter((p) => me && p.id === me.id);
  return (
    <div className="space-y-3 rounded-lg border border-border bg-secondary/40 p-3">
      <form onSubmit={add} className="flex flex-wrap items-stretch gap-2">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('tasks.titlePlaceholder')} aria-label={t('tasks.titlePlaceholder')} maxLength={160} className="w-full min-w-0 rounded-md border border-border bg-input-background px-3 py-2 text-[13.5px] focus:border-primary focus:outline-none" />
        <span title={canAssign ? undefined : t('tasks.assignOthersOff')} className="inline-flex min-w-[9rem] flex-1">
          <select value={assignee} onChange={(e) => setAssignee(e.target.value)} disabled={!canAssign} aria-label={t('tasks.assignee')} className="w-full rounded-md border border-border bg-input-background px-2 py-2 text-[13px] disabled:opacity-60">
            {options.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </span>
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label={t('tasks.due')} title={t('tasks.due')} className="rounded-md border border-border bg-input-background px-2 py-2 text-[13px]" />
        <Button type="submit" isLoading={busy} disabled={!title.trim()} title={!title.trim() ? t('tasks.titlePlaceholder') : undefined}><Plus className="h-4 w-4" />{t('tasks.add')}</Button>
      </form>
      {withLists && (
        <div>
          <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"><ListChecks className="h-3.5 w-3.5" aria-hidden="true" />{t('tasks.readyMade')}</p>
          <div className="flex flex-wrap gap-2">
            {LIST_KEYS.map((k) => <Button key={k} size="sm" variant="secondary" disabled={busy} onClick={() => addList(k)} title={t('tasks.readyMadeHint')}>{t(`tasks.lists.${k}.name`)}</Button>)}
          </div>
        </div>
      )}
      {err ? <p role="alert" className="text-[12.5px] text-red-400">{err}</p> : null}
    </div>
  );
}
