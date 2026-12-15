'use strict';
// Team Hub service: channels, private messages, threads on profiles/proxies/groups/macros, the inbox,
// announcements, shift handoff, access requests, search and retention. Every rule lives here (main
// process), none in the page. `actor` is the signed-in member row. See README comments in each section.
//
// Stage 1 is one computer: members take turns, so a message is "delivered" when the other member opens
// Team Hub. Every row has a uid and a millisecond time so a later cloud stage can sync it.

const policy = require('./policy');
const { scan, kindsOf } = require('./secretGuard');
const cards = require('./cards');
const { createContext, coded } = require('./context');
const { createTasks } = require('./tasks');

const BODY_MAX = 4000;
const PAGE = 50;
const SEARCH_MAX = 50;
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const HOUR = 3600000;

const asInt = (v) => { const n = Number.parseInt(v, 10); return Number.isInteger(n) ? n : null; };
const needInt = (v, label) => { const n = asInt(v); if (n == null || n < 1) throw coded(`${label} is required.`, 'BAD_INPUT'); return n; };
const parseJson = (s, fallback) => { try { const v = JSON.parse(s); return v == null ? fallback : v; } catch (e) { return fallback; } };
const likeEscape = (s) => String(s).replace(/[\\%_]/g, (c) => `\\${c}`);
const hasLinkIn = (body, cardList) => /https?:\/\/\S+/i.test(body) || (cardList || []).some((c) => c.type === 'url' || c.type === 'startLink');
const subjectKey = (type, id) => `${type}:${id}`;

