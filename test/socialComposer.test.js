'use strict';
// Social Publisher composer: rules, publishers (mocked fetch), scheduler (fake clock), post service, Excel/CSV plan,
// background setting, wiring.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const rules = require('../src/main/social/posts/rules');
const { createScheduler, aggregateStatus, runAtOf, backoffMs, BACKOFF_MS } = require('../src/main/social/posts/scheduler');
const { createPostService } = require('../src/main/social/posts/service');
const plan = require('../src/main/social/posts/plan');
const { createYouTubePublisher, CHUNK } = require('../src/main/social/publishers/youtube');
const { createXPublisher } = require('../src/main/social/publishers/x');
const { createPublishers } = require('../src/main/social/publishers');
const { PublishError } = require('../src/main/social/publishers/errors');
const { createBackground } = require('../src/main/social/background');
const { POST_CHANNELS, POST_ACTION_CHANNELS } = require('../src/main/social/posts/channels');
const featureGate = require('../src/main/featureGate');

const SRC = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const T0 = new Date(2026, 11, 21, 8, 0, 0).getTime(); // 21 Dec 2026 08:00 local
const at = (h, m = 0, d = 21) => new Date(2026, 11, d, h, m, 0);

// ---- fakes ------------------------------------------------------------------------------------------------

function memoryStore() {
  const posts = [];
  let pid = 1;
  let tid = 1;
  const clone = (p) => ({ ...p, tags: [...(p.tags || [])], targets: p.targets.map((t) => ({ ...t })) });
  return {
    posts,
    async createPost({ post, targets }) {
      const p = { id: pid++, createdAt: new Date(T0), updatedAt: new Date(T0), ...post, tags: post.tags || [], targets: [] };
      for (const t of targets) p.targets.push({ id: tid++, postId: p.id, status: 'queued', attempts: 0, nextAttemptAt: null, startedAt: null, error: null, errorCode: null, permalink: null, externalId: null, ...t });
      posts.push(p);
      return clone(p);
    },
    async getPost(id) { const p = posts.find((x) => x.id === Number(id)); return p ? clone(p) : null; },
    async listPosts() { return posts.map(clone); },
    async updatePost(id, data) { Object.assign(posts.find((x) => x.id === Number(id)), data); },
    async replaceTargets(id, list) { const p = posts.find((x) => x.id === Number(id)); p.targets = list.map((t) => ({ id: tid++, postId: p.id, status: 'queued', attempts: 0, nextAttemptAt: null, ...t })); },
    async deletePost(id) { posts.splice(posts.findIndex((x) => x.id === Number(id)), 1); },
    async updateTarget(id, data) { for (const p of posts) for (const t of p.targets) if (t.id === Number(id)) Object.assign(t, data); },
    async pendingTargets() {
      const out = [];
      for (const p of posts) if (['scheduled', 'publishing'].includes(p.status)) for (const t of p.targets) if (t.status === 'queued') out.push({ ...t, post: clone(p) });
      return out;
    },
    async recoverInterrupted() { let n = 0; for (const p of posts) for (const t of p.targets) if (['uploading', 'processing'].includes(t.status)) { t.status = 'queued'; n += 1; } return n; },
    async lastStarts() { const m = new Map(); for (const p of posts) for (const t of p.targets) if (t.startedAt) m.set(t.socialAccountId, Math.max(m.get(t.socialAccountId) || 0, new Date(t.startedAt).getTime())); return m; },
    async countingTargets(from, to, { excludePostId = null } = {}) {
      const out = [];
      for (const p of posts) {
        if (p.status === 'draft' || p.id === excludePostId || !p.scheduledAt) continue;
        const s = new Date(p.scheduledAt).getTime();
        if (s < from || s >= to) continue;
        for (const t of p.targets) if (['queued', 'uploading', 'processing', 'published'].includes(t.status)) out.push({ socialAccountId: t.socialAccountId, platform: t.platform, at: p.scheduledAt, postId: p.id });
      }
      return out;
    }
  };
}

function fakeClock(start = T0) {
  let now = start;
  const timers = [];
  return {
    now: () => now,
    setTimer: (fn, ms) => { const h = { fn, at: now + ms, ms }; timers.push(h); return h; },
    clearTimer: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
    timers,
    advance(ms) { now += ms; },
    async fire() { const due = timers.filter((t) => t.at <= now); for (const t of due) { timers.splice(timers.indexOf(t), 1); await t.fn(); } },
    nextDelay() { return timers.length ? Math.min(...timers.map((t) => t.at)) - now : null; }
  };
}

const settle = () => new Promise((r) => setImmediate(r));
async function settleAll(n = 10) { for (let i = 0; i < n; i += 1) await settle(); }

const ACCOUNTS = [
  { id: 1, platform: 'youtube', profileId: 7, status: 'connected', clientRef: 'softglaze', handle: '@ali', displayName: 'Ali' },
  { id: 2, platform: 'x', profileId: 7, status: 'connected', clientRef: 'custom', handle: '@ali_x', displayName: 'Ali X' },
  { id: 3, platform: 'tiktok', profileId: 7, status: 'connected', clientRef: 'softglaze', handle: '@ali_t', displayName: 'Ali T' },
  { id: 4, platform: 'youtube', profileId: 8, status: 'connected', clientRef: 'softglaze', handle: '@bo', displayName: 'Bo' },
  { id: 5, platform: 'youtube', profileId: 9, status: 'connected', clientRef: 'custom', handle: '@cy', displayName: 'Cy' },
  { id: 6, platform: 'x', profileId: 8, status: 'needs_reconnect', clientRef: 'custom', handle: '@bo_x', displayName: 'Bo X' }
];

// ---- rules ------------------------------------------------------------------------------------------------

test('X weighted length: Latin 1, CJK and emoji 2, a link 23', () => {
  assert.strictEqual(rules.xWeightedLength('hello'), 5);
  assert.strictEqual(rules.xWeightedLength('日本'), 4);
  assert.strictEqual(rules.xWeightedLength('😀'), 2);
  assert.strictEqual(rules.xWeightedLength('see https://example.com/a/very/long/path/that/is/long ok'), 4 + 23 + 3);
});

test('the renderer counter and the main rules count X text the same way', async () => {
  const ui = await import('../src/renderer/lib/socialPosts.mjs');
  for (const s of ['hello', '日本語 text', 'a 😀 b https://x.com/very/long/link/here', 'é']) assert.strictEqual(ui.xWeightedLength(s), rules.xWeightedLength(s), s);
});

test('YouTube: title up to 100 without < >, description up to 5000, tags up to 500 characters', () => {
  const ok = { title: 'Fine', caption: 'd', tags: ['a', 'b'], privacy: 'private', options: {}, text: '' };
  assert.deepStrictEqual(rules.validateContent('youtube', ok), []);
  const codes = (c) => rules.validateContent('youtube', { ...ok, ...c }).map((i) => i.code);
  assert.deepStrictEqual(codes({ title: '' }), ['TITLE_REQUIRED']);
  assert.deepStrictEqual(codes({ title: 'x'.repeat(101) }), ['TITLE_TOO_LONG']);
  assert.deepStrictEqual(codes({ title: 'a <b>' }), ['TITLE_ANGLE']);
  assert.deepStrictEqual(codes({ caption: 'x'.repeat(5001) }), ['DESCRIPTION_TOO_LONG']);
  assert.deepStrictEqual(codes({ tags: Array.from({ length: 60 }, (_, i) => `tag${i}tag`) }), ['TAGS_TOO_LONG']);
  assert.deepStrictEqual(codes({ privacy: null }), ['PRIVACY_REQUIRED']);
});

