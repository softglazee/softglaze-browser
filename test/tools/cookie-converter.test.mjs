import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseNetscape, parseJson, parseCookies, detectFormat, convertCookies, toNetscape, toJson, toSoftglaze, toEditThisCookie, toHeader,
  normaliseSameSite, expirySeconds, domainMatches, applyOptions, EXAMPLE_NETSCAPE
} from '../../src/shared/tools/cookie-converter.mjs';

const NOW = Date.parse('2026-12-08T00:00:00Z');
const T = (...f) => f.join('\t');

test('detects the input format', () => {
  assert.equal(detectFormat(''), null);
  assert.equal(detectFormat('   \n '), null);
  assert.equal(detectFormat('[{"name":"a"}]'), 'json');
  assert.equal(detectFormat('  {"cookies":[]}'), 'json');
  assert.equal(detectFormat('# Netscape HTTP Cookie File\n'), 'netscape');
  assert.equal(detectFormat('\uFEFF[1]'), 'json');
});

test('Netscape: reads the seven fields, the HttpOnly prefix and comments', () => {
  const r = parseNetscape(['# Netscape HTTP Cookie File', '', T('.example.com', 'TRUE', '/', 'TRUE', '1893456000', 'sid', 'abc'), '#HttpOnly_' + T('.example.com', 'TRUE', '/', 'TRUE', '1893456000', 'auth', 'x'), '# a comment'].join('\n'));
  assert.equal(r.errors.length, 0);
  assert.equal(r.cookies.length, 2);
  assert.deepEqual(r.cookies[0], { name: 'sid', value: 'abc', domain: '.example.com', path: '/', secure: true, httpOnly: false, sameSite: '', expires: 1893456000 });
  assert.equal(r.cookies[1].httpOnly, true);
});

test('Netscape: tabs inside a value are kept', () => {
  const r = parseNetscape(T('.a.com', 'TRUE', '/', 'FALSE', '0', 'k', 'one\ttwo\tthree'));
  assert.equal(r.cookies[0].value, 'one\ttwo\tthree');
  assert.ok(r.warnings.some((w) => w.code === 'tab-in-value'));
  // and the round trip keeps it
  const back = parseNetscape(toNetscape(r.cookies));
  assert.equal(back.cookies[0].value, 'one\ttwo\tthree');
});

test('Netscape: unicode names and values survive', () => {
  const r = parseNetscape(T('.münchen.de', 'TRUE', '/', 'FALSE', '0', 'имя', 'значение ✓ 日本語'));
  assert.equal(r.errors.length, 0);
  assert.equal(r.cookies[0].value, 'значение ✓ 日本語');
  assert.equal(r.cookies[0].domain, '.münchen.de');
  assert.equal(parseNetscape(toNetscape(r.cookies)).cookies[0].name, 'имя');
});

test('Netscape: session cookie (expiry 0 or negative) has no expiry', () => {
  const r = parseNetscape([T('.a.com', 'TRUE', '/', 'FALSE', '0', 'a', '1'), T('.a.com', 'TRUE', '/', 'FALSE', '-1', 'b', '2')].join('\n'));
  assert.deepEqual(r.cookies.map((c) => c.expires), [0, 0]);
  assert.ok(toNetscape(r.cookies).includes(T('FALSE', '/', 'FALSE', '0', 'a', '1')) || toNetscape(r.cookies).includes('\t0\ta\t1'));
});

test('Netscape: leading dot and the include-subdomains flag agree', () => {
  const r = parseNetscape([T('.a.com', 'TRUE', '/', 'FALSE', '0', 'a', '1'), T('a.com', 'FALSE', '/', 'FALSE', '0', 'b', '2'), T('a.com', 'TRUE', '/', 'FALSE', '0', 'c', '3')].join('\n'));
  assert.deepEqual(r.cookies.map((c) => c.domain), ['.a.com', 'a.com', '.a.com']);
  const out = toNetscape(r.cookies).split('\n').filter((l) => l && l[0] !== '#');
  assert.equal(out[0].split('\t')[1], 'TRUE');
  assert.equal(out[1].split('\t')[1], 'FALSE');
});

