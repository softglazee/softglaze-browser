// Cookie converter core: parse, check, filter and write cookies. Pure functions, no DOM, no network.
// Used by the page script (src/components/tools/CookieConverter.astro) and by tests/tools/cookie-converter.test.mjs.
//
// Internal cookie shape:
//   { name, value, domain, path, secure, httpOnly, sameSite, expires }
//   domain: lower case, a leading dot means "this domain and its subdomains" (a domain cookie), no dot = host only.
//   sameSite: 'Strict' | 'Lax' | 'None' | '' (not set).
//   expires: unix seconds, 0 = session cookie.
//
// Messages are codes with parameters ({ code, params }); the page turns them into text in the visitor's language.
// SoftGlaze Browser's own cookie import (src/main/ipcHandlers.js, importProfileCookies) takes Netscape text or a JSON
// array whose items have name, value, domain, path, secure, httpOnly, sameSite (Strict, Lax or None) and an expiry in
// unix seconds under expires, expirationDate or expiry (milliseconds are detected). Its export writes the same two.

export const INPUT_FORMATS = ['netscape', 'json'];
export const OUTPUT_FORMATS = ['netscape', 'json', 'softglaze', 'editthiscookie', 'header'];

const MS_LIMIT = 1e11; // above this a number is milliseconds, not seconds (the app uses the same limit)

const msg = (code, params = {}, extra = {}) => ({ code, params, ...extra });

// ------------------------------------------------------------------ small helpers
function toBool(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return /^(true|1|yes)$/i.test(v.trim());
  return false;
}

/** Normalise any SameSite spelling: Strict, Lax, None, or '' when it is not set or not known. */
export function normaliseSameSite(v) {
  if (v == null) return '';
  const s = String(v).trim().toLowerCase().replace(/[\s_-]/g, '');
  if (s === 'strict') return 'Strict';
  if (s === 'lax') return 'Lax';
  if (s === 'none' || s === 'norestriction') return 'None';
  return '';
}
const KNOWN_SAMESITE = /^(strict|lax|none|no_restriction|unspecified|)$/i;

/** Expiry as unix seconds (0 = session). Same rules as the app: expires, expirationDate, expiry; ms and ISO dates. */
export function expirySeconds(c) {
  if (!c) return { value: 0, fromMs: false };
  if (c.session === true) return { value: 0, fromMs: false };
  for (const key of ['expires', 'expirationDate', 'expiry', 'expiration']) {
    const raw = c[key];
    if (raw == null || raw === '') continue;
    let v = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(v) && typeof raw === 'string') {
      const parsed = Date.parse(raw);
      if (Number.isFinite(parsed)) v = parsed / 1000;
    }
    if (!Number.isFinite(v) || v <= 0) continue;
    if (v > MS_LIMIT) return { value: Math.floor(v / 1000), fromMs: true };
    return { value: Math.floor(v), fromMs: false };
  }
  return { value: 0, fromMs: false };
}

