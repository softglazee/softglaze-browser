'use strict';
// GET /v1/addons/public?tenantId=...[&kind=social] (no auth) -> the active add-on offers, by sortOrder then price:
// [{ key, kind, name, maxAccounts (null = unlimited), amount, amountDecimal, currency, interval, months }]
// amount is in minor units (cents): 1900 = US$19.00. Same conventions as GET /v1/plans/public: CORS open, cached
// 60 s in the server and for browsers/CDNs. Prices are admin data (PATCH /v1/admin/addons/:key); the app never
// hard-codes them. Buy one with POST /v1/checkout { tenantId, addonKey, installId, provider }.
const express = require('express');
const prisma = require('../db');
const asyncHandler = require('../middleware/asyncHandler');
const { getPublicAddons } = require('../addons/service');

const router = express.Router();

router.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

router.get('/public', asyncHandler(async (req, res) => {
  const tenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId : '';
  if (!tenantId || tenantId.length > 64) return res.status(400).json({ error: 'bad_request', message: 'tenantId is required.' });
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant || tenant.status !== 'active') return res.status(404).json({ error: 'unknown_tenant', message: 'Unknown tenant.' });
  res.set('Cache-Control', 'public, max-age=60');
  const kind = typeof req.query.kind === 'string' ? req.query.kind.trim().toLowerCase() : '';
  const items = await getPublicAddons(prisma, tenant.id, Date.now());
  res.json(kind ? items.filter((a) => a.kind === kind) : items);
}));

module.exports = router;
