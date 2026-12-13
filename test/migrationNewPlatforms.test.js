'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const svc = require('../src/main/migrationService');

svc._config.adsPowerPaceMs = 0;
svc._config.retryDelayMs = 0;
svc._config.octoPaceMs = 0;
svc._config.octoMaxWaitMs = 0;

// routes: (url, init, calls) -> { status, body, headers } | Error
function mockFetch(routes) {
  const calls = [];
  global.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
    const r = routes(String(url), init, calls);
    if (r instanceof Error) throw r;
    const status = r.status || 200;
    const headers = r.headers || {};
    return { ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[String(k).toLowerCase()] ?? null }, text: async () => JSON.stringify(r.body === undefined ? null : r.body) };
  };
  return calls;
}
const realFetch = global.fetch;
test.afterEach(() => { global.fetch = realFetch; svc._config.octoRequestBudget = 450; });

// ---------- registry ----------
test('the five new platforms are registered; local ones take no key', () => {
  for (const id of ['morelogin', 'octo', 'incogniton', 'kameleo', 'undetectable']) assert.ok(svc.isValidPlatform(id), id);
  assert.equal(svc.getPlatform('octo').tokenOptional, undefined);
  for (const id of ['morelogin', 'incogniton', 'kameleo', 'undetectable']) assert.equal(svc.getPlatform(id).tokenOptional, true, id);
});

// ---------- MoreLogin ----------
const mlItem = (i) => ({ id: String(1000 + i), envName: 'ML' + i, envRemark: 'remark ' + i, groupId: '0', groupName: 'g',
  tagInfos: [{ id: '1', tagColor: 'red', tagName: 'vip' }], proxyId: '5',
  proxy: { id: '5', proxyName: 'p', proxyType: 'socks5', proxyIp: '9.9.9.9', proxyPort: '1080', username: 'u', password: 'p' } });

test('morelogin: POST /api/env/page with paging, optional token without Bearer, maps name, notes, tags, proxy', async () => {
  const calls = mockFetch((url, init, c) => {
    const page = JSON.parse(init.body).pageNo;
    const dataList = page === 1 ? Array.from({ length: 100 }, (_, i) => mlItem(i)) : [mlItem(100)];
    return { body: { code: 0, msg: 'success', data: { total: '101', current: String(page), pages: '2', dataList } } };
  });
  const raw = await svc.fetchProfiles('morelogin', 'TOK');
  assert.equal(raw.length, 101);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'http://127.0.0.1:40000/api/env/page');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, { pageNo: 1, pageSize: 100 });
  assert.equal(calls[0].headers.Authorization, 'TOK');
  const n = svc.normalizeProfile('morelogin', raw[0]);
  assert.equal(n.title, 'ML0');
  assert.equal(n.notes, 'remark 0');
  assert.deepEqual(n.tags, ['vip']);
  assert.equal(n.proxyRaw, '9.9.9.9:1080:u:p');
  assert.equal(n.proxyType, 'SOCKS5');
  assert.equal(n.sourceId, '1000');
});

test('morelogin: no token sends no header; an API error code is raised; no proxy IP means no proxy and no note', async () => {
  const calls = mockFetch(() => ({ body: { code: 0, data: { total: '1', dataList: [{ id: '1', envName: 'x', proxy: { proxyType: 'http', proxyIp: '' } }] } } }));
  const raw = await svc.fetchProfiles('morelogin', '');
  assert.equal(calls[0].headers.Authorization, undefined);
  const n = svc.normalizeProfile('morelogin', raw[0]);
  assert.equal(n.proxyRaw, null);
  assert.deepEqual(n.notices, []);
  mockFetch(() => ({ body: { code: 1001, msg: 'not logged in' } }));
  await assert.rejects(() => svc.fetchProfiles('morelogin', ''), /not logged in/);
});

