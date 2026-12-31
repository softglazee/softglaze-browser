'use strict';
// Per-platform Social Publisher add-ons (15 Dec 2026): the offers grouping, the gates (connect, post checks, scheduler)
// and the Facebook Pages platform (rules, publisher with a mocked Graph API, stats).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const rules = require('../src/main/social/posts/rules');
const { createScheduler } = require('../src/main/social/posts/scheduler');
const { createPostService } = require('../src/main/social/posts/service');
const { createFacebookPublisher } = require('../src/main/social/publishers/facebook');
const { createPublishers } = require('../src/main/social/publishers');
const { facebook: readFacebookStats } = require('../src/main/social/posts/statsFacebook');
const { createSocialService } = require('../src/main/social/service');
const { createCredentialStore } = require('../src/main/social/credentials');
const { createSocialHandlers, sanitizeOffers } = require('../src/main/social/register');
const { normalizeAddons } = require('../src/main/social/addons');
const { mapServerError, returnError, RELAY_PLATFORMS } = require('../src/main/social/relayClient');
const { PLATFORMS } = require('../src/main/social/providers');
const featureGate = require('../src/main/featureGate');
const permissions = require('../src/main/permissions');
const { ADDON_ACTION_CHANNELS, SOCIAL_ACTION_CHANNELS } = require('../src/main/social/channels');
const freePlan = require('../src/main/freePlan');

const SRC = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const T0 = new Date(2026, 11, 21, 8, 0, 0).getTime();
const json = (status, body, headers = {}) => ({ status, json: async () => body, headers: { get: (k) => headers[String(k).toLowerCase()] || null } });
const ALL = ['tiktok', 'instagram', 'youtube', 'facebook', 'x', 'linkedin'];
const sec = (ms) => Math.floor(ms / 1000);

// ---- the offers page logic -------------------------------------------------------------------------------

const OFFERS = [
  ...ALL.flatMap((id) => [
    { key: `social-${id}`, label: `${id} poster`, platforms: [id], amount: 100, currency: 'USD', interval: 'month' },
    { key: `social-${id}-yearly`, label: `${id} poster`, platforms: [id], amount: 1000, currency: 'USD', interval: 'year' }
  ]),
  { key: 'social-bundle', label: 'All in one', platforms: ALL, amount: 500, currency: 'USD', interval: 'month' },
  { key: 'social-bundle-yearly', label: 'All in one', platforms: ALL, amount: 5000, currency: 'USD', interval: 'year' }
];

test('offers group into one bundle and one add-on per platform, monthly and yearly; the saving is the six minus the bundle', async () => {
  const ui = await import('../src/renderer/lib/addonsUi.mjs');
  assert.deepStrictEqual(ui.ADDON_PLATFORMS, ALL, 'the page lists the same six platforms as the claim');
  const g = ui.groupOffers(OFFERS);
  assert.strictEqual(g.bundle.month.key, 'social-bundle');
  assert.strictEqual(g.bundle.year.key, 'social-bundle-yearly');
  assert.deepStrictEqual(Object.keys(g.platforms), ALL);
  assert.strictEqual(g.platforms.facebook.year.key, 'social-facebook-yearly');
  assert.deepStrictEqual(ui.bundleSaving(g, 'month'), { sum: 600, saved: 100, percent: 17 });
  assert.deepStrictEqual(ui.bundleSaving(g, 'year'), { sum: 6000, saved: 1000, percent: 17 });
  // no saving shown when a price is missing, in another currency, or the bundle is not cheaper
  assert.strictEqual(ui.bundleSaving(ui.groupOffers(OFFERS.filter((o) => o.key !== 'social-x')), 'month'), null);
  assert.strictEqual(ui.bundleSaving(ui.groupOffers(OFFERS.map((o) => (o.key === 'social-x' ? { ...o, currency: 'EUR' } : o))), 'month'), null);
  assert.strictEqual(ui.bundleSaving(ui.groupOffers(OFFERS.map((o) => (o.key === 'social-bundle' ? { ...o, amount: 700 } : o))), 'month'), null);
  // an offer unlocking some platforms but not one or all is not guessed at; junk is skipped
  const odd = ui.groupOffers([{ key: 'a', platforms: ['x', 'tiktok'], amount: 1, interval: 'month' }, { key: 'b', platforms: 'all', interval: 'month' }, null, { key: 'c', platforms: ['x'], interval: 'week' }]);
  assert.deepStrictEqual([odd.bundle, odd.platforms], [{}, {}]);
  assert.strictEqual(ui.monthlyOfferFor(OFFERS, 'tiktok').amount, 100);
  assert.strictEqual(ui.monthlyOfferFor([], 'tiktok'), null);
  assert.strictEqual(ui.money(100, 'USD', 'en'), '$1');
  assert.strictEqual(ui.money(550, 'USD', 'en'), '$5.50');
  const cov = ui.coverage({ tiktok: { active: true, expiresAt: '2027-01-10T00:00:00.000Z' }, x: { active: true, expiresAt: '2027-02-01T00:00:00.000Z' } });
  assert.deepStrictEqual([cov.active, cov.total, cov.all, cov.latest], [2, 6, false, '2027-02-01T00:00:00.000Z']);
  assert.strictEqual(ui.coverage(null).active, 0);
});

