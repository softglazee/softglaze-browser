'use strict';
// Social Publisher connect relay: the part that keeps state between the app, the platform's HTTPS redirect and the
// app again. Nothing about a connected account is kept: a SocialConnect row holds the OAuth state while the person
// allows access, then the sealed result for at most 5 minutes (single use), and is deleted when the app claims it.
//
//   app    POST /v1/social/connect/start -> { authUrl, state }; the app opens authUrl inside the person's profile
//   person allows access on the platform; the platform redirects to PUBLIC_BASE_URL/v1/social/callback/<route>
//   server GET  /v1/social/callback/<route>  validates state, exchanges the code with the secret, seals the result,
//          then 302 to the app's loopback listener  http://127.0.0.1:<port>/callback?code=<handoff>&state=<app state>
//   app    POST /v1/social/connect/claim { handoff, codeVerifier, installSecret } -> the tokens, once
//
// The handoff is bound to the install (installSecret) AND to the app's PKCE challenge (the claim must present the
// verifier), so a handoff code seen by another program on the PC is useless without the verifier.
const crypto = require('node:crypto');
const { sha256Hex, randomToken, isChallenge, isVerifier, isAppState, verifierMatches } = require('../auth/tokens');
const { seal, open } = require('../crypto/secrets');
const { addonState, runningTrialEnd, withTrial } = require('../addons/service');
const P = require('./platforms');
const { publicBaseUrl } = require('../env');

const STATE_TTL_MS = 10 * 60000; // the person has this long to allow access
const HANDOFF_TTL_MS = 5 * 60000; // then the app has this long to claim the result
const REDIRECT_RE = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/callback$/;

const callbackUrl = (key) => `${String(publicBaseUrl).replace(/\/+$/, '')}/v1/social/callback/${key}`;

function fail(status, error, message) { return Object.assign(new Error(message || error), { status, relayError: error }); }

// The install must hold an active, unexpired Social Publisher add-on, and, when a platform is named, the add-on
// that unlocks that platform (the all-in-one bundle unlocks all). 403 addon_required (nothing bought) or
// platform_not_bought (something bought, not this platform; `platform` says which).
async function requireAddon(db, tenantId, installId, now, platform = null) {
  const state = await addonState(db, tenantId, installId, now);
  const { blocked } = state;
  // A running free trial counts for the platforms it includes (addons/service.js withTrial), as in the signed lease.
  const addons = withTrial(state.addons, await runningTrialEnd(db, tenantId, installId, now), now);
  const entry = addons.find((a) => a.key === 'social');
  // The same error as "nothing bought" (older apps know it); `reason` tells newer ones that it is in use on two other PCs.
  if (!entry && blocked) throw Object.assign(fail(403, 'addon_required', `Your purchase is in use on ${blocked.maxPcs} PCs. Sign out on one of them to use it here.`), { reason: blocked.code });
  if (!entry) throw fail(403, 'addon_required', 'Social Publisher is not active for this install.');
  if (platform && !entry.platforms.some((p) => p.id === platform)) {
    // Only the trial is left because the account's purchase is in use on two other PCs: say that, not "not bought".
    if (blocked) throw Object.assign(fail(403, 'addon_required', `Your purchase is in use on ${blocked.maxPcs} PCs. Sign out on one of them to use it here.`), { reason: blocked.code });
    throw Object.assign(fail(403, 'platform_not_bought', `The ${platform} add-on is not active for this install.`), { platform });
  }
}

function checkAppRedirect(v) {
  const m = typeof v === 'string' ? REDIRECT_RE.exec(v) : null;
  if (!m) return null;
  const port = Number(m[1]);
  return port >= 1024 && port <= 65535 ? v : null;
}

// Instagram: the default is Instagram Login (the person signs in with Instagram itself, no Facebook Page needed); with
// only the Facebook Login for Business app configured, that one is used. -> { platform, variant }
function pickVariant(platform, variant) {
  if (platform !== 'instagram') return { platform, variant: null };
  if (variant !== undefined && variant !== null && variant !== '') {
    if (!P.IG_VARIANTS.includes(variant)) throw fail(400, 'bad_request', 'variant must be facebook or instagram.');
    return { platform, variant };
  }
  return { platform, variant: P.credsFor('instagram', 'instagram') ? 'instagram' : 'facebook' };
}

async function start(db, { tenant, install, owner = false, body, now = Date.now() }) {
  const b = body || {};
  if (!P.PLATFORMS.includes(b.platform)) throw fail(400, 'bad_request', `platform must be one of ${P.PLATFORMS.join(', ')}.`);
  if (!isChallenge(b.codeChallenge)) throw fail(400, 'bad_request', 'codeChallenge (PKCE S256) is required.');
  if (!isAppState(b.appState)) throw fail(400, 'bad_request', 'appState is required (16 to 128 URL-safe characters).');
  const appRedirect = checkAppRedirect(b.appRedirect);
  if (!appRedirect) throw fail(400, 'bad_request', 'appRedirect must be http://127.0.0.1:<port>/callback.');
  if (!owner) await requireAddon(db, tenant.id, install.id, now, b.platform);
  const { platform, variant } = pickVariant(b.platform, b.variant);
  if (!P.credsFor(platform, variant)) throw fail(503, 'platform_not_configured', 'This platform is not set up on the server yet.');

  // Expired rows go now (the table never keeps more than a few minutes of work).
  await db.socialConnect.deleteMany({ where: { expiresAt: { lt: new Date(now) } } }).catch(() => {});

  const state = randomToken(32);
  const key = P.routeKey(platform, variant);
  const authUrl = P.buildAuthUrl({ platform, variant, redirectUri: callbackUrl(key), state });
  await db.socialConnect.create({
    data: {
      tenantId: tenant.id, installId: install.id, platform, variant, stateHash: sha256Hex(state), appChallenge: b.codeChallenge,
      appState: b.appState, appRedirect, expiresAt: new Date(now + STATE_TTL_MS)
    }
  });
  return { authUrl, state, platform, variant, redirectUri: callbackUrl(key) };
}

