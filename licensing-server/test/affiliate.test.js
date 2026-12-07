'use strict';
// The affiliate program (src/affiliate/): applications and admin decisions, attribution of new customers through
// every sign-up path (ref), self-referral, commissions from every payment path (checkout payments, manual payments,
// subscription renewals), the hold and approval cron, refunds and reversals, payouts, masked payout details, CSV,
// admin auth and validation. Real app over HTTP, in-memory Prisma, a fake Stripe SDK (no network).
const fakeStripe = {};
class FakeStripe {
  constructor() {
    this.webhooks = { constructEvent: (raw) => JSON.parse(Buffer.from(raw).toString('utf8')) };
  }
}
const stripePath = require.resolve('stripe');
require.cache[stripePath] = { id: stripePath, filename: stripePath, loaded: true, exports: FakeStripe };

// Every test request comes from one address: the per-hour apply limit has its own test (affiliateLimits.test.js).
process.env.AFF_APPLY_RATE_PER_HOUR = '100000';
process.env.AFF_CLICK_RATE_PER_MIN = '100000';
const H = require('./helpers/harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const { sealJson } = require('../src/crypto/secrets');
const { createSession } = require('../src/auth/sessions');
const stripeProvider = require('../src/providers/stripe');
const { provisionFromPaymentRef } = require('../src/licensing');
const commissions = require('../src/affiliate/commissions');
const payouts = require('../src/affiliate/payouts');
const attribution = require('../src/affiliate/attribution');
const { runCron } = require('../src/cron');
const { parseRef, maskDetails, cleanDetails, percentOf } = require('../src/affiliate/core');

const T = 'tenant1';
const DAY = 86400000;
const db = H.db;
const admin = H.admin;
let n = 0;

const TRON = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';
const BSC = '0x52908400098527886E0F7030069857D2E4169EE7';

test.before(async () => {
  await H.start();
  await H.seedTenant(T);
  await db.tenantPaymentConfig.create({ data: { tenantId: T, provider: 'stripe', enabled: true, secretsSealed: sealJson({ secretKey: 'sk_test_abc', webhookSecret: 'whsec_x' }) } });
  process.env.ACCOUNT_TENANT_ID = T;
  // Every request comes from one address: lift the sign-up code limits (their own tests cover them).
  await admin('PATCH', '/settings', { body: { verify: { maxSendsPerHourPerNetwork: 500, maxSendsPerHourPerInstall: 50, maxSendsPerHourPerEmail: 50 } } });
});
test.after(() => H.stop());

const bearer = (token) => ({ authorization: `Bearer ${token}` });
async function newCustomer(email, extra = {}) {
  n += 1;
  const customer = await db.customer.create({ data: { tenantId: T, email, emailKey: email.toLowerCase(), emailVerifiedAt: new Date(), ...extra } });
  const web = await createSession(db, { tenantId: T, customer, provider: 'email', kind: 'web' });
  return { customer, token: web.token };
}
const outbox = (key, to) => db.tables.emailOutbox.filter((r) => r.templateKey === key && (!to || r.toEmail === to));

// An approved affiliate with a code, through the real endpoints.
async function affiliate(email, code, { rateBps, method = true } = {}) {
  const a = await newCustomer(email, { name: 'Aff Person' });
  const r = await H.call('POST', '/v1/account/affiliate/apply', { body: { code, website: 'https://example.org', channels: ['youtube'], howPromote: 'Videos about browsers', agreeTerms: true }, headers: bearer(a.token) });
  assert.equal(r.status, 201, r.text);
  const row = await db.affiliateAccount.findUnique({ where: { tenantId_code: { tenantId: T, code } } });
  const ap = await admin('POST', `/affiliates/${row.id}/approve`, { body: rateBps !== undefined ? { rateBps } : {} });
  assert.equal(ap.status, 200, ap.text);
  if (method) {
    const m = await H.call('PUT', '/v1/account/affiliate/payout-method', { body: { type: 'usdt_trc20', details: TRON }, headers: bearer(a.token) });
    assert.equal(m.status, 200, m.text);
    // The 48 hour hold after a method change is for a stolen session; the tests that are not about it age it.
    await db.affiliateAccount.update({ where: { id: row.id }, data: { payoutChangedAt: new Date(Date.now() - 3 * DAY) } });
  }
  return { ...a, aff: await db.affiliateAccount.findUnique({ where: { id: row.id } }) };
}

// A referred customer: attributed like the legacy desktop sign-up (6-digit code) does it.
async function referredViaApp(email, ref, seed) {
  const inst = await H.newInstall(T, seed || email);
  const s = await H.call('POST', '/v1/account/verify/start', { body: { tenantId: T, ...inst, email, consentMarketing: false, lang: 'en' } });
  assert.equal(s.status, 200, s.text);
  const code = H.mail.codeFor(email.trim().toLowerCase());
  const c = await H.call('POST', '/v1/account/verify/check', { body: { tenantId: T, ...inst, email, code, ...(ref ? { ref } : {}) } });
  assert.equal(c.status, 200, c.text);
  return { inst, customerId: c.json.customerId, customer: await db.customer.findUnique({ where: { id: c.json.customerId } }) };
}

// A paid checkout payment for a customer, provisioned the way the gateway webhooks do it.
async function paidCheckout(customer, { amount = 500, plan = 'pro', currency = 'USD', ref } = {}) {
  n += 1;
  const providerRef = ref || `cs_aff_${n}`;
  await db.payment.create({ data: { tenantId: T, provider: 'stripe', providerRef, amount, currency, status: 'pending', account: customer.email, plan, customerId: customer.id, method: 'account' } });
  const tenant = await db.tenant.findUnique({ where: { id: T } });
  await provisionFromPaymentRef(tenant, 'stripe', providerRef, {}, db);
  return db.payment.findFirst({ where: { tenantId: T, providerRef } });
}
const commissionOf = (paymentId) => db.commission.findFirst({ where: { tenantId: T, paymentId } });

// ---- units ---------------------------------------------------------------------------------------------------------

test('ref values, payout detail validation, masking and the commission rounding', () => {
  assert.deepEqual(parseRef('Sara-Khan'), { code: 'sara-khan', clickId: null });
  assert.deepEqual(parseRef('sara.cl_ick-1'), { code: 'sara', clickId: 'cl_ick-1' });
  for (const bad of [undefined, null, 5, '', 'ab', 'x'.repeat(25), 'bad code', '-abc', 'abc-', 'a.b.c', '<script>']) assert.equal(parseRef(bad), null, String(bad));
  assert.equal(cleanDetails('usdt_trc20', TRON).value, TRON);
  assert.ok(cleanDetails('usdt_trc20', BSC).error);
  assert.equal(cleanDetails('usdt_bep20', BSC).value, BSC);
  assert.ok(cleanDetails('usdt_bep20', TRON).error);
  assert.equal(cleanDetails('bybit_uid', '12345678').value, '12345678');
  assert.ok(cleanDetails('bybit_uid', 'abc').error);
  assert.equal(cleanDetails('binance_pay', 'Me@Example.com').value, 'me@example.com');
  assert.equal(cleanDetails('payoneer', 'pay@example.org').value, 'pay@example.org');
  assert.ok(cleanDetails('payoneer', 'not an email').error);
  assert.ok(cleanDetails('wire', 'x').error);
  assert.equal(maskDetails('usdt_trc20', TRON), 'TQn9...LbSE'.replace('LbSE', TRON.slice(-4)));
  assert.equal(maskDetails('bybit_uid', '12345678'), '****5678');
  assert.equal(maskDetails('payoneer', 'pay@example.org'), 'p***@e***.org');
  assert.equal(percentOf(499, 2000), 99, 'rounded down, never more than the rate');
  assert.equal(percentOf(500, 2000), 100);
  assert.equal(percentOf(1, 2000), 0);
});

// ---- public endpoints -----------------------------------------------------------------------------------------------

test('GET /v1/aff/program publishes the terms from the settings; click and download need an approved code', async () => {
  const p = await H.call('GET', '/v1/aff/program');
  assert.equal(p.status, 200);
  assert.deepEqual({ ...p.json, payoutMethods: undefined }, {
    enabled: true, rate: 0.2, rateBps: 2000, sourceLicenceFlat: 500, sourceLicenceFlatCents: 50000, cookieDays: 60, holdDays: 30, minPayout: 50, minPayoutCents: 5000, payoutMethods: undefined, currency: 'USD'
  });
  assert.deepEqual(p.json.payoutMethods, ['usdt_trc20', 'usdt_bep20', 'bybit_uid', 'binance_pay', 'payoneer']);
  assert.equal(p.headers.get('access-control-allow-origin'), '*');
  await admin('PATCH', '/settings', { body: { affiliate: { holdDays: 14 } } });
  assert.equal((await H.call('GET', '/v1/aff/program')).json.holdDays, 14);
  await admin('PATCH', '/settings', { body: { affiliate: { holdDays: 30 } } });
  assert.equal((await admin('PATCH', '/settings', { body: { affiliate: { rateBps: 20001 } } })).status, 400);

  const a = await affiliate('click.aff@partners.example.org', 'clickaff');
  const c = await H.call('POST', '/v1/aff/click', { body: { code: 'clickaff', page: '/pricing', referrer: 'https://www.youtube.com/' } });
  assert.equal(c.status, 200, c.text);
  assert.match(c.json.clickId, /^\w+$/);
  const click = await db.affiliateClick.findUnique({ where: { id: c.json.clickId } });
  assert.equal(click.affiliateId, a.aff.id);
  assert.equal(click.page, '/pricing');
  assert.ok(/^[0-9a-f]{64}$/.test(click.ipHash) && click.ipHash !== '127.0.0.1', 'only a hash of the IP is stored');
  assert.ok(/^[0-9a-f]{64}$/.test(click.uaHash));
  assert.equal((await H.call('POST', '/v1/aff/click', { body: { code: 'clickaff.' + c.json.clickId } })).status, 200, 'the cookie value code.clickId is accepted');
  assert.equal((await H.call('POST', '/v1/aff/click', { body: { code: 'nobody-here' } })).status, 404);
  assert.equal((await H.call('POST', '/v1/aff/click', { body: { code: '<x>' } })).status, 404);
  assert.equal((await H.call('POST', '/v1/aff/click', { body: {} })).status, 404);
  assert.equal((await H.call('POST', '/v1/aff/download', { body: { code: 'clickaff', clickId: c.json.clickId } })).status, 200);
  assert.equal(db.tables.affiliateDownload.filter((d) => d.affiliateId === a.aff.id)[0].clickId, c.json.clickId);
  assert.equal((await H.call('POST', '/v1/aff/download', { body: { code: 'nobody-here' } })).status, 404);
  assert.equal((await H.call('OPTIONS', '/v1/aff/click')).status, 204);

  // A pending applicant's code does not count clicks.
  const pend = await newCustomer('pending.aff@example.com');
  await H.call('POST', '/v1/account/affiliate/apply', { body: { code: 'pendingaff', howPromote: 'A blog about proxies', agreeTerms: true }, headers: bearer(pend.token) });
  assert.equal((await H.call('POST', '/v1/aff/click', { body: { code: 'pendingaff' } })).status, 404);
});

// ---- applications and the admin decision -----------------------------------------------------------------------------

test('apply: auth, validation, one application, the code, emails; the admin approves, rejects, suspends, edits', async () => {
  assert.equal((await H.call('POST', '/v1/account/affiliate/apply', { body: {} })).status, 401);
  assert.equal((await H.call('GET', '/v1/account/affiliate')).status, 401);
  const u = await newCustomer('applicant@example.com', { name: 'Sara Khan' });
  const none = await H.call('GET', '/v1/account/affiliate', { headers: bearer(u.token) });
  assert.equal(none.status, 200);
  assert.equal(none.json.status, 'none');
  assert.equal(none.json.program.rate, 0.2);

  const bad = await H.call('POST', '/v1/account/affiliate/apply', { body: { code: 'Bad Code!', website: 'ftp://x', channels: 'nope', howPromote: 'x', agreeTerms: false }, headers: bearer(u.token) });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.json.fields).sort(), ['agreeTerms', 'channels', 'code', 'howPromote', 'website']);
  const reserved = await H.call('POST', '/v1/account/affiliate/apply', { body: { code: 'admin', howPromote: 'Reviews and tutorials', agreeTerms: true }, headers: bearer(u.token) });
  assert.equal(reserved.status, 400);

  const ok = await H.call('POST', '/v1/account/affiliate/apply', { body: { howPromote: 'Reviews and tutorials', agreeTerms: true, channels: ['blog'] }, headers: bearer(u.token) });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.json.status, 'pending');
  assert.equal(ok.json.code, 'sara-khan', 'the default code comes from the name');
  assert.equal((await H.call('POST', '/v1/account/affiliate/apply', { body: { howPromote: 'Reviews and tutorials', agreeTerms: true }, headers: bearer(u.token) })).status, 409);
  assert.equal(outbox('affiliate_received', 'applicant@example.com').length, 1);
  assert.ok(db.tables.emailOutbox.some((r) => r.subject.startsWith('New affiliate application')), 'the team is told');
  const mine = await H.call('GET', '/v1/account/affiliate', { headers: bearer(u.token) });
  assert.equal(mine.json.status, 'pending');
  assert.equal(mine.json.link, null, 'no link before approval');

  const other = await newCustomer('applicant2@example.com');
  const taken = await H.call('POST', '/v1/account/affiliate/apply', { body: { code: 'sara-khan', howPromote: 'Reviews and tutorials', agreeTerms: true }, headers: bearer(other.token) });
  assert.equal(taken.status, 409);
  assert.equal(taken.json.error, 'code_taken');

  // admin
  assert.equal((await H.call('GET', '/v1/admin/affiliates')).status, 401);
  assert.equal((await H.call('GET', '/v1/admin/affiliates', { headers: { authorization: 'Bearer nope' } })).status, 401);
  const list = await admin('GET', '/affiliates?status=pending&q=sara');
  assert.equal(list.status, 200);
  assert.equal(list.json.items.length, 1);
  assert.equal(list.json.items[0].email, 'applicant@example.com');
  const id = list.json.items[0].id;
  assert.equal((await admin('POST', `/affiliates/${id}/reject`, { body: {} })).status, 400, 'a reason is required');
  assert.equal((await admin('POST', `/affiliates/${id}/approve`, { body: { rateBps: 99999 } })).status, 400);
  const ap = await admin('POST', `/affiliates/${id}/approve`, { body: { rateBps: 4000, note: 'review site' } });
  assert.equal(ap.status, 200, ap.text);
  assert.equal(ap.json.affiliate.status, 'approved');
  assert.equal(ap.json.affiliate.effectiveRateBps, 4000, 'a custom rate');
  assert.equal(outbox('affiliate_approved', 'applicant@example.com').length, 1);
  assert.match(outbox('affiliate_approved', 'applicant@example.com')[0].text, /40%/);
  assert.equal((await admin('POST', `/affiliates/${id}/approve`, { body: {} })).status, 409, 'not twice');
  const view = await H.call('GET', '/v1/account/affiliate', { headers: bearer(u.token) });
  assert.equal(view.json.status, 'approved');
  assert.equal(view.json.link, 'https://browser.softglaze.com/?ref=sara-khan');
  assert.equal(view.json.rate, 0.4);
  assert.deepEqual(view.json.balances, { pending: 0, approved: 0, inPayout: 0, paid: 0 });

  // the code: one edit, then force
  assert.equal((await admin('PATCH', `/affiliates/${id}`, { body: { code: 'Not Valid' } })).status, 400);
  assert.equal((await admin('PATCH', `/affiliates/${id}`, { body: { code: 'clickaff' } })).status, 400, 'taken');
  const e1 = await admin('PATCH', `/affiliates/${id}`, { body: { code: 'sara-reviews', adminNote: 'check later' } });
  assert.equal(e1.status, 200, e1.text);
  assert.equal(e1.json.affiliate.code, 'sara-reviews');
  const e2 = await admin('PATCH', `/affiliates/${id}`, { body: { code: 'sara-again' } });
  assert.equal(e2.status, 409);
  assert.equal(e2.json.error, 'code_already_edited');
  assert.equal((await admin('PATCH', `/affiliates/${id}`, { body: { code: 'sara-again', force: true } })).status, 200);
  assert.equal((await admin('PATCH', `/affiliates/${id}`, { body: { rateBps: null } })).json.affiliate.effectiveRateBps, 2000, 'null = back to the default');

  const sus = await admin('POST', `/affiliates/${id}/suspend`, { body: { reason: 'brand bidding' } });
  assert.equal(sus.status, 200);
  assert.equal(sus.json.affiliate.status, 'suspended');
  assert.equal((await H.call('POST', '/v1/aff/click', { body: { code: 'sara-again' } })).status, 404, 'a suspended code counts nothing');
  assert.equal((await admin('POST', `/affiliates/${id}/reinstate`)).json.affiliate.status, 'approved');

  const r2 = await admin('GET', '/affiliates?q=applicant2');
  assert.equal(r2.json.total, 0);
  const rej = await newCustomer('reject.me@example.com');
  await H.call('POST', '/v1/account/affiliate/apply', { body: { code: 'rejectme', howPromote: 'Coupon site for everything', agreeTerms: true }, headers: bearer(rej.token) });
  const rid = (await db.affiliateAccount.findUnique({ where: { tenantId_code: { tenantId: T, code: 'rejectme' } } })).id;
  const rr = await admin('POST', `/affiliates/${rid}/reject`, { body: { reason: 'Coupon sites are not accepted.' } });
  assert.equal(rr.status, 200);
  assert.match(outbox('affiliate_rejected', 'reject.me@example.com')[0].text, /Coupon sites are not accepted/);
  const again = await H.call('POST', '/v1/account/affiliate/apply', { body: { code: 'rejectme2', howPromote: 'Coupon site for everything', agreeTerms: true }, headers: bearer(rej.token) });
  assert.equal(again.status, 409);
  assert.equal(again.json.error, 'application_rejected');
  const audit = await admin('GET', '/audit?action=affiliate');
  assert.ok(audit.json.items.some((a) => a.action === 'affiliate.approve'));
  assert.ok(audit.json.items.some((a) => a.action === 'affiliate.suspend'));
});

