'use strict';
// /v1/admin/addons: the add-on catalogue (Social Publisher tiers). List, read, create, change price / name / limits,
// enable or disable. A change reaches GET /v1/addons/public at once. Existing grants keep what was paid for
// (maxAccounts is copied into the grant at purchase).
const express = require('express');
const prisma = require('../../db');
const asyncHandler = require('../../middleware/asyncHandler');
const { fail, invalid, notFound } = require('../http');
const { audit } = require('../audit');
const { validateAddon, invalidatePublicAddons } = require('../../addons/service');

const router = express.Router();
const where = (req, key) => ({ tenantId_key: { tenantId: req.tenant.id, key } });
const sorted = (rows) => rows.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.amount - b.amount);

router.get('/', asyncHandler(async (req, res) => {
  res.json({ items: sorted(await prisma.addon.findMany({ where: { tenantId: req.tenant.id } })) });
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
