'use strict';
// One-off: fill empty Customer.country from stored sign-up countries (and, with --stripe, from the billing
// country of each customer's newest paid Stripe checkout). Dry run unless --apply. Idempotent; never overwrites.
//   node scripts/backfill-country.js <tenantId> [--apply] [--stripe]
const path = require('node:path');

process.chdir(path.join(__dirname, '..'));
require('../src/env');
const prisma = require('../src/db');
const { backfillCountries } = require('../src/customers/countryBackfill');

(async () => {
  const [tenantId, ...flags] = process.argv.slice(2);
  if (!tenantId) throw new Error('usage: node scripts/backfill-country.js <tenantId> [--apply] [--stripe]');
  let stripe = null;
  if (flags.includes('--stripe')) {
    const { openJson } = require('../src/crypto/secrets');
    const stripeProvider = require('../src/providers/stripe');
    const cfg = await prisma.tenantPaymentConfig.findUnique({ where: { tenantId_provider: { tenantId, provider: 'stripe' } } });
    if (!cfg) throw new Error('no Stripe config for this tenant');
    const secretKey = openJson(cfg.secretsSealed).secretKey;
    stripe = { fetchSession: (sessionId) => stripeProvider.retrieveSession({ secretKey, sessionId }) };
  }
  console.log(JSON.stringify(await backfillCountries(prisma, tenantId, { dryRun: !flags.includes('--apply'), stripe })));
})().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
