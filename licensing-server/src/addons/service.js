'use strict';
// Add-ons: extras sold on top of a paid Pro / Enterprise licence (first one: Social Publisher, kind 'social').
// They are NOT tier plans: the Plan table says which tier an install has, the Addon table is the catalogue (prices
// are admin data, never in the app) and AddonGrant is what an install bought. The checkout reuses the plan
// providers with a plan-shaped object (asCheckoutPlan); the grant is written by licensing.provisionFromPaymentRef
// when the Payment row (method 'addon', plan = the add-on key) is claimed. Terms are one-time and stack: buying
// the same add-on again extends it (src/util/time termMs), so there is no subscription to cancel or renew.
const { createHash } = require('node:crypto');
const { termMs } = require('../util/time');
const { retryOnConflict } = require('../util/dbConflict');

const KINDS = ['social'];
const INTERVALS = ['month', 'year'];
const ADDON_METHOD = 'addon'; // Payment.method of an add-on purchase
const CACHE_MS = 60000;
const cache = new Map();

// The platforms an add-on can unlock. Order = the order the app lists them.
const PLATFORMS = Object.freeze(['tiktok', 'instagram', 'youtube', 'facebook', 'x', 'linkedin']);

const { appSupports } = require('./appGate');

// The separate desktop app (SoftGlaze Social Publisher) names itself with `app: 'social'`. It needs no Pro plan, and sells
// only add-ons for the platforms that are open in it (src/main/edition.js of the app has the same list).
const SOCIAL_APP = 'social';
const SOCIAL_APP_PLATFORMS = Object.freeze(['instagram', 'facebook']);
const sellsInSocialApp = (a) => (cleanPlatforms(a && a.platforms) || PLATFORMS).every((p) => SOCIAL_APP_PLATFORMS.includes(p));

// The free trial of the browser includes Social Publisher on these platforms: the ones open to customers today
// (YouTube since Google's approval of 2 Jan 2027). TikTok and the rest join only when their own approvals allow it.
const TRIAL_PLATFORMS = Object.freeze(['instagram', 'youtube', 'facebook']);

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

// An admin revoke locks the install (plans/entitlement.js lockReasonFor): it gets no add-on-only lease either.
async function isRevoked(db, tenantId, installId) {
  const { pickLeaseLicence } = require('../licensing');
  const lic = pickLeaseLicence(await db.license.findMany({ where: { tenantId, installId: String(installId) } }), Date.now());
  return require('../plans/entitlement').lockReasonFor(lic) === 'revoked';
}

// The row a purchase extends or a refund shortens. On an account, bought and complimentary time are separate rows (only
// the bought one has a PC limit); on an install there is one row per add-on, as before.
async function grantRow(db, tenantId, ownerId, addonKey, complimentary) {
  const rows = await db.addonGrant.findMany({ where: { tenantId, installId: String(ownerId), addonKey }, orderBy: { updatedAt: 'desc' } });
  return (isAccountOwner(ownerId) ? rows.find((g) => isComplimentary(g) === complimentary) : rows[0]) || null;
}

// A new row's id follows from what makes it one of a kind, so two payments (or moves) that create it at the same moment
// cannot make two rows, each with one term: the second insert fails and runs again, then extends the first.
const newGrantId = (tenantId, ownerId, addonKey, complimentary) => `ag_${createHash('sha256')
  .update([tenantId, ownerId, addonKey, isAccountOwner(ownerId) && complimentary ? 'given' : 'bought'].join('|')).digest('hex').slice(0, 32)}`;

// Add (or extend) the install's grant for this add-on. A term starts at the end of the current one.
async function grantAddonTerm(tenantId, { installId, addon, providerRef }, db) {
  const now = Date.now();
  const complimentary = String(providerRef || '').startsWith('admin:');
  const existing = await grantRow(db, tenantId, installId, addon.key, complimentary);
  const live = existing && existing.status === 'active' && new Date(existing.currentPeriodEnd).getTime() > now;
  const base = live ? new Date(existing.currentPeriodEnd).getTime() : now;
  const currentPeriodEnd = new Date(base + termMs(addon.months || 1));
  const data = { status: 'active', kind: addon.kind || 'social', maxAccounts: addon.maxAccounts == null ? null : addon.maxAccounts, platforms: cleanPlatforms(addon.platforms), currentPeriodEnd, providerRef: providerRef ? String(providerRef) : null };
  if (existing) return db.addonGrant.update({ where: { id: existing.id }, data });
  return db.addonGrant.create({ data: { id: newGrantId(tenantId, String(installId), addon.key, complimentary), tenantId, installId: String(installId), addonKey: addon.key, ...data } });
}

