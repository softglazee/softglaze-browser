'use strict';
// Default search engine for a profile's browser (the address bar).
//
// Why this exists: the bundled anti-detect Chromium (ungoogled-chromium) ships "No Search" (template
// http://{searchTerms}) as its default engine and no Google at all, so a typed phrase became
// http://test%20keyword. The engine is written as the profile's own protected setting
// (default_search_provider_data.template_url_data, signed by chromiumSecurePrefs.js), exactly as if the
// user had picked it in Settings: no prompt and no extension involved.
//
// Never declare it from an extension (chrome_settings_overrides): Chromium then asks "Did you mean to
// change your search settings?" and "Change it back" DISABLES that extension, the one carrying the
// profile's fingerprint script (1.0.33 shipped that; profiles lost their fingerprint script).
//
// DuckDuckGo is the default, not Google: Google answers a cookie-less /search from a shared proxy IP
// with HTTP 429 and its "unusual traffic" CAPTCHA (measured again on 9 Dec 2026 on DataImpulse UK
// residential exits: google.com loads, /search is 429; Bing and DuckDuckGo load clean). Google stays
// one click away in the profile editor.

const GOOGLE = 'google';
const DEFAULT_ENGINE_ID = 'duckduckgo';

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

// '' / 'default' / anything unknown -> 'default' (follow the app-wide choice, else DuckDuckGo).
function normalizeEngineChoice(value) {
  const v = String(value == null ? '' : value).trim().toLowerCase();
  return ENGINES[v] ? v : 'default';
}

function validTemplate(t) {
  const s = String(t || '');
  return /^https?:\/\//i.test(s) && s.includes('{searchTerms}');
}

// Precedence: this profile's choice, the app-wide choice, a custom template (the older searchUrl
// setting), then DuckDuckGo. Never returns null.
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

// Chromium's TemplateURLData dictionary (template_url_data_util.cc) for the profile's default engine,
// the same shape Chromium writes when a user picks an engine in Settings. synced_guid is derived from
// the engine, so the value (and its signature) stays the same from launch to launch.
function templateUrlData(engine) {
  const e = engine && validTemplate(engine.searchUrl) ? engine : { id: DEFAULT_ENGINE_ID, ...ENGINES[DEFAULT_ENGINE_ID] };
  const guidHex = require('node:crypto').createHash('sha256').update('softglaze-search:' + (e.id || '') + ':' + e.searchUrl).digest('hex');
  const guid = [guidHex.slice(0, 8), guidHex.slice(8, 12), '4' + guidHex.slice(13, 16), '8' + guidHex.slice(17, 20), guidHex.slice(20, 32)].join('-');
  return {
    alternate_urls: [],
    contextual_search_url: '',
    created_from_play_api: false,
    date_created: '0',
    doodle_url: '',
    enforced_by_policy: false,
    favicon_url: e.faviconUrl || '',
    featured_by_policy: false,
    id: '0',
    image_search_branding_label: '',
    image_translate_source_language_param_key: '',
    image_translate_target_language_param_key: '',
    image_translate_url: '',
    image_url: '',
    image_url_post_params: '',
    input_encodings: ['UTF-8'],
    is_active: 1,
    keyword: e.keyword || 'search',
    last_modified: '0',
    last_visited: '0',
    logo_url: '',
    new_tab_url: '',
    originating_url: '',
    policy_origin: 0,
    preconnect_to_search_url: false,
    prefetch_likely_navigations: false,
    prepopulate_id: 0,
    safe_for_autoreplace: false,
    search_intent_params: [],
    search_url_post_params: '',
    short_name: e.name || 'Search',
    starter_pack_id: 0,
    suggestions_url: e.suggestUrl || '',
    suggestions_url_post_params: '',
    synced_guid: guid,
    url: e.searchUrl,
    usage_count: 0
  };
}

// True when a stored template_url_data already is this engine. Chromium fills in its own bookkeeping
// (the Web Data row id, dates, usage) after accepting the value; only the fields that define the engine
// are compared, so that copy is kept instead of being replaced (which makes Chromium drop it).
function sameEngineData(stored, engine) {
  if (!stored || typeof stored !== 'object') return false;
  const want = templateUrlData(engine);
  return ['url', 'keyword', 'short_name', 'suggestions_url', 'synced_guid'].every((k) => String(stored[k] || '') === String(want[k] || ''));
}

// "No Search" rescue, the fallback when the engine could not be written: ungoogled-chromium's "No
// Search" turns what was typed into http://<typed>/ (a phrase arrives as http://test%20keyword/ or
// http://test+keyword/). Returns the chosen engine's search URL, or null for a real destination.
function noSearchRescueUrl(rawUrl, engine) {
  const s = String(rawUrl || '');
  const m = /^http:\/\/([^/?#:@]+)(?:\/([^#]*))?$/i.exec(s); // host:port and user@host are deliberate
  if (!m) return null;
  let host;
  try { host = decodeURIComponent(m[1].replace(/\+/g, ' ')); } catch (e) { return null; }
  if (!host || host.includes('.') || /^localhost$/i.test(host) || /^\d+$/.test(host) || host.startsWith('[')) return null;
  let rest = m[2] || '';
  try { rest = decodeURIComponent(rest.replace(/\+/g, ' ')); } catch (e) { /* keep raw */ }
  const typed = (host + (rest ? '/' + rest : '')).trim();
  if (!typed) return null;
  const e = engine && validTemplate(engine.searchUrl) ? engine : ENGINES[DEFAULT_ENGINE_ID];
  return e.searchUrl.replace('{searchTerms}', encodeURIComponent(typed).replace(/%20/g, '+'));
}

// The chrome_settings_overrides block. NOT used for launches any more (see the header): kept only so
// old callers/tests still resolve; do not put it back into a profile's manifest.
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
  normalizeEngineChoice, resolveSearchEngine, chromiumSearchProvider, rewriteChromeOmniboxSearch,
  templateUrlData, noSearchRescueUrl, sameEngineData
};
