'use strict';
// One-off, idempotent: fills Customer.country where it is empty. Never overwrites, never guesses from an IP.
//  (b) the newest sign-up code request that stored a country (EmailVerification.country), matched by
//      customer or by email. Offline: reads our own table only.
//  (a) with { stripe: { fetchSession } }: the billing country of the customer's newest PAID Stripe payment,
//      asked from Stripe by Checkout Session id (the Payment row stores no country itself). Needs the
//      tenant's Stripe key; the caller supplies fetchSession, so this module makes no network call itself.
// dryRun (the default) only counts. -> { scanned, fromSignup, fromStripe, unresolved, dryRun }
const { isoCountry } = require('../util/country');

async function backfillCountries(db, tenantId, { dryRun = true, stripe = null, limit = 5000 } = {}) {
  const out = { scanned: 0, fromSignup: 0, fromStripe: 0, unresolved: 0, dryRun };
  const customers = await db.customer.findMany({ where: { tenantId, country: null, deletedAt: null }, take: limit });
  for (const c of customers) {
    out.scanned++;
    let country = null;
    let via = null;
    const ev = await db.emailVerification.findMany({ where: { tenantId, OR: [{ customerId: c.id }, { emailKey: c.emailKey }], NOT: { country: null } }, orderBy: { createdAt: 'desc' }, take: 1 });
    if (ev[0] && isoCountry(ev[0].country)) { country = isoCountry(ev[0].country); via = 'signup'; }
    if (!country && stripe && typeof stripe.fetchSession === 'function') {
      const pays = await db.payment.findMany({ where: { tenantId, provider: 'stripe', status: 'paid', customerId: c.id, providerRef: { startsWith: 'cs_' } }, orderBy: { createdAt: 'desc' }, take: 1 });
      if (pays[0]) {
        const s = await stripe.fetchSession(pays[0].providerRef).catch(() => null);
        const k = isoCountry(s && s.customer_details && s.customer_details.address && s.customer_details.address.country);
        if (k) { country = k; via = 'stripe'; }
      }
    }
    if (!country) { out.unresolved++; continue; }
    if (!dryRun) await db.customer.updateMany({ where: { id: c.id, tenantId, country: null }, data: { country } });
    if (via === 'signup') out.fromSignup++; else out.fromStripe++;
  }
  return out;
}

module.exports = { backfillCountries };
