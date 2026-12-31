'use strict';
// "Continue with Apple": Sign in with Apple for the web (OpenID Connect, authorization code flow) run on this server, so the
// private key never leaves it. ONE Services ID serves the desktop app (Windows, Mac, Linux), the phone app and the web app,
// because all three come back through this server's callback (PUBLIC_BASE_URL + /auth/callback/apple). Apple's documentation
// (developer.apple.com/documentation/signinwithapplerestapi and /signinwithapple, checked 31 December 2026):
//   1. the browser goes to https://appleid.apple.com/auth/authorize with response_type=code, client_id (the Services ID),
//      redirect_uri, state, nonce, scope "name email" and response_mode=form_post, which is required once a scope is asked for;
//   2. Apple's page POSTs a form to the callback: code and state, and only the FIRST time a person uses the app also `user`,
//      a JSON text with the name. Cancelling comes back as error=user_cancelled_authorize. The POST comes from another site,
//      so the browser nonce cookie of this provider is SameSite=None (crossSitePost below, src/routes/authHttp.js);
//   3. POST https://appleid.apple.com/auth/token (form) with client_id, client_secret, code, grant_type, redirect_uri
//      -> { access_token, refresh_token, id_token }. client_secret is a JWT made here for each call, signed (ES256) with the
//      owner's private key and valid for 5 minutes (Apple allows up to 6 months). Apple documents no PKCE, so none is sent:
//      the code is protected by the client secret, the one-time state, the nonce and the browser cookie;
//   4. the ID token is checked HERE: signature against Apple's keys (https://appleid.apple.com/auth/keys, cached), iss, aud,
//      exp, iat and the nonce, which must be there.
// `sub` is the person's stable id for our team: the key of the Identity. email_verified and is_private_email come as true or
// "true". A hidden address (…@privaterelay.appleid.com, newer ones …@private.icloud.com) is used like any other address.
// The name in `user` comes from the browser, not signed by Apple: it is only ever a display name. An email in it is ignored.
// Tokens from Apple are used once and dropped: never stored or logged; nor are the code and the name logged.
// Plain fetch and node:crypto, no SDK. The values are read live from config/.env (docs/APPLE-SIGNIN.md).
const crypto = require('node:crypto');
const fs = require('node:fs');
const { liveEnv } = require('../../env');
const { ProviderError } = require('./github');

const ID = 'apple';
const ISSUER = 'https://appleid.apple.com';
const AUTHORIZE_URL = `${ISSUER}/auth/authorize`;
const TOKEN_URL = `${ISSUER}/auth/token`;
const JWKS_URL = `${ISSUER}/auth/keys`;
const SCOPE = 'name email';
const TIMEOUT_MS = 10000;
const CLOCK_SKEW_SEC = 120;
const CLIENT_SECRET_SEC = 300;
const JWKS_DEFAULT_TTL_MS = 60 * 60000;
const JWKS_MIN_REFETCH_MS = 60000;

let fetchImpl = (...args) => fetch(...args);
let nowImpl = () => Date.now();
// Tests replace Apple with a fake: fn(url, init) -> a fetch Response-like { ok, status, headers?, json() }.
function setFetchForTests(fn) { fetchImpl = fn || ((...args) => fetch(...args)); jwksCache = null; }
function setNowForTests(fn) { nowImpl = fn || (() => Date.now()); }

// The .p8 file's text: APPLE_PRIVATE_KEY (one line, \n for the line breaks) or the file named by APPLE_PRIVATE_KEY_FILE.
function keyText() {
  const inline = liveEnv('APPLE_PRIVATE_KEY');
  if (inline) return String(inline).replace(/\\n/g, '\n').trim();
  const file = liveEnv('APPLE_PRIVATE_KEY_FILE');
  if (!file) return null;
  try { return fs.readFileSync(String(file).trim(), 'utf8').trim(); } catch (_) { return ''; }
}

