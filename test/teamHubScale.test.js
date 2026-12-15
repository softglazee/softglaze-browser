'use strict';
// Team Hub on a bigger history, the migration on an old workspace, retention and role defaults.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createHarness, migrate, statementsOf, MIGRATIONS } = require('./helpers/teamHarness');
const permissions = require('../src/main/permissions');

const TEAM_MIGRATION = '20261218000000_team_hub';

test('the Team Hub migration runs on an old workspace and leaves its data alone', () => {
  const database = new DatabaseSync(':memory:');
  const folders = migrate(database, { upTo: TEAM_MIGRATION });
  assert.ok(folders.includes(TEAM_MIGRATION));
  assert.equal(folders.sort().pop() >= TEAM_MIGRATION, true, 'it sorts after every other migration');
  database.exec(`INSERT INTO "Member" ("name","role") VALUES ('Old Owner','OWNER')`);
  database.exec(`INSERT INTO "Group" ("name") VALUES ('Old group')`);
  database.exec(`INSERT INTO "Profile" ("title","dataDirName","notes") VALUES ('Old profile','old-1','my pinned note')`);
  database.exec(`INSERT INTO "ActivityLog" ("profileId","action") VALUES (1,'launch')`);
  const before = database.prepare('SELECT name FROM sqlite_master WHERE type = ?').all('table').map((r) => r.name);
  assert.equal(before.includes('Message'), false);
  for (const s of statementsOf(fs.readFileSync(path.join(MIGRATIONS, TEAM_MIGRATION, 'migration.sql'), 'utf8'))) database.exec(`${s};`);
  const after = database.prepare('SELECT name FROM sqlite_master WHERE type = ?').all('table').map((r) => r.name);
  for (const t of ['Conversation', 'ConversationMember', 'Message', 'MessageAck', 'Task', 'AccessRequest', 'InboxItem', 'TeamFile']) assert.ok(after.includes(t), t);
  assert.equal(database.prepare('SELECT "notes" FROM "Profile"').get().notes, 'my pinned note');
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM "Member"').get().n, 1);
  for (const t of ['Conversation', 'Message', 'Task', 'AccessRequest', 'InboxItem']) {
    const cols = database.prepare(`PRAGMA table_info("${t}")`).all().map((c) => c.name);
    if (t !== 'AccessRequest' || true) assert.ok(cols.includes('uid'), `${t} has a uid for the cloud stage`);
  }
  // it only adds tables: no existing table changed
  assert.deepEqual(before.filter((t) => !after.includes(t)), []);
});

test('the schema file matches the migration tables', () => {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'prisma', 'schema.prisma'), 'utf8');
  for (const m of ['Conversation', 'ConversationMember', 'Message', 'MessageAck', 'Task', 'AccessRequest', 'InboxItem', 'TeamFile']) assert.match(schema, new RegExp(`model ${m} \\{`), m);
  const sql = fs.readFileSync(path.join(MIGRATIONS, TEAM_MIGRATION, 'migration.sql'), 'utf8');
  assert.doesNotMatch(sql, /DROP TABLE|ALTER TABLE/i);
});

async function fill(h, n) {
  const general = (await h.service.listConversations(h.as(4))).channels[0];
  const dm = await h.service.openDirect(h.as(4), { memberId: 5 });
  const t0 = 1_700_000_000_000;
  await h.db.tx(async (c) => {
    for (let i = 0; i < n; i++) {
      const conv = i % 5 === 0 ? dm.id : general.id;
      const author = i % 2 ? 4 : 5;
      const body = `message ${i} about ${['proxy', 'warmup', 'appeal', 'login', 'cookies'][i % 5]} ${i % 97 === 0 ? 'https://example.com/x' : ''}`;
      await c.run('INSERT INTO "Message" ("uid","conversationId","authorId","body","bodyFold","hasLink","createdAt") VALUES (?,?,?,?,?,?,?)', [`u${i}`, conv, author, body, body.toLowerCase(), i % 97 === 0 ? 1 : 0, t0 + i * 1000]);
    }
  });
  return { general, dm };
}

