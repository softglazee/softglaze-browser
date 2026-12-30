'use strict';
// "Continue with Apple" (Sign in with Apple for the web) for desktop, phone and web over HTTP against the real routes, and the
// free trial rules with it. Apple is replaced by a fake that signs ID tokens with a test key and checks what Apple checks:
// the client secret (ES256 JWT), the redirect URI and the one-time code. All keys are made here.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const H = require('./helpers/harness');
const apple = require('../src/auth/providers/apple');
const { isDisposableDomain } = require('../src/customers/disposable');
const { emailKeyOf } = require('../src/customers/emailAddress');

const { db, call } = H;
let T;
let base;
const SERVICES_ID = 'com.softglaze.signin.test';
const TEAM = 'ABCDE12345';
const KEY_ID = 'KEY1234567';
const DAY = 86400000;
const { privateKey: teamKey, publicKey: teamPub } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const P8 = teamKey.export({ type: 'pkcs8', format: 'pem' });
const b64url = (b) => Buffer.from(b).toString('base64url');
const part = (t, i) => JSON.parse(Buffer.from(t.split('.')[i], 'base64url').toString('utf8'));
function pkce() {
  const verifier = b64url(crypto.randomBytes(48));
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

// --- The fake Apple ---
const { privateKey: aKey, publicKey: aPub } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const { privateKey: otherKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'appletest1';
function signJwt(claims, { kid = KID, key = aKey, alg = 'RS256' } = {}) {
  const h = b64url(JSON.stringify({ alg, kid }));
  const p = b64url(JSON.stringify(claims));
  return `${h}.${p}.${crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key).toString('base64url')}`;
}
const fakeResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: new Headers(), async json() { return body; } });
const ap = { codes: new Map(), tokenCalls: [] };
function secretError(jwt) {
  const [h, p, s] = String(jwt).split('.');
  if (!crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: teamPub, dsaEncoding: 'ieee-p1363' }, Buffer.from(s || '', 'base64url'))) return 'signature';
  const head = part(jwt, 0); const c = part(jwt, 1); const now = Math.floor(Date.now() / 1000);
  if (head.alg !== 'ES256' || head.kid !== KEY_ID) return 'header';
  if (c.iss !== TEAM || c.sub !== SERVICES_ID || c.aud !== 'https://appleid.apple.com') return 'claims';
  return c.exp > now && c.exp - now <= 15777000 && c.iat <= now ? null : 'time';
}
apple.setFetchForTests(async (url, init = {}) => {
  if (url === apple.JWKS_URL) return fakeResponse(200, { keys: [{ ...aPub.export({ format: 'jwk' }), kid: KID, use: 'sig', alg: 'RS256' }] });
  if (url !== apple.TOKEN_URL) return fakeResponse(404, {});
  const p = new URLSearchParams(init.body);
  ap.tokenCalls.push(Object.fromEntries(p));
  if (p.get('client_id') !== SERVICES_ID || secretError(p.get('client_secret'))) return fakeResponse(400, { error: 'invalid_client' });
  const entry = ap.codes.get(p.get('code'));
  if (!entry || p.get('grant_type') !== 'authorization_code' || p.get('redirect_uri') !== 'https://api.test/auth/callback/apple') return fakeResponse(400, { error: 'invalid_grant' });
  ap.codes.delete(p.get('code'));
  return fakeResponse(200, { access_token: 'a', refresh_token: 'r', token_type: 'Bearer', expires_in: 3600, id_token: entry });
});

