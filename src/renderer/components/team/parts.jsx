import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, Lock, Link2, Fingerprint, Globe, Layers, Wand2, ImageOff, Pencil, Trash2, EyeOff, Check, X, ShieldAlert } from 'lucide-react';
import { fmtShortTime, fmtDate } from '@/lib/intl.mjs';
import { messageParts, groupByDay, teamErrorText } from '@/lib/teamUi.mjs';
import { teamCall } from '@/lib/useTeam.js';
import Button from '@/components/ui/Button.jsx';

export function Avatar({ person, size = 32 }) {
  const color = (person && person.color) || '#64748b';
  const text = person && !person.former ? (person.initials || '?') : '?';
  return (
    <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white select-none" style={{ width: size, height: size, fontSize: Math.round(size * 0.38), background: person && !person.former ? color : 'var(--muted-dim)' }}>
      {text}
    </span>
  );
}

export function PersonName({ person, className = '' }) {
  const { t } = useTranslation('team');
  if (!person || person.former) return <span className={`italic text-muted-foreground ${className}`}>{t('common.former')}</span>;
  return <span className={className}>{person.name}</span>;
}

// Shown on EVERY private-message screen, to every member, and cannot be turned off.
export function OwnerNotice({ self = false }) {
  const { t } = useTranslation('team');
  return (
    <div role="note" className="flex items-start gap-2 rounded-lg border px-3 py-2 text-[12.5px] leading-snug" style={{ borderColor: 'color-mix(in srgb, var(--warning) 35%, transparent)', background: 'color-mix(in srgb, var(--warning) 9%, transparent)', color: 'var(--foreground)' }}>
      <Eye className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--warning)' }} aria-hidden="true" />
      <span>{self ? t('direct.ownerNoticeSelf') : t('direct.ownerNotice')}</span>
    </div>
  );
}

const CARD_ICON = { profile: Fingerprint, proxy: Globe, group: Layers, macro: Wand2, startLink: Link2, url: Link2 };

// A share card, as main drew it for THIS reader.
export function ShareCard({ card, onRequested }) {
  const { t } = useTranslation('team');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(Boolean(card.requested));
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState('');
  const Icon = CARD_ICON[card.type] || Link2;
  const kind = t(`card.${card.type}`);
  const lower = kind.toLowerCase();
  async function request() {
    setBusy(true); setErr('');
    try { await teamCall('access-request', { profileId: card.id }); setSent(true); if (onRequested) onRequested(); } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); } finally { setBusy(false); }
  }
  const muted = card.state !== 'ok';
  return (
    <div className="flex min-w-0 items-start gap-3 rounded-lg border border-border bg-secondary/60 px-3 py-2.5">
      <span className={`mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md ${muted ? 'bg-secondary text-muted-foreground' : 'bg-primary/15 text-primary'}`}>
        {card.state === 'noaccess' ? <Lock className="h-4 w-4" aria-hidden="true" /> : <Icon className="h-4 w-4" aria-hidden="true" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">{kind}</div>
        {card.state === 'ok' && (
          <>
            <div className="truncate text-[13.5px] font-medium text-foreground" title={card.title}>{card.title}</div>
            {card.subtitle ? <div className="truncate text-[12px] text-muted-foreground" title={card.subtitle}>{card.subtitle}</div> : null}
            {(card.type === 'url' || card.type === 'startLink') && (
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <a href={card.url} target="_blank" rel="noreferrer" className="text-[12px] font-medium text-primary hover:underline">{t('card.open')}</a>
                <button type="button" className="text-[12px] text-muted-foreground hover:text-foreground" onClick={() => { try { navigator.clipboard.writeText(card.url); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch (e) { /* no clipboard */ } }}>
                  {copied ? t('card.copied') : t('card.copy')}
                </button>
              </div>
            )}
          </>
        )}
        {card.state === 'noaccess' && (
          <>
            <div className="text-[13px] text-foreground">{t('card.noAccess', { type: lower })}</div>
            {card.canRequest
              ? <div className="mt-1.5"><Button size="sm" variant="secondary" isLoading={busy} disabled={sent} onClick={request} title={sent ? t('card.requestSent') : undefined}>{sent ? t('card.requested') : t('card.requestAccess')}</Button></div>
              : <div className="text-[12px] text-muted-foreground">{t('card.askAdmin')}</div>}
            {err ? <div className="mt-1 text-[12px] text-red-400">{err}</div> : null}
          </>
        )}
        {card.state === 'missing' && <div className="text-[13px] text-muted-foreground">{t('card.missing', { type: lower })}</div>}
      </div>
    </div>
  );
}

export function AttachmentImage({ file }) {
  const { t } = useTranslation('team');
  const [src, setSrc] = useState(null);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    let live = true;
    teamCall('attachment-get', { uid: file.uid }).then((r) => { if (live) setSrc(`data:${r.mime};base64,${r.dataBase64}`); }).catch(() => { if (live) setBad(true); });
    return () => { live = false; };
  }, [file.uid]);
  if (bad) return <span className="inline-flex items-center gap-1 text-[12px] text-muted-foreground"><ImageOff className="h-4 w-4" aria-hidden="true" />{t('message.image')}</span>;
  if (!src) return <span className="block h-24 w-40 animate-pulse rounded-md bg-secondary" aria-hidden="true" />;
  return <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={file.name || t('message.image')} className="max-h-64 max-w-full rounded-md border border-border object-contain" /></a>;
}

