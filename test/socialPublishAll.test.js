'use strict';
// Social Publisher: Instagram, TikTok and LinkedIn publishers, the temporary media client, stats, edit-after-publishing, links and
// labels, the Posts library service and its helpers. Everything runs on mocked fetch and in-memory stores: nothing here talks to a platform.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createInstagramPublisher, graphError, GRAPH_VERSION } = require('../src/main/social/publishers/instagram');
const { createTikTokPublisher, chunkPlan, createGate } = require('../src/main/social/publishers/tiktok');
const { createLinkedInPublisher, ownerUrn, LINKEDIN_VERSION } = require('../src/main/social/publishers/linkedin');
const { createMediaHost, identityHeaders } = require('../src/main/social/mediaHost');
const { readStats, StatsError } = require('../src/main/social/posts/stats');
const { createEditor, capabilities, deletable } = require('../src/main/social/posts/edit');
const links = require('../src/main/social/posts/links');
const { createLibraryService, aggregate } = require('../src/main/social/posts/library');
const { createPostStore } = require('../src/main/social/posts/store');
const { POST_CHANNELS } = require('../src/main/social/posts/channels');
const rules = require('../src/main/social/posts/rules');

const MB = 1024 * 1024;
const T0 = new Date(2026, 11, 15, 14, 5, 0).getTime();

function res(status, body, headers = {}) {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { status, headers: { get: (k) => (h.has(String(k).toLowerCase()) ? h.get(String(k).toLowerCase()) : null) }, json: async () => (body === undefined ? {} : body), text: async () => JSON.stringify(body || {}) };
}
// A scripted fetch: each handler is [matcher(url, init) -> bool, response | fn]. Calls are recorded in order.
function script(handlers) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const [m, r] of handlers) {
      if (m(String(url), init)) return typeof r === 'function' ? r(String(url), init, calls) : r;
    }
    throw new Error(`unexpected call ${init.method || 'GET'} ${url}`);
  };
  f.calls = calls;
  return f;
}
const has = (s) => (url, init) => url.includes(s) || (init.method || 'GET') + ' ' + url === s;
const POST = (s) => (url, init) => url.includes(s) && init.method === 'POST';
const GET = (s) => (url, init) => url.includes(s) && (init.method || 'GET') === 'GET';
const PUT = (s) => (url, init) => url.includes(s) && init.method === 'PUT';
const form = (init) => Object.fromEntries(new URLSearchParams(String(init.body)));
const files = (size = 1000) => ({ size: async () => size, read: async (p, start, len) => Buffer.alloc(len, 1), stream: () => 'STREAM' });
const noSleep = { sleep: async () => {}, now: () => T0 };
const run = (pub, target, post, account, extra = {}) => pub.publish(target, post, account, { getAccessToken: async () => 'TOKEN', ...extra });
const POST_BASE = { title: 'T', caption: 'Hello world', tags: ['one', 'two'], videoPath: 'v.mp4', coverPath: null, coverFrameMs: null };

// ---- Instagram --------------------------------------------------------------------------------------------

test('Instagram (Facebook Login): quota check, resumable container, rupload, polling, publish, permalink', async () => {
  let polls = 0;
  const f = script([
    [GET('/content_publishing_limit'), res(200, { data: [{ quota_usage: 3, config: { quota_total: 100 } }] })],
    [POST('/IG1/media_publish'), res(200, { id: 'M1' })],
    [POST('/IG1/media'), res(200, { id: 'C1', uri: 'https://rupload.facebook.com/ig-api-upload/v27.0/C1' })],
    [POST('rupload.facebook.com'), res(200, { success: true, message: 'Upload successful.' })],
    [GET('/C1'), () => { polls += 1; return res(200, { status_code: polls < 3 ? 'IN_PROGRESS' : 'FINISHED' }); }],
    [GET('/M1'), res(200, { permalink: 'https://www.instagram.com/reel/abc/' })]
  ]);
  const sleeps = [];
  const pub = createInstagramPublisher({ fetch: f, files: files(5000), sleep: async (ms) => sleeps.push(ms), now: () => T0 });
  const progress = [];
  const r = await run(pub, { platform: 'instagram', options: { shareToFeed: false, coverFrameMs: 1500 } }, POST_BASE, { id: 1, externalId: 'IG1', variant: 'facebook' }, { onProgress: (p) => progress.push(p.phase) });
  assert.deepStrictEqual([r.externalId, r.permalink, r.warnings], ['M1', 'https://www.instagram.com/reel/abc/', []]);
  const urls = f.calls.map((c) => `${c.init.method || 'GET'} ${new URL(c.url).host}${new URL(c.url).pathname}`);
  assert.deepStrictEqual(urls, [
    `GET graph.facebook.com/${GRAPH_VERSION}/IG1/content_publishing_limit`,
    `POST graph.facebook.com/${GRAPH_VERSION}/IG1/media`,
    `POST rupload.facebook.com/ig-api-upload/${GRAPH_VERSION}/C1`,
    `GET graph.facebook.com/${GRAPH_VERSION}/C1`, `GET graph.facebook.com/${GRAPH_VERSION}/C1`, `GET graph.facebook.com/${GRAPH_VERSION}/C1`,
    `POST graph.facebook.com/${GRAPH_VERSION}/IG1/media_publish`, `GET graph.facebook.com/${GRAPH_VERSION}/M1`
  ]);
  const create = form(f.calls[1].init);
  assert.deepStrictEqual([create.media_type, create.upload_type, create.share_to_feed, create.thumb_offset, create.caption, create.access_token], ['REELS', 'resumable', 'false', '1500', 'Hello world\n\n#one #two', 'TOKEN']);
  const up = f.calls[2].init;
  assert.deepStrictEqual([up.headers.authorization, up.headers.offset, up.headers.file_size, up.duplex], ['OAuth TOKEN', '0', '5000', 'half']);
  assert.strictEqual(up.body, 'STREAM');
  assert.deepStrictEqual(sleeps, [30000, 30000], 'polls about every 30 s');
  assert.ok(progress.includes('uploading') && progress.includes('processing'));
  assert.strictEqual(form(f.calls[6].init).creation_id, 'C1');
});

test('Instagram (Instagram Login): hosts the file on the connect service, publishes with video_url, then deletes it', async () => {
  const hostCalls = [];
  const mediaHost = { upload: async (a) => { hostCalls.push(['upload', a.filePath, a.size]); return { id: 'H1', url: 'https://api.test/v1/social/media/H1' }; }, remove: async (id) => { hostCalls.push(['remove', id]); } };
  const f = script([
    [GET('/content_publishing_limit'), res(200, { data: [{ quota_usage: 0, config: { quota_total: 100 } }] })],
    [POST('/IG2/media_publish'), res(200, { id: 'M2' })],
    [POST('/IG2/media'), res(200, { id: 'C2' })],
    [GET('/C2'), res(200, { status_code: 'FINISHED' })],
    [GET('/M2'), res(200, { permalink: 'https://www.instagram.com/reel/xyz/' })]
  ]);
  const pub = createInstagramPublisher({ fetch: f, files: files(800), mediaHost, ...noSleep });
  const r = await run(pub, { platform: 'instagram', options: {} }, { ...POST_BASE, coverPath: 'c.png' }, { id: 2, externalId: 'IG2', variant: 'instagram' });
  assert.strictEqual(r.externalId, 'M2');
  assert.deepStrictEqual(r.warnings, ['COVER_IMAGE_IGNORED'], 'a cover image cannot be used; the UI says so');
  assert.ok(f.calls.every((c) => !c.url.includes('rupload')), 'no resumable upload');
  assert.ok(f.calls.every((c) => new URL(c.url).host === 'graph.instagram.com'));
  const create = form(f.calls[1].init);
  assert.deepStrictEqual([create.video_url, create.upload_type, create.share_to_feed], ['https://api.test/v1/social/media/H1', undefined, 'true']);
  assert.deepStrictEqual(hostCalls, [['upload', 'v.mp4', 800], ['remove', 'H1']]);
});