test('the affiliate emails exist in English and Spanish and render', async () => {
  const { getTemplate } = require('../src/email/templates');
  for (const key of ['affiliate_received', 'affiliate_approved', 'affiliate_rejected', 'affiliate_new_referral', 'affiliate_commission_approved', 'affiliate_payout_sent']) {
    for (const lang of ['en', 'es']) {
      const t = await getTemplate(db, T, key, lang);
      assert.equal(t.lang, lang, `${key}/${lang}`);
      assert.ok(t.subject && t.html && !/[–—]/.test(t.subject + t.html), key);
    }
    assert.equal((await getTemplate(db, T, key, 'de')).lang, 'en', `${key}: other languages fall back to English`);
  }
});

// ---- attribution ---------------------------------------------------------------------------------------------------

test('attribution: a new customer who signs up with ref is attributed once, never again, and never blocks sign-up', async () => {
  const a = await affiliate('attr.aff@partners.example.org', 'attraff');
  // 1. the legacy desktop code with the code the app kept
  const c1 = await referredViaApp('new.user1@example.com', 'AttrAff', 'new1');
  const r1 = await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: T, customerId: c1.customerId } } });
  assert.equal(r1.affiliateId, a.aff.id);
  assert.equal(r1.source, 'app_code');
  assert.equal(r1.status, 'active');
  // 2. an unknown or malformed code is ignored and the sign-up still works
  for (const [i, ref] of ['no-such-code', '!!!', 'x'.repeat(80)].entries()) {
    const c = await referredViaApp(`new.junk${i}@example.com`, ref, `junk${i}`);
    assert.equal(await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: T, customerId: c.customerId } } }), null);
  }
  // 3. already an account: a later sign-in with another affiliate's code changes nothing
  const b = await affiliate('attr.other@partners.example.org', 'attrother');
  const inst = await H.newInstall(T, 'again1');
  await H.call('POST', '/v1/account/verify/start', { body: { tenantId: T, ...inst, email: 'new.user1@example.com', consentMarketing: false, lang: 'en' } });
  const code = H.mail.codeFor('new.user1@example.com');
  const second = await H.call('POST', '/v1/account/verify/check', { body: { tenantId: T, ...inst, email: 'new.user1@example.com', code, ref: 'attrother' } });
  assert.equal(second.status, 200);
  const rows = await db.referral.findMany({ where: { tenantId: T, customerId: c1.customerId } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].affiliateId, a.aff.id, 'never re-attributed');
  assert.equal(b.aff.id !== a.aff.id, true);
  // 4. a customer who already paid is never attributed
  const paid = await db.customer.create({ data: { tenantId: T, email: 'paid.before@example.com', emailKey: 'paid.before@example.com', totalPaidCents: 500, paidSince: new Date() } });
  const r = await attribution.attributeNewCustomer(db, { id: T }, paid, { ref: 'attraff' });
  assert.equal(r.attributed, false);
  assert.equal(r.reason, 'had_paid');
  // 5. a click older than the cookie window is ignored
  const old = await db.affiliateClick.create({ data: { tenantId: T, affiliateId: a.aff.id, page: '/', createdAt: new Date(Date.now() - 61 * DAY) } });
  const fresh = await db.affiliateClick.create({ data: { tenantId: T, affiliateId: a.aff.id, page: '/' } });
  const late = await referredViaApp('late.click@example.com', `attraff.${old.id}`, 'late1');
  assert.equal(await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: T, customerId: late.customerId } } }), null);
  const good = await referredViaApp('good.click@example.com', `attraff.${fresh.id}`, 'good1');
  assert.equal((await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: T, customerId: good.customerId } } })).clickId, fresh.id);
  // a click id that belongs to someone else is not trusted but the code still counts
  const foreign = await db.affiliateClick.create({ data: { tenantId: T, affiliateId: b.aff.id, page: '/' } });
  const f = await referredViaApp('foreign.click@example.com', `attraff.${foreign.id}`, 'foreign1');
  assert.equal((await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: T, customerId: f.customerId } } })).clickId, null);
});

