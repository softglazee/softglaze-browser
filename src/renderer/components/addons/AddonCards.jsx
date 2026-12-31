import { Check, ExternalLink, Loader2, ShoppingCart, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import SignInPanel from '@/components/SignInPanel.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { PlatformIcon } from '@/components/SocialIcons.jsx';
import { ADDON_PLATFORMS, coverage, money } from '@/lib/addonsUi.mjs';

export const primaryBtn = 'min-h-10 px-4 rounded-lg text-[13px] font-semibold text-white bg-primary hover:bg-primary-hover disabled:opacity-50 inline-flex items-center justify-center gap-2';
export const secondaryBtn = 'min-h-10 px-3 rounded-lg text-[13px] font-semibold border border-border text-foreground hover:bg-secondary disabled:opacity-50 inline-flex items-center justify-center gap-2';

export function formatDate(iso, lang) {
  try { return new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(iso)); } catch (_) { return String(iso || '').slice(0, 10); }
}

// "$1 / month" with the price large. `offer` may be undefined (the server has no price for this interval).
function Price({ offer, lang, t, big = false }) {
  if (!offer) return <p className="text-[13px] text-muted-foreground">{t('card.noPrice')}</p>;
  return (
    <p className="flex items-baseline gap-1.5">
      <span className={`${big ? 'text-[28px]' : 'text-[24px]'} leading-none font-bold tracking-tight text-foreground font-display tabular-nums`}>{money(offer.amount, offer.currency, lang)}</span>
      <span className="text-[13px] text-muted-foreground">/ {t(`interval.${offer.interval}`)}</span>
    </p>
  );
}

function Status({ active, expiresAt, trial, owner, soon, lang, t }) {
  if (owner) return <p className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-foreground"><Check className="w-3.5 h-3.5" style={{ color: 'var(--success)' }} aria-hidden="true" />{t('card.ownerIncluded')}</p>;
  return (
    <p className="inline-flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
      <span className="h-2 w-2 rounded-full shrink-0" style={{ background: active ? 'var(--success)' : 'var(--muted-foreground)' }} aria-hidden="true" />
      {active ? (trial && expiresAt ? t('card.trialUntil', { date: formatDate(expiresAt, lang) }) : expiresAt ? t('card.activeUntil', { date: formatDate(expiresAt, lang) }) : t('card.active')) : t(soon ? 'card.soon' : 'card.notActive')}
    </p>
  );
}

function BuyButton({ offer, active, canBuy, purchase, t, primary }) {
  if (!offer) return null;
  const busy = purchase.busyKey === offer.key || (purchase.waiting && purchase.waiting.key === offer.key);
  const blocked = !canBuy || !purchase.method || Boolean(purchase.waiting) || Boolean(purchase.busyKey);
  return (
    <button type="button" className={primary ? primaryBtn : secondaryBtn} disabled={blocked} onClick={() => purchase.buy(offer.key)}>
      {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : (primary ? <Sparkles className="w-4 h-4" aria-hidden="true" /> : <ShoppingCart className="w-4 h-4" aria-hidden="true" />)}
      {active ? t('card.buyMore') : t('card.buy')}
    </button>
  );
}

// One platform's add-on.
export function PlatformCard({ id, offers, soon, interval, access, owner, canBuy, purchase, highlight, lang, t }) {
  const offer = offers && offers[interval];
  const monthly = offers && offers.month;
  const yearly = offers && offers.year;
  const yearSaving = interval === 'year' && monthly && yearly && monthly.currency === yearly.currency ? monthly.amount * 12 - yearly.amount : 0;
  const name = (offer && offer.label) || (monthly && monthly.label) || t(`platform.${id}.name`);
  const a = access || { active: false, expiresAt: null };
  return (
    <article id={`addon-${id}`} className={`flex flex-col rounded-xl border bg-card p-4 sm:p-5 transition-shadow ${highlight ? 'border-primary shadow-[0_0_0_3px_color-mix(in_srgb,var(--primary)_22%,transparent)]' : 'border-border'}`} aria-labelledby={`addon-${id}-name`}>
      <header className="flex items-start gap-3">
        <span className="h-10 w-10 rounded-xl bg-primary/10 text-primary grid place-items-center shrink-0" aria-hidden="true"><PlatformIcon platform={id} className="w-5 h-5" /></span>
        <div className="min-w-0">
          <h3 id={`addon-${id}-name`} className="text-[15px] font-semibold text-foreground [overflow-wrap:anywhere]">{name}</h3>
          <Status active={a.active} expiresAt={a.expiresAt} trial={a.trial} owner={owner} soon={soon} lang={lang} t={t} />
        </div>
      </header>
      <p className="mt-3 text-[13px] text-muted-foreground leading-relaxed">{(offer && offer.description) || t(`platform.${id}.desc`)}</p>
      {id === 'facebook' ? <p className="mt-2 text-[12.5px] text-muted-foreground leading-relaxed">{t('platform.facebook.note')}</p> : null}
      <div className="mt-auto pt-4">
        {owner || soon ? null : (
          <>
            <Price offer={offer} lang={lang} t={t} />
            {yearSaving > 0 ? <p className="mt-1 text-[12px] text-muted-foreground">{t('card.yearSaving', { amount: money(yearSaving, offer.currency, lang) })}</p> : null}
            <div className="mt-3"><BuyButton offer={offer} active={a.active && !a.trial} canBuy={canBuy} purchase={purchase} t={t} /></div>
          </>
        )}
      </div>
    </article>
  );
}

