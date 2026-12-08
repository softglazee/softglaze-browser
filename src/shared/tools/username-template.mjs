// Custom proxy username templates (Tools > Proxy username builder). Many gateways build a login by joining the
// account name with options: user-country-us-city-london-session-ab12cd-lifetime-10. This module fills a template
// you write ({user} {country} {state} {city} {zone} {session} {minutes}), makes session ids, and works a template
// out of one example username you paste. Pure: no DOM, no network, no secrets (passwords are never stored in a
// saved template). The ready-made grammar for named providers lives on the website's builder, which this tool
// links to; this one is for "any other provider".

export const PLACEHOLDERS = Object.freeze(['user', 'country', 'state', 'city', 'zone', 'session', 'minutes']);
export const CHARSETS = Object.freeze({
  alnum: 'abcdefghijklmnopqrstuvwxyz0123456789',
  alpha: 'abcdefghijklmnopqrstuvwxyz',
  digits: '0123456789',
  hex: '0123456789abcdef'
});
export const CASES = Object.freeze(['lower', 'upper', 'asis']);
export const MAX_COUNT = 5000;
export const DEFAULT_TEMPLATE = '{user}-country-{country}-session-{session}-lifetime-{minutes}';
export const STORE_KIND = 'softglaze-username-templates';
export const STORE_VERSION = 1;

const PLACEHOLDER_RE = /\{(\w+)\}/g;

export function usedPlaceholders(template) {
  const out = new Set();
  for (const m of String(template ?? '').matchAll(PLACEHOLDER_RE)) out.add(m[1]);
  return [...out];
}

/** Problems with a template: [{ code, name? }]. Codes: empty, no_user, unknown_placeholder, too_long, space. */
export function checkTemplate(template) {
  const t = String(template ?? '');
  const out = [];
  if (!t.trim()) return [{ code: 'empty' }];
  if (t.length > 300) out.push({ code: 'too_long' });
  if (/\s/.test(t)) out.push({ code: 'space' });
  const used = usedPlaceholders(t);
  if (!used.includes('user')) out.push({ code: 'no_user' });
  for (const name of used) if (!PLACEHOLDERS.includes(name)) out.push({ code: 'unknown_placeholder', name });
  return out;
}

const applyCase = (v, mode) => (mode === 'upper' ? String(v).toUpperCase() : mode === 'asis' ? String(v) : String(v).toLowerCase());

/** One random session id of `length` characters from a charset (rng returns [0,1)). */
export function makeSession(length = 8, charset = 'alnum', rng = Math.random) {
  const set = CHARSETS[charset] || CHARSETS.alnum;
  const n = Math.max(1, Math.min(64, Math.floor(Number(length)) || 8));
  let s = '';
  for (let i = 0; i < n; i += 1) s += set[Math.floor(rng() * set.length) % set.length];
  return s;
}

/**
 * Fills the template. vars: { user, country, state, city, zone, session, minutes }. Missing values stay out together
 * with the separator text that joins them is NOT guessed: an empty value leaves an empty string, so keep optional
 * parts out of the template instead. `codeCase` applies to country, state, city and zone (not to user or session).
 */
export function render(template, vars = {}, { codeCase = 'lower' } = {}) {
  return String(template ?? '').replace(PLACEHOLDER_RE, (m, name) => {
    if (!PLACEHOLDERS.includes(name)) return m;
    const v = vars[name];
    if (v === undefined || v === null) return '';
    return ['country', 'state', 'city', 'zone'].includes(name) ? applyCase(String(v).trim().replace(/\s+/g, '_'), codeCase) : String(v);
  });
}

/**
 * Many logins. spec: { template, user, country, state, city, zone, minutes, codeCase, count, sessionLength, charset,
 * host, port, password, protocol }. Returns { rows: [{ username, session, host, port, password, protocol }], problems }.
 * Sessions are unique within the batch.
 */
export function buildBatch(spec, rng = Math.random) {
  const problems = checkTemplate(spec.template);
  const rows = [];
  if (problems.some((p) => p.code === 'empty')) return { rows, problems };
  const count = Math.max(1, Math.min(MAX_COUNT, Math.floor(Number(spec.count)) || 1));
  const usesSession = usedPlaceholders(spec.template).includes('session');
  const seen = new Set();
  for (let i = 0; i < (usesSession ? count : 1); i += 1) {
    let session = '';
    if (usesSession) {
      for (let tries = 0; tries < 50; tries += 1) { session = makeSession(spec.sessionLength, spec.charset, rng); if (!seen.has(session)) break; }
      seen.add(session);
    }
    rows.push({
      username: render(spec.template, { user: spec.user, country: spec.country, state: spec.state, city: spec.city, zone: spec.zone, session, minutes: spec.minutes }, { codeCase: spec.codeCase }),
      session, host: spec.host || '', port: spec.port || '', password: spec.password || '', protocol: spec.protocol || 'http'
    });
  }
  return { rows, problems };
}

export const FORMATS = Object.freeze(['hostportuserpass', 'userpass@hostport', 'url', 'usernames']);

/** One row as text in a format the proxy pool and Batch Add read. */
export function formatRow(row, format) {
  const hp = row.host && row.port ? `${row.host}:${row.port}` : '';
  // Without a host and port only the login can be written: user:pass, or just the user when there is no password.
  const login = row.password ? `${row.username}:${row.password}` : row.username;
  switch (format) {
    case 'usernames': return row.username;
    case 'userpass@hostport': return hp ? `${login}@${hp}` : login;
    case 'url': return hp ? `${row.protocol}://${encodeURIComponent(row.username)}${row.password ? `:${encodeURIComponent(row.password)}` : ''}@${hp}` : login;
    default: return hp ? `${hp}:${login}` : login;
  }
}

