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

test('offers: YouTube only for apps that carry its key (1.1.1 and newer); an app without a version counts as old', async () => {
  const keys = async (v) => (await call('GET', `/v1/addons/public?tenantId=tenant1${v === undefined ? '' : `&appVersion=${encodeURIComponent(v)}`}`)).json.map((a) => a.key);
  for (const v of [undefined, '', '1.1.0', '1.0.46', '0.9.9', 'x', '1.1']) {
    const k = await keys(v);
    assert.ok(k.includes('social-instagram') && k.includes('social-facebook'), String(v));
    assert.ok(!k.some((x) => /youtube|bundle/.test(x)), String(v));
  }
  for (const v of ['1.1.1', '1.1.10', '1.2.0', '2.0.0', '1.1.1-beta.1']) assert.ok((await keys(v)).includes('social-youtube-yearly'), v);
});

test('offers: active add-ons with price, accounts and interval; the admin price change shows at once', async () => {
  const r = await call('GET', '/v1/addons/public?tenantId=tenant1&appVersion=1.1.1');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.map((a) => a.key), [
    'social-bundle', 'social-bundle-yearly', 'social-tiktok', 'social-tiktok-yearly', 'social-instagram', 'social-instagram-yearly', 'social-youtube', 'social-youtube-yearly',
    'social-facebook', 'social-facebook-yearly', 'social-x', 'social-x-yearly', 'social-linkedin', 'social-linkedin-yearly']);
  const bundle = r.json[0]; const tt = r.json[2]; const ttY = r.json[3];
  assert.deepEqual([tt.maxAccounts, tt.amount, tt.currency, tt.interval, tt.amountDecimal, tt.platforms], [null, 100, 'USD', 'month', '1.00', ['tiktok']]);
  assert.deepEqual([ttY.amount, ttY.interval, ttY.months, ttY.amountDecimal], [1000, 'year', 12, '10.00']);
  assert.deepEqual([bundle.amount, bundle.amountDecimal, bundle.platforms], [500, '5.00', ['tiktok', 'instagram', 'youtube', 'facebook', 'x', 'linkedin']]);
  assert.equal(r.json[1].amount, 5000);
  const sixPlatforms = r.json.filter((a) => a.interval === 'month' && a.platforms.length === 1).reduce((n, a) => n + a.amount, 0);
  assert.equal(bundle.amount, sixPlatforms - 100, 'the bundle is the six minus one dollar');
  assert.equal((await call('GET', '/v1/addons/public')).status, 400);
  assert.equal((await call('GET', '/v1/addons/public?tenantId=nope')).status, 404);

  const p = await admin('PATCH', '/addons/social-bundle', { body: { amount: 2500 } });
  assert.equal(p.status, 200);
  assert.deepEqual(p.json.changed, ['amount']);
  assert.equal((await call('GET', '/v1/addons/public?tenantId=tenant1&appVersion=1.1.1')).json[0].amount, 2500);
  await admin('PATCH', '/addons/social-bundle', { body: { amount: 500 } });
  await admin('PATCH', '/addons/social-x', { body: { active: false } });
  assert.ok(!(await call('GET', '/v1/addons/public?tenantId=tenant1&appVersion=1.1.1')).json.some((a) => a.key === 'social-x'));
  await admin('PATCH', '/addons/social-x', { body: { active: true } });
  assert.equal((await admin('PATCH', '/addons/social-tiktok', { body: { amount: -1 } })).status, 400);
  assert.equal((await admin('PATCH', '/addons/social-tiktok', { body: { platforms: ['myspace'] } })).status, 400);
  assert.equal((await admin('PATCH', '/addons/social-tiktok', { body: { platforms: [] } })).status, 400);
  assert.equal((await admin('GET', '/addons')).json.items.length, 14);
});

test('checkout is refused without a paid plan, for a trial or unknown add-on, and without an install', async () => {
  const free = await install('free', { paid: false });
  let r = await checkout({ addonKey: 'social-tiktok', installId: free.installId });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'paid_plan_required');
  const lapsed = await install('lapsed', { days: -1 });
  assert.equal((await checkout({ addonKey: 'social-tiktok', installId: lapsed.installId })).json.error, 'paid_plan_required');
  const paid = await install('paid1');
  assert.equal((await checkout({ addonKey: 'nope', installId: paid.installId })).json.error, 'unknown_addon');
  assert.equal((await checkout({ addonKey: 'social-tiktok' })).json.error, 'install_required');
  assert.equal((await checkout({ addonKey: 'social-tiktok', installId: 'ghost' })).json.error, 'unknown_install');
  assert.equal(db.tables.payment.length, 0);
  assert.equal(stripeCalls.length, 0);
});

