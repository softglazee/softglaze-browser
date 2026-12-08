'use strict';
// 1.0.32 app fixes: built-in plan names / periods and starter macros show in the UI language, Enterprise Lifetime
// (unlimited seats) reads as "Unlimited" in Members + Billing, the Holiday banner copy never promises a refund window.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const R = path.join(__dirname, '..', 'src', 'renderer');
const LOCALES = path.join(R, 'i18n', 'locales');
const CODES = fs.readdirSync(LOCALES).filter((d) => fs.statSync(path.join(LOCALES, d)).isDirectory());
const json = (code, ns) => JSON.parse(fs.readFileSync(path.join(LOCALES, code, `${ns}.json`), 'utf8'));
const load = () => import(pathToFileURL(path.join(R, 'lib', 'planLabels.mjs')).href);

// A tiny t(): looks the key up in a namespace object, picks a plural form by count (en rules are enough here).
const makeT = (ns) => (key, opts = {}) => {
  const get = (k) => k.split('.').reduce((o, p) => (o == null ? o : o[p]), ns);
  const plural = opts.count != null && get(`${key}_${opts.count === 1 ? 'one' : 'other'}`) != null;
  const v = get(plural ? `${key}_${opts.count === 1 ? 'one' : 'other'}` : key);
  return String(v).replace(/\{\{(\w+)\}\}/g, (_, n) => opts[n]);
};

test('18 locales carry planLabels, starterMacros and the unlimited seat strings', () => {
  assert.equal(CODES.length, 18);
  for (const c of CODES) {
    const b = json(c, 'billing');
    for (const k of ['freeTrial', 'week', 'month', 'year']) assert.ok(b.planLabels[k], `${c} planLabels.${k}`);
    assert.ok(Object.keys(b.planLabels).some((k) => k.startsWith('days_')), `${c} days plural`);
    assert.ok(Object.keys(b.planLabels).some((k) => k.startsWith('months_')), `${c} months plural`);
    assert.ok(b.seats.unlimited && b.seats.unlimited.includes('{{used}}'), `${c} billing seats.unlimited`);
    assert.ok(json(c, 'members').seats.unlimited, `${c} members seats.unlimited`);
    const a = json(c, 'automation').starterMacros;
    assert.deepEqual(Object.keys(a), ['warmScroll', 'signup', 'login', 'search', 'read'], c);
    for (const v of Object.values(a)) assert.ok(v.name && v.description, c);
  }
});

test('Spanish shows the trial card, the periods and the starter macros in Spanish', async () => {
  const { planNameText, planPeriodText, macroNameText, macroDescriptionText } = await load();
  const tb = makeT(json('es', 'billing'));
  assert.equal(planNameText(tb, 'Free Trial'), 'Prueba gratuita');
  assert.equal(planNameText(tb, 'Pro'), 'Pro');
  assert.equal(planNameText(tb, 'Enterprise'), 'Enterprise');
  assert.equal(planPeriodText(tb, 'month'), 'mes');
  assert.equal(planPeriodText(tb, 'year'), 'año');
  assert.equal(planPeriodText(tb, '7 days'), '7 días');
  const ta = makeT(json('es', 'automation'));
  const en = json('en', 'automation').starterMacros;
  const seeded = { name: 'Read & dwell', description: en.read.description };
  assert.equal(macroNameText(ta, seeded, en), 'Leer y permanecer');
  assert.match(macroDescriptionText(ta, seeded, en), /^Abre un artículo/);
});

test('every locale translates the trial card name apart from English (no English left in es/de/ru/uk)', () => {
  for (const c of CODES.filter((x) => x !== 'en')) {
    const b = json(c, 'billing').planLabels;
    assert.notEqual(b.freeTrial, 'Free Trial', c);
    assert.notEqual(b.month, 'month', c);
    const a = json(c, 'automation').starterMacros;
    for (const [k, v] of Object.entries(a)) assert.notEqual(v.name, json('en', 'automation').starterMacros[k].name, `${c} ${k}`);
  }
});

