'use strict';
// Social Publisher add-on entitlement: the signed lease claim `addons`, and limits.social derived from it.
const test = require('node:test');
const assert = require('node:assert');
const { generateKeyPairSync, sign } = require('node:crypto');

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
process.env.SG_TENANT_ID = 'tenant_test';
process.env.SG_API_BASE_URL = 'http://localhost:8787';
process.env.SG_TENANT_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' }).toString();

const { verifyLease } = require('../src/main/licenseClient');
const { normalizeAddons, socialLimits, platformAllowed } = require('../src/main/social/addons');
const { limitsForLicense } = require('../src/main/tierPolicy');

const b64url = (b) => Buffer.from(b).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);
function lease(addons) {
  const payload = { v: 1, tenant: 'tenant_test', sub: 'inst_1', tier: 'pro', plan: 'pro', iat: now(), exp: now() + 3600, nonce: 'n', ...(addons === undefined ? {} : { addons }) };
  const p = b64url(JSON.stringify(payload));
  return `${p}.${b64url(sign(null, Buffer.from(p), privateKey))}`;
}

test('a lease without addons verifies with an empty list', () => {
  assert.deepStrictEqual(verifyLease(lease(undefined)).addons, []);
  assert.deepStrictEqual(verifyLease(lease([])).addons, []);
});

test('a valid social add-on is carried through verifyLease', () => {
  const exp = now() + 86400;
  const r = verifyLease(lease([{ key: 'social', maxAccounts: 25, exp }]));
  assert.deepStrictEqual(r.addons, [{ key: 'social', maxAccounts: 25, exp }]);
  assert.deepStrictEqual(verifyLease(lease([{ key: 'social', maxAccounts: null, exp }])).addons, [{ key: 'social', maxAccounts: null, exp }]);
});

test('malformed and expired add-on entries are dropped, not fatal', () => {
  const exp = now() + 1000;
  const r = verifyLease(lease([
    { key: 'social', maxAccounts: 0, exp }, { key: 'social', maxAccounts: 1.5, exp }, { key: 'social', maxAccounts: '25', exp },
    { key: 'social', maxAccounts: 5, exp: now() - 10 }, { key: 'Social!', maxAccounts: 5, exp }, { key: 'social', maxAccounts: 5, exp: 'soon' },
    null, 'social', [], { maxAccounts: 5, exp }
  ]));
  assert.ok(r, 'the lease itself still verifies');
  assert.deepStrictEqual(r.addons, []);
  assert.deepStrictEqual(normalizeAddons('social'), []);
  assert.deepStrictEqual(normalizeAddons({ key: 'social' }), []);
});

test('the later expiry wins when a key repeats', () => {
  const a = now() + 100, b = now() + 5000;
  assert.deepStrictEqual(normalizeAddons([{ key: 'social', maxAccounts: 5, exp: b }, { key: 'social', maxAccounts: 3, exp: a }]), [{ key: 'social', maxAccounts: 5, exp: b }]);
});

const ALL = ['tiktok', 'instagram', 'youtube', 'facebook', 'x', 'linkedin'];
const allExp = (exp) => Object.fromEntries(ALL.map((id) => [id, exp]));