// ---------- Octo ----------
const octoItem = (i) => ({ uuid: 'u' + i, title: 'O' + i, description: 'desc ' + i, tags: ['t1'],
  proxy: { uuid: 'p', type: 'socks5', host: '8.8.8.8', port: 1080, login: 'l', password: 'pw' } });
const octoDetail = (uuid) => ({ success: true, data: { uuid, title: 'x', fingerprint: { os: 'win', os_version: '11', user_agent: 'UA-' + uuid, screen: '1440x900 @1 SDR' } } });

test('octo: token header, zero-based pages of 100, fields requested, per-profile fingerprint for OS and user agent', async () => {
  const calls = mockFetch((url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/automation/profiles')) {
      const page = Number(u.searchParams.get('page'));
      const data = page === 0 ? Array.from({ length: 100 }, (_, i) => octoItem(i)) : [octoItem(100)];
      return { body: { success: true, msg: '', data, total_count: 101, page, code: 0 } };
    }
    return { body: octoDetail(u.pathname.split('/').pop()) };
  });
  svc._config.octoRequestBudget = 1000;
  const raw = await svc.fetchProfiles('octo', 'OCTO');
  assert.equal(raw.length, 101);
  assert.ok(calls.every((c) => c.headers['X-Octo-Api-Token'] === 'OCTO'));
  assert.ok(calls.every((c) => c.url.startsWith('https://app.octobrowser.net/api/v2/automation/')));
  const first = new URL(calls[0].url);
  assert.equal(first.searchParams.get('page_len'), '100');
  assert.equal(first.searchParams.get('page'), '0');
  assert.equal(first.searchParams.get('fields'), 'title,description,proxy,tags');
  assert.equal(calls.length, 2 + 101);
  const n = svc.normalizeProfile('octo', raw[3]);
  assert.equal(n.title, 'O3');
  assert.equal(n.notes, 'desc 3');
  assert.equal(n.os, 'Windows');
  assert.equal(n.userAgent, 'UA-u3');
  assert.equal(n.proxyRaw, '8.8.8.8:1080:l:pw');
  assert.equal(n.proxyType, 'SOCKS5');
  assert.deepEqual(n.tags, ['t1']);
  assert.equal(n.sourceId, 'u3');
});

test('octo: stays inside the request budget and says so on the profiles it could not read', async () => {
  const calls = mockFetch((url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/automation/profiles')) return { body: { success: true, data: [octoItem(1), octoItem(2), octoItem(3)], total_count: 3, page: 0 } };
    return { body: octoDetail(u.pathname.split('/').pop()) };
  });
  svc._config.octoRequestBudget = 3; // the list page plus two details
  const raw = await svc.fetchProfiles('octo', 't');
  assert.equal(calls.length, 3);
  const notes = raw.map((r) => svc.normalizeProfile('octo', r).notices.join(' '));
  assert.equal(notes[0], '');
  assert.equal(notes[1], '');
  assert.match(notes[2], /limits requests per hour/);
  assert.equal(svc.normalizeProfile('octo', raw[2]).userAgent, undefined);
});

test('octo: a 429 waits and retries; a profile that keeps being limited stops further reads', async () => {
  let listCalls = 0;
  let detailCalls = 0;
  mockFetch((url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/automation/profiles')) {
      listCalls += 1;
      if (listCalls === 1) return { status: 429, headers: { 'retry-after': '1' }, body: { msg: 'slow down' } };
      return { body: { success: true, data: [octoItem(1), octoItem(2)], total_count: 2, page: 0 } };
    }
    detailCalls += 1;
    return { status: 429, headers: { 'retry-after': '1' }, body: { msg: 'slow down' } };
  });
  svc._config.octoRequestBudget = 1000;
  const raw = await svc.fetchProfiles('octo', 't');
  assert.equal(listCalls, 2, 'the list was retried once');
  assert.equal(raw.length, 2);
  assert.equal(detailCalls, 3, 'three tries on the first profile, none on the second');
  assert.match(svc.normalizeProfile('octo', raw[0]).notices.join(' '), /limiting requests/);
  assert.match(svc.normalizeProfile('octo', raw[1]).notices.join(' '), /limiting requests/);
});

