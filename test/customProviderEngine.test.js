'use strict';
// Custom provider engine: placeholder patterns, JSON paths, proxy lines, API mapping, URL safety and
// the three templates end to end against a stubbed transport. No clock, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/main/customProviderEngine.js');

// A fixed "now" so expiry checks never depend on today's date.
const NOW = Date.UTC(2030, 0, 1);
const DAY = 86400000;

// ---- placeholder pattern ----
test('applyPattern fills every documented placeholder', () => {
  const out = E.applyPattern('{user}-country-{country}-cl-{country_lower}-session-{session}-ttl-{ttl}-city-{city}-region-{region}', {
    user: 'bob', country: 'US', country_lower: 'us', session: 'abc123', ttl: '30', city: 'New York', region: 'NY'
  });
  assert.equal(out, 'bob-country-US-cl-us-session-abc123-ttl-30-city-New_York-region-NY');
});

test('applyPattern drops an optional [segment] when any placeholder in it is empty', () => {
  const p = '{user}[-country-{country}][-session-{session}-ttl-{ttl}]';
  assert.equal(E.applyPattern(p, { user: 'u' }), 'u');
  assert.equal(E.applyPattern(p, { user: 'u', country: 'DE' }), 'u-country-DE');
  assert.equal(E.applyPattern(p, { user: 'u', session: 's1' }), 'u', 'one of two placeholders empty drops the whole segment');
  assert.equal(E.applyPattern(p, { user: 'u', session: 's1', ttl: '10' }), 'u-session-s1-ttl-10');
});

test('applyPattern cleans values and never re-reads them as a template', () => {
  assert.equal(E.applyPattern('{user}-{city}', { user: 'u', city: 'a b/c{session}' }), 'u-a_bcsession');
  assert.equal(E.applyPattern('{user}-{session}', { user: '{country}', session: 'x' }), '{country}-x', 'the base user is inserted once, as typed');
  assert.equal(E.applyPattern('{user}-{country}', { user: 'u' }), 'u-');
});

test('checkPattern accepts good patterns and explains bad ones', () => {
  assert.equal(E.checkPattern('{user}-country-{country}[-session-{session}]'), '');
  assert.equal(E.checkPattern('').code, 'PATTERN_EMPTY');
  assert.equal(E.checkPattern('{user}-{nope}').code, 'PATTERN_UNKNOWN_PLACEHOLDER');
  assert.equal(E.checkPattern('country-{country}').code, 'PATTERN_NO_USER');
  assert.equal(E.checkPattern('{user}[-a').code, 'PATTERN_BRACKETS');
  assert.equal(E.checkPattern('{user}]').code, 'PATTERN_BRACKETS');
  assert.equal(E.checkPattern('{user}[-[x]]').code, 'PATTERN_BRACKETS');
  assert.equal(E.checkPattern('{user}-{country').code, 'PATTERN_BRACES');
  assert.equal(E.checkPattern('{user} x').code, 'PATTERN_SPACES');
});

// ---- JSON path ----
test('getPath walks dotted keys and indexes, own properties only', () => {
  const data = { data: { proxies: [{ ip: '1.2.3.4', meta: { c: 'US' } }] }, list: ['a', 'b'] };
  assert.deepEqual(E.getPath(data, 'data.proxies[0].ip'), { found: true, value: '1.2.3.4' });
  assert.deepEqual(E.getPath(data, '$.data.proxies.0.meta.c'), { found: true, value: 'US' });
  assert.equal(E.getPath(data, 'list.1').value, 'b');
  assert.equal(E.getPath(data, 'data.missing').found, false);
  assert.equal(E.getPath(data, 'data.proxies.x').found, false);
  assert.equal(E.getPath(data, '').value, data, 'an empty path is the root');
});