// ---------------------------------------------------------------- example -> template

const KEYWORDS = [
  [/^(country|cc|nation|geo)$/i, 'country'],
  [/^(state|region|st)$/i, 'state'],
  [/^(city|town)$/i, 'city'],
  [/^(zone|area)$/i, 'zone'],
  [/^(session|sess|sid|sessid|ses)$/i, 'session'],
  [/^(sesstime|sessiontime|lifetime|life|ttl|minutes|duration|time|sessionduration)$/i, 'minutes']
];

/**
 * Works a template out of one example username. It splits on - _ . :, takes the word after a known keyword
 * (country, city, state, zone, session, lifetime...) as that value, and treats everything before the first
 * keyword as the account name. hints (optional, any of user, country, state, city, zone, session, minutes) pin
 * values the pasted example holds, which wins over the guess. Returns { template, user, values, found: [names] }
 * or { template: '', found: [] } when nothing is recognised.
 */
export function detectTemplate(example, hints = {}) {
  const raw = String(example ?? '').trim();
  if (!raw || /\s/.test(raw)) return { template: '', user: '', values: {}, found: [] };
  const parts = raw.split(/([-_.:])/); // keeps the separators
  const tokens = []; // { text, sep }
  for (let i = 0; i < parts.length; i += 2) tokens.push({ text: parts[i], sep: parts[i + 1] || '' });
  const values = {};
  const slots = new Map(); // token index -> placeholder
  const keyIdx = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const hit = KEYWORDS.find(([re]) => re.test(tokens[i].text));
    if (hit && i + 1 < tokens.length && tokens[i].sep && !slots.has(i)) {
      const name = hit[1];
      if (!values[name]) { slots.set(i + 1, name); values[name] = tokens[i + 1].text; keyIdx.push(i); i += 1; }
    }
  }
  // Pinned values: a hint found as a whole token becomes that placeholder.
  for (const [name, v] of Object.entries(hints || {})) {
    if (!PLACEHOLDERS.includes(name) || !v || name === 'user') continue;
    const at = tokens.findIndex((tk, i) => !slots.has(i) && tk.text.toLowerCase() === String(v).toLowerCase());
    if (at >= 0) { for (const [k, n] of [...slots]) if (n === name) slots.delete(k); slots.set(at, name); values[name] = tokens[at].text; }
  }
  const found = [...new Set(slots.values())];
  if (found.length === 0) return { template: '', user: '', values: {}, found: [] };
  const first = Math.min(...[...slots.keys()].map((i) => (keyIdx.includes(i - 1) ? i - 1 : i)));
  let userText = ''; let template = '';
  for (let i = 0; i < tokens.length; i += 1) {
    if (i < first) { userText += tokens[i].text + (i < first - 1 ? tokens[i].sep : ''); continue; }
    if (i === first) template += `{user}${tokens[first - 1] ? tokens[first - 1].sep : '-'}`;
    template += slots.has(i) ? `{${slots.get(i)}}` : tokens[i].text;
    template += tokens[i].sep;
  }
  if (first === 0) { userText = hints && hints.user ? String(hints.user) : ''; template = template.replace(/^\{user\}[-_.:]?/, ''); template = `{user}-${template}`; }
  const user = (hints && hints.user) || userText;
  return { template, user, values, found };
}

// ---------------------------------------------------------------- saved templates (kept on this computer)

/** A saved template: { name, template, codeCase, sessionLength, charset, host, port, protocol }. No password, ever. */
export function cleanSaved(t) {
  if (!t || typeof t !== 'object') return null;
  const name = String(t.name ?? '').trim().slice(0, 60);
  const template = String(t.template ?? '').trim().slice(0, 300);
  if (!name || !template) return null;
  return {
    name, template,
    codeCase: CASES.includes(t.codeCase) ? t.codeCase : 'lower',
    sessionLength: Math.max(1, Math.min(64, Math.floor(Number(t.sessionLength)) || 8)),
    charset: Object.prototype.hasOwnProperty.call(CHARSETS, t.charset) ? t.charset : 'alnum',
    host: String(t.host ?? '').trim().slice(0, 253),
    port: String(t.port ?? '').replace(/\D/g, '').slice(0, 5),
    protocol: ['http', 'https', 'socks5', 'socks4'].includes(t.protocol) ? t.protocol : 'http'
  };
}

export function exportTemplates(list) {
  return JSON.stringify({ kind: STORE_KIND, version: STORE_VERSION, templates: (list || []).map(cleanSaved).filter(Boolean) }, null, 2);
}

/** -> { templates, skipped } or { error } for text that is not an export. */
export function importTemplates(text) {
  let d;
  try { d = JSON.parse(String(text ?? '')); } catch (e) { return { error: 'json' }; }
  if (!d || d.kind !== STORE_KIND) return { error: 'kind' };
  if (!Array.isArray(d.templates)) return { error: 'shape' };
  const templates = d.templates.slice(0, 200).map(cleanSaved).filter(Boolean);
  return { templates, skipped: d.templates.length - templates.length };
}

/** Adds or replaces by name (case-insensitive); keeps the list at 200. */
export function upsertTemplate(list, t) {
  const c = cleanSaved(t);
  if (!c) return list;
  const rest = (list || []).filter((x) => x.name.toLowerCase() !== c.name.toLowerCase());
  return [...rest, c].slice(-200);
}
