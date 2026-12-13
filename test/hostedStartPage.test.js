'use strict';
// The hosted start page (start.softglaze.net): profile details after the # only, no referrer, noindex,
// and the launcher falls back to the local copy when the site does not load.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { hostedStartUrl, HOSTED_START_URL, renderStartPage } = require('../src/main/startPage');
const { openHostedStartPage } = require('../src/main/browserEngine');

const decode = (url) => {
  const m = /#d=([A-Za-z0-9_-]+)$/.exec(url);
  assert.ok(m, url);
  return JSON.parse(Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
};

test('everything about the profile goes after the #, never in the path or query', () => {
  const url = hostedStartUrl({ title: 'Shop Ünïcode 1', profileId: 7, proxyLabel: 'HTTP gw.example:823', appVersion: '1.0.36',
    geo: { query: '1.2.3.4', country: 'United Kingdom', countryCode: 'GB', regionName: 'England', city: 'London', zip: 'EC2A', lat: 51.5, lon: -0.12, isp: 'BT', timezone: 'Europe/London' },
    startPageLinks: [{ label: 'Mail', url: 'https://mail.example.com/' }, { label: 'bad', url: 'javascript:alert(1)' }] });
  assert.ok(url.startsWith(`${HOSTED_START_URL}#d=`));
  const u = new URL(url);
  assert.equal(u.pathname, '/'); assert.equal(u.search, '');
  const d = decode(url);
  assert.equal(d.t, 'Shop Ünïcode 1'); assert.equal(d.i, 7); assert.equal(d.p, 'HTTP gw.example:823'); assert.equal(d.v, '1.0.36');
  assert.deepEqual(d.g, { ip: '1.2.3.4', country: 'United Kingdom', cc: 'GB', region: 'England', city: 'London', zip: 'EC2A', lat: 51.5, lon: -0.12, isp: 'BT', tz: 'Europe/London' });
  assert.deepEqual(d.l, [{ u: 'https://mail.example.com/', n: 'Mail' }]);
});

test('the page tells sites nothing about where a click came from, and asks not to be indexed', () => {
  const html = renderStartPage({});
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  assert.match(html, /<meta name="robots" content="noindex, nofollow, noarchive">/);
  for (const a of html.match(/<a class="cell"[^>]*>/g) || []) assert.match(a, /rel="noreferrer noopener"/);
  // On https only https lookups are made; ip-api (http only) is used by the local copy.
  assert.match(html, /var viaHttp = location\.protocol !== 'https:'/);
});

test('hosted site build: noindex, no-referrer, strict CSP allowing only the IP lookups', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-start-site.js'), 'utf8');
  assert.match(src, /X-Robots-Tag "noindex, nofollow, noarchive"/);
  assert.match(src, /Referrer-Policy "no-referrer"/);
  assert.match(src, /connect-src https:\/\/ipwho\.is https:\/\/get\.geojs\.io/);
  assert.match(src, /Disallow: \//);
});

const fakePage = (behaviour) => ({
  _url: 'about:blank',
  url() { return this._url; },
  async goto(url) {
    if (behaviour === 'timeout') throw new Error('Navigation timeout of 12000 ms exceeded');
    this._url = url;
    return { ok: () => behaviour === 'ok', status: () => ({ ok: 200, cached: 304 }[behaviour] || 503) };
  }
});

test('launcher: hosted page used when it loads (fresh or cached 304), local copy when it errors or times out', async () => {
  const url = hostedStartUrl({ title: 'P', profileId: 1 });
  assert.equal(await openHostedStartPage(fakePage('ok'), url), true);
  assert.equal(await openHostedStartPage(fakePage('cached'), url), true);
  assert.equal(await openHostedStartPage(fakePage('503'), url), false);
  assert.equal(await openHostedStartPage(fakePage('timeout'), url), false);
});

test('setting: hosted by default, local by choice; launcher reads it', () => {
  const IPC = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipcHandlers.js'), 'utf8');
  assert.match(IPC, /startPageSource: 'hosted'/);
  const ENGINE = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'browserEngine.js'), 'utf8');
  assert.match(ENGINE, /if \(browserSettings\.startPageSource !== 'local'\)/);
  const root = path.join(__dirname, '..', 'src', 'renderer', 'i18n', 'locales');
  for (const l of fs.readdirSync(root)) {
    const f = path.join(root, l, 'settingsExtra.json');
    if (!fs.existsSync(f)) continue;
    const o = JSON.parse(fs.readFileSync(f, 'utf8')).onStartup;
    for (const k of ['sourceLabel', 'sourceHosted', 'sourceLocal', 'sourceHint']) assert.ok(o[k] && o[k].length > 3, `${l}.${k}`);
  }
});