test('Instagram: AI label, trial reel and paid partnership options; the partnership label needs a Facebook-connected account', async () => {
  const mk = () => script([
    [GET('/content_publishing_limit'), res(200, { data: [{ quota_usage: 0, config: { quota_total: 100 } }] })],
    [POST('/media_publish'), res(200, { id: 'M9' })],
    [POST('/media'), res(200, { id: 'C9' })],
    [POST('rupload.facebook.com'), res(200, { success: true })],
    [GET('/C9'), res(200, { status_code: 'FINISHED' })],
    [GET('/M9'), res(200, { permalink: 'https://www.instagram.com/reel/n/' })]
  ]);
  const mediaHost = { upload: async () => ({ id: 'H', url: 'https://api.test/v1/social/media/H' }), remove: async () => {} };
  let f = mk();
  let r = await run(createInstagramPublisher({ fetch: f, files: files(), ...noSleep }), { platform: 'instagram', options: { aiGenerated: true, trialReel: true, trialAutoShare: true, paidPartnership: true } }, POST_BASE, { id: 9, externalId: 'IG9', variant: 'facebook' });
  let c = form(f.calls[1].init);
  assert.deepStrictEqual([c.is_ai_generated, JSON.parse(c.trial_params), c.is_paid_partnership, c.share_to_feed], ['true', { graduation_strategy: 'SS_PERFORMANCE' }, 'true', undefined], 'a trial reel is not put on the grid');
  assert.deepStrictEqual(r.warnings, []);
  f = mk();
  r = await run(createInstagramPublisher({ fetch: f, files: files(), mediaHost, ...noSleep }), { platform: 'instagram', options: { trialReel: true, paidPartnership: true } }, POST_BASE, { id: 9, externalId: 'IG9', variant: 'instagram' });
  c = form(f.calls[1].init);
  assert.deepStrictEqual([c.is_ai_generated, JSON.parse(c.trial_params), c.is_paid_partnership], [undefined, { graduation_strategy: 'MANUAL' }, undefined]);
  assert.deepStrictEqual(r.warnings, ['PARTNERSHIP_LABEL_IGNORED'], 'graph.instagram.com refuses the partnership parameter, so it is left out and said');
  f = mk();
  await run(createInstagramPublisher({ fetch: f, files: files(), ...noSleep }), { platform: 'instagram', options: {} }, POST_BASE, { id: 9, externalId: 'IG9', variant: 'facebook', kind: 'business' });
  c = form(f.calls[1].init);
  assert.deepStrictEqual([c.is_ai_generated, c.trial_params, c.is_paid_partnership, c.share_to_feed, c.upload_type], [undefined, undefined, undefined, 'true', 'resumable'], 'nothing extra by default; a Unified Login account publishes like Facebook Login');
});

test('Instagram: the hosted file is deleted even when processing fails; ERROR, EXPIRED and a daily limit stop the post', async () => {
  const removed = [];
  const mediaHost = { upload: async () => ({ id: 'H', url: 'https://api.test/v1/social/media/H' }), remove: async (id) => { removed.push(id); } };
  const mk = (status) => script([
    [GET('/content_publishing_limit'), res(200, { data: [{ quota_usage: 1, config: { quota_total: 100 } }] })],
    [POST('/media'), res(200, { id: 'C' })],
    [GET('/C'), res(200, { status_code: status, status: 'Error: 2207026' })]
  ]);
  const acc = { id: 3, externalId: 'IG', variant: 'instagram' };
  await assert.rejects(run(createInstagramPublisher({ fetch: mk('ERROR'), files: files(), mediaHost, ...noSleep }), { platform: 'instagram', options: {} }, POST_BASE, acc), (e) => e.code === 'MEDIA_FAILED' && !e.retryable && /2207026/.test(e.message));
  await assert.rejects(run(createInstagramPublisher({ fetch: mk('EXPIRED'), files: files(), mediaHost, ...noSleep }), { platform: 'instagram', options: {} }, POST_BASE, acc), (e) => e.code === 'MEDIA_FAILED' && e.retryable);
  assert.deepStrictEqual(removed, ['H', 'H']);
  const full = script([[GET('/content_publishing_limit'), res(200, { data: [{ quota_usage: 100, config: { quota_total: 100 } }] })]]);
  await assert.rejects(run(createInstagramPublisher({ fetch: full, files: files(), mediaHost, ...noSleep }), { platform: 'instagram', options: {} }, POST_BASE, acc), (e) => e.code === 'QUOTA_EXCEEDED' && !e.retryable);
  assert.strictEqual(full.calls.length, 1, 'nothing was created');
});

test('Instagram: processing that never finishes times out after about 10 minutes; a lost publish answer is UNCERTAIN, not retried', async () => {
  let t = T0;
  const f = script([
    [GET('/content_publishing_limit'), res(200, { data: [] })],
    [POST('/media'), res(200, { id: 'C', uri: 'https://rupload.facebook.com/x' })],
    [POST('rupload'), res(200, { success: true })],
    [GET('/C'), res(200, { status_code: 'IN_PROGRESS' })]
  ]);
  const pub = createInstagramPublisher({ fetch: f, files: files(), sleep: async (ms) => { t += ms; }, now: () => t });
  await assert.rejects(run(pub, { platform: 'instagram', options: {} }, POST_BASE, { id: 1, externalId: 'IG', variant: 'facebook' }), (e) => e.code === 'PROCESSING_TIMEOUT');
  const polls = f.calls.filter((c) => c.url.includes('/C?')).length;
  assert.ok(polls >= 19 && polls <= 22, `polled ${polls} times`);
  const lost = script([
    [GET('/content_publishing_limit'), res(200, { data: [] })], [POST('/media_publish'), () => { throw new Error('reset'); }],
    [POST('/media'), res(200, { id: 'C', uri: 'https://rupload.facebook.com/x' })], [POST('rupload'), res(200, { success: true })], [GET('/C'), res(200, { status_code: 'FINISHED' })]
  ]);
  await assert.rejects(run(createInstagramPublisher({ fetch: lost, files: files(), ...noSleep }), { platform: 'instagram', options: {} }, POST_BASE, { id: 1, externalId: 'IG', variant: 'facebook' }), (e) => e.code === 'UNCERTAIN' && !e.retryable);
});

test('Instagram: rules are enforced before anything is sent; Graph errors map to auth, rate limit and permission', async () => {
  const f = script([]);
  const pub = createInstagramPublisher({ fetch: f, files: files(), ...noSleep });
  const tags = Array.from({ length: 31 }, (_, i) => `t${i}`);
  await assert.rejects(run(pub, { platform: 'instagram', options: {} }, { ...POST_BASE, tags }, { id: 1, externalId: 'IG', variant: 'facebook' }), (e) => e.code === 'VALIDATION' && /HASHTAGS_TOO_MANY/.test(e.message));
  await assert.rejects(run(pub, { platform: 'instagram', options: {} }, { ...POST_BASE, caption: 'x'.repeat(2300) }, { id: 1, externalId: 'IG', variant: 'facebook' }), (e) => e.code === 'VALIDATION');
  assert.strictEqual(f.calls.length, 0);
  assert.deepStrictEqual([graphError(400, { code: 190 }).auth, graphError(400, { code: 4 }).retryable, graphError(403, { code: 200, message: 'x' }).code, graphError(500, {}).retryable, graphError(400, { code: 100, message: 'bad' }).code], [true, true, 'FORBIDDEN', true, 'REJECTED']);
});

// ---- TikTok -------------------------------------------------------------------------------------------------

