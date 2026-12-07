'use strict';
// Custom provider engine: the pure parts of "add any proxy provider yourself". No Electron, no
// database, no network of its own: the caller hands in the transport (deps.httpRequest), so the
// whole module is unit-testable and the main process stays the only place that makes requests.
//
// Three templates feed the same row shape the built-in connectors return
// ({ type, host, port, username, password, label, country, ... }), so the pool, dedup and health
// checks treat a custom provider like any other:
//   gateway  host + ports + a username pattern with {placeholders}; rows are built locally
//   api      one authenticated request that returns JSON (or text lines); fields are mapped by path
//   list     one link that returns plain proxy lines
//
// Nothing here evaluates code. A pattern is a string with {name} slots and [optional] segments; a
// path is a dotted key walk. Values from a vendor response are never interpreted as templates.

const net = require('node:net');

// ---- Errors ----
// Every failure carries a stable code (the UI translates it), the form field it belongs to and the
// English message as a fallback. Secrets are scrubbed before a message is built.
class CustomProviderError extends Error {
  constructor(code, message, { field = '', params = {} } = {}) {
    super(message);
    this.name = 'CustomProviderError';
    this.code = code;
    this.field = field;
    this.params = params;
  }
}
const fail = (code, message, field, params) => new CustomProviderError(code, message, { field, params });

// ---- Limits ----
const LIMITS = Object.freeze({
  name: 60,
  note: 280,
  url: 2000,
  pattern: 200,
  path: 120,
  body: 2000,
  headerName: 60,
  logoBytes: 262144, // 256 KiB
  responseBytes: 2000000, // 2 MB, the shared vendor response cap
  timeoutMs: 15000,
  rows: 5000, // LIST_IMPORT_MAX in ipcHandlers
  minted: 1000, // MINTED_PULL_MAX in ipcHandlers
  testRows: 5
});

const TEMPLATES = Object.freeze(['gateway', 'api', 'list']);
const AUTH_MODES = Object.freeze(['none', 'bearer', 'header', 'query', 'basic']);
const PROTOCOLS = Object.freeze(['HTTP', 'HTTPS', 'SOCKS5', 'SOCKS4']);
const PLACEHOLDERS = Object.freeze(['user', 'country', 'country_lower', 'session', 'ttl', 'city', 'region']);

// ---- Placeholder pattern ----
// "{user}-country-{country}[-session-{session}][-ttl-{ttl}]". A [bracketed] segment is dropped when
// any placeholder inside it is empty and kept (without the brackets) otherwise. A placeholder outside
// brackets that is empty simply disappears.
const PLACEHOLDER_RE = /\{([A-Za-z_]+)\}/g;

function patternPlaceholders(pattern) {
  const out = new Set();
  const src = String(pattern == null ? '' : pattern);
  let m;
  PLACEHOLDER_RE.lastIndex = 0;
  while ((m = PLACEHOLDER_RE.exec(src)) !== null) out.add(m[1].toLowerCase());
  return out;
}

// Returns '' when the pattern is fine, else { code, message, params } for the first problem.
function checkPattern(pattern) {
  const src = String(pattern == null ? '' : pattern);
  if (!src.trim()) return { code: 'PATTERN_EMPTY', message: 'Enter a username pattern, for example {user}-country-{country}.' };
  if (src.length > LIMITS.pattern) return { code: 'PATTERN_TOO_LONG', message: `The username pattern is longer than ${LIMITS.pattern} characters.`, params: { max: LIMITS.pattern } };
  if (/\s/.test(src)) return { code: 'PATTERN_SPACES', message: 'The username pattern cannot contain spaces.' };
  let depth = 0;
  for (const ch of src) {
    if (ch === '[') { depth += 1; if (depth > 1) return { code: 'PATTERN_BRACKETS', message: 'Optional [segments] cannot be nested.' }; }
    else if (ch === ']') { depth -= 1; if (depth < 0) return { code: 'PATTERN_BRACKETS', message: 'A ] has no matching [.' }; }
  }
  if (depth !== 0) return { code: 'PATTERN_BRACKETS', message: 'A [ has no matching ].' };
  // Braces must form whole {name} slots.
  const stripped = src.replace(PLACEHOLDER_RE, '');
  if (/[{}]/.test(stripped)) return { code: 'PATTERN_BRACES', message: 'Use {name} for a placeholder; a stray { or } was found.' };
  for (const name of patternPlaceholders(src)) {
    if (!PLACEHOLDERS.includes(name)) {
      return { code: 'PATTERN_UNKNOWN_PLACEHOLDER', message: `{${name}} is not a known placeholder. Use ${PLACEHOLDERS.map((p) => `{${p}}`).join(', ')}.`, params: { name, list: PLACEHOLDERS.map((p) => `{${p}}`).join(', ') } };
    }
  }
  if (!patternPlaceholders(src).has('user')) return { code: 'PATTERN_NO_USER', message: 'The pattern needs {user}, which is your base username.' };
  return '';
}

