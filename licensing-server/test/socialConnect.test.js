'use strict';
// Social Publisher connect relay (src/social/*, src/routes/social.js) with a mocked platform (fetch).
const h = require('./helpers/harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const P = require('../src/social/platforms');

const DAY = 86400000;
const { db, call } = h;
const b64 = (b) => Buffer.from(b).toString('base64url');
const pkce = () => { const verifier = b64(crypto.randomBytes(32)); return { verifier, challenge: b64(crypto.createHash('sha256').update(verifier).digest()) }; };
let seq = 0;

// ---- the fake platforms ----
const seen = [];
let respond = null;
const json = (status, body) => ({ status, json: async () => body });
P.setFetchForTests(async (url, init = {}) => {
  const u = new URL(url);
  seen.push({ url: String(url), method: init.method || 'GET', body: init.body ? String(init.body) : '', headers: init.headers || {} });
  if (respond) { const r = respond(u, init); if (r) return r; }
  const p = u.pathname;
  if (u.host === 'api.instagram.com') return json(200, { data: [{ access_token: 'IGshort', user_id: '1789', permissions: 'instagram_business_basic,instagram_business_content_publish' }] });
  if (u.host === 'graph.instagram.com' && p === '/access_token') return json(200, { access_token: 'IGlong', token_type: 'bearer', expires_in: 5184000 });
  if (u.host === 'graph.instagram.com' && p === '/me') return json(200, { user_id: '1789', username: 'ali.reels', name: 'Ali', account_type: 'BUSINESS', profile_picture_url: 'https://cdn.example/ig.jpg' });
  if (u.host === 'graph.facebook.com' && p.endsWith('/oauth/access_token')) return json(200, { access_token: u.searchParams.get('fb_exchange_token') ? 'FBlong' : 'FBshort', expires_in: 5000000 });
  if (u.host === 'graph.facebook.com' && p.endsWith('/me/accounts')) return json(200, { data: [
    { id: 'p1', name: 'No IG', access_token: 'PT0' },
    { id: 'p2', name: 'Ali Page', access_token: 'PAGETOKEN', instagram_business_account: { id: '178900', username: 'ali.pro', name: 'Ali Pro', profile_picture_url: 'https://cdn.example/p.jpg' } }
  ] });
  if (u.host === 'open.tiktokapis.com' && p === '/v2/oauth/token/') {
    const body = new URLSearchParams(init.body);
    if (body.get('grant_type') === 'refresh_token') return body.get('refresh_token') === 'DEAD' ? json(400, { error: 'invalid_grant', error_description: 'x' }) : json(200, { access_token: 'TTnew', refresh_token: 'TTrefresh2', expires_in: 7200, refresh_expires_in: 15552000, scope: 'user.info.basic,video.publish,video.list' });
    return json(200, { access_token: 'TTaccess', refresh_token: 'TTrefresh', expires_in: 7200, refresh_expires_in: 15552000, open_id: 'open-1', scope: 'user.info.basic,video.publish,video.list', token_type: 'Bearer' });
  }
  if (u.host === 'open.tiktokapis.com' && p === '/v2/user/info/') return json(200, { data: { user: { open_id: 'open-1', display_name: 'Ali TikTok', avatar_url: 'https://cdn.example/t.jpg' } }, error: { code: 'ok' } });
  if (u.host === 'www.linkedin.com' && p === '/oauth/v2/accessToken') return json(200, { access_token: 'LIaccess', expires_in: 5184000, scope: init.body.includes('refresh_token') ? 'w_member_social' : `openid,profile,w_member_social${process.env.SOCIAL_LINKEDIN_ORGS ? ',w_organization_social,r_organization_social,r_organization_admin' : ''}` });
  if (u.host === 'api.linkedin.com' && p === '/v2/userinfo') return json(200, { sub: 'abc123', name: 'Ali Member', picture: 'https://cdn.example/l.jpg' });
  if (u.host === 'api.linkedin.com' && p === '/rest/organizationAcls') return json(200, { elements: [{ organization: 'urn:li:organization:777', role: 'ADMINISTRATOR', state: 'APPROVED' }] });
  if (u.host === 'api.linkedin.com' && p === '/rest/organizations/777') return json(200, { localizedName: 'Ali Co', vanityName: 'alico' });
  return json(404, {});
});

let inst;
const ENV = {
  SOCIAL_FACEBOOK_APP_ID: 'fbid', SOCIAL_FACEBOOK_APP_SECRET: 'fbsecret', SOCIAL_INSTAGRAM_APP_ID: 'igid', SOCIAL_INSTAGRAM_APP_SECRET: 'igsecret',
  SOCIAL_TIKTOK_CLIENT_KEY: 'tkkey', SOCIAL_TIKTOK_CLIENT_SECRET: 'tksecret', SOCIAL_LINKEDIN_CLIENT_ID: 'liid', SOCIAL_LINKEDIN_CLIENT_SECRET: 'lisecret'
};
const setEnv = () => Object.assign(process.env, ENV);
const clearEnv = () => { for (const k of Object.keys(ENV)) delete process.env[k]; delete process.env.SOCIAL_LINKEDIN_ORGS; delete process.env.SOCIAL_FACEBOOK_CONFIG_ID; delete process.env.SOCIAL_FACEBOOK_PAGES_CONFIG_ID; };

test.before(async () => {
  await h.start();
  await h.seedTenant('tenant1');
  await require('../src/addons/service').ensureAddons(db, 'tenant1');
  inst = await h.newInstall('tenant1', 'social-relay');
  await db.license.create({ data: { tenantId: 'tenant1', installId: inst.installId, tier: 'pro', plan: 'pro', status: 'active', currentPeriodEnd: new Date(Date.now() + 30 * DAY) } });
  await db.addonGrant.create({ data: { tenantId: 'tenant1', installId: inst.installId, addonKey: 'social-25', kind: 'social', maxAccounts: 25, status: 'active', currentPeriodEnd: new Date(Date.now() + 30 * DAY) } });
  setEnv();
});
test.after(() => h.stop());

async function begin(platform, extra = {}) {
  const k = pkce();
  const appState = b64(crypto.randomBytes(18));
  const port = 40000 + (++seq);
  const r = await call('POST', '/v1/social/connect/start', { body: { tenantId: 'tenant1', ...inst, platform, codeChallenge: k.challenge, appState, appRedirect: `http://127.0.0.1:${port}/callback`, ...extra } });
  return { r, k, appState, port };
}
// The platform sends the browser back; -> the redirect the server answers with.
async function comeBack(route, authUrl, query = {}) {
  const state = new URL(authUrl).searchParams.get('state');
  return call('GET', `/v1/social/callback/${route}?${new URLSearchParams({ state, code: 'THECODE', ...query }).toString()}`, { redirect: 'manual' });
}
const loc = (res) => new URL(res.headers.get('location'));
const claim = (handoff, verifier, over = {}) => call('POST', '/v1/social/connect/claim', { body: { tenantId: 'tenant1', ...inst, handoff, codeVerifier: verifier, ...over } });

test('platforms: booleans for what the server has set up, no secrets', async () => {
  let r = await call('GET', '/v1/social/platforms?tenantId=tenant1');
  assert.deepEqual(r.json, { instagram: { facebook: true, instagram: true }, facebook: true, tiktok: true, linkedin: true });
  clearEnv();
  r = await call('GET', '/v1/social/platforms?tenantId=tenant1');
  assert.deepEqual(r.json, { instagram: { facebook: false, instagram: false }, facebook: false, tiktok: false, linkedin: false });
  assert.equal((await call('GET', '/v1/social/platforms?tenantId=nope')).status, 404);
  setEnv();
});

test('start: missing config is 503 platform_not_configured', async () => {
  clearEnv();
  const { r } = await begin('tiktok');
  assert.equal(r.status, 503);
  assert.equal(r.json.error, 'platform_not_configured');
  setEnv();
});

test('start: needs the add-on, a valid install, a loopback redirect and a PKCE challenge', async () => {
  const k = pkce();
  const base = { tenantId: 'tenant1', ...inst, platform: 'tiktok', codeChallenge: k.challenge, appState: b64(crypto.randomBytes(18)), appRedirect: 'http://127.0.0.1:41000/callback' };
  assert.equal((await call('POST', '/v1/social/connect/start', { body: { ...base, installSecret: 'wrong' } })).status, 401);
  assert.equal((await call('POST', '/v1/social/connect/start', { body: { ...base, appRedirect: 'https://evil.example/callback' } })).status, 400);
  assert.equal((await call('POST', '/v1/social/connect/start', { body: { ...base, appRedirect: 'http://127.0.0.1:41000/other' } })).status, 400);
  assert.equal((await call('POST', '/v1/social/connect/start', { body: { ...base, codeChallenge: 'short' } })).status, 400);
  assert.equal((await call('POST', '/v1/social/connect/start', { body: { ...base, platform: 'youtube' } })).status, 400);
  const other = await h.newInstall('tenant1', 'no-addon');
  const r = await call('POST', '/v1/social/connect/start', { body: { ...base, ...other } });
  assert.equal(r.status, 403);
  assert.equal(r.json.error, 'addon_required');
});

test('TikTok: authorize URL, code exchange with the secret, handoff to the loopback, one claim', async () => {
  const { r, k, appState, port } = await begin('tiktok');
  assert.equal(r.status, 200);
  const u = new URL(r.json.authUrl);
  assert.equal(`${u.origin}${u.pathname}`, 'https://www.tiktok.com/v2/auth/authorize/');
  assert.equal(u.searchParams.get('client_key'), 'tkkey');
  assert.equal(u.searchParams.get('scope'), 'user.info.basic,video.publish,video.list');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://api.test/v1/social/callback/tiktok');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.ok(!u.searchParams.has('code_challenge'), 'the web flow documents no PKCE parameters');
  assert.notEqual(u.searchParams.get('state'), appState, 'the platform sees the relay state, not the app state');

  seen.length = 0;
  const back = await comeBack('tiktok', r.json.authUrl);
  assert.equal(back.status, 302);
  const to = loc(back);
  assert.equal(`${to.origin}${to.pathname}`, `http://127.0.0.1:${port}/callback`);
  assert.equal(to.searchParams.get('state'), appState);
  const handoff = to.searchParams.get('code');
  assert.ok(handoff && !/TT/.test(handoff), 'the redirect carries a handoff code, never a token');
  assert.ok(!back.headers.get('location').includes('TTaccess'));
  const tokenCall = seen.find((s) => s.url.includes('/v2/oauth/token/'));
  const form = new URLSearchParams(tokenCall.body);
  assert.deepEqual([form.get('client_key'), form.get('client_secret'), form.get('grant_type'), form.get('code'), form.get('redirect_uri')], ['tkkey', 'tksecret', 'authorization_code', 'THECODE', 'https://api.test/v1/social/callback/tiktok']);

  // the handoff alone is useless: wrong verifier, wrong install, then the right claim, then it is gone
  assert.equal((await claim(handoff, pkce().verifier)).status, 400);
  const stranger = await h.newInstall('tenant1', 'stranger');
  assert.equal((await claim(handoff, k.verifier, stranger)).status, 400);
  const ok = await claim(handoff, k.verifier);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.platform, 'tiktok');
  const a = ok.json.accounts[0];
  assert.deepEqual([a.externalId, a.displayName, a.accessToken, a.refreshToken, a.kind], ['open-1', 'Ali TikTok', 'TTaccess', 'TTrefresh', 'user']);
  assert.ok(a.expiresAt && a.refreshExpiresAt);
  assert.deepEqual(a.scopes, ['user.info.basic', 'video.publish', 'video.list']);
  assert.equal((await claim(handoff, k.verifier)).status, 400, 'single use');
  assert.equal((await db.socialConnect.findMany({ where: { installId: inst.installId } })).filter((x) => x.resultSealed).length, 0, 'nothing is kept');
});

