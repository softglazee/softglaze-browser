'use strict';
// What every Team Hub operation shares: the database, the clock, the workspace setting, the member
// directory and the rule "who may use Team Hub at all". Built once per service.

const crypto = require('node:crypto');
const policy = require('./policy');
const { createClock } = require('./store');

function coded(message, code, extra) {
  return Object.assign(new Error(message), { code }, extra || {});
}

function createContext(deps) {
  const db = deps.db;
  const now = deps.now || createClock();
  const uid = deps.uuid || (() => crypto.randomUUID());

  async function settings() { return policy.normalizeSettings(deps.settings ? await deps.settings.get() : null); }
  async function members() { return deps.members.list(); }

  // The person shown for an id; a deleted member (or an author id with no row) is "Former member".
  function peopleFrom(list) {
    const byId = new Map(list.map((m) => [m.id, m]));
    const dto = (id) => {
      const m = byId.get(id) || (Number(id) === -1 ? { id: -1, name: 'Super Admin', initials: 'SA', color: '#f59e0b', role: 'SUPER_ADMIN', status: 'active' } : null);
      if (!m) return { id: id == null ? null : id, name: null, initials: null, color: null, role: null, former: true };
      return { id: m.id, name: m.name, initials: m.initials || String(m.name || '?').slice(0, 2).toUpperCase(), color: m.color || null, role: m.role, former: false, inactive: !policy.isActive(m) };
    };
    return { byId, dto };
  }

  // Why Team Hub is not usable for this member right now, or null when it is.
  async function stateFor(actor) {
    if (!actor) return 'no-member';
    // The Super Admin is exempt from the seat count, like everywhere else in the app.
    if (!policy.isSuper(actor) && deps.planAllows && !(await deps.planAllows())) return 'one-seat';
    const s = await settings();
    if (!s.enabled) return 'off';
    if (!policy.isActive(actor)) return 'inactive';
    if (!policy.canUse(actor, s)) return 'no-permission';
    return null;
  }

  const STATE_TEXT = {
    'no-member': 'Sign in as a member to use Team Hub.',
    'super-admin': 'Team Hub is for workspace members. Sign in as a member to use it.',
    'one-seat': 'Team Hub needs a plan with more than one seat.',
    off: 'Team Hub is turned off for this workspace.',
    inactive: 'This account cannot use Team Hub right now.',
    'no-permission': 'Team Hub chat was turned off for your account by an administrator.'
  };

  async function requireUse(actor) {
    const state = await stateFor(actor);
    if (state) throw coded(STATE_TEXT[state], state === 'one-seat' ? 'PLAN_REQUIRED' : 'FORBIDDEN', { teamState: state });
    return actor;
  }

  // Members who can be mentioned, messaged or assigned: active and allowed to use chat.
  async function directory() {
    const s = await settings();
    return (await members()).filter((m) => policy.canUse(m, s));
  }

  const audit = (action, opts) => (deps.audit ? deps.audit(action, opts) : Promise.resolve());
  const emit = (event) => { try { if (deps.emit) deps.emit(event); } catch (e) { /* a window closing must not fail a send */ } };

  // One inbox row. `readAt` set means it is already read (the author's own, a resolved request).
  async function addInbox(conn, row) {
    const t = now();
    await conn.run(
      'INSERT INTO "InboxItem" ("uid","memberId","kind","messageId","taskId","requestId","conversationId","subjectType","subjectId","actorId","createdAt","readAt") VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      [uid(), row.memberId, row.kind, row.messageId || null, row.taskId || null, row.requestId || null, row.conversationId || null,
        row.subjectType || null, row.subjectId || null, row.actorId || null, t, row.readAt || null]
    );
  }

  return { db, deps, now, uid, settings, members, peopleFrom, stateFor, requireUse, directory, audit, emit, addInbox, coded, STATE_TEXT };
}

module.exports = { createContext, coded };