const CREATOR = { privacy_level_options: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'], comment_disabled: false, duet_disabled: true, stitch_disabled: false, max_video_post_duration_sec: 600 };
const TT_OPTIONS = { musicConsent: true, allowComment: true, allowDuet: false, allowStitch: true };
function ttFetch({ creator = CREATOR, status = ['PROCESSING_UPLOAD', 'PUBLISH_COMPLETE'], publicId = ['7001'], put = () => res(201, {}), query } = {}) {
  let i = 0;
  return script([
    [POST('/v2/post/publish/creator_info/query/'), res(200, { data: creator, error: { code: 'ok' } })],
    [POST('/v2/post/publish/video/init/'), res(200, { data: { publish_id: 'P1', upload_url: 'https://upload.tiktokapis.com/u?x=1' }, error: { code: 'ok' } })],
    [PUT('upload.tiktokapis.com'), put],
    [POST('/v2/post/publish/status/fetch/'), () => { const s = status[Math.min(i, status.length - 1)]; i += 1; return res(200, { data: s === 'FAILED' ? { status: s, fail_reason: 'file_format_check_failed' } : { status: s, publicaly_available_post_id: s === 'PUBLISH_COMPLETE' ? publicId : undefined }, error: { code: 'ok' } }); }],
    [POST('/v2/video/query/'), query || res(200, { data: { videos: [{ id: '7001', share_url: 'https://www.tiktok.com/@ali/video/7001?share' }] }, error: { code: 'ok' } })]
  ]);
}
const TT_TARGET = (o = {}) => ({ platform: 'tiktok', privacy: 'PUBLIC_TO_EVERYONE', options: { ...TT_OPTIONS, ...o } });

test('TikTok: creator info first, options checked against it, post_info flags, one-piece upload, status polling, share link', async () => {
  const f = ttFetch();
  const pub = createTikTokPublisher({ fetch: f, files: files(3 * MB), ...noSleep });
  const r = await run(pub, TT_TARGET({ commercialContent: true, yourBrand: true, aiGenerated: true }), { ...POST_BASE, coverFrameMs: 2500 }, { id: 5, handle: '@ali' });
  assert.deepStrictEqual([r.externalId, r.permalink], ['7001', 'https://www.tiktok.com/@ali/video/7001?share']);
  assert.deepStrictEqual(f.calls.map((c) => new URL(c.url).pathname), ['/v2/post/publish/creator_info/query/', '/v2/post/publish/video/init/', '/u', '/v2/post/publish/status/fetch/', '/v2/post/publish/status/fetch/', '/v2/video/query/']);
  const init = JSON.parse(f.calls[1].init.body);
  assert.deepStrictEqual(init.source_info, { source: 'FILE_UPLOAD', video_size: 3 * MB, chunk_size: 3 * MB, total_chunk_count: 1 });
  assert.deepStrictEqual(init.post_info, {
    title: 'Hello world #one #two', privacy_level: 'PUBLIC_TO_EVERYONE', disable_comment: false, disable_duet: true, disable_stitch: false,
    video_cover_timestamp_ms: 2500, brand_content_toggle: false, brand_organic_toggle: true, is_aigc: true
  });
  assert.strictEqual(f.calls[0].init.headers.authorization, 'Bearer TOKEN');
  const put = f.calls[2].init;
  assert.deepStrictEqual([put.headers['content-range'], put.headers['content-length'], put.headers['content-type']], [`bytes 0-${3 * MB - 1}/${3 * MB}`, String(3 * MB), 'video/mp4']);
  assert.ok(f.calls[5].url.includes('fields=id,share_url'));
});

test('TikTok: a choice the creator does not offer, or has switched off, stops the post before anything is uploaded', async () => {
  const mk = (creator) => ttFetch({ creator });
  const pub = (f) => createTikTokPublisher({ fetch: f, files: files(MB), ...noSleep });
  let f = mk({ ...CREATOR, privacy_level_options: ['SELF_ONLY'] });
  await assert.rejects(run(pub(f), TT_TARGET(), POST_BASE, { id: 5 }), (e) => e.code === 'TIKTOK_PRIVACY_MISMATCH');
  assert.strictEqual(f.calls.length, 1, 'only creator_info was called');
  f = mk({ ...CREATOR, comment_disabled: true });
  await assert.rejects(run(pub(f), TT_TARGET(), POST_BASE, { id: 5 }), (e) => e.code === 'TIKTOK_OPTION_DISABLED');
  f = mk(CREATOR);
  await assert.rejects(run(pub(f), TT_TARGET({ allowDuet: true }), POST_BASE, { id: 5 }), (e) => e.code === 'TIKTOK_OPTION_DISABLED', 'duet allowed by the person but off in the account');
  f = mk(CREATOR);
  await assert.rejects(run(pub(f), TT_TARGET(), { ...POST_BASE, durationSec: 700 }, { id: 5 }), (e) => e.code === 'TIKTOK_TOO_LONG');
  // switched off in the account and not asked for: fine, and the flag is sent as disabled
  f = ttFetch({ creator: { ...CREATOR, comment_disabled: true } });
  await run(pub(f), TT_TARGET({ allowComment: false }), POST_BASE, { id: 5, handle: 'ali' });
  assert.strictEqual(JSON.parse(f.calls[1].init.body).post_info.disable_comment, true);
});

test('TikTok: chunk plan follows the transfer guide; chunks go in order with the right Content-Range', async () => {
  assert.deepStrictEqual(chunkPlan(4 * MB), { chunkSize: 4 * MB, count: 1 });
  assert.deepStrictEqual(chunkPlan(64 * MB), { chunkSize: 64 * MB, count: 1 });
  const big = 150 * MB + 123;
  const plan = chunkPlan(big);
  assert.deepStrictEqual(plan, { chunkSize: 32 * MB, count: 4 }, 'floor(size / chunk); the last chunk takes the remainder');
  assert.ok(big - plan.chunkSize * (plan.count - 1) <= 128 * MB, 'last chunk within 128 MB');
  assert.ok(plan.chunkSize >= 5 * MB && plan.chunkSize <= 64 * MB);
  assert.ok(chunkPlan(4 * 1024 * MB).count <= 1000);
  const codes = [206, 206, 206, 201];
  const f = ttFetch({ put: () => res(codes.shift(), {}) });
  const pub = createTikTokPublisher({ fetch: f, files: { size: async () => big, read: async (p, s, len) => ({ length: len }) }, ...noSleep });
  await run(pub, TT_TARGET(), POST_BASE, { id: 5, handle: 'ali' });
  const ranges = f.calls.filter((c) => c.init.method === 'PUT').map((c) => c.init.headers['content-range']);
  assert.deepStrictEqual(ranges, [`bytes 0-${32 * MB - 1}/${big}`, `bytes ${32 * MB}-${64 * MB - 1}/${big}`, `bytes ${64 * MB}-${96 * MB - 1}/${big}`, `bytes ${96 * MB}-${big - 1}/${big}`]);
  const init = JSON.parse(f.calls[1].init.body);
  assert.deepStrictEqual([init.source_info.chunk_size, init.source_info.total_chunk_count], [32 * MB, 4]);
});

test('TikTok: chunk retries on 5xx, an expired upload address restarts, FAILED status explains itself, private posts have no public id', async () => {
  let n = 0;
  let f = ttFetch({ put: () => res(n++ === 0 ? 503 : 201, {}) });
  await run(createTikTokPublisher({ fetch: f, files: files(MB), ...noSleep }), TT_TARGET(), POST_BASE, { id: 5, handle: 'ali' });
  assert.strictEqual(f.calls.filter((c) => c.init.method === 'PUT').length, 2);
  f = ttFetch({ put: () => res(403, {}) });
  await assert.rejects(run(createTikTokPublisher({ fetch: f, files: files(MB), ...noSleep }), TT_TARGET(), POST_BASE, { id: 5 }), (e) => e.code === 'SESSION_EXPIRED' && e.retryable);
  f = ttFetch({ status: ['FAILED'] });
  await assert.rejects(run(createTikTokPublisher({ fetch: f, files: files(MB), ...noSleep }), TT_TARGET(), POST_BASE, { id: 5 }), (e) => e.code === 'MEDIA_FAILED' && /file_format_check_failed/.test(e.message) && !e.retryable);
  f = ttFetch({ publicId: [] });
  const r = await run(createTikTokPublisher({ fetch: f, files: files(MB), ...noSleep }), TT_TARGET({}), POST_BASE, { id: 5, handle: 'ali' });
  assert.deepStrictEqual([r.externalId, r.permalink, r.warnings], ['publish:P1', null, ['NO_PUBLIC_ID']]);
});

test('TikTok: API errors map to stable codes (daily limit, unaudited, token, rate limit); 6 init calls a minute are never exceeded', async () => {
  const bad = (code, status = 200) => script([[POST('/creator_info/'), res(status, { data: {}, error: { code, message: 'm' } })]]);
  const t = (f) => run(createTikTokPublisher({ fetch: f, files: files(MB), ...noSleep }), TT_TARGET(), POST_BASE, { id: 5 });
  await assert.rejects(t(bad('spam_risk_too_many_posts')), (e) => e.code === 'TIKTOK_DAILY_LIMIT' && !e.retryable);
  await assert.rejects(t(bad('access_token_invalid', 401)), (e) => e.code === 'AUTH' && e.auth);
  await assert.rejects(t(bad('rate_limit_exceeded', 429)), (e) => e.code === 'RATE_LIMITED' && e.retryable);
  const unaud = script([
    [POST('/creator_info/'), res(200, { data: CREATOR, error: { code: 'ok' } })],
    [POST('/video/init/'), res(403, { error: { code: 'unaudited_client_can_only_post_to_private_accounts', message: 'x' } })]
  ]);
  await assert.rejects(t(unaud), (e) => e.code === 'TIKTOK_UNAUDITED' && !e.retryable);
  let now = T0; const slept = [];
  const gate = createGate({ max: 6, perMs: 60000, now: () => now, sleep: async (ms) => { slept.push(ms); now += ms; } });
  for (let i = 0; i < 7; i += 1) await gate('a');
  assert.strictEqual(slept.length, 1, 'the 7th call waits for the window');
  assert.ok(slept[0] >= 59000 && slept[0] <= 61000);
  await gate('other');
  assert.strictEqual(slept.length, 1, 'another account has its own window');
});

// ---- LinkedIn -------------------------------------------------------------------------------------------------

test('LinkedIn: initializeUpload, 4 MB parts with ETags, finalize in order, wait for AVAILABLE, post with the video id', async () => {
  const size = 9 * MB;
  let polled = 0;
  const f = script([
    [POST('/rest/videos?action=initializeUpload'), res(200, { value: { video: 'urn:li:video:V1', uploadToken: 'TOK', uploadInstructions: [
      { firstByte: 0, lastByte: 4194303, uploadUrl: 'https://www.linkedin.com/dms-uploads/V1/p0' },
      { firstByte: 4194304, lastByte: 8388607, uploadUrl: 'https://www.linkedin.com/dms-uploads/V1/p1' },
      { firstByte: 8388608, lastByte: size - 1, uploadUrl: 'https://www.linkedin.com/dms-uploads/V1/p2' }] } })],
    [PUT('/dms-uploads/V1/p0'), res(200, {}, { etag: '"e0"' })], [PUT('/dms-uploads/V1/p1'), res(200, {}, { etag: 'e1' })], [PUT('/dms-uploads/V1/p2'), res(200, {}, { etag: 'e2' })],
    [POST('/rest/videos?action=finalizeUpload'), res(200, {})],
    [GET('/rest/videos/urn%3Ali%3Avideo%3AV1'), () => { polled += 1; return res(200, { status: polled < 2 ? 'PROCESSING' : 'AVAILABLE' }); }],
    [POST('/rest/posts'), res(201, {}, { 'x-restli-id': 'urn:li:share:555' })]
  ]);
  const pub = createLinkedInPublisher({ fetch: f, files: { size: async () => size, read: async (p, s, len) => ({ length: len }) }, ...noSleep });
  const r = await run(pub, { platform: 'linkedin', title: 'Vid title', privacy: 'CONNECTIONS', options: {} }, POST_BASE, { id: 8, externalId: 'abc123' });
  assert.deepStrictEqual([r.externalId, r.permalink], ['urn:li:share:555', 'https://www.linkedin.com/feed/update/urn:li:share:555/']);
  const init = f.calls[0].init;
  assert.deepStrictEqual(JSON.parse(init.body), { initializeUploadRequest: { owner: 'urn:li:person:abc123', fileSizeBytes: size, uploadCaptions: false, uploadThumbnail: false } });
  assert.deepStrictEqual([init.headers['linkedin-version'], init.headers['x-restli-protocol-version'], init.headers.authorization], [LINKEDIN_VERSION, '2.0.0', 'Bearer TOKEN']);
  assert.strictEqual(LINKEDIN_VERSION, '202611');
  const puts = f.calls.filter((c) => c.init.method === 'PUT').map((c) => c.init.headers['content-length']);
  assert.deepStrictEqual(puts, [String(4 * MB), String(4 * MB), String(size - 8 * MB)]);
  assert.deepStrictEqual(JSON.parse(f.calls.find((c) => c.url.includes('finalizeUpload')).init.body), { finalizeUploadRequest: { video: 'urn:li:video:V1', uploadToken: 'TOK', uploadedPartIds: ['e0', 'e1', 'e2'] } });
  const post = JSON.parse(f.calls[f.calls.length - 1].init.body);
  assert.deepStrictEqual(post, {
    author: 'urn:li:person:abc123', commentary: 'Hello world\n\n#one #two', visibility: 'CONNECTIONS',
    distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
    content: { media: { id: 'urn:li:video:V1', title: 'Vid title' } }, lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false
  });
});

test('LinkedIn: a Company Page posts as the organization (always public); failures map to stable codes', async () => {
  assert.strictEqual(ownerUrn({ externalId: 'org:2414183' }), 'urn:li:organization:2414183');
  assert.strictEqual(ownerUrn({ externalId: 'xyz' }), 'urn:li:person:xyz');
  const ok = () => script([
    [POST('action=initializeUpload'), res(200, { value: { video: 'urn:li:video:V', uploadToken: '', uploadInstructions: [{ firstByte: 0, lastByte: 99999, uploadUrl: 'https://www.linkedin.com/dms-uploads/V/p' }] } })],
    [PUT('/dms-uploads/V/p'), res(200, {}, { etag: 'e' })], [POST('action=finalizeUpload'), res(200, {})],
    [GET('/rest/videos/'), res(200, { status: 'AVAILABLE' })], [POST('/rest/posts'), res(201, {}, { 'x-restli-id': 'urn:li:ugcPost:9' })]
  ]);
  const f = ok();
  await run(createLinkedInPublisher({ fetch: f, files: files(100000), ...noSleep }), { platform: 'linkedin', privacy: 'CONNECTIONS', options: {} }, POST_BASE, { id: 8, externalId: 'org:77' });
  const body = JSON.parse(f.calls[f.calls.length - 1].init.body);
  assert.deepStrictEqual([body.author, body.visibility], ['urn:li:organization:77', 'PUBLIC']);
  const failed = script([[POST('action=initializeUpload'), res(401, { message: 'x' })]]);
  await assert.rejects(run(createLinkedInPublisher({ fetch: failed, files: files(100000), ...noSleep }), { platform: 'linkedin', privacy: 'PUBLIC', options: {} }, POST_BASE, { id: 8, externalId: 'a' }), (e) => e.code === 'AUTH' && e.auth);
  const proc = ok(); const orig = proc.calls;
  const bad = script([...[
    [POST('action=initializeUpload'), res(200, { value: { video: 'urn:li:video:V', uploadToken: '', uploadInstructions: [{ firstByte: 0, lastByte: 99999, uploadUrl: 'https://www.linkedin.com/dms-uploads/V/p' }] } })],
    [PUT('/dms-uploads/V/p'), res(200, {}, { etag: 'e' })], [POST('action=finalizeUpload'), res(200, {})],
    [GET('/rest/videos/'), res(200, { status: 'PROCESSING_FAILED', processingFailureReason: 'BAD_CODEC' })]]]);
  void orig;
  await assert.rejects(run(createLinkedInPublisher({ fetch: bad, files: files(100000), ...noSleep }), { platform: 'linkedin', privacy: 'PUBLIC', options: {} }, POST_BASE, { id: 8, externalId: 'a' }), (e) => e.code === 'MEDIA_FAILED' && /BAD_CODEC/.test(e.message));
  await assert.rejects(run(createLinkedInPublisher({ fetch: ok(), files: files(1000), ...noSleep }), { platform: 'linkedin', privacy: 'PUBLIC', options: {} }, POST_BASE, { id: 8, externalId: 'a' }), (e) => e.code === 'VALIDATION', 'under 75 KB');
  await assert.rejects(run(createLinkedInPublisher({ fetch: ok(), files: files(100000), ...noSleep }), { platform: 'linkedin', privacy: 'PUBLIC', options: {} }, { ...POST_BASE, caption: 'x'.repeat(3100) }, { id: 8, externalId: 'a' }), (e) => e.code === 'VALIDATION');
});

// ---- temporary media client ---------------------------------------------------------------------------------------

test('media host client: install headers, owner headers and base address, upload then delete, server errors', async () => {
  const f = script([
    [POST('/v1/social/media'), res(201, { id: 'ID1', url: 'https://api.test/v1/social/media/ID1' })],
    [(u, i) => i.method === 'DELETE', res(200, { deleted: true })]
  ]);
  const install = createMediaHost({ fetch: f, who: async () => ({ fields: { tenantId: 't1', installId: 'i1', installSecret: 's1' } }), baseUrl: () => 'https://api.softglaze.test/', files: files() });
  const up = await install.upload({ filePath: 'v.mp4', size: 123 });
  assert.deepStrictEqual(up, { id: 'ID1', url: 'https://api.test/v1/social/media/ID1' });
  const call = f.calls[0];
  assert.strictEqual(call.url, 'https://api.softglaze.test/v1/social/media');
  assert.deepStrictEqual([call.init.headers['x-sg-tenant'], call.init.headers['x-sg-install'], call.init.headers['x-sg-secret'], call.init.headers['content-length'], call.init.duplex], ['t1', 'i1', 's1', '123', 'half']);
  await install.remove('ID1');
  assert.strictEqual(f.calls[1].url, 'https://api.softglaze.test/v1/social/media/ID1');
  assert.strictEqual(f.calls[1].init.headers['x-sg-secret'], 's1');
  const cert = { v: 1, machineId: 'm'.repeat(20), issuedAt: 'now', note: '', sig: 'S' };
  const h = identityHeaders({ fields: { ownerCert: cert, machineHash: 'm'.repeat(20) } });
  assert.deepStrictEqual(JSON.parse(Buffer.from(h['x-sg-owner-cert'], 'base64url').toString()), cert);
  assert.strictEqual(h['x-sg-machine'], 'm'.repeat(20));
  const g = script([[POST('/v1/social/media'), res(201, { id: 'O', url: 'https://owner.test/v1/social/media/O' })]]);
  await createMediaHost({ fetch: g, who: async () => ({ fields: { ownerCert: cert, machineHash: 'm'.repeat(20) }, opts: { baseUrl: 'https://owner.test' } }), baseUrl: () => '', files: files() }).upload({ filePath: 'v.mp4', size: 1 });
  assert.strictEqual(g.calls[0].url, 'https://owner.test/v1/social/media');
  assert.ok(g.calls[0].init.headers['x-sg-owner-cert'] && !g.calls[0].init.headers['x-sg-secret']);
  const mk = (status, body) => createMediaHost({ fetch: script([[POST('/media'), res(status, body)]]), who: async () => ({ fields: {} }), baseUrl: () => 'https://x.test', files: files() });
  await assert.rejects(mk(413, { error: 'too_large' }).upload({ filePath: 'v', size: 1 }), (e) => e.code === 'VALIDATION');
  await assert.rejects(mk(429, { error: 'too_many_files' }).upload({ filePath: 'v', size: 1 }), (e) => e.retryable);
  await assert.rejects(mk(503, {}).upload({ filePath: 'v', size: 1 }), (e) => e.code === 'SERVER' && e.retryable);
  await assert.rejects(mk(201, { id: 'x', url: 'http://insecure' }).upload({ filePath: 'v', size: 1 }), (e) => e.code === 'REJECTED');
});

// ---- stats ----------------------------------------------------------------------------------------------------------

const ok = (m) => (r) => assert.deepStrictEqual(r, m);

test('stats: YouTube batches 50 ids, X reads public_metrics, TikTok video.query, a missing item is GONE', async () => {
  const ids = Array.from({ length: 60 }, (_, i) => `v${i}`);
  const f = script([[GET('/youtube/v3/videos'), (url) => res(200, { items: new URL(url).searchParams.get('id').split(',').filter((x) => x !== 'v3').map((id) => ({ id, statistics: { viewCount: '10', likeCount: '2', commentCount: '1' } })) })]]);
  const out = await readStats('youtube', { fetch: f, token: 't', ids });
  assert.strictEqual(f.calls.length, 2);
  assert.strictEqual(new URL(f.calls[0].url).searchParams.get('id').split(',').length, 50);
  ok({ views: 10, likes: 2, comments: 1, shares: null, saves: null, reach: null })(out.get('v0'));
  assert.ok(out.get('v3') instanceof StatsError && out.get('v3').code === 'GONE');
  const x = await readStats('x', { fetch: script([[GET('/2/tweets/900'), res(200, { data: { public_metrics: { impression_count: 500, like_count: 20, reply_count: 3, retweet_count: 4, quote_count: 1, bookmark_count: 7 } } })]]), token: 't', ids: ['900'] });
  ok({ views: 500, likes: 20, comments: 3, shares: 5, saves: 7, reach: null })(x.get('900'));
  const f402 = await readStats('x', { fetch: script([[has('/2/tweets/'), res(402, {})]]), token: 't', ids: ['1'] });
  assert.strictEqual(f402.get('1').code, 'NOT_AVAILABLE');
  const tf = script([[POST('/v2/video/query/'), res(200, { data: { videos: [{ id: '7001', view_count: 90, like_count: 9, comment_count: 2, share_count: 1 }] }, error: { code: 'ok' } })]]);
  const tt = await readStats('tiktok', { fetch: tf, token: 't', ids: ['7001', '7002', 'publish:P9'] });
  ok({ views: 90, likes: 9, comments: 2, shares: 1, saves: null, reach: null })(tt.get('7001'));
  assert.strictEqual(tt.get('7002').code, 'GONE');
  assert.strictEqual(tt.get('publish:P9').code, 'NOT_AVAILABLE');
  assert.deepStrictEqual(JSON.parse(tf.calls[0].init.body), { filters: { video_ids: ['7001', '7002'] } });
  await assert.rejects(readStats('tiktok', { fetch: script([[POST('/v2/video/query/'), res(401, { error: { code: 'scope_not_authorized' } })]]), token: 't', ids: ['1'] }), (e) => e.code === 'NOT_AVAILABLE');
  await assert.rejects(readStats('youtube', { fetch: script([[GET('/videos'), res(401, {})]]), token: 't', ids: ['a'] }), (e) => e.code === 'AUTH');
});

test('stats: Instagram insights use the current metric names and fall back to counters; LinkedIn says not available without the permission', async () => {
  const f = script([[GET('/M1/insights'), res(200, { data: [
    { name: 'views', values: [{ value: 1200 }] }, { name: 'reach', values: [{ value: 900 }] }, { name: 'likes', values: [{ value: 80 }] },
    { name: 'comments', values: [{ value: 5 }] }, { name: 'shares', values: [{ value: 3 }] }, { name: 'saved', values: [{ value: 11 }] }] })]]);
  const r = await readStats('instagram', { fetch: f, token: 't', ids: ['M1'], account: { variant: 'facebook' } });
  ok({ views: 1200, likes: 80, comments: 5, shares: 3, saves: 11, reach: 900 })(r.get('M1'));
  const q = new URL(f.calls[0].url);
  assert.strictEqual(q.searchParams.get('metric'), 'views,reach,likes,comments,shares,saved');
  assert.ok(!/impressions|plays/.test(q.search), 'deprecated metric names are not requested');
  // Facebook Login: the totals (Facebook cross-posts and boosts included) win when they are higher
  const tot = script([[GET('/M3/insights'), res(200, { data: [{ name: 'views', values: [{ value: 100 }] }, { name: 'likes', values: [{ value: 9 }] }, { name: 'comments', values: [{ value: 2 }] }] })],
    [GET('/M3?'), res(200, { total_views_count: 150, total_like_count: 8 })]]);
  ok({ views: 150, likes: 9, comments: 2, shares: null, saves: null, reach: null })((await readStats('instagram', { fetch: tot, token: 't', ids: ['M3'], account: { variant: 'facebook' } })).get('M3'));
  assert.strictEqual(new URL(tot.calls[1].url).searchParams.get('fields'), 'total_views_count,total_like_count,total_comments_count');
  const fb = script([[GET('/M2/insights'), res(400, { error: { code: 100, message: 'unknown' } })], [GET('/M2?'), res(200, { like_count: 4, comments_count: 1 })]]);
  ok({ views: null, likes: 4, comments: 1, shares: null, saves: null, reach: null })((await readStats('instagram', { fetch: fb, token: 't', ids: ['M2'], account: { variant: 'instagram' } })).get('M2'));
  assert.ok(fb.calls[0].url.startsWith('https://graph.instagram.com/'));
  const li = await readStats('linkedin', { fetch: script([]), token: 't', ids: ['urn:li:share:1'], account: { scopes: ['openid', 'profile', 'w_member_social'], externalId: 'a' } });
  assert.strictEqual(li.get('urn:li:share:1').code, 'NOT_AVAILABLE');
  const an = script([[has('memberCreatorPostAnalytics'), (url) => res(200, { elements: [{ count: new URL(url.replace('(', '%28').replace(')', '%29')).searchParams.get('queryType') === 'IMPRESSION' ? 700 : 5 }] })]]);
  const li2 = await readStats('linkedin', { fetch: an, token: 't', ids: ['urn:li:share:1'], account: { scopes: ['r_member_postAnalytics'], externalId: 'a' } });
  assert.strictEqual(li2.get('urn:li:share:1').views, 700);
  const sa = script([[has('/rest/socialActions/'), res(200, { likesSummary: { totalLikes: 12 }, commentsSummary: { aggregatedTotalComments: 3 } })]]);
  const li3 = await readStats('linkedin', { fetch: sa, token: 't', ids: ['urn:li:ugcPost:5'], account: { scopes: ['r_organization_social'], externalId: 'org:1' } });
  assert.deepStrictEqual([li3.get('urn:li:ugcPost:5').likes, li3.get('urn:li:ugcPost:5').comments], [12, 3]);
});

// ---- edit after publishing ---------------------------------------------------------------------------------------------

const YT_ACCOUNT = { id: 1, platform: 'youtube', scopes: ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.force-ssl'] };
test('edit: YouTube reads the snippet first and sends it back whole (videos.update clears what is left out), then thumbnails.set', async () => {
  const f = script([
    [GET('/youtube/v3/videos?'), res(200, { items: [{ id: 'yt1', snippet: { title: 'Old', description: 'Old desc', tags: ['a', 'b'], categoryId: '22', defaultLanguage: 'en' } }] })],
    [PUT('/youtube/v3/videos?part=snippet'), res(200, {})],
    [POST('thumbnails/set'), res(200, {})]
  ]);
  const ed = createEditor({ fetch: f, files: { size: async () => 100, read: async () => Buffer.alloc(100) } });
  const r = await ed.edit({ target: { platform: 'youtube', externalId: 'yt1' }, post: POST_BASE, account: YT_ACCOUNT, patch: { title: 'New title', tags: 'x, y', coverPath: 'c.png' }, getAccessToken: async () => 'T' });
  assert.deepStrictEqual(r.updated, ['title', 'tags', 'cover']);
  assert.deepStrictEqual(JSON.parse(f.calls[1].init.body), { id: 'yt1', snippet: { title: 'New title', description: 'Old desc', tags: ['x', 'y'], categoryId: '22', defaultLanguage: 'en' } });
  assert.ok(f.calls[2].url.includes('videoId=yt1') && f.calls[2].init.headers['content-type'] === 'image/png');
  // without the permission only the thumbnail can change, and the person is told why
  assert.deepStrictEqual(capabilities('youtube', { scopes: ['https://www.googleapis.com/auth/youtube.upload'] }), { fields: ['cover'], reconnect: true });
  await assert.rejects(createEditor({ fetch: script([]) }).edit({ target: { platform: 'youtube', externalId: 'a' }, post: POST_BASE, account: { id: 1, scopes: ['https://www.googleapis.com/auth/youtube.upload'] }, patch: { title: 'x' }, getAccessToken: async () => 'T' }), (e) => e.code === 'FIELD_NOT_EDITABLE');
  await assert.rejects(createEditor({ fetch: script([[GET('/videos'), res(200, { items: [{ id: 'yt1', snippet: { title: 'a', categoryId: '1' } }] })]]) }).edit({ target: { platform: 'youtube', externalId: 'yt1' }, post: POST_BASE, account: YT_ACCOUNT, patch: { title: '' }, getAccessToken: async () => 'T' }), (e) => e.code === 'VALIDATION');
});

test('edit: LinkedIn partial update of commentary; Instagram, TikTok and X are refused with their own reason', async () => {
  const f = script([[POST('/rest/posts/urn%3Ali%3Ashare%3A5'), res(204, undefined)]]);
  const ed = createEditor({ fetch: f });
  const r = await ed.edit({ target: { platform: 'linkedin', externalId: 'urn:li:share:5' }, post: POST_BASE, account: { id: 2, platform: 'linkedin' }, patch: { caption: 'Updated text' }, getAccessToken: async () => 'T' });
  assert.deepStrictEqual(r.updated, ['caption']);
  const c = f.calls[0].init;
  assert.deepStrictEqual(JSON.parse(c.body), { patch: { $set: { commentary: 'Updated text' } } });
  assert.deepStrictEqual([c.headers['x-restli-method'], c.headers['linkedin-version']], ['PARTIAL_UPDATE', '202611']);
  for (const [platform, code] of [['instagram', 'INSTAGRAM_NO_EDIT'], ['tiktok', 'TIKTOK_NO_EDIT'], ['x', 'X_NO_EDIT']]) {
    await assert.rejects(ed.edit({ target: { platform, externalId: '1' }, post: POST_BASE, account: { id: 1, platform }, patch: { caption: 'x' }, getAccessToken: async () => 'T' }), (e) => e.code === code, platform);
    assert.deepStrictEqual(capabilities(platform, {}).fields, []);
  }
  await assert.rejects(ed.edit({ target: { platform: 'linkedin', externalId: 'urn:li:share:5' }, post: POST_BASE, account: { id: 2 }, patch: { title: 'no' }, getAccessToken: async () => 'T' }), (e) => e.code === 'FIELD_NOT_EDITABLE');
});

// ---- links and labels ----------------------------------------------------------------------------------------------

test('links: public permalinks per platform, the label, the labelled list and a spreadsheet-safe CSV', () => {
  const p = links.permalinkFor;
  assert.strictEqual(p('youtube', { externalId: 'abc' }), 'https://youtu.be/abc');
  assert.strictEqual(p('x', { externalId: '99', handle: '@ali' }), 'https://x.com/ali/status/99');
  assert.strictEqual(p('x', { externalId: '99' }), 'https://x.com/i/status/99');
  assert.strictEqual(p('linkedin', { externalId: 'urn:li:share:7' }), 'https://www.linkedin.com/feed/update/urn:li:share:7/');
  assert.strictEqual(p('instagram', { externalId: '17', permalink: 'https://www.instagram.com/reel/q/' }), 'https://www.instagram.com/reel/q/');
  assert.strictEqual(p('instagram', { externalId: '17' }), null, 'cannot be built from the id');
  assert.strictEqual(p('tiktok', { externalId: '700', permalink: 'https://www.tiktok.com/@a/video/700?x=1' }), 'https://www.tiktok.com/@a/video/700?x=1');
  assert.strictEqual(p('tiktok', { externalId: '700', handle: 'ali' }), 'https://www.tiktok.com/@ali/video/700');
  assert.strictEqual(p('tiktok', { externalId: 'publish:P1', handle: 'ali' }), null);
  assert.strictEqual(p('youtube', { externalId: 'a', permalink: 'javascript:alert(1)' }), 'https://youtu.be/a', 'only https permalinks are trusted');
  const when = new Date(2026, 11, 15, 14, 5).toISOString();
  const label = links.labelFor({ platform: 'tiktok', handle: '@ali', caption: 'First words of the caption that is much longer than thirty characters', when }, { locale: 'en' });
  assert.strictEqual(label, "TikTok · @ali · 'First words of the caption tha…' · 15 Dec 14:05");
  assert.strictEqual(links.labelFor({ platform: 'x', handle: 'bo', caption: '', title: 'Short', when: null }), "X · @bo · 'Short'");
  assert.strictEqual(links.labelledList([{ label: 'A', link: 'https://a' }, { label: 'B', link: null }, { label: 'C', link: 'https://c' }]), 'A\nhttps://a\n\nC\nhttps://c');
  const csv = links.toCsv([{ person: 'Ali, B', platform: 'x', handle: 'bo', publishedAt: '2026-12-15T09:05:00Z', caption: '=HYPERLINK("http://evil")', link: 'https://x.com/bo/status/1', views: 5, likes: null, comments: 0, shares: 1 }]);
  const lines = csv.split('\r\n');
  assert.strictEqual(lines[0], 'person,platform,account,published,caption,link,views,likes,comments,shares');
  assert.ok(lines[1].startsWith('"Ali, B",X,bo,'));
  assert.ok(lines[1].includes('"\'=HYPERLINK(""http://evil"")"'), 'a formula is neutralised');
});

// ---- library service ---------------------------------------------------------------------------------------------------

function libStore() {
  const targets = [
    { id: 1, postId: 1, platform: 'youtube', socialAccountId: 10, status: 'published', externalId: 'yt1', permalink: 'https://www.youtube.com/watch?v=yt1', publishedAt: new Date(T0 - 3600e3), title: null, caption: null, post: { id: 1, profileId: 7, title: 'Hello', caption: 'Hello caption', coverPath: null, videoPath: 'v.mp4' } },
    { id: 2, postId: 1, platform: 'x', socialAccountId: 11, status: 'published', externalId: '900', permalink: null, publishedAt: new Date(T0 - 7200e3), title: null, caption: 'x caption', post: { id: 1, profileId: 7, title: 'Hello', caption: 'Hello caption', coverPath: 'c.png', videoPath: 'v.mp4' } },
    { id: 3, postId: 2, platform: 'instagram', socialAccountId: 12, status: 'published', externalId: '17', permalink: 'https://www.instagram.com/reel/q/', publishedAt: new Date(T0 - 100e3), title: null, caption: null, post: { id: 2, profileId: 8, title: '', caption: 'Reel caption', coverPath: null, videoPath: 'w.mp4' } }
  ];
  const snaps = [];
  return {
    targets, snaps,
    async listPublished({ profileId = null, platform = null } = {}) { return targets.filter((t) => (profileId == null || t.post.profileId === profileId) && (!platform || t.platform === platform)).sort((a, b) => b.publishedAt - a.publishedAt); },
    async getTargetWithPost(id) { return targets.find((t) => t.id === Number(id)) || null; },
    async saveStats(id, n, at) { const t = targets.find((x) => x.id === id); Object.assign(t, { statViews: n.views, statLikes: n.likes, statComments: n.comments, statShares: n.shares, statSaves: n.saves, statReach: n.reach, statsAt: new Date(at), statsError: null }); snaps.push({ targetId: id, capturedAt: new Date(at), ...n }); return true; },
    async saveStatsError(id, code, at) { Object.assign(targets.find((x) => x.id === id), { statsError: code, statsAt: new Date(at) }); },
    async statHistory({ targetIds, from }) { return snaps.filter((s) => (!targetIds || targetIds.includes(s.targetId)) && s.capturedAt.getTime() >= from).sort((a, b) => a.capturedAt - b.capturedAt); },
    async pruneStats() { return 0; },
    async updateTarget(id, d) { Object.assign(targets.find((x) => x.id === id), d); }
  };
}
function makeLibrary(over = {}) {
  const store = over.store || libStore();
  const settings = (() => { let v = null; return { read: async () => v, write: async (k, x) => { v = x; } }; })();
  const accounts = [
    { id: 10, platform: 'youtube', handle: '@yt', status: 'connected', scopes: [] },
    { id: 11, platform: 'x', handle: '@ali_x', status: 'connected' },
    { id: 12, platform: 'instagram', handle: '@ali_ig', status: 'connected', variant: 'facebook' }
  ];
  const f = over.fetch || script([
    [GET('/youtube/v3/videos'), res(200, { items: [{ id: 'yt1', statistics: { viewCount: '100', likeCount: '10', commentCount: '2' } }] })],
    [GET('/2/tweets/900'), res(200, { data: { public_metrics: { impression_count: 40, like_count: 4, reply_count: 1, retweet_count: 0, quote_count: 0, bookmark_count: 0 } } })],
    [GET('/17/insights'), res(200, { data: [{ name: 'views', values: [{ value: 7 }] }, { name: 'likes', values: [{ value: 1 }] }] })]
  ]);
  let clock = T0;
  const lib = createLibraryService({
    store, fetch: f, settings, now: () => clock, sleep: async () => {},
    listAccounts: async () => accounts, profileTitles: async () => new Map([[7, 'Ali'], [8, 'Bo']]),
    getAccessToken: async () => 'T', editor: over.editor || { edit: async () => ({ updated: ['title'] }) }, mediaUrl: (p) => `sgmedia://local/${p}`
  });
  return { lib, store, f, accounts, tick: (ms) => { clock += ms; }, settings };
}

test('library: list gives link, label, thumbnail, person and edit capabilities per published target', async () => {
  const { lib } = makeLibrary();
  const rows = await lib.list({ locale: 'en' });
  assert.deepStrictEqual(rows.map((r) => r.targetId), [3, 1, 2]);
  const yt = rows.find((r) => r.platform === 'youtube');
  assert.deepStrictEqual([yt.link, yt.person, yt.thumb, yt.thumbIsImage, yt.stats.any], ['https://www.youtube.com/watch?v=yt1', 'Ali', 'sgmedia://local/v.mp4', false, false]);
  assert.match(yt.label, /^YouTube · @yt · 'Hello caption' · 15 Dec \d\d:\d\d$/);
  const x = rows.find((r) => r.platform === 'x');
  assert.deepStrictEqual([x.link, x.thumb, x.thumbIsImage, x.edit.fields], ['https://x.com/ali_x/status/900', 'sgmedia://local/c.png', true, []]);
  assert.strictEqual(rows.find((r) => r.platform === 'instagram').edit.reason, 'INSTAGRAM_NO_EDIT');
  assert.deepStrictEqual((await lib.list({ profileId: 8 })).map((r) => r.targetId), [3]);
  assert.deepStrictEqual((await lib.list({ search: 'reel' })).map((r) => r.targetId), [3]);
  assert.deepStrictEqual((await lib.list({ platform: 'x' })).map((r) => r.targetId), [2]);
});

test('library: refresh reads the numbers, skips X unless asked (it charges), records a snapshot and honest errors', async () => {
  const { lib, store, f } = makeLibrary();
  let r = await lib.refresh({});
  assert.deepStrictEqual([r.updated, r.skippedX], [2, 1], 'YouTube and Instagram read, X skipped');
  assert.ok(!f.calls.some((c) => c.url.includes('/2/tweets/')));
  assert.deepStrictEqual([store.targets[0].statViews, store.targets[0].statLikes, store.targets[2].statViews], [100, 10, 7]);
  r = await lib.refresh({ includeX: true });
  assert.strictEqual(r.updated, 3);
  assert.strictEqual(store.targets[1].statViews, 40);
  const rows = await lib.list({});
  assert.deepStrictEqual(rows.find((x) => x.platform === 'x').stats.any, true);
  // a platform that gives nothing is NOT_AVAILABLE, not an invented zero
  const li = libStore();
  li.targets.push({ id: 4, postId: 3, platform: 'linkedin', socialAccountId: 13, status: 'published', externalId: 'urn:li:share:1', permalink: null, publishedAt: new Date(T0), post: { id: 3, profileId: 7, title: 'x', caption: 'x', coverPath: null, videoPath: 'v.mp4' } });
  const m = makeLibrary({ store: li });
  m.accounts.push({ id: 13, platform: 'linkedin', status: 'connected', scopes: ['w_member_social'], externalId: 'a' });
  const out = await m.lib.refresh({});
  assert.ok(out.unavailable >= 1);
  assert.strictEqual(li.targets[3].statsError, 'NOT_AVAILABLE');
  assert.strictEqual((await m.lib.list({})).find((x) => x.platform === 'linkedin').stats.any, false);
});

test('library: totals per person, platform and day carry numbers forward between refreshes', async () => {
  const day = 86400000;
  const snaps = [
    { targetId: 1, capturedAt: new Date(T0 - 2 * day), views: 10, likes: 1 }, { targetId: 1, capturedAt: new Date(T0), views: 30, likes: 3 },
    { targetId: 3, capturedAt: new Date(T0 - 1 * day), views: 5, likes: 0 }
  ];
  const meta = new Map([[1, { person: 'Ali', platform: 'youtube' }], [3, { person: 'Bo', platform: 'instagram' }]]);
  const a = aggregate(snaps, meta, { days: 3, nowMs: T0 });
  assert.deepStrictEqual(a.series.map((s) => s.totals.views), [10, 15, 35]);
  assert.deepStrictEqual([a.byPerson.Ali.views, a.byPerson.Bo.views, a.byPlatform.youtube.likes], [30, 5, 3]);
  assert.strictEqual(a.days.length, 3);
  const { lib } = makeLibrary();
  await lib.refresh({});
  const t = await lib.totals({ days: 7 });
  assert.deepStrictEqual([t.posts, t.withStats, t.series[6].totals.views], [3, 2, 107]);
  assert.strictEqual(t.byPerson.Ali.views, 100);
});

test('library: settings (6 h default), the background refresher respects them, and edits update what the library shows', async () => {
  const { lib, settings, store, f, tick } = makeLibrary();
  assert.deepStrictEqual(await lib.getSettings(), { auto: true, intervalHours: 6, refreshX: false, windowDays: 90 });
  assert.deepStrictEqual(await lib.setSettings({ intervalHours: 999, refreshX: true, auto: false }), { auto: false, intervalHours: 168, refreshX: true, windowDays: 90 });
  assert.strictEqual(await lib.sweep(), null, 'auto refresh off');
  await lib.setSettings({ auto: true, refreshX: false });
  const s = await lib.sweep();
  assert.strictEqual(s.skippedX, 1);
  assert.ok(!f.calls.some((c) => c.url.includes('/2/tweets/')), 'the background sweep never reads X unless the setting is on');
  await lib.setSettings({ refreshX: true });
  assert.strictEqual((await lib.sweep()).updated, 3);
  tick(1);
  const e = await lib.edit({ targetId: 1, patch: { title: 'New', caption: 'Body' } });
  assert.deepStrictEqual(e.updated, ['title']);
  assert.deepStrictEqual([store.targets[0].title, store.targets[0].caption], ['New', 'Body']);
  await assert.rejects(lib.edit({ targetId: 99, patch: {} }), (x) => x.code === 'SOCIAL_POST_NOT_FOUND');
  const h = await lib.history({ targetId: 1 });
  assert.ok(h.points.length >= 1);
});

test('library: bulk links give a labelled list, a CSV, and count the posts with nothing public to link to', async () => {
  const { lib } = makeLibrary();
  const r = await lib.links({ ids: [1, 2, 3], locale: 'en' });
  assert.strictEqual(r.items.length, 3);
  assert.strictEqual(r.skipped, 0);
  assert.strictEqual(r.text.split('\n\n').length, 3);
  assert.ok(r.text.includes('https://youtu.be/') === false, 'uses the stored permalink when there is one');
  assert.strictEqual(r.csv.split('\r\n').length, 5);
  const store = libStore();
  store.targets[0].externalId = 'publish:P'; store.targets[0].permalink = null; store.targets[0].platform = 'tiktok';
  const m = makeLibrary({ store });
  const r2 = await m.lib.links({ ids: [1, 2] });
  assert.strictEqual(r2.skipped, 1);
  assert.strictEqual(r2.text.split('\n\n').length, 1);
});

// ---- store (fake prisma) ---------------------------------------------------------------------------------------------------

test('store: the latest numbers go on the target, snapshots are at most one an hour, listPublished filters', async () => {
  const rows = [{ id: 1, status: 'published', platform: 'x', publishedAt: new Date(T0), postId: 1, post: { id: 1, profileId: 7, tags: '[]' }, options: null }];
  const stats = [];
  let sid = 1;
  const prisma = {
    socialPostTarget: {
      findMany: async ({ where }) => rows.filter((r) => r.status === where.status && (!where.platform || r.platform === where.platform) && (!where.post || r.post.profileId === where.post.profileId)),
      update: async ({ where, data }) => Object.assign(rows.find((r) => r.id === where.id), data)
    },
    socialPostStat: {
      findFirst: async () => [...stats].sort((a, b) => b.capturedAt - a.capturedAt)[0] || null,
      create: async ({ data }) => { stats.push({ id: sid++, ...data }); },
      update: async ({ where, data }) => Object.assign(stats.find((s) => s.id === where.id), data),
      findMany: async () => stats, deleteMany: async () => ({ count: 0 })
    }
  };
  const st = createPostStore(prisma);
  assert.strictEqual((await st.listPublished({ profileId: 7 })).length, 1);
  assert.strictEqual((await st.listPublished({ profileId: 9 })).length, 0);
  assert.strictEqual(await st.saveStats(1, { views: 1, likes: 0, comments: 0, shares: 0, saves: null, reach: null }, T0), true);
  assert.strictEqual(await st.saveStats(1, { views: 2, likes: 0, comments: 0, shares: 0, saves: null, reach: null }, T0 + 60e3), false, 'same hour: the snapshot is updated, not added');
  assert.strictEqual(await st.saveStats(1, { views: 3, likes: 0, comments: 0, shares: 0, saves: null, reach: null }, T0 + 2 * 3600e3), true);
  assert.deepStrictEqual([stats.length, stats[0].views, rows[0].statViews], [2, 2, 3]);
  await st.saveStatsError(1, 'AUTH', T0);
  assert.strictEqual(rows[0].statsError, 'AUTH');
});

// ---- wiring --------------------------------------------------------------------------------------------------------------------

test('wiring: library channels exist in the main map, the preload and the renderer api; changing ones are gated', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  const names = Object.keys(POST_CHANNELS).filter((k) => k.startsWith('SOCIAL_LIBRARY_'));
  assert.strictEqual(names.length, 9);
  for (const k of names) {
    const v = POST_CHANNELS[k];
    assert.ok(read('src/main/ipcHandlers.js').includes(`${k}: '${v}'`), `ipcHandlers ${k}`);
    assert.ok(read('src/preload/preload.js').includes(`${k}: '${v}'`), `preload ${k}`);
    assert.ok(read('src/main/ipcHandlers.js').includes(`registerHandler(CHANNELS.${k},`), `registered ${k}`);
  }
  const { POST_ACTION_CHANNELS } = require('../src/main/social/posts/channels');
  for (const c of ['social:library-refresh', 'social:library-edit', 'social:library-delete', 'social:library-settings-set']) assert.ok(POST_ACTION_CHANNELS.includes(c), c);
  assert.ok(rules.OPTION_SCHEMAS.tiktok.fields.some((f) => f.key === 'aiGenerated'));
});

test('i18n: the Posts library strings exist in all 18 languages with the same placeholders', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer', 'i18n', 'locales');
  const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v, `${p}${k}.`) : [[`${p}${k}`, String(v)]]));
  const en = JSON.parse(fs.readFileSync(path.join(dir, 'en', 'socialPosts.json'), 'utf8'));
  const enFlat = new Map(flat({ library: en.library, warnings: en.warnings, tabs: { posts: en.tabs.posts } }));
  assert.ok(enFlat.size > 80);
  const ph = (s) => (s.match(/\{\{\w+\}\}/g) || []).sort().join();
  const langs = fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory());
  assert.strictEqual(langs.length, 18);
  for (const l of langs) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, l, 'socialPosts.json'), 'utf8'));
    const got = new Map(flat({ library: j.library, warnings: j.warnings, tabs: { posts: (j.tabs || {}).posts } }));
    for (const [k, v] of enFlat) { assert.ok(got.has(k) && got.get(k), `${l} ${k}`); assert.strictEqual(ph(got.get(k)), ph(v), `${l} ${k} placeholders`); }
    for (const k of ['errors.TIKTOK_DAILY_LIMIT', 'errors.TIKTOK_UNAUDITED']) assert.ok(k.split('.').reduce((o, p) => (o || {})[p], j), `${l} ${k}`);
  }
});

