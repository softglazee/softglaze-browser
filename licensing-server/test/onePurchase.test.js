'use strict';
// One purchase for both apps: Social Publisher bought on the account, used in SoftGlaze Browser and in the separate
// desktop app (src/addons/service.js, routes/checkout.js, routes/license.js, POST /v1/addons/move).
const h = require('./helpers/harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const stripeProvider = require('../src/providers/stripe');
const { sealJson } = require('../src/crypto/secrets');
const { createSession } = require('../src/auth/sessions');
const { ADDON_LEASE_PREFIX } = require('../src/lease');
// The real check of the app in this repository (1.0.45 on main), not a copy of it.
const { verifyLease } = require('../../src/main/licenseClient');

const DAY = 86400000;
const T = 'tenant1';
const { db, call, admin, decodeLease } = h;
let tenant; let seq = 0;
stripeProvider.createCheckout = async () => ({ url: 'https://stripe.test/pay', ref: `cs_one_${++seq}` });
stripeProvider.verifyEvent = ({ rawBody }) => JSON.parse(Buffer.from(rawBody).toString('utf8'));

test.before(async () => {
  await h.start();
  tenant = await h.seedTenant(T);
  await db.tenantPaymentConfig.create({ data: { tenantId: T, provider: 'stripe', enabled: true, secretsSealed: sealJson({ secretKey: 'sk_test', webhookSecret: 'whsec' }) } });
  await require('../src/addons/service').ensureAddons(db, T);
});
test.after(() => h.stop());

let people = 0;
const person = () => { const email = `buyer${++people}@example.com`; return db.customer.create({ data: { tenantId: T, email, emailKey: email, emailVerifiedAt: new Date() } }); };
// One app on one computer. pc: the computer (both apps on it have the same machine hash).
async function app(pc, name, { customer = null, pro = false, since = Date.now() } = {}) {
  const machineHash = h.mh(`pc-${pc}`);
  const r = await call('POST', '/v1/register', { body: { tenantId: T, machineId: `${pc}-${name}`, machineHash } });
  const inst = { installId: r.json.installId, installSecret: r.json.installSecret, machineHash };
  if (pro) await db.license.create({ data: { tenantId: T, installId: inst.installId, tier: 'pro', plan: 'pro', status: 'active', currentPeriodEnd: new Date(Date.now() + 300 * DAY) } });
  if (customer) await signIn(inst, customer, since);
  return inst;
}
async function signIn(inst, customer, since = Date.now()) {
  await db.install.update({ where: { id: inst.installId }, data: { customerId: customer.id, lastSeenAt: new Date() } });
  inst.session = (await createSession(db, { tenantId: T, customer, provider: 'email', kind: 'desktop', installId: inst.installId, now: since })).row;
}
const signOut = (inst) => db.authSession.update({ where: { id: inst.session.id }, data: { revokedAt: new Date() } });
const ids = ({ installId, installSecret, machineHash }) => ({ tenantId: T, installId, installSecret, machineHash });
const browser = async (inst) => (await call('POST', '/v1/license', { body: ids(inst) })).json;
const desktop = async (inst) => (await call('POST', '/v1/license', { body: { ...ids(inst), app: 'social' } })).json;
const checkout = (inst, addonKey, extra = {}) => call('POST', '/v1/checkout', { body: { tenantId: T, provider: 'stripe', installId: inst.installId, addonKey, ...extra } });
const event = (type, object) => call('POST', `/v1/webhooks/stripe/${T}`, { body: { id: `evt_${crypto.randomUUID()}`, type, data: { object } } });
const pay = (ref) => event('checkout.session.completed', { id: ref, mode: 'payment', payment_status: 'paid', metadata: {} });
async function buy(inst, key, extra) { const r = await checkout(inst, key, extra); assert.equal(r.status, 200, r.text); await pay(r.json.ref); return r.json.ref; }
const refund = (ref) => require('../src/licensing').revokeForRefund({ id: T }, { provider: 'stripe', sessionRef: ref }, db);
const has = (answer) => ((answer.addons || [])[0] || { platforms: [] }).platforms.map((p) => p.id);
const daysLeft = (answer) => Math.round((answer.addons[0].exp * 1000 - Date.now()) / DAY);
const move = (inst) => call('POST', '/v1/addons/move', { body: ids(inst) });

test('bought in the browser: works in the desktop app after signing in, on the same PC and without Pro there', async () => {
  const c = await person();
  const b = await app('a1', 'browser', { customer: c, pro: true });
  const d = await app('a1', 'desktop');
  await buy(b, 'social-instagram', { addonOwner: 'account' });
  const p = db.tables.payment.at(-1);
  assert.deepEqual([p.method, p.installId, p.customerId, p.status], ['addon', `account:${c.id}`, c.id, 'paid']);
  assert.deepEqual(has(await browser(b)), ['instagram']);
  let l = await desktop(d);
  assert.deepEqual([l.addonLease, l.addons], [null, []], 'not signed in: nothing');
  await signIn(d, c);
  l = await desktop(d);
  assert.deepEqual(has(l), ['instagram']);
  assert.ok(l.addonLease);
  assert.deepEqual([l.lease, l.free, l.plan], [null, true, 'free'], 'the Free answer stays as it was');
  assert.ok(l.limits);
});

test('bought in the desktop app without Pro: the browser uses it with Pro, and stays on Free without', async () => {
  const c = await person();
  const d = await app('b1', 'desktop', { customer: c });
  const pro = await app('b1', 'browser', { customer: c, pro: true });
  const free = await app('b2', 'browser', { customer: c });
  await buy(d, 'social-facebook', { app: 'social' });
  assert.deepEqual(has(await desktop(d)), ['facebook']);
  assert.deepEqual(has(await browser(pro)), ['facebook']);
  const l = await browser(free);
  assert.deepEqual([l.lease, l.free, l.addonLease, l.addons], [null, true, undefined, undefined]);
});

test('the add-on-only lease never passes for a licence in a released app', async () => {
  const c = await person();
  const d = await app('c1', 'desktop', { customer: c });
  await buy(d, 'social-instagram', { app: 'social' });
  const { addonLease, addonLeaseExp } = await desktop(d);
  const opts = { publicKeyPem: tenant.publicKeyPem, machineHash: d.machineHash };
  assert.equal(verifyLease(addonLease, opts), null, 'the released check refuses it');
  const pro = await app('c1', 'browser', { pro: true });
  assert.equal(verifyLease((await browser(pro)).lease, opts).type, 'paid', 'and still takes a real one');
  const { payload, p, s } = decodeLease(addonLease);
  assert.ok(crypto.verify(null, Buffer.from(ADDON_LEASE_PREFIX + p), crypto.createPublicKey(tenant.publicKeyPem), Buffer.from(s, 'base64url')));
  assert.deepEqual([payload.type, payload.app, payload.tier, payload.tenant, payload.sub, payload.mid, payload.exp], ['addon', 'social', 'free', T, d.installId, d.machineHash, addonLeaseExp]);
  assert.ok(payload.exp * 1000 <= Date.now() + 7 * DAY + 5000, 'as short as every lease');
});

test('checkout rules: signed in, open platforms only, and older apps exactly as before', async () => {
  const c = await person();
  const out = await app('d1', 'desktop');
  assert.equal((await checkout(out, 'social-instagram', { app: 'social' })).json.error, 'sign_in_required');
  const claimed = await app('d2', 'browser', { pro: true });
  await db.install.update({ where: { id: claimed.installId }, data: { customerId: c.id } });
  assert.equal((await checkout(claimed, 'social-instagram', { addonOwner: 'account' })).json.error, 'sign_in_required', 'an email the app only claims is not a sign-in');
  const d = out;
  await signIn(d, c);
  for (const k of ['social-bundle', 'social-tiktok']) assert.equal((await checkout(d, k, { app: 'social' })).json.error, 'addon_not_in_app');
  assert.equal((await checkout(d, 'social-instagram', { addonOwner: 'account' })).json.error, 'paid_plan_required', 'the browser still needs a plan');
  // An older app, signed in: no addonOwner, so the purchase stays on that install.
  const old = await app('d3', 'browser', { customer: c, pro: true });
  await buy(old, 'social-tiktok');
  assert.equal(db.tables.payment.at(-1).installId, old.installId);
  assert.deepEqual(has(await browser(old)), ['tiktok']);
  assert.deepEqual(has(await desktop(d)), []);
  const gone = await app('d4', 'desktop', { customer: c });
  await db.license.create({ data: { tenantId: T, installId: gone.installId, tier: 'pro', plan: 'pro', status: 'canceled', revokedAt: new Date(), currentPeriodEnd: new Date(Date.now() + DAY) } });
  const l = await desktop(gone);
  if (l.lockReason === 'revoked') { assert.equal(l.addonLease, undefined); assert.equal((await checkout(gone, 'social-instagram', { app: 'social' })).json.error, 'install_revoked'); } else assert.fail(`expected a revoked lock, got ${JSON.stringify(l)}`);
});

test('two PCs: both apps on one count once, a third is refused and pushes nobody out, signing out frees a place', async () => {
  const c = await person(); const t0 = Date.now() - 10 * DAY;
  const a1 = await app('e1', 'browser', { customer: c, pro: true, since: t0 });
  const a2 = await app('e1', 'desktop', { customer: c, since: t0 + 5000 });
  const b = await app('e2', 'desktop', { customer: c, since: t0 + 1000 });
  await buy(a1, 'social-instagram', { addonOwner: 'account' });
  const x = await app('e3', 'desktop', { customer: c });
  const xb = await app('e3', 'browser', { customer: c, pro: true });
  for (let i = 0; i < 3; i += 1) {
    const l = await desktop(x);
    assert.deepEqual([l.addonLease, l.addons, l.addonsBlocked], [null, [], { code: 'addon_pc_limit', maxPcs: 2 }]);
    for (const ok of [await browser(a1), await desktop(a2), await desktop(b)]) { assert.deepEqual(has(ok), ['instagram']); assert.equal(ok.addonsBlocked, undefined); }
  }
  const lb = await browser(xb);
  assert.ok(lb.lease, 'Pro itself is not touched');
  assert.deepEqual([lb.addons, lb.addonsBlocked.code], [[], 'addon_pc_limit']);
  const relay = await call('POST', '/v1/social/connect/start', { body: { ...ids(x), platform: 'instagram', codeChallenge: 'A'.repeat(43), appRedirect: 'http://127.0.0.1:50000/callback', redirectUri: 'http://127.0.0.1:50000/callback', appState: 'B'.repeat(32), state: 'B'.repeat(32) } });
  assert.deepEqual([relay.status, relay.json.error, relay.json.reason], [403, 'addon_required', 'addon_pc_limit'], relay.text);
  // One of the two apps on PC 1 signs out: the PC is still in use. Both: the place is free.
  await signOut(a1);
  assert.ok((await desktop(x)).addonsBlocked);
  await signOut(a2);
  assert.deepEqual(has(await desktop(x)), ['instagram']);
  assert.deepEqual(has(await desktop(b)), ['instagram']);
});

test('a PC not seen for a month gives way; what the admin gives has no PC limit', async () => {
  const c = await person(); const t0 = Date.now() - 60 * DAY;
  const old = await app('f1', 'desktop', { customer: c, since: t0 });
  await app('f2', 'desktop', { customer: c });
  const n = await app('f3', 'desktop', { customer: c });
  await buy(n, 'social-instagram', { app: 'social' });
  assert.ok((await desktop(n)).addonsBlocked, 'the old PC was seen today');
  await db.install.update({ where: { id: old.installId }, data: { lastSeenAt: new Date(Date.now() - 31 * DAY) } });
  assert.deepEqual(has(await desktop(n)), ['instagram']);

  const staff = await person(); const pcs = [];
  for (const k of ['g1', 'g2', 'g3']) pcs.push(await app(k, 'desktop', { customer: staff }));
  assert.equal((await admin('POST', '/addons/grants', { body: { customerId: staff.id, addonKey: 'social-instagram', months: 1 } })).status, 201);
  for (const p of pcs) assert.deepEqual(has(await desktop(p)), ['instagram']);
  // Buying on top does not turn the free access into a limited one, and a refund leaves it alone.
  const ref = await buy(pcs[0], 'social-instagram', { app: 'social' });
  assert.deepEqual(has(await desktop(pcs[2])), ['instagram']);
  await refund(ref);
  assert.equal(daysLeft(await desktop(pcs[2])), 30);
});

test('refund, end of the term, and buying again before the end', async () => {
  const c = await person();
  const b = await app('h1', 'browser', { customer: c, pro: true });
  const d = await app('h1', 'desktop', { customer: c });
  const first = await buy(b, 'social-instagram', { addonOwner: 'account' });
  const second = await buy(d, 'social-instagram', { app: 'social' });
  assert.equal(daysLeft(await desktop(d)), 60, 'a second purchase adds its term, whichever app it was made in');
  await refund(second); await refund(second);
  assert.equal(daysLeft(await browser(b)), 30, 'one refund takes one term, once');
  await refund(first);
  assert.deepEqual(has(await browser(b)), []);
  assert.equal((await desktop(d)).addonLease, null, 'it stops in both apps');
  await buy(d, 'social-facebook', { app: 'social' });
  await db.addonGrant.updateMany({ where: { installId: `account:${c.id}`, addonKey: 'social-facebook' }, data: { currentPeriodEnd: new Date(Date.now() - 1000) } });
  assert.deepEqual([(await desktop(d)).addonLease, has(await browser(b))], [null, []]);
});

test('an old purchase stays as it is until it is moved; moving is safe to repeat and refunds follow it', async () => {
  const c = await person();
  const b = await app('i1', 'browser', { pro: true });
  const d = await app('i1', 'desktop', { customer: c });
  const ref = await buy(b, 'social-instagram');
  assert.equal((await move(b)).json.error, 'sign_in_required');
  await signIn(b, c);
  assert.deepEqual([has(await browser(b)), has(await desktop(d))], [['instagram'], []]);
  assert.equal((await call('POST', '/v1/addons/move', { body: { ...ids(b), installSecret: 'wrong' } })).status, 401);
  assert.equal((await call('POST', '/v1/addons/move', { body: { ...ids(b), machineHash: h.mh('other') } })).status, 403);

  const both = await Promise.all([move(b), move(b)]);
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  assert.equal(both.reduce((n, r) => n + r.json.moved.length, 0), 1, 'pressed twice: moved once');
  assert.deepEqual((await move(b)).json, { ok: true, moved: [] });
  assert.deepEqual([daysLeft(await browser(b)), daysLeft(await desktop(d))], [30, 30]);

  // The same add-on bought on another PC adds its time.
  const e = await app('i2', 'browser', { customer: c, pro: true });
  await buy(e, 'social-instagram');
  assert.equal((await move(e)).json.moved.length, 1);
  assert.equal(daysLeft(await desktop(d)), 60);
  // The computer changes hands: the purchase stays with the account that has it.
  const other = await person();
  await signOut(b); await signIn(b, other);
  await require('../src/customers/sync').syncInstall(db, T, b.installId);
  assert.deepEqual(has(await browser(b)), []);
  assert.equal(db.tables.payment.find((p) => p.providerRef === ref).customerId, c.id);
  await refund(ref);
  assert.equal(daysLeft(await desktop(d)), 30, 'the refund took the term off the account');
});

test('a given (complimentary) install add-on is not moved', async () => {
  const c = await person();
  const b = await app('j1', 'browser', { customer: c, pro: true });
  await admin('POST', '/addons/grants', { body: { installId: b.installId, addonKey: 'social-instagram', months: 1 } });
  assert.deepEqual((await move(b)).json.moved, []);
  assert.deepEqual(has(await browser(b)), ['instagram']);
});

test('the admin sees the purchases and the PCs next to the customer', async () => {
  const c = await person(); const t0 = Date.now() - DAY;
  const d = await app('k1', 'desktop', { customer: c, since: t0 });
  await app('k2', 'desktop', { customer: c, since: t0 + 1000 });
  await app('k3', 'desktop', { customer: c, since: t0 + 2000 });
  await buy(d, 'social-instagram', { app: 'social' });
  const r = await admin('GET', `/customers/${c.id}`);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.addons.map((a) => [a.owner, a.addonKey, a.status, a.complimentary]), [['account', 'social-instagram', 'active', false]]);
  assert.deepEqual(r.json.addonPcs.map((p) => p.hasPlace), [true, true, false]);
  assert.equal(r.json.payments.length, 1);
  assert.ok(!r.text.includes(d.machineHash) || r.json.installs.some((i) => i.machineHash), 'no new field carries the machine hash');
});