test('octo: has no cookie API', () => {
  assert.equal(svc.supportsCookies('octo'), false);
  assert.equal(svc.supportsCookies('morelogin'), false);
});

// ---------- Incogniton ----------
const incoItem = (i, proxy) => ({
  profile_id: 'inc' + i, // TO CONFIRM against a live reply: the id key of a list item is not documented
  general_profile_information: { profile_name: 'I' + i, profile_notes: 'note ' + i, profile_group: 'g', simulated_operating_system: 'Windows', profile_browser_version: '120' },
  Navigator: { user_agent: 'UA-I' + i, platform: 'Win32', screen_resolution: '1920x1080', languages: 'en-US', hardware_concurrency: 8 },
  Timezone: { timezone_name: 'Europe/Berlin' },
  Proxy: proxy || { connection_type: 'SOCKS5', proxy_url: '123.123.123.123:4444', proxy_username: 'u', proxy_password: 'p', proxy_rotating: false }
});

test('incogniton: GET /profile/all, no auth, maps nested fields and splits proxy_url', async () => {
  const calls = mockFetch(() => ({ body: { profileData: [incoItem(1), incoItem(2, { connection_type: 'Without Proxy', proxy_url: '' })], status: 'ok' } }));
  const raw = await svc.fetchProfiles('incogniton', 'ignored');
  assert.equal(calls[0].url, 'http://localhost:35000/profile/all');
  assert.equal(calls[0].headers.Authorization, undefined);
  const n = svc.normalizeProfile('incogniton', raw[0]);
  assert.equal(n.title, 'I1');
  assert.equal(n.notes, 'note 1');
  assert.equal(n.os, 'Windows');
  assert.equal(n.userAgent, 'UA-I1');
  assert.equal(n.proxyRaw, '123.123.123.123:4444:u:p');
  assert.equal(n.proxyType, 'SOCKS5');
  const direct = svc.normalizeProfile('incogniton', raw[1]);
  assert.equal(direct.proxyRaw, null);
  assert.deepEqual(direct.notices, []);
});

test('incogniton: socks4 is reported, an error status is raised', async () => {
  const n = svc.normalizeProfile('incogniton', incoItem(1, { connection_type: 'SOCKS4', proxy_url: '1.1.1.1:80' }));
  assert.equal(n.proxyRaw, null);
  assert.match(n.notices.join(' '), /"socks4" is not supported/);
  mockFetch(() => ({ body: { status: 'error', message: 'app is busy' } }));
  await assert.rejects(() => svc.fetchProfiles('incogniton'), /app is busy/);
});

test('incogniton cookies: the key has a trailing space', async () => {
  const calls = mockFetch(() => ({ body: { 'CookieData ': [{ path: '/', session: false, domain: '.i.com', hostOnly: false, sameSite: 'no_restriction', name: 'a', httpOnly: true, secure: true, value: 'v', expirationDate: 1900000000 }], message: 'ok', status: 'ok' } }));
  const r = await svc.fetchProfileCookies('incogniton', '', incoItem(1));
  assert.equal(calls[0].url, 'http://localhost:35000/profile/cookie/inc1');
  assert.equal(r.cookies.length, 1);
  assert.equal(r.cookies[0].sameSite, 'None');
  assert.equal((await svc.fetchProfileCookies('incogniton', '', { general_profile_information: {} })).ok, false);
  mockFetch(() => new TypeError('fetch failed'));
  assert.equal((await svc.fetchProfileCookies('incogniton', '', incoItem(1))).reason, 'appNotRunning');
});

