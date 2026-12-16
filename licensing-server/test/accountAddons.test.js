'use strict';
// Account add-ons and account licences from the admin (store reviewers, staff): POST /v1/admin/licenses with
// account: true and POST /v1/admin/addons/grants with customerId. Every PC signed in to the account gets the
// licence and the add-on in /v1/license; a PC of the account that is NOT signed in gets neither.
const H = require('./helpers/harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSession } = require('../src/auth/sessions');

const T = 'tenant1';
const db = H.db;

test.before(async () => {
  await H.start();
  await H.seedTenant(T);
  await require('../src/addons/service').ensureAddons(db, T);
});
test.after(() => H.stop());

async function computer(customer, seed, signedIn) {
  const inst = await H.newInstall(T, seed);
  await db.install.update({ where: { id: inst.installId }, data: { customerId: customer.id, lastSeenAt: new Date() } });
  if (signedIn) await createSession(db, { tenantId: T, customer, provider: 'email', kind: 'desktop', installId: inst.installId });
  return inst;
}
const lease = (inst) => H.call('POST', '/v1/license', { body: { tenantId: T, ...inst } });

test('an account licence and an account add-on reach every signed-in PC, and only those', async () => {
  const customer = await db.customer.create({ data: { tenantId: T, email: 'reviewer@example.com', emailKey: 'reviewer@example.com', emailVerifiedAt: new Date() } });
  const a = await computer(customer, 'rev-a', true);
  const b = await computer(customer, 'rev-b', true);
  const off = await computer(customer, 'rev-off', false);

  let r = await H.admin('POST', '/licenses', { body: { customerId: customer.id, account: true, tier: 'enterprise', months: 12, complimentary: true, reason: 'Meta App Review access' } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.license.installId, null);
  r = await H.admin('POST', '/licenses', { body: { customerId: customer.id, installId: a.installId, account: true, tier: 'pro', months: 1, reason: 'bad combination' } });
  assert.equal(r.status, 400);

  r = await H.admin('POST', '/addons/grants', { body: { customerId: customer.id, addonKey: 'social-bundle', months: 12, note: 'Meta App Review' } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.grant.installId, `account:${customer.id}`);
  assert.equal(r.json.grant.complimentary, true);
  r = await H.admin('GET', `/addons/grants?customerId=${customer.id}`);
  assert.equal(r.json.items.length, 1);
  assert.equal((await H.admin('POST', '/addons/grants', { body: { customerId: 'nope', addonKey: 'social-bundle', months: 1 } })).status, 404);

  for (const inst of [a, b]) {
    const l = await lease(inst);
    assert.equal(l.status, 200, l.text);
    assert.equal(l.json.tier, 'enterprise');
    const social = l.json.addons.find((x) => x.key === 'social');
    assert.ok(social, 'the account add-on rides on the signed-in PC');
    assert.deepEqual(social.platforms.map((p) => p.id).sort(), ['facebook', 'instagram', 'linkedin', 'tiktok', 'x', 'youtube']);
  }
  const l = await lease(off);
  assert.ok(!l.json.lease || !(l.json.addons || []).length, 'a PC of the account that is not signed in gets nothing from the account');
  assert.equal(await require('../src/addons/service').hasPlatform(db, T, a.installId, 'instagram'), true, 'the connect relay sees it too');
  assert.equal(await require('../src/addons/service').hasPlatform(db, T, off.installId, 'instagram'), false);
});
