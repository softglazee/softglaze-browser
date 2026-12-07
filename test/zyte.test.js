'use strict';
// Zyte connector: Zyte API proxy mode (docs.zyte.com/zyte-api/usage/proxy-mode.html, read 2026-12-07).
// HTTP proxy api.zyte.com:8011, username = Zyte API key, empty password. Gateway only, no API call.
const test = require('node:test');
const assert = require('node:assert/strict');
const { IPC, LOCALES, between, load, providerLine } = require('./helpers/connectorHarness');
const pa = require('../src/main/providerAccount');

const KEY = 'zyte0123456789abcdef0123456789ab';
const pool = () => load({ from: '// ---- Zyte (Zyte API proxy mode', to: '// ---- WEPROXY (Premium Rotating', names: ['fetchZytePool'], route: () => { throw new Error('Zyte must not call any API'); } });

test('the key becomes the username of one HTTP proxy on api.zyte.com:8011, with no password', async () => {
  const z = pool();
  const rows = await z.fetchZytePool({ token: KEY });
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].type, rows[0].host, rows[0].port, rows[0].username, rows[0].password], ['HTTP', 'api.zyte.com', 8011, KEY, null]);
  assert.equal(z.calls.length, 0, 'no request is made');
  assert.equal((await z.fetchZytePool({ token: `  ${KEY}: ` }))[0].username, KEY, 'the docs\' "KEY:" form is accepted');
  assert.equal((await z.fetchZytePool({ token: KEY, host: 'evil.example', port: '1' }))[0].host, 'api.zyte.com', 'the key only goes to the fixed gateway');
});

test('an empty key or a proxy URL is refused', async () => {
  const z = pool();
  for (const bad of ['', '  ', 'http://k:@api.zyte.com:8011', 'a b', 'user:pass']) {
    await assert.rejects(z.fetchZytePool({ token: bad }), /paste your Zyte API key/, bad);
  }
});

test('Zyte is wired, never touches TLS, and has its strings', () => {
  assert.equal(pa.DASHBOARD_URLS.zyte, 'https://app.zyte.com/');
  const sec = between('// ---- Zyte (Zyte API proxy mode', '// ---- WEPROXY (Premium Rotating');
  const code = sec.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(code, /rejectUnauthorized|ignore-certificate|disableTls|NODE_TLS/);
  assert.doesNotMatch(code, /httpRequestText/);
  assert.match(IPC, /zyte: fetchZytePool/);
  assert.match(IPC, /zyte: 'Zyte'/);
  assert.match(providerLine('zyte'), /gateway: \{ host: 'api\.zyte\.com', port: 8011, type: 'HTTP' \}, geoSync: \{ creds: \['token'\], labels: \{ token: 'apiKeyLabel' \}, noCountry: true, list: true \}/);
  for (const lang of ['en', 'es']) {
    const hint = LOCALES[lang].proxyProviders.geoHints.zyte;
    assert.equal(typeof hint, 'string', lang);
    assert.match(hint, /api\.zyte\.com:8011/);
    assert.doesNotMatch(hint, /[–—]/, `${lang}: no em or en dashes`);
  }
});
