import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, WandSparkles } from 'lucide-react';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/Dialog.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { addDays, canMove, change, dayKey, fillIdeas, isPlanned, movedTo, postName, postPlatforms, postTone, recentEvents, weekOf } from '@/lib/socialDash.mjs';
import { issueText } from './ui.js';
import PlatformBadge from './PlatformBadge.jsx';
import PostThumb from './PostThumb.jsx';
import { TONE_COLOR, toneStyle } from './PostStatus.jsx';
import { dangerStyle, primaryBtn, secondaryBtn } from './ui.js';

const card = 'rounded-xl border border-border bg-card';
const ROWS = 8;
const names = (list, max = 4) => list.slice(0, max).join(', ') + (list.length > max ? ` +${list.length - max}` : '');

export function Initial({ name }) {
  return <span className="h-8 w-8 rounded-full bg-primary/10 text-primary grid place-items-center text-[13px] font-bold shrink-0" aria-hidden="true">{String(name || '?').trim().slice(0, 1).toUpperCase()}</span>;
}

function FillDialog({ ideas, onClose, onDone, t, tp, locale }) {
  const [off, setOff] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const chosen = ideas.filter((i) => !off.has(i.post.id));
  async function go() {
    setBusy(true); setErr('');
    const bad = []; let n = 0;
    for (const i of chosen) {
      try { const r = await softglazeApi.social.schedulePost({ id: i.post.id, scheduledAt: i.at }); if (r && r.ok === false) bad.push({ name: postName(i.post), why: (r.issues || []).map((x) => issueText(tp, x)).join(' ') }); else n += 1; } catch (e) { bad.push({ name: postName(i.post), why: e.message }); }
    }
    setBusy(false);
    onDone([n ? t('team.fillDone', { n }) : '', bad.length ? `${t('team.fillFailed', { names: names(bad.map((b) => b.name)) })} ${bad[0].why}` : ''].filter(Boolean).join(' '), bad.length > 0);
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={t('team.fill')} className="max-w-lg">
        <DialogHeader><DialogTitle>{t('team.fill')}</DialogTitle><DialogDescription>{t('team.fillIntro')}</DialogDescription></DialogHeader>
        <DialogBody>
          <ul className="divide-y divide-border max-h-96 overflow-y-auto">
            {ideas.map((i) => (
              <li key={i.post.id}><label className="flex items-center gap-3 py-2.5 cursor-pointer">
                <input type="checkbox" className="h-4 w-4 shrink-0 accent-[var(--primary)]" checked={!off.has(i.post.id)} onChange={(e) => setOff((s) => { const n = new Set(s); if (e.target.checked) n.delete(i.post.id); else n.add(i.post.id); return n; })} />
                <PostThumb post={i.post} />
                <span className="min-w-0"><span className="block truncate text-[13.5px] font-semibold text-foreground" dir="auto">{postName(i.post)}</span>
                  <span className="block truncate text-[12.5px] text-muted-foreground">{i.person.title} · {new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(i.at))}</span></span>
              </label></li>
            ))}
          </ul>
          {err && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{err}</p>}
        </DialogBody>
        <DialogFooter><button type="button" className={secondaryBtn} disabled={busy} onClick={onClose}>{t('people.cancel')}</button><button type="button" className={primaryBtn} disabled={busy || !chosen.length} onClick={go}>{t('team.fillGo')}</button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Spark({ values }) {
  const max = Math.max(1, ...values);
  return <span className="flex items-end gap-0.5 h-6 w-14 shrink-0" aria-hidden="true">{values.map((v, i) => <span key={i} className="flex-1 rounded-t-sm bg-primary" style={{ height: `${Math.max(6, (v / max) * 100)}%`, opacity: v ? 1 : 0.35 }} />)}</span>;
}

// The top of Home when there are several people: who has nothing planned tomorrow, and drafts that could fill the gaps.
export function TeamBrief({ people, posts, accounts, canPost, onChanged, t, tp, locale }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState(null);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => dayKey(addDays(new Date(), i))), []);
  const week = useMemo(() => weekOf(people, posts, days), [people, posts, days]);
  const ideas = useMemo(() => fillIdeas(week, posts, new Map(accounts.map((a) => [a.id, a])), days), [week, posts, accounts, days]);
  const idle = week.filter((w) => w.empty.includes(days[1])).map((w) => w.person.title);
  return (
    <section className="rounded-xl bg-primary/10 px-4 py-3.5 flex flex-wrap items-center gap-x-5 gap-y-3" aria-labelledby="social-brief">
      <div className="min-w-0 flex-1 basis-72">
        <h3 id="social-brief" className="text-[16px] font-semibold text-foreground [overflow-wrap:anywhere]" title={idle.length > 4 ? idle.join(', ') : undefined}>{idle.length ? t('team.nobodyTomorrow', { names: names(idle) }) : t('team.allReady')}</h3>
        <p className="mt-0.5 text-[13px] text-muted-foreground">{t('team.drafts', { n: ideas.length })}</p>
        {note && <p role={note.bad ? 'alert' : 'status'} className="mt-1 text-[13px] text-foreground" style={note.bad ? dangerStyle : undefined}>{note.text}</p>}
      </div>
      {ideas.length > 0 && canPost && <button type="button" className={`${secondaryBtn} bg-card`} onClick={() => { setNote(null); setOpen(true); }}><WandSparkles className="w-4 h-4" aria-hidden="true" />{t('team.fill')}</button>}
      {open && <FillDialog ideas={ideas} t={t} tp={tp} locale={locale} onClose={() => setOpen(false)} onDone={(text, bad) => { setOpen(false); setNote({ text, bad }); onChanged(); }} />}
    </section>
  );
}