// A value that lands in a username: letters, digits and . _ - ~ + @ : only; spaces become _.
function cleanValue(value) {
  return String(value == null ? '' : value).trim().replace(/\s+/g, '_').replace(/[^A-Za-z0-9._~+@:-]/g, '');
}

// values: { user, country, country_lower, session, ttl, city, region }. {user} is the credential
// as typed (it is the vendor's own login), the rest are cleaned.
function applyPattern(pattern, values = {}) {
  const v = {};
  for (const name of PLACEHOLDERS) {
    const raw = values[name];
    v[name] = name === 'user' ? String(raw == null ? '' : raw).trim() : cleanValue(raw);
  }
  const fill = (text) => text.replace(PLACEHOLDER_RE, (_all, name) => v[String(name).toLowerCase()] || '');
  const src = String(pattern == null ? '' : pattern);
  // Optional segments first (not nested, checkPattern enforces it).
  const withSegments = src.replace(/\[([^\[\]]*)\]/g, (_all, inner) => {
    const names = [...patternPlaceholders(inner)];
    if (names.some((n) => !v[n])) return '';
    return fill(inner);
  });
  return fill(withSegments);
}

// ---- JSON path ----
// "data.proxies", "data.items[0].ip", "result.0.host". No wildcards, no filters, no code.
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function parsePath(path) {
  let src = String(path == null ? '' : path).trim();
  if (src.startsWith('$')) src = src.slice(1);
  if (src.startsWith('.')) src = src.slice(1);
  if (!src) return [];
  const parts = [];
  for (const raw of src.replace(/\[(\d+)\]/g, '.$1').split('.')) {
    if (raw === '') return null;
    if (FORBIDDEN_KEYS.has(raw) || !/^[A-Za-z0-9_$@:-]+$/.test(raw)) return null;
    parts.push(raw);
  }
  return parts;
}

function pathIsValid(path) {
  const s = String(path == null ? '' : path).trim();
  return s.length <= LIMITS.path && parsePath(s) !== null;
}

// -> { found, value }. Own properties only; an index walks arrays.
function getPath(root, path) {
  const parts = parsePath(path);
  if (parts === null) return { found: false, value: undefined };
  let cur = root;
  for (const key of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return { found: false, value: undefined };
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(key)) return { found: false, value: undefined };
      cur = cur[Number(key)];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, key)) return { found: false, value: undefined };
      cur = cur[key];
    }
    if (cur === undefined) return { found: false, value: undefined };
  }
  return { found: true, value: cur };
}

// ---- Proxy lines ----
function normProtocol(value, fallback = 'HTTP') {
  const s = String(value == null ? '' : value).trim().toUpperCase().replace(/:\/\/.*$/, '').replace(/:$/, '');
  if (!s) return fallback;
  if (s === 'SOCKS' || s === 'SOCKS5H' || s === 'SOCKS5') return 'SOCKS5';
  if (s === 'SOCKS4A' || s === 'SOCKS4') return 'SOCKS4';
  if (s === 'HTTP' || s === 'HTTPS') return s;
  return fallback;
}

const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
function validHost(host) {
  const h = String(host || '').trim().replace(/^\[|\]$/g, '');
  if (!h || h.length > 253) return false;
  return net.isIP(h) !== 0 || HOST_RE.test(h);
}
function validPort(port) {
  const n = Number(port);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

function splitHostPort(text) {
  const t = String(text).trim();
  const br = /^\[([^\]]+)\]:(\d{1,5})$/.exec(t);
  if (br) return { host: br[1], port: br[2] };
  const m = /^([^:\s]+):(\d{1,5})$/.exec(t);
  return m ? { host: m[1], port: m[2] } : null;
}

