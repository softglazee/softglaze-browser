'use strict';
// ScraperAPI connector: proxy port method (docs.scraperapi.com/synchronous-apis/proxy-port-method),
// proxy-server.scraperapi.com:8001, HTTP only, username "scraperapi" + dot-separated options, password = API key.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const U = require('../src/main/proxyVendorUtils.js');

const ROOT = path.join(__dirname, '..');
const IPC = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipcHandlers.js'), 'utf8');
const UI = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'components', 'ProxyProviders.jsx'), 'utf8');

test('scraperApiUsername: bare username is scraperapi', () => {
  assert.equal(U.scraperApiUsername(), 'scraperapi');
  assert.equal(U.scraperApiUsername({ country: '' }), 'scraperapi');
  assert.equal(U.scraperApiUsername({ country: 'usa' }), 'scraperapi', 'only a two-letter code is sent');
});

test('scraperApiUsername: options are dot-separated key=value (documented examples)', () => {
  assert.equal(U.scraperApiUsername({ country: 'US' }), 'scraperapi.country_code=us');
  assert.equal(U.scraperApiUsername({ premium: true }), 'scraperapi.premium=true');
  assert.equal(U.scraperApiUsername({ session: 123 }), 'scraperapi.session_number=123');
  assert.equal(U.scraperApiUsername({ country: 'eu', session: '77' }), 'scraperapi.country_code=eu.session_number=77');
});

test('scraperApiUsername: session_number is never combined with premium', () => {
  assert.equal(U.scraperApiUsername({ premium: true, session: 5, country: 'us' }), 'scraperapi.country_code=us.premium=true');
});

test('ScraperAPI is wired: adapter, gateway, registry, panel entry, HTTP only', () => {
  assert.match(IPC, /async function fetchScraperApiPool\(/);
  assert.match(IPC, /scraperapi: fetchScraperApiPool/);
  assert.match(IPC, /scraperapi: 'ScraperAPI'/);
  assert.match(IPC, /host: 'proxy-server\.scraperapi\.com', port: 8001/);
  assert.match(UI, /key: 'scraperapi'.*host: 'proxy-server\.scraperapi\.com', port: 8001, type: 'HTTP'.*creds: \['password'\]/);
  const card = UI.split('\n').find((l) => l.includes("key: 'scraperapi'"));
  assert.doesNotMatch(card, /proto: true|socksPort/, 'no SOCKS5 is documented');
});

test('fetchScraperApiPool: sticky is refused with Premium, and never turns TLS off globally', () => {
  const m = IPC.match(/async function fetchScraperApiPool[\s\S]*?\r?\n}\r?\n/);
  assert.ok(m);
  assert.match(m[0], /cannot be used with Premium/);
  assert.doesNotMatch(m[0], /rejectUnauthorized|ignore-certificate/);
});
