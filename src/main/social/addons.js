'use strict';
// Paid add-ons carried by the signed licence lease (payload.addons):
//   [{ key: 'social', maxAccounts: number | null, exp: <unix seconds>, platforms?: [{ id: 'tiktok', exp: <unix seconds> }, ...] }]
// One entry per kind (the licensing server merges every active grant of the install). `platforms` lists the platforms
// the install has bought, each with its own end date, so each expires on its own; an entry WITHOUT `platforms` (a
// server from before per-platform add-ons) means all platforms until `exp`. `exp` is the latest platform date.
// null maxAccounts = unlimited. Absent or [] = no add-ons. Pure: no Electron, DB or globals.
// Free trial: the server signs the same entry into the trial lease, ending with the trial, and marks every platform that
// only the trial covers with `trial: true`. A bought or given platform is never marked.

// The platforms the Social Publisher knows, in the order the app lists them (same ids as the server's add-on catalogue).
const SOCIAL_PLATFORMS = Object.freeze(['tiktok', 'instagram', 'youtube', 'facebook', 'x', 'linkedin']);

const KEY_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const MAX_ENTRIES = 16;
const MAX_ACCOUNTS_CEILING = 1000000;

// Keeps only well-formed, unexpired entries; anything else is dropped (never throws). When a key
// appears twice the later expiry wins, so a renewed add-on cannot be shadowed by a stale entry.
function normalizeAddons(raw, nowSec = Math.floor(Date.now() / 1000)) {
  if (!Array.isArray(raw)) return [];
  const byKey = new Map();
  for (const item of raw.slice(0, MAX_ENTRIES)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const key = item.key;
    if (typeof key !== 'string' || !KEY_RE.test(key)) continue;
    const exp = item.exp;
    if (typeof exp !== 'number' || !Number.isInteger(exp) || exp <= 0) continue;
    if (exp < nowSec) continue;
    let maxAccounts = null;
    if (item.maxAccounts !== null && item.maxAccounts !== undefined) {
      const m = item.maxAccounts;
      if (typeof m !== 'number' || !Number.isInteger(m) || m <= 0 || m > MAX_ACCOUNTS_CEILING) continue;
      maxAccounts = m;
    }
    const entry = { key, maxAccounts, exp };
    if (item.platforms !== undefined && item.platforms !== null) {
      // A platforms list that is not an array, or has no valid unexpired platform, grants nothing (never "all").
      const seen = new Set();
      const list = [];
      for (const p of Array.isArray(item.platforms) ? item.platforms.slice(0, 32) : []) {
        if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !KEY_RE.test(p.id) || seen.has(p.id)) continue;
        if (typeof p.exp !== 'number' || !Number.isInteger(p.exp) || p.exp <= 0 || p.exp < nowSec) continue;
        seen.add(p.id);
        list.push({ id: p.id, exp: p.exp, ...(p.trial === true ? { trial: true } : {}) });
      }
      if (!list.length) continue;
      entry.platforms = list;
    }
    const prev = byKey.get(key);
    if (!prev || exp > prev.exp) byKey.set(key, entry);
  }
  return [...byKey.values()];
}

// limits.social for a licence view: { enabled, maxAccounts, platforms: [ids], expires: { id: unix s } }.
//   exempt (certified owner build)  -> enabled, unlimited, every platform, no end date
//   Free                            -> off
//   trial and paid                  -> on only with a valid 'social' add-on (bought on top of Pro or Enterprise); platforms
//                                      = the ones bought and not yet ended (all of them for an entry without `platforms`)
//   trial: { platforms: [ids], until: unix s }, only when some platform comes from the free trial alone
// `enabled` means at least one platform is active. Use platformAllowed() for a single platform, with the live clock.
function socialLimits(license, nowSec = Math.floor(Date.now() / 1000)) {
  const lic = (license && typeof license === 'object') ? license : {};
  if (lic.isExempt === true) return { enabled: true, maxAccounts: null, platforms: [...SOCIAL_PLATFORMS], expires: {} };
  if (String(lic.type || '').toLowerCase() === 'free') return { enabled: false, maxAccounts: 0, platforms: [], expires: {} };
  const entry = normalizeAddons(lic.addons, nowSec).find((a) => a.key === 'social');
  if (!entry) return { enabled: false, maxAccounts: 0, platforms: [], expires: {} };
  const list = entry.platforms || SOCIAL_PLATFORMS.map((id) => ({ id, exp: entry.exp }));
  const expires = {};
  for (const p of list) expires[p.id] = p.exp;
  const fromTrial = list.filter((p) => p.trial === true);
  return {
    enabled: list.length > 0, maxAccounts: entry.maxAccounts, platforms: list.map((p) => p.id), expires,
    ...(fromTrial.length ? { trial: { platforms: fromTrial.map((p) => p.id), until: Math.max(...fromTrial.map((p) => p.exp)) } } : {})
  };
}

// The same entry without what only the trial gives: what was bought or given, or null. The buy flow looks at this, so the
// trial is never taken for a purchase.
function boughtPart(entry) {
  if (!entry || !entry.platforms) return entry || null;
  const platforms = entry.platforms.filter((p) => p.trial !== true);
  return platforms.length ? { ...entry, platforms, exp: Math.max(...platforms.map((p) => p.exp)) } : null;
}

// Is this platform usable right now under limits.social? Checks the platform's own end date against the live clock, so a
// platform that ends while the app is running stops without waiting for the next lease. Owner (no end dates) always passes.
function platformAllowed(social, platform, nowMs = Date.now()) {
  if (!social || social.enabled !== true) return false;
  // A limits object without a platform list (older callers, tests) means every platform.
  if (Array.isArray(social.platforms) && !social.platforms.includes(platform)) return false;
  const exp = social.expires && social.expires[platform];
  return exp == null || exp * 1000 > nowMs;
}

module.exports = { SOCIAL_PLATFORMS, normalizeAddons, socialLimits, platformAllowed, boughtPart };