function Body({ m }) {
  const parts = useMemo(() => messageParts(m.body, m.mentions), [m.body, m.mentions]);
  return (
    <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-foreground [overflow-wrap:anywhere]">
      {parts.map((p, i) => p.type === 'mention'
        ? <span key={i} className="rounded px-1 font-medium text-primary" style={{ background: 'color-mix(in srgb, var(--primary) 14%, transparent)' }}>{p.text}</span>
        : p.type === 'link'
          ? <a key={i} href={p.text} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2">{p.text}</a>
          : <span key={i}>{p.text}</span>)}
    </p>
  );
}

// One message. `actions` = { edit(id, body), remove(id), hide(id, hidden), ack(id), refresh() }.
export function MessageItem({ m, actions, moderator = false }) {
  const { t } = useTranslation('team');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.body);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const removed = m.state === 'deleted';
  const hidden = m.state === 'hidden';
  async function run(fn) { setBusy(true); setErr(''); try { await fn(); } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); } finally { setBusy(false); } }
  return (
    <li className="group flex gap-3 rounded-lg px-2 py-1.5 hover:bg-secondary/40" data-message-id={m.id}>
      <Avatar person={m.author} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <PersonName person={m.author} className="text-[13px] font-semibold text-foreground" />
          {m.author && m.author.role ? <span className="text-[10.5px] uppercase tracking-wider text-muted-foreground">{t(`roles.${m.author.role}`, { defaultValue: m.author.role })}</span> : null}
          <time className="text-[11px] text-muted-foreground" dateTime={new Date(m.createdAt).toISOString()}>{fmtShortTime(m.createdAt)}</time>
          {m.editedAt && !removed ? <span className="text-[11px] text-muted-foreground">({t('common.edited')})</span> : null}
        </div>
        {removed && <p className="text-[13px] italic text-muted-foreground">{m.removedBy === 'moderator' ? t('message.removedModerator') : t('message.removedSelf')}</p>}
        {hidden && !m.body && <p className="text-[13px] italic text-muted-foreground">{t('message.hiddenPlaceholder')}</p>}
        {hidden && m.body && <p className="mb-1 flex items-center gap-1 text-[11.5px] text-muted-foreground"><EyeOff className="h-3.5 w-3.5" aria-hidden="true" />{t('message.hiddenNote')}</p>}
        {!removed && (m.body && !editing) ? <Body m={m} /> : null}
        {editing && (
          <div className="mt-1 space-y-2">
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} className="w-full rounded-md border border-border bg-input-background px-3 py-2 text-[13.5px] text-foreground focus:border-primary focus:outline-none" />
            <div className="flex gap-2">
              <Button size="sm" isLoading={busy} onClick={() => run(async () => { await actions.edit(m.id, draft); setEditing(false); })}><Check className="h-3.5 w-3.5" />{t('message.saveEdit')}</Button>
              <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setDraft(m.body); }}><X className="h-3.5 w-3.5" />{t('common.cancel')}</Button>
            </div>
          </div>
        )}
        {m.attachments && m.attachments.length > 0 && <div className="mt-1.5 flex flex-wrap gap-2">{m.attachments.map((f) => <AttachmentImage key={f.uid} file={f} />)}</div>}
        {m.cards && m.cards.length > 0 && <div className="mt-2 grid max-w-3xl gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(14rem,100%),1fr))]">{m.cards.map((c, i) => <ShareCard key={`${c.type}-${c.id || c.url}-${i}`} card={c} onRequested={actions.refresh} />)}</div>}
        {err ? <p className="mt-1 text-[12px] text-red-400">{err}</p> : null}
        {!removed && !editing && (m.canEdit || m.canDelete || m.canHide) && (
          <div className="mt-1 flex flex-wrap items-center gap-1 opacity-100 sm:opacity-0 sm:transition-opacity sm:group-hover:opacity-100 sm:focus-within:opacity-100">
            {m.canEdit && <button type="button" onClick={() => { setDraft(m.body); setEditing(true); }} className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11.5px] text-muted-foreground hover:bg-secondary hover:text-foreground"><Pencil className="h-3 w-3" aria-hidden="true" />{t('message.edit')}</button>}
            {m.canDelete && <button type="button" disabled={busy} onClick={() => { if (window.confirm(t('message.confirmDelete'))) run(() => actions.remove(m.id)); }} className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11.5px] text-muted-foreground hover:bg-secondary hover:text-red-400"><Trash2 className="h-3 w-3" aria-hidden="true" />{t('message.delete')}</button>}
            {m.canHide && <button type="button" disabled={busy} onClick={() => run(() => actions.hide(m.id, !hidden))} className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11.5px] text-muted-foreground hover:bg-secondary hover:text-foreground"><ShieldAlert className="h-3 w-3" aria-hidden="true" />{hidden ? t('message.unhide') : t('message.hide')}</button>}
          </div>
        )}
      </div>
    </li>
  );
}

