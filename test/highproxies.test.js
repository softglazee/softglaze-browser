'use strict';
// HighProxies connector. The fixture follows the GET /client/v1/proxies/list shape on
// highproxies.com/highproxies-api-documentation (read 2026-12-07): { total, proxies: [{ proxy_id, proxy_ip,
// proxy_port, auth_mode, user, pass }] }. The docs' values are placeholders, so these are made up. Never
// checked against a live account; no test reaches HighProxies.
const test = require('node:test');
const assert = require('node:assert/strict');
const { IPC, LOCALES, U, between, fnSrc, httpError, load, providerLine } = require('./helpers/connectorHarness');
const pa = require('../src/main/providerAccount');

const KEY = 'hp-test-key-0123456789';
const P1 = { proxy_id: 11, proxy_ip: '203.0.113.10', proxy_port: 8080, auth_mode: 'user_pass', user: 'hpuser1', pass: 'hppw1' };
const P2 = { proxy_id: 12, proxy_ip: '203.0.113.11', proxy_port: 8080, auth_mode: 'user_pass', user: 'hpuser2', pass: 'hppw2' };
const listOf = (proxies) => ({ total: proxies.length, proxies });

const pool = (route) => load({ from: '// ---- HighProxies (list pull)', to: '// ---- Zokol (French mobile', names: ['fetchHighProxiesPool'], route });

test('highProxiesRows: ip, port, user and pass become HTTP rows', () => {
  const r = U.highProxiesRows(listOf([P1, P2]));
  assert.deepEqual(r.rows.map((x) => [x.type, x.host, x.port, x.username, x.password]), [
    ['HTTP', '203.0.113.10', 8080, 'hpuser1', 'hppw1'], ['HTTP', '203.0.113.11', 8080, 'hpuser2', 'hppw2']]);
  assert.equal(r.rows[0].label, 'HighProxies • #11 • 203.0.113.10');
});

test('IP-authorised, broken and duplicate entries are counted or dropped; a bad body is an error', () => {
  const r = U.highProxiesRows(listOf([P1, P1, { ...P2, auth_mode: 'ip_auth', user: '', pass: '' }, { ...P2, proxy_port: 'x' }, { ...P2, proxy_ip: '' }]));
  assert.deepEqual([r.rows.length, r.total, r.noLogin, r.badEndpoint], [1, 5, 1, 2]);
  assert.match(U.highProxiesRows('<html>').error, /did not return JSON/);
  assert.equal(U.highProxiesRows({}).total, 0);
});

test('the pull: X-API-KEY header, one request, How many caps the list', async () => {
  await assert.rejects(pool(() => listOf([P1])).fetchHighProxiesPool({ token: ' ' }), /paste the API key from your HighProxies account/);
  const p = pool(() => listOf([P1, P2]));
  assert.equal((await p.fetchHighProxiesPool({ token: KEY })).length, 2);
  assert.equal(p.calls.length, 1);
  assert.equal(p.calls[0].url, 'https://api.highproxies.com/client/v1/proxies/list');
  assert.equal(p.calls[0].headers['X-API-KEY'], KEY);
  assert.equal((await pool(() => listOf([P1, P2])).fetchHighProxiesPool({ token: KEY, count: '1' })).length, 1);
});

test('the pull says why nothing was added; errors never echo the key', async () => {
  await assert.rejects(pool(() => listOf([])).fetchHighProxiesPool({ token: KEY }), /no proxies are assigned to this account yet/);
  await assert.rejects(pool(() => listOf([{ ...P1, user: '', pass: '' }])).fetchHighProxiesPool({ token: KEY }), /IP authorization/);
  await assert.rejects(pool(() => listOf([{ ...P1, proxy_port: 0 }])).fetchHighProxiesPool({ token: KEY }), /none of your proxies has usable details/);
  for (const [status, re] of [[401, /rejected the API key/], [403, /rejected the API key/], [429, /too many requests\. Wait 20 seconds/], [500, /could not read the proxy list/]]) {
    await assert.rejects(pool(() => { throw httpError(status, { detail: `Not authenticated ${KEY}` }, { retryAfter: '20' }); }).fetchHighProxiesPool({ token: KEY }), (e) => re.test(e.message) && !e.message.includes(KEY));
  }
});

test('HighProxies is wired, only reads, and has its strings', () => {
  assert.equal(pa.DASHBOARD_URLS.highproxies, 'https://highproxies.com/');
  const sec = between('// ---- HighProxies (list pull)', '// ---- Zokol (French mobile');
  const code = sec.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(code, /method:\s*'(POST|PATCH|PUT|DELETE)'/);
  assert.doesNotMatch(code, /update-ips|switch-auth|white-list|history/);
  assert.match(IPC, /highproxies: fetchHighProxiesPool/);
  assert.match(IPC, /highproxies: 'HighProxies'/);
  assert.match(fnSrc('fetchHighProxiesPool'), /\/client\/v1\/proxies\/list/);
  assert.match(providerLine('highproxies'), /gateway: null, geoSync: \{ creds: \['token'\], labels: \{ token: 'apiKeyLabel' \}, noCountry: true, count: true, list: true \}/);
  for (const lang of ['en', 'es']) {
    const hint = LOCALES[lang].proxyProviders.geoHints.highproxies;
    assert.equal(typeof hint, 'string', lang);
    assert.doesNotMatch(hint, /[–—]/, `${lang}: no em or en dashes`);
  }
});
