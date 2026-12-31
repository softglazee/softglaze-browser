'use strict';
// Social Publisher in the free trial: the signed trial lease turns it on for the platforms the server put in it, it
// stops by itself at the trial's end (also while the app is open), and nothing that was due after it goes out later.
const test = require('node:test');
const assert = require('node:assert');
const { generateKeyPairSync, sign } = require('node:crypto');

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
process.env.SG_TENANT_ID = 'tenant_test';
process.env.SG_API_BASE_URL = 'http://localhost:8787';
process.env.SG_TENANT_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' }).toString();

const { verifyLease } = require('../src/main/licenseClient');
const { socialLimits, platformAllowed, boughtPart } = require('../src/main/social/addons');
const { limitsForLicense } = require('../src/main/tierPolicy');
const licensePolicy = require('../src/main/licensePolicy');
const accessMemory = require('../src/main/social/accessMemory');
const { createScheduler } = require('../src/main/social/posts/scheduler');
const { createSocialHandlers } = require('../src/main/social/register');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const START = Math.floor(Date.now() / 1000) * 1000;
const END = START + 7 * DAY;
const sec = (ms) => Math.floor(ms / 1000);
const b64url = (b) => Buffer.from(b).toString('base64url');

function lease(addons, { type = 'trial', exp = END } = {}) {
  const payload = { v: 1, type, tenant: 'tenant_test', sub: 'inst_1', tier: 'enterprise', plan: type, iat: sec(START), exp: sec(exp), nonce: 'n', ...(addons ? { addons } : {}) };
  const p = b64url(JSON.stringify(payload));
  return `${p}.${b64url(sign(null, Buffer.from(p), privateKey))}`;
}
// What the server signs into a trial lease (licensing-server addons/service.js withTrial).
const trialClaim = (end = END) => [{ key: 'social', maxAccounts: null, exp: sec(end), platforms: ['instagram', 'facebook'].map((id) => ({ id, exp: sec(end), trial: true })), trial: true }];
const paidClaim = (end) => [{ key: 'social', maxAccounts: null, exp: sec(end), platforms: ['tiktok', 'instagram', 'youtube', 'facebook', 'x', 'linkedin'].map((id) => ({ id, exp: sec(end) })) }];

// The app's view of a cached lease at `nowMs`: an expired lease gives no add-on at all.
function view(token, nowMs, type = 'trial') {
  const ent = token && verifyLease(token, { nowMs });
  return ent ? { type, tier: ent.tier, addons: ent.addons } : { type: 'free' };
}

test('active trial: on for the platforms in the signed lease, until the trial ends', () => {
  const l = limitsForLicense(view(lease(trialClaim()), START)).social;
  assert.strictEqual(l.enabled, true);
  assert.deepStrictEqual(l.platforms, ['instagram', 'facebook']);
  assert.deepStrictEqual(l.trial, { platforms: ['instagram', 'facebook'], until: sec(END) });
  assert.strictEqual(platformAllowed(l, 'instagram', START), true);
  assert.strictEqual(platformAllowed(l, 'tiktok', START), false);
  // The same view read after the end unlocks nothing.
  assert.strictEqual(platformAllowed(l, 'instagram', END + 1000), false);
  assert.strictEqual(socialLimits(view(lease(trialClaim()), START), sec(END) + 1).enabled, false);
});

test('Free, and a lease from a server without the trial add-on: off', () => {
  assert.strictEqual(limitsForLicense({ type: 'free', addons: trialClaim() }).social.enabled, false);
  assert.strictEqual(limitsForLicense(view(lease(undefined), START)).social.enabled, false);
  assert.strictEqual(limitsForLicense(view(lease(trialClaim()), END + 1000)).social.enabled, false);
});

test('a paid add-on during the trial wins, and the trial is never taken for a purchase', () => {
  assert.strictEqual(boughtPart(trialClaim()[0]), null);
  const paidEnd = END + 30 * DAY;
  const l = socialLimits({ type: 'paid', addons: paidClaim(paidEnd) }, sec(START));
  assert.strictEqual(l.trial, undefined);
  assert.strictEqual(l.expires.instagram, sec(paidEnd));
  const mixed = { key: 'social', maxAccounts: null, exp: sec(paidEnd), platforms: [{ id: 'instagram', exp: sec(paidEnd) }, { id: 'facebook', exp: sec(END), trial: true }] };
  assert.deepStrictEqual(boughtPart(mixed), { ...mixed, platforms: [{ id: 'instagram', exp: sec(paidEnd) }] });
  assert.deepStrictEqual(socialLimits({ type: 'paid', addons: [mixed] }, sec(START)).trial, { platforms: ['facebook'], until: sec(END) });
});

