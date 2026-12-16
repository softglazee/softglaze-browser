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

// The platforms an add-on can unlock. Order = the order the app lists them.
const PLATFORMS = Object.freeze(['tiktok', 'instagram', 'youtube', 'facebook', 'x', 'linkedin']);

// Starting prices (US$ cents), owner decision 15 Dec 2026: each platform $1.00 a month or $10.00 a year, unlimited
// accounts for now (maxAccounts stays so size tiers can come back); the all-in-one bundle is the six minus $1:
// $5.00 a month, $50.00 a year. The migration 20261215180000_social_platform_addons seeds the same rows for existing
// tenants, provision-tenant.js calls ensureAddons for new ones. The owner changes them in the admin afterwards.
const PLATFORM_OFFERS = [
  ['tiktok', 'TikTok Auto Poster'], ['instagram', 'Instagram Auto Poster'], ['youtube', 'YouTube Uploader'],
  ['facebook', 'Facebook Page Poster'], ['x', 'X Poster'], ['linkedin', 'LinkedIn Poster']
];
const DEFAULT_ADDONS = Object.freeze([
  { key: 'social-bundle', name: 'Social Publisher: all-in-one', platforms: [...PLATFORMS], maxAccounts: null, amount: 500, interval: 'month', months: 1, sortOrder: 10 },
  { key: 'social-bundle-yearly', name: 'Social Publisher: all-in-one (yearly)', platforms: [...PLATFORMS], maxAccounts: null, amount: 5000, interval: 'year', months: 12, sortOrder: 11 },
  ...PLATFORM_OFFERS.flatMap(([id, name], i) => [
    { key: `social-${id}`, name, platforms: [id], maxAccounts: null, amount: 100, interval: 'month', months: 1, sortOrder: 20 + i * 10 },
    { key: `social-${id}-yearly`, name: `${name} (yearly)`, platforms: [id], maxAccounts: null, amount: 1000, interval: 'year', months: 12, sortOrder: 21 + i * 10 }
  ])
]);

// A stored platforms value -> a clean array of known ids, or null (= all platforms). Old rows and grants have null.
function cleanPlatforms(v) {
  let a = v;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch (_) { return null; } }
  if (!Array.isArray(a)) return null;
  const out = PLATFORMS.filter((p) => a.includes(p));
  return out.length ? out : null;
}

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
  platforms: cleanPlatforms(a.platforms) || [...PLATFORMS],
  description: a.description || null,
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
  if (has('platforms') || !partial) {
    const pl = b.platforms === undefined ? null : b.platforms;
    if (pl !== null && (!Array.isArray(pl) || !pl.length || pl.length > PLATFORMS.length || pl.some((x) => !PLATFORMS.includes(x)) || new Set(pl).size !== pl.length)) errors.platforms = `non-empty array of ${PLATFORMS.join(' | ')}, or null for all`;
    else data.platforms = pl === null ? null : PLATFORMS.filter((x) => pl.includes(x));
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
  const data = { status: 'active', kind: addon.kind || 'social', maxAccounts: addon.maxAccounts == null ? null : addon.maxAccounts, platforms: cleanPlatforms(addon.platforms), currentPeriodEnd, providerRef: providerRef ? String(providerRef) : null };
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

// The lease claim, one entry per kind:
//   { key: 'social', maxAccounts: number | null, exp: unix s, platforms: [{ id: 'tiktok', exp: unix s }, ...] }
// All the install's active grants of the kind are merged: platforms is the union of what they unlock, each with the
// latest end date among the grants that cover it (so every platform expires on its own); maxAccounts is the most any
// active grant allows (null = unlimited is the most); exp is the latest of all. A grant without platforms (made before
// per-platform add-ons) covers every platform. An app that reads an entry without `platforms` treats it as all of
// them (older servers), so the field is additive. [] when the install has no active grant.
// Account add-ons: a grant whose installId is "account:<customerId>" belongs to the account, not to one PC. It rides on
// every install that is signed in to that account right now (a live desktop session, the same test as the account
// licence in licensing.js accountLicencesFor). Used for complimentary access (store reviewers, staff).
const ACCOUNT_GRANT_PREFIX = 'account:';
const accountGrantId = (customerId) => `${ACCOUNT_GRANT_PREFIX}${customerId}`;
async function grantOwnerIds(db, tenantId, installId, now) {
  const ids = [String(installId)];
  try {
    if (!db.install || !db.authSession) return ids;
    const inst = await db.install.findUnique({ where: { id: String(installId) }, select: { customerId: true, tenantId: true } });
    if (!inst || !inst.customerId || (inst.tenantId && inst.tenantId !== tenantId)) return ids;
    const live = await require('../licensing').liveDesktopInstallIds(db, tenantId, inst.customerId, now);
    if (live.has(String(installId))) ids.push(accountGrantId(inst.customerId));
  } catch (e) { console.warn('[addons] account grants not read:', e && e.message); }
  return ids;
}

async function leaseAddons(db, tenantId, installId, now = Date.now()) {
  if (!installId || !db.addonGrant) return [];
  const owners = await grantOwnerIds(db, tenantId, installId, now);
  // A lease must never fail because of an add-on: if the grants cannot be read (migration not applied yet), the
  // install simply has none this time.
  const all = await db.addonGrant.findMany({ where: { tenantId, installId: owners.length > 1 ? { in: owners } : owners[0] } }).catch((e) => { console.warn('[addons] grants not read:', e && e.message); return []; });
  const rows = all.filter((g) => g.status === 'active' && g.currentPeriodEnd && new Date(g.currentPeriodEnd).getTime() > now);
  const kinds = new Map();
  for (const g of rows) {
    const k = g.kind || 'social';
    const cur = kinds.get(k) || { maxAccounts: 0, exp: 0, platforms: new Map() };
    const exp = Math.floor(new Date(g.currentPeriodEnd).getTime() / 1000);
    if (g.maxAccounts == null || cur.maxAccounts === null) cur.maxAccounts = null; else cur.maxAccounts = Math.max(cur.maxAccounts, g.maxAccounts);
    cur.exp = Math.max(cur.exp, exp);
    for (const p of cleanPlatforms(g.platforms) || PLATFORMS) cur.platforms.set(p, Math.max(cur.platforms.get(p) || 0, exp));
    kinds.set(k, cur);
  }
  return [...kinds.entries()].map(([key, v]) => ({
    key, maxAccounts: v.maxAccounts, exp: v.exp,
    platforms: PLATFORMS.filter((p) => v.platforms.has(p)).map((id) => ({ id, exp: v.platforms.get(id) }))
  }));
}

// Does the install hold this platform right now? (relay checks; the app checks the same claim.)
async function hasPlatform(db, tenantId, installId, platform, now = Date.now()) {
  const entry = (await leaseAddons(db, tenantId, installId, now)).find((a) => a.key === 'social');
  return Boolean(entry && (!platform || entry.platforms.some((p) => p.id === platform)));
}

module.exports = { ACCOUNT_GRANT_PREFIX, accountGrantId,
  KINDS, INTERVALS, ADDON_METHOD, PLATFORMS, DEFAULT_ADDONS, cleanPlatforms, hasPlatform, ensureAddons, publicAddon, getPublicAddons, invalidatePublicAddons, validateAddon,
  asCheckoutPlan, isPurchasableAddon, paidLicenceFor, grantAddonTerm, revokeAddonPayment, leaseAddons
};