test('X: text from caption and tags must fit 280 weighted characters', () => {
  const post = { title: 't', caption: 'x'.repeat(270), tags: ['abcdefghijk'] };
  const c = rules.resolveContent(post, { platform: 'x' });
  assert.match(c.text, /#abcdefghijk$/);
  assert.deepStrictEqual(rules.validateContent('x', c).map((i) => i.code), ['X_TOO_LONG']);
  const ok = rules.resolveContent({ title: 't', caption: 'short', tags: ['a'] }, { platform: 'x' });
  assert.deepStrictEqual(rules.validateContent('x', ok), []);
});

test('TikTok: privacy has no default, music consent is required, the toggles start off', () => {
  const sch = rules.OPTION_SCHEMAS.tiktok;
  assert.strictEqual(sch.privacy.default, null);
  assert.strictEqual(sch.privacy.noDefault, true);
  assert.ok(sch.fields.filter((f) => ['allowComment', 'allowDuet', 'allowStitch'].includes(f.key)).every((f) => f.default === false));
  assert.strictEqual(sch.showCreatorNickname, true);
  const c = rules.resolveContent({ title: 't', caption: 'c', tags: [] }, { platform: 'tiktok', privacy: null, options: {} });
  assert.deepStrictEqual(rules.validateContent('tiktok', c).map((i) => i.code).sort(), ['TIKTOK_CONSENT_REQUIRED', 'TIKTOK_PRIVACY_REQUIRED']);
  const c2 = rules.resolveContent({ title: 't', caption: 'c', tags: [] }, { platform: 'tiktok', privacy: 'SELF_ONLY', options: { musicConsent: true, commercialContent: true, brandedContent: true } });
  assert.deepStrictEqual(rules.validateContent('tiktok', c2).map((i) => i.code), ['TIKTOK_BRANDED_PRIVATE']);
});

test('Instagram: caption up to 2200 and 30 hashtags; LinkedIn: visibility PUBLIC or CONNECTIONS', () => {
  const long = rules.resolveContent({ title: '', caption: 'x'.repeat(2190), tags: ['abcdefghijk'] }, { platform: 'instagram' });
  assert.deepStrictEqual(rules.validateContent('instagram', long).map((i) => i.code), ['CAPTION_TOO_LONG']);
  const many = rules.resolveContent({ title: '', caption: 'c', tags: Array.from({ length: 31 }, (_, i) => `t${i}`) }, { platform: 'instagram' });
  assert.deepStrictEqual(rules.validateContent('instagram', many).map((i) => i.code), ['HASHTAGS_TOO_MANY']);
  const li = rules.resolveContent({ title: '', caption: 'hi', tags: [] }, { platform: 'linkedin', privacy: 'FRIENDS' });
  assert.deepStrictEqual(rules.validateContent('linkedin', li).map((i) => i.code), ['PRIVACY_REQUIRED']);
});

test('daily caps: per account, YouTube shared on SoftGlaze\'s project, none on a custom Google client or on X', () => {
  const day = at(10);
  const cands = (acct, n) => Array.from({ length: n }, () => ({ account: acct, at: day }));
  assert.strictEqual(rules.checkDailyCaps([], cands(ACCOUNTS[2], 15)).length, 0);
  assert.strictEqual(rules.checkDailyCaps([], cands(ACCOUNTS[2], 16))[0].code, 'DAILY_CAP');
  assert.strictEqual(rules.checkDailyCaps([], cands({ id: 9, platform: 'instagram' }, 51)).length, 1);
  assert.strictEqual(rules.checkDailyCaps([], cands({ id: 9, platform: 'instagram' }, 50)).length, 0);
  assert.strictEqual(rules.checkDailyCaps([], cands({ id: 9, platform: 'linkedin' }, 101)).length, 1);
  const shared = [...cands(ACCOUNTS[0], 60), ...cands(ACCOUNTS[3], 41)];
  assert.strictEqual(rules.checkDailyCaps([], shared).length, 1);
  assert.strictEqual(rules.checkDailyCaps([], cands(ACCOUNTS[4], 500)).length, 0, 'custom client');
  assert.strictEqual(rules.checkDailyCaps([], cands(ACCOUNTS[1], 500)).length, 0, 'X');
  assert.strictEqual(rules.checkDailyCaps(cands(ACCOUNTS[2], 15), cands(ACCOUNTS[2], 1)).length, 1);
  assert.strictEqual(rules.checkDailyCaps(cands(ACCOUNTS[2], 15).map((e) => ({ ...e, at: at(10, 0, 20) })), cands(ACCOUNTS[2], 1)).length, 0);
});

test('tags are cleaned: no #, no spaces, no duplicates', () => {
  assert.deepStrictEqual(rules.normalizeTags('#One, two  #one;Three!'), ['One', 'two', 'Three']);
});

// ---- publishers -------------------------------------------------------------------------------------------

function res(status, body, headers = {}) {
  return { status, headers: { get: (k) => headers[String(k).toLowerCase()] ?? null }, json: async () => body };
}
const memFiles = (map) => ({
  async size(p) { if (!map[p]) throw new Error('nope'); return map[p].length; },
  async read(p, s, n) { return map[p].subarray(s, s + n); }
});
const ytPost = { platform: 'youtube', privacy: 'private', options: {} };
const ytContent = { title: 'T', caption: '', tags: [], videoPath: 'v.mp4' };

test('YouTube: resumable upload, native schedule, thumbnail', async () => {
  const video = Buffer.alloc(CHUNK + 1000, 1);
  const files = memFiles({ 'v.mp4': video, 'c.jpg': Buffer.from([1, 2, 3, 4, 5]) });
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.includes('uploadType=resumable')) return res(200, {}, { location: 'https://upload.example/session1' });
    if (url === 'https://upload.example/session1') {
      const cr = init.headers['content-range'];
      if (cr.startsWith(`bytes ${CHUNK}-`)) return res(201, { id: 'VID123' });
      return res(308, {}, { range: `bytes=0-${CHUNK - 1}` });
    }
    if (url.includes('thumbnails/set')) return res(200, {});
    throw new Error(`unexpected ${url}`);
  };
  const pub = createYouTubePublisher({ fetch: fetchFn, files, now: () => T0 });
  const progress = [];
  const out = await pub.publish(
    { platform: 'youtube', privacy: 'public', options: { letYouTubePublish: true }, title: null, caption: null },
    { title: 'My video', caption: 'About it', tags: ['one', 'two'], videoPath: 'v.mp4', coverPath: 'c.jpg', scheduledAt: new Date(T0 + 3 * 3600 * 1000) },
    { id: 1 }, { onProgress: (p) => progress.push(p), getAccessToken: async () => 'TOKEN' }
  );
  assert.strictEqual(out.externalId, 'VID123');
  assert.strictEqual(out.permalink, 'https://www.youtube.com/watch?v=VID123');
  assert.strictEqual(out.scheduledOnPlatform, true);
  const init = calls[0];
  assert.match(init.url, /^https:\/\/www\.googleapis\.com\/upload\/youtube\/v3\/videos\?uploadType=resumable&part=snippet,status$/);
  assert.strictEqual(init.init.headers.authorization, 'Bearer TOKEN');
  assert.strictEqual(init.init.headers['x-upload-content-length'], String(video.length));
  const body = JSON.parse(init.init.body);
  assert.strictEqual(body.snippet.title, 'My video');
  assert.deepStrictEqual(body.snippet.tags, ['one', 'two']);
  assert.strictEqual(body.status.privacyStatus, 'private', 'private until publishAt');
  assert.strictEqual(body.status.publishAt, new Date(T0 + 3 * 3600 * 1000).toISOString());
  const puts = calls.filter((c) => c.url === 'https://upload.example/session1');
  assert.strictEqual(puts.length, 2);
  assert.strictEqual(puts[0].init.headers['content-range'], `bytes 0-${CHUNK - 1}/${video.length}`);
  assert.strictEqual(puts[1].init.headers['content-range'], `bytes ${CHUNK}-${video.length - 1}/${video.length}`);
  assert.ok(calls.some((c) => c.url.includes('thumbnails/set?videoId=VID123')));
  assert.ok(progress.some((p) => p.percent === 100));
});

