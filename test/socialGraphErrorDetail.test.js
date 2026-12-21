'use strict';
// Social Publisher: the platform's own error fields are kept on the failed target and in the log, with tokens removed,
// and the Queue shows them under "Details". Mocked fetch and an in-memory store: nothing talks to a platform.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createInstagramPublisher, graphError } = require('../src/main/social/publishers/instagram');
const { createTikTokPublisher } = require('../src/main/social/publishers/tiktok');
const { PublishError, redact, graphDetail, detailJson } = require('../src/main/social/publishers/errors');
const { createScheduler } = require('../src/main/social/posts/scheduler');

const T0 = new Date(2026, 11, 22, 9, 0, 0).getTime();
const res = (status, body) => ({ status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
function script(handlers) {
  const f = async (url, init = {}) => {
    for (const [m, r] of handlers) if (m(String(url), init)) return r;
    throw new Error(`unexpected call ${init.method || 'GET'} ${url}`);
  };
  return f;
}
const POST = (s) => (url, init) => url.includes(s) && init.method === 'POST';
const GET = (s) => (url, init) => url.includes(s) && (init.method || 'GET') === 'GET';
const files = () => ({ size: async () => 1000, read: async () => Buffer.alloc(1), stream: () => 'STREAM' });
const noSleep = { sleep: async () => {}, now: () => T0 };
const run = (pub, target, account) => pub.publish(target, { title: 'T', caption: 'Hello', tags: [], videoPath: 'v.mp4', coverPath: null, coverFrameMs: null }, account, { getAccessToken: async () => 'SECRET_TOKEN_123' });
const IG = { id: 1, externalId: 'IG1', variant: 'facebook' };
const igTarget = { platform: 'instagram', options: {} };

test('redact removes access tokens, bearer headers and secrets from text', () => {
  assert.strictEqual(redact('GET /x?access_token=EAABsbCS1234567890abcdef&fields=id'), 'GET /x?access_token=[redacted]&fields=id');
  assert.match(redact('Authorization: OAuth abcdef1234567890'), /OAuth \[redacted\]/);
  assert.match(redact('{"client_secret":"s3cr3t","x":1}'), /"client_secret":"\[redacted\]"/);
  assert.strictEqual(redact('EAAGm0PX4ZCpsBAKZB12345678901234567890'), '[redacted]');
  assert.strictEqual(redact(null), '');
});

test('graphDetail keeps every Graph error field, drops empty ones and redacts tokens', () => {
  const d = graphDetail({ step: 'media_publish', httpStatus: 400, error: { message: 'Bad access_token=EAAxyz123456', type: 'OAuthException', code: 100, error_subcode: 2207026, error_user_title: 'Unsupported format', error_user_msg: 'The video format is not supported.', fbtrace_id: 'AbC123' } });
  assert.deepStrictEqual(d, { platform: 'instagram', step: 'media_publish', httpStatus: 400, code: 100, subcode: 2207026, type: 'OAuthException', message: 'Bad access_token=[redacted]', userTitle: 'Unsupported format', userMessage: 'The video format is not supported.', fbtraceId: 'AbC123' });
  assert.deepStrictEqual(graphDetail({ step: 'status_poll', httpStatus: 400, error: { code: 1 } }), { platform: 'instagram', step: 'status_poll', httpStatus: 400, code: 1 }, 'an empty message still keeps code and step');
  assert.strictEqual(detailJson(null), null);
  assert.strictEqual(JSON.parse(detailJson(d)).fbtraceId, 'AbC123');
});

test('Instagram: a refused media_publish with an empty message keeps code, subcode, fbtrace id, HTTP status and the step', async () => {
  const f = script([
    [GET('/content_publishing_limit'), res(200, { data: [{ quota_usage: 1, config: { quota_total: 100 } }] })],
    [POST('/IG1/media_publish'), res(400, { error: { message: '', type: 'OAuthException', code: 2207001, error_subcode: 2207032, fbtrace_id: 'TRACE1' } })],
    [POST('/IG1/media'), res(200, { id: 'C1', uri: 'https://rupload.facebook.com/ig-api-upload/v27.0/C1' })],
    [POST('rupload.facebook.com'), res(200, { success: true })],
    [GET('/C1'), res(200, { status_code: 'FINISHED' })]
  ]);
  await assert.rejects(run(createInstagramPublisher({ fetch: f, files: files(), ...noSleep }), igTarget, IG), (e) => {
    assert.strictEqual(e.code, 'REJECTED');
    assert.deepStrictEqual(e.detail, { platform: 'instagram', step: 'media_publish', httpStatus: 400, code: 2207001, subcode: 2207032, type: 'OAuthException', fbtraceId: 'TRACE1' });
    assert.ok(!JSON.stringify(e.detail).includes('SECRET_TOKEN_123'));
    return true;
  });
});

test('Instagram: container create and status-poll failures carry their step and the container status', async () => {
  let f = script([
    [GET('/content_publishing_limit'), res(200, { data: [] })],
    [POST('/IG1/media'), res(400, { error: { message: 'Invalid parameter', code: 100, error_subcode: 2207023, error_user_msg: 'Wrong aspect ratio', fbtrace_id: 'T2' } })]
  ]);
  await assert.rejects(run(createInstagramPublisher({ fetch: f, files: files(), ...noSleep }), igTarget, IG), (e) => e.detail.step === 'container_create' && e.detail.subcode === 2207023 && e.detail.userMessage === 'Wrong aspect ratio');
  f = script([
    [GET('/content_publishing_limit'), res(200, { data: [] })],
    [POST('/IG1/media'), res(200, { id: 'C1', uri: 'https://rupload.facebook.com/ig-api-upload/v27.0/C1' })],
    [POST('rupload.facebook.com'), res(200, { success: true })],
    [GET('/C1'), res(200, { status_code: 'ERROR', status: 'Error: Media upload has failed with error code 2207026' })]
  ]);
  await assert.rejects(run(createInstagramPublisher({ fetch: f, files: files(), ...noSleep }), igTarget, IG), (e) => e.code === 'MEDIA_FAILED' && e.detail.step === 'status_poll' && e.detail.containerStatusCode === 'ERROR' && /2207026/.test(e.detail.containerStatus));
  assert.strictEqual(graphError(400, { code: 100 }, null, 'upload').detail.step, 'upload');
});

test('TikTok: init and status failures keep the API code, message, log id and step', async () => {
  const CREATOR = { privacy_level_options: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'], comment_disabled: false, duet_disabled: true, stitch_disabled: false, max_video_post_duration_sec: 600 };
  const base = [[POST('/v2/post/publish/creator_info/query/'), res(200, { data: CREATOR, error: { code: 'ok' } })]];
  const target = { platform: 'tiktok', privacy: 'PUBLIC_TO_EVERYONE', options: { musicConsent: true, allowComment: true, allowDuet: false, allowStitch: true } };
  const pub = (f) => createTikTokPublisher({ fetch: f, files: files(), ...noSleep });
  let f = script([...base, [POST('/v2/post/publish/video/init/'), res(400, { error: { code: 'invalid_param', message: 'bad token=abcdef123456', log_id: 'LOG9' } })]]);
  await assert.rejects(run(pub(f), target, { id: 5, handle: 'ali' }), (e) => {
    assert.deepStrictEqual([e.detail.platform, e.detail.step, e.detail.httpStatus, e.detail.apiCode, e.detail.logId], ['tiktok', 'init', 400, 'invalid_param', 'LOG9']);
    assert.ok(!/abcdef123456/.test(e.detail.message));
    return true;
  });
  f = script([...base,
    [POST('/v2/post/publish/video/init/'), res(200, { data: { publish_id: 'P1', upload_url: 'https://upload.tiktokapis.com/u?x=1' }, error: { code: 'ok' } })],
    [(u, i) => u.includes('upload.tiktokapis.com') && i.method === 'PUT', res(201, {})],
    [POST('/v2/post/publish/status/fetch/'), res(200, { data: { status: 'FAILED', fail_reason: 'file_format_check_failed' }, error: { code: 'ok' } })]]);
  await assert.rejects(run(pub(f), target, { id: 5, handle: 'ali' }), (e) => e.code === 'MEDIA_FAILED' && e.detail.step === 'status_poll' && e.detail.apiCode === 'file_format_check_failed' && e.detail.logId === 'P1');
});

// ---- scheduler keeps the detail and logs it --------------------------------------------------------------

function memoryStore() {
  const targets = [{ id: 1, postId: 1, socialAccountId: 1, platform: 'instagram', status: 'queued', attempts: 0, nextAttemptAt: null, error: null, errorCode: null, errorDetail: null }];
  const post = { id: 1, profileId: 1, title: 'T', caption: '', tags: [], videoPath: 'v.mp4', scheduledAt: new Date(T0), status: 'scheduled', targets };
  return {
    targets,
    async getPost() { return { ...post, targets: targets.map((t) => ({ ...t })) }; },
    async updatePost(id, d) { Object.assign(post, d); },
    async updateTarget(id, d) { Object.assign(targets.find((t) => t.id === id), d); },
    async pendingTargets() { return targets.filter((t) => t.status === 'queued').map((t) => ({ ...t, post: { ...post, targets: undefined } })); },
    async recoverInterrupted() { return 0; },
    async lastStarts() { return new Map(); },
    async getTarget(id) { return { ...targets.find((t) => t.id === id) }; },
    async listPosts() { return []; }
  };
}

test('scheduler: a failed target stores the platform detail (JSON), and logs one redacted line', async () => {
  const store = memoryStore();
  const lines = [];
  const detail = graphDetail({ step: 'media_publish', httpStatus: 400, error: { code: 100, error_subcode: 2207032, fbtrace_id: 'TR', message: '' } });
  let fail = true;
  const sched = createScheduler({
    store, emit: () => {}, now: () => T0 + 3600 * 1000, setTimer: (fn, ms) => ({ fn, ms }), clearTimer: () => {},
    publishers: { instagram: { async publish() { if (fail) throw new PublishError('Instagram refused the post. access_token=EAAabcdefghijklmnop12345', { code: 'REJECTED', status: 400, detail }); return { externalId: 'M', permalink: 'https://ig/p/M' }; } } },
    getAccessToken: async () => 't', markNeedsReconnect: async () => {}, isActive: () => true, getSettings: async () => ({ spacingMs: 0 }),
    accountOf: async () => ({ id: 1, platform: 'instagram', handle: 'x', status: 'connected' }), log: (m) => lines.push(m)
  });
  await sched.start();
  for (let i = 0; i < 12; i += 1) await new Promise((r) => setImmediate(r));
  const t = store.targets[0];
  assert.deepStrictEqual([t.status, t.errorCode], ['failed', 'REJECTED']);
  assert.deepStrictEqual(JSON.parse(t.errorDetail), detail);
  assert.ok(!/EAAabcdefghijklmnop12345/.test(t.error), 'the stored message has no token');
  assert.strictEqual(lines.length, 1);
  assert.ok(/media_publish/.test(lines[0]) && /2207032/.test(lines[0]) && /TR/.test(lines[0]) && !/EAAabcdefghijklmnop12345/.test(lines[0]), lines[0]);
  sched.stop();
});

// ---- UI --------------------------------------------------------------------------------------------------

test('Queue helpers list the details in a fixed order and handle an empty message', async () => {
  const ui = await import('../src/renderer/lib/socialPosts.mjs');
  const d = { platform: 'instagram', step: 'media_publish', httpStatus: 400, code: 100, subcode: 2207032, fbtraceId: 'TR' };
  assert.deepStrictEqual(ui.detailRows(d).map((r) => r.key), ['step', 'httpStatus', 'code', 'subcode', 'fbtraceId']);
  assert.strictEqual(ui.detailHasNoMessage(d), true);
  assert.strictEqual(ui.detailHasNoMessage({ ...d, message: 'x' }), false);
  assert.strictEqual(ui.platformReason({ userMessage: ' Wrong ratio ' }), 'Wrong ratio');
  assert.deepStrictEqual(ui.detailRows(null), []);
});

test('i18n: queue.detail exists in all 18 languages with every key, and the Queue tab uses it', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer', 'i18n', 'locales');
  const en = JSON.parse(fs.readFileSync(path.join(dir, 'en', 'socialPosts.json'), 'utf8')).queue.detail;
  const keys = Object.keys(en).filter((k) => k !== 'steps');
  const steps = Object.keys(en.steps);
  assert.ok(keys.length >= 15 && steps.length >= 7);
  const langs = fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory());
  assert.strictEqual(langs.length, 18);
  for (const l of langs) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, l, 'socialPosts.json'), 'utf8')).queue.detail;
    for (const k of keys) assert.ok(typeof j[k] === 'string' && j[k], `${l} ${k}`);
    for (const k of steps) assert.ok(typeof j.steps[k] === 'string' && j.steps[k], `${l} steps.${k}`);
  }
  const tab = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'components', 'social', 'QueueTab.jsx'), 'utf8');
  assert.ok(/FailureDetails/.test(tab) && /queue\.detail\.title/.test(tab));
});
