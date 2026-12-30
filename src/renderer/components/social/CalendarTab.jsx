import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, ExternalLink, Plus } from 'lucide-react';
import { PLATFORM_NAMES } from '@/components/SocialIcons.jsx';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/Dialog.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { canMove, dayKey, firstDayOfWeek, monthDays, movedTo, postName, postPlatforms, postTone, postsByDay, startMonth } from '@/lib/socialDash.mjs';
import { canEdit, isoToLocalInput, localInputToIso } from '@/lib/socialPosts.mjs';
import PlatformBadge from './PlatformBadge.jsx';
import PostStatus, { TONE_COLOR, ToneLabel, toneStyle } from './PostStatus.jsx';
import PostThumb from './PostThumb.jsx';
import QueueTab from './QueueTab.jsx';
import { dangerStyle, fieldCls, hintCls, issueText, labelCls, primaryBtn, secondaryBtn } from './ui.js';

const TONES = ['scheduled', 'published', 'failed', 'draft'];
const iconBtn = 'h-10 w-10 rounded-lg grid place-items-center text-foreground hover:bg-secondary';

function PostDialog({ post, onClose, onEdit, onChanged, t, tp, locale }) {
  const [when, setWhen] = useState(isoToLocalInput(post.scheduledAt));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(fn) { setBusy(true); setErr(''); try { const e = await fn(); if (e) setErr(e); else onChanged(); } catch (e) { setErr(e.message); } finally { setBusy(false); } }
  const move = () => run(async () => {
    const at = localInputToIso(when);
    if (!at || new Date(at) <= new Date()) return t('calendar.past');
    const r = await softglazeApi.social.schedulePost({ id: post.id, scheduledAt: at });
    return r && r.ok === false ? (r.issues || []).map((i) => issueText(tp, i)).join(' ') || t('calendar.cannotMove') : null;
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent title={postName(post)} className="max-w-lg">
        <DialogHeader><DialogTitle>{postName(post)}</DialogTitle></DialogHeader>
        <DialogBody className="space-y-4">
          <div className="flex gap-4">
            <PostThumb post={post} className="h-36 w-24" />
            <div className="min-w-0 space-y-2">
              <PostStatus post={post} />
              {post.scheduledAt && <p className="text-[13.5px] font-semibold text-foreground">{new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'short' }).format(new Date(post.scheduledAt))}</p>}
              {post.personTitle && <p className="text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{post.personTitle}</p>}
            </div>
          </div>
          <ul className="divide-y divide-border border-y border-border">
            {post.targets.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 py-2 text-[13px] text-foreground">
                <PlatformBadge platform={x.platform} /><span className="flex-1 min-w-0 truncate">{x.handle || PLATFORM_NAMES[x.platform]}</span>
                {x.permalink && <a className="inline-flex items-center gap-1 min-h-8 text-primary font-semibold" href={x.permalink} target="_blank" rel="noreferrer">{t('calendar.openPost')}<ExternalLink className="w-3.5 h-3.5" aria-hidden="true" /></a>}
                {x.status === 'failed' && <span className="basis-full text-[12.5px]" style={dangerStyle}>{x.errorCode ? tp(`errors.${x.errorCode}`, { defaultValue: x.error || x.errorCode }) : x.error}</span>}
              </li>
            ))}
          </ul>
          {canMove(post) && (
            <div>
              <label className={labelCls} htmlFor="cal-when">{t('calendar.when')}</label>
              <div className="flex gap-2"><input id="cal-when" type="datetime-local" className={fieldCls} value={when} min={isoToLocalInput(new Date().toISOString())} onChange={(e) => setWhen(e.target.value)} />
                <button type="button" className={secondaryBtn} disabled={busy || when === isoToLocalInput(post.scheduledAt)} onClick={move}>{t('calendar.move')}</button></div>
            </div>
          )}
          {err && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{err}</p>}
        </DialogBody>
        <DialogFooter>
          <button type="button" className={secondaryBtn} onClick={onClose}>{t('calendar.close')}</button>
          {post.targets.some((x) => x.status === 'failed') && <button type="button" className={primaryBtn} disabled={busy} onClick={() => run(async () => { await softglazeApi.social.retryPost({ id: post.id }); return null; })}>{t('calendar.retry')}</button>}
          {canEdit(post) && <button type="button" className={primaryBtn} onClick={() => onEdit(post)}>{t('calendar.edit')}</button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Every post of a month; a waiting post moves to another day by dragging (or from its window, for keyboard and touch).
export default function CalendarTab({ people, refreshKey, openId, onEdit, onNew }) {
  const { t, i18n } = useTranslation('socialDash');
  const tp = useTranslation('socialPosts').t;
  const locale = i18n.language;
  const [view, setView] = useState('month');
  const [month, setMonth] = useState(() => startMonth(firstDayOfWeek(locale)));
  const [posts, setPosts] = useState([]);
  const [person, setPerson] = useState('');
  const [tone, setTone] = useState('');
  const [open, setOpen] = useState(null);
  const [over, setOver] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const drag = useRef(null);
  const seq = useRef(0);
  const today = dayKey(new Date());
  const first = useMemo(() => firstDayOfWeek(locale), [locale]);
  const days = useMemo(() => monthDays(month.getFullYear(), month.getMonth(), first), [month, first]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const end = days[days.length - 1].date;
      const r = await softglazeApi.social.listPosts({ from: days[0].date.toISOString(), to: new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1).toISOString(), ...(person ? { profileId: Number(person) } : {}) });
      if (mine === seq.current) { setPosts(r.posts || []); setError(''); }
    } catch (e) { if (mine === seq.current) setError(e.message); }
  }, [days, person]);
  useEffect(() => { load(); return () => { seq.current += 1; }; }, [load, refreshKey]);
  useEffect(() => softglazeApi.social.onPostEvent((ev) => { if (ev.type === 'post' || (ev.type === 'target' && ['published', 'failed', 'queued'].includes(ev.status))) load(); }), [load]);

  // Opened from Home: show that post, and its month.
  useEffect(() => {
    if (!openId) return;
    softglazeApi.social.listPosts({}).then((r) => {
      const p = (r.posts || []).find((x) => x.id === openId);
      if (!p) return;
      if (p.scheduledAt) { const d = new Date(p.scheduledAt); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)); }
      setOpen(p);
    }).catch(() => {});
  }, [openId]);

  const byDay = useMemo(() => postsByDay(posts.filter((p) => !tone || postTone(p) === tone)), [posts, tone]);
  const date = (d, o) => new Intl.DateTimeFormat(locale, o).format(d);
  const step = (n) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1));

  async function drop(day) {
    const p = drag.current; drag.current = null; setOver('');
    if (!p || dayKey(p.scheduledAt) === day.key) return;
    const at = movedTo(p.scheduledAt, day.key);
    setNote(''); setError('');
    if (!at) { setError(t('calendar.past')); return; }
    try {
      const r = await softglazeApi.social.schedulePost({ id: p.id, scheduledAt: at });
      if (r && r.ok === false) setError((r.issues || []).map((i) => issueText(tp, i)).join(' ') || t('calendar.cannotMove'));
      else setNote(t('calendar.moved', { date: date(day.date, { weekday: 'long', day: 'numeric', month: 'long' }) }));
    } catch (e) { setError(e.message); }
    load();
  }

  const item = (p, compact) => {
    const tn = postTone(p); const movable = canMove(p);
    return (
      <button key={p.id} type="button" draggable={movable} onDragStart={(e) => { drag.current = p; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(p.id)); }} onDragEnd={() => { drag.current = null; setOver(''); }}
        onClick={() => setOpen(p)} style={{ ...toneStyle(tn), borderInlineStart: `3px solid ${TONE_COLOR[tn]}` }} title={`${date(new Date(p.scheduledAt), { hour: 'numeric', minute: '2-digit' })} ${postName(p)} (${t(`calendar.${tn}`)})`}
        className={`w-full flex items-center gap-1 rounded-md px-1.5 text-start text-foreground hover:brightness-110 ${compact ? 'min-h-7 text-[12px]' : 'min-h-11 text-[13.5px] gap-2'} ${movable ? 'cursor-grab' : ''}`}>
        {postPlatforms(p).slice(0, compact ? 2 : 6).map((x) => <PlatformBadge key={x} platform={x} size="xs" />)}
        {!compact && <span className="shrink-0 text-muted-foreground">{date(new Date(p.scheduledAt), { hour: 'numeric', minute: '2-digit' })}</span>}
        <span className="truncate font-medium" dir="auto">{postName(p)}</span><span className="sr-only">{t(`calendar.${tn}`)}</span>
      </button>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {view === 'month' && (
          <div className="flex flex-wrap items-center gap-1 me-auto">
            <button type="button" className={iconBtn} aria-label={t('calendar.previous')} onClick={() => step(-1)}><ChevronLeft className="w-5 h-5 rtl:rotate-180" aria-hidden="true" /></button>
            <h2 className="min-w-36 text-center text-[16px] font-semibold text-foreground" aria-live="polite">{date(month, { month: 'long', year: 'numeric' })}</h2>
            <button type="button" className={iconBtn} aria-label={t('calendar.next')} onClick={() => step(1)}><ChevronRight className="w-5 h-5 rtl:rotate-180" aria-hidden="true" /></button>
            <button type="button" className={secondaryBtn} onClick={() => setMonth(startMonth(first))}>{t('calendar.today')}</button>
          </div>
        )}
        {view === 'month' && (
          <>
            {people.length > 1 && (
              <select aria-label={t('compose.show')} className={`${fieldCls} flex-1 basis-32 sm:flex-none sm:w-52`} value={person} onChange={(e) => setPerson(e.target.value)}>
                <option value="">{t('compose.everyone')}</option>{people.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              </select>
            )}
            <select aria-label={t('calendar.status')} className={`${fieldCls} flex-1 basis-32 sm:flex-none sm:w-40`} value={tone} onChange={(e) => setTone(e.target.value)}>
              <option value="">{t('calendar.anyStatus')}</option>{TONES.map((x) => <option key={x} value={x}>{t(`calendar.${x}`)}</option>)}
            </select>
          </>
        )}
        <div role="group" aria-label={t('calendar.view')} className={`inline-flex rounded-lg border border-border p-0.5 bg-card ${view === 'list' ? 'ms-auto' : ''}`}>
          {['month', 'list'].map((v) => <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={`min-h-9 px-3 rounded-md text-[13px] font-semibold ${view === v ? 'bg-primary text-white' : 'text-muted-foreground hover:text-foreground'}`}>{t(`calendar.${v}`)}</button>)}
        </div>
      </div>
      {error && <p role="alert" className="text-[13px]" style={dangerStyle}>{error}</p>}
      {note && <p role="status" className="text-[13px] text-foreground">{note}</p>}

      {view === 'list' ? <QueueTab profiles={people} refreshKey={refreshKey} onEdit={onEdit} /> : (
        <>
          {/* From md up: the month. On a phone: the days that have posts, one under the other. */}
          <div className="hidden md:grid grid-cols-7 rounded-xl border border-border bg-card overflow-hidden">
            {days.slice(0, 7).map((d) => <div key={d.key} className="px-2.5 py-2 text-[12px] font-semibold text-muted-foreground bg-secondary/50 border-b border-border truncate">{date(d.date, { weekday: 'long' })}</div>)}
            {days.map((d, i) => {
              const list = byDay.get(d.key) || []; const past = d.key < today;
              return (
                <div key={d.key} data-day={d.key} onDragOver={(e) => { if (drag.current) { e.preventDefault(); if (over !== d.key) setOver(d.key); } }} onDrop={(e) => { e.preventDefault(); drop(d); }}
                  className={`group min-w-0 min-h-28 p-1.5 space-y-1 border-border ${i % 7 ? 'border-s' : ''} ${i >= 7 ? 'border-t' : ''} ${past ? 'bg-secondary/30' : ''} ${over === d.key ? 'ring-2 ring-inset ring-primary' : ''}`}>
                  <div className="flex items-center justify-between h-7">
                    <span className={`min-w-6 h-6 px-1 grid place-items-center text-[12.5px] font-semibold ${d.key === today ? 'rounded-full bg-primary text-white' : d.inMonth ? 'text-foreground' : 'text-muted-foreground'}`}>{d.date.getDate()}</span>
                    {!past && <button type="button" className="h-7 w-7 grid place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100" aria-label={t('calendar.add', { date: date(d.date, { day: 'numeric', month: 'long' }) })} onClick={() => onNew(d.key)}><Plus className="w-4 h-4" aria-hidden="true" /></button>}
                  </div>
                  {list.slice(0, 3).map((p) => item(p, true))}
                  {list.length > 3 && <button type="button" className="min-h-6 px-1.5 text-[12px] font-semibold text-primary" onClick={() => setView('list')}>{t('calendar.more', { n: list.length - 3 })}</button>}
                </div>
              );
            })}
          </div>
          <div className="md:hidden space-y-3">
            {days.filter((d) => byDay.has(d.key)).map((d) => <section key={d.key}><h3 className="mb-1.5 text-[13px] font-semibold text-muted-foreground">{date(d.date, { weekday: 'long', day: 'numeric', month: 'long' })}</h3><div className="space-y-1.5">{byDay.get(d.key).map((p) => item(p, false))}</div></section>)}
            {byDay.size === 0 && <p className="rounded-xl border border-border bg-card p-5 text-[13px] text-muted-foreground">{tp('queue.emptyTitle')}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">{TONES.map((x) => <ToneLabel key={x} tone={x} />)}<span className={`hidden md:inline ms-1 ${hintCls}`}>{t('calendar.hint')}</span></div>
        </>
      )}
      {open && <PostDialog key={open.id} post={open} t={t} tp={tp} locale={locale} onClose={() => setOpen(null)} onEdit={(p) => { setOpen(null); onEdit(p); }} onChanged={() => { setOpen(null); load(); }} />}
    </div>
  );
}