test('YouTube: without the native schedule the chosen privacy is used and no publishAt is sent', async () => {
  const files = memFiles({ 'v.mp4': Buffer.alloc(10) });
  let sent;
  const fetchFn = async (url, init = {}) => {
    if (url.includes('uploadType=resumable')) { sent = JSON.parse(init.body); return res(200, {}, { location: 'https://u/s' }); }
    return res(201, { id: 'A1' });
  };
  const pub = createYouTubePublisher({ fetch: fetchFn, files, now: () => T0 });
  const r = await pub.publish({ platform: 'youtube', privacy: 'unlisted', options: { letYouTubePublish: false } }, { ...ytContent, scheduledAt: new Date(T0 + 99999999) }, { id: 1 }, { getAccessToken: async () => 't' });
  assert.strictEqual(sent.status.privacyStatus, 'unlisted');
  assert.strictEqual('publishAt' in sent.status, false);
  assert.strictEqual(r.scheduledOnPlatform, false);
});

test('YouTube: a dropped chunk resumes from the byte YouTube has; a 401 is an auth error; 5xx is retryable; quota is final', async () => {
  const files = memFiles({ 'v.mp4': Buffer.alloc(100) });
  let n = 0;
  const f1 = async (url, init = {}) => {
    if (url.includes('uploadType=resumable')) return res(200, {}, { location: 'https://u/s' });
    n += 1;
    if (n === 1) throw new Error('socket hang up');
    if (init.headers['content-range'] === 'bytes */100') return res(308, {}, {});
    return res(200, { id: 'OK' });
  };
  const pub = createYouTubePublisher({ fetch: f1, files, sleep: async () => {} });
  assert.strictEqual((await pub.publish(ytPost, ytContent, { id: 1 }, { getAccessToken: async () => 't' })).externalId, 'OK');

  const p401 = createYouTubePublisher({ fetch: async () => res(401, { error: { status: 'UNAUTHENTICATED' } }), files });
  await assert.rejects(p401.publish(ytPost, ytContent, { id: 1 }, { getAccessToken: async () => 't' }), (e) => e.auth === true && e.retryable === false);
  const p503 = createYouTubePublisher({ fetch: async () => res(503, {}), files });
  await assert.rejects(p503.publish(ytPost, ytContent, { id: 1 }, { getAccessToken: async () => 't' }), (e) => e.retryable === true);
  const pq = createYouTubePublisher({ fetch: async () => res(403, { error: { errors: [{ reason: 'quotaExceeded' }] } }), files });
  await assert.rejects(pq.publish(ytPost, ytContent, { id: 1 }, { getAccessToken: async () => 't' }), (e) => e.code === 'QUOTA_EXCEEDED' && !e.retryable);
});

test('YouTube refuses a post that breaks its rules before any request', async () => {
  let called = false;
  const pub = createYouTubePublisher({ fetch: async () => { called = true; return res(200, {}); }, files: memFiles({ 'v.mp4': Buffer.alloc(5) }) });
  await assert.rejects(pub.publish(ytPost, { ...ytContent, title: 'x'.repeat(101) }, { id: 1 }, { getAccessToken: async () => 't' }), (e) => e.code === 'VALIDATION');
  assert.strictEqual(called, false);
});

test('X: chunked media upload (initialize, append, finalize, status) then the post with the media id', async () => {
  const video = Buffer.alloc(5 * 1024 * 1024, 2);
  const files = memFiles({ 'v.mp4': video });
  const calls = [];
  let polls = 0;
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith('/2/media/upload/initialize')) return res(200, { data: { id: 'M1', media_key: '7_1', expires_after_secs: 86400 } });
    if (/\/2\/media\/upload\/M1\/append$/.test(url)) return res(200, { data: { expires_at: 1 } });
    if (url.endsWith('/2/media/upload/M1/finalize')) return res(200, { data: { id: 'M1', processing_info: { state: 'pending', check_after_secs: 1 } } });
    if (url.includes('/2/media/upload?command=STATUS')) { polls += 1; return res(200, { data: { id: 'M1', processing_info: polls < 2 ? { state: 'in_progress', check_after_secs: 1 } : { state: 'succeeded' } } }); }
    if (url.endsWith('/2/tweets')) return res(201, { data: { id: '999', text: 'x' } });
    throw new Error(`unexpected ${url}`);
  };
  const slept = [];
  const pub = createXPublisher({ fetch: fetchFn, files, sleep: async (ms) => { slept.push(ms); } });
  const out = await pub.publish({ platform: 'x' }, { title: 'T', caption: 'hello', tags: ['a'], videoPath: 'v.mp4' }, { id: 2, handle: '@ali_x' }, { getAccessToken: async () => 'TK' });
  assert.strictEqual(out.externalId, '999');
  assert.strictEqual(out.permalink, 'https://x.com/ali_x/status/999');
  assert.deepStrictEqual(JSON.parse(calls[0].init.body), { media_type: 'video/mp4', total_bytes: video.length, media_category: 'tweet_video' });
  assert.strictEqual(calls[0].init.headers['content-type'], 'application/json');
  const appends = calls.filter((c) => /\/append$/.test(c.url));
  assert.strictEqual(appends.length, 2, '5 MiB in 4 MiB segments');
  assert.strictEqual(appends[1].init.body.get('segment_index'), '1');
  assert.ok(appends[0].init.body.get('media'));
  assert.ok(!calls.some((c) => /command=(INIT|APPEND|FINALIZE)/.test(c.url)), 'never the legacy command style');
  assert.strictEqual(polls, 2);
  assert.ok(slept.length >= 2);
  assert.deepStrictEqual(JSON.parse(calls.at(-1).init.body), { text: 'hello #a', media: { media_ids: ['M1'] } });
});

test('X: over 280 is refused up front; failed media processing is final; a lost answer on the post is not retried blindly', async () => {
  const files = memFiles({ 'v.mp4': Buffer.alloc(10) });
  const never = createXPublisher({ fetch: async () => { throw new Error('should not be called'); }, files });
  await assert.rejects(never.publish({ platform: 'x' }, { title: '', caption: 'x'.repeat(300), tags: [], videoPath: 'v.mp4' }, { id: 2 }, { getAccessToken: async () => 't' }), (e) => e.code === 'VALIDATION');

  const failing = async (url) => {
    if (url.endsWith('/initialize')) return res(200, { data: { id: 'M' } });
    if (url.endsWith('/append')) return res(200, {});
    if (url.endsWith('/finalize')) return res(200, { data: { processing_info: { state: 'failed', error: { message: 'bad codec' } } } });
    throw new Error('x');
  };
  await assert.rejects(createXPublisher({ fetch: failing, files }).publish({ platform: 'x' }, { title: '', caption: 'hi', tags: [], videoPath: 'v.mp4' }, { id: 2 }, { getAccessToken: async () => 't' }), (e) => e.code === 'MEDIA_FAILED' && !e.retryable);

  const lost = async (url) => {
    if (url.endsWith('/initialize')) return res(200, { data: { id: 'M' } });
    if (url.endsWith('/append')) return res(200, {});
    if (url.endsWith('/finalize')) return res(200, { data: { id: 'M' } });
    throw new Error('connection reset');
  };
  await assert.rejects(createXPublisher({ fetch: lost, files }).publish({ platform: 'x' }, { title: '', caption: 'hi', tags: [], videoPath: 'v.mp4' }, { id: 2 }, { getAccessToken: async () => 't' }), (e) => e.code === 'UNCERTAIN' && !e.retryable);
});

