import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AtSign, ListChecks, ArrowRightLeft, Megaphone, KeyRound, Lock, CheckCheck } from 'lucide-react';
import Button from '@/components/ui/Button.jsx';
import { teamCall, useTeamEvents, refreshTeamSummary } from '@/lib/useTeam.js';
import { teamErrorText } from '@/lib/teamUi.mjs';
import { fmtDateTime } from '@/lib/intl.mjs';
import { Avatar, MessageItem, PersonName, ShareCard } from './parts.jsx';
import { TaskRow } from './TaskParts.jsx';

const KIND_ICON = { mention: AtSign, mention_blocked: Lock, task: ListChecks, handoff: ArrowRightLeft, announcement: Megaphone, access_request: KeyRound, access_decision: KeyRound };
const FILTERS = ['all', 'mention', 'task', 'handoff', 'announcement', 'access_request'];

function Heading({ item }) {
  const { t } = useTranslation('team');
  const name = item.actor && !item.actor.former ? item.actor.name : t('common.former');
  const type = item.subject ? t(`card.${item.subject.type}`).toLowerCase() : '';
  switch (item.kind) {
    case 'mention': return t('inbox.mention', { name });
    case 'mention_blocked': return t('inbox.mentionBlocked', { name, type });
    case 'task': return t('inbox.task', { name });
    case 'handoff': return t('inbox.handoff', { name });
    case 'announcement': return t('inbox.announcement', { name });
    case 'access_request': return t('inbox.accessRequest', { name: item.request && item.request.requester ? item.request.requester.name : name });
    default: return t('inbox.accessDecision');
  }
}

function RequestBody({ item, onDone }) {
  const { t } = useTranslation('team');
  const r = item.request;
  const [level, setLevel] = useState(r ? r.level : 'use');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!r) return null;
  async function decide(approve) {
    setBusy(true); setErr('');
    try { await teamCall('access-decide', { requestId: r.id, approve, level }); onDone(); } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); } finally { setBusy(false); }
  }
  return (
    <div className="mt-2 space-y-2">
      <p className="text-[13px] text-foreground">{t('inbox.profile', { title: r.profileTitle || '' })}</p>
      {r.status === 'pending' && item.kind === 'access_request' ? (
        <div className="flex flex-wrap items-center gap-2">
          <select value={level} onChange={(e) => setLevel(e.target.value)} aria-label={t('inbox.levelUse')} className="rounded-md border border-border bg-input-background px-2 py-1.5 text-[12.5px]"><option value="use">{t('inbox.levelUse')}</option><option value="edit">{t('inbox.levelEdit')}</option></select>
          <Button size="sm" isLoading={busy} onClick={() => decide(true)}>{t('inbox.approve')}</Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => decide(false)}>{t('inbox.deny')}</Button>
        </div>
      ) : <p className="text-[12.5px] font-medium" style={{ color: r.status === 'approved' ? 'var(--success)' : 'var(--muted-foreground)' }}>{t(`inbox.${r.status === 'pending' ? 'pending' : r.status === 'approved' ? 'approved' : 'denied'}`)}</p>}
      {err ? <p className="text-[12px] text-red-400">{err}</p> : null}
    </div>
  );
}

export default function InboxView({ summary }) {
  const { t } = useTranslation('team');
  const [items, setItems] = useState(null);
  const [filter, setFilter] = useState('all');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    try { setItems(await teamCall('inbox', { kind: filter === 'all' ? null : filter, unreadOnly })); setErr(''); } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); }
  }, [filter, unreadOnly, t]);
  useEffect(() => { load(); }, [load]);
  useTeamEvents(load);
  const read = async (ids) => { await teamCall('inbox-read', { ids }); await load(); refreshTeamSummary(); };
  const actions = { edit: async () => {}, remove: async () => {}, hide: async () => {}, refresh: load };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label={t('inbox.title')} className="-mx-1 flex min-w-0 flex-1 gap-1 overflow-x-auto px-1 pb-1">
          {FILTERS.map((f) => <button key={f} role="tab" aria-selected={filter === f} type="button" onClick={() => setFilter(f)} className={`shrink-0 rounded-full border px-3 py-1 text-[12.5px] ${filter === f ? 'border-primary bg-primary/15 text-foreground' : 'border-border text-muted-foreground hover:text-foreground'}`}>{t(`inbox.filters.${f}`)}</button>)}
        </div>
        <label className="flex items-center gap-2 text-[12.5px] text-muted-foreground"><input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} className="accent-blue-500" />{t('inbox.unreadOnly')}</label>
        <Button size="sm" variant="secondary" disabled={!summary || !summary.unread.inbox} title={!summary || !summary.unread.inbox ? t('inbox.empty') : undefined} onClick={async () => { await teamCall('inbox-read', { all: true }); await load(); refreshTeamSummary(); }}><CheckCheck className="h-3.5 w-3.5" />{t('common.markAllRead')}</Button>
      </div>
      {err && <p role="alert" className="mb-3 text-sm text-red-400">{err}</p>}
      {items && !items.length && <p className="rounded-xl border border-dashed border-border px-6 py-14 text-center text-sm text-muted-foreground">{t('inbox.empty')}</p>}
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-2.5 xl:grid-cols-2">
        {(items || []).map((item) => {
          const Icon = KIND_ICON[item.kind] || AtSign;
          return (
            <li key={item.id} className={`rounded-xl border bg-card p-3.5 ${item.unread ? 'border-primary/40' : 'border-border'}`}>
              <div className="flex items-start gap-3">
                <span className="relative mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-muted-foreground"><Icon className="h-4 w-4" aria-hidden="true" />{item.unread && <span className="absolute -end-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-primary" aria-hidden="true" />}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-medium text-foreground"><Heading item={item} /></p>
                  <p className="text-[11.5px] text-muted-foreground">{fmtDateTime(item.createdAt)}</p>
                  {item.kind === 'mention_blocked' && <p className="mt-1.5 text-[12.5px] text-muted-foreground">{t('inbox.mentionBlockedHint')}</p>}
                  {item.kind === 'mention_blocked' && item.subject && item.subject.type === 'profile' && (
                    <div className="mt-2 max-w-sm"><ShareCard card={{ type: 'profile', id: item.subject.id, state: 'noaccess', canRequest: true, requested: item.requested }} /></div>
                  )}
                  {item.removed && <p className="mt-1.5 text-[12.5px] italic text-muted-foreground">{t('inbox.removed')}</p>}
                  {item.message && <ul className="mt-1.5 -mx-2"><MessageItem m={item.message} actions={actions} /></ul>}
                  {item.task && <ul className="mt-2"><TaskRow task={item.task} onChange={load} /></ul>}
                  {item.request && <RequestBody item={item} onDone={() => { load(); refreshTeamSummary(); }} />}
                  {item.unread && <div className="mt-2"><Button size="sm" variant="ghost" onClick={() => read([item.id])}>{t('inbox.markRead')}</Button></div>}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
