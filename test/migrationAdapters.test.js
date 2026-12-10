'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../src/main/migrationService');

svc._config.adsPowerPaceMs = 0;
svc._config.retryDelayMs = 0;

// Mock the HTTP layer: routes is a function (url, init) -> { status, body } and calls are recorded.
function mockFetch(routes) {
  const calls = [];
  global.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
    const r = routes(String(url), init, calls);
    const status = r.status || 200;
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(r.body === undefined ? null : r.body) };
  };
  return calls;
}
const realFetch = global.fetch;
test.afterEach(() => { global.fetch = realFetch; });

// ---------- Dolphin ----------
const dolphinItem = (id) => ({ id, name: `D${id}`, platform: 'windows', tags: ['a', 'b'],
  useragent: { mode: 'manual', value: 'UA-D' + id }, notes: { content: 'note ' + id, color: 'blue' },
  proxy: { id: 9, name: 'p', type: 'socks5', host: '1.2.3.4' } });
const dolphinDetail = (id) => ({ ...dolphinItem(id), proxy: { id: 9, type: 'socks5', host: '1.2.3.4', port: '1080', login: 'u', password: 'p' } });

test('dolphin: pages with next_page_url, fetches detail, maps fields and proxy', async () => {
  const calls = mockFetch((url) => {
    if (url === 'https://dolphin-anty-api.com/browser_profiles/list-cursor?limit=100') return { body: { data: [dolphinItem(1)], next_page_url: 'https://dolphin-anty-api.com/browser_profiles/list-cursor?limit=100&cursor=abc' } };
    if (url.endsWith('cursor=abc')) return { body: { data: [dolphinItem(2)], next_page_url: null } };
    const m = url.match(/browser_profiles\/(\d+)$/);
    if (m) return { body: dolphinDetail(Number(m[1])) };
    return { status: 404, body: {} };
  });
  const raw = await svc.fetchProfiles('dolphin', 'TOK');
  assert.equal(raw.length, 2);
  assert.ok(calls.every((c) => c.headers.Authorization === 'Bearer TOK'));
  assert.ok(calls.every((c) => c.url.startsWith('https://dolphin-anty-api.com/')));
  assert.ok(!calls.some((c) => /\/browser_profiles\?/.test(c.url)));
  const n = svc.normalizeProfile('dolphin', raw[0]);
  assert.equal(n.title, 'D1');
  assert.equal(n.notes, 'note 1');
  assert.equal(n.userAgent, 'UA-D1');
  assert.equal(n.os, 'Windows');
  assert.equal(n.proxyRaw, '1.2.3.4:1080:u:p');
  assert.equal(n.proxyType, 'SOCKS5');
  assert.deepEqual(n.tags, ['a', 'b']);
  assert.equal(n.sourceId, 1);
  assert.deepEqual(n.notices, []);
});

test('dolphin: list-cursor 404 gives a friendly error', async () => {
  mockFetch(() => ({ status: 404, body: { message: 'Cursor pagination is not enabled' } }));
  await assert.rejects(() => svc.fetchProfiles('dolphin', 't'), /Ask Dolphin\{anty\} support to enable/);
});

test('dolphin: refuses a next page link on another host', async () => {
  const calls = mockFetch(() => ({ body: { data: [dolphinItem(1)], next_page_url: 'https://evil.example/x' } }));
  await assert.rejects(() => svc.fetchProfiles('dolphin', 't'), /unexpected next page/);
  assert.ok(!calls.some((c) => c.url.includes('evil.example')));
});

test('dolphin: detail failure keeps the profile and adds a note; list-only proxy is not guessed', async () => {
  mockFetch((url) => (url.includes('list-cursor') ? { body: { data: [dolphinItem(5)], next_page_url: null } } : { status: 500, body: { message: 'boom' } }));
  const raw = await svc.fetchProfiles('dolphin', 't');
  const n = svc.normalizeProfile('dolphin', raw[0]);
  assert.equal(n.proxyRaw, null);
  assert.ok(n.notices.length >= 2);
});

test('dolphin: default user agent mode is ignored; socks4 and ssh are not transferred', () => {
  const base = { id: 1, name: 'x', useragent: { mode: 'default', value: 'stale' } };
  assert.equal(svc.normalizeProfile('dolphin', base).userAgent, undefined);
  for (const type of ['socks4', 'ssh']) {
    const n = svc.normalizeProfile('dolphin', { ...base, proxy: { type, host: 'h', port: 1, login: 'a', password: 'b' } });
    assert.equal(n.proxyRaw, null);
    assert.match(n.notices.join(' '), new RegExp(`"${type}" is not supported`));
  }
});

