'use strict';
// /v1/admin/addons: the add-on catalogue (Social Publisher tiers). List, read, create, change price / name / limits,
// enable or disable. A change reaches GET /v1/addons/public at once. Existing grants keep what was paid for
// (maxAccounts and platforms are copied into the grant at purchase).
const express = require('express');
const prisma = require('../../db');
const asyncHandler = require('../../middleware/asyncHandler');
const { fail, invalid, notFound } = require('../http');
const { audit } = require('../audit');
const { validateAddon, invalidatePublicAddons, grantAddonTerm, cleanPlatforms, accountGrantId } = require('../../addons/service');

const router = express.Router();
const where = (req, key) => ({ tenantId_key: { tenantId: req.tenant.id, key } });
const sorted = (rows) => rows.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.amount - b.amount);

router.get('/', asyncHandler(async (req, res) => {
  res.json({ items: sorted(await prisma.addon.findMany({ where: { tenantId: req.tenant.id } })) });
}));

// ---- Complimentary grants: give an install an add-on without a payment (staff, testers, partners) ----
// POST   /grants { installId, addonKey (any add-on key, e.g. social-tiktok or social-bundle), months (1-120), note? } -> 201 { grant }; the term stacks on a live grant of the same add-on
// POST   /grants { customerId, addonKey, months, note? }       -> an ACCOUNT add-on: on every PC signed in to that account
// GET    /grants?installId=<id> | ?customerId=<id>             -> { items: [grant] } (newest first)
// DELETE /grants/:id                                            -> { grant } (ended now; the lease drops it at its next renewal)
// Must come before /:key. providerRef = "admin:<note>" marks it as complimentary (payments set a payment reference).
const publicGrant = (g) => ({
  id: g.id, installId: g.installId, addonKey: g.addonKey, kind: g.kind, maxAccounts: g.maxAccounts == null ? null : g.maxAccounts, platforms: cleanPlatforms(g.platforms),
  status: g.status, currentPeriodEnd: g.currentPeriodEnd, complimentary: String(g.providerRef || '').startsWith('admin:'),
  note: String(g.providerRef || '').startsWith('admin:') ? String(g.providerRef).slice(6) : null, createdAt: g.createdAt, updatedAt: g.updatedAt
});

router.post('/grants', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const errors = {};
  // customerId instead of installId: an account add-on, on every PC signed in to that account (addons/service.js).
  const byAccount = typeof b.customerId === 'string' && b.customerId.trim() && b.installId === undefined;
  if (!byAccount && (typeof b.installId !== 'string' || !b.installId.trim() || b.installId.length > 64)) errors.installId = 'required, an install id (or customerId for an account add-on)';
  if (byAccount && b.customerId.length > 64) errors.customerId = 'a customer id';
  if (typeof b.addonKey !== 'string' || !b.addonKey) errors.addonKey = 'required, an add-on key';
  if (!Number.isInteger(b.months) || b.months < 1 || b.months > 120) errors.months = 'integer 1-120';
  if (b.note !== undefined && b.note !== null && (typeof b.note !== 'string' || b.note.length > 120)) errors.note = 'string, at most 120 characters';
  if (Object.keys(errors).length) return invalid(res, errors);
  let ownerId;
  if (byAccount) {
    const customer = await prisma.customer.findUnique({ where: { id: b.customerId.trim() } });
    if (!customer || customer.tenantId !== req.tenant.id) return notFound(res, 'Customer');
    ownerId = accountGrantId(customer.id);
  } else {
    const install = await prisma.install.findUnique({ where: { id: b.installId.trim() } });
    if (!install || install.tenantId !== req.tenant.id) return notFound(res, 'Install');
    ownerId = install.id;
  }
  const addon = await prisma.addon.findUnique({ where: where(req, b.addonKey) });
  if (!addon) return notFound(res, 'Add-on');
  const note = typeof b.note === 'string' ? b.note.trim() : '';
  const grant = await grantAddonTerm(req.tenant.id, { installId: ownerId, addon: { ...addon, months: b.months }, providerRef: `admin:${note}` }, prisma);
  await audit(prisma, req, 'addon.grant', { targetType: 'addon_grant', targetId: grant.id, detail: { installId: ownerId, addonKey: addon.key, months: b.months, note } });
  res.status(201).json({ grant: publicGrant(grant) });
}));

router.get('/grants', asyncHandler(async (req, res) => {
  const installId = typeof req.query.customerId === 'string' && req.query.customerId.trim() ? accountGrantId(req.query.customerId.trim()) : (typeof req.query.installId === 'string' ? req.query.installId.trim() : '');
  if (!installId || installId.length > 64) return invalid(res, { installId: 'required' });
  const rows = await prisma.addonGrant.findMany({ where: { tenantId: req.tenant.id, installId } });
  rows.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json({ items: rows.map(publicGrant) });
}));

router.delete('/grants/:id', asyncHandler(async (req, res) => {
  const g = await prisma.addonGrant.findUnique({ where: { id: String(req.params.id) } });
  if (!g || g.tenantId !== req.tenant.id) return notFound(res, 'Grant');
  const grant = await prisma.addonGrant.update({ where: { id: g.id }, data: { status: 'canceled', currentPeriodEnd: new Date() } });
  await audit(prisma, req, 'addon.grant.revoke', { targetType: 'addon_grant', targetId: g.id, detail: { installId: g.installId, addonKey: g.addonKey } });
  res.json({ grant: publicGrant(grant) });
}));

router.get('/:key', asyncHandler(async (req, res) => {
  const a = await prisma.addon.findUnique({ where: where(req, req.params.key) });
  if (!a) return notFound(res, 'Add-on');
  res.json({ addon: a });
}));

// POST { key, name, amount, kind?, maxAccounts?, currency?, interval?, months?, active?, sortOrder?, description? }
router.post('/', asyncHandler(async (req, res) => {
  const { data, errors } = validateAddon(req.body || {}, { partial: false });
  if (errors) return invalid(res, errors);
  if (await prisma.addon.findUnique({ where: where(req, data.key) })) return fail(res, 409, 'addon_exists', 'An add-on with this key exists; change it with PATCH.');
  const addon = await prisma.addon.create({ data: { tenantId: req.tenant.id, ...data } });
  invalidatePublicAddons(req.tenant.id);
  await audit(prisma, req, 'addon.create', { targetType: 'addon', targetId: addon.key, detail: { ...data } });
  res.status(201).json({ addon });
}));

// PATCH /:key with any field above except key (price in cents: { amount: 2500 }; { active: false } hides it).
router.patch('/:key', asyncHandler(async (req, res) => {
  const before = await prisma.addon.findUnique({ where: where(req, req.params.key) });
  if (!before) return notFound(res, 'Add-on');
  const body = { ...(req.body || {}) };
  delete body.key;
  const { data, errors } = validateAddon(body, { partial: true });
  if (errors) return invalid(res, errors);
  const changed = Object.keys(data).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(data[k]));
  if (!changed.length) return res.json({ addon: before, changed: [] });
  const addon = await prisma.addon.update({ where: { id: before.id }, data });
  invalidatePublicAddons(req.tenant.id);
  const diff = {};
  for (const k of changed) diff[k] = { from: before[k], to: data[k] };
  await audit(prisma, req, 'addon.update', { targetType: 'addon', targetId: before.key, detail: diff });
  res.json({ addon, changed });
}));

module.exports = router;
