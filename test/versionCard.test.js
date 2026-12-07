'use strict';
// 1.0.30: the Dashboard "SoftGlaze version" card, the phone card and the quick links. Covers the
// on-demand release check (newer / same / older / garbage / offline, rate limit), channel detection,
// the fixed link list, the renderer's badge logic, the wiring and the en / es strings.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const vi = require('../src/main/versionInfo');
const loadLib = () => import(pathToFileURL(path.join(ROOT, 'src', 'renderer', 'lib', 'versionCard.mjs')).href);

const rel = (v, extra = {}) => JSON.stringify({ version: v, url: 'https://browser.softglaze.com/download', releasedOn: '2026-12-01', notes: 'Notes', ...extra });

test('evaluateRelease: newer, same, older, garbage', () => {
  assert.equal(vi.evaluateRelease(rel('1.0.30'), '1.0.29').status, 'update');
  assert.equal(vi.evaluateRelease(rel('1.0.30'), '1.0.29').latest, '1.0.30');
  assert.equal(vi.evaluateRelease(rel('1.0.29'), '1.0.29').status, 'latest');
  assert.equal(vi.evaluateRelease(rel('1.0.28'), '1.0.29').status, 'ahead');
  assert.equal(vi.evaluateRelease(rel('1.0.10'), '1.0.9').status, 'update');
  for (const bad of ['', '<html>Checking your browser</html>', '{"version":"x"}', rel('1.0.30', { url: 'http://evil.example/x' }), rel('1.0.30', { url: 'https://evil.example/download' }), 'null', '[]']) {
    const r = vi.evaluateRelease(bad, '1.0.29');
    assert.equal(r.status, 'unknown', String(bad));
    assert.equal(r.url, null);
  }
  assert.equal(vi.evaluateRelease(rel('1.0.30'), 'not-a-version').status, 'unknown');
});

test('checker: reports, never throws, offline is unknown', async () => {
  let n = 0;
  const c = vi.createChecker({ fetchText: async () => { n += 1; return rel('1.0.30'); }, currentVersion: () => '1.0.29', now: () => 1000 });
  const r = await c.check();
  assert.equal(r.ok, true); assert.equal(r.status, 'update'); assert.equal(r.current, '1.0.29'); assert.equal(r.checkedAt, 1000); assert.equal(r.rateLimited, false);
  const off = vi.createChecker({ fetchText: async () => { throw new Error('ENOTFOUND'); }, currentVersion: () => '1.0.29', now: () => 5 });
  const o = await off.check();
  assert.equal(o.ok, false); assert.equal(o.status, 'unknown'); assert.equal(o.checkedAt, 5);
  const junk = vi.createChecker({ fetchText: async () => 'garbage', currentVersion: () => '1.0.29' });
  assert.equal((await junk.check()).ok, false);
});

test('checker: manual checks are rate-limited to one per 30 s, concurrent calls share one fetch', async () => {
  let t = 10000; let n = 0;
  const c = vi.createChecker({ fetchText: async () => { n += 1; return rel('1.0.29'); }, currentVersion: () => '1.0.29', now: () => t });
  const [a, b] = await Promise.all([c.check(), c.check()]);
  assert.equal(n, 1); assert.equal(a.status, 'latest'); assert.equal(b.status, 'latest');
  t += 10000;
  const limited = await c.check();
  assert.equal(n, 1); assert.equal(limited.rateLimited, true); assert.equal(limited.status, 'latest'); assert.ok(limited.retryInMs > 0 && limited.retryInMs <= vi.MANUAL_CHECK_GAP_MS);
  t += vi.MANUAL_CHECK_GAP_MS;
  const again = await c.check();
  assert.equal(n, 2); assert.equal(again.rateLimited, false);
});

test('channel detection', () => {
  assert.equal(vi.detectChannel({ isPackaged: true, windowsStore: true, installChannel: 'website' }), 'store');
  assert.equal(vi.detectChannel({ isPackaged: true, installChannel: 'store' }), 'store');
  assert.equal(vi.detectChannel({ isPackaged: false, installChannel: 'website' }), 'dev');
  assert.equal(vi.detectChannel({ isPackaged: true, installChannel: 'website' }), 'website');
  assert.equal(vi.detectChannel({ isPackaged: true, installChannel: 'base' }), 'owner');
});

test('buildInfo holds build facts only', () => {
  const i = vi.buildInfo({ version: '1.0.29', isPackaged: true, installChannel: 'website', platform: 'win32', arch: 'x64', versions: { electron: '33.0.0', chrome: '130.0', node: '20', secret: 'x' } });
  assert.deepEqual(Object.keys(i).sort(), ['arch', 'channel', 'chrome', 'electron', 'node', 'os', 'storeProductId', 'version']);
});

