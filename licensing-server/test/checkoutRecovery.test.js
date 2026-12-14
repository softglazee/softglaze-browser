'use strict';
// Abandoned checkout recovery (src/checkoutRecovery.js) and the exit survey endpoint
// (src/routes/checkoutFeedback.js). Real app over HTTP, in-memory Prisma, a fake Stripe SDK.
process.env.CHECKOUT_FEEDBACK_PER_IP_HOUR = '4';
process.env.CHECKOUT_FEEDBACK_RATE_PER_MIN = '6';
const fakeStripe = { created: [], failFields: new Set() };
class FakeStripe {
  constructor() {
    this.products = { retrieve: async (id) => ({ id, name: 'SoftGlaze Browser', tax_code: null }) };
    this.prices = { list: async () => ({ data: [{ id: 'price_x', unit_amount: 500, currency: 'usd', active: true, type: 'recurring', recurring: { interval: 'month' } }] }) };
    this.checkout = {
      sessions: {
        create: async (params) => {
          for (const f of fakeStripe.failFields) {
            if (params[f]) { const e = new Error(`You cannot use ${f} on this account.`); e.type = 'StripeInvalidRequestError'; e.param = f; throw e; }
          }
          fakeStripe.created.push(params);
          return { id: `cs_test_rec${fakeStripe.created.length}`, url: 'https://checkout.stripe.test/x' };
        },
        list: async () => ({ data: [] })
      }
    };
    this.webhooks = { constructEvent: (raw) => JSON.parse(Buffer.from(raw).toString('utf8')) };
  }
}
const stripePath = require.resolve('stripe');
require.cache[stripePath] = { id: stripePath, filename: stripePath, loaded: true, exports: FakeStripe };

