// Proxy list converter: the parser and the formatter behind /tools/proxy-converter.
// Plain ES module with no dependency, so the page's browser script and the unit tests
// (tests/tools/proxy-converter.test.mjs) run the same code. The line rules follow the app's own
// parser (src/main/customProviderEngine.js parseProxyLine in the app repo), with two additions:
// a line that cannot be read is reported with a reason and is never guessed, and the two
// four-part orders (host:port:user:pass and user:pass:host:port) are told apart by which part
// is a valid port.

export const PROTOCOLS = ['http', 'https', 'socks4', 'socks4a', 'socks5', 'socks5h'];
export const FORMATS = ['hostport', 'hostportuserpass', 'userpasshostport', 'userpass@hostport', 'hostport@userpass', 'url', 'tsv', 'csv', 'json'];
export const MAX_LINE = 600;
export const MAX_LINES = 200000;

const HOST_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/** @returns {boolean} a dotted IPv4 address, each part 0 to 255. */
export function isIPv4(s) {
  const p = String(s).split('.');
  if (p.length !== 4) return false;
  return p.every((x) => /^\d{1,3}$/.test(x) && Number(x) <= 255);
}

/** @returns {boolean} an IPv6 address without brackets (::1, 2001:db8::1, ::ffff:1.2.3.4). */
export function isIPv6(s) {
  s = String(s);
  if (!s.includes(':') || /[^0-9a-fA-F:.]/.test(s)) return false;
  let tail = [];
  let body = s;
  const lastColon = s.lastIndexOf(':');
  if (s.includes('.')) {
    if (!isIPv4(s.slice(lastColon + 1))) return false;
    tail = [0, 0]; // an embedded IPv4 counts as two groups
    body = s.slice(0, lastColon + 1) + '0';
  }
  const dbl = body.split('::');
  if (dbl.length > 2) return false;
  const groups = (x) => (x === '' ? [] : x.split(':'));
  const head = groups(dbl[0]);
  const rest = dbl.length === 2 ? groups(dbl[1]) : [];
  const all = [...head, ...rest];
  if (!all.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))) return false;
  const count = all.length + (tail.length ? 1 : 0);
  return dbl.length === 2 ? count <= 7 : count === 8;
}

/** A host name or an IP. IPv6 is passed without brackets. */
export function validHost(host) {
  const h = String(host || '');
  if (!h || h.length > 253) return false;
  if (isIPv4(h) || isIPv6(h)) return true;
  if (/^[\d.]+$/.test(h)) return false; // looks like an IPv4 address but is not one (999.1.1.1)
  const labels = h.split('.');
  if (!labels.every((l) => HOST_LABEL.test(l))) return false;
  return !/^\d+$/.test(labels[labels.length - 1]);
}

/** True for an IP or a name with a dot: strong evidence that a field is the host. */
export function strongHost(host) {
  return isIPv4(host) || isIPv6(host) || (validHost(host) && String(host).includes('.'));
}

export function validPort(port) {
  return /^\d{1,5}$/.test(String(port)) && Number(port) >= 1 && Number(port) <= 65535;
}

const isDigits = (s) => /^\d+$/.test(String(s));
const unbracket = (h) => String(h).replace(/^\[|\]$/g, '');

const fail = (reason) => ({ ok: false, reason });

/** A port that is not a number: a clear host (an IP or a dotted name) makes it a port problem, a plain word is just not a proxy line. */
function portTextError(host) {
  return strongHost(unbracket(host)) ? 'port' : 'format';
}

/** "host:port" or "[v6]:port" -> { host, port, error } (error: a reason code, or null). */
function hostPort(text) {
  const t = String(text);
  const br = /^\[([^\]]*)\]:(.*)$/.exec(t);
  let host;
  let port;
  if (br) {
    host = br[1];
    port = br[2];
    if (!isIPv6(host)) return { error: 'host' };
  } else {
    const i = t.lastIndexOf(':');
    if (i < 0) return { error: 'format' };
    host = t.slice(0, i);
    port = t.slice(i + 1);
    if (host.includes(':') || host.includes('[') || host.includes(']')) return { error: 'format' };
  }
  if (!isDigits(port)) return { error: portTextError(host) };
  if (!validPort(port)) return { error: 'port' };
  if (!validHost(host)) return { error: 'host' };
  return { host: host.toLowerCase(), port: Number(port), error: null };
}

