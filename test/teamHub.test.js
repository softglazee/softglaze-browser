'use strict';
// Team Hub rules per role: threads on shared and not-shared profiles, private messages and the Owner's
// read-only view, announcements, share cards with and without access, the secret guard in the send path,
// edit windows, moderation, tasks, access requests, suspended and deleted members.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./helpers/teamHarness');

const rejects = (p, code) => assert.rejects(p, (e) => (code ? e.code === code : true));

test('a thread on a profile is visible only to members who can see that profile', async () => {
  const h = createHarness(); const s = h.service;
  await s.send(h.as(2), { subjectType: 'profile', subjectId: 2, body: 'Admin-only note about Shop B' });
  await s.send(h.as(4), { subjectType: 'profile', subjectId: 1, body: 'Shared profile note' });
  assert.equal((await s.openThread(h.as(4), { subjectType: 'profile', subjectId: 1 })).messages.length, 1);
  await rejects(s.openThread(h.as(4), { subjectType: 'profile', subjectId: 2 }), 'NO_ACCESS');
  await rejects(s.send(h.as(4), { subjectType: 'profile', subjectId: 2, body: 'hello' }), 'NO_ACCESS');
  const conv = await h.db.get('SELECT id FROM "Conversation" WHERE "subjectId" = 2');
  await rejects(s.readMessages(h.as(4), { conversationId: conv.id }), 'NO_ACCESS');
  assert.equal((await s.openThread(h.as(1), { subjectType: 'profile', subjectId: 2 })).messages.length, 1);
  // the comment counts only include threads the reader can see
  assert.deepEqual(await s.threadCounts(h.as(4), { subjectType: 'profile' }), { 1: { comments: 1, openTasks: 0 } });
  assert.equal(Object.keys(await s.threadCounts(h.as(2), { subjectType: 'profile' })).length, 2);
});

test('losing access to a profile closes its thread; the pinned note comes from the profile', async () => {
  const h = createHarness(); const s = h.service;
  await s.setPinnedNote(h.as(4), { subjectId: 1, text: 'Pinned' });
  assert.equal((await s.openThread(h.as(4), { subjectType: 'profile', subjectId: 1 })).pinnedNote.text, 'Pinned');
  h.state.items['profile:1'].visibleTo = [1, 2];
  await rejects(s.openThread(h.as(4), { subjectType: 'profile', subjectId: 1 }), 'NO_ACCESS');
});

test('private messages: only the two members, the Owner reads without writing, Admins cannot', async () => {
  const h = createHarness(); const s = h.service;
  const { id } = await s.openDirect(h.as(4), { memberId: 5 });
  await s.send(h.as(4), { conversationId: id, body: 'private hello' });
  assert.equal((await s.readMessages(h.as(5), { conversationId: id })).messages.length, 1);
  await rejects(s.readMessages(h.as(2), { conversationId: id }), 'FORBIDDEN');
  await rejects(s.readMessages(h.as(3), { conversationId: id }), 'FORBIDDEN');
  const owner = await s.readMessages(h.as(1), { conversationId: id });
  assert.equal(owner.ownerView, true);
  assert.equal(owner.canPost, false);
  assert.equal(owner.ownerCanRead, true, 'the notice flag is on every private conversation');
  await rejects(s.send(h.as(1), { conversationId: id, body: 'sneaky' }), 'FORBIDDEN');
  assert.ok(h.state.audit.some((a) => a.action === 'team.dm.owner-view'), 'the Owner opening it is logged');
  assert.equal((await s.listConversations(h.as(1))).ownerView.length, 1);
  assert.equal((await s.listConversations(h.as(2))).ownerView.length, 0);
  assert.equal((await s.listConversations(h.as(4))).direct.length, 1);
  // private messages never appear in anyone else's search
  assert.equal((await s.search(h.as(2), { q: 'private hello' })).messages.length, 0);
  assert.equal((await s.search(h.as(5), { q: 'private hello' })).messages.length, 1);
});

