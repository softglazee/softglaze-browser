'use strict';
// Follow-ups: the Super Admin takes part like an Owner, images are encrypted at rest with the database,
// the workspace backup carries the images, mute, retention at start, Discuss in the editors.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createHarness, defaultMembers } = require('./helpers/teamHarness');
const { createFiles, MAGIC } = require('../src/main/team/files');
const { exportWorkspaceArchive, restoreWorkspaceArchive } = require('../src/main/profileArchive');
const permissions = require('../src/main/permissions');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const SA = () => ({ ...permissions.SUPER_ADMIN });
const rejects = (p, code) => assert.rejects(p, (e) => (code ? e.code === code : true));
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);

test('Super Admin: posts, reads every thread, creates channels, announces, moderates, shows as "Super Admin"', async () => {
  const members = [...defaultMembers(), SA()];
  const h = createHarness({ members }); const s = h.service; const sa = SA();
  assert.equal((await s.summary(sa)).state, 'ok');
  assert.equal((await s.summary(sa)).viewerIsOwner, true);
  const general = (await s.listConversations(sa)).channels[0];
  const m = await s.send(sa, { conversationId: general.id, body: 'Hello from the source owner' });
  assert.equal(m.author.name, 'Super Admin');
  assert.equal(m.author.former, false);
  assert.equal((await s.readMessages(h.as(4), { conversationId: general.id })).messages[0].author.name, 'Super Admin');
  // a profile nobody else but the Admin sees
  await s.send(h.as(2), { subjectType: 'profile', subjectId: 2, body: 'admin only' });
  assert.equal((await s.openThread(sa, { subjectType: 'profile', subjectId: 2 })).messages.length, 1);
  await s.createChannel(sa, { title: 'owner-room' });
  const a = await s.send(sa, { kind: 'announcement', body: 'From the Super Admin' });
  assert.equal(a.pinned, true);
  assert.equal((await s.summary(h.as(4))).unread.inbox, 1);
  await s.deleteMessage(sa, { id: (await s.readMessages(sa, { conversationId: general.id })).messages[0].id }).catch(() => {});
  const other = await s.send(h.as(4), { conversationId: general.id, body: 'moderate me' });
  await s.hideMessage(sa, { id: other.id });
  await s.deleteMessage(sa, { id: other.id });
  assert.ok(h.state.audit.some((x) => x.action === 'team.message.delete'));
  // private messages: the Super Admin reads other people's, read-only, with the same notice flag; and has its own
  const dm = await s.openDirect(h.as(4), { memberId: 5 });
  await s.send(h.as(4), { conversationId: dm.id, body: 'private' });
  const view = await s.readMessages(sa, { conversationId: dm.id });
  assert.deepEqual([view.ownerView, view.canPost, view.ownerCanRead], [true, false, true]);
  await rejects(s.send(sa, { conversationId: dm.id, body: 'x' }), 'FORBIDDEN');
  const own = await s.openDirect(sa, { memberId: 4 });
  await s.send(sa, { conversationId: own.id, body: 'hi Omar' });
  assert.equal((await s.readMessages(h.as(4), { conversationId: own.id })).messages[0].author.name, 'Super Admin');
  assert.equal((await s.listConversations(h.as(2))).ownerView.length, 0);
  // tasks, settings, access approvals
  assert.equal((await s.tasks.create(sa, { title: 'for Omar', assigneeId: 4, subjectType: 'profile', subjectId: 2 })).assignee.id, 4);
  assert.equal((await s.setSettings(sa, { retentionDays: 90 })).retentionDays, 90);
  const req = await s.requestAccess(h.as(4), { profileId: 2 });
  await s.decideAccessRequest(sa, { requestId: req.id, approve: true });
  assert.equal(h.state.grants[0].grantedBy, -1);
});

test('a signed-out single-user workspace keeps the explainer', async () => {
  const h = createHarness();
  assert.equal((await h.service.summary(null)).state, 'no-member');
  await rejects(h.service.listConversations(null), 'FORBIDDEN');
});