test('attribution: self-referral by account, email or computer is stored as blocked with a flag and never earns', async () => {
  const a = await affiliate('self.aff@partners.example.org', 'selfaff');
  // the affiliate's own computer signs up a second account with the affiliate's code
  const inst = await H.newInstall(T, 'selfpc');
  await db.install.update({ where: { id: inst.installId }, data: { customerId: a.customer.id } });
  await H.call('POST', '/v1/account/verify/start', { body: { tenantId: T, ...inst, email: 'self.second@example.com', consentMarketing: false, lang: 'en' } });
  const code = H.mail.codeFor('self.second@example.com');
  const chk = await H.call('POST', '/v1/account/verify/check', { body: { tenantId: T, ...inst, email: 'self.second@example.com', code, ref: 'selfaff' } });
  assert.equal(chk.status, 200, 'sign-up is never blocked');
  const ref = await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: T, customerId: chk.json.customerId } } });
  assert.equal(ref.status, 'blocked');
  assert.equal(ref.blockReason, 'self_machine');
  const flags = await admin('GET', '/affiliates/flags?type=self_referral');
  assert.equal(flags.json.items.filter((f) => f.referralId === ref.id).length, 1);
  assert.equal(flags.json.items.find((f) => f.referralId === ref.id).severity, 'high');
  const cust = await db.customer.findUnique({ where: { id: chk.json.customerId } });
  const p = await paidCheckout(cust);
  assert.equal(await commissionOf(p.id), null, 'a blocked referral earns nothing');

  // the same machine hash on another install row (a reinstall of the affiliate's computer)
  await db.install.create({ data: { tenantId: T, machineId: 'aff-old-pc', machineHash: H.mh('machine-selfpc2'), customerId: a.customer.id } });
  const c2 = await referredViaApp('self.third@example.com', 'selfaff', 'selfpc2');
  assert.equal((await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: T, customerId: c2.customerId } } })).blockReason, 'self_machine');

  // the affiliate's own customer record
  const direct = await attribution.attributeNewCustomer(db, { id: T }, a.customer, { ref: 'selfaff' });
  assert.equal(direct.attributed, false);

  // a company email domain shared with the affiliate is flagged for review, not blocked
  const corp = await affiliate('boss@acme-corp.example', 'corpaff');
  const c3 = await referredViaApp('worker@acme-corp.example', 'corpaff', 'corp3');
  const r3 = await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: T, customerId: c3.customerId } } });
  assert.equal(r3.status, 'active');
  assert.ok(db.tables.affiliateFlag.some((f) => f.referralId === r3.id && f.type === 'same_email_domain'));
  assert.equal(corp.aff.status, 'approved');
});