test('all six platforms have a real publisher; Instagram Login without the connect service says so', async () => {
  const p = createPublishers({ fetch: async () => res(200, {}), files: { size: async () => 10, read: async () => Buffer.alloc(10) } });
  assert.deepStrictEqual(Object.keys(p).sort(), ['facebook', 'instagram', 'linkedin', 'tiktok', 'x', 'youtube']);
  for (const name of Object.keys(p)) assert.strictEqual(typeof p[name].publish, 'function');
  await assert.rejects(p.instagram.publish({}, { title: '', caption: 'c', tags: [], videoPath: 'v.mp4' }, { id: 1, variant: 'instagram', externalId: '1' }, { getAccessToken: async () => 't' }), (e) => e.code === 'NOT_CONNECTED_YET' && e.retryable === false);
});

// ---- scheduler --------------------------------------------------------------------------------------------

async function schedulerRig({ publishers, settings = {}, active = true, posts = [] } = {}) {
  const clock = fakeClock();
  const store = memoryStore();
  const events = [];
  const reconnect = [];
  const accounts = new Map(ACCOUNTS.map((a) => [a.id, { ...a }]));
  for (const p of posts) await store.createPost(p);
  const sched = createScheduler({
    store, publishers, emit: (e) => events.push(e), now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    getAccessToken: async () => 'tok', markNeedsReconnect: async (id) => { reconnect.push(id); accounts.get(id).status = 'needs_reconnect'; },
    isActive: () => active, getSettings: async () => settings, accountOf: async (id) => accounts.get(id) || null
  });
  return { clock, store, events, reconnect, sched, accounts };
}
const mkPost = (over = {}, targets = [{ socialAccountId: 1, platform: 'youtube' }]) => ({
  post: { profileId: 7, title: 'T', caption: '', tags: [], videoPath: 'v.mp4', scheduledAt: new Date(T0 + 3600 * 1000), status: 'scheduled', ...over }, targets
});
const okPublisher = (log = []) => ({ async publish(target) { log.push(target.id); return { externalId: `e${target.id}`, permalink: `https://p/${target.id}`, warnings: [] }; } });

test('aggregate status of a post from its targets', () => {
  assert.strictEqual(aggregateStatus('scheduled', ['queued', 'queued']), 'scheduled');
  assert.strictEqual(aggregateStatus('scheduled', ['uploading', 'queued']), 'publishing');
  assert.strictEqual(aggregateStatus('publishing', ['published', 'queued']), 'publishing');
  assert.strictEqual(aggregateStatus('publishing', ['published', 'published']), 'done');
  assert.strictEqual(aggregateStatus('publishing', ['published', 'failed']), 'partial');
  assert.strictEqual(aggregateStatus('publishing', ['failed', 'failed']), 'failed');
  assert.strictEqual(aggregateStatus('draft', ['queued']), 'draft');
});

test('scheduler: arms ONE timer for the exact time, then posts when it fires', async () => {
  const log = [];
  const { clock, store, sched, events } = await schedulerRig({ publishers: { youtube: okPublisher(log) }, posts: [mkPost()] });
  await sched.start();
  assert.strictEqual(clock.timers.length, 1);
  assert.strictEqual(clock.nextDelay(), 3600 * 1000, 'exactly the scheduled moment, not a polling interval');
  assert.strictEqual(log.length, 0);
  clock.advance(3600 * 1000);
  await clock.fire();
  await settleAll();
  assert.strictEqual(log.length, 1);
  const p = await store.getPost(1);
  assert.strictEqual(p.targets[0].status, 'published');
  assert.strictEqual(p.targets[0].permalink, 'https://p/1');
  assert.strictEqual(p.status, 'done');
  assert.ok(events.some((e) => e.type === 'target' && e.status === 'published'));
  sched.stop();
});

test('scheduler: when the start cannot be saved nothing is sent, and the post is tried again instead of staying stuck', async () => {
  const log = [];
  const { clock, store, sched } = await schedulerRig({ publishers: { youtube: okPublisher(log) }, posts: [mkPost({ scheduledAt: new Date(T0 - 1000) })] });
  const save = store.updateTarget;
  store.updateTarget = async () => { throw new Error('database is busy'); };
  await sched.start();
  await settleAll();
  assert.strictEqual(log.length, 0, 'nothing was sent');
  assert.strictEqual(sched.runningCount(), 0, 'and it does not look busy');
  store.updateTarget = save;
  clock.advance(61 * 1000); // past the gap between two starts on one account
  await sched.tick();
  await settleAll();
  assert.strictEqual(log.length, 1);
  sched.stop();
});

test('scheduler: nothing runs while the add-on is off', async () => {
  const log = [];
  const { clock, store, sched } = await schedulerRig({ publishers: { youtube: okPublisher(log) }, active: false, posts: [mkPost({ scheduledAt: new Date(T0 - 1000) })] });
  await sched.start();
  await settleAll();
  assert.strictEqual(log.length, 0);
  assert.strictEqual((await store.getPost(1)).targets[0].status, 'queued');
  assert.strictEqual(clock.timers.length, 0);
  sched.stop();
});

test('scheduler: concurrency limit, one upload per account, and the gap between posts of one account', async () => {
  const gates = [];
  const running = { n: 0, max: 0 };
  const pub = { async publish(t) { running.n += 1; running.max = Math.max(running.max, running.n); await new Promise((r) => gates.push(r)); running.n -= 1; return { externalId: `e${t.id}`, permalink: null, warnings: [] }; } };
  const past = new Date(T0 - 1000);
  const posts = [
    mkPost({ scheduledAt: past }, [{ socialAccountId: 1, platform: 'youtube' }]),
    mkPost({ scheduledAt: past }, [{ socialAccountId: 1, platform: 'youtube' }]),
    mkPost({ scheduledAt: past }, [{ socialAccountId: 4, platform: 'youtube' }]),
    mkPost({ scheduledAt: past }, [{ socialAccountId: 5, platform: 'youtube' }]),
    mkPost({ scheduledAt: past }, [{ socialAccountId: 2, platform: 'x' }])
  ];
  const { clock, sched, store } = await schedulerRig({ publishers: { youtube: pub, x: pub }, settings: { concurrency: 3, spacingMs: 60000 }, posts });
  await sched.start();
  await settleAll();
  assert.strictEqual(running.n, 3, 'three at once, not five');
  assert.ok(!(await store.getPost(2)).targets[0].startedAt, 'the second post of account 1 waits');
  gates.splice(0).forEach((g) => g());
  await settleAll();
  assert.ok(!(await store.getPost(2)).targets[0].startedAt, 'spacing keeps it waiting after the first finished');
  assert.ok(clock.nextDelay() <= 60000);
  clock.advance(61000);
  await clock.fire();
  await settleAll();
  gates.splice(0).forEach((g) => g());
  await settleAll();
  assert.strictEqual((await store.getPost(2)).targets[0].status, 'published');
  assert.ok(running.max <= 3);
  sched.stop();
});

