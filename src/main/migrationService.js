'use strict';
// Fetches profiles from other anti-detect platforms' APIs and normalizes them to Profile/Proxy shape;
// the IPC handler owns persistence, gating and progress. Response shapes vary by API version, so
// normalizers read defensively. Validate each adapter against the live API before calling it stable.

const { normalizeCookies } = require('./migrationCookies');

const PLATFORMS = [
  {
    id: 'dolphin',
    label: 'Dolphin{anty}',
    kind: 'cloud',
    tokenPlaceholder: 'Dolphin_Token (Bearer API token)',
    instructionsUrl: 'https://dolphin-anty.com/docs/basic-templates-api/',
    warning: "Cookies won't be transferred if you're transferring from Dolphin's free plan."
  },
  {
    id: 'gologin',
    label: 'GoLogin',
    kind: 'cloud',
    tokenPlaceholder: 'GoLogin API token',
    instructionsUrl: 'https://gologin.com/docs/api-reference/quick-start'
  },
  {
    id: 'multilogin',
    label: 'Multilogin',
    kind: 'cloud',
    tokenPlaceholder: 'Multilogin automation token',
    instructionsUrl: 'https://documentation.multilogin.com/docs/quick-start-guide'
  },
  {
    id: 'adspower',
    label: 'AdsPower',
    kind: 'local',
    tokenPlaceholder: 'AdsPower API key',
    instructionsUrl: 'https://localapi-doc-en.adspower.com/'
  },
  {
    id: 'ixbrowser',
    label: 'ixBrowser',
    kind: 'local',
    tokenPlaceholder: 'ixBrowser Local API Key',
    instructionsUrl: 'https://ixbrowser.com/',
    tokenOptional: true
  },
  {
    id: 'morelogin',
    label: 'MoreLogin',
    kind: 'local',
    tokenPlaceholder: 'MoreLogin Local API token (optional)',
    instructionsUrl: 'https://guide.morelogin.com/api-reference/local-api',
    tokenOptional: true
  },
  {
    id: 'octo',
    label: 'Octo Browser',
    kind: 'cloud',
    tokenPlaceholder: 'Octo Browser API token',
    instructionsUrl: 'https://docs.octobrowser.net/api/profiles.md'
  },
  {
    id: 'incogniton',
    label: 'Incogniton',
    kind: 'local',
    tokenPlaceholder: 'Incogniton (no key needed)',
    instructionsUrl: 'https://api-docs.incogniton.com/',
    tokenOptional: true
  },
  {
    id: 'kameleo',
    label: 'Kameleo',
    kind: 'local',
    tokenPlaceholder: 'Kameleo (no key needed)',
    instructionsUrl: 'https://developer.kameleo.io/',
    tokenOptional: true
  },
  {
    id: 'undetectable',
    label: 'Undetectable.io',
    kind: 'local',
    tokenPlaceholder: 'Undetectable.io (no key needed)',
    instructionsUrl: 'https://api-docs.undetectable.io/',
    tokenOptional: true
  }
];

const PLATFORM_IDS = new Set(PLATFORMS.map((p) => p.id));
function isValidPlatform(id) { return PLATFORM_IDS.has(String(id)); }
function getPlatform(id) { return PLATFORMS.find((p) => p.id === String(id)) || null; }

const FETCH_TIMEOUT_MS = 30000;
const MAX_PAGES = 500; // hard cap so a paginated API can never loop forever

// Tunables kept in one object so tests can set the waits to zero.
// octoPaceMs: Octo's Base plan allows 50 requests a minute; octoMaxWaitMs caps how long a 429 is waited out;
// octoRequestBudget stays under the Base plan's 500 requests an hour.
const config = { adsPowerPaceMs: 1100, retryDelayMs: 2000, octoPaceMs: 1300, octoMaxWaitMs: 90000, octoRequestBudget: 450 };
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

