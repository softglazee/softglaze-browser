import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, FileSpreadsheet, Plus, RefreshCw } from 'lucide-react';
import { PLATFORM_NAMES } from '@/components/SocialIcons.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { addDays, change, dayKey, postName, postPlatforms, postTone, postsByDay } from '@/lib/socialDash.mjs';
import DayBars from './DayBars.jsx';
import PlatformBadge from './PlatformBadge.jsx';
import PostStatus from './PostStatus.jsx';
import PostThumb from './PostThumb.jsx';
import { TeamBrief, TeamNews, TeamNumbers, TeamWeek } from './TeamHome.jsx';
import { dangerStyle, hintCls, primaryBtn, secondaryBtn } from './ui.js';

const card = 'rounded-xl border border-border bg-card';
const linkBtn = 'min-h-9 px-2 rounded-md text-[13px] font-semibold text-primary hover:bg-primary/10';

export function signedPercent(v, locale) { return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' }).format(v); }

function FirstSteps({ onGo, t }) {
  const steps = [['connect', 'accounts'], ['video', 'compose'], ['time', 'calendar']];
  return (
    <section aria-labelledby="social-start">
      <h2 id="social-start" className="text-[19px] font-semibold text-foreground">{t('start.title')}</h2>
      <p className="mt-1 text-[13.5px] text-muted-foreground">{t('start.intro')}</p>
      <ol className="mt-4 grid gap-4 md:grid-cols-3">
        {steps.map(([id, tab], i) => (
          <li key={id} className={`${card} p-5 flex flex-col items-start`}>
            <span className="h-8 w-8 rounded-full bg-primary/10 text-primary grid place-items-center text-[14px] font-bold" aria-hidden="true">{i + 1}</span>
            <h3 className="mt-3 text-[15px] font-semibold text-foreground">{t(`start.${id}`)}</h3>
            <p className="mt-1 mb-4 text-[13px] text-muted-foreground leading-relaxed">{t(`start.${id}Body`)}</p>
            <button type="button" className={`mt-auto ${i === 0 ? primaryBtn : secondaryBtn}`} onClick={() => onGo(tab)}>{i === 0 ? t('start.connect') : t(`tabs.${tab}`)}</button>
          </li>
        ))}
      </ol>
    </section>
  );
}

// What matters now: problems first, then today, the week and the new views. onGo(tab, options) opens another tab.
export default function HomeTab({ accounts, people = [], members = [], refreshKey, busy, denyConnect, canPost = true, onGo, onPerson, onReconnect }) {
  const { t, i18n } = useTranslation('socialDash');
  const tp = useTranslation('socialPosts').t;
  const locale = i18n.language;
  const [posts, setPosts] = useState(null);
  const [totals, setTotals] = useState(null);
  const [error, setError] = useState('');
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const today = dayKey(new Date());

  const load = useCallback(async () => {
    const now = new Date();
    try {
      const [p, tt] = await Promise.all([
        softglazeApi.social.listPosts({ from: addDays(now, -7).toISOString(), to: addDays(now, 8).toISOString(), overview: true }),
        softglazeApi.social.libraryTotals({ days: 7 }).catch(() => null)
      ]);
      if (live.current) { setPosts(p.posts || []); setTotals(tt); setError(''); }
    } catch (e) { if (live.current) setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load, refreshKey]);
  useEffect(() => softglazeApi.social.onPostEvent((ev) => { if (ev.type === 'post' || ev.type === 'stats' || (ev.type === 'target' && ['published', 'failed'].includes(ev.status))) load(); }), [load]);

  const byDay = useMemo(() => postsByDay(posts || []), [posts]);
  const time = (iso) => new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
  const date = (d, o) => new Intl.DateTimeFormat(locale, o).format(d);
  if (error) return <p role="alert" className="text-[13px]" style={dangerStyle}>{error}</p>;
  if (!posts) return <p className={hintCls}>{tp('loading')}</p>;
  if (accounts.length === 0) return <FirstSteps onGo={onGo} t={t} />;

  const failed = posts.filter((p) => postTone(p) === 'failed' && p.status !== 'draft');
  const broken = accounts.filter((a) => a.status !== 'connected');
  const waiting = posts.filter((p) => p.status === 'scheduled' && new Date(p.scheduledAt) > new Date()).length;
  const todays = byDay.get(today) || [];
  const gained = totals && totals.withStats ? totals.gainedTotal.views : null;
  const team = people.length > 1; // several people: everyone's week instead of one list of days
  const nameOf = new Map(people.map((p) => [p.id, p.title]));
  const shared = { posts, t, tp, locale };
  const diff = totals && totals.previous ? change(gained, totals.previous.views) : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 basis-64">
          <h2 className="text-[19px] font-semibold text-foreground">{t('home.today', { date: date(new Date(), { weekday: 'long', day: 'numeric', month: 'long' }) })}</h2>
          <p className="text-[13.5px] text-muted-foreground">{t('home.summary', { n: waiting })}</p>
        </div>
        <button type="button" className={secondaryBtn} onClick={() => onGo('bulk')}><FileSpreadsheet className="w-4 h-4" aria-hidden="true" />{t('tabs.bulk')}</button>
        <button type="button" className={primaryBtn} onClick={() => onGo('compose', {})}><Plus className="w-4 h-4" aria-hidden="true" />{t('tabs.compose')}</button>
      </div>

      {team && <TeamBrief {...shared} people={people} accounts={accounts} canPost={canPost} onChanged={load} />}
      {failed.length + broken.length > 0 && (
        <section className={`${card} overflow-hidden`} style={{ borderColor: 'color-mix(in srgb, var(--warning) 45%, var(--border))' }} aria-labelledby="social-needs">
          <h3 id="social-needs" className="flex items-center gap-2 px-4 py-3 text-[14px] font-semibold text-foreground" style={{ background: 'color-mix(in srgb, var(--warning) 12%, transparent)' }}>
            <AlertTriangle className="w-4 h-4" style={{ color: 'var(--warning)' }} aria-hidden="true" />{t('home.needs', { n: failed.length + broken.length })}
          </h3>
          <ul className="divide-y divide-border">
            {failed.map((p) => {
              const bad = p.targets.find((x) => x.status === 'failed') || {};
              return (
                <li key={`p${p.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                  <PostThumb post={p} />
                  <div className="min-w-0 flex-1 basis-52">
                    <p className="text-[13.5px] font-semibold text-foreground [overflow-wrap:anywhere]">{t('home.failed', { title: postName(p) })}</p>
                    <p className="text-[12.5px] text-muted-foreground">{PLATFORM_NAMES[bad.platform]}{p.personTitle ? ` · ${p.personTitle}` : ''}. {broken.some((a) => a.id === bad.socialAccountId) ? t('home.reconnectHint') : bad.errorCode ? tp(`errors.${bad.errorCode}`, { defaultValue: bad.error || bad.errorCode }) : bad.error}</p>
                  </div>
                  <button type="button" className={secondaryBtn} onClick={() => softglazeApi.social.retryPost({ id: p.id }).then(load).catch((e) => setError(e.message))}>{t('calendar.retry')}</button>
                </li>
              );
            })}
            {broken.map((a) => (
              <li key={`a${a.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                <PlatformBadge platform={a.platform} size="md" />
                <div className="min-w-0 flex-1 basis-52">
                  <p className="text-[13.5px] font-semibold text-foreground [overflow-wrap:anywhere]">{t('home.reconnect', { name: a.handle || a.displayName || PLATFORM_NAMES[a.platform] })}</p>
                  <p className="text-[12.5px] text-muted-foreground">{team && nameOf.get(a.profileId) ? `${nameOf.get(a.profileId)}. ` : ''}{t('home.reconnectHint')}</p>
                </div>
                <button type="button" className={secondaryBtn} disabled={busy || Boolean(denyConnect)} title={denyConnect || undefined} onClick={() => onReconnect(a)}><RefreshCw className="w-4 h-4" aria-hidden="true" />{t('home.fix')}</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {team && <TeamNumbers {...shared} people={people} totals={totals} signedPercent={signedPercent} />}
      {team && <TeamWeek {...shared} people={people} totals={totals} canPost={canPost} onGo={onGo} onPerson={onPerson} onChanged={load} />}
      <div className="grid gap-5 grid-cols-1 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] items-start">
        <div className="grid grid-cols-1 gap-5 min-w-0">
          <section className={card} aria-labelledby="social-today">
            <header className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-border"><h3 id="social-today" className="text-[15px] font-semibold text-foreground">{t('home.goingOut')}</h3><button type="button" className={linkBtn} onClick={() => onGo('calendar')}>{t('home.openCalendar')}</button></header>
            {todays.length === 0 ? <p className="px-4 py-5 text-[13px] text-muted-foreground">{t('home.nothingToday')}</p> : (
              <ul className="divide-y divide-border">
                {todays.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="w-full text-start flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 hover:bg-secondary/50" onClick={() => onGo('calendar', { open: p.id })}>
                      <PostThumb post={p} />
                      <span className="min-w-0 flex-1 basis-40">
                        <span className="block text-[13.5px] font-semibold text-foreground [overflow-wrap:anywhere] line-clamp-2">{postName(p)}</span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px] text-muted-foreground">{time(p.scheduledAt)}{postPlatforms(p).map((x) => <PlatformBadge key={x} platform={x} size="xs" />)}{p.personTitle}</span>
                      </span>
                      <PostStatus post={p} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className={card} aria-labelledby="social-views">
            <header className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-border"><h3 id="social-views" className="text-[15px] font-semibold text-foreground">{t('home.views')}</h3><button type="button" className={linkBtn} onClick={() => onGo('posts')}>{t('home.allResults')}</button></header>
            <div className="p-4">
              {gained == null ? <p className="text-[13px] text-muted-foreground">{t('home.noNumbers')}</p> : (
                <>
                  <p className="flex flex-wrap items-baseline gap-x-2.5"><span className="text-[30px] leading-tight font-bold text-foreground tabular-nums">{new Intl.NumberFormat(locale).format(gained)}</span>
                    {diff != null && <span className="text-[13px] text-muted-foreground">{t('results.before', { p: signedPercent(diff, locale), n: 7 })}</span>}</p>
                  <DayBars data={totals.gained.map((g) => ({ day: g.day, value: g.totals.views }))} label={t('home.views')} locale={locale} />
                </>
              )}
            </div>
          </section>
        </div>
        {team ? <TeamNews {...shared} members={members} onGo={onGo} /> : <section className={card} aria-labelledby="social-week">
          <h3 id="social-week" className="px-4 py-3.5 border-b border-border text-[15px] font-semibold text-foreground">{t('home.week')}</h3>
          <ul className="divide-y divide-border">
            {Array.from({ length: 7 }, (_, i) => {
              const d = addDays(new Date(), i + 1); const k = dayKey(d); const list = byDay.get(k) || [];
              return (
                <li key={k} className="flex gap-3 px-4 py-2.5 min-h-12">
                  <span className="w-24 shrink-0 pt-1.5 text-[13px] font-semibold text-foreground">{date(d, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                  <span className="min-w-0 flex-1">
                    {list.slice(0, 3).map((p) => (
                      <button key={p.id} type="button" className="w-full min-h-8 text-start flex flex-wrap sm:flex-nowrap items-center gap-1.5 rounded-md px-1.5 text-[13px] text-foreground hover:bg-secondary/60" onClick={() => onGo('calendar', { open: p.id })}>
                        {postPlatforms(p).map((x) => <PlatformBadge key={x} platform={x} size="xs" />)}<span className="shrink-0 text-muted-foreground">{time(p.scheduledAt)}</span><span className="truncate min-w-16" dir="auto" title={postName(p)}>{postName(p)}</span>
                      </button>
                    ))}
                    {list.length > 3 && <button type="button" className={linkBtn} onClick={() => onGo('calendar')}>{t('calendar.more', { n: list.length - 3 })}</button>}
                    {list.length === 0 && <button type="button" className="min-h-8 px-1.5 rounded-md text-[13px] text-muted-foreground hover:text-primary" onClick={() => onGo('compose', { day: k })}>{t('home.free')}</button>}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>}
      </div>
    </div>
  );
}