test('getPath refuses prototype keys and odd syntax', () => {
  assert.equal(E.getPath({}, '__proto__.polluted').found, false);
  assert.equal(E.getPath({ a: 1 }, 'constructor').found, false);
  assert.equal(E.getPath({ a: 1 }, 'toString').found, false);
  assert.equal(E.pathIsValid('a..b'), false);
  assert.equal(E.pathIsValid('a.__proto__'), false);
  assert.equal(E.pathIsValid('a.b(c)'), false);
  assert.equal(E.pathIsValid('data.proxies[0].ip'), true);
});

// ---- lines ----
test('parseProxyLine reads every common layout', () => {
  assert.deepEqual(E.parseProxyLine('1.2.3.4:8080'), { type: 'HTTP', host: '1.2.3.4', port: 8080, username: '', password: '' });
  assert.deepEqual(E.parseProxyLine('host.example.com:3128:bob:s3cret'), { type: 'HTTP', host: 'host.example.com', port: 3128, username: 'bob', password: 's3cret' });
  assert.deepEqual(E.parseProxyLine('bob:s3cret@1.2.3.4:8080'), { type: 'HTTP', host: '1.2.3.4', port: 8080, username: 'bob', password: 's3cret' });
  assert.deepEqual(E.parseProxyLine('1.2.3.4:8080@bob:s3cret'), { type: 'HTTP', host: '1.2.3.4', port: 8080, username: 'bob', password: 's3cret' });
  assert.deepEqual(E.parseProxyLine('socks5://bob:p@1.2.3.4:1080'), { type: 'SOCKS5', host: '1.2.3.4', port: 1080, username: 'bob', password: 'p' });
  assert.equal(E.parseProxyLine('1.2.3.4:8080', 'socks5').type, 'SOCKS5', 'the default protocol applies when no scheme is written');
  assert.equal(E.parseProxyLine('https://1.2.3.4:443').type, 'HTTPS');
});

test('parseProxyLine keeps a colon inside the password and rejects junk', () => {
  assert.equal(E.parseProxyLine('h.example.com:80:u:pa:ss:word').password, 'pa:ss:word');
  assert.equal(E.parseProxyLine('[2001:db8::1]:8080').host, '2001:db8::1');
  assert.equal(E.parseProxyLine('nonsense'), null);
  assert.equal(E.parseProxyLine('1.2.3.4:99999'), null);
  assert.equal(E.parseProxyLine('1.2.3.4:0'), null);
  assert.equal(E.parseProxyLine('ftp://1.2.3.4:21'), null);
  assert.equal(E.parseProxyLine('bad host:80'), null);
  assert.equal(E.parseProxyLine('a:b:c'), null, 'three parts is neither host:port nor host:port:user:pass');
});

test('parseLines skips blanks and comments and counts what it could not read', () => {
  const r = E.parseLines('# my list\n\n1.1.1.1:80\r\nnot a proxy\n// note\n2.2.2.2:81:u:p\n');
  assert.equal(r.rows.length, 2);
  assert.equal(r.skipped, 1);
  assert.equal(r.total, 3);
  assert.equal(E.parseLines('a:1\nb:2\nc:3'.replace(/[abc]/g, (c) => `${c.charCodeAt(0) % 200}.1.1.1`), { max: 2 }).rows.length, 2);
});

// ---- API mapping ----
const FIELDS = { host: 'ip', port: 'port', username: 'user', password: 'pass', protocol: 'type', country: 'geo.cc', expiry: 'expires', id: 'id' };

test('mapApiBody maps fields by path, with protocol, country, expiry and id', () => {
  const body = JSON.stringify({ data: { proxies: [
    { id: 7, ip: '9.9.9.9', port: 3128, user: 'u', pass: 'p', type: 'socks5', geo: { cc: 'de' }, expires: '2031-01-01T00:00:00Z' },
    { id: 8, ip: '8.8.8.8', port: '80' }
  ] } });
  const r = E.mapApiBody(body, { format: 'json', arrayPath: 'data.proxies', fields: FIELDS }, { now: NOW });
  assert.equal(r.rows.length, 2);
  assert.deepEqual([r.rows[0].type, r.rows[0].country, r.rows[0].id, r.rows[0].username], ['SOCKS5', 'DE', '7', 'u']);
  assert.equal(r.rows[0].expiresAt, '2031-01-01T00:00:00.000Z');
  assert.equal(r.rows[1].type, 'HTTP', 'the default protocol fills a row that states none');
});

