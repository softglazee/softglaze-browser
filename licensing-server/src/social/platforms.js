'use strict';
// Social Publisher connect relay, platform side: authorize URLs, code exchange, refresh and account lookup for
// Instagram (two connection types), TikTok and LinkedIn. Pure apart from `fetch` (injected, so tests run offline).
// Nothing here logs or stores a token. Credentials come from the server environment (live, see env.js):
//
//   Instagram, Facebook Login for Business (variant "facebook", the default; direct upload from the PC):
//     SOCIAL_FACEBOOK_APP_ID / SOCIAL_FACEBOOK_APP_SECRET        (SOCIAL_META_GRAPH_VERSION, default v27.0)
//   Instagram API with Instagram Login (variant "instagram", for accounts without a Facebook Page):
//     SOCIAL_INSTAGRAM_APP_ID / SOCIAL_INSTAGRAM_APP_SECRET      (the Instagram app id/secret of the Meta app)
//   Facebook Pages (platform "facebook"): the SAME Meta app as Instagram via Facebook Login for Business
//     (SOCIAL_FACEBOOK_APP_ID / SOCIAL_FACEBOOK_APP_SECRET), its own redirect URI .../callback/facebook
//   Newer Meta apps only offer "Unified login" (Facebook Login for Business with a configuration): the permissions live in
//   a configuration made in the App Dashboard, and the login dialog takes config_id instead of scope.
//     SOCIAL_FACEBOOK_CONFIG_ID        used for Instagram (variant "facebook") and, unless the next one is set, Pages
//     SOCIAL_FACEBOOK_PAGES_CONFIG_ID  optional, a separate configuration for Facebook Pages
//   With neither set the dialog asks with scope as before. A System-user token configuration (the Instagram API with Unified
//   Login) is recognised after the code exchange and handled by unifiedInstagramAccounts.
//   TikTok:   SOCIAL_TIKTOK_CLIENT_KEY / SOCIAL_TIKTOK_CLIENT_SECRET
//   LinkedIn: SOCIAL_LINKEDIN_CLIENT_ID / SOCIAL_LINKEDIN_CLIENT_SECRET
//             SOCIAL_LINKEDIN_ORGS=on adds Company Page scopes (Community Management API must be approved)
//             SOCIAL_LINKEDIN_VERSION (YYYYMM, default 202611) for the /rest calls
//
// Sources (checked 15 Dec 2026; Unified Login 16 Dec 2026):
//   Instagram Login   developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login
//                     authorize https://www.instagram.com/oauth/authorize (scope comma separated), POST
//                     https://api.instagram.com/oauth/access_token (answer { data: [{ access_token, user_id, permissions }] },
//                     the code may end in "#_"), GET graph.instagram.com/access_token?grant_type=ig_exchange_token (server
//                     side, secret), GET graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token (no secret).
//   Facebook Login    developers.facebook.com/docs/facebook-login/facebook-login-for-business and
//                     .../instagram-platform/instagram-api-with-facebook-login/content-publishing (permissions
//                     instagram_basic, instagram_content_publish, pages_read_engagement; the Page access token publishes;
//                     rupload.facebook.com resumable upload is for apps that use Facebook Login for Business).
//                     A Page token obtained from a long-lived user token does not expire.
//   TikTok            developers.tiktok.com/doc/login-kit-web (authorize https://www.tiktok.com/v2/auth/authorize/, https
//                     redirect URI registered, scope comma separated; the web flow lists no PKCE parameters, so none is sent;
//                     the desktop flow, which the app does not use, is the one that needs a hex SHA-256 challenge),
//                     .../oauth-user-access-token-management (access token 2 h, refresh token 180 days and it ROTATES:
//                     store the new one every time), .../tiktok-api-v2-get-user-info (user.info.basic: open_id, avatar_url,
//                     display_name). Token endpoint https://open.tiktokapis.com/v2/oauth/token/ (form).
//   LinkedIn          learn.microsoft.com/linkedin/shared/authentication/authorization-code-flow (60-day access token; refresh
//                     tokens only for approved partners, so a missing refresh_token is normal), GET /v2/userinfo,
//                     .../community-management/organizations/organization-access-control-by-role (GET /rest/organizationAcls
//                     ?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED, headers X-Restli-Protocol-Version 2.0.0 and
//                     Linkedin-Version).
const { liveEnv } = require('../env');

