'use strict';
// OAuth endpoints and request shapes for the platforms that connect straight from the app (no SoftGlaze
// server in the middle): YouTube (Google installed-app loopback flow, PKCE) and X (OAuth 2.0 authorization
// code with PKCE, public client). Pure: `fetch` is injected, nothing here logs a token.
//
// Sources (checked 15 Dec 2026):
//   Google  developers.google.com/identity/protocols/oauth2/native-app  (client_secret is optional there)
//   X       docs.x.com/resources/fundamentals/authentication/oauth-2-0/authorization-code
//           Authorize https://x.com/i/oauth2/authorize, token https://api.x.com/2/oauth2/token, refresh needs
//           client_id for a public client, redirect URI is matched exactly, `offline.access` is required for a
//           refresh token, scope `media` "replaces deprecated alias media.write" (old tokens keep working).

const PLATFORMS = Object.freeze(['instagram', 'tiktok', 'youtube', 'facebook', 'x', 'linkedin']);
// Connect straight from the app in this release; the others need the SoftGlaze connect service.
const DIRECT_PLATFORMS = Object.freeze(['youtube', 'x']);

const GOOGLE = Object.freeze({
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  revokeUrl: 'https://oauth2.googleapis.com/revoke',
  channelsUrl: 'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
  // youtube.force-ssl is what videos.update (edit title, description, tags after posting) accepts; youtube.upload is not enough for it.
  scopes: Object.freeze(['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/youtube.force-ssl'])
});

const X = Object.freeze({
  authUrl: 'https://x.com/i/oauth2/authorize',
  tokenUrl: 'https://api.x.com/2/oauth2/token',
  revokeUrl: 'https://api.x.com/2/oauth2/revoke',
  meUrl: 'https://api.x.com/2/users/me?user.fields=profile_image_url,username,name',
  // `media` is the current name of the media-upload scope (`media.write` is its deprecated alias).
  scopes: Object.freeze(['tweet.read', 'tweet.write', 'users.read', 'media', 'offline.access']),
  defaultPort: 47621,
  callbackPath: '/callback'
});

class OAuthError extends Error {
  constructor(message, { code = 'SOCIAL_OAUTH_FAILED', oauthError = null, status = null, transient = false } = {}) {
    super(message);
    this.name = 'OAuthError';
    this.code = code;
    this.oauthError = oauthError; // the OAuth `error` string (invalid_grant, ...), never a token
    this.status = status;
    this.transient = transient; // network or 5xx: try again later, do not change the account status
  }
}

async function postForm(fetchFn, url, fields, headers = {}) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null && v !== '') body.set(k, String(v));
  let res;
  try {
    res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', ...headers }, body: body.toString() });
  } catch (_) {
    throw new OAuthError('Could not reach the sign-in server. Check the internet connection.', { code: 'SOCIAL_NETWORK', transient: true });
  }
  let json = {};
  try { json = await res.json(); } catch (_) { json = {}; }
  if (res.status >= 200 && res.status < 300) return json;
  const oauthError = typeof json.error === 'string' ? json.error.slice(0, 64) : null;
  throw new OAuthError(
    oauthError ? `The sign-in server refused the request (${oauthError}).` : `The sign-in server answered ${res.status}.`,
    { code: res.status >= 500 || res.status === 429 ? 'SOCIAL_NETWORK' : 'SOCIAL_OAUTH_FAILED', oauthError, status: res.status, transient: res.status >= 500 || res.status === 429 }
  );
}

