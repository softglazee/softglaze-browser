'use strict';
// MobileProxies.org connector. Fixtures follow the public OpenAPI 1.0.0 spec (mobileproxies.org/openapi.json,
// read 2026-12-07: slot_id, hostname, http_port, socks5_port, username, password, nullable country, region,
// carrier, ip; switch reply keyed by slot id). The docs give no example JSON, so every value here is
// invented, and the expiry/status fields (not documented) are exercised only as the defensive extras.
// Dates are far in the future (2099) so no fixture expires with the calendar. Never checked against a
// live account; no test reaches MobileProxies.
const test = require('node:test');
const assert = require('node:assert/strict');
const { IPC, LOCALES, U, between, fnSrc, httpError, load, loadRotation, providerLine } = require('./helpers/connectorHarness');

const KEY = 'mp-test-key-0123456789abcdef';
const NOW = Date.parse('2026-12-07T00:00:00Z');
const PORT = {
  type: 'mobile_4g', slot_id: 'sl_1001', hostname: 'us1.example-mobileproxies.test', http_port: 30001, socks5_port: 40001,
  username: 'example-user', password: 'example-pass', country: 'US', region: 'Texas', carrier: 'T-Mobile', ip: '203.0.113.9'
};
const PORT2 = { ...PORT, slot_id: 'sl_1002', http_port: 30002, socks5_port: 40002, username: 'example-user-2', password: 'example-pass-2', country: 'United Kingdom', carrier: 'EE', region: null };

const section = { from: '// ---- MobileProxies.org (4G modem', to: '// ---- Deep proxy check ----', names: ['fetchMobileProxiesPool', 'rotateMobileProxies'] };
const switchUrl = (id) => `https://buy.mobileproxies.org/api/v1/proxies/${id}/switch`;

test('a port maps to a row on the chosen protocol with the consistent label', () => {
  const h = U.mobileProxiesRows([PORT], { now: NOW }).rows[0];
  assert.deepEqual([h.type, h.host, h.port, h.username, h.password, h.country], ['HTTP', PORT.hostname, 30001, 'example-user', 'example-pass', 'US']);
  assert.equal(h.label, 'MobileProxies \u2022 US \u2022 T-Mobile \u2022 #sl_1001');
  const s = U.mobileProxiesRows([PORT], { socks: true, now: NOW }).rows[0];
  assert.deepEqual([s.type, s.port], ['SOCKS5', 40001]);
  assert.equal(h.rotationUrl, undefined, 'the API has no rotation link; rotation uses the saved key');
  assert.equal(U.mobileProxiesRows([PORT2], { now: NOW }).rows[0].country, 'GB', 'a country name becomes its code');
});

