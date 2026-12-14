'use strict';
// Add-ons: extras sold on top of a paid Pro / Enterprise licence (first one: Social Publisher, kind 'social').
// They are NOT tier plans: the Plan table says which tier an install has, the Addon table is the catalogue (prices
// are admin data, never in the app) and AddonGrant is what an install bought. The checkout reuses the plan
// providers with a plan-shaped object (asCheckoutPlan); the grant is written by licensing.provisionFromPaymentRef
// when the Payment row (method 'addon', plan = the add-on key) is claimed. Terms are one-time and stack: buying
// the same add-on again extends it (src/util/time termMs), so there is no subscription to cancel or renew.
const { termMs } = require('../util/time');

const KINDS = ['social'];
const INTERVALS = ['month', 'year'];
const ADDON_METHOD = 'addon'; // Payment.method of an add-on purchase
const CACHE_MS = 60000;
const cache = new Map();

// Starting prices (US$ cents); yearly = 10 x monthly. The migration seeds the same rows for existing tenants,
// provision-tenant.js calls ensureAddons for new ones. The owner changes them in the admin afterwards.
const DEFAULT_ADDONS = Object.freeze([
  { key: 'social-25', name: 'Social Publisher 25', maxAccounts: 25, amount: 1900, interval: 'month', months: 1, sortOrder: 10 },
  { key: 'social-25-yearly', name: 'Social Publisher 25 (yearly)', maxAccounts: 25, amount: 19000, interval: 'year', months: 12, sortOrder: 11 },
  { key: 'social-100', name: 'Social Publisher 100', maxAccounts: 100, amount: 4900, interval: 'month', months: 1, sortOrder: 20 },
  { key: 'social-100-yearly', name: 'Social Publisher 100 (yearly)', maxAccounts: 100, amount: 49000, interval: 'year', months: 12, sortOrder: 21 },
  { key: 'social-unlimited', name: 'Social Publisher Unlimited', maxAccounts: null, amount: 9900, interval: 'month', months: 1, sortOrder: 30 },
  { key: 'social-unlimited-yearly', name: 'Social Publisher Unlimited (yearly)', maxAccounts: null, amount: 99000, interval: 'year', months: 12, sortOrder: 31 }
]);

async function ensureAddons(db, tenantId) {
  let created = 0;
  for (const d of DEFAULT_ADDONS) {
    const exists = await db.addon.findUnique({ where: { tenantId_key: { tenantId, key: d.key } } });
    if (exists) continue;
    try { await db.addon.create({ data: { tenantId, kind: 'social', currency: 'USD', active: true, ...d } }); created++; } catch (e) { if (!e || e.code !== 'P2002') throw e; }
  }
  invalidatePublicAddons(tenantId);
  return { created };
}

const publicAddon = (a) => ({
  key: a.key,
  kind: a.kind,
  name: a.name,
  maxAccounts: a.maxAccounts == null ? null : a.maxAccounts,
  amount: a.amount,
  amountDecimal: (a.amount / 100).toFixed(2),
  currency: a.currency,
  interval: a.interval,
  months: a.months
});
const byOrder = (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.amount - b.amount || a.key.localeCompare(b.key);

async function getPublicAddons(db, tenantId, now = Date.now()) {
  const hit = cache.get(tenantId);
  if (hit && now - hit.at < CACHE_MS) return hit.items;
  const rows = (await db.addon.findMany({ where: { tenantId, active: true } })).filter((a) => a.amount > 0).sort(byOrder);
  const items = rows.map(publicAddon);
  cache.set(tenantId, { at: now, items });
  return items;
}
function invalidatePublicAddons(tenantId) { if (tenantId) cache.delete(tenantId); else cache.clear(); }

function validateAddon(b, { partial = false } = {}) {
  const errors = {};
  const data = {};
  const has = (k) => b[k] !== undefined;
  if (!partial || has('key')) {
    if (typeof b.key !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,59}$/.test(b.key)) errors.key = 'expected 1-60 lowercase letters, digits, - or _';
    else data.key = b.key;
  }
  if (!partial || has('name')) {
    if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 120) errors.name = 'required, at most 120 characters';
    else data.name = b.name.trim();
  }
  if (has('kind') || !partial) {
    const k = b.kind === undefined ? 'social' : b.kind;
    if (!KINDS.includes(k)) errors.kind = KINDS.join(' | '); else data.kind = k;
  }
  if (has('maxAccounts') || !partial) {
    const m = b.maxAccounts === undefined ? null : b.maxAccounts;
    if (m !== null && (!Number.isInteger(m) || m < 1 || m > 100000)) errors.maxAccounts = 'integer 1-100000, or null for unlimited'; else data.maxAccounts = m;
  }
  if (!partial || has('amount')) {
    if (!Number.isInteger(b.amount) || b.amount < 0 || b.amount > 100000000) errors.amount = 'integer minor units (cents), 0 to 100000000';
    else data.amount = b.amount;
  }
  if (has('currency') || !partial) {
    const c = b.currency === undefined ? 'USD' : String(b.currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) errors.currency = 'ISO 4217 code, e.g. USD'; else data.currency = c;
  }
  if (has('interval') || !partial) {
    const i = b.interval === undefined ? 'month' : b.interval;
    if (!INTERVALS.includes(i)) errors.interval = INTERVALS.join(' | '); else data.interval = i;
  }
  if (has('months') || !partial) {
    const m = b.months === undefined ? (data.interval === 'year' ? 12 : 1) : b.months;
    if (!Number.isInteger(m) || m < 1 || m > 120) errors.months = 'integer 1-120'; else data.months = m;
  }
  if (has('active')) { if (typeof b.active !== 'boolean') errors.active = 'boolean'; else data.active = b.active; } else if (!partial) data.active = true;
  if (has('sortOrder')) { if (!Number.isInteger(b.sortOrder) || Math.abs(b.sortOrder) > 10000) errors.sortOrder = 'integer'; else data.sortOrder = b.sortOrder; }
  if (has('description')) {
    if (b.description !== null && (typeof b.description !== 'string' || b.description.length > 2000)) errors.description = 'string, at most 2000 characters';
    else data.description = b.description;
  }
  return Object.keys(errors).length ? { errors } : { data };
}