test('a private message to a suspended member is refused; suspended members lose access at once', async () => {
  const h = createHarness(); const s = h.service;
  await rejects(s.openDirect(h.as(4), { memberId: 6 }), 'RECIPIENT_INACTIVE');
  const { id } = await s.openDirect(h.as(4), { memberId: 5 });
  await s.send(h.as(4), { conversationId: id, body: 'hi' });
  h.as(5).status = 'suspended';
  await rejects(s.readMessages(h.as(5), { conversationId: id }), 'FORBIDDEN');
  await rejects(s.send(h.as(4), { conversationId: id, body: 'still there?' }), 'RECIPIENT_INACTIVE');
  assert.equal((await s.summary(h.as(5))).state, 'inactive');
});

test('a deleted member shows as Former member', async () => {
  const h = createHarness(); const s = h.service;
  const general = (await s.listConversations(h.as(4))).channels[0];
  await s.send(h.as(5), { conversationId: general.id, body: 'bye' });
  h.state.members = h.state.members.filter((m) => m.id !== 5);
  const m = (await s.readMessages(h.as(4), { conversationId: general.id })).messages[0];
  assert.equal(m.author.former, true);
  assert.equal(m.author.name, null);
  assert.equal(m.body, 'bye');
});

test('channels: creation rights, the setting that lets Managers create, archive blocks posting', async () => {
  const h = createHarness(); const s = h.service;
  await rejects(s.createChannel(h.as(4), { title: 'ops' }), 'FORBIDDEN');
  await rejects(s.createChannel(h.as(3), { title: 'ops' }), 'FORBIDDEN');
  const ch = await s.createChannel(h.as(2), { title: 'ops' });
  await rejects(s.createChannel(h.as(1), { title: 'OPS' }), 'DUPLICATE');
  await rejects(s.createChannel(h.as(1), { title: '<b>' }), 'BAD_INPUT');
  await s.send(h.as(4), { conversationId: ch.id, body: 'in ops' });
  await s.setSettings(h.as(1), { channelCreators: 'managers' });
  await s.createChannel(h.as(3), { title: 'warmup' });
  await rejects(s.createChannel(h.as(4), { title: 'nope' }), 'FORBIDDEN');
  await s.setChannelArchived(h.as(2), { id: ch.id });
  await rejects(s.send(h.as(4), { conversationId: ch.id, body: 'late' }), 'ARCHIVED');
  const general = (await s.listConversations(h.as(4))).channels.find((c) => c.isGeneral);
  await rejects(s.setChannelArchived(h.as(2), { id: general.id }), 'BAD_INPUT');
});

test('revoked chat.use, Team Hub off and a one-seat plan all close Team Hub', async () => {
  const h = createHarness(); const s = h.service;
  h.as(5).permissionsJson = JSON.stringify({ actions: { 'chat.use': false } });
  assert.equal((await s.summary(h.as(5))).state, 'no-permission');
  await rejects(s.listConversations(h.as(5)), 'FORBIDDEN');
  await s.setSettings(h.as(1), { enabled: false });
  assert.equal((await s.summary(h.as(4))).state, 'off');
  await s.setSettings(h.as(1), { enabled: true });
  h.state.planOk = false;
  assert.equal((await s.summary(h.as(4))).state, 'one-seat');
  await rejects(s.listConversations(h.as(4)), 'PLAN_REQUIRED');
  assert.equal((await s.summary(null)).state, 'no-member');
  assert.equal((await s.summary({ id: -1, role: 'SUPER_ADMIN', name: 'Super Admin', status: 'active' })).state, 'ok', 'the Super Admin uses Team Hub, even on a one-seat plan');
});

test('only the Owner (or an Admin with settings.manage) changes Team Hub settings', async () => {
  const h = createHarness(); const s = h.service;
  await rejects(s.setSettings(h.as(3), { retentionDays: 30 }), 'FORBIDDEN');
  assert.equal((await s.setSettings(h.as(2), { retentionDays: 90 })).retentionDays, 90);
  h.as(2).permissionsJson = JSON.stringify({ actions: { 'settings.manage': false } });
  await rejects(s.setSettings(h.as(2), { retentionDays: 30 }), 'FORBIDDEN');
  assert.equal((await s.setSettings(h.as(1), { retentionDays: 7 })).retentionDays, null, 'only 365, 90, 30 or forever');
});

