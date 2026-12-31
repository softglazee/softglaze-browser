'use strict';
// Social Publisher through the SoftGlaze connect service: Instagram (two types), TikTok, LinkedIn; refresh; buying the add-on.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const { createSocialService } = require('../src/main/social/service');
const { createCredentialStore } = require('../src/main/social/credentials');
const { startLoopback } = require('../src/main/social/loopback');
const { createSocialHandlers } = require('../src/main/social/register');
const { createRelayClient } = require('../src/main/social/relayClient');
const { newPkce, newState, challengeOf } = require('../src/main/oneClickAuth');
const freePlan = require('../src/main/freePlan');

const SRC = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const secretStore = {
  seal: (v) => (v ? `enc:v1:${Buffer.from(String(v)).toString('base64')}` : v),
  open: (v) => (typeof v === 'string' && v.startsWith('enc:v1:') ? Buffer.from(v.slice(7), 'base64').toString() : v)
};
function fakePrisma() {
  const rows = []; let seq = 1;
  const match = (r, where = {}) => Object.entries(where).every(([k, v]) => r[k] === v);
  return { socialAccount: {
    rows,
    async findMany({ where } = {}) { return rows.filter((r) => match(r, where)).map((r) => ({ ...r })); },
    async findUnique({ where }) {
      const f = where.platform_externalId ? rows.find((r) => r.platform === where.platform_externalId.platform && r.externalId === where.platform_externalId.externalId) : rows.find((r) => r.id === where.id);
      return f ? { ...f } : null;
    },
    async count() { return rows.length; },
    async create({ data }) { const r = { id: seq++, createdAt: new Date(), updatedAt: new Date(), profileId: null, ...data }; rows.push(r); return { ...r }; },
    async update({ where, data }) { const r = rows.find((x) => x.id === where.id); Object.assign(r, data); return { ...r }; },
    async delete({ where }) { rows.splice(rows.findIndex((x) => x.id === where.id), 1); }
  } };
}
const json = (status, body) => ({ status, json: async () => body });

// A fake connect service: records calls, and the "platform page" is simulated by opening the app's loopback.
function fakeServer({ accounts, variant = null, returnError = null } = {}) {
  const log = [];
  const s = {
    log, startArgs: null,
    transport: {
      async get() { return { instagram: { facebook: true, instagram: false }, tiktok: true, linkedin: false }; },
      async post(p, body) {
        log.push({ p, body });
        if (p === '/v1/social/connect/start') { s.startArgs = body; return { authUrl: 'https://platform.example/allow?x=1', state: 's', variant: body.variant || variant }; }
        if (p === '/v1/social/connect/claim') {
          if (challengeOf(body.codeVerifier) !== s.startArgs.codeChallenge) throw Object.assign(new Error('x'), { status: 400, code: 'invalid_handoff' });
          return { platform: s.startArgs.platform, variant: s.startArgs.variant || variant, accounts };
        }
        if (p === '/v1/social/refresh') {
          if (body.refreshToken === 'DEAD') throw Object.assign(new Error('x'), { status: 400, code: 'platform_refused', oauthError: 'invalid_grant' });
          if (body.refreshToken === 'DOWN') throw Object.assign(new Error('x'), { status: 502, code: 'platform_unreachable' });
          return { accessToken: 'new-access', refreshToken: 'new-refresh', expiresAt: new Date(Date.now() + 7200e3).toISOString(), scopes: ['a'] };
        }
        throw new Error(`unexpected ${p}`);
      }
    }
  };
  s.openAuthUrl = async () => {
    const redirect = new URL(s.startArgs.appRedirect);
    if (returnError) redirect.searchParams.set('error', returnError); else redirect.searchParams.set('code', 'H'.repeat(43));
    redirect.searchParams.set('state', s.startArgs.appState);
    setImmediate(() => http.get(redirect, (r) => r.resume()).on('error', () => {}));
  };
  return s;
}

function build({ server, fetch = async () => json(404, {}), limits = { enabled: true, maxAccounts: null } } = {}) {
  let clock = 1_800_000_000_000;
  const relay = createRelayClient({ transport: server.transport, identity: async () => ({ installId: 'i1', installSecret: 'sec' }), tenantId: () => 't1', now: () => clock });
  const prisma = fakePrisma();
  const opened = [];
  const credentials = createCredentialStore({ settings: { read: async (k, f) => f, write: async () => {} }, secretStore });
  const service = createSocialService({
    prisma, secretStore, fetch, credentials, getLimits: async () => limits, startLoopback, newPkce, newState, planLimitError: freePlan.planLimitError,
    now: () => clock, relay, openAuthUrl: async (a) => { opened.push(a); return server.openAuthUrl(a); }
  });
  return { prisma, service, relay, opened, setClock: (v) => { clock = v; }, clock: () => clock };
}