// One line of host:port, host:port:user:pass, user:pass@host:port or host:port@user:pass, with an
// optional scheme (socks5://...). Returns a row or null when the line is not a proxy.
function parseProxyLine(line, defaultProtocol = 'HTTP') {
  let text = String(line == null ? '' : line).trim();
  if (!text || text.length > 600) return null;
  let protocol = normProtocol(defaultProtocol);
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(text);
  if (scheme) {
    const p = normProtocol(scheme[1], '');
    if (!p) return null;
    protocol = p;
    text = text.slice(scheme[0].length);
  }
  text = text.replace(/\/+$/, '');
  let host; let port; let username = ''; let password = '';
  const at = text.lastIndexOf('@');
  if (at >= 0) {
    const left = text.slice(0, at);
    const right = text.slice(at + 1);
    const rightHp = splitHostPort(right);
    const leftHp = splitHostPort(left);
    if (rightHp) {
      // user:pass@host:port
      ({ host, port } = rightHp);
      const c = left.indexOf(':');
      username = c >= 0 ? left.slice(0, c) : left;
      password = c >= 0 ? left.slice(c + 1) : '';
    } else if (leftHp) {
      // host:port@user:pass
      ({ host, port } = leftHp);
      const c = right.indexOf(':');
      username = c >= 0 ? right.slice(0, c) : right;
      password = c >= 0 ? right.slice(c + 1) : '';
    } else return null;
  } else {
    const br = /^\[([^\]]+)\]:(\d{1,5})(?::([^:]*)(?::(.*))?)?$/.exec(text);
    if (br) {
      host = br[1]; port = br[2]; username = br[3] || ''; password = br[4] || '';
    } else {
      const parts = text.split(':');
      if (parts.length < 2 || parts.length === 3) return null;
      host = parts[0]; port = parts[1];
      if (parts.length >= 4) { username = parts[2]; password = parts.slice(3).join(':'); }
    }
  }
  host = String(host || '').trim();
  if (!validHost(host) || !/^\d{1,5}$/.test(String(port)) || !validPort(port)) return null;
  return { type: protocol, host: host.replace(/^\[|\]$/g, ''), port: Number(port), username, password };
}

