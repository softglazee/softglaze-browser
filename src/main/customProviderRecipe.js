'use strict';
// Custom provider definitions and recipes: the one place that says what a provider description
// looks like, how it is validated, and what leaves the app when it is exported.
//
// A DEFINITION is what the app stores (setting "customProviders"): identity, template and the
// settings of that template. It never holds a secret. A RECIPE is a definition written to a JSON file
// so it can be shared: same fields, minus anything local (id, logo path), with a schemaVersion.
// Secrets (password, API key, list link) live only in the encrypted provider credentials.
//
// Remote recipes: nothing here downloads anything. When the team ships recipes for new vendors, a
// loader only needs to fetch JSON and pass it to parseRecipe(); the validation, version check and
// field whitelist below are the whole trust boundary.

const E = require('./customProviderEngine');
const { fail } = E;

const RECIPE_KIND = 'softglaze-provider-recipe';
const RECIPE_SCHEMA_VERSION = 1;
const RECIPE_MAX_BYTES = 262144 + 65536; // a logo plus the settings
const MAX_PROVIDERS = 50;

// Query parameters that carry a secret: refused in a saved URL and stripped from an exported one.
const SECRET_PARAM_RE = /^(?:.*[_-])?(?:key|apikey|api_key|token|secret|password|passwd|pwd|auth|authorization|access_token|signature|sig)(?:[_-].*)?$/i;
const RESERVED_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'content-type', 'cookie', 'accept']);

const cleanText = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const isBool = (v) => v === true || v === 'true' || v === 1;

// ---- Logo ----
const LOGO_MIMES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']);

function sniffRaster(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return '';
}

