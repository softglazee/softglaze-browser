'use strict';
// Builds the Social Publisher's IPC handlers; ipcHandlers.js registers each with registerHandler. The add-on gate
// (assertPlanAllows('social')) runs first on every data channel. `status` and `offers` are the two exceptions:
// they feed the page's locked state and the add-on prices, so they answer without the add-on.
const { createSocialService } = require('./service');
const { createCredentialStore } = require('./credentials');
const { DIRECT_PLATFORMS, PLATFORMS, X } = require('./providers');

function sanitizeOffers(list) {
  if (!Array.isArray(list)) return [];
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  return list.slice(0, 10).map((o) => (o && typeof o === 'object' ? {
    key: str(o.key, 64),
    label: str(o.label || o.name, 80),
    maxAccounts: Number.isInteger(o.maxAccounts) && o.maxAccounts > 0 ? o.maxAccounts : null,
    amount: Number.isFinite(Number(o.amount)) ? Number(o.amount) : null,
    currency: /^[A-Za-z]{3}$/.test(String(o.currency || '')) ? String(o.currency).toUpperCase() : 'USD',
    interval: str(o.interval || o.period, 16)
  } : null)).filter((o) => o && o.amount != null && o.amount >= 0);
}

// ctx = the pieces of ipcHandlers.js this needs (see the call there).
function createSocialHandlers(ctx) {
  const {
    getPrisma, readSetting, writeSetting, secretStore, currentPlanLimits, assertPlanAllows,
    requirePermission, ensureProfileSession, openUrlInSession, openExternal, planLimitError, tenantConfig,
    fetchOffers, newPkce, newState, startLoopback
  } = ctx;

  const credentials = createCredentialStore({
    settings: { read: readSetting, write: writeSetting },
    secretStore,
    defaultGoogle: () => { const t = tenantConfig(); return { clientId: t.googleYoutubeClientId || '', clientSecret: t.googleYoutubeClientSecret || '' }; }
  });

  const service = createSocialService({
    prisma: getPrisma,
    secretStore,
    fetch: (...a) => fetch(...a),
    credentials,
    getLimits: async () => (await currentPlanLimits()).social,
    startLoopback,
    newPkce,
    newState,
    planLimitError,
    profileTitles: async (ids) => {
      const rows = await getPrisma().profile.findMany({ where: { id: { in: ids } }, select: { id: true, title: true } });
      return new Map(rows.map((r) => [r.id, r.title]));
    },
    // The Allow page opens inside the chosen profile (launching it first when needed), so the right logged-in
    // account gives consent. With no profile, or when it cannot open there, the system browser is used only
    // for the no-profile case: a profile that fails to open is an error the person should see.
    openAuthUrl: async ({ url, profileId }) => {
      if (profileId == null) { await openExternal(url); return; }
      await ensureProfileSession(profileId);
      const ok = await openUrlInSession(String(profileId), url);
      if (!ok) {
        const e = new Error('The profile did not open the sign-in page. Open the profile, then connect again.');
        e.code = 'SOCIAL_PROFILE_OPEN_FAILED';
        throw e;
      }
    }
  });

  const idOf = (payload) => {
    const id = Number(payload && payload.id);
    if (!Number.isInteger(id) || id <= 0) throw new TypeError('id must be a positive whole number.');
    return id;
  };
  const profileIdOf = (payload) => {
    const v = payload && payload.profileId;
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new TypeError('profileId must be a positive whole number.');
    return n;
  };
  const gated = (handler, { manage = false } = {}) => async (payload) => {
    await assertPlanAllows('social');
    if (manage) await requirePermission('settings.manage');
    return handler(payload || {});
  };

  const status = async () => {
    const l = (await currentPlanLimits()).social || { enabled: false, maxAccounts: 0 };
    const c = await credentials.view();
    return {
      enabled: l.enabled === true,
      maxAccounts: l.enabled ? l.maxAccounts : null,
      used: l.enabled ? await service.count() : 0,
      platforms: PLATFORMS.map((id) => ({ id, direct: DIRECT_PLATFORMS.includes(id) })),
      xRedirectUri: c.x.redirectUri,
      xDefaultPort: X.defaultPort,
      youtubeDefaultAvailable: c.google.defaultAvailable
    };
  };
  const handlers = {
    status,
    offers: async () => ({ offers: sanitizeOffers(await fetchOffers()) }),
    accountsList: gated(async () => ({ accounts: await service.list() })),
    connect: gated(async (p) => ({ account: await service.connect({ platform: String(p.platform || ''), profileId: profileIdOf(p) }) }), { manage: true }),
    connectCancel: gated(async () => ({ cancelled: service.cancelConnect() }), { manage: true }),
    reconnect: gated(async (p) => ({ account: await service.reconnect({ id: idOf(p), profileId: profileIdOf(p) }) }), { manage: true }),
    disconnect: gated(async (p) => service.disconnect({ id: idOf(p) }), { manage: true }),
    credentialsGet: gated(async () => credentials.view()),
    credentialsSet: gated(async (p) => credentials.set({
      ...('x' in p ? { x: p.x } : {}),
      ...('google' in p ? { google: p.google } : {})
    }), { manage: true })
  };

  service.startScheduler();
  return { handlers, service, credentials };
}

module.exports = { createSocialHandlers, sanitizeOffers };