test('attribution through the web: ref on the browser sign-in is stored on the AuthState and applied at the token step', async () => {
  const a = await affiliate('web.aff@partners.example.org', 'webaff');
  // the email-code sign-in of the web app with a ref
  const s = await H.call('POST', '/v1/web/auth/email/start', { body: { email: 'web.newbie@example.com', lang: 'en' } });
  assert.equal(s.status, 200, s.text);
  const code = H.mail.codeFor('web.newbie@example.com');
  const v = await H.call('POST', '/v1/web/auth/email/verify', { body: { challengeId: s.json.challengeId, code, ref: 'webaff' } });
  assert.equal(v.status, 200, v.text);
  const cust = await db.customer.findUnique({ where: { tenantId_emailKey: { tenantId: T, emailKey: 'web.newbie@example.com' } } });
  const ref = await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: T, customerId: cust.id } } });
  assert.equal(ref.affiliateId, a.aff.id);
  assert.equal(ref.source, 'web');
  // an existing account signing in with a ref again is not attributed
  const s2 = await H.call('POST', '/v1/web/auth/email/start', { body: { email: 'web.aff@partners.example.org', lang: 'en' } });
  assert.equal(s2.status, 200);
  const v2 = await H.call('POST', '/v1/web/auth/email/verify', { body: { challengeId: s2.json.challengeId, code: H.mail.codeFor('web.aff@partners.example.org'), ref: 'webaff' } });
  assert.equal(v2.status, 200);
  assert.equal(await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: T, customerId: a.customer.id } } }), null);

  // the AuthState keeps a valid ref and drops junk (the provider leg is covered by the sign-in tests)
  const flow = require('../src/auth/flow');
  process.env.GITHUB_CLIENT_ID = 'gh_id'; process.env.GITHUB_CLIENT_SECRET = 'gh_secret';
  try {
    const tenant = await db.tenant.findUnique({ where: { id: T } });
    const chal = 'A'.repeat(43);
    const mk = async (refValue) => {
      const r = await flow.startClientSignIn(db, tenant, { client_id: 'softglaze-web', redirect_uri: 'https://app.softglaze.com/auth/callback', response_type: 'code', state: 'S'.repeat(20), code_challenge: chal, code_challenge_method: 'S256', provider: 'github', ref: refValue }, 'softglaze-web');
      return r;
    };
    process.env.WEB_APP_ORIGINS = 'https://app.softglaze.com';
    const r1 = await mk('WebAff.abc_1');
    assert.equal(r1.ok, true, JSON.stringify(r1));
    assert.equal(db.tables.authState[db.tables.authState.length - 1].refCode, 'webaff.abc_1');
    const r2 = await mk('<<junk>>');
    assert.equal(r2.ok, true);
    assert.equal(db.tables.authState[db.tables.authState.length - 1].refCode, null);
  } finally {
    delete process.env.GITHUB_CLIENT_ID; delete process.env.GITHUB_CLIENT_SECRET; delete process.env.WEB_APP_ORIGINS;
  }
});

test('attribution through the one-click sign-in of the desktop app: ref on the email sign-in', async () => {
  const a = await affiliate('oneclick.aff@partners.example.org', 'ocaff');
  const inst = await H.newInstall(T, 'oc1');
  const s = await H.call('POST', '/auth/email/start', { body: { tenantId: T, ...inst, email: 'oc.newbie@example.com', lang: 'en' } });
  assert.equal(s.status, 200, s.text);
  const code = H.mail.codeFor('oc.newbie@example.com');
  const v = await H.call('POST', '/auth/email/verify', { body: { tenantId: T, ...inst, email: 'oc.newbie@example.com', code, ref: 'ocaff' } });
  assert.equal(v.status, 200, v.text);
  assert.equal(v.json.isNew, true);
  const ref = await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: T, customerId: v.json.customer.id } } });
  assert.equal(ref.affiliateId, a.aff.id);
  assert.equal(ref.source, 'app_code');
});

// ---- commissions -----------------------------------------------------------------------------------------------------