export function DayHeading({ at }) {
  return <li className="sticky top-0 z-10 -mx-1 my-2 flex items-center gap-3 bg-card px-1 py-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground" aria-hidden="false"><span className="h-px flex-1 bg-border" /><span>{fmtDate(at)}</span><span className="h-px flex-1 bg-border" /></li>;
}

export function MessageList({ messages, actions, moderator, empty, hasMore, onLoadOlder, scrollKey }) {
  const { t } = useTranslation('team');
  const endRef = useRef(null);
  const groups = useMemo(() => groupByDay(messages), [messages]);
  useEffect(() => { if (endRef.current && endRef.current.scrollIntoView) endRef.current.scrollIntoView({ block: 'end' }); }, [scrollKey, messages.length]);
  if (!messages.length) return <p className="px-2 py-8 text-center text-sm text-muted-foreground">{empty}</p>;
  return (
    <div>
      {hasMore && <div className="mb-2 text-center"><Button size="sm" variant="ghost" onClick={onLoadOlder}>{t('common.loadOlder')}</Button></div>}
      <ul className="space-y-0.5">
        {groups.map((g) => (
          <li key={g.day} className="list-none">
            <ul>
              <DayHeading at={g.at} />
              {g.items.map((m) => <MessageItem key={m.id} m={m} actions={actions} moderator={moderator} />)}
            </ul>
          </li>
        ))}
      </ul>
      <div ref={endRef} />
    </div>
  );
}
