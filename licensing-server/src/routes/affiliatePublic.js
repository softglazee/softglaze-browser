'use strict';
// Public affiliate endpoints for the website (browser.softglaze.com). No auth, CORS open (no cookies are used),
// per-IP rate limits. The tenant is the account tenant (ACCOUNT_TENANT_ID, or the only active tenant); a
// `tenantId` in the body or query is accepted too.
//   GET  /v1/aff/program              -> { enabled, rate, rateBps, sourceLicenceFlat, sourceLicenceFlatCents, cookieDays, holdDays,
//                                         minPayout, minPayoutCents, payoutMethods, currency }
//   POST /v1/aff/click    { code, page?, referrer? } -> { ok: true, clickId } | 404 unknown_code
//   POST /v1/aff/download { code, clickId? }         -> { ok: true }          | 404 unknown_code
// code may also be the cookie value "code.clickId". An unapproved or unknown code is a plain 404: the website
// then just does not set the cookie.
const express = require('express');
const prisma = require('../db');
const asyncHandler = require('../middleware/asyncHandler');
const { rateLimit } = require('../middleware/rateLimit');
const { accountTenant } = require('../auth/accountApi');
const { ipHashOf } = require('./authHttp');
const attribution = require('../affiliate/attribution');
const { programBody } = require('../affiliate/account');
const { parseRef } = require('../affiliate/core');

const router = express.Router();
const clickLimiter = rateLimit({ windowMs: 60000, max: Number(process.env.AFF_CLICK_RATE_PER_MIN) || 60 });
const readLimiter = rateLimit({ windowMs: 60000, max: Number(process.env.AFF_READ_RATE_PER_MIN) || 120 });

router.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  res.set('Access-Control-Max-Age', '600');
  if (req.method === 'OPTIONS') return res.status(204).end();
  res.set('Cache-Control', 'no-store');
  next();
});

async function tenantOf(raw, res) {
  if (typeof raw === 'string' && raw && raw.length <= 64) {
    const t = await prisma.tenant.findUnique({ where: { id: raw } });
    if (t && t.status === 'active') return t;
  }
  const t = await accountTenant(prisma);
  if (!t) { res.status(503).json({ error: 'server', message: 'The affiliate program is not set up on the server.' }); return null; }
  return t;
}

router.get('/program', readLimiter, asyncHandler(async (req, res) => {
  const tenant = await tenantOf(req.query.tenantId, res);
  if (!tenant) return;
  res.set('Cache-Control', 'public, max-age=300');
  res.json(await programBody(prisma, tenant.id));
}));

function badCode(res) { return res.status(404).json({ error: 'unknown_code', message: 'Unknown affiliate code.' }); }

router.post('/click', clickLimiter, asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (typeof b.code !== 'string' || !parseRef(b.code)) return badCode(res);
  const tenant = await tenantOf(b.tenantId, res);
  if (!tenant) return;
  const r = await attribution.recordClick(prisma, tenant.id, { code: b.code, page: b.page, referrer: b.referrer, ipHash: ipHashOf(req), ua: req.get('user-agent') });
  if (!r.ok) return badCode(res);
  res.json({ ok: true, clickId: r.clickId });
}));

router.post('/download', clickLimiter, asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (typeof b.code !== 'string' || !parseRef(b.code)) return badCode(res);
  const tenant = await tenantOf(b.tenantId, res);
  if (!tenant) return;
  const r = await attribution.recordDownload(prisma, tenant.id, { code: b.code, clickId: b.clickId || (parseRef(b.code) || {}).clickId, ipHash: ipHashOf(req) });
  if (!r.ok) return badCode(res);
  res.json({ ok: true });
}));

module.exports = router;