test('Netscape: per-line errors with line numbers', () => {
  const text = ['# Netscape HTTP Cookie File', T('.a.com', 'TRUE', '/', 'FALSE', '0', 'ok', '1'), 'only\ttwo', T('.a.com', 'MAYBE', '/', 'FALSE', '0', 'x', '1'), T('.a.com', 'TRUE', '/', 'FALSE', 'soon', 'x', '1'), T('', 'TRUE', '/', 'FALSE', '0', 'x', '1')].join('\n');
  const r = parseNetscape(text);
  assert.equal(r.cookies.length, 1);
  assert.deepEqual(r.errors.map((e) => [e.line, e.code]), [[3, 'netscape-fields'], [4, 'netscape-flag'], [5, 'netscape-expiry'], [6, 'no-domain']]);
});

test('Netscape: spaces instead of tabs are accepted with a warning', () => {
  const r = parseNetscape('.a.com TRUE / FALSE 0 name some value');
  assert.equal(r.cookies.length, 1);
  assert.equal(r.cookies[0].value, 'some value');
  assert.ok(r.warnings.some((w) => w.code === 'netscape-spaces'));
});

test('Netscape: empty value with the last tab stripped; CRLF; BOM', () => {
  const r = parseNetscape('\uFEFF' + [T('.a.com', 'TRUE', '/', 'FALSE', '0', 'empty'), T('.a.com', 'TRUE', '/', 'FALSE', '0', 'n', 'v')].join('\r\n'));
  assert.equal(r.errors.length, 0);
  assert.equal(r.cookies[0].value, '');
  assert.equal(r.cookies[1].value, 'v');
});

test('Netscape: a millisecond expiry is converted', () => {
  const r = parseNetscape(T('.a.com', 'TRUE', '/', 'FALSE', '1893456000000', 'a', '1'));
  assert.equal(r.cookies[0].expires, 1893456000);
  assert.ok(r.warnings.some((w) => w.code === 'expiry-ms'));
});

test('JSON: Puppeteer and Playwright style', () => {
  const r = parseJson(JSON.stringify([
    { name: 'a', value: '1', domain: '.x.com', path: '/', expires: 1893456000, httpOnly: true, secure: true, sameSite: 'Lax' },
    { name: 'b', value: '2', domain: 'x.com', path: '/p', expires: -1, httpOnly: false, secure: false, sameSite: 'None' }
  ]));
  assert.equal(r.errors.length, 0);
  assert.equal(r.flavour, 'puppeteer');
  assert.deepEqual(r.cookies[0], { name: 'a', value: '1', domain: '.x.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', expires: 1893456000 });
  assert.equal(r.cookies[1].expires, 0);
  assert.ok(r.warnings.some((w) => w.code === 'samesite-none-needs-secure'));
});

test('JSON: Playwright storage state object', () => {
  const r = parseJson(JSON.stringify({ cookies: [{ name: 'a', value: '1', domain: 'x.com', path: '/', expires: -1 }], origins: [] }));
  assert.equal(r.flavour, 'playwright');
  assert.equal(r.cookies.length, 1);
});

test('JSON: EditThisCookie export (expirationDate, hostOnly, sameSite words, session flag)', () => {
  const r = parseJson(JSON.stringify([
    { domain: '.x.com', expirationDate: 1893456000.123456, hostOnly: false, httpOnly: false, name: 'a', path: '/', sameSite: 'no_restriction', secure: true, session: false, storeId: '0', value: '1', id: 1 },
    { domain: 'x.com', hostOnly: true, httpOnly: true, name: 'b', path: '/', sameSite: 'unspecified', secure: false, session: true, storeId: '0', value: '2', id: 2 },
    { domain: '.y.com', hostOnly: true, name: 'c', path: '/', sameSite: 'lax', session: true, value: '3' }
  ]));
  assert.equal(r.flavour, 'editthiscookie');
  assert.equal(r.cookies[0].expires, 1893456000);
  assert.equal(r.cookies[0].sameSite, 'None');
  assert.equal(r.cookies[1].sameSite, '');
  assert.equal(r.cookies[1].expires, 0);
  assert.equal(r.cookies[2].domain, 'y.com'); // hostOnly strips the dot
});