test('sanitizeOffers keeps the platforms, description and term; an older server without them unlocks everything', () => {
  const out = sanitizeOffers([
    { key: 'social-tiktok', name: 'TikTok Auto Poster', platforms: ['tiktok', 'bogus'], amount: 100, currency: 'usd', interval: 'month', months: 1, description: 'd' },
    { key: 'social-old', label: 'Old', maxAccounts: 25, amount: 1900, interval: 'month' },
    { key: 'bad', amount: 'x' }
  ]);
  assert.deepStrictEqual(out[0], { key: 'social-tiktok', label: 'TikTok Auto Poster', maxAccounts: null, platforms: ['tiktok'], description: 'd', months: 1, amount: 100, currency: 'USD', interval: 'month' });
  assert.deepStrictEqual(out[1].platforms, ALL);
  assert.strictEqual(out.length, 2);
  assert.strictEqual(sanitizeOffers(Array.from({ length: 30 }, (_, i) => ({ key: `k${i}`, amount: 1, interval: 'month' }))).length, 30, 'room for the 14 default offers and more');
});

test('the Add-ons page is a route, a nav item, a Visible-features switch, and its channels follow that switch', () => {
  assert.match(SRC('src/renderer/App.jsx'), /path="\/addons" element=\{<FeatureRoute feature="addons"><AddonsPage \/>/);
  assert.match(SRC('src/renderer/components/AppShell.jsx'), /path: '\/addons', labelKey: 'nav\.addons'.*featureKey: 'addons'/);
  assert.ok(permissions.FEATURE_KEYS.includes('addons'));
  assert.strictEqual(featureGate.FEATURE_LABELS.addons, 'Add-ons');
  assert.deepStrictEqual([...featureGate.FEATURE_CHANNELS.addons], [...ADDON_ACTION_CHANNELS]);
  for (const c of ADDON_ACTION_CHANNELS) {
    assert.strictEqual(featureGate.featureForChannel(c), 'addons', c);
    assert.ok(!SOCIAL_ACTION_CHANNELS.includes(c), `${c} is no longer a Social Publisher switch`);
  }
});

test('every key the Add-ons page asks for exists in the English addons namespace, and every locale has the same keys and placeholders', () => {
  const flat = (o, pre = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v, `${pre}${k}.`) : [[`${pre}${k}`, v]]));
  const enKeys = new Map(flat(JSON.parse(SRC('src/renderer/i18n/locales/en/addons.json'))));
  const used = [];
  for (const f of ['src/renderer/pages/AddonsPage.jsx', 'src/renderer/components/addons/AddonCards.jsx', 'src/renderer/components/addons/AddonsLinkCard.jsx', 'src/renderer/components/addons/PlatformBuyButton.jsx']) {
    for (const m of SRC(f).matchAll(/\bt\('([a-zA-Z_.]+)'/g)) used.push(m[1]);
    for (const m of SRC(f).matchAll(/\bt\(`([a-zA-Z_.]*)\$\{(\w+)\}([a-zA-Z_.]*)`/g)) {
      const list = m[2] === 'id' || m[2] === 'platform' ? ALL : m[2] === 'i' || m[2] === 'interval' ? ['month', 'year'] : null;
      if (list) for (const v of list) used.push(`${m[1]}${v}${m[3]}`);
    }
  }
  assert.ok(used.length > 30, 'the scan found the keys');
  for (const k of used) assert.ok(enKeys.has(k), `addons:${k}`);
  for (const c of ['SOCIAL_PLATFORM_NOT_BOUGHT', 'SOCIAL_NO_FACEBOOK_PAGE', 'SOCIAL_FACEBOOK_NO_RIGHTS', 'PLATFORM_NOT_BOUGHT']) assert.ok(enKeys.has(`errors.${c}`), c);
  const ph = (v) => (String(v).match(/\{\{\w+\}\}/g) || []).sort().join(',');
  const dirs = fs.readdirSync(path.join(__dirname, '..', 'src/renderer/i18n/locales'));
  assert.strictEqual(dirs.length, 18);
  for (const d of dirs) {
    const loc = new Map(flat(JSON.parse(SRC(`src/renderer/i18n/locales/${d}/addons.json`))));
    assert.deepStrictEqual([...loc.keys()], [...enKeys.keys()], `${d}: same keys in the same order`);
    for (const [k, v] of enKeys) assert.strictEqual(ph(loc.get(k)), ph(v), `${d}: ${k} placeholders`);
    assert.ok(JSON.parse(SRC(`src/renderer/i18n/locales/${d}/common.json`)).nav.addons, `${d}: nav.addons`);
  }
});

// ---- the gates --------------------------------------------------------------------------------------------

function memoryStore() {
  const posts = []; let pid = 1; let tid = 1;
  const clone = (p) => ({ ...p, tags: [...(p.tags || [])], targets: p.targets.map((t) => ({ ...t })) });
  return {
    posts,
    async createPost({ post, targets }) {
      const p = { id: pid++, createdAt: new Date(T0), updatedAt: new Date(T0), ...post, tags: post.tags || [], targets: [] };
      for (const t of targets) p.targets.push({ id: tid++, postId: p.id, status: 'queued', attempts: 0, nextAttemptAt: null, startedAt: null, error: null, errorCode: null, ...t });
      posts.push(p); return clone(p);
    },
    async getPost(id) { const p = posts.find((x) => x.id === Number(id)); return p ? clone(p) : null; },
    async updatePost(id, data) { Object.assign(posts.find((x) => x.id === Number(id)), data); },
    async updateTarget(id, data) { for (const p of posts) for (const t of p.targets) if (t.id === Number(id)) Object.assign(t, data); },
    async pendingTargets() { const out = []; for (const p of posts) if (['scheduled', 'publishing'].includes(p.status)) for (const t of p.targets) if (t.status === 'queued') out.push({ ...t, post: clone(p) }); return out; },
    async recoverInterrupted() { return 0; },
    async lastStarts() { return new Map(); },
    async countingTargets() { return []; }
  };
}
const ACCOUNTS = [
  { id: 1, platform: 'tiktok', profileId: 7, status: 'connected', handle: '@t' },
  { id: 2, platform: 'youtube', profileId: 7, status: 'connected', handle: '@y', clientRef: 'custom' },
  { id: 3, platform: 'facebook', profileId: 7, status: 'connected', handle: '@page' }
];
const settingsStub = { read: async (k, f) => f, write: async () => {} };

test('post checks: a platform whose add-on is not active is an issue on that target only', async () => {
  const bought = new Set(['youtube']);
  const svc = createPostService({ store: memoryStore(), listAccounts: async () => ACCOUNTS, fileExists: async () => true, settings: settingsStub, now: () => T0, platformAllowed: async (p) => bought.has(p) });
  const input = { profileId: 7, title: 'T', caption: 'c', videoPath: 'v.mp4', mode: 'draft', targets: [{ socialAccountId: 2, privacy: 'private' }, { socialAccountId: 3 }] };
  const r = await svc.validate(input);
  assert.deepStrictEqual(r.issues.filter((i) => i.code === 'PLATFORM_NOT_BOUGHT').map((i) => i.platform), ['facebook']);
  bought.add('facebook');
  assert.ok(!(await svc.validate(input)).issues.some((i) => i.code === 'PLATFORM_NOT_BOUGHT'));
  const open = createPostService({ store: memoryStore(), listAccounts: async () => ACCOUNTS, fileExists: async () => true, settings: settingsStub, now: () => T0 });
  assert.ok(!(await open.validate(input)).issues.some((i) => i.code === 'PLATFORM_NOT_BOUGHT'), 'no check wired = no issue (tests, older callers)');
});

test('scheduler: a target whose platform add-on ended is failed with a clear reason and never started; the others still go out', async () => {
  const store = memoryStore();
  const log = [];
  const live = new Set(['youtube']);
  await store.createPost({ post: { profileId: 7, title: 'T', caption: '', tags: [], videoPath: 'v.mp4', scheduledAt: new Date(T0), status: 'scheduled' }, targets: [{ socialAccountId: 1, platform: 'tiktok' }, { socialAccountId: 2, platform: 'youtube' }] });
  const sched = createScheduler({
    store, emit: () => {}, now: () => T0 + 3600 * 1000, setTimer: (fn, ms) => ({ fn, ms }), clearTimer: () => {},
    publishers: { tiktok: { async publish() { log.push('tiktok'); return { externalId: 'a' }; } }, youtube: { async publish() { log.push('youtube'); return { externalId: 'b', permalink: 'https://y/b' }; } } },
    getAccessToken: async () => 't', markNeedsReconnect: async () => {}, isActive: () => true, getSettings: async () => ({ spacingMs: 0 }),
    accountOf: async (id) => ACCOUNTS.find((a) => a.id === id), platformActive: async (p) => live.has(p)
  });
  await sched.start();
  for (let i = 0; i < 12; i += 1) await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(log, ['youtube'], 'TikTok never started');
  const post = await store.getPost(1);
  const tt = post.targets.find((t) => t.platform === 'tiktok');
  assert.deepStrictEqual([tt.status, tt.errorCode, tt.attempts], ['failed', 'PLATFORM_NOT_BOUGHT', 0]);
  assert.match(tt.error, /tiktok add-on is not active.*Add-ons page/i);
  assert.strictEqual(post.targets.find((t) => t.platform === 'youtube').status, 'published');
  assert.strictEqual(post.status, 'partial');
  sched.stop();
});

function socialServiceFor(limits, calls) {
  const rows = [];
  const secretStore = { seal: (v) => v, open: (v) => v };
  return createSocialService({
    prisma: { socialAccount: { async findUnique() { return null; }, async count() { return rows.length; }, async create({ data }) { rows.push(data); return { id: rows.length, ...data }; }, async findMany() { return []; } } },
    secretStore, fetch: async () => json(404, {}), credentials: createCredentialStore({ settings: settingsStub, secretStore }),
    getLimits: async () => limits, startLoopback: async () => ({ close() {}, redirectUri: 'http://127.0.0.1:50000/callback', result: new Promise(() => {}) }), newPkce: () => ({}), newState: () => 's', planLimitError: freePlan.planLimitError,
    openAuthUrl: async () => {}, relay: { start: async (a) => { calls.push(a); throw new Error('stop'); } }
  });
}

test('connect: only a platform whose add-on is active can be connected', async () => {
  const calls = [];
  const svc = socialServiceFor({ enabled: true, maxAccounts: null, platforms: ['tiktok'], expires: { tiktok: sec(Date.now()) + 1000 } }, calls);
  for (const platform of ['instagram', 'facebook', 'youtube', 'linkedin']) {
    await assert.rejects(svc.connect({ platform, profileId: 1 }), (e) => e.code === 'SOCIAL_PLATFORM_NOT_BOUGHT' && e.platform === platform, platform);
  }
  assert.deepStrictEqual(calls, [], 'the connect service is not even asked');
  await assert.rejects(svc.connect({ platform: 'tiktok', profileId: 1 }), (e) => e.message === 'stop', 'the bought one goes on to the service');
  assert.strictEqual(calls.length, 1);
  // an ended platform is refused even though the add-on as a whole is still on
  const ended = socialServiceFor({ enabled: true, maxAccounts: null, platforms: ['tiktok', 'x'], expires: { tiktok: sec(Date.now()) - 5, x: sec(Date.now()) + 999 } }, []);
  await assert.rejects(ended.connect({ platform: 'tiktok' }), (e) => e.code === 'SOCIAL_PLATFORM_NOT_BOUGHT');
  // owner: every platform, no end date
  const owner = socialServiceFor({ enabled: true, maxAccounts: null, platforms: ALL, expires: {} }, []);
  await assert.rejects(owner.connect({ platform: 'facebook' }), (e) => e.message === 'stop');
});

test('the server error platform_not_bought maps to the page code with the platform; Facebook return errors have codes', () => {
  const e = mapServerError(Object.assign(new Error('x'), { code: 'platform_not_bought', platform: 'linkedin' }));
  assert.deepStrictEqual([e.code, e.platform], ['SOCIAL_PLATFORM_NOT_BOUGHT', 'linkedin']);
  assert.strictEqual(returnError('no_facebook_page').code, 'SOCIAL_NO_FACEBOOK_PAGE');
  assert.strictEqual(returnError('facebook_page_no_rights').code, 'SOCIAL_FACEBOOK_NO_RIGHTS');
  assert.ok(RELAY_PLATFORMS.includes('facebook') && PLATFORMS.includes('facebook') && rules.PLATFORMS.includes('facebook'));
  assert.deepStrictEqual([...PLATFORMS].sort(), [...ALL].sort(), 'the app platforms and the add-on platforms are the same six');
});

test('status shows each platform as active or not, with its own end date; the owner has all; a purchase of another platform counts as paid', async () => {
  const exp = sec(Date.now()) + 30 * 86400;
  let entry = [{ key: 'social', maxAccounts: null, exp, platforms: [{ id: 'tiktok', exp }] }];
  const build = (social, exempt = false) => createSocialHandlers({
    getPrisma: () => ({ socialAccount: { async count() { return 0; }, async findMany() { return []; } } }), readSetting: async (k, f) => f, writeSetting: async () => {},
    secretStore: { seal: (v) => v, open: (v) => v }, currentPlanLimits: async () => ({ social, exempt }), assertPlanAllows: async () => {}, requirePermission: async () => {},
    ensureProfileSession: async () => {}, openUrlInSession: async () => true, openExternal: async () => {}, planLimitError: freePlan.planLimitError,
    tenantConfig: () => ({ enabled: false, tenantId: 't' }), fetchOffers: async () => OFFERS, newPkce: () => ({}), newState: () => 's', startLoopback: async () => ({}),
    getBackendEntitlement: async () => ({ addons: entry }), requirePurchaser: async () => {}
  });
  const h = build({ enabled: true, maxAccounts: null, platforms: ['tiktok'], expires: { tiktok: exp } });
  const s = await h.handlers.status();
  assert.deepStrictEqual(Object.keys(s.access), ALL);
  assert.deepStrictEqual([s.access.tiktok.active, s.access.instagram.active], [true, false]);
  assert.strictEqual(s.access.tiktok.expiresAt, new Date(exp * 1000).toISOString());
  assert.strictEqual(s.access.instagram.expiresAt, null);
  assert.deepStrictEqual(s.addon.platforms, [{ id: 'tiktok', expiresAt: new Date(exp * 1000).toISOString() }]);
  // adding another platform changes the claim even though the first one's end did not move
  const before = { maxAccounts: null, exp, platforms: [{ id: 'tiktok', exp }] };
  assert.strictEqual((await h.handlers.addonPoll({ before })).paid, false);
  entry = [{ key: 'social', maxAccounts: null, exp, platforms: [{ id: 'tiktok', exp }, { id: 'x', exp }] }];
  assert.strictEqual((await h.handlers.addonPoll({ before })).paid, true);
  h.service.stopScheduler();
  const o = build({ enabled: true, maxAccounts: null, platforms: ALL, expires: {} }, true);
  const os = await o.handlers.status();
  assert.ok(ALL.every((id) => os.access[id].active && os.access[id].expiresAt === null));
  assert.strictEqual(os.owner, true);
  o.service.stopScheduler();
  const none = build({ enabled: false, maxAccounts: 0, platforms: [], expires: {} });
  const ns = await none.handlers.status();
  assert.ok(ALL.every((id) => ns.access[id].active === false));
  none.service.stopScheduler();
});

// ---- Facebook Pages ---------------------------------------------------------------------------------------

test('Facebook rules: title up to 255, description from caption and tags, no daily cap, no options', () => {
  const post = { title: 'Launch', caption: 'Hello', tags: ['a', 'b'] };
  const c = rules.resolveContent(post, { platform: 'facebook' });
  assert.strictEqual(c.text, 'Hello\n\n#a #b');
  assert.strictEqual(rules.resolveContent({ title: 'T', caption: '', tags: ['a'] }, { platform: 'facebook' }).text, '#a');
  assert.deepStrictEqual(rules.validateContent('facebook', c), []);
  assert.deepStrictEqual(rules.validateContent('facebook', { ...c, title: 'x'.repeat(256) }).map((i) => i.code), ['TITLE_TOO_LONG']);
  assert.deepStrictEqual(rules.validateContent('facebook', { ...c, text: 'x'.repeat(63207) }).map((i) => i.code), ['CAPTION_TOO_LONG']);
  assert.strictEqual(rules.DAILY_CAPS.facebook, null);
  assert.deepStrictEqual(rules.OPTION_SCHEMAS.facebook, { privacy: null, fields: [] });
  assert.deepStrictEqual(rules.checkDailyCaps([], Array.from({ length: 200 }, () => ({ account: { id: 3, platform: 'facebook' }, at: new Date(T0) }))), []);
  const issues = rules.validatePost({ videoPath: 'v.mp4', tags: [], title: 'T', caption: 'c' }, [{ platform: 'facebook', socialAccountId: 3 }], { files: { video: true }, now: T0 });
  assert.deepStrictEqual(issues, []);
  assert.ok(createPublishers({ fetch: async () => json(404, {}) }).facebook, 'the publisher is registered');
});

// A tiny Graph API: start -> offsets, transfer -> next offsets, finish -> success.
function fakeGraph({ size, chunk = 4, failTransferOnce = false, error = null, finishError = null } = {}) {
  const calls = [];
  let failed = false;
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body;
    const get = (k) => (body && body.get ? body.get(k) : null);
    calls.push({ host: u.host, path: u.pathname, method: init.method, phase: get('upload_phase'), form: body && body.get ? Object.fromEntries([...body.keys()].map((k) => [k, body.get(k)])) : null });
    if (error) return json(error.status || 400, { error: error.body });
    if (u.host === 'graph-video.facebook.com') {
      const phase = get('upload_phase');
      if (phase === 'start') return json(200, { upload_session_id: 'S1', video_id: 'V1', start_offset: '0', end_offset: String(Math.min(chunk, size)) });
      if (phase === 'transfer') {
        if (failTransferOnce && !failed) { failed = true; return json(503, { error: { code: 2, message: 'temporary' } }); }
        const start = Number(get('start_offset'));
        const sent = start + get('video_file_chunk').size;
        return json(200, { start_offset: String(sent), end_offset: String(Math.min(sent + chunk, size)) });
      }
      if (phase === 'finish') return finishError ? json(finishError.status, { error: finishError.body }) : json(200, { success: true });
    }
    if (u.pathname.endsWith('/V1')) return json(200, { permalink_url: '/page/videos/V1/' });
    return json(404, {});
  };
  return { fetch, calls };
}
const fileOf = (n) => ({ size: async () => n, read: async (p, s, len) => Buffer.alloc(Math.min(len, n - s), 1) });

