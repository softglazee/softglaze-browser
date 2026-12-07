'use strict';
// Custom provider definitions and recipes: validation, the export that carries no secrets, the
// import that checks schema and version, and logo sanitising.
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/main/customProviderRecipe.js');

const makeId = () => 'abcd1234';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
const pngUrl = `data:image/png;base64,${PNG.toString('base64')}`;
const svgUrl = (svg) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
const code = (fn) => { try { fn(); return ''; } catch (e) { return e.code || `?${e.message}`; } };

const GATEWAY = { name: ' Acme  Proxies ', note: 'my note', dashboardUrl: 'https://dash.acme.io/', template: 'gateway', gateway: { host: 'gate.acme.io', httpPort: '8080', socksPort: '', usernamePattern: '{user}-country-{country}[-session-{session}]' } };
const API = {
  name: 'Acme API', template: 'api',
  api: {
    url: 'https://api.acme.io/v1/proxies', method: 'get', authMode: 'header', authName: 'X-API-Key', format: 'json', arrayPath: 'data.proxies',
    fields: { host: 'ip', port: 'port', username: 'user', password: 'pass', id: 'id', country: 'cc' },
    rotate: { url: 'https://api.acme.io/v1/proxies/{id}/rotate', method: 'post' }
  }
};

test('a gateway definition is cleaned and gets an id and a colour', () => {
  const d = R.normalizeDefinition(GATEWAY, { makeId });
  assert.equal(d.name, 'Acme Proxies');
  assert.equal(d.id, 'abcd1234');
  assert.match(d.color, /^#[0-9a-f]{6}$/);
  assert.deepEqual(d.gateway, { host: 'gate.acme.io', httpPort: 8080, socksPort: 0, usernamePattern: '{user}-country-{country}[-session-{session}]' });
  assert.equal(R.customKey(d.id), 'custom-abcd1234');
  assert.equal(R.isCustomKey('custom-abcd1234'), true);
  assert.equal(R.isCustomKey('proxyhat'), false);
  assert.equal(R.isCustomKey('custom-../x'), false);
});

test('a definition keeps the id it already has', () => {
  assert.equal(R.normalizeDefinition(GATEWAY, { existingId: 'keep0001' }).id, 'keep0001');
});

test('gateway validation points at the field that is wrong', () => {
  const g = (patch) => ({ ...GATEWAY, gateway: { ...GATEWAY.gateway, ...patch } });
  assert.equal(code(() => R.normalizeDefinition({ ...GATEWAY, name: '  ' })), 'NAME_REQUIRED');
  assert.equal(code(() => R.normalizeDefinition({ ...GATEWAY, template: 'ftp' })), 'TEMPLATE_INVALID');
  assert.equal(code(() => R.normalizeDefinition(g({ host: '' }))), 'GW_HOST_INVALID');
  assert.equal(code(() => R.normalizeDefinition(g({ host: 'https://gate.acme.io' }))), 'GW_HOST_INVALID');
  assert.equal(code(() => R.normalizeDefinition(g({ host: '127.0.0.1' }))), 'URL_PRIVATE');
  assert.equal(code(() => R.normalizeDefinition({ ...g({ host: '192.168.1.2' }), allowLocal: true })), '');
  assert.equal(code(() => R.normalizeDefinition(g({ httpPort: '', socksPort: '' }))), 'GW_NO_PORT');
  assert.equal(code(() => R.normalizeDefinition(g({ httpPort: '70000' }))), 'GW_PORT_INVALID');
  assert.equal(code(() => R.normalizeDefinition(g({ socksPort: '1080', httpPort: '' }))), '');
  assert.equal(code(() => R.normalizeDefinition(g({ usernamePattern: '{user}-{bogus}' }))), 'PATTERN_UNKNOWN_PLACEHOLDER');
  try { R.normalizeDefinition(g({ usernamePattern: '' })); } catch (e) { assert.equal(e.field, 'gateway.usernamePattern'); }
});

test('the dashboard link must be https', () => {
  assert.equal(code(() => R.normalizeDefinition({ ...GATEWAY, dashboardUrl: 'http://dash.acme.io' })), 'URL_NOT_HTTPS');
  assert.equal(code(() => R.normalizeDefinition({ ...GATEWAY, dashboardUrl: 'javascript:alert(1)' })), 'URL_SCHEME');
  assert.equal(R.normalizeDefinition({ ...GATEWAY, dashboardUrl: '' }).dashboardUrl, '');
});

test('api validation: auth names, paths, key in the url, rotate needs {id} and an id field', () => {
  const a = (patch) => ({ ...API, api: { ...API.api, ...patch } });
  assert.equal(code(() => R.normalizeDefinition(API)), '');
  assert.equal(code(() => R.normalizeDefinition(a({ url: 'http://api.acme.io/x' }))), 'URL_NOT_HTTPS');
  assert.equal(code(() => R.normalizeDefinition({ ...a({ url: 'http://api.acme.io/x' }), allowHttp: true })), '');
  assert.equal(code(() => R.normalizeDefinition(a({ url: 'https://api.acme.io/x?api_key=abc' }))), 'URL_HAS_SECRET');
  assert.equal(code(() => R.normalizeDefinition(a({ authMode: 'wizard' }))), 'AUTH_INVALID');
  assert.equal(code(() => R.normalizeDefinition(a({ authName: '' }))), 'AUTH_NAME_REQUIRED');
  assert.equal(code(() => R.normalizeDefinition(a({ authName: 'Host' }))), 'AUTH_NAME_INVALID');
  assert.equal(code(() => R.normalizeDefinition(a({ authName: 'x y' }))), 'AUTH_NAME_INVALID');
  assert.equal(code(() => R.normalizeDefinition(a({ arrayPath: 'data..x' }))), 'PATH_INVALID');
  assert.equal(code(() => R.normalizeDefinition(a({ fields: { ...API.api.fields, host: 'a.__proto__' } }))), 'PATH_INVALID');
  assert.equal(code(() => R.normalizeDefinition(a({ fields: { username: 'u' } }))), 'API_FIELD_REQUIRED');
  assert.equal(code(() => R.normalizeDefinition(a({ rotate: { url: 'https://api.acme.io/rotate' } }))), 'ROTATE_NO_ID');
  assert.equal(code(() => R.normalizeDefinition(a({ fields: { host: 'ip', port: 'port' } }))), 'ROTATE_NEEDS_ID_FIELD');
  assert.equal(code(() => R.normalizeDefinition(a({ authMode: 'query', authName: 'k', rotate: { url: 'https://api.acme.io/{id}?k=1' } }))), 'URL_HAS_SECRET');
  const d = R.normalizeDefinition(API);
  assert.equal(d.api.method, 'GET');
  assert.deepEqual(d.api.rotate, { url: 'https://api.acme.io/v1/proxies/{id}/rotate', method: 'POST' });
});

test('what each template asks for and offers', () => {
  const gw = R.normalizeDefinition(GATEWAY);
  assert.deepEqual(R.credentialFields(gw), ['username', 'password']);
  assert.deepEqual(R.pullOptions(gw), { country: true, geo: false, session: true, life: false, proto: false });
  const api = R.normalizeDefinition(API);
  assert.deepEqual(R.credentialFields(api), ['token']);
  assert.equal(R.pullOptions(api).country, true);
  assert.deepEqual(R.credentialFields(R.normalizeDefinition({ ...API, api: { ...API.api, authMode: 'none', authName: '', rotate: null } })), []);
  const list = R.normalizeDefinition({ name: 'L', template: 'list', list: { defaultProtocol: 'socks5' } });
  assert.deepEqual(R.credentialFields(list), ['token']);
  assert.equal(list.list.defaultProtocol, 'SOCKS5');
});

// ---- recipes ----
test('exportRecipe carries no secret, no id and no stored credentials', () => {
  const d = R.normalizeDefinition({ ...API, api: { ...API.api, authMode: 'query', authName: 'api_key', rotate: null } }, { makeId });
  // A key that slipped into the model by hand must not travel either.
  d.api.url = 'https://api.acme.io/v1/proxies?api_key=SECRETKEY123&page=1';
  d.token = 'SECRETKEY123'; d.password = 'hunter2'; d.apiKey = 'SECRETKEY123';
  const text = JSON.stringify(R.exportRecipe(d));
  assert.ok(!text.includes('SECRETKEY123'), text);
  assert.ok(!text.includes('hunter2'));
  assert.ok(!text.includes('abcd1234'), 'the local id stays local');
  const r = JSON.parse(text);
  assert.equal(r.kind, 'softglaze-provider-recipe');
  assert.equal(r.schemaVersion, 1);
  assert.equal(r.api.url, 'https://api.acme.io/v1/proxies?page=1');
  assert.deepEqual(r.needs, ['token']);
});

test('a list link recipe keeps only the host and path of the link', () => {
  const d = R.normalizeDefinition({ name: 'L', template: 'list', list: { defaultProtocol: 'http', urlHint: 'https://lists.example.com/get?token=SECRETTOKEN1' } });
  const text = JSON.stringify(R.exportRecipe(d));
  assert.ok(!text.includes('SECRETTOKEN1'));
  assert.equal(JSON.parse(text).list.urlHint, 'https://lists.example.com/get');
});

test('export then import gives the same provider, asking for credentials', () => {
  for (const input of [GATEWAY, API, { name: 'L', template: 'list', list: { defaultProtocol: 'socks5' } }]) {
    const d = R.normalizeDefinition(input, { makeId });
    const back = R.parseRecipe(JSON.stringify(R.exportRecipe(d)));
    const expect = { ...d, id: '' };
    assert.deepEqual(back.definition, expect);
    assert.deepEqual(back.needs, R.credentialFields(d));
  }
});

test('import checks kind, schema version and shape', () => {
  const good = R.exportRecipe(R.normalizeDefinition(GATEWAY));
  assert.equal(code(() => R.parseRecipe('{nope')), 'RECIPE_JSON');
  assert.equal(code(() => R.parseRecipe('[]')), 'RECIPE_JSON');
  assert.equal(code(() => R.parseRecipe({ ...good, kind: 'other' })), 'RECIPE_KIND');
  assert.equal(code(() => R.parseRecipe({ ...good, schemaVersion: undefined })), 'RECIPE_VERSION_INVALID');
  assert.equal(code(() => R.parseRecipe({ ...good, schemaVersion: '1' })), 'RECIPE_VERSION_INVALID');
  assert.equal(code(() => R.parseRecipe({ ...good, schemaVersion: 0 })), 'RECIPE_VERSION_INVALID');
  assert.equal(code(() => R.parseRecipe({ ...good, schemaVersion: R.RECIPE_SCHEMA_VERSION + 1 })), 'RECIPE_VERSION_NEWER');
  assert.equal(code(() => R.parseRecipe(' '.repeat(R.RECIPE_MAX_BYTES + 1))), 'RECIPE_TOO_BIG');
  assert.equal(code(() => R.parseRecipe({ ...good, gateway: { ...good.gateway, usernamePattern: '{user}-{evil}' } })), 'PATTERN_UNKNOWN_PLACEHOLDER');
  assert.equal(code(() => R.parseRecipe({ ...good, dashboardUrl: 'file:///c:/x' })), 'URL_SCHEME');
});

test('import ignores secrets and unknown fields a recipe should not carry', () => {
  const good = R.exportRecipe(R.normalizeDefinition(GATEWAY));
  const r = R.parseRecipe({ ...good, password: 'hunter2', gateway: { ...good.gateway, password: 'hunter2' }, evil: '<script>', id: 'zzzzzzzz' });
  assert.deepEqual(r.warnings, ['RECIPE_SECRETS_IGNORED']);
  assert.ok(!JSON.stringify(r.definition).includes('hunter2'));
  assert.ok(!('evil' in r.definition));
  assert.equal(r.definition.id, '', 'an imported provider gets a new local id');
});

test('a prototype-pollution recipe changes nothing', () => {
  const evil = JSON.parse('{"kind":"softglaze-provider-recipe","schemaVersion":1,"name":"x","template":"gateway","gateway":{"host":"gate.acme.io","httpPort":80,"usernamePattern":"{user}"},"__proto__":{"polluted":1}}');
  R.parseRecipe(evil);
  assert.equal({}.polluted, undefined);
});

// ---- logo ----
test('logos: PNG passes, wrong content or type or size is refused', () => {
  assert.equal(R.sanitizeLogo(pngUrl), pngUrl);
  assert.equal(R.sanitizeLogo(''), '');
  assert.equal(code(() => R.sanitizeLogo(`data:image/png;base64,${Buffer.from('not a png at all').toString('base64')}`)), 'LOGO_FORMAT');
  assert.equal(code(() => R.sanitizeLogo(`data:image/gif;base64,${PNG.toString('base64')}`)), 'LOGO_FORMAT');
  assert.equal(code(() => R.sanitizeLogo('https://example.com/logo.png')), 'LOGO_FORMAT');
  assert.equal(code(() => R.sanitizeLogo(`data:image/png;base64,${Buffer.concat([PNG, Buffer.alloc(300000)]).toString('base64')}`)), 'LOGO_TOO_BIG');
});

test('logos: SVG loses scripts, handlers, links and foreign content', () => {
  const dirty = '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" viewBox="0 0 10 10">'
    + '<script>alert(1)</script><foreignObject><div>hi</div></foreignObject><a href="javascript:alert(1)"><text>x</text></a><rect width="5" height="5" onclick="x()" fill="red"/>'
    + '<image href="https://evil.example/x.png"/><use xlink:href="https://evil.example/s.svg#a"/><circle r="2" style="fill:url(https://evil.example/x)"/><path d="M0 0L5 5"/></svg>';
  const out = Buffer.from(R.sanitizeLogo(svgUrl(dirty)).split(',')[1], 'base64').toString('utf8');
  for (const bad of ['script', 'onload', 'onclick', 'javascript', 'foreignObject', 'evil.example', '<image', '<use', 'ENTITY', 'DOCTYPE', 'xlink:href']) {
    assert.ok(!out.toLowerCase().includes(bad.toLowerCase()), `${bad} survived: ${out}`);
  }
  assert.ok(out.includes('<path d="M0 0L5 5"/>') && out.includes('<rect'));
  assert.equal(code(() => R.sanitizeLogo(svgUrl('<html><body>x</body></html>'))), 'LOGO_BAD_SVG');
});

test('a logo travels with the recipe and is re-sanitised on import', () => {
  const d = R.normalizeDefinition({ ...GATEWAY, logo: pngUrl });
  assert.equal(R.exportRecipe(d).logo, pngUrl);
  const bad = { ...R.exportRecipe(d), logo: svgUrl('<svg><script>x</script></svg>') };
  assert.ok(!Buffer.from(R.parseRecipe(bad).definition.logo.split(',')[1], 'base64').toString().includes('script'));
});

test('publicView has what the page draws and no credential', () => {
  const v = R.publicView(R.normalizeDefinition(API, { makeId }));
  assert.equal(v.key, 'custom-abcd1234');
  assert.equal(v.initials, 'AA');
  assert.equal(v.canRotate, true);
  assert.deepEqual(v.credentials, ['token']);
  assert.ok(!['token', 'password', 'apiKey', 'secret'].some((k) => k in v), 'no credential field on the view');
});