test('scheduler: network and 5xx errors retry with back-off, then give up after the last try', async () => {
  let calls = 0;
  const pub = { async publish() { calls += 1; throw new PublishError('down', { code: 'NETWORK', retryable: true }); } };
  const { clock, sched, store } = await schedulerRig({ publishers: { youtube: pub }, settings: { spacingMs: 0 }, posts: [mkPost({ scheduledAt: new Date(T0) })] });
  await sched.start();
  await settleAll();
  assert.strictEqual(calls, 1);
  let t = (await store.getPost(1)).targets[0];
  assert.strictEqual(t.status, 'queued');
  assert.strictEqual(t.errorCode, 'NETWORK');
  assert.strictEqual(new Date(t.nextAttemptAt).getTime(), T0 + BACKOFF_MS[0]);
  assert.strictEqual(clock.nextDelay(), BACKOFF_MS[0]);
  for (let i = 1; i < 5; i += 1) {
    clock.advance(BACKOFF_MS[i - 1]);
    await clock.fire();
    await settleAll();
    assert.strictEqual(calls, i + 1);
  }
  t = (await store.getPost(1)).targets[0];
  assert.strictEqual(t.status, 'failed', 'gave up after 5 tries');
  assert.strictEqual(t.attempts, 5);
  assert.strictEqual((await store.getPost(1)).status, 'failed');
  assert.deepStrictEqual([backoffMs(1), backoffMs(2), backoffMs(5), backoffMs(9)], [BACKOFF_MS[0], BACKOFF_MS[1], BACKOFF_MS[4], BACKOFF_MS[4]]);
  assert.strictEqual(backoffMs(1, 10 * 60 * 1000), 10 * 60 * 1000, 'Retry-After wins when longer');
  sched.stop();
});

test('scheduler: validation errors never retry; an auth error marks the account needs_reconnect', async () => {
  let calls = 0;
  const bad = { async publish() { calls += 1; throw new PublishError('too long', { code: 'VALIDATION' }); } };
  let r = await schedulerRig({ publishers: { youtube: bad }, posts: [mkPost({ scheduledAt: new Date(T0) })] });
  await r.sched.start(); await settleAll();
  assert.strictEqual((await r.store.getPost(1)).targets[0].status, 'failed');
  assert.strictEqual(calls, 1);
  assert.deepStrictEqual(r.reconnect, []);
  r.sched.stop();

  const auth = { async publish() { throw new PublishError('refused', { code: 'AUTH', auth: true }); } };
  r = await schedulerRig({ publishers: { youtube: auth }, posts: [mkPost({ scheduledAt: new Date(T0) })] });
  await r.sched.start(); await settleAll();
  assert.strictEqual((await r.store.getPost(1)).targets[0].status, 'failed');
  assert.deepStrictEqual(r.reconnect, [1]);
  r.sched.stop();
});

test('scheduler: on start, interrupted uploads go back to the queue and missed posts follow the setting', async () => {
  const day = 24 * 3600 * 1000;
  const posts = [
    mkPost({ scheduledAt: new Date(T0 - 30 * 60 * 1000), status: 'publishing' }, [{ socialAccountId: 1, platform: 'youtube', status: 'uploading' }]),
    mkPost({ scheduledAt: new Date(T0 - 3 * 3600 * 1000) }, [{ socialAccountId: 4, platform: 'youtube' }]),
    mkPost({ scheduledAt: new Date(T0 - 2 * day) }, [{ socialAccountId: 5, platform: 'youtube' }])
  ];
  const on = await schedulerRig({ publishers: { youtube: okPublisher([]) }, settings: { runMissed: true, missedWindowMs: day, spacingMs: 0 }, posts });
  await on.sched.start(); await settleAll();
  assert.strictEqual((await on.store.getPost(1)).targets[0].status, 'published');
  assert.strictEqual((await on.store.getPost(2)).targets[0].status, 'published');
  const old = (await on.store.getPost(3)).targets[0];
  assert.strictEqual(old.status, 'failed');
  assert.strictEqual(old.errorCode, 'MISSED');
  on.sched.stop();

  const off = await schedulerRig({ publishers: { youtube: okPublisher([]) }, settings: { runMissed: false, spacingMs: 0 }, posts: [mkPost({ scheduledAt: new Date(T0 - 3 * 3600 * 1000) }, [{ socialAccountId: 4, platform: 'youtube' }])] });
  await off.sched.start(); await settleAll();
  assert.strictEqual((await off.store.getPost(1)).targets[0].errorCode, 'MISSED');
  assert.strictEqual((await off.store.getPost(1)).status, 'failed');
  off.sched.stop();
});

test('scheduler: a YouTube target with "let YouTube publish it" uploads early, the others wait for their time', () => {
  const post = { scheduledAt: new Date(T0 + 5 * 3600 * 1000), createdAt: new Date(T0 - 1000) };
  assert.strictEqual(runAtOf({ platform: 'youtube', options: { letYouTubePublish: true } }, post, T0), T0 - 1000);
  assert.strictEqual(runAtOf({ platform: 'youtube', options: {} }, post, T0), T0 + 5 * 3600 * 1000);
  assert.strictEqual(runAtOf({ platform: 'x', options: { letYouTubePublish: true } }, post, T0), T0 + 5 * 3600 * 1000);
  assert.strictEqual(runAtOf({ platform: 'youtube', options: '{"letYouTubePublish":true}', nextAttemptAt: new Date(T0 + 99) }, post, T0), T0 + 99);
});

test('scheduler: cancelling aborts a running upload and puts the target back in the queue', async () => {
  const pub = { publish: (t, p, a, ctx) => new Promise((_, rej) => { ctx.signal.addEventListener('abort', () => rej(new PublishError('Cancelled.', { code: 'CANCELLED' }))); }) };
  const { sched, store } = await schedulerRig({ publishers: { youtube: pub }, posts: [mkPost({ scheduledAt: new Date(T0) })] });
  await sched.start(); await settleAll();
  assert.ok(sched.isRunning(1));
  await store.updatePost(1, { status: 'draft' });
  assert.strictEqual(sched.abortTarget(1), true);
  await settleAll();
  assert.strictEqual((await store.getPost(1)).targets[0].status, 'queued');
  assert.strictEqual(sched.isRunning(1), false);
  sched.stop();
});

// ---- post service -----------------------------------------------------------------------------------------

function makeService(store = memoryStore(), files = { 'v.mp4': true, 'c.jpg': true }) {
  const settingsMap = new Map();
  const svc = createPostService({
    store, scheduler: { poke: async () => {}, abortTarget: () => false }, now: () => T0,
    listAccounts: async () => ACCOUNTS, fileExists: async (p) => Boolean(files[p]),
    settings: { read: async (k, f) => (settingsMap.has(k) ? settingsMap.get(k) : f), write: async (k, v) => { settingsMap.set(k, v); } }
  });
  return { svc, store };
}
const input = (over = {}) => ({
  profileId: 7, title: 'Hello', caption: 'World', tags: ['a'], videoPath: 'v.mp4', mode: 'schedule', scheduledAt: new Date(T0 + 3600 * 1000).toISOString(),
  targets: [{ socialAccountId: 1, privacy: 'private' }, { socialAccountId: 2 }], ...over
});

