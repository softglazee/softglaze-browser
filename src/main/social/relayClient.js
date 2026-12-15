'use strict';
// The app's side of the SoftGlaze connect service (licensing-server/src/social/*, docs/SOCIAL-CONNECT.md) for
// Instagram, TikTok and LinkedIn: start a connect, claim its one-time result, refresh with the server-held secret, and
// ask which platforms the server has set up. Pure apart from the injected `transport`, so node:test runs it offline.
//
// transport: { get(path), post(path, body) } -> parsed JSON, rejecting with an Error that carries .status and .code (the
// server's short error code) like licenseClient.requestJson. identity: async () => { installId, installSecret } | null.
const { OAuthError } = require('./providers');

const RELAY_PLATFORMS = Object.freeze(['instagram', 'facebook', 'tiktok', 'linkedin']);
const VARIANTS = Object.freeze(['facebook', 'instagram']);
const PLATFORMS_TTL_MS = 60 * 1000;

function err(message, code, extra = {}) { return Object.assign(new Error(message), { code }, extra); }

// Server errors -> the codes the page translates.
function mapServerError(e) {
  const code = e && e.code;
  if (code === 'platform_not_configured') return err('This platform is not set up on the SoftGlaze connect service yet.', 'SOCIAL_NOT_SET_UP');
  if (code === 'addon_required') return err('Social Publisher is not active for this install.', 'PLAN_LIMIT', { limit: 'social' });
  if (code === 'platform_not_bought') return err(`The ${e.platform || 'platform'} add-on is not active for this install.`, 'SOCIAL_PLATFORM_NOT_BOUGHT', { platform: e.platform || null });
  if (code === 'owner_cert_invalid') return err('The connect service did not accept the owner certificate.', 'SOCIAL_OWNER_REFUSED');
  if (code === 'owner_tenant_not_configured') return err('The connect service has no owner tenant set.', 'SOCIAL_OWNER_REFUSED');
  if (code === 'invalid_handoff') return err('The connection expired or was already used. Connect again.', 'SOCIAL_HANDOFF_EXPIRED');
  if (e && (e.network || e.status === 502 || e.status === 503 || e.status === 429 || (e.status >= 500))) return err('Could not reach the SoftGlaze connect service. Check the internet connection.', 'SOCIAL_OFFLINE');
  return err((e && e.message) || 'The connect service refused the request.', 'SOCIAL_OAUTH_FAILED');
}

// The `error` the platform page's return carries (relay.callback) -> the page's code.
const RETURN_ERRORS = Object.freeze({
  access_denied: 'SOCIAL_DENIED',
  no_instagram_account: 'SOCIAL_NO_INSTAGRAM_ACCOUNT',
  no_facebook_page: 'SOCIAL_NO_FACEBOOK_PAGE',
  facebook_page_no_rights: 'SOCIAL_FACEBOOK_NO_RIGHTS',
  instagram_not_professional: 'SOCIAL_INSTAGRAM_NOT_PROFESSIONAL',
  platform_not_configured: 'SOCIAL_NOT_SET_UP',
  platform_unreachable: 'SOCIAL_OFFLINE',
  platform_refused: 'SOCIAL_PLATFORM_REFUSED'
});
const returnError = (value) => err(`The connection did not finish (${String(value).slice(0, 40)}).`, RETURN_ERRORS[value] || 'SOCIAL_PLATFORM_REFUSED');

