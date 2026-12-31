import { withCodes } from './errorCodes.mjs';

// Returns a stub whose every call rejects instead of throwing synchronously: a sync throw happens
// before any promise exists, so the per-call .catch() guards would never fire.
function apiUnavailableError() {
  return new Error('SoftGlaze preload API is unavailable. Check preload.js, contextIsolation, and main.js configuration.');
}

const UNAVAILABLE_STUB = new Proxy(function () {}, {
  get() { return UNAVAILABLE_STUB; },
  apply() { return Promise.reject(apiUnavailableError()); }
});

function getSoftglazeApi() {
  if (!window.softglaze) return UNAVAILABLE_STUB;
  return window.softglaze;
}

// An older preload has no `ai` namespace (or a partial one): every call rejects with
// AI_UNAVAILABLE instead of throwing a sync TypeError, so the AI page shows "not available in
// this build" rather than crashing.
function aiUnavailable() {
  const e = new Error('SoftGlaze AI is not available in this build.');
  e.code = 'AI_UNAVAILABLE';
  return Promise.reject(e);
}
function aiCall(run) {
  const ai = window.softglaze && window.softglaze.ai;
  if (!ai) return aiUnavailable();
  try {
    const p = run(ai);
    return p && typeof p.then === 'function' ? p : Promise.resolve(p);
  } catch (e) {
    return e instanceof TypeError ? aiUnavailable() : Promise.reject(e);
  }
}

function socialCall(run) {
  const m = window.softglaze && window.softglaze.social;
  if (!m) return Promise.reject(Object.assign(new Error('Social Publisher is not available in this build.'), { code: 'SOCIAL_UNAVAILABLE' }));
  try { return Promise.resolve(run(m)); } catch (e) { return Promise.reject(e); }
}

function mobileCall(run) {
  const m = window.softglaze && window.softglaze.mobile;
  if (!m) return Promise.reject(Object.assign(new Error('Phones are not available in this build.'), { code: 'MOBILE_UNAVAILABLE' }));
  try { return Promise.resolve(run(m)); } catch (e) { return Promise.reject(e); }
}

function cloudPhonesCall(op, args) {
  const m = window.softglaze && window.softglaze.cloudPhones;
  if (!m) return Promise.reject(Object.assign(new Error('Cloud phones are not available in this build.'), { code: 'PHONES_OFF' }));
  try { return Promise.resolve(m.call(op, args)); } catch (e) { return Promise.reject(e); }
}

function cloudCall(run) {
  const c = window.softglaze && window.softglaze.cloudSync;
  if (!c) return Promise.reject(Object.assign(new Error('Cloud sync is not available in this build.'), { code: 'CLOUD_SYNC_UNAVAILABLE' }));
  try { return Promise.resolve(run(c)); } catch (e) { return Promise.reject(e); }
}

function planCall(run) {
  const p = window.softglaze && window.softglaze.plan;
  if (!p) return Promise.reject(Object.assign(new Error('Plans are not available in this build.'), { code: 'PLAN_UNAVAILABLE' }));
  try { return Promise.resolve(run(p)); } catch (e) { return Promise.reject(e); }
}

function signinCall(run) {
  const api = window.softglaze && window.softglaze.signin;
  if (!api) return Promise.reject(Object.assign(new Error('Sign-in is not available in this build.'), { code: 'SIGNIN_UNAVAILABLE' }));
  try { return Promise.resolve(run(api)); } catch (e) { return Promise.reject(e); }
}

