'use strict';
// Lifetime licences: required terms checkbox on Stripe Checkout,
// the consent saved on the Payment, and the refund line in the confirmation email. Mocked Stripe.
// src/env.js needs these two to load; the test must run without any .env file (the server has no CI of its own).
process.env.MASTER_KEY = process.env.MASTER_KEY || require('node:crypto').randomBytes(32).toString('base64');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'mysql://test@127.0.0.1/test';
const fake = { created: [], refuseTerms: false, refusePromotions: false, type: 'once' };
class FakeStripe {
  constructor() {
    this.products = { retrieve: async (id) => ({ id, name: 'SoftGlaze Browser Pro', tax_code: 'txcd_10000000' }) };
    this.prices = { list: async () => ({ data: [fake.type === 'once'
      ? { id: 'price_l', unit_amount: 4900, currency: 'usd', type: 'one_time', product: 'prod_x' }
      : { id: 'price_m', unit_amount: 500, currency: 'usd', type: 'recurring', recurring: { interval: 'month' }, product: 'prod_x' }] }) };
    this.checkout = { sessions: { create: async (p) => {
      if (p.custom_text && p.managed_payments) throw Object.assign(new Error('You cannot use custom_text with Managed Payments.'), { type: 'StripeInvalidRequestError' });
      if (fake.refuseAll) throw Object.assign(new Error(fake.refuseAll), { type: 'StripeInvalidRequestError' });
      if (fake.extras && ((p.consent_collection && p.consent_collection.promotions) || p.after_expiration)) throw Object.assign(new Error(fake.extras.message), { type: 'StripeInvalidRequestError', param: fake.extras.param });
      if (fake.refuseTerms && p.consent_collection && p.consent_collection.terms_of_service) {
        const e = new Error('Terms of service URL missing: consent_collection[terms_of_service] needs it.'); e.type = 'StripeInvalidRequestError'; e.param = 'consent_collection[terms_of_service]'; throw e;
      }
      if (fake.refusePromotions && p.consent_collection && p.consent_collection.promotions) {
        const e = new Error('You cannot use consent_collection[promotions].'); e.type = 'StripeInvalidRequestError'; e.param = 'consent_collection[promotions]'; throw e;
      }
      fake.created.push(p); return { id: 'cs_test_x', url: 'https://checkout.stripe.test/x' };
    } } };
  }
}
const stripePath = require.resolve('stripe');
require.cache[stripePath] = { id: stripePath, filename: stripePath, loaded: true, exports: FakeStripe };

const test = require('node:test');
const assert = require('node:assert/strict');
const stripeProvider = require('../src/providers/stripe');
const terms = require('../src/lifetimeTerms');
const { appendToBody, renderEmail } = require('../src/email/render');

const lifetime = { key: 'pro-lifetime', name: 'Pro Lifetime', tier: 'pro', amount: 4900, currency: 'usd', interval: 'once', months: 1200 };
const monthly = { key: 'pro', name: 'Pro', tier: 'pro', amount: 500, currency: 'usd', interval: 'month', months: 1 };
const base = { secretKey: 'sk_test_x', tenantId: 't1', installId: 'i1', account: 'a@example.com' };

test('lifetime checkout requires the terms checkbox and sends no text of our own', async () => {
  fake.type = 'once'; fake.created.length = 0;
  await stripeProvider.createCheckout({ ...base, plan: lifetime });
  const p = fake.created[0];
  assert.equal(p.consent_collection.terms_of_service, 'required');
  assert.equal(p.consent_collection.promotions, 'auto', 'the promotions box is kept next to it');
  assert.equal(p.custom_text, undefined, 'Stripe: You cannot use custom_text with Managed Payments');
});

test('a subscription checkout gets no terms checkbox', async () => {
  fake.type = 'month'; fake.created.length = 0;
  await stripeProvider.createCheckout({ ...base, plan: monthly });
  const p = fake.created[0];
  assert.equal(p.consent_collection.terms_of_service, undefined);
  assert.equal(p.custom_text, undefined);
});

test('if Stripe refuses the promotions box the lifetime consent stays', async () => {
  fake.type = 'once'; fake.created.length = 0; fake.refusePromotions = true;
  await stripeProvider.createCheckout({ ...base, plan: lifetime });
  fake.refusePromotions = false;
  assert.deepEqual(fake.created[0].consent_collection, { terms_of_service: 'required' });
});

