'use strict';
// POST /v1/checkout/feedback { reason, text?, email?, plan?, sessionRef?, lang, tenantId? } -> 201 { ok: true }
// The website's exit survey after a cancelled checkout. No auth. CORS: the website's and the web app's origins only
// (src/util/siteCors.js). Rate limits: 10 a minute per IP (in memory) and 10 an hour per hashed IP (stored).
// 400 invalid { errors } | 429 rate_limited | 503 when the tenant is not set up. Mounted before /v1/checkout.
const express = require('express');
const prisma = require('../db');
const asyncHandler = require('../middleware/asyncHandler');
const { rateLimit } = require('../middleware/rateLimit');
const { accountTenant } = require('../auth/accountApi');
const { ipHashOf } = require('./authHttp');
const { siteCors } = require('../util/siteCors');
const { validateFeedback, storeFeedback } = require('../checkoutFeedback');

const router = express.Router();
const limiter = rateLimit({ windowMs: 60000, max: Number(process.env.CHECKOUT_FEEDBACK_RATE_PER_MIN) || 10 });

router.options('/', (req, res) => { siteCors(req, res, 'POST, OPTIONS'); res.status(204).end(); });

router.post('/', limiter, express.json({ limit: '8kb' }), asyncHandler(async (req, res) => {
  siteCors(req, res, 'POST, OPTIONS');
  res.set('Cache-Control', 'no-store');
  const v = validateFeedback(req.body);
  if (v.errors) return res.status(400).json({ error: 'invalid', message: 'Please check the answer and try again.', errors: v.errors });
  let tenant = null;
  const given = req.body && req.body.tenantId;
  if (typeof given === 'string' && given && given.length <= 64) {
    const t = await prisma.tenant.findUnique({ where: { id: given } });
    if (t && t.status === 'active') tenant = t;
  }
  if (!tenant) tenant = await accountTenant(prisma);
  if (!tenant) return res.status(503).json({ error: 'server', message: 'Feedback is not set up on the server.' });
  const r = await storeFeedback(prisma, tenant.id, v.value, ipHashOf(req));
  if (!r.ok) return res.status(429).json({ error: 'rate_limited', message: 'Too many answers from this network. Please write to support@softglaze.com instead.' });
  res.status(201).json({ ok: true });
}));

module.exports = router;
