'use strict';
// Builds the handlers for the composer, queue, plan import and background setting, and owns the scheduler. Kept
// apart from ../register.js (accounts) so both can change without touching each other. ipcHandlers.js registers
// each handler with registerHandler; the add-on gate runs first on every one of them.
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createPostStore } = require('./store');
const { createPostService } = require('./service');
const { createScheduler } = require('./scheduler');
const { createPublishers } = require('../publishers');
const { createMediaHost } = require('../mediaHost');
const { createLibraryService } = require('./library');
const { createEditor } = require('./edit');
const { createYoutubeData } = require('./youtubeData');
const plan = require('./plan');
const { VIDEO_EXT, IMAGE_EXT } = require('./rules');
const { platformAllowed } = require('../addons');
const { SETTING_KEY } = require('../background');

const nodeFileExists = async (p) => { try { return (await fsp.stat(p)).isFile(); } catch (_) { return false; } };

// ctx: getPrisma, readSetting, writeSetting, assertPlanAllows, currentPlanLimits, requirePermission,
//      assertCanAccessProfile, accounts (the social service), dialog, getMainWindow, media (tokens),
//      background (createBackground result), XLSX, send(channel, data), fetch, getActiveMember
function createPostHandlers(ctx) {
  const {
    getPrisma, readSetting, writeSetting, assertPlanAllows, currentPlanLimits, requirePermission, assertCanAccessProfile,
    accounts, dialog, getMainWindow, media, background, XLSX, send, getActiveMember, fileExists = nodeFileExists,
    relay = null, connectBaseUrl = () => ''
  } = ctx;
  const fetchFn = ctx.fetch || ((...a) => fetch(...a));
  const emit = (ev) => { try { send(ev); } catch (_) { /* no window */ } };

  const store = createPostStore(getPrisma);
  // Instagram accounts connected with Instagram Login need a public video URL: the connect service hosts the file briefly.
  const mediaHost = relay && typeof relay.who === 'function' ? createMediaHost({ fetch: fetchFn, who: () => relay.who(), baseUrl: connectBaseUrl }) : null;
  const publishers = createPublishers({ fetch: fetchFn, mediaHost });
  let svc = null;
  // Per-platform add-ons: the platform's own end date against the live clock (owner build: all platforms, no end).
  const allowsPlatform = async (platform) => { try { return platformAllowed((await currentPlanLimits()).social, platform); } catch (_) { return false; } };
  const scheduler = createScheduler({
    store, publishers, emit,
    getAccessToken: (id) => accounts.getAccessToken(id),
    markNeedsReconnect: (id) => accounts.markNeedsReconnect(id),
    isActive: async () => { try { return ((await currentPlanLimits()).social || {}).enabled === true; } catch (_) { return false; } },
    platformActive: allowsPlatform,
    getSettings: () => svc.schedulerSettings(),
    accountOf: async (id) => (await accounts.list()).find((a) => a.id === id) || null,
    // Main-process log: one redacted line per publish failure with the platform's own error fields.
    log: (...a) => { try { (ctx.log || console.warn)('[SG][social]', ...a); } catch (_) { /* no console */ } }
  });
  svc = createPostService({
    store, scheduler, emit, fileExists,
    listAccounts: () => accounts.list(),
    platformAllowed: allowsPlatform,
    profileTitles: async (ids) => {
      const rows = await getPrisma().profile.findMany({ where: { id: { in: ids } }, select: { id: true, title: true } });
      return new Map(rows.map((r) => [r.id, r.title]));
    },
    settings: { read: readSetting, write: writeSetting }
  });

  const profileTitles = async (ids) => {
    const rows = await getPrisma().profile.findMany({ where: { id: { in: ids } }, select: { id: true, title: true } });
    return new Map(rows.map((r) => [r.id, r.title]));
  };
  const library = createLibraryService({
    store, fetch: fetchFn, emit, profileTitles, editor: createEditor({ fetch: fetchFn }),
    listAccounts: () => accounts.list(),
    getAccessToken: (id) => accounts.getAccessToken(id),
    markNeedsReconnect: (id) => accounts.markNeedsReconnect(id),
    settings: { read: readSetting, write: writeSetting },
    mediaUrl: (p) => (p ? media.urlFor(p) : null)
  });
  const youtubeData = createYoutubeData({ prisma: getPrisma, accounts, library, log: (...a) => { try { (ctx.log || console.warn)('[SG][social]', ...a); } catch (_) { /* no console */ } } });

  const gated = (handler, { manage = false, profile = false } = {}) => async (payload, event) => {
    await assertPlanAllows('social');
    if (manage) await requirePermission('settings.manage');
    const p = payload || {};
    if (profile) { const id = Number(p.profileId); if (Number.isInteger(id) && id > 0) await assertCanAccessProfile(id); }
    return handler(p, event);
  };
  const idOf = (p) => { const id = Number(p && p.id); if (!Number.isInteger(id) || id <= 0) throw new TypeError('id must be a positive whole number.'); return id; };

  async function memberId() { try { const m = await getActiveMember(); return m && m.id != null ? Number(m.id) : null; } catch (_) { return null; } }

  async function planRows(filePath) {
    const st = await fsp.stat(filePath);
    if (st.size > plan.MAX_FILE_BYTES) throw Object.assign(new Error('That file is too large (max 10 MB).'), { code: 'SOCIAL_PLAN_TOO_LARGE' });
    const wb = XLSX.readFile(filePath, { cellDates: false, raw: true, sheetRows: plan.MAX_ROWS + 5 });
    const name = wb.SheetNames[0];
    if (!name) throw Object.assign(new Error('The file has no sheets.'), { code: 'SOCIAL_PLAN_EMPTY' });
    return XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', blankrows: false, raw: true });
  }

  const handlers = {
    meta: gated(async () => ({ ...svc.meta(), queue: await svc.getQueueSettings(), tagLists: await svc.getTagLists() })),
    list: gated(async (p) => ({ posts: await svc.list({ profileId: p.profileId, from: p.from, to: p.to }) })),
    validate: gated((p) => svc.validate(p), { profile: true }),
    create: gated(async (p) => svc.create(p, { createdBy: await memberId() }), { profile: true }),
    update: gated((p) => svc.update(idOf(p), p), { profile: true }),
    cancel: gated((p) => svc.cancel(idOf(p))),
    schedule: gated((p) => svc.schedule(idOf(p), { scheduledAt: p.scheduledAt || null, now: p.now === true })),
    retry: gated((p) => svc.retry(idOf(p), p.targetId != null ? Number(p.targetId) : null)),
    remove: gated((p) => svc.remove(idOf(p))),
    pickFile: gated(async (p) => {
      const kind = p.kind === 'image' ? 'image' : 'video';
      const exts = (kind === 'image' ? IMAGE_EXT : VIDEO_EXT).map((e) => e.slice(1));
      const r = await dialog.showOpenDialog(getMainWindow(), { properties: ['openFile'], filters: [{ name: kind === 'image' ? 'Images' : 'Videos', extensions: exts }] });
      if (r.canceled || !r.filePaths.length) return { canceled: true };
      const file = r.filePaths[0];
      return { canceled: false, path: file, name: path.basename(file), url: media.urlFor(file) };
    }),
    mediaUrl: gated(async (p) => ({ url: media.urlFor(String(p.path || '')) })),
    tagsGet: gated(async () => ({ lists: await svc.getTagLists() })),
    tagsSet: gated(async (p) => ({ lists: await svc.setTagLists(p.lists) })),
    queueGet: gated(() => svc.getQueueSettings()),
    queueSet: gated((p) => svc.setQueueSettings(p), { manage: true }),
    planPreview: gated(async () => {
      const r = await dialog.showOpenDialog(getMainWindow(), { properties: ['openFile'], filters: [{ name: 'Excel or CSV', extensions: ['xlsx', 'xls', 'csv'] }] });
      if (r.canceled || !r.filePaths.length) return { canceled: true };
      const file = r.filePaths[0];
      const parsed = plan.parseRows(await planRows(file));
      const profiles = await getPrisma().profile.findMany({ where: { deletedAt: null }, select: { id: true, title: true } });
      const rows = await plan.preview(parsed.rows, { people: profiles, accounts: await accounts.list(), check: (input) => svc.check(input) });
      return { canceled: false, fileName: path.basename(file), unknownColumns: parsed.unknownColumns, missingColumns: parsed.missingColumns, tooMany: parsed.tooMany, rows };
    }),
    // Creates the posts of the rows the person kept. Each input is checked again by the service.
    planCommit: gated(async (p) => {
      const inputs = Array.isArray(p.inputs) ? p.inputs.slice(0, 500) : [];
      const by = await memberId();
      const results = [];
      for (const input of inputs) {
        if (input && input.profileId != null) await assertCanAccessProfile(Number(input.profileId));
        const r = await svc.create(input, { createdBy: by });
        results.push(r.ok ? { ok: true, postId: r.post.id } : { ok: false, issues: r.issues });
      }
      return { results, created: results.filter((r) => r.ok).length };
    }),
    planTemplate: gated(async () => {
      const r = await dialog.showSaveDialog(getMainWindow(), { defaultPath: 'softglaze-social-plan.xlsx', filters: [{ name: 'Excel', extensions: ['xlsx'] }, { name: 'CSV', extensions: ['csv'] }] });
      if (r.canceled || !r.filePath) return { canceled: true };
      const ws = XLSX.utils.aoa_to_sheet(plan.templateRows());
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Plan');
      XLSX.writeFile(wb, r.filePath, { bookType: /\.csv$/i.test(r.filePath) ? 'csv' : 'xlsx' });
      return { canceled: false, path: r.filePath };
    }),
    // The "start with Windows and keep posting from the tray" setting. Readable and writable without the add-on
    // gate being a problem: it is gated like the rest, so it only appears for people who have the add-on.
    backgroundGet: gated(async () => ({ enabled: (await readSetting(SETTING_KEY, false)) === true, store: Boolean(process.windowsStore) })),
    // ---- Posts library ----
    libraryList: gated(async (p) => ({ rows: await library.list({ profileId: p.profileId, platform: p.platform, from: p.from, to: p.to, search: p.search, locale: p.locale }) })),
    libraryLinks: gated(async (p) => library.links({ ids: p.ids, locale: p.locale })),
    libraryRefresh: gated(async (p) => library.refresh({ targetIds: Array.isArray(p.ids) ? p.ids.map(Number).filter(Number.isInteger) : null, includeX: p.includeX === true ? true : null })),
    libraryTotals: gated(async (p) => library.totals({ days: p.days, profileId: p.profileId })),
    libraryHistory: gated(async (p) => library.history({ targetId: p.targetId, days: p.days })),
    libraryEdit: gated(async (p) => {
      try { return { ok: true, ...(await library.edit({ targetId: Number(p.targetId), patch: p.patch })) }; } catch (e) {
        return { ok: false, code: (e && e.code) || 'EDIT_FAILED', message: String((e && e.message) || e).slice(0, 300) };
      }
    }),
    // The latest TikTok creator info for the composer (nickname, allowed privacy levels, interactions, max length).
    tiktokCreator: gated(async (p) => {
      const account = (await accounts.list()).find((a) => a.id === Number(p.accountId));
      if (!account || account.platform !== 'tiktok') return { ok: false, code: 'ACCOUNT_GONE' };
      try { return { ok: true, creator: await publishers.tiktok.creatorInfo(account, { getAccessToken: (id) => accounts.getAccessToken(id) }) }; } catch (e) {
        if (e && e.auth) { try { await accounts.markNeedsReconnect(account.id); } catch (_) { /* best effort */ } }
        return { ok: false, code: (e && e.code) || 'CREATOR_INFO_FAILED', message: String((e && e.message) || e).slice(0, 300) };
      }
    }),
    libraryDelete: gated(async (p) => {
      try { return { ok: true, ...(await library.remove({ targetId: Number(p.targetId) })) }; } catch (e) {
        return { ok: false, code: (e && e.code) || 'DELETE_FAILED', message: String((e && e.message) || e).slice(0, 300) };
      }
    }),
    librarySettingsGet: gated(async () => library.getSettings()),
    librarySettingsSet: gated(async (p) => library.setSettings(p), { manage: true }),
    backgroundSet: gated(async (p) => {
      const on = p.enabled === true;
      await writeSetting(SETTING_KEY, on);
      return { ...background.apply(on), enabled: on };
    }, { manage: true })
  };

  let booting = null;
  // Starts the scheduler once the database is open (it may be locked at launch: retry until it opens).
  function startScheduler({ retryMs = 30000 } = {}) {
    if (booting) return;
    const attempt = async () => {
      try { await scheduler.start(); library.start({ isActive: async () => { try { return ((await currentPlanLimits()).social || {}).enabled === true; } catch (_) { return false; } } }); youtubeData.start(); booting = null; } catch (_) { booting = setTimeout(attempt, retryMs); if (booting.unref) booting.unref(); }
    };
    booting = setTimeout(attempt, 5000);
    if (booting.unref) booting.unref();
  }
  function stopScheduler() { if (booting) { clearTimeout(booting); booting = null; } scheduler.stop(); library.stop(); youtubeData.stop(); }

  // Applies the saved background setting (login item and tray) at start. Resolves when done.
  async function applyBackgroundAtStart() {
    try {
      const on = (await readSetting(SETTING_KEY, false)) === true && ((await currentPlanLimits()).social || {}).enabled === true;
      return background.apply(on, { initial: true });
    } catch (_) { return { enabled: false }; }
  }

  return { handlers, service: svc, scheduler, store, library, startScheduler, stopScheduler, applyBackgroundAtStart };
}

module.exports = { createPostHandlers };
