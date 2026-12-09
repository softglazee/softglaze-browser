'use strict';
// The profile start page (src/main/startPage): self-contained, escaped, site look, tools and credits.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { renderStartPage, FREE_TOOLS } = require('../src/main/startPage');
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
  assert.ok((html.match(/<circle cx=/g) || []).length > 2000, 'Natural Earth land dots are inlined');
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