async function fbPublish({ graph, size = 10, post = {}, files = fileOf(size) }) {
  const pub = createFacebookPublisher({ fetch: graph.fetch, files, sleep: async () => {} });
  const progress = [];
  const result = await pub.publish({ platform: 'facebook' }, { videoPath: 'v.mp4', title: 'Launch', caption: 'Hello', tags: ['a'], ...post }, { id: 3, externalId: '999', platform: 'facebook' }, { getAccessToken: async () => 'PAGETOKEN', onProgress: (p) => progress.push(p) });
  return { result, progress };
}

test('Facebook publisher: start, transfer in chunks, finish with title and description, then the permalink', async () => {
  const graph = fakeGraph({ size: 10, chunk: 4 });
  const { result, progress } = await fbPublish({ graph });
  const phases = graph.calls.filter((c) => c.host === 'graph-video.facebook.com').map((c) => c.phase);
  assert.deepStrictEqual(phases, ['start', 'transfer', 'transfer', 'transfer', 'finish']);
  assert.ok(graph.calls.every((c) => c.path.startsWith('/v27.0/999/videos') || c.path.endsWith('/V1')), 'the Page id and the Graph version are in the path');
  assert.deepStrictEqual([graph.calls[0].form.access_token, graph.calls[0].form.file_size], ['PAGETOKEN', '10']);
  assert.deepStrictEqual(graph.calls.filter((c) => c.phase === 'transfer').map((c) => c.form.start_offset), ['0', '4', '8']);
  const fin = graph.calls.find((c) => c.phase === 'finish').form;
  assert.deepStrictEqual([fin.upload_session_id, fin.title, fin.description], ['S1', 'Launch', 'Hello\n\n#a']);
  assert.deepStrictEqual([result.externalId, result.permalink], ['V1', 'https://www.facebook.com/page/videos/V1/']);
  assert.ok(progress.some((p) => p.phase === 'uploading') && progress.at(-1).phase === 'processing');
});

