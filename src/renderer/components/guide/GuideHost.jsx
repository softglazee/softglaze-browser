import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, BookOpen, Check, ChevronRight, Eye, Fingerprint, MapPin, X } from 'lucide-react';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { useDialog } from '@/lib/useDialog.js';
import { GUIDE_EVENT, STEPS_KEY, TOPICS, chaptersFor, markDone, needsOf, openGuide, readDone, startsOnProfiles, topicOfPath } from '@/lib/guide.mjs';

const primaryBtn = 'min-h-9 px-3.5 rounded-lg text-[12.5px] font-semibold text-white bg-primary hover:bg-primary-hover inline-flex items-center justify-center gap-1.5';
const secondaryBtn = 'min-h-9 px-3 rounded-lg text-[12.5px] font-semibold border border-border text-foreground hover:bg-secondary inline-flex items-center justify-center gap-1.5';
const iconBtn = 'h-9 w-9 shrink-0 grid place-items-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground';

const navOf = (path) => document.querySelector(`aside a[href="#${path}"]:not([aria-hidden])`);
const partOf = (name) => document.querySelector(`[data-guide="${name}"]`);
const calm = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function useTopicName() {
  const { t } = useTranslation('common');
  return (id) => t(TOPICS[id].nav);
}

function Needs({ id, who }) {
  const { t } = useTranslation('guide');
  const list = needsOf(id, who);
  if (!list.length) return null;
  return <ul className="mt-3 flex flex-wrap gap-1.5">{list.map((n) => <li key={n} className="rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-[11.5px] font-semibold text-primary">{t(`needs.${n}`)}</li>)}</ul>;
}

