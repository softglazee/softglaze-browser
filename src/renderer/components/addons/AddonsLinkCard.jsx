import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { PackagePlus } from 'lucide-react';
import { PlatformIcon } from '@/components/SocialIcons.jsx';
import { bundleSaving, comingSoon, groupOffers, money, saleOrder } from '@/lib/addonsUi.mjs';
import { formatDate, primaryBtn, secondaryBtn } from './AddonCards.jsx';

// The Social Publisher page's add-on card: what is active now and where to add more. The shop itself is the Add-ons page.
export default function AddonsLinkCard({ status, offers, locked = false }) {
  const { t, i18n } = useTranslation('addons');
  const navigate = useNavigate();
  const g = groupOffers(offers);
  const order = saleOrder(offers);
  const one = g.platforms[order[0]] && g.platforms[order[0]].month;
  const bundle = g.bundle.month;
  const saving = bundleSaving(g, 'month');
  const access = (status && status.access) || {};
  const owner = Boolean(status && status.owner);
  return (
    <section className="rounded-xl border border-border bg-card p-4 sm:p-5" aria-labelledby="social-addons-link">
      <div className="flex items-start gap-3">
        <span className="h-9 w-9 rounded-xl bg-primary/10 text-primary grid place-items-center shrink-0" aria-hidden="true"><PackagePlus className="w-4 h-4" /></span>
        <div className="min-w-0">
          <h3 id="social-addons-link" className="text-[15px] font-semibold text-foreground">{t('link.title')}</h3>
          <p className="text-[13px] text-muted-foreground mt-0.5 leading-relaxed">
            {owner ? t('owner.note') : locked ? t('link.lockedBody') : t('link.activeBody')}
          </p>
        </div>
      </div>
      {!owner ? (
        <ul className="mt-4 grid gap-2 grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))]">
          {order.map((id) => {
            const a = access[id] || {};
            return (
              <li key={id} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 min-h-11">
                <PlatformIcon platform={id} className="w-4 h-4 text-muted-foreground shrink-0" />
                <span className="min-w-0 text-[12.5px] text-foreground">
                  <span className="block font-medium">{t(`platform.${id}.short`)}</span>
                  <span className="block text-muted-foreground">{a.active ? (a.trial && a.expiresAt ? t('card.trialUntil', { date: formatDate(a.expiresAt, i18n.language) }) : a.expiresAt ? t('card.activeUntil', { date: formatDate(a.expiresAt, i18n.language) }) : t('card.active')) : t(comingSoon(offers, id) ? 'card.soon' : 'card.notActive')}</span>
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {!owner && (one || bundle) ? (
        <p className="mt-3 text-[12.5px] text-muted-foreground">
          {one ? t('link.from', { price: money(one.amount, one.currency, i18n.language) }) : null}
          {bundle ? ` ${t('link.bundle', { price: money(bundle.amount, bundle.currency, i18n.language) })}` : null}
          {saving ? ` ${t('link.saves', { amount: money(saving.saved, bundle.currency, i18n.language) })}` : null}
        </p>
      ) : null}
      <div className="mt-4">
        <button type="button" className={locked ? primaryBtn : secondaryBtn} onClick={() => navigate('/addons')}><PackagePlus className="w-4 h-4" aria-hidden="true" />{owner ? t('link.open') : t('link.cta')}</button>
      </div>
    </section>
  );
}
