'use strict';
// Social Publisher for the Super Admin (owner build): the connect service address, the owner certificate on the relay
// calls, the Owner access status, and no add-on shop.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { DEFAULT_CONNECT_ADDRESS, normalizeConnectAddress, createOwnerAccess } = require('../src/main/social/ownerAccess');
const { createRelayClient } = require('../src/main/social/relayClient');
const { createSocialHandlers } = require('../src/main/social/register');
const { newPkce, newState } = require('../src/main/oneClickAuth');
const { startLoopback } = require('../src/main/social/loopback');
const freePlan = require('../src/main/freePlan');

const SRC = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const CERT = { v: 1, machineId: 'a'.repeat(64), issuedAt: '2026-12-15T00:00:00.000Z', note: 'owner', sig: 'c2ln', extra: 'dropped' };
const secretStore = { seal: (v) => v, open: (v) => v };

test('the default connect service address is the production API found in the repo docs', () => {
  assert.strictEqual(DEFAULT_CONNECT_ADDRESS, 'https://api.softglaze.com');
  assert.ok(SRC('licensing-server/docs/ADMIN-API.md').includes('Base URL: `https://api.softglaze.com`'));
});

test('normalizeConnectAddress: https only (http for loopback), origin only, no credentials', () => {
  assert.strictEqual(normalizeConnectAddress('https://api.softglaze.com/'), 'https://api.softglaze.com');
  assert.strictEqual(normalizeConnectAddress('  https://example.com:8443 '), 'https://example.com:8443');
  assert.strictEqual(normalizeConnectAddress('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.strictEqual(normalizeConnectAddress(''), '');
  for (const bad of ['http://api.softglaze.com', 'ftp://x.example', 'api.softglaze.com', 'https://u:p@x.example', 'https://x.example/v1', 'https://x.example/?a=1', 'javascript:alert(1)']) {
    assert.throws(() => normalizeConnectAddress(bad), (e) => e.code === 'SOCIAL_BAD_ADDRESS', bad);
  }
});

function accessWith({ auth = { ownerCert: CERT, machineHash: CERT.machineId }, saved = '' } = {}) {
  const store = { socialConnectAddress: saved };
  return { store, access: createOwnerAccess({ readSetting: async (k, f) => (k in store ? store[k] : f), writeSetting: async (k, v) => { store[k] = v; }, ownerAuth: async () => auth }) };
}

test('ownerAccess: default address, override, reset; a bad saved value falls back to the default', async () => {
  const { access, store } = accessWith();
  assert.deepStrictEqual(await access.view(), { address: DEFAULT_CONNECT_ADDRESS, defaultAddress: DEFAULT_CONNECT_ADDRESS, isDefault: true });
  await access.setAddress('https://connect.example.com/');
  assert.strictEqual(store.socialConnectAddress, 'https://connect.example.com');
  assert.strictEqual((await access.view()).isDefault, false);
  await assert.rejects(access.setAddress('http://evil.example'), (e) => e.code === 'SOCIAL_BAD_ADDRESS');
  assert.strictEqual(store.socialConnectAddress, 'https://connect.example.com', 'a refused value is not saved');
  await access.setAddress('');
  assert.strictEqual(store.socialConnectAddress, '');
  store.socialConnectAddress = 'http://tampered.example';
  assert.strictEqual(await access.address(), DEFAULT_CONNECT_ADDRESS);
});

test('ownerAccess.relayContext: the five certificate fields, the machine hash and the address; null without a certificate', async () => {
  const { access } = accessWith();
  const c = await access.relayContext();
  assert.deepStrictEqual(c.ownerCert, { v: 1, machineId: CERT.machineId, issuedAt: CERT.issuedAt, note: 'owner', sig: 'c2ln' });
  assert.strictEqual(c.machineHash, CERT.machineId);
  assert.strictEqual(c.baseUrl, DEFAULT_CONNECT_ADDRESS);
  assert.strictEqual(await accessWith({ auth: null }).access.relayContext(), null);
});

function recorder() {
  const calls = [];
  return {
    calls,
    transport: {
      async get(p, o) { calls.push({ m: 'GET', p, o }); return { instagram: { facebook: true, instagram: false }, tiktok: true, linkedin: true }; },
      async post(p, body, o) { calls.push({ m: 'POST', p, body, o }); return p.endsWith('/refresh') ? { accessToken: 'a', refreshToken: 'r', expiresAt: null } : { authUrl: 'https://x.example', state: 's' }; }
    }
  };
}

test('relayClient on the owner build: sends ownerCert + machineHash (no tenant, install or secret) to the connect address', async () => {
  const r = recorder();
  const ctx = { ownerCert: CERT, machineHash: CERT.machineId, baseUrl: 'https://connect.example.com' };
  const relay = createRelayClient({ transport: r.transport, identity: async () => { throw new Error('no install on the owner build'); }, tenantId: () => '', owner: async () => ctx });
  await relay.start({ platform: 'tiktok', codeChallenge: 'c', appState: 's', appRedirect: 'http://127.0.0.1:50000/callback' });
  await relay.claim({ handoff: 'h', codeVerifier: 'v' });
  await relay.refresh({ platform: 'tiktok', refreshToken: 'rt' });
  assert.ok(await relay.platforms());
  assert.strictEqual(r.calls.length, 4);
  for (const c of r.calls) assert.deepStrictEqual(c.o, { baseUrl: 'https://connect.example.com' });
  for (const c of r.calls.filter((x) => x.m === 'POST')) {
    assert.deepStrictEqual(c.body.ownerCert, CERT);
    assert.strictEqual(c.body.machineHash, CERT.machineId);
    for (const k of ['tenantId', 'installId', 'installSecret']) assert.ok(!(k in c.body), `${k} is not sent`);
  }
  assert.strictEqual(r.calls[3].p, '/v1/social/platforms', 'no tenantId in the platforms call');
});

test('relayClient without an owner certificate behaves as before (install credentials, no baseUrl)', async () => {
  const r = recorder();
  const relay = createRelayClient({ transport: r.transport, identity: async () => ({ installId: 'i1', installSecret: 's1' }), tenantId: () => 't1', owner: async () => null });
  await relay.start({ platform: 'tiktok', codeChallenge: 'c', appState: 's', appRedirect: 'x' });
  assert.deepStrictEqual([r.calls[0].body.tenantId, r.calls[0].body.installId, r.calls[0].body.installSecret], ['t1', 'i1', 's1']);
  assert.ok(!('ownerCert' in r.calls[0].body));
  assert.strictEqual(r.calls[0].o, undefined);
});

test('relayClient maps the owner refusals to a page code', async () => {
  const transport = { async get() { return null; }, async post() { throw Object.assign(new Error('owner_cert_invalid'), { status: 403, code: 'owner_cert_invalid' }); } };
  const relay = createRelayClient({ transport, identity: async () => null, tenantId: () => '', owner: async () => ({ ownerCert: CERT, machineHash: 'm', baseUrl: DEFAULT_CONNECT_ADDRESS }) });
  await assert.rejects(relay.start({ platform: 'tiktok', codeChallenge: 'c', appState: 's', appRedirect: 'x' }), (e) => e.code === 'SOCIAL_OWNER_REFUSED');
});

function handlers({ exempt, enabled = true, settings = {}, ownerRelayAuth }) {
  const requested = [];
  const h = createSocialHandlers({
    getPrisma: () => ({ socialAccount: { async findMany() { return []; }, async count() { return 0; } } }),
    readSetting: async (k, f) => (k in settings ? settings[k] : f), writeSetting: async (k, v) => { settings[k] = v; }, secretStore,
    currentPlanLimits: async () => ({ social: { enabled, maxAccounts: null }, exempt }),
    assertPlanAllows: async () => {}, requirePermission: async () => {}, ensureProfileSession: async () => {}, openUrlInSession: async () => true, openExternal: async () => {},
    planLimitError: freePlan.planLimitError, tenantConfig: () => ({ enabled: false, tenantId: '' }), fetchOffers: async () => [],
    newPkce, newState, startLoopback,
    licenseClient: { requestJson: async (m, p, b, o) => { requested.push({ m, p, o }); return { instagram: { facebook: true, instagram: false }, tiktok: true, linkedin: true }; } },
    ensureBackendInstall: async () => null,
    ownerRelayAuth: ownerRelayAuth || (async () => (exempt ? { ownerCert: CERT, machineHash: CERT.machineId } : null))
  });
  return { ...h, requested };
}

test('status: the Super Admin has owner access, nothing to buy, and the relay is asked at the connect address', async () => {
  const h = handlers({ exempt: true });
  const s = await h.handlers.status();
  assert.strictEqual(s.owner, true);
  assert.strictEqual(s.canBuy, false);
  assert.strictEqual(s.enabled, true);
  assert.deepStrictEqual(s.relayAvailable, { instagram: { facebook: true, instagram: false }, facebook: true, tiktok: true, linkedin: true });
  assert.deepStrictEqual(h.requested[0].o, { timeoutMs: 8000, baseUrl: DEFAULT_CONNECT_ADDRESS });
  assert.strictEqual(h.requested[0].p, '/v1/social/platforms');
  h.service.stopScheduler();
});

test('status: anyone else keeps the add-on flow', async () => {
  const h = handlers({ exempt: false });
  const s = await h.handlers.status();
  assert.strictEqual(s.owner, false);
  assert.strictEqual(h.requested.length, 1);
  assert.ok(!('baseUrl' in h.requested[0].o) && h.requested[0].o.timeoutMs === 8000);
  h.service.stopScheduler();
});

test('Developer keys: only the Super Admin sees and changes the connect service address', async () => {
  const settings = {};
  const owner = handlers({ exempt: true, settings });
  let v = await owner.handlers.credentialsGet();
  assert.deepStrictEqual(v.connect, { address: DEFAULT_CONNECT_ADDRESS, defaultAddress: DEFAULT_CONNECT_ADDRESS, isDefault: true });
  v = await owner.handlers.credentialsSet({ connectAddress: 'https://connect.example.com' });
  assert.strictEqual(v.connect.address, 'https://connect.example.com');
  await assert.rejects(owner.handlers.credentialsSet({ connectAddress: 'http://evil.example' }), (e) => e.code === 'SOCIAL_BAD_ADDRESS');
  await owner.handlers.status();
  assert.strictEqual(owner.requested.at(-1).o.baseUrl, 'https://connect.example.com', 'the relay follows the override');
  owner.service.stopScheduler();

  const other = handlers({ exempt: false, settings });
  assert.ok(!('connect' in await other.handlers.credentialsGet()));
  await assert.rejects(other.handlers.credentialsSet({ connectAddress: 'https://x.example' }), (e) => e.code === 'FORBIDDEN');
  assert.strictEqual(settings.socialConnectAddress, 'https://connect.example.com', 'unchanged');
  other.service.stopScheduler();
});

test('the page shows Owner access instead of the add-on shop, and the main process wires the certificate', () => {
  const page = SRC('src/renderer/pages/SocialPage.jsx');
  assert.ok(page.includes('status.owner ? <OwnerAccessCard'));
  assert.ok(SRC('src/main/ipcHandlers.js').includes('ownerRelayAuth'));
  assert.ok(SRC('src/main/ipcHandlers.js').includes('ownerCert.readOwnerCert('));
});
