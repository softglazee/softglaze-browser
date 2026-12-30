'use strict';
// Social Publisher access levels: each member reaches only their own people (and those of the members below them),
// on the real tables through a scratch SQLite file when the Prisma engine is there, and on fakes for the handlers.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const permissions = require('../src/main/permissions');
const { createSocialAccess } = require('../src/main/social/access');
const { createPeople } = require('../src/main/social/people');
const { createPostHandlers } = require('../src/main/social/posts/register');
const { createSocialHandlers } = require('../src/main/social/register');
const { aggregate } = require('../src/main/social/posts/library');
const SRC = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// Owner(1) > Admin Ali(2) > Operator Emily(3);  Owner(1) > Operator Haseeb(4);  Owner(1) > Admin Rashid(5)
const members = [
  { id: 1, name: 'Owner', role: 'OWNER', parentMemberId: null, status: 'active' },
  { id: 2, name: 'Ali', role: 'ADMIN', parentMemberId: 1, status: 'active' },
  { id: 3, name: 'Emily', role: 'OPERATOR', parentMemberId: 2, status: 'active' },
  { id: 4, name: 'Haseeb', role: 'OPERATOR', parentMemberId: 1, status: 'active' },
  { id: 5, name: 'Rashid', role: 'ADMIN', parentMemberId: 1, status: 'active' }
];
const prof = (id, owner, assigned, accesses = []) => ({ id, title: `p${id}@mail`, ownerMemberId: owner, assignedMemberId: assigned, accesses, deletedAt: null });
const profiles = [prof(10, 1, 3), prof(11, 1, 4), prof(12, 1, 1), prof(13, null, null), prof(14, 1, 5, [{ memberId: 4, level: 'use' }])];
const account = (id, profileId, platform = 'instagram') => ({ id, platform, externalId: `e${id}`, profileId, handle: `@a${id}`, status: 'connected', accessToken: '', clientRef: 'softglaze' });

function world(activeId) {
  const accounts = [account(100, 10), account(101, 11), account(102, 12), account(103, 13), account(104, null), account(105, 14)];
  const post = (id, profileId) => ({ id, profileId, title: `t${id}`, caption: '', tags: '[]', videoPath: 'C:/v.mp4', status: 'scheduled', scheduledAt: new Date(), targets: [{ id: id * 10, platform: 'instagram', socialAccountId: null, status: 'queued', attempts: 0 }] });
  const posts = [post(1, 10), post(2, 11), post(3, 12), post(4, 99), post(5, null)];
  const matches = (row, w) => Object.entries(w || {}).every(([k, v]) => {
    if (k === 'AND') return v.every((x) => matches(row, x));
    if (k === 'OR') return v.some((x) => matches(row, x));
    if (v && typeof v === 'object' && 'in' in v) return v.in.includes(row[k]);
    if (v && typeof v === 'object' && 'notIn' in v) return row[k] != null && !v.notIn.includes(row[k]); // SQL: NULL never matches NOT IN
    return row[k] === v;
  });
  const deleted = [];
  const db = {
    member: { findMany: async () => members },
    profile: { findMany: async ({ where } = {}) => profiles.filter((p) => matches(p, where)) },
    socialAccount: {
      findMany: async () => accounts, findUnique: async ({ where }) => accounts.find((a) => a.id === where.id) || null, count: async () => accounts.length,
      delete: async ({ where }) => { deleted.push(where.id); }
    },
    socialPost: {
      findMany: async ({ where } = {}) => posts.filter((p) => matches(p, where)),
      findUnique: async ({ where }) => posts.find((p) => p.id === where.id) || null,
      delete: async ({ where }) => { deleted.push(`post${where.id}`); }, update: async ({ where }) => posts.find((p) => p.id === where.id)
    },
    socialPostTarget: { findUnique: async ({ where }) => { const p = posts.find((x) => x.targets[0].id === where.id); return p ? { ...p.targets[0], post: p } : null; }, findMany: async () => [], updateMany: async () => ({ count: 0 }) }
  };
  const settings = new Map();
  const readSetting = async (k, f) => (settings.has(k) ? settings.get(k) : f);
  const writeSetting = async (k, v) => { settings.set(k, v); };
  const me = members.find((m) => m.id === activeId) || null;
  const getActiveMember = async () => me;
  const access = createSocialAccess({ getPrisma: () => db, getActiveMember, permissions });
  const perms = [];
  const requirePermission = async (a) => { perms.push(a); if (me && permissions.effectivePermissions(me).actions[a] === false) throw Object.assign(new Error('no'), { code: 'FORBIDDEN' }); };
  const common = { getPrisma: () => db, readSetting, writeSetting, assertPlanAllows: async () => {}, currentPlanLimits: async () => ({ social: { enabled: true, maxAccounts: null } }), requirePermission, access };
  const social = createSocialHandlers({
    ...common, secretStore: { seal: (v) => v, open: (v) => v }, ensureProfileSession: async () => {}, openUrlInSession: async () => true, openExternal: async () => {},
    planLimitError: () => new Error('limit'), tenantConfig: () => ({}), fetchOffers: async () => [], newPkce: () => ({}), newState: () => 's', startLoopback: async () => { throw Object.assign(new Error('opened'), { code: 'OPENED' }); }
  });
  social.service.stopScheduler();
  const list = createPostHandlers({ ...common, people: social.people, assertCanAccessProfile: async () => {}, accounts: social.service, dialog: {}, getMainWindow: () => null, media: { urlFor: () => '' }, background: { apply: () => ({}) }, XLSX: {}, send: () => {}, getActiveMember });
  return { social: social.handlers, posts: list.handlers, access, deleted, perms, settings };
}
const ids = (rows) => rows.map((r) => r.id);
const forbidden = (e) => e.code === 'FORBIDDEN';

