'use strict';
// The custom provider guide: which section opens for which step, the 3-question type helper, the example
// values, the provider message, en/es key parity and the wiring in the builder and the providers page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const json = (lang) => JSON.parse(read('src', 'renderer', 'i18n', 'locales', lang, 'customProvider.json'));
const mod = (name) => import(pathToFileURL(path.join(ROOT, 'src', 'renderer', 'lib', name)).href);

function flatten(value, prefix = '', out = {}) {
  if (value && typeof value === 'object') for (const k of Object.keys(value)) flatten(value[k], prefix ? `${prefix}.${k}` : k, out);
  else out[prefix] = value;
  return out;
}

test('every step opens the matching guide section', async () => {
  const G = await mod('customProviderGuide.mjs');
  assert.equal(G.sectionForStep(0, 'gateway'), 'which');
  assert.equal(G.sectionForStep(1, 'api'), 'which');
  assert.equal(G.sectionForStep(2, 'gateway'), 'gateway');
  assert.equal(G.sectionForStep(2, 'api'), 'api');
  assert.equal(G.sectionForStep(2, 'list'), 'list');
  assert.equal(G.sectionForStep(3, 'api'), 'troubleshooting');
  for (const step of [0, 1, 2, 3]) for (const tpl of ['gateway', 'api', 'list']) assert.ok(G.GUIDE_SECTIONS.includes(G.sectionForStep(step, tpl)));
});

test('the 3-question helper picks the first yes, or none', async () => {
  const G = await mod('customProviderGuide.mjs');
  assert.equal(G.decideType({}), null);
  assert.equal(G.decideType({ gateway: 'yes' }), 'gateway');
  assert.equal(G.decideType({ gateway: 'no' }), null);
  assert.equal(G.decideType({ gateway: 'no', api: 'yes' }), 'api');
  assert.equal(G.decideType({ gateway: 'no', api: 'no', list: 'yes' }), 'list');
  assert.equal(G.decideType({ gateway: 'no', api: 'no', list: 'no' }), 'none');
  assert.equal(G.decideType({ gateway: 'yes', api: 'yes' }), 'gateway');
});

test('example values are harmless and fill a complete form', async () => {
  const G = await mod('customProviderGuide.mjs');
  const U = await mod('customProviderUi.mjs');
  const E = require('../src/main/customProviderEngine.js');
  for (const tpl of ['gateway', 'api', 'list']) {
    const base = { ...U.emptyDraft(tpl), name: 'Mine' };
    assert.equal(G.usesExampleValues(base), false);
    const d = G.applyExample(base);
    assert.equal(d.name, 'Mine');
    assert.equal(d.template, tpl);
    assert.equal(G.usesExampleValues(d), true, `${tpl} example points at example.com`);
    assert.equal(U.checkStep(d, 2), null, `${tpl} example passes the cheap step check`);
    assert.equal(d.cred.username, '', 'no credentials are filled in');
    assert.equal(d.cred.password, '');
  }
  const gw = G.applyExample(U.emptyDraft('gateway'));
  assert.equal(gw.gw.host, 'gate.example.com');
  assert.ok(E.applyPattern(gw.gw.usernamePattern, { user: 'bob', country: 'US' }).startsWith('bob-country-'));
  // The pattern placeholders are all known to the engine.
  const used = [...gw.gw.usernamePattern.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]);
  for (const name of used) assert.ok(U.PLACEHOLDERS.includes(name));
  // Replacing the host clears the example flag.
  gw.gw.host = 'gate.realvendor.io';
  assert.equal(G.usesExampleValues(gw), false);
});

test('the provider message is plain text with a greeting and thanks', async () => {
  const G = await mod('customProviderGuide.mjs');
  const en = json('en').guide.sections.ask;
  for (const kind of ['gateway', 'api', 'list']) {
    const txt = G.providerRequestText(en, kind);
    assert.ok(txt.startsWith(en.greeting));
    assert.ok(txt.endsWith(en.thanks));
    assert.ok(txt.includes(en[kind]));
  }
});

test('the guide link is the website page', async () => {
  const G = await mod('customProviderGuide.mjs');
  assert.equal(G.GUIDE_URL, 'https://browser.softglaze.com/docs/custom-providers');
});

test('en and es have the same guide and help keys', () => {
  const en = flatten({ guide: json('en').guide, help: json('en').help });
  const es = flatten({ guide: json('es').guide, help: json('es').help });
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
  for (const [k, v] of Object.entries(es)) assert.ok(String(v).trim(), `es ${k} is empty`);
  // Placeholders such as {{type}} must survive translation.
  for (const k of Object.keys(en)) {
    const a = (String(en[k]).match(/\{\{\w+\}\}/g) || []).sort().join();
    const b = (String(es[k]).match(/\{\{\w+\}\}/g) || []).sort().join();
    assert.equal(b, a, `interpolation of ${k}`);
  }
});

test('every guide section and every help tip used by the builder has text', async () => {
  const G = await mod('customProviderGuide.mjs');
  for (const lang of ['en', 'es']) {
    const j = json(lang);
    for (const id of G.GUIDE_SECTIONS) {
      assert.ok(j.guide.sections[id].title, `${lang} ${id} title`);
      assert.ok(Array.isArray(j.guide.sections[id].body) && j.guide.sections[id].body.length, `${lang} ${id} body`);
    }
    for (const q of G.DECISION_QUESTIONS) {
      assert.ok(j.guide.helper.q[q] && j.guide.helper.examples[q] && j.guide.helper.result[q]);
    }
  }
  const src = read('src', 'renderer', 'components', 'CustomProviderBuilder.jsx');
  const en = json('en').help;
  for (const tip of new Set([...src.matchAll(/ tip="(\w+)"/g)].map((m) => m[1]))) assert.ok(en[tip] && en[tip].text && en[tip].example, `help.${tip}`);
});

test('the builder and the providers page open the guide', () => {
  const b = read('src', 'renderer', 'components', 'CustomProviderBuilder.jsx');
  assert.match(b, /CustomProviderGuide/);
  assert.match(b, /sectionForStep\(step, draft\.template\)/);
  assert.match(b, /guide\.openLong/);
  assert.match(b, /help\.fill\.button/);
  const p = read('src', 'renderer', 'pages', 'ProxyProvidersPage.jsx');
  assert.match(p, /CustomProviderGuide/);
  assert.match(p, /guide\.openPage/);
  const g = read('src', 'renderer', 'components', 'CustomProviderGuide.jsx');
  assert.match(g, /DialogPrimitive\.Root/); // Radix: focus trap and Esc to close
  assert.match(g, /rel="noopener noreferrer"/);
});