// Plain text -> rows. Blank lines and #, // comments are ignored; a line that is not a proxy is
// counted, not fatal.
function parseLines(text, { defaultProtocol = 'HTTP', max = LIMITS.rows } = {}) {
  const rows = [];
  let skipped = 0;
  let total = 0;
  for (const raw of String(text == null ? '' : text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    total += 1;
    const row = parseProxyLine(line, defaultProtocol);
    if (!row) { skipped += 1; continue; }
    if (rows.length < max) rows.push(row);
  }
  return { rows, skipped, total };
}

// ---- API response mapping ----
// mapping: { format: 'json'|'lines', arrayPath, fields: { host, port, username, password, protocol,
// country, expiry, id, line } }. Returns { rows, skipped, expired, total }. Throws
// CustomProviderError with a code the form can show next to the right field.
function toText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

// Epoch seconds, epoch milliseconds or a date string -> ms, or null.
function toEpochMs(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' || /^\d{9,13}$/.test(String(v).trim())) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n < 1e11 ? n * 1000 : n;
  }
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

function mapApiBody(bodyText, mapping, { defaultProtocol = 'HTTP', now = Date.now(), max = LIMITS.rows } = {}) {
  const format = mapping && mapping.format === 'lines' ? 'lines' : 'json';
  if (format === 'lines') {
    const parsed = parseLines(bodyText, { defaultProtocol, max });
    if (!parsed.rows.length) {
      throw fail('NO_ROWS', parsed.total ? `The response had ${parsed.total} line(s) but none looked like a proxy.` : 'The response had no lines.', 'api.format', { total: parsed.total });
    }
    return { rows: parsed.rows, skipped: parsed.skipped, expired: 0, total: parsed.total };
  }
  let data;
  try { data = JSON.parse(String(bodyText)); } catch (e) {
    throw fail('NOT_JSON', 'The response is not JSON. Switch the format to text lines, or check the URL.', 'api.format');
  }
  const arrayPath = String((mapping && mapping.arrayPath) || '').trim();
  const hit = arrayPath ? getPath(data, arrayPath) : { found: true, value: data };
  if (!hit.found) {
    const keys = data && typeof data === 'object' && !Array.isArray(data) ? Object.keys(data).slice(0, 8).join(', ') : '';
    throw fail('PATH_NOT_FOUND', `The path "${arrayPath}" was not found in the response${keys ? `. Top-level keys: ${keys}` : ''}.`, 'api.arrayPath', { path: arrayPath, keys });
  }
  let items = hit.value;
  if (items && typeof items === 'object' && !Array.isArray(items)) items = Object.values(items);
  if (!Array.isArray(items)) {
    throw fail('PATH_NOT_ARRAY', `"${arrayPath || 'the response'}" is not a list of proxies.`, 'api.arrayPath', { path: arrayPath });
  }
  const f = (mapping && mapping.fields) || {};
  const rows = [];
  let skipped = 0;
  let expired = 0;
  for (const item of items) {
    if (rows.length >= max) break;
    let row = null;
    let expiryMs = null;
    if (typeof item === 'string') {
      row = parseProxyLine(item, defaultProtocol);
    } else if (item && typeof item === 'object') {
      const pick = (p) => (p ? getPath(item, p) : { found: false });
      let host = ''; let port = '';
      const line = pick(f.line);
      if (line.found && typeof line.value === 'string') {
        const p = parseProxyLine(line.value, defaultProtocol);
        if (p) { host = p.host; port = String(p.port); row = p; }
      }
      if (!row) {
        const h = pick(f.host); const pt = pick(f.port);
        host = h.found ? toText(h.value) : '';
        port = pt.found ? toText(pt.value) : '';
        // A "host:port" value in the host field when no port field is mapped.
        if (host && !port) { const hp = splitHostPort(host); if (hp) { host = hp.host; port = hp.port; } }
        if (validHost(host) && validPort(port)) {
          const u = pick(f.username); const pw = pick(f.password); const pr = pick(f.protocol);
          row = {
            type: normProtocol(pr.found ? toText(pr.value) : '', normProtocol(defaultProtocol)),
            host: host.replace(/^\[|\]$/g, ''), port: Number(port),
            username: u.found ? toText(u.value) : '', password: pw.found ? toText(pw.value) : ''
          };
        }
      }
      if (row) {
        const c = pick(f.country); const id = pick(f.id); const ex = pick(f.expiry);
        const cc = c.found ? toText(c.value).toUpperCase() : '';
        if (/^[A-Z]{2}$/.test(cc)) row.country = cc;
        if (id.found && toText(id.value)) row.id = toText(id.value).slice(0, 80);
        expiryMs = ex.found ? toEpochMs(ex.value) : null;
        if (expiryMs) row.expiresAt = new Date(expiryMs).toISOString();
      }
    }
    if (!row) { skipped += 1; continue; }
    if (expiryMs && expiryMs < now) { expired += 1; continue; }
    rows.push(row);
  }
  if (!rows.length) {
    throw fail('NO_ROWS', items.length
      ? `Found ${items.length} item(s) but no proxy could be read from them. Check the host and port field paths.`
      : 'The list is empty: the provider returned no proxies.', items.length ? 'api.fields.host' : 'api.arrayPath', { total: items.length });
  }
  return { rows, skipped, expired, total: items.length };
}

// ---- URL safety ----
const INTERNAL_V4 = (a, b) => a === 0 || a === 10 || a === 127 || a >= 224
  || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);