test('a paid checkout of a referred customer creates one pending commission of 20%, once, with the 30 day hold', async () => {
  const a = await affiliate('comm.aff@partners.example.org', 'commaff');
  const c = await referredViaApp('comm.customer@example.com', 'commaff', 'comm1');
  const p = await paidCheckout(c.customer, { amount: 2900, plan: 'enterprise' });
  const com = await commissionOf(p.id);
  assert.equal(com.state, 'pending');
  assert.equal(com.amountCents, 580);
  assert.equal(com.baseCents, 2900);
  assert.equal(com.rateBps, 2000);
  assert.equal(com.kind, 'percent');
  assert.equal(com.affiliateId, a.aff.id);
  assert.equal(com.sourceKey, `payment:${p.id}`);
  assert.equal(Math.round((new Date(com.approveAt) - new Date(com.paidAt)) / DAY), 30);
  assert.equal(outbox('affiliate_new_referral', 'comm.aff@partners.example.org').length, 1, 'the first paid referral is announced');
  // idempotent: the same payment again (cron reconcile, a retry) adds nothing
  const tenant = await db.tenant.findUnique({ where: { id: T } });
  const again = await commissions.onPaymentPaid(db, tenant, p);
  assert.ok(again.existing);
  const rec = await commissions.reconcile(db, tenant);
  assert.equal(rec.created, 0);
  assert.equal(db.tables.commission.filter((x) => x.paymentId === p.id).length, 1);
  // a second payment of the same customer: another commission, no second "new referral" email
  const p2 = await paidCheckout(c.customer, { amount: 500 });
  assert.equal((await commissionOf(p2.id)).amountCents, 100);
  assert.equal(outbox('affiliate_new_referral', 'comm.aff@partners.example.org').length, 1);
  // the affiliate dashboard
  const dash = await H.call('GET', '/v1/account/affiliate', { headers: bearer(a.token) });
  assert.equal(dash.json.balances.pending, 680);
  assert.equal(dash.json.stats.signups, 1);
  assert.equal(dash.json.stats.paidReferrals, 1);
  const refs = await H.call('GET', '/v1/account/affiliate/referrals', { headers: bearer(a.token) });
  assert.equal(refs.json.items[0].email, 'c***@e***.com');
  assert.equal(refs.json.items[0].status, 'paid');
  assert.ok(!JSON.stringify(refs.json).includes('comm.customer'), 'referrals are masked');
  const cl = await H.call('GET', '/v1/account/affiliate/commissions', { headers: bearer(a.token) });
  assert.equal(cl.json.items.length, 2);
  assert.ok(!('paymentId' in cl.json.items[0]));
});

test('no commission: no referral, trial or free plan, a zero payment, a non-USD payment (flagged), the Store, a suspended affiliate', async () => {
  const a = await affiliate('none.aff@partners.example.org', 'noneaff');
  const tenant = await db.tenant.findUnique({ where: { id: T } });
  const c = await referredViaApp('none.customer@example.com', 'noneaff', 'none1');
  const plain = await newCustomer('not.referred@example.com');
  assert.equal(await commissionOf((await paidCheckout(plain.customer)).id), null);
  assert.equal(await commissionOf((await paidCheckout(c.customer, { amount: 0 })).id), null);
  await db.plan.create({ data: { tenantId: T, key: 'free', name: 'Free', tier: 'free', amount: 0, sortOrder: -100 } });
  assert.equal(await commissionOf((await paidCheckout(c.customer, { amount: 500, plan: 'free' })).id), null);
  const eur = await paidCheckout(c.customer, { amount: 900, currency: 'EUR' });
  assert.equal(await commissionOf(eur.id), null);
  assert.ok(db.tables.affiliateFlag.some((f) => f.type === 'non_usd_payment' && f.affiliateId === a.aff.id), 'a non-USD payment is flagged for the admin');
  const store = await db.payment.create({ data: { tenantId: T, provider: 'microsoft_store', providerRef: 'msstore:x:1', method: 'store', amount: 500, currency: 'USD', status: 'paid', paidAt: new Date(), customerId: c.customer.id } });
  assert.deepEqual((await commissions.onPaymentPaid(db, tenant, store)).skipped, 'store');
  await admin('POST', `/affiliates/${a.aff.id}/suspend`, { body: { reason: 'review' } });
  assert.equal(await commissionOf((await paidCheckout(c.customer)).id), null, 'a suspended affiliate earns nothing new');
  await admin('POST', `/affiliates/${a.aff.id}/reinstate`);
  assert.equal(db.tables.commission.filter((x) => x.affiliateId === a.aff.id).length, 0);
});

test('manual payments earn commission; a source licence sale earns the flat 500; a custom rate applies; refunds reverse', async () => {
  const a = await affiliate('manual.aff@partners.example.org', 'manualaff', { rateBps: 4000 });
  const c = await referredViaApp('manual.customer@example.com', 'manualaff', 'man1');
  const pay = await admin('POST', '/payments', { body: { customerId: c.customerId, amount: 5000, currency: 'USD', method: 'invoice', reference: 'INV-1', plan: 'pro' } });
  assert.equal(pay.status, 201, pay.text);
  assert.equal(pay.json.affiliateCommission.amountCents, 2000, 'a custom 40% rate');
  const src = await admin('POST', '/payments', { body: { customerId: c.customerId, amount: 150000, currency: 'USD', method: 'bank_transfer', reference: 'SRC-1', sourceLicence: true, note: 'Source licence' } });
  assert.equal(src.status, 201, src.text);
  assert.equal(src.json.affiliateCommission.amountCents, 50000);
  const sc = await db.commission.findUnique({ where: { id: src.json.affiliateCommission.id } });
  assert.equal(sc.kind, 'source_licence');
  assert.equal(sc.rateBps, null);
  // refund of the manual payment reverses its commission while pending
  const rf = await admin('POST', `/payments/${pay.json.payment.id}/refund`, { body: { reason: 'customer asked' } });
  assert.equal(rf.status, 200, rf.text);
  const c1 = await db.commission.findUnique({ where: { id: pay.json.affiliateCommission.id } });
  assert.equal(c1.state, 'reversed');
  assert.match(c1.reverseReason, /manual refund/);
  assert.ok(c1.reversedAt && c1.reversedBy);
  // admin views
  const list = await admin('GET', `/affiliates/commissions?affiliateId=${a.aff.id}`);
  assert.equal(list.json.total, 2);
  const csv = await admin('GET', '/affiliates/exports/commissions.csv', { raw: true });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.text, /source_licence/);
});

