import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Hash, Plus, ArrowLeft, Archive, ArchiveRestore, BellOff, Bell, MessageSquarePlus, Lock } from 'lucide-react';
import Button from '@/components/ui/Button.jsx';
import GuardedButton from '@/components/ui/GuardedButton.jsx';
import { teamCall, useTeamEvents, refreshTeamSummary } from '@/lib/useTeam.js';
import { teamErrorText, badgeText } from '@/lib/teamUi.mjs';
import { fmtShortTime } from '@/lib/intl.mjs';
import Composer from './Composer.jsx';
import { Avatar, MessageList, OwnerNotice, PersonName } from './parts.jsx';

function ConversationPane({ id, summary, people, onBack, onChanged, archivedControls }) {
  const { t } = useTranslation('team');
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    try {
      const d = await teamCall('messages', { conversationId: id });
      setData(d);
      setErr('');
      if (!d.ownerView) teamCall('mark-read', { conversationId: id }).then(() => { refreshTeamSummary(); if (onChanged) onChanged(); }).catch(() => {});
    } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); }
  }, [id, t, onChanged]);
  useEffect(() => { setData(null); load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useTeamEvents(load);
  const actions = {
    edit: async (mid, body) => { await teamCall('edit', { id: mid, body }); await load(); },
    remove: async (mid) => { await teamCall('delete', { id: mid }); await load(); },
    hide: async (mid, hidden) => { await teamCall('hide', { id: mid, hidden }); await load(); },
    refresh: () => load()
  };
  if (err) return <div className="p-6 text-sm text-muted-foreground">{err}</div>;
  if (!data) return <div className="p-6 text-sm text-muted-foreground">{t('common.loading')}</div>;
  const c = data.conversation;
  const direct = c.kind === 'direct';
  const title = direct ? (data.ownerView ? null : c.title) : `#${c.title}`;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-2 border-b border-border px-3 py-2.5">
        {onBack && <button type="button" onClick={onBack} aria-label={t('common.back')} className="rounded-md p-1.5 text-muted-foreground hover:bg-secondary lg:hidden"><ArrowLeft className="h-4 w-4 rtl:-scale-x-100" /></button>}
        {direct ? (c.other ? <Avatar person={c.other} size={28} /> : <Lock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />) : <Hash className="h-4 w-4 text-muted-foreground" aria-hidden="true" />}
        <h2 className="min-w-0 flex-1 truncate text-[14.5px] font-semibold text-foreground">{direct ? (c.other ? <PersonName person={c.other} /> : (summary && summary.title) || t('tabs.direct')) : title}</h2>
        {archivedControls}
      </header>
      {direct && <div className="px-3 pt-3"><OwnerNotice self={Boolean(summary && summary.viewerIsOwner) && !data.ownerView} />{data.ownerView && <p className="mt-2 text-[12.5px] text-muted-foreground">{t('direct.ownerView')}</p>}</div>}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        <MessageList messages={data.messages} actions={actions} moderator={Boolean(summary && summary.canModerate)} scrollKey={id} hasMore={data.hasMore} empty={direct ? t('direct.noMessages') : t('channels.noMessages')}
          onLoadOlder={async () => { const first = data.messages[0]; const older = await teamCall('messages', { conversationId: id, beforeId: first.id }); setData({ ...data, messages: [...older.messages, ...data.messages], hasMore: older.hasMore }); }} />
      </div>
      <div className="border-t border-border p-3">
        <Composer target={{ conversationId: id }} people={people} onSent={() => load()}
          disabledReason={data.ownerView ? t('composer.readOnly') : c.archived ? t('composer.archived') : !data.canPost ? t('composer.readOnly') : null} />
        {!direct && summary && <p className="mt-1.5 text-[11px] text-muted-foreground">{t('message.windowEnds', { minutes: summary.editWindowMin })}</p>}
      </div>
    </div>
  );
}