// The plan-shaped object the checkout providers take (providers read key, name, tier, amount, currency, interval,
// months, recurring). `addon: true` makes the Stripe provider insist on a one-time Price.
const asCheckoutPlan = (a) => ({ key: a.key, name: a.name, tier: 'pro', amount: a.amount, currency: a.currency, interval: a.interval, months: a.months, recurring: false, active: a.active, addon: true });
const isPurchasableAddon = (a) => Boolean(a) && a.active && Number(a.amount) > 0;

// The paid Pro / Enterprise licence an install is on right now (its own, or the signed-in account's), or null.
// A running trial is not a paid licence: an add-on is refused during a trial (the app shows "buy a plan first").
async function paidLicenceFor(db, tenantId, install, now = Date.now()) {
  const { pickLeaseLicence, accountLicencesFor } = require('../licensing');
  const own = await db.license.findMany({ where: { tenantId, installId: install.id } });
  const fromAccount = await accountLicencesFor(db, tenantId, install, now);
  const lic = pickLeaseLicence([...own, ...fromAccount], now);
  const active = lic && lic.status === 'active' && lic.currentPeriodEnd && new Date(lic.currentPeriodEnd).getTime() > now;
  return active && (lic.tier === 'pro' || lic.tier === 'enterprise') ? lic : null;
}

// Add (or extend) the install's grant for this add-on. A term starts at the end of the current one.
async function grantAddonTerm(tenantId, { installId, addon, providerRef }, db) {
  const now = Date.now();
  const existing = await db.addonGrant.findFirst({ where: { tenantId, installId: String(installId), addonKey: addon.key }, orderBy: { updatedAt: 'desc' } });
  const live = existing && existing.status === 'active' && new Date(existing.currentPeriodEnd).getTime() > now;
  const base = live ? new Date(existing.currentPeriodEnd).getTime() : now;
  const currentPeriodEnd = new Date(base + termMs(addon.months || 1));
  const data = { status: 'active', kind: addon.kind || 'social', maxAccounts: addon.maxAccounts == null ? null : addon.maxAccounts, currentPeriodEnd, providerRef: providerRef ? String(providerRef) : null };
  if (existing) return db.addonGrant.update({ where: { id: existing.id }, data });
  return db.addonGrant.create({ data: { tenantId, installId: String(installId), addonKey: addon.key, ...data } });
}

// Refund of an add-on payment: its term comes off the grant (ends it when nothing paid is left).
async function revokeAddonPayment(db, tenantId, payment, now = Date.now()) {
  const addon = payment.plan ? await db.addon.findUnique({ where: { tenantId_key: { tenantId, key: payment.plan } } }) : null;
  const grant = await db.addonGrant.findFirst({
    where: { tenantId, installId: String(payment.installId || ''), addonKey: String(payment.plan || '') }, orderBy: { updatedAt: 'desc' }
  });
  if (!grant) return { changed: false };
  const shortened = new Date(grant.currentPeriodEnd).getTime() - termMs((addon && addon.months) || 1);
  await db.addonGrant.update({ where: { id: grant.id }, data: shortened > now ? { currentPeriodEnd: new Date(shortened) } : { currentPeriodEnd: new Date(now), status: 'canceled' } });
  return { changed: true };
}

// The lease claim: [{ key: <kind>, maxAccounts: number | null, exp: unix seconds }], one entry per kind, the
// active grant with the most accounts (null = unlimited is the most). [] when the install has none.
async function leaseAddons(db, tenantId, installId, now = Date.now()) {
  if (!installId || !db.addonGrant) return [];
  // A lease must never fail because of an add-on: if the grants cannot be read (migration not applied yet), the
  // install simply has none this time.
  const all = await db.addonGrant.findMany({ where: { tenantId, installId: String(installId) } }).catch((e) => { console.warn('[addons] grants not read:', e && e.message); return []; });
  const rows = all
    .filter((g) => g.status === 'active' && g.currentPeriodEnd && new Date(g.currentPeriodEnd).getTime() > now);
  const cap = (g) => (g.maxAccounts == null ? Infinity : g.maxAccounts);
  const best = new Map();
  for (const g of rows) {
    const k = g.kind || 'social';
    const cur = best.get(k);
    if (!cur || cap(g) > cap(cur) || (cap(g) === cap(cur) && new Date(g.currentPeriodEnd) > new Date(cur.currentPeriodEnd))) best.set(k, g);
  }
  return [...best.entries()].map(([key, g]) => ({ key, maxAccounts: g.maxAccounts == null ? null : g.maxAccounts, exp: Math.floor(new Date(g.currentPeriodEnd).getTime() / 1000) }));
}

module.exports = {
  KINDS, INTERVALS, ADDON_METHOD, DEFAULT_ADDONS, ensureAddons, publicAddon, getPublicAddons, invalidatePublicAddons, validateAddon,
  asCheckoutPlan, isPurchasableAddon, paidLicenceFor, grantAddonTerm, revokeAddonPayment, leaseAddons
};
