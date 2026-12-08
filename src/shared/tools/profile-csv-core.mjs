// Bulk profile CSV builder: the pure logic (no DOM), tested in tests/tools/profile-csv.test.mjs.
//
// App copy (SoftGlaze Browser): validateRows takes { minRows } because the in-app "Import now" feeds Batch import
// from memory (src/main/ipcHandlers.js previewProfilesFromText), where one profile is enough; saving a file keeps the default.
//
// The file this builds is read by SoftGlaze Browser's Batch import (Profiles > Batch import). The format
// below is copied from the app's own code, so the file imports without any mapping:
//   - Column names: EXPORT_COLUMNS in src/main/ipcHandlers.js and TEMPLATE_HEADERS in
//     src/renderer/lib/profileImportTemplate.mjs (the app's own "Download template" button).
//   - How a file is read: parseWorkbookFile() in src/main/importParser.js (header row detection, the
//     value words for OS and browser, the "at least 4 rows" rule, instruction-row skipping).
//   - Proxy strings: parseProxyString() in src/main/browserEngine.js (host:port:user:pass, user:pass@host:port,
//     scheme://...). An explicit "Proxy Protocol" cell wins over a scheme (findOrCreateProxy in ipcHandlers.js).
//   - Start URL: "Open The Specified URL" is stored as written, one URL per line (parseStartupUrls).
// The importer has no separate "tags" column: its "Tag Management" column is only a legacy fallback for the
// group name, so this builder offers Group Name and nothing called tags.

/** The columns the builder writes, in file order. `key` is the grid column; `header` is the exact app name. */
export const COLUMNS = Object.freeze([
  { key: 'title', header: 'Profile Title', width: 'wide' },
  { key: 'group', header: 'Group Name' },
  { key: 'notes', header: 'Notes', width: 'wide' },
  { key: 'os', header: 'Operating System', list: 'os' },
  { key: 'browser', header: 'Browser Core', list: 'browser' },
  { key: 'proxy', header: 'Proxy Info', width: 'wide' },
  { key: 'protocol', header: 'Proxy Protocol', list: 'protocol' },
  { key: 'url', header: 'Open The Specified URL', width: 'wide' },
  { key: 'user', header: 'Account Username' },
  { key: 'pass', header: 'Account Password' }
]);

/** Every header in the written file: the grid columns plus the derived "Proxy Method". */
export const FILE_HEADERS = Object.freeze([
  'Profile Title', 'Group Name', 'Notes', 'Operating System', 'Browser Core',
  'Proxy Method', 'Proxy Protocol', 'Proxy Info', 'Account Username', 'Account Password', 'Open The Specified URL'
]);

export const OS_VALUES = Object.freeze(['Windows', 'macOS', 'Linux', 'Android', 'iOS']);
export const BROWSER_VALUES = Object.freeze(['Chromium', 'Firefox']);
export const PROTOCOL_VALUES = Object.freeze(['HTTP', 'HTTPS', 'SOCKS5', 'SOCKS4']);

/** The importer refuses a sheet with fewer than 4 rows including the header (importParser.js). */
export const MIN_DATA_ROWS = 3;
/** The importer reads at most 5000 rows (MAX_IMPORT_ROWS); the builder stops earlier so the page stays fast. */
export const MAX_ROWS = 1000;
/** A profile opens at most 20 start tabs (MAX_STARTUP_TABS in ipcHandlers.js). */
export const MAX_START_URLS = 20;

export function emptyRow() {
  const row = {};
  for (const c of COLUMNS) row[c.key] = '';
  return row;
}

export function isRowEmpty(row) {
  return COLUMNS.every((c) => String(row[c.key] ?? '').trim() === '');
}

// ---------------------------------------------------------------- CSV text