test('mapApiBody drops expired rows against the injected clock', () => {
  const body = JSON.stringify([
    { ip: '1.1.1.1', port: 1, expires: NOW - DAY }, { ip: '2.2.2.2', port: 2, expires: Math.floor((NOW + DAY) / 1000) }
  ]);
  const r = E.mapApiBody(body, { format: 'json', arrayPath: '', fields: FIELDS }, { now: NOW });
  assert.equal(r.rows.length, 1);
  assert.equal(r.expired, 1);
  assert.equal(r.rows[0].host, '2.2.2.2');
});

test('mapApiBody accepts an array of strings and a combined host:port field', () => {
  const a = E.mapApiBody(JSON.stringify({ proxies: ['1.1.1.1:80:u:p', 'junk'] }), { format: 'json', arrayPath: 'proxies', fields: {} }, { now: NOW });
  assert.equal(a.rows.length, 1);
  assert.equal(a.skipped, 1);
  const b = E.mapApiBody(JSON.stringify([{ addr: '3.3.3.3:99' }]), { format: 'json', arrayPath: '', fields: { host: 'addr' } }, { now: NOW });
  assert.deepEqual([b.rows[0].host, b.rows[0].port], ['3.3.3.3', 99]);
});

test('mapApiBody explains path, shape and empty failures', () => {
  const run = (body, m) => { try { E.mapApiBody(body, m, { now: NOW }); } catch (e) { return e; } return null; };
  const notFound = run('{"data":{}}', { format: 'json', arrayPath: 'data.proxies', fields: FIELDS });
  assert.equal(notFound.code, 'PATH_NOT_FOUND');
  assert.equal(notFound.field, 'api.arrayPath');
  assert.match(notFound.message, /data\.proxies/);
  assert.equal(run('{"data":{"proxies":"x"}}', { format: 'json', arrayPath: 'data.proxies', fields: FIELDS }).code, 'PATH_NOT_ARRAY');
  assert.equal(run('<html>', { format: 'json', arrayPath: '', fields: FIELDS }).code, 'NOT_JSON');
  assert.equal(run('{"p":[]}', { format: 'json', arrayPath: 'p', fields: FIELDS }).code, 'NO_ROWS');
  const noHost = run('{"p":[{"a":1}]}', { format: 'json', arrayPath: 'p', fields: FIELDS });
  assert.equal(noHost.code, 'NO_ROWS');
  assert.equal(noHost.field, 'api.fields.host');
  assert.equal(run('hello\nworld', { format: 'lines' }).code, 'NO_ROWS');
});

// ---- URL safety ----
test('checkRequestUrl: https by default, http only with the flag and a warning', () => {
  assert.equal(E.checkRequestUrl('https://api.example.com/list').https, true);
  assert.equal(E.checkRequestUrl('http://api.example.com/list', { allowHttp: true }).https, false);
});

test('checkRequestUrl refuses http without the flag, other schemes, credentials and bad text', () => {
  const code = (url, opts) => { try { E.checkRequestUrl(url, opts); return ''; } catch (e) { return e.code; } };
  assert.equal(code('http://api.example.com/x'), 'URL_NOT_HTTPS');
  assert.equal(code('file:///etc/passwd'), 'URL_SCHEME');
  assert.equal(code('ftp://example.com/x'), 'URL_SCHEME');
  assert.equal(code('javascript:alert(1)'), 'URL_SCHEME');
  assert.equal(code('https://user:pw@example.com/x'), 'URL_CREDENTIALS');
  assert.equal(code('not a url'), 'URL_INVALID');
  assert.equal(code(''), 'URL_REQUIRED');
  assert.equal(code('https://example.com/' + 'a'.repeat(2100)), 'URL_TOO_LONG');
  const warned = E.checkRequestUrl('http://api.example.com/x', { allowHttp: true });
  assert.deepEqual(warned.warnings, ['HTTP_INSECURE']);
});