test('the handoff expires after 5 minutes', async () => {
  const { r, k } = await begin('tiktok');
  const handoff = loc(await comeBack('tiktok', r.json.authUrl)).searchParams.get('code');
  const row = (await db.socialConnect.findMany({ where: { installId: inst.installId } })).find((x) => x.resultSealed);
  assert.ok(new Date(row.expiresAt).getTime() - Date.now() <= 5 * 60000 + 2000);
  await db.socialConnect.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await claim(handoff, k.verifier)).status, 400);
});

test('callback: unknown or reused state, wrong route and a denied consent', async () => {
  assert.equal((await call('GET', '/v1/social/callback/tiktok?state=nope&code=x')).status, 400);
  assert.equal((await call('GET', '/v1/social/callback/unknown?state=nope&code=x')).status, 404);
  const { r } = await begin('tiktok');
  assert.equal((await comeBack('linkedin', r.json.authUrl)).status, 400, 'a state only works on its own platform route');
  assert.equal((await comeBack('tiktok', r.json.authUrl)).status, 302);
  assert.equal((await comeBack('tiktok', r.json.authUrl)).status, 400, 'state is single use');
  const d = await begin('linkedin');
  const denied = await call('GET', `/v1/social/callback/linkedin?state=${new URL(d.r.json.authUrl).searchParams.get('state')}&error=user_cancelled_authorize`, { redirect: 'manual' });
  assert.equal(denied.status, 302);
  assert.equal(loc(denied).searchParams.get('error'), 'access_denied');
  assert.equal(loc(denied).searchParams.get('state'), d.appState);
});

