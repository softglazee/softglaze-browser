'use strict';
// Abandoned checkout recovery (8 Dec 2026). When Stripe ends a Checkout Session nobody paid (checkout.session.expired,
// routes/webhooks.js), captureExpired() records ONE CheckoutRecovery row if the buyer can be written to:
//   opt_in   Stripe's "keep me updated" box was ticked (session.consent.promotions === 'opt_in') and Stripe gave the
//            email (it hides the email in this event unless the box was ticked), or
//   account  the Payment belongs to a signed-in account (src/accountCheckout.js): we know the customer.
// The cron (processRecovery, every 15 minutes, before the outbox step) sends the email about an hour after the expiry,
// and decides again at that moment: opted out (Customer.unsubscribedAt, RecoverySuppression), paid meanwhile, or one
// recovery email already sent to this customer or address in the last 30 days -> skipped, with the reason on the row.
// The email goes through the normal outbox (retries, daily cap, List-Unsubscribe). "sent" on a CheckoutRecovery row
// means handed to the outbox.
const { hmacB64url } = require('./crypto/derive');
const { parseEmail } = require('./customers/emailAddress');
const { renderFor, enqueue } = require('./email/outbox');
const { recoveryUnsubscribeUrl } = require('./email/unsubscribe');
const { cleanLang } = require('./account/verify');
const { ACCOUNT_SOURCE } = require('./licensing');

const TEMPLATE_KEY = 'checkout_recovery';
const SEND_DELAY_MS = 3600000; // about an hour after the session expired
const CAP_MS = 30 * 86400000; // one recovery email per customer or address per 30 days
const BATCH = 100;
const SITE_BASE_URL = () => String(process.env.SITE_BASE_URL || 'https://browser.softglaze.com').replace(/\/+$/, '');
const FALLBACK_URL = () => `${SITE_BASE_URL()}/pricing`;

const emailHashOf = (tenantId, emailKey) => hmacB64url('recovery-email-v1', `${tenantId}:${emailKey}`, 24);