// Small fetch wrapper: JSON in/out, timeout, and a clean error message.
async function httpJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout || FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { /* non-JSON body */ }
    if (!res.ok) {
      const nested = json && json.status && typeof json.status === 'object' ? json.status.message : null;
      let msg = (json && (json.message || json.error || json.msg)) || nested || `HTTP ${res.status}`;
      if (typeof msg === 'object') msg = (msg && msg.message) || `HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403) msg = `${msg}. The token was not accepted. Check that it is correct and has not expired.`;
      const err = new Error(String(msg));
      err.status = res.status;
      const retryAfter = res.headers && typeof res.headers.get === 'function' ? Number(res.headers.get('retry-after')) : NaN;
      if (Number.isFinite(retryAfter) && retryAfter > 0) err.retryAfter = retryAfter;
      throw err;
    }
    return json;
  } catch (e) {
    if (e && e.name === 'AbortError') {
      throw new Error('The request timed out. Check the token and connection (local platforms must be running with their Local API enabled).');
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// Same as httpJson but waits and retries when the platform answers 429 (too many requests).
async function httpJsonRetry(url, options, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      return await httpJson(url, options);
    } catch (e) {
      if (!(e && e.status === 429) || i >= tries) throw e;
      await sleep(config.retryDelayMs * i);
    }
  }
}

// Platform adapters: each returns an array of raw platform profiles. A raw profile may carry
// `_notices` (plain-English notes for this profile) that normalizeProfile passes on.

const DOLPHIN_HOST = 'https://dolphin-anty-api.com';
const ADSPOWER_BASE = 'http://local.adspower.net:50325';
const IXBROWSER_BASE = 'http://127.0.0.1:53200';

// Dolphin{anty} - cloud. GET /browser_profiles/list-cursor (the old /browser_profiles list
// answers 410 since 1 Nov 2026), then GET /browser_profiles/{id} per profile for the full proxy.
async function fetchDolphinProfiles(token) {
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  const list = [];
  let url = `${DOLPHIN_HOST}/browser_profiles/list-cursor?limit=100`;
  for (let page = 1; url && page <= MAX_PAGES; page++) {
    let json;
    try {
      json = await httpJsonRetry(url, { headers });
    } catch (e) {
      if (e && e.status === 404) {
        throw new Error('Dolphin{anty} says the profile list is not enabled for your account. Ask Dolphin{anty} support to enable cursor pagination, then try again.');
      }
      throw e;
    }
    const batch = (json && (json.data || json.profiles)) || [];
    list.push(...batch);
    let next = json && json.next_page_url;
    if (next) {
      // Only follow the next page link on Dolphin's own host, so the token is never sent elsewhere.
      let ok = false;
      try { ok = new URL(next).origin === DOLPHIN_HOST; } catch (e) { ok = false; }
      if (!ok) throw new Error('Dolphin{anty} returned an unexpected next page address, so the transfer was stopped.');
    }
    if (batch.length === 0) break;
    url = next || null;
  }

  const out = [];
  for (const item of list) {
    const merged = { ...item };
    const notices = [];
    try {
      const detail = await httpJsonRetry(`${DOLPHIN_HOST}/browser_profiles/${encodeURIComponent(item.id)}`, { headers });
      const d = (detail && detail.data && !detail.id) ? detail.data : detail;
      if (d && typeof d === 'object') Object.assign(merged, d);
    } catch (e) {
      notices.push(`Could not read the full profile details from Dolphin{anty} (${e.message}), so the proxy may be missing.`);
    }
    if (notices.length) merged._notices = notices;
    out.push(merged);
  }
  return out;
}

// GoLogin - cloud. GET /browser/v2?page=N (30 per page), Bearer token.
async function fetchGoLoginProfiles(token) {
  const out = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const json = await httpJson(`https://api.gologin.com/browser/v2?page=${page}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
    });
    const batch = (json && (json.profiles || json.data)) || (Array.isArray(json) ? json : []);
    out.push(...batch);
    const all = Number(json && json.allProfilesCount) || 0;
    if (batch.length === 0 || (all && out.length >= all)) break;
  }
  return out;
}

// Multilogin X - cloud. POST /profile/search (limit/offset) for the ids, then POST /profile/metas
// for the details (parameters.proxy). Use an automation token: a normal token lasts 30 minutes.
async function fetchMultiloginProfiles(token) {
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' };
  const limit = 100;
  const found = [];
  for (let offset = 0, guard = 0; guard < MAX_PAGES; guard++) {
    const json = await httpJson('https://api.multilogin.com/profile/search', {
      method: 'POST',
      headers,
      body: JSON.stringify({ is_removed: false, limit, offset, search_text: '', storage_type: 'all', order_by: 'created_at', sort: 'asc' })
    });
    const data = (json && json.data) || {};
    const batch = data.profiles || [];
    found.push(...batch);
    const total = Number(data.total_count) || 0;
    offset += limit;
    if (batch.length === 0 || offset >= total) break;
  }
  const byId = new Map();
  const ids = found.map((p) => p && p.id).filter(Boolean);
  for (let i = 0; i < ids.length; i += limit) {
    const json = await httpJson('https://api.multilogin.com/profile/metas', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ids: ids.slice(i, i + limit) })
    });
    const metas = (json && json.data && json.data.profiles) || [];
    for (const m of metas) if (m && m.id) byId.set(m.id, m);
  }
  return found.map((p) => ({ ...p, ...(byId.get(p.id) || {}) }));
}