const PLATFORMS = Object.freeze(['instagram', 'facebook', 'tiktok', 'linkedin']);
const IG_VARIANTS = Object.freeze(['facebook', 'instagram']);
const TIMEOUT_MS = 12000;

class RelayError extends Error {
  // code is the stable machine code the app maps to text; status is the HTTP status the relay answers with.
  constructor(code, message, { status = 502, transient = false, oauthError = null } = {}) {
    super(message || code);
    this.name = 'RelayError';
    this.code = code;
    this.status = status;
    this.transient = transient;
    this.oauthError = oauthError;
  }
}

let fetchImpl = (...a) => fetch(...a);
let nowImpl = () => Date.now();
function setFetchForTests(fn) { fetchImpl = fn || ((...a) => fetch(...a)); }
function setNowForTests(fn) { nowImpl = fn || (() => Date.now()); }

const env = (name) => { const v = liveEnv(name); return v ? String(v).trim() : ''; };
const graphVersion = () => { const v = env('SOCIAL_META_GRAPH_VERSION'); return /^v\d{1,3}\.\d{1,2}$/.test(v) ? v : 'v27.0'; };
const linkedinVersion = () => { const v = env('SOCIAL_LINKEDIN_VERSION'); return /^\d{6}$/.test(v) ? v : '202611'; };
const linkedinOrgs = () => /^(on|1|true|yes)$/i.test(env('SOCIAL_LINKEDIN_ORGS'));

// The credentials of one connection type, or null while the owner has not set them up.
function credsFor(platform, variant) {
  const pair = (a, b) => { const id = env(a); const secret = env(b); return id && secret ? { id, secret } : null; };
  if (platform === 'instagram') return variant === 'instagram' ? pair('SOCIAL_INSTAGRAM_APP_ID', 'SOCIAL_INSTAGRAM_APP_SECRET') : pair('SOCIAL_FACEBOOK_APP_ID', 'SOCIAL_FACEBOOK_APP_SECRET');
  if (platform === 'facebook') return pair('SOCIAL_FACEBOOK_APP_ID', 'SOCIAL_FACEBOOK_APP_SECRET');
  if (platform === 'tiktok') return pair('SOCIAL_TIKTOK_CLIENT_KEY', 'SOCIAL_TIKTOK_CLIENT_SECRET');
  if (platform === 'linkedin') return pair('SOCIAL_LINKEDIN_CLIENT_ID', 'SOCIAL_LINKEDIN_CLIENT_SECRET');
  return null;
}

// Which callback path (appended to /v1/social/callback/) each connection uses. The Facebook and Instagram logins are
// two different apps in Meta's console, so each registers its own redirect URI.
const routeKey = (platform, variant) => (platform === 'instagram' && variant === 'instagram' ? 'instagram-login' : platform);
const ROUTE_KEYS = Object.freeze(['instagram', 'instagram-login', 'facebook', 'tiktok', 'linkedin']);
function fromRouteKey(key) {
  if (key === 'instagram') return { platform: 'instagram', variant: 'facebook' };
  if (key === 'instagram-login') return { platform: 'instagram', variant: 'instagram' };
  if (key === 'facebook' || key === 'tiktok' || key === 'linkedin') return { platform: key, variant: null };
  return null;
}

