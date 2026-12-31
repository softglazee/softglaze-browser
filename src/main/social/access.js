'use strict';
// Who may see and change what in the Social Publisher. A "person" is a SoftGlaze profile, so the rule is the one
// the Profiles page uses (permissions.js): a member reaches the profiles they own, are assigned or were shared,
// plus those of the members below them. Accounts, posts and results follow the profile they belong to.
// The Super Admin and single-user mode (no member) are not restricted. An Owner also sees what belongs to nobody:
// accounts connected without a profile, posts of a deleted profile, and profiles with no owner or assignee.
// Everything is injected, so node:test runs it without Electron.
const ACCESS_SELECT = { id: true, ownerMemberId: true, assignedMemberId: true, accesses: { select: { memberId: true, level: true } } };

function forbidden(message) { return Object.assign(new Error(message), { code: 'FORBIDDEN' }); }
const idOf = (v) => (v == null || v === '' ? null : Number(v));

function createSocialAccess({ getPrisma, getActiveMember, permissions }) {
  if (!getPrisma || !getActiveMember || !permissions) throw new Error('createSocialAccess: missing dependency.');

  // -> null (no restriction) or { allows(profileId, { edit }), where }. `where` is a Prisma filter on a profileId column.
  async function scope() {
    const member = await getActiveMember();
    if (!member || member.role === 'SUPER_ADMIN') return null;
    const db = getPrisma();
    const [members, rows] = await Promise.all([db.member.findMany(), db.profile.findMany({ select: ACCESS_SELECT })]);
    const visible = permissions.visibleMemberIds(members, member);
    const owner = member.role === 'OWNER';
    const orphan = (r) => owner && r.ownerMemberId == null && r.assignedMemberId == null;
    const use = new Set(); const edit = new Set(); const hidden = new Set();
    for (const r of rows) {
      if (orphan(r) || permissions.profileRowAccessible(visible, r, false)) use.add(r.id); else hidden.add(r.id);
      if (orphan(r) || permissions.profileRowAccessible(visible, r, true)) edit.add(r.id);
    }
    return {
      allows(profileId, { edit: needEdit = false } = {}) {
        const id = idOf(profileId);
        if (id == null) return owner;
        if (owner && !use.has(id) && !hidden.has(id)) return true; // the profile no longer exists
        return needEdit ? edit.has(id) : use.has(id);
      },
      where: owner ? { OR: [{ profileId: null }, { profileId: { notIn: [...hidden] } }] } : { profileId: { in: [...use] } }
    };
  }

  // Throws FORBIDDEN unless the member may use (or, with edit, change) this person.
  async function assertPerson(profileId, opts) {
    const s = await scope();
    if (s && !s.allows(profileId, opts)) throw forbidden('You do not have access to this person.');
  }
  // rows with a profileId -> only the ones the member may see.
  async function filter(rows) {
    const s = await scope();
    return s ? rows.filter((r) => s.allows(r.profileId)) : rows;
  }

  return { scope, assertPerson, filter };
}

// No restriction: tests and hosts without members.
const openAccess = Object.freeze({ scope: async () => null, assertPerson: async () => {}, filter: async (rows) => rows });

module.exports = { createSocialAccess, openAccess };
