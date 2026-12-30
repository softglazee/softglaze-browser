'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createPublicTikTok, SETTING_KEY } = require('../src/main/social/publicTikTok');

const KEY = 'sk_test_0123456789abcdef';
const json = (status, body) => ({ status, headers: { get: () => null }, json: async () => body });
const OPTS = { musicConsent: true, allowComment: true };
const POST = { id: 5, videoPath: 'C:/v/clip.mp4', title: '', caption: 'Hello', tags: [], durationSec: 9, coverFrameMs: 0 };
const TARGET = { id: 7, platform: 'tiktok', privacy: 'PUBLIC_TO_EVERYONE', options: OPTS };
const ACC = { id: 29, platform: 'tiktok' };

function build(routes, { linked = true, clock = { t: 0 } } = {}) {
  const store = new Map(); const calls = []; const opened = []; const direct = [];
  if (linked) store.set(SETTING_KEY, `S:${JSON.stringify({ key: KEY, links: { 29: { id: 'z1', handle: 'abby' } } })}`);
  const z = createPublicTikTok({
    settings: { read: async (k, d) => (store.has(k) ? store.get(k) : d), write: async (k, v) => { store.set(k, v); } },
    secretStore: { seal: (v) => `S:${v}`, open: (v) => v.slice(2) },
    fetch: async (url, o) => {
      const path = url.replace('https://api.zernio.com/v2', '');
      calls.push({ m: o.method, path, headers: o.headers, body: o.method === 'POST' && o.body ? JSON.parse(o.body) : o.body });
      const r = routes[`${o.method} ${path.split('?')[0]}`];
      if (!r) throw new Error(`no route ${o.method} ${path}`);
      return typeof r === 'function' ? r(calls) : r;
    },
    files: { size: async () => 1000, stream: () => 'STREAM' },
    openAuthUrl: async (x) => { opened.push(x); },
    sleep: async (ms) => { clock.t += ms; }, now: () => clock.t
  });
  const pub = (owner = true) => z.wrap({ platform: 'tiktok', creatorInfo: () => 'info', publish: async () => { direct.push(1); return { externalId: 'direct' }; } }, async () => owner);
  return { z, pub, store, calls, opened, direct };
}
const upload = {
  'POST /media/uploads': json(201, { id: 'up1', uploadUrl: 'https://bucket.example/put', url: 'https://media.zernio.com/a.mp4' }),
  'PUT https://bucket.example/put': json(200, {}),
  'POST /media/uploads/up1/complete': json(200, { url: 'https://media.zernio.com/a.mp4', status: 'completed' })
};
const leg = (x) => json(200, { id: 'p1', platforms: [{ platform: 'tiktok', ...x }] });

test('a public video on a switched-on account goes through Zernio and returns the public address', async () => {
  let n = 0;
  const t = build({ ...upload, 'POST /posts': json(202, { id: 'p1' }), 'GET /posts/p1': () => { n += 1; return n === 1 ? leg({ status: 'processing' }) : leg({ status: 'published', platformPostId: '7123456789', platformPostUrl: 'https://www.tiktok.com/@abby/video/7123456789' }); } });
  const r = await t.pub().publish(TARGET, POST, ACC, {});
  assert.deepStrictEqual(r, { externalId: '7123456789', permalink: 'https://www.tiktok.com/@abby/video/7123456789', warnings: [] });
  const sent = t.calls.find((c) => c.path === '/posts').body;
  assert.strictEqual(sent.publishNow, true);
  assert.strictEqual(sent.platforms[0].accountId, 'z1');
  assert.deepStrictEqual(sent.platforms[0].platformOptions, { privacyLevel: 'PUBLIC_TO_EVERYONE', allowComment: true, allowDuet: false, allowStitch: false, contentPreviewConfirmed: true, expressConsentGiven: true, videoCoverTimestampMs: 0 });
  const put = t.calls.find((c) => c.m === 'PUT');
  assert.strictEqual(put.headers.authorization, undefined, 'the key never goes to the storage address');
  assert.strictEqual(t.direct.length, 0);
});

test('private videos, accounts that are not switched on, and anyone but the owner go straight to TikTok', async () => {
  const t = build({});
  await t.pub().publish({ ...TARGET, privacy: 'SELF_ONLY' }, POST, ACC, {});
  await t.pub().publish(TARGET, POST, { id: 30, platform: 'tiktok' }, {});
  await t.pub(false).publish(TARGET, POST, ACC, {});
  assert.strictEqual(t.direct.length, 3);
  assert.strictEqual(t.calls.length, 0);
  assert.strictEqual(t.pub().creatorInfo(), 'info');
});