test('checkRequestUrl blocks localhost and private targets unless "local network" is ticked', () => {
  const code = (url, opts) => { try { E.checkRequestUrl(url, opts); return ''; } catch (e) { return e.code; } };
  for (const u of ['https://localhost/x', 'https://127.0.0.1/x', 'https://10.0.0.5/x', 'https://192.168.1.1/x', 'https://172.16.4.4/x',
    'https://169.254.169.254/latest', 'https://[::1]/x', 'https://[fd00::1]/x', 'https://[::ffff:127.0.0.1]/x', 'https://router.local/x',
    'https://2130706433/x', 'https://0x7f000001/x', 'https://100.64.0.1/x']) {
    assert.equal(code(u), 'URL_PRIVATE', u);
  }
  assert.equal(code('https://192.168.1.1/x', { allowLocal: true }), '');
  assert.equal(code('https://8.8.8.8/x'), '');
  assert.equal(E.isInternalHost('example.com'), false);
});

// ---- masking ----
test('maskSecret hides keys, encoded keys, url userinfo and authorization values', () => {
  const m = E.maskSecret('GET https://x.io/a?key=abc%20123def failed for abc 123def; Authorization: Bearer abc 123def', ['abc 123def']);
  assert.ok(!/123def/.test(m), m);
  assert.equal(E.maskSecret('socks5://bob:hunter22@h:1', []), 'socks5://***:***@h:1');
  assert.equal(E.maskSecret('abc', ['abc']), 'abc', 'secrets under 4 characters are left alone');
  assert.equal(E.maskPassword('hunter22'), 'h••••2');
  assert.equal(E.maskPassword(''), '');
});

// ---- gateway template ----
const GW = {
  name: 'Acme', template: 'gateway',
  gateway: { host: 'gate.acme.io', httpPort: 8080, socksPort: 1080, usernamePattern: '{user}-country-{country}[-session-{session}][-ttl-{ttl}]' }
};
const CREDS = { username: 'bob', password: 'pw-secret' };

test('gateway: one rotating row with no session, blank country is the provider default', async () => {
  const r = await E.pullRows(GW, CREDS, {});
  assert.equal(r.rows.length, 1);
  assert.deepEqual([r.rows[0].username, r.rows[0].port, r.rows[0].type], ['bob-country-', 8080, 'HTTP']);
  assert.match(r.rows[0].label, /rotating/);
});

test('gateway: how many mints one sticky session id per row, with country and ttl', async () => {
  let n = 0;
  const r = await E.pullRows(GW, CREDS, { country: 'us', count: 3, life: 30 }, { randSession: () => `sid${++n}` });
  assert.deepEqual(r.rows.map((x) => x.username), [
    'bob-country-US-session-sid1-ttl-30', 'bob-country-US-session-sid2-ttl-30', 'bob-country-US-session-sid3-ttl-30'
  ]);
  assert.ok(r.rows.every((x) => x.country === 'US' && x.dedupeOnPassword));
});

test('gateway: a session name is numbered when several rows share it; SOCKS5 uses its own port', async () => {
  const r = await E.pullRows(GW, CREDS, { session: 'shop', count: 2, proxyType: 'socks5' });
  assert.deepEqual(r.rows.map((x) => x.username), ['bob-country--session-shop1', 'bob-country--session-shop2']);
  assert.deepEqual([r.rows[0].port, r.rows[0].type], [1080, 'SOCKS5']);
});