const cookieOf = (res) => res.headers.getSetCookie().find((c) => c.startsWith('sg_auth_'));
const post = (form, cookie, provider = 'apple') => fetch(`${base}/auth/callback/${provider}`, {
  method: 'POST', redirect: 'manual', body: new URLSearchParams(form),
  headers: { origin: 'https://appleid.apple.com', 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie: cookie.split(';')[0] } : {}) }
});
// The browser part after the 302 to Apple. user: { sub, email?, verified?, name?: { firstName, lastName }, hidden? }.
async function appleLeg(startRes, user, { cookie = cookieOf(startRes), claims = {} } = {}) {
  assert.equal(startRes.status, 302, String(startRes.status));
  const loc = new URL(startRes.headers.get('location'));
  const now = Math.floor(Date.now() / 1000);
  const code = `c${crypto.randomBytes(12).toString('hex')}.0.mrux.Abc-_`;
  ap.codes.set(code, signJwt({
    iss: 'https://appleid.apple.com', aud: SERVICES_ID, sub: user.sub, iat: now, exp: now + 86400, nonce: loc.searchParams.get('nonce'), nonce_supported: true,
    ...(user.email ? { email: user.email, email_verified: user.verified === undefined ? 'true' : user.verified } : {}), ...(user.hidden ? { is_private_email: 'true' } : {}), ...claims
  }));
  const form = { code, state: loc.searchParams.get('state') };
  if (user.name) form.user = JSON.stringify({ name: user.name, email: 'not-from-here@example.com' });
  return { res: await post(form, cookie), loc, form };
}
async function desktopStart() {
  const p = pkce();
  const q = new URLSearchParams({ provider: 'apple', tenant: T, app_redirect: 'http://127.0.0.1:53111/auth', code_challenge: p.challenge, code_challenge_method: 'S256', state: b64url(crypto.randomBytes(24)) });
  return { p, res: await fetch(`${base}/auth/start?${q}`, { redirect: 'manual' }) };
}
async function desktopSignIn(inst, user, headers = {}) {
  const { p, res } = await desktopStart();
  const { res: cb } = await appleLeg(res, user);
  const code = new URL(cb.headers.get('location')).searchParams.get('code');
  assert.ok(code, cb.headers.get('location'));
  return call('POST', '/auth/exchange', { body: { tenantId: T, ...inst, code, codeVerifier: p.verifier }, headers });
}
const DEVICE = { platform: 'ios', model: 'iPhone 17', appVersion: '1.0.0' };
const WEB_ORIGIN = 'https://app.test';
const CLIENTS = {
  mobile: { path: '/v1/mobile/auth', client: 'softglaze-mobile', redirect: 'softglaze-mobile://auth', headers: {}, extra: { device: DEVICE } },
  web: { path: '/v1/web/auth', client: 'softglaze-web', redirect: `${WEB_ORIGIN}/auth/callback`, headers: { origin: WEB_ORIGIN }, extra: {} }
};
function clientStart(c, challenge) {
  const q = new URLSearchParams({ client_id: c.client, redirect_uri: c.redirect, response_type: 'code', scope: 'mobile', state: 'state12345', code_challenge: challenge, code_challenge_method: 'S256', provider: 'apple' });
  return fetch(`${base}${c.path}/authorize?${q}`, { redirect: 'manual' });
}
const KEYS = ['APPLE_SERVICES_ID', 'APPLE_TEAM_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY'];
function setKeys() { process.env.APPLE_SERVICES_ID = SERVICES_ID; process.env.APPLE_TEAM_ID = TEAM; process.env.APPLE_KEY_ID = KEY_ID; process.env.APPLE_PRIVATE_KEY = P8.replace(/\n/g, '\\n'); }

test.before(async () => {
  base = await H.start();
  T = (await H.seedTenant()).id;
  process.env.WEB_APP_ORIGINS = WEB_ORIGIN;
  setKeys();
});
test.after(() => H.stop());

test('without all four values, or with a key that does not work, nothing changes: no button, no sign-in', async () => {
  for (const k of KEYS) {
    delete process.env[k];
    assert.deepEqual((await call('GET', `/auth/providers?tenantId=${T}`)).json.providers, [], k);
    setKeys();
  }
  process.env.APPLE_PRIVATE_KEY = 'nonsense';
  assert.equal((await call('GET', '/v1/mobile/auth/providers')).json.apple, false);
  assert.equal((await desktopStart()).res.status, 503);
  const m = await clientStart(CLIENTS.mobile, pkce().challenge);
  assert.equal(new URL(m.headers.get('location')).searchParams.get('error'), 'provider_not_configured');
  process.env.APPLE_PRIVATE_KEY = '';
  const file = path.join(os.tmpdir(), `sg-apple-${process.pid}.p8`);
  fs.writeFileSync(file, P8);
  process.env.APPLE_PRIVATE_KEY_FILE = file;
  assert.deepEqual((await call('GET', '/v1/web/auth/providers')).json.providers, ['apple'], 'the key may be a file');
  fs.unlinkSync(file);
  delete process.env.APPLE_PRIVATE_KEY_FILE;
  setKeys();
  process.env.GOOGLE_CLIENT_ID = 'g'; process.env.GOOGLE_CLIENT_SECRET = 's'; process.env.GITHUB_CLIENT_ID = 'h'; process.env.GITHUB_CLIENT_SECRET = 's';
  const r = (await call('GET', '/v1/mobile/auth/providers')).json;
  assert.deepEqual([r.providers, r.apple], [['google', 'apple', 'github'], true]);
  for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET']) delete process.env[k];
});