// AdsPower: local loopback API; the app must be running with its Local API on.
// POST /api/v2/browser-profile/list, Bearer key, 1 request per second.
async function fetchAdsPowerProfiles(token) {
  const base = ADSPOWER_BASE;
  const limit = 100;
  const out = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    if (page > 1) await sleep(config.adsPowerPaceMs);
    const json = await httpJson(`${base}/api/v2/browser-profile/list`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ page, limit })
    });
    if (json && json.code !== undefined && json.code !== 0) {
      throw new Error(json.msg || 'AdsPower rejected the request. Is the AdsPower app running with the Local API enabled?');
    }
    const list = (json && json.data && (json.data.list || json.data.data)) || [];
    out.push(...list);
    const total = Number(json && json.data && json.data.total) || 0;
    if (list.length < limit || (total && out.length >= total)) break;
  }
  return out;
}

// ixBrowser: local loopback API, POST profile-list. The official SDK sends no auth header, so the
// key is optional and only sent when the user typed one.
async function fetchIxBrowserProfiles(token) {
  const out = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const json = await httpJson(`${IXBROWSER_BASE}/api/v2/profile-list`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Api-Key': token } : {}) },
      body: JSON.stringify({ page, limit: 100 })
    });
    if (json && json.error && json.error.code) {
      throw new Error(json.error.message || 'ixBrowser rejected the request. Is ixBrowser running with the Local API enabled?');
    }
    const data = (json && json.data) || {};
    const list = data.data || data.list || [];
    out.push(...list);
    const total = Number(data.total || 0);
    if (list.length === 0 || (total && out.length >= total)) break;
  }
  return out;
}

// MoreLogin - local API (app v2.15+ running and signed in). POST /api/env/page, 100 per page. The
// Local API token is optional and is sent without "Bearer". The page list carries name, notes, tags
// and the proxy; user agent and OS are only in /api/env/detail (OS is a numeric id), so they are not read.
async function fetchMoreLoginProfiles(token) {
  const out = [];
  const pageSize = 100;
  for (let pageNo = 1; pageNo <= MAX_PAGES; pageNo++) {
    const json = await httpJsonRetry('http://127.0.0.1:40000/api/env/page', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: token } : {}) },
      body: JSON.stringify({ pageNo, pageSize })
    });
    if (json && json.code !== undefined && json.code !== null && Number(json.code) !== 0) {
      throw new Error(json.msg || 'MoreLogin rejected the request. Is MoreLogin running and signed in, with the Local API on?');
    }
    const data = (json && json.data) || {};
    const list = data.dataList || [];
    out.push(...list);
    const total = Number(data.total) || 0;
    if (list.length < pageSize || (total && out.length >= total)) break;
  }
  return out;
}

// Octo Browser - cloud, X-Octo-Api-Token. Rate limit 50 requests a minute and 500 an hour on the Base
// plan, so every request is paced, a 429 waits for Retry-After, and the number of requests is capped.
// The list does not return the fingerprint (OS, user agent), so one GET per profile reads it while the
// request budget lasts.
async function octoGet(url, headers, state) {
  for (let attempt = 1; ; attempt++) {
    if (state.requests > 0) await sleep(config.octoPaceMs);
    state.requests += 1;
    try {
      return await httpJson(url, { headers });
    } catch (e) {
      if (!(e && e.status === 429) || attempt >= 3) throw e;
      await sleep(Math.min((e.retryAfter || 60) * 1000, config.octoMaxWaitMs));
    }
  }
}