test('links: fixed list; openLink refuses anything that is not a key', async () => {
  assert.equal(vi.LINKS.storeWeb, 'https://apps.microsoft.com/detail/9NQZMTHN87CB');
  assert.equal(vi.LINKS.storeApp, 'ms-windows-store://pdp/?productid=9NQZMTHN87CB');
  assert.equal(vi.LINKS.googlePlay, 'https://play.google.com/store/apps/details?id=com.softglaze.mobile');
  for (const [k, u] of Object.entries(vi.LINKS)) assert.ok(/^(https:\/\/|ms-windows-store:\/\/pdp\/)/.test(u), k);
  const opened = [];
  const open = async (u) => { opened.push(u); };
  assert.deepEqual(await vi.openLink('docs', open), { ok: true });
  for (const bad of ['https://evil.example', 'toString', '__proto__', '', null, undefined, 5, {}]) assert.equal((await vi.openLink(bad, open)).ok, false);
  assert.deepEqual(opened, ['https://browser.softglaze.com/docs']);
  assert.equal((await vi.openLink('docs', async () => { throw new Error('no app'); })).ok, false);
});

test('renderer badge logic', async () => {
  const L = await loadLib();
  assert.deepEqual(L.deriveBadge({}), { kind: 'idle' });
  assert.equal(L.deriveBadge({ checking: true }).kind, 'checking');
  assert.deepEqual(L.deriveBadge({ check: { status: 'update', latest: '1.0.30' } }), { kind: 'update', version: '1.0.30' });
  assert.equal(L.deriveBadge({ check: { status: 'latest' } }).kind, 'latest');
  assert.equal(L.deriveBadge({ check: { status: 'ahead' } }).kind, 'latest');
  assert.equal(L.deriveBadge({ check: { status: 'unknown', ok: false } }).kind, 'unknown');
  assert.deepEqual(L.deriveBadge({ updater: { active: true, status: 'downloading', percent: 40, version: '1.0.30' } }), { kind: 'downloading', version: '1.0.30', percent: 40 });
  assert.equal(L.deriveBadge({ updater: { active: true, status: 'downloaded', version: '1.0.30' }, check: { status: 'latest' } }).kind, 'ready');
  assert.equal(L.deriveBadge({ updater: { active: false, status: 'downloaded' } }).kind, 'idle', 'an inactive updater is ignored');
  assert.equal(L.channelKey('store'), 'channelStore'); assert.equal(L.channelKey('owner'), 'channelOwner'); assert.equal(L.channelKey('dev'), 'channelDev'); assert.equal(L.channelKey('x'), 'channelWebsite');
  assert.equal(L.downloadActions('store').website, false); assert.equal(L.downloadActions('website').website, true);
  const txt = L.versionInfoText({ version: '1.0.29', channel: 'website', os: 'win32', arch: 'x64', electron: '33', chrome: '130' }, 'Website download');
  assert.equal(txt, 'SoftGlaze Browser 1.0.29\nChannel: Website download\nOS: win32 x64\nElectron: 33\nChromium: 130');
  assert.equal(L.pairedPhones(null), null);
  assert.deepEqual(L.pairedPhones({ enabled: false }), { enabled: false, count: 0 });
  assert.equal(L.pairedPhones({ enabled: true, devices: [{}, {}] }).count, 2);
});

test('wiring: handlers, preload, api, dashboard, settings, strings', () => {
  const IPC = read('src', 'main', 'ipcHandlers.js');
  for (const k of ['UPDATER_VERSION_INFO', 'UPDATER_CHECK_RELEASE', 'UPDATER_OPEN_LINK', 'UPDATER_PLAY_QR']) assert.ok(IPC.includes(`registerHandler(CHANNELS.${k}`), k);
  assert.match(read('src', 'preload', 'preload.js'), /openLink: \(key\) =>/);
  assert.match(read('src', 'renderer', 'lib', 'softglazeApi.js'), /checkRelease: \(\) =>/);
  const dash = read('src', 'renderer', 'pages', 'DashboardPage.jsx');
  assert.match(dash, /<VersionCard variant="dashboard" \/>/); assert.match(dash, /<PhoneCard \/>/); assert.match(dash, /<QuickLinksRow \/>/);
  assert.match(read('src', 'renderer', 'pages', 'SettingsPage.jsx'), /<VersionCard variant="settings" \/>/);
  assert.ok(!/checkRelease|versionInfo/.test(read('src', 'main', 'updater.js')), 'updater.js untouched');
  const en = JSON.parse(read('src', 'renderer', 'i18n', 'locales', 'en', 'versionCard.json'));
  const es = JSON.parse(read('src', 'renderer', 'i18n', 'locales', 'es', 'versionCard.json'));
  const keys = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`]));
  assert.deepEqual(keys(es).sort(), keys(en).sort());
  assert.ok(!/[\u2013\u2014]/.test(JSON.stringify(en) + JSON.stringify(es)), 'no dashes in the strings');
});
