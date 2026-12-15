'use strict';
// Social Publisher accounts: connect flows (YouTube, X), sealed tokens, maxAccounts, refresh, the gate.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const { createSocialService } = require('../src/main/social/service');
const { createCredentialStore } = require('../src/main/social/credentials');
const { startLoopback } = require('../src/main/social/loopback');
const { PROVIDERS, X, GOOGLE } = require('../src/main/social/providers');
const { createSocialHandlers } = require('../src/main/social/register');
const { SOCIAL_CHANNELS, SOCIAL_ACTION_CHANNELS } = require('../src/main/social/channels');
const { newPkce, newState, challengeOf } = require('../src/main/oneClickAuth');
const freePlan = require('../src/main/freePlan');
const featureGate = require('../src/main/featureGate');

const SRC = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// ---- fakes ------------------------------------------------------------------------------------------------

const secretStore = {
  seal: (v) => (v ? `enc:v1:${Buffer.from(String(v)).toString('base64')}` : v),
  open: (v) => (typeof v === 'string' && v.startsWith('enc:v1:') ? Buffer.from(v.slice(7), 'base64').toString() : v),
  isSealed: (v) => typeof v === 'string' && v.startsWith('enc:v1:')
};

function fakePrisma() {
  const rows = [];
  let seq = 1;
  const match = (r, where = {}) => Object.entries(where).every(([k, v]) => r[k] === v);
  const socialAccount = {
    rows,
    async findMany({ where } = {}) { return rows.filter((r) => match(r, where)).map((r) => ({ ...r })); },
    async findUnique({ where }) {
      const f = where.platform_externalId
        ? rows.find((r) => r.platform === where.platform_externalId.platform && r.externalId === where.platform_externalId.externalId)
        : rows.find((r) => r.id === where.id);
      return f ? { ...f } : null;
    },
    async count() { return rows.length; },
    async create({ data }) { const r = { id: seq++, createdAt: new Date(), updatedAt: new Date(), profileId: null, ...data }; rows.push(r); return { ...r }; },
    async update({ where, data }) { const r = rows.find((x) => x.id === where.id); Object.assign(r, data, { updatedAt: new Date() }); return { ...r }; },
    async delete({ where }) { rows.splice(rows.findIndex((x) => x.id === where.id), 1); }
  };
  return { socialAccount };
}

function memorySettings() {
  const m = new Map();
  return { read: async (k, f) => (m.has(k) ? m.get(k) : f), write: async (k, v) => { m.set(k, v); }, m };
}

function jsonRes(status, body) { return { status, json: async () => body }; }

// A fetch that answers the platforms' endpoints. calls records { url, body (as object), headers }.
function fakeFetch(handlers) {
  const calls = [];
  const f = async (url, init = {}) => {
    const body = init.body ? Object.fromEntries(new URLSearchParams(init.body)) : null;
    const call = { url, body, headers: init.headers || {} };
    calls.push(call);
    for (const [prefix, fn] of Object.entries(handlers)) if (url.startsWith(prefix)) return fn(call);
    throw new Error(`unexpected fetch ${url}`);
  };
  f.calls = calls;
  return f;
}

const YT_ME = { items: [{ id: 'UC123', snippet: { title: 'Ali Channel', customUrl: '@ali', thumbnails: { default: { url: 'https://yt3.example/a.jpg' } } } }] };
const X_ME = { data: { id: '777', username: 'ali_x', name: 'Ali', profile_image_url: 'https://pbs.example/a.jpg' } };

// The "person" allows access: call the redirect URI with a code and the state taken from the authorize URL.
function allowing(opened) {
  return async ({ url, profileId }) => {
    if (opened) opened.push({ url, profileId });
    const u = new URL(url);
    const redirect = new URL(u.searchParams.get('redirect_uri'));
    redirect.searchParams.set('code', 'the-code');
    redirect.searchParams.set('state', u.searchParams.get('state'));
    setImmediate(() => http.get(redirect, (r) => r.resume()).on('error', () => {}));
  };
}

function build({ fetch, limits = { enabled: true, maxAccounts: null }, google = { clientId: 'sg-client.apps.googleusercontent.com', clientSecret: '' }, openAuthUrl, prisma = fakePrisma() } = {}) {
  const settings = memorySettings();
  const credentials = createCredentialStore({ settings, secretStore, defaultGoogle: () => google });
  let clock = 1_800_000_000_000;
  const opened = [];
  const service = createSocialService({
    prisma, secretStore, fetch, credentials, getLimits: async () => limits, startLoopback, newPkce, newState, planLimitError: freePlan.planLimitError,
    now: () => clock,
    openAuthUrl: openAuthUrl || allowing(opened)
  });
  return { prisma, settings, credentials, service, opened, setClock: (v) => { clock = v; }, clock: () => clock };
}

