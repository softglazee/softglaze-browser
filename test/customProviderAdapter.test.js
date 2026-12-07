'use strict';
// The custom provider adapter in src/main/ipcHandlers.js, run through the connector harness against a
// stubbed transport: a pull for each template, the saved-credential fallback, the network guard and the
// rotation hook. Nothing reaches a network; dates are injected through the fixtures, never read.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { IPC, load, loadRotation, httpError, between } = require('./helpers/connectorHarness');
const R = require('../src/main/customProviderRecipe.js');
const E = require('../src/main/customProviderEngine.js');

const FROM = '// ---- Custom providers (the user\'s own, no built-in connector) ----';
const TO = '// ---- end custom providers: pulls and rotation';

const GATEWAY_DEF = R.normalizeDefinition({
  name: 'Acme Gate', template: 'gateway',
  gateway: { host: 'gate.acme.io', httpPort: 8080, socksPort: 1080, usernamePattern: '{user}-country-{country}[-session-{session}][-ttl-{ttl}]' }
}, { makeId: () => 'gate0001' });
const API_DEF = R.normalizeDefinition({
  name: 'Acme API', template: 'api',
  api: {
    url: 'https://api.acme.io/v1/proxies', method: 'GET', authMode: 'header', authName: 'X-Api-Key', format: 'json', arrayPath: 'data',
    fields: { host: 'ip', port: 'port', username: 'u', password: 'p', id: 'id', country: 'cc' },
    rotate: { url: 'https://api.acme.io/v1/proxies/{id}/rotate', method: 'POST' }
  }
}, { makeId: () => 'apis0001' });
const LIST_DEF = R.normalizeDefinition({ name: 'Acme List', template: 'list', list: { defaultProtocol: 'http' } }, { makeId: () => 'list0001' });

function adapter({ defs, saved = {}, route = async () => '' } = {}) {
  const guard = [];
  const api = load({
    from: FROM, to: TO,
    names: ['fetchCustomProviderPool', 'rotateCustomProvider', 'findCustomProviderDef', 'isKnownVendor', 'allVendorNames'],
    route, saved,
    extra: {
      require: (m) => require(path.join(__dirname, '..', 'src', 'main', m)),
      readSetting: async (key, fallback) => (key === 'customProviders' ? defs : fallback),
      PROXY_VENDORS: { proxyhat: 'ProxyHat' },
      assertPublicHttpUrl: async (url) => { guard.push(url); if (/10\.0\.0\./.test(url)) throw new Error('The provider address may not point at an internal or loopback address.'); },
      publicOnlyLookup: () => {}
    }
  });
  return { ...api, guard };
}

const sync = (calls) => calls.map((c) => c.url);