test('service: a good post is queued as scheduled with one target per account', async () => {
  const { svc, store } = makeService();
  const r = await svc.create(input(), { createdBy: 3 });
  assert.strictEqual(r.ok, true, JSON.stringify(r.issues));
  assert.strictEqual(r.post.status, 'scheduled');
  assert.deepStrictEqual(r.post.targets.map((t) => t.platform), ['youtube', 'x']);
  assert.strictEqual((await store.getPost(1)).createdBy, 3);
});

test('service: problems come back as issues and nothing is queued', async () => {
  const { svc, store } = makeService();
  const code = async (over) => (await svc.create(input(over))).issues.map((i) => i.code);
  assert.deepStrictEqual(await code({ videoPath: 'missing.mp4' }), ['VIDEO_MISSING']);
  assert.deepStrictEqual(await code({ videoPath: 'v.txt' }), ['VIDEO_TYPE']);
  assert.ok((await code({ scheduledAt: new Date(T0 - 3600 * 1000).toISOString() })).includes('TIME_PAST'));
  assert.ok((await code({ title: '' })).includes('TITLE_REQUIRED'));
  assert.ok((await code({ profileId: 8 })).includes('ACCOUNT_OTHER_PERSON'));
  assert.ok((await code({ targets: [{ socialAccountId: 6 }] })).includes('ACCOUNT_NOT_CONNECTED'));
  const tk = await svc.validate(input({ targets: [{ socialAccountId: 3, privacy: 'SELF_ONLY', options: { musicConsent: true } }] }));
  assert.ok(!tk.issues.some((i) => i.code === 'PLATFORM_COMING_SOON'), 'TikTok can be posted to now');
  assert.deepStrictEqual(await code({ targets: [] }), ['NO_TARGETS']);
  assert.strictEqual(store.posts.length, 0);
});

test('service: the daily cap is enforced against posts already queued that day', async () => {
  const { svc, store } = makeService();
  for (let i = 0; i < 100; i += 1) await store.createPost({ post: { profileId: 8, title: 't', videoPath: 'v.mp4', scheduledAt: new Date(T0 + 3600 * 1000), status: 'scheduled' }, targets: [{ socialAccountId: 4, platform: 'youtube' }] });
  const r = await svc.create({ ...input(), targets: [{ socialAccountId: 1, privacy: 'private' }] });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.issues.find((i) => i.code === 'DAILY_CAP').params.cap, 100, 'the YouTube project cap is shared by both accounts');
  const ok = await svc.create({ ...input(), targets: [{ socialAccountId: 2 }] });
  assert.strictEqual(ok.ok, true, 'X has no cap');
});

test('service: cancel keeps a draft, edit is refused once started, retry requeues failed targets', async () => {
  const { svc, store } = makeService();
  const r = await svc.create(input());
  const c = await svc.cancel(r.post.id);
  assert.strictEqual(c.post.status, 'draft');
  const e = await svc.update(r.post.id, input({ title: 'Changed' }));
  assert.strictEqual(e.ok, true);
  assert.strictEqual((await store.getPost(r.post.id)).title, 'Changed');
  assert.strictEqual((await store.getPost(r.post.id)).status, 'scheduled');
  await store.updateTarget(store.posts[0].targets[0].id, { status: 'published' });
  await assert.rejects(svc.update(r.post.id, input()), (er) => er.code === 'SOCIAL_POST_LOCKED');
  await store.updateTarget(store.posts[0].targets[1].id, { status: 'failed', errorCode: 'NETWORK' });
  const rt = await svc.retry(r.post.id);
  assert.strictEqual(rt.retried, 1);
  assert.strictEqual((await store.getPost(r.post.id)).targets[1].status, 'queued');
});

test('service: tag lists and queue settings are saved and clamped', async () => {
  const { svc } = makeService();
  const lists = await svc.setTagLists([{ name: 'Fitness', tags: ['#gym', 'run', 'gym'] }, { name: 'fitness', tags: ['x'] }, { name: '', tags: ['y'] }]);
  assert.deepStrictEqual(lists, [{ name: 'Fitness', tags: ['gym', 'run'] }]);
  assert.deepStrictEqual(await svc.getTagLists(), lists);
  assert.deepStrictEqual(await svc.getQueueSettings(), { concurrency: 3, spacingMinutes: 1, runMissed: true, missedWindowHours: 24 });
  const q = await svc.setQueueSettings({ concurrency: 99, spacingMinutes: -4, runMissed: false });
  assert.deepStrictEqual(q, { concurrency: 10, spacingMinutes: 0, runMissed: false, missedWindowHours: 24 });
  assert.deepStrictEqual(await svc.schedulerSettings(), { concurrency: 10, spacingMs: 0, runMissed: false, missedWindowMs: 24 * 3600 * 1000 });
});

// ---- Excel / CSV plan -------------------------------------------------------------------------------------

test('plan: the template parses back into its own columns', () => {
  const r = plan.parseRows(plan.templateRows());
  assert.deepStrictEqual(r.missingColumns, []);
  assert.deepStrictEqual(r.unknownColumns, []);
  assert.strictEqual(r.rows.length, 2);
  assert.strictEqual(r.rows[0].person, 'Ali');
  assert.deepStrictEqual(r.rows[0].date, { y: 2026, m: 12, d: 21 });
  assert.deepStrictEqual(r.rows[0].time, { h: 9, min: 0 });
  assert.strictEqual(r.rows[1].overrides.youtube.title, 'A longer YouTube title for the same video');
  assert.strictEqual(r.rows[1].overrides.youtube.options.letYouTubePublish, true);
  assert.strictEqual(r.rows[1].overrides.instagram.skip, true);
});

test('plan: dates and times from Excel serials, day-first text and 12-hour text', () => {
  assert.deepStrictEqual(plan.parseDateCell(46377), { y: 2026, m: 12, d: 21 });
  assert.deepStrictEqual(plan.parseDateCell('21/12/2026'), { y: 2026, m: 12, d: 21 });
  assert.deepStrictEqual(plan.parseDateCell('2026-12-21'), { y: 2026, m: 12, d: 21 });
  assert.strictEqual(plan.parseDateCell('soon'), null);
  assert.deepStrictEqual(plan.parseTimeCell(0.5), { h: 12, min: 0 });
  assert.deepStrictEqual(plan.parseTimeCell('9:30 pm'), { h: 21, min: 30 });
  assert.deepStrictEqual(plan.parseTimeCell('18:05'), { h: 18, min: 5 });
  assert.strictEqual(plan.parseTimeCell('25:00'), null);
  assert.strictEqual(plan.toLocalDate({ y: 2026, m: 2, d: 31 }, { h: 1, min: 0 }), null);
});

