import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CalendarClock, ExternalLink, Loader2, ShoppingCart, Sparkles } from 'lucide-react';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { offerPrice } from '@/lib/socialUi.mjs';

const primaryBtn = 'min-h-10 px-4 rounded-lg text-[13px] font-semibold text-white bg-primary hover:bg-primary-hover disabled:opacity-50 inline-flex items-center justify-center gap-2';
const secondaryBtn = 'min-h-10 px-3 rounded-lg text-[13px] font-semibold border border-border text-foreground hover:bg-secondary disabled:opacity-50 inline-flex items-center justify-center gap-2';
const POLL_MS = 6000;

function formatDate(iso, lang) {
  try { return new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(iso)); } catch (_) { return String(iso || '').slice(0, 10); }
}

// The add-on shop: current size and end date, the offers from the licensing server, the payment method, and the
// payment itself (opens the provider page, then waits for the licence to show the add-on). Used on the locked page
// (current = null) and as the "Add-on" card on the full page (upgrade size, buy more time).
export default function SocialAddonCard({ t, lang, offers, addon, canBuy, onChanged, errText }) {
  const navigate = useNavigate();
  const [methods, setMethods] = useState([]);
  const [method, setMethod] = useState('');
  const [sel, setSel] = useState('');
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(null); // { url } while the payment is open
  const [err, setErr] = useState('');
  const [needsPlan, setNeedsPlan] = useState(false);
  const [done, setDone] = useState(false);
  const poll = useRef(null);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; if (poll.current) clearInterval(poll.current); }, []);

  useEffect(() => {
    if (!canBuy) return;
    softglazeApi.social.addonMethods().then((r) => {
      if (!live.current) return;
      const list = (r && r.methods) || [];
      setMethods(list);
      setMethod((m) => m || (list[0] ? list[0].id : ''));
    }).catch(() => {});
  }, [canBuy]);
  useEffect(() => { if (!sel && offers.length) setSel(offers[0].key); }, [offers, sel]);

  const offer = offers.find((o) => o.key === sel) || null;
  const cap = (o) => (o.maxAccounts == null ? Infinity : o.maxAccounts);
  const current = addon ? { cap: addon.maxAccounts == null ? Infinity : addon.maxAccounts } : null;
  const verb = !offer || !current ? 'buy' : (cap(offer) > current.cap ? 'upgrade' : 'buyMore');

  async function buy() {
    if (!offer) return;
    setErr(''); setNeedsPlan(false); setDone(false); setBusy(true);
    try {
      const c = await softglazeApi.social.addonBuy({ addonKey: offer.key, provider: method });
      setWaiting({ url: c.url });
      try { window.open(c.url, '_blank'); } catch (_) { /* the link below works */ }
      if (poll.current) clearInterval(poll.current);
      poll.current = setInterval(async () => {
        try {
          const r = await softglazeApi.social.addonPoll({ before: c.before || null });
          if (r && r.paid && live.current) {
            clearInterval(poll.current); poll.current = null;
            setWaiting(null); setDone(true);
            onChanged();
          }
        } catch (_) { /* keep waiting */ }
      }, POLL_MS);
    } catch (e) {
      if (e && e.code === 'paid_plan_required') setNeedsPlan(true); else setErr(errText(e));
    } finally { if (live.current) setBusy(false); }
  }
  function stopWaiting() { if (poll.current) { clearInterval(poll.current); poll.current = null; } setWaiting(null); }

  return (
    <section className="rounded-xl border border-border bg-card p-4 sm:p-5" aria-labelledby="social-addon-title">
      <div className="flex items-start gap-3">
        <span className="h-9 w-9 rounded-xl bg-primary/10 text-primary grid place-items-center shrink-0" aria-hidden="true"><ShoppingCart className="w-4 h-4" /></span>
        <div className="min-w-0">
          <h3 id="social-addon-title" className="text-[15px] font-semibold text-foreground">{t('addon.title')}</h3>
          {addon ? (
            <p className="text-[13px] text-muted-foreground mt-0.5">
              {addon.maxAccounts ? t('locked.upTo', { max: addon.maxAccounts }) : t('locked.unlimited')}
              <span className="inline-flex items-center gap-1 ms-2"><CalendarClock className="w-3.5 h-3.5" aria-hidden="true" />{t('addon.expires', { date: formatDate(addon.expiresAt, lang) })}</span>
            </p>
          ) : null}
        </div>
      </div>

      {offers.length > 0 && canBuy ? (
        <div className="mt-4">
          <h4 className="text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">{t('addon.offersTitle')}</h4>
          <div role="radiogroup" aria-label={t('addon.offersTitle')} className="mt-2 grid gap-2 grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))]">
            {offers.map((o) => {
              const on = o.key === sel;
              return (
                <button key={o.key} type="button" role="radio" aria-checked={on} onClick={() => setSel(o.key)}
                  className="text-start rounded-lg border px-3 py-2.5 min-h-11 transition-colors"
                  style={on ? { borderColor: 'color-mix(in srgb, var(--primary) 55%, transparent)', background: 'color-mix(in srgb, var(--primary) 8%, transparent)' } : { borderColor: 'var(--border)' }}>
                  <span className="block text-[13px] font-medium text-foreground">{o.maxAccounts ? t('locked.upTo', { max: o.maxAccounts }) : t('locked.unlimited')}</span>
                  <span className="block text-[12px] text-muted-foreground">{offerPrice(o, lang)}{o.interval ? ` / ${t(`locked.interval.${o.interval}`, { defaultValue: o.interval })}` : ''}</span>
                </button>
              );
            })}
          </div>
          {addon ? <p className="mt-2 text-[12px] text-muted-foreground">{t('addon.stackHint')}</p> : null}

          {methods.length > 1 ? (
            <label className="mt-3 block max-w-xs">
              <span className="text-[12px] font-semibold text-foreground">{t('addon.payWith')}</span>
              <select className="mt-1 w-full min-h-10 px-3 rounded-lg border border-border bg-background text-[13px] text-foreground" value={method} onChange={(e) => setMethod(e.target.value)}>
                {methods.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </label>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="button" className={primaryBtn} disabled={busy || !offer || !method || Boolean(waiting)} onClick={buy}>
              {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Sparkles className="w-4 h-4" aria-hidden="true" />}{t(`addon.${verb}`)}
            </button>
            {!methods.length ? <span className="text-[12px] text-muted-foreground">{t('addon.noMethods')}</span> : null}
          </div>
        </div>
      ) : null}

      {waiting ? (
        <div role="status" className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-[13px] text-foreground">
          <Loader2 className="w-4 h-4 animate-spin text-primary shrink-0" aria-hidden="true" />
          <span className="flex-1 basis-56">{t('addon.waiting')}</span>
          <a href={waiting.url} target="_blank" rel="noreferrer" className={secondaryBtn}><ExternalLink className="w-4 h-4" aria-hidden="true" />{t('addon.reopen')}</a>
          <button type="button" className={secondaryBtn} onClick={stopWaiting}>{t('actions.cancel')}</button>
        </div>
      ) : null}
      {done ? <p role="status" className="mt-4 text-[13px] text-foreground">{t('addon.paid')}</p> : null}
      {needsPlan ? (
        <div role="alert" className="mt-4 flex flex-wrap items-center gap-3 text-[13px]" style={{ color: 'var(--destructive)' }}>
          <span className="flex-1 basis-56">{t('addon.planNeeded')}</span>
          <button type="button" className={secondaryBtn} onClick={() => navigate('/billing')}>{t('locked.cta')}</button>
        </div>
      ) : null}
      {err ? <p role="alert" className="mt-4 text-[13px]" style={{ color: 'var(--destructive)' }}>{err}</p> : null}
    </section>
  );
}