/** One CSV field. Quotes it when it holds a comma, a quote or a line break; doubles inner quotes. */
export function csvField(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows of strings to CSV text. CRLF line ends, like the app's own template. No BOM (the download adds it). */
export function toCsv(rows) {
  return rows.map((r) => r.map(csvField).join(',')).join('\r\n');
}

/**
 * Parse delimited text (tab for pasted spreadsheet cells, comma for CSV). Handles quoted cells with
 * delimiters, doubled quotes and line breaks inside quotes. A trailing line break adds no empty row.
 */
export function parseDelimited(text, delimiter = '\t') {
  const src = String(text ?? '').replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  let started = false; // a cell has begun on this row
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i += 1; } else inQuotes = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') { inQuotes = true; started = true; continue; }
    if (ch === delimiter) { row.push(cell); cell = ''; started = true; continue; }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      if (started || cell !== '') { row.push(cell); rows.push(row); }
      row = []; cell = ''; started = false;
      continue;
    }
    cell += ch;
    started = true;
  }
  if (started || cell !== '') { row.push(cell); rows.push(row); }
  return rows;
}

// ---------------------------------------------------------------- names, fill, proxies

/** "Shop-01" ... "Shop-50". pad 0 or "auto" pads to the width of the last number (at least 2). */
export function generateNames({ prefix = 'Profile', start = 1, count = 10, pad = 'auto', separator = '-' } = {}) {
  const n = Math.max(0, Math.min(MAX_ROWS, Math.floor(Number(count)) || 0));
  const first = Math.floor(Number(start));
  const from = Number.isFinite(first) ? first : 1;
  const last = from + Math.max(0, n - 1);
  const width = pad === 'auto' || pad === undefined || pad === null
    ? Math.max(2, String(Math.max(Math.abs(from), Math.abs(last))).length)
    : Math.max(0, Math.floor(Number(pad)) || 0);
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const num = from + i;
    const digits = String(Math.abs(num)).padStart(width, '0');
    out.push(`${prefix}${separator}${num < 0 ? '-' : ''}${digits}`);
  }
  return out;
}

/** Set one column on every row (or only the empty ones). Returns how many cells changed. */
export function fillColumn(rows, key, value, { onlyEmpty = false } = {}) {
  let changed = 0;
  for (const row of rows) {
    if (onlyEmpty && String(row[key] ?? '').trim() !== '') continue;
    if (row[key] !== value) { row[key] = value; changed += 1; }
  }
  return changed;
}

function splitHostPort(text) {
  const t = String(text || '').trim();
  const v6 = /^\[([^\]]+)\]:(\d+)$/.exec(t);
  if (v6) return { host: v6[1], port: Number(v6[2]), v6: true };
  const i = t.lastIndexOf(':');
  if (i < 1) return null;
  const host = t.slice(0, i).trim();
  const portText = t.slice(i + 1).trim();
  if (!host || !/^\d+$/.test(portText)) return null;
  return { host, port: Number(portText), v6: false };
}

/**
 * One proxy line to its parts. Accepts host:port, host:port:user:pass, user:pass@host:port and any of them
 * with a scheme (http, https, socks4, socks4a, socks5, socks5h, socks). Returns { ok:true, host, port, user,
 * pass, scheme, info } or { ok:false, reason }. `info` is the "Proxy Info" text for the file: host:port:user:pass,
 * or user:pass@host:port when a login holds an at sign (the app splits at the last "@").
 */
