'use strict';
// The Team Hub request handler. ipcHandlers.js passes in what only it knows (the database, the signed-in
// member, settings, the audit log, window events) and registers `call` on one channel. Every op acts as
// the signed-in member: SoftGlaze AI and Developer API tokens get no chat access (they are refused here).

const { createTeamService } = require('./service');
const { fromPrisma } = require('./store');
const { createSubjects } = require('./subjects');
const { createFiles } = require('./files');
const { coded } = require('./context');
const permissions = require('../permissions');

const SETTING_KEY = 'teamHub';

function createTeamHandlers(deps) {
  const subjects = createSubjects({ getPrisma: deps.getPrisma });
  const known = { at: 0, list: [] };

  // Stored secrets the guard matches exactly: proxy passwords, saved account passwords and 2FA seeds on
  // profiles, and Data Vault passwords. Read in main only, cached for a minute, never sent anywhere.
  async function knownSecrets() {
    if (Date.now() - known.at < 60000) return known.list;
    const db = deps.getPrisma();
    const out = new Set();
    try {
      for (const p of await db.proxy.findMany({ where: { password: { not: null } }, select: { password: true } })) if (p.password) out.add(p.password);
      for (const p of await db.profile.findMany({ where: { OR: [{ twoFactorSeed: { not: null } }, { platformAccounts: { not: null } }] }, select: { twoFactorSeed: true, platformAccounts: true } })) {
        if (p.twoFactorSeed) out.add(String(p.twoFactorSeed).replace(/\s+/g, ''));
        try { for (const a of JSON.parse(p.platformAccounts || '[]')) { if (a && a.password) out.add(String(a.password)); if (a && a.twoFa) out.add(String(a.twoFa).replace(/\s+/g, '')); } } catch (e) { /* not JSON */ }
      }
      for (const v of await db.personaData.findMany({ select: { password: true } })) if (v.password) out.add(v.password);
    } catch (e) { /* a missing table or locked database: the pattern checks still run */ }
    known.at = Date.now();
    known.list = [...out].filter((s) => s && s.length >= 6 && s.length <= 200 && !/^•+$/.test(s));
    return known.list;
  }

  const files = createFiles({ dir: () => deps.filesDir(), encrypt: deps.encryptFiles, sealer: deps.sealer });
  const service = createTeamService({
    db: fromPrisma(deps.getPrisma),
    settings: { get: () => deps.readSetting(SETTING_KEY, null), set: (v) => deps.writeSetting(SETTING_KEY, v) },
    // The Super Admin (the source owner, no database row) takes part as an Owner-level member named "Super Admin".
    members: { list: async () => [...await deps.getPrisma().member.findMany({ select: { id: true, name: true, role: true, status: true, inviteStatus: true, parentMemberId: true, permissionsJson: true, color: true, initials: true } }), ...(deps.superAdminActive && await deps.superAdminActive() ? [permissions.SUPER_ADMIN] : [])] },
    subjects,
    startLinks: async () => { const g = await deps.readSetting('globalSettings', {}); return Array.isArray(g.startPageLinks) ? g.startPageLinks.filter((l) => l && l.url) : []; },
    canGrantAccess: (approver, profileId, requesterId) => deps.canGrantAccess(approver, profileId, requesterId),
    grantAccess: (g) => deps.grantAccess(g),
    audit: (action, opts) => deps.audit(action, opts),
    knownSecrets,
    files,
    planAllows: deps.planAllows,
    emit: (e) => deps.emit(e)
  });

  // op -> (actor, args) -> result
  const OPS = {
    summary: (a) => service.summary(a),
    directory: (a) => service.directory(a),
    conversations: (a) => service.listConversations(a),
    'channel-create': (a, x) => service.createChannel(a, x),
    'channel-archive': (a, x) => service.setChannelArchived(a, x),
    'direct-open': (a, x) => service.openDirect(a, x),
    messages: (a, x) => service.readMessages(a, x),
    'mark-read': (a, x) => service.markRead(a, x),
    mute: (a, x) => service.setMuted(a, x),
    thread: (a, x) => service.openThread(a, x),
    'thread-counts': (a, x) => service.threadCounts(a, x),
    'note-set': (a, x) => service.setPinnedNote(a, x),
    precheck: (a, x) => service.precheck(a, x),
    send: (a, x) => service.send(a, x),
    edit: (a, x) => service.editMessage(a, x),
    delete: (a, x) => service.deleteMessage(a, x),
    hide: (a, x) => service.hideMessage(a, x),
    announcements: (a, x) => service.listAnnouncements(a, x),
    'announce-ack': (a, x) => service.ackAnnouncement(a, x),
    'announce-pin': (a, x) => service.pinAnnouncement(a, x),
    'announce-readers': (a, x) => service.announcementReaders(a, x),
    handoffs: (a) => service.listHandoffs(a),
    inbox: (a, x) => service.listInbox(a, x),
    'inbox-read': (a, x) => service.markInboxRead(a, x),
    'access-request': (a, x) => service.requestAccess(a, x),
    'access-decide': (a, x) => service.decideAccessRequest(a, x),
    search: (a, x) => service.search(a, x),
    'attachment-add': (a, x) => service.addAttachment(a, x),
    'attachment-get': (a, x) => service.getAttachment(a, x),
    'attachment-discard': (a, x) => service.discardAttachment(a, x),
    'settings-get': (a) => service.getSettings(a),
    'settings-set': (a, x) => service.setSettings(a, x),
    'tasks-list': (a, x) => service.tasks.list(a, x),
    'task-create': (a, x) => service.tasks.create(a, x),
    'task-list-create': (a, x) => service.tasks.createList(a, x),
    'task-update': (a, x) => service.tasks.update(a, x),
    'task-delete': (a, x) => service.tasks.remove(a, x)
  };

  async function call(payload) {
    const { op, args } = payload && typeof payload === 'object' ? payload : {};
    const fn = Object.prototype.hasOwnProperty.call(OPS, op) ? OPS[op] : null;
    if (!fn) throw coded('Unknown Team Hub request.', 'BAD_INPUT');
    if (deps.isTokenCall()) throw coded('Team Hub is not available to SoftGlaze AI or the Developer API.', 'FORBIDDEN');
    const actor = await deps.getActor();
    return fn(actor, args && typeof args === 'object' ? args : {});
  }

  return { call, service, files, OPS: Object.keys(OPS) };
}

module.exports = { createTeamHandlers, SETTING_KEY };
