'use strict';
// Default search engine of a profile's browser.
//
// Bug (1.0.32): the bundled anti-detect Chromium (ungoogled-chromium) defaults to "No Search"
// (template http://{searchTerms}) with no Google, so typing `test keyword` opened
// http://test%20keyword/. The default-engine pref is MAC-protected and policy shows "Managed by", so
// the profile's own extension now declares the engine (chrome_settings_overrides.search_provider).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  ENGINES, ENGINE_IDS, normalizeEngineChoice, resolveSearchEngine, chromiumSearchProvider, rewriteChromeOmniboxSearch
} = require('../src/main/searchEngines');
const engine = require('../src/main/browserEngine');

test('the eight offered engines all have a usable template', () => {
  assert.deepEqual(ENGINE_IDS, ['google', 'bing', 'duckduckgo', 'yahoo', 'yandex', 'brave', 'ecosia', 'startpage']);
  for (const id of ENGINE_IDS) {
    const e = ENGINES[id];
    assert.match(e.searchUrl, /^https:\/\/[^ ]*\{searchTerms\}/, id);
    assert.ok(e.name && e.keyword && e.faviconUrl, id);
    if (e.suggestUrl) assert.match(e.suggestUrl, /^https:\/\/.*\{searchTerms\}/, id);
  }
});

test('Google is the default and uses plain google.com (no country domain)', () => {
  const e = resolveSearchEngine(undefined, undefined, undefined);
  assert.equal(e.id, 'google');
  assert.equal(e.searchUrl, 'https://www.google.com/search?q={searchTerms}');
  assert.equal(resolveSearchEngine('default', '', '').id, 'google');
  assert.equal(resolveSearchEngine('nonsense', null, null).id, 'google');
});

test('precedence: profile choice, then app-wide, then custom template, then Google', () => {
  assert.equal(resolveSearchEngine('bing', 'yahoo', 'https://x.test/?q={searchTerms}').id, 'bing');
  assert.equal(resolveSearchEngine('default', 'yahoo', 'https://x.test/?q={searchTerms}').id, 'yahoo');
  const custom = resolveSearchEngine('default', 'default', 'https://x.test/?q={searchTerms}');
  assert.equal(custom.id, 'custom');
  assert.equal(custom.keyword, 'x.test');
  assert.equal(resolveSearchEngine('default', 'default', 'https://x.test/').id, 'google', 'a template without the placeholder is ignored');
  assert.equal(normalizeEngineChoice(' DuckDuckGo '), 'duckduckgo');
});

test('the manifest block is what Chromium accepts for a default engine', () => {
  const { search_provider: p } = chromiumSearchProvider(resolveSearchEngine('duckduckgo'));
  assert.equal(p.is_default, true);
  assert.equal(p.encoding, 'UTF-8');
  assert.equal(p.search_url, 'https://duckduckgo.com/?q={searchTerms}');
  assert.ok(p.name && p.keyword && p.favicon_url);
});

test('real Chrome: only the omnibox Google search is sent on, and only for a non-Google engine', () => {
  const bing = resolveSearchEngine('bing');
  assert.equal(
    rewriteChromeOmniboxSearch('https://www.google.com/search?q=test+keyword&sourceid=chrome&ie=UTF-8', bing),
    'https://www.bing.com/search?q=test+keyword'
  );
  assert.equal(rewriteChromeOmniboxSearch('https://www.google.com/search?q=a%26b&sourceid=chrome', bing), 'https://www.bing.com/search?q=a%26b');
  // A search typed on google.com itself, other Google pages, non-search URLs: untouched.
  assert.equal(rewriteChromeOmniboxSearch('https://www.google.com/search?q=hi', bing), null);
  assert.equal(rewriteChromeOmniboxSearch('https://www.google.com/maps?sourceid=chrome&q=x', bing), null);
  assert.equal(rewriteChromeOmniboxSearch('https://example.com/search?q=hi&sourceid=chrome', bing), null);
  assert.equal(rewriteChromeOmniboxSearch('http://www.google.com/search?q=hi&sourceid=chrome', bing), null);
  assert.equal(rewriteChromeOmniboxSearch('https://www.google.com/search?q=hi&sourceid=chrome', resolveSearchEngine('google')), null);
  assert.equal(rewriteChromeOmniboxSearch('', bing), null);
});

test('the profile extension carries the engine only when asked, and clears it afterwards', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-se-'));
  try {
    const fp = { nativeEngine: true };
    const ext = await engine.writeFingerprintExtension(dir, fp, { searchProvider: chromiumSearchProvider(resolveSearchEngine('default')) });
    const m1 = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
    assert.equal(m1.chrome_settings_overrides.search_provider.is_default, true);
    assert.equal(m1.chrome_settings_overrides.search_provider.search_url, 'https://www.google.com/search?q={searchTerms}');
    // Same profile dir later launched without it (e.g. real Chrome): no stale override remains.
    await engine.writeFingerprintExtension(dir, fp, { searchProvider: null });
    const m2 = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
    assert.equal(m2.chrome_settings_overrides, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('every locale carries the new editor strings', () => {
  const root = path.join(__dirname, '..', 'src', 'renderer', 'i18n', 'locales');
  const locales = fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, 'profiles.json')));
  assert.ok(locales.length >= 18);
  for (const l of locales) {
    const a = JSON.parse(fs.readFileSync(path.join(root, l, 'profiles.json'), 'utf8')).advanced;
    for (const k of ['searchEngine', 'searchEngineDefault', 'searchEngineHint']) assert.ok(a[k] && a[k].length > 3, `${l}.${k}`);
  }
});