const SCOPES = Object.freeze({
  facebook: ['instagram_basic', 'instagram_content_publish', 'pages_read_engagement', 'pages_show_list', 'business_management', 'instagram_manage_insights'],
  // Facebook Pages (Graph API, Pages: publish a video). pages_manage_posts + pages_read_engagement + pages_show_list is the
  // documented set for POST /{page-id}/videos (developers.facebook.com/docs/graph-api/reference/page/videos, 15 Dec 2026);
  // read_insights adds the video view counts. publish_video is NOT needed for Pages (it is the legacy user-profile permission).
  facebookPages: ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement', 'read_insights'],
  instagram: ['instagram_business_basic', 'instagram_business_content_publish', 'instagram_business_manage_insights'],
  // Instagram API with Unified Login: the permissions come from the configuration; these are the ones publishing uses.
  unified: ['instagram_basic', 'instagram_content_publish', 'instagram_manage_insights'],
  tiktok: ['user.info.basic', 'video.publish', 'video.list'],
  linkedin: ['openid', 'profile', 'w_member_social'],
  // The Company Page scopes. r_organization_admin is what the Organization Access Control page lists for finding the
  // Pages a member administers.
  linkedinOrgs: ['w_organization_social', 'r_organization_social', 'r_organization_admin']
});
const linkedinScopes = () => (linkedinOrgs() ? [...SCOPES.linkedin, ...SCOPES.linkedinOrgs] : SCOPES.linkedin);

function scopesFor(platform, variant) {
  if (platform === 'instagram') return SCOPES[variant === 'instagram' ? 'instagram' : 'facebook'];
  if (platform === 'facebook') return SCOPES.facebookPages;
  if (platform === 'linkedin') return linkedinScopes();
  return SCOPES.tiktok;
}

// ---- HTTP helpers ----
async function http(url, init = {}) {
  let res;
  try {
    res = await fetchImpl(url, { ...init, signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined });
  } catch (_) {
    throw new RelayError('platform_unreachable', 'Could not reach the platform.', { status: 502, transient: true });
  }
  let json = {};
  try { json = await res.json(); } catch (_) { json = {}; }
  return { status: res.status, ok: res.status >= 200 && res.status < 300, json: json && typeof json === 'object' ? json : {} };
}

const form = (fields) => {
  const b = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null && v !== '') b.set(k, String(v));
  return b.toString();
};

// A refused request -> RelayError. The platform's own error string is kept (short, never a token) because the app
// decides from it whether the grant is dead (invalid_grant and kin) or the failure is passing.
function refused(r, what) {
  const j = r.json || {};
  const e = (j.error && typeof j.error === 'object') ? j.error : null; // Meta: { error: { message, type, code } }
  const raw = (typeof j.error === 'string' ? j.error : (e && (e.type || e.message))) || j.error_type || j.error_code || '';
  const oauthError = String(raw).slice(0, 64) || null;
  const transient = r.status >= 500 || r.status === 429;
  return new RelayError(transient ? 'platform_unreachable' : 'platform_refused', `${what} was refused${oauthError ? ` (${oauthError})` : ` (${r.status})`}.`, { status: transient ? 502 : 400, transient, oauthError });
}

const safeUrl = (u) => { try { const p = new URL(String(u)); return p.protocol === 'https:' ? p.toString() : null; } catch (_) { return null; } };
const iso = (ms) => new Date(ms).toISOString();
const expiryFrom = (seconds) => { const n = Number(seconds); return Number.isFinite(n) && n > 0 ? iso(nowImpl() + n * 1000) : null; };
const scopeList = (s, fallback) => (typeof s === 'string' && s ? s.split(/[\s,]+/).filter(Boolean) : fallback);

