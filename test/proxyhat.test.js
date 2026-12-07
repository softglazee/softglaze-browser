'use strict';
// ProxyHat connector: username grammar from docs.proxyhat.com/connecting on gate.proxyhat.com
// (HTTP 8080, SOCKS5 1080). Gateway mode only; sub-user API creation is not wired.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const U = require('../src/main/proxyVendorUtils.js');

const ROOT = path.join(__dirname, '..');
const IPC = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipcHandlers.js'), 'utf8');
const UI = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'components', 'ProxyProviders.jsx'), 'utf8');

test('proxyHatUsername: country is always present, any when unset', () => {
  assert.equal(U.proxyHatUsername('ph-8f2a1c'), 'ph-8f2a1c-country-any');
  assert.equal(U.proxyHatUsername('ph-8f2a1c', { country: 'US' }), 'ph-8f2a1c-country-us');
  assert.equal(U.proxyHatUsername(''), '');
});

test('proxyHatUsername: region, city (needs region), mobile, ipv4, filter, in docs order', () => {
  assert.equal(
    U.proxyHatUsername('ph-8f2a1c', { country: 'us', region: 'New York', city: 'New York City', sid: 'a1b2c3d4e5f60718', lifeMin: 30, filter: 'high-speed-fast' }),
    'ph-8f2a1c-country-us-region-new_york-city-new_york_city-sid-a1b2c3d4e5f60718-ttl-30m-filter-high-speed-fast');
  assert.equal(U.proxyHatUsername('ph-8f2a1c', { country: 'de', mobile: true, ipv4: true, filter: 'medium' }), 'ph-8f2a1c-country-de-type-mobile-ipv4-true-filter-medium');
  assert.equal(U.proxyHatUsername('u', { country: 'us', city: 'Miami' }), 'u-country-us', 'a city without a region is dropped');
  assert.equal(U.proxyHatUsername('u', { country: 'us', region: 'bad-code' }), 'u-country-us', 'a hyphen would truncate the code');
  assert.equal(U.proxyHatUsername('u', { country: 'co', region: 'Bogota D.C.' }), 'u-country-co-region-bogota_d.c.');
});

test('proxyHatUsername: sid must be 8+ hex characters; ttl is humanized and capped at 24 h', () => {
  assert.equal(U.proxyHatUsername('u', { sid: 'xyz' }), 'u-country-any');
  assert.equal(U.proxyHatUsername('u', { sid: 'abcdef12' }), 'u-country-any-sid-abcdef12');
  assert.equal(U.proxyHatTtl(60), '1h');
  assert.equal(U.proxyHatTtl(90), '1h30m');
  assert.equal(U.proxyHatTtl(99999), '24h');
  assert.equal(U.proxyHatTtl(0), '');
});

test('ProxyHat is wired: adapter, gateway ports, registry and panel entry', () => {
  assert.match(IPC, /async function fetchProxyHatPool\(/);
  assert.match(IPC, /proxyhat: fetchProxyHatPool/);
  assert.match(IPC, /proxyhat: 'ProxyHat'/);
  assert.match(IPC, /host: 'gate\.proxyhat\.com', http: 8080, socks: 1080/);
  assert.match(UI, /key: 'proxyhat'.*host: 'gate\.proxyhat\.com', port: 8080, type: 'HTTP', socksPort: 1080.*creds: \['username', 'password'\].*proto: true/);
});

test('fetchProxyHatPool: protocol picks the port, each sticky row has its own sid', () => {
  const m = IPC.match(/async function fetchProxyHatPool[\s\S]*?\r?\n}\r?\n/);
  assert.ok(m);
  assert.match(m[0], /socks \? PROXYHAT_GATEWAY\.socks : PROXYHAT_GATEWAY\.http/);
  assert.match(m[0], /randomBytes\(8\)/);
});