test('JSON: a session flag wins over an old expiry; ISO dates and milliseconds work', () => {
  assert.equal(expirySeconds({ session: true, expirationDate: 1893456000 }).value, 0);
  assert.equal(expirySeconds({ expires: '2030-01-01T00:00:00Z' }).value, 1893456000);
  assert.deepEqual(expirySeconds({ expires: 1893456000000 }), { value: 1893456000, fromMs: true });
  assert.equal(expirySeconds({ expires: '1893456000' }).value, 1893456000);
  assert.equal(expirySeconds({ expires: 0 }).value, 0);
  assert.equal(expirySeconds({ expires: -1 }).value, 0);
  assert.equal(expirySeconds({}).value, 0);
});

test('JSON: url instead of domain, value types, missing fields', () => {
  const r = parseJson(JSON.stringify([{ name: 'a', value: 5, url: 'https://shop.x.com/cart?x=1' }, { name: 'b', domain: 'x.com' }]));
  assert.equal(r.errors.length, 0);
  assert.equal(r.cookies[0].domain, 'shop.x.com');
  assert.equal(r.cookies[0].path, '/cart');
  assert.equal(r.cookies[0].value, '5');
  assert.equal(r.cookies[1].value, '');
  assert.equal(r.cookies[1].path, '/');
});

test('JSON: errors say which cookie is wrong', () => {
  const r = parseJson(JSON.stringify([{ name: 'ok', value: '1', domain: 'x.com' }, { value: '1', domain: 'x.com' }, { name: 'nodomain', value: '1' }, 'text', { name: 'obj', value: { a: 1 }, domain: 'x.com' }, { name: 'has space', domain: 'x.com' }]));
  assert.equal(r.cookies.length, 1);
  assert.deepEqual(r.errors.map((e) => [e.index, e.code]), [[2, 'no-name'], [3, 'no-domain'], [4, 'json-item'], [5, 'json-value'], [6, 'bad-name']]);
});

test('JSON: syntax errors and wrong shapes', () => {
  assert.equal(parseJson('[{"name": "a",}]').errors[0].code, 'json-syntax');
  assert.equal(parseJson('{"foo": 1}').errors[0].code, 'json-shape');
  assert.equal(parseJson('[]').cookies.length, 0);
});

test('SameSite spellings', () => {
  const cases = { strict: 'Strict', STRICT: 'Strict', Lax: 'Lax', none: 'None', None: 'None', no_restriction: 'None', 'no-restriction': 'None', unspecified: '', '': '', null: '', undefined: '', weird: '' };
  for (const [k, v] of Object.entries(cases)) assert.equal(normaliseSameSite(k === 'null' ? null : k === 'undefined' ? undefined : k), v, k);
  const r = parseJson(JSON.stringify([{ name: 'a', domain: 'x.com', sameSite: 'sometimes' }]));
  assert.ok(r.warnings.some((w) => w.code === 'samesite-unknown'));
});

test('cookie prefixes and bad values are flagged', () => {
  const r = parseJson(JSON.stringify([
    { name: '__Host-a', value: '1', domain: '.x.com', path: '/', secure: true },
    { name: '__Secure-b', value: '1', domain: 'x.com', secure: false },
    { name: 'c', value: 'line\nbreak', domain: 'x.com' },
    { name: 'd', value: '1', domain: 'x.com', path: 'noslash' }
  ]));
  assert.deepEqual(r.warnings.map((w) => w.code).sort(), ['host-prefix', 'path-fixed', 'secure-prefix']);
  assert.equal(r.errors[0].code, 'line-break-in-value');
  assert.equal(r.cookies.find((c) => c.name === 'd').path, '/');
});

