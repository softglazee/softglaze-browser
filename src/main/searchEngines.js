'use strict';
// Default search engine for a profile's browser (the address bar).
//
// Why this exists: the bundled anti-detect Chromium (ungoogled-chromium) ships "No Search" (template
// http://{searchTerms}) as its default engine and no Google at all, so a typed phrase became
// http://test%20keyword. Chromium protects the default-engine preference with MACs (planted values are
// dropped) and policy shows "Managed by your organization", but an unpacked extension that declares
// chrome_settings_overrides.search_provider with is_default does take effect, so the profile's own
// extension carries the engine. Real Chrome and Chrome for Testing already default to Google.

const GOOGLE = 'google';
const DEFAULT_ENGINE_ID = GOOGLE;

// Plain google.com on purpose: Chromium/Google localise it, and a country domain chosen here could
// contradict the profile's proxy country.
const ENGINES = {
  google: {
    name: 'Google', keyword: 'google.com',
    searchUrl: 'https://www.google.com/search?q={searchTerms}',
    suggestUrl: 'https://www.google.com/complete/search?client=chrome&q={searchTerms}',
    faviconUrl: 'https://www.google.com/favicon.ico'
  },
  bing: {
    name: 'Bing', keyword: 'bing.com',
    searchUrl: 'https://www.bing.com/search?q={searchTerms}',
    suggestUrl: 'https://www.bing.com/osjson.aspx?query={searchTerms}',
    faviconUrl: 'https://www.bing.com/favicon.ico'
  },
  duckduckgo: {
    name: 'DuckDuckGo', keyword: 'duckduckgo.com',
    searchUrl: 'https://duckduckgo.com/?q={searchTerms}',
    suggestUrl: 'https://duckduckgo.com/ac/?q={searchTerms}&type=list',
    faviconUrl: 'https://duckduckgo.com/favicon.ico'
  },
  yahoo: {
    name: 'Yahoo', keyword: 'search.yahoo.com',
    searchUrl: 'https://search.yahoo.com/search?p={searchTerms}',
    suggestUrl: 'https://search.yahoo.com/sugg/chrome?output=fxjson&appid=crmas_sfp&command={searchTerms}',
    faviconUrl: 'https://search.yahoo.com/favicon.ico'
  },
  yandex: {
    name: 'Yandex', keyword: 'yandex.com',
    searchUrl: 'https://yandex.com/search/?text={searchTerms}',
    suggestUrl: 'https://suggest.yandex.com/suggest-ff.cgi?part={searchTerms}',
    faviconUrl: 'https://yandex.com/favicon.ico'
  },
  brave: {
    name: 'Brave Search', keyword: 'search.brave.com',
    searchUrl: 'https://search.brave.com/search?q={searchTerms}',
    suggestUrl: 'https://search.brave.com/api/suggest?q={searchTerms}',
    faviconUrl: 'https://search.brave.com/favicon.ico'
  },
  ecosia: {
    name: 'Ecosia', keyword: 'ecosia.org',
    searchUrl: 'https://www.ecosia.org/search?q={searchTerms}',
    suggestUrl: 'https://ac.ecosia.org/autocomplete?q={searchTerms}&type=list',
    faviconUrl: 'https://www.ecosia.org/favicon.ico'
  },
  startpage: {
    name: 'Startpage', keyword: 'startpage.com',
    searchUrl: 'https://www.startpage.com/do/dsearch?query={searchTerms}',
    suggestUrl: 'https://www.startpage.com/osuggestions?q={searchTerms}',
    faviconUrl: 'https://www.startpage.com/favicon.ico'
  }
};

const ENGINE_IDS = Object.keys(ENGINES);

// '' / 'default' / anything unknown -> 'default' (follow the app-wide choice, else Google).
function normalizeEngineChoice(value) {
  const v = String(value == null ? '' : value).trim().toLowerCase();
  return ENGINES[v] ? v : 'default';
}

function validTemplate(t) {
  const s = String(t || '');
  return /^https?:\/\//i.test(s) && s.includes('{searchTerms}');
}

// Precedence: this profile's choice, the app-wide choice, a custom template (the older searchUrl
// setting), then Google. Never returns null.
function resolveSearchEngine(profileChoice, globalChoice, legacySearchUrl) {
  let id = normalizeEngineChoice(profileChoice);
  if (id === 'default') id = normalizeEngineChoice(globalChoice);
  if (id !== 'default') return { id, ...ENGINES[id] };
  if (validTemplate(legacySearchUrl)) {
    let keyword = 'custom';
    try { keyword = new URL(String(legacySearchUrl).replace('{searchTerms}', 'x')).hostname; } catch (e) { /* keep */ }
    return { id: 'custom', name: 'Search', keyword, searchUrl: String(legacySearchUrl), suggestUrl: '', faviconUrl: '' };
  }
  return { id: DEFAULT_ENGINE_ID, ...ENGINES[DEFAULT_ENGINE_ID] };
}

// The chrome_settings_overrides block for the profile extension's manifest.
function chromiumSearchProvider(engine) {
  const e = engine || ENGINES[DEFAULT_ENGINE_ID];
  const provider = {
    name: e.name,
    keyword: e.keyword,
    search_url: e.searchUrl,
    encoding: 'UTF-8',
    is_default: true
  };
  if (e.suggestUrl) provider.suggest_url = e.suggestUrl;
  // The manifest requires favicon_url; fall back to a Google-hosted generic path only if none is known.
  provider.favicon_url = e.faviconUrl || 'https://www.google.com/favicon.ico';
  return { search_provider: provider };
}

// Real Chrome ignores an unpacked extension's engine, so for a non-Google choice the omnibox's own
// Google search (sourceid=chrome) is sent on to the chosen engine instead. A search typed on
// google.com itself carries no sourceid=chrome and is never touched. Returns a URL or null.
function rewriteChromeOmniboxSearch(rawUrl, engine) {
  if (!engine || engine.id === GOOGLE || !validTemplate(engine.searchUrl)) return null;
  let u;
  try { u = new URL(String(rawUrl || '')); } catch (e) { return null; }
  if (u.protocol !== 'https:') return null;
  if (!/^(www\.)?google\.[a-z.]{2,}$/i.test(u.hostname) || u.pathname !== '/search') return null;
  if (u.searchParams.get('sourceid') !== 'chrome') return null;
  const q = u.searchParams.get('q');
  if (!q) return null;
  return engine.searchUrl.replace('{searchTerms}', encodeURIComponent(q).replace(/%20/g, '+'));
}

module.exports = {
  ENGINES, ENGINE_IDS, DEFAULT_ENGINE_ID,
  normalizeEngineChoice, resolveSearchEngine, chromiumSearchProvider, rewriteChromeOmniboxSearch
};
