'use strict';
// Lifetime licences: 7 day refund (owner decision, 8 Dec 2026). Stripe Checkout shows its own required checkbox "I agree to
// the terms of service" (consent_collection.terms_of_service = 'required'; needs the terms of service URL in the Stripe
// account's public details) and reports the result as session.consent.terms_of_service === 'accepted'.
// Our own text next to it (the waiver of the EU/EEA/UK 14 day right of withdrawal) is not possible: Stripe answers "You cannot
// use custom_text with Managed Payments" (31 Dec 2026). Without that waiver those buyers keep their 14 days.
// Subscriptions and term plans are NOT touched by this module.
const REFUND_POLICY_URL = 'https://browser.softglaze.com/refund-policy';

const CONSENT_PARAMS = Object.freeze({
  consent_collection: { terms_of_service: 'required' }
});

const CONSENT_NOTE_PREFIX = 'Terms accepted at checkout';

// The line added to the confirmation email of a lifetime licence.
const REFUND_LINE_TEXT = `Refunds: within 7 days of purchase, see ${REFUND_POLICY_URL}`;
const REFUND_LINE_HTML = `<p>Refunds: within 7 days of purchase, see <a href="${REFUND_POLICY_URL}">${REFUND_POLICY_URL}</a></p>`;

const LIFETIME_MONTHS = 1200;
const isLifetimeMonths = (months) => Number(months) >= LIFETIME_MONTHS;

// Writes the buyer's consent on the Payment's note once. Returns true when a line was added.
async function recordConsent(db, tenantId, session) {
  const s = session || {};
  const accepted = Boolean(s.consent && s.consent.terms_of_service === 'accepted');
  const lifetime = Boolean(s.metadata && /lifetime/i.test(String(s.metadata.planKey || '')));
  if (!accepted) {
    if (lifetime) console.warn(`[checkout:stripe] lifetime session ${s.id} was paid without the terms consent.`);
    return false;
  }
  const payment = await db.payment.findFirst({ where: { tenantId, provider: 'stripe', providerRef: String(s.id) }, orderBy: { createdAt: 'desc' } });
  if (!payment || String(payment.note || '').includes(CONSENT_NOTE_PREFIX)) return false;
  const line = `${CONSENT_NOTE_PREFIX} (Stripe consent.terms_of_service accepted) ${new Date().toISOString()}`;
  await db.payment.update({ where: { id: payment.id }, data: { note: [payment.note, line].filter(Boolean).join('\n').slice(0, 5000) } });
  return true;
}

module.exports = { REFUND_POLICY_URL, CONSENT_PARAMS, REFUND_LINE_TEXT, REFUND_LINE_HTML, isLifetimeMonths, recordConsent, CONSENT_NOTE_PREFIX };
