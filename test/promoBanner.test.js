'use strict';
// Holiday Sale offer banner (lib/promoBanner.mjs, components/PromoBanner.jsx): unpaid licences only (Free, trial,
// grace, ended), inside 9 Dec 2026 19:00 (midnight in Pakistan) to 10 Jan 2027 23:59:59 UTC, prices and state from the server offers,
// an honest end date, dismissible, hidden for lifetime holders, drawn by AppShell next to the licence notice.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const R = path.join(__dirname, '..', 'src', 'renderer');
const load = () => import(pathToFileURL(path.join(R, 'lib', 'promoBanner.mjs')).href);

const L = {
  paid: { type: 'paid', isPaid: true },
  exempt: { type: 'source-owner', isPaid: true, isExempt: true },
  trial: { type: 'trial', isTrial: true, daysLeftTrial: 5 },
  grace: { type: 'trial', isGrace: true, daysLeftGrace: 2 },
  ended: { type: 'trial', isBanned: true },
  free: { type: 'free', isFree: true, isPaid: false },
  otherPc: { type: 'trial', isTrial: true, reason: 'machine_mismatch' },
  lifetimeFlagless: { type: 'free', isFree: true, plan: 'pro-lifetime', endsAt: '2126-01-01T00:00:00Z' }
};
const at = (s) => Date.parse(s);
const OFFERS = [
  { key: 'pro-lifetime', tier: 'pro', amount: 4900, currency: 'USD', lifetime: true, state: 'open', endsAt: null },
  { key: 'enterprise-lifetime', tier: 'enterprise', amount: 24900, currency: 'USD', lifetime: true, state: 'open', endsAt: null },
  { key: 'pro-monthly', tier: 'pro', amount: 2900, currency: 'USD', lifetime: false, state: 'open' }
];

test('only inside the UTC window: 9 Dec 2026 19:00 (midnight in Pakistan) to 10 Jan 2027 23:59:59', async () => {
  const { pickPromo, PROMOS } = await load();
  assert.equal(PROMOS.length, 1);
  assert.equal(pickPromo(L.trial, { now: at('2026-12-09T18:59:59Z') }), null);
  assert.equal(pickPromo(L.trial, { now: at('2026-12-09T19:00:00Z') }).id, 'holiday-2026');
  assert.equal(pickPromo(L.trial, { now: at('2027-01-10T23:59:59Z') }).id, 'holiday-2026');
  assert.equal(pickPromo(L.trial, { now: at('2027-01-11T00:00:00Z') }), null);
  assert.equal(pickPromo(L.trial, { now: at('2026-11-27T00:00:00Z') }), null, 'Black Friday is over');
  assert.match(pickPromo(L.trial, { now: at('2026-12-15T00:00:00Z') }).url, /utm_campaign=holiday2026/);
});

test('unpaid licences see it; paid, exempt, lifetime, another computer and no licence do not', async () => {
  const { pickPromo } = await load();
  const now = at('2026-12-15T12:00:00Z');
  for (const k of ['trial', 'grace', 'ended', 'free']) assert.ok(pickPromo(L[k], { now }), k);
  for (const k of ['paid', 'exempt', 'otherPc', 'lifetimeFlagless']) assert.equal(pickPromo(L[k], { now }), null, k);
  assert.equal(pickPromo(null, { now }), null);
  assert.equal(pickPromo(L.trial, { now, path: '/billing' }), null, 'not on Billing');
});

