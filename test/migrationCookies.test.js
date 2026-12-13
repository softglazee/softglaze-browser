'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const svc = require('../src/main/migrationService');
const { normalizeCookies, normalizeSameSite } = require('../src/main/migrationCookies');

svc._config.adsPowerPaceMs = 0;
svc._config.retryDelayMs = 0;

function mockFetch(routes) {
  const calls = [];
  global.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
    const r = routes(String(url), init, calls);
    if (r instanceof Error) throw r;
    const status = r.status || 200;
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(r.body === undefined ? null : r.body) };
  };
  return calls;
}
const realFetch = global.fetch;
test.afterEach(() => { global.fetch = realFetch; });

// ---------- conversion ----------
test('cookie conversion: expirationDate, expires, milliseconds and session cookies', () => {
  const { cookies } = normalizeCookies([
    { name: 'a', value: '1', domain: '.x.com', path: '/', expirationDate: 1900000000.5 },
    { name: 'b', value: '2', domain: '.x.com', expires: 1900000000 },
    { name: 'c', value: '3', domain: '.x.com', expirationDate: 1900000000000 },
    { name: 'd', value: '4', domain: '.x.com', session: true, expirationDate: 1900000000 },
    { name: 'e', value: '5', domain: '.x.com' }
  ]);
  assert.equal(cookies[0].expires, 1900000000);
  assert.equal(cookies[1].expires, 1900000000);
  assert.equal(cookies[2].expires, 1900000000);
  assert.equal(cookies[3].expires, undefined);
  assert.equal(cookies[4].expires, undefined);
  assert.equal(cookies[4].path, '/');
});

test('cookie conversion: sameSite spellings map to Strict, Lax, None or are left out', () => {
  assert.equal(normalizeSameSite('no_restriction'), 'None');
  assert.equal(normalizeSameSite('lax'), 'Lax');
  assert.equal(normalizeSameSite('Strict'), 'Strict');
  assert.equal(normalizeSameSite('unspecified'), undefined);
  assert.equal(normalizeSameSite(null), undefined);
});

test('cookie conversion: hostOnly decides the leading dot, a url can stand in for the domain, bad items are counted', () => {
  const { cookies, skipped } = normalizeCookies([
    { name: 'h', value: '1', domain: '.a.com', hostOnly: true },
    { name: 'd', value: '1', domain: 'b.com', hostOnly: false },
    { name: 'u', value: '1', url: 'https://c.com/x' },
    { name: 'nodomain', value: '1' },
    { value: 'noname', domain: 'x.com' }
  ]);
  assert.deepEqual(cookies.map((c) => c.domain), ['a.com', '.b.com', 'c.com']);
  assert.equal(skipped, 2);
});

test('cookie conversion: JSON strings and wrapper objects are unwrapped', () => {
  const one = [{ name: 'a', value: '1', domain: 'x.com' }];
  assert.equal(normalizeCookies(JSON.stringify(one)).cookies.length, 1);
  assert.equal(normalizeCookies({ cookies: one }).cookies.length, 1);
  assert.equal(normalizeCookies({ data: one }).cookies.length, 1);
  assert.equal(normalizeCookies('').cookies.length, 0);
  assert.equal(normalizeCookies(null).cookies.length, 0);
  assert.throws(() => normalizeCookies('not json'));
});

// ---------- per platform ----------
test('dolphin: cloud export with the profile id, Bearer token, converts the documented fields', async () => {
  const calls = mockFetch(() => ({ body: { success: true, cookies: [
    { name: 'sid', value: 'abc', domain: '.site.com', path: '/', expirationDate: 1900000000, hostOnly: false, session: false, httpOnly: true, secure: true, sameSite: 'no_restriction' }
  ] } }));
  const r = await svc.fetchProfileCookies('dolphin', 'TOK', { id: 123 });
  assert.equal(r.ok, true);
  assert.equal(calls[0].url, 'https://darkwing.dolphin-anty-api.com/api/v1/cookies/export');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.Authorization, 'Bearer TOK');
  assert.deepEqual(calls[0].body, { browserProfileId: 123, browserProfilePassword: null });
  assert.deepEqual(r.cookies[0], { name: 'sid', value: 'abc', domain: '.site.com', path: '/', secure: true, httpOnly: true, sameSite: 'None', expires: 1900000000 });
});