async function getJson(fetchFn, url, accessToken) {
  let res;
  try { res = await fetchFn(url, { method: 'GET', headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' } }); }
  catch (_) { throw new OAuthError('Could not reach the platform. Check the internet connection.', { code: 'SOCIAL_NETWORK', transient: true }); }
  let json = {};
  try { json = await res.json(); } catch (_) { json = {}; }
  if (res.status < 200 || res.status >= 300) {
    throw new OAuthError(`The platform answered ${res.status} when reading the account.`, { code: res.status >= 500 ? 'SOCIAL_NETWORK' : 'SOCIAL_OAUTH_FAILED', status: res.status, transient: res.status >= 500 });
  }
  return json;
}

function tokenResult(json, nowMs) {
  const expiresIn = Number(json.expires_in);
  return {
    accessToken: typeof json.access_token === 'string' ? json.access_token : '',
    refreshToken: typeof json.refresh_token === 'string' && json.refresh_token ? json.refresh_token : null,
    expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(nowMs + expiresIn * 1000) : null,
    scopes: typeof json.scope === 'string' ? json.scope.split(/\s+/).filter(Boolean) : null
  };
}

const youtube = {
  platform: 'youtube',
  scopes: GOOGLE.scopes,
  // cred: { clientId, clientSecret? }
  buildAuthUrl({ cred, redirectUri, state, challenge }) {
    const q = new URLSearchParams({
      client_id: cred.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: GOOGLE.scopes.join(' '),
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      access_type: 'offline',
      prompt: 'consent'
    });
    return `${GOOGLE.authUrl}?${q.toString()}`;
  },
  async exchange({ fetch: f, cred, code, verifier, redirectUri, nowMs = Date.now() }) {
    const json = await postForm(f, GOOGLE.tokenUrl, {
      client_id: cred.clientId, client_secret: cred.clientSecret, code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirectUri
    });
    return tokenResult(json, nowMs);
  },
  async refresh({ fetch: f, cred, refreshToken, nowMs = Date.now() }) {
    const json = await postForm(f, GOOGLE.tokenUrl, { client_id: cred.clientId, client_secret: cred.clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' });
    return tokenResult(json, nowMs);
  },
  async fetchAccount({ fetch: f, accessToken }) {
    const json = await getJson(f, GOOGLE.channelsUrl, accessToken);
    const ch = Array.isArray(json.items) ? json.items[0] : null;
    if (!ch || !ch.id) throw new OAuthError('This Google account has no YouTube channel. Create a channel first, then connect again.', { code: 'SOCIAL_NO_CHANNEL' });
    const sn = ch.snippet || {};
    const thumbs = sn.thumbnails || {};
    const thumb = (thumbs.default || thumbs.medium || thumbs.high || {}).url || null;
    return {
      externalId: String(ch.id),
      handle: typeof sn.customUrl === 'string' && sn.customUrl ? sn.customUrl : null,
      displayName: typeof sn.title === 'string' ? sn.title : null,
      avatarUrl: safeUrl(thumb)
    };
  },
  async revoke({ fetch: f, token }) { await postForm(f, GOOGLE.revokeUrl, { token }); }
};

const x = {
  platform: 'x',
  scopes: X.scopes,
  // cred: { clientId } (public client: no secret)
  buildAuthUrl({ cred, redirectUri, state, challenge }) {
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: cred.clientId,
      redirect_uri: redirectUri,
      scope: X.scopes.join(' '),
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256'
    });
    return `${X.authUrl}?${q.toString()}`;
  },
  async exchange({ fetch: f, cred, code, verifier, redirectUri, nowMs = Date.now() }) {
    const json = await postForm(f, X.tokenUrl, { code, grant_type: 'authorization_code', client_id: cred.clientId, redirect_uri: redirectUri, code_verifier: verifier });
    return tokenResult(json, nowMs);
  },
  async refresh({ fetch: f, cred, refreshToken, nowMs = Date.now() }) {
    const json = await postForm(f, X.tokenUrl, { refresh_token: refreshToken, grant_type: 'refresh_token', client_id: cred.clientId });
    return tokenResult(json, nowMs);
  },
  async fetchAccount({ fetch: f, accessToken }) {
    const json = await getJson(f, X.meUrl, accessToken);
    const u = json && json.data;
    if (!u || !u.id) throw new OAuthError('X did not return the account. Try again.', { code: 'SOCIAL_NO_ACCOUNT' });
    return {
      externalId: String(u.id),
      handle: typeof u.username === 'string' && u.username ? `@${u.username}` : null,
      displayName: typeof u.name === 'string' ? u.name : null,
      avatarUrl: safeUrl(u.profile_image_url)
    };
  },
  async revoke({ fetch: f, cred, token }) { await postForm(f, X.revokeUrl, { token, token_type_hint: 'refresh_token', client_id: cred.clientId }); }
};

// Avatars are shown in <img>: https only.
function safeUrl(u) {
  if (typeof u !== 'string') return null;
  try { const p = new URL(u); return p.protocol === 'https:' ? p.toString() : null; } catch (_) { return null; }
}

const PROVIDERS = Object.freeze({ youtube, x });

module.exports = { PLATFORMS, DIRECT_PLATFORMS, GOOGLE, X, PROVIDERS, OAuthError };