// ---------- GoLogin ----------
test('gologin: pages until allProfilesCount, reads navigator.userAgent and short os codes', async () => {
  const mk = (i, os) => ({ id: 'g' + i, name: 'G' + i, os, notes: 'n', tags: ['t'], navigator: { userAgent: 'UA-G' + i }, proxy: { mode: 'socks5', host: 'h', port: 1080, username: 'u', password: 'p' } });
  const calls = mockFetch((url) => {
    const page = Number(new URL(url).searchParams.get('page'));
    const items = page === 1 ? Array.from({ length: 30 }, (_, i) => mk(i, 'lin')) : page === 2 ? [mk(30, 'win'), mk(31, 'mac')] : [];
    return { body: { profiles: items, allProfilesCount: 32 } };
  });
  const raw = await svc.fetchProfiles('gologin', 'T');
  assert.equal(raw.length, 32);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers.Authorization, 'Bearer T');
  assert.equal(svc.normalizeProfile('gologin', raw[0]).os, 'Linux');
  assert.equal(svc.normalizeProfile('gologin', raw[30]).os, 'Windows');
  assert.equal(svc.normalizeProfile('gologin', raw[31]).os, 'macOS');
  const n = svc.normalizeProfile('gologin', raw[0]);
  assert.equal(n.userAgent, 'UA-G0');
  assert.equal(n.proxyType, 'SOCKS5');
  assert.equal(n.proxyRaw, 'h:1080:u:p');
});

test('gologin: built-in proxy mode is not transferred and says so; mode none is silent', () => {
  const a = svc.normalizeProfile('gologin', { id: 1, name: 'a', proxy: { mode: 'gologin', host: '', port: 0 } });
  assert.equal(a.proxyRaw, null);
  assert.match(a.notices[0], /built-in proxy/);
  const b = svc.normalizeProfile('gologin', { id: 2, name: 'b', proxy: { mode: 'none' } });
  assert.equal(b.proxyRaw, null);
  assert.deepEqual(b.notices, []);
  const c = svc.normalizeProfile('gologin', { id: 3, name: 'c', proxy: { mode: 'http', host: 'h', port: 8080 } });
  assert.equal(c.proxyType, 'HTTP');
  assert.equal(c.proxyRaw, 'h:8080::');
});

test('gologin: 401 gives a token message', async () => {
  mockFetch(() => ({ status: 401, body: { message: 'Unauthorized' } }));
  await assert.rejects(() => svc.fetchProfiles('gologin', 'bad'), /token was not accepted/);
});

// ---------- Multilogin ----------
test('multilogin: search with limit/offset, metas for proxy, os_type', async () => {
  const ids = Array.from({ length: 150 }, (_, i) => 'm' + i);
  const calls = mockFetch((url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/profile/search')) {
      return { body: { status: { http_code: 200 }, data: { total_count: 150, profiles: ids.slice(body.offset, body.offset + body.limit).map((id) => ({ id, name: 'N' + id })) } } };
    }
    if (url.endsWith('/profile/metas')) {
      return { body: { data: { profiles: body.ids.map((id) => ({ id, name: 'N' + id, os_type: 'macos', notes: 'nn', parameters: { proxy: { type: 'http', host: '5.5.5.5', port: 3128, username: 'u', password: 'p' } } })) } } };
    }
    return { status: 404, body: {} };
  });
  const raw = await svc.fetchProfiles('multilogin', 'AT');
  assert.equal(raw.length, 150);
  const search = calls.filter((c) => c.url.endsWith('/profile/search'));
  assert.deepEqual(search.map((c) => c.body.offset), [0, 100]);
  assert.equal(search[0].method, 'POST');
  assert.equal(search[0].body.limit, 100);
  assert.equal(calls.filter((c) => c.url.endsWith('/profile/metas')).length, 2);
  assert.ok(!calls.some((c) => c.url.endsWith('/profile/list')));
  const n = svc.normalizeProfile('multilogin', raw[0]);
  assert.equal(n.os, 'macOS');
  assert.equal(n.proxyRaw, '5.5.5.5:3128:u:p');
  assert.equal(n.proxyType, 'HTTP');
  assert.equal(n.notes, 'nn');
});

test('multilogin: profile without proxy parameters has no proxy and no note', () => {
  const n = svc.normalizeProfile('multilogin', { id: 'x', name: 'x', parameters: {} });
  assert.equal(n.proxyRaw, null);
  assert.deepEqual(n.notices, []);
});

// ---------- AdsPower ----------
test('adspower: Bearer header, v2 list, paging, profile_id, proxy config, no OS from platform', async () => {
  const mk = (i) => ({ profile_id: 'p' + i, name: 'A' + i, platform: 'facebook.com', remark: 'r', user_proxy_config: { proxy_soft: 'other', proxy_type: 'https', proxy_host: 'ph', proxy_port: '8000', proxy_user: 'u', proxy_password: 'p' } });
  const calls = mockFetch((url, init) => {
    const body = JSON.parse(init.body);
    const list = body.page === 1 ? Array.from({ length: 100 }, (_, i) => mk(i)) : [mk(100)];
    return { body: { code: 0, msg: 'success', data: { list, page: body.page, page_size: 100 } } };
  });
  const raw = await svc.fetchProfiles('adspower', 'KEY');
  assert.equal(raw.length, 101);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'POST');
  assert.match(calls[0].url, /\/api\/v2\/browser-profile\/list$/);
  assert.equal(calls[0].headers.Authorization, 'Bearer KEY');
  const n = svc.normalizeProfile('adspower', raw[0]);
  assert.equal(n.sourceId, 'p0');
  assert.equal(n.os, undefined);
  assert.equal(n.proxyType, 'HTTP');
  assert.equal(n.proxyRaw, 'ph:8000:u:p');
  assert.equal(n.notes, 'r');
});