// ---- Authorize URLs ----
// Meta's login dialog. With a configuration id (Facebook Login for Business, "Unified login") the permissions come from the
// configuration, so config_id replaces scope and override_default_response_type keeps the answer a code, as the
// dashboard's own login URL does. A malformed id is ignored rather than sent.
// prompt=login on the Instagram button: with a Unified Login configuration Meta then always offers "Continue with
// Instagram" next to Facebook (instagram-api-with-unified-login/get-started, step 4), so the person signs in with Instagram
// directly instead of continuing as whoever is logged in to Facebook.
function metaDialogUrl(c, redirectUri, state, configId, scopes, { instagramChoice = false } = {}) {
  const q = new URLSearchParams({ client_id: c.id, redirect_uri: redirectUri, state, response_type: 'code' });
  if (instagramChoice) q.set('prompt', 'login');
  if (/^\d{5,25}$/.test(configId)) { q.set('config_id', configId); q.set('override_default_response_type', 'true'); }
  else q.set('scope', scopes.join(','));
  return `https://www.facebook.com/${graphVersion()}/dialog/oauth?${q.toString()}`;
}

// -> the URL to open in the person's profile. `state` is the relay's own random state.
function buildAuthUrl({ platform, variant, redirectUri, state }) {
  const c = credsFor(platform, variant);
  if (!c) throw new RelayError('platform_not_configured', 'This platform is not set up on the server yet.', { status: 503 });
  if (platform === 'instagram' && variant === 'instagram') {
    const q = new URLSearchParams({ client_id: c.id, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES.instagram.join(','), state });
    return `https://www.instagram.com/oauth/authorize?${q.toString()}`;
  }
  if (platform === 'instagram') {
    const configId = env('SOCIAL_FACEBOOK_CONFIG_ID');
    return metaDialogUrl(c, redirectUri, state, configId, SCOPES.facebook, { instagramChoice: /^\d{5,25}$/.test(configId) });
  }
  if (platform === 'facebook') {
    return metaDialogUrl(c, redirectUri, state, env('SOCIAL_FACEBOOK_PAGES_CONFIG_ID') || env('SOCIAL_FACEBOOK_CONFIG_ID'), SCOPES.facebookPages);
  }
  if (platform === 'tiktok') {
    const q = new URLSearchParams({ client_key: c.id, response_type: 'code', scope: SCOPES.tiktok.join(','), redirect_uri: redirectUri, state });
    return `https://www.tiktok.com/v2/auth/authorize/?${q.toString()}`;
  }
  const q = new URLSearchParams({ response_type: 'code', client_id: c.id, redirect_uri: redirectUri, state, scope: linkedinScopes().join(' ') });
  return `https://www.linkedin.com/oauth/v2/authorization?${q.toString()}`;
}

// ---- Code exchange -> { accounts: [...] } ----
// account: { externalId, handle, displayName, avatarUrl, accessToken, refreshToken|null, expiresAt|null (ISO),
//            refreshExpiresAt|null, scopes: [..], kind: 'user'|'page'|'organization' }
async function exchange({ platform, variant, code, redirectUri }) {
  const c = credsFor(platform, variant);
  if (!c) throw new RelayError('platform_not_configured', 'This platform is not set up on the server yet.', { status: 503 });
  if (platform === 'instagram' && variant === 'instagram') return instagramLoginExchange(c, code, redirectUri);
  if (platform === 'instagram') return facebookExchange(c, code, redirectUri);
  if (platform === 'facebook') return facebookPagesExchange(c, code, redirectUri);
  if (platform === 'tiktok') return tiktokExchange(c, code, redirectUri);
  return linkedinExchange(c, code, redirectUri);
}

