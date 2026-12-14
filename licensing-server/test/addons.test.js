'use strict';
// Social Publisher add-on (src/addons/service.js): offers, checkout rules, Stripe webhook activation, the lease claim.
const h = require('./helpers/harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const stripeProvider = require('../src/providers/stripe');
const { sealJson } = require('../src/crypto/secrets');

const DAY = 86400000;
const { db, call, admin, decodeLease, leaseVerifies } = h;
let tenant; let seq = 0;
const stripeCalls = [];
stripeProvider.createCheckout = async (args) => { stripeCalls.push(args); return { url: 'https://stripe.test/pay', ref: `cs_${++seq}` }; };
stripeProvider.verifyEvent = ({ rawBody }) => JSON.parse(Buffer.from(rawBody).toString('utf8'));

test.before(async () => {
  await h.start();
  tenant = await h.seedTenant('tenant1');
  await db.tenantPaymentConfig.create({ data: { tenantId: 'tenant1', provider: 'stripe', enabled: true, secretsSealed: sealJson({ secretKey: 'sk_test', webhookSecret: 'whsec' }) } });
  await require('../src/addons/service').ensureAddons(db, 'tenant1');
});
test.after(() => h.stop());

async function install(name, { paid = true, days = 30, tier = 'pro' } = {}) {
  const inst = await h.newInstall('tenant1', name);
  if (paid) await db.license.create({ data: { tenantId: 'tenant1', installId: inst.installId, tier, plan: tier, status: 'active', currentPeriodEnd: new Date(Date.now() + days * DAY) } });
  return inst;
}
const lease = (inst) => call('POST', '/v1/license', { body: { tenantId: 'tenant1', ...inst } });
const checkout = (body) => call('POST', '/v1/checkout', { body: { tenantId: 'tenant1', provider: 'stripe', ...body } });
async function pay(ref) {
  return call('POST', '/v1/webhooks/stripe/tenant1', { body: { id: `evt_${ref}`, type: 'checkout.session.completed', data: { object: { id: ref, mode: 'payment', payment_status: 'paid', metadata: {} } } } });
}

test('offers: active add-ons with price, accounts and interval; the admin price change shows at once', async () => {
  const r = await call('GET', '/v1/addons/public?tenantId=tenant1');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.map((a) => a.key), ['social-25', 'social-25-yearly', 'social-100', 'social-100-yearly', 'social-unlimited', 'social-unlimited-yearly']);
  const s25 = r.json[0]; const y25 = r.json[1]; const un = r.json[4];
  assert.deepEqual([s25.maxAccounts, s25.amount, s25.currency, s25.interval, s25.amountDecimal], [25, 1900, 'USD', 'month', '19.00']);
  assert.deepEqual([y25.amount, y25.interval, y25.months], [19000, 'year', 12]);
  assert.equal(un.maxAccounts, null);
  assert.equal((await call('GET', '/v1/addons/public')).status, 400);
  assert.equal((await call('GET', '/v1/addons/public?tenantId=nope')).status, 404);

  const p = await admin('PATCH', '/addons/social-25', { body: { amount: 2500 } });
  assert.equal(p.status, 200);
  assert.deepEqual(p.json.changed, ['amount']);
  assert.equal((await call('GET', '/v1/addons/public?tenantId=tenant1')).json[0].amount, 2500);
  await admin('PATCH', '/addons/social-25', { body: { amount: 1900 } });
  await admin('PATCH', '/addons/social-100', { body: { active: false } });
  assert.ok(!(await call('GET', '/v1/addons/public?tenantId=tenant1')).json.some((a) => a.key === 'social-100'));
  await admin('PATCH', '/addons/social-100', { body: { active: true } });
  assert.equal((await admin('PATCH', '/addons/social-25', { body: { amount: -1 } })).status, 400);
  assert.equal((await admin('GET', '/addons')).json.items.length, 6);
});

test('checkout is refused without a paid plan, for a trial or unknown add-on, and without an install', async () => {
  const free = await install('free', { paid: false });
  let r = await checkout({ addonKey: 'social-25', installId: free.installId });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'paid_plan_required');
  const lapsed = await install('lapsed', { days: -1 });
  assert.equal((await checkout({ addonKey: 'social-25', installId: lapsed.installId })).json.error, 'paid_plan_required');
  const paid = await install('paid1');
  assert.equal((await checkout({ addonKey: 'nope', installId: paid.installId })).json.error, 'unknown_addon');
  assert.equal((await checkout({ addonKey: 'social-25' })).json.error, 'install_required');
  assert.equal((await checkout({ addonKey: 'social-25', installId: 'ghost' })).json.error, 'unknown_install');
  assert.equal(db.tables.payment.length, 0);
  assert.equal(stripeCalls.length, 0);
});