export function TeamNumbers({ people, posts, totals, t, tp, locale, signedPercent }) {
  const now = new Date(); const today = dayKey(now); const end = addDays(now, 7);
  const num = (n) => new Intl.NumberFormat(locale).format(n);
  const todays = posts.filter((p) => p.scheduledAt && dayKey(p.scheduledAt) === today);
  const has = totals && totals.withStats;
  const best = has ? Object.values(totals.gainedByPerson).sort((a, b) => b.totals.views - a.totals.views)[0] : null;
  const diff = has && totals.previous ? change(totals.gainedTotal.views, totals.previous.views) : null;
  void people;
  const items = [
    [t('team.outToday'), num(todays.filter((p) => p.status === 'scheduled').length), t('team.posted', { n: todays.filter((p) => postTone(p) === 'published').length })],
    [t('team.planned'), num(posts.filter((p) => p.status === 'scheduled' && new Date(p.scheduledAt) > now && new Date(p.scheduledAt) < end).length), t('team.waiting', { n: posts.filter((p) => p.status === 'draft').length })],
    [t('team.views'), has ? num(totals.gainedTotal.views) : '0', diff != null ? t('results.before', { p: signedPercent(diff, locale), n: 7 }) : ''],
    [t('team.most'), best && best.totals.views > 0 ? best.person || tp('library.totals.noPerson') : '-', best && best.totals.views > 0 ? `${num(best.totals.views)} ${tp('library.stats.views')}` : '']
  ];
  return (
    <dl className={`${card} grid grid-cols-1 min-[420px]:grid-cols-2 xl:grid-cols-4 overflow-hidden`}>
      {items.map(([label, value, sub]) => (
        <div key={label} className="p-4 min-w-0 shadow-[0_0_0_0.5px_var(--border)]"><dt className="text-[12.5px] text-muted-foreground">{label}</dt>
          <dd className="text-[22px] leading-snug font-semibold text-foreground tabular-nums truncate" title={value}>{value}</dd><dd className="text-[12.5px] text-muted-foreground min-h-5">{sub}</dd></div>
      ))}
    </dl>
  );
}