export function parseProxyLine(line) {
  let raw = String(line ?? '').trim();
  if (!raw) return { ok: false, reason: 'empty' };
  let scheme = '';
  const m = /^([a-z][a-z0-9+.-]*):\/\//i.exec(raw);
  if (m) {
    const s = m[1].toLowerCase();
    if (!['http', 'https', 'socks', 'socks4', 'socks4a', 'socks5', 'socks5h'].includes(s)) return { ok: false, reason: 'scheme' };
    scheme = /^socks4/.test(s) ? 'SOCKS4' : /^socks/.test(s) ? 'SOCKS5' : s === 'https' ? 'HTTPS' : 'HTTP';
    raw = raw.slice(m[0].length);
  }
  let host; let port; let user = ''; let pass = '';
  const at = raw.lastIndexOf('@');
  if (at !== -1) {
    const hp = splitHostPort(raw.slice(at + 1));
    if (!hp) return { ok: false, reason: 'format' };
    ({ host, port } = hp);
    const info = raw.slice(0, at);
    const sep = info.indexOf(':');
    user = sep === -1 ? info : info.slice(0, sep);
    pass = sep === -1 ? '' : info.slice(sep + 1);
    if (hp.v6) host = `[${host}]`;
  } else if (raw.startsWith('[')) {
    const close = raw.indexOf(']');
    if (close === -1) return { ok: false, reason: 'format' };
    host = raw.slice(0, close + 1);
    const seg = raw.slice(close + 1).replace(/^:/, '').split(':');
    if (!/^\d+$/.test(seg[0] || '')) return { ok: false, reason: 'format' };
    port = Number(seg[0]);
    user = seg[1] || '';
    pass = seg.slice(2).join(':');
  } else {
    const parts = raw.split(':');
    if (parts.length < 2) return { ok: false, reason: 'format' };
    host = parts[0].trim();
    if (!/^\d+$/.test((parts[1] || '').trim())) return { ok: false, reason: 'format' };
    port = Number(parts[1].trim());
    user = (parts[2] || '').trim();
    pass = parts.slice(3).join(':').trim();
  }
  host = host.trim();
  if (!host || /\s/.test(host)) return { ok: false, reason: 'host' };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, reason: 'port' };
  user = user.trim();
  pass = pass.trim();
  const atInLogin = user.includes('@') || pass.includes('@');
  let info = `${host}:${port}`;
  if (atInLogin) info = `${user}${pass ? `:${pass}` : ''}@${host}:${port}`;
  else if (pass) info = `${host}:${port}:${user}:${pass}`;
  else if (user) info = `${host}:${port}:${user}`;
  return { ok: true, host, port, user, pass, scheme, info };
}

/** The pasted list as proxies and rejects: { proxies:[parsed], rejects:[{ line, text, reason }] }. */
export function parseProxyList(text) {
  const proxies = [];
  const rejects = [];
  String(text ?? '').split(/\r\n|\r|\n/).forEach((text1, i) => {
    if (!text1.trim()) return;
    const p = parseProxyLine(text1);
    if (p.ok) proxies.push(p); else rejects.push({ line: i + 1, text: text1.trim(), reason: p.reason });
  });
  return { proxies, rejects };
}

/**
 * Give each row a proxy from the list, round robin (row 1 gets proxy 1, row 2 proxy 2, and back to proxy 1
 * after the last). Sets the Proxy and Protocol cells. `defaultProtocol` is used for lines with no scheme.
 * Returns { attached, perProxy } where perProxy is how many rows share one proxy at most.
 */
export function attachProxies(rows, proxies, { defaultProtocol = 'HTTP', onlyEmpty = false } = {}) {
  if (!proxies.length) return { attached: 0, perProxy: 0 };
  let n = 0;
  const targets = rows.filter((r) => !(onlyEmpty && String(r.proxy ?? '').trim() !== ''));
  for (const row of targets) {
    const p = proxies[n % proxies.length];
    row.proxy = p.info;
    row.protocol = p.scheme || normalizeProtocol(defaultProtocol) || 'HTTP';
    n += 1;
  }
  return { attached: n, perProxy: n ? Math.ceil(n / proxies.length) : 0 };
}

// ---------------------------------------------------------------- value words (as the app reads them)

const norm = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/[_-]+/g, ' ').trim();

/** The app's normalizeOs() (importParser.js): the same words, returned as the canonical name or null. */
export function normalizeOs(value) {
  const t = norm(value);
  if (!t) return null;
  if (t.includes('mac') || t.includes('osx') || t.includes('os x')) return 'macOS';
  if (t.includes('linux') || t.includes('ubuntu') || t.includes('debian')) return 'Linux';
  if (t.includes('android')) return 'Android';
  if (t.includes('ios') || t.includes('iphone') || t.includes('ipad')) return 'iOS';
  if (t.includes('win')) return 'Windows';
  return null;
}

/** The app's normalizeBrowserCore() for the two engines the app stores: Chromium or Firefox. */
export function normalizeBrowser(value) {
  const t = norm(value);
  if (!t) return null;
  if (t.includes('fire') || t.includes('gecko')) return 'Firefox';
  if (t.includes('chrom') || t.includes('blink')) return 'Chromium';
  return null;
}

