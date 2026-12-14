import { BadgeCheck } from 'lucide-react';

const fieldCls = 'w-full min-h-10 px-3 rounded-lg border border-border bg-background text-[13px] text-foreground placeholder:text-muted-foreground';
const secondaryBtn = 'min-h-10 px-3 rounded-lg text-[13px] font-semibold border border-border text-foreground hover:bg-secondary disabled:opacity-50 inline-flex items-center justify-center gap-2';

// Shown to the Super Admin (owner build) in place of the add-on shop: Social Publisher is included, nothing to buy.
export function OwnerAccessCard({ t }) {
  return (
    <section className="rounded-xl border border-border bg-card p-5" aria-labelledby="social-owner-access">
      <div className="flex items-start gap-3">
        <span className="w-10 h-10 rounded-lg grid place-items-center shrink-0 bg-primary/10"><BadgeCheck className="w-5 h-5 text-primary" aria-hidden="true" /></span>
        <div className="min-w-0">
          <h2 id="social-owner-access" className="text-[15px] font-semibold text-foreground">{t('owner.badge')}</h2>
          <p className="mt-1 text-[13px] text-muted-foreground leading-relaxed">{t('owner.body')}</p>
        </div>
      </div>
    </section>
  );
}

// Developer keys, Super Admin only: the address the Instagram / TikTok / LinkedIn connect service is reached at.
// connect = { address, defaultAddress, isDefault } from getCredentials (absent for everyone else).
export function ConnectAddressField({ connect, value, onChange, t }) {
  if (!connect) return null;
  return (
    <fieldset className="space-y-3">
      <legend className="text-[13px] font-semibold text-foreground mb-1">{t('keys.connectTitle')}</legend>
      <p className="text-[12px] text-muted-foreground leading-relaxed">{t('keys.connectHelp')}</p>
      <label className="block"><span className="text-[12px] font-semibold text-foreground">{t('keys.connectLabel')}</span>
        <input className={fieldCls} type="url" inputMode="url" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" spellCheck="false" placeholder={connect.defaultAddress} /></label>
      {value !== connect.defaultAddress && (
        <button type="button" className={secondaryBtn} onClick={() => onChange(connect.defaultAddress)}>{t('keys.connectReset')}</button>
      )}
    </fieldset>
  );
}