// The browser comes back from the platform. -> { redirect } (to the app's loopback) or { page: 'expired' }.
async function callback(db, { routeKey, query, now = Date.now() }) {
  const target = P.fromRouteKey(routeKey);
  const state = typeof query.state === 'string' ? query.state : '';
  if (!target || !state || state.length > 200) return { page: 'expired' };
  const row = await db.socialConnect.findUnique({ where: { stateHash: sha256Hex(state) } });
  if (!row || row.handoffHash || row.claimedAt || new Date(row.expiresAt).getTime() <= now
    || row.platform !== target.platform || (row.variant || null) !== target.variant) return { page: 'expired' };
  const back = (params) => ({ redirect: `${row.appRedirect}?${new URLSearchParams({ ...params, state: row.appState }).toString()}` });
  const denied = typeof query.error === 'string' && query.error;
  if (denied) {
    await db.socialConnect.delete({ where: { id: row.id } }).catch(() => {});
    return back({ error: /^(access_denied|user_cancelled_login|user_cancelled_authorize|user_denied)$/.test(denied) ? 'access_denied' : 'platform_refused' });
  }
  const code = typeof query.code === 'string' ? query.code : '';
  if (!code || code.length > 2048) {
    await db.socialConnect.delete({ where: { id: row.id } }).catch(() => {});
    return back({ error: 'platform_refused' });
  }
  let result;
  try {
    result = await P.exchange({ platform: row.platform, variant: row.variant, code, redirectUri: callbackUrl(routeKey) });
  } catch (e) {
    await db.socialConnect.delete({ where: { id: row.id } }).catch(() => {});
    return back({ error: e instanceof P.RelayError ? e.code : 'platform_refused' });
  }
  const handoff = randomToken(32);
  await db.socialConnect.update({
    where: { id: row.id },
    data: { handoffHash: sha256Hex(handoff), resultSealed: seal(JSON.stringify({ platform: row.platform, variant: row.variant, accounts: result.accounts })), expiresAt: new Date(now + HANDOFF_TTL_MS) }
  });
  return back({ code: handoff });
}

// The app collects the result. Single use: the row is deleted on success.
async function claim(db, { tenant, install, owner = false, body, now = Date.now() }) {
  const b = body || {};
  const handoff = typeof b.handoff === 'string' ? b.handoff : '';
  if (!handoff || handoff.length > 200) throw fail(400, 'bad_request', 'handoff is required.');
  if (!isVerifier(b.codeVerifier)) throw fail(400, 'bad_request', 'codeVerifier is required.');
  const row = await db.socialConnect.findUnique({ where: { handoffHash: sha256Hex(handoff) } });
  if (!row || row.tenantId !== tenant.id || row.installId !== install.id || !row.resultSealed || row.claimedAt || new Date(row.expiresAt).getTime() <= now) {
    throw fail(400, 'invalid_handoff', 'This connection expired or was already used. Connect again.');
  }
  if (!verifierMatches(b.codeVerifier, row.appChallenge)) throw fail(400, 'invalid_handoff', 'This connection expired or was already used. Connect again.');
  if (!owner) await requireAddon(db, tenant.id, install.id, now, row.platform);
  const result = JSON.parse(open(row.resultSealed));
  await db.socialConnect.delete({ where: { id: row.id } });
  return result;
}

// Refresh for the platforms whose refresh needs the app secret.
async function refresh(db, { tenant, install, owner = false, body, now = Date.now() }) {
  const b = body || {};
  if (b.platform === 'instagram') throw fail(400, 'refresh_not_needed', 'Instagram tokens are renewed by the app itself (graph.instagram.com/refresh_access_token).');
  if (b.platform !== 'tiktok' && b.platform !== 'linkedin') throw fail(400, 'bad_request', 'platform must be tiktok or linkedin.');
  if (typeof b.refreshToken !== 'string' || !b.refreshToken || b.refreshToken.length > 4096) throw fail(400, 'bad_request', 'refreshToken is required.');
  if (!owner) await requireAddon(db, tenant.id, install.id, now, b.platform);
  if (!P.credsFor(b.platform, null)) throw fail(503, 'platform_not_configured', 'This platform is not set up on the server yet.');
  return P.refresh({ platform: b.platform, variant: null, refreshToken: b.refreshToken });
}

// Which platforms the server can connect right now (no secrets): the app shows "not set up yet" for the others.
function availability() {
  return {
    instagram: { facebook: Boolean(P.credsFor('instagram', 'facebook')), instagram: Boolean(P.credsFor('instagram', 'instagram')) },
    facebook: Boolean(P.credsFor('facebook', null)),
    tiktok: Boolean(P.credsFor('tiktok', null)),
    linkedin: Boolean(P.credsFor('linkedin', null))
  };
}

module.exports = { start, callback, claim, refresh, availability, callbackUrl, requireAddon, STATE_TTL_MS, HANDOFF_TTL_MS };
