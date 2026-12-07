'use strict';
// The signed-in account, for the web app and the phone app (Authorization: Bearer <web access token or phone
// token>). Mounted at /v1/account next to the desktop's install-authenticated /v1/account/verify/*; only the
// paths below are handled here. CORS: the origins in WEB_APP_ORIGINS.
//
//   GET  /v1/account/me                      -> { account: { id, email, name, tier, status, plan, lifetime, planEndsAt }, methods }
//   GET  /v1/account/sessions                -> { sessions: [{ id, kind, provider, client, device, userAgent,
//                                                createdAt, lastUsedAt, expiresAt, current, live }] }
//   POST /v1/account/sessions/:id/revoke     -> { ok, revoked } | 404 not_found
//   POST /v1/account/sign-out-all            -> { ok, revoked }: desktop, phone and web, this session included
//   POST /v1/account/delete-request { reason? } -> 202 { ok, requested, alreadyRequestedToday }
//   POST /v1/account/checkout { planKey }    -> { url, ref }: Stripe checkout for a plan ON THIS ACCOUNT (src/accountCheckout.js);
//                                                errors 400 unknown_plan, 409 lifetime_active | already_subscribed | sale_*, 503 card_unavailable
//   GET  /v1/account/licence                 -> { tier, plan, free, lifetime, planEndsAt, status, paidUntil, trialEndsAt, complimentaryUntil, seats,
//                                                phonesAllowed, phonesUsed, licences: [...] }
//   GET  /v1/account/affiliate               -> the affiliate dashboard summary; PUT .../affiliate/payout-method, POST .../affiliate/apply |
//        payout-request, GET .../affiliate/referrals | commissions | payouts | statement.csv (src/affiliate/account.js, docs/AFFILIATE-API.md)
// 401 session_invalid when the token is unknown, ended or (web) past its 15 minutes: refresh, then retry.
const express = require('express');
const prisma = require('../db');
const asyncHandler = require('../middleware/asyncHandler');
const { rateLimit } = require('../middleware/rateLimit');
const { getSettings } = require('../settings');
const { bearerSession, bearerOf } = require('../auth/sessions');
const api = require('../auth/accountApi');
const { webCors } = require('./authHttp');
const { startAccountCheckout } = require('../accountCheckout');
const affiliate = require('../affiliate/account');

const router = express.Router();
const PATHS = ['/me', '/sessions', '/sessions/:id/revoke', '/sign-out-all', '/delete-request', '/licence', '/checkout', '/affiliate', '/affiliate/*'];
const limiter = rateLimit({ windowMs: 60000, max: Number(process.env.ACCOUNT_API_RATE_PER_MIN) || 120 });
router.use(PATHS, webCors('GET, POST, PUT, OPTIONS'), limiter);
// An application is a rare event: a tighter per-address limit than the general account one.
const applyLimiter = rateLimit({ windowMs: 3600000, max: Number(process.env.AFF_APPLY_RATE_PER_HOUR) || 10 });

function handler(fn) {
  return asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const found = await bearerSession(prisma, bearerOf(req), { kinds: ['web', 'mobile'] });
    if (!found) return res.status(401).json({ error: 'session_invalid', message: 'Sign in again.' });
    const { status, body } = await fn(found, req);
    res.status(status).json(body);
  });
}

router.get('/me', handler((found) => api.me(prisma, found)));
router.get('/sessions', handler((found) => api.listSessions(prisma, found)));
router.post('/sessions/:id/revoke', handler((found, req) => api.revoke(prisma, found, req.params.id)));
router.post('/sign-out-all', handler((found) => api.signOutAll(prisma, found)));
router.post('/delete-request', handler(async (found, req) => api.deleteRequest(prisma, found, req.body || {}, { settings: await getSettings(prisma, found.customer.tenantId) })));
router.get('/licence', handler((found) => api.licenceSummary(prisma, found)));
// Web sessions only: a phone buys nothing in this release.
router.post('/checkout', handler((found, req) => (found.session && found.session.kind === 'web'
  ? startAccountCheckout(prisma, found, req.body || {})
  : { status: 403, body: { error: 'web_only', message: 'Buy on app.softglaze.com.' } })));

// ---- affiliate program (any signed-in customer, web or phone session) ----
router.get('/affiliate', handler((found) => affiliate.summary(prisma, found)));
router.post('/affiliate/apply', applyLimiter, handler((found, req) => affiliate.apply(prisma, found, req.body || {})));
router.get('/affiliate/referrals', handler((found, req) => affiliate.referrals(prisma, found, req.query)));
router.get('/affiliate/commissions', handler((found, req) => affiliate.commissions(prisma, found, req.query)));
router.get('/affiliate/payouts', handler((found) => affiliate.listPayouts(prisma, found)));
router.put('/affiliate/payout-method', handler((found, req) => affiliate.putPayoutMethod(prisma, found, req.body || {})));
router.post('/affiliate/payout-request', handler((found, req) => affiliate.payoutRequest(prisma, found, req.body || {})));
router.get('/affiliate/statement.csv', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const found = await bearerSession(prisma, bearerOf(req), { kinds: ['web', 'mobile'] });
  if (!found) return res.status(401).json({ error: 'session_invalid', message: 'Sign in again.' });
  const r = await affiliate.statementCsv(prisma, found, req.query);
  if (!r.csv) return res.status(r.status).json(r.body);
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="${r.filename}"`).status(200).send(r.csv);
}));

module.exports = router;