test('if Stripe refuses the terms checkbox the lifetime checkout fails and is never sold without it', async () => {
  fake.type = 'once'; fake.created.length = 0; fake.refuseTerms = true;
  await assert.rejects(stripeProvider.createCheckout({ ...base, plan: lifetime }), (e) => e.code === 'terms_consent_unavailable' && e.status === 503);
  fake.refuseTerms = false;
  assert.equal(fake.created.length, 0);
});

// 31 Dec 2026: Stripe refused the promotions box with a text about terms of service, and every plan stopped selling.
test('whatever Stripe says about the optional extras, the plain sale goes through', async () => {
  const path = require.resolve('../src/providers/stripe');
  const texts = [
    ['In order to use promotional consent collection, you must agree to the terms of service.', undefined],
    ['You must agree to the terms of service in the Dashboard.', undefined],
    ['You must agree to the terms of service.', 'consent_collection[promotions]'],
    ['Something new that nobody has seen.', undefined]
  ];
  for (const [message, param] of texts) for (const [type, plan] of [['month', monthly], ['once', lifetime]]) {
    delete require.cache[path]; // what was refused is remembered per process
    const fresh = require('../src/providers/stripe');
    fake.type = type; fake.created.length = 0; fake.extras = { message, param };
    const r = await fresh.createCheckout({ ...base, plan });
    assert.ok(r.url, message);
    assert.equal((fake.created[0].consent_collection || {}).promotions, undefined);
    assert.equal((fake.created[0].consent_collection || {}).terms_of_service, type === 'once' ? 'required' : undefined, 'the lifetime terms stay');
  }
  fake.extras = null;
});

test('a plain sale that Stripe refuses is a clear answer with the reason for the log, not a server error', async () => {
  fake.type = 'month'; fake.refuseAll = 'Your account cannot currently make live charges.';
  await assert.rejects(stripeProvider.createCheckout({ ...base, plan: monthly }), (e) => e instanceof stripeProvider.StripeCheckoutError && e.code === 'stripe_refused' && e.status === 503 && /live charges/.test(e.message));
  fake.refuseAll = null;
});

test('recordConsent saves an accepted consent once and ignores a session without it', async () => {
  const rows = [{ id: 'p1', note: 'Activation code SG-AAAAAAAAAAAA' }];
  const db = { payment: {
    findFirst: async () => rows[0],
    update: async ({ data }) => { rows[0] = { ...rows[0], ...data }; return rows[0]; }
  } };
  const s = { id: 'cs_test_1', metadata: { planKey: 'pro-lifetime' }, consent: { terms_of_service: 'accepted' } };
  assert.equal(await terms.recordConsent(db, 't1', { ...s, consent: { terms_of_service: null } }), false);
  assert.equal(await terms.recordConsent(db, 't1', s), true);
  assert.match(rows[0].note, /Activation code SG-AAAAAAAAAAAA\nTerms accepted at checkout .* \d{4}-\d\d-\d\dT/);
  assert.equal(await terms.recordConsent(db, 't1', s), false, 'not twice');
});

test('the refund line goes above the footer of a rendered email, in html and text', () => {
  const r = renderEmail({ subject: 'S', html: '<p>Hello</p>', text: 'Hello', category: 'essential', lang: 'en', key: 'activation_code' }, { appName: 'SoftGlaze Browser', companyName: 'SoftGlaze', email: 'a@example.com' });
  const out = appendToBody(r, { html: terms.REFUND_LINE_HTML, text: terms.REFUND_LINE_TEXT });
  assert.ok(out.html.indexOf('Refunds: within 7 days') > out.html.indexOf('Hello'));
  assert.ok(out.html.indexOf('Refunds: within 7 days') < out.html.indexOf('This email was sent by'));
  assert.ok(out.text.indexOf('Refunds: within 7 days of purchase, see https://browser.softglaze.com/refund-policy') > out.text.indexOf('Hello'));
  assert.ok(out.text.indexOf('Refunds:') < out.text.indexOf('--'));
  assert.ok(!/[–—]/.test(terms.REFUND_LINE_TEXT + terms.REFUND_LINE_HTML));
});