test('limits.social: locked without the add-on, on with it, exempt owner unlimited, Free off', () => {
  const exp = now() + 1000;
  const off = { enabled: false, maxAccounts: 0, platforms: [], expires: {} };
  assert.deepStrictEqual(limitsForLicense({ type: 'paid', tier: 'pro' }).social, off);
  // an entry without platforms (a server from before per-platform add-ons) = every platform until exp
  assert.deepStrictEqual(limitsForLicense({ type: 'paid', tier: 'enterprise', addons: [{ key: 'social', maxAccounts: 100, exp }] }).social, { enabled: true, maxAccounts: 100, platforms: ALL, expires: allExp(exp) });
  assert.deepStrictEqual(limitsForLicense({ type: 'paid', tier: 'pro', addons: [{ key: 'social', maxAccounts: null, exp }] }).social, { enabled: true, maxAccounts: null, platforms: ALL, expires: allExp(exp) });
  assert.deepStrictEqual(limitsForLicense({ type: 'source-owner', tier: 'enterprise', isExempt: true }).social, { enabled: true, maxAccounts: null, platforms: ALL, expires: {} });
  assert.deepStrictEqual(limitsForLicense({ type: 'free', addons: [{ key: 'social', maxAccounts: 5, exp }] }).social, off);
  // A trial has it only when the server signed the add-on into the trial lease (socialTrial.test.js).
  assert.strictEqual(limitsForLicense({ type: 'trial', tier: 'enterprise' }).social.enabled, false);
  assert.strictEqual(limitsForLicense({ type: 'trial', tier: 'enterprise', addons: [{ key: 'social', maxAccounts: 5, exp }] }).social.enabled, true);
  // an expired claim on a long-lived view does not unlock
  assert.strictEqual(socialLimits({ type: 'paid', addons: [{ key: 'social', maxAccounts: 5, exp: now() - 5 }] }).enabled, false);
  // the other limits are unchanged
  assert.strictEqual(limitsForLicense({ type: 'paid', tier: 'pro' }).seats, 3);
});

test('per-platform claim: each platform has its own end date and the add-on is on while any is active', () => {
  const t1 = now() + 100; const t2 = now() + 9000;
  const entry = { key: 'social', maxAccounts: null, exp: t2, platforms: [{ id: 'tiktok', exp: t1 }, { id: 'youtube', exp: t2 }] };
  const r = verifyLease(lease([entry]));
  assert.deepStrictEqual(r.addons, [entry], 'carried through the signed lease');
  const l = limitsForLicense({ type: 'paid', tier: 'pro', addons: r.addons }).social;
  assert.deepStrictEqual([l.enabled, l.platforms, l.expires], [true, ['tiktok', 'youtube'], { tiktok: t1, youtube: t2 }]);
  const nowMs = Date.now();
  assert.strictEqual(platformAllowed(l, 'tiktok', nowMs), true);
  assert.strictEqual(platformAllowed(l, 'instagram', nowMs), false, 'not bought');
  assert.strictEqual(platformAllowed(l, 'tiktok', (t1 + 1) * 1000), false, 'ended while the app keeps running');
  assert.strictEqual(platformAllowed(l, 'youtube', (t1 + 1) * 1000), true, 'the other one is unaffected');
  assert.strictEqual(platformAllowed(limitsForLicense({ type: 'x', isExempt: true }).social, 'facebook'), true, 'owner: all, no end date');
  assert.strictEqual(platformAllowed(null, 'tiktok'), false);
});

test('per-platform claim: expired platforms are dropped, a list with nothing valid grants nothing (never "all")', () => {
  const ok = now() + 500;
  const n = (platforms) => normalizeAddons([{ key: 'social', maxAccounts: null, exp: ok, platforms }]);
  assert.deepStrictEqual(n([{ id: 'x', exp: ok }, { id: 'tiktok', exp: now() - 1 }]), [{ key: 'social', maxAccounts: null, exp: ok, platforms: [{ id: 'x', exp: ok }] }]);
  assert.deepStrictEqual(n([]), []);
  assert.deepStrictEqual(n('all'), []);
  assert.deepStrictEqual(n([{ id: 'X!', exp: ok }, { id: 'x' }, null, { id: 'x', exp: 'soon' }]), []);
  assert.deepStrictEqual(n([{ id: 'x', exp: ok }, { id: 'x', exp: ok + 5 }]), [{ key: 'social', maxAccounts: null, exp: ok, platforms: [{ id: 'x', exp: ok }] }], 'a repeated id keeps the first');
  const sixtyFour = Array.from({ length: 64 }, (_, i) => ({ id: `p${i}`, exp: ok }));
  assert.strictEqual(n(sixtyFour)[0].platforms.length, 32, 'capped');
});