test('Facebook publisher: a cover image goes as thumb; a chunk that fails with a 5xx is sent again; a missing file is not retryable', async () => {
  const graph = fakeGraph({ size: 6, chunk: 3, failTransferOnce: true });
  const { result } = await fbPublish({ graph, size: 6, post: { coverPath: 'c.jpg' } });
  assert.strictEqual(graph.calls.filter((c) => c.phase === 'transfer').length, 3, 'two chunks plus one repeat');
  assert.ok(graph.calls.find((c) => c.phase === 'finish').form.thumb !== undefined, 'thumb sent');
  assert.strictEqual(result.externalId, 'V1');
  await assert.rejects(fbPublish({ graph: fakeGraph({ size: 1 }), files: { size: async () => { throw new Error('gone'); }, read: async () => Buffer.alloc(0) } }), (e) => e.code === 'FILE_MISSING' && !e.retryable);
  await assert.rejects(fbPublish({ graph: fakeGraph({ size: 1 }), post: { title: 'x'.repeat(300) } }), (e) => e.code === 'VALIDATION');
});

test('Facebook publisher: Graph errors become the right failures (dead token, rate limit, missing role, Meta problem)', async () => {
  const run = (status, body) => fbPublish({ graph: fakeGraph({ size: 4, error: { status, body } }) });
  await assert.rejects(run(400, { code: 190, message: 'expired' }), (e) => e.code === 'AUTH' && e.auth === true);
  await assert.rejects(run(400, { code: 17, message: 'limit' }), (e) => e.code === 'RATE_LIMITED' && e.retryable === true);
  await assert.rejects(run(403, { code: 200, message: 'Permissions error' }), (e) => e.code === 'FORBIDDEN' && !e.auth && /create content/i.test(e.message));
  await assert.rejects(run(500, { code: 2, message: 'x' }), (e) => e.code === 'SERVER' && e.retryable === true);
  await assert.rejects(run(400, { code: 100, message: 'bad param' }), (e) => e.code === 'REJECTED' && !e.retryable);
  await assert.rejects(fbPublish({ graph: fakeGraph({ size: 4, finishError: { status: 400, body: { code: 368, message: 'blocked' } } }) }), (e) => e.code === 'REJECTED');
  const net = createFacebookPublisher({ fetch: async () => { throw new Error('offline'); }, files: fileOf(1), sleep: async () => {} });
  await assert.rejects(net.publish({ platform: 'facebook' }, { videoPath: 'v.mp4', title: 'T' }, { id: 1, externalId: '1' }, { getAccessToken: async () => 't' }), (e) => e.code === 'NETWORK' && e.retryable);
});