// owner (optional): async () => { ownerCert, machineHash, baseUrl } | null. On a certified owner build (no tenant, no install)
// the requests carry { ownerCert, machineHash } instead of the install's credentials and go to baseUrl
// (social/ownerAccess.js); transport gets it as its third argument, { baseUrl }.
function createRelayClient({ transport, identity, tenantId, owner = null, now = () => Date.now() }) {
  if (!transport || !identity || !tenantId) throw new Error('createRelayClient: missing dependency.');
  let cache = { at: 0, value: null, mode: '' };

  // -> { fields, opts }: what to send as identity and the transport options for this call.
  async function who() {
    const o = owner ? await owner() : null;
    if (o) return { fields: { ownerCert: o.ownerCert, machineHash: o.machineHash }, opts: { baseUrl: o.baseUrl }, owner: true };
    const i = await identity();
    if (!i || !i.installId || !i.installSecret) throw err('This app is not registered with the licensing server yet. Check the internet connection.', 'SOCIAL_OFFLINE');
    return { fields: { tenantId: tenantId(), installId: i.installId, installSecret: i.installSecret }, opts: undefined, owner: false };
  }

  async function call(path, body) {
    try { const w = await who(); return await (w.opts ? transport.post(path, { ...w.fields, ...body }, w.opts) : transport.post(path, { ...w.fields, ...body })); } catch (e) { throw (e && e.code && String(e.code).startsWith('SOCIAL_')) ? e : mapServerError(e); }
  }

  return {
    // Who is asking, for the temporary media host: { fields, opts, owner } (see who()).
    who,
    // -> { authUrl, state, variant }
    start: ({ platform, variant, codeChallenge, appState, appRedirect }) => call('/v1/social/connect/start', { platform, ...(variant ? { variant } : {}), codeChallenge, appState, appRedirect }),
    // -> { platform, variant, accounts: [{ externalId, handle, displayName, avatarUrl, accessToken, refreshToken, expiresAt, scopes, kind }] }
    claim: ({ handoff, codeVerifier }) => call('/v1/social/connect/claim', { handoff, codeVerifier }),
    // TikTok and LinkedIn refresh need the app secret, so they go through the server. A refusal the platform meant
    // (invalid_grant and kin) is an OAuthError, so the service's dead-token handling applies; anything else is transient.
    async refresh({ platform, refreshToken }) {
      let r;
      try { const w = await who(); r = await (w.opts ? transport.post('/v1/social/refresh', { ...w.fields, platform, refreshToken }, w.opts) : transport.post('/v1/social/refresh', { ...w.fields, platform, refreshToken })); } catch (e) {
        if (e && e.status === 400 && e.oauthError) throw new OAuthError('The platform refused the refresh.', { oauthError: String(e.oauthError).slice(0, 64), status: 400 });
        throw new OAuthError('Could not refresh through the connect service.', { code: 'SOCIAL_NETWORK', transient: true });
      }
      return {
        accessToken: typeof r.accessToken === 'string' ? r.accessToken : '',
        refreshToken: typeof r.refreshToken === 'string' && r.refreshToken ? r.refreshToken : null,
        expiresAt: r.expiresAt ? new Date(r.expiresAt) : null,
        scopes: Array.isArray(r.scopes) ? r.scopes : null
      };
    },
    // Which platforms the server can connect right now, or null when it cannot be asked (offline, older server).
    async platforms({ force = false } = {}) {
      const o = owner ? await owner().catch(() => null) : null;
      const mode = o ? o.baseUrl : '';
      if (!force && cache.mode === mode && now() - cache.at < PLATFORMS_TTL_MS) return cache.value;
      let value = null;
      try {
        const r = o ? await transport.get('/v1/social/platforms', { baseUrl: o.baseUrl }) : await transport.get(`/v1/social/platforms?tenantId=${encodeURIComponent(tenantId())}`);
        if (r && typeof r === 'object' && r.tiktok !== undefined) value = { instagram: { facebook: Boolean(r.instagram && r.instagram.facebook), instagram: Boolean(r.instagram && r.instagram.instagram) }, facebook: r.facebook === undefined ? Boolean(r.instagram && r.instagram.facebook) : Boolean(r.facebook), tiktok: Boolean(r.tiktok), linkedin: Boolean(r.linkedin) };
      } catch (_) { value = null; }
      cache = { at: now(), value, mode };
      return value;
    }
  };
}

// Instagram API with Instagram Login: a long-lived token renews itself (no secret), so the app does it directly.
// https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=<token>
// The token must be at least 24 hours old and not expired; the service refreshes with 30 days left.
async function refreshInstagramToken({ fetch: f, accessToken, nowMs = Date.now() }) {
  let res;
  try { res = await f(`https://graph.instagram.com/refresh_access_token?${new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: accessToken }).toString()}`, { method: 'GET', headers: { accept: 'application/json' } }); }
  catch (_) { throw new OAuthError('Could not reach Instagram.', { code: 'SOCIAL_NETWORK', transient: true }); }
  let json = {};
  try { json = await res.json(); } catch (_) { json = {}; }
  if (res.status >= 200 && res.status < 300 && json.access_token) {
    const s = Number(json.expires_in);
    return { accessToken: json.access_token, refreshToken: null, expiresAt: Number.isFinite(s) && s > 0 ? new Date(nowMs + s * 1000) : null, scopes: null };
  }
  const e = json && typeof json.error === 'object' && json.error ? json.error : {};
  const transient = res.status >= 500 || res.status === 429;
  // OAuthException code 190 = the token is invalid or expired: only then is it dead (a "too new to refresh" answer is not).
  throw new OAuthError('Instagram refused the refresh.', { code: transient ? 'SOCIAL_NETWORK' : 'SOCIAL_OAUTH_FAILED', oauthError: Number(e.code) === 190 ? 'invalid_token' : null, status: res.status, transient });
}

module.exports = { RELAY_PLATFORMS, VARIANTS, createRelayClient, refreshInstagramToken, returnError, mapServerError };
