'use strict';
// Owner access to the Social Publisher relay (src/social/owner.js) and the admin add-on grants.
const h = require('./helpers/harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../src/social/platforms');
const owner = require('../src/social/owner');

const { db, call, admin } = h;
const DAY = 86400000;
const b64 = (b) => Buffer.from(b).toString('base64url');
const pkce = () => { const verifier = b64(crypto.randomBytes(32)); return { verifier, challenge: b64(crypto.createHash('sha256').update(verifier).digest()) }; };

// The owner key pair for the tests (the real private key never leaves the owner).
const ownerKeys = crypto.generateKeyPairSync('ed25519');
const otherKeys = crypto.generateKeyPairSync('ed25519');
const pub = (k) => k.publicKey.export({ type: 'spki', format: 'pem' });
const MACHINE = crypto.createHash('sha256').update('owner-machine').digest('hex');
const OTHER_MACHINE = crypto.createHash('sha256').update('another-machine').digest('hex');
// Same bytes the app signs (scripts/owner-cert.js, src/main/ownerCert.js).
function sign(keys, machineId, note = 'owner') {
  const cert = { v: 1, machineId, issuedAt: '2026-12-15T00:00:00.000Z', note };
  const payload = Buffer.from(JSON.stringify({ v: 1, machineId: cert.machineId, issuedAt: cert.issuedAt, note: cert.note }), 'utf8');
  return { ...cert, sig: crypto.sign(null, payload, keys.privateKey).toString('base64') };
}

const json = (status, body) => ({ status, json: async () => body });
P.setFetchForTests(async (url, init = {}) => {
  const u = new URL(url);
  if (u.host === 'open.tiktokapis.com' && u.pathname === '/v2/oauth/token/') {
    const body = new URLSearchParams(init.body);
    if (body.get('grant_type') === 'refresh_token') return json(200, { access_token: 'TTnew', refresh_token: 'TTrefresh2', expires_in: 7200, refresh_expires_in: 15552000, scope: 'user.info.basic,video.publish,video.list' });
    return json(200, { access_token: 'TTaccess', refresh_token: 'TTrefresh', expires_in: 7200, refresh_expires_in: 15552000, open_id: 'open-1', scope: 'user.info.basic,video.publish,video.list', token_type: 'Bearer' });
  }
  if (u.host === 'open.tiktokapis.com' && u.pathname === '/v2/user/info/') return json(200, { data: { user: { open_id: 'open-1', display_name: 'Ali TikTok', avatar_url: 'https://cdn.example/t.jpg' } }, error: { code: 'ok' } });
  return json(404, {});
});

let seq = 0;
const ownerBody = (over = {}) => ({ ownerCert: sign(ownerKeys, MACHINE), machineHash: MACHINE, ...over });
async function begin(extra = {}) {
  const k = pkce();
  const appState = b64(crypto.randomBytes(18));
  const port = 42000 + (++seq);
  const r = await call('POST', '/v1/social/connect/start', { body: { ...ownerBody(), platform: 'tiktok', codeChallenge: k.challenge, appState, appRedirect: `http://127.0.0.1:${port}/callback`, ...extra } });
  return { r, k, appState, port };
}
async function comeBack(authUrl) {
  const state = new URL(authUrl).searchParams.get('state');
  return call('GET', `/v1/social/callback/tiktok?${new URLSearchParams({ state, code: 'THECODE' })}`, { redirect: 'manual' });
}

test.before(async () => {
  await h.start();
  await h.seedTenant('tenant1');
  await require('../src/addons/service').ensureAddons(db, 'tenant1');
  Object.assign(process.env, { SOCIAL_TIKTOK_CLIENT_KEY: 'tkkey', SOCIAL_TIKTOK_CLIENT_SECRET: 'tksecret', OWNER_CERT_PUBLIC_KEY: pub(ownerKeys) });
});
test.after(() => h.stop());

test('the default owner key is the one the app verifies with', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'ownerCert.js'), 'utf8');
  const pem = /-----BEGIN PUBLIC KEY-----\r?\n([^\r\n]+)\r?\n-----END PUBLIC KEY-----/.exec(src)[1];
  assert.ok(owner.DEFAULT_OWNER_PUBLIC_KEY_PEM.includes(pem));
});