function cleanDomain(raw) {
  let d = String(raw ?? '').trim().toLowerCase();
  d = d.replace(/^[a-z][a-z0-9+.-]*:\/\//, ''); // a pasted URL
  d = d.replace(/[/?#].*$/, '');
  d = d.replace(/:\d+$/, ''); // a port
  return d;
}

function lineOfPosition(text, pos) {
  let line = 1;
  for (let i = 0; i < pos && i < text.length; i++) if (text[i] === '\n') line++;
  return line;
}

// ------------------------------------------------------------------ checks shared by every input format
/** Checks one cookie. Returns { cookie } (maybe with warnings) or { error }. */
function finish(c, where) {
  const warnings = [];
  const err = (code, params) => ({ error: msg(code, params, where) });
  if (!c.name) return err('no-name');
  if (/[\s;=,"\\\u0000-\u001f\u007f]/.test(c.name)) return err('bad-name', { name: c.name });
  if (/[\r\n\u0000]/.test(c.value)) return err('line-break-in-value', { name: c.name });
  if (!c.domain) return err('no-domain', { name: c.name });
  if (!/^\.?[a-z0-9_\u00a1-\uffff]([a-z0-9_.\-\u00a1-\uffff]*[a-z0-9_\u00a1-\uffff])?$/.test(c.domain) && !/^\[[0-9a-f:]+\]$/.test(c.domain) && !/^\.?[0-9a-f:]+:[0-9a-f:]*$/.test(c.domain)) {
    return err('bad-domain', { name: c.name, domain: c.domain });
  }
  if (!c.path.startsWith('/')) {
    warnings.push(msg('path-fixed', { name: c.name, path: c.path }, where));
    c.path = '/';
  }
  if (/\t/.test(c.value)) warnings.push(msg('tab-in-value', { name: c.name }, where));
  if (c.sameSite === 'None' && !c.secure) warnings.push(msg('samesite-none-needs-secure', { name: c.name }, where));
  if (c.name.startsWith('__Host-') && (!c.secure || c.path !== '/' || c.domain.startsWith('.'))) warnings.push(msg('host-prefix', { name: c.name }, where));
  else if (c.name.startsWith('__Secure-') && !c.secure) warnings.push(msg('secure-prefix', { name: c.name }, where));
  return { cookie: c, warnings };
}

// ------------------------------------------------------------------ Netscape cookies.txt
export function parseNetscape(text) {
  const cookies = [];
  const errors = [];
  const warnings = [];
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  let spaceWarned = false;
  lines.forEach((rawLine, i) => {
    const lineNo = i + 1;
    let line = rawLine;
    if (!line.trim()) return;
    let httpOnly = false;
    if (/^\s*#HttpOnly_/i.test(line)) {
      httpOnly = true;
      line = line.replace(/^\s*#HttpOnly_/i, '');
    } else if (/^\s*#/.test(line)) return; // a comment
    // Strip a trailing line break remnant only; tabs inside the value are kept.
    let parts = line.replace(/^ +/, '').split('\t');
    let spaced = false;
    if (parts.length === 6) parts.push(''); // an editor stripped the tab after an empty value
    if (parts.length < 7) {
      const loose = line.trim().split(/\s+/);
      if (loose.length >= 7) {
        parts = [...loose.slice(0, 6), loose.slice(6).join(' ')];
        spaced = true;
      }
    }
    if (parts.length < 7) {
      errors.push(msg('netscape-fields', { found: parts.length }, { line: lineNo }));
      return;
    }
    if (spaced && !spaceWarned) {
      spaceWarned = true;
      warnings.push(msg('netscape-spaces', {}, { line: lineNo }));
    }
    const [domainRaw, flagRaw, pathRaw, secureRaw, expiryRaw, name] = parts;
    const value = parts.slice(6).join('\t');
    const flag = flagRaw.trim().toUpperCase();
    const secureFlag = secureRaw.trim().toUpperCase();
    if (flag !== 'TRUE' && flag !== 'FALSE') return void errors.push(msg('netscape-flag', { field: 2, got: flagRaw.trim().slice(0, 20) }, { line: lineNo }));
    if (secureFlag !== 'TRUE' && secureFlag !== 'FALSE') return void errors.push(msg('netscape-flag', { field: 4, got: secureRaw.trim().slice(0, 20) }, { line: lineNo }));
    const exp = expiryRaw.trim();
    if (!/^-?\d+(\.\d+)?$/.test(exp)) return void errors.push(msg('netscape-expiry', { got: exp.slice(0, 24) }, { line: lineNo }));
    const e = expirySeconds({ expires: Number(exp) });
    let domain = cleanDomain(domainRaw);
    if (flag === 'TRUE' && domain && !domain.startsWith('.')) domain = '.' + domain;
    const res = finish(
      { name, value, domain, path: pathRaw.trim() || '/', secure: secureFlag === 'TRUE', httpOnly, sameSite: '', expires: e.value },
      { line: lineNo }
    );
    if (res.error) return void errors.push(res.error);
    if (e.fromMs) warnings.push(msg('expiry-ms', { name }, { line: lineNo }));
    warnings.push(...res.warnings);
    cookies.push(res.cookie);
  });
  return { cookies, errors, warnings, total: cookies.length + errors.length };
}

// ------------------------------------------------------------------ JSON (Chrome, Puppeteer, Playwright, EditThisCookie, SoftGlaze)
export function parseJson(text) {
  const errors = [];
  const warnings = [];
  let data;
  const src = String(text).replace(/^\uFEFF/, '');
  try {
    data = JSON.parse(src);
  } catch (e) {
    const m = /position (\d+)/.exec(e && e.message ? e.message : '');
    const lc = /line (\d+) column (\d+)/.exec(e && e.message ? e.message : '');
    const line = lc ? Number(lc[1]) : m ? lineOfPosition(src, Number(m[1])) : undefined;
    return { cookies: [], errors: [msg('json-syntax', { detail: String(e && e.message ? e.message : e).slice(0, 160) }, line ? { line } : {})], warnings, total: 0, flavour: 'json' };
  }
  let list = data;
  let flavour = 'puppeteer';
  if (data && !Array.isArray(data) && Array.isArray(data.cookies)) {
    list = data.cookies;
    if (Array.isArray(data.origins)) flavour = 'playwright';
  } else if (data && !Array.isArray(data) && typeof data === 'object' && 'name' in data) {
    list = [data];
  }
  if (!Array.isArray(list)) {
    return { cookies: [], errors: [msg('json-shape')], warnings, total: 0, flavour };
  }
  if (list.some((c) => c && typeof c === 'object' && ('expirationDate' in c || 'storeId' in c || 'hostOnly' in c))) flavour = 'editthiscookie';
  const cookies = [];
  list.forEach((c, i) => {
    const where = { index: i + 1 };
    if (!c || typeof c !== 'object' || Array.isArray(c)) return void errors.push(msg('json-item', {}, where));
    let domain = c.domain;
    let path = c.path;
    if ((domain == null || domain === '') && typeof c.url === 'string' && c.url) {
      try {
        const u = new URL(c.url);
        domain = u.hostname;
        if (path == null || path === '') path = u.pathname || '/';
      } catch {
        return void errors.push(msg('json-url', { name: String(c.name ?? '') }, where));
      }
    }
    domain = cleanDomain(domain);
    if (c.hostOnly === true && domain.startsWith('.')) domain = domain.slice(1);
    else if (c.hostOnly === false && domain && !domain.startsWith('.')) domain = '.' + domain;
    if (c.value != null && typeof c.value === 'object') return void errors.push(msg('json-value', { name: String(c.name ?? '') }, where));
    if (c.name != null && typeof c.name === 'object') return void errors.push(msg('no-name', {}, where));
    const e = expirySeconds(c);
    if (c.sameSite != null && !KNOWN_SAMESITE.test(String(c.sameSite).trim())) warnings.push(msg('samesite-unknown', { name: String(c.name ?? ''), got: String(c.sameSite).slice(0, 20) }, where));
    const res = finish(
      {
        name: c.name == null ? '' : String(c.name),
        value: c.value == null ? '' : String(c.value),
        domain,
        path: path == null || path === '' ? '/' : String(path),
        secure: toBool(c.secure),
        httpOnly: toBool(c.httpOnly),
        sameSite: normaliseSameSite(c.sameSite),
        expires: e.value
      },
      where
    );
    if (res.error) return void errors.push(res.error);
    if (e.fromMs) warnings.push(msg('expiry-ms', { name: res.cookie.name }, where));
    warnings.push(...res.warnings);
    cookies.push(res.cookie);
  });
  return { cookies, errors, warnings, total: list.length, flavour };
}

// ------------------------------------------------------------------ detection
/** 'netscape', 'json', or null when the text is empty or looks like something else. */
export function detectFormat(text) {
  const t = String(text).replace(/^\uFEFF/, '').trim();
  if (!t) return null;
  if (t[0] === '[' || t[0] === '{') return 'json';
  return 'netscape';
}

export function parseCookies(text, force) {
  const fmt = force && force !== 'auto' ? force : detectFormat(text);
  if (!fmt) return { format: null, cookies: [], errors: [], warnings: [], total: 0 };
  if (/^\s*cookie\s*:/i.test(String(text)) && fmt === 'netscape') {
    return { format: 'header', cookies: [], errors: [msg('header-input')], warnings: [], total: 0 };
  }
  const r = fmt === 'json' ? parseJson(text) : parseNetscape(text);
  return { format: fmt, flavour: r.flavour, cookies: r.cookies, errors: r.errors, warnings: r.warnings, total: r.total };
}

// ------------------------------------------------------------------ filter and sort
const bare = (d) => d.replace(/^\./, '');

/** True when the cookie's domain is the given domain or one of its subdomains. */
export function domainMatches(cookieDomain, filter) {
  const f = bare(cleanDomain(filter));
  if (!f) return true;
  const d = bare(cookieDomain);
  return d === f || d.endsWith('.' + f);
}

export function applyOptions(cookies, o = {}) {
  const now = Math.floor((o.now ?? Date.now()) / 1000);
  let out = cookies.map((c) => ({ ...c }));
  const stats = { filteredOut: 0, expiredDropped: 0 };
  const filters = String(o.domain ?? '').split(/[\s,;]+/).filter(Boolean);
  if (filters.length) {
    const before = out.length;
    out = out.filter((c) => filters.some((f) => domainMatches(c.domain, f)));
    stats.filteredOut = before - out.length;
  }
  if (o.dropExpired) {
    const before = out.length;
    out = out.filter((c) => !(c.expires > 0 && c.expires <= now));
    stats.expiredDropped = before - out.length;
  }
  if (o.sameSiteMissing && o.sameSiteMissing !== 'keep') {
    const v = normaliseSameSite(o.sameSiteMissing);
    if (v) out.forEach((c) => { if (!c.sameSite) c.sameSite = v; });
  }
  const by = o.sort;
  if (by === 'domain') out.sort((a, b) => bare(a.domain).localeCompare(bare(b.domain)) || a.path.localeCompare(b.path) || a.name.localeCompare(b.name));
  else if (by === 'name') out.sort((a, b) => a.name.localeCompare(b.name) || bare(a.domain).localeCompare(bare(b.domain)));
  else if (by === 'expiry') out.sort((a, b) => (a.expires || Infinity) - (b.expires || Infinity) || a.name.localeCompare(b.name));
  return { cookies: out, stats };
}

// ------------------------------------------------------------------ writers
function expiryOut(seconds, unit) {
  if (unit === 'milliseconds') return seconds * 1000;
  if (unit === 'iso') return new Date(seconds * 1000).toISOString();
  return seconds;
}

export function toNetscape(cookies) {
  const lines = ['# Netscape HTTP Cookie File', '# Converted by the SoftGlaze cookie converter', ''];
  for (const c of cookies) {
    const sub = c.domain.startsWith('.') ? 'TRUE' : 'FALSE';
    lines.push(`${c.httpOnly ? '#HttpOnly_' : ''}${c.domain}\t${sub}\t${c.path}\t${c.secure ? 'TRUE' : 'FALSE'}\t${c.expires > 0 ? c.expires : 0}\t${c.name}\t${c.value}`);
  }
  return lines.join('\n') + '\n';
}

/** JSON for Puppeteer (page.setCookie) and Playwright (context.addCookies): session cookies get expires -1. */
export function toJson(cookies, unit = 'seconds') {
  return JSON.stringify(
    cookies.map((c) => {
      const o = { name: c.name, value: c.value, domain: c.domain, path: c.path };
      o.expires = c.expires > 0 ? expiryOut(c.expires, unit) : -1;
      if (unit === 'iso' && c.expires <= 0) delete o.expires;
      o.httpOnly = c.httpOnly;
      o.secure = c.secure;
      if (c.sameSite) o.sameSite = c.sameSite;
      return o;
    }),
    null,
    2
  );
}

/** JSON for the SoftGlaze Browser cookie import: only the fields the app reads, no expires on session cookies. */
export function toSoftglaze(cookies, unit = 'seconds') {
  return JSON.stringify(
    cookies.map((c) => {
      const o = { name: c.name, value: c.value, domain: c.domain, path: c.path };
      if (c.expires > 0) o.expires = expiryOut(c.expires, unit);
      o.httpOnly = c.httpOnly;
      o.secure = c.secure;
      if (c.sameSite) o.sameSite = c.sameSite;
      return o;
    }),
    null,
    2
  );
}

const ETC_SAMESITE = { Strict: 'strict', Lax: 'lax', None: 'no_restriction', '': 'unspecified' };
/** JSON in the shape EditThisCookie and Cookie-Editor export. */
export function toEditThisCookie(cookies, unit = 'seconds') {
  return JSON.stringify(
    cookies.map((c, i) => {
      const o = { domain: c.domain };
      if (c.expires > 0) o.expirationDate = expiryOut(c.expires, unit);
      o.hostOnly = !c.domain.startsWith('.');
      o.httpOnly = c.httpOnly;
      o.name = c.name;
      o.path = c.path;
      o.sameSite = ETC_SAMESITE[c.sameSite];
      o.secure = c.secure;
      o.session = !(c.expires > 0);
      o.storeId = '0';
      o.value = c.value;
      o.id = i + 1;
      return o;
    }),
    null,
    2
  );
}

/** "Cookie: a=b; c=d". When two cookies share a name, the one with the longer path comes first (as browsers send them). */
export function toHeader(cookies) {
  const ordered = [...cookies].sort((a, b) => b.path.length - a.path.length);
  return 'Cookie: ' + ordered.map((c) => `${c.name}=${c.value}`).join('; ');
}

export function serialize(cookies, format, o = {}) {
  switch (format) {
    case 'netscape': return toNetscape(cookies);
    case 'json': return toJson(cookies, o.expiryUnit);
    case 'softglaze': return toSoftglaze(cookies, o.expiryUnit);
    case 'editthiscookie': return toEditThisCookie(cookies, o.expiryUnit);
    case 'header': return toHeader(cookies);
    default: throw new Error('Unknown output format: ' + format);
  }
}

// ------------------------------------------------------------------ everything in one call
/**
 * convertCookies(text, { input: 'auto'|'netscape'|'json', output, domain, dropExpired, expiryUnit, sameSiteMissing, sort, now })
 * Returns { inputFormat, flavour, cookies, output, errors, warnings, stats }.
 */
export function convertCookies(text, o = {}) {
  const parsed = parseCookies(text, o.input);
  const { cookies, stats: fstats } = applyOptions(parsed.cookies, o);
  const warnings = [...parsed.warnings];
  if (o.output === 'header') {
    const domains = new Set(cookies.map((c) => bare(c.domain)));
    if (domains.size > 1) warnings.push(msg('header-many-domains', { count: domains.size }));
    const seen = new Set();
    let dup = 0;
    for (const c of cookies) { if (seen.has(c.name)) dup++; seen.add(c.name); }
    if (dup) warnings.push(msg('header-duplicates', { count: dup }));
  }
  const now = Math.floor((o.now ?? Date.now()) / 1000);
  const stats = {
    inputFormat: parsed.format,
    found: parsed.total,
    valid: parsed.cookies.length,
    invalid: parsed.errors.length,
    filteredOut: fstats.filteredOut,
    expiredDropped: fstats.expiredDropped,
    output: cookies.length,
    session: cookies.filter((c) => !(c.expires > 0)).length,
    expiredKept: cookies.filter((c) => c.expires > 0 && c.expires <= now).length,
    domains: new Set(cookies.map((c) => bare(c.domain))).size
  };
  const output = parsed.format && parsed.format !== 'header' && cookies.length ? serialize(cookies, o.output || 'json', o) : '';
  return { inputFormat: parsed.format, flavour: parsed.flavour, cookies, output, errors: parsed.errors, warnings, stats };
}

export const EXAMPLE_NETSCAPE = [
  '# Netscape HTTP Cookie File',
  '.example.com\tTRUE\t/\tTRUE\t1893456000\tsession_id\tabc123',
  '#HttpOnly_.example.com\tTRUE\t/\tTRUE\t1893456000\tauth\tx9y8z7',
  'www.example.com\tFALSE\t/app\tFALSE\t0\ttheme\tdark',
  '.example.org\tTRUE\t/\tFALSE\t1600000000\told_cookie\texpired'
].join('\n');