// ---------- Kameleo ----------
const kameleoPreview = (i, proxy) => ({ id: 'k' + i, name: 'K' + i, tags: ['x', 'y'], createdAt: '2026-01-01T00:00:00Z', status: 'stopped', language: 'en-US',
  device: { type: 'desktop', name: 'PC' }, os: { family: 'macos', version: '14', platform: 'MacIntel' }, browser: { product: 'chrome', major: 120, version: '120.0' },
  proxy: proxy || { value: 'http', extra: { host: '5.5.5.5', port: 8080, id: 'user', secret: 'pass' } } });
const kameleoFull = (id) => ({ id, name: 'x', notes: 'kameleo note', fingerprint: { userAgent: 'UA-' + id, os: {}, browser: {} } });

test('kameleo: GET /profiles then GET /profiles/{id}; os.family, extra.id and extra.secret are read', async () => {
  const calls = mockFetch((url) => {
    if (url === 'http://localhost:5050/profiles') return { body: [kameleoPreview(1), kameleoPreview(2, { value: 'none' })] };
    return { body: kameleoFull(url.split('/').pop()) };
  });
  const raw = await svc.fetchProfiles('kameleo', '');
  assert.equal(calls.length, 3);
  const n = svc.normalizeProfile('kameleo', raw[0]);
  assert.equal(n.title, 'K1');
  assert.equal(n.os, 'macOS');
  assert.equal(n.userAgent, 'UA-k1');
  assert.equal(n.notes, 'kameleo note');
  assert.equal(n.proxyRaw, '5.5.5.5:8080:user:pass');
  assert.equal(n.proxyType, 'HTTP');
  assert.deepEqual(n.tags, ['x', 'y']);
  const direct = svc.normalizeProfile('kameleo', raw[1]);
  assert.equal(direct.proxyRaw, null);
  assert.deepEqual(direct.notices, []);
});

test('kameleo: ssh proxy is reported; a failed detail read keeps the profile with a note', async () => {
  mockFetch((url) => (url.endsWith('/profiles') ? { body: [kameleoPreview(1, { value: 'ssh', extra: { host: 'h', port: 22, id: 'u', secret: 's' } })] } : { status: 500, body: { message: 'boom' } }));
  const raw = await svc.fetchProfiles('kameleo', '');
  const n = svc.normalizeProfile('kameleo', raw[0]);
  assert.equal(n.proxyRaw, null);
  assert.ok(n.notices.length >= 2);
});

test('kameleo cookies: GET /profiles/{id}/cookies, 409 means the profile is running', async () => {
  const calls = mockFetch(() => ({ body: [{ domain: '.k.com', hostOnly: false, httpOnly: true, name: 'a', path: '/', sameSite: 'lax', secure: true, value: 'v', expirationDate: 1900000000, storeId: '0' }] }));
  const r = await svc.fetchProfileCookies('kameleo', '', { id: 'k1' });
  assert.equal(calls[0].url, 'http://localhost:5050/profiles/k1/cookies');
  assert.equal(r.cookies[0].sameSite, 'Lax');
  mockFetch(() => ({ status: 409, body: { message: 'running' } }));
  assert.equal((await svc.fetchProfileCookies('kameleo', '', { id: 'k1' })).reason, 'profileRunning');
});

// ---------- Undetectable.io ----------
test('undetectable: /list as an array or as an object keyed by id, completed with getinfo, proxy string parsed', async () => {
  const calls = mockFetch((url) => {
    if (url.endsWith('/list')) return { body: { code: 0, status: 'success', data: { abc1: { name: 'U1' }, abc2: { name: 'U2' } } } };
    if (url.endsWith('/getinfo/abc1')) return { body: { code: 0, data: { name: 'U1', notes: 'un', proxy: 'socks5://7.7.7.7:2333:user:pa:ss', os_name: 'Windows', tags: ['z'] } } };
    return { body: { code: 0, data: { name: 'U2', proxy: '' } } };
  });
  const raw = await svc.fetchProfiles('undetectable', '');
  assert.equal(calls[0].url, 'http://127.0.0.1:25325/list');
  assert.equal(raw.length, 2);
  const n = svc.normalizeProfile('undetectable', raw[0]);
  assert.equal(n.title, 'U1');
  assert.equal(n.notes, 'un');
  assert.equal(n.os, 'Windows');
  assert.equal(n.proxyRaw, '7.7.7.7:2333:user:pa:ss');
  assert.equal(n.proxyType, 'SOCKS5');
  assert.deepEqual(n.tags, ['z']);
  assert.equal(n.sourceId, 'abc1');
  assert.equal(svc.normalizeProfile('undetectable', raw[1]).proxyRaw, null);

  mockFetch((url) => (url.endsWith('/list') ? { body: [{ id: 5, name: 'A' }] } : { body: { name: 'A' } }));
  const arr = await svc.fetchProfiles('undetectable', '');
  assert.equal(svc.normalizeProfile('undetectable', arr[0]).sourceId, 5);
});

