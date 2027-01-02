'use strict';
// GET /v1/addons/public?tenantId=...[&kind=social][&appVersion=1.1.1] (no auth) -> the active add-on offers, by sortOrder then price:
// [{ key, kind, name, maxAccounts (null = unlimited), amount, amountDecimal, currency, interval, months }]
// appVersion: YouTube is offered only to apps that can use it (addons/appGate.js); without it, it is left out.
// amount is in minor units (cents): 1900 = US$19.00. Same conventions as GET /v1/plans/public: CORS open, cached
// 60 s in the server and for browsers/CDNs. Prices are admin data (PATCH /v1/admin/addons/:key); the app never
// hard-codes them. Buy one with POST /v1/checkout { tenantId, addonKey, installId, provider }.
//
// POST /v1/addons/move { tenantId, installId, installSecret, machineHash } -> { ok, moved: [{ addonKey, currentPeriodEnd }] }
// "Use it in both apps": what this install bought goes to the account it is signed in to. Safe to repeat (moved: []).
// 401 bad install/secret, 400 machine_required, 403 machine_mismatch, 409 sign_in_required.
const express = require('express');
const prisma = require('../db');
const asyncHandler = require('../middleware/asyncHandler');
const { getPublicAddons, moveToAccount } = require('../addons/service');
const { offersFor } = require('../addons/appGate');
const { authenticateInstall } = require('../installAuth');
const { checkMachine } = require('../machineBinding');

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
  const items = offersFor(await getPublicAddons(prisma, tenant.id, Date.now()), req.query.appVersion);
  res.json(kind ? items.filter((a) => a.kind === kind) : items);
}));

router.post('/move', asyncHandler(async (req, res) => {
  const { tenantId, installId, installSecret, machineHash } = req.body || {};
  if (!tenantId || !installId || !installSecret) return res.status(400).json({ error: 'bad_request', message: 'tenantId, installId and installSecret are required.' });
  const tenant = await prisma.tenant.findUnique({ where: { id: String(tenantId) } });
  if (!tenant || tenant.status !== 'active') return res.status(404).json({ error: 'unknown_tenant', message: 'Unknown tenant.' });
  const install = await authenticateInstall(prisma, tenant, { installId, installSecret });
  if (!install) return res.status(401).json({ error: 'invalid_install', message: 'Unknown install or wrong install secret.' });
  const bound = await checkMachine(prisma, install, machineHash);
  if (!bound.ok) return res.status(bound.status).json({ error: bound.error });
  const { status, body } = await moveToAccount(prisma, tenant.id, install.id);
  res.status(status).json(body);
}));

module.exports = router;