test('checkout + Stripe webhook activate the add-on; the lease and the response carry it', async () => {
  const inst = await install('buyer');
  let l = await lease(inst);
  assert.deepEqual(l.json.addons, []);
  assert.equal(decodeLease(l.json.lease).payload.addons, undefined, 'no add-ons: claim omitted');

  const r = await checkout({ addonKey: 'social-25', installId: inst.installId });
  assert.equal(r.status, 200);
  assert.equal(stripeCalls.at(-1).plan.key, 'social-25');
  assert.equal(stripeCalls.at(-1).plan.addon, true);
  const pending = db.tables.payment.at(-1);
  assert.deepEqual([pending.method, pending.plan, pending.amount, pending.status], ['addon', 'social-25', 1900, 'pending']);
  l = await lease(inst);
  assert.deepEqual(l.json.addons, [], 'not active before the payment');

  assert.equal((await pay(r.json.ref)).status, 200);
  assert.equal(db.tables.payment.at(-1).status, 'paid');
  assert.equal(db.tables.license.filter((x) => x.installId === inst.installId).length, 1, 'no extra licence');
  l = await lease(inst);
  assert.equal(l.json.addons.length, 1);
  const a = l.json.addons[0];
  assert.equal(a.key, 'social');
  assert.equal(a.maxAccounts, 25);
  assert.ok(Math.abs(a.exp - Math.floor((Date.now() + 30 * DAY) / 1000)) < 10);
  assert.ok(leaseVerifies(l.json.lease, tenant.publicKeyPem));
  assert.deepEqual(decodeLease(l.json.lease).payload.addons, l.json.addons);

  // The same webhook again changes nothing; buying again stacks one more term.
  await pay(r.json.ref);
  assert.equal(db.tables.addonGrant.length, 1);
  const r2 = await checkout({ addonKey: 'social-25', installId: inst.installId });
  await pay(r2.json.ref);
  assert.equal(db.tables.addonGrant.length, 1);
  assert.ok(Math.abs((await lease(inst)).json.addons[0].exp - Math.floor((Date.now() + 60 * DAY) / 1000)) < 10);
});

test('a bigger add-on wins; an unlimited one reports maxAccounts null; yearly lasts 365 days', async () => {
  const inst = await install('big');
  for (const key of ['social-25', 'social-unlimited-yearly']) {
    const r = await checkout({ addonKey: key, installId: inst.installId });
    await pay(r.json.ref);
  }
  const a = (await lease(inst)).json.addons;
  assert.equal(a.length, 1);
  assert.equal(a[0].maxAccounts, null);
  assert.ok(Math.abs(a[0].exp - Math.floor((Date.now() + 365 * DAY) / 1000)) < 10);
});

test('an expired add-on is dropped from the lease and the response', async () => {
  const inst = await install('expired');
  const r = await checkout({ addonKey: 'social-100', installId: inst.installId });
  await pay(r.json.ref);
  assert.equal((await lease(inst)).json.addons[0].maxAccounts, 100);
  db.tables.addonGrant.find((g) => g.installId === inst.installId).currentPeriodEnd = new Date(Date.now() - 1000);
  const l = await lease(inst);
  assert.deepEqual(l.json.addons, []);
  assert.equal(decodeLease(l.json.lease).payload.addons, undefined);
});

test('an add-on does not follow a lapsed plan: no paid lease, no add-on', async () => {
  const inst = await install('lapse2');
  const r = await checkout({ addonKey: 'social-25', installId: inst.installId });
  await pay(r.json.ref);
  db.tables.license.find((x) => x.installId === inst.installId).currentPeriodEnd = new Date(Date.now() - 1000);
  const l = await lease(inst);
  assert.equal(l.json.lease, null);
  assert.equal(l.json.addons, undefined);
});

test('a refund takes the add-on term back', async () => {
  const inst = await install('refund');
  const r = await checkout({ addonKey: 'social-25', installId: inst.installId });
  await pay(r.json.ref);
  const { revokeForRefund } = require('../src/licensing');
  await revokeForRefund({ id: 'tenant1' }, { provider: 'stripe', sessionRef: r.json.ref }, db);
  assert.deepEqual((await lease(inst)).json.addons, []);
  assert.equal(db.tables.license.find((x) => x.installId === inst.installId).status, 'active', 'the plan is untouched');
});

test('Stripe lookup keys exist for every default add-on, and the migration seeds the same rows', async () => {
  const real = require('../src/providers/stripe');
  assert.ok(real.lookupKeyFor({ key: 'social-25' }) === 'social_25_monthly');
  assert.ok(real.lookupKeyFor({ key: 'social-unlimited-yearly' }) === 'social_unlimited_yearly');
  const sql = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'prisma', 'migrations', '20261215120000_social_addons', 'migration.sql'), 'utf8');
  for (const d of require('../src/addons/service').DEFAULT_ADDONS) {
    assert.ok(real.lookupKeyFor({ key: d.key }), d.key);
    assert.ok(sql.includes(`SELECT '${d.key}'`) || sql.includes(`UNION ALL SELECT '${d.key}', '${d.name}', ${d.maxAccounts === null ? 'NULL' : d.maxAccounts}, ${d.amount}, '${d.interval}', ${d.months}, ${d.sortOrder}`), `${d.key} seeded as in DEFAULT_ADDONS`);
  }
});
