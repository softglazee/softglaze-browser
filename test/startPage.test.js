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
  geo: { query: '1.2.3.4', country: 'United Kingdom', countryCode: 'GB', regionName: 'England', city: 'London', isp: 'BT', timezone: 'Europe/London' },
  startPageLinks: [{ label: 'Mail', url: 'https://mail.example.com/' }, { label: 'bad', url: 'javascript:alert(1)' }],
  appVersion: '1.0.34'
});

test('loads nothing for itself: fonts and logo are inlined', () => {
  assert.doesNotMatch(html, /<link[^>]+href=/i);
  const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
  assert.doesNotMatch(css, /url\((?!data:)/i);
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
  assert.match(html, /SoftGlaze Browser 1\.0\.34/);
});

test('site look: brand colours, small corners, no gradients or animations', () => {
  assert.match(html, /--ground:#07090f/);
  assert.match(html, /--brand:#2b7fff/);
  assert.doesNotMatch(html, /gradient\(|@keyframes|backdrop-filter/);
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