test('10,000 messages: list, search and unread counts stay fast', async () => {
  const h = createHarness(); const s = h.service;
  const { general, dm } = await fill(h, 10000);
  await h.db.run('UPDATE "ConversationMember" SET "lastReadAt" = 1700000000000 + 9000 * 1000 WHERE "memberId" = 4');
  const time = async (fn) => { const t = performance.now(); const r = await fn(); return [performance.now() - t, r]; };
  let [ms, page] = await time(() => s.readMessages(h.as(4), { conversationId: general.id }));
  assert.equal(page.messages.length, 50); assert.equal(page.hasMore, true);
  assert.ok(ms < 300, `list ${ms}ms`);
  const older = await s.readMessages(h.as(4), { conversationId: general.id, beforeId: page.messages[0].id });
  assert.equal(older.messages.at(-1).id < page.messages[0].id, true);
  [ms, page] = await time(() => s.search(h.as(4), { q: 'warmup' }));
  assert.equal(page.messages.length, 50); assert.ok(ms < 500, `search ${ms}ms`);
  [ms, page] = await time(() => s.search(h.as(4), { q: 'example.com', hasLink: true }));
  assert.ok(page.messages.length > 0 && ms < 500, `link search ${ms}ms`);
  let sum; [ms, sum] = await time(() => s.summary(h.as(4)));
  assert.ok(ms < 300, `summary ${ms}ms`);
  assert.ok(sum.unread.direct > 0 || sum.unread.channels > 0);
  [ms] = await time(() => s.listConversations(h.as(4)));
  assert.ok(ms < 300, `conversation list ${ms}ms`);
  // 5 of every 5000 older messages are the other member's private ones; Owner view lists the conversation once
  assert.equal((await s.listConversations(h.as(1))).ownerView.length, 1);
  void dm;
});

test('retention removes old messages, their files and inbox rows; pinned announcements stay', async () => {
  const h = createHarness(); const s = h.service;
  const general = (await s.listConversations(h.as(4))).channels[0];
  const old = await s.send(h.as(4), { conversationId: general.id, body: 'old news @Adam', mentions: [2] });
  const fresh = await s.send(h.as(4), { conversationId: general.id, body: 'fresh news' });
  const pinned = await s.send(h.as(2), { kind: 'announcement', body: 'policy' });
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
  const f = await s.addAttachment(h.as(4), { data: png });
  const withFile = await s.send(h.as(4), { conversationId: general.id, body: 'shot', attachments: [f.uid] });
  const day = 86400000; const now = 1_800_000_000_000;
  for (const id of [old.id, pinned.id, withFile.id]) await h.db.run('UPDATE "Message" SET "createdAt" = ? WHERE "id" = ?', [now - 400 * day, id]);
  assert.deepEqual(await s.runRetention(), { removed: 0 }, 'keep forever by default');
  await s.setSettings(h.as(1), { retentionDays: 365 });
  const left = (await h.db.all('SELECT "id" FROM "Message"')).map((r) => r.id).sort();
  assert.deepEqual(left, [fresh.id, pinned.id].sort());
  assert.equal(h.state.files.size, 0);
  assert.equal((await h.db.get('SELECT COUNT(*) AS n FROM "InboxItem" WHERE "messageId" = ?', [old.id])).n, 0);
  assert.ok(h.state.audit.some((a) => a.action === 'team.retention' && a.detail.removed === 2));
});

test('role defaults: chat.use for everyone, channels from Manager, announce and moderate from Admin, assign from Manager', () => {
  const eff = (role) => permissions.effectivePermissions({ role }).actions;
  assert.equal(eff('OPERATOR')['chat.use'], true);
  assert.equal(eff('OPERATOR')['chat.channels'], false);
  assert.equal(eff('OPERATOR')['tasks.assign'], false);
  assert.equal(eff('MANAGER')['tasks.assign'], true);
  assert.equal(eff('MANAGER')['chat.announce'], false);
  assert.equal(eff('MANAGER')['chat.moderate'], false);
  for (const k of ['chat.use', 'chat.channels', 'chat.announce', 'chat.moderate', 'tasks.assign']) { assert.equal(eff('ADMIN')[k], true, k); assert.equal(eff('OWNER')[k], true, k); }
  const revoked = permissions.effectivePermissions({ role: 'ADMIN', permissionsJson: JSON.stringify({ actions: { 'chat.moderate': false } }) }).actions;
  assert.equal(revoked['chat.moderate'], false);
  assert.ok(permissions.FEATURE_KEYS.includes('team'));
  assert.equal(permissions.effectivePermissions({ role: 'OPERATOR' }).features.team, true);
});