test('Facebook stats: likes and comments from the video, views from insights when allowed, honest nulls otherwise', async () => {
  const fetch = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/V1')) return json(200, { likes: { summary: { total_count: 12 } }, comments: { summary: { total_count: 3 } } });
    if (u.pathname.endsWith('/V1/video_insights')) return json(200, { data: [{ name: 'total_video_views', values: [{ value: 456 }] }] });
    if (u.pathname.endsWith('/V2')) return json(200, { likes: { summary: { total_count: 1 } }, comments: { summary: { total_count: 0 } } });
    if (u.pathname.endsWith('/V2/video_insights')) return json(403, { error: { code: 10 } });
    if (u.pathname.endsWith('/V3')) return json(400, { error: { code: 100 } });
    return json(401, { error: { code: 190 } });
  };
  const out = await readFacebookStats({ fetch, token: 't', ids: ['V1', 'V2', 'V3', 'V4'] });
  assert.deepStrictEqual(out.get('V1'), { views: 456, likes: 12, comments: 3, shares: null, saves: null, reach: null });
  assert.deepStrictEqual([out.get('V2').views, out.get('V2').likes], [null, 1]);
  assert.strictEqual(out.get('V3').code, 'GONE');
  assert.strictEqual(out.get('V4').code, 'AUTH');
});