async function instagramLoginExchange(c, rawCode, redirectUri) {
  const code = String(rawCode).replace(/#_$/, '');
  const short = await http('https://api.instagram.com/oauth/access_token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form({ client_id: c.id, client_secret: c.secret, grant_type: 'authorization_code', redirect_uri: redirectUri, code })
  });
  if (!short.ok) throw refused(short, 'The Instagram sign-in');
  const first = Array.isArray(short.json.data) ? short.json.data[0] : short.json; // documented as { data: [..] }; a flat answer is tolerated
  if (!first || !first.access_token) throw new RelayError('platform_refused', 'Instagram did not return an access token.', { status: 400 });
  const longq = new URLSearchParams({ grant_type: 'ig_exchange_token', client_secret: c.secret, access_token: first.access_token });
  const long = await http(`https://graph.instagram.com/access_token?${longq.toString()}`, { headers: { accept: 'application/json' } });
  if (!long.ok || !long.json.access_token) throw refused(long, 'The Instagram long-lived token request');
  const token = long.json.access_token;
  const me = await http(`https://graph.instagram.com/me?${new URLSearchParams({ fields: 'user_id,username,name,profile_picture_url,account_type' }).toString()}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  if (!me.ok) throw refused(me, 'Reading the Instagram account');
  const id = me.json.user_id || me.json.id || first.user_id;
  if (!id) throw new RelayError('no_instagram_account', 'Instagram did not return the account.', { status: 400 });
  const type = String(me.json.account_type || '').toUpperCase();
  if (type && type !== 'BUSINESS' && type !== 'MEDIA_CREATOR' && type !== 'CREATOR') {
    throw new RelayError('instagram_not_professional', 'This Instagram account is not a Professional (Business or Creator) account.', { status: 400 });
  }
  return {
    accounts: [{
      externalId: String(id),
      handle: me.json.username ? `@${me.json.username}` : null,
      displayName: me.json.name || null,
      avatarUrl: safeUrl(me.json.profile_picture_url),
      accessToken: token,
      // Instagram long-lived tokens are renewed by the app itself (no secret): the token is its own refresh credential.
      refreshToken: null,
      expiresAt: expiryFrom(long.json.expires_in),
      refreshExpiresAt: null,
      scopes: scopeList(first.permissions, SCOPES.instagram),
      kind: 'user'
    }]
  };
}

// Code -> the token Meta gives for it. -> { base, token, expiresIn }
async function facebookCodeToken(c, code, redirectUri) {
  const base = `https://graph.facebook.com/${graphVersion()}`;
  const short = await http(`${base}/oauth/access_token?${new URLSearchParams({ client_id: c.id, client_secret: c.secret, redirect_uri: redirectUri, code }).toString()}`, { headers: { accept: 'application/json' } });
  if (!short.ok || !short.json.access_token) throw refused(short, 'The Facebook sign-in');
  return { base, token: short.json.access_token, expiresIn: short.json.expires_in };
}

// A configuration with a System-user access token (the Instagram API with Unified Login) answers the code with a Business
// Integration System User token: /me is then that system user and carries client_business_id. A User access token
// configuration has no such field. Docs (checked 16 Dec 2026): developers.facebook.com/documentation/instagram-platform/
// instagram-api-with-unified-login/get-started (step 6) and .../authentication. -> the client business id, or null.
async function clientBusinessId(base, token) {
  const r = await http(`${base}/me?${new URLSearchParams({ fields: 'client_business_id' }).toString()}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  return r.ok && r.json.client_business_id ? String(r.json.client_business_id) : null;
}

// Code -> short-lived -> long-lived user token (the Page tokens it yields do not expire). -> { base, token }
async function facebookUserToken(c, code, redirectUri, first = null) {
  const { base, token: shortToken } = first || await facebookCodeToken(c, code, redirectUri);
  const long = await http(`${base}/oauth/access_token?${new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: c.id, client_secret: c.secret, fb_exchange_token: shortToken }).toString()}`, { headers: { accept: 'application/json' } });
  if (!long.ok || !long.json.access_token) throw refused(long, 'The Facebook long-lived token request');
  return { base, token: long.json.access_token };
}

// The Pages the person granted. /me/accounts lists only Pages the person holds a role on directly; a Page owned by a
// business portfolio and granted through Facebook Login for Business can be missing there (it came back empty for a
// granted Page on 16 Dec 2026). The grant itself names the Pages: debug_token -> granular_scopes[].target_ids for the
// pages_* permissions (developers.facebook.com/docs/facebook-login/guides/access-tokens/debugging). Those are read one
// by one with the same fields. `fields` must not ask for `tasks`, which a Page node does not have. -> [page]
async function grantedPages(c, base, token, fields) {
  const auth = { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } };
  const listed = await http(`${base}/me/accounts?${new URLSearchParams({ fields: `${fields},tasks`, limit: '100' }).toString()}`, auth);
  if (!listed.ok) throw refused(listed, 'Reading the Facebook Pages');
  const pages = (Array.isArray(listed.json.data) ? listed.json.data : []).filter((p) => p && p.id);
  const have = new Set(pages.map((p) => String(p.id)));
  const dbg = await http(`${base}/debug_token?${new URLSearchParams({ input_token: token, access_token: `${c.id}|${c.secret}` }).toString()}`, { headers: { accept: 'application/json' } });
  const scopes = dbg.ok && dbg.json.data && Array.isArray(dbg.json.data.granular_scopes) ? dbg.json.data.granular_scopes : [];
  const ids = new Set();
  for (const g of scopes) if (g && /^pages_/.test(String(g.scope)) && Array.isArray(g.target_ids)) for (const id of g.target_ids) if (/^\d{1,25}$/.test(String(id)) && !have.has(String(id))) ids.add(String(id));
  for (const id of [...ids].slice(0, 100)) {
    const r = await http(`${base}/${id}?${new URLSearchParams({ fields }).toString()}`, auth);
    if (r.ok && r.json && r.json.id) pages.push(r.json);
  }
  return pages;
}

// Facebook Pages: every Page the person manages and may post to (task CREATE_CONTENT) becomes one account with its Page
// access token. A personal profile cannot be connected: Meta has no API for posting to one. Personal ids are never read.
async function facebookPagesExchange(c, code, redirectUri) {
  const { base, token } = await facebookUserToken(c, code, redirectUri);
  const pages = await grantedPages(c, base, token, 'id,name,username,access_token,picture.type(large){url}');
  const accounts = [];
  let withoutRights = 0;
  for (const p of pages) {
    if (!p || !p.id || !p.access_token) continue;
    // `tasks` is the person's role on that Page; without CREATE_CONTENT (or a full admin) a post is refused with (#200).
    if (Array.isArray(p.tasks) && p.tasks.length && !p.tasks.includes('CREATE_CONTENT')) { withoutRights += 1; continue; }
    const pic = p.picture && p.picture.data ? p.picture.data.url : (p.picture && p.picture.url);
    accounts.push({
      externalId: String(p.id), handle: p.username ? `@${p.username}` : null, displayName: p.name || null, avatarUrl: safeUrl(pic),
      accessToken: p.access_token, refreshToken: null, expiresAt: null, refreshExpiresAt: null, scopes: SCOPES.facebookPages, kind: 'page'
    });
  }
  if (!accounts.length) throw new RelayError(withoutRights ? 'facebook_page_no_rights' : 'no_facebook_page', withoutRights ? 'The person may not post to any of their Facebook Pages (the Page role needs to allow creating content).' : 'No Facebook Page was allowed. Choose the Pages to connect on the Facebook page.', { status: 400 });
  return { accounts };
}

// Instagram API with Unified Login: the system-user token itself publishes (graph.facebook.com, the Instagram account id
// in the path) and covers every Instagram account the client shared; the dashboard sets whether it expires.
async function unifiedInstagramAccounts(base, token, expiresIn) {
  const r = await http(`${base}/me/assigned_instagram_accounts?${new URLSearchParams({ fields: 'id,username,name,profile_picture_url', limit: '100' }).toString()}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  if (!r.ok) throw refused(r, 'Reading the shared Instagram accounts');
  const accounts = [];
  for (const ig of Array.isArray(r.json.data) ? r.json.data : []) {
    if (!ig || !ig.id) continue;
    accounts.push({
      externalId: String(ig.id), handle: ig.username ? `@${ig.username}` : null, displayName: ig.name || null, avatarUrl: safeUrl(ig.profile_picture_url),
      accessToken: token, refreshToken: null, expiresAt: expiryFrom(expiresIn), refreshExpiresAt: null, scopes: SCOPES.unified, kind: 'business'
    });
  }
  if (!accounts.length) throw new RelayError('no_instagram_account', 'No Instagram professional account was shared. Choose the Instagram account on the Meta page.', { status: 400 });
  return { accounts };
}