/** The app's normalizeProxyType(): HTTP, HTTPS, SOCKS5 or SOCKS4, else null. */
export function normalizeProtocol(value) {
  const t = norm(value);
  if (!t) return null;
  if (t.includes('socks5') || t === 'socks') return 'SOCKS5';
  if (t.includes('socks4')) return 'SOCKS4';
  if (t.includes('https')) return 'HTTPS';
  if (t.includes('http')) return 'HTTP';
  return null;
}

// importParser.js INSTRUCTION_PHRASES: a first-rows title holding one of these is taken for a template note and skipped.
export const INSTRUCTION_PHRASES = Object.freeze([
  'please enter', 'please refer', 'please fill', 'please note', 'open the browser',
  'fill in the', 'the data is entered', 'for example', 'e.g.', 'it is required',
  'do not need to', 'do not fill', 'enter the correct', 'multiple urls',
  'country code', 'use system proxy', 'type:noproxy', 'refer to the',
  'this is an example', 'ua information'
]);

// ---------------------------------------------------------------- validation

/**
 * Check the grid. Returns { errors, warnings, rows } where each issue is { row, col, code, params } (row is the
 * 1 based grid row, col a column key or null) and `rows` is the count of non-empty rows. Errors stop the
 * download; warnings are shown but do not. Codes are translated by the page.
 */