test('adspower: waits between pages and reports API errors', async () => {
  svc._config.adsPowerPaceMs = 40;
  const stamps = [];
  mockFetch((url, init) => { stamps.push(Date.now()); const b = JSON.parse(init.body); return { body: { code: 0, data: { list: b.page === 1 ? Array.from({ length: 100 }, (_, i) => ({ profile_id: 'q' + i })) : [] } } }; });
  await svc.fetchProfiles('adspower', 'K');
  svc._config.adsPowerPaceMs = 0;
  assert.ok(stamps[1] - stamps[0] >= 35);
  mockFetch(() => ({ body: { code: -1, msg: 'Invalid key' } }));
  await assert.rejects(() => svc.fetchProfiles('adspower', 'K'), /Invalid key/);
});

test('adspower: no_proxy is silent; saved proxy without host is reported; user_id is the id', () => {
  const a = svc.normalizeProfile('adspower', { user_id: 'u1', name: 'a', user_proxy_config: { proxy_soft: 'no_proxy' } });
  assert.equal(a.proxyRaw, null);
  assert.deepEqual(a.notices, []);
  assert.equal(a.sourceId, 'u1');
  const b = svc.normalizeProfile('adspower', { profile_id: 'p', name: 'b', user_proxy_config: { proxy_soft: 'proxyid' } });
  assert.equal(b.proxyRaw, null);
  assert.match(b.notices[0], /saved proxy/);
});

// ---------- ixBrowser ----------
test('ixbrowser: no auth header without a key, envelope parsed, pages until total', async () => {
  const calls = mockFetch((url, init) => {
    const b = JSON.parse(init.body);
    const data = b.page === 1 ? [{ profile_id: 1, name: 'I1', note: 'hi', proxy_type: 'socks5', proxy_ip: '9.9.9.9', proxy_port: '1080', proxy_user: 'a', proxy_password: 'b' }] : [{ profile_id: 2, name: 'I2' }];
    return { body: { error: { code: 0, message: 'success' }, data: { total: 2, data } } };
  });
  const raw = await svc.fetchProfiles('ixbrowser', '');
  assert.equal(raw.length, 2);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers['X-Api-Key'], undefined);
  assert.equal(calls[0].url, 'http://127.0.0.1:53200/api/v2/profile-list');
  const n = svc.normalizeProfile('ixbrowser', raw[0]);
  assert.equal(n.sourceId, 1);
  assert.equal(n.proxyType, 'SOCKS5');
  assert.equal(n.proxyRaw, '9.9.9.9:1080:a:b');
  assert.equal(n.notes, 'hi');
  assert.equal(svc.normalizeProfile('ixbrowser', raw[1]).proxyRaw, null);
});

test('ixbrowser: sends the key only when given; error envelope becomes an error', async () => {
  const calls = mockFetch(() => ({ body: { error: { code: 0 }, data: { total: 0, data: [] } } }));
  await svc.fetchProfiles('ixbrowser', 'K');
  assert.equal(calls[0].headers['X-Api-Key'], 'K');
  mockFetch(() => ({ body: { error: { code: 1001, message: 'No permission' }, data: null } }));
  await assert.rejects(() => svc.fetchProfiles('ixbrowser', ''), /No permission/);
});

test('ixbrowser: proxy_config nested shape and direct mode are read', () => {
  const a = svc.normalizeProfile('ixbrowser', { profile_id: 3, name: 'n', proxy_config: { proxy_type: 'http', proxy_ip: 'h', proxy_port: 80 } });
  assert.equal(a.proxyRaw, 'h:80::');
  const b = svc.normalizeProfile('ixbrowser', { profile_id: 4, name: 'n', proxy_config: { proxy_type: 'direct' } });
  assert.equal(b.proxyRaw, null);
  assert.deepEqual(b.notices, []);
});

// ---------- generic ----------
test('os mapping: short codes and darwin', () => {
  const os = (v) => svc.normalizeProfile('gologin', { name: 'x', os: v }).os;
  assert.equal(os('lin'), 'Linux');
  assert.equal(os('win'), 'Windows');
  assert.equal(os('mac'), 'macOS');
  assert.equal(os('android'), 'Android');
  assert.equal(os('darwin'), 'macOS');
  assert.equal(os('weird'), undefined);
});

test('unknown platform is rejected', async () => {
  await assert.rejects(() => svc.fetchProfiles('nope', 't'), /Unsupported/);
});