test('renderer helpers: counts, sparkline path, copy text, chart data, stats state', async () => {
  const ui = await import('../src/renderer/lib/socialLibrary.mjs');
  assert.strictEqual(ui.formatCount(1234, 'en'), '1.2K');
  assert.strictEqual(ui.formatCount(null), '–');
  assert.deepStrictEqual(ui.shownMetrics({ views: 3, likes: null, comments: 0 }), [{ key: 'views', value: 3 }, { key: 'comments', value: 0 }]);
  assert.strictEqual(ui.statsState({ any: true }), 'numbers');
  assert.strictEqual(ui.statsState({ any: false, error: 'AUTH' }), 'AUTH');
  assert.strictEqual(ui.statsState({ any: false, at: null }), 'unread');
  assert.strictEqual(ui.statsState({ any: false, at: '2026-12-15T00:00:00Z' }), 'NOT_AVAILABLE');
  assert.ok(/^M2.0,30.0 L/.test(ui.sparkPath([0, 5, 10])));
  assert.strictEqual(ui.sparkPath([]), '');
  assert.ok(!ui.sparkPath([4, 4, 4]).includes('NaN'), 'a flat series draws');
  assert.deepStrictEqual(ui.chartData([{ day: '2026-12-14', totals: { views: 5 } }]), [{ x: '12-14', y: 5 }]);
  const row = { label: "TikTok · @a · 'x' · 15 Dec 14:05", link: 'https://t/1' };
  assert.strictEqual(ui.copyText(row, 'link'), 'https://t/1');
  assert.strictEqual(ui.copyText(row, 'label'), `${row.label}\nhttps://t/1`);
  assert.strictEqual(ui.copyText({ label: 'x', link: null }, 'label'), '');
  assert.deepStrictEqual(ui.tableRows({ a: { views: 1 }, b: { views: 9 } }).map((r) => r.name), ['b', 'a']);
});