async function facebookExchange(c, code, redirectUri) {
  const first = await facebookCodeToken(c, code, redirectUri);
  if (await clientBusinessId(first.base, first.token)) return unifiedInstagramAccounts(first.base, first.token, first.expiresIn);
  const { base, token: userToken } = await facebookUserToken(c, code, redirectUri, first);
  const pages = await grantedPages(c, base, userToken, 'id,name,access_token,instagram_business_account{id,username,name,profile_picture_url}');
  const accounts = [];
  for (const p of pages) {
    const ig = p && p.instagram_business_account;
    if (!ig || !ig.id || !p.access_token) continue;
    accounts.push({
      externalId: String(ig.id),
      handle: ig.username ? `@${ig.username}` : null,
      displayName: ig.name || p.name || null,
      avatarUrl: safeUrl(ig.profile_picture_url),
      // The Page access token (from a long-lived user token) is the one that publishes, and it does not expire.
      accessToken: p.access_token,
      refreshToken: null,
      expiresAt: null,
      refreshExpiresAt: null,
      scopes: SCOPES.facebook,
      kind: 'page'
    });
  }
  if (!accounts.length) throw new RelayError('no_instagram_account', 'No Instagram Professional account is linked to a Facebook Page the person allowed.', { status: 400 });
  return { accounts };
}