// The all-in-one bundle: wide, highlighted. Left: what it is and which platforms; right: price, saving and the button.
export function BundleCard({ offers, interval, saving, access, owner, canBuy, purchase, highlight, lang, t }) {
  const offer = offers && offers[interval];
  const cov = coverage(access);
  const name = (offer && offer.label) || (offers && offers.month && offers.month.label) || t('bundle.name');
  return (
    <article id="addon-bundle" className={`rounded-xl border-2 bg-card p-4 sm:p-6 grid gap-5 ${owner ? '' : 'md:grid-cols-[minmax(0,1.5fr)_minmax(15rem,1fr)] md:items-center'} ${highlight ? 'shadow-[0_0_0_3px_color-mix(in_srgb,var(--primary)_22%,transparent)]' : ''}`}
      style={{ borderColor: 'color-mix(in srgb, var(--primary) 60%, transparent)', background: 'color-mix(in srgb, var(--primary) 4%, var(--card))' }} aria-labelledby="addon-bundle-name">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2 id="addon-bundle-name" className="text-[18px] font-semibold text-foreground font-display [overflow-wrap:anywhere]">{name}</h2>
          <span className="inline-flex items-center rounded-full bg-primary text-white px-2.5 py-0.5 text-[11.5px] font-bold uppercase tracking-wide">{t('bundle.badge')}</span>
        </div>
        <p className="mt-2 text-[13.5px] text-muted-foreground leading-relaxed max-w-xl">{(offer && offer.description) || t('bundle.desc')}</p>
        <ul className="mt-4 flex flex-wrap gap-2" aria-label={t('bundle.includes')}>
          {ADDON_PLATFORMS.map((id) => (
            <li key={id} className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-[12.5px] text-foreground">
              <PlatformIcon platform={id} className="w-3.5 h-3.5 text-muted-foreground" />{t(`platform.${id}.short`)}
            </li>
          ))}
        </ul>
        <div className="mt-4">
          {owner ? <Status owner t={t} lang={lang} /> : cov.active > 0
            ? <p className="inline-flex items-center gap-1.5 text-[12.5px] text-muted-foreground"><span className="h-2 w-2 rounded-full shrink-0" style={{ background: 'var(--success)' }} aria-hidden="true" />{cov.all ? t('bundle.allActive', { date: formatDate(cov.latest, lang) }) : t('bundle.someActive', { n: cov.active, total: cov.total })}</p>
            : <Status active={false} t={t} lang={lang} />}
        </div>
      </div>
      {owner ? null : (
        <div className="md:border-s md:border-border md:ps-6">
          <Price offer={offer} lang={lang} t={t} big />
          {saving ? (
            <p className="mt-1.5 text-[12.5px] text-foreground">
              <span className="text-muted-foreground line-through me-1.5">{money(saving.sum, offer.currency, lang)}</span>
              {t('bundle.save', { amount: money(saving.saved, offer.currency, lang), percent: saving.percent })}
            </p>
          ) : null}
          <div className="mt-4"><BuyButton offer={offer} active={cov.all} canBuy={canBuy} purchase={purchase} t={t} primary /></div>
        </div>
      )}
    </article>
  );
}

