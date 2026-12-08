'use strict';
// Lifetime licences: 7 day refund + the buyer's waiver of the EU/EEA/UK 14 day right of withdrawal
// (owner decision, 8 Dec 2026, "refund option 3"). Stripe Checkout shows the text below next to a required
// checkbox (consent_collection.terms_of_service = 'required'; needs the terms of service URL in the Stripe
// account's public details) and reports the result as session.consent.terms_of_service === 'accepted'.
// Subscriptions and term plans are NOT touched by this module.
const REFUND_POLICY_URL = 'https://browser.softglaze.com/refund-policy';

// Stripe allows up to 1200 characters of Markdown here.
const CONSENT_MESSAGE = 'I want my licence and download to start immediately. I understand that once I download or start using SoftGlaze Browser, I lose my statutory 14-day right to withdraw from this purchase. Lifetime licences have a 7-day refund: see the [refund policy](' + REFUND_POLICY_URL + ').';

const CONSENT_PARAMS = Object.freeze({
  consent_collection: { terms_of_service: 'required' },
  custom_text: { terms_of_service_acceptance: { message: CONSENT_MESSAGE } }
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
    if (lifetime) console.warn(`[checkout:stripe] lifetime session ${s.id} was paid without the terms consent (refund and withdrawal waiver).`);
    return false;
  }
  const payment = await db.payment.findFirst({ where: { tenantId, provider: 'stripe', providerRef: String(s.id) }, orderBy: { createdAt: 'desc' } });
  if (!payment || String(payment.note || '').includes(CONSENT_NOTE_PREFIX)) return false;
  const line = `${CONSENT_NOTE_PREFIX} (refund and withdrawal waiver, Stripe consent.terms_of_service accepted) ${new Date().toISOString()}`;
  await db.payment.update({ where: { id: payment.id }, data: { note: [payment.note, line].filter(Boolean).join('\n').slice(0, 5000) } });
  return true;
}

module.exports = { REFUND_POLICY_URL, CONSENT_MESSAGE, CONSENT_PARAMS, REFUND_LINE_TEXT, REFUND_LINE_HTML, isLifetimeMonths, recordConsent, CONSENT_NOTE_PREFIX };
