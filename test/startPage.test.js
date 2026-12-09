'use strict';
// The profile start page (src/main/startPage): self-contained, escaped, site look, tools and credits.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { renderStartPage, hostedStartUrl, profileSummary, FREE_TOOLS } = require('../src/main/startPage');
const engine = require('../src/main/browserEngine');

const html = renderStartPage({
  title: 'Shop <b>1</b>', profileId: 7, proxyLabel: 'gw.example:823',
  geo: { query: '1.2.3.4', country: 'United Kingdom', countryCode: 'GB', regionName: 'England', city: 'London', zip: 'EC2A', lat: 51.5, lon: -0.12, isp: 'BT', timezone: 'Europe/London' },
  startPageLinks: [{ label: 'Mail', url: 'https://mail.example.com/' }, { label: 'bad', url: 'javascript:alert(1)' }],
  appVersion: '1.0.34'
});

test('loads nothing for itself: fonts and logo are inlined', () => {
  assert.doesNotMatch(html, /<link[^>]+href=/i);
  const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
  assert.doesNotMatch(css, /url\((?!data:|#)/i, 'only inline data and in-page references (#sgBlur)');
  assert.match(html, /@font-face\{font-family:"IBM Plex Sans"/);
  assert.match(html, /src="data:image\/png;base64,/);
});

test('values are escaped and only http(s) start links are kept', () => {
  assert.match(html, /Shop &lt;b&gt;1&lt;\/b&gt;/);
  assert.doesNotMatch(html, /javascript:alert/);
  assert.match(html, /href="https:\/\/mail\.example\.com\/"/);
});

test('all ten free tools link to browser.softglaze.com, with the credits footer', () => {
  assert.equal(FREE_TOOLS.length, 10);
  for (const t of FREE_TOOLS) assert.ok(html.includes(`https://browser.softglaze.com/tools/${t.slug}/`), t.slug);
  assert.match(html, /Developed by SoftGlaze LLC and Azhar Ali\./);
  assert.match(html, /SoftGlaze Browser<span id="p-ver"> 1\.0\.34<\/span>/);
});

test('site look: brand colours in light and dark, small corners, only the hero fade and the refresh spin', () => {
  assert.match(html, /--ground:light-dark\(#f5f7fb,#07090f\)/);
  assert.match(html, /--brand:#2b7fff/);
  assert.equal((html.match(/gradient\(/g) || []).length, 1, 'one gradient: the fade behind the hero text');
  assert.deepEqual(html.match(/@keyframes [a-z]+/g), ['@keyframes sgspin']);
  assert.match(html, /prefers-reduced-motion:reduce/);
  assert.doesNotMatch(html, /backdrop-filter/);
  const radii = [...html.matchAll(/border-radius:(\d+)px/g)].map((m) => Number(m[1]));
  assert.ok(radii.length && radii.every((r) => r <= 8), radii.join(','));
});

test('the launcher writes it as the profile start page', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-start-'));
  try {
    const url = await engine.generateStartPage(dir, { title: 'P1', profileId: 1, proxyLabel: 'none', geo: null });
    assert.match(url, /^file:\/\/.*start\.html$/);
    assert.match(fs.readFileSync(path.join(dir, 'start.html'), 'utf8'), /Consistency checks/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('world map hero: inlined land dots, pin from the exit coordinates, never the computer', () => {
  const pts = JSON.parse(/"pts":(\[[^\]]*\])/.exec(html)[1]);
  assert.ok(pts.length / 2 > 2000, 'Natural Earth land dots are inlined');
  assert.match(html, /<canvas id="sg-dots" aria-hidden="true">/);
  assert.match(html, /id="sg-pin"/);
  assert.match(html, /"lat":51\.5,"lon":-0\.12/);
  assert.doesNotMatch(html, /id=\"(home|me|you)\"/, 'no marker for the computer itself');
});

test('full area address with postcode, and a refresh button that checks the proxy again', () => {
  assert.match(html, /fields=status,country,countryCode,regionName,city,zip,lat,lon,isp,timezone,query/);
  assert.match(html, /"zip":"EC2A"/);
  assert.match(html, /<button type="button" class="recheck" id="recheck"[^>]*aria-label="Check the proxy again"/);
  assert.match(html, /aria-live="polite"/);
});

test('theme switch: Auto, Light and Dark, remembered', () => {
  for (const t of ['auto', 'light', 'dark']) assert.match(html, new RegExp(`data-t="${t}"`));
  assert.match(html, /sg-start-theme/);
  assert.match(html, /:root\[data-theme=light\]\{color-scheme:light\}/);
});

test('launch-time IP lookups ask for the postcode too', () => {
  const ENGINE = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'browserEngine.js'), 'utf8');
  const urls = (ENGINE.match(/ip-api\.com\/json\/\?fields=[a-zA-Z,]+/g) || []).filter((u) => u.includes('regionName'));
  assert.ok(urls.length >= 3);
  for (const u of urls) assert.match(u, /,zip,/);
});

test('map dots: every colour, glow, pulled toward the pointer, still when motion is reduced', () => {
  assert.match(html, /hsla\(' \+ hh \+/, 'one hue per bucket round the colour wheel');
  assert.match(html, /addEventListener\('pointermove'/);
  assert.match(html, /addEventListener\('pointerdown'/, 'a click sends a ripple');
  assert.match(html, /prefers-reduced-motion: reduce/);
  assert.match(html, /if \(still\) \{ draw\(\); return; \}/, 'no animation loop with reduced motion');
});

test('exit IP in Inter Black 900', () => {
  assert.match(html, /@font-face\{font-family:"Inter";font-style:normal;font-weight:900;/);
  assert.match(html, /\.ip\{font:900 /);
});

const cfg = { navPlatform: 'Win32', langs: ['en-GB', 'en'], uiLocale: 'en-GB', timezone: 'Europe/London', cores: 8, mem: 8, memNative: 16, nativeEngine: true,
  screenW: 1920, screenH: 1080, availW: 1920, availH: 1032, webglVendor: 'Google Inc. (NVIDIA)', webglRenderer: 'ANGLE (NVIDIA)', webgpuDisabled: true, seed: 123456789,
  webrtcMode: 'Replace', webrtcReplaceIp: '81.2.69.160', dnt: '1', gpc: false, mediaDevices: true, mediaSet: { mics: [1], spks: [1, 2], cams: [] }, speechVoices: true, portScan: true,
  fontsHidden: ['Secret Font'], noise: { canvas: false, webgl: true, audio: true, clientRects: true } };

test('profile summary: what the profile is set to, never its seed or font lists', () => {
  const fp = profileSummary(cfg, { os: 'Windows', engine: 'SoftGlaze anti-detect Chromium 150', fonts: 'Real' });
  assert.deepEqual(fp.lg, ['en-GB', 'en']);
  assert.equal(fp.tz, 'Europe/London'); assert.equal(fp.cpu, 8); assert.equal(fp.mem, 16, 'the native engine reports the exact RAM');
  assert.deepEqual(fp.sc, [1920, 1080]); assert.deepEqual(fp.md, { mic: 1, spk: 2, cam: 0 });
  assert.equal(fp.gpu, 'off'); assert.equal(fp.dnt, '1'); assert.equal(fp.gn, 1);
  assert.deepEqual(fp.nz, { cv: false, wg: true, au: true, cr: true });
  assert.equal(fp.ua, undefined, 'no UA to compare when the engine sets it');
  const json = JSON.stringify(fp);
  assert.doesNotMatch(json, /123456789|Secret Font/);
  const real = profileSummary({ cores: null, mem: null, timezone: null, dnt: null });
  assert.equal(real.cpu, null); assert.equal(real.tz, null); assert.equal(real.mem, null);
});

test('what websites can read: about 60 values in 8 groups, the profile column only with profile data', () => {
  const fp = profileSummary(cfg, { os: 'Windows' });
  const withFp = renderStartPage({ title: 'A', profileId: 1, proxyLabel: 'p', geo: null, fp });
  assert.match(withFp, /<section class="panel rd" id="rd"/);
  assert.match(withFp, /"tz":"Europe\/London"/);
  assert.match(html, /<section class="panel rd noset" id="rd"/, 'no profile data: live values only');
  const keys = (withFp.match(/RD\.add\(\d, '[a-z0-9]+'/g) || []).length;
  assert.ok(keys >= 55, String(keys));
  for (const g of ['Browser and system', 'Language and time', 'Screen and display', 'Hardware and graphics', 'Audio, video and devices', 'Fingerprint surfaces', 'Privacy and automation', 'Network']) assert.ok(withFp.includes(`'${g}'`), g);
  assert.match(withFp, /id="rd-copy">Copy all</);
});

test('hosted address carries the profile summary after the #', () => {
  const fp = profileSummary(cfg, { os: 'Windows' });
  const url = hostedStartUrl({ title: 'A', profileId: 1, proxyLabel: 'p', geo: null, fp });
  const b = url.split('#d=')[1].replace(/-/g, '+').replace(/_/g, '/');
  const d = JSON.parse(Buffer.from(b, 'base64').toString('utf8'));
  assert.equal(d.f.tz, 'Europe/London');
  assert.ok(url.length < 4000, String(url.length));
});