test('undetectable cookies: GET /profile/cookies/{id}; the running-profile error is recognised', async () => {
  const calls = mockFetch(() => ({ body: { code: 0, data: [{ name: 'a', value: '1', domain: '.u.com', path: '/' }] } }));
  const r = await svc.fetchProfileCookies('undetectable', '', { id: 'abc1' });
  assert.equal(calls[0].url, 'http://127.0.0.1:25325/profile/cookies/abc1');
  assert.equal(r.cookies.length, 1);
  mockFetch(() => ({ body: { code: 1, message: 'Unable to init cookies storage' } }));
  assert.equal((await svc.fetchProfileCookies('undetectable', '', { id: 'abc1' })).reason, 'profileRunning');
  mockFetch(() => ({ status: 500, body: { message: 'Unable to init cookies storage' } }));
  assert.equal((await svc.fetchProfileCookies('undetectable', '', { id: 'abc1' })).reason, 'profileRunning');
});

// ---------- strings and wiring ----------
const LOCALES = path.join(__dirname, '..', 'src', 'renderer', 'i18n', 'locales');
test('every new platform has a translated key hint in every language, and the footnote covers all local platforms', () => {
  const en = JSON.parse(fs.readFileSync(path.join(LOCALES, 'en', 'cmpSettingsA.json'), 'utf8')).migration;
  for (const lang of fs.readdirSync(LOCALES)) {
    const m = JSON.parse(fs.readFileSync(path.join(LOCALES, lang, 'cmpSettingsA.json'), 'utf8')).migration;
    for (const id of ['morelogin', 'octo', 'incogniton', 'kameleo', 'undetectable']) {
      assert.equal(typeof m.platforms[id].placeholder, 'string', `${lang}.${id}`);
      if (lang !== 'en') assert.notEqual(m.platforms[id].placeholder, en.platforms[id].placeholder, `${lang}.${id} is translated`);
    }
    assert.ok(!/ixBrowser|AdsPower/.test(m.tokenFootnote), `${lang} footnote does not list a subset of the local platforms`);
    const main = JSON.parse(fs.readFileSync(path.join(LOCALES, lang, 'main.json'), 'utf8')).migration.cookies;
    assert.equal(typeof main.profileRunning, 'string', `${lang} profileRunning`);
    if (lang !== 'en') assert.notEqual(main.profileRunning, JSON.parse(fs.readFileSync(path.join(LOCALES, 'en', 'main.json'), 'utf8')).migration.cookies.profileRunning);
  }
});

test('the platform list in the settings page matches the service, including which ones need no key', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'components', 'MigrationSettings.jsx'), 'utf8');
  for (const p of svc.PLATFORMS) {
    const line = ui.split(/\r?\n/).find((l) => l.includes(`id: '${p.id}'`));
    assert.ok(line, `UI lists ${p.id}`);
    assert.equal(/tokenOptional: true/.test(line), Boolean(p.tokenOptional), `${p.id} tokenOptional`);
  }
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipcHandlers.js'), 'utf8');
  assert.match(ipc, /getPlatform\(platform\) \|\| \{\}\)\.tokenOptional/);
});
