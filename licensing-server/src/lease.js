'use strict';
// Short-lived license lease: <payloadB64url>.<sigB64url>, signed with the tenant's Ed25519 key.
// The desktop trusts tier/exp only if the signature checks against its baked public key.
// Capped to LEASE_DAYS and never past the paid term (currentPeriodEnd).
const { randomBytes } = require('node:crypto');
const { signEd25519 } = require('./crypto/keys');
const { open } = require('./crypto/secrets');
const { leaseDays } = require('./env');

const DAY = 86400000;
const b64url = (buf) => Buffer.from(buf).toString('base64url');

// opts.mid: the install's machine hash. The desktop refuses a lease whose mid is not its own,
// so a copied lease does not activate elsewhere.
// opts.type: 'paid' (default) or 'trial'. A trial lease is the same signed format with type 'trial',
// plan 'trial' and currentPeriodEnd = the trial's end, so the app verifies it offline the same way.
function issueLease(tenant, license, nowMs, opts = {}) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const periodEnd = license.currentPeriodEnd ? new Date(license.currentPeriodEnd).getTime() : 0;
  const cap = now + leaseDays * DAY;
  const exp = periodEnd ? Math.min(cap, periodEnd) : cap;
  const payload = {
    v: 1,
    type: opts.type === 'trial' ? 'trial' : 'paid',
    tenant: tenant.id,
    sub: license.installId || null,
    account: license.account || null,
    tier: license.tier || 'pro',
    plan: license.plan || null,
    // Enterprise Lifetime only (src/plans/entitlement.js seatsUnlimited): no team-member cap. Omitted otherwise, so
    // every other lease is byte-for-byte what it was; apps before 1.0.32 ignore the claim and keep the tier's 25.
    ...(opts.unlimitedSeats === true ? { unlimitedSeats: true } : {}),
    // Add-ons the install has bought and still has time on (src/addons/service.js leaseAddons):
    // [{ key: 'social', maxAccounts: number|null, exp: unix seconds }]. Omitted when there are none, so every lease
    // without an add-on is byte-for-byte what it was; apps that do not know the claim ignore it.
    ...(Array.isArray(opts.addons) && opts.addons.length ? { addons: opts.addons } : {}),
    ...(opts.mid ? { mid: String(opts.mid) } : {}),
    iat: Math.floor(now / 1000),
    exp: Math.floor(exp / 1000),
    nonce: b64url(randomBytes(8))
  };
  const payloadB64 = b64url(JSON.stringify(payload));
  const privatePem = open(tenant.privateKeySealed);
  const sig = signEd25519(privatePem, Buffer.from(payloadB64));
  return { token: `${payloadB64}.${b64url(sig)}`, exp: payload.exp, tier: payload.tier, type: payload.type };
}

// The add-on-only lease: Social Publisher in the separate desktop app, bought without a Pro plan. NOT a licence, and it
// must never pass for one: apps up to 1.0.45 read every validly signed lease that is not a trial as paid Pro, whatever
// its type says. So the signature covers a prefix as well ("sg-addon-lease:v1:" + payload): their check fails, on every
// build. routes/license.js also answers it in its own field (addonLease), never as `lease`.
const ADDON_LEASE_PREFIX = 'sg-addon-lease:v1:';
function issueAddonLease(tenant, install, addons, nowMs = Date.now()) {
  const exp = Math.min(Math.floor((nowMs + leaseDays * DAY) / 1000), Math.max(...addons.map((a) => a.exp)));
  const payload = { v: 1, type: 'addon', app: 'social', tenant: tenant.id, sub: install.id, tier: 'free', plan: null, addons, mid: install.machineHash, iat: Math.floor(nowMs / 1000), exp, nonce: b64url(randomBytes(8)) };
  const payloadB64 = b64url(JSON.stringify(payload));
  return { token: `${payloadB64}.${b64url(signEd25519(open(tenant.privateKeySealed), Buffer.from(ADDON_LEASE_PREFIX + payloadB64)))}`, exp };
}

module.exports = { issueLease, issueAddonLease, ADDON_LEASE_PREFIX };