test('the authorization URL is what Apple documents, and only this provider gets a SameSite=None cookie', async () => {
  const { res } = await desktopStart();
  const raw = res.headers.get('location');
  const loc = new URL(raw);
  assert.equal(loc.origin + loc.pathname, 'https://appleid.apple.com/auth/authorize');
  const q = Object.fromEntries(loc.searchParams);
  assert.deepEqual([q.response_type, q.response_mode, q.client_id, q.redirect_uri, q.scope], ['code', 'form_post', SERVICES_ID, 'https://api.test/auth/callback/apple', 'name email']);
  assert.ok(raw.includes('scope=name%20email'));
  assert.match(q.state, /^[A-Za-z0-9_-]{43}$/);
  assert.match(q.nonce, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(q.code_challenge, undefined, 'Apple documents no PKCE');
  const cookie = cookieOf(res);
  assert.match(cookie, /SameSite=None/i); assert.match(cookie, /; Secure/i); assert.match(cookie, /HttpOnly/i); assert.match(cookie, /Path=\/auth\/callback/i);
  assert.ok(!cookie.includes(q.nonce), 'Apple never sees the cookie value');
  process.env.GOOGLE_CLIENT_ID = 'g'; process.env.GOOGLE_CLIENT_SECRET = 's';
  const g = await fetch(`${base}/auth/start?${new URLSearchParams({ provider: 'google', tenant: T, app_redirect: 'softglaze://auth', code_challenge: pkce().challenge, code_challenge_method: 'S256', state: 'a'.repeat(20) })}`, { redirect: 'manual' });
  assert.match(cookieOf(g), /SameSite=Lax/i);
  delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET;
});

test('forged posts: no cookie, another browser\'s cookie, a second use, or the wrong way in are refused', async () => {
  const victim = await desktopStart();
  const attacker = await desktopStart();
  const user = { sub: '001.forged.1', email: 'attacker@example.com' };
  const before = ap.tokenCalls.length;
  assert.equal((await appleLeg(attacker.res, user, { cookie: null })).res.status, 400, 'a cross-site post into a browser that never started');
  assert.equal((await appleLeg(attacker.res, user, { cookie: cookieOf(victim.res) })).res.status, 400, 'the browser started another sign-in');
  assert.equal(ap.tokenCalls.length, before, 'Apple is not even asked');
  const ok = await appleLeg(attacker.res, user);
  assert.equal(ok.res.status, 302);
  assert.equal((await post(ok.form, cookieOf(attacker.res))).status, 400, 'a state works once');
  const g = await fetch(`${base}/auth/callback/apple?${new URLSearchParams(ok.form)}`, { redirect: 'manual', headers: { cookie: cookieOf(attacker.res).split(';')[0] } });
  assert.equal(g.status, 404, 'Apple answers with a POST only');
  assert.equal((await post(ok.form, null, 'google')).status, 404, 'and the others never do');
});

test('ID tokens: signature, key, iss, aud, exp, iat, nonce and sub are checked', async () => {
  const now = Math.floor(Date.now() / 1000);
  const good = { iss: 'https://appleid.apple.com', aud: SERVICES_ID, sub: '001234.abcdef.0219', iat: now, exp: now + 600, nonce: apple.oidcNonce('n') };
  const check = (c, o) => apple.verifyIdToken(signJwt(c, o), { clientId: SERVICES_ID, nonce: 'n' });
  assert.equal((await check(good)).sub, good.sub);
  const bad = (c, why, o) => assert.rejects(check(c, o), (e) => e.detail === `id_token_${why}` || e.message.includes(why), why);
  await bad(good, 'signature', { key: otherKey });
  await bad(good, 'unknown_key', { kid: 'other' });
  await bad(good, 'alg', { alg: 'none' });
  await bad({ ...good, iss: 'https://evil.example' }, 'iss');
  await bad({ ...good, aud: 'com.other' }, 'aud');
  await bad({ ...good, exp: now - 600 }, 'expired');
  await bad({ ...good, iat: now + 3600 }, 'iat');
  await bad({ ...good, nonce: apple.oidcNonce('x') }, 'nonce');
  await bad({ ...good, nonce: undefined }, 'nonce');
  await bad({ ...good, sub: 'a b' }, 'sub');
});

test('desktop: a new account keeps the name of the first sign-in, and nothing private is logged', async () => {
  const logged = []; const keep = {};
  for (const k of ['log', 'warn', 'error']) { keep[k] = console[k]; console[k] = (...a) => logged.push(a.join(' ')); }
  let r; let again;
  try {
    const inst = await H.newInstall(T, 'ap-new');
    r = await desktopSignIn(inst, { sub: '001.new.1', email: 'x1y2@privaterelay.appleid.com', hidden: true, name: { firstName: 'Ada <b>', lastName: 'Lovelace' } });
    again = await desktopSignIn(inst, { sub: '001.new.1', email: 'x1y2@privaterelay.appleid.com', hidden: true }); // Apple sends no name now
  } finally { Object.assign(console, keep); }
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.provider, 'apple');
  assert.deepEqual([r.json.isNew, r.json.customer.email, r.json.customer.name], [true, 'x1y2@privaterelay.appleid.com', 'Ada b Lovelace']);
  assert.deepEqual([again.json.linked, again.json.customer.id, again.json.customer.name], ['identity', r.json.customer.id, 'Ada b Lovelace']);
  const last = ap.tokenCalls.at(-1);
  for (const secret of ['Lovelace', 'privaterelay', last.code, last.client_secret]) assert.ok(!logged.join('\n').includes(secret));
  assert.ok(!JSON.stringify(db.tables.identity).includes('not-from-here'), 'the unsigned email of the form is ignored');
});