async function fetchOctoProfiles(token) {
  const base = 'https://app.octobrowser.net/api/v2/automation';
  const headers = { 'X-Octo-Api-Token': token, Accept: 'application/json' };
  const state = { requests: 0 };
  const pageLen = 100;
  const list = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const json = await octoGet(`${base}/profiles?page_len=${pageLen}&page=${page}&fields=title,description,proxy,tags`, headers, state);
    const batch = (json && json.data) || [];
    list.push(...batch);
    const total = Number(json && json.total_count) || 0;
    if (batch.length < pageLen || (total && list.length >= total)) break;
  }
  const out = [];
  let stopped = null; // why the fingerprint reads stopped, once
  for (const item of list) {
    const merged = { ...item };
    if (!stopped && state.requests >= config.octoRequestBudget) {
      stopped = "Octo Browser limits requests per hour, so the operating system and user agent could not be read for this profile. It got a new SoftGlaze fingerprint.";
    }
    if (stopped) {
      merged._notices = [stopped];
    } else {
      try {
        const detail = await octoGet(`${base}/profiles/${encodeURIComponent(item.uuid)}`, headers, state);
        const d = (detail && detail.data && !detail.fingerprint) ? detail.data : detail;
        if (d && d.fingerprint) merged.fingerprint = d.fingerprint;
      } catch (e) {
        if (e && e.status === 429) {
          stopped = "Octo Browser is limiting requests, so the operating system and user agent could not be read for this profile. It got a new SoftGlaze fingerprint.";
          merged._notices = [stopped];
        } else {
          merged._notices = [`Could not read the fingerprint from Octo Browser (${e.message}), so this profile got a new SoftGlaze fingerprint.`];
        }
      }
    }
    out.push(merged);
  }
  return out;
}

// Incogniton - local API on port 35000 (app running, no key). GET /profile/all returns everything.
async function fetchIncognitonProfiles() {
  const json = await httpJson('http://localhost:35000/profile/all', { headers: { Accept: 'application/json' } });
  if (json && typeof json.status === 'string' && /err|fail/i.test(json.status)) {
    throw new Error(json.message || 'Incogniton rejected the request. Is the Incogniton app running?');
  }
  return (json && (json.profileData || json.data)) || [];
}

// Kameleo - local API on port 5050 (app running, no key). GET /profiles for the list, then
// GET /profiles/{id} for notes and the user agent (neither is in the list items).
async function fetchKameleoProfiles() {
  const base = 'http://localhost:5050';
  const list = await httpJson(`${base}/profiles`, { headers: { Accept: 'application/json' } });
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const merged = { ...item };
    try {
      const d = await httpJson(`${base}/profiles/${encodeURIComponent(item.id)}`, { headers: { Accept: 'application/json' } });
      if (d && typeof d === 'object') {
        if (d.notes !== undefined) merged.notes = d.notes;
        if (d.fingerprint) merged.fingerprint = d.fingerprint;
      }
    } catch (e) {
      merged._notices = [`Could not read the full profile from Kameleo (${e.message}), so notes and user agent are missing.`];
    }
    out.push(merged);
  }
  return out;
}

// Undetectable.io - local API on port 25325 (app running, Chromium profiles only). The reply shapes
// are not documented, so the list is read as an array or as an object keyed by profile id, and each
// profile is completed with GET /profile/getinfo/{id}.
const UNDETECTABLE_BASE = 'http://127.0.0.1:25325';
function undetectableUnwrap(json) {
  return json && typeof json === 'object' && !Array.isArray(json) && json.data !== undefined ? json.data : json;
}

async function fetchUndetectableProfiles() {
  const json = await httpJson(`${UNDETECTABLE_BASE}/list`, { headers: { Accept: 'application/json' } });
  const data = undetectableUnwrap(json);
  let items = [];
  if (Array.isArray(data)) items = data;
  else if (data && typeof data === 'object') {
    items = Object.entries(data).filter(([, v]) => v && typeof v === 'object').map(([k, v]) => ({ id: k, ...v }));
  }
  const out = [];
  for (const item of items) {
    const merged = { ...item };
    const id = pick(item, 'id', 'profile_id');
    if (id !== undefined) {
      try {
        const d = undetectableUnwrap(await httpJson(`${UNDETECTABLE_BASE}/profile/getinfo/${encodeURIComponent(id)}`, { headers: { Accept: 'application/json' } }));
        if (d && typeof d === 'object' && !Array.isArray(d)) Object.assign(merged, d, { id });
      } catch (e) {
        merged._notices = [`Could not read the full profile from Undetectable.io (${e.message}).`];
      }
    }
    out.push(merged);
  }
  return out;
}

