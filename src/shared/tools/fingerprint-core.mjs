// The logic behind /tools/fingerprint-check, kept free of the page so it can be tested with node --test
// (tests/tools/fingerprint-check.test.mjs). The page script (fingerprint-check.ts) collects the values
// in the browser and calls these. Nothing here reads the network or the DOM.

/** Offset of a time zone from UTC in minutes at a moment (positive east of UTC), or null for a bad name. */
export function tzOffsetMinutes(timeZone, date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(date);
    const name = parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
    if (name === 'GMT') return 0;
    const m = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(name);
    if (!m) return null;
    const mins = Number(m[2]) * 60 + Number(m[3] ?? 0);
    return m[1] === '-' ? -mins : mins;
  } catch {
    return null;
  }
}

/** Languages people commonly use in a country (ISO 3166 code to base language codes). Only the larger countries. */
export const COUNTRY_LANGS = {
  US: ['en', 'es'], GB: ['en'], CA: ['en', 'fr'], AU: ['en'], NZ: ['en'], IE: ['en', 'ga'], ZA: ['en', 'af', 'zu', 'xh'],
  IN: ['hi', 'en', 'bn', 'ta', 'te', 'mr', 'gu', 'kn', 'ml', 'pa', 'ur'], PK: ['ur', 'en', 'pa', 'sd', 'ps'], BD: ['bn', 'en'],
  PH: ['en', 'fil', 'tl'], SG: ['en', 'zh', 'ms', 'ta'], MY: ['ms', 'en', 'zh', 'ta'], NG: ['en', 'ha', 'yo', 'ig'], KE: ['en', 'sw'],
  DE: ['de'], AT: ['de'], CH: ['de', 'fr', 'it', 'rm'], FR: ['fr'], BE: ['nl', 'fr', 'de'], NL: ['nl', 'fy'], LU: ['fr', 'de', 'lb'],
  ES: ['es', 'ca', 'gl', 'eu'], PT: ['pt'], IT: ['it'], PL: ['pl'], CZ: ['cs'], SK: ['sk'], HU: ['hu'], RO: ['ro'], BG: ['bg'],
  GR: ['el'], SE: ['sv'], NO: ['nb', 'nn', 'no'], DK: ['da'], FI: ['fi', 'sv'], IS: ['is'], EE: ['et'], LV: ['lv'], LT: ['lt'],
  HR: ['hr'], RS: ['sr'], SI: ['sl'], UA: ['uk', 'ru'], RU: ['ru'], BY: ['be', 'ru'], KZ: ['kk', 'ru'], TR: ['tr'],
  SA: ['ar'], AE: ['ar', 'en'], EG: ['ar'], MA: ['ar', 'fr'], DZ: ['ar', 'fr'], IQ: ['ar', 'ku'], JO: ['ar'], KW: ['ar'], QA: ['ar'],
  IL: ['he', 'ar'], IR: ['fa'], AF: ['fa', 'ps'], JP: ['ja'], KR: ['ko'], CN: ['zh'], TW: ['zh'], HK: ['zh', 'en'],
  TH: ['th'], VN: ['vi'], ID: ['id'], BR: ['pt'], MX: ['es'], AR: ['es'], CL: ['es'], CO: ['es'], PE: ['es'], VE: ['es']
};

/** Base language of a tag: "pt-BR" is "pt", "zh_Hant" is "zh", "nb-NO" is "nb". */
export function baseLang(tag) {
  return String(tag || '').toLowerCase().split(/[-_]/)[0];
}

/** Languages in an Accept-Language header, in the order sent, without q values: "de-DE,de;q=0.9" is ["de-DE","de"]. */
export function parseAcceptLanguage(header) {
  if (!header) return [];
  return String(header).split(',').map((s) => s.split(';')[0].trim()).filter((s) => s && s !== '*');
}

/**
 * Do the browser's languages fit the IP's country? Returns true, false, or null when the country is not in the table.
 * Fits when any of the languages is one people commonly use there.
 */
export function languageFitsCountry(languages, countryCode) {
  const common = COUNTRY_LANGS[String(countryCode || '').toUpperCase()];
  if (!common || !languages || !languages.length) return null;
  return languages.some((l) => common.includes(baseLang(l)));
}