test('a second sign-in method: the same verified email joins the account, an unverified or missing one never does', async () => {
  const inst = await H.newInstall(T, 'ap-link');
  assert.equal((await H.verify(T, inst, 'grace@example.com')).status, 200);
  const mine = await db.customer.findFirst({ where: { tenantId: T, emailKey: 'grace@example.com' } });
  const r = await desktopSignIn(inst, { sub: '001.grace', email: 'grace@example.com', verified: true });
  assert.deepEqual([r.json.customer.id, r.json.linked], [mine.id, 'email']);
  assert.ok(r.json.methods.some((m) => m.provider === 'apple'));
  for (const u of [{ sub: '001.bad', email: 'grace@example.com', verified: 'false' }, { sub: '001.none' }]) {
    const { res } = await desktopStart();
    const { res: cb } = await appleLeg(res, u);
    assert.equal(new URL(cb.headers.get('location')).searchParams.get('error'), 'email_not_verified');
    assert.equal(await db.identity.count({ where: { provider: 'apple', providerUserId: u.sub } }), 0);
  }
});

test('phone and web: the same Apple person is the same account; cancelling is access_denied; a refused code fails', async () => {
  const seen = [];
  for (const c of Object.values(CLIENTS)) {
    const p = pkce();
    const { res } = await appleLeg(await clientStart(c, p.challenge), { sub: '001.both', email: 'q@private.icloud.com', name: { firstName: 'Both' } });
    assert.equal(res.status, 302);
    assert.ok(res.headers.get('location').startsWith(c.redirect));
    const code = new URL(res.headers.get('location')).searchParams.get('code');
    const t = await call('POST', `${c.path}/token`, { body: { grant_type: 'authorization_code', client_id: c.client, redirect_uri: c.redirect, code, code_verifier: p.verifier, ...c.extra }, headers: c.headers });
    assert.equal(t.status, 200, t.text);
    seen.push(t.json.account.id);
    const s = await clientStart(c, pkce().challenge);
    const no = await post({ error: 'user_cancelled_authorize', state: new URL(s.headers.get('location')).searchParams.get('state') }, cookieOf(s));
    assert.equal(new URL(no.headers.get('location')).searchParams.get('error'), 'access_denied');
  }
  assert.equal(seen[0], seen[1]);
  const s = await desktopStart();
  const state = new URL(s.res.headers.get('location')).searchParams.get('state');
  const r = await post({ code: 'unknown', state }, cookieOf(s.res));
  assert.equal(new URL(r.headers.get('location')).searchParams.get('error'), 'failed');
});