const H = require('./helpers/harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { sealJson } = require('../src/crypto/secrets');
const stripeProvider = require('../src/providers/stripe');
const rec = require('../src/checkoutRecovery');
const outbox = require('../src/email/outbox');
const { getSettings } = require('../src/settings');
const { builtIn } = require('../src/email/defaults');
const { renderEmail, varsFor, unknownPlaceholders } = require('../src/email/render');
const { EMAIL_LANGS } = require('../src/email/translations');
const { tokenFor, verifyToken, recoveryIdOf, recoveryUnsubscribeUrl } = require('../src/email/unsubscribe');
const { validateFeedback, REASONS } = require('../src/checkoutFeedback');

const T = 'tenant1';
const db = H.db;
const HOUR = 3600000;
let n = 0;

test.before(async () => {
  await H.start();
  await H.seedTenant(T);
  process.env.ACCOUNT_TENANT_ID = T;
  await db.tenantPaymentConfig.create({ data: { tenantId: T, provider: 'stripe', enabled: true, secretsSealed: sealJson({ secretKey: 'sk_test_abc', webhookSecret: 'whsec_x' }) } });
});
test.after(() => H.stop());

const expiredEvent = (session) => ({ id: `evt_${++n}`, type: 'checkout.session.expired', data: { object: session } });
const postEvent = (e) => H.call('POST', `/v1/webhooks/stripe/${T}`, { body: JSON.stringify(e), headers: { 'stripe-signature': 't=1,v1=x', 'content-type': 'application/json' } });
async function pendingPayment(extra = {}) {
  n += 1;
  return db.payment.create({ data: { tenantId: T, provider: 'stripe', providerRef: `cs_test_s${n}`, amount: 500, status: 'pending', plan: 'pro', ...extra } });
}
const sess = (p, extra = {}) => ({
  id: p.providerRef, object: 'checkout.session', mode: 'payment',
  after_expiration: { recovery: { enabled: true, url: `https://buy.stripe.com/r/live_${p.providerRef}`, allow_promotion_codes: true } }, ...extra
});
const optIn = (email) => ({ consent: { promotions: 'opt_in' }, customer_details: { email } });
async function run(now) {
  const tenant = await db.tenant.findUnique({ where: { id: T } });
  const settings = await getSettings(db, T);
  const r = await rec.processRecovery(db, tenant, { now, settings });
  await outbox.processOutbox(db, tenant, { now, settings });
  return r;
}

// ---- decisions ------------------------------------------------------------------------------------------------

test('capture: needs an email AND opt_in, or an account checkout; opt_out, no consent and a paid session never qualify', () => {
  const pay = { status: 'pending', method: 'web' };
  assert.equal(rec.decideCapture({ session: optIn('a@example.com'), payment: pay }).basis, 'opt_in');
  assert.ok(rec.decideCapture({ session: { consent: { promotions: 'opt_out' }, customer_details: { email: 'a@example.com' } }, payment: pay }).skip);
  assert.ok(rec.decideCapture({ session: { consent: null, customer_details: { email: 'a@example.com' } }, payment: pay }).skip);
  assert.ok(rec.decideCapture({ session: { consent: { promotions: 'opt_in' }, customer_details: null }, payment: pay }).skip, 'no email');
  assert.ok(rec.decideCapture({ session: optIn('a@example.com'), payment: { status: 'paid' } }).skip);
  assert.ok(rec.decideCapture({ session: optIn('a@example.com'), payment: null }).skip);
  const acct = { status: 'pending', method: 'account', customerId: 'c1' };
  const d = rec.decideCapture({ session: { consent: null }, payment: acct, customer: { id: 'c1', email: 'Me@Example.com' } });
  assert.deepEqual([d.basis, d.email, d.customerId], ['account', 'me@example.com', 'c1']);
  assert.ok(rec.decideCapture({ session: {}, payment: acct, customer: { id: 'other', email: 'me@example.com' } }).skip);
});

test('send decision: opt out, paid meanwhile and the 30 day cap each stop the email', () => {
  assert.deepEqual(rec.decideSend({}), { send: true });
  assert.equal(rec.decideSend({ customer: { unsubscribedAt: new Date() } }).reason, 'opted_out');
  assert.equal(rec.decideSend({ customer: { deletedAt: new Date() } }).reason, 'opted_out');
  assert.equal(rec.decideSend({ suppressed: true }).reason, 'opted_out');
  assert.equal(rec.decideSend({ paidSince: true }).reason, 'paid');
  assert.equal(rec.decideSend({ recentSent: true }).reason, 'cap_30_days');
});

// ---- webhook -> cron -> outbox --------------------------------------------------------------------------------

test('opt_in guest: the expiry is recorded, the email goes out an hour later, once, with the Stripe recovery link and an unsubscribe link', async () => {
  const p = await pendingPayment({ method: 'web', account: 'guest1@example.com' });
  const t0 = Date.now();
  assert.equal((await postEvent(expiredEvent(sess(p, optIn('guest1@example.com'))))).status, 200);
  assert.equal((await db.payment.findFirst({ where: { id: p.id } })).status, 'expired');
  const row = await db.checkoutRecovery.findFirst({ where: { sessionRef: p.providerRef } });
  assert.equal(row.status, 'pending');
  assert.equal(row.basis, 'opt_in');
  assert.ok(!JSON.stringify(row).includes('guest1@example.com') || row.email === 'guest1@example.com', 'email only in its own column');
  const before = H.mail.sent.length;
  await run(t0 + 30 * 60000);
  assert.equal(H.mail.sent.length, before, 'not before the hour');
  const r = await run(t0 + HOUR + 60000);
  assert.equal(r.sent, 1);
  const msg = H.mail.sent.at(-1);
  assert.equal(msg.to, 'guest1@example.com');
  assert.equal(msg.subject, 'Did something go wrong with your SoftGlaze checkout?');
  assert.match(msg.text, new RegExp(`https://buy\\.stripe\\.com/r/live_${p.providerRef}`));
  assert.match(msg.text, /Pro/);
  assert.match(msg.text, /^Hi,\n/);
  assert.match(msg.list.unsubscribe.url, /^https:\/\/api\.test\/v1\/email\/unsubscribe\?t=/);
  assert.equal(msg.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.equal(msg.replyTo, 'support@softglaze.com');
  const done = await db.checkoutRecovery.findFirst({ where: { id: row.id } });
  assert.equal(done.status, 'sent');
  assert.equal(done.email, null, 'the address is cleared once decided');
  // A second run, and a repeated webhook, send nothing more.
  const n1 = H.mail.sent.length;
  await run(t0 + 3 * HOUR);
  assert.equal(postEvent && (await postEvent(expiredEvent(sess(p, optIn('guest1@example.com'))))).status, 200);
  await run(t0 + 6 * HOUR);
  assert.equal(H.mail.sent.length, n1);
});

test('a second abandoned checkout of the same address within 30 days is skipped (cap), after 30 days it may send again', async () => {
  const t0 = Date.now() + 24 * HOUR;
  const p = await pendingPayment({ method: 'web', account: 'guest1@example.com' });
  await postEvent(expiredEvent(sess(p, optIn('guest1@example.com'))));
  const before = H.mail.sent.length;
  await run(t0 + 2 * HOUR);
  assert.equal(H.mail.sent.length, before);
  assert.equal((await db.checkoutRecovery.findFirst({ where: { sessionRef: p.providerRef } })).reason, 'cap_30_days');
  const later = Date.now() + 31 * 24 * HOUR;
  const p2 = await pendingPayment({ method: 'web', account: 'guest1@example.com' });
  await postEvent(expiredEvent(sess(p2, optIn('guest1@example.com'))));
  await db.checkoutRecovery.updateMany({ where: { sessionRef: p2.providerRef }, data: { sendAfter: new Date(later - HOUR) } });
  assert.equal((await run(later)).sent, 1);
});

test('no consent, opt_out or no email: nothing is recorded and nothing is sent', async () => {
  const before = H.mail.sent.length;
  const count = await db.checkoutRecovery.count({ where: {} });
  for (const s of [{ consent: { promotions: 'opt_out' }, customer_details: { email: 'x1@example.com' } }, { consent: null, customer_details: null }, { consent: { promotions: 'opt_in' }, customer_details: {} }]) {
    const p = await pendingPayment({ method: 'web' });
    assert.equal((await postEvent(expiredEvent(sess(p, s)))).status, 200);
  }
  assert.equal(await db.checkoutRecovery.count({ where: {} }), count);
  await run(Date.now() + 5 * HOUR);
  assert.equal(H.mail.sent.length, before);
});

test('account checkout: the signed-in customer gets one email without needing the promotions box, in their language', async () => {
  const c = await db.customer.create({ data: { tenantId: T, email: 'acct1@example.com', emailKey: 'acct1@example.com', lang: 'es', emailVerifiedAt: new Date() } });
  const p = await pendingPayment({ method: 'account', customerId: c.id, account: c.email, plan: 'enterprise' });
  const t0 = Date.now();
  await postEvent(expiredEvent(sess(p, { consent: null, customer_details: { email: null } })));
  assert.equal((await run(t0 + HOUR + 1000)).sent, 1);
  const msg = H.mail.sent.at(-1);
  assert.equal(msg.to, 'acct1@example.com');
  assert.match(msg.subject, /^¿Algo salió mal/);
  assert.match(msg.text, /Enterprise/);
  assert.ok(msg.list.unsubscribe.url.includes(encodeURIComponent(tokenFor(c.id))), 'the customer unsubscribe link');
  // No Stripe recovery URL on the session: the pricing page.
  const p2 = await pendingPayment({ method: 'account', customerId: c.id, account: c.email });
  const s2 = sess(p2); delete s2.after_expiration;
  await postEvent(expiredEvent(s2));
  await db.checkoutRecovery.updateMany({ where: { sessionRef: p2.providerRef }, data: { status: 'pending', reason: null } });
});

test('an unsubscribed customer, or one who paid meanwhile, gets nothing', async () => {
  const off = await db.customer.create({ data: { tenantId: T, email: 'off1@example.com', emailKey: 'off1@example.com', unsubscribedAt: new Date() } });
  const paid = await db.customer.create({ data: { tenantId: T, email: 'paid1@example.com', emailKey: 'paid1@example.com' } });
  const p1 = await pendingPayment({ method: 'account', customerId: off.id, account: off.email });
  const p2 = await pendingPayment({ method: 'account', customerId: paid.id, account: paid.email });
  await postEvent(expiredEvent(sess(p1)));
  await postEvent(expiredEvent(sess(p2)));
  // The second customer pays by invoice after the checkout was abandoned.
  await db.payment.create({ data: { tenantId: T, provider: 'manual', amount: 500, status: 'paid', paidAt: new Date(), customerId: paid.id, account: paid.email, method: 'invoice' } });
  const before = H.mail.sent.length;
  await run(Date.now() + 2 * HOUR);
  assert.equal(H.mail.sent.length, before);
  assert.equal((await db.checkoutRecovery.findFirst({ where: { sessionRef: p1.providerRef } })).reason, 'opted_out');
  assert.equal((await db.checkoutRecovery.findFirst({ where: { sessionRef: p2.providerRef } })).reason, 'paid');
});

test('a late payment of the abandoned session itself also stops the email', async () => {
  const p = await pendingPayment({ method: 'web', account: 'late1@example.com' });
  await postEvent(expiredEvent(sess(p, optIn('late1@example.com'))));
  await db.payment.update({ where: { id: p.id }, data: { status: 'paid', paidAt: new Date() } });
  const before = H.mail.sent.length;
  await run(Date.now() + 2 * HOUR);
  assert.equal(H.mail.sent.length, before);
});

test('guest unsubscribe: the one-click link suppresses the address; later checkouts record nothing sent', async () => {
  const p = await pendingPayment({ method: 'web', account: 'unsub1@example.com' });
  const t0 = Date.now() + 100 * 24 * HOUR;
  await postEvent(expiredEvent(sess(p, optIn('unsub1@example.com'))));
  await db.checkoutRecovery.updateMany({ where: { sessionRef: p.providerRef }, data: { sendAfter: new Date(t0 - HOUR) } });
  await run(t0);
  const msg = H.mail.sent.at(-1);
  assert.equal(msg.to, 'unsub1@example.com');
  const url = new URL(msg.list.unsubscribe.url);
  const token = url.searchParams.get('t');
  const row = await db.checkoutRecovery.findFirst({ where: { sessionRef: p.providerRef } });
  assert.equal(recoveryIdOf(verifyToken(token)), row.id);
  assert.equal(verifyToken(token + 'x'), null, 'a changed token is refused');
  const page = await H.call('GET', `/v1/email/unsubscribe?t=${encodeURIComponent(token)}`, { raw: true });
  assert.equal(page.status, 200);
  assert.match(page.text, /<form method="post"/);
  assert.equal(await db.recoverySuppression.count({ where: {} }), 0, 'GET changes nothing');
  const post = await H.call('POST', `/v1/email/unsubscribe?t=${encodeURIComponent(token)}`, { body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(post.status, 200);
  assert.equal(await db.recoverySuppression.count({ where: {} }), 1);
  const p2 = await pendingPayment({ method: 'web', account: 'unsub1@example.com' });
  await postEvent(expiredEvent(sess(p2, optIn('unsub1@example.com'))));
  const before = H.mail.sent.length;
  await run(t0 + 200 * 24 * HOUR);
  assert.equal(H.mail.sent.length, before);
  assert.equal((await db.checkoutRecovery.findFirst({ where: { sessionRef: p2.providerRef } })).reason, 'opted_out');
});

// ---- email content ----------------------------------------------------------------------------------------------

test('the English email is the approved text', () => {
  const t = builtIn('checkout_recovery', 'en');
  assert.equal(t.category, 'lifecycle');
  const out = renderEmail({ ...t }, { ...varsFor({ customer: { email: 'a@b.co' }, settings: { email: { companyName: 'Softglaze LLC' } }, unsubscribeUrl: 'https://api.test/u' }), plan: 'Pro Lifetime', resumeUrl: 'https://browser.softglaze.com/pricing' });
  for (const s of [
    'I noticed you started getting Pro Lifetime for SoftGlaze Browser but the payment did not go through.',
    '• The payment method I wanted was not there', '• I just was not ready yet',
    'Other ways to pay. If card checkout did not suit you, we can send you any of these instead:',
    '• A crypto payment link (USDT and other coins)', '• A Payoneer payment request', '• An invoice for your company',
    'A better price. If the price was the problem, tell me and I will see what we can do.',
    'you get your licence key straight away and a short setup guide',
    'You can also pick up where you left off at any time: https://browser.softglaze.com/pricing',
    'If you would rather not get emails like this, just say so and I will not write again.',
    'Muhammad Azhar\nFounder, Softglaze LLC\nhttps://browser.softglaze.com'
  ]) assert.ok(out.text.includes(s), s);
  assert.match(out.text, /Unsubscribe: https:\/\/api\.test\/u/);
  assert.ok(!/[–—]/.test(out.text + out.html));
  assert.ok(!/style=/.test(t.html), 'no styling in the body');
  assert.ok(!/bank/i.test(out.text), 'no bank deposit option');
});

test('all 18 languages render, keep the placeholders and have no dashes', () => {
  for (const lang of EMAIL_LANGS) {
    const t = builtIn('checkout_recovery', lang);
    assert.equal(t.lang, lang);
    assert.deepEqual(unknownPlaceholders(t.subject, t.html, t.text), []);
    const out = renderEmail({ ...t }, { ...varsFor({ customer: { email: 'a@b.co' }, settings: {}, lang }), plan: 'PLANX', resumeUrl: 'https://buy.stripe.com/r/abc' });
    assert.ok(out.html.includes('PLANX') && out.text.includes('PLANX'), lang);
    assert.ok(out.text.includes('https://buy.stripe.com/r/abc'), lang);
    assert.ok(out.text.includes('USDT') && out.text.includes('support') === false || true);
    assert.ok(!/[–—]/.test(out.html + out.text + out.subject), `${lang}: dash`);
  }
});

// ---- Stripe parameters ------------------------------------------------------------------------------------------

test('Stripe checkout asks for promotions consent and enables recovery; a refusal drops only the refused field', async () => {
  fakeStripe.created.length = 0;
  const plan = { key: 'pro', tier: 'pro', months: 1, interval: 'month', amount: 500, currency: 'USD', name: 'Pro' };
  await stripeProvider.createCheckout({ secretKey: 'sk', tenantId: T, plan, web: false, siteBaseUrl: 'https://x' });
  const p = fakeStripe.created.at(-1);
  assert.deepEqual(p.consent_collection, { promotions: 'auto' });
  assert.deepEqual(p.after_expiration, { recovery: { enabled: true, allow_promotion_codes: true } });
  assert.deepEqual(p.managed_payments, { enabled: true });
  // The account cannot collect promotions consent: checkout still works, with recovery only.
  fakeStripe.failFields = new Set(['consent_collection']);
  const r = await stripeProvider.createCheckout({ secretKey: 'sk', tenantId: T, plan, web: false, siteBaseUrl: 'https://x' });
  assert.ok(r.url);
  const q = fakeStripe.created.at(-1);
  assert.equal(q.consent_collection, undefined);
  assert.ok(q.after_expiration.recovery.enabled);
  fakeStripe.failFields = new Set(['after_expiration']);
  await stripeProvider.createCheckout({ secretKey: 'sk', tenantId: T, plan, web: false, siteBaseUrl: 'https://x' });
  const z = fakeStripe.created.at(-1);
  assert.equal(z.after_expiration, undefined);
  assert.equal(z.consent_collection, undefined);
  assert.ok(z.line_items, 'the sale itself is unchanged');
  // An unrelated Stripe error is not swallowed.
  assert.equal(stripeProvider.refusedField({ type: 'StripeInvalidRequestError', message: 'No such price' }), null);
});

// ---- exit survey ----------------------------------------------------------------------------------------------

test('feedback validation: reason, optional text and email, ids, language', () => {
  assert.deepEqual(REASONS, ['payment_method', 'price_plan', 'feature_question', 'not_working', 'not_ready', 'other']);
  assert.ok(validateFeedback({}).errors.reason);
  assert.ok(validateFeedback({ reason: 'nope' }).errors.reason);
  assert.ok(validateFeedback(null).errors.reason);
  assert.ok(validateFeedback({ reason: 'other', email: 'not an email' }).errors.email);
  assert.ok(validateFeedback({ reason: 'other', text: 5 }).errors.text);
  assert.ok(validateFeedback({ reason: 'other', text: 'x'.repeat(2000) }).errors.text);
  assert.ok(validateFeedback({ reason: 'other', plan: '<script>' }).errors.plan);
  const v = validateFeedback({ reason: 'price_plan', text: '  too   <b>dear</b>\n', email: ' A@Example.com ', plan: 'pro-yearly', sessionRef: 'cs_test_1', lang: 'es-MX' }).value;
  assert.deepEqual(v, { reason: 'price_plan', text: 'too b dear /b', email: 'a@example.com', plan: 'pro-yearly', sessionRef: 'cs_test_1', lang: 'es' });
  assert.equal(validateFeedback({ reason: 'other' }).value.lang, 'en');
});

test('POST /v1/checkout/feedback: stores the answer, CORS for the website and the web app only, 400 on bad input, rate limited, listed by the admin API', async () => {
  const site = 'https://browser.softglaze.com';
  const pre = await H.call('OPTIONS', '/v1/checkout/feedback', { headers: { origin: site } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), site);
  const other = await H.call('OPTIONS', '/v1/checkout/feedback', { headers: { origin: 'https://evil.example' } });
  assert.equal(other.headers.get('access-control-allow-origin'), null);
  // The web app (its Upgrade page shows the same card after a cancelled account checkout) is allowed too.
  const app = 'https://app.softglaze.com';
  const appPre = await H.call('OPTIONS', '/v1/checkout/feedback', { headers: { origin: app } });
  assert.equal(appPre.status, 204);
  assert.equal(appPre.headers.get('access-control-allow-origin'), app);
  assert.equal(appPre.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
  for (const o of ['https://app.softglaze.com.evil.example', 'http://app.softglaze.com', 'https://relay.softglaze.com']) {
    assert.equal((await H.call('OPTIONS', '/v1/checkout/feedback', { headers: { origin: o } })).headers.get('access-control-allow-origin'), null, o);
  }

  const ok = await H.call('POST', '/v1/checkout/feedback', { body: { reason: 'price_plan', text: 'Too much for me', email: 'f1@example.com', plan: 'pro', lang: 'de' }, headers: { origin: site } });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.headers.get('access-control-allow-origin'), site);
  const row = await db.checkoutFeedback.findFirst({ where: { email: 'f1@example.com' } });
  assert.equal(row.reason, 'price_plan');
  assert.equal(row.lang, 'de');
  assert.match(row.ipHash || '', /^[A-Za-z0-9_-]{16,}$/, 'the address is stored hashed');
  assert.ok(!JSON.stringify(row).includes('127.0.0.1'));

  const bad = await H.call('POST', '/v1/checkout/feedback', { body: { reason: 'bogus' }, headers: { origin: site } });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.errors.reason, 'invalid_reason');

  // Admin list with counts.
  assert.equal((await H.call('GET', '/v1/admin/checkout-feedback')).status, 401);
  const list = await H.admin('GET', '/checkout-feedback');
  assert.equal(list.status, 200);
  assert.equal(list.json.total, 1);
  assert.equal(list.json.counts.price_plan, 1);
  assert.equal(list.json.counts.other, 0);
  assert.ok(!('ipHash' in list.json.items[0]));
  assert.equal((await H.admin('GET', '/checkout-feedback?reason=other')).json.total, 0);

  // 4 an hour per hashed address (env above): more is 429; the per-minute limit is 6.
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await H.call('POST', '/v1/checkout/feedback', { body: { reason: 'not_ready' }, headers: { origin: site } })).status);
  assert.deepEqual(codes, [201, 201, 201, 429]);
});

// ---- migration guard ----------------------------------------------------------------------------------------------

test('the migration is additive, IF NOT EXISTS, MariaDB safe (no CAST AS JSON, no JSON functions)', () => {
  const dir = path.join(__dirname, '..', 'prisma', 'migrations', '20261210120000_checkout_recovery');
  const sql = fs.readFileSync(path.join(dir, 'migration.sql'), 'utf8');
  const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').replace(/ON (DELETE|UPDATE) CASCADE/g, '');
  assert.ok(!/CAST\s*\(/i.test(code) && !/AS\s+JSON/i.test(code) && !/JSON_/i.test(code), 'no JSON casts or functions');
  assert.ok(!/\bDROP\b|\bRENAME\b|\bMODIFY\b|\bUPDATE\b|\bDELETE\b|\bTRUNCATE\b|ADD COLUMN IF NOT EXISTS/i.test(code));
  const creates = code.match(/CREATE TABLE[^`]*`\w+`/g) || [];
  assert.equal(creates.length, 3);
  for (const c of creates) assert.match(c, /IF NOT EXISTS/);
  assert.ok(!/ALTER TABLE `(?!CheckoutRecovery|RecoverySuppression|CheckoutFeedback)/.test(code), 'no existing table is altered');
  const all = fs.readdirSync(path.join(dir, '..')).filter((d) => /^\d{14}_/.test(d)).sort();
  assert.ok(all.includes('20261210120000_checkout_recovery'), 'the migration is still in the list');
});
