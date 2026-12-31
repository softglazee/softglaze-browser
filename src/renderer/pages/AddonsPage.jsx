import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import PageHeader from '@/components/PageHeader.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { ADDON_PLATFORMS, INTERVALS, bundleSaving, comingSoon, groupOffers, saleOrder } from '@/lib/addonsUi.mjs';
import { useAddonPurchase } from '@/lib/useAddonPurchase.js';
import { BundleCard, MoveCard, PcLimitNotice, PlatformCard, PurchaseNotices, SignInStep, secondaryBtn } from '@/components/addons/AddonCards.jsx';

const KNOWN_ERRORS = ['SOCIAL_UNAVAILABLE', 'SOCIAL_NO_METHOD', 'SOCIAL_OFFLINE', 'SOCIAL_PAY_FAILED', 'SOCIAL_UNKNOWN_ADDON', 'SOCIAL_NOT_IN_APP', 'SOCIAL_CONTACT'];

export default function AddonsPage() {
  const { t, i18n } = useTranslation('addons');
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [status, setStatus] = useState(null);
  const [offers, setOffers] = useState(null); // null = not loaded yet
  const [loadError, setLoadError] = useState('');
  const [interval, setInterval] = useState('month');
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  const errText = useCallback((e) => {
    const code = e && e.code;
    if (KNOWN_ERRORS.includes(code)) return t(`errors.${code}`);
    return (e && e.message) || t('errors.generic');
  }, [t]);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const s = await softglazeApi.social.status();
      if (!live.current) return;
      setStatus(s);
      const o = await softglazeApi.social.offers().catch(() => null);
      if (live.current) setOffers(o && Array.isArray(o.offers) ? o.offers : []);
    } catch (e) { if (live.current) setLoadError(errText(e)); }
  }, [errText]);
  useEffect(() => { load(); }, [load]);

  const owner = Boolean(status && status.owner);
  const canBuy = Boolean(status && status.canBuy);
  const purchase = useAddonPurchase({ canBuy, onChanged: load, errText });
  const grouped = useMemo(() => groupOffers(offers || []), [offers]);
  const saving = useMemo(() => bundleSaving(grouped, interval), [grouped, interval]);
  const wanted = params.get('platform');
  const highlight = ADDON_PLATFORMS.includes(wanted) ? wanted : wanted === 'bundle' ? 'bundle' : null;
  useEffect(() => {
    if (!highlight || !status) return;
    const el = document.getElementById(`addon-${highlight}`);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [highlight, status, offers]);

  const header = <PageHeader eyebrow={t('eyebrow')} title={t('title')} description={t('subtitle')} />;
  if (!status && !loadError) return <div className="p-4 sm:p-8">{header}<p className="text-sm text-muted-foreground">{t('loading')}</p></div>;
  if (!status) return <div className="p-4 sm:p-8">{header}<p role="alert" className="text-sm" style={{ color: 'var(--destructive)' }}>{loadError}</p></div>;

  const hasPrices = offers && (Object.keys(grouped.platforms).length > 0 || Object.keys(grouped.bundle).length > 0);
  const priceless = offers && !hasPrices;
  return (
    <div className="p-4 sm:p-8">
      {header}
      <div className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div role="radiogroup" aria-label={t('interval.label')} className="inline-flex rounded-lg border border-border bg-card p-0.5">
            {INTERVALS.map((i) => (
              <button key={i} type="button" role="radio" aria-checked={interval === i} onClick={() => setInterval(i)}
                className={`min-h-10 px-4 rounded-md text-[13px] font-semibold transition-colors ${interval === i ? 'bg-primary text-white' : 'text-foreground hover:bg-secondary'}`}>
                {t(`interval.${i}Toggle`)}
              </button>
            ))}
          </div>
          {!owner && canBuy && purchase.methods.length > 1 ? (
            <label className="block w-full sm:w-64">
              <span className="text-[12px] font-semibold text-foreground">{t('pay.payWith')}</span>
              <select className="mt-1 w-full min-h-10 px-3 rounded-lg border border-border bg-background text-[13px] text-foreground" value={purchase.method} onChange={(e) => purchase.setMethod(e.target.value)}>
                {purchase.methods.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </label>
          ) : null}
        </div>

        {owner ? <p className="text-[13px] text-muted-foreground max-w-3xl leading-relaxed">{t('owner.note')}</p> : (
          <p className="text-[13px] text-muted-foreground max-w-3xl leading-relaxed">
            {t('note.plan')} {t('note.stack')}
            {!canBuy ? <span className="block mt-1 text-foreground">{t('pay.unavailable')}</span> : null}
            {canBuy && purchase.methods.length === 0 ? <span className="block mt-1 text-foreground">{t('pay.noMethods')}</span> : null}
          </p>
        )}

        <PcLimitNotice blocked={status.blocked} t={t} />
        <PurchaseNotices purchase={purchase} t={t} onPlans={() => navigate('/billing')} />
        <SignInStep purchase={purchase} t={t} />
        <MoveCard purchase={purchase} t={t} />

        {priceless && !owner ? (
          <div className="rounded-xl border border-dashed border-border bg-card/60 p-8 text-center">
            <h2 className="text-[15px] font-semibold text-foreground">{t('empty.title')}</h2>
            <p className="mt-2 mx-auto max-w-md text-[13px] text-muted-foreground leading-relaxed">{t('empty.body')}</p>
            <button type="button" className={`${secondaryBtn} mt-4`} onClick={load}>{t('empty.retry')}</button>
          </div>
        ) : (
          <>
            {owner || Object.keys(grouped.bundle).length > 0 ? <BundleCard offers={grouped.bundle} interval={interval} saving={saving} access={status.access} owner={owner} canBuy={canBuy} purchase={purchase} highlight={highlight === 'bundle'} lang={i18n.language} t={t} /> : null}
            <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
              {saleOrder(offers).map((id) => (
                <PlatformCard key={id} id={id} soon={!owner && comingSoon(offers, id)} offers={grouped.platforms[id]} interval={interval} access={status.access && status.access[id]} owner={owner} canBuy={canBuy}
                  purchase={purchase} highlight={highlight === id} lang={i18n.language} t={t} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