test('claims: an entry with platforms keeps its per-platform dates through normalizeAddons', () => {
  const exp = sec(Date.now()) + 100;
  assert.deepStrictEqual(normalizeAddons([{ key: 'social', maxAccounts: null, exp, platforms: [{ id: 'facebook', exp }] }])[0].platforms, [{ id: 'facebook', exp }]);
});

test('a platform the server does not sell is "coming soon", at the end, and never has a price or a Buy button', async () => {
  const ui = await import('../src/renderer/lib/addonsUi.mjs');
  const open = OFFERS.filter((o) => /^social-(instagram|facebook)/.test(o.key));
  assert.deepStrictEqual(ALL.filter((id) => ui.comingSoon(open, id)), ['tiktok', 'youtube', 'x', 'linkedin']);
  assert.deepStrictEqual(ui.saleOrder(open), ['instagram', 'facebook', 'tiktok', 'youtube', 'x', 'linkedin']);
  assert.deepStrictEqual(ui.groupOffers(open).bundle, {}, 'no bundle while it is not on sale');
  // everything on sale: nothing is "soon" and the order stays; no offers at all (offline): nothing is claimed
  assert.deepStrictEqual(ui.saleOrder(OFFERS), ALL);
  for (const none of [[], null]) assert.strictEqual(ALL.some((id) => ui.comingSoon(none, id)), false);
  // sold by the year only is still on sale
  assert.strictEqual(ui.comingSoon(OFFERS.filter((o) => o.key === 'social-x-yearly'), 'x'), false);
  const cards = SRC('src/renderer/components/addons/AddonCards.jsx');
  assert.match(cards, /\{owner \|\| soon \? null : \(/);
  for (const lang of fs.readdirSync(path.join(__dirname, '../src/renderer/i18n/locales'))) {
    const a = JSON.parse(SRC(`src/renderer/i18n/locales/${lang}/addons.json`));
    assert.ok(a.card.soon, lang);
    assert.ok(!/six|sechs/i.test(a.subtitle + a.link.lockedBody), lang);
  }
});