test('a clock turned back does not bring the trial back', () => {
  // The app clamps the licence clock to the latest time it has seen.
  const { effectiveNow } = licensePolicy.clampNow({ now: START + DAY, lastSeenAt: END + HOUR });
  assert.ok(effectiveNow > END, 'the clamped clock stays past the end');
  assert.strictEqual(limitsForLicense(view(lease(trialClaim()), effectiveNow)).social.enabled, false);
  const memory = { instagram: { until: sec(END), trial: true } };
  assert.strictEqual(accessMemory.stopReason(memory, { platform: 'instagram', scheduledMs: START + DAY, allowed: false, nowMs: effectiveNow }), 'TRIAL_ENDED');
});

test('what stops a due post', () => {
  const memory = { instagram: { until: sec(END), trial: true }, youtube: { until: sec(END + 10 * DAY), trial: false }, x: { until: sec(END), trial: false } };
  const ask = (platform, scheduledMs, allowed, nowMs) => accessMemory.stopReason(memory, { platform, scheduledMs, allowed, nowMs });
  assert.strictEqual(ask('instagram', END - HOUR, true, END - HOUR), null, 'still in the trial');
  assert.strictEqual(ask('instagram', END + HOUR, false, END + HOUR), 'TRIAL_ENDED');
  assert.strictEqual(ask('instagram', END + HOUR, true, END + 2 * DAY), 'TRIAL_ENDED', 'bought later: not sent late by itself');
  assert.strictEqual(ask('instagram', END + 3 * DAY, true, END + 3 * DAY), null, 'bought: posts set for after it go out');
  assert.strictEqual(ask('x', END + HOUR, false, END + HOUR), 'PLATFORM_NOT_BOUGHT');
  assert.strictEqual(ask('youtube', END + HOUR, false, END + HOUR), null, 'paid and not ended: only waiting (offline)');
  assert.strictEqual(ask('tiktok', END + HOUR, false, END + HOUR), null, 'nothing known');
  assert.strictEqual(accessMemory.trialEndedAt(memory, END - 1000), null);
  assert.strictEqual(accessMemory.trialEndedAt(memory, END + 1000), sec(END));
});

// ---- the queue, with the app's own rules and lease check ----------------------------------------------------

function rig({ posts }) {
  let now = START;
  let token = lease(trialClaim());
  let type = 'trial';
  const settings = new Map();
  const sent = [];
  const targets = posts.map((at, i) => ({ id: i + 1, postId: i + 1, status: 'queued', attempts: 0, platform: 'instagram', socialAccountId: i + 1, post: { id: i + 1, status: 'scheduled', scheduledAt: new Date(at) } }));
  const store = {
    pendingTargets: async () => targets.filter((t) => t.status === 'queued').map((t) => ({ ...t })),
    updateTarget: async (id, data) => { Object.assign(targets.find((t) => t.id === id), data); },
    getPost: async () => null, updatePost: async () => {}, recoverInterrupted: async () => 0, lastStarts: async () => new Map()
  };
  // The app's own limits functions read the real clock for add-on ends, so the rig passes its clock in.
  const limits = async () => ({ social: socialLimits(view(token, now, type), sec(now)) });
  const rules = accessMemory.queueRules({ settings: { read: async (k, f) => (settings.has(k) ? settings.get(k) : f), write: async (k, v) => { settings.set(k, v); } }, limits, now: async () => now });
  const make = () => createScheduler({
    store, publishers: { instagram: { publish: async (t) => { sent.push(t.id); return { externalId: 'e', warnings: [] }; } } },
    getAccessToken: async () => 't', markNeedsReconnect: async () => {}, accountOf: async (id) => ({ id, platform: 'instagram', status: 'connected' }),
    now: () => now, setTimer: () => ({}), clearTimer: () => {}, getSettings: async () => ({ spacingMs: 0 }),
    isActive: async () => (await limits()).social.enabled, platformActive: async (p) => platformAllowed((await limits()).social, p, now),
    stopReason: rules.stopReason, remember: rules.remember
  });
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
  return {
    sent, targets, make, settle, set: (t) => { now = t; },
    buy: (end) => { token = lease(paidClaim(end), { type: 'paid', exp: now + 7 * DAY }); type = 'paid'; }
  };
}
const state = (t) => [t.status, t.errorCode || null];

test('the trial ends while the app is open: the due post is stopped with the reason, the later one waits, both are kept', async () => {
  const r = rig({ posts: [START + HOUR, END + HOUR, END + 3 * DAY] });
  const q = r.make();
  await q.start();
  r.set(START + HOUR);
  await q.tick(); await r.settle();
  assert.deepStrictEqual(r.sent, [1], 'posts during the trial go out');

  r.set(END + HOUR);
  await q.tick(); await r.settle();
  assert.deepStrictEqual(r.sent, [1]);
  assert.deepStrictEqual(state(r.targets[1]), ['failed', 'TRIAL_ENDED']);
  assert.deepStrictEqual(state(r.targets[2]), ['queued', null]);

  // Bought two days later: nothing old goes out in a burst; the post still ahead goes out at its time.
  r.set(END + 2 * DAY);
  r.buy(END + 60 * DAY);
  await q.tick(); await r.settle();
  assert.deepStrictEqual(r.sent, [1]);
  r.set(END + 3 * DAY);
  await q.tick(); await r.settle();
  assert.deepStrictEqual(r.sent, [1, 3]);
  q.stop();
});