test('dolphin: 402 means free plan, 400 means cloud sync is off, password protected profiles are skipped without a call', async () => {
  mockFetch(() => ({ status: 402, body: { message: 'Payment required' } }));
  assert.equal((await svc.fetchProfileCookies('dolphin', 't', { id: 1 })).reason, 'freePlan');
  mockFetch(() => ({ status: 400, body: { message: 'Cloud sync' } }));
  assert.equal((await svc.fetchProfileCookies('dolphin', 't', { id: 1 })).reason, 'notSynced');
  const calls = mockFetch(() => ({ body: {} }));
  assert.equal((await svc.fetchProfileCookies('dolphin', 't', { id: 1, requirePassword: true })).reason, 'passwordProtected');
  assert.equal(calls.length, 0);
});

test('dolphin: an empty cookie list is ok with zero cookies', async () => {
  mockFetch(() => ({ body: { success: true, cookies: [] } }));
  const r = await svc.fetchProfileCookies('dolphin', 't', { id: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.cookies.length, 0);
});

test('gologin: GET /browser/{id}/cookies with Bearer, array reply', async () => {
  const calls = mockFetch(() => ({ body: [{ url: 'https://x.com', domain: '.x.com', name: 'n', value: 'v', hostOnly: false, path: '/', secure: true, sameSite: 'lax', httpOnly: false, session: false, expirationDate: 1900000000.25 }] }));
  const r = await svc.fetchProfileCookies('gologin', 'TOK', { id: 'abc123' });
  assert.equal(calls[0].url, 'https://api.gologin.com/browser/abc123/cookies');
  assert.equal(calls[0].headers.Authorization, 'Bearer TOK');
  assert.equal(r.cookies[0].sameSite, 'Lax');
  assert.equal(r.cookies[0].expires, 1900000000);
});

test('multilogin: launcher export parses the escaped JSON string; no app running is reported', async () => {
  const inner = JSON.stringify([{ name: 'a', value: '1', domain: '.m.com', path: '/' }]);
  const calls = mockFetch(() => ({ body: { data: { cookies: inner } } }));
  const r = await svc.fetchProfileCookies('multilogin', 'TOK', { id: 'p1', folder_id: 'f1' });
  assert.equal(calls[0].url, 'https://launcher.mlx.yt:45001/api/v1/cookies/export');
  assert.deepEqual(calls[0].body, { profile_id: 'p1', folder_id: 'f1' });
  assert.equal(r.cookies.length, 1);

  mockFetch(() => new TypeError('fetch failed'));
  assert.equal((await svc.fetchProfileCookies('multilogin', 't', { id: 'p1', folder_id: 'f1' })).reason, 'appNotRunning');

  const none = mockFetch(() => ({ body: {} }));
  assert.equal((await svc.fetchProfileCookies('multilogin', 't', { id: 'p1' })).reason, 'failed');
  assert.equal(none.length, 0);

  mockFetch(() => ({ status: 500, body: { message: 'profile is running' } }));
  const bad = await svc.fetchProfileCookies('multilogin', 't', { id: 'p1', folder_id: 'f1' });
  assert.equal(bad.reason, 'failedStopped');
  assert.match(bad.detail, /running/);
});

test('adspower: v2 cookies endpoint, profile_id, Bearer, cookies come back as a JSON string', async () => {
  const calls = mockFetch(() => ({ body: { code: 0, msg: 'success', data: { cookies: JSON.stringify([{ name: 'a', value: '1', domain: '.ads.com', path: '/', httpOnly: true, secure: true, session: false, expires: 1900000000, sameSite: 'unspecified' }]) } } }));
  const r = await svc.fetchProfileCookies('adspower', 'KEY', { profile_id: 'k1abc' });
  assert.equal(calls[0].url, 'http://local.adspower.net:50325/api/v2/browser-profile/cookies?profile_id=k1abc');
  assert.equal(calls[0].headers.Authorization, 'Bearer KEY');
  assert.equal(r.cookies[0].expires, 1900000000);
  assert.equal(r.cookies[0].sameSite, undefined);
});

test('adspower: an API error code becomes a reason with the message', async () => {
  mockFetch(() => ({ body: { code: -1, msg: 'user_id is not open' } }));
  const r = await svc.fetchProfileCookies('adspower', 'KEY', { user_id: 'u1' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'failed');
  assert.match(r.detail, /not open/);
});

test('ixbrowser: POST profile-get-cookies, reads an array, a string or a wrapper; error envelope is a reason', async () => {
  const c = [{ name: 'a', value: '1', domain: 'ix.com' }];
  const calls = mockFetch(() => ({ body: { error: { code: 0, message: 'success' }, data: c } }));
  assert.equal((await svc.fetchProfileCookies('ixbrowser', '', { profile_id: 7 })).cookies.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:53200/api/v2/profile-get-cookies');
  assert.deepEqual(calls[0].body, { profile_id: 7 });
  assert.equal(calls[0].headers['X-Api-Key'], undefined);
  mockFetch(() => ({ body: { error: { code: 0 }, data: JSON.stringify(c) } }));
  assert.equal((await svc.fetchProfileCookies('ixbrowser', '', { profile_id: 7 })).cookies.length, 1);
  mockFetch(() => ({ body: { error: { code: 1007, message: 'profile is open' }, data: null } }));
  assert.equal((await svc.fetchProfileCookies('ixbrowser', '', { profile_id: 7 })).reason, 'failed');
  mockFetch(() => ({ body: { error: { code: 0 }, data: [{ weird: 1 }] } }));
  assert.equal((await svc.fetchProfileCookies('ixbrowser', '', { profile_id: 7 })).reason, 'failed');
});

test('401 and 429 are reported with their own reasons; unknown platform has no cookie API', async () => {
  mockFetch(() => ({ status: 401, body: {} }));
  assert.equal((await svc.fetchProfileCookies('gologin', 't', { id: 'a' })).reason, 'notAllowed');
  mockFetch(() => ({ status: 429, body: {} }));
  assert.equal((await svc.fetchProfileCookies('gologin', 't', { id: 'a' })).reason, 'busy');
  assert.equal((await svc.fetchProfileCookies('nope', 't', {})).reason, 'noApi');
  assert.equal(svc.supportsCookies('dolphin'), true);
  assert.equal(svc.supportsCookies('nope'), false);
});

// ---------- strings ----------
const LOCALES = path.join(__dirname, '..', 'src', 'renderer', 'i18n', 'locales');
const reasons = ['done', 'none', 'summary', 'noApi', 'freePlan', 'notSynced', 'appNotRunning', 'failedStopped', 'failed', 'notAllowed', 'busy', 'passwordProtected', 'writeFailed'];
test('every cookie reason has a message in every language, with the same placeholders', () => {
  const en = JSON.parse(fs.readFileSync(path.join(LOCALES, 'en', 'main.json'), 'utf8')).migration.cookies;
  const ph = (s) => (s.match(/\{\{\w+\}\}/g) || []).sort().join();
  for (const lang of fs.readdirSync(LOCALES)) {
    const j = JSON.parse(fs.readFileSync(path.join(LOCALES, lang, 'main.json'), 'utf8')).migration.cookies;
    for (const k of reasons) {
      assert.equal(typeof j[k], 'string', `${lang}.${k}`);
      assert.equal(ph(j[k]), ph(en[k]), `${lang}.${k} placeholders`);
      if (lang !== 'en') assert.notEqual(j[k], en[k], `${lang}.${k} is translated`);
    }
  }
});

test('every reason the cookie fetchers can return has a message', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'migrationService.js'), 'utf8');
  const used = new Set([...src.matchAll(/cookieFail\('(\w+)'/g)].map((m) => m[1]));
  for (const m of src.matchAll(/return cookieFail\(stoppedHint \? '(\w+)' : '(\w+)'/g)) { used.add(m[1]); used.add(m[2]); }
  const en = JSON.parse(fs.readFileSync(path.join(LOCALES, 'en', 'main.json'), 'utf8')).migration.cookies;
  for (const r of used) assert.equal(typeof en[r], 'string', `reason ${r}`);
});

test('migration wiring: cookies go through the shared profile cookie writer and the toggle is sent', () => {
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipcHandlers.js'), 'utf8');
  assert.match(ipc, /async function writeCookiesToProfile\(/);
  assert.match(ipc, /result = await writeCookiesToProfile\(id, parsed\)|const result = await writeCookiesToProfile\(id, parsed\)/);
  assert.match(ipc, /transferMigratedCookies\(platform, label, token, raw, created\.profile\.id\)/);
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'components', 'MigrationSettings.jsx'), 'utf8');
  assert.match(ui, /startTransfer\(\{ platform: platformId, token: token\.trim\(\), includeCookies \}\)/);
});
