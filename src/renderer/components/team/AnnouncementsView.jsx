import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Megaphone, Pin, PinOff, Check, Users } from 'lucide-react';
import Button from '@/components/ui/Button.jsx';
import { teamCall, useTeamEvents } from '@/lib/useTeam.js';
import { teamErrorText } from '@/lib/teamUi.mjs';
import { fmtDateTime } from '@/lib/intl.mjs';
import Composer from './Composer.jsx';
import { Avatar, MessageItem, PersonName } from './parts.jsx';

function Readers({ id }) {
  const { t } = useTranslation('team');
  const [data, setData] = useState(null);
  useEffect(() => { teamCall('announce-readers', { id }).then(setData).catch(() => setData({ read: [], unread: [] })); }, [id]);
  if (!data) return <p className="text-[12px] text-muted-foreground">{t('common.loading')}</p>;
  const col = (title, list) => (
    <div className="min-w-0"><h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{title} ({list.length})</h4>
      <ul className="space-y-1">{list.map((p) => <li key={p.id} className="flex items-center gap-2 text-[12.5px]"><Avatar person={p} size={20} /><span className="truncate">{p.name}</span></li>)}</ul></div>
  );
  return <div className="mt-2 grid gap-4 rounded-lg border border-border bg-secondary/40 p-3 sm:grid-cols-2">{col(t('announcements.read'), data.read)}{col(t('announcements.notRead'), data.unread)}</div>;
}

export default function AnnouncementsView({ summary, people }) {
  const { t } = useTranslation('team');
  const [data, setData] = useState(null);
  const [ack, setAck] = useState(false);
  const [open, setOpen] = useState(null);
  const [err, setErr] = useState('');
  const load = useCallback(async () => { try { setData(await teamCall('announcements', {})); } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); } }, [t]);
  useEffect(() => { load(); }, [load]);
  useTeamEvents(load);
  const actions = {
    edit: async (id, body) => { await teamCall('edit', { id, body }); await load(); },
    remove: async (id) => { await teamCall('delete', { id }); await load(); },
    hide: async (id, hidden) => { await teamCall('hide', { id, hidden }); await load(); },
    refresh: load
  };
  const can = Boolean(summary && summary.canAnnounce);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-[minmax(0,1fr)_28rem]">
      <div className="min-w-0 space-y-3">
        {err && <p role="alert" className="text-sm text-red-400">{err}</p>}
        {data && !data.messages.length && <p className="rounded-xl border border-dashed border-border px-6 py-12 text-center text-sm text-muted-foreground">{t('announcements.empty')}</p>}
        {(data ? data.messages : []).map((m) => (
          <article key={m.id} className={`rounded-xl border bg-card p-4 ${m.pinned ? 'border-primary/40' : 'border-border'}`}>
            <div className="mb-1 flex flex-wrap items-center gap-2 text-[11.5px] text-muted-foreground">
              <Megaphone className="h-3.5 w-3.5" aria-hidden="true" />{m.pinned && <span className="inline-flex items-center gap-1 font-medium text-primary"><Pin className="h-3 w-3" aria-hidden="true" />{t('announcements.pinned')}</span>}
              <span>{fmtDateTime(m.createdAt)}</span>
              {can && <button type="button" onClick={async () => { await teamCall('announce-pin', { id: m.id, pinned: !m.pinned }); load(); }} className="ms-auto inline-flex items-center gap-1 hover:text-foreground">{m.pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}{m.pinned ? t('announcements.unpin') : t('announcements.pin')}</button>}
            </div>
            <ul className="-mx-2"><MessageItem m={m} actions={actions} /></ul>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {m.requireAck && (m.acked
                ? <span className="inline-flex items-center gap-1 text-[12.5px] font-medium" style={{ color: 'var(--success)' }}><Check className="h-3.5 w-3.5" />{t('announcements.acked')}</span>
                : <Button size="sm" onClick={async () => { await teamCall('announce-ack', { id: m.id }); load(); }}>{t('announcements.ack')}</Button>)}
              {can && m.requireAck && <button type="button" onClick={() => setOpen(open === m.id ? null : m.id)} className="inline-flex items-center gap-1 text-[12.5px] text-muted-foreground hover:text-foreground"><Users className="h-3.5 w-3.5" />{t('announcements.readers')} ({t('announcements.readCount', { count: m.ackCount })})</button>}
            </div>
            {open === m.id && <Readers id={m.id} />}
          </article>
        ))}
      </div>
      <aside className="xl:sticky xl:top-2 xl:self-start">
        <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t('announcements.new')}</h3>
        <label className="mb-2 flex items-center gap-2 text-[12.5px] text-muted-foreground" title={can ? undefined : t('announcements.ownerOnly')}><input type="checkbox" disabled={!can} checked={ack} onChange={(e) => setAck(e.target.checked)} className="accent-blue-500" />{t('announcements.requireAck')}</label>
        <Composer target={{}} kind="announcement" extra={{ requireAck: ack, pinned: true }} people={people} placeholder={t('announcements.placeholder')} submitLabel={t('announcements.post')} onSent={load} disabledReason={can ? null : t('announcements.ownerOnly')} />
      </aside>
    </div>
  );
}
