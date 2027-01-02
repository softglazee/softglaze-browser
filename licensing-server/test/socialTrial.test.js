'use strict';
// Social Publisher in the free trial (src/addons/service.js withTrial): signed into the trial lease for the apps that ask
// for it (socialTrial: true), Instagram, YouTube and Facebook only, ending with the trial; the connect service follows the same
// rule; a bought or given add-on always wins; older apps get the answers they always got.
const H = require('./helpers/harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

Object.assign(process.env, {
  SOCIAL_FACEBOOK_APP_ID: 'fbid', SOCIAL_FACEBOOK_APP_SECRET: 'fbsecret', SOCIAL_INSTAGRAM_APP_ID: 'igid', SOCIAL_INSTAGRAM_APP_SECRET: 'igsecret',
  SOCIAL_TIKTOK_CLIENT_KEY: 'tkkey', SOCIAL_TIKTOK_CLIENT_SECRET: 'tksecret'
});
const { addonState, ensureAddons, grantAddonTerm, withTrial } = require('../src/addons/service');
// The app's own check of a lease (this repository).
const { verifyLease } = require('../../src/main/licenseClient');

const { db, call } = H;
const DAY = 86400000;
const T = 'tenant1';
let tenant;
test.before(async () => { await H.start(); tenant = await H.seedTenant(T); await ensureAddons(db, T); });
test.after(() => H.stop());

let n = 0;
const ip = () => ({ 'x-forwarded-for': `11.${n}.1.1` });
const ids = (i) => ({ tenantId: T, installId: i.installId, installSecret: i.installSecret, machineHash: i.machineHash });
const startTrial = (i, email, extra = {}) => call('POST', '/v1/trial/start', { body: { ...ids(i), email, ...extra }, headers: ip() });
async function trialInstall(extra = { socialTrial: true, appVersion: '1.1.1' }) {
  n += 1;
  const inst = await H.newInstall(T, `trial-social-${n}`);
  const email = `trial-social-${n}@example.com`;
  assert.equal((await H.verify(T, inst, email)).status, 200);
  const r = await startTrial(inst, email, extra);
  assert.equal(r.status, 200, r.text);
  return { inst, email, start: r.json };
}
const license = async (inst, extra = { socialTrial: true, appVersion: '1.1.1' }) => (await call('POST', '/v1/license', { body: { ...ids(inst), ...extra } })).json;
const social = (answer) => (answer.lease ? H.decodeLease(answer.lease).payload.addons : undefined);
const connect = (inst, platform) => call('POST', '/v1/social/connect/start', {
  body: { ...ids(inst), platform, codeChallenge: crypto.randomBytes(32).toString('base64url'), appState: crypto.randomBytes(18).toString('base64url'), appRedirect: 'http://127.0.0.1:41000/callback' }
});
const endTrial = (inst) => { for (const t of db.tables.trial.filter((x) => x.installId === inst.installId)) t.endsAt = new Date(Date.now() - 1000); };

test('trial lease: Social Publisher for Instagram, YouTube and Facebook, ending with the trial', async () => {
  const { inst, start } = await trialInstall();
  const end = Math.floor(new Date(start.trialEndsAt).getTime() / 1000);
  const expected = [{ key: 'social', maxAccounts: null, exp: end, platforms: [{ id: 'instagram', exp: end, trial: true }, { id: 'youtube', exp: end, trial: true }, { id: 'facebook', exp: end, trial: true }], trial: true }];
  for (const answer of [start, await license(inst)]) {
    assert.deepEqual(social(answer), expected);
    assert.deepEqual(answer.addons, expected);
    assert.equal(answer.type, 'trial');
    assert.ok(H.leaseVerifies(answer.lease, tenant.publicKeyPem));
  }
});

test('an app older than 1.1.1 has no YouTube key, so its trial leaves YouTube out', async () => {
  const old = { socialTrial: true, appVersion: '1.1.0' };
  const { inst, start } = await trialInstall(old);
  for (const answer of [start, await license(inst, old), await license(inst, { socialTrial: true })]) assert.deepEqual(social(answer)[0].platforms.map((p) => p.id), ['instagram', 'facebook']);
  // The same install after its update.
  assert.deepEqual(social(await license(inst))[0].platforms.map((p) => p.id), ['instagram', 'youtube', 'facebook']);
  // What was paid for stays, whatever the version.
  const addon = db.tables.addon.find((a) => a.tenantId === T && a.key === 'social-youtube');
  await grantAddonTerm(T, { installId: inst.installId, addon, providerRef: 'cs_yt_old' }, db);
  const yt = social(await license(inst, old))[0].platforms.find((p) => p.id === 'youtube');
  assert.ok(yt && !yt.trial);
});

test('an app that does not ask gets the trial answer it always got', async () => {
  const { inst, start } = await trialInstall({});
  for (const answer of [start, await license(inst, {}), await license(inst, { socialTrial: 'yes' })]) {
    assert.equal(social(answer), undefined);
    assert.ok(!('addons' in answer));
    assert.equal(answer.type, 'trial');
  }
});

test('the desktop app gets no trial add-on', async () => {
  const { inst } = await trialInstall({});
  const a = await license(inst, { socialTrial: true, app: 'social' });
  assert.equal(social(a), undefined);
});

test('the connect service follows the trial: its platforms only, and nothing after the end', async () => {
  const { inst, email } = await trialInstall();
  assert.equal((await connect(inst, 'instagram')).status, 200);
  assert.equal((await connect(inst, 'facebook')).status, 200);
  const tk = await connect(inst, 'tiktok');
  assert.deepEqual([tk.status, tk.json.error, tk.json.platform], [403, 'platform_not_bought', 'tiktok']);

  endTrial(inst);
  const after = await connect(inst, 'instagram');
  assert.deepEqual([after.status, after.json.error], [403, 'addon_required']);
  const l = await license(inst);
  assert.deepEqual([l.lease, l.free, l.plan], [null, true, 'free']);
  assert.ok(!('addons' in l));
  // A second trial on the same PC is refused as before.
  const again = await startTrial(inst, email, { socialTrial: true });
  assert.deepEqual([again.status, again.json.error], [409, 'trial_used']);
});

test('a bought add-on wins over the trial one', async () => {
  const { inst } = await trialInstall();
  const addon = await db.addon.findUnique({ where: { tenantId_key: { tenantId: T, key: 'social-bundle-yearly' } } });
  await grantAddonTerm(T, { installId: inst.installId, addon, providerRef: 'admin:review' }, db);
  const l = await license(inst);
  const [entry] = social(l);
  assert.ok(!entry.trial);
  assert.equal(entry.platforms.length, 6);
  assert.ok(entry.platforms.every((p) => !p.trial && p.exp * 1000 > Date.now() + 300 * DAY));
  assert.equal((await connect(inst, 'tiktok')).status, 200);
});

test('a plan bought during the trial keeps the trial add-on until the trial ends', async () => {
  const { inst, start } = await trialInstall();
  await db.license.create({ data: { tenantId: T, installId: inst.installId, tier: 'pro', plan: 'pro', status: 'active', currentPeriodEnd: new Date(Date.now() + 30 * DAY) } });
  let l = await license(inst);
  assert.equal(l.type, 'paid');
  assert.deepEqual(social(l)[0].platforms.map((p) => [p.id, p.trial]), [['instagram', true], ['youtube', true], ['facebook', true]]);
  assert.equal(social(l)[0].exp, Math.floor(new Date(start.trialEndsAt).getTime() / 1000));
  assert.equal(social(await license(inst, {})), undefined, 'older app: the paid lease as before');
  // Then the add-on itself: paid wins.
  const addon = await db.addon.findUnique({ where: { tenantId_key: { tenantId: T, key: 'social-instagram' } } });
  await grantAddonTerm(T, { installId: inst.installId, addon, providerRef: 'cs_paid' }, db);
  l = await license(inst);
  const byId = Object.fromEntries(social(l)[0].platforms.map((p) => [p.id, p]));
  assert.ok(!byId.instagram.trial && byId.instagram.exp * 1000 > Date.now() + 25 * DAY);
  assert.equal(byId.facebook.trial, true);
  endTrial(inst);
  l = await license(inst);
  assert.deepEqual(social(l)[0].platforms.map((p) => p.id), ['instagram']);
  assert.equal((await connect(inst, 'facebook')).json.error, 'platform_not_bought');
});

test('the app reads the new lease, old fields unchanged', async () => {
  const { inst, start } = await trialInstall();
  const ent = verifyLease(start.lease, { publicKeyPem: tenant.publicKeyPem, machineHash: inst.machineHash });
  assert.equal(ent.type, 'trial');
  assert.equal(ent.addons[0].key, 'social');
});

test('withTrial: nothing without a running trial, and a longer purchase keeps its own end', async () => {
  const now = Date.now();
  assert.deepEqual(withTrial([], null, now), []);
  assert.deepEqual(withTrial([], now - 1, now), []);
  const long = Math.floor((now + 100 * DAY) / 1000);
  const [e] = withTrial([{ key: 'social', maxAccounts: 3, exp: long, platforms: [{ id: 'instagram', exp: long }] }], now + DAY, now);
  assert.equal(e.exp, long);
  assert.deepEqual(e.platforms[0], { id: 'instagram', exp: long });
  assert.equal(e.platforms[1].trial, true);
  assert.equal((await addonState(db, T, 'nobody')).addons.length, 0);
});