// Only an https URL goes into the email (Stripe's recovery URL is https://buy.stripe.com/r/...).
const safeUrl = (u) => (typeof u === 'string' && /^https:\/\/[^\s<>"']{4,580}$/.test(u) ? u : null);

// What to record when a session expires. Pure. -> { basis, email, customerId } | { skip: reason }
// session: the Stripe object of the event; payment: our Payment row of that session (or null);
// customer: the account's Customer (account checkouts) or the customer found by the buyer's email, or null.
function decideCapture({ session, payment, customer }) {
  if (!session || !payment) return { skip: 'no_payment' };
  if (payment.status === 'paid') return { skip: 'paid' };
  const accountPay = payment.method === ACCOUNT_SOURCE && payment.customerId;
  if (accountPay) {
    if (!customer || customer.id !== payment.customerId) return { skip: 'no_customer' };
    const parsed = parseEmail(customer.email);
    if (!parsed) return { skip: 'no_email' };
    return { basis: 'account', email: parsed.email, emailKey: parsed.emailKey, customerId: customer.id };
  }
  const consent = session.consent && session.consent.promotions;
  const raw = session.customer_details && session.customer_details.email;
  if (consent !== 'opt_in') return { skip: consent === 'opt_out' ? 'opted_out' : 'no_consent' };
  const parsed = parseEmail(raw);
  if (!parsed) return { skip: 'no_email' };
  return { basis: 'opt_in', email: parsed.email, emailKey: parsed.emailKey, customerId: customer ? customer.id : null };
}

// Called inside the webhook transaction for checkout.session.expired. Never throws into the webhook: a failure here
// must not stop the payment being marked expired. -> the row | null
async function captureExpired(tx, tenant, session, { now = Date.now() } = {}) {
  try {
    if (!session || !session.id) return null;
    const payment = await tx.payment.findFirst({ where: { tenantId: tenant.id, provider: 'stripe', providerRef: String(session.id) }, orderBy: { createdAt: 'desc' } });
    let customer = null;
    if (payment && payment.method === ACCOUNT_SOURCE && payment.customerId) {
      customer = await tx.customer.findUnique({ where: { id: payment.customerId } });
    } else if (session.consent && session.consent.promotions === 'opt_in') {
      const p = parseEmail(session.customer_details && session.customer_details.email);
      if (p) customer = await tx.customer.findUnique({ where: { tenantId_emailKey: { tenantId: tenant.id, emailKey: p.emailKey } } });
    }
    const d = decideCapture({ session, payment, customer });
    if (d.skip) return null;
    const rec = session.after_expiration && session.after_expiration.recovery;
    const lang = (customer && customer.lang) || cleanLang(session.locale) || 'en';
    return await tx.checkoutRecovery.create({
      data: {
        tenantId: tenant.id, sessionRef: String(session.id), customerId: d.customerId, emailHash: emailHashOf(tenant.id, d.emailKey),
        email: d.email, basis: d.basis, plan: payment.plan || null, lang, recoveryUrl: safeUrl(rec && rec.url),
        status: 'pending', sendAfter: new Date(now + SEND_DELAY_MS)
      }
    });
  } catch (e) {
    if (e && e.code === 'P2002') return null; // the same session twice
    console.warn('[recovery] not recorded:', e && e.message);
    return null;
  }
}

// The decision when the email is due. Pure. facts: { customer, suppressed, paidSince, recentSent }
// -> { send: true } | { send: false, reason }
function decideSend({ customer, suppressed, paidSince, recentSent }) {
  if (customer && (customer.deletedAt || customer.unsubscribedAt)) return { send: false, reason: 'opted_out' };
  if (suppressed) return { send: false, reason: 'opted_out' };
  if (paidSince) return { send: false, reason: 'paid' };
  if (recentSent) return { send: false, reason: 'cap_30_days' };
  return { send: true };
}

// Facts for decideSend, from the database.
async function factsFor(db, tenantId, row, email, now) {
  const customer = row.customerId ? await db.customer.findUnique({ where: { id: row.customerId } }) : null;
  const suppressed = Boolean(await db.recoverySuppression.findUnique({ where: { tenantId_emailHash: { tenantId, emailHash: row.emailHash } } }));
  // The session's own payment, and any payment of this customer / address from the moment the checkout started.
  const own = await db.payment.findFirst({ where: { tenantId, provider: 'stripe', providerRef: row.sessionRef }, orderBy: { createdAt: 'desc' } });
  const since = own ? own.createdAt : row.createdAt;
  const who = [];
  if (row.customerId) who.push({ customerId: row.customerId });
  if (email) who.push({ account: email });
  const later = who.length
    ? await db.payment.findFirst({ where: { tenantId, status: 'paid', createdAt: { gte: since }, OR: who } })
    : null;
  const paidSince = (own && own.status === 'paid') || Boolean(later);
  const idOr = [{ emailHash: row.emailHash }];
  if (row.customerId) idOr.push({ customerId: row.customerId });
  const recent = await db.checkoutRecovery.findFirst({
    where: { tenantId, status: 'sent', sentAt: { gte: new Date(now - CAP_MS) }, id: { not: row.id }, OR: idOr }
  });
  return { customer, suppressed, paidSince, recentSent: Boolean(recent), ownPayment: own };
}

async function skip(db, row, reason) {
  await db.checkoutRecovery.update({ where: { id: row.id }, data: { status: 'skipped', reason, email: null } });
}

// One cron pass. -> { sent, skipped, errors }
async function processRecovery(db, tenant, { now = Date.now(), settings } = {}) {
  const out = { sent: 0, skipped: 0, errors: 0 };
  const rows = await db.checkoutRecovery.findMany({
    where: { tenantId: tenant.id, status: 'pending', sendAfter: { lte: new Date(now) } }, orderBy: { createdAt: 'asc' }, take: BATCH
  });
  for (const row of rows) {
    try {
      const claim = await db.checkoutRecovery.updateMany({ where: { id: row.id, status: 'pending' }, data: { status: 'sending' } });
      if (claim.count !== 1) continue;
      const email = row.email;
      const f = await factsFor(db, tenant.id, row, email, now);
      const d = decideSend(f);
      if (!d.send) { await skip(db, row, d.reason); out.skipped += 1; continue; }
      if (!email) { await skip(db, row, 'no_email'); out.skipped += 1; continue; }
      const plan = row.plan ? await db.plan.findUnique({ where: { tenantId_key: { tenantId: tenant.id, key: row.plan } } }) : null;
      const lang = (f.customer && f.customer.lang) || row.lang || 'en';
      const stub = f.customer || { email, lang };
      const rendered = await renderFor(db, tenant.id, {
        customer: stub.id ? stub : { ...stub, id: null }, templateKey: TEMPLATE_KEY, category: 'lifecycle', settings, now, lang,
        // A guest has no Customer row: the unsubscribe link points at this recovery row (email/unsubscribe.js).
        unsubscribeUrl: f.customer ? undefined : recoveryUnsubscribeUrl(row.id),
        extraVars: { plan: (plan && plan.name) || row.plan || 'SoftGlaze Browser', resumeUrl: row.recoveryUrl || FALLBACK_URL(), email }
      });
      const queued = await enqueue(db, tenant.id, {
        customer: f.customer || null, toEmail: email, templateKey: TEMPLATE_KEY, category: 'lifecycle', dedupeKey: `recovery:${row.id}`,
        subject: rendered.subject, html: rendered.html, text: rendered.text, createdBy: 'recovery'
      });
      await db.checkoutRecovery.update({
        where: { id: row.id }, data: { status: 'sent', sentAt: new Date(now), email: null, reason: queued ? null : 'already_queued' }
      });
      out.sent += 1;
    } catch (e) {
      out.errors += 1;
      console.warn('[recovery] pass failed for', row.id, e && e.message);
      // Back to pending: the next run tries again.
      await db.checkoutRecovery.updateMany({ where: { id: row.id, status: 'sending' }, data: { status: 'pending' } }).catch(() => {});
    }
  }
  return out;
}

// Opt out of recovery email by address (a guest's unsubscribe link, email/unsubscribe.js).
async function suppressByRecoveryId(db, recoveryId) {
  const row = await db.checkoutRecovery.findUnique({ where: { id: recoveryId } });
  if (!row) return null;
  try {
    await db.recoverySuppression.create({ data: { tenantId: row.tenantId, emailHash: row.emailHash } });
  } catch (e) { if (!e || e.code !== 'P2002') throw e; }
  await db.checkoutRecovery.updateMany({ where: { tenantId: row.tenantId, emailHash: row.emailHash, status: 'pending' }, data: { status: 'skipped', reason: 'opted_out', email: null } });
  await db.emailOutbox.updateMany({
    where: { tenantId: row.tenantId, dedupeKey: `recovery:${row.id}`, status: 'queued' },
    data: { status: 'cancelled', lastError: 'unsubscribed', html: null, text: null }
  });
  return row;
}

// For the outbox: is this queued recovery row to a guest (or anyone) on the suppression list?
async function isSuppressedAddress(db, tenantId, toEmail) {
  const p = parseEmail(toEmail);
  if (!p) return false;
  return Boolean(await db.recoverySuppression.findUnique({ where: { tenantId_emailHash: { tenantId, emailHash: emailHashOf(tenantId, p.emailKey) } } }));
}

module.exports = {
  TEMPLATE_KEY, SEND_DELAY_MS, CAP_MS, emailHashOf, decideCapture, decideSend, captureExpired, processRecovery,
  suppressByRecoveryId, isSuppressedAddress, safeUrl
};
