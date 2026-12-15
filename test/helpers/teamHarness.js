'use strict';
// A Team Hub service on a REAL throwaway SQLite database (every app migration applied in order, the way
// src/main/database.js does it), with fake members, items and access rules.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createTeamService } = require('../../src/main/team/service');
const { fromNodeSqlite, createClock } = require('../../src/main/team/store');

const MIGRATIONS = path.join(__dirname, '..', '..', 'prisma', 'migrations');

function statementsOf(sql) {
  const cleaned = sql.split(/\r?\n/).filter((l) => !l.trim().startsWith('--')).join('\n');
  const out = []; let buf = ''; let inStr = false;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inStr) { buf += ch; if (ch === "'") { if (cleaned[i + 1] === "'") buf += cleaned[++i]; else inStr = false; } continue; }
    if (ch === "'") { inStr = true; buf += ch; continue; }
    if (ch === ';') { if (buf.trim()) out.push(buf.trim()); buf = ''; continue; }
    buf += ch;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

function migrate(database, { upTo } = {}) {
  const folders = fs.readdirSync(MIGRATIONS, { withFileTypes: true }).filter((d) => d.isDirectory() && /^\d{14}_/.test(d.name)).map((d) => d.name).sort();
  for (const folder of folders) {
    if (upTo && folder >= upTo) break;
    for (const s of statementsOf(fs.readFileSync(path.join(MIGRATIONS, folder, 'migration.sql'), 'utf8'))) database.exec(`${s};`);
  }
  return folders;
}

const M = (id, name, role, extra = {}) => ({ id, name, role, status: 'active', inviteStatus: 'active', parentMemberId: null, permissionsJson: null, color: '#3b82f6', initials: name.slice(0, 2).toUpperCase(), ...extra });

function defaultMembers() {
  return [M(1, 'Olivia Owner', 'OWNER'), M(2, 'Adam Admin', 'ADMIN'), M(3, 'Maya Manager', 'MANAGER'), M(4, 'Omar Operator', 'OPERATOR'), M(5, 'Olga Operator', 'OPERATOR'), M(6, 'Sam Suspended', 'OPERATOR', { status: 'suspended' })];
}

// items: { 'profile:1': { title, visibleTo: [ids] } }
function createHarness({ members = defaultMembers(), items = null, settings = {}, startLinks = [], known = [], db: injectedDb = null, now = null } = {}) {
  const database = injectedDb ? null : new DatabaseSync(':memory:');
  if (database) migrate(database);
  const state = { members, settings: { ...settings }, audit: [], events: [], grants: [], files: new Map(), notes: new Map(), items: items || {
    'profile:1': { title: 'Shop A', subtitle: 'US group', visibleTo: [1, 2, 3, 4] },
    'profile:2': { title: 'Shop B', subtitle: 'EU group', visibleTo: [1, 2] },
    'proxy:1': { title: 'HTTP gate.example.com:8080', subtitle: '', visibleTo: [1, 2, 3, 4, 5] },
    'group:1': { title: 'Warm', subtitle: '', visibleTo: [1, 2, 3] },
    'macro:1': { title: 'Login macro', subtitle: '', visibleTo: [1, 2, 3, 4] }
  } };
  const db = injectedDb || fromNodeSqlite(database);
  const service = createTeamService({
    db, now: now || createClock(() => 1_800_000_000_000),
    settings: { get: async () => state.settings, set: async (s) => { state.settings = s; } },
    members: { list: async () => state.members },
    subjects: {
      resolve: async (actor, list) => {
        const out = new Map();
        for (const { type, id } of list) {
          const it = state.items[`${type}:${id}`];
          out.set(`${type}:${id}`, it ? { exists: true, visible: Boolean(actor) && (actor.role === 'SUPER_ADMIN' || it.visibleTo.includes(actor.id)), title: it.title, subtitle: it.subtitle } : { exists: false, visible: false });
        }
        return out;
      },
      getNote: async (actor, id) => ({ text: state.notes.get(id) || '', canEdit: true }),
      setNote: async (actor, id, text) => { state.notes.set(id, text); }
    },
    startLinks: async () => startLinks,
    canGrantAccess: async (approver, profileId) => approver.role === 'SUPER_ADMIN' || Boolean((state.items[`profile:${profileId}`] || { visibleTo: [] }).visibleTo.includes(approver.id)),
    grantAccess: async (g) => { state.grants.push(g); state.items[`profile:${g.profileId}`].visibleTo.push(g.memberId); },
    audit: async (action, opts) => { state.audit.push({ action, ...(opts || {}) }); },
    knownSecrets: async () => known,
    files: { write: async (u, m, b) => state.files.set(u, b), read: async (u) => state.files.get(u) || null, remove: async (u) => { state.files.delete(u); } },
    emit: (e) => state.events.push(e),
    planAllows: async () => state.planOk !== false
  });
  const as = (id) => state.members.find((m) => m.id === id);
  return { database, db, service, state, as, M };
}

module.exports = { createHarness, migrate, statementsOf, defaultMembers, M, MIGRATIONS };