test('the Super Admin is wired: listed once it has written, unrestricted on profiles, grants without a member id', () => {
  const reg = read('src', 'main', 'team', 'register.js');
  assert.match(reg, /permissions\.SUPER_ADMIN/);
  const ipc = read('src', 'main', 'ipcHandlers.js');
  assert.match(ipc, /approver\.role === 'SUPER_ADMIN'/);
  assert.match(ipc, /grantedBy > 0 \? grantedBy : null/);
  assert.match(read('src', 'main', 'team', 'subjects.js'), /actor\.role === 'SUPER_ADMIN' \|\| permissions\.profileRowAccessible/);
});

function fakeSealer(available = true) {
  return { isAvailable: () => available, seal: (v) => `enc:v1:${Buffer.from(v).toString('base64')}`, open: (v) => Buffer.from(v.slice(7), 'base64').toString() };
}
const UIDS = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];

test('images are encrypted at rest while the database is, plain otherwise, and old files stay readable', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-teamfiles-'));
  let on = false;
  const f = createFiles({ dir: () => dir, encrypt: () => on, sealer: fakeSealer() });
  assert.equal(f.encrypting(), false);
  await f.write(UIDS[0], 'image/png', PNG);
  assert.ok(fs.readFileSync(path.join(dir, `${UIDS[0]}.png`)).equals(PNG), 'plain while the database is not encrypted');
  on = true;
  assert.equal(f.encrypting(), true);
  await f.write(UIDS[1], 'image/png', PNG);
  const raw = fs.readFileSync(path.join(dir, `${UIDS[1]}.png`));
  assert.ok(raw.subarray(0, MAGIC.length).equals(MAGIC));
  assert.equal(raw.includes(PNG.subarray(8)), false, 'no image bytes on disk');
  assert.ok((await f.read(UIDS[1], 'image/png')).equals(PNG));
  assert.ok((await f.read(UIDS[0], 'image/png')).equals(PNG), 'the older plain file still opens');
  assert.ok(fs.existsSync(path.join(dir, '.key')));
  assert.equal(fs.readFileSync(path.join(dir, '.key'), 'utf8').startsWith('enc:v1:'), true, 'the key is sealed, not stored in the clear');
  // a fresh instance (next start) opens it with the sealed key; turning encryption off later still reads it
  on = false;
  const again = createFiles({ dir: () => dir, encrypt: () => on, sealer: fakeSealer() });
  assert.ok((await again.read(UIDS[1], 'image/png')).equals(PNG));
  // a tampered file or another key reads as nothing
  fs.writeFileSync(path.join(dir, `${UIDS[1]}.png`), Buffer.concat([raw.subarray(0, raw.length - 1), Buffer.from([raw[raw.length - 1] ^ 1])]));
  assert.equal(await again.read(UIDS[1], 'image/png'), null);
  fs.writeFileSync(path.join(dir, `${UIDS[1]}.png`), raw);
  fs.writeFileSync(path.join(dir, '.key'), `enc:v1:${crypto.randomBytes(32).toString('base64')}`);
  const other = createFiles({ dir: () => dir, encrypt: () => false, sealer: fakeSealer() });
  assert.equal(await other.read(UIDS[1], 'image/png'), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('with the database encrypted and no OS key store, an image is refused rather than written in the clear', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-teamfiles-'));
  const f = createFiles({ dir: () => dir, encrypt: () => true, sealer: fakeSealer(false) });
  assert.equal(f.encrypting(), false);
  await assert.rejects(f.write(UIDS[0], 'image/png', PNG));
  assert.equal(fs.existsSync(path.join(dir, `${UIDS[0]}.png`)), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Settings tells whether images are encrypted; the wiring uses the database flag and the OS key store', async () => {
  const h = createHarness();
  assert.equal((await h.service.getSettings(h.as(1))).filesEncrypted, false);
  const ipc = read('src', 'main', 'ipcHandlers.js');
  assert.match(ipc, /encryptFiles: \(\) => database\.isDbEncryptionEnabled\(\)/);
  assert.match(ipc, /sealer: secretStore/);
  assert.match(read('src', 'renderer', 'components', 'team', 'TeamHubSettings.jsx'), /settings\.filesEncrypted.*settings\.filesPlain/);
});

test('the workspace backup carries Team Hub images (decrypted inside the password envelope) and restore returns them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-wsbackup-'));
  const dbPath = path.join(dir, 'softglaze.sqlite');
  fs.writeFileSync(dbPath, Buffer.concat([Buffer.from('SQLite format 3 '), crypto.randomBytes(2048)]));
  const out = path.join(dir, 'ws.sgzw');
  const res = await exportWorkspaceArchive({ dbPath, settings: [], teamFiles: [{ uid: UIDS[0], mime: 'image/png', data: PNG }], password: 'backup-pass-1', outPath: out });
  assert.equal(res.teamFilesCount, 1);
  assert.equal(fs.readFileSync(out).includes(PNG.subarray(8)), false, 'the envelope is opaque');
  const back = await restoreWorkspaceArchive(out, 'backup-pass-1');
  assert.equal(back.teamFiles.length, 1);
  assert.ok(back.teamFiles[0].data.equals(PNG));
  assert.equal(back.teamFiles[0].uid, UIDS[0]);
  // an older backup without images restores with an empty list
  const old = await exportWorkspaceArchive({ dbPath, password: 'backup-pass-1', outPath: path.join(dir, 'old.sgzw') });
  assert.equal(old.teamFilesCount, 0);
  assert.deepEqual((await restoreWorkspaceArchive(path.join(dir, 'old.sgzw'), 'backup-pass-1')).teamFiles, []);
  fs.rmSync(dir, { recursive: true, force: true });
  const ipc = read('src', 'main', 'ipcHandlers.js');
  assert.match(ipc, /exportWorkspaceArchive\(\{ dbPath, settings, teamFiles,/);
  assert.match(ipc, /for \(const f of restored\.teamFiles/);
});

test('mute: listed on channels and private messages, and a muted conversation leaves the badge', async () => {
  const h = createHarness(); const s = h.service;
  const dm = await s.openDirect(h.as(4), { memberId: 5 });
  await s.send(h.as(4), { conversationId: dm.id, body: 'psst' });
  assert.equal((await s.summary(h.as(5))).unread.direct, 1);
  assert.equal((await s.listConversations(h.as(5))).direct[0].muted, false);
  await s.setMuted(h.as(5), { conversationId: dm.id, muted: true });
  assert.equal((await s.listConversations(h.as(5))).direct[0].muted, true);
  assert.equal((await s.summary(h.as(5))).unread.direct, 0);
  const general = (await s.listConversations(h.as(5))).channels[0];
  await s.setMuted(h.as(5), { conversationId: general.id, muted: true });
  assert.equal((await s.listConversations(h.as(5))).channels[0].muted, true);
  await s.setMuted(h.as(5), { conversationId: general.id, muted: false });
  assert.equal((await s.listConversations(h.as(5))).channels[0].muted, false);
  const tab = read('src', 'renderer', 'components', 'team', 'ConversationsTab.jsx');
  assert.match(tab, /teamCall\('mute'/);
  assert.match(tab, /muteControl/);
});

test('retention runs once at app start, after the database is ready', () => {
  const ipc = read('src', 'main', 'ipcHandlers.js');
  const start = ipc.indexOf('async function afterDbReady()');
  const body = ipc.slice(start, ipc.indexOf('\n}\n', start));
  assert.match(body, /teamHubRuntime\.service\.runRetention\(\)/);
});

test('Discuss sits in the profile, proxy, group and macro editors', () => {
  assert.match(read('src', 'renderer', 'pages', 'ProfilesPage.jsx'), /isEditing && <DiscussButton type="profile"/);
  assert.match(read('src', 'renderer', 'pages', 'ProxyPoolPage.jsx'), /isEditing && <DiscussButton type="proxy" id=\{proxyForm\.id\}/);
  assert.match(read('src', 'renderer', 'pages', 'AutomationPage.jsx'), /macro && <DiscussButton type="macro" id=\{macro\.id\}/);
  const g = read('src', 'renderer', 'pages', 'GroupsPage.jsx');
  assert.equal((g.match(/<DiscussButton type="group"/g) || []).length, 2, 'row and rename editor');
});
