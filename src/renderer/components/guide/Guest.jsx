import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Lock, UserPlus } from 'lucide-react';
import { useDialog } from '@/lib/useDialog.js';
import { GUEST_EVENT, guestAsk } from '@/lib/guest.mjs';
import { topicOfPath } from '@/lib/guide.mjs';
import { useTopicName } from './GuideHost.jsx';

// PROTOTYPE parts of "use SoftGlaze before creating an account" (lib/guest.mjs): shown only in a preview build.
const primary = 'min-h-10 px-4 rounded-lg text-[13.5px] font-semibold text-white bg-primary hover:bg-primary-hover inline-flex items-center justify-center gap-2';
const secondary = 'min-h-10 px-4 rounded-lg text-[13.5px] font-semibold border border-border text-foreground hover:bg-secondary inline-flex items-center justify-center gap-2';

export function TryFirst({ onOpen }) {
  const { t } = useTranslation('guide');
  return (
    <>
      <section aria-labelledby="try-first" className="rounded-xl border border-primary/40 bg-primary/5 p-4">
        <h1 id="try-first" className="font-display text-[20px] font-semibold tracking-tight text-foreground">{t('guest.tryTitle')}</h1>
        <p className="mb-3.5 mt-1 text-[14px] leading-relaxed text-muted-foreground">{t('guest.tryBody')}</p>
        <button type="button" onClick={onOpen} className={`${primary} min-h-[44px] w-full`}>{t('guest.tryButton')}<ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" /></button>
      </section>
      <p className="my-4 flex items-center gap-3 text-[13px] text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border [@media(max-height:800px)]:my-2.5">{t('guest.or')}</p>
    </>
  );
}

export function GuestCard({ collapsed }) {
  const { t } = useTranslation('guide');
  if (collapsed) return <button type="button" onClick={() => guestAsk('signup')} title={t('guest.create')} aria-label={t('guest.create')} className="grid w-full place-items-center rounded-lg py-2.5 text-primary hover:bg-sidebar-accent"><UserPlus className="h-[18px] w-[18px]" aria-hidden="true" /></button>;
  return (
    <div className="mb-2 rounded-xl border border-border bg-card p-3">
      <p className="text-[13px] font-semibold text-foreground">{t('guest.cardTitle')}</p>
      <p className="mb-2.5 mt-0.5 text-[12px] leading-snug text-muted-foreground">{t('guest.cardBody')}</p>
      <button type="button" onClick={() => guestAsk('signup')} className="min-h-9 w-full rounded-lg border border-border text-[12.5px] font-semibold text-foreground hover:bg-secondary">{t('guest.create')}</button>
    </div>
  );
}

export function GuestLock({ path }) {
  const { t } = useTranslation('guide');
  const name = useTopicName();
  const navigate = useNavigate();
  const id = topicOfPath(path);
  return (
    <section className="mx-auto mt-6 max-w-3xl rounded-2xl border border-border bg-card p-6 sm:p-8" aria-labelledby="guest-lock">
      <span className="grid h-11 w-11 place-items-center rounded-xl bg-primary/10 text-primary"><Lock className="h-5 w-5" aria-hidden="true" /></span>
      <h1 id="guest-lock" className="mt-4 font-display text-[22px] font-semibold tracking-tight text-foreground">{t('guest.lockTitle', { name: name(id) })}</h1>
      <p className="mt-2 text-[14.5px] leading-relaxed text-foreground">{t(`topics.${id}.what`)}</p>
      <ul className="mt-4 space-y-2">{[1, 2].map((n) => <li key={n} className="flex gap-2.5 text-[14px] leading-relaxed text-muted-foreground"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />{t(`topics.${id}.points.${n}`)}</li>)}</ul>
      <div className="mt-6 flex flex-wrap gap-2.5"><button type="button" className={primary} onClick={() => guestAsk('signup')}>{t('guest.create')}</button><button type="button" className={secondary} onClick={() => navigate('/profiles')}>{t('guest.lockBack')}</button></div>
    </section>
  );
}

function Limit({ onClose }) {
  const { t } = useTranslation('guide');
  const { dialogRef } = useDialog({ onClose });
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onMouseDown={onClose}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="guest-limit" tabIndex={-1} onMouseDown={(e) => e.stopPropagation()} className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-2xl">
        <h2 id="guest-limit" className="font-display text-[18px] font-semibold text-foreground">{t('guest.limitTitle')}</h2>
        <p className="mb-5 mt-2 text-[14px] leading-relaxed text-muted-foreground">{t('guest.limitBody')}</p>
        <div className="flex flex-col gap-2"><button type="button" className={primary} onClick={() => { onClose(); guestAsk('signup'); }}>{t('guest.create')}</button><button type="button" className={secondary} onClick={onClose}>{t('guest.notNow')}</button></div>
      </div>
    </div>
  );
}
export function GuestLimitHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => { const on = (e) => { if (e.detail === 'limit') setOpen(true); }; window.addEventListener(GUEST_EVENT, on); return () => window.removeEventListener(GUEST_EVENT, on); }, []);
  return open ? <Limit onClose={() => setOpen(false)} /> : null;
}