let keyCache = { text: null, key: null };
function privateKey() {
  const text = keyText();
  if (text === null) return null;
  if (keyCache.text === text) return keyCache.key;
  let key = null;
  try {
    const k = crypto.createPrivateKey(text);
    if (k.asymmetricKeyType === 'ec' && k.asymmetricKeyDetails.namedCurve === 'prime256v1') key = k;
  } catch (_) { /* not a key */ }
  if (!key) console.warn('[auth] apple: the private key cannot be read, so the Apple button stays off.');
  keyCache = { text, key };
  return key;
}

// All four values, and a key that works; otherwise null and no app shows the button.
function credentials() {
  const v = (name) => String(liveEnv(name) || '').trim();
  const servicesId = v('APPLE_SERVICES_ID');
  const teamId = v('APPLE_TEAM_ID');
  const keyId = v('APPLE_KEY_ID');
  if (!servicesId || !/^[A-Z0-9]{10}$/.test(teamId) || !/^[A-Z0-9]{10}$/.test(keyId)) return null;
  const key = privateKey();
  return key ? { servicesId, teamId, keyId, key } : null;
}

function configured() { return Boolean(credentials()); }

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v), 'utf8').toString('base64url');

function clientSecret(c) {
  const iat = Math.floor(nowImpl() / 1000);
  const head = b64url({ alg: 'ES256', kid: c.keyId, typ: 'JWT' });
  const body = b64url({ iss: c.teamId, iat, exp: iat + CLIENT_SECRET_SEC, aud: ISSUER, sub: c.servicesId });
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`, 'ascii'), { key: c.key, dsaEncoding: 'ieee-p1363' });
  return `${head}.${body}.${sig.toString('base64url')}`;
}

// The OIDC nonce sent to Apple: a one-way value of the browser nonce (never the cookie value itself).
function oidcNonce(browserNonce) {
  return crypto.createHash('sha256').update(`sg-apple-nonce-v1|${String(browserNonce || '')}`, 'utf8').digest('base64url');
}

function authorizeUrl({ state, redirectUri, nonce }) {
  const c = credentials();
  if (!c) throw new ProviderError('provider_unavailable');
  const q = {
    response_type: 'code', response_mode: 'form_post', client_id: c.servicesId, redirect_uri: redirectUri, state, scope: SCOPE, nonce: oidcNonce(nonce)
  };
  // Apple asks for percent-encoding, so a space is %20, not the "+" of URLSearchParams.
  return `${AUTHORIZE_URL}?${Object.entries(q).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
}

async function readJson(res) {
  try { return await res.json(); } catch (_) { return null; }
}

async function call(url, init) {
  try {
    return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new ProviderError('provider_error', 'network');
  }
}

// --- Apple's signing keys ---
let jwksCache = null; // { keys: Map(kid -> KeyObject), expiresAt, fetchedAt }

function maxAgeMs(res) {
  const h = res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('cache-control') : null;
  const m = h ? /max-age=(\d+)/i.exec(h) : null;
  return m && Number(m[1]) > 0 ? Math.min(Number(m[1]) * 1000, 24 * 3600000) : JWKS_DEFAULT_TTL_MS;
}

async function fetchJwks() {
  const res = await call(JWKS_URL, { method: 'GET', headers: { accept: 'application/json' } });
  const body = await readJson(res);
  if (!res.ok || !body || !Array.isArray(body.keys)) throw new ProviderError('provider_error', `jwks_${res.status}`);
  const keys = new Map();
  for (const jwk of body.keys) {
    if (!jwk || typeof jwk.kid !== 'string' || (jwk.use && jwk.use !== 'sig')) continue;
    const rsa = jwk.kty === 'RSA' && (!jwk.alg || jwk.alg === 'RS256');
    if (!rsa) continue;
    try { keys.set(jwk.kid, crypto.createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' })); } catch (_) { /* skip a bad key */ }
  }
  const now = nowImpl();
  jwksCache = { keys, expiresAt: now + maxAgeMs(res), fetchedAt: now };
  return jwksCache;
}

async function keyFor(kid) {
  const now = nowImpl();
  if (!jwksCache || jwksCache.expiresAt <= now) await fetchJwks();
  let key = jwksCache.keys.get(kid);
  if (!key && now - jwksCache.fetchedAt >= JWKS_MIN_REFETCH_MS) {
    await fetchJwks();
    key = jwksCache.keys.get(kid);
  }
  return key || null;
}

function decodePart(part) {
  try { return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')); } catch (_) { return null; }
}

// Checks an Apple ID token. -> the claims, or throws ProviderError('provider_error', 'id_token_<reason>').
async function verifyIdToken(idToken, { clientId, nonce }) {
  const fail = (why) => { throw new ProviderError('provider_error', `id_token_${why}`); };
  if (typeof idToken !== 'string' || idToken.length > 8192) fail('missing');
  const parts = idToken.split('.');
  if (parts.length !== 3) fail('malformed');
  const header = decodePart(parts[0]);
  const claims = decodePart(parts[1]);
  if (!header || !claims || typeof claims !== 'object') fail('malformed');
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') fail('alg');
  const key = await keyFor(header.kid);
  if (!key) fail('unknown_key');
  const signed = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii'), key, Buffer.from(parts[2], 'base64url'));
  if (!signed) fail('signature');
  if (claims.iss !== ISSUER) fail('iss');
  if (claims.aud !== clientId) fail('aud');
  const nowSec = Math.floor(nowImpl() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SEC <= nowSec) fail('expired');
  if (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW_SEC > nowSec) fail('iat');
  if (typeof claims.nonce !== 'string' || !nonce) fail('nonce');
  const a = Buffer.from(claims.nonce, 'utf8');
  const b = Buffer.from(oidcNonce(nonce), 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) fail('nonce');
  if (typeof claims.sub !== 'string' || !/^[A-Za-z0-9._-]{1,191}$/.test(claims.sub)) fail('sub');
  return claims;
}

function cleanText(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
}

// The `user` field of the first sign-in -> "First Last" or null. Anything odd is no name, never an error.
function nameFrom(user) {
  if (typeof user !== 'string' || !user || user.length > 4000) return null;
  let u;
  try { u = JSON.parse(user); } catch (_) { return null; }
  const n = u && typeof u === 'object' && u.name && typeof u.name === 'object' ? u.name : {};
  return cleanText([cleanText(n.firstName, 100), cleanText(n.lastName, 100)].filter(Boolean).join(' '), 200);
}

const yes = (v) => v === true || v === 'true';

// Trades the code and checks the ID token. `nonce` is the browser nonce of this sign-in, `user` the form field of the same
// name. -> { providerUserId, email, emailVerified: true, name, login: null }, or throws ProviderError.
async function completeSignIn({ code, redirectUri, nonce, user }) {
  const c = credentials();
  if (!c) throw new ProviderError('provider_unavailable');
  const res = await call(TOKEN_URL, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code: String(code), client_id: c.servicesId, client_secret: clientSecret(c), redirect_uri: redirectUri
    }).toString()
  });
  const tok = await readJson(res);
  if (!res.ok || !tok || tok.error || typeof tok.id_token !== 'string') {
    throw new ProviderError('provider_error', tok && typeof tok.error === 'string' ? tok.error.slice(0, 60) : `token_${res.status}`);
  }
  const claims = await verifyIdToken(tok.id_token, { clientId: c.servicesId, nonce });
  if (typeof claims.email !== 'string' || !claims.email || !yes(claims.email_verified)) throw new ProviderError('email_not_verified');
  return { providerUserId: claims.sub, email: claims.email, emailVerified: true, name: nameFrom(user), login: null };
}

module.exports = {
  id: ID, crossSitePost: true, SCOPE, ISSUER, AUTHORIZE_URL, TOKEN_URL, JWKS_URL, configured, authorizeUrl, completeSignIn, verifyIdToken,
  oidcNonce, nameFrom, setFetchForTests, setNowForTests
};