// The words of one topic; the tour and the page guide show the same. onFind: a line about a page part can point at it.
function TopicText({ id, who, points = true, onFind = null, found = null }) {
  const { t } = useTranslation('guide');
  const topic = TOPICS[id];
  return (
    <>
      <p className="text-[13.5px] leading-relaxed text-foreground">{t(`topics.${id}.what`)}</p>
      <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">{t(`topics.${id}.when`)}</p>
      <Needs id={id} who={who} />
      {points && (
        <>
          <h3 className="mt-4 mb-1.5 text-[12.5px] font-semibold text-foreground">{t('page.on')}</h3>
          <ul className="space-y-1">
            {Array.from({ length: topic.points }, (_, i) => {
              const text = t(`topics.${id}.points.${i + 1}`); const part = topic.parts && topic.parts[i];
              const row = 'flex w-full gap-2.5 rounded-lg text-start text-[13px] leading-relaxed text-foreground';
              return (
                <li key={i}>
                  {part && onFind
                    ? <button type="button" aria-label={t('page.find', { text })} aria-pressed={found === part} onClick={() => onFind(part)} className={`${row} -mx-2 w-[calc(100%+1rem)] px-2 py-1.5 hover:bg-secondary ${found === part ? 'bg-primary/10' : ''}`}><MapPin className="mt-1 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />{text}</button>
                    : <span className={`${row} py-1`}><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />{text}</span>}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}

// A ring around a real element of the app. It follows the element while the page scrolls, loads or resizes.
function useRect(find, deps) {
  const [rect, setRect] = useState(null);
  useLayoutEffect(() => {
    let raf = 0; let last = ''; let scrolled = false;
    const loop = () => {
      const el = find();
      if (el) {
        if (!scrolled) { scrolled = true; el.scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' }); }
        const r = el.getBoundingClientRect(); const main = el.closest('main'); const box = (main || document.documentElement).getBoundingClientRect();
        const next = { left: Math.max(r.left, box.left + 4), top: Math.max(r.top, 4), right: Math.min(r.right, box.right - 4), bottom: Math.min(r.bottom, window.innerHeight - 4) };
        const key = Object.values(next).map(Math.round).join();
        if (key !== last) { last = key; setRect(next); }
      } else if (last) { last = ''; setRect(null); }
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return rect;
}
function Ring({ rect, dim, z = 90 }) {
  const pad = 4;
  if (!rect) return dim ? <div className="fixed inset-0 z-[90]" style={{ background: `rgba(0,0,0,${dim})` }} aria-hidden="true" /> : null;
  return (
    <div aria-hidden="true" className="pointer-events-none fixed rounded-xl border-2 border-primary transition-all duration-200 motion-reduce:transition-none"
      style={{ zIndex: z, left: rect.left - pad, top: rect.top - pad, width: rect.right - rect.left + pad * 2, height: rect.bottom - rect.top + pad * 2, boxShadow: `0 0 0 4px color-mix(in srgb, var(--primary) 25%, transparent)${dim ? `, 0 0 0 100vmax rgba(0,0,0,${dim})` : ''}` }} />
  );
}

// The lower end corner; for the profile table the start side, because the buttons are at the end of each row.
function corner(part, w = Math.min(380, window.innerWidth - 24), rtl = document.documentElement.dir === 'rtl') {
  const menu = document.querySelector('aside'); const start = (menu ? menu.getBoundingClientRect().width : 0) + 16;
  const atStart = part === 'profiles-table' && window.innerWidth - start > w + 320;
  return { width: w, bottom: 16, [atStart === rtl ? 'right' : 'left']: atStart ? start : 16 };
}

// Beside the menu item, inside the window at every size. After "Show me" it moves to the lower end corner, so the page is seen.
function place(rect, shown, h, part) {
  const w = Math.min(380, window.innerWidth - 24);
  const rtl = document.documentElement.dir === 'rtl';
  if (shown || !rect) return corner(part, w, rtl);
  const menuEnd = rtl ? window.innerWidth - rect.left : rect.right;
  const room = window.innerWidth - menuEnd;
  const top = Math.max(12, Math.min(rect.top - 12, window.innerHeight - h - 12));
  const width = room > w + 28 ? w : Math.max(240, room - 28);
  const side = Math.min(menuEnd + (room > w + 28 ? 18 : 14), window.innerWidth - width - 8);
  return { width, top, [rtl ? 'right' : 'left']: side };
}

function Tour({ chapters, start, who, onClose, onHome }) {
  const { t } = useTranslation('guide');
  const name = useTopicName();
  const navigate = useNavigate();
  const [ci, setCi] = useState(start); const [i, setI] = useState(0);
  const [shown, setShown] = useState(false); const [part, setPart] = useState(null);
  const chapter = chapters[ci]; const done = i >= chapter.topics.length; const id = done ? null : chapter.topics[i];
  const { dialogRef } = useDialog({ onClose });
  const headRef = useRef(null); const [h, setH] = useState(300);
  const go = (n) => { setShown(false); setPart(null); setI(n); };
  const finish = () => { markDone(chapter.id); go(chapter.topics.length); };
  const rect = useRect(() => (done ? null : shown ? partOf(part || 'page') : navOf(TOPICS[id].path)), [id, shown, part, done]);
  useEffect(() => { if (headRef.current) headRef.current.focus({ preventScroll: true }); }, [id, done, shown]);
  useLayoutEffect(() => {
    const el = dialogRef.current; if (!el) return undefined;
    const ro = new ResizeObserver(() => setH(el.offsetHeight)); ro.observe(el); setH(el.offsetHeight);
    return () => ro.disconnect();
  }, [dialogRef]);
  const next = chapters[ci + 1];
  const show = () => { navigate(TOPICS[id].path); setShown(true); };
  return (
    <>
      <div className="fixed inset-0 z-[89]" aria-hidden="true" />
      <Ring rect={rect} dim={done ? 0.55 : shown ? 0.3 : 0.55} />
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={t('tour.label', { name: t(`chapters.${chapter.id}`) })} tabIndex={-1}
        className={`fixed z-[91] flex max-h-[calc(100vh-24px)] flex-col rounded-2xl border border-border bg-card shadow-2xl outline-none ${done ? 'left-1/2 top-1/2 w-[min(420px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2' : ''}`} style={done ? undefined : place(rect, shown, h, part)}>
        <div className="flex items-center gap-3 px-4 pt-3">
          <p className="min-w-0 flex-1 truncate text-[12px] font-semibold text-muted-foreground">{t(`chapters.${chapter.id}`)}{!done && <span className="font-medium"> · {t('tour.progress', { n: i + 1, total: chapter.topics.length })}</span>}</p>
          <button type="button" className={`${iconBtn} -me-2`} aria-label={t('page.close')} onClick={onClose}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="mx-4 mt-1 h-1 overflow-hidden rounded-full bg-secondary" aria-hidden="true"><div className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${(Math.min(i + 1, chapter.topics.length) / chapter.topics.length) * 100}%` }} /></div>
        <div className="min-h-0 overflow-y-auto px-4 pb-1 pt-3">
          <h2 ref={headRef} tabIndex={-1} className="mb-1.5 font-display text-[17px] font-semibold text-foreground outline-none">{done ? t('tour.chapterDone') : name(id)}</h2>
          {done ? <p className="text-[13.5px] leading-relaxed text-muted-foreground">{t('tour.chapterDoneBody')}</p> : <TopicText id={id} who={who} points={shown} onFind={(p) => setPart(part === p ? null : p)} found={part} />}
        </div>
        {done ? (
          <div className="flex flex-col gap-2 p-4">
            {next && <button type="button" className={primaryBtn} onClick={() => { setCi(ci + 1); go(0); }}>{t('tour.nextChapter', { name: t(`chapters.${next.id}`) })}</button>}
            <div className="flex gap-2"><button type="button" className={`${secondaryBtn} flex-1`} onClick={onHome}>{t('tour.chapters')}</button><button type="button" className={`${next ? secondaryBtn : primaryBtn} flex-1`} onClick={onClose}>{t('tour.work')}</button></div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 p-4">
            {!shown && <button type="button" className={secondaryBtn} onClick={show}><Eye className="h-3.5 w-3.5" aria-hidden="true" />{t('tour.show')}</button>}
            <span className="ms-auto flex gap-2">
              {(i > 0 || shown) && <button type="button" className={secondaryBtn} onClick={() => (shown ? (setShown(false), setPart(null)) : go(i - 1))}><ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />{t('tour.back')}</button>}
              <button type="button" className={primaryBtn} onClick={() => (i + 1 < chapter.topics.length ? go(i + 1) : finish())}>{i + 1 < chapter.topics.length ? <>{t('tour.next')}<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" /></> : <><Check className="h-3.5 w-3.5" aria-hidden="true" />{t('tour.finish')}</>}</button>
            </span>
          </div>
        )}
      </div>
    </>
  );
}

function Home({ chapters, onStart, onSteps, canSteps, onClose }) {
  const { t } = useTranslation('guide');
  const name = useTopicName();
  const { dialogRef } = useDialog({ onClose });
  const seen = readDone();
  return (
    <div className="fixed inset-0 z-[90] grid place-items-center bg-black/60 p-3 sm:p-4" onMouseDown={onClose}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="guide-title" tabIndex={-1} onMouseDown={(e) => e.stopPropagation()} className="flex max-h-[92vh] w-full max-w-2xl flex-col rounded-2xl border border-border bg-card shadow-2xl outline-none">
        <div className="flex items-start gap-3 p-5 pb-4">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><BookOpen className="h-5 w-5" aria-hidden="true" /></span>
          <div className="min-w-0 flex-1"><h2 id="guide-title" className="font-display text-[19px] font-semibold text-foreground">{t('home.title')}</h2><p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{t(chapters.length === 6 ? 'home.body' : 'home.bodyFew')}</p></div>
          <button type="button" className={`${iconBtn} -me-2 -mt-1`} aria-label={t('page.close')} onClick={onClose}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="min-h-0 space-y-2 overflow-y-auto px-5 pb-5">
          {canSteps && (
            <button type="button" onClick={onSteps} className="flex w-full items-center gap-3 rounded-xl border border-primary/40 bg-primary/5 p-3.5 text-start hover:bg-primary/10">
              <Fingerprint className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 flex-1"><span className="block text-[14px] font-semibold text-foreground">{t('home.stepsTitle')}</span><span className="block text-[12.5px] text-muted-foreground">{t('home.stepsBody')}</span></span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </button>
          )}
          <ol className="grid gap-2 sm:grid-cols-2">
            {chapters.map((c, i) => (
              <li key={c.id}>
                <button type="button" onClick={() => onStart(i)} className="flex h-full w-full items-start gap-3 rounded-xl border border-border p-3.5 text-start hover:border-primary/50 hover:bg-secondary/50">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-secondary text-[12.5px] font-bold text-foreground" aria-hidden="true">{seen.includes(c.id) ? <Check className="h-3.5 w-3.5" style={{ color: 'var(--success)' }} /> : i + 1}</span>
                  <span className="min-w-0"><span className="block text-[14px] font-semibold text-foreground">{t(`chapters.${c.id}`)}{seen.includes(c.id) && <span className="sr-only"> ({t('home.done')})</span>}</span><span className="mt-0.5 block text-[12.5px] leading-relaxed text-muted-foreground">{c.topics.map(name).join(', ')}</span></span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

// "How this page works": beside the page, which stays usable while it is read.
function PageGuide({ id, who, onClose }) {
  const { t } = useTranslation('guide');
  const name = useTopicName();
  const [part, setPart] = useState(null);
  const headRef = useRef(null);
  const rect = useRect(() => (part ? partOf(part) : null), [part]);
  useEffect(() => {
    const back = document.activeElement; if (headRef.current) headRef.current.focus({ preventScroll: true });
    const esc = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('keydown', esc); try { back.focus({ preventScroll: true }); } catch (_) { /* gone */ } };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <Ring rect={rect} dim={0} z={79} />
      <section role="dialog" aria-labelledby="page-guide-title" style={corner(part)} className="fixed z-[80] flex max-h-[calc(100vh-32px)] flex-col rounded-2xl border border-border bg-card shadow-2xl">
        <div className="flex items-center gap-2 px-4 pt-3"><h2 id="page-guide-title" ref={headRef} tabIndex={-1} className="min-w-0 flex-1 font-display text-[17px] font-semibold text-foreground outline-none">{name(id)}</h2><button type="button" className={`${iconBtn} -me-2`} aria-label={t('page.close')} onClick={onClose}><X className="h-4 w-4" aria-hidden="true" /></button></div>
        <div className="min-h-0 overflow-y-auto px-4 pb-2 pt-1"><TopicText id={id} who={who} onFind={(p) => setPart(part === p ? null : p)} found={part} /></div>
        <div className="p-4 pt-2"><button type="button" className={`${secondaryBtn} w-full`} onClick={() => openGuide('home')}><BookOpen className="h-3.5 w-3.5" aria-hidden="true" />{t('page.all')}</button></div>
      </section>
    </>
  );
}

// Lives in AppShell. It never opens by itself: only the Guide entry, a page's own button and the first steps open it.
// A workspace with no profile yet starts on Profiles, where the first steps are (once; then the Dashboard as always).
export default function GuideHost({ who, canSteps }) {
  const [view, setView] = useState(null); // null | home | page | { chapter }
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const close = useCallback(() => setView(null), []);
  const steps = useCallback(() => {
    try { localStorage.setItem(STEPS_KEY, 'on'); } catch (_) { /* storage blocked */ }
    setView(null); navigate('/profiles'); window.dispatchEvent(new CustomEvent('sg-first-steps'));
  }, [navigate]);
  useEffect(() => {
    const on = (e) => { const o = e.detail && e.detail.open; if (o === 'steps') steps(); else if (o === 'home' || o === 'page') setView(o); };
    window.addEventListener(GUIDE_EVENT, on);
    return () => window.removeEventListener(GUIDE_EVENT, on);
  }, [steps]);
  const at = useRef(pathname); at.current = pathname;
  useEffect(() => {
    let shown = true;
    try { shown = localStorage.getItem(STEPS_KEY) != null; } catch (_) { /* storage blocked: stay on the Dashboard */ }
    if (!canSteps || shown) return undefined;
    let live = true;
    Promise.all([softglazeApi.settings.getGlobal(), softglazeApi.profiles.list()]).then(([g, list]) => {
      if (live && startsOnProfiles(g, list, at.current)) steps();
    }).catch(() => { /* the Dashboard stays */ });
    return () => { live = false; };
  }, [canSteps, steps]);
  useEffect(() => { setView((v) => (v === 'page' ? null : v)); }, [pathname]);
  const chapters = useMemo(() => (view ? chaptersFor((p) => Boolean(navOf(p))) : []), [view]);
  const topic = topicOfPath(pathname);
  if (!view) return null;
  if (view === 'home') return <Home chapters={chapters} canSteps={canSteps} onStart={(chapter) => setView({ chapter })} onSteps={steps} onClose={close} />;
  if (view === 'page') return topic ? <PageGuide id={topic} who={who} onClose={close} /> : null;
  return <Tour chapters={chapters} start={view.chapter} who={who} onClose={close} onHome={() => setView('home')} />;
}
