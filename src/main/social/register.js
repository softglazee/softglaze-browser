'use strict';
// Builds the Social Publisher's IPC handlers; ipcHandlers.js registers each with registerHandler. The add-on gate
// (assertPlanAllows('social')) runs first on every data channel. `status` and `offers` are the two exceptions:
// they feed the page's locked state and the add-on prices, so they answer without the add-on.
const { createSocialService } = require('./service');
const { createCredentialStore } = require('./credentials');
const { DIRECT_PLATFORMS, PLATFORMS, X } = require('./providers');
const { RELAY_PLATFORMS, VARIANTS, createRelayClient } = require('./relayClient');
const { normalizeAddons, platformAllowed, SOCIAL_PLATFORMS } = require('./addons');
const { createOwnerAccess } = require('./ownerAccess');
const edition = require('../edition');
const { createAddonAccount, pageError } = require('./addonAccount');
const { openAccess } = require('./access');
const { createPeople } = require('./people');

function sanitizeOffers(list) {
  if (!Array.isArray(list)) return [];
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  return list.slice(0, 60).map((o) => (o && typeof o === 'object' ? {
    key: str(o.key, 64),
    label: str(o.label || o.name, 80),
    maxAccounts: Number.isInteger(o.maxAccounts) && o.maxAccounts > 0 ? o.maxAccounts : null,
    // Which platforms it unlocks (the bundle: all six). An offer from an older server has none: it unlocks all.
    platforms: Array.isArray(o.platforms) ? SOCIAL_PLATFORMS.filter((p) => o.platforms.includes(p)) : [...SOCIAL_PLATFORMS],
    description: str(o.description, 300) || null,
    months: Number.isInteger(o.months) && o.months > 0 && o.months <= 120 ? o.months : null,
    amount: Number.isFinite(Number(o.amount)) ? Number(o.amount) : null,
    currency: /^[A-Za-z]{3}$/.test(String(o.currency || '')) ? String(o.currency).toUpperCase() : 'USD',
    interval: str(o.interval || o.period, 16)
  } : null)).filter((o) => o && o.amount != null && o.amount >= 0);
}