test('Apple\'s hidden addresses are normal addresses: not "temporary", and each its own trial key', () => {
  for (const d of ['privaterelay.appleid.com', 'private.icloud.com', 'icloud.com']) assert.equal(isDisposableDomain(d), false, d);
  assert.notEqual(emailKeyOf('a@private.icloud.com'), emailKeyOf('b@private.icloud.com'));
});

// --- One free trial, whatever the sign-in ---
const ip = (a) => ({ 'x-forwarded-for': a });
const trial = (inst, email, headers) => call('POST', '/v1/trial/start', { body: { tenantId: T, ...inst, email }, headers });
const licence = (inst) => call('POST', '/v1/license', { body: { tenantId: T, ...inst } });

test('a second trial is refused on the same PC with a new Apple address, for the same address on a new PC, and for a third on one network', async () => {
  const a = await H.newInstall(T, 'tr-a');
  assert.equal((await H.verify(T, a, 'first@example.com', {}, ip('5.5.5.1'))).status, 200);
  assert.equal((await trial(a, 'first@example.com', ip('5.5.5.1'))).status, 200);
  // The same PC, the app's data deleted, and Apple's hidden address as the new email, from another network.
  const re = { ...(await H.newInstall(T, 'tr-a2')), machineHash: a.machineHash };
  db.tables.install.find((i) => i.id === re.installId).machineHash = a.machineHash;
  assert.equal((await desktopSignIn(re, { sub: '001.trick', email: 'trick1@private.icloud.com', hidden: true })).status, 200);
  const m = await trial(re, 'trick1@private.icloud.com', ip('5.5.5.2'));
  assert.deepEqual([m.status, m.json.error, m.json.reason], [409, 'trial_used', 'machine']);
  // The same address on a new PC.
  const b = await H.newInstall(T, 'tr-b');
  assert.equal((await H.verify(T, b, 'first@example.com', {}, ip('5.5.5.3'))).status, 200);
  assert.equal((await trial(b, 'first@example.com', ip('5.5.5.3'))).json.reason, 'email');
  // New PCs and new Apple addresses, one network: two in 30 days, then no more.
  const got = [];
  for (const n of [1, 2, 3]) {
    const i = await H.newInstall(T, `tr-net-${n}`);
    await desktopSignIn(i, { sub: `001.net.${n}`, email: `net${n}@privaterelay.appleid.com` });
    const r = await trial(i, `net${n}@privaterelay.appleid.com`, ip('6.6.6.6'));
    got.push(r.status === 200 ? 'trial' : r.json.reason);
  }
  assert.deepEqual(got, ['trial', 'trial', 'network']);
  for (const i of [re, b]) assert.equal((await licence(i)).json.free, true, 'without a trial the app is on Free, not locked');
});

test('when the trial ends the licence check answers Free by itself, and a new trial is refused', async () => {
  const i = await H.newInstall(T, 'tr-end');
  assert.equal((await desktopSignIn(i, { sub: '001.end', email: 'end@private.icloud.com' })).status, 200);
  assert.equal((await trial(i, 'end@private.icloud.com', ip('7.7.7.7'))).status, 200);
  assert.equal((await licence(i)).json.type, 'trial');
  db.tables.trial.find((t) => t.installId === i.installId).endsAt = new Date(Date.now() - DAY);
  const l = (await licence(i)).json;
  assert.deepEqual([l.lease, l.free, l.plan, l.lockReason], [null, true, 'free', undefined]);
  assert.ok(l.trialEndsAt && l.limits.profiles > 0);
  assert.equal((await trial(i, 'end@private.icloud.com', ip('7.7.7.8'))).json.reason, 'machine');
});
