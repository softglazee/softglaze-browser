'use strict';
// YouTube Developer Policies III.D.2 and III.E.4: what happens to the data read from a channel. Runs on a real SQLite
// database built from the app's migrations; YouTube itself is mocked.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createSocialService } = require('../src/main/social/service');
const { createPostStore } = require('../src/main/social/posts/store');
const { createLibraryService } = require('../src/main/social/posts/library');
const { createYoutubeData, ENDED_DAYS } = require('../src/main/social/posts/youtubeData');

const ROOT = path.join(__dirname, '..');
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const ago = (days) => new Date(NOW - days * DAY);

let PrismaClient = null;
try { ({ PrismaClient } = require('@prisma/client')); new PrismaClient({ datasources: { db: { url: 'file::memory:' } } }); } catch (_) { PrismaClient = null; }
const skip = PrismaClient ? false : 'the Prisma client is not generated here';

async function setup({ stats = {}, channel, refuse = false, offline = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-yt-'));
  const file = path.join(dir, 'test.db');
  const raw = new DatabaseSync(file);
  for (const m of fs.readdirSync(path.join(ROOT, 'prisma/migrations')).sort()) {
    const sql = path.join(ROOT, 'prisma/migrations', m, 'migration.sql');
    if (fs.existsSync(sql)) raw.exec(fs.readFileSync(sql, 'utf8'));
  }
  raw.close();
  const prisma = new PrismaClient({ datasources: { db: { url: `file:${file.replace(/\\/g, '/')}` } } });
  const calls = [];
  const json = (status, body) => ({ status, ok: status < 400, json: async () => body, headers: new Map() });
  const fetch = async (url) => {
    const u = new URL(String(url));
    calls.push(u.pathname);
    if (offline) throw new Error('offline');
    if (u.pathname === '/token') return refuse ? json(400, { error: 'invalid_grant' }) : json(200, { access_token: 'new', expires_in: 3600 });
    if (u.pathname === '/revoke') return json(200, {});
    if (u.pathname.endsWith('/channels')) return json(200, { items: [channel || { id: 'UC1', snippet: { title: 'New name', customUrl: '@new' } }] });
    if (u.pathname.endsWith('/videos')) return json(200, { items: u.searchParams.get('id').split(',').filter((id) => stats[id]).map((id) => ({ id, statistics: { viewCount: String(stats[id]) } })) });
    throw new Error(`unexpected ${u}`);
  };
  const accounts = createSocialService({
    prisma, fetch, secretStore: { seal: (v) => v, open: (v) => v },
    credentials: { resolveRef: async () => ({ cred: { clientId: 'c', clientSecret: 's' } }) },
    getLimits: async () => ({ enabled: false }), startLoopback() {}, newPkce() {}, newState() {}, openAuthUrl() {}, planLimitError() {}, now: () => NOW
  });
  const store = createPostStore(prisma);
  const library = createLibraryService({
    store, fetch, listAccounts: () => accounts.list(), getAccessToken: (id) => accounts.getAccessToken(id), markNeedsReconnect: (id) => accounts.markNeedsReconnect(id),
    editor: {}, settings: { read: async (k, d) => d, write: async () => {} }, now: () => NOW, sleep: async () => {}
  });
  const failures = [];
  const data = createYoutubeData({ prisma, accounts, library, now: () => NOW, log: (...a) => failures.push(a) });
  const account = (platform, externalId, over = {}) => prisma.socialAccount.create({ data: { platform, externalId, displayName: 'Old name', accessToken: 'a', refreshToken: 'r', expiresAt: new Date(NOW + 3600e3), ...over } });
  // targets: [[account id, platform, status, extra]]
  const post = (title, targets) => prisma.socialPost.create({
    data: { title, videoPath: 'v.mp4', status: 'done', targets: { create: targets.map(([socialAccountId, platform, status, extra = {}]) => ({ socialAccountId, platform, status,
      ...(status === 'published' ? { externalId: `${title}-${platform}`, publishedAt: ago(1), statViews: 5, statsAt: ago(1), stats: { create: [{ views: 3 }, { views: 5 }] } } : {}), ...extra })) } }
  });
  const left = async () => (await prisma.socialPostTarget.findMany({ include: { post: true }, orderBy: { id: 'asc' } })).map((t) => `${t.post.title}/${t.platform}/${t.status}`);
  const close = async () => { await prisma.$disconnect(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { prisma, accounts, library, data, account, post, left, close, calls, failures };
}

test('Disconnect YouTube: published posts and numbers go; waiting posts, other channels and other platforms stay', { skip }, async () => {
  const t = await setup();
  try {
    const a = await t.account('youtube', 'UC1');
    const b = await t.account('youtube', 'UC2');
    const ig = await t.account('instagram', 'ig1');
    await t.post('only', [[a.id, 'youtube', 'published']]);
    await t.post('both', [[a.id, 'youtube', 'published'], [ig.id, 'instagram', 'published']]);
    await t.post('waiting', [[a.id, 'youtube', 'queued']]);
    await t.post('other', [[b.id, 'youtube', 'published']]);
    assert.deepStrictEqual(await t.accounts.disconnect({ id: a.id }), { removed: true });
    assert.ok(t.calls.includes('/revoke'), 'the access is revoked at Google');
    assert.deepStrictEqual(await t.left(), ['both/instagram/published', 'waiting/youtube/queued', 'other/youtube/published']);
    assert.strictEqual(await t.prisma.socialPostStat.count(), 4, 'only the numbers of the two posts that stay');
    assert.strictEqual(await t.prisma.socialPost.count({ where: { title: 'only' } }), 0, 'a post with nothing left goes too');
  } finally { await t.close(); }
});

test('Disconnect Instagram keeps its posts, as before', { skip }, async () => {
  const t = await setup();
  try {
    const ig = await t.account('instagram', 'ig1');
    await t.post('p', [[ig.id, 'instagram', 'published']]);
    await t.accounts.disconnect({ id: ig.id });
    assert.deepStrictEqual(await t.left(), ['p/instagram/published']);
  } finally { await t.close(); }
});

test('sweep: access that ended is kept for a reconnect, then deleted before 30 days', { skip }, async () => {
  assert.ok(ENDED_DAYS < 30);
  const t = await setup();
  try {
    const old = await t.account('youtube', 'UC1', { status: 'needs_reconnect', updatedAt: ago(ENDED_DAYS + 1) });
    const recent = await t.account('youtube', 'UC2', { status: 'needs_reconnect', updatedAt: ago(ENDED_DAYS - 2) });
    await t.post('old', [[old.id, 'youtube', 'published']]);
    await t.post('recent', [[recent.id, 'youtube', 'published']]);
    const r = await t.data.sweep();
    assert.strictEqual(r.ended, 1);
    assert.deepStrictEqual(await t.left(), ['recent/youtube/published']);
    assert.deepStrictEqual((await t.accounts.list()).map((x) => x.externalId), ['UC2']);
    assert.deepStrictEqual(t.failures, []);
  } finally { await t.close(); }
});

test('sweep: works without the add-on, refreshes the channel name, re-checks old posts and clears deleted videos', { skip }, async () => {
  const t = await setup({ stats: { 'alive-youtube': 77 } });
  try {
    const a = await t.account('youtube', 'UC1');
    const stale = { publishedAt: ago(200), statsAt: ago(100) };
    await t.post('alive', [[a.id, 'youtube', 'published', stale]]);
    await t.post('deleted', [[a.id, 'youtube', 'published', stale]]);
    await t.post('new', [[a.id, 'youtube', 'published', { statsAt: ago(40) }]]);
    await t.post('orphan', [[999, 'youtube', 'published']]);
    const r = await t.data.sweep();
    assert.deepStrictEqual(r, { ended: 0, orphans: 1, rechecked: 3, gone: 1 });
    assert.strictEqual((await t.accounts.list())[0].displayName, 'New name');
    const rows = await t.prisma.socialPostTarget.findMany({ include: { post: true, stats: true }, orderBy: { id: 'asc' } });
    assert.deepStrictEqual(rows.map((x) => [x.post.title, x.statViews, x.stats.length, x.statsError]), [['alive', 77, 2, null], ['new', null, 0, 'GONE']]);
    assert.deepStrictEqual(t.failures, []);
  } finally { await t.close(); }
});

test('sweep: offline deletes nothing; access removed at Google marks the channel for a reconnect', { skip }, async () => {
  const off = await setup({ offline: true });
  try {
    const a = await off.account('youtube', 'UC1');
    await off.post('p', [[a.id, 'youtube', 'published', { publishedAt: ago(200), statsAt: ago(100) }]]);
    await off.data.sweep();
    assert.deepStrictEqual(await off.left(), ['p/youtube/published']);
    assert.strictEqual((await off.prisma.socialPostTarget.findFirst()).statViews, 5);
    assert.strictEqual((await off.accounts.list())[0].status, 'connected');
  } finally { await off.close(); }
  const gone = await setup({ refuse: true });
  try {
    const a = await gone.account('youtube', 'UC1', { expiresAt: ago(1) });
    await gone.post('p', [[a.id, 'youtube', 'published']]);
    await gone.data.sweep();
    assert.strictEqual((await gone.accounts.list())[0].status, 'needs_reconnect');
    assert.deepStrictEqual(await gone.left(), ['p/youtube/published']);
  } finally { await gone.close(); }
});

test('wiring: the sweep starts and stops with the scheduler, and the page asks with the YouTube wording', () => {
  const reg = fs.readFileSync(path.join(ROOT, 'src/main/social/posts/register.js'), 'utf8');
  assert.match(reg, /youtubeData\.start\(\)/);
  assert.match(reg, /youtubeData\.stop\(\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'src/renderer/pages/SocialPage.jsx'), 'utf8'), /platform === 'youtube' \? 'actions\.confirmDisconnectYoutube'/);
});