const ytFetch = (channel = YT_ME) => fakeFetch({
  [GOOGLE.tokenUrl]: ({ body }) => (body.grant_type === 'refresh_token'
    ? jsonRes(200, { access_token: 'yt-access-2', expires_in: 3600, scope: GOOGLE.scopes.join(' ') })
    : jsonRes(200, { access_token: 'yt-access-1', refresh_token: 'yt-refresh-1', expires_in: 3600, scope: GOOGLE.scopes.join(' ') })),
  'https://www.googleapis.com/youtube/v3/channels': () => jsonRes(200, channel),
  [GOOGLE.revokeUrl]: () => jsonRes(200, {})
});

// ---- PKCE and state ---------------------------------------------------------------------------------------

test('PKCE challenge is S256 of the verifier and state is random each time', () => {
  const a = newPkce(); const b = newPkce();
  assert.notStrictEqual(a.verifier, b.verifier);
  assert.strictEqual(a.challenge, challengeOf(a.verifier));
  assert.ok(a.verifier.length >= 43);
  assert.notStrictEqual(newState(), newState());
});

test('loopback accepts only its own state and path; a stray request does not end the flow', async () => {
  const st = newState();
  const l = await startLoopback({ expectState: st, path: '/callback' });
  const get = (p) => new Promise((resolve) => http.get(`http://127.0.0.1:${l.port}${p}`, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.strictEqual(await get(`/callback?code=abc&state=${newState()}`), 400, 'wrong state');
  assert.strictEqual(await get(`/other?code=abc&state=${st}`), 404, 'wrong path');
  assert.strictEqual(await get(`/callback?state=${st}`), 400, 'no code');
  assert.strictEqual(await get(`/callback?code=abc&state=${st}`), 200);
  assert.deepStrictEqual(await l.result, { code: 'abc' });
});

test('loopback reports a refusal and a cancel, and a busy fixed port is a clear error', async () => {
  const st = newState();
  const l = await startLoopback({ expectState: st });
  http.get(`http://127.0.0.1:${l.port}/callback?error=access_denied&state=${st}`, (r) => r.resume());
  assert.deepStrictEqual(await l.result, { error: 'access_denied' });
  const l2 = await startLoopback({ expectState: st });
  l2.close();
  await assert.rejects(l2.result, { code: 'SOCIAL_CANCELLED' });
  const l3 = await startLoopback({ expectState: st });
  await assert.rejects(startLoopback({ expectState: st, port: l3.port }), { code: 'SOCIAL_PORT_BUSY' });
  l3.close();
});

// ---- authorize URLs ---------------------------------------------------------------------------------------

test('YouTube authorize URL carries PKCE, offline access, consent and both scopes', () => {
  const u = new URL(PROVIDERS.youtube.buildAuthUrl({ cred: { clientId: 'cid' }, redirectUri: 'http://127.0.0.1:5555/callback', state: 'S', challenge: 'C' }));
  assert.strictEqual(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const q = u.searchParams;
  assert.strictEqual(q.get('response_type'), 'code');
  assert.strictEqual(q.get('code_challenge_method'), 'S256');
  assert.strictEqual(q.get('code_challenge'), 'C');
  assert.strictEqual(q.get('access_type'), 'offline');
  assert.strictEqual(q.get('prompt'), 'consent');
  assert.strictEqual(q.get('state'), 'S');
  assert.deepStrictEqual(q.get('scope').split(' '), ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/youtube.force-ssl']);
});

test('X authorize URL: PKCE public client, exact redirect, write scopes and offline.access', () => {
  const u = new URL(PROVIDERS.x.buildAuthUrl({ cred: { clientId: 'xid' }, redirectUri: 'http://127.0.0.1:47621/callback', state: 'S', challenge: 'C' }));
  assert.strictEqual(u.origin + u.pathname, 'https://x.com/i/oauth2/authorize');
  assert.strictEqual(u.searchParams.get('redirect_uri'), 'http://127.0.0.1:47621/callback');
  assert.strictEqual(u.searchParams.get('code_challenge_method'), 'S256');
  const scopes = u.searchParams.get('scope').split(' ');
  for (const s of ['tweet.read', 'tweet.write', 'users.read', 'offline.access']) assert.ok(scopes.includes(s), s);
  assert.ok(scopes.includes('media'), 'current media scope name (media.write is its deprecated alias)');
  assert.strictEqual(X.tokenUrl, 'https://api.x.com/2/oauth2/token');
});

// ---- connect ----------------------------------------------------------------------------------------------

test('YouTube connect: opens the Allow page in the chosen profile, stores sealed tokens, no token in the view', async () => {
  const fetch = ytFetch();
  const t = build({ fetch });
  const acct = await t.service.connect({ platform: 'youtube', profileId: 12 });
  assert.strictEqual(t.opened.length, 1);
  assert.strictEqual(t.opened[0].profileId, 12);
  assert.strictEqual(acct.platform, 'youtube');
  assert.strictEqual(acct.externalId, 'UC123');
  assert.strictEqual(acct.handle, '@ali');
  assert.strictEqual(acct.displayName, 'Ali Channel');
  assert.strictEqual(acct.profileId, 12);
  assert.strictEqual(acct.status, 'connected');
  assert.strictEqual(acct.clientRef, 'softglaze');
  assert.ok(!JSON.stringify(acct).includes('yt-access') && !JSON.stringify(acct).includes('yt-refresh'));
  const row = t.prisma.socialAccount.rows[0];
  assert.ok(secretStore.isSealed(row.accessToken) && secretStore.isSealed(row.refreshToken), 'sealed at rest');
  assert.ok(!JSON.stringify(row).includes('yt-access-1'));
  const ex = fetch.calls.find((c) => c.url === GOOGLE.tokenUrl);
  assert.strictEqual(ex.body.grant_type, 'authorization_code');
  assert.strictEqual(ex.body.code, 'the-code');
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(ex.body.redirect_uri));
  assert.ok(ex.body.code_verifier.length >= 43);
  assert.strictEqual(ex.body.client_secret, undefined, 'no secret when none is set');
  assert.ok(!(await t.service.list()).some((a) => 'accessToken' in a || 'refreshToken' in a));
});

test('the verifier sent at exchange matches the challenge in the authorize URL', async () => {
  const fetch = ytFetch();
  const t = build({ fetch });
  await t.service.connect({ platform: 'youtube' });
  const challenge = new URL(t.opened[0].url).searchParams.get('code_challenge');
  const ex = fetch.calls.find((c) => c.url === GOOGLE.tokenUrl);
  assert.strictEqual(challengeOf(ex.body.code_verifier), challenge);
});

test('X connect uses the customer client ID, the fixed port, and no client secret', async () => {
  const fetch = fakeFetch({
    [X.tokenUrl]: () => jsonRes(200, { access_token: 'x-access', refresh_token: 'x-refresh', expires_in: 7200, scope: 'tweet.read tweet.write users.read offline.access media' }),
    'https://api.x.com/2/users/me': () => jsonRes(200, X_ME)
  });
  const t = build({ fetch });
  await t.credentials.set({ x: { clientId: 'customerXClientId123', port: 47655 } });
  const acct = await t.service.connect({ platform: 'x', profileId: 3 });
  assert.strictEqual(acct.handle, '@ali_x');
  assert.strictEqual(acct.clientRef, 'custom');
  const u = new URL(t.opened[0].url);
  assert.strictEqual(u.searchParams.get('client_id'), 'customerXClientId123');
  assert.strictEqual(u.searchParams.get('redirect_uri'), 'http://127.0.0.1:47655/callback');
  const ex = fetch.calls.find((c) => c.url === X.tokenUrl);
  assert.strictEqual(ex.body.client_id, 'customerXClientId123');
  assert.strictEqual(ex.body.client_secret, undefined);
  assert.strictEqual(ex.headers.authorization, undefined);
  const me = fetch.calls.find((c) => c.url.startsWith('https://api.x.com/2/users/me'));
  assert.strictEqual(me.headers.authorization, 'Bearer x-access');
});

test('X without a client ID, and YouTube without any client ID, say what to add', async () => {
  const t = build({ fetch: ytFetch(), google: { clientId: '' } });
  await assert.rejects(t.service.connect({ platform: 'x' }), { code: 'SOCIAL_NEEDS_CLIENT_ID' });
  await assert.rejects(t.service.connect({ platform: 'youtube' }), { code: 'SOCIAL_NEEDS_CLIENT_ID' });
});

test('Instagram, TikTok and LinkedIn are "coming soon"; unknown platforms are refused', async () => {
  const t = build({ fetch: ytFetch() });
  for (const p of ['instagram', 'tiktok', 'linkedin']) await assert.rejects(t.service.connect({ platform: p }), { code: 'SOCIAL_COMING_SOON' });
  await assert.rejects(t.service.connect({ platform: 'myspace' }), { code: 'SOCIAL_BAD_PLATFORM' });
});

test('a refusal on the Allow page and a missing refresh token are reported, nothing is saved', async () => {
  const denied = build({
    fetch: ytFetch(),
    openAuthUrl: async ({ url }) => {
      const u = new URL(url); const r = new URL(u.searchParams.get('redirect_uri'));
      r.searchParams.set('error', 'access_denied'); r.searchParams.set('state', u.searchParams.get('state'));
      setImmediate(() => http.get(r, (x) => x.resume()));
    }
  });
  await assert.rejects(denied.service.connect({ platform: 'youtube' }), { code: 'SOCIAL_DENIED' });
  const noRefresh = build({ fetch: fakeFetch({ [GOOGLE.tokenUrl]: () => jsonRes(200, { access_token: 'a', expires_in: 3600 }) }) });
  await assert.rejects(noRefresh.service.connect({ platform: 'youtube' }), { code: 'SOCIAL_NO_REFRESH' });
  assert.strictEqual(denied.prisma.socialAccount.rows.length + noRefresh.prisma.socialAccount.rows.length, 0);
});

test('a connect that fails to open the page releases the listener and the busy lock', async () => {
  const t = build({ fetch: ytFetch(), openAuthUrl: async () => { throw Object.assign(new Error('no'), { code: 'SOCIAL_PROFILE_OPEN_FAILED' }); } });
  await assert.rejects(t.service.connect({ platform: 'youtube', profileId: 1 }), { code: 'SOCIAL_PROFILE_OPEN_FAILED' });
  await assert.rejects(t.service.connect({ platform: 'youtube', profileId: 1 }), { code: 'SOCIAL_PROFILE_OPEN_FAILED' }, 'not stuck on SOCIAL_BUSY');
});

// ---- maxAccounts and the gate -----------------------------------------------------------------------------

test('maxAccounts: the connect past the cap is refused with a plan limit; reconnecting an existing account is not', async () => {
  const prisma = fakePrisma();
  const first = build({ fetch: ytFetch(), limits: { enabled: true, maxAccounts: 1 }, prisma });
  await first.service.connect({ platform: 'youtube' });
  // a second, different channel on the same database
  const second = build({ fetch: ytFetch({ items: [{ id: 'UC999', snippet: { title: 'Other' } }] }), limits: { enabled: true, maxAccounts: 1 }, prisma });
  await assert.rejects(second.service.connect({ platform: 'youtube' }), (e) => e.code === 'PLAN_LIMIT' && e.planLimit.kind === 'socialAccounts' && e.planLimit.limit === 1 && e.planLimit.used === 1);
  assert.strictEqual(prisma.socialAccount.rows.length, 1);
  // the same channel again is a reconnect, allowed at the cap
  const again = await first.service.connect({ platform: 'youtube' });
  assert.strictEqual(again.externalId, 'UC123');
  assert.strictEqual(prisma.socialAccount.rows.length, 1);
  // unlimited (null) never refuses
  const open = build({ fetch: ytFetch({ items: [{ id: 'UC999', snippet: { title: 'Other' } }] }), limits: { enabled: true, maxAccounts: null }, prisma });
  await open.service.connect({ platform: 'youtube' });
  assert.strictEqual(prisma.socialAccount.rows.length, 2);
});

test('without the add-on the service refuses to connect', async () => {
  const t = build({ fetch: ytFetch(), limits: { enabled: false, maxAccounts: 0 } });
  await assert.rejects(t.service.connect({ platform: 'youtube' }), (e) => e.code === 'PLAN_LIMIT' && e.planLimit.kind === 'social');
});

// The real assertPlanAllows from ipcHandlers.js, run against a limits object.
function realAssertPlanAllows(limits) {
  const src = SRC('src/main/ipcHandlers.js');
  const start = src.indexOf('async function assertPlanAllows(feature)');
  const end = src.indexOf('\nasync function planAllows', start);
  assert.ok(start > 0 && end > start);
  return new Function('currentPlanLimits', 'freePlan', `${src.slice(start, end)}\nreturn assertPlanAllows;`)(async () => limits, freePlan);
}

function handlersFor(social, extra = {}) {
  return createSocialHandlers({
    getPrisma: () => fakePrisma(), readSetting: async (k, f) => f, writeSetting: async () => {}, secretStore,
    currentPlanLimits: async () => ({ social }),
    assertPlanAllows: realAssertPlanAllows({ social }),
    requirePermission: async () => {}, ensureProfileSession: async () => {}, openUrlInSession: async () => true, openExternal: async () => {},
    planLimitError: freePlan.planLimitError, tenantConfig: () => ({}), fetchOffers: async () => [],
    newPkce, newState, startLoopback, ...extra
  });
}

test('gate: every social data channel refuses without the add-on; status and offers still answer', async () => {
  const calls = [];
  const h = handlersFor({ enabled: false, maxAccounts: 0 }, {
    ensureProfileSession: async () => { calls.push('launch'); },
    openExternal: async () => { calls.push('external'); },
    fetchOffers: async () => [{ key: 'social-25', label: 'Up to 25', maxAccounts: 25, amount: 1900, currency: 'usd', interval: 'month' }, { amount: 'x' }]
  });
  for (const name of ['accountsList', 'connect', 'connectCancel', 'reconnect', 'disconnect', 'credentialsGet', 'credentialsSet']) {
    await assert.rejects(h.handlers[name]({ platform: 'youtube', id: 1, profileId: 1 }), (e) => e.code === 'PLAN_LIMIT' && e.planLimit.kind === 'social', name);
  }
  assert.deepStrictEqual(calls, [], 'nothing was launched or opened');
  const status = await h.handlers.status();
  assert.strictEqual(status.enabled, false);
  assert.strictEqual(status.used, 0);
  const offers = await h.handlers.offers();
  assert.deepStrictEqual(offers.offers, [{ key: 'social-25', label: 'Up to 25', maxAccounts: 25, platforms: ['tiktok', 'instagram', 'youtube', 'facebook', 'x', 'linkedin'], description: null, months: null, amount: 1900, currency: 'USD', interval: 'month' }]);
  h.service.stopScheduler();
});

test('gate: with the add-on the list answers, and changing things needs settings.manage', async () => {
  const perms = [];
  const h = handlersFor({ enabled: true, maxAccounts: 5 }, { requirePermission: async (a) => { perms.push(a); } });
  assert.deepStrictEqual(await h.handlers.accountsList(), { accounts: [] });
  await h.handlers.credentialsSet({ x: { clientId: '' } });
  assert.ok(perms.includes('settings.manage'));
  await assert.rejects(h.handlers.disconnect({ id: 'abc' }), TypeError);
  assert.strictEqual((await h.handlers.status()).maxAccounts, 5);
  h.service.stopScheduler();
});

// ---- refresh ----------------------------------------------------------------------------------------------

test('refresh renews a token that is about to expire and keeps the status', async () => {
  const t = build({ fetch: ytFetch() });
  const a = await t.service.connect({ platform: 'youtube' });
  assert.deepStrictEqual(await t.service.refreshAccount(a.id), { ok: true, status: 'connected', skipped: true }, 'not due yet');
  t.setClock(t.clock() + 55 * 60 * 1000); // 5 minutes left
  assert.deepStrictEqual(await t.service.refreshAccount(a.id), { ok: true, status: 'connected' });
  const row = t.prisma.socialAccount.rows[0];
  assert.strictEqual(secretStore.open(row.accessToken), 'yt-access-2');
  assert.strictEqual(secretStore.open(row.refreshToken), 'yt-refresh-1', 'Google keeps the refresh token');
  assert.strictEqual(await t.service.getAccessToken(a.id), 'yt-access-2');
});

test('X rotates the refresh token: the new one is stored and the client ID is sent without a secret', async () => {
  const fetch = fakeFetch({
    [X.tokenUrl]: ({ body }) => (body.grant_type === 'refresh_token'
      ? (body.refresh_token === 'x-refresh-1' ? jsonRes(200, { access_token: 'x-access-2', refresh_token: 'x-refresh-2', expires_in: 7200 }) : jsonRes(400, { error: 'invalid_request' }))
      : jsonRes(200, { access_token: 'x-access-1', refresh_token: 'x-refresh-1', expires_in: 7200 })),
    'https://api.x.com/2/users/me': () => jsonRes(200, X_ME)
  });
  const t = build({ fetch });
  await t.credentials.set({ x: { clientId: 'customerXClientId123' } });
  const a = await t.service.connect({ platform: 'x' });
  t.setClock(t.clock() + 2 * 3600 * 1000);
  assert.strictEqual((await t.service.refreshAccount(a.id)).ok, true);
  assert.strictEqual(secretStore.open(t.prisma.socialAccount.rows[0].refreshToken), 'x-refresh-2');
  const rf = fetch.calls.find((c) => c.body && c.body.grant_type === 'refresh_token');
  assert.strictEqual(rf.body.client_id, 'customerXClientId123');
  assert.strictEqual(rf.body.client_secret, undefined);
});

test('invalid_grant marks the account needs_reconnect and stops refreshing it', async () => {
  const fetch = fakeFetch({
    [GOOGLE.tokenUrl]: ({ body }) => (body.grant_type === 'refresh_token'
      ? jsonRes(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
      : jsonRes(200, { access_token: 'a', refresh_token: 'r', expires_in: 3600 })),
    'https://www.googleapis.com/youtube/v3/channels': () => jsonRes(200, YT_ME)
  });
  const t = build({ fetch });
  const a = await t.service.connect({ platform: 'youtube' });
  t.setClock(t.clock() + 3500 * 1000);
  assert.deepStrictEqual(await t.service.refreshAccount(a.id), { ok: false, status: 'needs_reconnect' });
  assert.strictEqual(t.prisma.socialAccount.rows[0].status, 'needs_reconnect');
  const before = fetch.calls.length;
  assert.strictEqual((await t.service.refreshAccount(a.id)).skipped, true);
  assert.strictEqual(fetch.calls.length, before, 'no further calls for a dead account');
  await assert.rejects(t.service.getAccessToken(a.id), { code: 'SOCIAL_NEEDS_RECONNECT' });
});

test('a network error or a 503 on refresh keeps the account connected for the next sweep', async () => {
  let mode = 'down';
  const fetch = fakeFetch({
    [GOOGLE.tokenUrl]: ({ body }) => {
      if (body.grant_type !== 'refresh_token') return jsonRes(200, { access_token: 'a', refresh_token: 'r', expires_in: 3600 });
      if (mode === 'down') throw new Error('ENOTFOUND');
      if (mode === '503') return jsonRes(503, {});
      return jsonRes(200, { access_token: 'a3', expires_in: 3600 });
    },
    'https://www.googleapis.com/youtube/v3/channels': () => jsonRes(200, YT_ME)
  });
  const t = build({ fetch });
  const a = await t.service.connect({ platform: 'youtube' });
  t.setClock(t.clock() + 3500 * 1000);
  assert.deepStrictEqual(await t.service.refreshAccount(a.id), { ok: false, status: 'connected', transient: true });
  mode = '503';
  assert.deepStrictEqual(await t.service.refreshAccount(a.id), { ok: false, status: 'connected', transient: true });
  assert.strictEqual(t.prisma.socialAccount.rows[0].status, 'connected');
  mode = 'ok';
  assert.strictEqual((await t.service.refreshAccount(a.id)).ok, true);
});

test('the sweep refreshes only due accounts and does nothing when the add-on is off', async () => {
  const t = build({ fetch: ytFetch() });
  await t.service.connect({ platform: 'youtube' });
  assert.deepStrictEqual(await t.service.refreshDue(), { checked: 0, refreshed: 0, needsReconnect: 0 });
  t.setClock(t.clock() + 3500 * 1000);
  assert.deepStrictEqual(await t.service.refreshDue(), { checked: 1, refreshed: 1, needsReconnect: 0 });
  const off = createSocialService({
    prisma: t.prisma, secretStore, fetch: ytFetch(), credentials: t.credentials, getLimits: async () => ({ enabled: false, maxAccounts: 0 }),
    startLoopback, newPkce, newState, planLimitError: freePlan.planLimitError, openAuthUrl: async () => {}, now: () => t.clock() + 99 * 3600 * 1000
  });
  assert.strictEqual((await off.refreshDue()).checked, 0);
});

test('no token or code is ever written to the console during connect and refresh', async () => {
  const logged = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  for (const k of Object.keys(orig)) console[k] = (...a) => logged.push(a.join(' '));
  try {
    const t = build({ fetch: ytFetch() });
    const a = await t.service.connect({ platform: 'youtube' });
    t.setClock(t.clock() + 3500 * 1000);
    await t.service.refreshAccount(a.id);
  } finally { Object.assign(console, orig); }
  assert.ok(!/yt-access|yt-refresh|the-code/.test(logged.join('\n')));
  for (const f of ['providers.js', 'service.js', 'loopback.js', 'credentials.js', 'register.js']) {
    assert.ok(!/console\.(log|error|warn|info|debug)/.test(SRC(`src/main/social/${f}`)), `${f} does not log`);
  }
});

test('disconnect revokes at the platform best-effort and always removes the row', async () => {
  const t = build({ fetch: ytFetch() });
  const a = await t.service.connect({ platform: 'youtube' });
  assert.deepStrictEqual(await t.service.disconnect({ id: a.id }), { removed: true });
  assert.strictEqual(t.prisma.socialAccount.rows.length, 0);
  const t2 = build({
    fetch: fakeFetch({
      [GOOGLE.tokenUrl]: () => jsonRes(200, { access_token: 'a', refresh_token: 'r', expires_in: 3600 }),
      'https://www.googleapis.com/youtube/v3/channels': () => jsonRes(200, YT_ME),
      [GOOGLE.revokeUrl]: () => { throw new Error('offline'); }
    })
  });
  const b = await t2.service.connect({ platform: 'youtube' });
  assert.deepStrictEqual(await t2.service.disconnect({ id: b.id }), { removed: true });
  assert.deepStrictEqual(await t2.service.disconnect({ id: 999 }), { removed: false });
});

test('reconnect keeps the profile and refuses a different account', async () => {
  const t = build({ fetch: ytFetch() });
  const a = await t.service.connect({ platform: 'youtube', profileId: 4 });
  t.prisma.socialAccount.rows[0].status = 'needs_reconnect';
  const ok = await t.service.reconnect({ id: a.id });
  assert.strictEqual(ok.status, 'connected');
  assert.strictEqual(ok.profileId, 4, 'reconnects from the same profile');
  assert.strictEqual(t.opened[t.opened.length - 1].profileId, 4);
  t.prisma.socialAccount.rows[0].externalId = 'UC-OLD';
  await assert.rejects(t.service.reconnect({ id: a.id }), { code: 'SOCIAL_WRONG_ACCOUNT' });
});

// ---- developer credentials --------------------------------------------------------------------------------

test('credentials are sealed in settings, validated, and the secret never leaves the store', async () => {
  const settings = memorySettings();
  const store = createCredentialStore({ settings, secretStore, defaultGoogle: () => ({ clientId: '' }) });
  await assert.rejects(store.set({ x: { clientId: 'bad id with spaces' } }), { code: 'SOCIAL_BAD_CREDENTIALS' });
  await assert.rejects(store.set({ x: { clientId: 'validClientId1234', port: 80 } }), { code: 'SOCIAL_BAD_CREDENTIALS' });
  const v = await store.set({ x: { clientId: 'validClientId1234', port: 50001 }, google: { clientId: 'mine.apps.googleusercontent.com', clientSecret: 'GOCSPX-secret' } });
  assert.deepStrictEqual(v.x, { clientId: 'validClientId1234', port: 50001, redirectUri: 'http://127.0.0.1:50001/callback' });
  assert.deepStrictEqual(v.google, { clientId: 'mine.apps.googleusercontent.com', hasSecret: true, defaultAvailable: false });
  assert.ok(!JSON.stringify(v).includes('GOCSPX'));
  const stored = settings.m.get('socialCredentials');
  assert.ok(secretStore.isSealed(stored));
  assert.ok(!stored.includes('GOCSPX') && !stored.includes('validClientId'));
  // omitting the secret keeps it; '' removes it
  await store.set({ google: { clientId: 'mine.apps.googleusercontent.com' } });
  assert.strictEqual((await store.resolve('youtube')).cred.clientSecret, 'GOCSPX-secret');
  await store.set({ google: { clientId: 'mine.apps.googleusercontent.com', clientSecret: '' } });
  assert.strictEqual((await store.view()).google.hasSecret, false);
  await store.set({ x: null });
  assert.strictEqual(await store.resolve('x'), null);
  assert.strictEqual((await store.view()).x.clientId, '');
});

test('YouTube credential order: the customer client first, else the SoftGlaze default, else none', async () => {
  const withDefault = createCredentialStore({ settings: memorySettings(), secretStore, defaultGoogle: () => ({ clientId: 'sg.apps.googleusercontent.com', clientSecret: 'sgs' }) });
  assert.strictEqual((await withDefault.resolve('youtube')).ref, 'softglaze');
  await withDefault.set({ google: { clientId: 'customer.apps.googleusercontent.com' } });
  assert.strictEqual((await withDefault.resolve('youtube')).ref, 'custom');
  assert.strictEqual((await withDefault.resolveRef('youtube', 'softglaze')).cred.clientId, 'sg.apps.googleusercontent.com', 'a refresh uses the client the grant came from');
  const none = createCredentialStore({ settings: memorySettings(), secretStore, defaultGoogle: () => ({ clientId: '' }) });
  assert.strictEqual(await none.resolve('youtube'), null);
  assert.strictEqual(await none.resolve('x'), null);
});

test('tenantConfig reads SG_GOOGLE_YT_CLIENT_ID in an unpackaged run', () => {
  const { spawnSync } = require('node:child_process');
  const r = spawnSync(process.execPath, ['-e', "console.log(require('./src/main/tenantConfig').tenantConfig().googleYoutubeClientId)"], {
    cwd: path.join(__dirname, '..'), env: { ...process.env, SG_GOOGLE_YT_CLIENT_ID: 'abc.apps.googleusercontent.com' }, encoding: 'utf8'
  });
  assert.strictEqual(r.stdout.trim(), 'abc.apps.googleusercontent.com');
});

// ---- wiring -----------------------------------------------------------------------------------------------

test('the channel lists in channels.js, ipcHandlers.js and preload.js agree and every channel is registered', () => {
  const ipc = SRC('src/main/ipcHandlers.js');
  const pre = SRC('src/preload/preload.js');
  for (const [name, ch] of Object.entries(SOCIAL_CHANNELS)) {
    assert.ok(ipc.includes(`${name}: '${ch}'`), `ipcHandlers CHANNELS ${name}`);
    assert.ok(pre.includes(`${name}: '${ch}'`), `preload CHANNELS ${name}`);
    assert.ok(ipc.includes(`registerHandler(CHANNELS.${name},`), `registered ${name}`);
  }
  for (const ch of SOCIAL_ACTION_CHANNELS) assert.strictEqual(featureGate.featureForChannel(ch), 'social');
  assert.strictEqual(featureGate.featureForChannel(SOCIAL_CHANNELS.SOCIAL_STATUS), null, 'status stays readable for the locked state');
});

test('the migration creates the table the schema describes', () => {
  const sql = SRC('prisma/migrations/20261215000000_social_accounts/migration.sql');
  const schema = SRC('prisma/schema.prisma');
  assert.match(schema, /model SocialAccount \{/);
  for (const col of ['platform', 'profileId', 'externalId', 'handle', 'displayName', 'avatarUrl', 'accessToken', 'refreshToken', 'expiresAt', 'scopes', 'status', 'clientRef', 'createdAt', 'updatedAt']) {
    assert.ok(sql.includes(`"${col}"`), col);
  }
  assert.match(sql, /UNIQUE INDEX "SocialAccount_platform_externalId_key"/);
  assert.match(sql, /ON DELETE SET NULL/);
});

test('accounts are grouped by profile: one person row with their platforms', async () => {
  const { groupByProfile } = await import('../src/renderer/lib/socialUi.mjs');
  const accounts = [
    { id: 1, platform: 'youtube', profileId: 2, profileTitle: 'Ali' },
    { id: 2, platform: 'x', profileId: 2, profileTitle: 'Ali' },
    { id: 3, platform: 'youtube', profileId: 1, profileTitle: 'Bea' },
    { id: 4, platform: 'x', profileId: null }
  ];
  const g = groupByProfile(accounts, [{ id: 1, title: 'Bea' }, { id: 2, title: 'Ali' }, { id: 3, title: 'Cy' }], [3, 99]);
  assert.deepStrictEqual(g.map((p) => [p.profileId, p.title, p.count]), [[2, 'Ali', 2], [1, 'Bea', 1], [3, 'Cy', 0], [null, '', 1]]);
  assert.deepStrictEqual(Object.keys(g[0].byPlatform).sort(), ['x', 'youtube']);
});

test('every key the page asks for exists in the English social namespace, with matching placeholders', () => {
  const en = JSON.parse(SRC('src/renderer/i18n/locales/en/social.json'));
  const get = (k) => k.split('.').reduce((o, p) => (o == null ? o : o[p]), en);
  const own = [...SRC('src/renderer/pages/SocialPage.jsx').matchAll(/\bt\('([a-zA-Z_.]+)'/g)].map((m) => m[1]);
  for (const k of own) assert.strictEqual(typeof get(k), 'string', `social:${k}`);
  assert.match(get('locked.upTo'), /\{\{max\}\}/);
  assert.match(get('people.count'), /\{\{n\}\}/);
  for (const kind of ['social', 'socialAccounts']) { assert.strictEqual(typeof get(`limit.${kind}.title`), 'string'); assert.strictEqual(typeof get(`limit.${kind}.body`), 'string'); }
  assert.strictEqual(typeof get('errors.SOCIAL_NEEDS_CLIENT_ID'), 'string');
  for (const code of ['SOCIAL_NEEDS_CLIENT_ID', 'SOCIAL_COMING_SOON', 'SOCIAL_DENIED', 'SOCIAL_TIMEOUT', 'SOCIAL_CANCELLED', 'SOCIAL_PORT_BUSY', 'SOCIAL_BUSY', 'SOCIAL_WRONG_ACCOUNT', 'SOCIAL_NO_REFRESH', 'SOCIAL_NO_CHANNEL', 'SOCIAL_PROFILE_OPEN_FAILED']) assert.strictEqual(typeof get(`errors.${code}`), 'string', code);
  for (const s of ['connected', 'needs_reconnect', 'revoked']) assert.strictEqual(typeof get(`status.${s}`), 'string');
});

test('every locale has every English social key with the same placeholders', () => {
  const flat = (o, pre = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v, `${pre}${k}.`) : [[`${pre}${k}`, v]]));
  const en = new Map(flat(JSON.parse(SRC('src/renderer/i18n/locales/en/social.json'))));
  const ph = (v) => (String(v).match(/\{\{\w+\}\}/g) || []).sort().join(',');
  const dirs = fs.readdirSync(path.join(__dirname, '..', 'src/renderer/i18n/locales'));
  assert.strictEqual(dirs.length, 18);
  for (const d of dirs) {
    const loc = new Map(flat(JSON.parse(SRC(`src/renderer/i18n/locales/${d}/social.json`))));
    for (const [k, v] of en) { assert.ok(loc.has(k), `${d}: ${k}`); assert.strictEqual(ph(loc.get(k)), ph(v), `${d}: ${k} placeholders`); }
  }
});

test('reconnect after Disconnect: the posts made with the removed account move to the new one (same person, same platform)', async () => {
  const prisma = fakePrisma();
  const calls = [];
  prisma.socialPostTarget = { async updateMany(q) { calls.push(q); return { count: 2 }; } };
  const t = build({ fetch: ytFetch(), prisma });
  const first = await t.service.connect({ platform: 'youtube', profileId: 12 });
  await t.service.disconnect({ id: first.id });
  const again = await t.service.connect({ platform: 'youtube', profileId: 12 });
  const last = calls[calls.length - 1];
  assert.deepStrictEqual(last.data, { socialAccountId: again.id });
  assert.strictEqual(last.where.platform, 'youtube');
  assert.deepStrictEqual(last.where.post, { is: { profileId: 12 } });
  assert.ok(last.where.socialAccountId.notIn.includes(again.id) && !last.where.socialAccountId.notIn.includes(first.id), 'only ids that no longer exist are moved');
  // without a person nothing is moved, and a failing relink never blocks the connect
  prisma.socialPostTarget.updateMany = async () => { throw new Error('db busy'); };
  await t.service.disconnect({ id: again.id });
  assert.ok(await t.service.connect({ platform: 'youtube', profileId: 12 }));
});

test('relinkAll at start moves orphaned posts to each connected account', async () => {
  const prisma = fakePrisma();
  const calls = [];
  prisma.socialPostTarget = { async updateMany(q) { calls.push(q); return { count: 0 }; } };
  const t = build({ fetch: ytFetch(), prisma });
  const a = await t.service.connect({ platform: 'youtube', profileId: 12 });
  calls.length = 0;
  await t.service.relinkAll();
  assert.deepStrictEqual(calls.map((c) => c.data), [{ socialAccountId: a.id }]);
});