async function tiktokExchange(c, code, redirectUri) {
  const r = await http('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'cache-control': 'no-cache', accept: 'application/json' },
    body: form({ client_key: c.id, client_secret: c.secret, code, grant_type: 'authorization_code', redirect_uri: redirectUri })
  });
  if (!r.ok || !r.json.access_token) throw refused(r, 'The TikTok sign-in');
  const t = r.json;
  const info = await http(`https://open.tiktokapis.com/v2/user/info/?${new URLSearchParams({ fields: 'open_id,union_id,avatar_url,display_name' }).toString()}`, { headers: { authorization: `Bearer ${t.access_token}`, accept: 'application/json' } });
  if (!info.ok) throw refused(info, 'Reading the TikTok account');
  const u = (info.json.data && (info.json.data.user || info.json.data)) || {};
  const openId = u.open_id || t.open_id;
  if (!openId) throw new RelayError('platform_refused', 'TikTok did not return the account.', { status: 400 });
  return {
    accounts: [{
      externalId: String(openId),
      handle: null, // the username needs the user.info.profile scope, which is not asked for
      displayName: u.display_name || null,
      avatarUrl: safeUrl(u.avatar_url),
      accessToken: t.access_token,
      refreshToken: t.refresh_token || null,
      expiresAt: expiryFrom(t.expires_in),
      refreshExpiresAt: expiryFrom(t.refresh_expires_in),
      scopes: scopeList(t.scope, SCOPES.tiktok),
      kind: 'user'
    }]
  };
}

async function linkedinExchange(c, code, redirectUri) {
  const r = await http('https://www.linkedin.com/oauth/v2/accessToken', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form({ grant_type: 'authorization_code', code, client_id: c.id, client_secret: c.secret, redirect_uri: redirectUri })
  });
  if (!r.ok || !r.json.access_token) throw refused(r, 'The LinkedIn sign-in');
  const t = r.json;
  const ui = await http('https://api.linkedin.com/v2/userinfo', { headers: { authorization: `Bearer ${t.access_token}`, accept: 'application/json' } });
  if (!ui.ok || !ui.json.sub) throw refused(ui, 'Reading the LinkedIn account');
  const scopes = scopeList(t.scope, linkedinScopes());
  const base = {
    accessToken: t.access_token,
    refreshToken: t.refresh_token || null, // only approved partners get one
    expiresAt: expiryFrom(t.expires_in),
    refreshExpiresAt: expiryFrom(t.refresh_token_expires_in),
    scopes
  };
  const accounts = [{ ...base, externalId: String(ui.json.sub), handle: null, displayName: ui.json.name || [ui.json.given_name, ui.json.family_name].filter(Boolean).join(' ') || null, avatarUrl: safeUrl(ui.json.picture), kind: 'user' }];
  if (linkedinOrgs() && scopes.includes('w_organization_social')) {
    for (const org of await linkedinOrganizations(t.access_token)) accounts.push({ ...base, ...org, kind: 'organization' });
  }
  return { accounts };
}

