'use strict';
// Rate limits and CORS of the affiliate endpoints (their own process, so the limits can be small).
process.env.AFF_CLICK_RATE_PER_MIN = '5';
process.env.AFF_APPLY_RATE_PER_HOUR = '3';
process.env.AFF_READ_RATE_PER_MIN = '4';
const H = require('./helpers/harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSession } = require('../src/auth/sessions');

const T = 'tenant1';
const db = H.db;

test.before(async () => { await H.start(); await H.seedTenant(T); process.env.ACCOUNT_TENANT_ID = T; });
test.after(() => H.stop());

test('click and download are limited per address; the program read has its own limit', async () => {
  const aff = await db.customer.create({ data: { tenantId: T, email: 'lim.aff@example.com', emailKey: 'lim.aff@example.com', emailVerifiedAt: new Date() } });
  await db.affiliateAccount.create({ data: { tenantId: T, customerId: aff.id, code: 'limaff', status: 'approved' } });
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await H.call('POST', '/v1/aff/click', { body: { code: 'limaff' } })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429]);
  const r = await H.call('POST', '/v1/aff/download', { body: { code: 'limaff' } });
  assert.equal(r.status, 429, 'click and download share one limiter');
  const p = [];
  for (let i = 0; i < 5; i++) p.push((await H.call('GET', '/v1/aff/program')).status);
  assert.deepEqual(p, [200, 200, 200, 200, 429]);
});

test('applying is limited per address per hour', async () => {
  const mk = async (n) => {
    const customer = await db.customer.create({ data: { tenantId: T, email: `lim${n}@example.com`, emailKey: `lim${n}@example.com`, emailVerifiedAt: new Date() } });
    return (await createSession(db, { tenantId: T, customer, provider: 'email', kind: 'web' })).token;
  };
  const statuses = [];
  for (let i = 0; i < 5; i++) {
    const token = await mk(i);
    statuses.push((await H.call('POST', '/v1/account/affiliate/apply', { body: { howPromote: 'Reviews and tutorials', agreeTerms: true }, headers: { authorization: `Bearer ${token}` } })).status);
  }
  assert.deepEqual(statuses, [201, 201, 201, 429, 429]);
});

test('every affiliate account route needs a signed-in session', async () => {
  for (const [m, u] of [['GET', '/affiliate'], ['POST', '/affiliate/apply'], ['GET', '/affiliate/referrals'], ['GET', '/affiliate/commissions'], ['GET', '/affiliate/payouts'],
    ['PUT', '/affiliate/payout-method'], ['POST', '/affiliate/payout-request'], ['GET', '/affiliate/statement.csv']]) {
    const r = await H.call(m, `/v1/account${u}`, { body: m === 'GET' ? undefined : {} });
    assert.ok([401, 429].includes(r.status), `${m} ${u} -> ${r.status}`);
    if (r.status === 429) continue;
    assert.equal(r.json.error, 'session_invalid');
  }
});

test('the admin routes refuse a missing, wrong or website-scope-less key', async () => {
  for (const u of ['/affiliates', '/affiliates/overview', '/affiliates/payouts', '/affiliates/commissions', '/affiliates/flags']) {
    assert.equal((await H.call('GET', `/v1/admin${u}`)).status, 401, u);
    assert.equal((await H.call('GET', `/v1/admin${u}`, { headers: { authorization: 'Bearer sgls_wrong' } })).status, 401, u);
  }
  const { sha256Hex } = require('../src/crypto/keys');
  await db.adminKey.create({ data: { tenantId: T, label: 'readonly', keyHash: sha256Hex('sgla_no_admin_scope'), scopes: ['metrics'] } });
  assert.equal((await H.call('GET', '/v1/admin/affiliates', { headers: { authorization: 'Bearer sgla_no_admin_scope' } })).status, 403);
});