// ---- delete from the platform (15 Dec 2026) ---------------------------------------------------------------------------

const DEL = (s) => (url, init) => url.includes(s) && init.method === 'DELETE';
test('delete: YouTube videos.delete, LinkedIn /rest/posts/<urn>, X /2/tweets/<id>, Facebook with the Page token; 404 counts as done', async () => {
  const f = script([
    [DEL('/youtube/v3/videos?id=yt1'), res(204, undefined)],
    [DEL('/rest/posts/urn%3Ali%3AugcPost%3A5'), res(204, undefined)],
    [DEL('/2/tweets/900'), res(200, { data: { deleted: true } })],
    [DEL('graph.facebook.com/v27.0/fb1?access_token=T'), res(200, { success: true })],
    [DEL('/2/tweets/404'), res(404, {})]
  ]);
  const ed = createEditor({ fetch: f });
  const go = (platform, externalId, account = { id: 1, platform }) => ed.remove({ target: { platform, externalId }, account, getAccessToken: async () => 'T' });
  assert.deepStrictEqual(await go('youtube', 'yt1', YT_ACCOUNT), { deleted: true });
  assert.deepStrictEqual(await go('linkedin', 'urn:li:ugcPost:5'), { deleted: true });
  assert.strictEqual(f.calls[1].init.headers['linkedin-version'], '202611');
  assert.deepStrictEqual(await go('x', '900'), { deleted: true });
  assert.deepStrictEqual(await go('facebook', 'fb1'), { deleted: true });
  assert.strictEqual(f.calls[3].init.headers.authorization, undefined, 'the Facebook token goes in the query, not a header');
  assert.deepStrictEqual(await go('x', '404'), { deleted: true, alreadyGone: true });
});