test('TikTok refresh with the secret; a dead refresh token is a 400 with the platform error', async () => {
  const body = { tenantId: 'tenant1', ...inst, platform: 'tiktok', refreshToken: 'TTrefresh' };
  const r = await call('POST', '/v1/social/refresh', { body });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.accessToken, r.json.refreshToken], ['TTnew', 'TTrefresh2']);
  const dead = await call('POST', '/v1/social/refresh', { body: { ...body, refreshToken: 'DEAD' } });
  assert.equal(dead.status, 400);
  assert.equal(dead.json.oauthError, 'invalid_grant');
  assert.equal((await call('POST', '/v1/social/refresh', { body: { ...body, platform: 'instagram' } })).json.error, 'refresh_not_needed');
  const other = await h.newInstall('tenant1', 'no-addon-2');
  assert.equal((await call('POST', '/v1/social/refresh', { body: { ...body, ...other } })).status, 403);
});

test('Instagram via Facebook Login for Business: Page token, no expiry, the Page with an IG account', async () => {
  const { r, k } = await begin('instagram', { variant: 'facebook' });
  assert.equal(r.json.variant, 'facebook');
  const u = new URL(r.json.authUrl);
  assert.equal(`${u.origin}${u.pathname}`, 'https://www.facebook.com/v27.0/dialog/oauth');
  assert.equal(u.searchParams.get('client_id'), 'fbid');
  assert.equal(u.searchParams.get('scope'), 'instagram_basic,instagram_content_publish,pages_read_engagement,pages_show_list,business_management,instagram_manage_insights');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://api.test/v1/social/callback/instagram');
  const handoff = loc(await comeBack('instagram', r.json.authUrl)).searchParams.get('code');
  const ok = await claim(handoff, k.verifier);
  assert.equal(ok.json.variant, 'facebook');
  assert.equal(ok.json.accounts.length, 1);
  const a = ok.json.accounts[0];
  assert.deepEqual([a.externalId, a.handle, a.displayName, a.accessToken, a.expiresAt, a.kind], ['178900', '@ali.pro', 'Ali Pro', 'PAGETOKEN', null, 'page']);
  assert.ok(seen.some((s) => s.url.includes('fb_exchange_token=FBshort') && s.url.includes('client_secret=fbsecret')), 'long-lived exchange uses the secret on the server');
});

