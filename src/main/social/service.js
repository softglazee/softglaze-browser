'use strict';
// Social Publisher accounts: connect (YouTube, X), list, reconnect, disconnect and token refresh.
// Everything the module touches is injected, so node:test runs it without Electron or a database.
//
// Tokens are sealed (secretStore) before they reach the database and are never logged or returned to the
// renderer. A refresh that the platform refuses for good (invalid_grant and kin) marks the account
// needs_reconnect; a network error or 5xx leaves it as it was and is retried on the next sweep.
const { DIRECT_PLATFORMS, PLATFORMS, PROVIDERS, OAuthError } = require('./providers');

const STATUSES = Object.freeze(['connected', 'needs_reconnect', 'revoked']);
// Refresh when the access token has less than this left.
const REFRESH_LEAD_MS = 10 * 60 * 1000;
const SWEEP_MS = 5 * 60 * 1000;
// OAuth errors on a refresh that mean "this refresh token is no longer usable".
const DEAD_REFRESH = new Set(['invalid_grant', 'invalid_client', 'unauthorized_client', 'invalid_request', 'invalid_token']);

function err(message, code) { return Object.assign(new Error(message), { code }); }

function createSocialService(deps) {
  const {
    prisma, secretStore, fetch: fetchFn, credentials, getLimits, startLoopback, newPkce, newState,
    openAuthUrl, planLimitError, profileTitles = async () => new Map(), now = () => Date.now()
  } = deps;
  if (!prisma || !secretStore || !fetchFn || !credentials || !getLimits || !startLoopback || !newPkce || !newState || !openAuthUrl || !planLimitError) {
    throw new Error('createSocialService: missing dependency.');
  }
  // prisma: the client, or a function returning the current one (the database is re-opened after a restore).
  const db = () => (typeof prisma === 'function' ? prisma() : prisma).socialAccount;
  let active = null; // { cancel() } while a connect flow waits for the person
  const refreshing = new Map(); // accountId -> Promise (X rotates refresh tokens: never refresh one account twice at once)
  let timer = null;

  function publicView(row, titles) {
    return {
      id: row.id,
      platform: row.platform,
      profileId: row.profileId == null ? null : row.profileId,
      profileTitle: row.profileId != null && titles ? (titles.get(row.profileId) || null) : null,
      externalId: row.externalId,
      handle: row.handle || null,
      displayName: row.displayName || null,
      avatarUrl: row.avatarUrl || null,
      expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
      scopes: row.scopes ? String(row.scopes).split(/\s+/).filter(Boolean) : [],
      status: STATUSES.includes(row.status) ? row.status : 'needs_reconnect',
      clientRef: row.clientRef,
      createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
      updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null
    };
  }

  async function list() {
    const rows = await db().findMany({ orderBy: { createdAt: 'asc' } });
    const ids = [...new Set(rows.map((r) => r.profileId).filter((v) => v != null))];
    const titles = ids.length ? await profileTitles(ids) : new Map();
    return rows.map((r) => publicView(r, titles));
  }

  async function count() { return db().count(); }

  async function assertEnabled() {
    const l = await getLimits();
    if (!l || l.enabled !== true) throw planLimitError('social');
    return l;
  }

  function cancelConnect() {
    if (active) { active.cancel(); return true; }
    return false;
  }

  async function connect({ platform, profileId = null, expectExternalId = null } = {}) {
    if (!PLATFORMS.includes(platform)) throw err('Choose a platform.', 'SOCIAL_BAD_PLATFORM');
    if (!DIRECT_PLATFORMS.includes(platform)) throw err('This platform needs the SoftGlaze connect service, which is coming soon.', 'SOCIAL_COMING_SOON');
    const limits = await assertEnabled();
    if (active) throw err('Another account is being connected. Finish or cancel it first.', 'SOCIAL_BUSY');
    const resolved = await credentials.resolve(platform);
    if (!resolved) {
      throw err(platform === 'x'
        ? 'Add your X client ID under Developer keys first.'
        : 'YouTube needs a Google client ID. Add yours under Developer keys.', 'SOCIAL_NEEDS_CLIENT_ID');
    }
    const provider = PROVIDERS[platform];
    const { verifier, challenge } = newPkce();
    const state = newState();
    active = { cancel() {} };
    let loop = null;
    try {
      loop = await startLoopback({ expectState: state, port: platform === 'x' ? resolved.port : 0, path: '/callback' });
      active = { cancel: () => loop.close() };
      const url = provider.buildAuthUrl({ cred: resolved.cred, redirectUri: loop.redirectUri, state, challenge });
      await openAuthUrl({ url, profileId: profileId == null ? null : Number(profileId) });
      const answer = await loop.result;
      if (answer.error) {
        throw err(answer.error === 'access_denied' ? 'The connection was not allowed on the platform page.' : `The platform stopped the connection (${answer.error}).`, 'SOCIAL_DENIED');
      }
      const tokens = await provider.exchange({ fetch: fetchFn, cred: resolved.cred, code: answer.code, verifier, redirectUri: loop.redirectUri, nowMs: now() });
      if (!tokens.accessToken) throw err('The platform did not return an access token.', 'SOCIAL_OAUTH_FAILED');
      if (!tokens.refreshToken) throw err('The platform did not return a refresh token, so the account would stop working within hours. Connect again and allow offline access.', 'SOCIAL_NO_REFRESH');
      const info = await provider.fetchAccount({ fetch: fetchFn, accessToken: tokens.accessToken });
      if (expectExternalId && String(expectExternalId) !== info.externalId) {
        throw err('That is a different account from the one being reconnected. Sign in to the same account and try again.', 'SOCIAL_WRONG_ACCOUNT');
      }
      const row = await save({ platform, profileId, info, tokens, clientRef: resolved.ref, limits });
      const titles = row.profileId != null ? await profileTitles([row.profileId]) : null;
      return publicView(row, titles);
    } finally {
      if (loop) loop.close();
      active = null;
    }
  }

  async function save({ platform, profileId, info, tokens, clientRef, limits }) {
    const existing = await db().findUnique({ where: { platform_externalId: { platform, externalId: info.externalId } } });
    const data = {
      handle: info.handle, displayName: info.displayName, avatarUrl: info.avatarUrl,
      accessToken: secretStore.seal(tokens.accessToken),
      refreshToken: secretStore.seal(tokens.refreshToken),
      expiresAt: tokens.expiresAt || null,
      scopes: (tokens.scopes && tokens.scopes.length ? tokens.scopes : PROVIDERS[platform].scopes).join(' '),
      status: 'connected',
      clientRef,
      ...(profileId != null ? { profileId: Number(profileId) } : {})
    };
    if (existing) return db().update({ where: { id: existing.id }, data });
    // maxAccounts: null = unlimited. A reconnect (above) never counts as a new account.
    const used = await count();
    if (limits && limits.maxAccounts != null && used >= limits.maxAccounts) {
      throw planLimitError('socialAccounts', { limit: limits.maxAccounts, used });
    }
    return db().create({ data: { platform, externalId: info.externalId, profileId: profileId != null ? Number(profileId) : null, ...data } });
  }

  async function reconnect({ id, profileId } = {}) {
    const row = await db().findUnique({ where: { id: Number(id) } });
    if (!row) throw err('That account is no longer in the list.', 'SOCIAL_NOT_FOUND');
    return connect({ platform: row.platform, profileId: profileId != null ? profileId : row.profileId, expectExternalId: row.externalId });
  }

  async function disconnect({ id } = {}) {
    const row = await db().findUnique({ where: { id: Number(id) } });
    if (!row) return { removed: false };
    // Best effort: tell the platform to drop the grant. A failure never blocks removing the account here.
    try {
      const resolved = await credentials.resolveRef(row.platform, row.clientRef);
      const token = secretStore.open(row.refreshToken || row.accessToken || '');
      if (resolved && token) await PROVIDERS[row.platform].revoke({ fetch: fetchFn, cred: resolved.cred, token });
    } catch (_) { /* offline or already revoked */ }
    await db().delete({ where: { id: row.id } });
    return { removed: true };
  }

  async function markNeedsReconnect(id) {
    await db().update({ where: { id }, data: { status: 'needs_reconnect' } });
  }

  // Refreshes one account's access token when it is due (or force). -> { ok, status, skipped?, transient? }.
  function refreshAccount(id, { force = false } = {}) {
    const key = Number(id);
    if (refreshing.has(key)) return refreshing.get(key);
    const p = doRefresh(key, force).finally(() => { refreshing.delete(key); });
    refreshing.set(key, p);
    return p;
  }

  async function doRefresh(id, force) {
    const row = await db().findUnique({ where: { id } });
    if (!row) return { ok: false, status: null };
    if (row.status !== 'connected') return { ok: false, status: row.status, skipped: true };
    const due = !row.expiresAt || new Date(row.expiresAt).getTime() - now() < REFRESH_LEAD_MS;
    if (!force && !due) return { ok: true, status: 'connected', skipped: true };
    const provider = PROVIDERS[row.platform];
    const resolved = provider ? await credentials.resolveRef(row.platform, row.clientRef) : null;
    const refreshToken = secretStore.open(row.refreshToken || '');
    if (!provider || !resolved || !refreshToken) {
      await markNeedsReconnect(id);
      return { ok: false, status: 'needs_reconnect' };
    }
    let tokens;
    try {
      tokens = await provider.refresh({ fetch: fetchFn, cred: resolved.cred, refreshToken, nowMs: now() });
    } catch (e) {
      if (e instanceof OAuthError && !e.transient && DEAD_REFRESH.has(e.oauthError)) {
        await markNeedsReconnect(id);
        return { ok: false, status: 'needs_reconnect' };
      }
      return { ok: false, status: 'connected', transient: true };
    }
    if (!tokens.accessToken) return { ok: false, status: 'connected', transient: true };
    const data = {
      accessToken: secretStore.seal(tokens.accessToken),
      expiresAt: tokens.expiresAt || null,
      // X returns a new refresh token with each refresh; Google keeps the old one.
      ...(tokens.refreshToken ? { refreshToken: secretStore.seal(tokens.refreshToken) } : {}),
      ...(tokens.scopes && tokens.scopes.length ? { scopes: tokens.scopes.join(' ') } : {})
    };
    await db().update({ where: { id }, data });
    return { ok: true, status: 'connected' };
  }

  // For the publisher: a valid access token for an account, refreshed first when due.
  async function getAccessToken(id) {
    const r = await refreshAccount(id);
    const row = await db().findUnique({ where: { id: Number(id) } });
    if (!row) throw err('That account is no longer in the list.', 'SOCIAL_NOT_FOUND');
    if (row.status !== 'connected' || (r && r.status === 'needs_reconnect')) throw err('This account needs to be connected again.', 'SOCIAL_NEEDS_RECONNECT');
    const token = secretStore.open(row.accessToken || '');
    if (!token) throw err('This account needs to be connected again.', 'SOCIAL_NEEDS_RECONNECT');
    return token;
  }

  // One sweep: refresh every connected account whose token is near its end. Does nothing without the add-on.
  async function refreshDue() {
    let limits;
    try { limits = await getLimits(); } catch (_) { return { checked: 0, refreshed: 0, needsReconnect: 0 }; }
    if (!limits || limits.enabled !== true) return { checked: 0, refreshed: 0, needsReconnect: 0 };
    const rows = await db().findMany({ where: { status: 'connected' } });
    const out = { checked: 0, refreshed: 0, needsReconnect: 0 };
    for (const row of rows) {
      const due = !row.expiresAt || new Date(row.expiresAt).getTime() - now() < REFRESH_LEAD_MS;
      if (!due) continue;
      out.checked += 1;
      const r = await refreshAccount(row.id);
      if (r.ok && !r.skipped) out.refreshed += 1;
      if (r.status === 'needs_reconnect') out.needsReconnect += 1;
    }
    return out;
  }

  function startScheduler({ firstDelayMs = 20000 } = {}) {
    if (timer) return;
    const run = () => { refreshDue().catch(() => {}); };
    timer = setInterval(run, SWEEP_MS);
    if (timer.unref) timer.unref();
    const first = setTimeout(run, firstDelayMs);
    if (first.unref) first.unref();
  }

  function stopScheduler() { if (timer) { clearInterval(timer); timer = null; } }

  return { list, count, connect, cancelConnect, reconnect, disconnect, refreshAccount, refreshDue, getAccessToken, startScheduler, stopScheduler, publicView };
}

module.exports = { createSocialService, REFRESH_LEAD_MS, STATUSES };
