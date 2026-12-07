'use strict';
// The window side of custom providers: the catalog entry, the form draft and its round trip, the pattern
// preview (kept equal to main's), the page wiring and the i18n files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const E = require('../src/main/customProviderEngine.js');
const R = require('../src/main/customProviderRecipe.js');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const json = (lang, ns) => JSON.parse(read('src', 'renderer', 'i18n', 'locales', lang, `${ns}.json`));
const ui = () => import(pathToFileURL(path.join(ROOT, 'src', 'renderer', 'lib', 'customProviderUi.mjs')).href);

const view = (def) => R.publicView(R.normalizeDefinition(def, { makeId: () => 'abcd1234' }));
const GATEWAY = { name: 'Acme Gate', template: 'gateway', gateway: { host: 'gate.acme.io', httpPort: 8080, socksPort: 1080, usernamePattern: '{user}-country-{country}[-session-{session}-ttl-{ttl}][-city-{city}]' } };
const API = { name: 'Acme API', template: 'api', api: { url: 'https://api.acme.io/p', authMode: 'bearer', arrayPath: 'data', fields: { host: 'ip', port: 'port', country: 'cc', id: 'id' }, rotate: { url: 'https://api.acme.io/p/{id}/r', method: 'POST' } } };

test('the pattern preview equals main\'s pattern engine', async () => {
  const { applyPatternPreview } = await ui();
  const patterns = ['{user}-country-{country}[-session-{session}][-ttl-{ttl}]', '{user}[-{city}-{region}]', '{user}-{country_lower}', '[{user}]', '{user}[-x]'];
  const values = [{ user: 'bob' }, { user: 'bob', country: 'US', country_lower: 'us', session: 's1', ttl: '30', city: 'New York', region: 'NY' }, { user: 'a b', city: 'x{session}' }];
  for (const p of patterns) for (const v of values) assert.equal(applyPatternPreview(p, v), E.applyPattern(p, v), `${p} / ${JSON.stringify(v)}`);
});

test('a gateway becomes a catalog entry that offers exactly what its pattern supports', async () => {
  const { customViewToProvider } = await ui();
  const p = customViewToProvider(view(GATEWAY));
  assert.equal(p.key, 'custom-abcd1234');
  assert.equal(p.name, 'Acme Gate');
  assert.deepEqual(p.gateway, { host: 'gate.acme.io', port: 8080, type: 'HTTP', socksPort: 1080 });
  assert.deepEqual(p.geoSync.creds, ['username', 'password']);
  assert.deepEqual([p.geoSync.noCountry, p.geoSync.geo, p.geoSync.session, p.geoSync.noSession, p.geoSync.life, p.geoSync.proto, p.geoSync.list], [false, true, true, false, true, true, false]);
  assert.equal(p.custom.template, 'gateway');
  const noExtras = customViewToProvider(view({ ...GATEWAY, gateway: { ...GATEWAY.gateway, socksPort: 0, usernamePattern: '{user}' } }));
  assert.deepEqual([noExtras.geoSync.noCountry, noExtras.geoSync.geo, noExtras.geoSync.noSession, noExtras.geoSync.life, noExtras.geoSync.proto], [true, false, true, false, false]);
});

test('API and list providers are list pulls with the key labelled for them', async () => {
  const { customViewToProvider } = await ui();
  const a = customViewToProvider(view(API));
  assert.deepEqual([a.geoSync.creds, a.geoSync.list, a.geoSync.noCountry, a.geoSync.labels.token, a.custom.canRotate, a.gateway], [['token'], true, false, 'customApiKeyLabel', true, null]);
  const l = customViewToProvider(view({ name: 'L', template: 'list', list: { defaultProtocol: 'http' } }));
  assert.deepEqual([l.geoSync.labels.token, l.geoSync.noCountry, l.geoSync.proto], ['customListLinkLabel', true, true]);
  const open = customViewToProvider(view({ ...API, api: { ...API.api, authMode: 'none', rotate: null } }));
  assert.deepEqual(open.geoSync.creds, []);
});

test('a catalog entry is refused for a built-in key or junk', async () => {
  const { customViewToProvider } = await ui();
  assert.equal(customViewToProvider({ key: 'proxyhat', name: 'x' }), null);
  assert.equal(customViewToProvider(null), null);
  assert.equal(customViewToProvider({ key: 'custom-../x' }), null);
  assert.equal(customViewToProvider({ ...view(GATEWAY), logo: 'javascript:alert(1)' }).logo, '', 'only a data image is drawn');
});

test('draft to definition and back keeps the provider', async () => {
  const { draftFromView, draftToDefinition } = await ui();
  for (const input of [GATEWAY, API, { name: 'L', template: 'list', list: { defaultProtocol: 'socks5' } }]) {
    const v = view(input);
    const def = R.normalizeDefinition(draftToDefinition(draftFromView(v)), { makeId: () => 'abcd1234' });
    assert.deepEqual(R.publicView(def), v);
  }
});