test('gateway: a pattern without {session} makes exactly one row; a missing port or login is a field error', async () => {
  const noSession = { ...GW, gateway: { ...GW.gateway, usernamePattern: '{user}-{country_lower}' } };
  assert.equal((await E.pullRows(noSession, CREDS, { count: 5, country: 'DE' })).rows[0].username, 'bob-de');
  assert.equal((await E.pullRows(noSession, CREDS, { count: 5 })).rows.length, 1);
  const httpOnly = { ...GW, gateway: { ...GW.gateway, socksPort: 0 } };
  await assert.rejects(E.pullRows(httpOnly, CREDS, { proxyType: 'socks5' }), (e) => e.code === 'NO_SOCKS_PORT');
  await assert.rejects(E.pullRows(GW, { password: 'x' }, {}), (e) => e.code === 'CRED_USERNAME' && e.field === 'username');
  await assert.rejects(E.pullRows(GW, { username: 'x' }, {}), (e) => e.code === 'CRED_PASSWORD');
});

test('gateway: city and region fill their placeholders', async () => {
  const d = { ...GW, gateway: { ...GW.gateway, usernamePattern: '{user}[-region-{region}][-city-{city}]' } };
  const r = await E.pullRows(d, CREDS, { state: 'CA', city: 'San Jose' });
  assert.equal(r.rows[0].username, 'bob-region-CA-city-San_Jose');
});

// ---- api template ----
const API = {
  name: 'Acme API', template: 'api', allowHttp: false, allowLocal: false,
  api: { url: 'https://api.acme.io/v1/proxies', method: 'GET', authMode: 'bearer', authName: '', body: '', format: 'json', arrayPath: 'data.proxies', fields: FIELDS, defaultProtocol: 'HTTP', rotate: null }
};
const apiBody = JSON.stringify({ data: { proxies: [
  { id: 'p1', ip: '5.5.5.5', port: 8000, user: 'u1', pass: 'pw1', type: 'http', geo: { cc: 'FR' } },
  { id: 'p2', ip: '6.6.6.6', port: 8001, user: 'u2', pass: 'pw2', type: 'socks5', geo: { cc: 'US' } }
] } });

test('api: sends the key as a Bearer header and maps the rows', async () => {
  const calls = [];
  const r = await E.pullRows(API, { token: 'KEY-123456' }, {}, { now: NOW, httpRequest: async (url, o) => { calls.push({ url, ...o }); return apiBody; } });
  assert.equal(calls[0].headers.Authorization, 'Bearer KEY-123456');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].timeoutMs, 15000);
  assert.equal(r.rows.length, 2);
  assert.deepEqual([r.rows[1].type, r.rows[1].country, r.rows[0].label], ['SOCKS5', 'US', 'Acme API • FR • 5.5.5.5:8000']);
});

test('api: every auth mode puts the key where it belongs', () => {
  const key = 'k3y-value';
  const req = (authMode, authName = '') => E.buildApiRequest({ ...API.api, authMode, authName }, key);
  assert.equal(req('none').headers.Authorization, undefined);
  assert.equal(req('header', 'X-Api-Key').headers['X-Api-Key'], key);
  assert.equal(req('basic').headers.Authorization, `Basic ${Buffer.from(key).toString('base64')}`);
  assert.equal(new URL(req('query', 'api_key').url).searchParams.get('api_key'), key);
  assert.throws(() => E.buildApiRequest({ ...API.api, authMode: 'bearer' }, ''), (e) => e.code === 'CRED_KEY');
});

test('api: country filter, how many, and a rotate URL built from the row id without the key', async () => {
  const def = { ...API, api: { ...API.api, authMode: 'query', authName: 'api_key', rotate: { url: 'https://api.acme.io/v1/proxies/{id}/rotate', method: 'POST' } } };
  const r = await E.pullRows(def, { token: 'KEY-123456' }, { country: 'us', count: 5 }, { now: NOW, httpRequest: async () => apiBody });
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].rotationUrl, 'https://api.acme.io/v1/proxies/p2/rotate');
  assert.ok(!r.rows[0].rotationUrl.includes('KEY-123456'));
  await assert.rejects(E.pullRows(def, { token: 'KEY-123456' }, { country: 'JP' }, { now: NOW, httpRequest: async () => apiBody }), (e) => e.code === 'NO_ROWS');
});