// Refund of an add-on payment: its term comes off the grant (ends it when nothing paid is left).
async function revokeAddonPayment(db, tenantId, payment, now = Date.now()) {
  const addon = payment.plan ? await db.addon.findUnique({ where: { tenantId_key: { tenantId, key: payment.plan } } }) : null;
  const grant = await grantRow(db, tenantId, payment.installId || '', String(payment.plan || ''), false);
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
// licence in licensing.js accountLicencesFor). Two kinds, told apart by isComplimentary and kept in separate rows:
//   given by the admin (store reviewers, staff)   any number of PCs
//   bought ("one purchase for both apps")         MAX_ACCOUNT_PCS computers, see accountPcs below
// The Payment of a bought one has the same installId ("account:<customerId>") and method 'addon', so provisioning,
// refunds and the customer link need nothing special: no computer changing hands can move the purchase.
const ACCOUNT_GRANT_PREFIX = 'account:';
const accountGrantId = (customerId) => `${ACCOUNT_GRANT_PREFIX}${customerId}`;
const isAccountOwner = (id) => String(id || '').startsWith(ACCOUNT_GRANT_PREFIX);
const isComplimentary = (g) => String((g && g.providerRef) || '').startsWith('admin:');

// The customer an install is signed in to right now, or null (Install.customerId alone is only a claimed email).
async function signedInCustomerId(db, tenantId, installId, now = Date.now()) {
  if (!db.install || !db.authSession) return null;
  const inst = await db.install.findUnique({ where: { id: String(installId) }, select: { customerId: true, tenantId: true } });
  if (!inst || !inst.customerId || (inst.tenantId && inst.tenantId !== tenantId)) return null;
  const live = await require('../licensing').liveDesktopInstallIds(db, tenantId, inst.customerId, now);
  return live.has(String(installId)) ? inst.customerId : null;
}

// A bought account add-on works on this many computers. Both apps on one computer send the same machine hash and count
// once. The computers that signed in first keep their places, so a third one is refused and never pushes another out;
// signing out frees a place. A computer not seen for PC_IDLE_MS gives way to one in use (a lease ends after LEASE_DAYS,
// so it was not using the add-on any more). Nothing is stored: the live sessions are the list.
const MAX_ACCOUNT_PCS = 2;
const PC_IDLE_MS = 30 * 86400000;
async function accountPcs(db, tenantId, customerId, now = Date.now()) {
  const time = (d) => (d ? new Date(d).getTime() : 0);
  const sessions = (await db.authSession.findMany({
    where: { tenantId, customerId: String(customerId), kind: 'desktop', revokedAt: null, NOT: { installId: '' } },
    select: { installId: true, createdAt: true, lastUsedAt: true, expiresAt: true }
  })).filter((s) => !s.expiresAt || time(s.expiresAt) > now);
  const installs = await db.install.findMany({ where: { tenantId, customerId: String(customerId), id: { in: [...new Set(sessions.map((s) => s.installId))] } }, select: { id: true, machineHash: true, lastSeenAt: true } });
  const byId = new Map(installs.map((i) => [i.id, i]));
  const pcs = new Map();
  for (const s of sessions) {
    const inst = byId.get(s.installId);
    if (!inst) continue; // the install moved to another account
    const key = inst.machineHash || `install:${inst.id}`;
    const pc = pcs.get(key) || { key, since: Infinity, seen: 0, installIds: new Set() };
    pc.since = Math.min(pc.since, time(s.createdAt));
    pc.seen = Math.max(pc.seen, time(s.createdAt), time(s.lastUsedAt), time(inst.lastSeenAt));
    pc.installIds.add(inst.id);
    pcs.set(key, pc);
  }
  const idle = (pc) => (now - pc.seen > PC_IDLE_MS ? 1 : 0);
  return [...pcs.values()].sort((a, b) => idle(a) - idle(b) || a.since - b.since || (a.key < b.key ? -1 : 1));
}

// What the install may use right now: { rows (active grants), blocked: null | { code: 'addon_pc_limit', maxPcs } }.
// accountOnly: leave out what this one install bought (the add-on-only lease of the desktop app).
async function activeGrants(db, tenantId, installId, now, { accountOnly = false } = {}) {
  if (!installId || !db.addonGrant) return { rows: [], blocked: null };
  const live = (g) => g.status === 'active' && g.currentPeriodEnd && new Date(g.currentPeriodEnd).getTime() > now;
  // A lease must never fail because of an add-on: if the grants cannot be read (migration not applied yet), the
  // install simply has none this time.
  const read = (owner) => db.addonGrant.findMany({ where: { tenantId, installId: owner } }).then((r) => r.filter(live), (e) => { console.warn('[addons] grants not read:', e && e.message); return []; });
  const rows = accountOnly ? [] : await read(String(installId));
  let blocked = null;
  try {
    const customerId = await signedInCustomerId(db, tenantId, installId, now);
    const account = customerId ? await read(accountGrantId(customerId)) : [];
    rows.push(...account.filter(isComplimentary));
    const bought = account.filter((g) => !isComplimentary(g));
    if (bought.length) {
      const places = (await accountPcs(db, tenantId, customerId, now)).slice(0, MAX_ACCOUNT_PCS);
      if (places.some((pc) => pc.installIds.has(String(installId)))) rows.push(...bought);
      else blocked = { code: 'addon_pc_limit', maxPcs: MAX_ACCOUNT_PCS };
    }
  } catch (e) { console.warn('[addons] account grants not read:', e && e.message); }
  return { rows, blocked };
}

function mergeGrants(rows) {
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

// -> { addons (the claim above), blocked }.
async function addonState(db, tenantId, installId, now = Date.now(), opts = {}) {
  const { rows, blocked } = await activeGrants(db, tenantId, installId, now, opts);
  return { addons: mergeGrants(rows), blocked };
}
async function leaseAddons(db, tenantId, installId, now = Date.now()) {
  return (await addonState(db, tenantId, installId, now)).addons;
}

// "Use it in both apps": moves what this install bought to the account it is signed in to, with the time that is left.
// Each grant is claimed first (ended on the install), so pressing twice or on two PCs moves it once; its paid Payments
// follow, so a later refund takes the term off the account. Given (complimentary) grants stay on their install.
// -> { status, body }: 200 { ok, moved: [{ addonKey, currentPeriodEnd }] } ([] = nothing left to move), 409 sign_in_required.
async function moveToAccount(db, tenantId, installId, now = Date.now()) {
  const customerId = await signedInCustomerId(db, tenantId, installId, now);
  if (!customerId) return { status: 409, body: { error: 'sign_in_required', message: 'Sign in to your SoftGlaze account first.' } };
  const owner = accountGrantId(customerId);
  const run = () => db.$transaction(async (tx) => {
    const moved = [];
    const rows = (await tx.addonGrant.findMany({ where: { tenantId, installId: String(installId), status: 'active' } }))
      .filter((g) => !isComplimentary(g) && new Date(g.currentPeriodEnd).getTime() > now);
    for (const g of rows) {
      const won = await tx.addonGrant.updateMany({ where: { id: g.id, status: 'active', currentPeriodEnd: g.currentPeriodEnd }, data: { status: 'canceled', currentPeriodEnd: new Date(now) } });
      if (won.count !== 1) throw Object.assign(new Error('grant changed'), { code: 'GRANT_CHANGED' });
      const left = new Date(g.currentPeriodEnd).getTime() - now;
      const cur = (await tx.addonGrant.findMany({ where: { tenantId, installId: owner, addonKey: g.addonKey } })).find((x) => !isComplimentary(x));
      const curEnd = cur && cur.status === 'active' ? new Date(cur.currentPeriodEnd).getTime() : 0;
      const currentPeriodEnd = new Date(Math.max(curEnd, now) + left);
      if (cur) {
        const same = await tx.addonGrant.updateMany({ where: { id: cur.id, currentPeriodEnd: cur.currentPeriodEnd }, data: { status: 'active', currentPeriodEnd } });
        if (same.count !== 1) throw Object.assign(new Error('grant changed'), { code: 'GRANT_CHANGED' });
      } else {
        await tx.addonGrant.create({ data: { id: newGrantId(tenantId, owner, g.addonKey, false), tenantId, installId: owner, addonKey: g.addonKey, kind: g.kind, maxAccounts: g.maxAccounts, ...(g.platforms == null ? {} : { platforms: g.platforms }), status: 'active', currentPeriodEnd, providerRef: g.providerRef } });
      }
      await tx.payment.updateMany({ where: { tenantId, installId: String(installId), method: ADDON_METHOD, plan: g.addonKey, status: 'paid' }, data: { installId: owner, customerId } });
      moved.push({ addonKey: g.addonKey, currentPeriodEnd });
    }
    return moved;
  });
  // Changed at the same moment (a second press, a payment coming in): read again and decide again.
  return { status: 200, body: { ok: true, moved: await retryOnConflict(run) } };
}

// A grant as the admin sees it. owner: 'account' (every signed-in PC) or 'install'.
const publicGrant = (g) => ({
  id: g.id, installId: g.installId, owner: isAccountOwner(g.installId) ? 'account' : 'install', addonKey: g.addonKey, kind: g.kind, maxAccounts: g.maxAccounts == null ? null : g.maxAccounts, platforms: cleanPlatforms(g.platforms),
  status: g.status, currentPeriodEnd: g.currentPeriodEnd, complimentary: isComplimentary(g),
  note: isComplimentary(g) ? String(g.providerRef).slice(6) : null, createdAt: g.createdAt, updatedAt: g.updatedAt
});

// ---- The free trial ------------------------------------------------------------------------------------------------
// The end (ms) of the install's running trial, or null. The same row /v1/license leases the trial from.
async function runningTrialEnd(db, tenantId, installId, now = Date.now()) {
  if (!installId || !db.trial) return null;
  const trial = await db.trial.findFirst({ where: { tenantId, installId: String(installId) }, orderBy: { startedAt: 'desc' } });
  const end = trial ? new Date(trial.endsAt).getTime() : 0;
  return end > now ? end : null;
}

// Adds the trial to a lease claim. A bought (or given) platform always wins: it is never marked as trial, and never ends
// before what was paid for. A platform only the trial covers carries `trial: true` and ends with the trial; the entry is
// marked too when nothing else is in it. Apps that do not know the marks ignore them.
// appVersion: platforms this app is too old for (appGate.js) stay out of its trial.
function withTrial(addons, trialEndMs, now = Date.now(), { appVersion } = {}) {
  if (!trialEndMs || trialEndMs <= now) return addons;
  const end = Math.floor(trialEndMs / 1000);
  const inTrial = (id) => TRIAL_PLATFORMS.includes(id) && appSupports(id, appVersion);
  const paid = addons.find((a) => a.key === 'social');
  const have = new Map((paid ? paid.platforms : []).map((p) => [p.id, p]));
  const platforms = PLATFORMS.filter((id) => have.has(id) || inTrial(id)).map((id) => {
    const p = have.get(id);
    if (!p) return { id, exp: end, trial: true };
    return inTrial(id) ? { ...p, exp: Math.max(p.exp, end) } : p;
  });
  const entry = { key: 'social', maxAccounts: null, exp: Math.max(...platforms.map((p) => p.exp)), platforms, ...(paid ? {} : { trial: true }) };
  return [...addons.filter((a) => a.key !== 'social'), entry];
}

// Does the install hold this platform right now? (relay checks; the app checks the same claim.)
async function hasPlatform(db, tenantId, installId, platform, now = Date.now()) {
  const entry = (await leaseAddons(db, tenantId, installId, now)).find((a) => a.key === 'social');
  return Boolean(entry && (!platform || entry.platforms.some((p) => p.id === platform)));
}

module.exports = { ACCOUNT_GRANT_PREFIX, MAX_ACCOUNT_PCS, SOCIAL_APP, SOCIAL_APP_PLATFORMS, accountGrantId, signedInCustomerId, accountPcs, addonState, moveToAccount, publicGrant, sellsInSocialApp, isRevoked,
  KINDS, INTERVALS, ADDON_METHOD, PLATFORMS, DEFAULT_ADDONS, cleanPlatforms, hasPlatform, ensureAddons, publicAddon, getPublicAddons, invalidatePublicAddons, validateAddon,
  asCheckoutPlan, isPurchasableAddon, paidLicenceFor, grantAddonTerm, revokeAddonPayment, leaseAddons,
  TRIAL_PLATFORMS, runningTrialEnd, withTrial
};
