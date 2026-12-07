'use strict';
// Affiliate referral code kept by the app (SoftGlaze affiliate program, licensing-server/src/affiliate/).
// Where it comes from: the download page's "Open SoftGlaze Browser" link (softglaze://ref?code=CODE) or the optional
// "Referral code" field on the create-account screen. The newest one wins, it is kept for 60 days, and the licensing
// server gets it as `ref` with the account sign-up (licenseClient.js). An invalid code is ignored, never an error:
// sign-up must not depend on it. No Electron here, so node:test covers it directly.
const fs = require('node:fs');

const PROTOCOL = 'softglaze';
const KEEP_MS = 60 * 86400000;
const CODE_RE = /^[a-z0-9-]{3,24}$/;

// The code in its stored form (lowercase), or null when it is not a valid code.
function normalizeCode(value) {
  if (typeof value !== 'string') return null;
  const c = value.trim().toLowerCase();
  return CODE_RE.test(c) && !c.startsWith('-') && !c.endsWith('-') ? c : null;
}

// softglaze://ref?code=CODE (a slash after "ref" is accepted: some browsers add one). Anything else: null.
function parseRefUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 512) return null;
  let u;
  try { u = new URL(raw); } catch (_) { return null; }
  if (u.protocol !== `${PROTOCOL}:` || u.hostname.toLowerCase() !== 'ref') return null;
  if (u.pathname !== '' && u.pathname !== '/') return null;
  return normalizeCode(u.searchParams.get('code'));
}

// A store over one JSON file ({ code, source, savedAt }); without a file it lives in memory. `now` and `io` are
// injectable for tests.
function createReferralStore({ file = null, now = Date.now, io = fs } = {}) {
  let memory = null;

  function read() {
    if (!file) return memory;
    try {
      const j = JSON.parse(io.readFileSync(file, 'utf8'));
      return j && typeof j === 'object' ? j : null;
    } catch (_) { return null; }
  }
  function write(rec) {
    if (!file) { memory = rec; return; }
    try {
      if (rec) io.writeFileSync(file, JSON.stringify(rec), 'utf8');
      else io.rmSync(file, { force: true });
    } catch (_) { /* a code that cannot be saved is simply not kept */ }
  }

  // The code kept now, or null (none, invalid or older than 60 days; an old one is removed).
  function current() {
    const rec = read();
    if (!rec) return null;
    const code = normalizeCode(rec.code);
    const at = Number(rec.savedAt);
    if (!code || !Number.isFinite(at) || now() - at > KEEP_MS || at - now() > 86400000) { write(null); return null; }
    return code;
  }

  // Keeps `value` (last one wins). -> the stored code, or null when it was not a valid code (nothing changes).
  function remember(value, source = 'link') {
    const code = normalizeCode(value);
    if (!code) return null;
    write({ code, source: source === 'field' ? 'field' : 'link', savedAt: now() });
    return code;
  }

  function clear() { write(null); }

  return { current, remember, clear };
}

// The process-wide store. main.js points it at <userData>/referral.json.
let shared = createReferralStore();
function configure({ file } = {}) { shared = createReferralStore({ file }); return shared; }

// A softglaze:// URL from the operating system. -> true when it was a referral link (valid or not: it is handled).
function handleProtocolUrl(raw) {
  if (typeof raw !== 'string' || !/^softglaze:\/\/ref(?:[/?#]|$)/i.test(raw)) return false;
  const code = parseRefUrl(raw);
  if (code) shared.remember(code, 'link');
  return true;
}

// The softglaze://ref URL among a process's arguments (first start of the app through the link on Windows), if any.
function captureFromArgv(argv) {
  const list = Array.isArray(argv) ? argv : [];
  const url = list.find((a) => typeof a === 'string' && /^softglaze:\/\/ref(?:[/?#]|$)/i.test(a));
  return url ? handleProtocolUrl(url) : false;
}

module.exports = {
  KEEP_MS, CODE_RE, normalizeCode, parseRefUrl, createReferralStore, configure, handleProtocolUrl, captureFromArgv,
  current: () => shared.current(), remember: (v, s) => shared.remember(v, s), clear: () => shared.clear()
};