const IG_PAGE = { externalId: '178900', handle: '@ali.pro', displayName: 'Ali Pro', avatarUrl: 'https://cdn.example/p.jpg', accessToken: 'PAGETOKEN', refreshToken: null, expiresAt: null, scopes: ['instagram_basic'], kind: 'page' };
const TT = { externalId: 'open-1', handle: null, displayName: 'Ali TikTok', avatarUrl: null, accessToken: 'TTaccess', refreshToken: 'TTrefresh', expiresAt: new Date(1_800_000_000_000 + 7200e3).toISOString(), scopes: ['user.info.basic', 'video.publish'], kind: 'user' };

test('Instagram through a Facebook Page: opens in the profile, saves each account, the Page token has no expiry and is never refreshed', async () => {
  const server = fakeServer({ accounts: [IG_PAGE, { ...IG_PAGE, externalId: '2', handle: '@second' }], variant: 'facebook' });
  const t = build({ server });
  const v = await t.service.connect({ platform: 'instagram', profileId: 7 });
  assert.strictEqual(v.connectedCount, 2);
  assert.deepStrictEqual(t.opened, [{ url: 'https://platform.example/allow?x=1', profileId: 7 }]);
  assert.match(server.startArgs.appRedirect, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  const rows = t.prisma.socialAccount.rows;
  assert.deepStrictEqual(rows.map((r) => [r.variant, r.profileId, r.refreshToken, r.expiresAt]), [['facebook', 7, null, null], ['facebook', 7, null, null]]);
  assert.ok(rows[0].accessToken.startsWith('enc:v1:'), 'sealed');
  assert.ok(!JSON.stringify(v).includes('PAGETOKEN'));
  t.setClock(t.clock() + 400 * 86400e3);
  assert.deepStrictEqual(await t.service.refreshDue(), { checked: 0, refreshed: 0, needsReconnect: 0 });
});

test('the add-on account limit counts every account of one consent', async () => {
  const server = fakeServer({ accounts: [IG_PAGE, { ...IG_PAGE, externalId: '2' }] });
  const t = build({ server, limits: { enabled: true, maxAccounts: 1 } });
  await assert.rejects(t.service.connect({ platform: 'instagram', profileId: 1 }), (e) => e.code === 'PLAN_LIMIT');
});

test('TikTok: connect, then refresh through the server keeps the rotated refresh token', async () => {
  const server = fakeServer({ accounts: [TT] });
  const t = build({ server });
  await t.service.connect({ platform: 'tiktok', profileId: 3 });
  const id = t.prisma.socialAccount.rows[0].id;
  assert.deepStrictEqual(await t.service.refreshAccount(id), { ok: true, status: 'connected', skipped: true });
  t.setClock(t.clock() + 7100e3);
  assert.deepStrictEqual(await t.service.refreshAccount(id), { ok: true, status: 'connected' });
  const row = t.prisma.socialAccount.rows[0];
  assert.strictEqual(secretStore.open(row.refreshToken), 'new-refresh');
  assert.strictEqual(secretStore.open(row.accessToken), 'new-access');
  const call = server.log.filter((c) => c.p === '/v1/social/refresh')[0];
  assert.deepStrictEqual([call.body.platform, call.body.refreshToken, call.body.installId], ['tiktok', 'TTrefresh', 'i1']);
});

test('a refresh the platform refuses for good needs reconnect; a server outage does not', async () => {
  const server = fakeServer({ accounts: [{ ...TT, refreshToken: 'DOWN' }] });
  const t = build({ server });
  await t.service.connect({ platform: 'tiktok' });
  t.setClock(t.clock() + 7100e3);
  const id = t.prisma.socialAccount.rows[0].id;
  assert.strictEqual((await t.service.refreshAccount(id)).transient, true);
  assert.strictEqual(t.prisma.socialAccount.rows[0].status, 'connected');
  t.prisma.socialAccount.rows[0].refreshToken = secretStore.seal('DEAD');
  assert.strictEqual((await t.service.refreshAccount(id)).status, 'needs_reconnect');
  assert.strictEqual(t.prisma.socialAccount.rows[0].status, 'needs_reconnect');
});

test('Instagram Login renews itself on graph.instagram.com with 30 days left, no secret and no server call', async () => {
  const day = 86400e3;
  const igLogin = { ...IG_PAGE, externalId: '1789', accessToken: 'IGlong', expiresAt: new Date(1_800_000_000_000 + 60 * day).toISOString(), kind: 'user' };
  const server = fakeServer({ accounts: [igLogin], variant: 'instagram' });
  const urls = [];
  const t = build({ server, fetch: async (u) => { urls.push(u); return json(200, { access_token: 'IGlong2', token_type: 'bearer', expires_in: 5184000 }); } });
  await t.service.connect({ platform: 'instagram', variant: 'instagram' });
  assert.strictEqual(server.startArgs.variant, 'instagram');
  const id = t.prisma.socialAccount.rows[0].id;
  assert.strictEqual((await t.service.refreshAccount(id)).skipped, true);
  t.setClock(t.clock() + 31 * day);
  assert.strictEqual((await t.service.refreshAccount(id)).ok, true);
  assert.match(urls[0], /^https:\/\/graph\.instagram\.com\/refresh_access_token\?grant_type=ig_refresh_token&access_token=IGlong$/);
  assert.ok(!server.log.some((c) => c.p === '/v1/social/refresh'));
  assert.strictEqual(secretStore.open(t.prisma.socialAccount.rows[0].accessToken), 'IGlong2');
});

test('LinkedIn without a refresh token needs reconnect once its 60 days end', async () => {
  const day = 86400e3;
  const li = { externalId: 'abc', handle: null, displayName: 'Ali', avatarUrl: null, accessToken: 'LI', refreshToken: null, expiresAt: new Date(1_800_000_000_000 + 60 * day).toISOString(), scopes: ['w_member_social'], kind: 'user' };
  const t = build({ server: fakeServer({ accounts: [li] }) });
  await t.service.connect({ platform: 'linkedin' });
  const id = t.prisma.socialAccount.rows[0].id;
  t.setClock(t.clock() + 59.99 * day);
  assert.strictEqual((await t.service.refreshAccount(id)).status, 'connected');
  t.setClock(t.clock() + 1 * day);
  assert.strictEqual((await t.service.refreshAccount(id)).status, 'needs_reconnect');
});

test('what the platform page reports maps to the page codes; a reconnect must be the same account', async () => {
  const cases = { access_denied: 'SOCIAL_DENIED', no_instagram_account: 'SOCIAL_NO_INSTAGRAM_ACCOUNT', instagram_not_professional: 'SOCIAL_INSTAGRAM_NOT_PROFESSIONAL', platform_unreachable: 'SOCIAL_OFFLINE', platform_refused: 'SOCIAL_PLATFORM_REFUSED' };
  for (const [from, code] of Object.entries(cases)) {
    const t = build({ server: fakeServer({ accounts: [], returnError: from }) });
    await assert.rejects(t.service.connect({ platform: 'instagram' }), { code });
    assert.strictEqual(t.prisma.socialAccount.rows.length, 0);
  }
  const t = build({ server: fakeServer({ accounts: [TT] }) });
  await t.service.connect({ platform: 'tiktok' });
  t.prisma.socialAccount.rows[0].externalId = 'someone-else';
  await assert.rejects(t.service.reconnect({ id: t.prisma.socialAccount.rows[0].id }), { code: 'SOCIAL_WRONG_ACCOUNT' });
});

test('relay server errors become page codes: not set up, offline, add-on missing', async () => {
  const mk = (err) => createRelayClient({ transport: { get: async () => ({}), post: async () => { throw err; } }, identity: async () => ({ installId: 'i', installSecret: 's' }), tenantId: () => 't' });
  await assert.rejects(mk(Object.assign(new Error('x'), { status: 503, code: 'platform_not_configured' })).start({}), { code: 'SOCIAL_NOT_SET_UP' });
  await assert.rejects(mk(Object.assign(new Error('x'), { network: true })).start({}), { code: 'SOCIAL_OFFLINE' });
  await assert.rejects(mk(Object.assign(new Error('x'), { status: 403, code: 'addon_required' })).start({}), { code: 'PLAN_LIMIT' });
  const down = createRelayClient({ transport: { get: async () => { throw new Error('offline'); }, post: async () => ({}) }, identity: async () => null, tenantId: () => 't' });
  assert.strictEqual(await down.platforms(), null);
});

test('without the connect service wired in, these platforms still say coming soon', async () => {
  const prisma = fakePrisma();
  const s = createSocialService({ prisma, secretStore, fetch: async () => json(404, {}), credentials: {}, getLimits: async () => ({ enabled: true, maxAccounts: null }), startLoopback, newPkce, newState, planLimitError: freePlan.planLimitError, openAuthUrl: async () => {} });
  await assert.rejects(s.connect({ platform: 'tiktok' }), { code: 'SOCIAL_COMING_SOON' });
});

function handlers(over = {}) {
  const calls = [];
  const lic = { requestJson: async (m, p, b) => { calls.push([m, p, b]); return { instagram: { facebook: true, instagram: true }, tiktok: false, linkedin: false }; }, postJson: async (p, b) => { calls.push(['POST', p, b]); return { url: 'https://pay.example/c', ref: 'cs_1', provider: b.provider }; } };
  let entry = null;
  const h = createSocialHandlers({
    getPrisma: () => fakePrisma(), readSetting: async (k, f) => f, writeSetting: async () => {}, secretStore,
    currentPlanLimits: async () => ({ social: { enabled: false, maxAccounts: 0 } }), assertPlanAllows: async () => { throw freePlan.planLimitError('social'); },
    requirePermission: async () => {}, ensureProfileSession: async () => {}, openUrlInSession: async () => true, openExternal: async () => {},
    planLimitError: freePlan.planLimitError, tenantConfig: () => ({ enabled: true, tenantId: 't1' }),
    fetchOffers: async () => [{ key: 'social-25', label: 'Social Publisher 25', maxAccounts: 25, amount: 1900, currency: 'USD', interval: 'month' }],
    newPkce, newState, startLoopback, licenseClient: lic, ensureBackendInstall: async () => ({ installId: 'i1', installSecret: 's' }),
    refreshBackendLease: async () => {}, getBackendEntitlement: async () => (entry ? { addons: [entry] } : { addons: [] }),
    listPaymentMethods: async () => ({ methods: [{ id: 'stripe', label: 'Card', kind: 'automated' }, { id: 'microsoft_store', label: 'Microsoft Store', kind: 'store' }, { id: 'manual', label: 'Bank', kind: 'manual' }] }),
    requirePurchaser: async () => {}, ...over
  });
  return { h, calls, setEntry: (e) => { entry = e; } };
}

test('buying the add-on: works without the add-on, offers only automated methods, starts POST /v1/checkout with addonKey and installId', async () => {
  const { h, calls } = handlers();
  assert.deepStrictEqual((await h.handlers.addonMethods()).methods, [{ id: 'stripe', label: 'Card' }]);
  const r = await h.handlers.addonBuy({ addonKey: 'social-25', provider: 'stripe' });
  assert.deepStrictEqual([r.url, r.provider, r.addonKey, r.before], ['https://pay.example/c', 'stripe', 'social-25', null]);
  assert.deepStrictEqual(calls.find((c) => c[1] === '/v1/checkout')[2], { tenantId: 't1', addonKey: 'social-25', installId: 'i1', provider: 'stripe', addonOwner: 'account' });
  await assert.rejects(h.handlers.addonBuy({ addonKey: 'nope', provider: 'stripe' }), { code: 'SOCIAL_UNKNOWN_ADDON' });
  await assert.rejects(h.handlers.addonBuy({ addonKey: 'social-25', provider: 'microsoft_store' }), { code: 'SOCIAL_NO_METHOD' });
  const st = await h.handlers.status();
  assert.deepStrictEqual([st.enabled, st.canBuy, st.relayAvailable.tiktok], [false, true, false]);
  h.service.stopScheduler();
});

test('after payment the lease shows the add-on: poll says paid; buying more time (same size, later end) is paid too', async () => {
  const { h, setEntry } = handlers();
  const exp1 = Math.floor(Date.now() / 1000) + 30 * 86400;
  assert.strictEqual((await h.handlers.addonPoll({ before: null })).paid, false);
  setEntry({ key: 'social', maxAccounts: 25, exp: exp1 });
  const first = await h.handlers.addonPoll({ before: null });
  assert.strictEqual(first.paid, true);
  assert.strictEqual(first.addon.maxAccounts, 25);
  assert.strictEqual((await h.handlers.addonPoll({ before: { maxAccounts: 25, exp: exp1 } })).paid, false);
  setEntry({ key: 'social', maxAccounts: 25, exp: exp1 + 30 * 86400 });
  assert.strictEqual((await h.handlers.addonPoll({ before: { maxAccounts: 25, exp: exp1 } })).paid, true);
  h.service.stopScheduler();
});

test('the page, channels and migration for this change are in place', () => {
  assert.match(SRC('prisma/schema.prisma'), /variant\s+String\?/);
  assert.match(SRC('prisma/migrations/20261215140000_social_account_variant/migration.sql'), /ADD COLUMN "variant" TEXT/);
  const ipc = SRC('src/main/ipcHandlers.js');
  for (const c of ['SOCIAL_ADDON_METHODS', 'SOCIAL_ADDON_BUY', 'SOCIAL_ADDON_POLL']) assert.ok(ipc.includes(`registerHandler(CHANNELS.${c},`), c);
});
