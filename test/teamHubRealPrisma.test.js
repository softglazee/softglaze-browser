'use strict';
// Team Hub on the REAL Prisma client and a real SQLite file. Prisma reads columns declared INTEGER as 32-bit in
// raw queries, so an epoch-millisecond time (Date.now() is about 1.8e12) failed on the first release with "does not
// fit in an INT column". The Team Hub tables must declare every time column BIGINT. The client is generated into a
// throwaway folder inside the repo (never into the shared node_modules client) and removed afterwards.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHarness, statementsOf, MIGRATIONS } = require('./helpers/teamHarness');
const { fromPrisma, createClock } = require('../src/main/team/store');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, '.tmp-team-prisma'); // git-ignored; the query engine stays loaded until exit, so removal is best effort
const rmQuiet = (p) => { try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { /* locked on Windows until the process exits */ } };
const DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-realprisma-'));
const FIX = '20261219000000_team_hub_bigint';
let Client = null;
let skip = false;

test.before(() => {
  rmQuiet(OUT);
  try {
    fs.mkdirSync(OUT, { recursive: true });
    let schema = fs.readFileSync(path.join(ROOT, 'prisma', 'schema.prisma'), 'utf8');
    schema = schema.replace(/binaryTargets\s*=\s*\[[^\]]*\]/, 'binaryTargets = ["native"]')
      .replace(/provider\s*=\s*"prisma-client-js"/, `provider = "prisma-client-js"\n  output = "${path.join(OUT, 'client').replace(/\\/g, '/')}"`);
    const schemaPath = path.join(OUT, 'schema.prisma');
    fs.writeFileSync(schemaPath, schema);
    execFileSync(process.execPath, [path.join(ROOT, 'node_modules', 'prisma', 'build', 'index.js'), 'generate', '--schema', schemaPath], { cwd: ROOT, stdio: 'pipe', env: { ...process.env, DATABASE_URL: 'file:./unused.db' }, timeout: 120000 });
    ({ PrismaClient: Client } = require(path.join(OUT, 'client')));
  } catch (e) { skip = `Prisma client could not be generated here: ${String(e.message).slice(0, 120)}`; }
});
test.after(() => {
  rmQuiet(OUT);
  rmQuiet(DB_DIR);
});

async function open(name, upTo) {
  const url = `file:${path.join(DB_DIR, name).replace(/\\/g, '/')}?connection_limit=1`; // one connection, as the app's migrator (one transaction) uses: schema changes split over pooled connections flake
  const client = new Client({ datasources: { db: { url } } });
  const folders = fs.readdirSync(MIGRATIONS, { withFileTypes: true }).filter((d) => d.isDirectory() && /^\d{14}_/.test(d.name)).map((d) => d.name).sort();
  for (const f of folders) {
    if (upTo && f > upTo) break;
    for (const s of statementsOf(fs.readFileSync(path.join(MIGRATIONS, f, 'migration.sql'), 'utf8'))) await client.$executeRawUnsafe(`${s};`);
  }
  return client;
}

async function exercise(client) {
  const h = createHarness({ db: fromPrisma(() => client), now: createClock() }); // real Date.now() values
  const s = h.service;
  const general = (await s.listConversations(h.as(4))).channels[0];
  const ch = await s.createChannel(h.as(2), { title: 'ops' });
  const m = await s.send(h.as(4), { conversationId: general.id, body: 'hello real prisma proxy' });
  assert.ok(m.createdAt > 2 ** 31, 'a real millisecond time');
  assert.equal((await s.readMessages(h.as(5), { conversationId: general.id })).messages[0].body, 'hello real prisma proxy');
  await s.send(h.as(4), { conversationId: ch.id, body: 'in ops' });
  const dm = await s.openDirect(h.as(4), { memberId: 5 });
  await s.send(h.as(4), { conversationId: dm.id, body: 'private note' });
  assert.equal((await s.summary(h.as(5))).unread.direct, 1);
  assert.equal((await s.listConversations(h.as(1))).ownerView.length, 1);
  assert.equal((await s.listConversations(h.as(5))).direct.length, 1);
  await s.markRead(h.as(5), { conversationId: dm.id });
  const a = await s.send(h.as(2), { kind: 'announcement', body: 'Maintenance', requireAck: true });
  await s.ackAnnouncement(h.as(4), { id: a.id });
  assert.equal((await s.listAnnouncements(h.as(4))).messages[0].acked, true);
  assert.equal((await s.announcementReaders(h.as(2), { id: a.id })).read.length, 1);
  const task = await s.tasks.create(h.as(3), { title: 'warm up Shop A', assigneeId: 4, subjectType: 'profile', subjectId: 1, dueAt: Date.now() + 86400000 });
  await s.tasks.update(h.as(4), { id: task.id, status: 'done' });
  assert.equal((await s.tasks.list(h.as(4), { scope: 'mine' }))[0].status, 'done');
  await s.send(h.as(3), { subjectType: 'profile', subjectId: 1, body: 'thread comment @Omar', mentions: [4] });
  assert.ok((await s.listInbox(h.as(4))).length >= 3);
  assert.equal((await s.search(h.as(4), { q: 'proxy' })).messages.length, 1);
  await s.send(h.as(2), { kind: 'handoff', body: 'handoff note' });
  assert.equal((await s.listHandoffs(h.as(4))).length, 1);
  await s.setSettings(h.as(1), { retentionDays: 365 });
  assert.deepEqual(await s.runRetention(), { removed: 0 });
}

