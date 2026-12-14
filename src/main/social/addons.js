'use strict';
// Paid add-ons carried by the signed licence lease (payload.addons):
//   [{ key: 'social', maxAccounts: 25 | null, exp: <unix seconds> }]
// null maxAccounts = unlimited. Absent or [] = no add-ons. Pure: no Electron, DB or globals.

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
    const prev = byKey.get(key);
    if (!prev || exp > prev.exp) byKey.set(key, { key, maxAccounts, exp });
  }
  return [...byKey.values()];
}

// limits.social for a licence view: { enabled, maxAccounts }.
//   exempt (certified owner build)  -> enabled, unlimited
//   Free                            -> off
//   trial and paid                  -> on only with a valid 'social' add-on (the add-on is bought on top of Pro or Enterprise)
function socialLimits(license, nowSec = Math.floor(Date.now() / 1000)) {
  const lic = (license && typeof license === 'object') ? license : {};
  if (lic.isExempt === true) return { enabled: true, maxAccounts: null };
  if (String(lic.type || '').toLowerCase() === 'free') return { enabled: false, maxAccounts: 0 };
  const entry = normalizeAddons(lic.addons, nowSec).find((a) => a.key === 'social');
  if (!entry) return { enabled: false, maxAccounts: 0 };
  return { enabled: true, maxAccounts: entry.maxAccounts };
}

module.exports = { normalizeAddons, socialLimits };