test('Netscape to JSON and back keeps every field', () => {
  const src = EXAMPLE_NETSCAPE;
  const a = parseNetscape(src).cookies;
  const viaJson = parseJson(toJson(a)).cookies;
  assert.deepEqual(viaJson, a);
  const viaSoftglaze = parseJson(toSoftglaze(a)).cookies;
  assert.deepEqual(viaSoftglaze, a);
  const viaEtc = parseJson(toEditThisCookie(a)).cookies;
  assert.deepEqual(viaEtc, a);
  const viaNetscape = parseNetscape(toNetscape(a)).cookies;
  assert.deepEqual(viaNetscape, a);
});

test('JSON output: Puppeteer style marks session cookies with -1, SoftGlaze style leaves expires out', () => {
  const c = [{ name: 'a', value: '1', domain: '.x.com', path: '/', secure: true, httpOnly: false, sameSite: '', expires: 0 }, { name: 'b', value: '2', domain: 'x.com', path: '/', secure: false, httpOnly: true, sameSite: 'Lax', expires: 1893456000 }];
  const p = JSON.parse(toJson(c));
  assert.equal(p[0].expires, -1);
  assert.equal('sameSite' in p[0], false);
  assert.equal(p[1].expires, 1893456000);
  assert.equal(p[1].sameSite, 'Lax');
  const s = JSON.parse(toSoftglaze(c));
  assert.equal('expires' in s[0], false);
  assert.deepEqual(Object.keys(s[1]), ['name', 'value', 'domain', 'path', 'expires', 'httpOnly', 'secure', 'sameSite']);
});

test('expiry units: seconds, milliseconds, ISO', () => {
  const c = [{ name: 'b', value: '2', domain: 'x.com', path: '/', secure: false, httpOnly: false, sameSite: '', expires: 1893456000 }];
  assert.equal(JSON.parse(toJson(c, 'seconds'))[0].expires, 1893456000);
  assert.equal(JSON.parse(toJson(c, 'milliseconds'))[0].expires, 1893456000000);
  assert.equal(JSON.parse(toJson(c, 'iso'))[0].expires, '2030-01-01T00:00:00.000Z');
  assert.equal(JSON.parse(toEditThisCookie(c, 'milliseconds'))[0].expirationDate, 1893456000000);
  // and our own parser reads all three back to the same second
  for (const u of ['seconds', 'milliseconds', 'iso']) assert.equal(parseJson(toJson(c, u)).cookies[0].expires, 1893456000, u);
});

test('EditThisCookie output', () => {
  const o = JSON.parse(toEditThisCookie([{ name: 'a', value: '1', domain: '.x.com', path: '/', secure: true, httpOnly: false, sameSite: 'None', expires: 0 }]))[0];
  assert.equal(o.hostOnly, false);
  assert.equal(o.session, true);
  assert.equal(o.sameSite, 'no_restriction');
  assert.equal('expirationDate' in o, false);
  assert.equal(o.storeId, '0');
});

test('Cookie header', () => {
  assert.equal(toHeader([{ name: 'a', value: 'b', path: '/' }, { name: 'c', value: 'd', path: '/' }]), 'Cookie: a=b; c=d');
  assert.equal(toHeader([{ name: 'a', value: '1', path: '/' }, { name: 'a', value: '2', path: '/deep/er' }]), 'Cookie: a=2; a=1');
  assert.equal(toHeader([{ name: 'u', value: 'ü ✓', path: '/' }]), 'Cookie: u=ü ✓');
});

test('domain filter includes subdomains, not look-alikes', () => {
  assert.ok(domainMatches('.example.com', 'example.com'));
  assert.ok(domainMatches('www.example.com', 'example.com'));
  assert.ok(domainMatches('a.b.example.com', '.example.com'));
  assert.ok(domainMatches('example.com', 'https://Example.com/path'));
  assert.ok(!domainMatches('notexample.com', 'example.com'));
  assert.ok(!domainMatches('example.com.evil.net', 'example.com'));
  assert.ok(!domainMatches('example.com', 'www.example.com'));
  assert.ok(domainMatches('anything.net', ''));
});