async function fetchProfiles(platform, token) {
  switch (platform) {
    case 'dolphin': return fetchDolphinProfiles(token);
    case 'gologin': return fetchGoLoginProfiles(token);
    case 'multilogin': return fetchMultiloginProfiles(token);
    case 'adspower': return fetchAdsPowerProfiles(token);
    case 'ixbrowser': return fetchIxBrowserProfiles(token);
    case 'morelogin': return fetchMoreLoginProfiles(token);
    case 'octo': return fetchOctoProfiles(token);
    case 'incogniton': return fetchIncognitonProfiles();
    case 'kameleo': return fetchKameleoProfiles();
    case 'undetectable': return fetchUndetectableProfiles();
    default: throw new Error(`Unsupported source platform: ${platform}`);
  }
}

// ---- Cookies ----
// fetchProfileCookies never throws. It returns { ok: true, cookies } (SoftGlaze cookie shape, see
// migrationCookies.js) or { ok: false, reason, detail }. The reason is a code the IPC layer turns into
// a message in the app language (main.json, migration.cookies.<reason>).

function cookieFail(reason, detail) {
  return { ok: false, reason, detail: detail ? String(detail).slice(0, 200) : '' };
}

// Maps an HTTP failure to a reason code. A request that never connected means the app is not running.
function classifyCookieError(e, stoppedHint) {
  const status = e && e.status;
  if (status === 401 || status === 403) return cookieFail('notAllowed', e.message);
  if (status === 429) return cookieFail('busy', e.message);
  if (!status && e && (e instanceof TypeError || /fetch failed|ECONNREFUSED/i.test(String(e.message)))) return cookieFail('appNotRunning');
  return cookieFail(stoppedHint ? 'failedStopped' : 'failed', e && e.message);
}

// Cookie list from a platform reply: parsed, converted, and judged. A list with items but none usable
// means the format is not the one the docs describe, which is reported rather than hidden.
function cookieResult(input) {
  let parsed;
  try { parsed = normalizeCookies(input); } catch (e) { return cookieFail('failed', 'The cookie data could not be read.'); }
  if (parsed.cookies.length === 0 && parsed.skipped > 0) return cookieFail('failed', 'The cookie format was not recognised.');
  return { ok: true, cookies: parsed.cookies, skipped: parsed.skipped };
}

function sourceIdOf(raw) { return pick(raw, 'id', 'profile_id', 'user_id', 'uuid', '_id', 'general_profile_information.profile_id'); }

// Dolphin{anty} - cloud, paid plans only (402 on Free), cloud sync must be on for the profile (400).
async function fetchDolphinCookies(token, raw) {
  if (raw.requirePassword === true) return cookieFail('passwordProtected');
  const id = Number(sourceIdOf(raw));
  if (!Number.isFinite(id)) return cookieFail('failed', 'No profile id.');
  try {
    const json = await httpJsonRetry('https://darkwing.dolphin-anty-api.com/api/v1/cookies/export', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ browserProfileId: id, browserProfilePassword: null })
    });
    if (json && json.success === false) return cookieFail('failed', json.message);
    return cookieResult(json && json.cookies);
  } catch (e) {
    if (e && e.status === 402) return cookieFail('freePlan');
    if (e && e.status === 400) return cookieFail('notSynced', e.message);
    return classifyCookieError(e);
  }
}

// GoLogin - cloud, read from the profile database (no app needed).
async function fetchGoLoginCookies(token, raw) {
  try {
    const json = await httpJsonRetry(`https://api.gologin.com/browser/${encodeURIComponent(sourceIdOf(raw))}/cookies`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
    });
    return cookieResult(json);
  } catch (e) {
    return classifyCookieError(e);
  }
}

// Multilogin X - the launcher on this computer (the Multilogin app must be running, the profile
// stopped). data.cookies is a JSON string. folder_id comes from the profile search result.
async function fetchMultiloginCookies(token, raw) {
  const folderId = pick(raw, 'folder_id', 'folderId');
  if (!folderId) return cookieFail('failed', 'No folder id for this profile.');
  try {
    const json = await httpJson('https://launcher.mlx.yt:45001/api/v1/cookies/export', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ profile_id: sourceIdOf(raw), folder_id: folderId })
    });
    return cookieResult(json && json.data && json.data.cookies);
  } catch (e) {
    return classifyCookieError(e, true);
  }
}