test('an expiry date, when the API sends one, shows in the label; past ones are counted, not imported', () => {
  const r = U.mobileProxiesRows([{ ...PORT, expires_at: '2099-12-31T00:00:00Z' }, { ...PORT2, expires_at: '2026-01-01T00:00:00Z' }], { now: NOW });
  assert.equal(r.rows.length, 1);
  assert.match(r.rows[0].label, /#sl_1001 \u2022 until 2099-12-31$/);
  assert.equal(r.expired, 1);
});

test('inactive and login-less ports are counted; a 204 or empty body is an empty account; junk is an error', () => {
  const r = U.mobileProxiesRows([{ ...PORT, status: 'suspended' }, { ...PORT2, password: '' }, { ...PORT, slot_id: 'x', status: 'expired', username: 'u3' }], { now: NOW });
  assert.deepEqual([r.rows.length, r.inactive, r.noLogin, r.expired, r.total], [0, 1, 1, 1, 3]);
  assert.deepEqual([U.mobileProxiesRows('').total, U.mobileProxiesRows(null).error], [0, '']);
  assert.match(U.mobileProxiesRows('<html>').error, /did not return a list/);
  assert.equal(U.mobileProxiesRows({ data: [PORT] }, { now: NOW }).rows.length, 1, 'a wrapped list is accepted (unverified)');
  assert.equal(U.mobileProxiesRows([PORT, { ...PORT }], { now: NOW }).rows.length, 1, 'duplicates collapse');
  assert.equal(U.mobileProxiesRows([{ ...PORT, hostname: 'bad host/x' }], { now: NOW }).rows.length, 0);
});

test('the pull: Bearer key on GET /api/v1/proxies, How many caps, protocol choice', async () => {
  const p = load({ ...section, route: () => [PORT, PORT2] });
  await assert.rejects(p.fetchMobileProxiesPool({ token: '' }), /paste the API key \(Bearer token\)/);
  await assert.rejects(p.fetchMobileProxiesPool({ token: 'a b' }), /paste the API key/);
  assert.equal(p.calls.length, 0);
  assert.equal((await p.fetchMobileProxiesPool({ token: KEY, count: '' })).length, 2);
  assert.equal(p.calls[0].url, 'https://buy.mobileproxies.org/api/v1/proxies');
  assert.equal(p.calls[0].method, 'GET');
  assert.equal(p.calls[0].headers.Authorization, `Bearer ${KEY}`);
  assert.equal((await p.fetchMobileProxiesPool({ token: KEY, count: '1' })).length, 1);
  assert.equal((await p.fetchMobileProxiesPool({ token: KEY, proxyType: 'socks5' }))[0].port, 40001);
});

test('the pull says why nothing was added; errors never echo the key', async () => {
  const bad = (route, want) => assert.rejects(load({ ...section, route }).fetchMobileProxiesPool({ token: KEY }), (e) => want.test(e.message) && !e.message.includes(KEY), String(want));
  await bad(() => '', /no active ports on this account\. Rent one at buy\.mobileproxies\.org\/order\./);
  await bad(() => [], /no active ports/);
  await bad(() => { throw httpError(401, `{"message":"bad ${KEY}"}`); }, /rejected the API key\. Create a new one/);
  await bad(() => { throw httpError(403, '{}'); }, /refused access for this key/);
  await bad(() => { throw httpError(429, '{}', { retryAfter: '90' }); }, /too many requests\. Wait 90 seconds/);
  await bad(() => { throw new Error('socket hang up'); }, /could not read the port list/);
  await bad(() => [{ ...PORT, username: '' }], /1 active port has no username and password, so it was left out\./);
  await bad(() => [{ ...PORT, expires_at: '2020-01-01T00:00:00Z' }], /every port on this account has expired/);
  await bad(() => [{ ...PORT, status: 'offline' }], /none of your ports is active right now/);
  await assert.rejects(load({ ...section, route: () => [{ ...PORT, socks5_port: null }] }).fetchMobileProxiesPool({ token: KEY, proxyType: 'socks5' }), /none of your active ports has usable SOCKS5 details\. Try the other protocol\./);
});

test('Rotate IP goes through the provider-API hook for every pulled MobileProxies row; a stored link still wins', () => {
  const r = loadRotation();
  const row = { provider: 'mobileproxies', host: PORT.hostname, port: 30001, username: 'example-user', password: 'x' };
  assert.equal(r.apiRotationProvider(row), 'mobileproxies');
  assert.equal(r.proxyCanRotate(row), true);
  assert.equal(typeof r.PROVIDER_ROTATORS.mobileproxies, 'function');
  assert.equal(r.apiRotationProvider({ ...row, provider: 'coronium' }), '');
  assert.equal(r.apiRotationProvider({ ...row, host: '' }), '');
  assert.match(fnSrc('rotateProxyIp'), /const apiVendor = rotationUrl && !\/\^custom-\[a-z0-9\]\{6,16\}\$\/\.test\(String\(proxy\.provider \|\| ''\)\.toLowerCase\(\)\) \? '' : apiRotationProvider\(proxy\);/);
});

test('rotateMobileProxies: the saved key finds the slot and POSTs switch; replies become clear messages', async () => {
  const proxy = { provider: 'mobileproxies', host: PORT.hostname, port: 40001, username: 'example-user', password: 'example-pass' };
  const url = switchUrl('sl_1001');
  const route = (extra = {}) => (call) => (extra[call.url] ? extra[call.url](call) : [PORT2, PORT]);
  const none = load({ ...section, route: route() });
  await assert.rejects(none.rotateMobileProxies(proxy), /Rotate IP needs the API key saved on the Proxy providers page/);
  assert.equal(none.calls.length, 0);
  const ok = load({ ...section, saved: { mobileproxies: { token: KEY } }, route: route({ [url]: () => ({ sl_1001: { status: 'success', message: 'Modem switched', from: '203.0.113.9', to: '198.51.100.7' } }) }) });
  const res = await ok.rotateMobileProxies(proxy);
  assert.deepEqual([res.ok, res.response, res.provider], [true, 'New IP 198.51.100.7', 'mobileproxies']);
  const post = ok.calls.find((c) => c.url === url);
  assert.equal(post.method, 'POST', 'matched by hostname and the SOCKS5 port');
  assert.equal(post.headers.Authorization, `Bearer ${KEY}`);
  assert.ok(post.timeoutMs >= 60000);
  const asRow = (extra) => load({ ...section, saved: { mobileproxies: { token: KEY } }, route: route({ [url]: extra }) });
  await assert.rejects(asRow(() => { throw httpError(429, '{"retryAfterSeconds":240}', { retryAfter: '240' }); }).rotateMobileProxies(proxy), /switched in the last 5 minutes\. Try again in 240 seconds\./);
  await assert.rejects(asRow(() => { throw httpError(422, '{}'); }).rotateMobileProxies(proxy), /no other modem is free/);
  await assert.rejects(asRow(() => { throw httpError(409, '{}'); }).rotateMobileProxies(proxy), /not active or has no modem/);
  await assert.rejects(asRow(() => { throw httpError(404, '{}'); }).rotateMobileProxies(proxy), /no longer on the account/);
  await assert.rejects(asRow(() => { throw httpError(401, '{}'); }).rotateMobileProxies(proxy), /rejected the saved API key/);
  await assert.rejects(asRow(() => ({ sl_1001: { status: 'failed', message: `no modem for ${KEY}` } })).rotateMobileProxies(proxy), (e) => /could not change the IP/.test(e.message) && !e.message.includes(KEY));
  const gone = load({ ...section, saved: { mobileproxies: { token: KEY } }, route: () => [PORT2] });
  await assert.rejects(gone.rotateMobileProxies(proxy), /not one of the active ports of the saved key's account/);
  const listBad = load({ ...section, saved: { mobileproxies: { token: KEY } }, route: () => { throw httpError(401, '{}'); } });
  await assert.rejects(listBad.rotateMobileProxies(proxy), /rejected the saved API key/);
});

test('the switch outcome: success without an IP is still success; unknown statuses are failures', () => {
  assert.equal(U.mobileProxiesSwitchOutcome(200, { sl_1: { status: 'success', message: 'Done' } }, { slotId: 'sl_1' }).response, 'Done');
  assert.equal(U.mobileProxiesSwitchOutcome(200, { status: 'success', message: 'Done', to: '2001:db8::1' }).response, 'New IP 2001:db8::1');
  assert.equal(U.mobileProxiesSwitchOutcome(429, '{}').message, 'MobileProxies: this port was switched in the last 5 minutes. Try again in a minute.');
  assert.match(U.mobileProxiesSwitchOutcome(500, '').message, /could not reach the API/);
});

test('MobileProxies is wired, never orders or switches while pulling, and has its strings', () => {
  const sec = between('// ---- MobileProxies.org (4G modem', '// ---- Deep proxy check ----');
  const code = sec.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.equal((code.match(/\/switch/g) || []).length, 1, 'only rotateMobileProxies switches');
  assert.doesNotMatch(fnSrc('fetchMobileProxiesPool'), /switch|POST/);
  assert.doesNotMatch(code, /api\/v1\/orders/);
  assert.match(IPC, /mobileproxies: fetchMobileProxiesPool/);
  assert.match(IPC, /mobileproxies: 'MobileProxies'/);
  assert.match(IPC, /mobileproxies: \(proxy\) => rotateMobileProxies\(proxy\)/);
  assert.match(providerLine('mobileproxies'), /creds: \['token'\], labels: \{ token: 'apiKeyLabel' \}, noCountry: true, count: true, list: true, proto: true/);
  assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'main', 'providerAccount.js'), 'utf8'), /mobileproxies: 'https:\/\/buy\.mobileproxies\.org\/'/);
  for (const lang of ['en', 'es']) {
    const hint = LOCALES[lang].proxyProviders.geoHints.mobileproxies;
    assert.equal(typeof hint, 'string', lang);
    assert.doesNotMatch(hint, /[\u2013\u2014]/, `${lang}: no em or en dashes`);
  }
});
