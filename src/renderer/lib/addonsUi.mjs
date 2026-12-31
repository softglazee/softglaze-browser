// Add-ons page helpers (framework-free, so node:test covers them). The server owns names, platforms and prices
// (GET /v1/addons/public); the app only groups them: one offer per platform and interval, plus the all-in-one bundle.

// The platforms the Social Publisher sells, in the order the page lists them (same ids as the server catalogue).
export const ADDON_PLATFORMS = ['tiktok', 'instagram', 'youtube', 'facebook', 'x', 'linkedin'];
export const INTERVALS = ['month', 'year'];

// offers: social:offers -> [{ key, label, platforms: [ids], amount (cents), currency, interval, months, description }]
// -> { bundle: { month, year }, platforms: { tiktok: { month, year }, ... } } where each leaf is an offer or undefined.
// An offer that unlocks every platform is the bundle; one that unlocks exactly one is that platform's add-on; anything
// in between (an offer the admin added later) is ignored by this page rather than guessed at.
export function groupOffers(offers) {
  const out = { bundle: {}, platforms: {} };
  for (const o of Array.isArray(offers) ? offers : []) {
    if (!o || !INTERVALS.includes(o.interval) || !Array.isArray(o.platforms)) continue;
    const mine = o.platforms.filter((p) => ADDON_PLATFORMS.includes(p));
    if (mine.length === ADDON_PLATFORMS.length) out.bundle[o.interval] = o;
    else if (mine.length === 1) (out.platforms[mine[0]] ||= {})[o.interval] = o;
  }
  return out;
}

// The server decides what is on sale: a platform it has no offer for is "coming soon" (TikTok, for example, until it has
// approved public posts). Without any offer at all (no internet) nothing is known, so nothing is called "soon".
export function comingSoon(offers, platform) {
  const { bundle, platforms } = groupOffers(offers);
  if (!Object.keys(bundle).length && !Object.keys(platforms).length) return false;
  return !platforms[platform];
}

// The page's order: platforms on sale first, then the ones to come.
export function saleOrder(offers) {
  return [...ADDON_PLATFORMS].sort((a, b) => Number(comingSoon(offers, a)) - Number(comingSoon(offers, b)));
}

// What the bundle saves against buying each platform on its own, in the same interval.
// -> { sum, saved, percent } (cents, whole percent) or null when the bundle or any platform has no price for it.
export function bundleSaving(grouped, interval) {
  const bundle = grouped.bundle[interval];
  if (!bundle) return null;
  let sum = 0;
  for (const id of ADDON_PLATFORMS) {
    const o = grouped.platforms[id] && grouped.platforms[id][interval];
    if (!o || o.currency !== bundle.currency) return null;
    sum += Number(o.amount);
  }
  const saved = sum - Number(bundle.amount);
  if (!(saved > 0) || !(sum > 0)) return null;
  return { sum, saved, percent: Math.round((saved / sum) * 100) };
}

// Money in the offer's currency: "$1", "$10", "$5.50". Whole amounts drop the cents.
export function money(cents, currency = 'USD', lang = 'en') {
  if (!Number.isFinite(Number(cents))) return '';
  try {
    return new Intl.NumberFormat(lang, { style: 'currency', currency, maximumFractionDigits: Number(cents) % 100 === 0 ? 0 : 2 }).format(Number(cents) / 100);
  } catch (_) { return `${(Number(cents) / 100).toFixed(2)} ${currency}`; }
}

// status.access: { tiktok: { active, expiresAt }, ... } -> { active: n, total, all, latest (ISO of the latest end among the active ones) }
export function coverage(access) {
  const rows = ADDON_PLATFORMS.map((id) => (access && access[id]) || { active: false, expiresAt: null });
  const active = rows.filter((r) => r.active);
  const ends = active.map((r) => r.expiresAt).filter(Boolean).sort();
  return { active: active.length, total: ADDON_PLATFORMS.length, all: active.length === ADDON_PLATFORMS.length, latest: ends.length ? ends[ends.length - 1] : null };
}

// The monthly offer to show on a "not bought" prompt for a platform (e.g. on the Accounts tab), or null.
export function monthlyOfferFor(offers, platform) {
  const g = groupOffers(offers);
  return (g.platforms[platform] && g.platforms[platform].month) || null;
}