test('Instagram via Instagram Login: short to long-lived exchange with the secret, 60-day expiry, professional only', async () => {
  const { r, k } = await begin('instagram', { variant: 'instagram' });
  assert.equal(r.json.variant, 'instagram');
  const u = new URL(r.json.authUrl);
  assert.equal(`${u.origin}${u.pathname}`, 'https://www.instagram.com/oauth/authorize');
  assert.equal(u.searchParams.get('scope'), 'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://api.test/v1/social/callback/instagram-login');
  seen.length = 0;
  const handoff = loc(await comeBack('instagram-login', r.json.authUrl, { code: 'IGCODE#_' })).searchParams.get('code');
  assert.ok(new URLSearchParams(seen.find((s) => s.url.startsWith('https://api.instagram.com/oauth/access_token')).body).get('code') === 'IGCODE', 'the "#_" suffix is stripped');
  assert.ok(seen.some((s) => s.url.includes('ig_exchange_token') && s.url.includes('client_secret=igsecret')));
  const a = (await claim(handoff, k.verifier)).json.accounts[0];
  assert.deepEqual([a.externalId, a.handle, a.accessToken, a.refreshToken, a.kind], ['1789', '@ali.reels', 'IGlong', null, 'user']);
  assert.ok(new Date(a.expiresAt).getTime() > Date.now() + 50 * DAY);

  respond = (u2) => (u2.host === 'graph.instagram.com' && u2.pathname === '/me' ? json(200, { user_id: '5', username: 'x', account_type: 'PERSONAL' }) : null);
  const p = await begin('instagram', { variant: 'instagram' });
  const back = loc(await comeBack('instagram-login', p.r.json.authUrl));
  respond = null;
  assert.equal(back.searchParams.get('error'), 'instagram_not_professional');
});