test('verifyOwnerCert: only the owner key, this machine, and the signed fields pass', () => {
  const pem = pub(ownerKeys);
  assert.deepEqual(owner.verifyOwnerCert(sign(ownerKeys, MACHINE), MACHINE, pem), { ok: true, machineHash: MACHINE });
  assert.equal(owner.verifyOwnerCert(sign(otherKeys, MACHINE), MACHINE, pem).reason, 'bad-signature', 'forged: another key');
  assert.equal(owner.verifyOwnerCert(sign(ownerKeys, OTHER_MACHINE), MACHINE, pem).reason, 'wrong-machine', 'a cert for another machine');
  assert.equal(owner.verifyOwnerCert({ ...sign(ownerKeys, MACHINE), note: 'edited' }, MACHINE, pem).reason, 'bad-signature', 'tampered field');
  assert.equal(owner.verifyOwnerCert({ ...sign(ownerKeys, MACHINE), v: 2 }, MACHINE, pem).reason, 'bad-version');
  assert.equal(owner.verifyOwnerCert(null, MACHINE, pem).reason, 'missing');
  assert.equal(owner.verifyOwnerCert([], MACHINE, pem).reason, 'missing');
  assert.equal(owner.verifyOwnerCert(sign(ownerKeys, MACHINE), 'short', pem).reason, 'bad-machine');
  assert.equal(owner.verifyOwnerCert({ ...sign(ownerKeys, MACHINE), sig: 'AAAA' }, MACHINE, pem).reason, 'bad-signature');
  assert.equal(owner.verifyOwnerCert(sign(ownerKeys, MACHINE), MACHINE, 'not a key').reason, 'bad-signature');
});