test('prices come from the server offers, formatted; with no answer the offer shows without a price', async () => {
  const { pickPromo, formatOfferPrice, readOffers } = await load();
  const now = at('2026-12-15T12:00:00Z');
  assert.equal(formatOfferPrice(4900, 'USD'), 'US$49');
  assert.equal(formatOfferPrice(4950, 'USD'), 'US$49.50');
  assert.equal(formatOfferPrice(4900, 'EUR'), 'EUR 49');
  assert.equal(formatOfferPrice(0, 'USD'), null);
  const p = pickPromo(L.free, { now, offers: OFFERS });
  assert.match(p.text, /Pro Lifetime US\$49 or Enterprise Lifetime US\$249/);
  assert.match(p.text, /Ends January 10, 2027 at 23:59 UTC/);
  assert.match(p.text, /23:59/);
  const changed = pickPromo(L.free, { now, offers: [{ ...OFFERS[0], amount: 5900 }, OFFERS[1]] });
  assert.match(changed.text, /US\$59/, 'a price changed on the server shows without a release');
  const one = pickPromo(L.free, { now, offers: [OFFERS[0]] });
  assert.match(one.text, /Pro Lifetime US\$49, one payment/);
  const none = pickPromo(L.free, { now, offers: null });
  assert.ok(!/US\$|\{\{/.test(none.text), 'no price written when the server is unknown');
  assert.match(none.text, /Holiday Sale/);
  assert.deepEqual(readOffers(undefined), { known: false });
});

test('hidden when the server says the lifetime offers ended, sold out or have not started', async () => {
  const { pickPromo } = await load();
  const now = at('2026-12-15T12:00:00Z');
  for (const state of ['ended', 'sold_out', 'upcoming']) {
    assert.equal(pickPromo(L.free, { now, offers: OFFERS.map((o) => ({ ...o, state })) }), null, state);
  }
  assert.equal(pickPromo(L.free, { now, offers: [] }), null, 'no lifetime plan on the server');
  assert.ok(pickPromo(L.free, { now, offers: [{ ...OFFERS[0], state: 'sold_out' }, OFFERS[1]] }), 'one tier still open');
});

test('the end date is the earlier of the window end and the server end', async () => {
  const { pickPromo } = await load();
  const now = at('2026-12-15T12:00:00Z');
  const early = pickPromo(L.free, { now, offers: OFFERS.map((o) => ({ ...o, endsAt: '2026-12-31T23:59:59.000Z' })) });
  assert.equal(early.end, at('2026-12-31T23:59:59Z'));
  assert.match(early.text, /December 31, 2026/);
  const late = pickPromo(L.free, { now, offers: OFFERS.map((o) => ({ ...o, endsAt: '2027-02-01T00:00:00.000Z' })) });
  assert.equal(late.end, at('2027-01-10T23:59:59Z'), 'never later than the built-in window');
  assert.equal(pickPromo(L.free, { now: at('2026-12-31T23:59:59.500Z'), offers: OFFERS.map((o) => ({ ...o, endsAt: '2026-12-31T23:59:59.000Z' })) }), null, 'past the server end');
});

test('dismissal is kept per offer, and storage errors never throw', async () => {
  const { pickPromo, isPromoDismissed, dismissPromo } = await load();
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) };
  dismissPromo('holiday-2026', storage);
  assert.equal(isPromoDismissed('holiday-2026', storage), true);
  assert.equal(isPromoDismissed('other', storage), false);
  const dismissed = (id) => isPromoDismissed(id, storage);
  assert.equal(pickPromo(L.trial, { now: at('2026-12-20T00:00:00Z'), dismissed }), null);
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(isPromoDismissed('holiday-2026', broken), false);
  assert.doesNotThrow(() => dismissPromo('holiday-2026', broken));
});

test('the words come from the common namespace in every language; English fallback; store-safe wording', async () => {
  const { pickPromo } = await load();
  const bundle = (lang) => JSON.parse(fs.readFileSync(path.join(R, 'i18n', 'locales', lang, 'common.json'), 'utf8')).promo;
  const tFor = (lang) => (key, { defaultValue } = {}) => key.split('.').slice(1).reduce((o, k) => (o ? o[k] : undefined), bundle(lang)) ?? defaultValue;
  const now = at('2026-12-15T00:00:00Z');
  const plain = pickPromo(L.free, { now, offers: OFFERS });
  assert.equal(plain.cta, 'See the offer');
  const en = pickPromo(L.free, { now, offers: OFFERS, t: tFor('en') });
  assert.equal(en.text, plain.text, 'the English locale matches the fallback');
  const es = pickPromo(L.free, { now, offers: OFFERS, t: tFor('es'), lang: 'es' });
  assert.match(es.text, /US\$249/);
  assert.ok(!es.text.includes('{{'), 'every placeholder filled');
  assert.equal(es.cta, 'Ver la oferta');
  const langs = fs.readdirSync(path.join(R, 'i18n', 'locales'));
  assert.equal(langs.length, 18);
  for (const lang of langs) {
    const b = bundle(lang);
    assert.ok(b && b.holiday2026 && b.cta && b.dismiss, `${lang} has the promo texts`);
    assert.ok(!b.bf2026 && !b.xmas2026, `${lang}: old offers removed`);
    assert.match(b.holiday2026.text, /\{\{pro\}\}/, `${lang} Pro price`);
    assert.match(b.holiday2026.text, /\{\{enterprise\}\}/, `${lang} Enterprise price`);
    assert.match(b.holiday2026.text, /\{\{end\}\}/, `${lang} end date`);
    assert.match(b.holiday2026.textOne, /\{\{plan\}\}.*\{\{price\}\}|\{\{price\}\}.*\{\{plan\}\}/, `${lang} single price`);
    assert.match(b.holiday2026.textNoPrice, /\{\{end\}\}/, `${lang} no-price end date`);
    for (const k of ['text', 'textOne', 'textNoPrice']) assert.doesNotMatch(b.holiday2026[k], /\d\d\$|\$\d/, `${lang}: no price written in the locale`);
  }
  const all = JSON.stringify(langs.map(bundle));
  assert.ok(!/[–—]/.test(all), 'no en or em dashes');
  assert.ok(!/antidetect|undetectable|bypass|evade|spoof|stealth|\bban\b|fake|anonymous/i.test(all));
});

test('AppShell draws the banner in the page flow, asks the server for the offers, and lets it replace the trial-ending banner', () => {
  const shell = fs.readFileSync(path.join(R, 'components', 'AppShell.jsx'), 'utf8');
  assert.match(shell, /<PromoBanner promo=\{promo\}/);
  assert.match(shell, /rawLicenseNotice\.kind === 'trialEnding' \? null/);
  assert.match(shell, /softglazeApi\.billing\.getOffers\(\)/);
  const comp = fs.readFileSync(path.join(R, 'components', 'PromoBanner.jsx'), 'utf8');
  assert.match(comp, /target="_blank"/);
  assert.ok(!/fixed|absolute/.test(comp.replace(/^\s*\/\/.*$/gm, '')), 'never over the page');
});