// Every person against the next 7 days. A waiting post moves by dragging along its own row (or from its window in the Calendar).
export function TeamWeek({ people, posts, totals, canPost, onGo, onPerson, onChanged, t, tp, locale }) {
  const [all, setAll] = useState(false);
  const [over, setOver] = useState('');
  const [error, setError] = useState('');
  const drag = useRef(null);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(new Date(), i)), []);
  const keys = useMemo(() => days.map(dayKey), [days]);
  const week = useMemo(() => weekOf(people, posts, keys), [people, posts, keys]);
  const fmt = (d, o) => new Intl.DateTimeFormat(locale, o).format(d);
  const head = (i) => (i === 0 ? t('calendar.today') : fmt(days[i], { weekday: 'short', day: 'numeric' }));

  async function drop(person, day) {
    const p = drag.current; drag.current = null; setOver('');
    if (!p || p.profileId !== person.id || dayKey(p.scheduledAt) === day) return;
    const at = movedTo(p.scheduledAt, day);
    setError('');
    if (!at) { setError(t('calendar.past')); return; }
    try { const r = await softglazeApi.social.schedulePost({ id: p.id, scheduledAt: at }); if (r && r.ok === false) setError((r.issues || []).map((i) => issueText(tp, i)).join(' ') || t('calendar.cannotMove')); } catch (e) { setError(e.message); }
    onChanged();
  }
  const cell = (w, i) => {
    const k = keys[i]; const list = w.byDay.get(k) || []; const id = `${w.person.id}|${k}`;
    const droppable = () => drag.current && drag.current.profileId === w.person.id;
    return (
      <div key={k} data-cell={id} onDragOver={(e) => { if (droppable()) { e.preventDefault(); if (over !== id) setOver(id); } }} onDrop={(e) => { e.preventDefault(); drop(w.person, k); }}
        className={`min-w-0 p-1 flex flex-col justify-center gap-1 lg:min-h-16 lg:border-s border-border ${over === id ? 'ring-2 ring-inset ring-primary' : ''}`}>
        <span className="lg:hidden px-1 text-[12px] font-semibold text-muted-foreground">{head(i)}</span>
        {list.slice(0, 2).map((p) => {
          const tone = postTone(p); const movable = canPost && canMove(p);
          return (
            <button key={p.id} type="button" draggable={movable} onDragStart={(e) => { drag.current = p; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(p.id)); }} onDragEnd={() => { drag.current = null; setOver(''); }} onClick={() => onGo('calendar', { open: p.id })}
              title={`${fmt(new Date(p.scheduledAt), { hour: 'numeric', minute: '2-digit' })} ${postName(p)} (${t(`calendar.${tone}`)})`} style={{ ...toneStyle(tone), borderInlineStart: `3px solid ${TONE_COLOR[tone]}` }}
              className={`w-full min-h-11 lg:min-h-10 rounded-md px-1.5 py-1 text-start text-[12px] leading-tight text-foreground hover:brightness-110 ${movable ? 'cursor-grab' : ''}`}>
              <span className="flex items-center gap-1 text-muted-foreground">{postPlatforms(p).slice(0, 2).map((x) => <PlatformBadge key={x} platform={x} size="xs" />)}<span className="truncate">{fmt(new Date(p.scheduledAt), { hour: 'numeric', minute: '2-digit' })}</span></span>
              <span className="block truncate font-semibold mt-0.5" dir="auto">{postName(p)}</span><span className="sr-only">{t(`calendar.${tone}`)}</span>
            </button>
          );
        })}
        {list.length > 2 && <button type="button" className="min-h-7 text-[12px] font-semibold text-primary" onClick={() => onGo('calendar')}>{t('calendar.more', { n: list.length - 2 })}</button>}
        {!list.some(isPlanned) && canPost && <button type="button" aria-label={t('team.addFor', { name: w.person.title, date: fmt(days[i], { day: 'numeric', month: 'long' }) })} onClick={() => onGo('compose', { day: k, person: w.person.id })}
          className="w-full min-h-10 flex-1 grid place-items-center rounded-md text-muted-foreground/70 border border-dashed border-border lg:border-transparent hover:text-primary hover:bg-primary/10"><Plus className="w-4 h-4" aria-hidden="true" /></button>}
      </div>
    );
  };
  const cols = 'lg:grid-cols-[minmax(10rem,13rem)_repeat(7,minmax(5.5rem,1fr))_9rem]';
  return (
    <section className={`${card} overflow-hidden`} aria-labelledby="social-team-week">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3 border-b border-border"><h3 id="social-team-week" className="text-[15px] font-semibold text-foreground">{t('team.week')}</h3>{canPost && <p className="hidden lg:block text-[12.5px] text-muted-foreground">{t('team.hint')}</p>}</header>
      {error && <p role="alert" className="px-4 py-2 text-[13px]" style={dangerStyle}>{error}</p>}
      <div className="lg:overflow-x-auto relative"><div className="lg:min-w-[60rem]">
        <div className={`hidden lg:grid ${cols} border-b border-border text-[12.5px] font-semibold text-muted-foreground`} aria-hidden="true"><span className="px-4 py-2">{t('team.person')}</span>{keys.map((k, i) => <span key={k} className={`px-2 py-2 border-s border-border truncate ${i === 0 ? 'text-primary' : ''}`}>{head(i)}</span>)}<span className="px-3 py-2 border-s border-border truncate">{t('team.views')}</span></div>
        {(all ? week : week.slice(0, ROWS)).map((w) => {
          const g = totals && totals.gainedByPerson ? totals.gainedByPerson[w.person.id] : null;
          return (
            <div key={w.person.id} role="group" aria-label={w.person.title} className={`grid grid-cols-2 min-[560px]:grid-cols-4 ${cols} border-b border-border last:border-b-0 p-2 lg:p-0`}>
              <button type="button" onClick={() => onPerson(w.person.id)} className="col-span-full lg:col-span-1 min-w-0 flex items-center gap-2.5 px-2 lg:px-3 py-2 text-start rounded-md lg:rounded-none hover:bg-secondary/50"><Initial name={w.person.title} />
                <span className="min-w-0"><span className="block truncate text-[13.5px] font-semibold text-foreground" title={w.person.title}>{w.person.title}</span><span className="block text-[12px] text-muted-foreground">{w.empty.length ? t('team.empty', { n: w.empty.length }) : t('team.full')}</span></span></button>
              {keys.map((_, i) => cell(w, i))}
              <div className="col-span-full lg:col-span-1 flex items-center justify-between gap-2 px-3 py-2 lg:border-s border-border"><span className="lg:hidden text-[12.5px] text-muted-foreground">{t('team.views')}</span><span className="text-[13.5px] font-semibold text-foreground tabular-nums">{new Intl.NumberFormat(locale).format(g ? g.totals.views : 0)}</span><Spark values={g ? g.views : keys.map(() => 0)} /></div>
            </div>
          );
        })}
      </div></div>
      {!all && week.length > ROWS && <button type="button" className="w-full min-h-11 border-t border-border text-[13px] font-semibold text-primary hover:bg-primary/5" onClick={() => setAll(true)}>{t('team.showAll', { n: week.length })}</button>}
    </section>
  );
}