test('Instagram: a Facebook login with no linked Instagram account says so', async () => {
  respond = (u) => (u.host === 'graph.facebook.com' && u.pathname.endsWith('/me/accounts') ? json(200, { data: [{ id: 'p1', name: 'x', access_token: 't' }] }) : null);
  const { r } = await begin('instagram', { variant: 'facebook' });
  const back = loc(await comeBack('instagram', r.json.authUrl));
  respond = null;
  assert.equal(back.searchParams.get('error'), 'no_instagram_account');
});

test('Instagram, Unified Login: a system-user token reads the shared Instagram accounts and publishes with that token', async () => {
  respond = (u) => {
    if (u.host !== 'graph.facebook.com') return null;
    if (u.pathname.endsWith('/oauth/access_token')) return u.searchParams.get('fb_exchange_token') ? json(500, {}) : json(200, { access_token: 'SUAT', token_type: 'bearer' });
    if (u.pathname.endsWith('/me') && u.searchParams.get('fields') === 'client_business_id') return json(200, { client_business_id: '9001', id: '42' });
    if (u.pathname.endsWith('/me/assigned_instagram_accounts')) return json(200, { data: [{ id: '17841', username: 'shop.ig', name: 'Shop', profile_picture_url: 'https://cdn.example/s.jpg' }, { username: 'no id' }] });
    return null;
  };
  try {
    seen.length = 0;
    const { r, k } = await begin('instagram', { variant: 'facebook' });
    const handoff = loc(await comeBack('instagram', r.json.authUrl)).searchParams.get('code');
    const ok = await claim(handoff, k.verifier);
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.json.accounts.map((a) => [a.externalId, a.handle, a.accessToken, a.expiresAt, a.kind]), [['17841', '@shop.ig', 'SUAT', null, 'business']]);
    assert.deepEqual(ok.json.accounts[0].scopes, ['instagram_basic', 'instagram_content_publish', 'instagram_manage_insights']);
    assert.ok(!seen.some((x) => x.url.includes('fb_exchange_token')), 'a system-user token is not exchanged for a long-lived user token');
    assert.ok(!seen.some((x) => x.url.includes('/me/accounts?') && x.url.includes('SUAT')), 'no Page lookup with a system-user token');
    // nothing shared -> its own error
    respond = ((prev) => (u) => (u.host === 'graph.facebook.com' && u.pathname.endsWith('/me/assigned_instagram_accounts') ? json(200, { data: [] }) : prev(u)))(respond);
    const p2 = await begin('instagram', { variant: 'facebook' });
    assert.equal(loc(await comeBack('instagram', p2.r.json.authUrl)).searchParams.get('error'), 'no_instagram_account');
  } finally { respond = null; }
});

test('Instagram and Facebook Pages: a business-owned Page missing from /me/accounts is found through the grant (debug_token)', async () => {
  respond = (u) => {
    if (u.host !== 'graph.facebook.com') return null;
    if (u.pathname.endsWith('/me/accounts')) return json(200, { data: [] });
    if (u.pathname.endsWith('/debug_token')) {
      assert.equal(u.searchParams.get('access_token'), 'fbid|fbsecret', 'the app token reads the grant');
      return json(200, { data: { is_valid: true, granular_scopes: [{ scope: 'pages_show_list', target_ids: ['103872068895748'] }, { scope: 'instagram_basic', target_ids: ['17841411951652982'] }, { scope: 'pages_manage_posts', target_ids: ['103872068895748', 'x; drop'] }] } });
    }
    if (u.pathname.endsWith('/103872068895748')) {
      assert.ok(!/tasks/.test(u.searchParams.get('fields')), 'a Page node has no tasks field');
      return json(200, { id: '103872068895748', name: 'SoftGlaze', username: 'softglaze', access_token: 'PAGE_T', instagram_business_account: { id: '17841411951652982', username: 'icompiles', name: 'iCompiles' } });
    }
    return null;
  };
  try {
    seen.length = 0;
    const { r, k } = await begin('instagram', { variant: 'facebook' });
    const ok = await claim(loc(await comeBack('instagram', r.json.authUrl)).searchParams.get('code'), k.verifier);
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.json.accounts.map((a) => [a.externalId, a.handle, a.accessToken, a.kind]), [['17841411951652982', '@icompiles', 'PAGE_T', 'page']]);
    assert.equal(seen.filter((x) => /\/103872068895748\?/.test(x.url)).length, 1, 'each granted Page is read once; a bad id is ignored');
    const fb = await installWith('fb-granted', ['social-facebook']);
    const k2 = pkce();
    const st = await call('POST', '/v1/social/connect/start', { body: { tenantId: 'tenant1', ...fb, platform: 'facebook', codeChallenge: k2.challenge, appState: b64(crypto.randomBytes(18)), appRedirect: 'http://127.0.0.1:43995/callback' } });
    const ok2 = await claim(loc(await comeBack('facebook', st.json.authUrl)).searchParams.get('code'), k2.verifier, fb);
    assert.equal(ok2.status, 200, ok2.text);
    assert.deepEqual(ok2.json.accounts.map((a) => [a.externalId, a.handle, a.accessToken, a.kind]), [['103872068895748', '@softglaze', 'PAGE_T', 'page']]);
  } finally { respond = null; }
});

