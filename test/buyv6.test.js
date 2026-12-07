'use strict';
// BuyV6 connector. The fixture follows the ProxyAuth schema of docs.buyv6.com/openapi.json (read
// 2026-12-07); the docs give no example values, so every value here is made up. Never checked against a
// live account; no test reaches BuyV6. Dates are in 2099 so the fixture never expires with the calendar.
const test = require('node:test');
const assert = require('node:assert/strict');
const { IPC, LOCALES, U, between, fnSrc, httpError, load, providerLine } = require('./helpers/connectorHarness');
const pa = require('../src/main/providerAccount');

const KEY = 'bv6_live_testkey0123456789';
const NOW = Date.parse('2026-12-07T00:00:00Z');
const ROW = { _id: '671fd8a2e1b2c3d4e5f67890', user: 'u1', serverGroup: 'g1', premiumAccess: false, auth: 'bv6user1', pass: 'pw1', isRotate: false, autoRenew: false, expiresAt: '2099-01-01T00:00:00.000Z', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' };
const pageOf = (rows, page = 1, totalPages = 1) => ({ total: rows.length, page, pageSize: 100, totalPages, rows });

const pool = (route) => load({ from: '// ---- BuyV6 (IPv6 proxies', to: '// ---- HighProxies (list pull)', names: ['fetchBuyV6Pool'], route });

test('buyV6Rows: gateway proxy.buyv6.com, HTTP 8080 or SOCKS5 1080, auth is the username', () => {
  const r = U.buyV6Rows(pageOf([ROW, { ...ROW, _id: 'b', auth: 'bv6user2', pass: 'pw2', isRotate: true }]), { now: NOW });
  assert.deepEqual(r.rows.map((x) => [x.type, x.host, x.port, x.username, x.password]), [
    ['HTTP', 'proxy.buyv6.com', 8080, 'bv6user1', 'pw1'], ['HTTP', 'proxy.buyv6.com', 8080, 'bv6user2', 'pw2']]);
  assert.equal(r.rows[0].label, 'BuyV6 • IPv6 • fixed • until 2099-01-01');
  assert.match(r.rows[1].label, /rotating/);
  assert.deepEqual(U.buyV6Rows(pageOf([ROW]), { socks: true, now: NOW }).rows.map((x) => [x.type, x.port]), [['SOCKS5', 1080]]);
});

test('expired and login-less proxies are counted, not imported; duplicates once; bad body is an error', () => {
  const r = U.buyV6Rows(pageOf([ROW, { ...ROW, expiresAt: '2026-11-01T00:00:00.000Z' }, { ...ROW, auth: 'x', pass: '' }, { ...ROW }]), { now: NOW });
  assert.deepEqual([r.rows.length, r.total, r.expired, r.noLogin], [1, 4, 1, 1]);
  assert.match(U.buyV6Rows('<html>').error, /did not return JSON/);
  assert.equal(U.buyV6Rows(pageOf([ROW], 1, 3)).more, true);
  assert.equal(U.buyV6Rows(pageOf([ROW], 3, 3)).more, false);
});

test('the pull: Bearer key, one-based pages until totalPages, How many caps the list', async () => {
  await assert.rejects(pool(() => pageOf([ROW])).fetchBuyV6Pool({ token: ' ' }), /paste an API key from your dashboard/);
  const p = pool((call) => (call.url.includes('page=1&') ? pageOf([ROW], 1, 2) : pageOf([{ ...ROW, auth: 'bv6user2' }], 2, 2)));
  const rows = await p.fetchBuyV6Pool({ token: KEY });
  assert.equal(rows.length, 2);
  assert.deepEqual(p.calls.map((c) => c.url), [
    'https://api.buyv6.com/api/v1/proxies?page=1&pageSize=100',
    'https://api.buyv6.com/api/v1/proxies?page=2&pageSize=100'
  ]);
  assert.equal(p.calls[0].headers.Authorization, `Bearer ${KEY}`);
  assert.equal((await pool(() => pageOf([ROW, { ...ROW, auth: 'u2' }])).fetchBuyV6Pool({ token: KEY, count: '1' })).length, 1);
});

test('the pull says why nothing was added; errors never echo the key', async () => {
  await assert.rejects(pool(() => pageOf([])).fetchBuyV6Pool({ token: KEY }), /no proxies on this account\. Order one in your dashboard\./);
  await assert.rejects(pool(() => pageOf([{ ...ROW, expiresAt: '2020-01-01T00:00:00.000Z' }])).fetchBuyV6Pool({ token: KEY }), /every proxy on this account has expired/);
  await assert.rejects(pool(() => pageOf([{ ...ROW, pass: '' }])).fetchBuyV6Pool({ token: KEY }), /without a username and password/);
  const fail = (status, body, extra) => pool(() => { throw httpError(status, body, extra); }).fetchBuyV6Pool({ token: KEY });
  for (const [status, body, re] of [
    [401, { statusCode: 401, error: 'UNAUTHORIZED', message: `bad ${KEY}` }, /BuyV6 rejected the API key/],
    [403, { statusCode: 403, error: 'INSUFFICIENT_SCOPE', message: `scope ${KEY}` }, /needs the proxies:read scope/],
    [403, { statusCode: 403, error: 'IP_NOT_ALLOWED', message: `ip ${KEY}` }, /IP whitelist on this API key/],
    [403, { statusCode: 403, error: 'FORBIDDEN', message: 'x' }, /refused access for this key/],
    [429, { statusCode: 429, error: 'RATE_LIMITED', message: 'x' }, /too many requests\. Wait 30 seconds/],
    [500, 'oops', /could not read the proxy list/]
  ]) {
    await assert.rejects(fail(status, body, { retryAfter: '30' }), (e) => re.test(e.message) && !e.message.includes(KEY));
  }
});

test('account dashboard link, wiring, read-only and strings', () => {
  assert.equal(pa.DASHBOARD_URLS.buyv6, 'https://client.buyv6.com/');
  const sec = between('// ---- BuyV6 (IPv6 proxies', '// ---- HighProxies (list pull)');
  const code = sec.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(code, /method:\s*'(POST|PATCH|PUT|DELETE)'/);
  assert.doesNotMatch(code, /rotate|\/orders|\/wallet|refund|purchase/);
  assert.match(IPC, /buyv6: fetchBuyV6Pool/);
  assert.match(IPC, /buyv6: 'BuyV6'/);
  assert.match(fnSrc('fetchBuyV6Pool'), /\/proxies\?page=\$\{page\}&pageSize=\$\{BUYV6_PAGE_SIZE\}/);
  assert.match(providerLine('buyv6'), /gateway: null, geoSync: \{ creds: \['token'\], labels: \{ token: 'apiKeyLabel' \}, noCountry: true, count: true, list: true, proto: true \}/);
  for (const lang of ['en', 'es']) {
    const hint = LOCALES[lang].proxyProviders.geoHints.buyv6;
    assert.equal(typeof hint, 'string', lang);
    assert.doesNotMatch(hint, /[–—]/, `${lang}: no em or en dashes`);
  }
});