test('a lost answer asks again with the same key, and never becomes a second post', async () => {
  let n = 0;
  const t = build({ ...upload, 'POST /posts': () => { n += 1; if (n < 3) throw new Error('net'); return json(202, { id: 'p1' }); }, 'GET /posts/p1': leg({ status: 'published', platformPostUrl: 'https://www.tiktok.com/@abby/video/7123456789' }) });
  await t.pub().publish(TARGET, POST, ACC, {});
  const keys = t.calls.filter((c) => c.path === '/posts').map((c) => c.headers['idempotency-key']);
  assert.strictEqual(keys.length, 3);
  assert.strictEqual(new Set(keys).size, 1);
  const u = build({ ...upload, 'POST /posts': () => { throw new Error('net'); } });
  await assert.rejects(u.pub().publish(TARGET, POST, ACC, {}), (e) => e.code === 'ZERNIO_UNCONFIRMED' && e.retryable === false);
});

test('failures say why, never carry the key, and never mark our own connection as broken', async () => {
  const bad = build({ ...upload, 'POST /posts': json(202, { id: 'p1' }), 'GET /posts/p1': leg({ status: 'failed', error: { code: 'x', message: 'Video too short' } }) });
  await assert.rejects(bad.pub().publish(TARGET, POST, ACC, {}), (e) => e.code === 'MEDIA_FAILED' && /Video too short/.test(e.message));
  const gone = build({ ...upload, 'POST /posts': json(409, { error: { code: 'account_disconnected', message: `x ${KEY}` } }) });
  await assert.rejects(gone.pub().publish(TARGET, POST, ACC, {}), (e) => e.code === 'ZERNIO_RECONNECT' && e.auth === false && !JSON.stringify(e.detail).includes(KEY));
  const plan = build({ 'POST /media/uploads': json(402, { error: { code: 'payment_method_required', message: 'Add a card' } }) });
  await assert.rejects(plan.pub().publish(TARGET, POST, ACC, {}), { code: 'ZERNIO_PLAN' });
  const slow = build({ ...upload, 'POST /posts': json(202, { id: 'p1' }), 'GET /posts/p1': leg({ status: 'pending' }) });
  await assert.rejects(slow.pub().publish(TARGET, POST, ACC, {}), (e) => e.code === 'PROCESSING_TIMEOUT' && !e.retryable);
});

test('published without a public address yet: waits a minute, then says so', async () => {
  const t = build({ ...upload, 'POST /posts': json(202, { id: 'p1' }), 'GET /posts/p1': leg({ status: 'published', platformPostUrl: null }) });
  assert.deepStrictEqual(await t.pub().publish(TARGET, POST, ACC, {}), { externalId: 'zernio:p1', permalink: null, warnings: ['NO_PUBLIC_ID'] });
});

test('the key is tried first, sealed, and never returned', async () => {
  const t = build({ 'GET /accounts': json(200, { data: [] }) }, { linked: false });
  assert.deepStrictEqual(await t.z.setKey(KEY), { hasKey: true, links: [] });
  assert.ok(t.store.get(SETTING_KEY).startsWith('S:'));
  const no = build({ 'GET /accounts': json(401, {}) }, { linked: false });
  await assert.rejects(no.z.setKey(KEY), { code: 'ZERNIO_KEY' });
  assert.strictEqual(no.store.size, 0);
  assert.deepStrictEqual(await t.z.setKey(''), { hasKey: false, links: [] });
});

test('switching on opens the Allow page in the profile and links only the same TikTok account', async () => {
  let done = false;
  const routes = (name) => ({
    'GET /accounts': () => json(200, { data: done ? [{ id: 'z9', username: name, isActive: true }] : [] }),
    'GET /profiles': json(200, { data: [{ id: 'prof' }] }),
    'POST /connections': json(201, { id: 'c1', authUrl: 'https://www.tiktok.com/v2/auth/authorize?x=1' }),
    'GET /connections/c1': () => { done = true; return json(200, { status: 'connected', accountIds: ['z9'] }); }
  });
  const t = build(routes('Abby.Jones'), { linked: false });
  await t.z.setKey(KEY);
  assert.deepStrictEqual(await t.z.link({ accountId: 29, profileId: 2504, username: '@abby.jones' }), { hasKey: true, links: [{ accountId: 29, handle: 'Abby.Jones' }] });
  assert.strictEqual(t.opened[0].profileId, 2504);
  assert.strictEqual(t.calls.find((c) => c.path === '/connections').body.expectedUsername, 'abby.jones');
  assert.deepStrictEqual((await t.z.unlink(29)).links, []);
  done = false;
  const o = build(routes('someone.else'), { linked: false });
  await o.z.setKey(KEY);
  await assert.rejects(o.z.link({ accountId: 29, profileId: 1, username: 'abby.jones' }), /Another TikTok account/);
  const evil = build({ ...routes('x'), 'POST /connections': json(201, { id: 'c1', authUrl: 'https://tiktok.com.evil.example/' }) }, { linked: false });
  done = false; await evil.z.setKey(KEY);
  await assert.rejects(evil.z.link({ accountId: 29, profileId: 1, username: 'abby.jones' }), /sign-in page/);
  assert.strictEqual(evil.opened.length, 0);
});