test('Instagram: with both apps set up, the default is Instagram Login (sign in with Instagram, no Page); Facebook only when asked', async () => {
  let u = new URL((await begin('instagram')).r.json.authUrl);
  assert.equal(`${u.origin}${u.pathname}`, 'https://www.instagram.com/oauth/authorize');
  u = new URL((await begin('instagram', { variant: 'facebook' })).r.json.authUrl);
  assert.equal(u.host, 'www.facebook.com');
  const saved = [process.env.SOCIAL_INSTAGRAM_APP_ID, process.env.SOCIAL_INSTAGRAM_APP_SECRET];
  try {
    delete process.env.SOCIAL_INSTAGRAM_APP_ID; delete process.env.SOCIAL_INSTAGRAM_APP_SECRET;
    u = new URL((await begin('instagram')).r.json.authUrl);
    assert.equal(u.host, 'www.facebook.com', 'only the Facebook Login app set up: that one');
  } finally { process.env.SOCIAL_INSTAGRAM_APP_ID = saved[0]; process.env.SOCIAL_INSTAGRAM_APP_SECRET = saved[1]; }
});

test('LinkedIn: member account by default, Company Pages only when the tenant config turns them on', async () => {
  let { r, k } = await begin('linkedin');
  const u = new URL(r.json.authUrl);
  assert.equal(`${u.origin}${u.pathname}`, 'https://www.linkedin.com/oauth/v2/authorization');
  assert.equal(u.searchParams.get('scope'), 'openid profile w_member_social');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://api.test/v1/social/callback/linkedin');
  let res = await claim(loc(await comeBack('linkedin', r.json.authUrl)).searchParams.get('code'), k.verifier);
  assert.equal(res.json.accounts.length, 1);
  const m = res.json.accounts[0];
  assert.deepEqual([m.externalId, m.displayName, m.accessToken, m.refreshToken, m.kind], ['abc123', 'Ali Member', 'LIaccess', null, 'user']);

  process.env.SOCIAL_LINKEDIN_ORGS = 'on';
  ({ r, k } = await begin('linkedin'));
  assert.equal(new URL(r.json.authUrl).searchParams.get('scope'), 'openid profile w_member_social w_organization_social r_organization_social r_organization_admin');
  seen.length = 0;
  res = await claim(loc(await comeBack('linkedin', r.json.authUrl)).searchParams.get('code'), k.verifier);
  assert.deepEqual(res.json.accounts.map((a) => [a.externalId, a.kind, a.displayName]), [['abc123', 'user', 'Ali Member'], ['org:777', 'organization', 'Ali Co']]);
  const acl = seen.find((s) => s.url.includes('/rest/organizationAcls'));
  assert.equal(acl.headers['x-restli-protocol-version'], '2.0.0');
  assert.match(acl.headers['linkedin-version'], /^\d{6}$/);
  delete process.env.SOCIAL_LINKEDIN_ORGS;
});