test('announcements: Owner and Admins post, everyone gets an inbox item, read list, acknowledge', async () => {
  const h = createHarness(); const s = h.service;
  await rejects(s.send(h.as(3), { kind: 'announcement', body: 'x' }), 'FORBIDDEN');
  await rejects(s.send(h.as(4), { kind: 'announcement', body: 'x' }), 'FORBIDDEN');
  const a = await s.send(h.as(2), { kind: 'announcement', body: 'Maintenance tonight', requireAck: true });
  assert.equal(a.pinned, true);
  assert.equal((await s.summary(h.as(4))).unread.inbox, 1);
  assert.equal((await s.summary(h.as(2))).unread.inbox, 0, 'not for the author');
  assert.equal((await s.summary(h.as(6))).unread.inbox, 0, 'a suspended member gets nothing');
  assert.equal((await s.listAnnouncements(h.as(4))).messages[0].acked, false);
  await s.ackAnnouncement(h.as(4), { id: a.id });
  assert.equal((await s.summary(h.as(4))).unread.inbox, 0, 'acknowledging clears the inbox item');
  const readers = await s.announcementReaders(h.as(2), { id: a.id });
  assert.deepEqual(readers.read.map((p) => p.id), [4]);
  assert.deepEqual(readers.unread.map((p) => p.id).sort(), [1, 3, 5]);
  await rejects(s.announcementReaders(h.as(4), { id: a.id }), 'FORBIDDEN');
  assert.equal((await s.listAnnouncements(h.as(4))).messages[0].ackCount, 1);
});

test('share cards are drawn per reader: title with access, Request access without', async () => {
  const h = createHarness({ startLinks: [{ label: 'Whoer', url: 'https://whoer.net/' }] }); const s = h.service;
  const general = (await s.listConversations(h.as(2))).channels[0];
  await s.send(h.as(2), { conversationId: general.id, body: 'look', cards: [{ type: 'profile', id: 2 }, { type: 'profile', id: 1 }, { type: 'url', url: 'https://user:pw@example.com/a?b=1' }, { type: 'startLink', url: 'https://whoer.net/' }, { type: 'profile', id: 99 }].slice(0, 4) });
  const forAdmin = (await s.readMessages(h.as(2), { conversationId: general.id })).messages[0].cards;
  assert.deepEqual(forAdmin.slice(0, 2).map((c) => [c.state, c.title]), [['ok', 'Shop B'], ['ok', 'Shop A']]);
  const forOp = (await s.readMessages(h.as(4), { conversationId: general.id })).messages[0].cards;
  assert.equal(forOp[0].state, 'noaccess');
  assert.equal(forOp[0].title, undefined, 'no title leaks to a reader without access');
  assert.equal(forOp[0].canRequest, true);
  assert.equal(forOp[1].title, 'Shop A');
  assert.equal(forOp[2].url, 'https://example.com/a?b=1', 'link credentials are stripped');
  assert.equal(forOp[3].title, 'Whoer');
  await rejects(s.send(h.as(4), { conversationId: general.id, body: 'x', cards: [{ type: 'profile', id: 2 }] }), 'FORBIDDEN');
  await rejects(s.send(h.as(4), { conversationId: general.id, body: 'x', cards: [{ type: 'startLink', url: 'https://evil.example/' }] }), 'BAD_INPUT');
  await rejects(s.send(h.as(4), { conversationId: general.id, body: 'x', cards: [{ type: 'url', url: 'javascript:alert(1)' }] }), 'BAD_INPUT');
  // a deleted profile reads as missing
  delete h.state.items['profile:1'];
  assert.equal((await s.readMessages(h.as(2), { conversationId: general.id })).messages[0].cards[1].state, 'missing');
});