function createTeamService(deps) {
  const ctx = createContext(deps);
  const { db, now, uid } = ctx;
  let lastRetentionAt = 0;

  // ---- helpers ----

  async function resolveSubjects(actor, items) {
    if (!items.length) return new Map();
    return deps.subjects.resolve(actor, items);
  }

  async function pendingRequestsOf(actor) {
    const rows = await db.all('SELECT "profileId" FROM "AccessRequest" WHERE "memberId" = ? AND "status" = ?', [actor.id, 'pending']);
    return new Set(rows.map((r) => r.profileId));
  }

  async function loadConversation(id) {
    const c = await db.get('SELECT * FROM "Conversation" WHERE "id" = ?', [id]);
    if (!c) throw coded('Conversation not found.', 'NOT_FOUND');
    return c;
  }

  async function participantsOf(conversationId) {
    return (await db.all('SELECT "memberId" FROM "ConversationMember" WHERE "conversationId" = ?', [conversationId])).map((r) => r.memberId);
  }

  async function singleton(kind, title, createdById) {
    const found = await db.get('SELECT * FROM "Conversation" WHERE "kind" = ? ORDER BY "id" LIMIT 1', [kind]);
    if (found) return found;
    await db.run('INSERT OR IGNORE INTO "Conversation" ("uid","kind","subjectType","title","createdById","createdAt") VALUES (?,?,?,?,?,?)', [uid(), kind, 'none', title, createdById || null, now()]);
    return db.get('SELECT * FROM "Conversation" WHERE "kind" = ? ORDER BY "id" LIMIT 1', [kind]);
  }
  const generalChannel = async (createdById) => {
    const found = await db.get('SELECT * FROM "Conversation" WHERE "kind" = ? AND "title" = ? ORDER BY "id" LIMIT 1', ['channel', 'general']);
    if (found) return found;
    await db.run('INSERT INTO "Conversation" ("uid","kind","subjectType","title","createdById","createdAt") VALUES (?,?,?,?,?,?)', [uid(), 'channel', 'none', 'general', createdById || null, now()]);
    return db.get('SELECT * FROM "Conversation" WHERE "kind" = ? AND "title" = ? ORDER BY "id" LIMIT 1', ['channel', 'general']);
  };

  async function threadFor(type, id, createIfMissing, createdById) {
    const find = () => db.get('SELECT * FROM "Conversation" WHERE "kind" = ? AND "subjectType" = ? AND "subjectId" = ?', ['thread', type, id]);
    let c = await find();
    if (!c && createIfMissing) {
      await db.run('INSERT OR IGNORE INTO "Conversation" ("uid","kind","subjectType","subjectId","createdById","createdAt") VALUES (?,?,?,?,?,?)', [uid(), 'thread', type, id, createdById || null, now()]);
      c = await find();
    }
    return c;
  }

  async function ensureMember(conversationId, memberId, lastReadAt) {
    await db.run('INSERT OR IGNORE INTO "ConversationMember" ("conversationId","memberId","lastReadAt","joinedAt") VALUES (?,?,?,?)', [conversationId, memberId, lastReadAt == null ? now() : lastReadAt, now()]);
  }

  // What this member may do in this conversation. Threads need the subject to be visible to them.
  async function access(actor, conv, settings) {
    const none = { read: false, post: false, moderate: false, ownerView: false };
    if (!policy.canUse(actor, settings)) return none;
    const moderator = policy.canModerate(actor);
    if (conv.kind === 'direct') {
      const a = policy.directAccess(actor, await participantsOf(conv.id));
      return { ...a, moderate: false };
    }
    if (conv.kind === 'thread') {
      const r = (await resolveSubjects(actor, [{ type: conv.subjectType, id: conv.subjectId }])).get(subjectKey(conv.subjectType, conv.subjectId));
      if (!r || !r.exists || !r.visible) return none;
      return { read: true, post: true, moderate: moderator, ownerView: false };
    }
    if (conv.kind === 'announce') return { read: true, post: policy.canAnnounce(actor), moderate: moderator, ownerView: false };
    if (conv.kind === 'handoff') return { read: true, post: true, moderate: moderator, ownerView: false };
    return { read: true, post: !conv.archivedAt, moderate: moderator, ownerView: false };
  }

  async function requireRead(actor, conversationId) {
    await ctx.requireUse(actor);
    const settings = await ctx.settings();
    const conv = await loadConversation(conversationId);
    const a = await access(actor, conv, settings);
    if (!a.read) throw coded(conv.kind === 'thread' ? 'You do not have access to this item, so you cannot see its discussion.' : 'You cannot open this conversation.', conv.kind === 'thread' ? 'NO_ACCESS' : 'FORBIDDEN');
    return { conv, a, settings };
  }

  // ---- message shaping ----

  async function shapeMessages(actor, rows, { settings, moderate }) {
    if (!rows.length) return [];
    const list = await ctx.members();
    const people = ctx.peopleFrom(list);
    const cardLists = rows.map((r) => parseJson(r.cardsJson, []));
    const resolved = await resolveSubjects(actor, cards.itemsOf(cardLists));
    const pending = await pendingRequestsOf(actor);
    const ids = rows.map((r) => r.id);
    const ackRows = await db.all(`SELECT "messageId", COUNT(*) AS "n", SUM(CASE WHEN "memberId" = ? THEN 1 ELSE 0 END) AS "mine" FROM "MessageAck" WHERE "messageId" IN (${ids.map(() => '?').join(',')}) GROUP BY "messageId"`, [actor.id, ...ids]);
    const acks = new Map(ackRows.map((r) => [r.messageId, r]));
    const t = now();
    return rows.map((r, i) => {
      const removed = r.deletedAt ? (r.deletedById && r.deletedById !== r.authorId ? 'moderator' : 'self') : null;
      const hidden = Boolean(r.hiddenAt) && !r.deletedAt;
      const showBody = !removed && (!hidden || moderate);
      const mentions = parseJson(r.mentionsJson, []).map((id) => people.dto(id));
      const ack = acks.get(r.id);
      const own = r.authorId === actor.id;
      return {
        id: r.id, uid: r.uid, conversationId: r.conversationId, kind: r.kind,
        author: people.dto(r.authorId), mine: own, createdAt: r.createdAt, editedAt: r.editedAt || null,
        state: removed ? 'deleted' : hidden ? 'hidden' : 'ok', removedBy: removed,
        body: showBody ? r.body : '',
        mentions: showBody ? mentions : [],
        cards: showBody ? cards.renderCards(cardLists[i], resolved, pending) : [],
        attachments: showBody ? parseJson(r.attachmentsJson, []) : [],
        pinned: Boolean(r.pinned), requireAck: Boolean(r.requireAck),
        acked: Boolean(ack && ack.mine), ackCount: r.requireAck ? (ack ? ack.n : 0) : 0,
        canEdit: own && !removed && !hidden && policy.withinEditWindow(r, settings, t),
        canDelete: !removed && ((own && policy.withinEditWindow(r, settings, t)) || (moderate && r.kind !== 'handoff' && !own)),
        canHide: Boolean(moderate) && !own && !removed
      };
    });
  }

  async function convLabel(actor, c, people, resolvedSubjects) {
    if (c.kind === 'direct') {
      const others = (await participantsOf(c.id)).filter((id) => id !== actor.id);
      const other = others.length ? people.dto(others[0]) : null;
      return { title: other ? other.name : null, other };
    }
    if (c.kind === 'thread') {
      const r = resolvedSubjects && resolvedSubjects.get(subjectKey(c.subjectType, c.subjectId));
      return { title: r && r.visible ? r.title : null };
    }
    return { title: c.title };
  }

  // ---- summary and lists ----

  async function summary(actor) {
    const teamState = await ctx.stateFor(actor);
    const settings = await ctx.settings();
    const base = {
      state: teamState || 'ok', ownerCanRead: true,
      viewerIsOwner: policy.isOwner(actor),
      canAnnounce: Boolean(actor) && policy.canAnnounce(actor), canCreateChannel: Boolean(actor) && policy.canCreateChannel(actor, settings),
      canAssign: Boolean(actor) && policy.canAssignOthers(actor), canModerate: Boolean(actor) && policy.canModerate(actor),
      editWindowMin: settings.editWindowMin
    };
    if (teamState) return { ...base, unread: { inbox: 0, direct: 0, channels: 0 }, badge: 0, handoff: [] };
    maybeRetention().catch(() => {});
    const inbox = (await db.get('SELECT COUNT(*) AS n FROM "InboxItem" WHERE "memberId" = ? AND "readAt" IS NULL', [actor.id])).n;
    const unreadRows = await db.all(
      `SELECT c."kind" AS "kind", c."id" AS "id", COUNT(m."id") AS "n" FROM "ConversationMember" cm
       JOIN "Conversation" c ON c."id" = cm."conversationId" AND c."kind" IN ('direct','channel')
       JOIN "Message" m ON m."conversationId" = c."id" AND m."createdAt" > cm."lastReadAt" AND (m."authorId" IS NULL OR m."authorId" <> ?) AND m."deletedAt" IS NULL AND m."hiddenAt" IS NULL
       WHERE cm."memberId" = ? AND cm."muted" = 0 GROUP BY c."id"`, [actor.id, actor.id]);
    let direct = 0; let channels = 0;
    for (const r of unreadRows) { if (r.kind === 'direct') direct += r.n; else channels += r.n; }
    const handoff = await db.all('SELECT i."id" AS "id", i."messageId" AS "messageId" FROM "InboxItem" i WHERE i."memberId" = ? AND i."kind" = ? AND i."readAt" IS NULL ORDER BY i."id" DESC LIMIT 5', [actor.id, 'handoff']);
    return { ...base, unread: { inbox, direct, channels }, badge: inbox + direct, handoff: handoff.map((h) => h.messageId) };
  }

  async function directory(actor) {
    await ctx.requireUse(actor);
    const people = ctx.peopleFrom(await ctx.members());
    return (await ctx.directory()).map((m) => ({ ...people.dto(m.id), me: m.id === actor.id }));
  }

  async function listConversations(actor) {
    await ctx.requireUse(actor);
    const settings = await ctx.settings();
    const general = await generalChannel(actor.id);
    await ensureMember(general.id, actor.id, now());
    const people = ctx.peopleFrom(await ctx.members());
    const channels = await db.all(
      `SELECT c.*, cm."lastReadAt" AS "lastReadAt", cm."muted" AS "muted",
        (SELECT COUNT(*) FROM "Message" m WHERE m."conversationId" = c."id" AND m."createdAt" > COALESCE(cm."lastReadAt", 0) AND (m."authorId" IS NULL OR m."authorId" <> ?) AND m."deletedAt" IS NULL AND m."hiddenAt" IS NULL) AS "unread",
        (SELECT MAX(m2."createdAt") FROM "Message" m2 WHERE m2."conversationId" = c."id") AS "lastAt"
       FROM "Conversation" c LEFT JOIN "ConversationMember" cm ON cm."conversationId" = c."id" AND cm."memberId" = ?
       WHERE c."kind" = 'channel' ORDER BY (c."title" = 'general') DESC, c."archivedAt" IS NOT NULL, c."title" COLLATE NOCASE`, [actor.id, actor.id]);
    const direct = await db.all(
      `SELECT c.*, cm."lastReadAt" AS "lastReadAt", cm."muted" AS "muted",
        (SELECT COUNT(*) FROM "Message" m WHERE m."conversationId" = c."id" AND m."createdAt" > cm."lastReadAt" AND m."authorId" <> ? AND m."deletedAt" IS NULL) AS "unread",
        (SELECT MAX(m2."createdAt") FROM "Message" m2 WHERE m2."conversationId" = c."id") AS "lastAt"
       FROM "Conversation" c JOIN "ConversationMember" cm ON cm."conversationId" = c."id" AND cm."memberId" = ?
       WHERE c."kind" = 'direct' ORDER BY "lastAt" DESC`, [actor.id, actor.id]);
    const outDirect = [];
    for (const c of direct) {
      const label = await convLabel(actor, c, people);
      outDirect.push({ id: c.id, uid: c.uid, kind: 'direct', title: label.title, other: label.other, unread: c.unread, muted: Boolean(c.muted), lastAt: c.lastAt || c.createdAt, ownerView: false });
    }
    let ownerView = [];
    if (policy.isOwner(actor)) {
      const rows = await db.all(
        `SELECT c.*, (SELECT MAX(m2."createdAt") FROM "Message" m2 WHERE m2."conversationId" = c."id") AS "lastAt"
         FROM "Conversation" c WHERE c."kind" = 'direct' AND NOT EXISTS (SELECT 1 FROM "ConversationMember" cm WHERE cm."conversationId" = c."id" AND cm."memberId" = ?) ORDER BY "lastAt" DESC LIMIT 200`, [actor.id]);
      for (const c of rows) {
        const ids = await participantsOf(c.id);
        ownerView.push({ id: c.id, uid: c.uid, kind: 'direct', title: ids.map((id) => people.dto(id).name).join(' / '), participants: ids.map((id) => people.dto(id)), lastAt: c.lastAt || c.createdAt, ownerView: true });
      }
    }
    return {
      channels: channels.map((c) => ({ id: c.id, uid: c.uid, kind: 'channel', title: c.title, archived: Boolean(c.archivedAt), muted: Boolean(c.muted), unread: c.archivedAt ? 0 : (c.unread || 0), lastAt: c.lastAt || null, isGeneral: c.title === 'general' })),
      direct: outDirect, ownerView, settings: { editWindowMin: settings.editWindowMin }
    };
  }

  async function createChannel(actor, input) {
    await ctx.requireUse(actor);
    const settings = await ctx.settings();
    if (!policy.canCreateChannel(actor, settings)) throw coded('Only the Owner and Admins can create channels.', 'FORBIDDEN');
    const title = String((input && input.title) || '').trim().replace(/^#/, '').replace(/\s+/g, ' ');
    if (!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,39}$/u.test(title)) throw coded('Channel names use letters, numbers, spaces, - and _ (up to 40 characters).', 'BAD_INPUT');
    const dup = await db.get('SELECT "id" FROM "Conversation" WHERE "kind" = ? AND "title" = ? COLLATE NOCASE', ['channel', title]);
    if (dup) throw coded('A channel with this name already exists.', 'DUPLICATE');
    const id = await db.insert('INSERT INTO "Conversation" ("uid","kind","subjectType","title","createdById","createdAt") VALUES (?,?,?,?,?,?)', [uid(), 'channel', 'none', title, actor.id, now()]);
    await ctx.audit('team.channel.create', { detail: { channel: title } });
    ctx.emit({ kind: 'channels' });
    return { id, title };
  }

  async function setChannelArchived(actor, input) {
    await ctx.requireUse(actor);
    const settings = await ctx.settings();
    if (!policy.canCreateChannel(actor, settings)) throw coded('Only the Owner and Admins can archive channels.', 'FORBIDDEN');
    const c = await loadConversation(needInt(input && input.id, 'Channel'));
    if (c.kind !== 'channel') throw coded('Not a channel.', 'BAD_INPUT');
    if (c.title === 'general') throw coded('#general cannot be archived.', 'BAD_INPUT');
    const archived = input.archived !== false;
    await db.run('UPDATE "Conversation" SET "archivedAt" = ? WHERE "id" = ?', [archived ? now() : null, c.id]);
    await ctx.audit(archived ? 'team.channel.archive' : 'team.channel.restore', { detail: { channel: c.title } });
    ctx.emit({ kind: 'channels' });
    return { id: c.id, archived };
  }

  async function openDirect(actor, input) {
    await ctx.requireUse(actor);
    const otherId = needInt(input && input.memberId, 'Member');
    if (otherId === actor.id) throw coded('You cannot message yourself.', 'BAD_INPUT');
    const other = (await ctx.directory()).find((m) => m.id === otherId);
    if (!other) throw coded('This member cannot receive messages (suspended, removed, or Team Hub is off for them).', 'RECIPIENT_INACTIVE');
    const key = `${Math.min(actor.id, otherId)}:${Math.max(actor.id, otherId)}`;
    let c = await db.get('SELECT * FROM "Conversation" WHERE "dmKey" = ?', [key]);
    if (!c) {
      await db.run('INSERT OR IGNORE INTO "Conversation" ("uid","kind","subjectType","dmKey","createdById","createdAt") VALUES (?,?,?,?,?,?)', [uid(), 'direct', 'none', key, actor.id, now()]);
      c = await db.get('SELECT * FROM "Conversation" WHERE "dmKey" = ?', [key]);
      await ensureMember(c.id, actor.id, now());
      await ensureMember(c.id, otherId, 0);
    }
    return { id: c.id };
  }

  // ---- reading messages ----

  async function readMessages(actor, input) {
    const conversationId = needInt(input && input.conversationId, 'Conversation');
    const { conv, a, settings } = await requireRead(actor, conversationId);
    const limit = Math.min(Math.max(asInt(input.limit) || PAGE, 1), 100);
    const before = asInt(input.beforeId);
    const rows = await db.all(`SELECT * FROM "Message" WHERE "conversationId" = ? ${before ? 'AND "id" < ?' : ''} ORDER BY "id" DESC LIMIT ?`, before ? [conversationId, before, limit + 1] : [conversationId, limit + 1]);
    const more = rows.length > limit;
    const page = rows.slice(0, limit).reverse();
    const messages = await shapeMessages(actor, page, { settings, moderate: a.moderate });
    if (a.ownerView && !before) await ctx.audit('team.dm.owner-view', { detail: { conversationId } });
    const people = ctx.peopleFrom(await ctx.members());
    const label = await convLabel(actor, conv, people);
    return {
      conversation: { id: conv.id, kind: conv.kind, title: label.title, other: label.other || null, archived: Boolean(conv.archivedAt), subjectType: conv.subjectType, subjectId: conv.subjectId },
      messages, hasMore: more, canPost: a.post && !conv.archivedAt, ownerView: a.ownerView, ownerCanRead: conv.kind === 'direct'
    };
  }

  async function markRead(actor, input) {
    const conversationId = needInt(input && input.conversationId, 'Conversation');
    const { conv, a } = await requireRead(actor, conversationId);
    if (a.ownerView) return { ok: true };
    const t = now();
    await db.run('INSERT INTO "ConversationMember" ("conversationId","memberId","lastReadAt","joinedAt") VALUES (?,?,?,?) ON CONFLICT("conversationId","memberId") DO UPDATE SET "lastReadAt" = excluded."lastReadAt"', [conv.id, actor.id, t, t]);
    await db.run('UPDATE "InboxItem" SET "readAt" = ? WHERE "memberId" = ? AND "conversationId" = ? AND "kind" = ? AND "readAt" IS NULL', [t, actor.id, conv.id, 'mention']);
    return { ok: true };
  }

  async function setMuted(actor, input) {
    const { conv } = await requireRead(actor, needInt(input && input.conversationId, 'Conversation'));
    await db.run('INSERT INTO "ConversationMember" ("conversationId","memberId","lastReadAt","joinedAt","muted") VALUES (?,?,?,?,?) ON CONFLICT("conversationId","memberId") DO UPDATE SET "muted" = excluded."muted"', [conv.id, actor.id, now(), now(), input.muted ? 1 : 0]);
    return { ok: true };
  }

  // ---- threads on things ----

  async function openThread(actor, input) {
    await ctx.requireUse(actor);
    const type = String((input && input.subjectType) || '');
    if (!policy.SUBJECT_TYPES.includes(type)) throw coded('Unknown item type.', 'BAD_INPUT');
    const id = needInt(input.subjectId, 'Item');
    const r = (await resolveSubjects(actor, [{ type, id }])).get(subjectKey(type, id));
    if (!r || !r.exists) throw coded('This item no longer exists.', 'NOT_FOUND');
    if (!r.visible) throw coded('You do not have access to this item, so you cannot see its discussion.', 'NO_ACCESS');
    const conv = await threadFor(type, id, false);
    const note = type === 'profile' && deps.subjects.getNote ? await deps.subjects.getNote(actor, id) : null;
    const base = { subject: { type, id, title: r.title || '', subtitle: r.subtitle || '' }, pinnedNote: note, canPost: true };
    if (!conv) return { ...base, conversation: null, messages: [], hasMore: false, tasks: await tasks.forSubject(actor, type, id) };
    const page = await readMessages(actor, { conversationId: conv.id, limit: input.limit });
    return { ...base, conversation: page.conversation, messages: page.messages, hasMore: page.hasMore, tasks: await tasks.forSubject(actor, type, id) };
  }

  async function threadCounts(actor, input) {
    await ctx.requireUse(actor);
    const type = String((input && input.subjectType) || '');
    if (!policy.SUBJECT_TYPES.includes(type)) throw coded('Unknown item type.', 'BAD_INPUT');
    const rows = await db.all(
      `SELECT c."subjectId" AS "id", COUNT(m."id") AS "n" FROM "Conversation" c JOIN "Message" m ON m."conversationId" = c."id" AND m."deletedAt" IS NULL AND m."hiddenAt" IS NULL
       WHERE c."kind" = 'thread' AND c."subjectType" = ? GROUP BY c."subjectId"`, [type]);
    const openTasks = await db.all('SELECT "subjectId" AS "id", COUNT(*) AS "n" FROM "Task" WHERE "subjectType" = ? AND "status" <> ? GROUP BY "subjectId"', [type, 'done']);
    const ids = new Set([...rows.map((r) => r.id), ...openTasks.map((r) => r.id)]);
    if (!ids.size) return {};
    const resolved = await resolveSubjects(actor, [...ids].map((id) => ({ type, id })));
    const out = {};
    for (const id of ids) { const r = resolved.get(subjectKey(type, id)); if (r && r.visible) out[id] = { comments: 0, openTasks: 0 }; }
    for (const r of rows) if (out[r.id]) out[r.id].comments = r.n;
    for (const r of openTasks) if (out[r.id]) out[r.id].openTasks = r.n;
    return out;
  }

  async function setPinnedNote(actor, input) {
    await ctx.requireUse(actor);
    const id = needInt(input && input.subjectId, 'Profile');
    if (!deps.subjects.setNote) throw coded('Not available.', 'FORBIDDEN');
    const text = await checkSecrets(String((input && input.text) || '').slice(0, 10000), input && input.secrets);
    await deps.subjects.setNote(actor, id, text);
    return { ok: true };
  }

  // ---- sending ----

  async function checkSecrets(text, mode) {
    if (!text) return text;
    const known = deps.knownSecrets ? await deps.knownSecrets() : [];
    const { findings, masked } = scan(text, { known });
    if (!findings.length) return text;
    if (mode === 'mask') return masked;
    throw coded('This message looks like it contains a secret.', 'SECRET_GUARD', { kinds: kindsOf(findings), findings: findings.map((f) => ({ type: f.type, start: f.start, end: f.end })) });
  }

  async function validMentions(actor, raw, allowedIds) {
    const dir = await ctx.directory();
    const ok = new Set(dir.map((m) => m.id));
    const ids = [];
    for (const v of Array.isArray(raw) ? raw : []) {
      const id = asInt(v);
      if (id != null && id !== actor.id && ok.has(id) && (!allowedIds || allowedIds.includes(id)) && !ids.includes(id)) ids.push(id);
    }
    return ids.slice(0, 20);
  }

  // A message before sending: secrets found, and members mentioned who cannot see the thing's item.
  async function precheck(actor, input) {
    await ctx.requireUse(actor);
    const known = deps.knownSecrets ? await deps.knownSecrets() : [];
    const text = String((input && input.body) || '');
    const { findings, masked } = scan(text, { known });
    let blockedMentions = [];
    const type = input && input.subjectType;
    if (policy.SUBJECT_TYPES.includes(type) && asInt(input.subjectId)) {
      const ids = await validMentions(actor, input.mentions);
      blockedMentions = await membersWhoCannotSee(ids, type, asInt(input.subjectId));
    }
    return { findings: findings.map((f) => ({ type: f.type, start: f.start, end: f.end })), kinds: kindsOf(findings), masked, blockedMentions };
  }

  async function membersWhoCannotSee(ids, type, id) {
    const people = ctx.peopleFrom(await ctx.members());
    const out = [];
    for (const m of ids) {
      const row = people.byId.get(m);
      if (!row) { out.push(m); continue; }
      const r = (await resolveSubjects(row, [{ type, id }])).get(subjectKey(type, id));
      if (!r || !r.visible) out.push(m);
    }
    return out;
  }

  async function attachFiles(conn, actor, uids, messageId) {
    const out = [];
    for (const fileUid of (Array.isArray(uids) ? uids : []).slice(0, 6)) {
      const f = await conn.get('SELECT * FROM "TeamFile" WHERE "uid" = ? AND "uploaderId" = ? AND "messageId" IS NULL', [String(fileUid), actor.id]);
      if (!f) throw coded('An attachment is missing or was already used.', 'BAD_INPUT');
      await conn.run('UPDATE "TeamFile" SET "messageId" = ? WHERE "uid" = ?', [messageId, f.uid]);
      out.push({ uid: f.uid, name: f.name, mime: f.mime, size: f.size });
    }
    return out;
  }

  async function send(actor, input) {
    await ctx.requireUse(actor);
    const settings = await ctx.settings();
    const inp = input && typeof input === 'object' ? input : {};
    const kind = inp.kind === 'announcement' || inp.kind === 'handoff' ? inp.kind : 'text';

    // 1. Where it goes.
    let conv; let thread = null;
    if (kind === 'announcement') {
      if (!policy.canAnnounce(actor)) throw coded('Only the Owner and Admins can post announcements.', 'FORBIDDEN');
      conv = await singleton('announce', 'Announcements', actor.id);
    } else if (kind === 'handoff') {
      conv = await singleton('handoff', 'Shift handoff', actor.id);
    } else if (inp.subjectType) {
      const type = String(inp.subjectType);
      if (!policy.SUBJECT_TYPES.includes(type)) throw coded('Unknown item type.', 'BAD_INPUT');
      const id = needInt(inp.subjectId, 'Item');
      const r = (await resolveSubjects(actor, [{ type, id }])).get(subjectKey(type, id));
      if (!r || !r.exists) throw coded('This item no longer exists.', 'NOT_FOUND');
      if (!r.visible) throw coded('You do not have access to this item, so you cannot discuss it.', 'NO_ACCESS');
      conv = await threadFor(type, id, true, actor.id);
      thread = { type, id };
    } else {
      conv = await loadConversation(needInt(inp.conversationId, 'Conversation'));
      if (conv.archivedAt) throw coded('This channel is archived.', 'ARCHIVED');
      const a = await access(actor, conv, settings);
      if (!a.read || !a.post) throw coded(a.ownerView ? 'You can read this private conversation but not write in it.' : 'You cannot write in this conversation.', 'FORBIDDEN');
    }

    let recipients = null;
    if (conv.kind === 'direct') {
      recipients = (await participantsOf(conv.id)).filter((id) => id !== actor.id);
      const active = new Set((await ctx.directory()).map((m) => m.id));
      if (recipients.some((id) => !active.has(id))) throw coded('This member cannot receive messages right now (suspended, removed, or Team Hub is off for them).', 'RECIPIENT_INACTIVE');
    }

    // 2. What it holds.
    let body = String(inp.body == null ? '' : inp.body).replace(/\r\n/g, '\n').trim();
    if (body.length > BODY_MAX) throw coded(`A message can be up to ${BODY_MAX} characters.`, 'BAD_INPUT');
    body = await checkSecrets(body, inp.secrets);
    const cardList = await cards.normalizeCards(inp.cards, {
      canShare: async (type, id) => { const r = (await resolveSubjects(actor, [{ type, id }])).get(subjectKey(type, id)); return Boolean(r && r.exists && r.visible); },
      startLinks: async () => (deps.startLinks ? deps.startLinks() : [])
    });
    for (const c of cardList) if (c.url) await checkSecrets(c.url, inp.secrets === 'mask' ? 'mask' : null);
    if (!body && !cardList.length && !(Array.isArray(inp.attachments) && inp.attachments.length)) throw coded('Write a message first.', 'BAD_INPUT');
    const mentions = await validMentions(actor, inp.mentions, recipients ? [...recipients] : null);
    const t = now();

    // 3. Store it, and tell the people it concerns.
    const message = await db.tx(async (conn) => {
      const id = await conn.insert(
        'INSERT INTO "Message" ("uid","conversationId","authorId","kind","body","bodyFold","mentionsJson","cardsJson","hasLink","requireAck","pinned","createdAt") VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        [uid(), conv.id, actor.id, kind, body, body.toLowerCase(), JSON.stringify(mentions), JSON.stringify(cardList), hasLinkIn(body, cardList) ? 1 : 0,
          kind === 'announcement' && inp.requireAck ? 1 : 0, kind === 'announcement' && inp.pinned !== false ? 1 : 0, t]);
      const files = await attachFiles(conn, actor, inp.attachments, id);
      if (files.length) await conn.run('UPDATE "Message" SET "attachmentsJson" = ? WHERE "id" = ?', [JSON.stringify(files), id]);
      await conn.run('INSERT INTO "ConversationMember" ("conversationId","memberId","lastReadAt","joinedAt") VALUES (?,?,?,?) ON CONFLICT("conversationId","memberId") DO UPDATE SET "lastReadAt" = excluded."lastReadAt"', [conv.id, actor.id, t, t]);
      if (kind === 'announcement' || kind === 'handoff') {
        for (const m of await ctx.directory()) {
          if (m.id !== actor.id) await ctx.addInbox(conn, { memberId: m.id, kind: kind === 'announcement' ? 'announcement' : 'handoff', messageId: id, conversationId: conv.id, actorId: actor.id });
        }
      } else {
        const blocked = thread ? new Set(await membersWhoCannotSee(mentions, thread.type, thread.id)) : new Set();
        for (const m of mentions) {
          await ctx.addInbox(conn, { memberId: m, kind: blocked.has(m) ? 'mention_blocked' : 'mention', messageId: id, conversationId: conv.id, subjectType: thread && thread.type, subjectId: thread && thread.id, actorId: actor.id });
        }
      }
      return id;
    });
    if (kind === 'announcement') await ctx.audit('team.announce', { detail: { announcement: message } });
    const row = await db.get('SELECT * FROM "Message" WHERE "id" = ?', [message]);
    const [shaped] = await shapeMessages(actor, [row], { settings, moderate: policy.canModerate(actor) });
    const targets = kind === 'announcement' || kind === 'handoff' ? 'all' : (recipients || mentions);
    ctx.emit({ kind: 'message', conversationId: conv.id, conversationKind: conv.kind, memberIds: targets, actorId: actor.id, mentions, message: kind });
    return shaped;
  }

  async function ownedMessage(actor, id) {
    const m = await db.get('SELECT * FROM "Message" WHERE "id" = ?', [id]);
    if (!m) throw coded('Message not found.', 'NOT_FOUND');
    return m;
  }

  async function editMessage(actor, input) {
    await ctx.requireUse(actor);
    const settings = await ctx.settings();
    const m = await ownedMessage(actor, needInt(input && input.id, 'Message'));
    if (m.authorId !== actor.id) throw coded('You can only edit your own messages.', 'FORBIDDEN');
    if (m.deletedAt || m.hiddenAt) throw coded('This message was removed.', 'FORBIDDEN');
    if (!policy.withinEditWindow(m, settings, now())) throw coded(`Messages can be edited for ${settings.editWindowMin} minutes after sending.`, 'EDIT_WINDOW');
    const conv = await loadConversation(m.conversationId);
    const a = await access(actor, conv, settings);
    if (!a.post || conv.archivedAt) throw coded('You cannot write in this conversation.', 'FORBIDDEN');
    const body = await checkSecrets(String(input.body == null ? '' : input.body).replace(/\r\n/g, '\n').trim(), input.secrets);
    if (!body && m.attachmentsJson === '[]' && m.cardsJson === '[]') throw coded('Write a message first.', 'BAD_INPUT');
    if (body.length > BODY_MAX) throw coded(`A message can be up to ${BODY_MAX} characters.`, 'BAD_INPUT');
    const keep = parseJson(m.mentionsJson, []);
    const mentions = (await validMentions(actor, input.mentions == null ? keep : input.mentions)).filter((id) => keep.includes(id));
    await db.run('UPDATE "Message" SET "body" = ?, "bodyFold" = ?, "mentionsJson" = ?, "hasLink" = ?, "editedAt" = ? WHERE "id" = ?', [body, body.toLowerCase(), JSON.stringify(mentions), hasLinkIn(body, parseJson(m.cardsJson, [])) ? 1 : 0, now(), m.id]);
    ctx.emit({ kind: 'message', conversationId: conv.id, conversationKind: conv.kind, memberIds: [], actorId: actor.id });
    const [shaped] = await shapeMessages(actor, [await db.get('SELECT * FROM "Message" WHERE "id" = ?', [m.id])], { settings, moderate: a.moderate });
    return shaped;
  }

  async function removeFilesOf(messageIds) {
    if (!messageIds.length) return;
    const files = await db.all(`SELECT "uid", "mime" FROM "TeamFile" WHERE "messageId" IN (${messageIds.map(() => '?').join(',')})`, messageIds);
    for (const f of files) { try { if (deps.files) await deps.files.remove(f.uid, f.mime); } catch (e) { /* already gone */ } }
    await db.run(`DELETE FROM "TeamFile" WHERE "messageId" IN (${messageIds.map(() => '?').join(',')})`, messageIds);
  }

  // Delete: the author inside the edit window, or a moderator (channels, threads, announcements) at any
  // time. The text is erased; a moderator's delete is logged with who and when, never the text.
  async function deleteMessage(actor, input) {
    await ctx.requireUse(actor);
    const settings = await ctx.settings();
    const m = await ownedMessage(actor, needInt(input && input.id, 'Message'));
    if (m.deletedAt) return { ok: true };
    const conv = await loadConversation(m.conversationId);
    const a = await access(actor, conv, settings);
    if (!a.read) throw coded('You cannot open this conversation.', 'FORBIDDEN');
    const own = m.authorId === actor.id;
    const byModerator = !own && a.moderate && conv.kind !== 'direct' && conv.kind !== 'handoff';
    if (own) { if (!policy.withinEditWindow(m, settings, now())) throw coded(`Messages can be deleted for ${settings.editWindowMin} minutes after sending.`, 'EDIT_WINDOW'); }
    else if (!byModerator) throw coded('You cannot delete this message.', 'FORBIDDEN');
    await db.tx(async (conn) => {
      await conn.run('UPDATE "Message" SET "body" = \'\', "bodyFold" = \'\', "cardsJson" = \'[]\', "attachmentsJson" = \'[]\', "mentionsJson" = \'[]\', "hasLink" = 0, "pinned" = 0, "deletedAt" = ?, "deletedById" = ? WHERE "id" = ?', [now(), actor.id, m.id]);
      await conn.run('DELETE FROM "InboxItem" WHERE "messageId" = ?', [m.id]);
    });
    await removeFilesOf([m.id]);
    if (byModerator) await ctx.audit('team.message.delete', { detail: { conversationId: conv.id, conversation: conv.kind, authorId: m.authorId, messageId: m.id } });
    ctx.emit({ kind: 'message', conversationId: conv.id, conversationKind: conv.kind, memberIds: [], actorId: actor.id });
    return { ok: true };
  }

  async function hideMessage(actor, input) {
    await ctx.requireUse(actor);
    const settings = await ctx.settings();
    const m = await ownedMessage(actor, needInt(input && input.id, 'Message'));
    const conv = await loadConversation(m.conversationId);
    const a = await access(actor, conv, settings);
    if (!a.moderate || conv.kind === 'direct' || conv.kind === 'handoff' || m.authorId === actor.id) throw coded('Only a moderator can hide other members\' messages in channels and threads.', 'FORBIDDEN');
    const hide = input.hidden !== false;
    await db.run('UPDATE "Message" SET "hiddenAt" = ?, "hiddenById" = ? WHERE "id" = ?', [hide ? now() : null, hide ? actor.id : null, m.id]);
    await ctx.audit(hide ? 'team.message.hide' : 'team.message.unhide', { detail: { conversationId: conv.id, conversation: conv.kind, authorId: m.authorId, messageId: m.id } });
    ctx.emit({ kind: 'message', conversationId: conv.id, conversationKind: conv.kind, memberIds: [], actorId: actor.id });
    return { ok: true, hidden: hide };
  }

  // ---- announcements ----

  async function listAnnouncements(actor, input) {
    await ctx.requireUse(actor);
    const settings = await ctx.settings();
    const conv = await singleton('announce', 'Announcements', null);
    const limit = Math.min(Math.max(asInt(input && input.limit) || PAGE, 1), 100);
    const rows = await db.all('SELECT * FROM "Message" WHERE "conversationId" = ? AND "deletedAt" IS NULL ORDER BY "pinned" DESC, "id" DESC LIMIT ?', [conv.id, limit]);
    const messages = await shapeMessages(actor, rows, { settings, moderate: policy.canModerate(actor) });
    return { conversationId: conv.id, messages, canPost: policy.canAnnounce(actor) };
  }

  async function ackAnnouncement(actor, input) {
    await ctx.requireUse(actor);
    const m = await ownedMessage(actor, needInt(input && input.id, 'Announcement'));
    if (m.kind !== 'announcement' || m.deletedAt) throw coded('Not an announcement.', 'BAD_INPUT');
    const t = now();
    await db.run('INSERT OR IGNORE INTO "MessageAck" ("messageId","memberId","ackAt") VALUES (?,?,?)', [m.id, actor.id, t]);
    await db.run('UPDATE "InboxItem" SET "readAt" = ? WHERE "memberId" = ? AND "messageId" = ? AND "readAt" IS NULL', [t, actor.id, m.id]);
    return { ok: true };
  }

  async function pinAnnouncement(actor, input) {
    await ctx.requireUse(actor);
    const m = await ownedMessage(actor, needInt(input && input.id, 'Announcement'));
    if (m.kind !== 'announcement') throw coded('Not an announcement.', 'BAD_INPUT');
    if (!policy.canAnnounce(actor)) throw coded('Only the Owner and Admins can pin announcements.', 'FORBIDDEN');
    await db.run('UPDATE "Message" SET "pinned" = ? WHERE "id" = ?', [input.pinned === false ? 0 : 1, m.id]);
    return { ok: true };
  }

  // Who has read an announcement: for the people who can post one.
  async function announcementReaders(actor, input) {
    await ctx.requireUse(actor);
    if (!policy.canAnnounce(actor)) throw coded('Only the Owner and Admins can see who read an announcement.', 'FORBIDDEN');
    const m = await ownedMessage(actor, needInt(input && input.id, 'Announcement'));
    const acks = await db.all('SELECT "memberId", "ackAt" FROM "MessageAck" WHERE "messageId" = ?', [m.id]);
    const done = new Map(acks.map((a) => [a.memberId, a.ackAt]));
    const people = ctx.peopleFrom(await ctx.members());
    const dir = (await ctx.directory()).filter((d) => d.id !== m.authorId);
    return {
      read: dir.filter((d) => done.has(d.id)).map((d) => ({ ...people.dto(d.id), at: done.get(d.id) })),
      unread: dir.filter((d) => !done.has(d.id)).map((d) => people.dto(d.id))
    };
  }

  async function listHandoffs(actor) {
    await ctx.requireUse(actor);
    const settings = await ctx.settings();
    const conv = await singleton('handoff', 'Shift handoff', null);
    const rows = await db.all('SELECT * FROM "Message" WHERE "conversationId" = ? AND "deletedAt" IS NULL AND "hiddenAt" IS NULL ORDER BY "id" DESC LIMIT 20', [conv.id]);
    const unreadIds = new Set((await db.all('SELECT "messageId" FROM "InboxItem" WHERE "memberId" = ? AND "kind" = ? AND "readAt" IS NULL', [actor.id, 'handoff'])).map((r) => r.messageId));
    const messages = await shapeMessages(actor, rows, { settings, moderate: false });
    return messages.map((m) => ({ ...m, unread: unreadIds.has(m.id) }));
  }

  // ---- inbox ----

  async function listInbox(actor, input) {
    await ctx.requireUse(actor);
    const settings = await ctx.settings();
    const unreadOnly = Boolean(input && input.unreadOnly);
    const kind = input && input.kind ? String(input.kind) : null;
    const rows = await db.all(
      `SELECT * FROM "InboxItem" WHERE "memberId" = ? ${unreadOnly ? 'AND "readAt" IS NULL' : ''} ${kind ? 'AND "kind" = ?' : ''} ORDER BY "id" DESC LIMIT 200`,
      kind ? [actor.id, kind] : [actor.id]);
    const list = await ctx.members();
    const people = ctx.peopleFrom(list);
    const subjectItems = rows.filter((r) => r.subjectType && r.subjectId).map((r) => ({ type: r.subjectType, id: r.subjectId }));
    const reqRows = rows.filter((r) => r.requestId);
    const requests = reqRows.length ? await db.all(`SELECT * FROM "AccessRequest" WHERE "id" IN (${reqRows.map(() => '?').join(',')})`, reqRows.map((r) => r.requestId)) : [];
    const reqById = new Map(requests.map((r) => [r.id, r]));
    const resolved = await resolveSubjects(actor, [...subjectItems, ...requests.map((r) => ({ type: 'profile', id: r.profileId }))]);
    const msgRows = rows.filter((r) => r.messageId);
    const msgs = msgRows.length ? await db.all(`SELECT * FROM "Message" WHERE "id" IN (${msgRows.map(() => '?').join(',')})`, msgRows.map((r) => r.messageId)) : [];
    const msgById = new Map(msgs.map((m) => [m.id, m]));
    const taskRows = rows.filter((r) => r.taskId);
    const taskList = taskRows.length ? await tasks.byIds(actor, taskRows.map((r) => r.taskId)) : new Map();
    const out = [];
    for (const r of rows) {
      const item = { id: r.id, kind: r.kind, createdAt: r.createdAt, unread: !r.readAt, actor: r.actorId ? people.dto(r.actorId) : null, conversationId: r.conversationId || null };
      const m = r.messageId ? msgById.get(r.messageId) : null;
      if (r.subjectType && r.subjectId) {
        const sr = resolved.get(subjectKey(r.subjectType, r.subjectId));
        item.subject = { type: r.subjectType, id: r.subjectId, state: !sr || !sr.exists ? 'missing' : sr.visible ? 'ok' : 'noaccess', title: sr && sr.visible ? sr.title : null };
        if (r.kind === 'mention_blocked' && item.subject.state === 'ok') item.kind = 'mention';
      }
      if (item.kind === 'mention_blocked') { item.requested = item.subject && item.subject.type === 'profile' ? (await pendingRequestsOf(actor)).has(item.subject.id) : false; out.push(item); continue; }
      if (m && !m.deletedAt && !m.hiddenAt) {
        const [shaped] = await shapeMessages(actor, [m], { settings, moderate: false });
        item.message = shaped;
      } else if (r.messageId) { item.removed = true; }
      if (r.taskId) item.task = taskList.get(r.taskId) || null;
      if (r.requestId) {
        const q = reqById.get(r.requestId);
        if (q) {
          const sr = resolved.get(subjectKey('profile', q.profileId));
          item.request = { id: q.id, status: q.status, level: q.level, profileId: q.profileId, profileTitle: sr && sr.visible ? sr.title : null, requester: people.dto(q.memberId), decidedBy: q.decidedById ? people.dto(q.decidedById) : null };
        }
      }
      out.push(item);
    }
    return out;
  }

  async function markInboxRead(actor, input) {
    await ctx.requireUse(actor);
    const t = now();
    if (input && input.all) { await db.run('UPDATE "InboxItem" SET "readAt" = ? WHERE "memberId" = ? AND "readAt" IS NULL', [t, actor.id]); return { ok: true }; }
    const ids = (Array.isArray(input && input.ids) ? input.ids : []).map(asInt).filter(Boolean).slice(0, 500);
    if (ids.length) await db.run(`UPDATE "InboxItem" SET "readAt" = ? WHERE "memberId" = ? AND "id" IN (${ids.map(() => '?').join(',')}) AND "readAt" IS NULL`, [t, actor.id, ...ids]);
    return { ok: true };
  }

  // ---- access requests ----

  async function requestAccess(actor, input) {
    await ctx.requireUse(actor);
    const profileId = needInt(input && input.profileId, 'Profile');
    const r = (await resolveSubjects(actor, [{ type: 'profile', id: profileId }])).get(subjectKey('profile', profileId));
    if (!r || !r.exists) throw coded('This profile no longer exists.', 'NOT_FOUND');
    if (r.visible) throw coded('You already have access to this profile.', 'BAD_INPUT');
    const pending = await db.get('SELECT "id" FROM "AccessRequest" WHERE "profileId" = ? AND "memberId" = ? AND "status" = ?', [profileId, actor.id, 'pending']);
    if (pending) return { id: pending.id, already: true };
    const approvers = [];
    for (const m of await ctx.directory()) {
      if (policy.rank(m) >= 3 && m.id !== actor.id && (await deps.canGrantAccess(m, profileId, actor.id))) approvers.push(m.id);
    }
    if (!approvers.length) throw coded('No Owner or Admin can share this profile. Ask the person who owns it.', 'NO_APPROVER');
    const level = input.level === 'edit' ? 'edit' : 'use';
    const id = await db.tx(async (conn) => {
      const rid = await conn.insert('INSERT INTO "AccessRequest" ("uid","profileId","memberId","level","status","createdAt") VALUES (?,?,?,?,?,?)', [uid(), profileId, actor.id, level, 'pending', now()]);
      for (const a of approvers) await ctx.addInbox(conn, { memberId: a, kind: 'access_request', requestId: rid, subjectType: 'profile', subjectId: profileId, actorId: actor.id });
      return rid;
    });
    ctx.emit({ kind: 'request', memberIds: approvers, actorId: actor.id });
    return { id, already: false, approvers: approvers.length };
  }

  async function decideAccessRequest(actor, input) {
    await ctx.requireUse(actor);
    const req = await db.get('SELECT * FROM "AccessRequest" WHERE "id" = ?', [needInt(input && input.requestId, 'Request')]);
    if (!req) throw coded('Request not found.', 'NOT_FOUND');
    if (req.status !== 'pending') throw coded('This request was already answered.', 'BAD_INPUT');
    if (policy.rank(actor) < 3 || !(await deps.canGrantAccess(actor, req.profileId, req.memberId))) throw coded('You cannot share this profile with that member.', 'FORBIDDEN');
    const approve = input.approve === true;
    const level = input.level === 'edit' ? 'edit' : (input.level === 'use' ? 'use' : req.level);
    const t = now();
    if (approve) await deps.grantAccess({ profileId: req.profileId, memberId: req.memberId, level, grantedBy: actor.id });
    await db.tx(async (conn) => {
      await conn.run('UPDATE "AccessRequest" SET "status" = ?, "level" = ?, "decidedById" = ?, "decidedAt" = ? WHERE "id" = ?', [approve ? 'approved' : 'denied', level, actor.id, t, req.id]);
      await conn.run('UPDATE "InboxItem" SET "readAt" = ? WHERE "requestId" = ? AND "kind" = ? AND "readAt" IS NULL', [t, req.id, 'access_request']);
      await ctx.addInbox(conn, { memberId: req.memberId, kind: 'access_decision', requestId: req.id, subjectType: 'profile', subjectId: req.profileId, actorId: actor.id });
    });
    if (!approve) await ctx.audit('team.access.deny', { profileId: req.profileId, detail: { memberId: req.memberId } });
    ctx.emit({ kind: 'request', memberIds: [req.memberId], actorId: actor.id });
    return { ok: true, approved: approve, level };
  }

  // ---- search ----

  async function search(actor, input) {
    await ctx.requireUse(actor);
    const settings = await ctx.settings();
    const inp = input && typeof input === 'object' ? input : {};
    const q = String(inp.q || '').trim().toLowerCase().slice(0, 100);
    const filters = Boolean(asInt(inp.memberId) || asInt(inp.conversationId) || inp.from || inp.to || inp.hasLink);
    if (q.length < 2 && !filters) return { messages: [], tasks: [] };
    const where = ['m."deletedAt" IS NULL', 'm."hiddenAt" IS NULL',
      `(c."kind" <> 'direct' OR EXISTS (SELECT 1 FROM "ConversationMember" cm WHERE cm."conversationId" = c."id" AND cm."memberId" = ?))`];
    const params = [actor.id];
    if (q) { where.push('m."bodyFold" LIKE ? ESCAPE \'\\\''); params.push(`%${likeEscape(q)}%`); }
    if (asInt(inp.memberId)) { where.push('m."authorId" = ?'); params.push(asInt(inp.memberId)); }
    if (asInt(inp.conversationId)) { where.push('m."conversationId" = ?'); params.push(asInt(inp.conversationId)); }
    if (asInt(inp.from)) { where.push('m."createdAt" >= ?'); params.push(asInt(inp.from)); }
    if (asInt(inp.to)) { where.push('m."createdAt" <= ?'); params.push(asInt(inp.to)); }
    if (inp.hasLink) where.push('m."hasLink" = 1');
    const rows = await db.all(
      `SELECT m.*, c."kind" AS "convKind", c."title" AS "convTitle", c."subjectType" AS "convSubjectType", c."subjectId" AS "convSubjectId"
       FROM "Message" m JOIN "Conversation" c ON c."id" = m."conversationId" WHERE ${where.join(' AND ')} ORDER BY m."id" DESC LIMIT 400`, params);
    const threadItems = rows.filter((r) => r.convKind === 'thread').map((r) => ({ type: r.convSubjectType, id: r.convSubjectId }));
    const resolved = await resolveSubjects(actor, threadItems);
    const visibleRows = rows.filter((r) => { if (r.convKind !== 'thread') return true; const s = resolved.get(subjectKey(r.convSubjectType, r.convSubjectId)); return Boolean(s && s.visible); }).slice(0, SEARCH_MAX);
    const people = ctx.peopleFrom(await ctx.members());
    const shaped = await shapeMessages(actor, visibleRows, { settings, moderate: false });
    const messages = shaped.map((m, i) => {
      const r = visibleRows[i];
      let where2;
      if (r.convKind === 'thread') { const s = resolved.get(subjectKey(r.convSubjectType, r.convSubjectId)); where2 = { kind: 'thread', subjectType: r.convSubjectType, subjectId: r.convSubjectId, title: s.title }; }
      else if (r.convKind === 'direct') where2 = { kind: 'direct', title: null };
      else where2 = { kind: r.convKind, title: r.convTitle };
      return { ...m, where: where2 };
    });
    void people;
    const taskHits = q.length >= 2 ? await tasks.search(actor, q) : [];
    return { messages, tasks: taskHits };
  }

  // ---- attachments ----

  const MIME_BY_MAGIC = [
    ['image/png', (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47],
    ['image/jpeg', (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
    ['image/gif', (b) => b.length > 6 && b.slice(0, 3).toString('latin1') === 'GIF'],
    ['image/webp', (b) => b.length > 12 && b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP']
  ];

  async function addAttachment(actor, input) {
    await ctx.requireUse(actor);
    if (!deps.files) throw coded('Attachments are not available.', 'FORBIDDEN');
    const buf = Buffer.isBuffer(input && input.data) ? input.data : Buffer.from(String((input && input.dataBase64) || ''), 'base64');
    if (!buf.length) throw coded('The image is empty.', 'BAD_INPUT');
    if (buf.length > IMAGE_MAX_BYTES) throw coded('Images can be up to 10 MB.', 'TOO_LARGE');
    const hit = MIME_BY_MAGIC.find(([, test]) => test(buf));
    if (!hit) throw coded('Only images (PNG, JPEG, GIF, WebP) can be attached.', 'BAD_INPUT');
    const fileUid = uid();
    const name = String((input && input.name) || 'screenshot').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80) || 'screenshot';
    await deps.files.write(fileUid, hit[0], buf);
    await db.run('INSERT INTO "TeamFile" ("uid","uploaderId","name","mime","size","createdAt") VALUES (?,?,?,?,?,?)', [fileUid, actor.id, name, hit[0], buf.length, now()]);
    return { uid: fileUid, name, mime: hit[0], size: buf.length };
  }

  async function getAttachment(actor, input) {
    await ctx.requireUse(actor);
    const f = await db.get('SELECT * FROM "TeamFile" WHERE "uid" = ?', [String((input && input.uid) || '')]);
    if (!f) throw coded('Attachment not found.', 'NOT_FOUND');
    if (f.messageId) {
      const m = await db.get('SELECT * FROM "Message" WHERE "id" = ?', [f.messageId]);
      if (!m || m.deletedAt) throw coded('Attachment not found.', 'NOT_FOUND');
      const { a } = await requireRead(actor, m.conversationId);
      if (m.hiddenAt && !a.moderate) throw coded('Attachment not found.', 'NOT_FOUND');
    } else if (f.uploaderId !== actor.id) {
      throw coded('Attachment not found.', 'NOT_FOUND');
    }
    const data = await deps.files.read(f.uid, f.mime);
    if (!data) throw coded('Attachment not found.', 'NOT_FOUND');
    return { mime: f.mime, name: f.name, dataBase64: data.toString('base64') };
  }

  async function discardAttachment(actor, input) {
    await ctx.requireUse(actor);
    const f = await db.get('SELECT * FROM "TeamFile" WHERE "uid" = ? AND "uploaderId" = ? AND "messageId" IS NULL', [String((input && input.uid) || ''), actor.id]);
    if (f) { await db.run('DELETE FROM "TeamFile" WHERE "uid" = ?', [f.uid]); try { await deps.files.remove(f.uid, f.mime); } catch (e) { /* gone */ } }
    return { ok: true };
  }

  // ---- settings and retention ----

  async function getSettings(actor) {
    const s = await ctx.settings();
    return { ...s, canManage: Boolean(actor) && policy.canManageSettings(actor), ownerCanRead: true, retentionChoices: policy.RETENTION_CHOICES, filesEncrypted: Boolean(deps.files && deps.files.encrypting && deps.files.encrypting()) };
  }

  async function setSettings(actor, patch) {
    if (!actor || !policy.canManageSettings(actor)) throw coded('Only the Owner, or an Admin who may change workspace settings, can change Team Hub settings.', 'FORBIDDEN');
    const cur = await ctx.settings();
    const next = policy.normalizeSettings({ ...cur, ...(patch && typeof patch === 'object' ? patch : {}) });
    await deps.settings.set(next);
    await ctx.audit('team.settings', { detail: { enabled: next.enabled, retentionDays: next.retentionDays, channelCreators: next.channelCreators, editWindowMin: next.editWindowMin } });
    if (next.retentionDays !== cur.retentionDays) { lastRetentionAt = now(); await runRetention(); }
    return getSettings(actor);
  }

  async function maybeRetention() {
    const t = now();
    if (t - lastRetentionAt < HOUR) return null;
    lastRetentionAt = t;
    return runRetention();
  }

  // Deletes messages older than the retention choice (pinned announcements stay), with their images,
  // acknowledgements and inbox rows. Images never attached to a message are dropped after a day.
  async function runRetention() {
    const s = await ctx.settings();
    let removed = 0;
    if (s.retentionDays) {
      const cutoff = now() - s.retentionDays * 86400000;
      for (;;) {
        const ids = (await db.all('SELECT "id" FROM "Message" WHERE "createdAt" < ? AND "pinned" = 0 LIMIT 2000', [cutoff])).map((r) => r.id);
        if (!ids.length) break;
        const marks = ids.map(() => '?').join(',');
        await removeFilesOf(ids);
        await db.tx(async (conn) => {
          await conn.run(`DELETE FROM "MessageAck" WHERE "messageId" IN (${marks})`, ids);
          await conn.run(`DELETE FROM "InboxItem" WHERE "messageId" IN (${marks})`, ids);
          await conn.run(`DELETE FROM "Message" WHERE "id" IN (${marks})`, ids);
        });
        removed += ids.length;
      }
      await db.run('DELETE FROM "InboxItem" WHERE "readAt" IS NOT NULL AND "createdAt" < ?', [cutoff]);
      if (removed) await ctx.audit('team.retention', { detail: { removed, days: s.retentionDays } });
    }
    const stale = await db.all('SELECT "uid", "mime" FROM "TeamFile" WHERE "messageId" IS NULL AND "createdAt" < ?', [now() - 86400000]);
    for (const f of stale) { try { if (deps.files) await deps.files.remove(f.uid, f.mime); } catch (e) { /* gone */ } await db.run('DELETE FROM "TeamFile" WHERE "uid" = ?', [f.uid]); }
    return { removed };
  }

  const tasks = createTasks(ctx, { resolveSubjects, subjectKey, asInt, needInt, requireUse: ctx.requireUse });

  return {
    summary, directory, listConversations, createChannel, setChannelArchived, openDirect,
    readMessages, markRead, setMuted, openThread, threadCounts, setPinnedNote,
    precheck, send, editMessage, deleteMessage, hideMessage,
    listAnnouncements, ackAnnouncement, pinAnnouncement, announcementReaders, listHandoffs,
    listInbox, markInboxRead, requestAccess, decideAccessRequest, search,
    addAttachment, getAttachment, discardAttachment,
    getSettings, setSettings, runRetention,
    tasks: {
      list: tasks.list, create: tasks.create, createList: tasks.createList, update: tasks.update, remove: tasks.remove
    },
    _ctx: ctx
  };
}

module.exports = { createTeamService, BODY_MAX, IMAGE_MAX_BYTES };