test('LinkedIn refresh (partners only) goes through the server', async () => {
  const r = await call('POST', '/v1/social/refresh', { body: { tenantId: 'tenant1', ...inst, platform: 'linkedin', refreshToken: 'LIrefresh' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.accessToken, 'LIaccess');
});

test('a platform that refuses the code is reported to the app, and the row is gone', async () => {
  respond = (u) => (u.host === 'open.tiktokapis.com' && u.pathname === '/v2/oauth/token/' ? json(400, { error: 'invalid_grant' }) : null);
  const { r, appState } = await begin('tiktok');
  const back = loc(await comeBack('tiktok', r.json.authUrl));
  respond = null;
  assert.equal(back.searchParams.get('error'), 'platform_refused');
  assert.equal(back.searchParams.get('state'), appState);
  assert.equal((await comeBack('tiktok', r.json.authUrl)).status, 400);
});

// ---- per-platform add-ons ----
async function installWith(name, keys) {
  const i = await h.newInstall('tenant1', name);
  await db.license.create({ data: { tenantId: 'tenant1', installId: i.installId, tier: 'pro', plan: 'pro', status: 'active', currentPeriodEnd: new Date(Date.now() + 30 * DAY) } });
  for (const key of keys) await require('../src/addons/service').grantAddonTerm('tenant1', { installId: i.installId, addon: await db.addon.findUnique({ where: { tenantId_key: { tenantId: 'tenant1', key } } }), providerRef: 'admin:test' }, db);
  return i;
}
const startFor = (i, platform) => {
  const k = pkce();
  return call('POST', '/v1/social/connect/start', { body: { tenantId: 'tenant1', ...i, platform, codeChallenge: k.challenge, appState: b64(crypto.randomBytes(18)), appRedirect: `http://127.0.0.1:${40000 + (++seq)}/callback` } });
};

test('start and refresh refuse a platform the install has not bought; the bundle opens all', async () => {
  const tt = await installWith('only-tiktok', ['social-tiktok']);
  assert.equal((await startFor(tt, 'tiktok')).status, 200);
  for (const p of ['instagram', 'facebook', 'linkedin']) {
    const r = await startFor(tt, p);
    assert.equal(r.status, 403, p);
    assert.deepEqual([r.json.error, r.json.platform], ['platform_not_bought', p]);
  }
  const rf = await call('POST', '/v1/social/refresh', { body: { tenantId: 'tenant1', ...tt, platform: 'linkedin', refreshToken: 'x' } });
  assert.equal(rf.json.error, 'platform_not_bought');
  assert.equal((await call('POST', '/v1/social/refresh', { body: { tenantId: 'tenant1', ...tt, platform: 'tiktok', refreshToken: 'TTrefresh' } })).status, 200);
  const all = await installWith('bundle', ['social-bundle']);
  for (const p of ['tiktok', 'instagram', 'facebook', 'linkedin']) assert.equal((await startFor(all, p)).status, 200, p);
  // a claim started while the platform was held is refused if it has run out by claim time
  const li = await installWith('li-then-gone', ['social-linkedin']);
  const k = pkce();
  const st = await call('POST', '/v1/social/connect/start', { body: { tenantId: 'tenant1', ...li, platform: 'linkedin', codeChallenge: k.challenge, appState: b64(crypto.randomBytes(18)), appRedirect: 'http://127.0.0.1:43999/callback' } });
  const handoff = loc(await comeBack('linkedin', st.json.authUrl)).searchParams.get('code');
  db.tables.addonGrant.find((g) => g.installId === li.installId).currentPeriodEnd = new Date(Date.now() - 1000);
  assert.equal((await claim(handoff, k.verifier, li)).json.error, 'addon_required');
});

test('Facebook Pages: Page permissions, every Page the person may post to becomes an account with its Page token', async () => {
  const fb = await installWith('fb-pages', ['social-facebook']);
  const k = pkce();
  const appState = b64(crypto.randomBytes(18));
  const r = await call('POST', '/v1/social/connect/start', { body: { tenantId: 'tenant1', ...fb, platform: 'facebook', codeChallenge: k.challenge, appState, appRedirect: 'http://127.0.0.1:43998/callback' } });
  assert.equal(r.status, 200, r.text);
  const u = new URL(r.json.authUrl);
  assert.equal(`${u.origin}${u.pathname}`, 'https://www.facebook.com/v27.0/dialog/oauth');
  assert.equal(u.searchParams.get('scope'), 'pages_show_list,pages_manage_posts,pages_read_engagement,read_insights');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://api.test/v1/social/callback/facebook');
  respond = (url) => {
    if (url.host === 'graph.facebook.com' && url.pathname.endsWith('/me/accounts')) return json(200, { data: [
      { id: '501', name: 'Ali Shop', username: 'alishop', access_token: 'PT501', tasks: ['CREATE_CONTENT', 'MANAGE'], picture: { data: { url: 'https://cdn.example/501.jpg' } } },
      { id: '502', name: 'Analyst only', access_token: 'PT502', tasks: ['ANALYZE'] },
      { id: '503', name: 'Old shape', access_token: 'PT503' }
    ] });
    return null;
  };
  try {
    const handoff = loc(await comeBack('facebook', r.json.authUrl)).searchParams.get('code');
    const ok = await claim(handoff, k.verifier, fb);
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.platform, 'facebook');
    assert.deepEqual(ok.json.accounts.map((a) => [a.externalId, a.handle, a.displayName, a.accessToken, a.expiresAt, a.kind]), [
      ['501', '@alishop', 'Ali Shop', 'PT501', null, 'page'],
      ['503', null, 'Old shape', 'PT503', null, 'page']
    ], 'a Page where the person cannot create content is left out');
    assert.deepEqual(ok.json.accounts[0].scopes, ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement', 'read_insights']);
    // no Page at all, and Pages without rights, come back as their own errors
    for (const [data, code] of [[[], 'no_facebook_page'], [[{ id: '9', name: 'x', access_token: 't', tasks: ['ANALYZE'] }], 'facebook_page_no_rights']]) {
      respond = (url) => (url.host === 'graph.facebook.com' && url.pathname.endsWith('/me/accounts') ? json(200, { data }) : null);
      const k2 = pkce();
      const s2 = await call('POST', '/v1/social/connect/start', { body: { tenantId: 'tenant1', ...fb, platform: 'facebook', codeChallenge: k2.challenge, appState: b64(crypto.randomBytes(18)), appRedirect: 'http://127.0.0.1:43997/callback' } });
      assert.equal(loc(await comeBack('facebook', s2.json.authUrl)).searchParams.get('error'), code);
    }
  } finally { respond = null; }
});

test('Unified login: a configuration id replaces the scope list for Instagram and Facebook Pages', async () => {
  try {
    process.env.SOCIAL_FACEBOOK_CONFIG_ID = '2378798336218338';
    const { r } = await begin('instagram', { variant: 'facebook' });
    let u = new URL(r.json.authUrl);
    assert.equal(`${u.origin}${u.pathname}`, 'https://www.facebook.com/v27.0/dialog/oauth');
    assert.equal(u.searchParams.get('config_id'), '2378798336218338');
    assert.equal(u.searchParams.get('override_default_response_type'), 'true');
    assert.equal(u.searchParams.get('response_type'), 'code');
    assert.equal(u.searchParams.get('scope'), null);
    assert.equal(u.searchParams.get('redirect_uri'), 'https://api.test/v1/social/callback/instagram');
    assert.equal(u.searchParams.get('prompt'), 'login', 'the Instagram button always offers Continue with Instagram');
    const fb = await installWith('fb-config', ['social-facebook']);
    const k = pkce();
    const start = () => call('POST', '/v1/social/connect/start', { body: { tenantId: 'tenant1', ...fb, platform: 'facebook', codeChallenge: k.challenge, appState: b64(crypto.randomBytes(18)), appRedirect: 'http://127.0.0.1:43996/callback' } });
    u = new URL((await start()).json.authUrl);
    assert.equal(u.searchParams.get('config_id'), '2378798336218338', 'Pages fall back to the Instagram configuration');
    assert.equal(u.searchParams.get('redirect_uri'), 'https://api.test/v1/social/callback/facebook');
    assert.equal(u.searchParams.get('prompt'), null, 'the Facebook Pages button does not ask Instagram or Facebook');
    process.env.SOCIAL_FACEBOOK_PAGES_CONFIG_ID = '9990001112223';
    u = new URL((await start()).json.authUrl);
    assert.equal(u.searchParams.get('config_id'), '9990001112223');
    process.env.SOCIAL_FACEBOOK_CONFIG_ID = 'not-a-number';
    delete process.env.SOCIAL_FACEBOOK_PAGES_CONFIG_ID;
    u = new URL((await begin('instagram', { variant: 'facebook' })).r.json.authUrl);
    assert.equal(u.searchParams.get('config_id'), null, 'a malformed id is not sent');
    assert.ok(u.searchParams.get('scope'));
  } finally {
    delete process.env.SOCIAL_FACEBOOK_CONFIG_ID;
    delete process.env.SOCIAL_FACEBOOK_PAGES_CONFIG_ID;
  }
});