test('delete: Instagram and TikTok are refused with their own reason; YouTube without force-ssl asks for a reconnect; no public id is refused', async () => {
  const ed = createEditor({ fetch: script([]) });
  for (const [platform, code] of [['instagram', 'INSTAGRAM_NO_DELETE'], ['tiktok', 'TIKTOK_NO_DELETE']]) {
    await assert.rejects(ed.remove({ target: { platform, externalId: '1' }, account: { id: 1, platform }, getAccessToken: async () => 'T' }), (e) => e.code === code, platform);
    assert.deepStrictEqual(deletable(platform, {}), { ok: false, reason: code });
  }
  assert.deepStrictEqual(deletable('youtube', { scopes: ['https://www.googleapis.com/auth/youtube.upload'] }), { ok: false, reason: 'DELETE_NEEDS_RECONNECT', reconnect: true });
  await assert.rejects(ed.remove({ target: { platform: 'x', externalId: 'publish:abc' }, account: { id: 1, platform: 'x' }, getAccessToken: async () => 'T' }), (e) => e.code === 'NO_DELETE');
  await assert.rejects(createEditor({ fetch: script([[DEL('/2/tweets/1'), res(401, {})]]) }).remove({ target: { platform: 'x', externalId: '1' }, account: { id: 1, platform: 'x' }, getAccessToken: async () => 'T' }), (e) => e.code === 'AUTH' && e.auth);
});