// Strips everything active from an SVG: scripts, foreign content, event handlers, external
// references, doctype/entities. What is left is shapes, paths, gradients and text.
function sanitizeSvg(text) {
  let s = String(text || '').replace(/^﻿/, '').trim();
  s = s.replace(/<\?xml[\s\S]*?\?>/gi, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<!DOCTYPE[^\[>]*(?:\[[\s\S]*?\]\s*)?>/gi, '').replace(/<!ENTITY[\s\S]*?>/gi, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '').trim();
  if (!/^<svg[\s>]/i.test(s)) throw fail('LOGO_BAD_SVG', 'That file is not an SVG image.', 'logo');
  // Whole elements that can run or load something.
  s = s.replace(/<(script|foreignObject|iframe|object|embed|audio|video|canvas|style|animate|set|use|a|link|meta|image)\b[\s\S]*?<\/\1\s*>/gi, '');
  s = s.replace(/<(script|foreignObject|iframe|object|embed|audio|video|canvas|style|animate|set|use|a|link|meta|image)\b[^>]*\/?>/gi, '');
  // Attributes: event handlers, links, and anything that points outside the file.
  s = s.replace(/\s(on[a-z]+|href|xlink:href|src|action|formaction)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  s = s.replace(/\s(style)\s*=\s*("[^"]*"|'[^']*')/gi, (m, _n, val) => (/url\s*\(|expression|javascript:|@import/i.test(val) ? '' : m));
  if (/<script|javascript:|\son[a-z]+\s*=|<!ENTITY|xlink:href|<foreignObject/i.test(s)) throw fail('LOGO_BAD_SVG', 'That SVG contains active content and cannot be used.', 'logo');
  return s;
}

// dataUrl: "data:image/png;base64,...." as read in the form. Returns a clean data URL.
function sanitizeLogo(dataUrl) {
  const raw = String(dataUrl == null ? '' : dataUrl).trim();
  if (!raw) return '';
  const m = /^data:([a-z0-9.+\/-]+)(?:;charset=[a-z0-9-]+)?;base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw);
  if (!m) throw fail('LOGO_FORMAT', 'The logo must be a PNG, JPG, WebP or SVG file.', 'logo');
  const mime = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
  if (!LOGO_MIMES.includes(mime)) throw fail('LOGO_FORMAT', 'The logo must be a PNG, JPG, WebP or SVG file.', 'logo');
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!buf.length) throw fail('LOGO_FORMAT', 'The logo file is empty.', 'logo');
  if (buf.length > E.LIMITS.logoBytes) throw fail('LOGO_TOO_BIG', `The logo is larger than ${E.LIMITS.logoBytes / 1024} KB.`, 'logo', { max: E.LIMITS.logoBytes / 1024 });
  if (mime === 'image/svg+xml') {
    const clean = sanitizeSvg(buf.toString('utf8'));
    return `data:image/svg+xml;base64,${Buffer.from(clean, 'utf8').toString('base64')}`;
  }
  if (sniffRaster(buf) !== mime) throw fail('LOGO_FORMAT', 'The file content does not match its image type.', 'logo');
  return `data:${mime};base64,${buf.toString('base64')}`;
}

// ---- URLs ----
// A web address with its secret-looking query parameters taken out (export) or refused (save).
function secretParams(url) {
  try {
    const u = new URL(String(url).replace(/\{([a-z_]+)\}/g, 'x'));
    return [...u.searchParams.keys()].filter((k) => SECRET_PARAM_RE.test(k));
  } catch (e) { return []; }
}
function stripSecretParams(url) {
  const text = String(url == null ? '' : url);
  const bad = secretParams(text);
  if (!bad.length) return text;
  // Re-write on the text so {id} placeholders survive.
  const q = text.indexOf('?');
  if (q < 0) return text;
  const hash = text.indexOf('#');
  const end = hash >= 0 ? hash : text.length;
  const kept = text.slice(q + 1, end).split('&').filter((pair) => !bad.includes(decodeURIComponent(pair.split('=')[0] || '').trim()));
  return text.slice(0, q) + (kept.length ? `?${kept.join('&')}` : '') + (hash >= 0 ? text.slice(hash) : '');
}

function urlOnly(url) {
  try { const u = new URL(String(url)); return `${u.origin}${u.pathname}`; } catch (e) { return ''; }
}

function checkPublicUrl(raw, opts, field) {
  const r = E.checkRequestUrl(raw, { ...opts, field });
  const bad = secretParams(raw);
  if (bad.length) throw fail('URL_HAS_SECRET', `The address contains "${bad[0]}", which looks like a key. Put it in the API key field instead.`, field, { param: bad[0] });
  return r;
}

// ---- Definition ----
function hashColor(name) {
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return `#${[0, 8, 16].map((sh) => (((h >>> sh) & 0x7f) + 0x40).toString(16).padStart(2, '0')).join('')}`;
}
const initialsOf = (name) => {
  const w = String(name).trim().split(/\s+/).filter(Boolean);
  const s = w.length > 1 ? `${w[0][0]}${w[1][0]}` : String(name).trim().slice(0, 2);
  return s.toUpperCase();
};

function normalizePort(v, field, required = false) {
  const t = String(v == null ? '' : v).trim();
  if (!t || t === '0') { if (required) throw fail('GW_PORT_INVALID', 'Enter a port from 1 to 65535.', field); return 0; }
  if (!/^\d{1,5}$/.test(t) || !E.validPort(t)) throw fail('GW_PORT_INVALID', 'A port is a number from 1 to 65535.', field);
  return Number(t);
}

function normalizeFields(input, field) {
  const f = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const key of ['host', 'port', 'username', 'password', 'protocol', 'country', 'expiry', 'id', 'line']) {
    const v = String(f[key] == null ? '' : f[key]).trim();
    if (!v) continue;
    if (!E.pathIsValid(v)) throw fail('PATH_INVALID', `"${v.slice(0, 40)}" is not a valid field path. Use names separated by dots, like data.ip.`, `${field}.${key}`, { path: v.slice(0, 40) });
    out[key] = v;
  }
  return out;
}