// The payment banner: waiting for the provider page, paid, needs a plan, or an error.
export function PurchaseNotices({ purchase, t, onPlans }) {
  return (
    <div className="space-y-3" aria-live="polite">
      {purchase.waiting ? (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-[13px] text-foreground">
          <Loader2 className="w-4 h-4 animate-spin text-primary shrink-0" aria-hidden="true" />
          <span className="flex-1 basis-56">{t('pay.waiting')}</span>
          <a href={purchase.waiting.url} target="_blank" rel="noreferrer" className={secondaryBtn}><ExternalLink className="w-4 h-4" aria-hidden="true" />{t('pay.reopen')}</a>
          <button type="button" className={secondaryBtn} onClick={purchase.stopWaiting}>{t('pay.cancel')}</button>
        </div>
      ) : null}
      {purchase.done ? (
        <p role="status" className="flex items-center gap-2 rounded-lg border px-4 py-3 text-[13px] text-foreground" style={{ borderColor: 'color-mix(in srgb, var(--success) 45%, transparent)' }}>
          <Check className="w-4 h-4 shrink-0" style={{ color: 'var(--success)' }} aria-hidden="true" />{t('pay.paid')}
        </p>
      ) : null}
      {purchase.moved ? (
        <p role="status" className="flex items-center gap-2 rounded-lg border px-4 py-3 text-[13px] text-foreground" style={{ borderColor: 'color-mix(in srgb, var(--success) 45%, transparent)' }}>
          <Check className="w-4 h-4 shrink-0" style={{ color: 'var(--success)' }} aria-hidden="true" />{t('account.moved')}
        </p>
      ) : null}
      {purchase.needsPlan ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 text-[13px]" style={{ color: 'var(--destructive)', borderColor: 'color-mix(in srgb, var(--destructive) 40%, transparent)' }}>
          <span className="flex-1 basis-56">{t('pay.planNeeded')}</span>
          <button type="button" className={secondaryBtn} onClick={onPlans}>{t('pay.seePlans')}</button>
        </div>
      ) : null}
      {purchase.err ? <p role="alert" className="rounded-lg border px-4 py-3 text-[13px]" style={{ color: 'var(--destructive)', borderColor: 'color-mix(in srgb, var(--destructive) 40%, transparent)' }}>{purchase.err}</p> : null}
    </div>
  );
}

// The account's purchase is in use on its two PCs already (status.blocked = { maxPcs }).
export function PcLimitNotice({ blocked, t }) {
  if (!blocked) return null;
  return <p role="alert" className="rounded-lg border px-4 py-3 text-[13px] text-foreground" style={{ borderColor: 'color-mix(in srgb, var(--warning) 55%, transparent)', background: 'color-mix(in srgb, var(--warning) 8%, transparent)' }}>{t('account.pcLimit', { max: blocked.maxPcs })}</p>;
}

// "Use it in both apps", for a purchase made on this PC only.
export function MoveCard({ purchase, t }) {
  if (!purchase.canMove || purchase.signIn) return null;
  return (
    <section className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-border bg-card p-4 sm:p-5" aria-labelledby="addon-move">
      <div className="min-w-0 flex-1 basis-64">
        <h2 id="addon-move" className="text-[15px] font-semibold text-foreground">{t('account.moveTitle')}</h2>
        <p className="mt-1 text-[13px] text-muted-foreground leading-relaxed">{t('account.moveBody')}</p>
      </div>
      <button type="button" className={secondaryBtn} disabled={purchase.moving} onClick={purchase.move}>{purchase.moving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : null}{t('account.moveTitle')}</button>
    </section>
  );
}

// The step before paying (or moving) when nobody is signed in to a SoftGlaze account here.
export function SignInStep({ purchase, t }) {
  const [info, setInfo] = useState(null);
  const box = useRef(null);
  const open = Boolean(purchase.signIn);
  useEffect(() => {
    if (!open) return;
    softglazeApi.signin.info().then((i) => setInfo(i || null)).catch(() => setInfo(null));
    if (box.current) { box.current.focus({ preventScroll: true }); if (box.current.scrollIntoView) box.current.scrollIntoView({ block: 'nearest' }); }
  }, [open]);
  if (!open) return null;
  return (
    <section ref={box} tabIndex={-1} className="rounded-xl border border-primary/40 bg-card p-4 sm:p-5 outline-none" aria-labelledby="addon-signin">
      <h2 id="addon-signin" className="text-[15px] font-semibold text-foreground">{t('account.signInTitle')}</h2>
      <p className="mt-1 mb-4 max-w-xl text-[13px] text-muted-foreground leading-relaxed">{t('account.signInBody')}</p>
      <div className="max-w-sm">{info ? <SignInPanel purpose="link" compact heading={false} info={info} onDone={purchase.signedIn} /> : null}</div>
      <button type="button" className={`${secondaryBtn} mt-4`} onClick={purchase.cancelSignIn}>{t('pay.cancel')}</button>
    </section>
  );
}
