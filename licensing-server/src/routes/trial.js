'use strict';
// POST /v1/trial/start { tenantId, installId, installSecret, machineHash, email, appVersion?, channel?, socialTrial? }
//   socialTrial: true (app 1.1.0+): the lease and the answer also carry the Social Publisher add-on for the trial
//   (addons, as in routes/license.js; platforms covered only by the trial are marked trial: true and end with it).
//   -> 200 { lease, exp, tier: 'enterprise', type: 'trial', trialEndsAt, currentPeriodEnd }
//      (the same signed lease format as /v1/license; asking again during the trial returns it again)
//   -> 409 { error: 'trial_used', reason: 'machine' | 'email' | 'network' }
//   other errors: 400 invalid_email, 403 email_not_verified, 409 already_licensed,
//                 + the install / machine errors in installRequest.js
const express = require('express');
const prisma = require('../db');
const asyncHandler = require('../middleware/asyncHandler');
const { installRequest } = require('./installRequest');
const { startTrial } = require('../trials/ledger');

const router = express.Router();

router.post('/start', asyncHandler(async (req, res) => {
  const ctx = await installRequest(req, res, { requireMachine: true });
  if (!ctx) return;
  const { email, socialTrial, appVersion } = req.body || {};
  const { status, body } = await startTrial(prisma, ctx.tenant, ctx.install, { email, socialTrial: socialTrial === true, appVersion }, {
    ipHash: ctx.ipHash, ipCounts: ctx.ipCounts, settings: ctx.settings
  });
  res.status(status).json(body);
}));

module.exports = router;