test('plan: preview flags unknown person, missing file, too long, platform not connected, time in the past; skip columns drop a platform', async () => {
  const { svc } = makeService();
  const header = ['Person', 'Video', 'Cover', 'Title', 'Caption', 'Tags', 'Date', 'Time', 'Skip X', 'LinkedIn caption'];
  const row = (o) => [o.person ?? 'Ali', o.video ?? 'v.mp4', '', o.title ?? 'Fine', 'cap', 'a, b', o.date ?? '2026-12-21', o.time ?? '18:00', o.skipX ?? '', o.li ?? ''];
  const rows = [row({}), row({ person: 'Nobody' }), row({ video: 'gone.mp4' }), row({ title: 'x'.repeat(101) }), row({ time: '07:00' }), row({ person: 'Bo' }), row({ li: 'hello' })];
  const people = [{ id: 7, title: 'Ali' }, { id: 8, title: 'Bo' }];
  const usable = ACCOUNTS.filter((a) => a.platform !== 'tiktok');
  const parsed = plan.parseRows([header, ...rows]);
  const out = await plan.preview(parsed.rows, { people, accounts: usable, check: (i) => svc.check(i), now: T0 });
  const codes = (n) => out[n].issues.map((i) => i.code);
  assert.ok(out[0].ok && codes(0).length === 0, JSON.stringify(out[0].issues));
  assert.deepStrictEqual(out[0].platforms.sort(), ['x', 'youtube']);
  assert.ok(codes(1).includes('PERSON_UNKNOWN'));
  assert.ok(codes(2).includes('VIDEO_MISSING'));
  assert.ok(codes(3).includes('TITLE_TOO_LONG'));
  assert.ok(codes(4).includes('TIME_PAST'));
  assert.ok(out[5].ok, JSON.stringify(out[5].issues));
  assert.deepStrictEqual(out[5].platforms, ['youtube'], 'Bo: the X account that needs reconnecting is not used');
  assert.ok(codes(6).includes('PLATFORM_NOT_CONNECTED'));
  assert.strictEqual(out[6].ok, true, 'a note, not a blocker');
  const skip = plan.parseRows([header, row({ skipX: 'yes' })]);
  const o2 = await plan.preview(skip.rows, { people, accounts: usable, check: (i) => svc.check(i), now: T0 });
  assert.deepStrictEqual(o2[0].platforms, ['youtube']);
  assert.strictEqual(o2[0].ok, true);
});

test('plan: Instagram, TikTok and LinkedIn rows are checked like the others (no coming-soon gate)', async () => {
  const { svc } = makeService();
  const parsed = plan.parseRows([['Person', 'Video', 'Title', 'Date', 'Time'], ['Ali', 'v.mp4', 'T', '2026-12-21', '18:00']]);
  const out = await plan.preview(parsed.rows, { people: [{ id: 7, title: 'Ali' }], accounts: ACCOUNTS, check: (i) => svc.check(i), now: T0 });
  assert.ok(!out[0].issues.some((i) => i.code === 'PLATFORM_COMING_SOON'));
  assert.ok(out[0].platforms.includes('tiktok'), 'the TikTok account is in the row');
  assert.ok(out[0].issues.some((i) => i.platform === 'tiktok' && i.code === 'TIKTOK_PRIVACY_REQUIRED'), 'and is held to TikTok\'s own rules');
});

test('plan: rows in one file count against each other\'s daily cap', async () => {
  const accounts = [{ id: 20, platform: 'instagram', profileId: 7, status: 'connected', clientRef: 'softglaze' }];
  const rows = [['Person', 'Video', 'Title', 'Date', 'Time'], ...Array.from({ length: 52 }, (_, i) => ['Ali', 'v.mp4', `T${i}`, '2026-12-22', '10:00'])];
  const out = await plan.preview(plan.parseRows(rows).rows, { people: [{ id: 7, title: 'Ali' }], accounts, check: async () => ({ issues: [] }), now: T0 });
  assert.strictEqual(out.filter((r) => r.issues.some((i) => i.code === 'DAILY_CAP')).length, 2, 'every row past the 50th');
  assert.ok(!out[49].issues.some((i) => i.code === 'DAILY_CAP'));
  assert.ok(out[50].issues.some((i) => i.code === 'DAILY_CAP'), 'the 51st post of the day');
});

test('plan: a missing required column is reported', () => {
  const r = plan.parseRows([['Person', 'Video'], ['Ali', 'v.mp4']]);
  assert.deepStrictEqual(r.missingColumns, ['date', 'time']);
});

test('plan: a real .xlsx and a .csv are read by the app\'s own sheet library', () => {
  const XLSX = require('xlsx');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(plan.templateRows()), 'Plan');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const back = XLSX.read(buf, { type: 'buffer', raw: true });
  const rows2D = XLSX.utils.sheet_to_json(back.Sheets[back.SheetNames[0]], { header: 1, defval: '', blankrows: false, raw: true });
  assert.strictEqual(plan.parseRows(rows2D).rows.length, 2);
  const csv = XLSX.utils.sheet_to_csv(XLSX.utils.aoa_to_sheet(plan.templateRows()));
  const fromCsv = XLSX.read(csv, { type: 'string', raw: true });
  const rows3 = XLSX.utils.sheet_to_json(fromCsv.Sheets[fromCsv.SheetNames[0]], { header: 1, defval: '', blankrows: false, raw: true });
  const parsed = plan.parseRows(rows3);
  assert.strictEqual(parsed.rows.length, 2);
  assert.deepStrictEqual(parsed.rows[0].date, { y: 2026, m: 12, d: 21 });
});

// ---- run in the background --------------------------------------------------------------------------------

function fakeElectron() {
  const log = { login: [], trays: [], quits: 0 };
  class Tray { constructor(i) { log.trays.push(i); } setToolTip() {} setContextMenu() {} on() {} destroy() { log.destroyed = true; } }
  return {
    log,
    deps: {
      app: { setLoginItemSettings: (o) => log.login.push(o), quit: () => { log.quits += 1; } },
      Tray, Menu: { buildFromTemplate: (t) => t }, nativeImage: { createFromPath: (p) => p }, getIconPath: () => 'icon.ico',
      getMainWindow: () => ({ isDestroyed: () => false, hide: () => { log.hidden = true; } }), showWindow: () => { log.shown = true; }, platform: 'win32', isStore: false
    }
  };
}

test('background: with the setting off (the default) nothing is touched and the close button behaves as before', () => {
  const { log, deps } = fakeElectron();
  const bg = createBackground(deps);
  assert.deepStrictEqual(bg.apply(false, { initial: true }), { enabled: false, loginItem: false, tray: false, store: false });
  assert.strictEqual(log.login.length, 0);
  assert.strictEqual(log.trays.length, 0);
  let prevented = false;
  assert.strictEqual(bg.onWindowClose({ preventDefault: () => { prevented = true; } }), false);
  assert.strictEqual(prevented, false);
});

test('background: on registers the hidden login item, creates the tray and hides the window on close; quitting still works', () => {
  const { log, deps } = fakeElectron();
  const bg = createBackground(deps);
  assert.strictEqual(bg.apply(true).tray, true);
  assert.deepStrictEqual(log.login.at(-1), { openAtLogin: true, args: ['--hidden'] });
  let prevented = false;
  assert.strictEqual(bg.onWindowClose({ preventDefault: () => { prevented = true; } }), true);
  assert.ok(prevented && log.hidden);
  bg.markQuitting();
  prevented = false;
  assert.strictEqual(bg.onWindowClose({ preventDefault: () => { prevented = true; } }), false);
  assert.strictEqual(prevented, false);
  const { log: l2, deps: d2 } = fakeElectron();
  const bg2 = createBackground(d2);
  bg2.apply(true);
  bg2.apply(false);
  assert.deepStrictEqual(l2.login.at(-1), { openAtLogin: false, args: [] });
  assert.strictEqual(l2.destroyed, true);
});

test('background: the Microsoft Store package never touches the login item', () => {
  const { log, deps } = fakeElectron();
  const r = createBackground({ ...deps, isStore: true }).apply(true);
  assert.strictEqual(r.loginItem, false);
  assert.strictEqual(log.login.length, 0);
  assert.strictEqual(r.tray, true);
});

// ---- wiring -----------------------------------------------------------------------------------------------