/** The OS family and the browser a user agent says it is. */
export function parseUserAgent(ua) {
  const s = String(ua || '');
  let os = 'Unknown';
  if (/Android/i.test(s)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(s)) os = 'iOS';
  else if (/CrOS/i.test(s)) os = 'ChromeOS';
  else if (/Windows/i.test(s)) os = 'Windows';
  else if (/Macintosh|Mac OS X/i.test(s)) os = 'macOS';
  else if (/Linux|X11/i.test(s)) os = 'Linux';
  let browser = 'Unknown';
  if (/Edg(e|A|iOS)?\//.test(s)) browser = 'Edge';
  else if (/OPR\/|Opera/.test(s)) browser = 'Opera';
  else if (/Firefox\/|FxiOS\//.test(s)) browser = 'Firefox';
  else if (/Chrome\/|CriOS\//.test(s)) browser = 'Chrome';
  else if (/Safari\//.test(s)) browser = 'Safari';
  const v = /(?:Chrome|Firefox|Edg|Edge|EdgA|OPR|Version|CriOS|FxiOS)\/(\d+)/.exec(s);
  return { os, browser, major: v ? Number(v[1]) : null, headless: /HeadlessChrome/i.test(s) };
}

/** The OS name Client Hints (navigator.userAgentData.platform) gives, as the same family names. */
export function hintsOs(platform) {
  const p = String(platform || '').toLowerCase();
  if (!p) return null;
  if (p === 'windows') return 'Windows';
  if (p === 'macos') return 'macOS';
  if (p === 'android') return 'Android';
  if (p === 'chrome os' || p === 'chromeos') return 'ChromeOS';
  if (p === 'linux') return 'Linux';
  if (p === 'ios') return 'iOS';
  return null;
}

/** Does navigator.platform belong to the OS the user agent claims? null when it cannot be told. */
export function platformMatchesOs(os, platform) {
  const p = String(platform || '');
  if (!p || os === 'Unknown') return null;
  switch (os) {
    case 'Windows': return /^Win/i.test(p);
    case 'macOS': return /^Mac/i.test(p);
    case 'iOS': return /iPhone|iPad|iPod|^Mac/i.test(p);
    case 'Android': return /Android|^Linux/i.test(p);
    case 'ChromeOS': return /Linux|CrOS/i.test(p);
    case 'Linux': return /^Linux|X11|FreeBSD/i.test(p);
    default: return null;
  }
}

/**
 * Compares the OS in the user agent with navigator.platform and with Client Hints.
 * Returns { ok, reasons: [ "platform" | "hints" ] }, ok null when nothing could be compared.
 */
export function osConsistency({ userAgent, platform, hintsPlatform }) {
  const ua = parseUserAgent(userAgent);
  const reasons = [];
  let compared = 0;
  const pm = platformMatchesOs(ua.os, platform);
  if (pm !== null) { compared++; if (!pm) reasons.push('platform'); }
  const h = hintsOs(hintsPlatform);
  if (h) {
    compared++;
    // Android and ChromeOS UAs also say "Linux"; the hints name them exactly, and the UA parser puts them first.
    if (h !== ua.os) reasons.push('hints');
  }
  return { ok: compared === 0 ? null : reasons.length === 0, reasons, uaOs: ua.os, hintsOs: h };
}

/** Signs of an automated or headless browser. Returns a list of short codes; empty means none seen. */
export function headlessHints({ webdriver, userAgent, languages, pluginsLength, hasChromeObject, isChromium }) {
  const out = [];
  if (webdriver === true) out.push('webdriver');
  if (/HeadlessChrome/i.test(String(userAgent || ''))) out.push('headless-ua');
  if (Array.isArray(languages) && languages.length === 0) out.push('no-languages');
  if (isChromium && hasChromeObject === false) out.push('no-chrome-object');
  if (isChromium && pluginsLength === 0 && !/Mobile|Android/i.test(String(userAgent || ''))) out.push('no-plugins');
  return out;
}

const PRIVATE_V4 = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;

/** Public IPv4/IPv6 or not. */
export function isPrivateIp(ip) {
  const s = String(ip || '').toLowerCase();
  if (s.includes(':')) return s === '::1' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s === '::';
  return PRIVATE_V4.test(s);
}

/**
 * Reads one ICE candidate line ("candidate:1 1 udp 2113937151 192.168.1.5 54321 typ host ...").
 * Returns { ip, type, kind } or null. kind: "mdns" (hidden behind a random .local name), "private", "public".
 */
export function parseCandidate(line) {
  const parts = String(line || '').replace(/^a=/, '').trim().split(/\s+/);
  if (parts.length < 8 || !/^candidate:/.test(parts[0])) return null;
  const addr = parts[4];
  const ti = parts.indexOf('typ');
  const type = ti > 0 ? parts[ti + 1] : null;
  if (!addr || !type) return null;
  if (/\.local$/i.test(addr)) return { ip: addr, type, kind: 'mdns' };
  return { ip: addr, type, kind: isPrivateIp(addr) ? 'private' : 'public' };
}

/**
 * The WebRTC verdict. candidates: parsed candidates. requestIp: the address the site sees.
 * Returns { ok, publicIps, localIps, hiddenLocal, different }.
 * ok is false only when a public address other than the request address shows up; null when no candidate came back.
 */
export function evaluateWebrtc(candidates, requestIp) {
  const list = (candidates || []).filter(Boolean);
  if (!list.length) return { ok: null, publicIps: [], localIps: [], hiddenLocal: 0, different: [] };
  const uniq = (a) => [...new Set(a)];
  const publicIps = uniq(list.filter((c) => c.kind === 'public').map((c) => c.ip));
  const localIps = uniq(list.filter((c) => c.kind === 'private').map((c) => c.ip));
  const hiddenLocal = uniq(list.filter((c) => c.kind === 'mdns').map((c) => c.ip)).length;
  const same = (a, b) => String(a).toLowerCase() === String(b || '').toLowerCase();
  const different = requestIp ? publicIps.filter((ip) => !same(ip, requestIp)) : [];
  return { ok: requestIp ? different.length === 0 : null, publicIps, localIps, hiddenLocal, different };
}

/**
 * The mismatch checks. Each gets a status: "ok", "warn" or "skip" (not enough data to judge).
 * input: { geo: {countryCode, timezone} | null, browserTimeZone, languages, webrtc (evaluateWebrtc result) | null,
 *          userAgent, platform, hintsPlatform, headless: [codes], now }
 * Returns [{ id, status, data }]; the page turns each into words.
 */
export function runChecks(input) {
  const out = [];
  const geo = input.geo;
  const now = input.now ?? new Date();

  // 1. IP time zone vs the browser's time zone (compared by clock offset, so Asia/Calcutta equals Asia/Kolkata).
  if (geo?.timezone && input.browserTimeZone) {
    const a = tzOffsetMinutes(input.browserTimeZone, now);
    const b = tzOffsetMinutes(geo.timezone, now);
    out.push({ id: 'timezone', status: a === null || b === null ? 'skip' : a === b ? 'ok' : 'warn', data: { browser: input.browserTimeZone, ip: geo.timezone } });
  } else out.push({ id: 'timezone', status: 'skip', data: {} });

  // 2. IP country vs browser language.
  const fit = geo?.countryCode ? languageFitsCountry(input.languages, geo.countryCode) : null;
  out.push({ id: 'language', status: fit === null ? 'skip' : fit ? 'ok' : 'warn', data: { country: geo?.countryCode ?? null, languages: input.languages ?? [] } });

  // 3. WebRTC shows another public IP.
  const w = input.webrtc;
  out.push({ id: 'webrtc', status: !w || w.ok === null ? 'skip' : w.ok ? 'ok' : 'warn', data: { different: w?.different ?? [] } });

  // 4. User agent OS vs platform and Client Hints.
  const os = osConsistency({ userAgent: input.userAgent, platform: input.platform, hintsPlatform: input.hintsPlatform });
  out.push({ id: 'os', status: os.ok === null ? 'skip' : os.ok ? 'ok' : 'warn', data: { uaOs: os.uaOs, hintsOs: os.hintsOs, reasons: os.reasons, platform: input.platform ?? null } });

  // 5. Headless or automation hints.
  const h = input.headless ?? [];
  out.push({ id: 'headless', status: h.length ? 'warn' : 'ok', data: { hints: h } });
  return out;
}

/** The summary: how many checks found a mismatch, how many were judged. Not a score and not a percentage. */
export function summarize(checks) {
  const judged = checks.filter((c) => c.status !== 'skip');
  const warn = judged.filter((c) => c.status === 'warn').length;
  return { warn, judged: judged.length, skipped: checks.length - judged.length };
}

/** A short stable hash (first 12 hex digits of SHA-256) so a canvas or audio result can be shown without the raw data. */
export async function shortHash(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The plain-text report the Copy button puts on the clipboard. groups: [{title, rows:[[label,value]]}], checks: [{label,text,status}]. */
export function formatReport({ title, summary, groups, checks, stamp }) {
  const lines = [title, stamp, '', summary, ''];
  if (checks?.length) {
    for (const c of checks) lines.push(`[${c.mark}] ${c.label}: ${c.text}`);
    lines.push('');
  }
  for (const g of groups) {
    lines.push(g.title.toUpperCase());
    for (const [k, v] of g.rows) lines.push(`${k}: ${v}`);
    lines.push('');
  }
  return lines.join('\n').trim() + '\n';
}

/** Clock difference in whole seconds between this device and a server time (both in ms). Positive: this device is ahead. */
export function clockOffsetSeconds(deviceMs, serverMs, roundTripMs = 0) {
  return Math.round((deviceMs - roundTripMs / 2 - serverMs) / 1000) + 0;
}