test('request access: approvers are told, approval creates the share, the requester is told', async () => {
  const h = createHarness(); const s = h.service;
  await rejects(s.requestAccess(h.as(4), { profileId: 1 }), 'BAD_INPUT'); // already has it
  const r = await s.requestAccess(h.as(4), { profileId: 2 });
  assert.equal(r.approvers, 2);
  assert.equal((await s.requestAccess(h.as(4), { profileId: 2 })).already, true);
  const inbox = await s.listInbox(h.as(2));
  const item = inbox.find((i) => i.kind === 'access_request');
  assert.equal(item.request.profileTitle, 'Shop B');
  assert.equal((await s.listInbox(h.as(3))).length, 0, 'a Manager is not an approver');
  await rejects(s.decideAccessRequest(h.as(3), { requestId: r.id, approve: true }), 'FORBIDDEN');
  await s.decideAccessRequest(h.as(2), { requestId: r.id, approve: true, level: 'use' });
  assert.deepEqual(h.state.grants, [{ profileId: 2, memberId: 4, level: 'use', grantedBy: 2 }]);
  assert.equal((await s.openThread(h.as(4), { subjectType: 'profile', subjectId: 2 })).subject.title, 'Shop B');
  assert.ok((await s.listInbox(h.as(4))).some((i) => i.kind === 'access_decision' && i.request.status === 'approved'));
  assert.equal((await s.listInbox(h.as(1))).find((i) => i.kind === 'access_request').unread, false, 'other approvers see it answered');
  await rejects(s.decideAccessRequest(h.as(2), { requestId: r.id, approve: false }), 'BAD_INPUT');
});

test('mentioning a member who cannot see the profile: writer warned, member gets no content', async () => {
  const h = createHarness(); const s = h.service;
  const pre = await s.precheck(h.as(2), { body: 'ping @Omar', subjectType: 'profile', subjectId: 2, mentions: [4, 1] });
  assert.deepEqual(pre.blockedMentions, [4]);
  await s.send(h.as(2), { subjectType: 'profile', subjectId: 2, body: 'secret plan for Shop B @Omar @Olivia', mentions: [4, 1] });
  const op = await s.listInbox(h.as(4));
  assert.equal(op[0].kind, 'mention_blocked');
  assert.equal(op[0].message, undefined);
  assert.equal(JSON.stringify(op).includes('secret plan'), false);
  assert.equal(JSON.stringify(op).includes('Shop B'), false, 'not even the profile title');
  assert.equal(op[0].requested, false);
  assert.equal((await s.listInbox(h.as(1)))[0].message.body.includes('secret plan'), true);
});

test('handoff notes reach every other active member with cards drawn for each reader', async () => {
  const h = createHarness(); const s = h.service;
  await s.send(h.as(2), { kind: 'handoff', body: 'Shop A needs a warm-up tomorrow', cards: [{ type: 'profile', id: 1 }, { type: 'profile', id: 2 }] });
  assert.equal((await s.summary(h.as(4))).handoff.length, 1);
  const forOp = (await s.listHandoffs(h.as(4)))[0];
  assert.deepEqual(forOp.cards.map((c) => c.state), ['ok', 'noaccess']);
  assert.equal(forOp.unread, true);
  await s.markInboxRead(h.as(4), { all: true });
  assert.equal((await s.summary(h.as(4))).handoff.length, 0);
});

test('own messages: edit and delete only inside the window; moderators delete others and it is logged without text', async () => {
  const h = createHarness({ settings: { editWindowMin: 15 } }); const s = h.service;
  const general = (await s.listConversations(h.as(4))).channels[0];
  const m = await s.send(h.as(4), { conversationId: general.id, body: 'typo' });
  assert.equal(m.canEdit, true);
  assert.equal((await s.editMessage(h.as(4), { id: m.id, body: 'fixed' })).body, 'fixed');
  await rejects(s.editMessage(h.as(5), { id: m.id, body: 'hijack' }), 'FORBIDDEN');
  await rejects(s.deleteMessage(h.as(5), { id: m.id }), 'FORBIDDEN');
  await rejects(s.deleteMessage(h.as(3), { id: m.id }), 'FORBIDDEN'); // a Manager does not moderate
  await s.deleteMessage(h.as(2), { id: m.id });
  const shown = (await s.readMessages(h.as(5), { conversationId: general.id })).messages[0];
  assert.equal(shown.state, 'deleted');
  assert.equal(shown.removedBy, 'moderator');
  assert.equal(shown.body, '');
  const log = h.state.audit.find((a) => a.action === 'team.message.delete');
  assert.ok(log);
  assert.equal(JSON.stringify(log).includes('typo'), false);
  assert.equal(JSON.stringify(log).includes('fixed'), false);
  // outside the window
  const old = await s.send(h.as(4), { conversationId: general.id, body: 'old one' });
  await h.db.run('UPDATE "Message" SET "createdAt" = "createdAt" - 16*60000 WHERE "id" = ?', [old.id]);
  await rejects(s.editMessage(h.as(4), { id: old.id, body: 'x' }), 'EDIT_WINDOW');
  await rejects(s.deleteMessage(h.as(4), { id: old.id }), 'EDIT_WINDOW');
  await s.setSettings(h.as(1), { editWindowMin: 60 });
  await s.deleteMessage(h.as(4), { id: old.id });
});