test('the cron approves a commission after its hold, once, with an email; a flag, a refund or a suspension stop it', async () => {
  const a = await affiliate('cron.aff@partners.example.org', 'cronaff');
  const c = await referredViaApp('cron.customer@example.com', 'cronaff', 'cron1');
  const p1 = await paidCheckout(c.customer, { amount: 5000 });
  const p2 = await paidCheckout(c.customer, { amount: 5000 });
  const com1 = await commissionOf(p1.id); const com2 = await commissionOf(p2.id);
  // before the hold ends nothing happens
  let r = await runCron(db, { now: Date.now() + 10 * DAY });
  assert.equal((await db.commission.findUnique({ where: { id: com1.id } })).state, 'pending');
  assert.ok(!r.skipped);
  // p2 was refunded at the gateway without the webhook reaching us: the cron notices
  await db.payment.update({ where: { id: p2.id }, data: { status: 'refunded', refundedAt: new Date() } });
  r = await runCron(db, { now: Date.now() + 31 * DAY });
  const a1 = await db.commission.findUnique({ where: { id: com1.id } });
  assert.equal(a1.state, 'approved');
  assert.equal(a1.approvedBy, 'system');
  assert.ok(a1.approvedAt);
  const a2 = await db.commission.findUnique({ where: { id: com2.id } });
  assert.equal(a2.state, 'reversed');
  assert.match(a2.reverseReason, /refunded/);
  assert.equal(outbox('affiliate_commission_approved').filter((x) => x.dedupeKey === `aff-commission:${com1.id}`).length, 1);
  // a second run does not approve again nor send again
  await runCron(db, { now: Date.now() + 32 * DAY });
  assert.equal(outbox('affiliate_commission_approved').filter((x) => x.dedupeKey === `aff-commission:${com1.id}`).length, 1);

  // an open flag on the referral holds approval until the admin resolves it
  const c2 = await referredViaApp('cron.customer2@example.com', 'cronaff', 'cron2');
  const p3 = await paidCheckout(c2.customer, { amount: 5000 });
  const ref2 = await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: T, customerId: c2.customerId } } });
  const flag = await db.affiliateFlag.create({ data: { tenantId: T, affiliateId: a.aff.id, referralId: ref2.id, type: 'manual' } });
  await runCron(db, { now: Date.now() + 40 * DAY });
  assert.equal((await commissionOf(p3.id)).state, 'pending');
  assert.equal((await admin('POST', `/affiliates/flags/${flag.id}/resolve`, { body: { status: 'nonsense' } })).status, 400);
  assert.equal((await admin('POST', `/affiliates/flags/${flag.id}/resolve`, { body: { status: 'dismissed', note: 'checked, fine' } })).status, 200);
  assert.equal((await admin('POST', `/affiliates/flags/${flag.id}/resolve`, { body: { status: 'dismissed' } })).status, 409);
  await runCron(db, { now: Date.now() + 41 * DAY });
  assert.equal((await commissionOf(p3.id)).state, 'approved');

  // early approval by an admin
  const p4 = await paidCheckout(c2.customer, { amount: 5000 });
  const com4 = await commissionOf(p4.id);
  const early = await admin('POST', `/affiliates/commissions/${com4.id}/approve`);
  assert.equal(early.status, 200, early.text);
  assert.equal(early.json.commission.approvedBy, 'tenant-key:azhar');
  assert.equal((await admin('POST', `/affiliates/commissions/${com4.id}/approve`)).status, 409);
  assert.equal((await admin('POST', `/affiliates/commissions/${com4.id}/reverse`, { body: { reason: 'x' } })).status, 400);
});

test('Stripe renewals (invoice.paid, subscription_cycle) earn a commission once; the first invoice and other reasons do not; a refund reverses it', async () => {
  const a = await affiliate('renew.aff@partners.example.org', 'renewaff');
  const c = await referredViaApp('renew.customer@example.com', 'renewaff', 'ren1');
  await db.license.create({ data: { tenantId: T, customerId: c.customerId, source: 'account', providerRef: 'sub_aff1', tier: 'pro', plan: 'pro', status: 'active', currentPeriodEnd: new Date(Date.now() + 20 * DAY) } });
  const invoice = (id, reason, amount = 500) => ({
    id, object: 'invoice', billing_reason: reason, amount_paid: amount, total_excluding_tax: amount, currency: 'usd', status_transitions: { paid_at: Math.floor(Date.now() / 1000) },
    lines: { data: [{ period: { end: Math.floor((Date.now() + 30 * DAY) / 1000) } }] }, parent: { subscription_details: { subscription: 'sub_aff1' } }, subscription: 'sub_aff1'
  });
  const hook = (obj, type = 'invoice.paid') => { n += 1; return H.call('POST', `/v1/webhooks/stripe/${T}`, { body: JSON.stringify({ id: `evt_aff_${n}`, type, data: { object: obj } }), headers: { 'content-type': 'application/json', 'stripe-signature': 'x' } }); };
  assert.equal((await hook(invoice('in_first', 'subscription_create'))).status, 200);
  assert.equal(db.tables.commission.filter((x) => x.sourceKey === 'stripe-invoice:in_first').length, 0, 'the first charge is counted through its checkout Payment');
  assert.equal((await hook(invoice('in_upd', 'subscription_update'))).status, 200);
  assert.equal(db.tables.commission.filter((x) => x.sourceKey === 'stripe-invoice:in_upd').length, 0);
  assert.equal((await hook(invoice('in_r1', 'subscription_cycle'))).status, 200);
  assert.equal((await hook(invoice('in_r1', 'subscription_cycle'), 'invoice.payment_succeeded')).status, 200, 'the same invoice through the other event');
  const rows = db.tables.commission.filter((x) => x.sourceKey === 'stripe-invoice:in_r1');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amountCents, 100);
  assert.equal(rows[0].state, 'pending');
  assert.equal(rows[0].paymentId, null);
  // refund of that renewal charge
  const keep = stripeProvider.resolveChargeRefs; const keepCancel = stripeProvider.cancelSubscription;
  stripeProvider.resolveChargeRefs = async () => ({ sessionRef: null, subscriptionId: 'sub_aff1', invoiceId: 'in_r1' });
  stripeProvider.cancelSubscription = async () => 'canceled';
  try {
    const rf = await hook({ id: 'ch_1', refunded: true, amount: 500, amount_refunded: 500, payment_intent: 'pi_1', invoice: 'in_r1' }, 'charge.refunded');
    assert.equal(rf.status, 200);
  } finally { stripeProvider.resolveChargeRefs = keep; stripeProvider.cancelSubscription = keepCancel; }
  assert.equal(db.tables.commission.find((x) => x.sourceKey === 'stripe-invoice:in_r1').state, 'reversed');
  assert.ok(a.aff);
});

test('a commission already paid out is taken back by a negative adjustment on the next payout; one in an unpaid payout leaves it', async () => {
  const a = await affiliate('back.aff@partners.example.org', 'backaff');
  const c = await referredViaApp('back.customer@example.com', 'backaff', 'back1');
  const tenant = await db.tenant.findUnique({ where: { id: T } });
  const p1 = await paidCheckout(c.customer, { amount: 50000 }); // US$100.00 commission
  const p2 = await paidCheckout(c.customer, { amount: 50000 });
  for (const p of [p1, p2]) await admin('POST', `/affiliates/commissions/${(await commissionOf(p.id)).id}/approve`);
  const batch = await admin('POST', '/affiliates/payouts/batch');
  assert.equal(batch.status, 201, batch.text);
  assert.equal(batch.json.created.length >= 1, true);
  const po = db.tables.payout.find((x) => x.affiliateId === a.aff.id);
  assert.equal(po.amountCents, 20000);
  // refund of p2 while its commission sits in the queued payout: it leaves the payout
  const gone = await commissions.onPaymentRefunded(db, T, p2, { reason: 'refund' });
  assert.equal(gone.reversed, 1);
  const po2 = await db.payout.findUnique({ where: { id: po.id } });
  assert.equal(po2.amountCents, 10000);
  assert.equal(db.tables.payoutItem.filter((i) => i.payoutId === po.id).length, 1);
  // pay it, then refund p1: the paid commission stays paid and a negative adjustment is approved
  const paid = await admin('POST', `/affiliates/payouts/${po.id}/mark-paid`, { body: { reference: '0xabc123def' } });
  assert.equal(paid.status, 200, paid.text);
  const c1 = await commissionOf(p1.id);
  assert.equal(c1.state, 'paid');
  const back = await commissions.onPaymentRefunded(db, T, p1, { reason: 'chargeback' });
  assert.equal(back.reversed, 1);
  const adj = db.tables.commission.find((x) => x.adjustsId === c1.id);
  assert.equal(adj.amountCents, -10000);
  assert.equal(adj.state, 'approved');
  assert.equal(adj.kind, 'adjustment');
  assert.ok((await db.commission.findUnique({ where: { id: c1.id } })).reversedAt);
  // idempotent
  await commissions.onPaymentRefunded(db, T, p1, { reason: 'chargeback again' });
  assert.equal(db.tables.commission.filter((x) => x.adjustsId === c1.id).length, 1);
  const bal = await commissions.balances(db, T, a.aff.id);
  assert.equal(bal.approvedCents, -10000);
  assert.equal(bal.paidCents, 10000);
  assert.ok(tenant);
});