// The Company Pages the member administers. Best effort: a Page that cannot be read still connects, with a generic
// name; a failure listing them leaves just the member account (the person can still post as themselves).
async function linkedinOrganizations(accessToken) {
  const headers = { authorization: `Bearer ${accessToken}`, 'x-restli-protocol-version': '2.0.0', 'linkedin-version': linkedinVersion(), accept: 'application/json' };
  let acls;
  try { acls = await http(`https://api.linkedin.com/rest/organizationAcls?${new URLSearchParams({ q: 'roleAssignee', role: 'ADMINISTRATOR', state: 'APPROVED', count: '50' }).toString()}`, { headers }); } catch (_) { return []; }
  if (!acls.ok) return [];
  const out = [];
  for (const el of Array.isArray(acls.json.elements) ? acls.json.elements : []) {
    const urn = String(el.organization || el.organizationTarget || '');
    const m = /^urn:li:organization:(\d{1,20})$/.exec(urn);
    if (!m) continue;
    let name = null; let vanity = null;
    try {
      const o = await http(`https://api.linkedin.com/rest/organizations/${m[1]}`, { headers });
      if (o.ok) { name = o.json.localizedName || null; vanity = o.json.vanityName || null; }
    } catch (_) { /* generic name below */ }
    out.push({ externalId: `org:${m[1]}`, handle: vanity ? `@${vanity}` : null, displayName: name || `LinkedIn Page ${m[1]}`, avatarUrl: null });
  }
  return out;
}

// ---- Refresh with the secret (TikTok, LinkedIn partners) ----
async function refresh({ platform, variant, refreshToken }) {
  const c = credsFor(platform, variant);
  if (!c) throw new RelayError('platform_not_configured', 'This platform is not set up on the server yet.', { status: 503 });
  if (platform === 'tiktok') {
    const r = await http('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'cache-control': 'no-cache', accept: 'application/json' },
      body: form({ client_key: c.id, client_secret: c.secret, grant_type: 'refresh_token', refresh_token: refreshToken })
    });
    if (!r.ok || !r.json.access_token) throw refused(r, 'The TikTok refresh');
    return { accessToken: r.json.access_token, refreshToken: r.json.refresh_token || null, expiresAt: expiryFrom(r.json.expires_in), refreshExpiresAt: expiryFrom(r.json.refresh_expires_in), scopes: scopeList(r.json.scope, null) };
  }
  if (platform === 'linkedin') {
    const r = await http('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: c.id, client_secret: c.secret })
    });
    if (!r.ok || !r.json.access_token) throw refused(r, 'The LinkedIn refresh');
    return { accessToken: r.json.access_token, refreshToken: r.json.refresh_token || null, expiresAt: expiryFrom(r.json.expires_in), refreshExpiresAt: expiryFrom(r.json.refresh_token_expires_in), scopes: scopeList(r.json.scope, null) };
  }
  throw new RelayError('refresh_not_needed', 'Instagram tokens are renewed by the app itself.', { status: 400 });
}

module.exports = {
  PLATFORMS, IG_VARIANTS, ROUTE_KEYS, SCOPES, RelayError, credsFor, routeKey, fromRouteKey, scopesFor, buildAuthUrl, exchange, refresh,
  setFetchForTests, setNowForTests
};