test('moderators hide a message; others see a placeholder, moderators can unhide', async () => {
  const h = createHarness(); const s = h.service;
  const m = await s.send(h.as(4), { subjectType: 'profile', subjectId: 1, body: 'rude words' });
  await rejects(s.hideMessage(h.as(3), { id: m.id }), 'FORBIDDEN');
  await s.hideMessage(h.as(2), { id: m.id });
  assert.equal((await s.openThread(h.as(3), { subjectType: 'profile', subjectId: 1 })).messages[0].state, 'hidden');
  assert.equal((await s.openThread(h.as(3), { subjectType: 'profile', subjectId: 1 })).messages[0].body, '');
  assert.equal((await s.openThread(h.as(2), { subjectType: 'profile', subjectId: 1 })).messages[0].body, 'rude words');
  assert.equal((await s.search(h.as(3), { q: 'rude' })).messages.length, 0);
  await s.hideMessage(h.as(2), { id: m.id, hidden: false });
  assert.equal((await s.openThread(h.as(3), { subjectType: 'profile', subjectId: 1 })).messages[0].body, 'rude words');
  const { id } = await s.openDirect(h.as(4), { memberId: 5 });
  const dm = await s.send(h.as(4), { conversationId: id, body: 'dm' });
  await rejects(s.hideMessage(h.as(2), { id: dm.id }), 'FORBIDDEN');
  await rejects(s.deleteMessage(h.as(1), { id: dm.id }), 'FORBIDDEN');
});

test('tasks: own tasks by default, assigning others needs tasks.assign, done is logged, visibility follows the item', async () => {
  const h = createHarness(); const s = h.service;
  await rejects(s.tasks.create(h.as(4), { title: 'for Olga', assigneeId: 5 }), 'FORBIDDEN');
  const mine = await s.tasks.create(h.as(4), { title: 'warm up Shop A', subjectType: 'profile', subjectId: 1 });
  assert.equal(mine.assignee.id, 4);
  const given = await s.tasks.create(h.as(3), { title: 'verify account', subjectType: 'profile', subjectId: 1, assigneeId: 4, dueAt: Date.now() - 1000 });
  assert.equal(given.overdue, true);
  assert.equal((await s.summary(h.as(4))).unread.inbox, 1);
  assert.equal((await s.listInbox(h.as(4)))[0].task.title, 'verify account');
  assert.equal((await s.tasks.list(h.as(4), { scope: 'mine' })).length, 2);
  await rejects(s.tasks.create(h.as(4), { title: 'x', subjectType: 'profile', subjectId: 2 }), 'NO_ACCESS');
  await rejects(s.tasks.update(h.as(5), { id: mine.id, status: 'done' }), 'FORBIDDEN');
  await s.tasks.update(h.as(4), { id: mine.id, status: 'doing' });
  const done = await s.tasks.update(h.as(4), { id: mine.id, status: 'done' });
  assert.equal(done.status, 'done');
  const log = h.state.audit.find((a) => a.action === 'team.task.done');
  assert.equal(log.profileId, 1);
  assert.equal(log.detail.taskId, mine.id);
  assert.equal((await s.tasks.list(h.as(5), {})).length, 0, 'Olga cannot see tasks on a profile she cannot see');
  assert.equal((await s.threadCounts(h.as(4), { subjectType: 'profile' }))[1].openTasks, 1);
  const list = await s.tasks.createList(h.as(3), { listKey: 'warmup', titles: ['Day 1', 'Day 2', 'Day 3'], subjectType: 'profile', subjectId: 1, assigneeId: 4 });
  assert.equal(list.length, 3);
  await rejects(s.tasks.createList(h.as(3), { listKey: 'nope', titles: ['x'] }), 'BAD_INPUT');
  assert.equal((await s.search(h.as(4), { q: 'day 2' })).tasks.length, 1);
});

