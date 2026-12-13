'use strict';
// Converts the cookie lists other platforms hand out into the shape SoftGlaze's own cookie import
// takes (src/main/ipcHandlers.js, importProfileCookies): objects with name, value, domain, path,
// secure, httpOnly, sameSite (Strict, Lax or None) and expires in unix seconds. Pure functions: no
// network, no Electron.

const MS_LIMIT = 1e11; // above this a number is milliseconds, not seconds (the app uses the same limit)

function toBool(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return /^(true|1|yes)$/i.test(v.trim());
  return false;
}

// Strict, Lax, None, or undefined when the platform did not set it or the value is unknown
// (unspecified, no_restriction means None).
function normalizeSameSite(v) {
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim().toLowerCase().replace(/[\s_-]/g, '');
  if (s === 'strict') return 'Strict';
  if (s === 'lax') return 'Lax';
  if (s === 'none' || s === 'norestriction') return 'None';
  return undefined;
}

// Expiry as unix seconds; 0 means a session cookie. Reads expirationDate, expires, expiry (numbers,
// numeric strings, milliseconds or ISO dates).
function expirySeconds(c) {
  if (c.session === true) return 0;
  for (const key of ['expirationDate', 'expires', 'expiry', 'expiration']) {
    const raw = c[key];
    if (raw === undefined || raw === null || raw === '') continue;
    let v = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(v) && typeof raw === 'string') {
      const parsed = Date.parse(raw);
      if (Number.isFinite(parsed)) v = parsed / 1000;
    }
    if (!Number.isFinite(v) || v <= 0) continue;
    if (v > MS_LIMIT) v = v / 1000;
    return Math.floor(v);
  }
  return 0;
}

function domainFromUrl(url) {
  try { return new URL(String(url)).hostname; } catch (e) { return ''; }
}

// One platform cookie -> SoftGlaze cookie, or null when it cannot be used (no name or no domain).
function normalizeCookie(c) {
  if (!c || typeof c !== 'object' || !c.name) return null;
  let domain = String(c.domain || '').trim();
  if (!domain && c.url) domain = domainFromUrl(c.url);
  if (!domain) return null;
  // A leading dot means "this domain and its subdomains". hostOnly:true means exactly this host.
  if (c.hostOnly === true) domain = domain.replace(/^\./, '');
  else if (c.hostOnly === false && !domain.startsWith('.')) domain = `.${domain}`;
  const out = {
    name: String(c.name),
    value: c.value === undefined || c.value === null ? '' : String(c.value),
    domain,
    path: c.path ? String(c.path) : '/',
    secure: toBool(c.secure),
    httpOnly: toBool(c.httpOnly)
  };
  const sameSite = normalizeSameSite(c.sameSite);
  if (sameSite) out.sameSite = sameSite;
  const exp = expirySeconds(c);
  if (exp > 0) out.expires = exp;
  return out;
}

// Accepts an array, a JSON string of an array, or an object holding the array under cookies.
// Returns { cookies, skipped } where skipped counts items that could not be used.
function normalizeCookies(input) {
  let data = input;
  if (typeof data === 'string') {
    const text = data.trim();
    if (!text) return { cookies: [], skipped: 0 };
    data = JSON.parse(text);
  }
  if (data && !Array.isArray(data) && typeof data === 'object') {
    data = data.cookies !== undefined ? data.cookies : (data.CookieData !== undefined ? data.CookieData : data.data);
    if (typeof data === 'string') return normalizeCookies(data);
  }
  if (!Array.isArray(data)) return { cookies: [], skipped: 0 };
  const cookies = [];
  let skipped = 0;
  for (const item of data) {
    const c = normalizeCookie(item);
    if (c) cookies.push(c); else skipped += 1;
  }
  return { cookies, skipped };
}

module.exports = { normalizeCookies, normalizeCookie, normalizeSameSite, expirySeconds };