// AdsPower - local API, one profile per request, one request per second. data.cookies is a JSON string.
async function fetchAdsPowerCookies(token, raw) {
  await sleep(config.adsPowerPaceMs);
  try {
    const json = await httpJson(`${ADSPOWER_BASE}/api/v2/browser-profile/cookies?profile_id=${encodeURIComponent(sourceIdOf(raw))}`, {
      headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }
    });
    if (json && json.code !== undefined && json.code !== 0) return cookieFail('failed', json.msg);
    return cookieResult(json && json.data && json.data.cookies);
  } catch (e) {
    return classifyCookieError(e);
  }
}

// ixBrowser - local API. The reply format is not documented, so the data is read as an array, a JSON
// string or an object holding the array.
async function fetchIxBrowserCookies(token, raw) {
  try {
    const json = await httpJson(`${IXBROWSER_BASE}/api/v2/profile-get-cookies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Api-Key': token } : {}) },
      body: JSON.stringify({ profile_id: sourceIdOf(raw) })
    });
    if (json && json.error && json.error.code) return cookieFail('failed', json.error.message);
    return cookieResult(json && json.data);
  } catch (e) {
    return classifyCookieError(e);
  }
}

// Incogniton - local API. The reply key has a trailing space: "CookieData ".
async function fetchIncognitonCookies(token, raw) {
  const id = sourceIdOf(raw);
  if (id === undefined) return cookieFail('failed', 'No profile id.');
  try {
    const json = await httpJson(`http://localhost:35000/profile/cookie/${encodeURIComponent(id)}`, { headers: { Accept: 'application/json' } });
    if (json && typeof json.status === 'string' && /err|fail/i.test(json.status)) return cookieFail('failed', json.message);
    const list = json && (json['CookieData '] !== undefined ? json['CookieData '] : json.CookieData);
    return cookieResult(list === undefined ? [] : list);
  } catch (e) {
    return classifyCookieError(e);
  }
}

// Kameleo - local API. The profile must be stopped (409 otherwise). Session cookies are not included.
async function fetchKameleoCookies(token, raw) {
  try {
    const json = await httpJson(`http://localhost:5050/profiles/${encodeURIComponent(sourceIdOf(raw))}/cookies`, { headers: { Accept: 'application/json' } });
    return cookieResult(json);
  } catch (e) {
    if (e && e.status === 409) return cookieFail('profileRunning');
    return classifyCookieError(e);
  }
}

// Undetectable.io - local API. The profile must be stopped; running gives "Unable to init cookies storage".
async function fetchUndetectableCookies(token, raw) {
  try {
    const json = await httpJson(`${UNDETECTABLE_BASE}/profile/cookies/${encodeURIComponent(sourceIdOf(raw))}`, { headers: { Accept: 'application/json' } });
    const data = undetectableUnwrap(json);
    if (json && typeof json === 'object' && !Array.isArray(json) && json.code !== undefined && Number(json.code) !== 0) {
      return /unable to init cookies storage/i.test(String(json.message || json.msg || '')) ? cookieFail('profileRunning') : cookieFail('failed', json.message || json.msg);
    }
    return cookieResult(data);
  } catch (e) {
    if (/unable to init cookies storage/i.test(String(e && e.message))) return cookieFail('profileRunning');
    return classifyCookieError(e, true);
  }
}

const COOKIE_FETCHERS = {
  incogniton: fetchIncognitonCookies,
  kameleo: fetchKameleoCookies,
  undetectable: fetchUndetectableCookies,
  dolphin: fetchDolphinCookies,
  gologin: fetchGoLoginCookies,
  multilogin: fetchMultiloginCookies,
  adspower: fetchAdsPowerCookies,
  ixbrowser: fetchIxBrowserCookies
};

// Platforms whose cookies can be read through an API.
function supportsCookies(platform) { return Boolean(COOKIE_FETCHERS[platform]); }

async function fetchProfileCookies(platform, token, raw) {
  const fn = COOKIE_FETCHERS[platform];
  if (!fn) return cookieFail('noApi');
  try {
    return await fn(token, raw || {});
  } catch (e) {
    return cookieFail('failed', e && e.message);
  }
}

// Normalizer: raw platform profile -> Softglaze-shaped object.

// First defined/non-empty value across a list of dotted key paths.
function pick(obj, ...keys) {
  for (const key of keys) {
    const v = key.split('.').reduce((o, part) => (o == null ? undefined : o[part]), obj);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}


function normalizeOs(value) {
  const s = String(value || '').toLowerCase().trim();
  if (/darwin|^mac|osx|os x/.test(s)) return 'macOS';
  if (/^win/.test(s)) return 'Windows';
  if (/android/.test(s)) return 'Android';
  if (/^lin/.test(s)) return 'Linux';
  return undefined;
}

// Text from a value that may be a string or an object like { content: '...' }.
function textOf(v) {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'object') {
    const inner = v.content !== undefined ? v.content : (v.value !== undefined ? v.value : undefined);
    return typeof inner === 'string' && inner.trim() ? inner : undefined;
  }
  const s = String(v);
  return s.trim() ? s : undefined;
}

// Proxy types we can carry over. Anything else is reported, never guessed as HTTP.
const PROXY_TYPE_MAP = { http: 'HTTP', https: 'HTTP', socks5: 'SOCKS5', socks5h: 'SOCKS5' };
const NO_PROXY_TYPES = new Set(['', 'none', 'direct', 'no_proxy', 'noproxy', 'no proxy', 'off']);

function proxyNotice(type) {
  const t = String(type || '').toLowerCase();
  if (t === 'gologin') return "This profile uses GoLogin's built-in proxy, which cannot be moved, so no proxy was set.";
  if (t === 'tor') return 'This profile uses a Tor proxy, which cannot be moved, so no proxy was set.';
  return `The proxy type "${t}" is not supported, so no proxy was set.`;
}

// Each platform nests proxy data differently. Returns { proxyRaw, proxyType, notice }:
// proxyRaw is the host:port:user:pass string (or null) and notice explains a proxy that was left out.
// "TYPE://host:port:login:pass" (Undetectable's format) or "host:port" (Incogniton's proxy_url): the optional
// scheme is the type, the rest splits on ":" (the password may hold colons).
function splitProxyString(value) {
  const text = String(value || '').trim();
  if (!text) return {};
  const m = text.match(/^([a-z0-9]+):\/\/(.*)$/i);
  const rest = m ? m[2] : text;
  const parts = rest.split(':');
  return { type: m ? m[1] : undefined, host: parts[0] || undefined, port: parts[1] || undefined, username: parts[2] || undefined, password: parts.length > 3 ? parts.slice(3).join(':') : undefined };
}

function normalizeProxy(platform, raw) {
  let p = null;
  if (platform === 'adspower') {
    const c = raw.user_proxy_config || raw.proxy || {};
    const soft = String(c.proxy_soft || '').toLowerCase();
    p = { type: soft === 'no_proxy' ? 'none' : (c.proxy_type || ''), host: c.proxy_host, port: c.proxy_port, username: c.proxy_user, password: c.proxy_password };
    if (!p.host && soft && soft !== 'no_proxy') {
      return { proxyRaw: null, proxyType: null, notice: 'This profile uses a saved proxy from the AdsPower proxy list, which cannot be read, so no proxy was set.' };
    }
  } else if (platform === 'ixbrowser') {
    const c = raw.proxy_config || raw;
    p = { type: c.proxy_type || c.proxy_mode, host: c.proxy_ip || c.proxy_host, port: c.proxy_port, username: c.proxy_user, password: c.proxy_password };
  } else if (platform === 'multilogin') {
    const c = (raw.parameters && raw.parameters.proxy) || raw.proxy || {};
    p = { type: c.type || c.protocol || c.proxy_type || c.mode, host: c.host || c.address || c.ip, port: c.port, username: c.username || c.login || c.user, password: c.password || c.pass };
  } else if (platform === 'morelogin') {
    const c = raw.proxy || {};
    p = { type: c.proxyIp ? c.proxyType : '', host: c.proxyIp, port: c.proxyPort, username: c.username, password: c.password };
  } else if (platform === 'kameleo') {
    const c = raw.proxy || {};
    const x = c.extra || {};
    p = { type: c.value, host: x.host, port: x.port, username: x.id, password: x.secret };
  } else if (platform === 'incogniton') {
    const c = raw.Proxy || {};
    const parsed = splitProxyString(c.proxy_url);
    const ct = String(c.connection_type || '').toLowerCase();
    let type = parsed.type || '';
    if (!parsed.host) type = 'none'; // no proxy address: no proxy, whatever the connection type says
    else if (/socks5/.test(ct)) type = 'socks5';
    else if (/socks4/.test(ct)) type = 'socks4';
    else if (/https?/.test(ct)) type = 'http';
    else if (ct && !/direct|no ?proxy|none/.test(ct) && !type) type = ct;
    p = { type, host: parsed.host, port: parsed.port, username: c.proxy_username || parsed.username, password: c.proxy_password || parsed.password };
  } else if (platform === 'undetectable') {
    const c = raw.proxy;
    if (typeof c === 'string') {
      const parsed = splitProxyString(c);
      p = { type: parsed.type, host: parsed.host, port: parsed.port, username: parsed.username, password: parsed.password };
    } else {
      const o = c || {};
      p = { type: o.type || o.mode, host: o.host, port: o.port, username: o.username || o.login, password: o.password };
    }
  } else {
    const c = raw.proxy || {};
    p = { type: c.type || c.mode, host: c.host, port: c.port, username: c.username || c.login, password: c.password };
  }
  const t = String(p.type || '').toLowerCase().trim();
  if (NO_PROXY_TYPES.has(t) && !p.host) return { proxyRaw: null, proxyType: null, notice: null };
  if (t && !PROXY_TYPE_MAP[t] && !NO_PROXY_TYPES.has(t)) {
    return { proxyRaw: null, proxyType: null, notice: proxyNotice(t) };
  }
  if (!p.host) return { proxyRaw: null, proxyType: null, notice: null };
  if (!p.port) {
    return { proxyRaw: null, proxyType: null, notice: 'The proxy details were incomplete (no port), so no proxy was set.' };
  }
  const proxyType = PROXY_TYPE_MAP[t] || 'HTTP'; // no type given at all: plain HTTP
  const proxyRaw = [p.host, p.port, p.username || '', p.password || ''].join(':');
  return { proxyRaw, proxyType, notice: null };
}

function normalizeProfile(platform, raw) {
  const name = pick(raw, 'name', 'title', 'envName', 'general_profile_information.profile_name', 'profile_name', 'profileName') || 'Imported Profile';
  // AdsPower "platform" is the account website, not an operating system, so it is never read as one.
  const osKeys = ['os', 'os_type', 'osName', 'os_name', 'fingerprint.os', 'browser_fingerprint.os', 'general_profile_information.simulated_operating_system', 'simulated_operating_system'];
  if (platform === 'kameleo') osKeys.unshift('os.family'); // os is an object there
  if (platform === 'dolphin') osKeys.unshift('platform');
  if (platform === 'adspower') osKeys.length = 0;
  const os = normalizeOs(pick(raw, ...osKeys));

  let userAgent;
  const ua = raw.useragent;
  if (ua && typeof ua === 'object') {
    const mode = String(ua.mode || '').toLowerCase();
    if (mode !== 'default' && mode !== 'auto') userAgent = textOf(ua.value);
  } else {
    userAgent = pick(raw, 'useragent', 'userAgent', 'user_agent', 'navigator.userAgent', 'navigator.user_agent',
      'parameters.fingerprint.navigator.user_agent', 'fingerprint.userAgent', 'fingerprint.user_agent', 'Navigator.user_agent', 'browser_fingerprint.ua');
  }

  const proxy = normalizeProxy(platform, raw);
  const notes = textOf(pick(raw, 'notes', 'note', 'remark', 'description', 'envRemark', 'general_profile_information.profile_notes', 'profile_notes')) || `Migrated from ${(getPlatform(platform) || {}).label || platform}`;
  const tagsRaw = pick(raw, 'tags', 'tagInfos', 'tag');
  const tags = Array.isArray(tagsRaw)
    ? tagsRaw.map((t) => (typeof t === 'string' ? t : (t && (t.name || t.title || t.tagName)))).filter(Boolean)
    : [];
  const notices = [...(Array.isArray(raw._notices) ? raw._notices : [])];
  if (proxy.notice) notices.push(proxy.notice);

  return {
    title: String(name).slice(0, 120),
    notes: String(notes).slice(0, 500),
    os: os || undefined,
    userAgent: userAgent ? String(userAgent).trim() : undefined,
    proxyRaw: proxy.proxyRaw,
    proxyType: proxy.proxyType,
    tags,
    notices,
    sourceId: sourceIdOf(raw)
  };
}

module.exports = { PLATFORMS, isValidPlatform, getPlatform, fetchProfiles, normalizeProfile, fetchProfileCookies, supportsCookies, _config: config };