test('an unchanged logo is not sent again; credentials are never put in a draft from a view', async () => {
  const { draftFromView, draftToDefinition, draftCredentials, emptyDraft } = await ui();
  const d = draftFromView(view(GATEWAY));
  assert.equal('logo' in draftToDefinition(d), false);
  assert.deepEqual(draftCredentials(d), { username: '', password: '' });
  assert.deepEqual(draftCredentials({ ...emptyDraft('api'), api: { ...emptyDraft('api').api, authMode: 'none' } }), {});
  assert.deepEqual(draftCredentials(emptyDraft('list')), { token: '' });
  assert.equal(draftToDefinition({ ...d, logo: '' }).logo, '', 'removing the logo is sent');
});

test('step checks name the field, and an error field maps to its step', async () => {
  const { checkStep, emptyDraft, stepOfField } = await ui();
  assert.deepEqual(checkStep(emptyDraft(), 0), { field: 'name', code: 'NAME_REQUIRED' });
  assert.equal(checkStep({ ...emptyDraft(), name: 'X' }, 0), null);
  assert.equal(checkStep({ ...emptyDraft(), name: 'X', dashboardUrl: 'http://x.io' }, 0).field, 'dashboardUrl');
  assert.equal(checkStep(emptyDraft('gateway'), 2).field, 'gateway.host');
  assert.equal(checkStep(emptyDraft('api'), 2).field, 'api.url');
  assert.deepEqual([stepOfField('name'), stepOfField('template'), stepOfField('api.url'), stepOfField('token')], [0, 1, 2, 2]);
});

test('a changed field changes the test fingerprint', async () => {
  const { draftFingerprint, emptyDraft } = await ui();
  const d = emptyDraft('gateway');
  assert.equal(draftFingerprint(d), draftFingerprint({ ...d }));
  assert.notEqual(draftFingerprint(d), draftFingerprint({ ...d, gw: { ...d.gw, host: 'x.io' } }));
  assert.notEqual(draftFingerprint(d), draftFingerprint({ ...d, cred: { ...d.cred, password: 'p' } }));
});

test('the pages are wired: builder, import, badge, catalog refresh', () => {
  const page = read('src', 'renderer', 'pages', 'ProxyProvidersPage.jsx');
  assert.match(page, /<CustomProviderBuilder/);
  assert.match(page, /importCustomProvider\(/);
  assert.match(page, /deleteCustomProvider\(/);
  assert.match(page, /exportCustomProvider\(/);
  assert.match(page, /r\.p\.custom && <Badge/);
  assert.match(read('src', 'renderer', 'lib', 'providerStates.js'), /await loadCustomProviders\(\)/);
  const prov = read('src', 'renderer', 'components', 'ProxyProviders.jsx');
  assert.match(prov, /export const PROVIDERS = \[\.\.\.BUILTIN_PROVIDERS\]/);
  assert.match(prov, /listCustomProviders\(\)/);
});

test('every error code main can send has its text in English and Spanish', () => {
  const codes = new Set();
  for (const f of ['customProviderEngine.js', 'customProviderRecipe.js']) {
    for (const m of read('src', 'main', f).matchAll(/fail\(\s*(?:\(?bad\.code\)?|'([A-Z_]+)')/g)) if (m[1]) codes.add(m[1]);
  }
  for (const c of ['PATTERN_EMPTY', 'PATTERN_TOO_LONG', 'PATTERN_SPACES', 'PATTERN_BRACKETS', 'PATTERN_BRACES', 'PATTERN_UNKNOWN_PLACEHOLDER', 'PATTERN_NO_USER', 'PROBE_FAILED', 'NAME_TAKEN']) codes.add(c);
  assert.ok(codes.size > 30, `found ${codes.size} codes`);
  for (const lang of ['en', 'es']) {
    const errors = json(lang, 'customProvider').errors;
    const missing = [...codes].filter((c) => !errors[c]);
    assert.deepEqual(missing, [], `${lang} is missing error texts`);
  }
});

test('English and Spanish custom provider files have the same keys and the same placeholders', () => {
  const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v, `${p}${k}.`) : [[`${p}${k}`, v]]));
  const en = new Map(flat(json('en', 'customProvider')));
  const es = new Map(flat(json('es', 'customProvider')));
  assert.deepEqual([...es.keys()].sort(), [...en.keys()].sort());
  for (const [k, v] of en) {
    const vars = (s) => (String(s).match(/\{\{\w+\}\}/g) || []).sort().join(',');
    assert.equal(vars(es.get(k)), vars(v), k);
  }
  for (const lang of ['en', 'es']) {
    const c = json(lang, 'cmpSettingsC').proxyProviders;
    for (const k of ['customApiKeyLabel', 'customApiKeyPlaceholder', 'customListLinkLabel', 'customListLinkPlaceholder']) assert.ok(c.geo[k], `${lang} geo.${k}`);
    for (const k of ['gateway', 'api', 'list']) assert.ok(c.customHint[k], `${lang} customHint.${k}`);
    assert.ok(json(lang, 'providersPage').kind.custom);
  }
});