// True for a host name or IP literal that points inside this machine or LAN. A name that merely
// resolves to one is caught at connect time by the transport (publicOnlyLookup in ipcHandlers).
function isInternalHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') || h.endsWith('.home.arpa')) return true;
  if (net.isIPv4(h)) { const [a, b] = h.split('.').map(Number); return INTERNAL_V4(a, b); }
  if (net.isIPv6(h)) {
    if (h === '::' || h === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (mapped) return isInternalHost(mapped[1]);
    // The URL parser writes the same address as hex: ::ffff:7f00:1, and NAT64 as 64:ff9b::7f00:1.
    const hex = /^(?:::ffff|64:ff9b:(?::0){0,4}):([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h) || /^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
    if (hex) { const hi = parseInt(hex[1], 16); const lo = parseInt(hex[2], 16); return isInternalHost(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`); }
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(h);
  }
  // Decimal / hex forms of an IPv4 address (http://2130706433) are not host names.
  if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return true;
  return false;
}

// Checks a URL a user typed (or a recipe carried). Returns { url, https, host, warnings } or throws.
function checkRequestUrl(raw, { allowHttp = false, allowLocal = false, field = 'url', allowEmpty = false } = {}) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) {
    if (allowEmpty) return { url: '', https: true, host: '', warnings: [] };
    throw fail('URL_REQUIRED', 'Enter the web address.', field);
  }
  if (text.length > LIMITS.url) throw fail('URL_TOO_LONG', `The web address is longer than ${LIMITS.url} characters.`, field);
  if (/[\s\u0000-\u001f]/.test(text.replace(/\{[a-z_]+\}/g, ''))) throw fail('URL_INVALID', 'The web address has spaces or control characters.', field);
  let u;
  try { u = new URL(text.replace(/\{([a-z_]+)\}/g, 'x')); } catch (e) { throw fail('URL_INVALID', 'That is not a valid web address.', field); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw fail('URL_SCHEME', 'Only https:// (or http:// with the warning) addresses are allowed.', field);
  if (u.username || u.password) throw fail('URL_CREDENTIALS', 'Do not put a username or password in the address. Use the API key field.', field);
  const warnings = [];
  if (u.protocol === 'http:') {
    if (!allowHttp) throw fail('URL_NOT_HTTPS', 'The address must start with https://. Tick "allow http" only if the provider offers nothing else.', field);
    warnings.push('HTTP_INSECURE');
  }
  if (!allowLocal && isInternalHost(u.hostname)) {
    throw fail('URL_PRIVATE', 'That address points at this computer or a private network. Tick "local network provider" if that is intended.', field);
  }
  return { url: text, https: u.protocol === 'https:', host: u.hostname, warnings };
}

// ---- Secret masking ----
function maskSecret(text, secrets = []) {
  let out = String(text == null ? '' : text);
  for (const s of secrets) {
    const v = String(s == null ? '' : s);
    if (v.length >= 4) out = out.split(v).join('***');
    // URL-encoded form of the same secret.
    try { const e = encodeURIComponent(v); if (e.length >= 4 && e !== v) out = out.split(e).join('***'); } catch (e) { /* ignore */ }
  }
  // Credentials inside any URL, and an Authorization value.
  return out.replace(/\/\/[^/@\s]*:[^/@\s]*@/g, '//***:***@').replace(/(authorization["']?\s*[:=]\s*["']?)[^"',\s]+(\s+[^"',\s]+)?/ig, '$1***');
}

function maskPassword(pw) {
  const s = String(pw == null ? '' : pw);
  if (!s) return '';
  return s.length <= 4 ? '••••' : `${s.slice(0, 1)}••••${s.slice(-1)}`;
}

// ---- Gateway rows ----
// opts: { country, state, city, session, life, count, proxyType }. deps: { randSession }.
// Mirrors gatewayPullPlan in ipcHandlers: one proxy with no session name and no Keep same IP time is one
// rotating row; a session name, a time or How many above 1 mints sticky rows, one session id each.
function normCountry(value) {
  const v = String(value || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(v) ? v : '';
}
function clampCount(value, def, max) {
  const n = Number.parseInt(String(value), 10);
  if (!Number.isFinite(n) || n < 1) return def;
  return Math.min(n, max);
}

function buildGatewayRows(def, creds, opts = {}, deps = {}) {
  const gw = def.gateway || {};
  const name = def.name;
  const base = String(creds.username == null ? '' : creds.username).trim();
  const password = creds.password == null ? '' : String(creds.password);
  if (!base) throw fail('CRED_USERNAME', `${name}: enter the base username from the provider's dashboard.`, 'username');
  if (!password) throw fail('CRED_PASSWORD', `${name}: enter the proxy password.`, 'password');
  const wantSocks = String(opts.proxyType || '').toLowerCase() === 'socks5';
  let port; let type;
  if (wantSocks) {
    if (!gw.socksPort) throw fail('NO_SOCKS_PORT', `${name} has no SOCKS5 port. Choose HTTP.`, 'proxyType');
    port = gw.socksPort; type = 'SOCKS5';
  } else if (gw.httpPort) { port = gw.httpPort; type = 'HTTP'; } else { port = gw.socksPort; type = 'SOCKS5'; }
  const placeholders = patternPlaceholders(gw.usernamePattern);
  const cc = normCountry(opts.country);
  const sessionName = String(opts.session == null ? '' : opts.session).trim();
  const minutes = Number.parseInt(String(opts.life == null ? '' : opts.life), 10);
  const lifeSet = Number.isFinite(minutes) && minutes > 0;
  const canSession = placeholders.has('session');
  const n = canSession ? clampCount(opts.count, 1, LIMITS.minted) : 1;
  const sticky = canSession && Boolean(sessionName || lifeSet || n > 1);
  const rand = deps.randSession || ((len = 8) => { let s = ''; while (s.length < len) s += Math.random().toString(36).slice(2); return s.slice(0, len); });
  const rows = [];
  const seen = new Set();
  const total = sticky ? n : 1;
  for (let i = 0; i < total; i += 1) {
    const sid = !sticky ? '' : sessionName ? (total > 1 ? `${sessionName}${i + 1}` : sessionName) : rand(10);
    const username = applyPattern(gw.usernamePattern, {
      user: base, country: cc, country_lower: cc.toLowerCase(), session: sid,
      ttl: sticky && lifeSet ? String(minutes) : '', city: opts.city, region: opts.state
    });
    const key = `${gw.host}:${port}:${username}`;
    if (!username || seen.has(key)) continue;
    seen.add(key);
    rows.push({
      type, host: gw.host, port, username, password,
      label: `${name} • ${cc || 'Any'} • ${sid ? `sticky ${String(sid).slice(0, 8)}` : 'rotating'}`,
      country: cc || null, dedupeOnPassword: true
    });
  }
  if (!rows.length) throw fail('NO_ROWS', `${name}: could not build any proxies from the username pattern.`, 'gateway.usernamePattern');
  return { rows, skipped: 0, expired: 0, total: rows.length };
}

// ---- Request building (api / list) ----
// -> { url, method, headers, body } from the definition and the key. The key is placed per authMode;
// it never appears in an error message (callers mask with maskSecret).
function buildApiRequest(api, key) {
  const k = key == null ? '' : String(key);
  let url = String(api.url);
  const headers = { Accept: 'application/json, text/plain;q=0.9, */*;q=0.5' };
  const mode = AUTH_MODES.includes(api.authMode) ? api.authMode : 'none';
  if (mode !== 'none' && !k) throw fail('CRED_KEY', 'Enter the API key.', 'token');
  if (mode === 'bearer') headers.Authorization = `Bearer ${k}`;
  else if (mode === 'header') headers[api.authName] = k;
  else if (mode === 'basic') headers.Authorization = `Basic ${Buffer.from(k).toString('base64')}`;
  else if (mode === 'query') {
    const u = new URL(url);
    u.searchParams.set(api.authName, k);
    url = u.toString();
  }
  const method = api.method === 'POST' ? 'POST' : 'GET';
  let body;
  if (method === 'POST' && api.body) {
    body = String(api.body);
    headers['Content-Type'] = /^\s*[\[{]/.test(body) ? 'application/json' : 'application/x-www-form-urlencoded';
  }
  return { url, method, headers, body };
}

// Runs the request through deps.httpRequest and turns a failure into a clear, scrubbed error.
async function requestText(req, secrets, deps, label) {
  try {
    return await deps.httpRequest(req.url, {
      method: req.method, headers: req.headers, body: req.body, timeoutMs: LIMITS.timeoutMs, maxBytes: LIMITS.responseBytes
    });
  } catch (e) {
    const status = e && Number(e.status) > 0 ? Number(e.status) : 0;
    const raw = maskSecret(e && e.message ? e.message : String(e), secrets);
    if (status >= 300 && status < 400) throw fail('REDIRECT', `${label}: the provider redirected the request. Redirects are not followed; use the final address.`, 'api.url', { status });
    if (status) {
      const hint = status === 401 || status === 403 ? ' Check the API key and how it is sent (auth mode).' : status === 404 ? ' Check the request URL.' : status === 429 ? ' Too many requests; wait and try again.' : '';
      throw fail('HTTP_STATUS', `${label}: the provider answered HTTP ${status}.${hint}`, status === 404 ? 'api.url' : 'token', { status, detail: raw.slice(0, 160) });
    }
    if (/timed out/i.test(raw)) throw fail('TIMEOUT', `${label}: the provider did not answer in time.`, 'api.url');
    if (/too large/i.test(raw)) throw fail('TOO_LARGE', `${label}: the answer is larger than 2 MB, which is not a proxy list.`, 'api.url');
    if (e && e.code === 'ESSRF') throw fail('URL_PRIVATE', `${label}: the address resolves to a private network.`, 'api.url');
    throw fail('NETWORK', `${label}: could not reach the provider (${raw.slice(0, 120)}).`, 'api.url');
  }
}

// Filters, labels and caps the rows of an api or list pull.
function finishRows(def, parsed, opts) {
  const cc = normCountry(opts.country);
  let rows = parsed.rows;
  if (cc) {
    rows = rows.filter((r) => r.country === cc);
    if (!rows.length) throw fail('NO_ROWS', `${def.name}: no proxies in ${cc}.`, 'country');
  }
  const count = String(opts.count == null ? '' : opts.count).trim();
  if (/^\d+$/.test(count) && Number(count) > 0) rows = rows.slice(0, clampCount(count, rows.length, LIMITS.rows));
  const out = rows.map((r) => ({
    type: r.type,
    host: r.host, port: r.port, username: r.username || '', password: r.password || '',
    label: `${def.name} • ${r.country || 'Any'} • ${r.host}:${r.port}`,
    country: r.country || null,
    ...(r.id ? { externalId: r.id } : {}),
    ...(r.expiresAt ? { expiresAt: r.expiresAt } : {}),
    dedupeOnPassword: Boolean(r.password)
  }));
  return { ...parsed, rows: out };
}

// Rotation URL for a row: the template's {id} filled with the row's id. Never carries the key.
function rotationUrlFor(def, row) {
  const rot = def.api && def.api.rotate;
  if (!rot || !rot.url || !row.externalId) return '';
  return rot.url.replace(/\{id\}/g, encodeURIComponent(row.externalId));
}

// Main entry: rows for a pull or a test. creds: { username, password, token }. opts: the pull form.
// deps: { httpRequest(url, options) -> text, randSession, now }.
async function pullRows(def, creds, opts = {}, deps = {}) {
  const now = deps.now || Date.now();
  if (def.template === 'gateway') return buildGatewayRows(def, creds, opts, deps);
  const proto = (() => {
    const chosen = String(opts.proxyType || '').toLowerCase();
    if (chosen === 'socks5') return 'SOCKS5';
    if (chosen === 'http') return def.template === 'api' ? normProtocol(def.api.defaultProtocol) : normProtocol(def.list.defaultProtocol);
    return 'HTTP';
  })();
  const label = def.name;
  if (def.template === 'list') {
    const url = String(creds.token == null ? '' : creds.token).trim();
    if (!url) throw fail('CRED_LIST_URL', `${label}: paste the list link.`, 'token');
    const safe = checkRequestUrl(url, { allowHttp: def.allowHttp, allowLocal: def.allowLocal, field: 'token' });
    const text = await requestText({ url: safe.url, method: 'GET', headers: { Accept: 'text/plain, */*' } }, [url], deps, label);
    const parsed = mapApiBody(text, { format: 'lines' }, { defaultProtocol: proto, now });
    const out = finishRows(def, parsed, opts);
    out.warnings = safe.warnings;
    return out;
  }
  // api
  const api = def.api;
  const safe = checkRequestUrl(api.url, { allowHttp: def.allowHttp, allowLocal: def.allowLocal, field: 'api.url' });
  const key = creds.token;
  const req = buildApiRequest(api, key);
  const text = await requestText(req, [key, req.url], deps, label);
  const parsed = mapApiBody(text, { format: api.format, arrayPath: api.arrayPath, fields: api.fields }, { defaultProtocol: proto, now });
  const out = finishRows(def, parsed, opts);
  for (const row of out.rows) {
    const r = rotationUrlFor(def, row);
    if (r) row.rotationUrl = r;
  }
  out.warnings = safe.warnings;
  return out;
}

// A preview for the Test button: at most 5 rows, passwords masked, nothing else secret.
function previewRows(rows) {
  return rows.slice(0, LIMITS.testRows).map((r) => ({
    host: r.host, port: r.port, protocol: r.type, country: r.country || '',
    username: r.username ? (r.username.length > 40 ? `${r.username.slice(0, 40)}…` : r.username) : '',
    password: maskPassword(r.password)
  }));
}

module.exports = {
  CustomProviderError, fail, LIMITS, TEMPLATES, AUTH_MODES, PROTOCOLS, PLACEHOLDERS,
  patternPlaceholders, checkPattern, applyPattern, cleanValue,
  parsePath, pathIsValid, getPath,
  normProtocol, validHost, validPort, parseProxyLine, parseLines, mapApiBody, toEpochMs,
  isInternalHost, checkRequestUrl, maskSecret, maskPassword,
  buildGatewayRows, buildApiRequest, requestText, rotationUrlFor, pullRows, previewRows
};
