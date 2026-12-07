'use strict';
// Customer.country: filled from the app's OS region on sign-in, never overwritten, and backfilled
// from stored sign-up countries (and Stripe billing countries when a fetcher is supplied).
const H = require('./helpers/harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const { backfillCountries } = require('../src/customers/countryBackfill');
const { setCountryIfMissing, isoCountry } = require('../src/util/country');

const T = 'tenant1';
test.before(async () => { await H.start(); await H.seedTenant(T); });
test.after(() => H.stop());

const mk = (email, extra = {}) => H.db.customer.create({ data: { tenantId: T, email, emailKey: email, source: 'app', ...extra } });

test('isoCountry accepts two letters only', () => {
  assert.equal(isoCountry(' pk '), 'PK');
  for (const v of ['', 'PAK', '1', null, undefined, 5, 'XX']) assert.equal(isoCountry(v), null);
});

test('setCountryIfMissing fills an empty country and never overwrites', async () => {
  const a = await mk('s1@example.com');
  const b = await mk('s2@example.com', { country: 'DE' });
  assert.equal(await setCountryIfMissing(H.db, T, a.id, 'fr'), 'FR');
  assert.equal(await setCountryIfMissing(H.db, T, b.id, 'FR'), null);
  assert.equal((await H.db.customer.findUnique({ where: { id: b.id } })).country, 'DE');
});

test('app sign-up with country=PK (OS region) stores PK on the customer', async () => {
  const inst = await H.newInstall(T, 'cty1');
  const r = await H.verify(T, inst, 'cty1@example.com', { country: 'PK' });
  assert.equal(r.status, 200);
  const c = await H.db.customer.findFirst({ where: { tenantId: T, emailKey: 'cty1@example.com' } });
  assert.equal(c.country, 'PK');
});

test('backfill: dry run counts, apply writes, second run is a no-op; Stripe fetcher is used only when given', async () => {
  const a = await mk('bf1@example.com');
  const b = await mk('bf2@example.com');
  const c = await mk('bf3@example.com');
  await H.db.emailVerification.create({ data: { tenantId: T, installId: 'i1', customerId: a.id, email: a.email, emailKey: a.emailKey, country: 'GB', codeHash: 'x', expiresAt: new Date(Date.now() + 1e6) } });
  await H.db.payment.create({ data: { tenantId: T, provider: 'stripe', providerRef: 'cs_live_abcdefghij1', amount: 500, currency: 'USD', status: 'paid', plan: 'pro', customerId: b.id } });
  const stripe = { fetchSession: async (id) => (id === 'cs_live_abcdefghij1' ? { customer_details: { address: { country: 'ca' } } } : null) };

  const dry = await backfillCountries(H.db, T, { dryRun: true, stripe });
  assert.equal(dry.fromSignup, 1);
  assert.equal(dry.fromStripe, 1);
  assert.equal((await H.db.customer.findUnique({ where: { id: a.id } })).country, null, 'dry run writes nothing');

  const noStripe = await backfillCountries(H.db, T, { dryRun: true });
  assert.equal(noStripe.fromStripe, 0);

  const run = await backfillCountries(H.db, T, { dryRun: false, stripe });
  assert.equal(run.fromSignup, 1);
  assert.equal(run.fromStripe, 1);
  assert.equal((await H.db.customer.findUnique({ where: { id: a.id } })).country, 'GB');
  assert.equal((await H.db.customer.findUnique({ where: { id: b.id } })).country, 'CA');
  assert.equal((await H.db.customer.findUnique({ where: { id: c.id } })).country, null);
  const again = await backfillCountries(H.db, T, { dryRun: false, stripe });
  assert.equal(again.fromSignup + again.fromStripe, 0);
});