test('checkout + Stripe webhook activate the add-on; the lease and the response carry it', async () => {
  const inst = await install('buyer');
  let l = await lease(inst);
  assert.deepEqual(l.json.addons, []);
  assert.equal(decodeLease(l.json.lease).payload.addons, undefined, 'no add-ons: claim omitted');

  const r = await checkout({ addonKey: 'social-tiktok', installId: inst.installId });
  assert.equal(r.status, 200);
  assert.equal(stripeCalls.at(-1).plan.key, 'social-tiktok');
  assert.equal(stripeCalls.at(-1).plan.addon, true);
  const pending = db.tables.payment.at(-1);
  assert.deepEqual([pending.method, pending.plan, pending.amount, pending.status], ['addon', 'social-tiktok', 100, 'pending']);
  l = await lease(inst);
  assert.deepEqual(l.json.addons, [], 'not active before the payment');

  assert.equal((await pay(r.json.ref)).status, 200);
  assert.equal(db.tables.payment.at(-1).status, 'paid');
  assert.equal(db.tables.license.filter((x) => x.installId === inst.installId).length, 1, 'no extra licence');
  l = await lease(inst);
  assert.equal(l.json.addons.length, 1);
  const a = l.json.addons[0];
  assert.equal(a.key, 'social');
  assert.equal(a.maxAccounts, null, 'unlimited accounts for now');
  assert.deepEqual(a.platforms.map((x) => x.id), ['tiktok']);
  assert.equal(a.platforms[0].exp, a.exp);
  assert.ok(Math.abs(a.exp - Math.floor((Date.now() + 30 * DAY) / 1000)) < 10);
  assert.ok(leaseVerifies(l.json.lease, tenant.publicKeyPem));
  assert.deepEqual(decodeLease(l.json.lease).payload.addons, l.json.addons);

  // The same webhook again changes nothing; buying again stacks one more term.
  await pay(r.json.ref);
  assert.equal(db.tables.addonGrant.length, 1);
  const r2 = await checkout({ addonKey: 'social-tiktok', installId: inst.installId });
  await pay(r2.json.ref);
  assert.equal(db.tables.addonGrant.length, 1);
  assert.ok(Math.abs((await lease(inst)).json.addons[0].exp - Math.floor((Date.now() + 60 * DAY) / 1000)) < 10);
});

test('add-ons merge into one claim: each platform expires on its own, yearly lasts 365 days, the bundle covers all six', async () => {
  const inst = await install('merge');
  for (const key of ['social-tiktok', 'social-youtube-yearly']) {
    const r = await checkout({ addonKey: key, installId: inst.installId });
    await pay(r.json.ref);
  }
  let a = (await lease(inst)).json.addons;
  assert.equal(a.length, 1, 'one entry for the kind');
  assert.deepEqual(a[0].platforms.map((x) => x.id), ['tiktok', 'youtube'], 'union, in the catalogue order');
  const exp = (id) => a[0].platforms.find((x) => x.id === id).exp;
  assert.ok(Math.abs(exp('tiktok') - Math.floor((Date.now() + 30 * DAY) / 1000)) < 10);
  assert.ok(Math.abs(exp('youtube') - Math.floor((Date.now() + 365 * DAY) / 1000)) < 10);
  assert.equal(a[0].exp, exp('youtube'), 'the entry ends with the latest platform');
  assert.equal(a[0].maxAccounts, null);

  // The bundle adds the other four and extends the two already held (its term is the latest that covers each platform).
  const b = await checkout({ addonKey: 'social-bundle', installId: inst.installId });
  await pay(b.json.ref);
  a = (await lease(inst)).json.addons;
  assert.deepEqual(a[0].platforms.map((x) => x.id), ['tiktok', 'instagram', 'youtube', 'facebook', 'x', 'linkedin']);
  assert.ok(Math.abs(exp('tiktok') - Math.floor((Date.now() + 30 * DAY) / 1000)) < 10, 'covered by both: the later end');
  assert.ok(Math.abs(exp('youtube') - Math.floor((Date.now() + 365 * DAY) / 1000)) < 10, 'the longer yearly term stays');
  assert.ok(Math.abs(exp('x') - Math.floor((Date.now() + 30 * DAY) / 1000)) < 10);
  assert.deepEqual(decodeLease((await lease(inst)).json.lease).payload.addons, a, 'the signed claim is the same');
});

