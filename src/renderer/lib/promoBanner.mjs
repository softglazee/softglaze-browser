// Seasonal offer banner: the Holiday Sale (from 9 Dec 2026 19:00 UTC (midnight in Pakistan) to 10 Jan 2027, UTC). Pure and framework-free so node:test
// can exercise it; AppShell renders the result with components/PromoBanner.jsx.
//
// Who sees it: an unpaid licence (Free plan, trial, trial in grace, ended), never a paid or exempt one, never one
// that already holds a lifetime term, and never a licence registered to another computer. When: only inside the
// offer's UTC window, read from the computer's clock, so it switches itself on and off with no update. The prices
// come from the licensing server (GET /v1/plans/offers, through main: billing:get-offers) and are never written
// here; when the server cannot be reached the banner says the offer without a price. The end date shown is the
// earlier of the window end and the end the server gives, and the banner is hidden when the server says the
// lifetime offers have ended, sold out or not started. It can be dismissed; the dismissal is kept per offer. The
// words come from the common namespace (promo.<key>.*, promo.cta, promo.dismiss) in every app language; the
// English below is the fallback when no translate function is given (tests, a missing key).
import { intlLocale } from './intl.mjs';
import { isLifetimeTerm } from './planPeriods.mjs';

export const PROMOS = Object.freeze([
  Object.freeze({
    id: 'holiday-2026',
    key: 'holiday2026',
    start: Date.parse('2026-12-09T19:00:00Z'),
    end: Date.parse('2027-01-10T23:59:59Z'),
    // The page keeps its address (/black-friday); it is titled Holiday Sale.
    url: 'https://browser.softglaze.com/black-friday?utm_source=app&utm_medium=banner&utm_campaign=holiday2026',
    text: 'Holiday Sale: Pro Lifetime {{pro}} or Enterprise Lifetime {{enterprise}}, one payment. Ends {{end}}.',
    textOne: 'Holiday Sale: {{plan}} {{price}}, one payment. Ends {{end}}.',
    textNoPrice: 'Holiday Sale: Pro and Enterprise Lifetime at a reduced one-time price. Ends {{end}}.'
  })
]);

export const PROMO_LABELS = Object.freeze({ cta: 'See the offer', dismiss: 'Hide this offer' });

const STORAGE_PREFIX = 'sg.promo.dismissed.';
const PLAN_NAMES = Object.freeze({ pro: 'Pro Lifetime', enterprise: 'Enterprise Lifetime' });

export function isPromoAudience(license) {
  if (!license || typeof license !== 'object') return false;
  if (license.isExempt || license.isPaid) return false;
  if (license.reason === 'machine_mismatch') return false;
  // A lifetime term is a paid licence; this is a second guard in case a licence reaches here flagged otherwise.
  if (isLifetimeTerm({ planKey: license.plan, endsAt: license.endsAt })) return false;
  return true;
}

export function activePromo(now = Date.now(), promos = PROMOS) {
  const t = Number(now);
  return promos.find((p) => t >= p.start && t <= p.end) || null;
}

// "US$49", "US$49.50", "EUR 49". amount is in minor units (cents), as the server sends it.
export function formatOfferPrice(amount, currency) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return null;
  const major = Math.round(n) / 100;
  const text = Number.isInteger(major) ? String(major) : major.toFixed(2);
  const cur = String(currency || 'USD').toUpperCase();
  return cur === 'USD' ? `US$${text}` : `${cur} ${text}`;
}

// What the server's offers say about the lifetime plans:
//   { known: false }                                  no usable answer (offline, old server): show the offer with no price
//   { known: true, open: false }                      nothing is on sale now (ended, sold out, not started, or no lifetime plan)
//   { known: true, open: true, prices, endsAt }       on sale; prices by tier, endsAt = earliest end the server gives (ms) or null
export function readOffers(offers) {
  if (!Array.isArray(offers)) return { known: false };
  const life = offers.filter((o) => o && o.lifetime === true);
  const open = life.filter((o) => o.state === 'open');
  if (open.length === 0) return { known: true, open: false };
  const prices = {};
  let endsAt = null;
  for (const o of open) {
    const tier = String(o.tier || '').toLowerCase();
    const price = formatOfferPrice(o.amount, o.currency);
    if (price && PLAN_NAMES[tier] && !prices[tier]) prices[tier] = price;
    const end = o.endsAt ? Date.parse(o.endsAt) : NaN;
    if (Number.isFinite(end) && (endsAt === null || end < endsAt)) endsAt = end;
  }
  return { known: true, open: true, prices, endsAt };
}

export function formatPromoEnd(ms, lang) {
  try {
    return new Intl.DateTimeFormat(intlLocale(lang), { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC', timeZoneName: 'short' }).format(new Date(ms));
  } catch (e) {
    return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  }
}

// -> { id, url, text, cta, dismiss, end } | null
// t: i18next's t for the common namespace (optional). offers: the array from billing:get-offers (or null/undefined).
export function pickPromo(license, { now = Date.now(), dismissed = () => false, path = '', t = null, lang = 'en', offers = null } = {}) {
  if (!isPromoAudience(license)) return null;
  if (/^\/billing(\/|$)/.test(String(path || ''))) return null;
  const p = activePromo(now);
  if (!p || dismissed(p.id)) return null;
  const read = readOffers(offers);
  if (read.known && !read.open) return null;
  // The honest end: the server's date when it is sooner than the built-in window end.
  const end = read.known && read.endsAt && read.endsAt < p.end ? read.endsAt : p.end;
  if (end < Number(now)) return null;
  const fill = (str, vars) => String(str).replace(/\{\{(\w+)\}\}/g, (m, k) => (vars[k] != null ? vars[k] : m));
  const tr = (key, fallback, vars = {}) => fill(typeof t === 'function' ? t(key, { ...vars, defaultValue: fallback }) : fallback, vars);
  const endText = formatPromoEnd(end, lang);
  const prices = read.known ? read.prices : {};
  let text;
  if (prices.pro && prices.enterprise) text = tr(`promo.${p.key}.text`, p.text, { pro: prices.pro, enterprise: prices.enterprise, end: endText });
  else if (prices.pro || prices.enterprise) {
    const tier = prices.pro ? 'pro' : 'enterprise';
    text = tr(`promo.${p.key}.textOne`, p.textOne, { plan: PLAN_NAMES[tier], price: prices[tier], end: endText });
  } else text = tr(`promo.${p.key}.textNoPrice`, p.textNoPrice, { end: endText });
  return {
    id: p.id, url: p.url, end, text,
    cta: tr('promo.cta', PROMO_LABELS.cta),
    dismiss: tr('promo.dismiss', PROMO_LABELS.dismiss)
  };
}

// localStorage can be missing or throw (private profile, cleared data): never let that break the shell.
export function isPromoDismissed(id, storage = globalThis.localStorage) {
  try { return Boolean(storage && storage.getItem(STORAGE_PREFIX + id) === '1'); } catch (_) { return false; }
}

export function dismissPromo(id, storage = globalThis.localStorage) {
  try { if (storage) storage.setItem(STORAGE_PREFIX + id, '1'); } catch (_) { /* session-only dismissal */ }
}