test('each member lists only their own people, accounts and posts', async () => {
  const cases = {
    0: { acc: [100, 101, 102, 103, 104, 105], posts: [1, 2, 3, 4, 5], people: [10, 11, 12, 13, 14] }, // single-user mode
    1: { acc: [100, 101, 102, 103, 104, 105], posts: [1, 2, 3, 4, 5], people: [10, 11, 12, 13, 14] }, // Owner: also what belongs to nobody
    2: { acc: [100], posts: [1], people: [10] },   // Admin: their own team only
    3: { acc: [100], posts: [1], people: [10] },   // Emily
    4: { acc: [101, 105], posts: [2], people: [11, 14] }, // Haseeb: his own and one shared with him
    5: { acc: [105], posts: [], people: [14] }
  };
  for (const [who, want] of Object.entries(cases)) {
    const w = world(Number(who));
    assert.deepStrictEqual(ids((await w.social.accountsList()).accounts), want.acc, `accounts ${who}`);
    assert.deepStrictEqual(ids((await w.posts.list()).posts), want.posts, `posts ${who}`);
    assert.deepStrictEqual(ids((await w.social.peopleList()).people), want.people, `people ${who}`);
  }
});

test('a member cannot change, delete or read another person\'s posts by id', async () => {
  const w = world(3);
  for (const name of ['cancel', 'schedule', 'retry', 'remove', 'update']) await assert.rejects(w.posts[name]({ id: 2 }), forbidden, name);
  for (const name of ['libraryEdit', 'libraryDelete', 'libraryHistory']) await assert.rejects(w.posts[name]({ targetId: 20 }), forbidden, name);
  await assert.rejects(w.posts.libraryRefresh({ ids: [20] }), forbidden);
  assert.deepStrictEqual(w.deleted, []);
  assert.deepStrictEqual(await w.posts.remove({ id: 1 }), { removed: true }, 'her own post is hers to remove');
});

test('members connect and remove their own accounts, not someone else\'s; no settings.manage needed', async () => {
  const w = world(3);
  await assert.rejects(w.social.disconnect({ id: 101 }), forbidden);
  await assert.rejects(w.social.reconnect({ id: 101 }), forbidden);
  await assert.rejects(w.social.reconnect({ id: 100, profileId: 11 }), forbidden, 'cannot move her account to Haseeb');
  await assert.rejects(w.social.connect({ platform: 'x', profileId: 11 }), forbidden);
  await assert.rejects(w.social.connect({ platform: 'x' }), forbidden, 'an account without a person is the Owner\'s');
  await assert.rejects(w.social.connect({ platform: 'x', profileId: 10 }), (e) => e.code !== 'FORBIDDEN', 'her own person gets past the access check');
  assert.deepStrictEqual(await w.social.disconnect({ id: 100 }), { removed: true });
  assert.ok(!w.perms.includes('settings.manage') && w.perms.includes('social.connect'));
  await assert.rejects(w.social.credentialsSet({ x: { clientId: 'a' } }), forbidden, 'developer keys stay with Admin and up');
  const h = world(4);
  await assert.rejects(h.social.disconnect({ id: 105 }), forbidden, 'shared "use only": may post, not disconnect');
});

test('the switches in Members turn connecting and posting off for one person', async () => {
  const m = { ...members[2], permissionsJson: JSON.stringify({ actions: { 'social.post': false } }) };
  const eff = permissions.effectivePermissions(m).actions;
  assert.strictEqual(eff['social.post'], false);
  assert.strictEqual(eff['social.connect'], true);
  const w = world(3); const i = members.findIndex((x) => x.id === 3); const keep = members[i];
  members[i] = m;
  try { await assert.rejects(world(3).posts.remove({ id: 1 }), forbidden); } finally { members[i] = keep; }
  assert.ok(w);
});