test('api: a failed request names the HTTP status and never leaks the key', async () => {
  const boom = async () => { throw Object.assign(new Error('HTTP 401 invalid key KEY-123456'), { status: 401 }); };
  await assert.rejects(E.pullRows(API, { token: 'KEY-123456' }, {}, { httpRequest: boom }), (e) => {
    assert.equal(e.code, 'HTTP_STATUS');
    assert.equal(e.params.status, 401);
    assert.ok(!e.message.includes('KEY-123456') && !JSON.stringify(e.params).includes('KEY-123456'));
    return true;
  });
  const slow = async () => { throw new Error('Vendor request timed out.'); };
  await assert.rejects(E.pullRows(API, { token: 'KEY-123456' }, {}, { httpRequest: slow }), (e) => e.code === 'TIMEOUT');
});

test('api: private targets are refused before any request is made', async () => {
  let called = false;
  const def = { ...API, api: { ...API.api, url: 'https://192.168.0.9/list' } };
  await assert.rejects(E.pullRows(def, { token: 'KEY-123456' }, {}, { httpRequest: async () => { called = true; return ''; } }), (e) => e.code === 'URL_PRIVATE');
  assert.equal(called, false);
  const ok = await E.pullRows({ ...def, allowLocal: true }, { token: 'KEY-123456' }, {}, { now: NOW, httpRequest: async () => apiBody });
  assert.equal(ok.rows.length, 2);
});

test('api text format reads proxy lines', async () => {
  const def = { ...API, api: { ...API.api, authMode: 'none', format: 'lines', arrayPath: '', fields: {} } };
  const r = await E.pullRows(def, {}, { proxyType: 'socks5' }, { httpRequest: async () => '1.1.1.1:80:u:p\n2.2.2.2:81\n' });
  assert.deepEqual(r.rows.map((x) => [x.host, x.type]), [['1.1.1.1', 'SOCKS5'], ['2.2.2.2', 'SOCKS5']]);
});

// ---- list template ----
test('list link: the saved link is the key; lines in every layout become rows', async () => {
  const def = { name: 'Lister', template: 'list', allowHttp: false, allowLocal: false, list: { defaultProtocol: 'HTTP', urlHint: '' } };
  const seen = [];
  const r = await E.pullRows(def, { token: 'https://lists.example.com/get?token=SECRETTOKEN1' }, { count: 3 }, {
    httpRequest: async (url) => { seen.push(url); return '1.1.1.1:80\n2.2.2.2:81:u:p\nu:p@3.3.3.3:82\nsocks5://4.4.4.4:83\n'; }
  });
  assert.equal(seen[0], 'https://lists.example.com/get?token=SECRETTOKEN1');
  assert.equal(r.rows.length, 3);
  assert.equal(r.rows[2].username, 'u');
  await assert.rejects(E.pullRows(def, { token: 'http://lists.example.com/x' }, {}, { httpRequest: async () => '' }), (e) => e.code === 'URL_NOT_HTTPS');
  await assert.rejects(E.pullRows(def, {}, {}, { httpRequest: async () => '' }), (e) => e.code === 'CRED_LIST_URL');
});

test('previewRows keeps five rows and masks passwords', () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ host: `h${i}`, port: 80, type: 'HTTP', username: 'u', password: 'supersecret', country: 'US' }));
  const p = E.previewRows(rows);
  assert.equal(p.length, 5);
  assert.ok(p.every((r) => r.password === 's••••t' && !JSON.stringify(r).includes('supersecret')));
});