// ---- payouts -----------------------------------------------------------------------------------------------------

test('payout method: validated, sealed at rest, always masked; a change holds payouts for 48 hours', async () => {
  const a = await affiliate('method.aff@partners.example.org', 'methodaff', { method: false });
  const put = (body) => H.call('PUT', '/v1/account/affiliate/payout-method', { body, headers: bearer(a.token) });
  assert.equal((await put({ type: 'wire', details: 'x' })).status, 400);
  assert.equal((await put({ type: 'usdt_trc20', details: BSC })).status, 400);
  assert.equal((await put({ type: 'usdt_trc20' })).status, 400);
  const ok = await put({ type: 'usdt_bep20', details: BSC });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.payoutMethod.masked, '0x52...9EE7');
  assert.ok(!ok.text.includes(BSC));
  const row = await db.affiliateAccount.findUnique({ where: { id: a.aff.id } });
  assert.match(row.payoutSealed, /^v1:/);
  assert.ok(!row.payoutSealed.includes('0x5290'), 'encrypted at rest');
  const dash = await H.call('GET', '/v1/account/affiliate', { headers: bearer(a.token) });
  assert.deepEqual(dash.json.payoutMethod, { type: 'usdt_bep20', masked: '0x52...9EE7' });
  assert.ok(!dash.text.includes(BSC));
  const adminView = await admin('GET', `/affiliates/${a.aff.id}`);
  assert.ok(!adminView.text.includes(BSC) && !adminView.text.includes(row.payoutSealed), 'the admin view is masked too');
  // 48 hour hold after a change
  const c = await referredViaApp('method.customer@example.com', 'methodaff', 'met1');
  const p = await paidCheckout(c.customer, { amount: 50000 });
  await admin('POST', `/affiliates/commissions/${(await commissionOf(p.id)).id}/approve`);
  const req = await H.call('POST', '/v1/account/affiliate/payout-request', { body: {}, headers: bearer(a.token) });
  assert.equal(req.status, 409);
  assert.equal(req.json.error, 'method_recently_changed');
  const dry = await admin('POST', '/affiliates/payouts/batch', { body: { dryRun: true } });
  assert.ok(dry.json.skipped.some((s) => s.code === 'methodaff' && s.reason === 'method_recently_changed'));
});

test('payout request and admin batch: minimum, one open payout, mark paid with a reference, statement, export, cancel', async () => {
  const a = await affiliate('pay.aff@partners.example.org', 'payaff');
  const b = await affiliate('pay.second@partners.example.org', 'paysecond');
  const small = await referredViaApp('pay.small@example.com', 'payaff', 'ps1');
  const big = await referredViaApp('pay.big@example.com', 'paysecond', 'pb1');
  // below the minimum
  const sp = await paidCheckout(small.customer, { amount: 5000 }); // 1000 cents
  await admin('POST', `/affiliates/commissions/${(await commissionOf(sp.id)).id}/approve`);
  const low = await H.call('POST', '/v1/account/affiliate/payout-request', { body: { urgent: true }, headers: bearer(a.token) });
  assert.equal(low.status, 409);
  assert.equal(low.json.error, 'below_minimum');
  assert.equal(low.json.availableCents, 1000);
  assert.equal(low.json.minPayoutCents, 5000);
  // not an affiliate
  const nobody = await newCustomer('nobody.pay@example.com');
  assert.equal((await H.call('POST', '/v1/account/affiliate/payout-request', { body: {}, headers: bearer(nobody.token) })).status, 404);
  // above the minimum: 4 x 5000 -> 4 x 1000 more
  for (let i = 0; i < 4; i++) { const p = await paidCheckout(small.customer, { amount: 5000 }); await admin('POST', `/affiliates/commissions/${(await commissionOf(p.id)).id}/approve`); }
  const req = await H.call('POST', '/v1/account/affiliate/payout-request', { body: { urgent: true }, headers: bearer(a.token) });
  assert.equal(req.status, 201, req.text);
  assert.equal(req.json.payout.status, 'requested');
  assert.equal(req.json.payout.amountCents, 5000);
  assert.equal(req.json.payout.urgent, true);
  assert.equal(req.json.payout.destination, 'TQn9...' + TRON.slice(-4));
  assert.ok(!req.text.includes(TRON));
  assert.equal((await H.call('POST', '/v1/account/affiliate/payout-request', { body: {}, headers: bearer(a.token) })).status, 409, 'one open payout at a time');

  // a second affiliate goes through the admin batch
  for (let i = 0; i < 5; i++) { const p = await paidCheckout(big.customer, { amount: 5000 }); await admin('POST', `/affiliates/commissions/${(await commissionOf(p.id)).id}/approve`); }
  const dry = await admin('POST', '/affiliates/payouts/batch', { body: { dryRun: true } });
  assert.equal(dry.status, 200);
  assert.ok(dry.json.created.some((x) => x.code === 'paysecond' && x.amountCents === 5000));
  assert.equal(db.tables.payout.filter((x) => x.affiliateId === b.aff.id).length, 0, 'a dry run writes nothing');
  const run = await admin('POST', '/affiliates/payouts/batch');
  assert.equal(run.status, 201);
  const mine = run.json.created.find((x) => x.code === 'paysecond');
  assert.ok(mine && mine.payoutId);
  assert.ok(!run.json.created.some((x) => x.code === 'payaff'), 'the affiliate with an open request is not paid twice');
  const rerun = await admin('POST', '/affiliates/payouts/batch');
  assert.ok(!rerun.json.created.some((x) => x.code === 'paysecond'), 'a second run does not pay the same commissions again');

  // admin listing, export with the real destination (audited), single payout masked
  const lst = await admin('GET', '/affiliates/payouts?status=requested,queued');
  assert.ok(lst.json.items.length >= 2);
  assert.ok(!lst.text.includes(TRON));
  const exp = await admin('GET', '/affiliates/payouts/export.csv', { raw: true });
  assert.equal(exp.status, 200);
  assert.ok(exp.text.includes(TRON), 'the batch file the owner pays from has the destination');
  assert.match(exp.text, /paysecond/);
  const dest = await admin('GET', `/affiliates/payouts/${mine.payoutId}/destination`);
  assert.equal(dest.json.destination, TRON);
  const aud = await admin('GET', '/audit?action=affiliate.payout');
  assert.ok(aud.json.items.some((x) => x.action === 'affiliate.payout_export'));
  assert.ok(aud.json.items.some((x) => x.action === 'affiliate.payout_destination_view'));

  // mark paid
  assert.equal((await admin('POST', `/affiliates/payouts/${mine.payoutId}/mark-paid`, { body: { reference: 'x' } })).status, 400);
  const paid = await admin('POST', `/affiliates/payouts/${mine.payoutId}/mark-paid`, { body: { reference: 'TXHASH-123456', note: 'sent via Bybit' } });
  assert.equal(paid.status, 200, paid.text);
  assert.equal(paid.json.payout.status, 'paid');
  assert.equal(paid.json.payout.reference, 'TXHASH-123456');
  assert.equal(paid.json.payout.approvedBy, 'tenant-key:azhar');
  assert.ok(paid.json.payout.paidAt);
  assert.equal((await admin('POST', `/affiliates/payouts/${mine.payoutId}/mark-paid`, { body: { reference: 'TXHASH-AGAIN' } })).status, 409);
  assert.equal(db.tables.commission.filter((x) => x.affiliateId === b.aff.id && x.state === 'paid').length, 5);
  assert.equal(outbox('affiliate_payout_sent').filter((x) => x.dedupeKey === `aff-payout:${mine.payoutId}`).length, 1);
  assert.match(outbox('affiliate_payout_sent').find((x) => x.dedupeKey === `aff-payout:${mine.payoutId}`).text, /TXHASH-123456/);
  const dash = await H.call('GET', '/v1/account/affiliate', { headers: bearer(b.token) });
  assert.equal(dash.json.balances.paid, 5000);
  const pl = await H.call('GET', '/v1/account/affiliate/payouts', { headers: bearer(b.token) });
  assert.equal(pl.json.items[0].reference, 'TXHASH-123456');
  assert.ok(!('destinationSealed' in pl.json.items[0]));
  const st = await H.call('GET', '/v1/account/affiliate/statement.csv?from=2020-01-01&to=2099-01-01', { headers: bearer(b.token), raw: true });
  assert.equal(st.status, 200);
  assert.match(st.headers.get('content-type'), /text\/csv/);
  assert.match(st.text, /TXHASH-123456/);
  assert.equal((await H.call('GET', '/v1/account/affiliate/statement.csv?from=nonsense', { headers: bearer(b.token) })).status, 400);
  assert.equal((await H.call('GET', '/v1/account/affiliate/statement.csv', { raw: true })).status, 401);

  // cancel the request: the commissions are free again
  const open = db.tables.payout.find((x) => x.affiliateId === a.aff.id && x.status === 'requested');
  const cancel = await admin('POST', `/affiliates/payouts/${open.id}/cancel`, { body: { reason: 'wrong wallet' } });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.json.payout.status, 'cancelled');
  assert.equal(db.tables.commission.filter((x) => x.affiliateId === a.aff.id && x.payoutId).length, 0);
  assert.equal((await commissions.balances(db, T, a.aff.id)).approvedCents, 5000);
});