test('every composer channel is in ipcHandlers, the preload and the feature gate, and is registered', () => {
  const ipc = SRC('src/main/ipcHandlers.js');
  const pre = SRC('src/preload/preload.js');
  for (const [name, ch] of Object.entries(POST_CHANNELS)) {
    assert.ok(ipc.includes(`${name}: '${ch}'`), `ipcHandlers ${name}`);
    assert.ok(pre.includes(`${name}: '${ch}'`), `preload ${name}`);
    if (name !== 'SOCIAL_POSTS_EVENT') assert.ok(ipc.includes(`registerHandler(CHANNELS.${name},`), `registered ${name}`);
  }
  for (const ch of POST_ACTION_CHANNELS) assert.strictEqual(featureGate.featureForChannel(ch), 'social', ch);
  assert.strictEqual(featureGate.featureForChannel(POST_CHANNELS.SOCIAL_POSTS_LIST), null, 'reads stay open for the locked state');
});

test('the migration creates the tables the schema describes', () => {
  const sql = SRC('prisma/migrations/20261216000000_social_posts/migration.sql');
  const schema = SRC('prisma/schema.prisma');
  assert.match(schema, /model SocialPost \{/);
  assert.match(schema, /model SocialPostTarget \{/);
  for (const col of ['profileId', 'title', 'caption', 'tags', 'videoPath', 'coverPath', 'coverFrameMs', 'scheduledAt', 'status', 'createdBy', 'createdAt', 'updatedAt']) assert.ok(sql.includes(`"${col}"`), `SocialPost.${col}`);
  for (const col of ['postId', 'socialAccountId', 'platform', 'privacy', 'options', 'externalId', 'permalink', 'error', 'attempts', 'nextAttemptAt', 'publishedAt']) assert.ok(sql.includes(`"${col}"`), `SocialPostTarget.${col}`);
  assert.match(sql, /ON DELETE CASCADE/);
});

test('the AI tools exist, are gated by the add-on feature, and the scheduling one asks every time', () => {
  const { TOOLS } = require('../src/main/ai/tools');
  const by = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
  for (const n of ['list_social_accounts', 'list_social_posts', 'schedule_social_post']) assert.strictEqual(by[n].feature, 'social', n);
  assert.strictEqual(by.list_social_accounts.scope, 'read');
  assert.strictEqual(by.schedule_social_post.approval, 'always');
  assert.strictEqual(by.schedule_social_post.scope, 'operate');
  assert.strictEqual(by.schedule_social_post.permission, 'profiles.edit');
  const reg = require('../src/main/ai/toolRegistry');
  for (const n of ['listSocialAccounts', 'listSocialPosts', 'scheduleSocialPost']) assert.ok(reg.ALLOWED_DEPS.includes(n));
  const ipc = SRC('src/main/ipcHandlers.js');
  assert.match(ipc, /scheduleSocialPost: async \(input\) => \{\s*await assertPlanAllows\('social'\);/);
  assert.match(ipc, /listSocialAccounts: async \(\) => \{ await assertPlanAllows\('social'\)/);
});

test('the AI tools never reach YouTube: not listed, not in posts, not schedulable', async () => {
  const { TOOLS } = require('../src/main/ai/tools');
  const by = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
  const t = (platform) => ({ platform, handle: '@' + platform, status: 'published', permalink: `https://example.com/${platform}`, errorCode: null });
  const sent = [];
  const ctx = {
    assertProfiles: async () => {},
    userError: (m) => new Error(m),
    deps: {
      partitionAccessibleProfileIds: async (ids) => ({ allowed: ids }),
      listSocialAccounts: async () => ['youtube', 'x'].map((platform, i) => ({ id: i + 1, platform, profileId: 7, handle: '@' + platform, status: 'connected' })),
      listSocialPosts: async () => [
        { id: 1, profileId: 7, status: 'published', targets: [t('youtube')] },
        { id: 2, profileId: 7, status: 'partial', targets: [t('youtube'), t('x')] },
        { id: 3, profileId: 7, status: 'scheduled', targets: [t('x')] },
        { id: 4, profileId: 7, status: 'draft', targets: [] }
      ],
      scheduleSocialPost: async (input) => { sent.push(input); return { ok: true, post: { id: 9, status: 'scheduled' } }; }
    }
  };
  const accounts = (await by.list_social_accounts.handler({}, ctx)).data.accounts;
  assert.deepStrictEqual(accounts.map((a) => a.platform), ['x']);
  for (const args of [{}, { profileId: 7 }]) {
    const posts = (await by.list_social_posts.handler(args, ctx)).data.posts;
    assert.deepStrictEqual(posts.map((p) => p.id), [2, 3, 4]);
    assert.deepStrictEqual(posts.map((p) => p.status), [undefined, 'scheduled', 'draft']);
    assert.ok(!JSON.stringify(posts).includes('youtube'));
  }
  const { platforms } = by.schedule_social_post.input;
  assert.strictEqual(platforms.safeParse(['youtube']).success, false);
  assert.strictEqual(platforms.safeParse(['x', 'youtube']).success, false);
  assert.strictEqual(platforms.safeParse(['x', 'instagram', 'tiktok', 'linkedin']).success, true);
  await by.schedule_social_post.handler({ profileId: 7, videoPath: 'C:/v.mp4', platforms: ['x'], time: 'now' }, ctx);
  assert.deepStrictEqual(sent[0].targets, [{ socialAccountId: 2 }]);
});

test('every socialPosts key used by the composer exists in English, and every locale has the file', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer', 'i18n', 'locales');
  const en = JSON.parse(fs.readFileSync(path.join(dir, 'en', 'socialPosts.json'), 'utf8'));
  const has = (k) => k.split('.').reduce((o, p) => (o && typeof o === 'object' ? o[p] : undefined), en) !== undefined;
  const files = ['ComposeTab.jsx', 'QueueTab.jsx', 'PlanImport.jsx', 'TagPicker.jsx', 'SocialTabs.jsx'].map((f) => SRC(`src/renderer/components/social/${f}`)).join('\n');
  for (const m of files.matchAll(/\bt\('([A-Za-z0-9_.]+)'/g)) assert.ok(has(m[1]), `missing key ${m[1]}`);
  for (const code of fs.readdirSync(dir)) assert.ok(fs.existsSync(path.join(dir, code, 'socialPosts.json')), `${code}/socialPosts.json`);
});

test('media previews: only video and image file names get a token, and a token maps back to its path', () => {
  const { createMediaTokens } = require('../src/main/social/media');
  const m = createMediaTokens();
  assert.strictEqual(m.tokenFor('C:\\Users\\a\\secrets.txt'), null);
  assert.strictEqual(m.tokenFor('C:\\Users\\a\\.ssh\\id_rsa'), null);
  const t = m.tokenFor('C:\\Videos\\a.mp4');
  assert.match(t, /^[0-9a-f]{24}$/);
  assert.strictEqual(m.tokenFor('C:\\Videos\\a.mp4'), t, 'stable per path');
  assert.strictEqual(path.win32.basename(m.pathFor(t)), 'a.mp4');
  assert.strictEqual(m.pathFor('nope'), null);
  assert.match(m.urlFor('C:\\Videos\\a.mp4'), /^sgmedia:\/\/local\/[0-9a-f]{24}$/);
});

test('the composer page keeps the sandbox rules: no new network or file access in the renderer, strings go through t()', () => {
  const files = ['ComposeTab.jsx', 'QueueTab.jsx', 'PlanImport.jsx', 'TagPicker.jsx', 'SocialTabs.jsx'].map((f) => SRC(`src/renderer/components/social/${f}`)).join('\n');
  assert.doesNotMatch(files, /\bfetch\(|require\(|dangerouslySetInnerHTML|ipcRenderer/);
  assert.match(SRC('index.html'), /media-src 'self' sgmedia:/);
});
