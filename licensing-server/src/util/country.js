'use strict';
// Customer.country is an ISO 3166-1 alpha-2 code. It is never taken from an IP address. Sources: what the app
// sends (the OS region), the Checkout Session's billing country, or the person's own edit in admin.
const isoCountry = (v) => {
  const c = typeof v === 'string' ? v.trim().toUpperCase() : '';
  return /^[A-Z]{2}$/.test(c) && c !== 'XX' ? c : null;
};

// Fills Customer.country only when it is empty (never overwrites). -> the code written, or null.
async function setCountryIfMissing(db, tenantId, customerId, country) {
  const c = isoCountry(country);
  if (!c || !customerId) return null;
  const r = await db.customer.updateMany({ where: { id: String(customerId), tenantId, country: null }, data: { country: c } });
  return r && r.count === 1 ? c : null;
}

module.exports = { isoCountry, setCountryIfMissing };