test('library: remove deletes on the platform, then drops the target from the list; rows say whether Delete is offered', async () => {
  const removed = [];
  const { lib, store } = makeLibrary({ editor: { edit: async () => ({ updated: [] }), remove: async ({ target }) => { removed.push(target.id); return { deleted: true }; } } });
  store.deleteTarget = async (id) => { const i = store.targets.findIndex((x) => x.id === id); store.targets.splice(i, 1); };
  const before = await lib.list({ locale: 'en' });
  const ig = before.find((r) => r.platform === 'instagram');
  assert.deepStrictEqual(ig.remove, { ok: false, reason: 'INSTAGRAM_NO_DELETE' });
  assert.deepStrictEqual(before.find((r) => r.platform === 'x').remove, { ok: true });
  const xRow = before.find((r) => r.platform === 'x');
  assert.deepStrictEqual(await lib.remove({ targetId: xRow.targetId }), { deleted: true, alreadyGone: false });
  assert.deepStrictEqual(removed, [xRow.targetId]);
  assert.ok(!(await lib.list({ locale: 'en' })).some((r) => r.targetId === xRow.targetId));
  await assert.rejects(lib.remove({ targetId: 999 }), (e) => e.code === 'SOCIAL_POST_NOT_FOUND');
});

test('rules: a hashtag already in the text is not added again (case and whole word)', () => {
  const c = (platform, caption, tags) => rules.resolveContent({ title: 'T', caption, tags }, { platform }).text;
  assert.strictEqual(c('tiktok', 'Test post #SoftGlaze', ['softglaze', 'video']), 'Test post #SoftGlaze #video');
  assert.strictEqual(c('tiktok', 'Test #soft', ['softglaze']), 'Test #soft #softglaze');
  assert.strictEqual(c('instagram', 'Hi #a', ['a', 'b']), 'Hi #a\n\n#b');
  assert.strictEqual(c('x', '', ['a']), 'T #a');
});