test('admin: overview, referrals, blocking a referral reverses its commissions, adjustments, flags, exports, validation', async () => {
  const a = await affiliate('adm.aff@partners.example.org', 'admaff');
  const c = await referredViaApp('adm.customer@example.com', 'admaff', 'adm1');
  const p = await paidCheckout(c.customer, { amount: 5000 });
  const ov = await admin('GET', '/affiliates/overview');
  assert.equal(ov.status, 200);
  assert.ok(ov.json.affiliates.approved >= 1);
  assert.ok(ov.json.commissions.pendingCents >= 1000);
  const refs = await admin('GET', `/affiliates/referrals?affiliateId=${a.aff.id}`);
  assert.equal(refs.json.items.length, 1);
  assert.equal(refs.json.items[0].customerEmail, 'adm.customer@example.com');
  assert.equal((await admin('POST', `/affiliates/referrals/${refs.json.items[0].id}/block`, { body: {} })).status, 400);
  const blk = await admin('POST', `/affiliates/referrals/${refs.json.items[0].id}/block`, { body: { reason: 'coupon abuse' } });
  assert.equal(blk.status, 200);
  assert.equal(blk.json.reversed, 1);
  assert.equal((await commissionOf(p.id)).state, 'reversed');
  assert.equal((await paidCheckoutCommission(c.customer)).skipped, 'referral_blocked');
  await admin('POST', `/affiliates/referrals/${refs.json.items[0].id}/unblock`);
  // adjustments
  assert.equal((await admin('POST', '/affiliates/commissions/adjust', { body: { affiliateId: a.aff.id, amountCents: 0, note: 'x' } })).status, 400);
  assert.equal((await admin('POST', '/affiliates/commissions/adjust', { body: { affiliateId: 'nope', amountCents: 100, note: 'bonus' } })).status, 400);
  const bonus = await admin('POST', '/affiliates/commissions/adjust', { body: { affiliateId: a.aff.id, amountCents: 2500, note: 'launch bonus' } });
  assert.equal(bonus.status, 201);
  assert.equal(bonus.json.commission.state, 'approved');
  assert.equal(bonus.json.commission.createdBy, 'tenant-key:azhar');
  // a manual flag
  const fl = await admin('POST', '/affiliates/flags', { body: { affiliateId: a.aff.id, note: 'brand bidding suspected', severity: 'high' } });
  assert.equal(fl.status, 201);
  assert.equal((await admin('GET', `/affiliates/flags?affiliateId=${a.aff.id}`)).json.items.length, 1);
  // exports
  for (const kind of ['affiliates', 'referrals', 'commissions', 'payouts']) {
    const e = await admin('GET', `/affiliates/exports/${kind}.csv`, { raw: true });
    assert.equal(e.status, 200, kind);
    assert.match(e.headers.get('content-type'), /text\/csv/);
  }
  assert.equal((await admin('GET', '/affiliates/exports/other.csv', { raw: true })).status, 404);
  assert.equal((await admin('GET', '/affiliates/commissions?from=bad')).status, 400);
  assert.equal((await admin('GET', '/affiliates/does-not-exist')).status, 404);
  const detail = await admin('GET', `/affiliates/${a.aff.id}`);
  assert.equal(detail.json.affiliate.openFlags >= 1, true);
  assert.equal(detail.json.affiliate.stats.referrals, 1);
});

async function paidCheckoutCommission(customer) {
  const p = await paidCheckout(customer, { amount: 5000 });
  return commissions.onPaymentPaid(db, { id: T }, p);
}

test('the program can be switched off: no new applications, no new commissions, no attribution', async () => {
  const a = await affiliate('off.aff@partners.example.org', 'offaff');
  const c = await referredViaApp('off.customer@example.com', 'offaff', 'off1');
  await admin('PATCH', '/settings', { body: { affiliate: { enabled: false } } });
  try {
    const u = await newCustomer('off.applicant@example.com');
    assert.equal((await H.call('POST', '/v1/account/affiliate/apply', { body: { howPromote: 'Reviews and tutorials', agreeTerms: true }, headers: bearer(u.token) })).status, 403);
    assert.equal(await commissionOf((await paidCheckout(c.customer)).id), null);
    const c2 = await referredViaApp('off.customer2@example.com', 'offaff', 'off2');
    assert.equal(await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: T, customerId: c2.customerId } } }), null);
  } finally {
    await admin('PATCH', '/settings', { body: { affiliate: { enabled: true } } });
  }
  assert.ok(a.aff);
});
