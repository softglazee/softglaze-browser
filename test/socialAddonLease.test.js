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
const { normalizeAddons, socialLimits } = require('../src/main/social/addons');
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

test('limits.social: locked without the add-on, on with it, exempt owner unlimited, Free off', () => {
  const exp = now() + 1000;
  assert.deepStrictEqual(limitsForLicense({ type: 'paid', tier: 'pro' }).social, { enabled: false, maxAccounts: 0 });
  assert.deepStrictEqual(limitsForLicense({ type: 'paid', tier: 'enterprise', addons: [{ key: 'social', maxAccounts: 100, exp }] }).social, { enabled: true, maxAccounts: 100 });
  assert.deepStrictEqual(limitsForLicense({ type: 'paid', tier: 'pro', addons: [{ key: 'social', maxAccounts: null, exp }] }).social, { enabled: true, maxAccounts: null });
  assert.deepStrictEqual(limitsForLicense({ type: 'source-owner', tier: 'enterprise', isExempt: true }).social, { enabled: true, maxAccounts: null });
  assert.deepStrictEqual(limitsForLicense({ type: 'free', addons: [{ key: 'social', maxAccounts: 5, exp }] }).social, { enabled: false, maxAccounts: 0 });
  // The trial follows the same rule: the add-on is a purchase, not a trial perk.
  assert.strictEqual(limitsForLicense({ type: 'trial', tier: 'enterprise' }).social.enabled, false);
  assert.strictEqual(limitsForLicense({ type: 'trial', tier: 'enterprise', addons: [{ key: 'social', maxAccounts: 5, exp }] }).social.enabled, true);
  // an expired claim on a long-lived view does not unlock
  assert.strictEqual(socialLimits({ type: 'paid', addons: [{ key: 'social', maxAccounts: 5, exp: now() - 5 }] }).enabled, false);
  // the other limits are unchanged
  assert.strictEqual(limitsForLicense({ type: 'paid', tier: 'pro' }).seats, 3);
});