test('an account connected for someone else is not taken over by a member who cannot reach them', async () => {
  const src = SRC('src/main/social/service.js');
  assert.match(src, /existing && !\(await mayTake\(existing, profileId\)\)/);
  const w = world(3); const s = await w.access.scope();
  assert.strictEqual(s.allows(11, { edit: true }), false);
  assert.strictEqual(s.allows(10, { edit: true }), true);
});

test('people: a name of their own, back to the profile title when emptied, and only for people the member may edit', async () => {
  const w = world(3);
  await w.social.personRename({ profileId: 10, name: '  Emily   Stone ' });
  let p = (await w.social.peopleList()).people[0];
  assert.deepStrictEqual([p.title, p.profileTitle, p.memberName, p.named], ['Emily Stone', 'p10@mail', 'Emily', true]);
  assert.strictEqual((await w.social.accountsList()).accounts[0].profileTitle, 'Emily Stone');
  assert.strictEqual((await w.posts.list()).posts[0].personTitle, 'Emily Stone');
  await w.social.personRename({ profileId: 10, name: '' });
  p = (await w.social.peopleList()).people[0];
  assert.strictEqual(p.title, 'p10@mail');
  await assert.rejects(w.social.personRename({ profileId: 11, name: 'x' }), forbidden);
  assert.ok(createPeople);
});

test('a profile in the Trash keeps its name in the list while it has accounts, and is gone without them', async () => {
  profiles.push({ ...prof(20, 1, 1), deletedAt: new Date() }, { ...prof(12.5, 1, 1), deletedAt: new Date() });
  profiles.find((p) => p.id === 12).deletedAt = new Date();
  try {
    const list = (await world(1).social.peopleList()).people;
    assert.deepStrictEqual(ids(list), [10, 11, 12, 13, 14]);
    assert.strictEqual(list.find((p) => p.id === 12).inTrash, true);
  } finally { profiles.splice(-2); profiles.find((p) => p.id === 12).deletedAt = null; }
});

test('the AI tools and the page use the same access rules', () => {
  const ipc = SRC('src/main/ipcHandlers.js');
  assert.match(ipc, /socialAccess\.filter\(await socialAccountsService\.list\(\)\)/);
  assert.match(ipc, /await socialAccess\.assertPerson\(input && input\.profileId\)/);
  assert.strictEqual((ipc.match(/access: socialAccess/g) || []).length, 2);
});

test('views per day are the new views of that day, not the running total', () => {
  const now = new Date(2026, 11, 30, 12).getTime(); const DAY = 864e5;
  const snap = (targetId, ago, views) => ({ targetId, capturedAt: new Date(now - ago * DAY), views, likes: 0, comments: 0, shares: 0, saves: 0, reach: 0 });
  const meta = new Map([[1, { person: 'A', platform: 'instagram' }], [2, { person: 'A', platform: 'instagram' }]]);
  const r = aggregate([snap(1, 5, 40), snap(1, 2, 100), snap(1, 1, 130), snap(2, 1, 50), snap(1, 0, 130), snap(2, 0, 20)], meta, { days: 3, nowMs: now });
  assert.deepStrictEqual(r.series.map((s) => s.totals.views), [100, 180, 150]);
  assert.deepStrictEqual(r.gained.map((s) => s.totals.views), [60, 80, 0]);
  assert.strictEqual(r.gainedTotal.views, 140);
  assert.strictEqual(r.previous.views, 40);
  assert.strictEqual(aggregate([snap(1, 0, 9)], meta, { days: 3, nowMs: now }).previous, null, 'nothing recorded before: no comparison');
});