test('drop expired, domain filter, sort, missing SameSite', () => {
  const day = 86400;
  const now = Math.floor(NOW / 1000);
  const base = { path: '/', secure: true, httpOnly: false, sameSite: '' };
  const list = [
    { ...base, name: 'z', value: '1', domain: '.a.com', expires: now - day },
    { ...base, name: 'y', value: '2', domain: '.a.com', expires: 0 },
    { ...base, name: 'x', value: '3', domain: 'b.a.com', expires: now + day },
    { ...base, name: 'w', value: '4', domain: '.other.com', expires: now + 10 * day, sameSite: 'Strict' }
  ];
  const r = applyOptions(list, { domain: 'a.com', dropExpired: true, now: NOW, sort: 'name', sameSiteMissing: 'Lax' });
  assert.deepEqual(r.cookies.map((c) => c.name), ['x', 'y']);
  assert.deepEqual(r.stats, { filteredOut: 1, expiredDropped: 1 });
  assert.ok(r.cookies.every((c) => c.sameSite === 'Lax'));
  const byExp = applyOptions(list, { sort: 'expiry' }).cookies.map((c) => c.name);
  assert.deepEqual(byExp, ['z', 'x', 'w', 'y']); // session cookies last
  const byDomain = applyOptions(list, { sort: 'domain' }).cookies.map((c) => c.name);
  assert.deepEqual(byDomain, ['y', 'z', 'x', 'w']);
  assert.deepEqual(applyOptions(list, { domain: 'a.com, other.com' }).cookies.length, 4);
  // the input is not changed
  assert.equal(list[1].sameSite, '');
});

test('convertCookies: end to end with counts, errors and warnings', () => {
  const text = ['# Netscape HTTP Cookie File', T('.example.com', 'TRUE', '/', 'TRUE', '1893456000', 'sid', 'abc'), 'broken line', T('.example.org', 'TRUE', '/', 'FALSE', '1600000000', 'old', 'x'), T('.example.org', 'TRUE', '/', 'FALSE', '0', 'sess', 'y')].join('\n');
  const r = convertCookies(text, { output: 'json', dropExpired: true, now: NOW });
  assert.equal(r.inputFormat, 'netscape');
  assert.deepEqual(r.stats, { inputFormat: 'netscape', found: 4, valid: 3, invalid: 1, filteredOut: 0, expiredDropped: 1, output: 2, session: 1, expiredKept: 0, domains: 2 });
  assert.equal(JSON.parse(r.output).length, 2);
  assert.equal(r.errors[0].line, 3);
  const h = convertCookies(text, { output: 'header', domain: 'example.com', now: NOW });
  assert.equal(h.output, 'Cookie: sid=abc');
  const many = convertCookies(text, { output: 'header', now: NOW });
  assert.ok(many.warnings.some((w) => w.code === 'header-many-domains'));
});

test('convertCookies: empty input, a Cookie header pasted as input, nothing valid', () => {
  assert.equal(convertCookies('', { output: 'json' }).inputFormat, null);
  assert.equal(convertCookies('Cookie: a=b; c=d', { output: 'json' }).errors[0].code, 'header-input');
  const none = convertCookies('[{"name":"a"}]', { output: 'netscape' });
  assert.equal(none.output, '');
  assert.equal(none.errors.length, 1);
});

test('convertCookies: JSON in, Netscape out, with HttpOnly and session expiry 0', () => {
  const r = convertCookies(JSON.stringify([{ name: 'a', value: '1', domain: '.x.com', path: '/', httpOnly: true, secure: true, expires: -1 }]), { output: 'netscape' });
  const line = r.output.split('\n').find((l) => l.startsWith('#HttpOnly_'));
  assert.equal(line, T('#HttpOnly_.x.com', 'TRUE', '/', 'TRUE', '0', 'a', '1'));
});

test('parseCookies can be forced to a format', () => {
  assert.equal(parseCookies('[]', 'netscape').format, 'netscape');
  assert.equal(parseCookies('x', 'json').errors[0].code, 'json-syntax');
});

test('the example parses with no errors', () => {
  const r = convertCookies(EXAMPLE_NETSCAPE, { output: 'json', now: NOW });
  assert.equal(r.errors.length, 0);
  assert.equal(r.stats.output, 4);
  assert.equal(r.stats.expiredKept, 1);
});