/** Splits on ":" but keeps a [bracketed] IPv6 address as one part. Null when brackets do not pair up. */
function splitColons(text) {
  const parts = [];
  let cur = '';
  let depth = 0;
  for (const ch of text) {
    if (ch === '[') {
      if (depth) return null;
      depth = 1;
      cur += ch;
    } else if (ch === ']') {
      if (!depth) return null;
      depth = 0;
      cur += ch;
    } else if (ch === ':' && !depth) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (depth) return null;
  parts.push(cur);
  return parts;
}

function hostFromPart(p) {
  const raw = String(p);
  const bracketed = /^\[.*\]$/.test(raw);
  const h = bracketed ? raw.slice(1, -1) : raw;
  if (bracketed ? !isIPv6(h) : !validHost(h) || isIPv6(h)) return null;
  return h.toLowerCase();
}

/** Candidate with the host first: host, port, user, pass... */
function hostFirst(parts) {
  const host = hostFromPart(parts[0]);
  if (host === null) return { error: 'host' };
  if (!validPort(parts[1])) return { error: isDigits(parts[1]) ? 'port' : portTextError(host) };
  return { host, port: Number(parts[1]), username: parts[2] ?? '', password: parts.slice(3).join(':') };
}

/** Candidate with the host last: user, pass..., host, port. */
function hostLast(parts) {
  const n = parts.length;
  const host = hostFromPart(parts[n - 2]);
  if (!validPort(parts[n - 1])) return { error: isDigits(parts[n - 1]) ? 'port' : host === null ? 'format' : portTextError(host) };
  if (host === null) return { error: 'host' };
  return { host, port: Number(parts[n - 1]), username: parts[0], password: parts.slice(1, n - 2).join(':') };
}

/** Parts already split (by ":" or by tabs, commas, spaces). Two parts, or four or more. */
function fromParts(parts, joined) {
  const n = parts.length;
  if (n === 2) {
    const r = hostFirst(parts);
    return r.error ? fail(r.error) : { ok: true, ...r };
  }
  if (n < 4 || (joined === false && n !== 4)) return fail('format');
  const a = hostFirst(parts);
  const b = hostLast(parts);
  // Separated fields (tab, comma, space) are exactly four, so the password never holds a separator.
  const aOk = !a.error;
  const bOk = !b.error;
  if (aOk && bOk) {
    // Both orders fit, for example a1.example.com:8080:b2.example.com:3128. Take the one whose host is
    // clearly a host (an IP, or a name with a dot) when only one is; otherwise say so.
    const sa = strongHost(a.host);
    const sb = strongHost(b.host);
    if (sa && !sb) return { ok: true, ...a };
    if (sb && !sa) return { ok: true, ...b };
    if (sa && sb) return { ok: true, ...a }; // host:port:user:pass is the common order
    return fail('ambiguous');
  }
  if (aOk) return { ok: true, ...a };
  if (bOk) return { ok: true, ...b };
  // Neither fits: name the problem in the order the line most looks like.
  const lastIsNumber = isDigits(parts[n - 1]);
  const secondIsNumber = isDigits(parts[1]);
  if (lastIsNumber && !secondIsNumber) return fail(b.error);
  return fail(a.error);
}

/** user:pass@host:port or host:port@user:pass (the last or the first @ decides, so a password may hold @). */
function fromAt(text) {
  const last = text.lastIndexOf('@');
  const first = text.indexOf('@');
  const right = hostPort(text.slice(last + 1));
  const left = hostPort(text.slice(0, first));
  const f1 = !right.error && last > 0;
  const f2 = !left.error && first < text.length - 1;
  const make1 = () => {
    const cred = text.slice(0, last);
    const c = cred.indexOf(':');
    return { ok: true, host: right.host, port: right.port, username: c >= 0 ? cred.slice(0, c) : cred, password: c >= 0 ? cred.slice(c + 1) : '' };
  };
  const make2 = () => {
    const cred = text.slice(first + 1);
    const c = cred.indexOf(':');
    return { ok: true, host: left.host, port: left.port, username: c >= 0 ? cred.slice(0, c) : cred, password: c >= 0 ? cred.slice(c + 1) : '' };
  };
  if (f1 && f2) {
    const s1 = strongHost(right.host);
    const s2 = strongHost(left.host);
    if (s1 && !s2) return make1();
    if (s2 && !s1) return make2();
    return fail('ambiguous');
  }
  if (f1) return make1();
  if (f2) return make2();
  // A password with @ in host:port:user:pass or user:pass:host:port form (no login before an @).
  const colon = splitColons(text);
  if (colon && colon.length >= 4) {
    const r = fromParts(colon, true);
    if (r.ok) return r;
  }
  // Name the failure: the part after the last @ is the likelier host:port.
  if (last === 0) return fail('format');
  const r = right.error === 'format' ? left : right;
  return fail(r.error === 'format' || !r.error ? 'format' : r.error);
}

/** One CSV row: commas split, double quotes protect a comma and "" is a quote. */
function splitCsv(text) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"' && cur === '') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//;
function normScheme(s) {
  const x = String(s).toLowerCase();
  if (x === 'socks') return 'socks5';
  return PROTOCOLS.includes(x) ? x : null;
}

/**
 * Reads one line. Returns { ok: true, protocol, host, port, username, password } (protocol is null when the
 * line has no scheme) or { ok: false, reason }. Reasons: empty, too_long, scheme, host, port, ipv6, ambiguous, format.
 * `decode` turns %XX in the user and password into characters (for lines copied from a URL).
 */
export function parseProxyLine(line, { decode = false } = {}) {
  let text = String(line == null ? '' : line).replace(/^﻿/, '').trim();
  if (!text) return fail('empty');
  if (text.length > MAX_LINE) return fail('too_long');
  const quoted = /^(["'`])([^"'`]*)\1[,;]?$/.exec(text);
  if (quoted) text = quoted[2].trim();
  // A comma or semicolon at the end of a line is list punctuation, unless the line is a comma separated row.
  if (!/[,;].*[,;]/.test(text.replace(/[,;]+$/, ''))) text = text.replace(/[,;]+$/, '').trim();
  if (!text) return fail('empty');

  let protocol = null;
  const sm = SCHEME.exec(text);
  if (sm) {
    protocol = normScheme(sm[1]);
    if (!protocol) return fail('scheme');
    text = text.slice(sm[0].length);
  }
  text = text.replace(/\/+$/, '');
  if (!text) return fail('format');

  let res;
  if (text.includes('@')) {
    res = fromAt(text);
  } else if (/[\t,;| ]/.test(text) && !/^\[[^\]]*\]:\d+$/.test(text)) {
    const sep = text.includes('\t') ? '\t' : text.includes(',') ? ',' : text.includes(';') ? ';' : text.includes('|') ? '|' : null;
    let parts = (sep === ',' ? splitCsv(text) : sep ? text.split(sep) : text.split(/\s+/)).map((x) => x.trim());
    // A CSV row written by this tool starts with the protocol: protocol,host,port,username,password
    if (parts.length === 5 && normScheme(parts[0])) {
      protocol = protocol || normScheme(parts[0]);
      parts = parts.slice(1);
    }
    res = fromParts(parts, false);
  } else {
    // A bare IPv6 address (no brackets) cannot be told from host:port:user:pass: ask for brackets.
    if (!text.includes('[') && (text.match(/:/g) || []).length >= 2 && /^[0-9a-fA-F:.]+$/.test(text) && (isIPv6(text) || isIPv6(text.replace(/:\d+$/, '')))) {
      return fail('ipv6');
    }
    const parts = splitColons(text);
    if (!parts) return fail('format');
    res = fromParts(parts, true);
  }
  if (!res.ok) return res;
  let { username, password } = res;
  if (decode) {
    try { username = decodeURIComponent(username); } catch (e) { /* not valid %XX: keep as typed */ }
    try { password = decodeURIComponent(password); } catch (e) { /* keep as typed */ }
  }
  return { ok: true, protocol, host: res.host, port: res.port, username, password };
}

// ---------------------------------------------------------------- reading a whole list

const COMMENT = /^(#|\/\/)/;
const HEADER = /^(?:protocol|type|scheme)?[\t ,;|]*host[\t ,;|]+port\b/i;

/**
 * Splits the text into lines and reads each. Blank lines are not counted. A comment line (# or //) is skipped
 * when skipComments is on, otherwise it is reported as unreadable. A first line that is a header
 * (host,port,username,password) is skipped.
 */
export function parseList(text, { skipComments = true, decode = false } = {}) {
  const rows = [];
  const errors = [];
  let ignored = 0;
  let truncated = false;
  const lines = String(text == null ? '' : text).split(/\r\n|\n|\r/);
  let seen = 0;
  let firstContent = true;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const t = raw.replace(/^﻿/, '').trim();
    if (!t) continue;
    if (firstContent) {
      firstContent = false;
      if (HEADER.test(t)) { ignored += 1; continue; }
    }
    if (skipComments && COMMENT.test(t)) { ignored += 1; continue; }
    if (seen >= MAX_LINES) { truncated = true; break; }
    seen += 1;
    const r = parseProxyLine(t, { decode });
    if (r.ok) rows.push({ protocol: r.protocol, host: r.host, port: r.port, username: r.username, password: r.password, line: i + 1 });
    else errors.push({ line: i + 1, text: t.length > 80 ? t.slice(0, 77) + '...' : t, reason: r.reason });
  }
  return { rows, errors, ignored, truncated, total: seen };
}

// ---------------------------------------------------------------- output

const hostOut = (h) => (h.includes(':') ? `[${h}]` : h);
const encodeCred = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const csvCell = (v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** One row as text in a line format. `row.protocol` is already filled in. */
export function formatRow(row, format, { prefixScheme = false, encode = false } = {}) {
  const hp = `${hostOut(row.host)}:${row.port}`;
  const u = row.username;
  const p = row.password;
  const hasU = u !== '';
  const hasP = p !== '';
  const pre = prefixScheme ? `${row.protocol}://` : '';
  switch (format) {
    case 'hostport': return pre + hp;
    case 'hostportuserpass': return pre + (hasU || hasP ? `${hp}:${u}:${p}` : hp);
    case 'userpasshostport': return pre + (hasU || hasP ? `${u}:${p}:${hp}` : hp);
    case 'userpass@hostport': return pre + (hasU || hasP ? `${u}${hasP ? ':' + p : ''}@${hp}` : hp);
    case 'hostport@userpass': return pre + (hasU || hasP ? `${hp}@${u}${hasP ? ':' + p : ''}` : hp);
    case 'url': {
      const cu = encode ? encodeCred(u) : u;
      const cp = encode ? encodeCred(p) : p;
      return `${row.protocol}://${hasU || hasP ? `${cu}${hasP ? ':' + cp : ''}@` : ''}${hp}`;
    }
    case 'tsv': return pre + [hostOut(row.host), row.port, u, p].join('\t').replace(/\t+$/, '');
    default: return pre + hp;
  }
}

const hostKey = (h) => {
  if (isIPv4(h)) return h.split('.').map((x) => x.padStart(3, '0')).join('.');
  return '~' + h;
};
const SORTERS = {
  host: (a, b) => (hostKey(a.host) < hostKey(b.host) ? -1 : hostKey(a.host) > hostKey(b.host) ? 1 : a.port - b.port),
  port: (a, b) => a.port - b.port || (hostKey(a.host) < hostKey(b.host) ? -1 : hostKey(a.host) > hostKey(b.host) ? 1 : 0),
  protocol: (a, b) => PROTOCOLS.indexOf(a.protocol) - PROTOCOLS.indexOf(b.protocol) || (hostKey(a.host) < hostKey(b.host) ? -1 : hostKey(a.host) > hostKey(b.host) ? 1 : a.port - b.port)
};

export const DEFAULTS = {
  format: 'hostportuserpass',
  defaultProtocol: 'http',
  forceProtocol: '', // '' keeps each line's own scheme
  filter: '', // '' keeps every protocol
  dedupe: true,
  sort: '', // '', 'host', 'port', 'protocol'
  prefixScheme: false,
  skipComments: true,
  credentials: 'asis' // 'asis' | 'encode' (URL format) | 'decode' (when reading)
};

/**
 * Text in, text out. Returns { text, rows, errors, counts, ext, mime }.
 * counts: total (lines read), read, skipped (unreadable), duplicates (found), removed (dropped), filtered,
 * output, noCredentials (rows written without a login because the format needs none), ignored (blank/comment/header).
 */
export function convert(input, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const parsed = parseList(input, { skipComments: o.skipComments, decode: o.credentials === 'decode' });
  let rows = parsed.rows.map((r) => ({
    ...r,
    protocol: o.forceProtocol && PROTOCOLS.includes(o.forceProtocol) ? o.forceProtocol : r.protocol || (PROTOCOLS.includes(o.defaultProtocol) ? o.defaultProtocol : 'http')
  }));

  // Duplicates are counted on every line read, and dropped only when asked.
  const seen = new Set();
  let duplicates = 0;
  const unique = [];
  for (const r of rows) {
    const k = [r.protocol, r.host, r.port, r.username, r.password].join('\u0001');
    if (seen.has(k)) { duplicates += 1; if (!o.dedupe) unique.push(r); continue; }
    seen.add(k);
    unique.push(r);
  }
  rows = unique;

  const before = rows.length;
  if (o.filter && PROTOCOLS.includes(o.filter)) rows = rows.filter((r) => r.protocol === o.filter);
  const filtered = before - rows.length;

  if (o.sort && SORTERS[o.sort]) rows = rows.slice().sort(SORTERS[o.sort]);

  const fmtOpts = { prefixScheme: o.prefixScheme, encode: o.credentials === 'encode' };
  let text;
  let ext = 'txt';
  let mime = 'text/plain';
  let noCredentials = 0;
  if (o.format === 'json') {
    text = rows.length ? JSON.stringify(rows.map((r) => ({ protocol: r.protocol, host: r.host, port: r.port, username: r.username, password: r.password })), null, 2) : '[]';
    ext = 'json';
    mime = 'application/json';
  } else if (o.format === 'csv') {
    const head = 'protocol,host,port,username,password';
    text = [head, ...rows.map((r) => [r.protocol, r.host, String(r.port), r.username, r.password].map(csvCell).join(','))].join('\r\n');
    ext = 'csv';
    mime = 'text/csv';
  } else {
    const needsLogin = o.format !== 'hostport';
    text = rows.map((r) => {
      if (needsLogin && r.username === '' && r.password === '') noCredentials += 1;
      return formatRow(r, o.format, fmtOpts);
    }).join('\n');
  }
  return {
    text,
    rows,
    errors: parsed.errors,
    ext,
    mime,
    truncated: parsed.truncated,
    counts: {
      total: parsed.total,
      read: parsed.rows.length,
      skipped: parsed.errors.length,
      duplicates,
      removed: o.dedupe ? duplicates : 0,
      filtered,
      output: rows.length,
      noCredentials,
      ignored: parsed.ignored
    }
  };
}

/** A small mixed list for the "Try an example" button: every readable form, plus lines that cannot be read. */
export const EXAMPLE = [
  '# a mixed list: every line below is read, whatever its format',
  '203.0.113.10:8080',
  '203.0.113.11:8080:alice:s3cret',
  'bob:pa55word:203.0.113.12:3128',
  'carol:p@ss:word@203.0.113.13:8000',
  '203.0.113.14:8080@dave:hunter2',
  'socks5://erin:letmein@203.0.113.15:1080',
  'https://proxy.example.com:443',
  '203.0.113.16 8080 frank pw123',
  '203.0.113.17,3128,grace,open-sesame',
  '[2001:db8::1]:8080:heidi:swordfish',
  '203.0.113.11:8080:alice:s3cret',
  '203.0.113.18:99999',
  'not a proxy line'
].join('\n');
