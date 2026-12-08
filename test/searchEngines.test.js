'use strict';
// Default search engine of a profile's browser.
//
// Bug (1.0.32): the bundled anti-detect Chromium (ungoogled-chromium) defaults to "No Search"
// (template http://{searchTerms}) with no Google, so typing `test keyword` opened
// http://test%20keyword/.
// Bug (1.0.33): the fix put the engine in the profile extension (chrome_settings_overrides). Chromium
// then asked "Did you mean to change your search settings?" and "Change it back" disabled the extension
// that carries the fingerprint script. The engine is now the profile's own signed setting; the
// extension must never declare it again. Default is DuckDuckGo (Google 429s /search on shared proxies).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  ENGINES, ENGINE_IDS, normalizeEngineChoice, resolveSearchEngine, chromiumSearchProvider, rewriteChromeOmniboxSearch,
  templateUrlData, noSearchRescueUrl, sameEngineData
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

test('DuckDuckGo is the default; Google stays selectable on plain google.com', () => {
  const e = resolveSearchEngine(undefined, undefined, undefined);
  assert.equal(e.id, 'duckduckgo');
  assert.equal(e.searchUrl, 'https://duckduckgo.com/?q={searchTerms}');
  assert.equal(resolveSearchEngine('default', '', '').id, 'duckduckgo');
  assert.equal(resolveSearchEngine('nonsense', null, null).id, 'duckduckgo');
  assert.equal(resolveSearchEngine('google').searchUrl, 'https://www.google.com/search?q={searchTerms}');
});

test('precedence: profile choice, then app-wide, then custom template, then DuckDuckGo', () => {
  assert.equal(resolveSearchEngine('bing', 'yahoo', 'https://x.test/?q={searchTerms}').id, 'bing');
  assert.equal(resolveSearchEngine('default', 'yahoo', 'https://x.test/?q={searchTerms}').id, 'yahoo');
  const custom = resolveSearchEngine('default', 'default', 'https://x.test/?q={searchTerms}');
  assert.equal(custom.id, 'custom');
  assert.equal(custom.keyword, 'x.test');
  assert.equal(resolveSearchEngine('default', 'default', 'https://x.test/').id, 'duckduckgo', 'a template without the placeholder is ignored');
  assert.equal(normalizeEngineChoice(' DuckDuckGo '), 'duckduckgo');
});

test('template_url_data has the shape Chromium writes, and a stable guid per engine', () => {
  const d = templateUrlData(resolveSearchEngine('bing'));
  assert.equal(d.url, 'https://www.bing.com/search?q={searchTerms}');
  assert.equal(d.short_name, 'Bing');
  assert.equal(d.keyword, 'bing.com');
  assert.deepEqual(d.input_encodings, ['UTF-8']);
  assert.match(d.synced_guid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(templateUrlData(resolveSearchEngine('bing')).synced_guid, d.synced_guid);
  assert.notEqual(templateUrlData(resolveSearchEngine('google')).synced_guid, d.synced_guid);
  // Chromium's own copy (its Web Data row id, usage) still counts as the same engine; another engine does not.
  assert.equal(sameEngineData({ ...d, id: '13', usage_count: 4, last_visited: '133' }, resolveSearchEngine('bing')), true);
  assert.equal(sameEngineData(d, resolveSearchEngine('google')), false);
  assert.equal(sameEngineData(undefined, resolveSearchEngine('bing')), false);
  // The old manifest block still builds (no caller puts it in a manifest any more).
  assert.equal(chromiumSearchProvider(resolveSearchEngine('duckduckgo')).search_provider.is_default, true);
});

test('"No Search" rescue: typed words and phrases become a search, real destinations do not', () => {
  const ddg = resolveSearchEngine();
  assert.equal(noSearchRescueUrl('http://softglaze/', ddg), 'https://duckduckgo.com/?q=softglaze');
  assert.equal(noSearchRescueUrl('http://test%20keyword/', ddg), 'https://duckduckgo.com/?q=test+keyword');
  assert.equal(noSearchRescueUrl('http://test+keyword/', ddg), 'https://duckduckgo.com/?q=test+keyword');
  assert.equal(noSearchRescueUrl('http://best%20pizza%20near%20me/', resolveSearchEngine('bing')), 'https://www.bing.com/search?q=best+pizza+near+me');
  for (const real of ['http://example.com/', 'http://localhost/', 'http://intranet:8080/', 'https://softglaze/', 'http://10/', 'http://[::1]/', 'chrome://newtab/', '']) {
    assert.equal(noSearchRescueUrl(real, ddg), null, real);
  }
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

test('the profile extension never declares a search engine (its prompt disables the extension)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-se-'));
  try {
    const fp = { nativeEngine: true };
    // Even an old caller still passing searchProvider gets no override.
    const ext = await engine.writeFingerprintExtension(dir, fp, { searchProvider: chromiumSearchProvider(resolveSearchEngine('google')) });
    const m = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
    assert.equal(m.chrome_settings_overrides, undefined);
    assert.equal(path.basename(ext), 'sg-fp-ext');
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'browserEngine.js'), 'utf8');
    assert.doesNotMatch(src, /manifest\.chrome_settings_overrides\s*=/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a profile whose extension Chromium disabled gets it back under a fresh folder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-se-'));
  try {
    const fp = { nativeEngine: true };
    const first = await engine.writeFingerprintExtension(dir, fp, {});
    // What 1.0.33's "Change it back" left behind: the Core extension disabled by user action.
    fs.mkdirSync(path.join(dir, 'Default'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Default', 'Secure Preferences'), JSON.stringify({
      extensions: { settings: { kjjjmglkaaaaaaaaaaaaaaaaaaaaaaaa: { path: first, disable_reasons: [1], location: 8 } } }
    }));
    const second = await engine.writeFingerprintExtension(dir, fp, {});
    assert.equal(path.basename(second), 'sg-fp-ext-2');
    assert.ok(fs.existsSync(path.join(second, 'fp.js')));
    assert.equal(fs.existsSync(first), false, 'the disabled folder is removed');
    // Healthy profiles keep the usual folder.
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-se-'));
    try {
      fs.mkdirSync(path.join(dir2, 'Default'), { recursive: true });
      fs.writeFileSync(path.join(dir2, 'Default', 'Secure Preferences'), JSON.stringify({
        extensions: { settings: { abc: { path: path.join(dir2, 'sg-fp-ext'), disable_reasons: [], location: 8 } } }
      }));
      assert.equal(path.basename(await engine.writeFingerprintExtension(dir2, fp, {})), 'sg-fp-ext');
    } finally { fs.rmSync(dir2, { recursive: true, force: true }); }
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