test('image attachments: only images, 10 MB cap, only readers of the message may fetch them', async () => {
  const h = createHarness(); const s = h.service;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
  await rejects(s.addAttachment(h.as(4), { data: Buffer.from('MZ-not-an-image-at-all') }), 'BAD_INPUT');
  await rejects(s.addAttachment(h.as(4), { data: Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024)]) }), 'TOO_LARGE');
  const f = await s.addAttachment(h.as(4), { data: png, name: '../shot.png' });
  assert.equal(f.mime, 'image/png');
  assert.equal(f.name.includes('/'), false);
  await rejects(s.getAttachment(h.as(5), { uid: f.uid }), 'NOT_FOUND'); // not yet attached: uploader only
  await s.send(h.as(2), { subjectType: 'profile', subjectId: 1, body: 'not mine', attachments: [f.uid] }).then(() => assert.fail('another member cannot use it'), (e) => assert.equal(e.code, 'BAD_INPUT'));
  const m = await s.send(h.as(4), { subjectType: 'profile', subjectId: 1, body: 'screenshot', attachments: [f.uid] });
  assert.equal(m.attachments[0].uid, f.uid);
  assert.equal((await s.getAttachment(h.as(3), { uid: f.uid })).mime, 'image/png');
  await rejects(s.getAttachment(h.as(5), { uid: f.uid }), 'NO_ACCESS'); // cannot see the profile
  await s.deleteMessage(h.as(4), { id: m.id });
  await rejects(s.getAttachment(h.as(3), { uid: f.uid }), 'NOT_FOUND');
  assert.equal(h.state.files.size, 0, 'the file is removed with the message');
});

test('search: filters by member, channel, date and link, and skips what the reader cannot see', async () => {
  const h = createHarness(); const s = h.service;
  const general = (await s.listConversations(h.as(4))).channels[0];
  await s.send(h.as(4), { conversationId: general.id, body: 'Proxy rotation fixed https://example.com/doc' });
  await s.send(h.as(5), { conversationId: general.id, body: 'proxy list updated' });
  await s.send(h.as(2), { subjectType: 'profile', subjectId: 2, body: 'proxy swap for shop b' });
  assert.equal((await s.search(h.as(4), { q: 'PROXY' })).messages.length, 2);
  assert.equal((await s.search(h.as(2), { q: 'proxy' })).messages.length, 3);
  assert.equal((await s.search(h.as(4), { q: 'proxy', memberId: 5 })).messages.length, 1);
  assert.equal((await s.search(h.as(4), { q: 'proxy', hasLink: true })).messages.length, 1);
  assert.equal((await s.search(h.as(4), { q: 'proxy', conversationId: general.id })).messages.length, 2);
  assert.equal((await s.search(h.as(4), { q: 'proxy', from: 1.9e12 })).messages.length, 0);
  assert.equal((await s.search(h.as(4), { q: 'p' })).messages.length, 0, 'one letter is not a search');
  assert.equal((await s.search(h.as(4), { q: '100%_' })).messages.length, 0, 'wildcards are literal');
});

test('unread counts: channel and private messages, mark read, mute', async () => {
  const h = createHarness(); const s = h.service;
  const general = (await s.listConversations(h.as(5))).channels[0];
  await s.send(h.as(4), { conversationId: general.id, body: 'one' });
  await s.send(h.as(4), { conversationId: general.id, body: 'two' });
  assert.equal((await s.listConversations(h.as(5))).channels[0].unread, 2);
  const dm = await s.openDirect(h.as(4), { memberId: 5 });
  await s.send(h.as(4), { conversationId: dm.id, body: 'psst' });
  const sum = await s.summary(h.as(5));
  assert.equal(sum.unread.direct, 1);
  assert.equal(sum.badge, 1, 'the badge counts inbox and private messages, not channel chatter');
  await s.markRead(h.as(5), { conversationId: general.id });
  await s.markRead(h.as(5), { conversationId: dm.id });
  assert.deepEqual((await s.summary(h.as(5))).unread, { inbox: 0, direct: 0, channels: 0 });
  assert.equal((await s.summary(h.as(4))).unread.direct, 0, 'your own messages are not unread');
});