export function validateRows(allRows, { minRows = MIN_DATA_ROWS } = {}) {
  const errors = [];
  const warnings = [];
  const entries = [];
  allRows.forEach((row, i) => { if (!isRowEmpty(row)) entries.push({ row, n: i + 1 }); });
  const err = (n, col, code, params = {}) => errors.push({ row: n, col, code, params });
  const warn = (n, col, code, params = {}) => warnings.push({ row: n, col, code, params });

  if (entries.length < minRows) err(0, null, 'min_rows', { min: minRows, have: entries.length });
  if (allRows.length > MAX_ROWS) err(0, null, 'max_rows', { max: MAX_ROWS });

  const seen = new Map();
  let sawData = false;
  for (const { row, n } of entries) {
    const title = String(row.title ?? '').trim();
    if (!title) err(n, 'title', 'title_required');
    else {
      const lower = title.toLowerCase();
      if (!sawData) {
        const phrase = INSTRUCTION_PHRASES.find((p) => lower.includes(p));
        if (phrase) warn(n, 'title', 'title_instruction', { phrase });
        else sawData = true;
      }
      if (/[\\/:*?"<>|]/.test(title)) warn(n, 'title', 'title_chars');
      if (seen.has(lower)) warn(n, 'title', 'title_duplicate', { first: seen.get(lower) });
      else seen.set(lower, n);
    }

    const os = String(row.os ?? '').trim();
    if (os && !normalizeOs(os)) err(n, 'os', 'os_unknown', { value: os });
    const browser = String(row.browser ?? '').trim();
    if (browser && !normalizeBrowser(browser)) err(n, 'browser', 'browser_unknown', { value: browser });
    const proto = String(row.protocol ?? '').trim();
    if (proto && !normalizeProtocol(proto)) err(n, 'protocol', 'protocol_unknown', { value: proto });

    const proxy = String(row.proxy ?? '').trim();
    if (proxy) {
      const p = parseProxyLine(proxy);
      if (!p.ok) err(n, 'proxy', `proxy_${p.reason}`, { value: proxy });
    } else if (proto) warn(n, 'protocol', 'protocol_without_proxy');

    const url = String(row.url ?? '').trim();
    if (url) {
      const list = url.split(/[\r\n]+/).map((u) => u.trim()).filter(Boolean);
      const bad = list.find((u) => !/^https?:\/\/[^\s/]+\.[^\s/]+|^https?:\/\/localhost\b/i.test(u));
      if (bad) err(n, 'url', 'url_invalid', { value: bad });
      else if (list.length > MAX_START_URLS) warn(n, 'url', 'url_many', { max: MAX_START_URLS });
    }

    if (String(row.pass ?? '').trim() && !String(row.user ?? '').trim()) warn(n, 'user', 'user_missing');
  }
  return { errors, warnings, rows: entries.length };
}

// ---------------------------------------------------------------- the file

/**
 * The CSV text for the grid: the file headers, then one line per non-empty row. Values are written in the
 * words the app reads (canonical OS, browser and protocol); the proxy is written as `Proxy Info` with the
 * scheme moved to `Proxy Protocol`; rows with a proxy get Proxy Method "Custom", the others "Direct".
 * Call validateRows first: this does not check, it writes what it can.
 */
export function buildCsv(allRows) {
  const lines = [FILE_HEADERS.slice()];
  for (const row of allRows) {
    if (isRowEmpty(row)) continue;
    const proxyText = String(row.proxy ?? '').trim();
    const parsed = proxyText ? parseProxyLine(proxyText) : null;
    const hasProxy = Boolean(proxyText);
    const info = parsed && parsed.ok ? parsed.info : proxyText;
    const protocol = hasProxy ? (normalizeProtocol(row.protocol) || (parsed && parsed.ok && parsed.scheme) || '') : '';
    const url = String(row.url ?? '').split(/[\r\n]+/).map((u) => u.trim()).filter(Boolean).join('\n');
    lines.push([
      String(row.title ?? '').trim(),
      String(row.group ?? '').trim(),
      String(row.notes ?? '').trim(),
      normalizeOs(row.os) || '',
      normalizeBrowser(row.browser) || '',
      hasProxy ? 'Custom' : 'Direct',
      protocol,
      info,
      String(row.user ?? '').trim(),
      String(row.pass ?? ''),
      url
    ]);
  }
  return toCsv(lines);
}

/** The blank template: the headers and three starter rows (the importer needs at least three). */
export function templateCsv() {
  const rows = generateNames({ prefix: 'Shop', start: 1, count: 3 }).map((title) => ({ ...emptyRow(), title, group: 'Shop' }));
  return buildCsv(rows);
}

/**
 * Map a pasted spreadsheet block onto the grid at (rowIndex, colIndex). Adds rows as needed (up to MAX_ROWS).
 * A first pasted row that is the column names (the grid's labels or the app's headers) is skipped.
 * Returns { rows: number of rows written, cut: true when MAX_ROWS stopped it }.
 */
export function pasteBlock(grid, text, rowIndex = 0, colIndex = 0, labels = []) {
  const table = parseDelimited(text, '\t');
  if (!table.length) return { rows: 0, cut: false };
  const known = new Set([...COLUMNS.map((c) => c.header), ...labels].map((s) => String(s).trim().toLowerCase()));
  const first = table[0].map((c) => String(c).trim().toLowerCase()).filter(Boolean);
  const hasHeader = first.length > 0 && first.every((c) => known.has(c)) && table.length > 1;
  let startCol = colIndex;
  let data = table;
  if (hasHeader) {
    // Headers tell where each column belongs, so a header row pasted anywhere lands in the right columns.
    const keys = table[0].map((c) => {
      const t = String(c).trim().toLowerCase();
      const byHeader = COLUMNS.find((col) => col.header.toLowerCase() === t);
      if (byHeader) return byHeader.key;
      const i = labels.findIndex((l) => String(l).trim().toLowerCase() === t);
      return i >= 0 ? COLUMNS[i].key : null;
    });
    data = table.slice(1);
    let cut = false; let written = 0;
    data.forEach((cells, r) => {
      const at = rowIndex + r;
      if (at >= MAX_ROWS) { cut = true; return; }
      while (grid.length <= at) grid.push(emptyRow());
      cells.forEach((cell, c) => { if (keys[c]) grid[at][keys[c]] = cell; });
      written += 1;
    });
    return { rows: written, cut };
  }
  let cut = false; let written = 0;
  data.forEach((cells, r) => {
    const at = rowIndex + r;
    if (at >= MAX_ROWS) { cut = true; return; }
    while (grid.length <= at) grid.push(emptyRow());
    cells.forEach((cell, c) => {
      const col = COLUMNS[startCol + c];
      if (col) grid[at][col.key] = cell;
    });
    written += 1;
  });
  return { rows: written, cut };
}
