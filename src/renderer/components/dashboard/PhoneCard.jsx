import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Smartphone, ArrowUpRight, QrCode, BookOpen } from 'lucide-react';
import Button from '@/components/ui/Button.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { pairedPhones } from '@/lib/versionCard.mjs';

// "SoftGlaze on your phone": Google Play link and QR (made in main from the fixed Play link), the
// existing Settings > Phones pairing, a help page, and how many phones are paired when that is known.
export default function PhoneCard() {
  const { t } = useTranslation('versionCard');
  const navigate = useNavigate();
  const [qr, setQr] = useState(null);
  const [paired, setPaired] = useState(null);

  useEffect(() => {
    let live = true;
    softglazeApi.updater.playQr().then((r) => { if (live && r && r.dataUrl) setQr(r.dataUrl); }).catch(() => {});
    softglazeApi.mobile.status().then((s) => { if (live) setPaired(pairedPhones(s)); }).catch(() => {});
    return () => { live = false; };
  }, []);

  const open = (key) => softglazeApi.updater.openLink(key).catch(() => {});
  const pairedLine = !paired ? null : !paired.enabled ? t('phone.off') : paired.count > 0 ? t('phone.paired', { count: paired.count }) : t('phone.pairedNone');

  return (
    <section className="rounded-xl border border-border bg-card p-5 animate-fade-up" aria-labelledby="c-phone">
      <div className="mb-4 flex items-start gap-2.5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg" style={{ background: 'color-mix(in srgb, var(--chart-2) 14%, transparent)', color: 'var(--chart-2)' }}>
          <Smartphone className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 id="c-phone" className="truncate text-sm font-semibold text-foreground">{t('phone.title')}</h3>
          {pairedLine && <p className="truncate text-xs text-muted-foreground">{pairedLine}</p>}
        </div>
      </div>
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-xs leading-relaxed text-muted-foreground">{t('phone.text')}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" onClick={() => open('googlePlay')}><ArrowUpRight className="h-3.5 w-3.5" /> {t('phone.googlePlay')}</Button>
            <Button variant="secondary" size="sm" onClick={() => navigate('/settings', { state: { jump: 'phones' } })}><QrCode className="h-3.5 w-3.5" /> {t('phone.pair')}</Button>
            <Button variant="secondary" size="sm" onClick={() => open('mobileHelp')}><BookOpen className="h-3.5 w-3.5" /> {t('phone.how')}</Button>
          </div>
          <p className="mt-3 text-[11.5px] text-muted-foreground">{t('phone.iphone')}</p>
        </div>
        {qr && (
          <figure className="hidden shrink-0 sm:block">
            <img src={qr} alt={t('phone.qrAlt')} width="104" height="104" className="h-[104px] w-[104px] rounded-lg border border-border bg-white" />
            <figcaption className="mt-1 max-w-[104px] text-center text-[10.5px] leading-tight text-muted-foreground">{t('phone.qrHelp')}</figcaption>
          </figure>
        )}
      </div>
    </section>
  );
}
