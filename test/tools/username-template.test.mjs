// node --test test/tools/username-template.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkTemplate, render, makeSession, buildBatch, formatRow, detectTemplate, cleanSaved, exportTemplates, importTemplates, upsertTemplate, DEFAULT_TEMPLATE, usedPlaceholders
} from '../../src/shared/tools/username-template.mjs';

const seq = () => { let i = 0; return () => ((i++ * 0.137) % 1); };

test('checkTemplate: empty, no user, unknown placeholder, spaces', () => {
  assert.deepEqual(checkTemplate(''), [{ code: 'empty' }]);
  assert.ok(checkTemplate('abc-{country}').some((p) => p.code === 'no_user'));
  assert.ok(checkTemplate('{user}-{bogus}').some((p) => p.code === 'unknown_placeholder' && p.name === 'bogus'));
  assert.ok(checkTemplate('{user} x').some((p) => p.code === 'space'));
  assert.deepEqual(checkTemplate(DEFAULT_TEMPLATE), []);
  assert.deepEqual(usedPlaceholders(DEFAULT_TEMPLATE).sort(), ['country', 'minutes', 'session', 'user']);
});

test('render: case of codes, spaces in a city, missing values', () => {
  const t = '{user}-country-{country}-city-{city}-sid-{session}-life-{minutes}';
  assert.equal(render(t, { user: 'Cust1', country: 'US', city: 'New York', session: 'aB1', minutes: 10 }), 'Cust1-country-us-city-new_york-sid-aB1-life-10');
  assert.equal(render(t, { user: 'u', country: 'us' }, { codeCase: 'upper' }), 'u-country-US-city--sid--life-');
  assert.equal(render('{user}-{x}', { user: 'u' }), 'u-{x}', 'unknown placeholder untouched');
  assert.equal(render('{user}-{country}', { user: 'u', country: 'De' }, { codeCase: 'asis' }), 'u-De');
});

test('makeSession: length, charset, bounds', () => {
  assert.equal(makeSession(12, 'digits', seq()).length, 12);
  assert.match(makeSession(20, 'hex', seq()), /^[0-9a-f]{20}$/);
  assert.match(makeSession(20, 'alpha', seq()), /^[a-z]{20}$/);
  assert.equal(makeSession(0, 'alnum', seq()).length, 8);
  assert.equal(makeSession(500, 'alnum', seq()).length, 64);
});

test('buildBatch: unique sessions, count capped, one row when no session placeholder', () => {
  const r = buildBatch({ template: DEFAULT_TEMPLATE, user: 'cust', country: 'us', minutes: 10, count: 200, sessionLength: 6, charset: 'alnum', host: 'gw.example.com', port: '7000', password: 'pw' });
  assert.equal(r.rows.length, 200);
  assert.equal(new Set(r.rows.map((x) => x.session)).size, 200);
  assert.ok(r.rows.every((x) => /^cust-country-us-session-[a-z0-9]{6}-lifetime-10$/.test(x.username)));
  assert.equal(buildBatch({ template: '{user}-country-{country}', user: 'c', country: 'de', count: 50 }).rows.length, 1);
  assert.equal(buildBatch({ template: DEFAULT_TEMPLATE, user: 'c', count: 99999 }).rows.length, 5000);
  assert.deepEqual(buildBatch({ template: '', user: 'c' }).rows, []);
});

test('formatRow: formats', () => {
  const row = { username: 'u-s', password: 'p@ss', host: 'h.example.com', port: '7000', protocol: 'socks5' };
  assert.equal(formatRow(row, 'hostportuserpass'), 'h.example.com:7000:u-s:p@ss');
  assert.equal(formatRow(row, 'userpass@hostport'), 'u-s:p@ss@h.example.com:7000');
  assert.equal(formatRow(row, 'url'), 'socks5://u-s:p%40ss@h.example.com:7000');
  assert.equal(formatRow(row, 'usernames'), 'u-s');
  const bare = { username: 'u-s', password: '', host: '', port: '', protocol: 'http' };
  assert.equal(formatRow(bare, 'hostportuserpass'), 'u-s', 'no host: just the login');
  assert.equal(formatRow({ ...bare, password: 'pw' }, 'userpass@hostport'), 'u-s:pw');
  assert.equal(formatRow({ ...bare, host: 'h', port: '1' }, 'hostportuserpass'), 'h:1:u-s');
});

test('detectTemplate: from a pasted example', () => {
  const a = detectTemplate('cust123-country-us-session-ab12cd34-lifetime-10');
  assert.equal(a.template, '{user}-country-{country}-session-{session}-lifetime-{minutes}');
  assert.equal(a.user, 'cust123');
  assert.deepEqual(a.found.sort(), ['country', 'minutes', 'session']);
  const b = detectTemplate('brand_user_region_DE_city_berlin_sid_xyz');
  assert.equal(b.template, '{user}_region_{state}_city_{city}_sid_{session}'.replace('region_{state}', 'region_{state}'));
  assert.equal(b.user, 'brand_user');
  assert.equal(detectTemplate('justauser').template, '');
  assert.equal(detectTemplate('has space').template, '');
  assert.equal(detectTemplate('').template, '');
  // a pinned value wins when the word has no keyword before it
  const c = detectTemplate('acct-us-ab12', { country: 'us', session: 'ab12' });
  assert.equal(c.template, '{user}-{country}-{session}');
  assert.equal(c.user, 'acct');
  // round trip
  const t = a.template;
  assert.equal(render(t, { user: a.user, ...a.values }), 'cust123-country-us-session-ab12cd34-lifetime-10');
});

test('saved templates: clean, export, import, upsert; no password is kept', () => {
  assert.equal(cleanSaved({ name: '', template: 'x' }), null);
  const c = cleanSaved({ name: 'My gw', template: '{user}-{country}', password: 'secret', charset: 'nope', port: '70a00', protocol: 'ftp', sessionLength: 999 });
  assert.equal(c.password, undefined);
  assert.equal(c.charset, 'alnum'); assert.equal(c.port, '7000'); assert.equal(c.protocol, 'http'); assert.equal(c.sessionLength, 64);
  const text = exportTemplates([c]);
  assert.ok(!text.includes('secret'));
  const back = importTemplates(text);
  assert.deepEqual(back.templates, [c]);
  assert.equal(importTemplates('nope').error, 'json');
  assert.equal(importTemplates('{"kind":"x"}').error, 'kind');
  assert.equal(importTemplates('{"kind":"softglaze-username-templates","templates":5}').error, 'shape');
  assert.equal(importTemplates(JSON.stringify({ kind: 'softglaze-username-templates', templates: [c, { bad: 1 }] })).skipped, 1);
  const list = upsertTemplate([c], { ...c, template: '{user}-{city}' });
  assert.equal(list.length, 1); assert.equal(list[0].template, '{user}-{city}');
  assert.equal(upsertTemplate(list, { name: 'MY GW', template: '{user}' }).length, 1, 'name match ignores case');
});