// ctx = the pieces of ipcHandlers.js this needs (see the call there).
function createSocialHandlers(ctx) {
  const {
    getPrisma, readSetting, writeSetting, secretStore, currentPlanLimits, assertPlanAllows,
    requirePermission, ensureProfileSession, openUrlInSession, openExternal, planLimitError, tenantConfig, focusApp = () => {},
    fetchOffers, newPkce, newState, startLoopback,
    // The connect service and in-app purchase of the add-on (all optional: a build without them shows "coming soon").
    licenseClient = null, ensureBackendInstall = null, refreshBackendLease = null, getBackendEntitlement = null, listPaymentMethods = null, requirePurchaser = async () => {},
    // Owner build (Super Admin, no tenant config): async () => { ownerCert, machineHash } | null, null unless owner.cert is valid.
    ownerRelayAuth = async () => null,
    // Which people (profiles) the signed-in member may see and change (access.js).
    access = openAccess
  } = ctx;

  // The Super Admin's connect service address and certificate (ownerAccess.js). Used by the social relay only.
  const ownerAccess = createOwnerAccess({ readSetting, writeSetting, ownerAuth: ownerRelayAuth });

  const relay = licenseClient && ensureBackendInstall ? createRelayClient({
    transport: {
      get: (path, o) => licenseClient.requestJson('GET', path, null, { timeoutMs: 8000, ...(o || {}) }),
      post: (path, body, o) => licenseClient.requestJson('POST', path, body, { timeoutMs: 30000, ...(o || {}) })
    },
    identity: ensureBackendInstall,
    tenantId: () => tenantConfig().tenantId,
    owner: ownerAccess.relayContext
  }) : null;

  // The Social Publisher entry of the signed lease: { maxAccounts, exp (unix s), platforms: [{ id, exp }] } or null.
  // An entry from a server that predates per-platform add-ons has every platform, ending at exp.
  async function addonEntry() {
    if (!getBackendEntitlement) return null;
    const ent = await getBackendEntitlement().catch(() => null);
    const e = normalizeAddons(ent && ent.addons).find((a) => a.key === 'social');
    return e ? { maxAccounts: e.maxAccounts, exp: e.exp, platforms: e.platforms || SOCIAL_PLATFORMS.map((id) => ({ id, exp: e.exp })) } : null;
  }
  const entryView = (e) => (e ? {
    maxAccounts: e.maxAccounts, expiresAt: new Date(e.exp * 1000).toISOString(),
    platforms: e.platforms.map((p) => ({ id: p.id, expiresAt: new Date(p.exp * 1000).toISOString() }))
  } : null);
  // What the lease says changed after a payment: the same platforms with the same end dates means nothing was added.
  // An entry without platforms (the page's own `before` from an older build) means every platform until exp.
  const entrySignature = (e) => (e ? JSON.stringify([e.maxAccounts, e.exp, (e.platforms || SOCIAL_PLATFORMS.map((id) => ({ id, exp: e.exp }))).map((p) => [p.id, p.exp])]) : '');

  const credentials = createCredentialStore({
    settings: { read: readSetting, write: writeSetting },
    secretStore,
    defaultGoogle: () => { const t = tenantConfig(); return { clientId: t.googleYoutubeClientId || '', clientSecret: t.googleYoutubeClientSecret || '' }; }
  });

  const addonAccount = createAddonAccount({ settings: { read: readSetting, write: writeSetting }, licenseClient, ensureBackendInstall, tenantId: () => tenantConfig().tenantId });

  const people = createPeople({ getPrisma, settings: { read: readSetting, write: writeSetting }, access });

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
    relay,
    profileTitles: (ids) => people.titles(ids),
    // An account that is already connected for someone else is not moved by a member who cannot reach that person.
    mayTake: async (row, profileId) => {
      // The separate app connects in the person's normal web browser, where another account may be signed in: an account of
      // someone else is never moved by that.
      if (edition.isSocialApp() && row.profileId != null && profileId != null && row.profileId !== Number(profileId)) return false;
      const s = await access.scope(); return !s || s.allows(row.profileId, { edit: true });
    },
    // The Allow page opens inside the chosen profile (launching it first when needed), so the right logged-in
    // account gives consent. With no profile, or when it cannot open there, the system browser is used only
    // for the no-profile case: a profile that fails to open is an error the person should see.
    openAuthUrl: async ({ url, profileId }) => {
      if (profileId == null || edition.isSocialApp()) { await openExternal(url); return; }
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
  const variantOf = (payload) => {
    const v = payload && payload.variant;
    if (v === undefined || v === null || v === '') return null;
    if (!VARIANTS.includes(v)) throw new TypeError('variant must be facebook or instagram.');
    return v;
  };
  const gated = (handler, { manage = false, connect = false } = {}) => async (payload) => {
    await assertPlanAllows('social');
    if (manage) await requirePermission('settings.manage');
    if (connect) await requirePermission('social.connect');
    return handler(payload || {});
  };

  // Owner access (Super Admin on the owner build): the connect service address, shown under Developer keys.
  const isOwner = async () => (await currentPlanLimits()).exempt === true;
  const connectView = async () => ((await isOwner()) ? { connect: await ownerAccess.view() } : {});

  const status = async () => {
    const limits = await currentPlanLimits();
    const l = limits.social || { enabled: false, maxAccounts: 0, platforms: [], expires: {} };
    const owner = limits.exempt === true; // the certified Super Admin: Owner access, no add-on to buy
    const c = await credentials.view();
    const entry = l.enabled ? await addonEntry() : null;
    const available = relay ? await relay.platforms() : null; // null = not known (offline or an older server)
    return {
      enabled: l.enabled === true,
      addon: entryView(entry),
      // { maxPcs } when the account's purchase is in use on two other PCs, else null.
      blocked: owner ? null : await addonAccount.blocked(),
      // Per platform: bought and not ended? (the owner build has all of them, with no end date.) The Add-ons page and the
      // Social Publisher page read this to show "Add TikTok Auto Poster" instead of Connect.
      access: Object.fromEntries(SOCIAL_PLATFORMS.map((id) => [id, { active: platformAllowed(l, id), expiresAt: l.expires && l.expires[id] ? new Date(l.expires[id] * 1000).toISOString() : null }])),
      owner,
      canBuy: !owner && Boolean(relay && tenantConfig().enabled),
      relayAvailable: available,
      maxAccounts: l.enabled ? l.maxAccounts : null,
      used: l.enabled ? await service.count() : 0,
      platforms: PLATFORMS.map((id) => ({ id, direct: edition.platformOpen(id) && DIRECT_PLATFORMS.includes(id), relay: edition.platformOpen(id) && Boolean(relay) && RELAY_PLATFORMS.includes(id) })),
      xRedirectUri: c.x.redirectUri,
      xDefaultPort: X.defaultPort,
      youtubeDefaultAvailable: c.google.defaultAvailable
    };
  };
  // ---- Buying the add-on inside the app (no add-on needed: this is how a person gets it) ----
  // The automated payment methods the licensing server has switched on (the Microsoft Store does not sell add-ons).
  const offersHere = async () => sanitizeOffers(await fetchOffers()).filter((o) => edition.sellsAddon(o.platforms));
  async function addonMethods() {
    await requirePurchaser('buy an add-on');
    if (!listPaymentMethods || !tenantConfig().enabled) return { methods: [], current: entryView(await addonEntry()) };
    const all = await listPaymentMethods().catch(() => ({ methods: [] }));
    const entry = await addonEntry();
    return { methods: (all.methods || []).filter((m) => m.kind === 'automated').map((m) => ({ id: String(m.id), label: String(m.label || m.id) })), current: entryView(entry), canMove: !edition.isSocialApp() && Boolean(entry) && await addonAccount.canMove() };
  }
  // -> { url, ref, provider, addonKey, before }: open `url`, then poll addonPoll({ before }) until the licence shows it.
  async function addonBuy(p) {
    await requirePurchaser('buy an add-on');
    if (!relay || !tenantConfig().enabled) throw Object.assign(new Error('Buying an add-on is not available in this build.'), { code: 'SOCIAL_UNAVAILABLE' });
    const key = String((p && p.addonKey) || '');
    const offers = await offersHere();
    if (!offers.some((o) => o.key === key)) throw Object.assign(new Error('That add-on is not on sale.'), { code: 'SOCIAL_UNKNOWN_ADDON' });
    const methods = (await addonMethods()).methods;
    const provider = String((p && p.provider) || (methods[0] && methods[0].id) || '').trim().toLowerCase();
    if (!provider || !methods.some((m) => m.id === provider)) throw Object.assign(new Error('That payment method is not available for this app.'), { code: 'SOCIAL_NO_METHOD' });
    const install = await ensureBackendInstall();
    if (!install) throw Object.assign(new Error('Could not register this install with the licensing server.'), { code: 'SOCIAL_OFFLINE' });
    const before = await addonEntry();
    let r;
    // addonOwner: the purchase goes on the signed-in account, so it works in both apps. An older server ignores it and sells
    // to this install, as before.
    try { r = await licenseClient.postJson('/v1/checkout', { tenantId: tenantConfig().tenantId, addonKey: key, installId: install.installId, provider, addonOwner: 'account', ...(edition.isSocialApp() ? { app: 'social' } : {}) }); } catch (e) {
      // Only a server that does not know this app yet asks it for a Pro plan.
      if (edition.isSocialApp() && e && e.code === 'paid_plan_required') throw Object.assign(new Error('Buying is not available in this app yet.'), { code: 'SOCIAL_UNAVAILABLE' });
      throw pageError(e);
    }
    await addonAccount.bought(Boolean(before));
    if (!r || typeof r.url !== 'string' || !/^https:\/\//i.test(r.url)) throw Object.assign(new Error('The payment page did not open.'), { code: 'SOCIAL_PAY_FAILED' });
    return { url: r.url, ref: r.ref || null, provider: r.provider || provider, addonKey: key, before };
  }
  // The desktop cannot receive the payment webhook, so it asks the licensing server for a fresh lease; the add-on shows
  // up in it once the payment is confirmed. paid = the lease's Social Publisher entry differs from the one before buying.
  async function addonPoll(p) {
    await requirePurchaser('buy an add-on');
    if (refreshBackendLease) await refreshBackendLease().catch(() => null);
    const now = await addonEntry();
    const b = p && p.before && typeof p.before === 'object' ? p.before : null;
    const paid = Boolean(now) && (!b || entrySignature(now) !== entrySignature(b));
    return { paid, addon: entryView(now) };
  }

  const comingSoon = () => Object.assign(new Error('This platform is coming soon.'), { code: 'SOCIAL_COMING_SOON' });
  // The account must belong to a person the member may change. A missing account is left to the service's own answer.
  async function assertAccount(id, connecting = false) {
    const a = (await service.list()).find((r) => r.id === id);
    if (a && connecting && !edition.platformOpen(a.platform)) throw comingSoon();
    if (a) await access.assertPerson(a.profileId, { edit: true });
  }

  // "Use it in both apps": what this install bought goes to the signed-in account. -> { moved: number, addon }
  async function addonMove() {
    await requirePurchaser('move an add-on');
    if (!relay || !tenantConfig().enabled) throw Object.assign(new Error('Moving an add-on is not available in this build.'), { code: 'SOCIAL_UNAVAILABLE' });
    const moved = await addonAccount.move();
    if (refreshBackendLease) await refreshBackendLease().catch(() => null);
    return { moved, addon: entryView(await addonEntry()) };
  }

  const handlers = {
    status,
    addonMethods, addonBuy, addonPoll, addonMove,
    offers: async () => ({ offers: await offersHere() }),
    accountsList: gated(async () => ({ accounts: await access.filter(await service.list()) })),
    peopleList: gated(async () => ({ people: await people.list() })),
    personRename: gated(async (p) => people.rename(idOf({ id: p.profileId }), p.name), { connect: true }),
    // When the platform page is done (connected or not), the SoftGlaze window comes back to the front.
    connect: gated(async (p) => { if (!edition.platformOpen(String(p.platform || ''))) throw comingSoon(); await access.assertPerson(profileIdOf(p), { edit: true }); try { return { account: await service.connect({ platform: String(p.platform || ''), profileId: profileIdOf(p), variant: variantOf(p) }) }; } finally { try { focusApp(); } catch (_) { /* no window */ } } }, { connect: true }),
    connectCancel: gated(async () => ({ cancelled: service.cancelConnect() }), { connect: true }),
    reconnect: gated(async (p) => { await assertAccount(idOf(p), true); if (profileIdOf(p) != null) await access.assertPerson(profileIdOf(p), { edit: true }); try { return { account: await service.reconnect({ id: idOf(p), profileId: profileIdOf(p) }) }; } finally { try { focusApp(); } catch (_) { /* no window */ } } }, { connect: true }),
    disconnect: gated(async (p) => { const id = idOf(p); await assertAccount(id); return service.disconnect({ id }); }, { connect: true }),
    credentialsGet: gated(async () => ({ ...(await credentials.view()), ...(await connectView()) })),
    credentialsSet: gated(async (p) => {
      if ('connectAddress' in p) {
        if (!(await isOwner())) throw Object.assign(new Error('Only the Super Admin can change the connect service address.'), { code: 'FORBIDDEN' });
        await ownerAccess.setAddress(p.connectAddress);
      }
      const view = await credentials.set({
        ...('x' in p ? { x: p.x } : {}),
        ...('google' in p ? { google: p.google } : {})
      });
      return { ...view, ...(await connectView()) };
    }, { manage: true })
  };

  service.startScheduler();
  return { handlers, service, credentials, relay, people };
}

module.exports = { createSocialHandlers, sanitizeOffers };