test('a platform that ran out leaves the claim on its own; a grant made before per-platform add-ons covers all six', async () => {
  const inst = await install('partial');
  for (const key of ['social-tiktok', 'social-x']) await pay((await checkout({ addonKey: key, installId: inst.installId })).json.ref);
  db.tables.addonGrant.find((g) => g.installId === inst.installId && g.addonKey === 'social-tiktok').currentPeriodEnd = new Date(Date.now() - 1000);
  assert.deepEqual((await lease(inst)).json.addons[0].platforms.map((x) => x.id), ['x']);
  const old = await install('old-tier');
  await db.addonGrant.create({ data: { tenantId: 'tenant1', installId: old.installId, addonKey: 'social-tiktok', kind: 'social', maxAccounts: 25, status: 'active', currentPeriodEnd: new Date(Date.now() + 10 * DAY) } });
  const e = (await lease(old)).json.addons[0];
  assert.equal(e.maxAccounts, 25);
  assert.deepEqual(e.platforms.map((x) => x.id), ['tiktok', 'instagram', 'youtube', 'facebook', 'x', 'linkedin']);
  const { hasPlatform } = require('../src/addons/service');
  assert.equal(await hasPlatform(db, 'tenant1', old.installId, 'facebook'), true);
  assert.equal(await hasPlatform(db, 'tenant1', inst.installId, 'tiktok'), false);
  assert.equal(await hasPlatform(db, 'tenant1', inst.installId, 'x'), true);
});

test('an expired add-on is dropped from the lease and the response', async () => {
  const inst = await install('expired');
  const r = await checkout({ addonKey: 'social-linkedin', installId: inst.installId });
  await pay(r.json.ref);
  assert.equal((await lease(inst)).json.addons[0].platforms[0].id, 'linkedin');
  db.tables.addonGrant.find((g) => g.installId === inst.installId).currentPeriodEnd = new Date(Date.now() - 1000);
  const l = await lease(inst);
  assert.deepEqual(l.json.addons, []);
  assert.equal(decodeLease(l.json.lease).payload.addons, undefined);
});

test('an add-on does not follow a lapsed plan: no paid lease, no add-on', async () => {
  const inst = await install('lapse2');
  const r = await checkout({ addonKey: 'social-tiktok', installId: inst.installId });
  await pay(r.json.ref);
  db.tables.license.find((x) => x.installId === inst.installId).currentPeriodEnd = new Date(Date.now() - 1000);
  const l = await lease(inst);
  assert.equal(l.json.lease, null);
  assert.equal(l.json.addons, undefined);
});

test('a refund takes the add-on term back', async () => {
  const inst = await install('refund');
  const r = await checkout({ addonKey: 'social-tiktok', installId: inst.installId });
  await pay(r.json.ref);
  const { revokeForRefund } = require('../src/licensing');
  await revokeForRefund({ id: 'tenant1' }, { provider: 'stripe', sessionRef: r.json.ref }, db);
  assert.deepEqual((await lease(inst)).json.addons, []);
  assert.equal(db.tables.license.find((x) => x.installId === inst.installId).status, 'active', 'the plan is untouched');
});

test('Stripe lookup keys follow social_<platform>_monthly / _yearly, and the new migration seeds the same rows', async () => {
  const real = require('../src/providers/stripe');
  assert.equal(real.lookupKeyFor({ key: 'social-tiktok' }), 'social_tiktok_monthly');
  assert.equal(real.lookupKeyFor({ key: 'social-linkedin-yearly' }), 'social_linkedin_yearly');
  assert.equal(real.lookupKeyFor({ key: 'social-bundle' }), 'social_bundle_monthly');
  const sql = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'prisma', 'migrations', '20261215180000_social_platform_addons', 'migration.sql'), 'utf8');
  for (const d of require('../src/addons/service').DEFAULT_ADDONS) {
    assert.ok(real.lookupKeyFor({ key: d.key }), d.key);
    const p = d.platforms.length > 1 ? 'all' : d.platforms[0];
    assert.ok(sql.includes(`SELECT '${d.key}', '${d.name}', '${p}', ${d.amount}, '${d.interval}', ${d.months}, ${d.sortOrder}`) || sql.includes(`SELECT '${d.key}' AS \`k\`, '${d.name}' AS \`n\`, '${p}' AS \`p\`, ${d.amount} AS \`a\`, '${d.interval}' AS \`i\`, ${d.months} AS \`mo\`, ${d.sortOrder} AS \`s\``), `${d.key} seeded as in DEFAULT_ADDONS`);
  }
  assert.ok(sql.includes("IN ('social-25', 'social-25-yearly'"), 'the old size tiers are switched off');
});