export const softglazeApi = {
  system: {
    getInfo: () => getSoftglazeApi().system.getInfo(),
    listBrowsers: () => getSoftglazeApi().system.listBrowsers(),
    humanType: (payload) => getSoftglazeApi().system.humanType(payload)
  },
  browsers: {
    listAvailable: () => getSoftglazeApi().browsers.listAvailable(),
    download: (version) => getSoftglazeApi().browsers.download(version),
    downloadStatus: () => getSoftglazeApi().browsers.downloadStatus(),
    pauseDownload: (version) => getSoftglazeApi().browsers.pauseDownload(version),
    resumeDownload: (version) => getSoftglazeApi().browsers.resumeDownload(version),
    antidetectEngineStatus: () => getSoftglazeApi().browsers.antidetectEngineStatus(),
    antidetectEngineDownload: () => getSoftglazeApi().browsers.antidetectEngineDownload(),
    antidetectEngineList: () => getSoftglazeApi().browsers.antidetectEngineList(),
    antidetectEngineDownloadVersion: (version) => getSoftglazeApi().browsers.antidetectEngineDownloadVersion(version),
    firefoxStatus: () => getSoftglazeApi().browsers.firefoxStatus(),
    firefoxList: () => getSoftglazeApi().browsers.firefoxList(),
    firefoxDownload: (version) => getSoftglazeApi().browsers.firefoxDownload(version),
    firefoxDownloadStatus: () => getSoftglazeApi().browsers.firefoxDownloadStatus(),
    firefoxPauseDownload: (version) => getSoftglazeApi().browsers.firefoxPauseDownload(version),
    firefoxResumeDownload: (version) => getSoftglazeApi().browsers.firefoxResumeDownload(version)
  },
  dashboard: { getStats: () => getSoftglazeApi().dashboard.getStats() },
  proxies: {
    list: (params) => getSoftglazeApi().proxies.list(params),
    create: (payload) => getSoftglazeApi().proxies.create(payload),
    update: (payload) => getSoftglazeApi().proxies.update(payload),
    delete: (id) => getSoftglazeApi().proxies.delete(id),
    batchAdd: (payload) => getSoftglazeApi().proxies.batchAdd(payload),
    check: (payload) => getSoftglazeApi().proxies.check(payload),
    bulkDelete: (ids) => getSoftglazeApi().proxies.bulkDelete(ids),
    getRotation: (profileId) => getSoftglazeApi().proxies.getRotation(profileId),
    setRotation: (payload) => getSoftglazeApi().proxies.setRotation(payload),
    syncVendorPool: (payload) => getSoftglazeApi().proxies.syncVendorPool(payload),
    vendorLookup: (payload) => getSoftglazeApi().proxies.vendorLookup(payload),
    checkStream: (payload) => getSoftglazeApi().proxies.checkStream(payload),
    stopCheck: (payload) => getSoftglazeApi().proxies.stopCheck(payload),
    freeHarvest: (payload) => getSoftglazeApi().proxies.freeHarvest(payload),
    freeCancel: () => getSoftglazeApi().proxies.freeCancel(),
    onFreeProgress: (cb) => getSoftglazeApi().proxies.onFreeProgress(cb),
    onCheckProgress: (cb) => getSoftglazeApi().proxies.onCheckProgress(cb),
    getProviderCreds: (provider) => getSoftglazeApi().proxies.getProviderCreds(provider),
    saveProviderCreds: (payload) => getSoftglazeApi().proxies.saveProviderCreds(payload),
    listCustomProviders: () => getSoftglazeApi().proxies.listCustomProviders(),
    testCustomProvider: (payload) => getSoftglazeApi().proxies.testCustomProvider(payload),
    saveCustomProvider: (payload) => getSoftglazeApi().proxies.saveCustomProvider(payload),
    deleteCustomProvider: (id) => getSoftglazeApi().proxies.deleteCustomProvider(id),
    exportCustomProvider: (id) => getSoftglazeApi().proxies.exportCustomProvider(id),
    importCustomProvider: (text) => getSoftglazeApi().proxies.importCustomProvider(text),
    providerAccount: (payload) => getSoftglazeApi().proxies.providerAccount(payload),
    rotateIp: (payload) => getSoftglazeApi().proxies.rotateIp(payload),
    extensionCopyInfo: (ids) => getSoftglazeApi().proxies.extensionCopyInfo(ids),
    copyForExtension: (ids, includeCredentials) => getSoftglazeApi().proxies.copyForExtension(ids, includeCredentials),
    testAll: () => getSoftglazeApi().proxies.testAll(),
    autoGroup: (level) => getSoftglazeApi().proxies.autoGroup(level),
    healthHistory: (id) => getSoftglazeApi().proxies.healthHistory(id),
    // Recent checks grouped per proxy - powers the Proxy Pool history-cards row.
    recentHealth: (opts) => getSoftglazeApi().proxies.recentHealth(opts),
    // Per-vendor success rate, speed and blocklist rate from the last 7 days of checks.
    vendorScoreboard: () => getSoftglazeApi().proxies.vendorScoreboard()
  },
  proxyGroups: {
    list: () => getSoftglazeApi().proxyGroups.list(),
    create: (payload) => getSoftglazeApi().proxyGroups.create(payload),
    update: (payload) => getSoftglazeApi().proxyGroups.update(payload),
    delete: (id) => getSoftglazeApi().proxyGroups.delete(id),
    assign: (ids, groupId) => getSoftglazeApi().proxyGroups.assign(ids, groupId)
  },
  profiles: {
    list: (params) => getSoftglazeApi().profiles.list(params),
    create: (payload) => getSoftglazeApi().profiles.create(payload),
    batchGenerate: (payload) => getSoftglazeApi().profiles.batchGenerate(payload),
    // Older preloads lack these; Cancel then resolves to nothing and progress never arrives.
    cancelBatchGenerate: (runId) => {
      const api = getSoftglazeApi().profiles;
      if (typeof api.cancelBatchGenerate !== 'function') return Promise.resolve({ cancelled: 0 });
      return api.cancelBatchGenerate(runId);
    },
    onBatchGenerateProgress: (cb) => {
      const api = getSoftglazeApi().profiles;
      if (typeof api.onBatchGenerateProgress !== 'function') return () => {};
      return api.onBatchGenerateProgress(cb);
    },
    update: (payload) => getSoftglazeApi().profiles.update(payload),
    delete: (id, options) => getSoftglazeApi().profiles.delete(id, options),
    launch: (id, options) => getSoftglazeApi().profiles.launch(id, options),
    rotateIp: (id) => getSoftglazeApi().profiles.rotateIp(id),
    restore: (id) => getSoftglazeApi().profiles.restore(id),
    purge: (id) => getSoftglazeApi().profiles.purge(id),
    listTrash: () => getSoftglazeApi().profiles.listTrash(),
    bulkDelete: (ids) => getSoftglazeApi().profiles.bulkDelete(ids),
    bulkRestore: (ids) => getSoftglazeApi().profiles.bulkRestore(ids),
    bulkPurge: (ids) => getSoftglazeApi().profiles.bulkPurge(ids),
    bulkLaunch: (ids, opts) => getSoftglazeApi().profiles.bulkLaunch(ids, opts),
    bulkLaunchControl: (action) => getSoftglazeApi().profiles.bulkLaunchControl(action),
    // Re-attaches to a bulk queue already in flight; an older preload without the channel gets an
    // inactive snapshot instead of a throw on mount.
    bulkLaunchStatus: () => {
      const api = getSoftglazeApi().profiles;
      if (typeof api.bulkLaunchStatus !== 'function') return Promise.resolve({ active: false });
      return api.bulkLaunchStatus();
    },
    bulkAssignProxy: (payload) => getSoftglazeApi().profiles.bulkAssignProxy(payload),
    tagAssign: (ids, tag, mode) => getSoftglazeApi().profiles.tagAssign(ids, tag, mode),
    bulkRename: (payload) => getSoftglazeApi().profiles.bulkRename(payload),
    rename: (id, title) => getSoftglazeApi().profiles.rename(id, title),
    setWindowMode: (ids, mode) => getSoftglazeApi().profiles.setWindowMode(ids, mode),
    bulkClose: (ids) => getSoftglazeApi().profiles.bulkClose(ids),
    grantAccess: (payload) => getSoftglazeApi().profiles.grantAccess(payload),
    revokeAccess: (payload) => getSoftglazeApi().profiles.revokeAccess(payload),
    listAccess: (profileId) => getSoftglazeApi().profiles.listAccess(profileId),
    onBulkLaunchProgress: (cb) => getSoftglazeApi().profiles.onBulkLaunchProgress(cb),
    analyzeLeaks: (id) => getSoftglazeApi().profiles.analyzeLeaks(id),
    exportCookies: (id, format) => getSoftglazeApi().profiles.exportCookies(id, format),
    importCookies: (id, data, format) => getSoftglazeApi().profiles.importCookies(id, data, format),
    importCookiesToRunning: (data, format) => getSoftglazeApi().profiles.importCookiesToRunning(data, format),
    storageInfo: (id) => getSoftglazeApi().profiles.storageInfo(id),
    clone: (id, options) => getSoftglazeApi().profiles.clone(id, options),
    // Each OS's standard fonts (the Fonts > Custom default); an older preload has no such call.
    editorOptions: () => (window.softglaze && window.softglaze.profiles && typeof window.softglaze.profiles.editorOptions === 'function'
      ? getSoftglazeApi().profiles.editorOptions()
      : Promise.resolve(null)),
    // A device name and MAC for the OS that no profile uses (null with an older preload).
    generateIdentity: (os, excludeId) => (window.softglaze && window.softglaze.profiles && typeof window.softglaze.profiles.generateIdentity === 'function'
      ? getSoftglazeApi().profiles.generateIdentity(os, excludeId)
      : Promise.resolve(null)),
    liveLeak: (id) => getSoftglazeApi().profiles.liveLeak(id),
    captchaScores: (ids) => getSoftglazeApi().profiles.captchaScores(ids),
    captchaFix: (id, action) => getSoftglazeApi().profiles.captchaFix(id, action),
    captchaFixBulk: (ids) => getSoftglazeApi().profiles.captchaFixBulk(ids),
    prelaunchCheck: (ids) => getSoftglazeApi().profiles.prelaunchCheck(ids),
    warmStats: (ids) => getSoftglazeApi().profiles.warmStats(ids),
    activity: (id) => getSoftglazeApi().profiles.activity(id),
    get2faToken: (id) => getSoftglazeApi().profiles.get2faToken(id),
    bulkSynchronize: (ids) => getSoftglazeApi().profiles.bulkSynchronize(ids),
    exportArchive: (payload) => getSoftglazeApi().profiles.exportArchive(payload),
    cookieRobot: (payload) => getSoftglazeApi().profiles.cookieRobot(payload),
    getLocks: () => getSoftglazeApi().profiles.getLocks()
  },
  templates: {
    list: () => getSoftglazeApi().templates.list(),
    save: (id, name) => getSoftglazeApi().templates.save(id, name),
    delete: (id) => getSoftglazeApi().templates.delete(id),
    createProfile: (templateId, title) => getSoftglazeApi().templates.createProfile(templateId, title)
  },
  settings: {
    getProxyScheduler: () => getSoftglazeApi().settings.getProxyScheduler(),
    setProxyScheduler: (config) => getSoftglazeApi().settings.setProxyScheduler(config),
    getGlobal: () => getSoftglazeApi().settings.getGlobal(),
    setGlobal: (patch) => getSoftglazeApi().settings.setGlobal(patch),
    getProxyPolicy: () => getSoftglazeApi().settings.getProxyPolicy(),
    setProxyPolicy: (payload) => getSoftglazeApi().settings.setProxyPolicy(payload),
    getEmail: () => getSoftglazeApi().settings.getEmail(),
    setEmail: (config) => getSoftglazeApi().settings.setEmail(config),
    testEmail: (email) => getSoftglazeApi().settings.testEmail(email)
  },
  groups: {
    list: () => getSoftglazeApi().groups.list(),
    create: (payload) => getSoftglazeApi().groups.create(payload),
    update: (payload) => getSoftglazeApi().groups.update(payload),
    delete: (id) => getSoftglazeApi().groups.delete(id),
    assign: (ids, groupId, newGroupName) => getSoftglazeApi().groups.assign(ids, groupId, newGroupName)
  },
  switcher: {
    list: () => getSoftglazeApi().switcher.list(),
    focus: (id) => getSoftglazeApi().switcher.focus(id),
    arrange: (mode, ids) => getSoftglazeApi().switcher.arrange(mode, ids),
    toggle: () => getSoftglazeApi().switcher.toggle(),
    hide: () => getSoftglazeApi().switcher.hide(),
    state: () => getSoftglazeApi().switcher.state(),
    configure: (settings) => getSoftglazeApi().switcher.configure(settings),
    onShown: (cb) => getSoftglazeApi().switcher.onShown(cb)
  },
  tags: {
    list: () => getSoftglazeApi().tags.list(),
    summary: () => getSoftglazeApi().tags.summary(),
    rename: (from, to) => getSoftglazeApi().tags.rename(from, to),
    recolor: (name, color) => getSoftglazeApi().tags.recolor(name, color),
    remove: (name) => getSoftglazeApi().tags.remove(name)
  },
  sessions: {
    list: () => getSoftglazeApi().sessions.list(),
    close: (sessionId) => getSoftglazeApi().sessions.close(sessionId),
    restoreGet: () => getSoftglazeApi().sessions.restoreGet(),
    restoreRun: (payload) => getSoftglazeApi().sessions.restoreRun(payload),
    resourceUsage: () => getSoftglazeApi().sessions.resourceUsage(),
    onCrash: (cb) => getSoftglazeApi().sessions.onCrash(cb),
    onBlocked: (cb) => getSoftglazeApi().sessions.onBlocked(cb),
    onMemoryPressure: (cb) => getSoftglazeApi().sessions.onMemoryPressure(cb)
  },
  members: {
    list: () => getSoftglazeApi().members.list(),
    create: (payload) => getSoftglazeApi().members.create(payload),
    update: (payload) => getSoftglazeApi().members.update(payload),
    delete: (id, options) => getSoftglazeApi().members.delete(id, options),
    setPin: (id, pin) => getSoftglazeApi().members.setPin(id, pin),
    current: () => getSoftglazeApi().members.current(),
    switch: (id, pin, password) => getSoftglazeApi().members.switch(id, pin, password),
    superLogin: (identifier, password, remember) => getSoftglazeApi().members.superLogin(identifier, password, remember),
    superStatus: () => getSoftglazeApi().members.superStatus(),
    superSetup: (payload) => getSoftglazeApi().members.superSetup(payload),
    acceptInvite: (payload) => getSoftglazeApi().members.acceptInvite(payload),
    login: (identifier, password, remember) => getSoftglazeApi().members.login(identifier, password, remember),
    logout: () => getSoftglazeApi().members.logout(),
    updateSelf: (payload) => getSoftglazeApi().members.updateSelf(payload),
    requestChange: (payload) => getSoftglazeApi().members.requestChange(payload),
    commitChange: (payload) => getSoftglazeApi().members.commitChange(payload),
    updatePermissions: (id, permissions) => getSoftglazeApi().members.updatePermissions(id, permissions),
    resetPermissions: (id) => getSoftglazeApi().members.resetPermissions(id),
    setInstructions: (id, instructions) => getSoftglazeApi().members.setInstructions(id, instructions),
    setStatus: (payload) => getSoftglazeApi().members.setStatus(payload)
  },
  // Team Hub (chat, threads, tasks, inbox). An older preload has no teamHub: calls reject instead of throwing.
  teamHub: {
    call: (op, args) => {
      const m = window.softglaze && window.softglaze.teamHub;
      if (!m) return Promise.reject(Object.assign(new Error('Team Hub is not available in this build.'), { code: 'TEAM_UNAVAILABLE' }));
      try { return Promise.resolve(m.call(op, args)); } catch (e) { return Promise.reject(e); }
    },
    onEvent: (callback) => {
      const m = window.softglaze && window.softglaze.teamHub;
      return m && m.onEvent ? m.onEvent(callback) : () => {};
    }
  },
  team: {
    activity: (limit) => getSoftglazeApi().team.activity(limit),
    reassignProfiles: (payload) => getSoftglazeApi().team.reassignProfiles(payload),
    seatUsage: () => getSoftglazeApi().team.seatUsage(),
    exportActivity: (payload) => getSoftglazeApi().team.exportActivity(payload),
    permissionCatalog: () => getSoftglazeApi().team.permissionCatalog()
  },
  sync: {
    status: () => getSoftglazeApi().sync.status(),
    configure: (payload) => getSoftglazeApi().sync.configure(payload),
    run: (payload) => getSoftglazeApi().sync.run(payload)
  },
  db: {
    encryptionStatus: () => getSoftglazeApi().db.encryptionStatus(),
    unlock: (password, remember) => getSoftglazeApi().db.unlock(password, remember),
    enableEncryption: (payload) => getSoftglazeApi().db.enableEncryption(payload),
    disableEncryption: (payload) => getSoftglazeApi().db.disableEncryption(payload)
  },
  workspace: {
    backup: (payload) => getSoftglazeApi().workspace.backup(payload),
    restore: (payload) => getSoftglazeApi().workspace.restore(payload)
  },
  license: {
    get: () => getSoftglazeApi().license.get(),
    redeem: (code) => getSoftglazeApi().license.redeem(code),
    grant: (payload) => getSoftglazeApi().license.grant(payload),
    extend: (payload) => getSoftglazeApi().license.extend(payload),
    reset: (payload) => getSoftglazeApi().license.reset(payload),
    startTrial: (payload) => getSoftglazeApi().license.startTrial(payload),
    backendInfo: () => getSoftglazeApi().license.backendInfo(),
    edit: (payload) => getSoftglazeApi().license.edit(payload),
    terminate: (payload) => getSoftglazeApi().license.terminate(payload),
    listOwners: () => getSoftglazeApi().license.listOwners(),
    chooseFree: () => getSoftglazeApi().license.chooseFree()
  },
  // Free forever plan (1.0.27). An older preload has no `plan`: the calls reject, onLimit is a no-op.
  // Social Publisher add-on. An older preload has no `social`: every call rejects instead of throwing.
  social: {
    status: () => socialCall((m) => m.status()),
    offers: () => socialCall((m) => m.offers()),
    listAccounts: () => socialCall((m) => m.listAccounts()),
    connect: (payload) => socialCall((m) => m.connect(payload)),
    cancelConnect: () => socialCall((m) => m.cancelConnect()),
    reconnect: (payload) => socialCall((m) => m.reconnect(payload)),
    disconnect: (payload) => socialCall((m) => m.disconnect(payload)),
    getCredentials: () => socialCall((m) => m.getCredentials()),
    setCredentials: (payload) => socialCall((m) => m.setCredentials(payload)),
    addonMethods: () => socialCall((m) => m.addonMethods()),
    addonBuy: (payload) => socialCall((m) => m.addonBuy(payload)),
    addonPoll: (payload) => socialCall((m) => m.addonPoll(payload)),
    addonMove: () => socialCall((m) => m.addonMove()),
    listPeople: () => socialCall((m) => m.listPeople()),
    renamePerson: (payload) => socialCall((m) => m.renamePerson(payload)),
    postsMeta: () => socialCall((m) => m.postsMeta()),
    listPosts: (payload) => socialCall((m) => m.listPosts(payload)),
    validatePost: (payload) => socialCall((m) => m.validatePost(payload)),
    createPost: (payload) => socialCall((m) => m.createPost(payload)),
    updatePost: (payload) => socialCall((m) => m.updatePost(payload)),
    cancelPost: (payload) => socialCall((m) => m.cancelPost(payload)),
    schedulePost: (payload) => socialCall((m) => m.schedulePost(payload)),
    retryPost: (payload) => socialCall((m) => m.retryPost(payload)),
    removePost: (payload) => socialCall((m) => m.removePost(payload)),
    pickFile: (payload) => socialCall((m) => m.pickFile(payload)),
    mediaUrl: (payload) => socialCall((m) => m.mediaUrl(payload)),
    getTagLists: () => socialCall((m) => m.getTagLists()),
    setTagLists: (payload) => socialCall((m) => m.setTagLists(payload)),
    getQueueSettings: () => socialCall((m) => m.getQueueSettings()),
    setQueueSettings: (payload) => socialCall((m) => m.setQueueSettings(payload)),
    previewPlan: () => socialCall((m) => m.previewPlan()),
    commitPlan: (payload) => socialCall((m) => m.commitPlan(payload)),
    savePlanTemplate: () => socialCall((m) => m.savePlanTemplate()),
    getBackground: () => socialCall((m) => m.getBackground()),
    setBackground: (payload) => socialCall((m) => m.setBackground(payload)),
    listLibrary: (payload) => socialCall((m) => m.listLibrary(payload)),
    libraryLinks: (payload) => socialCall((m) => m.libraryLinks(payload)),
    refreshLibrary: (payload) => socialCall((m) => m.refreshLibrary(payload)),
    libraryTotals: (payload) => socialCall((m) => m.libraryTotals(payload)),
    libraryHistory: (payload) => socialCall((m) => m.libraryHistory(payload)),
    editPublished: (payload) => socialCall((m) => m.editPublished(payload)),
    deletePublished: (payload) => socialCall((m) => m.deletePublished(payload)),
    tiktokCreator: (payload) => socialCall((m) => m.tiktokCreator(payload)),
    getLibrarySettings: (payload) => socialCall((m) => m.getLibrarySettings(payload)),
    setLibrarySettings: (payload) => socialCall((m) => m.setLibrarySettings(payload)),
    listMedia: (payload) => socialCall((m) => m.listMedia(payload)),
    addMediaFolder: (payload) => socialCall((m) => m.addMediaFolder(payload)),
    updateMediaFolder: (payload) => socialCall((m) => m.updateMediaFolder(payload)),
    removeMediaFolder: (payload) => socialCall((m) => m.removeMediaFolder(payload)),
    setMediaRights: (payload) => socialCall((m) => m.setMediaRights(payload)),
    onPostEvent: (callback) => {
      const m = window.softglaze && window.softglaze.social;
      return m && typeof m.onPostEvent === 'function' ? m.onPostEvent(callback) : () => {};
    }
  },
  plan: {
    usage: () => planCall((p) => p.usage()),
    ackFreeWelcome: () => planCall((p) => p.ackFreeWelcome()),
    setOpenable: (ids) => planCall((p) => p.setOpenable(ids)),
    onLimit: (callback) => {
      const p = window.softglaze && window.softglaze.plan;
      return p && typeof p.onLimit === 'function' ? p.onLimit(callback) : () => {};
    },
    partnerDeals: () => planCall((p) => p.partnerDeals()),
    openPartnerDeal: (id) => planCall((p) => p.openPartnerDeal(id))
  },
  payments: {
    getConfig: () => getSoftglazeApi().payments.getConfig(),
    setConfig: (payload) => getSoftglazeApi().payments.setConfig(payload),
    validate: (payload) => getSoftglazeApi().payments.validate(payload),
    startCheckout: (payload) => getSoftglazeApi().payments.startCheckout(payload),
    pollCheckout: (payload) => getSoftglazeApi().payments.pollCheckout(payload),
    listMethods: () => getSoftglazeApi().payments.listMethods(),
    submitManual: (payload) => getSoftglazeApi().payments.submitManual(payload),
    manualList: () => getSoftglazeApi().payments.manualList(),
    manualResolve: (payload) => getSoftglazeApi().payments.manualResolve(payload)
  },
  // Microsoft Store purchases. An older preload has no `store`: report "not available" instead of throwing.
  store: {
    status: () => (window.softglaze && window.softglaze.store ? window.softglaze.store.status() : Promise.resolve({ available: false, reason: 'not_store_build' })),
    purchase: (payload) => getSoftglazeApi().store.purchase(payload),
    restore: (payload) => getSoftglazeApi().store.restore(payload)
  },
  // Microsoft Store rating (Store build only). An older preload has no `storeRating`: nothing shows.
  storeRating: {
    status: () => (window.softglaze && window.softglaze.storeRating ? window.softglaze.storeRating.status() : Promise.resolve({ storeBuild: false, ask: false })),
    choose: (choice) => getSoftglazeApi().storeRating.choose(choice),
    rate: () => getSoftglazeApi().storeRating.rate()
  },
  // Tools page: Test this profile and its Fix buttons.
  tools: {
    testProfile: (id, options) => getSoftglazeApi().tools.testProfile(id, options),
    openTestPage: (id, url) => getSoftglazeApi().tools.openTestPage(id, url),
    applyProfileLocale: (payload) => getSoftglazeApi().tools.applyProfileLocale(payload)
  },
  billing: {
    getPlans: () => getSoftglazeApi().billing.getPlans(),
    getOffers: () => getSoftglazeApi().billing.getOffers(),
    plansAdmin: () => getSoftglazeApi().billing.plansAdmin(),
    savePlan: (payload) => getSoftglazeApi().billing.savePlan(payload),
    deletePlan: (payload) => getSoftglazeApi().billing.deletePlan(payload),
    assignPlan: (payload) => getSoftglazeApi().billing.assignPlan(payload),
    subscribers: () => getSoftglazeApi().billing.subscribers()
  },
  invoices: {
    list: (payload) => getSoftglazeApi().invoices.list(payload),
    create: (payload) => getSoftglazeApi().invoices.create(payload),
    update: (payload) => getSoftglazeApi().invoices.update(payload),
    remove: (payload) => getSoftglazeApi().invoices.remove(payload)
  },
  ipProviders: {
    getAll: () => getSoftglazeApi().ipProviders.getAll(),
    updateCredentials: (payload) => getSoftglazeApi().ipProviders.updateCredentials(payload),
    toggleStatus: (payload) => getSoftglazeApi().ipProviders.toggleStatus(payload)
  },
  monetization: {
    getLinks: () => getSoftglazeApi().monetization.getLinks(),
    setLinks: (payload) => getSoftglazeApi().monetization.setLinks(payload)
  },
  extensions: {
    list: () => getSoftglazeApi().extensions.list(),
    installFromId: (idOrUrl) => getSoftglazeApi().extensions.installFromId(idOrUrl),
    delete: (id) => getSoftglazeApi().extensions.delete(id),
    toggleGlobal: (id, isGlobal) => getSoftglazeApi().extensions.toggleGlobal(id, isGlobal)
  },
  personas: {
    importBatch: (personas) => getSoftglazeApi().personas.importBatch(personas),
    createManual: (payload) => getSoftglazeApi().personas.createManual(payload),
    getAll: () => getSoftglazeApi().personas.getAll(),
    getAvailableForUrl: (url) => getSoftglazeApi().personas.getAvailableForUrl(url),
    markUsed: (id, url) => getSoftglazeApi().personas.markUsed(id, url),
    clearUsed: (payload) => getSoftglazeApi().personas.clearUsed(payload),
    delete: (payload) => getSoftglazeApi().personas.delete(payload),
    update: (payload) => getSoftglazeApi().personas.update(payload),
    previewFile: () => getSoftglazeApi().personas.previewFile()
  },
  vault: {
    status: () => getSoftglazeApi().vault.status(),
    setPassword: (payload) => getSoftglazeApi().vault.setPassword(payload),
    unlock: (password, remember) => getSoftglazeApi().vault.unlock(password, remember),
    // There is no VAULT_RECOVER IPC channel, so reject instead of throwing a sync TypeError that
    // would bypass every .catch().
    recover: (recoveryCode, password) => {
      const api = getSoftglazeApi();
      return (api && api.vault && typeof api.vault.recover === 'function')
        ? api.vault.recover(recoveryCode, password)
        : Promise.reject(new Error('Vault recovery is not available in this build.'));
    },
    lock: () => getSoftglazeApi().vault.lock(),
    disable: (password) => getSoftglazeApi().vault.disable(password),
    setAutoLock: (minutes) => getSoftglazeApi().vault.setAutoLock(minutes)
  },
  auth: {
    rememberStatus: () => getSoftglazeApi().auth.rememberStatus(),
    forget: () => getSoftglazeApi().auth.forget()
  },
  account: {
    get: () => getSoftglazeApi().account.get(),
    save: (payload) => getSoftglazeApi().account.save(payload),
    sendOtp: (email, extra) => getSoftglazeApi().account.sendOtp(email, extra),
    verifyOtp: (email, code) => getSoftglazeApi().account.verifyOtp(email, code),
    register: (payload) => getSoftglazeApi().account.register(payload),
    signupStatus: () => getSoftglazeApi().account.signupStatus(),
    referral: () => getSoftglazeApi().account.referral(),
    confirmStart: (payload) => getSoftglazeApi().account.confirmStart(payload),
    confirmCheck: (payload) => getSoftglazeApi().account.confirmCheck(payload),
    confirmLater: () => getSoftglazeApi().account.confirmLater()
  },
  // One-click sign-in (1.0.26). An older preload has no `signin`: every call rejects instead of throwing.
  signin: {
    info: () => signinCall((s) => s.info()),
    start: (provider, purpose, mode) => signinCall((s) => s.start(provider, purpose, mode)),
    cancel: () => signinCall((s) => s.cancel()),
    emailStart: (email, purpose, lang) => signinCall((s) => s.emailStart(email, purpose, lang)),
    emailVerify: (email, code, purpose) => signinCall((s) => s.emailVerify(email, code, purpose)),
    account: () => signinCall((s) => s.account()),
    signOut: () => signinCall((s) => s.signOut()),
    saveUseCase: (payload) => signinCall((s) => s.saveUseCase(payload)),
    licenceState: () => signinCall((s) => s.licenceState()),
    moveLicence: () => signinCall((s) => s.moveLicence())
  },
  batch: {
    previewProfilesFromSpreadsheet: () => getSoftglazeApi().batch.previewProfilesFromSpreadsheet(),
    previewProfilesFromText: (text) => getSoftglazeApi().batch.previewProfilesFromText(text),
    commitProfileImport: (token, options) => getSoftglazeApi().batch.commitProfileImport(token, options),
    exportProfiles: () => getSoftglazeApi().batch.exportProfiles(),
    exportProfilesToFile: (options) => getSoftglazeApi().batch.exportProfilesToFile(options),
    onImportProgress: (callback) => getSoftglazeApi().batch.onImportProgress(callback)
  },
  migration: {
    startTransfer: (payload) => getSoftglazeApi().migration.startTransfer(payload),
    onProgress: (callback) => getSoftglazeApi().migration.onProgress(callback)
  },
  automation: {
    getMacros: () => getSoftglazeApi().automation.getMacros(),
    saveMacro: (payload) => getSoftglazeApi().automation.saveMacro(payload),
    deleteMacro: (id) => getSoftglazeApi().automation.deleteMacro(id),
    startWarmer: (payload) => getSoftglazeApi().automation.startWarmer(payload),
    stopWarmer: (payload) => getSoftglazeApi().automation.stopWarmer(payload),
    // Re-attaches to a warm-up still running in main; without it the Automation page's re-attach guard
    // no-ops and the Stop button and logs vanish after navigating away.
    listActiveWarmers: () => getSoftglazeApi().automation.listActiveWarmers(),
    getHistory: () => getSoftglazeApi().automation.getHistory(),
    runMacro: (payload) => getSoftglazeApi().automation.runMacro(payload),
    controlMacro: (payload) => getSoftglazeApi().automation.controlMacro(payload),
    startRecording: (payload) => getSoftglazeApi().automation.startRecording(payload),
    stopRecording: (payload) => getSoftglazeApi().automation.stopRecording(payload),
    getSchedule: () => getSoftglazeApi().automation.getSchedule(),
    setSchedule: (payload) => getSoftglazeApi().automation.setSchedule(payload),
    runParallel: (payload) => getSoftglazeApi().automation.runParallel(payload),
    parallelStatus: (runId) => getSoftglazeApi().automation.parallelStatus(runId),
    pickDataFile: () => getSoftglazeApi().automation.pickDataFile(),
    getWarmAutopilot: () => getSoftglazeApi().automation.getWarmAutopilot(),
    setWarmAutopilot: (payload) => getSoftglazeApi().automation.setWarmAutopilot(payload),
    onWarmerProgress: (callback) => getSoftglazeApi().automation.onWarmerProgress(callback),
    onMacroProgress: (callback) => getSoftglazeApi().automation.onMacroProgress(callback),
    onRunProgress: (callback) => getSoftglazeApi().automation.onRunProgress(callback)
  },
  developerApi: {
    listTokens: () => getSoftglazeApi().developerApi.listTokens(),
    createToken: (payload) => getSoftglazeApi().developerApi.createToken(payload),
    revokeToken: (id) => getSoftglazeApi().developerApi.revokeToken(id),
    serverStatus: () => getSoftglazeApi().developerApi.serverStatus(),
    setServerEnabled: (enabled) => getSoftglazeApi().developerApi.setServerEnabled(enabled)
  },
  ai: {
    getStatus: () => aiCall((ai) => ai.getStatus()),
    setEnabled: (on) => aiCall((ai) => ai.setEnabled(on)),
    getSettings: () => aiCall((ai) => ai.getSettings()),
    setSettings: (patch) => aiCall((ai) => ai.setSettings(patch)),
    tokens: {
      list: () => aiCall((ai) => ai.tokens.list()),
      create: (input) => aiCall((ai) => ai.tokens.create(input)),
      revoke: (id) => aiCall((ai) => ai.tokens.revoke(id))
    },
    approvals: {
      list: () => aiCall((ai) => ai.approvals.list()),
      respond: (id, decision) => aiCall((ai) => ai.approvals.respond(id, decision))
    },
    onApprovalRequested: (cb) => {
      const ai = window.softglaze && window.softglaze.ai;
      if (!ai || typeof ai.onApprovalRequested !== 'function') return () => {};
      return ai.onApprovalRequested(cb);
    },
    onApprovalsChanged: (cb) => {
      const ai = window.softglaze && window.softglaze.ai;
      if (!ai || typeof ai.onApprovalsChanged !== 'function') return () => {};
      return ai.onApprovalsChanged(cb);
    },
    onStatusChanged: (cb) => {
      const ai = window.softglaze && window.softglaze.ai;
      if (!ai || typeof ai.onStatusChanged !== 'function') return () => {};
      return ai.onStatusChanged(cb);
    },
    stopAll: () => aiCall((ai) => ai.stopAll()),
    audit: { list: (q) => aiCall((ai) => ai.audit.list(q)) },
    memories: {
      get: () => aiCall((ai) => ai.memories.get()),
      set: (markdown) => aiCall((ai) => ai.memories.set(markdown)),
      reset: () => aiCall((ai) => ai.memories.reset())
    },
    prompts: { list: () => aiCall((ai) => ai.prompts.list()) },
    snippets: () => aiCall((ai) => ai.snippets()),
    bridgeInfo: () => aiCall((ai) => ai.bridgeInfo()),
    clients: {
      status: () => aiCall((ai) => ai.clients.status()),
      preview: (client) => aiCall((ai) => ai.clients.preview(client)),
      connect: (client, scope) => aiCall((ai) => ai.clients.connect(client, scope)),
      disconnect: (client) => aiCall((ai) => ai.clients.disconnect(client))
    },
    saveMcpb: () => aiCall((ai) => ai.saveMcpb()),
    preapprovableTools: () => aiCall((ai) => ai.preapprovableTools()),
    // Owner only (main refuses everyone else). endpoint() returns the profile's DevTools address,
    // so the card calls it only when the Owner presses Show.
    devtools: {
      sessions: () => aiCall((ai) => ai.devtools.sessions()),
      endpoint: (input) => aiCall((ai) => ai.devtools.endpoint(input)),
      onSessionEnded: (cb) => {
        const ai = window.softglaze && window.softglaze.ai;
        if (!ai || !ai.devtools || typeof ai.devtools.onSessionEnded !== 'function') return () => {};
        return ai.devtools.onSessionEnded(cb);
      }
    }
  },
  // Phones (Settings > Phones). An older preload has no `mobile` namespace: calls reject with
  // MOBILE_UNAVAILABLE and the section says so.
  cloudPhones: { call: cloudPhonesCall },
  mobile: {
    status: () => mobileCall((m) => m.status()),
    setEnabled: (on) => mobileCall((m) => m.setEnabled(on)),
    setSettings: (patch) => mobileCall((m) => m.setSettings(patch)),
    members: () => mobileCall((m) => m.members()),
    pairing: {
      start: () => mobileCall((m) => m.pairing.start()),
      cancel: () => mobileCall((m) => m.pairing.cancel()),
      reject: (id) => mobileCall((m) => m.pairing.reject(id)),
      confirm: (input) => mobileCall((m) => m.pairing.confirm(input))
    },
    devices: {
      rename: (id, name) => mobileCall((m) => m.devices.rename(id, name)),
      update: (id, patch) => mobileCall((m) => m.devices.update(id, patch)),
      revoke: (id) => mobileCall((m) => m.devices.revoke(id))
    },
    resetKeys: () => mobileCall((m) => m.resetKeys()),
    sync: {
      setProfile: (id, on, removeFromCloud) => mobileCall((m) => m.sync.setProfile(id, on, removeFromCloud)),
      setProxyPassword: (id, on) => mobileCall((m) => m.sync.setProxyPassword(id, on)),
      now: () => mobileCall((m) => m.sync.now()),
      removeAll: () => mobileCall((m) => m.sync.removeAll())
    },
    onChanged: (cb) => {
      const m = window.softglaze && window.softglaze.mobile;
      if (!m || typeof m.onChanged !== 'function') return () => {};
      return m.onChanged(cb);
    }
  },
  // Cloud sync (Settings > Cloud sync). An older preload rejects with CLOUD_SYNC_UNAVAILABLE.
  cloudSync: {
    status: () => cloudCall((c) => c.status()),
    turnOnStart: () => cloudCall((c) => c.turnOnStart()),
    turnOnConfirm: (answers) => cloudCall((c) => c.turnOnConfirm(answers)),
    turnOnCancel: () => cloudCall((c) => c.turnOnCancel()),
    recover: (words) => cloudCall((c) => c.recover(words)),
    syncNow: () => cloudCall((c) => c.syncNow()),
    enrol: {
      start: () => cloudCall((c) => c.enrol.start()),
      poll: () => cloudCall((c) => c.enrol.poll()),
      approve: (id) => cloudCall((c) => c.enrol.approve(id)),
      deny: (id) => cloudCall((c) => c.enrol.deny(id)),
      cancel: () => cloudCall((c) => c.enrol.cancel())
    },
    devices: () => cloudCall((c) => c.devices()),
    revokeDevice: (tag) => cloudCall((c) => c.revokeDevice(tag)),
    reissueKit: () => cloudCall((c) => c.reissueKit()),
    turnOff: (deleteCloud) => cloudCall((c) => c.turnOff(deleteCloud)),
    onChanged: (cb) => {
      const c = window.softglaze && window.softglaze.cloudSync;
      if (!c || typeof c.onChanged !== 'function') return () => {};
      return c.onChanged(cb);
    }
  },
  system: {
    elevation: () => getSoftglazeApi().system.elevation()
  },
  updater: {
    getState: () => getSoftglazeApi().updater.getState(),
    install: () => getSoftglazeApi().updater.install(),
    check: () => getSoftglazeApi().updater.check(),
    noticeLater: (version) => getSoftglazeApi().updater.noticeLater(version),
    noticeDownload: () => getSoftglazeApi().updater.noticeDownload(),
    versionInfo: () => getSoftglazeApi().updater.versionInfo(),
    checkRelease: () => getSoftglazeApi().updater.checkRelease(),
    openLink: (key) => getSoftglazeApi().updater.openLink(key),
    playQr: () => getSoftglazeApi().updater.playQr(),
    onEvent: (callback) => getSoftglazeApi().updater.onEvent(callback)
  }
};

// Errors of these groups keep their code (see errorCodes.mjs and the end of src/preload/preload.js).
for (const name of ['account', 'license', 'signin']) softglazeApi[name] = withCodes(softglazeApi[name]);
