// Social Publisher page helpers (framework-free, so node:test covers them).
// A "person" is one SoftGlaze profile: that person's Instagram, TikTok, YouTube, X and LinkedIn accounts all
// belong to it, so the Accounts page lists accounts by profile.

export const PLATFORM_ORDER = ['instagram', 'tiktok', 'youtube', 'facebook', 'x', 'linkedin'];

// accounts: socialApi.listAccounts().accounts; profiles: [{ id, title }]; extraIds: profiles the person added
// on the page but has not connected yet. -> [{ profileId, title, byPlatform: { youtube: [acct], ... }, count }]
// People come first (in profile title order), then the accounts connected without a profile (profileId null).
export function groupByProfile(accounts, profiles, extraIds = []) {
  const titles = new Map((Array.isArray(profiles) ? profiles : []).map((p) => [p.id, p.title]));
  const people = new Map();
  const slot = (profileId) => {
    if (!people.has(profileId)) people.set(profileId, { profileId, title: profileId == null ? '' : (titles.get(profileId) || `#${profileId}`), byPlatform: {}, count: 0 });
    return people.get(profileId);
  };
  for (const a of Array.isArray(accounts) ? accounts : []) {
    const person = slot(a.profileId == null ? null : a.profileId);
    if (!person.title && a.profileTitle) person.title = a.profileTitle;
    (person.byPlatform[a.platform] ||= []).push(a);
    person.count += 1;
  }
  for (const id of extraIds) if (titles.has(id)) slot(id);
  const linked = [...people.values()].filter((p) => p.profileId != null).sort((a, b) => String(a.title).localeCompare(String(b.title)));
  const unlinked = people.get(null);
  return unlinked ? [...linked, unlinked] : linked;
}

// "3 of 25" counter; limit null = unlimited.
export function usageLabel(used, max) {
  const u = Math.max(0, Number(used) || 0);
  return max == null ? { used: u, limit: null, full: false } : { used: u, limit: Number(max), full: u >= Number(max) };
}

// Add-on prices from GET add-on offers -> "US$19 / month" style parts the page formats with Intl.
export function offerPrice(offer, lang = 'en') {
  if (!offer || offer.amount == null) return null;
  try {
    return new Intl.NumberFormat(lang, { style: 'currency', currency: offer.currency || 'USD', maximumFractionDigits: Number(offer.amount) % 100 === 0 ? 0 : 2 }).format(Number(offer.amount) / 100);
  } catch (_) { return null; }
}