// Channels (kind 'channel') or private messages (kind 'direct'): the list on the left, the open
// conversation on the right; on a narrow window one at a time.
export default function ConversationsTab({ kind, summary, people }) {
  const { t } = useTranslation('team');
  const [list, setList] = useState(null);
  const [active, setActive] = useState(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [pick, setPick] = useState('');
  const [err, setErr] = useState('');
  const load = useCallback(async () => { try { setList(await teamCall('conversations', {})); } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); } }, [t]);
  useEffect(() => { load(); }, [load]);
  useTeamEvents(load);
  useEffect(() => {
    if (!list || active) return;
    // A wide window opens the first channel (general) at once; private messages wait for a pick.
    if (kind === 'channel' && list.channels[0] && window.innerWidth >= 1024) setActive(list.channels[0].id);
  }, [list, kind, active]);

  const items = !list ? [] : kind === 'channel' ? list.channels : list.direct;
  const current = [...(list ? [...list.channels, ...list.direct, ...list.ownerView] : [])].find((c) => c.id === active);

  async function createChannel(e) {
    e.preventDefault(); setErr('');
    try { const r = await teamCall('channel-create', { title: name }); setName(''); setAdding(false); await load(); setActive(r.id); } catch (x) { setErr(teamErrorText(x, (k, o) => t(k, o))); }
  }
  async function startDirect() {
    setErr('');
    try { const r = await teamCall('direct-open', { memberId: Number(pick) }); setPick(''); setAdding(false); await load(); setActive(r.id); } catch (x) { setErr(teamErrorText(x, (k, o) => t(k, o))); }
  }
  async function toggleArchive() {
    try { await teamCall('channel-archive', { id: current.id, archived: !current.archived }); await load(); } catch (x) { setErr(teamErrorText(x, (k, o) => t(k, o))); }
  }

  async function toggleMute() {
    try { await teamCall('mute', { conversationId: current.id, muted: !current.muted }); await load(); refreshTeamSummary(); } catch (x) { setErr(teamErrorText(x, (k, o) => t(k, o))); }
  }
  const muteControl = current && !current.ownerView
    ? <Button size="sm" variant="ghost" onClick={toggleMute} aria-pressed={Boolean(current.muted)} title={current.muted ? t('channels.unmute') : t('channels.mute')}>{current.muted ? <BellOff className="h-3.5 w-3.5" /> : <Bell className="h-3.5 w-3.5" />}<span className="hidden sm:inline">{current.muted ? t('channels.unmute') : t('channels.mute')}</span></Button> : null;
  const noCreate = kind === 'channel' && summary && !summary.canCreateChannel ? t('channels.needsRole') : null;
  const archivedControls = kind === 'channel' && current && !current.isGeneral && summary && summary.canCreateChannel
    ? <Button size="sm" variant="ghost" onClick={toggleArchive}>{current.archived ? <><ArchiveRestore className="h-3.5 w-3.5" />{t('channels.restore')}</> : <><Archive className="h-3.5 w-3.5" />{t('channels.archive')}</>}</Button> : null;

  return (
    <div className="grid min-h-[30rem] overflow-hidden rounded-xl border border-border bg-card lg:h-[calc(100vh-18rem)] lg:min-h-[28rem] lg:grid-cols-[17rem_minmax(0,1fr)] xl:grid-cols-[19rem_minmax(0,1fr)]">
      <aside className={`${active ? 'hidden lg:flex' : 'flex'} min-h-0 flex-col border-border lg:border-e`}>
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{kind === 'channel' ? t('channels.title') : t('direct.title')}</h2>
          <GuardedButton size="sm" variant="secondary" deny={noCreate} onClick={() => setAdding(!adding)}>{kind === 'channel' ? <Plus className="h-3.5 w-3.5" /> : <MessageSquarePlus className="h-3.5 w-3.5" />}{kind === 'channel' ? t('channels.new') : t('direct.start')}</GuardedButton>
        </div>
        {adding && kind === 'channel' && (
          <form onSubmit={createChannel} className="space-y-2 border-b border-border p-3">
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t('channels.namePlaceholder')} aria-label={t('channels.name')} maxLength={40} className="w-full rounded-md border border-border bg-input-background px-2.5 py-1.5 text-[13px] focus:border-primary focus:outline-none" />
            <Button size="sm" type="submit" disabled={!name.trim()}>{t('channels.create')}</Button>
          </form>
        )}
        {adding && kind === 'direct' && (
          <div className="space-y-2 border-b border-border p-3">
            <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label={t('direct.pickMember')} className="w-full rounded-md border border-border bg-input-background px-2 py-1.5 text-[13px]">
              <option value="">{t('direct.pickMember')}</option>
              {people.filter((p) => !p.me).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <Button size="sm" disabled={!pick} onClick={startDirect} title={!pick ? t('direct.pickMember') : undefined}>{t('direct.start')}</Button>
          </div>
        )}
        {err && <p role="alert" className="px-3 py-2 text-[12.5px] text-red-400">{err}</p>}
        <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {items.map((c) => (
            <li key={c.id}>
              <button type="button" onClick={() => setActive(c.id)} aria-current={active === c.id} className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-start transition-colors ${active === c.id ? 'bg-primary/12 text-foreground' : 'text-muted-foreground hover:bg-secondary hover:text-foreground'}`} style={active === c.id ? { background: 'color-mix(in srgb, var(--primary) 12%, transparent)' } : undefined}>
                {kind === 'channel' ? <Hash className="h-4 w-4 shrink-0" aria-hidden="true" /> : <Avatar person={c.other} size={24} />}
                <span className={`min-w-0 flex-1 truncate text-[13.5px] ${c.unread ? 'font-semibold text-foreground' : ''}`}>{kind === 'channel' ? c.title : <PersonName person={c.other} />}</span>
                {c.archived && <span className="text-[10px] uppercase text-muted-foreground">{t('channels.archived')}</span>}
                {c.lastAt && !c.unread ? <time className="text-[10.5px] text-muted-foreground">{fmtShortTime(c.lastAt)}</time> : null}
                {c.unread > 0 && <span className="min-w-[1.25rem] rounded-full bg-primary px-1.5 text-center text-[10px] font-bold leading-5 text-primary-foreground">{badgeText(c.unread)}</span>}
              </button>
            </li>
          ))}
          {list && !items.length && <li className="px-3 py-6 text-center text-[12.5px] text-muted-foreground">{t('direct.empty')}</li>}
        </ul>
        {kind === 'direct' && (
          <div className="space-y-2 border-t border-border p-3">
            <OwnerNotice self={Boolean(summary && summary.viewerIsOwner)} />
            {list && list.ownerView.length > 0 && (
              <details className="rounded-lg border border-border">
                <summary className="cursor-pointer px-2.5 py-2 text-[12px] font-medium text-foreground">{t('direct.othersTitle')}</summary>
                <ul className="p-1">{list.ownerView.map((c) => <li key={c.id}><button type="button" onClick={() => setActive(c.id)} className="w-full truncate rounded px-2 py-1.5 text-start text-[12.5px] text-muted-foreground hover:bg-secondary hover:text-foreground">{c.title}</button></li>)}</ul>
              </details>
            )}
          </div>
        )}
      </aside>
      <section className={`${active ? 'flex' : 'hidden lg:flex'} min-h-0 min-w-0 flex-col`}>
        {active ? <ConversationPane key={active} id={active} summary={{ ...(summary || {}), title: current && current.title }} people={people} onBack={() => setActive(null)} onChanged={load} archivedControls={<>{muteControl}{archivedControls}</>} />
          : <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">{kind === 'channel' ? t('channels.empty') : t('direct.empty')}</div>}
      </section>
    </div>
  );
}
