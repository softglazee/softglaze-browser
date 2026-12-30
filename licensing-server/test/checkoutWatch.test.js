'use strict';
// The alarm for a broken checkout (src/checkoutWatch.js).
const H = require('./helpers/harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const stripeProvider = require('../src/providers/stripe');
const { sealJson } = require('../src/crypto/secrets');
const watch = require('../src/checkoutWatch');

const T = 'tenant1'; const db = H.db; const HOUR = 3600000;
let broken = null; const opened = []; const closed = [];
stripeProvider.createCheckout = async ({ plan }) => {
  if (broken) throw new stripeProvider.StripeCheckoutError('stripe_refused', broken, 503);
  opened.push(plan.key); return { url: 'https://stripe.test/x', ref: `cs_test_${opened.length}` };
};
stripeProvider.expireSession = async ({ sessionId }) => { closed.push(sessionId); };
let tenant; const t0 = Date.now();
const alerts = () => H.mail.sent.filter((m) => m.to === 'support@softglaze.com');

test.before(async () => {
  await H.start(); tenant = await H.seedTenant(T);
  await db.tenantPaymentConfig.create({ data: { tenantId: T, provider: 'stripe', enabled: true, secretsSealed: sealJson({ secretKey: 'sk_live_secretvalue', webhookSecret: 'w' }) } });
  if (!(await db.plan.findMany({ where: { tenantId: T } })).some((p) => p.active && p.amount > 0)) await db.plan.create({ data: { tenantId: T, key: 'pro', name: 'Pro', tier: 'pro', amount: 500, currency: 'USD', interval: 'month', months: 1, active: true } });
});
test.after(() => H.stop());

test('a working checkout: every page is closed again, no payment row, no email, and not more often than every 6 hours', async () => {
  const before = (await db.payment.findMany({})).length;
  const r = await watch.checkTenant(db, tenant, { now: t0 });
  assert.ok(r.checked >= 1); assert.equal(r.failed, 0);
  assert.equal(closed.length, opened.length);
  assert.ok(!opened.includes('free'));
  assert.equal((await db.payment.findMany({})).length, before);
  assert.equal(alerts().length, 0);
  assert.ok((await watch.checkTenant(db, tenant, { now: t0 + HOUR })).skipped);
});

test('it breaks: one email with the reason and no key, a reminder a day later, one email when it works again', async () => {
  broken = 'Stripe refused the checkout: bad key sk_live_secretvalue';
  await watch.checkTenant(db, tenant, { now: t0 + 7 * HOUR });
  assert.equal(alerts().length, 1);
  assert.match(alerts()[0].subject, /customers cannot pay/);
  assert.match(alerts()[0].text, /Stripe refused the checkout/);
  assert.ok(!alerts()[0].text.includes('secretvalue') && !alerts()[0].html.includes('secretvalue'));
  await watch.checkTenant(db, tenant, { now: t0 + 14 * HOUR });
  assert.equal(alerts().length, 1);
  await watch.checkTenant(db, tenant, { now: t0 + 32 * HOUR });
  assert.equal(alerts().length, 2);
  broken = null;
  await watch.checkTenant(db, tenant, { now: t0 + 39 * HOUR });
  assert.match(alerts().at(-1).subject, /works again/);
  await watch.checkTenant(db, tenant, { now: t0 + 46 * HOUR });
  assert.equal(alerts().length, 3);
});

test('a real buyer who gets an error: plain answer for them, an email for the owner', async () => {
  broken = 'Stripe said no'; const n = alerts().length;
  const plan = (await db.plan.findMany({ where: { tenantId: T, active: true } })).find((p) => p.amount > 0 && p.interval !== 'once');
  const r = await H.call('POST', '/v1/checkout', { body: { tenantId: T, planKey: plan.key, provider: 'stripe' } });
  assert.equal(r.status, 503); assert.ok(!r.text.includes('Stripe said no'));
  for (let i = 0; i < 50 && alerts().length === n; i += 1) await new Promise((ok) => setTimeout(ok, 10));
  assert.equal(alerts().length, n + 1);
  assert.match(alerts().at(-1).text, /A customer tried to buy/);
  broken = null;
});

test('an email that cannot be sent never breaks the checkout or the cron, and is tried again', async () => {
  broken = 'down'; H.mail.fail = () => new Error('smtp down');
  const base = t0 + 100 * HOUR; await db.jobLock.deleteMany({ where: { name: watch.rowName(T) } });
  assert.equal((await watch.checkTenant(db, tenant, { now: base })).failed >= 1, true);
  H.mail.fail = null; const n = alerts().length;
  await watch.checkTenant(db, tenant, { now: base + 7 * HOUR });
  assert.equal(alerts().length, n + 1);
  broken = null;
});