test('TikTok creatorInfo: the composer gets nickname, allowed privacy levels, switched-off interactions and max length; a posting cap is canPost false', async () => {
  const { createTikTokPublisher } = require('../src/main/social/publishers/tiktok');
  const ok = script([[POST('/v2/post/publish/creator_info/query/'), res(200, { data: { creator_nickname: 'Ali', creator_username: 'ali', creator_avatar_url: 'https://p.tiktok/a.jpg', privacy_level_options: ['SELF_ONLY', 'FOLLOWER_OF_CREATOR'], comment_disabled: false, duet_disabled: true, stitch_disabled: true, max_video_post_duration_sec: 600 }, error: { code: 'ok' } })]]);
  const c = await createTikTokPublisher({ fetch: ok, ...noSleep }).creatorInfo({ id: 6 }, { getAccessToken: async () => 'TT' });
  assert.deepStrictEqual(c, { nickname: 'Ali', username: 'ali', avatarUrl: 'https://p.tiktok/a.jpg', privacyLevels: ['SELF_ONLY', 'FOLLOWER_OF_CREATOR'], commentDisabled: false, duetDisabled: true, stitchDisabled: true, maxDurationSec: 600, canPost: true, reason: null });
  assert.strictEqual(ok.calls[0].init.headers.authorization, 'Bearer TT');
  const capped = script([[POST('/v2/post/publish/creator_info/query/'), res(200, { data: {}, error: { code: 'spam_risk_too_many_posts', message: 'too many' } })]]);
  const c2 = await createTikTokPublisher({ fetch: capped, ...noSleep }).creatorInfo({ id: 6 }, { getAccessToken: async () => 'TT' });
  assert.strictEqual(c2.canPost, false);
  const dead = script([[POST('/v2/post/publish/creator_info/query/'), res(401, { error: { code: 'access_token_invalid' } })]]);
  await assert.rejects(createTikTokPublisher({ fetch: dead, ...noSleep }).creatorInfo({ id: 6 }, { getAccessToken: async () => 'TT' }), (e) => e.code === 'AUTH' && e.auth);
});