test('the custom provider section exists and the vendor checks use it', () => {
  assert.match(between(FROM, TO), /async function fetchCustomProviderPool\(/);
  assert.match(IPC, /vendors: await allVendorNames\(\)/);
  assert.match(IPC, /isKnownVendor\(provider\)/);
  assert.match(IPC, /fetchCustomProviderPool\(def, args\)/);
  assert.match(IPC, /CHANNELS\.CUSTOM_PROVIDER_SAVE, saveCustomProvider/);
});

test('known vendors: built-ins and saved custom providers, nothing else', async () => {
  const a = adapter({ defs: [GATEWAY_DEF] });
  assert.equal(await a.isKnownVendor('proxyhat'), true);
  assert.equal(await a.isKnownVendor('custom-gate0001'), true);
  assert.equal(await a.isKnownVendor('custom-nothere1'), false);
  assert.equal(await a.isKnownVendor('custom-../etc'), false);
  assert.deepEqual(await a.allVendorNames(), { proxyhat: 'ProxyHat', 'custom-gate0001': 'Acme Gate' });
});

test('gateway pull: rows from the pull form, secrets from the saved credentials when the form sent none', async () => {
  const a = adapter({ defs: [GATEWAY_DEF], saved: { 'custom-gate0001': { username: 'bob', password: 'pw-saved' } } });
  const rows = await a.fetchCustomProviderPool(GATEWAY_DEF, { country: 'us', count: 2, life: '30', proxyType: 'http' });
  assert.equal(rows.length, 2);
  assert.match(rows[0].username, /^bob-country-US-session-[a-z0-9]{10}-ttl-30$/);
  assert.equal(rows[0].password, 'pw-saved');
  assert.equal(a.calls.length, 0, 'a gateway pull makes no request');
  const typed = await a.fetchCustomProviderPool(GATEWAY_DEF, { username: 'amy', password: 'typed-pw' });
  assert.deepEqual([typed[0].username, typed[0].password], ['amy-country-', 'typed-pw']);
});

test('API pull: the key goes in the configured header, rows get a rotate link without the key', async () => {
  const a = adapter({
    defs: [API_DEF],
    route: () => ({ data: [{ id: 'r1', ip: '7.7.7.7', port: 9000, u: 'u', p: 'pw', cc: 'GB' }] })
  });
  const rows = await a.fetchCustomProviderPool(API_DEF, { token: 'KEY-ABCDEF' });
  assert.equal(a.calls[0].headers['X-Api-Key'], 'KEY-ABCDEF');
  assert.equal(a.calls[0].timeoutMs, 15000);
  assert.deepEqual(a.guard, ['https://api.acme.io/v1/proxies'], 'the host is checked before the request');
  assert.equal(rows[0].rotationUrl, 'https://api.acme.io/v1/proxies/r1/rotate');
  assert.ok(!JSON.stringify(rows).includes('KEY-ABCDEF'));
});

test('API pull: provider errors are plain messages with the key masked', async () => {
  const a = adapter({ defs: [API_DEF], route: () => { throw httpError(401, 'bad key KEY-ABCDEF'); } });
  await assert.rejects(a.fetchCustomProviderPool(API_DEF, { token: 'KEY-ABCDEF' }), (e) => {
    assert.match(e.message, /HTTP 401/);
    assert.ok(!e.message.includes('KEY-ABCDEF'));
    return true;
  });
});

test('list pull: the saved link is the key and each layout parses', async () => {
  const a = adapter({
    defs: [LIST_DEF], saved: { 'custom-list0001': { token: 'https://lists.acme.io/get?id=ZZZ999' } },
    route: () => '1.1.1.1:80\nu:p@2.2.2.2:81\n'
  });
  const rows = await a.fetchCustomProviderPool(LIST_DEF, { count: 2 });
  assert.deepEqual(sync(a.calls), ['https://lists.acme.io/get?id=ZZZ999']);
  assert.deepEqual(rows.map((r) => [r.host, r.username]), [['1.1.1.1', ''], ['2.2.2.2', 'u']]);
});

test('a private target is refused before the request, unless the provider is a local network one', async () => {
  const local = { ...API_DEF, api: { ...API_DEF.api, url: 'https://10.0.0.5/list' } };
  const a = adapter({ defs: [local], route: () => ({ data: [] }) });
  await assert.rejects(a.fetchCustomProviderPool(local, { token: 'KEY-ABCDEF' }), /private network|internal/);
  assert.equal(a.calls.length, 0);
  const ok = { ...local, allowLocal: true };
  const b = adapter({ defs: [ok], route: () => ({ data: [{ ip: '9.9.9.9', port: 1 }] }) });
  assert.equal((await b.fetchCustomProviderPool(ok, { token: 'KEY-ABCDEF' })).length, 1);
  assert.deepEqual(b.guard, [], 'no resolution check for a local network provider');
});

test('rotation: the saved key is added to the stored link, on the provider host only', async () => {
  const a = adapter({ defs: [API_DEF], saved: { 'custom-apis0001': { token: 'KEY-ABCDEF' } }, route: () => 'ok' });
  const proxy = { provider: 'custom-apis0001', rotationUrl: 'https://api.acme.io/v1/proxies/r1/rotate' };
  const res = await a.rotateCustomProvider(proxy);
  assert.equal(res.ok, true);
  assert.equal(a.calls[0].method, 'POST');
  assert.equal(a.calls[0].url, 'https://api.acme.io/v1/proxies/r1/rotate');
  assert.equal(a.calls[0].headers['X-Api-Key'], 'KEY-ABCDEF');
  assert.ok(!JSON.stringify(res).includes('KEY-ABCDEF'));
  await assert.rejects(a.rotateCustomProvider({ ...proxy, rotationUrl: 'https://evil.example/steal' }), /not on the provider's host/);
  assert.equal(a.calls.length, 1, 'the key never went to another host');
  await assert.rejects(a.rotateCustomProvider({ provider: 'custom-gate0001', rotationUrl: 'https://x.io/' }), /no rotate address|not on/);
});

test('the rotation hook routes a custom row with a rotate link, and only that', () => {
  const r = loadRotation();
  assert.equal(r.apiRotationProvider({ provider: 'custom-apis0001', rotationUrl: 'https://api.acme.io/r' }), 'custom');
  assert.equal(r.apiRotationProvider({ provider: 'custom-apis0001' }), '');
  assert.equal(r.apiRotationProvider({ provider: 'custom-../x', rotationUrl: 'https://a.io' }), '');
  assert.equal(r.proxyCanRotate({ provider: 'custom-apis0001', rotationUrl: 'https://api.acme.io/r' }), true);
  assert.ok(typeof r.PROVIDER_ROTATORS.custom === 'function');
});

test('every definition the tests use is valid under the engine', () => {
  for (const d of [GATEWAY_DEF, API_DEF, LIST_DEF]) assert.ok(E.TEMPLATES.includes(d.template));
});
