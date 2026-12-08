'use strict';
// Holiday Sale 2026: Enterprise Lifetime has unlimited team members (monthly and yearly Enterprise stay at 25).
// Data side of the change: the plan row's description and its advertised seat limit. The enforcement is the signed
// lease claim unlimitedSeats (src/lease.js, src/plans/entitlement.js seatsUnlimited) read by app 1.0.32 and newer.
//
//   node scripts/enterprise-lifetime-unlimited-seats.js            DRY RUN: prints what would change, writes nothing
//   APPLY=1 node scripts/enterprise-lifetime-unlimited-seats.js    takes a mysqldump backup (scripts/db-backup.js), then updates
//   APPLY=1 REVERT=1 node scripts/...                              puts back the "25 seats" description and limits null
//   TENANT_ID=<id>                                                 only when the database has more than one tenant
// Idempotent: a second run finds nothing to change. Never prints secrets (only the plan fields below).
const path = require('node:path');
const { spawnSync } = require('node:child_process');

process.chdir(path.join(__dirname, '..'));
require('../src/env');
const { PrismaClient } = require('@prisma/client');

const KEY = 'enterprise-lifetime';
const UNLIMITED_SEATS = 10000; // the largest value the plan validator accepts (src/plans/service.js); the app reads the lease claim, not this
const NEW = { description: 'Enterprise with unlimited team members for the life of the product, one payment.', limits: { seats: UNLIMITED_SEATS } };
const OLD = { description: 'Enterprise (25 seats) for the life of the product, one payment.', limits: null };

(async () => {
  const apply = process.env.APPLY === '1';
  const revert = process.env.REVERT === '1';
  const want = revert ? OLD : NEW;
  const prisma = new PrismaClient();
  try {
    const tenants = process.env.TENANT_ID ? [{ id: process.env.TENANT_ID }] : await prisma.tenant.findMany({ select: { id: true } });
    if (tenants.length !== 1) throw new Error(`expected exactly one tenant, found ${tenants.length}: set TENANT_ID`);
    const tenantId = tenants[0].id;
    const plan = await prisma.plan.findUnique({ where: { tenantId_key: { tenantId, key: KEY } } });
    if (!plan) throw new Error(`plan ${KEY} not found`);
    const same = plan.description === want.description && JSON.stringify(plan.limits) === JSON.stringify(want.limits);
    console.log(`${apply ? 'APPLY' : 'DRY RUN'}${revert ? ' (REVERT)' : ''}: plan ${KEY} (tier ${plan.tier}, amount ${plan.amount}, months ${plan.months})`);
    console.log('  now   :', JSON.stringify({ description: plan.description, limits: plan.limits }));
    console.log('  after :', JSON.stringify(want));
    if (same) { console.log('Nothing to change.'); return; }
    if (!apply) { console.log('Dry run only. Re-run with APPLY=1 to write (a backup is taken first).'); return; }
    const b = spawnSync(process.execPath, [path.join(__dirname, 'db-backup.js')], { stdio: 'inherit' });
    if (b.status !== 0) throw new Error('backup failed, nothing changed');
    await prisma.plan.update({ where: { id: plan.id }, data: { description: want.description, limits: want.limits === null ? require('@prisma/client').Prisma.DbNull : want.limits } });
    console.log('Updated. The public plan list refreshes within 60 seconds.');
  } finally { await prisma.$disconnect(); }
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
