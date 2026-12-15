import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { teamCall, useTeamEvents } from '@/lib/useTeam.js';
import { teamErrorText } from '@/lib/teamUi.mjs';
import { NewTask, TaskRow } from './TaskParts.jsx';

const SCOPES = ['mine', 'created', 'all'];

export default function TasksView({ summary, people }) {
  const { t } = useTranslation('team');
  const [scope, setScope] = useState('mine');
  const [tasks, setTasks] = useState(null);
  const [err, setErr] = useState('');
  const me = people.find((p) => p.me) || null;
  const load = useCallback(async () => { try { setTasks(await teamCall('tasks-list', { scope: scope === 'all' ? null : scope })); setErr(''); } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); } }, [scope, t]);
  useEffect(() => { load(); }, [load]);
  useTeamEvents(load);
  const open = (tasks || []).filter((x) => x.status !== 'done');
  const done = (tasks || []).filter((x) => x.status === 'done');
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-[minmax(0,1fr)_26rem]">
      <div className="min-w-0 space-y-4">
        <div role="tablist" aria-label={t('tasks.title')} className="flex gap-1 overflow-x-auto">
          {SCOPES.map((s) => <button key={s} role="tab" aria-selected={scope === s} type="button" onClick={() => setScope(s)} className={`shrink-0 rounded-full border px-3 py-1 text-[12.5px] ${scope === s ? 'border-primary bg-primary/15 text-foreground' : 'border-border text-muted-foreground hover:text-foreground'}`}>{t(`tasks.${s}`)}</button>)}
        </div>
        {err && <p role="alert" className="text-sm text-red-400">{err}</p>}
        {tasks && !tasks.length && <p className="rounded-xl border border-dashed border-border px-6 py-12 text-center text-sm text-muted-foreground">{t('tasks.empty')}</p>}
        <ul className="space-y-2">{open.map((k) => <TaskRow key={k.id} task={k} onChange={load} canDelete={Boolean(summary && summary.canModerate) || Boolean(me && k.createdBy && k.createdBy.id === me.id)} />)}</ul>
        {done.length > 0 && <><h3 className="pt-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t('tasks.status.done')}</h3><ul className="space-y-2">{done.map((k) => <TaskRow key={k.id} task={k} onChange={load} canDelete={Boolean(summary && summary.canModerate)} />)}</ul></>}
      </div>
      <aside className="xl:sticky xl:top-2 xl:self-start">
        <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t('tasks.new')}</h3>
        <NewTask subject={null} people={people} me={me} canAssign={Boolean(summary && summary.canAssign)} onCreated={load} />
      </aside>
    </div>
  );
}