// ---- the same filters on a real SQLite database built from the app's migrations ------------------------------------
let PrismaClient = null;
try { ({ PrismaClient } = require('@prisma/client')); new PrismaClient({ datasources: { db: { url: 'file::memory:' } } }); } catch (_) { PrismaClient = null; }
test('real database: lists, results and refresh keep to the member\'s people', { skip: PrismaClient ? false : 'the Prisma client is not generated here' }, async () => {
  const os = require('node:os');
  const { DatabaseSync } = require('node:sqlite');
  const { createPostStore } = require('../src/main/social/posts/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-acc-'));
  const file = path.join(dir, 't.db');
  const raw = new DatabaseSync(file);
  const root = path.join(__dirname, '..', 'prisma', 'migrations');
  for (const m of fs.readdirSync(root).sort()) { const f = path.join(root, m, 'migration.sql'); if (fs.existsSync(f)) raw.exec(fs.readFileSync(f, 'utf8')); }
  raw.close();
  const db = new PrismaClient({ datasources: { db: { url: `file:${file.replace(/\\/g, '/')}` } } });
  try {
    const owner = await db.member.create({ data: { name: 'Owner', role: 'OWNER' } });
    const other = await db.member.create({ data: { name: 'Second owner', role: 'OWNER' } });
    const emily = await db.member.create({ data: { name: 'Emily', role: 'OPERATOR', parentMemberId: owner.id } });
    const mk = (title, ownerMemberId, assignedMemberId) => db.profile.create({ data: { title, dataDirName: title, ownerMemberId, assignedMemberId } });
    const a = await mk('emily', owner.id, emily.id); const b = await mk('haseeb', owner.id, owner.id); const c = await mk('foreign', other.id, other.id);
    for (const [title, profileId] of [['e', a.id], ['h', b.id], ['f', c.id], ['gone', 9999], ['none', null]]) {
      await db.socialPost.create({ data: { title, profileId, videoPath: 'v.mp4', status: 'done', scheduledAt: new Date(), targets: { create: [{ platform: 'x', status: 'published', publishedAt: new Date() }] } } });
    }
    const store = createPostStore(db);
    const seen = async (member) => {
      const s = await createSocialAccess({ getPrisma: () => db, getActiveMember: async () => member, permissions }).scope();
      const scope = s ? s.where : null;
      const posts = (await store.listPosts({ scope })).map((p) => p.title).sort();
      const published = (await store.listPublished({ scope })).map((t) => t.post.title).sort();
      assert.deepStrictEqual(posts, published);
      assert.deepStrictEqual((await store.listPosts({ scope, profileId: b.id })).map((p) => p.title), posts.includes('h') ? ['h'] : [], 'the person filter cannot widen the scope');
      return posts;
    };
    assert.deepStrictEqual(await seen(null), ['e', 'f', 'gone', 'h', 'none']);
    assert.deepStrictEqual(await seen(owner), ['e', 'gone', 'h', 'none']);
    assert.deepStrictEqual(await seen(emily), ['e']);
  } finally { await db.$disconnect(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('teams: only a higher role holds a team, inside what the actor manages, never in a circle', () => {
  const m = [...members, { id: 6, name: 'Stranger', role: 'ADMIN', parentMemberId: null }];
  const by = (id) => m.find((x) => x.id === id);
  const no = (actor, target, parent) => permissions.teamMoveDenial(m, by(actor) || null, by(target), parent == null ? null : by(parent));
  assert.strictEqual(no(1, 4, 2), null, 'Haseeb into Ali\'s team');
  assert.strictEqual(no(1, 3, 1), null, 'Emily back under the Owner');
  assert.ok(no(1, 2, 3), 'an Admin cannot be under an Operator');
  assert.ok(no(1, 2, 5), 'nor under another Admin');
  assert.ok(no(1, 3, 6), 'nor in a team outside the workspace tree');
  assert.ok(no(1, 3, null), 'an Owner may not cut someone loose');
  assert.strictEqual(no(0, 3, null), null, 'the Super Admin may');
  assert.ok(no(2, 4, 2), 'Ali cannot take someone he does not manage');
  assert.ok(no(1, 1, 2), 'the Owner has no team above them');
  const loop = [{ id: 1, role: 'OWNER', parentMemberId: null }, { id: 2, role: 'MANAGER', parentMemberId: 1 }, { id: 3, role: 'ADMIN', parentMemberId: 2 }];
  assert.ok(permissions.teamMoveDenial(loop, loop[0], loop[1], loop[2]), 'no circle');
  const ipc = SRC('src/main/ipcHandlers.js');
  assert.match(ipc, /if \(input\.parentMemberId !== undefined\) \{\s*await requirePermission\('members\.delete'\);/);
});

test('gains per person add up to the total', () => {
  const now = new Date(2026, 11, 30, 12).getTime(); const DAY = 864e5;
  const snap = (targetId, ago, views) => ({ targetId, capturedAt: new Date(now - ago * DAY), views, likes: views / 10, comments: 0, shares: 0, saves: 0, reach: 0 });
  const meta = new Map([[1, { person: 'Emily', profileId: 10, platform: 'x' }], [2, { person: 'Emily', profileId: 11, platform: 'x' }], [3, { person: '', profileId: null, platform: 'x' }]]);
  const r = aggregate([snap(1, 5, 40), snap(1, 1, 100), snap(2, 1, 30), snap(2, 0, 90), snap(3, 0, 10)], meta, { days: 3, nowMs: now });
  assert.deepStrictEqual(Object.keys(r.gainedByPerson).sort(), ['', '10', '11'], 'two people with one name stay apart');
  const sum = (k) => Object.values(r.gainedByPerson).reduce((n, p) => n + p.totals[k], 0);
  assert.strictEqual(sum('views'), r.gainedTotal.views); assert.strictEqual(sum('likes'), r.gainedTotal.likes);
  assert.deepStrictEqual(r.gainedByPerson[11].views, [0, 30, 60]);
});