function normalizeDefinition(input, { existingId = '', makeId = null } = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const name = cleanText(src.name, E.LIMITS.name);
  if (!name) throw fail('NAME_REQUIRED', 'Give the provider a name.', 'name');
  const template = String(src.template || '').toLowerCase();
  if (!E.TEMPLATES.includes(template)) throw fail('TEMPLATE_INVALID', 'Choose Gateway, API list or List link.', 'template');
  const allowLocal = isBool(src.allowLocal);
  const allowHttp = isBool(src.allowHttp);
  const def = {
    id: existingId || (src.id && /^[a-z0-9]{6,16}$/.test(String(src.id)) ? String(src.id) : (makeId ? makeId() : '')),
    name,
    note: cleanText(src.note, E.LIMITS.note),
    dashboardUrl: '',
    color: /^#[0-9a-f]{6}$/i.test(String(src.color || '')) ? String(src.color).toLowerCase() : hashColor(name),
    logo: '',
    template,
    allowLocal,
    allowHttp
  };
  const dash = String(src.dashboardUrl == null ? '' : src.dashboardUrl).trim();
  if (dash) {
    const r = E.checkRequestUrl(dash, { allowHttp: false, allowLocal, field: 'dashboardUrl' });
    def.dashboardUrl = r.url;
  }
  if (src.logo) def.logo = sanitizeLogo(src.logo);

  if (template === 'gateway') {
    const g = src.gateway && typeof src.gateway === 'object' ? src.gateway : {};
    const host = String(g.host == null ? '' : g.host).trim();
    if (!host) throw fail('GW_HOST_INVALID', 'Enter the gateway host, for example gate.example.com.', 'gateway.host');
    if (!E.validHost(host) || /[:/]/.test(host)) throw fail('GW_HOST_INVALID', 'The host must be a name like gate.example.com, without https:// or a port.', 'gateway.host');
    if (!allowLocal && E.isInternalHost(host)) throw fail('URL_PRIVATE', 'That host is on this computer or a private network. Tick "local network provider" if that is intended.', 'gateway.host');
    const httpPort = normalizePort(g.httpPort, 'gateway.httpPort');
    const socksPort = normalizePort(g.socksPort, 'gateway.socksPort');
    if (!httpPort && !socksPort) throw fail('GW_NO_PORT', 'Enter an HTTP port, a SOCKS5 port, or both.', 'gateway.httpPort');
    const pattern = String(g.usernamePattern == null ? '' : g.usernamePattern).trim();
    const bad = E.checkPattern(pattern);
    if (bad) throw fail(bad.code, bad.message, 'gateway.usernamePattern', bad.params);
    def.gateway = { host, httpPort, socksPort, usernamePattern: pattern };
  } else if (template === 'api') {
    const a = src.api && typeof src.api === 'object' ? src.api : {};
    const safe = checkPublicUrl(a.url, { allowHttp, allowLocal }, 'api.url');
    const method = String(a.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
    const authMode = E.AUTH_MODES.includes(String(a.authMode || 'none')) ? String(a.authMode || 'none') : null;
    if (!authMode) throw fail('AUTH_INVALID', 'Choose how the key is sent.', 'api.authMode');
    let authName = String(a.authName == null ? '' : a.authName).trim();
    if (authMode === 'header') {
      if (!authName) throw fail('AUTH_NAME_REQUIRED', 'Enter the header name, for example X-API-Key.', 'api.authName');
      if (!/^[A-Za-z0-9-]{1,60}$/.test(authName) || RESERVED_HEADERS.has(authName.toLowerCase())) throw fail('AUTH_NAME_INVALID', 'That header name is not allowed.', 'api.authName');
    } else if (authMode === 'query') {
      if (!authName) throw fail('AUTH_NAME_REQUIRED', 'Enter the query parameter name, for example api_key.', 'api.authName');
      if (!/^[A-Za-z0-9_.-]{1,60}$/.test(authName)) throw fail('AUTH_NAME_INVALID', 'That parameter name is not allowed.', 'api.authName');
    } else authName = '';
    const body = method === 'POST' ? String(a.body == null ? '' : a.body).slice(0, E.LIMITS.body) : '';
    const format = String(a.format || 'json').toLowerCase() === 'lines' ? 'lines' : 'json';
    const arrayPath = String(a.arrayPath == null ? '' : a.arrayPath).trim();
    if (format === 'json' && arrayPath && !E.pathIsValid(arrayPath)) throw fail('PATH_INVALID', 'The list path is not valid. Use names separated by dots, like data.proxies.', 'api.arrayPath', { path: arrayPath.slice(0, 40) });
    const fields = format === 'json' ? normalizeFields(a.fields, 'api.fields') : {};
    if (format === 'json' && !fields.line && (!fields.host || !fields.port)) {
      // A host and port are the least a row needs. An array of plain strings needs no fields at all,
      // so an empty mapping is left to the Test button to judge.
      if (fields.host && !fields.port) { /* "host:port" in one field is accepted */ } else if (Object.keys(fields).length) {
        throw fail('API_FIELD_REQUIRED', 'Map at least the host and the port, or one field that holds host:port.', 'api.fields.host');
      }
    }
    let rotate = null;
    const r = a.rotate && typeof a.rotate === 'object' ? a.rotate : null;
    if (r && String(r.url || '').trim()) {
      const rurl = String(r.url).trim();
      if (!/\{id\}/.test(rurl)) throw fail('ROTATE_NO_ID', 'The rotate address needs {id}, which stands for the proxy id from the list.', 'api.rotate.url');
      checkPublicUrl(rurl, { allowHttp, allowLocal }, 'api.rotate.url');
      if (authMode === 'query' && authName && new URL(rurl.replace(/\{id\}/g, 'x')).searchParams.has(authName)) throw fail('URL_HAS_SECRET', `The rotate address already has "${authName}". It is added from the API key.`, 'api.rotate.url', { param: authName });
      if (!fields.id) throw fail('ROTATE_NEEDS_ID_FIELD', 'Map the proxy id field (Id path) so {id} can be filled in.', 'api.fields.id');
      rotate = { url: rurl, method: String(r.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET' };
    }
    const defaultProtocol = E.normProtocol(a.defaultProtocol, 'HTTP');
    def.api = { url: safe.url, method, authMode, authName, body, format, arrayPath: format === 'json' ? arrayPath : '', fields, defaultProtocol, rotate };
  } else {
    const l = src.list && typeof src.list === 'object' ? src.list : {};
    def.list = { defaultProtocol: E.normProtocol(l.defaultProtocol, 'HTTP'), urlHint: '' };
    const hint = String(l.urlHint == null ? '' : l.urlHint).trim();
    if (hint) def.list.urlHint = urlOnly(hint).slice(0, 300);
  }
  return def;
}

// ---- Credentials a definition asks for ----
// Which saved-credential fields the provider needs: gateway = username + password; api = the key
// (none when authMode is none); list = the link itself. Maps onto proxyProviderCreds fields.
function credentialFields(def) {
  if (def.template === 'gateway') return ['username', 'password'];
  if (def.template === 'api') return def.api.authMode === 'none' ? [] : ['token'];
  return ['token'];
}

// What the pull form can offer for this provider (renderer geoSync, mirrored by the form).
function pullOptions(def) {
  if (def.template === 'gateway') {
    const ph = E.patternPlaceholders(def.gateway.usernamePattern);
    const hasGeo = ph.has('city') || ph.has('region');
    return {
      country: ph.has('country') || ph.has('country_lower'),
      geo: hasGeo, session: ph.has('session'), life: ph.has('ttl') && ph.has('session'),
      proto: Boolean(def.gateway.httpPort && def.gateway.socksPort)
    };
  }
  if (def.template === 'api') return { country: Boolean(def.api.fields && def.api.fields.country), geo: false, session: false, life: false, proto: true };
  return { country: false, geo: false, session: false, life: false, proto: true };
}

// What the renderer needs to draw a provider (never the credentials).
function publicView(def) {
  const opts = pullOptions(def);
  return {
    id: def.id, key: customKey(def.id), name: def.name, note: def.note, dashboardUrl: def.dashboardUrl, color: def.color,
    initials: initialsOf(def.name), logo: def.logo, template: def.template, allowLocal: def.allowLocal, allowHttp: def.allowHttp,
    credentials: credentialFields(def), options: opts,
    gateway: def.gateway || null, api: def.api || null, list: def.list || null,
    canRotate: Boolean(def.api && def.api.rotate)
  };
}

const KEY_PREFIX = 'custom-';
const customKey = (id) => `${KEY_PREFIX}${id}`;
const isCustomKey = (key) => /^custom-[a-z0-9]{6,16}$/.test(String(key || ''));
const idFromKey = (key) => (isCustomKey(key) ? String(key).slice(KEY_PREFIX.length) : '');

// ---- Recipe ----
function exportRecipe(def) {
  const recipe = {
    kind: RECIPE_KIND,
    schemaVersion: RECIPE_SCHEMA_VERSION,
    name: def.name,
    note: def.note || '',
    dashboardUrl: stripSecretParams(def.dashboardUrl || ''),
    color: def.color,
    template: def.template,
    allowLocal: Boolean(def.allowLocal),
    allowHttp: Boolean(def.allowHttp)
  };
  if (def.logo) recipe.logo = def.logo;
  if (def.template === 'gateway') {
    recipe.gateway = { host: def.gateway.host, httpPort: def.gateway.httpPort || 0, socksPort: def.gateway.socksPort || 0, usernamePattern: def.gateway.usernamePattern };
  } else if (def.template === 'api') {
    const a = def.api;
    recipe.api = {
      url: stripSecretParams(a.url), method: a.method, authMode: a.authMode, authName: a.authName || '',
      body: a.body || '', format: a.format, arrayPath: a.arrayPath || '', fields: { ...a.fields }, defaultProtocol: a.defaultProtocol,
      rotate: a.rotate ? { url: stripSecretParams(a.rotate.url), method: a.rotate.method } : null
    };
  } else {
    recipe.list = { defaultProtocol: def.list.defaultProtocol, urlHint: urlOnly(def.list.urlHint || '') };
  }
  // The credentials the importer must type, so the form can ask for them by name.
  recipe.needs = credentialFields(def);
  return recipe;
}

const SECRET_KEYS = ['password', 'apikey', 'api_key', 'token', 'secret', 'authorization'];
// Text or object -> { definition (draft, no id), needs, warnings }. Throws CustomProviderError.
function parseRecipe(input) {
  let data = input;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > RECIPE_MAX_BYTES) throw fail('RECIPE_TOO_BIG', 'That file is too large to be a provider recipe.', 'recipe');
    try { data = JSON.parse(input.replace(/^﻿/, '')); } catch (e) { throw fail('RECIPE_JSON', 'That file is not valid JSON.', 'recipe'); }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail('RECIPE_JSON', 'That file is not a provider recipe.', 'recipe');
  if (data.kind !== RECIPE_KIND) throw fail('RECIPE_KIND', 'That file is not a SoftGlaze provider recipe.', 'recipe');
  const v = data.schemaVersion;
  if (!Number.isInteger(v) || v < 1) throw fail('RECIPE_VERSION_INVALID', 'The recipe has no valid schemaVersion.', 'recipe');
  if (v > RECIPE_SCHEMA_VERSION) throw fail('RECIPE_VERSION_NEWER', `This recipe is version ${v}; this app reads up to version ${RECIPE_SCHEMA_VERSION}. Update SoftGlaze Browser.`, 'recipe', { version: v, supported: RECIPE_SCHEMA_VERSION });
  // Future versions: migrate older recipes up to the current shape here, one step per version.
  const warnings = [];
  const secretKeysFound = [data.gateway, data.api, data.list].some((x) => x && typeof x === 'object' && Object.keys(x).some((k) => SECRET_KEYS.includes(k.toLowerCase())))
    || Object.keys(data).some((k) => SECRET_KEYS.includes(k.toLowerCase()));
  if (secretKeysFound) warnings.push('RECIPE_SECRETS_IGNORED');
  const definition = normalizeDefinition(data);
  definition.id = '';
  return { definition, needs: credentialFields(definition), warnings, schemaVersion: v };
}

module.exports = {
  RECIPE_KIND, RECIPE_SCHEMA_VERSION, RECIPE_MAX_BYTES, MAX_PROVIDERS, LOGO_MIMES, KEY_PREFIX,
  sanitizeSvg, sanitizeLogo, secretParams, stripSecretParams, hashColor, initialsOf,
  normalizeDefinition, credentialFields, pullOptions, publicView, customKey, isCustomKey, idFromKey,
  exportRecipe, parseRecipe
};
