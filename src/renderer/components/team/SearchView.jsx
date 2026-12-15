import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Search } from 'lucide-react';
import { teamCall } from '@/lib/useTeam.js';
import { teamErrorText, dayBoundary } from '@/lib/teamUi.mjs';
import { MessageItem } from './parts.jsx';
import { TaskRow } from './TaskParts.jsx';

export default function SearchView({ people }) {
  const { t } = useTranslation('team');
  const [q, setQ] = useState('');
  const [member, setMember] = useState('');
  const [channel, setChannel] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [hasLink, setHasLink] = useState(false);
  const [channels, setChannels] = useState([]);
  const [result, setResult] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { teamCall('conversations', {}).then((c) => setChannels(c.channels)).catch(() => {}); }, []);
  const filtered = Boolean(member || channel || from || to || hasLink);
  useEffect(() => {
    if (q.trim().length < 2 && !filtered) { setResult(null); return undefined; }
    const timer = setTimeout(() => {
      teamCall('search', { q, memberId: member ? Number(member) : null, conversationId: channel ? Number(channel) : null, from: dayBoundary(from), to: dayBoundary(to, true), hasLink })
        .then((r) => { setResult(r); setErr(''); }).catch((e) => setErr(teamErrorText(e, (k, o) => t(k, o))));
    }, 250);
    return () => clearTimeout(timer);
  }, [q, member, channel, from, to, hasLink, filtered, t]);
  const actions = { edit: async () => {}, remove: async () => {}, hide: async () => {}, refresh: () => {} };
  const where = (w) => (w.kind === 'channel' ? t('search.inChannel', { name: w.title }) : w.kind === 'direct' ? t('search.inDirect') : w.kind === 'thread' ? t('search.inThread', { title: w.title }) : t(`tabs.${w.kind === 'announce' ? 'announcements' : 'inbox'}`));
  const field = 'rounded-md border border-border bg-input-background px-2.5 py-1.5 text-[13px] focus:border-primary focus:outline-none';
  return (
    <div className="space-y-4">
      <div className="relative"><Search className="pointer-events-none absolute inset-s-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('search.placeholder')} aria-label={t('search.placeholder')} className={`${field} w-full ps-9 py-2.5 text-[14px]`} /></div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <label className="text-[11.5px] text-muted-foreground">{t('search.member')}<select value={member} onChange={(e) => setMember(e.target.value)} className={`${field} mt-1 w-full`}><option value="">{t('search.anyone')}</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label className="text-[11.5px] text-muted-foreground">{t('search.channel')}<select value={channel} onChange={(e) => setChannel(e.target.value)} className={`${field} mt-1 w-full`}><option value="">{t('search.anywhere')}</option>{channels.map((c) => <option key={c.id} value={c.id}>#{c.title}</option>)}</select></label>
        <label className="text-[11.5px] text-muted-foreground">{t('search.from')}<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={`${field} mt-1 w-full`} /></label>
        <label className="text-[11.5px] text-muted-foreground">{t('search.to')}<input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={`${field} mt-1 w-full`} /></label>
        <label className="flex items-end gap-2 pb-2 text-[12.5px] text-muted-foreground"><input type="checkbox" checked={hasLink} onChange={(e) => setHasLink(e.target.checked)} className="accent-blue-500" />{t('search.hasLink')}</label>
      </div>
      {err && <p role="alert" className="text-sm text-red-400">{err}</p>}
      {!result && !err && <p className="px-2 py-10 text-center text-sm text-muted-foreground">{t('search.typeMore')}</p>}
      {result && !result.messages.length && !result.tasks.length && <p className="px-2 py-10 text-center text-sm text-muted-foreground">{t('search.empty')}</p>}
      {result && result.messages.length > 0 && (
        <section><h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t('search.messages')}</h3>
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">{result.messages.map((m) => <li key={m.id} className="p-1.5"><p className="px-2 pt-1 text-[11px] text-muted-foreground">{where(m.where)}</p><ul><MessageItem m={m} actions={actions} /></ul></li>)}</ul></section>
      )}
      {result && result.tasks.length > 0 && <section><h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t('search.tasks')}</h3><ul className="space-y-2">{result.tasks.map((k) => <TaskRow key={k.id} task={k} onChange={() => {}} />)}</ul></section>}
    </div>
  );
}
