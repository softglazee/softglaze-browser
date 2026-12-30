import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { INTERVALS, groupOffers } from '@/lib/addonsUi.mjs';
import { useAddonPurchase } from '@/lib/useAddonPurchase.js';
import { usePermissions } from '@/lib/usePermissions.js';
import { PcLimitNotice, PlatformCard, PurchaseNotices, SignInStep, secondaryBtn } from '@/components/addons/AddonCards.jsx';
import SignInMethodsCard from '@/components/SignInMethodsCard.jsx';

const SOLD = ['instagram', 'facebook']; // the platforms open in this app (src/main/edition.js); main offers nothing else
const KNOWN_ERRORS = ['SOCIAL_UNAVAILABLE', 'SOCIAL_NO_METHOD', 'SOCIAL_OFFLINE', 'SOCIAL_PAY_FAILED', 'SOCIAL_UNKNOWN_ADDON', 'SOCIAL_NOT_IN_APP', 'SOCIAL_CONTACT'];

// The shop of the separate Social Publisher app, also what a person sees there before buying. No other plan is needed: the
// purchase is saved on the SoftGlaze account, whose sign-in and sign-out are at the bottom.
export default function SocialShopPage() {
  const { t, i18n } = useTranslation('addons');
  const ts = useTranslation('socialDash').t;
  const perm = usePermissions();
  const [status, setStatus] = useState(null);
  const [offers, setOffers] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [interval, setInterval] = useState('month');
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);
  const errText = useCallback((e) => (e && KNOWN_ERRORS.includes(e.code) ? t(`errors.${e.code}`) : (e && e.message) || t('errors.generic')), [t]);
  const wasOn = useRef(null);
  const load = useCallback(async () => {
    setLoadError('');
    try {
      const s = await softglazeApi.social.status();
      if (!live.current) return;
      setStatus(s);
      // Just bought: the rest of the app was locked, so it starts again with the add-on.
      if (wasOn.current === false && s.enabled) { window.location.reload(); return; }
      wasOn.current = s.enabled;
      const o = await softglazeApi.social.offers().catch(() => null);
      if (live.current) setOffers(o && Array.isArray(o.offers) ? o.offers : []);
    } catch (e) { if (live.current) setLoadError(errText(e)); }
  }, [errText]);
  useEffect(() => { load(); }, [load]);
  const owner = Boolean(status && status.owner);
  const canBuy = Boolean(status && status.canBuy);
  const purchase = useAddonPurchase({ canBuy, onChanged: load, errText });
  const grouped = useMemo(() => groupOffers(offers || []), [offers]);
  const isOwner = !perm.me || ['OWNER', 'SUPER_ADMIN'].includes(perm.me.role);

  if (!status) return <p role={loadError ? 'alert' : 'status'} className="text-sm text-muted-foreground">{loadError || t('loading')}</p>;
  const noPrices = offers && !SOLD.some((id) => grouped.platforms[id]);
  return (
    <div className="space-y-5 max-w-4xl">
      <div>
        <h1 className="text-[24px] font-bold tracking-tight text-foreground font-display">{ts('app.shop')}</h1>
        <p className="mt-1.5 text-[14px] text-muted-foreground leading-relaxed">{owner ? t('owner.note') : ts('app.shopBody')}</p>
      </div>
      <PcLimitNotice blocked={status.blocked} t={t} />
      <PurchaseNotices purchase={purchase} t={t} onPlans={load} />
      <SignInStep purchase={purchase} t={t} />
      {!owner && (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div role="radiogroup" aria-label={t('interval.label')} className="inline-flex rounded-lg border border-border bg-card p-0.5">
            {INTERVALS.map((i) => (
              <button key={i} type="button" role="radio" aria-checked={interval === i} onClick={() => setInterval(i)} className={`min-h-10 px-4 rounded-md text-[13px] font-semibold transition-colors ${interval === i ? 'bg-primary text-white' : 'text-foreground hover:bg-secondary'}`}>{t(`interval.${i}Toggle`)}</button>
            ))}
          </div>
          {canBuy && purchase.methods.length > 1 && (
            <label className="block w-64"><span className="text-[12px] font-semibold text-foreground">{t('pay.payWith')}</span>
              <select className="mt-1 w-full min-h-10 px-3 rounded-lg border border-border bg-background text-[13px] text-foreground" value={purchase.method} onChange={(e) => purchase.setMethod(e.target.value)}>
                {purchase.methods.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select></label>
          )}
        </div>
      )}
      {!owner && !canBuy && <p className="text-[13px] text-foreground">{t('errors.SOCIAL_UNAVAILABLE')}</p>}
      {canBuy && purchase.methods.length === 0 && <p className="text-[13px] text-foreground">{t('pay.noMethods')}</p>}
      {noPrices && !owner ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center">
          <h2 className="text-[15px] font-semibold text-foreground">{t('empty.title')}</h2>
          <p className="mt-2 mx-auto max-w-md text-[13px] text-muted-foreground leading-relaxed">{t('empty.body')}</p>
          <button type="button" className={`${secondaryBtn} mt-4`} onClick={load}>{t('empty.retry')}</button>
        </div>
      ) : (
        <div className="grid gap-4 grid-cols-1 sm:grid-cols-2">
          {SOLD.map((id) => <PlatformCard key={id} id={id} offers={grouped.platforms[id]} interval={interval} access={status.access && status.access[id]} owner={owner} canBuy={canBuy && isOwner} purchase={purchase} lang={i18n.language} t={t} />)}
        </div>
      )}
      {!owner && <p className="text-[13px] text-muted-foreground leading-relaxed">{ts('app.shopNote')} {t('note.stack')}</p>}
      <p className="text-[13px] text-muted-foreground leading-relaxed">{ts('app.twice')}</p>
      {!purchase.signIn && <SignInMethodsCard isOwner={isOwner} />}
    </div>
  );
}