test('closed over the trial end and bought before opening: posts due meanwhile are stopped, not sent late', async () => {
  const r = rig({ posts: [END + 10 * HOUR, END + 3 * DAY] });
  const first = r.make();
  await first.start(); await r.settle(); // remembers the trial
  first.stop();
  r.set(END + DAY);
  r.buy(END + 60 * DAY);
  const second = r.make();
  await second.start(); await r.settle(); // 14 hours late: inside the "run missed posts" window
  assert.deepStrictEqual(r.sent, []);
  assert.deepStrictEqual(state(r.targets[0]), ['failed', 'TRIAL_ENDED']);
  assert.deepStrictEqual(state(r.targets[1]), ['queued', null]);
  second.stop();
});

test('opened after the trial: what is due is stopped, and retry after buying sends it', async () => {
  const r = rig({ posts: [END + HOUR] });
  const first = r.make();
  await first.start(); await r.settle();
  first.stop();
  r.set(END + 2 * HOUR);
  const second = r.make();
  await second.start(); await r.settle();
  assert.deepStrictEqual(state(r.targets[0]), ['failed', 'TRIAL_ENDED']);
  r.buy(END + 60 * DAY);
  await second.tick(); await r.settle(); // the queue learns about the purchase
  Object.assign(r.targets[0], { status: 'queued', attempts: 0, errorCode: null }); // the person presses Try again
  await second.tick(); await r.settle();
  assert.deepStrictEqual(r.sent, [1]);
  second.stop();
});

// ---- the page's status ---------------------------------------------------------------------------------------

function handlers({ license, memory, posts = [], accounts = [] }) {
  const prisma = { socialAccount: { findMany: async () => accounts, count: async () => accounts.length }, socialPost: { findMany: async () => posts }, profile: { findMany: async () => [] } };
  return createSocialHandlers({
    getPrisma: () => prisma, readSetting: async (k, f) => (k === accessMemory.KEY ? memory : f), writeSetting: async () => {},
    secretStore: { seal: (v) => v, open: (v) => v }, currentPlanLimits: async () => limitsForLicense(license),
    assertPlanAllows: async () => {}, requirePermission: async () => {}, ensureProfileSession: async () => {}, openUrlInSession: async () => true,
    openExternal: async () => {}, planLimitError: () => new Error('limit'), tenantConfig: () => ({}), fetchOffers: async () => [], newPkce: () => ({}), newState: () => 's', startLoopback: async () => null
  });
}

test('status during the trial says what is included and until when, and shows no purchase', async () => {
  const h = handlers({ license: view(lease(trialClaim()), START) });
  const s = await h.handlers.status();
  h.service.stopScheduler();
  assert.deepStrictEqual(s.trial, { until: new Date(sec(END) * 1000).toISOString(), platforms: ['instagram', 'facebook'] });
  assert.strictEqual(s.access.instagram.trial, true);
  assert.strictEqual(s.access.tiktok.active, false);
  assert.strictEqual(s.ended, null);
});

test('status after the trial lists what is kept and the posts that do not go out', async () => {
  const past = new Date(Date.now() - HOUR);
  const h = handlers({
    license: { type: 'free' },
    memory: { instagram: { until: sec(Date.now() - 2 * HOUR), trial: true } },
    accounts: [{ id: 1, platform: 'instagram', profileId: null, status: 'connected', createdAt: past }],
    posts: [
      { id: 1, status: 'draft', title: 'idea', targets: [] },
      { id: 2, status: 'failed', title: 'late', scheduledAt: past, targets: [{ id: 5, platform: 'instagram', status: 'failed', errorCode: 'TRIAL_ENDED' }] },
      { id: 3, status: 'scheduled', title: 'next', scheduledAt: new Date(Date.now() + DAY), targets: [{ id: 6, platform: 'facebook', status: 'queued' }] },
      { id: 4, status: 'done', title: 'sent', scheduledAt: past, targets: [{ id: 7, platform: 'instagram', status: 'published' }] }
    ]
  });
  const s = await h.handlers.status();
  h.service.stopScheduler();
  assert.strictEqual(s.enabled, false);
  assert.strictEqual(s.trial, null);
  assert.strictEqual(s.ended.accounts, 1);
  assert.strictEqual(s.ended.drafts, 1);
  assert.deepStrictEqual(s.ended.posts.map((p) => [p.title, p.stopped]), [['late', true], ['next', false]]);
});

test('status for someone who never had the trial keeps the usual locked page', async () => {
  const h = handlers({ license: { type: 'free' } });
  const s = await h.handlers.status();
  h.service.stopScheduler();
  assert.strictEqual(s.ended, null);
});

test('the app asks the server for the trial add-on', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/main/licenseClient.js'), 'utf8');
  assert.strictEqual((src.match(/socialTrial: true/g) || []).length, 2, '/v1/license and /v1/trial/start');
});