test('on the fixed schema every Team Hub action works with real Date.now() values', async (ctx) => {
  if (skip) return ctx.skip(skip);
  const client = await open('new.db');
  try { await exercise(client); } finally { await client.$disconnect(); }
});

test('on the first release schema (INTEGER time columns) the same actions fail', async (ctx) => {
  if (skip) return ctx.skip(skip);
  const client = await open('old.db', '20261218000000_team_hub');
  try { await assert.rejects(exercise(client), /does not fit|INT column|Conversion failed/i); } finally { await client.$disconnect(); }
});

test('the fix migration keeps the rows of a workspace that already has the old tables', async (ctx) => {
  if (skip) return ctx.skip(skip);
  const client = await open('upgrade.db', '20261218000000_team_hub');
  const t = 1797296662484;
  try {
    // SQLite itself accepts the big value; only the 32-bit read fails, so old rows exist with real times.
    await client.$executeRawUnsafe(`INSERT INTO "Conversation" ("uid","kind","subjectType","title","createdAt") VALUES ('c1','channel','none','general',${t})`);
    await client.$executeRawUnsafe(`INSERT INTO "Message" ("uid","conversationId","authorId","body","bodyFold","createdAt") VALUES ('m1',1,4,'Old hello','old hello',${t}), ('m2',1,5,'Second','second',${t + 1})`);
    await client.$executeRawUnsafe(`INSERT INTO "ConversationMember" ("conversationId","memberId","lastReadAt","joinedAt") VALUES (1,4,${t},${t})`);
    await client.$executeRawUnsafe(`INSERT INTO "Task" ("uid","title","createdAt","updatedAt","dueAt") VALUES ('t1','Old task',${t},${t},${t + 5})`);
    for (const st of statementsOf(fs.readFileSync(path.join(MIGRATIONS, FIX, 'migration.sql'), 'utf8'))) await client.$executeRawUnsafe(`${st};`);
    const store = fromPrisma(() => client);
    const msgs = await store.all('SELECT "id","uid","body","createdAt" FROM "Message" ORDER BY "id"');
    assert.deepEqual(msgs.map((m) => [m.id, m.uid, m.body, m.createdAt]), [[1, 'm1', 'Old hello', t], [2, 'm2', 'Second', t + 1]]);
    assert.equal(typeof msgs[0].createdAt, 'number', 'BigInt results become plain numbers');
    assert.equal((await store.get('SELECT "dueAt" FROM "Task"')).dueAt, t + 5);
    assert.equal((await store.get('SELECT "lastReadAt" FROM "ConversationMember"')).lastReadAt, t);
    // the unique keys and the id counter survived the rebuild
    await assert.rejects(client.$executeRawUnsafe(`INSERT INTO "Message" ("uid","conversationId","body","createdAt") VALUES ('m1',1,'dup',${t})`));
    const next = await store.insert(`INSERT INTO "Message" ("uid","conversationId","body","createdAt") VALUES ('m3',1,'new',${t + 2})`);
    assert.equal(next, 3);
    const idx = (await store.all(`SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'Message_%'`)).map((r) => r.name);
    assert.ok(idx.includes('Message_uid_key') && idx.includes('Message_conversationId_id_idx'));
    // and Team Hub itself reads the upgraded workspace
    const h = createHarness({ db: store, now: createClock() });
    assert.equal((await h.service.readMessages(h.as(4), { conversationId: 1 })).messages.length, 3);
  } finally { await client.$disconnect(); }
});

test('no Team Hub time column is declared INTEGER after the fix migration', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const { migrate } = require('./helpers/teamHarness');
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const TIME = /At$/;
  for (const table of ['Conversation', 'ConversationMember', 'Message', 'MessageAck', 'Task', 'AccessRequest', 'InboxItem', 'TeamFile']) {
    for (const c of db.prepare(`PRAGMA table_info("${table}")`).all()) if (TIME.test(c.name)) assert.equal(c.type, 'BIGINT', `${table}.${c.name}`);
  }
});