export function TeamNews({ posts, members, t, locale, onGo }) {
  const list = useMemo(() => recentEvents(posts), [posts]);
  const who = new Map(members.map((m) => [m.id, m.name]));
  const when = (iso) => new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
  return (
    <section className={card} aria-labelledby="social-news">
      <h3 id="social-news" className="px-4 py-3.5 border-b border-border text-[15px] font-semibold text-foreground">{t('team.happened')}</h3>
      {list.length === 0 ? <p className="px-4 py-5 text-[13px] text-muted-foreground">{t('team.nothing')}</p> : (
        <ul className="divide-y divide-border">
          {list.map((e) => (
            <li key={`${e.kind}${e.post.id}`}><button type="button" onClick={() => onGo('calendar', { open: e.post.id })} className="w-full text-start flex items-center gap-3 px-4 py-2.5 hover:bg-secondary/50">
              <span className="h-2 w-2 rounded-full shrink-0" style={{ background: e.kind === 'failed' ? 'var(--destructive)' : e.kind === 'published' ? 'var(--success)' : 'var(--primary)' }} aria-hidden="true" />
              <span className="min-w-0 flex-1"><span className="block text-[13.5px] text-foreground line-clamp-2 [overflow-wrap:anywhere]">{e.kind === 'failed' ? t('home.failed', { title: postName(e.post) }) : t(`team.${e.kind}`, { title: postName(e.post) })}</span>
                <span className="block text-[12.5px] text-muted-foreground">{[e.post.personTitle, when(e.at), e.kind === 'added' ? who.get(e.post.createdBy) : null].filter(Boolean).join(' · ')}</span></span>
              <span className="flex gap-1 shrink-0">{e.platforms.map((x) => <PlatformBadge key={x} platform={x} size="xs" />)}</span></button></li>
          ))}
        </ul>
      )}
    </section>
  );
}
