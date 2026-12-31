import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ShoppingCart } from 'lucide-react';
import { comingSoon, money, monthlyOfferFor } from '@/lib/addonsUi.mjs';
import { secondaryBtn } from './AddonCards.jsx';

// Shown in place of "Connect" when the platform's add-on is not active: "Add TikTok Auto Poster - $1 / month" and a Buy
// button that opens the Add-ons page on that platform's card (the payment itself is there).
export default function PlatformBuyButton({ platform, offers }) {
  const { t, i18n } = useTranslation('addons');
  const navigate = useNavigate();
  if (comingSoon(offers, platform)) return <span className="text-[12.5px] text-muted-foreground">{t('card.soon')}</span>;
  const offer = monthlyOfferFor(offers, platform);
  const name = (offer && offer.label) || t(`platform.${platform}.name`);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <button type="button" className={secondaryBtn} onClick={() => navigate(`/addons?platform=${platform}`)}>
        <ShoppingCart className="w-4 h-4" aria-hidden="true" />{t('platformLocked.buy')}
      </button>
      <span className="text-[12.5px] text-muted-foreground">
        {offer ? t('platformLocked.add', { name, price: money(offer.amount, offer.currency, i18n.language) }) : t('platformLocked.addNoPrice', { name })}
      </span>
    </div>
  );
}

// Facebook posting works for Pages only: Meta has no API for posting to a personal profile.
export function FacebookNote() {
  const { t } = useTranslation('addons');
  return <p className="text-[12px] text-muted-foreground leading-relaxed max-w-md">{t('platform.facebook.note')}</p>;
}