test('an edited, renamed or custom plan / macro is shown exactly as stored', async () => {
  const { planNameText, planPeriodText, macroNameText, macroDescriptionText } = await load();
  const tb = makeT(json('es', 'billing'));
  assert.equal(planNameText(tb, 'Agency'), 'Agency');
  assert.equal(planPeriodText(tb, 'quarter'), 'quarter');
  const ta = makeT(json('es', 'automation'));
  const en = json('en', 'automation').starterMacros;
  const edited = { name: 'Read & dwell', description: 'My own notes' };
  assert.equal(macroNameText(ta, edited, en), 'Read & dwell');
  assert.equal(macroDescriptionText(ta, edited, en), 'My own notes');
  const custom = { name: 'My macro', description: '' };
  assert.equal(macroNameText(ta, custom, en), 'My macro');
});

test('the English starter macro texts match what main seeds (so the translated names always apply)', async () => {
  const { STARTER_MACRO_KEYS } = await load();
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipcHandlers.js'), 'utf8');
  const block = main.slice(main.indexOf('const STARTER_MACROS = ['), main.indexOf('const STARTER_MACRO_REPLACED'));
  const en = json('en', 'automation').starterMacros;
  for (const [name, key] of Object.entries(STARTER_MACRO_KEYS)) {
    assert.ok(block.includes(`name: '${name}'`), name);
    assert.equal(en[key].name, name);
    const desc = en[key].description;
    assert.ok(block.includes(desc.replace(/'/g, "\\'")) || block.includes(desc), `${name} description`);
  }
});

test('built-in plan name and period strings in main are the ones the labels translate', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipcHandlers.js'), 'utf8');
  assert.match(main, /name: 'Free Trial'/);
  const cat = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'planCatalog.js'), 'utf8');
  for (const w of ["'year'", "'week'", "'month'", '} days`', '} months`']) assert.ok(cat.includes(w), w);
});

test('Enterprise Lifetime team (unlimited seats): no cap, Members and Billing say "Unlimited"', () => {
  const teamPolicy = require('../src/main/teamPolicy');
  const lic = { type: 'paid', tier: 'enterprise', unlimitedSeats: true };
  const members = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, status: 'ACTIVE', parentMemberId: i === 0 ? null : 1 }));
  const u = teamPolicy.seatUsage(members, 1, lic);
  assert.equal(u.unlimited, true);
  assert.equal(u.total, -1);
  assert.equal(u.full, false);
  assert.equal(teamPolicy.canTakeSeat(members, 1, lic).ok, true);
  // Monthly / yearly Enterprise keep their cap and are not "unlimited".
  const capped = teamPolicy.seatUsage(members.slice(0, 3), 1, { type: 'paid', tier: 'enterprise' });
  assert.equal(capped.total, 25);
  assert.notEqual(capped.unlimited, true);
  const members_ = fs.readFileSync(path.join(R, 'pages', 'MembersPage.jsx'), 'utf8');
  const billing = fs.readFileSync(path.join(R, 'pages', 'BillingPage.jsx'), 'utf8');
  assert.match(members_, /seats\.unlimited === true[^\n]*t\('seats\.unlimited'\)/);
  assert.match(billing, /seats\.unlimited === true/);
  assert.match(billing, /t\('seats\.unlimited', \{ used: seats\.used \}\)/);
});

test('Holiday banner copy never mentions a refund window (lifetime refund is 7 days, stated on the sale page)', () => {
  for (const c of CODES) {
    const p = json(c, 'common').promo || json(c, 'main').promo;
    if (!p) continue;
    const s = JSON.stringify(p);
    assert.doesNotMatch(s, /14[- ]?(day|d\b)|refund/i, c);
  }
  const src = fs.readFileSync(path.join(R, 'lib', 'promoBanner.mjs'), 'utf8');
  assert.doesNotMatch(src, /14[- ]?day|refund/i);
});

test('long sidebar labels no longer push items off: nav is a flex child that can shrink and shows a "more below" fade', () => {
  const shell = fs.readFileSync(path.join(R, 'components', 'AppShell.jsx'), 'utf8');
  assert.match(shell, /<nav ref=\{navRef\} className="flex-1 min-h-0 overflow-y-auto/);
  assert.match(shell, /navMore &&/);
  assert.match(shell, /max-height:1120px/);
});