test('owner: start, callback, claim and refresh work with no install and no add-on', async () => {
  const { r, k, appState, port } = await begin();
  assert.equal(r.status, 200, r.text);
  const back = await comeBack(r.json.authUrl);
  assert.equal(back.status, 302);
  const to = new URL(back.headers.get('location'));
  assert.equal(to.origin + to.pathname, `http://127.0.0.1:${port}/callback`);
  assert.equal(to.searchParams.get('state'), appState);
  const handoff = to.searchParams.get('code');

  // the checks that stay: the PKCE verifier, and the same machine
  assert.equal((await call('POST', '/v1/social/connect/claim', { body: { ...ownerBody(), handoff, codeVerifier: pkce().verifier } })).status, 400);
  const otherMachine = await call('POST', '/v1/social/connect/claim', { body: { ownerCert: sign(ownerKeys, OTHER_MACHINE), machineHash: OTHER_MACHINE, handoff, codeVerifier: k.verifier } });
  assert.equal(otherMachine.status, 400, 'another owner machine cannot claim this handoff');
  const ok = await call('POST', '/v1/social/connect/claim', { body: { ...ownerBody(), handoff, codeVerifier: k.verifier } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.accounts[0].accessToken, 'TTaccess');
  assert.equal((await call('POST', '/v1/social/connect/claim', { body: { ...ownerBody(), handoff, codeVerifier: k.verifier } })).status, 400, 'single use');

  const rf = await call('POST', '/v1/social/refresh', { body: { ...ownerBody(), platform: 'tiktok', refreshToken: 'TTrefresh' } });
  assert.equal(rf.status, 200, rf.text);
  assert.equal(rf.json.accessToken, 'TTnew');
  assert.equal(await db.install.count({ where: {} }), 0, 'no install was created for the owner');
});

test('owner: a forged or other-machine certificate is refused on every endpoint', async () => {
  const k = pkce();
  const start = { platform: 'tiktok', codeChallenge: k.challenge, appState: b64(crypto.randomBytes(18)), appRedirect: 'http://127.0.0.1:42999/callback' };
  const bad = [
    { ownerCert: sign(otherKeys, MACHINE), machineHash: MACHINE },                                  // signed with another key
    { ownerCert: sign(ownerKeys, OTHER_MACHINE), machineHash: MACHINE },                            // someone else's cert, this machine's hash
    { ownerCert: sign(ownerKeys, MACHINE), machineHash: OTHER_MACHINE },                            // the owner's cert, claimed from another machine
    { ownerCert: { ...sign(ownerKeys, MACHINE), sig: '' }, machineHash: MACHINE },
    { ownerCert: 'yes', machineHash: MACHINE },
    { ownerCert: sign(ownerKeys, MACHINE) }                                                         // no machineHash
  ];
  for (const who of bad) {
    for (const [url, body] of [['/v1/social/connect/start', start], ['/v1/social/connect/claim', { handoff: 'x'.repeat(20), codeVerifier: k.verifier }], ['/v1/social/refresh', { platform: 'tiktok', refreshToken: 'r' }]]) {
      const r = await call('POST', url, { body: { ...who, ...body } });
      assert.equal(r.status, 403, `${url} ${JSON.stringify(who).slice(0, 60)}`);
      assert.equal(r.json.error, 'owner_cert_invalid');
    }
  }
  // a bad cert never falls back to install credentials, and an install without the add-on is still refused
  const i = await h.newInstall('tenant1', 'plain');
  assert.equal((await call('POST', '/v1/social/connect/start', { body: { tenantId: 'tenant1', ...i, ...start } })).json.error, 'addon_required');
  assert.equal((await call('POST', '/v1/social/connect/start', { body: { tenantId: 'tenant1', ...i, ...start, ownerCert: sign(otherKeys, MACHINE), machineHash: MACHINE } })).status, 403);
});

test('owner: the tenant comes from OWNER_TENANT_ID, 503 when it cannot be decided', async () => {
  process.env.OWNER_TENANT_ID = 'nope';
  assert.equal((await begin()).r.json.error, 'owner_tenant_not_configured');
  process.env.OWNER_TENANT_ID = 'tenant1';
  assert.equal((await begin()).r.status, 200);
  delete process.env.OWNER_TENANT_ID;
});

test('platforms: no tenantId (the owner build) answers booleans; an unknown tenantId is still 404', async () => {
  assert.equal((await call('GET', '/v1/social/platforms')).status, 200);
  assert.equal((await call('GET', '/v1/social/platforms?tenantId=nope')).status, 404);
});

// ---- admin grants ----
test('admin grants: give, list, stack and revoke an add-on, audit-logged', async () => {
  const inst = await h.newInstall('tenant1', 'tester');
  await db.license.create({ data: { tenantId: 'tenant1', installId: inst.installId, tier: 'pro', plan: 'pro', status: 'active', currentPeriodEnd: new Date(Date.now() + 30 * DAY) } });
  const lease = () => call('POST', '/v1/license', { body: { tenantId: 'tenant1', ...inst } });

  assert.equal((await admin('POST', '/addons/grants', { body: { installId: inst.installId, addonKey: 'social-tiktok', months: 0 } })).status, 400);
  assert.equal((await admin('POST', '/addons/grants', { body: { installId: 'missing', addonKey: 'social-tiktok', months: 1 } })).status, 404);
  assert.equal((await admin('POST', '/addons/grants', { body: { installId: inst.installId, addonKey: 'nope', months: 1 } })).status, 404);
  assert.equal((await call('POST', '/v1/admin/addons/grants', { body: { installId: inst.installId, addonKey: 'social-tiktok', months: 1 } })).status, 401, 'needs the admin key');

  const made = await admin('POST', '/addons/grants', { body: { installId: inst.installId, addonKey: 'social-tiktok', months: 3, note: 'Ali, tester' } });
  assert.equal(made.status, 201, made.text);
  assert.equal(made.json.grant.complimentary, true);
  assert.equal(made.json.grant.note, 'Ali, tester');
  assert.equal(made.json.grant.maxAccounts, null);
  assert.deepEqual(made.json.grant.platforms, ['tiktok']);
  const days = (new Date(made.json.grant.currentPeriodEnd) - Date.now()) / DAY;
  assert.ok(days > 80 && days < 100, `3 months, got ${days} days`);
  assert.deepEqual((await lease()).json.addons.map((a) => [a.key, a.maxAccounts]), [['social', null]], 'the lease carries it');
  // the relay accepts the install now
  const k = pkce();
  const st = await call('POST', '/v1/social/connect/start', { body: { tenantId: 'tenant1', ...inst, platform: 'tiktok', codeChallenge: k.challenge, appState: b64(crypto.randomBytes(18)), appRedirect: 'http://127.0.0.1:42998/callback' } });
  assert.equal(st.status, 200, st.text);

  const again = await admin('POST', '/addons/grants', { body: { installId: inst.installId, addonKey: 'social-tiktok', months: 1 } });
  assert.ok(new Date(again.json.grant.currentPeriodEnd) > new Date(made.json.grant.currentPeriodEnd), 'a second term stacks');
  const list = await admin('GET', `/addons/grants?installId=${inst.installId}`);
  assert.equal(list.status, 200);
  assert.equal(list.json.items.length, 1);
  assert.equal((await admin('GET', '/addons/grants')).status, 400);

  const del = await admin('DELETE', `/addons/grants/${made.json.grant.id}`);
  assert.equal(del.status, 200);
  assert.equal(del.json.grant.status, 'canceled');
  assert.deepEqual((await lease()).json.addons, [], 'revoked');
  assert.equal((await admin('DELETE', '/addons/grants/missing')).status, 404);
  assert.equal((await admin('GET', '/addons/social-tiktok')).status, 200, 'the catalogue routes still work');

  const actions = (await db.adminAudit.findMany({ where: { tenantId: 'tenant1' } })).map((a) => a.action);
  assert.ok(actions.includes('addon.grant') && actions.includes('addon.grant.revoke'));
});