// MariaDB 11.6+ (innodb_snapshot_isolation): a transaction that meets a parallel change fails with error 1020.
function failOnce(times = 1) {
  const real = db.$transaction;
  let left = times;
  db.$transaction = async (arg) => {
    if (left > 0) { left -= 1; throw new Error('Server(MysqlError { code: 1020, message: "Record has changed since last read in table \'addongrant\'" })'); }
    return real(arg);
  };
  return () => { db.$transaction = real; };
}

test('a write conflict on the real database runs the move and the payment again instead of failing', async () => {
  const c = await person();
  const b = await app('m1', 'browser', { customer: c, pro: true });
  const r = await checkout(b, 'social-instagram');
  let restore = failOnce(2);
  try { await pay(r.json.ref); } finally { restore(); }
  assert.deepEqual(has(await browser(b)), ['instagram']);
  restore = failOnce(2);
  try { assert.equal((await move(b)).status, 200); } finally { restore(); }
  const rows = db.tables.addonGrant.filter((g) => g.installId === `account:${c.id}`);
  assert.equal(rows.length, 1);
  assert.match(rows[0].id, /^ag_[0-9a-f]{32}$/);
});

test('two first purchases that both saw no grant cannot make two rows', async () => {
  const addon = await db.addon.findUnique({ where: { tenantId_key: { tenantId: T, key: 'social-instagram' } } });
  const service = require('../src/addons/service');
  const owner = 'account:racer';
  await service.grantAddonTerm(T, { installId: owner, addon, providerRef: 'cs_a' }, db);
  const blind = { addonGrant: { ...db.addonGrant, findMany: async () => [] } };
  await assert.rejects(service.grantAddonTerm(T, { installId: owner, addon, providerRef: 'cs_b' }, blind), (e) => e.code === 'P2002');
  // What the admin gives is its own row next to the bought one.
  await service.grantAddonTerm(T, { installId: owner, addon, providerRef: 'admin:staff' }, db);
  assert.equal(db.tables.addonGrant.filter((g) => g.installId === owner).length, 2);
});
