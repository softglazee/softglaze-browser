'use strict';
process.env.MASTER_KEY = require('node:crypto').randomBytes(32).toString('base64');
process.env.DATABASE_URL = 'postgresql://test';

const test = require('node:test');
const assert = require('node:assert');
const { seatsUnlimited } = require('../src/plans/entitlement');

const DAY = 86400000;
const now = Date.now();
const lifetimePlan = { key: 'enterprise-lifetime', tier: 'enterprise', interval: 'once', months: 1200 };
const db = (plans) => ({ plan: { findUnique: async ({ where }) => plans[where.tenantId_key.key] || null } });
const lic = (o) => ({ status: 'active', tier: 'enterprise', plan: null, currentPeriodEnd: new Date(now + 100 * 365 * DAY), ...o });

test('Enterprise Lifetime has unlimited seats: by plan key, by a redeemed code or admin grant (no plan, 100-year term)', async () => {
  assert.strictEqual(await seatsUnlimited(db({ 'enterprise-lifetime': lifetimePlan }), 't', lic({ plan: 'enterprise-lifetime' }), now), true);
  assert.strictEqual(await seatsUnlimited(db({}), 't', lic({}), now), true);
});

test('monthly and yearly Enterprise, Pro Lifetime, lapsed and missing licences keep their limits', async () => {
  const d = db({ 'enterprise-yearly': { key: 'enterprise-yearly', tier: 'enterprise', interval: 'year', months: 12 } });
  assert.strictEqual(await seatsUnlimited(d, 't', lic({ plan: 'enterprise-yearly', currentPeriodEnd: new Date(now + 200 * DAY) }), now), false);
  assert.strictEqual(await seatsUnlimited(d, 't', lic({ currentPeriodEnd: new Date(now + 30 * DAY) }), now), false);
  assert.strictEqual(await seatsUnlimited(d, 't', lic({ tier: 'pro' }), now), false);
  assert.strictEqual(await seatsUnlimited(d, 't', lic({ status: 'canceled' }), now), false);
  assert.strictEqual(await seatsUnlimited(d, 't', lic({ currentPeriodEnd: new Date(now - DAY) }), now), false);
  assert.strictEqual(await seatsUnlimited(d, 't', null, now), false);
});
