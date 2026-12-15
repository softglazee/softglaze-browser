'use strict';
// What a profile, proxy, group or macro looks like to ONE member, using the app's own visibility rules
// (permissions.js: the member's subtree, shares through ProfileAccess, owner-less groups and macros for
// Admins and up). Used for threads, share cards, tasks and mentions, so Team Hub never shows more than the
// Profiles, Proxies, Groups and Automation pages would.

const permissions = require('../permissions');
const { proxyLine } = require('./cards');

function createSubjects({ getPrisma }) {
  async function visibleFor(actor, allMembers) {
    return permissions.visibleMemberIds(allMembers, actor);
  }

  // -> Map("type:id" -> { exists, visible, title, subtitle }). Title and subtitle only when visible.
  async function resolve(actor, items) {
    const db = getPrisma();
    const out = new Map();
    const ids = { profile: new Set(), proxy: new Set(), group: new Set(), macro: new Set() };
    for (const it of items) if (ids[it.type]) ids[it.type].add(it.id);
    const all = await db.member.findMany({ select: { id: true, role: true, parentMemberId: true } });
    const visible = actor ? await visibleFor(actor, all) : new Set();
    const rank = permissions.rankOf(actor && actor.role);
    const unrestricted = actor && actor.role === 'SUPER_ADMIN';
    const put = (type, id, exists, ok, title, subtitle) => out.set(`${type}:${id}`, { exists, visible: Boolean(exists && ok), title: exists && ok ? title : undefined, subtitle: exists && ok ? subtitle : undefined });

    if (ids.profile.size) {
      const rows = await db.profile.findMany({ where: { id: { in: [...ids.profile] }, deletedAt: null }, select: { id: true, title: true, ownerMemberId: true, assignedMemberId: true, accesses: { select: { memberId: true, level: true } }, group: { select: { name: true } } } });
      const found = new Map(rows.map((r) => [r.id, r]));
      for (const id of ids.profile) {
        const r = found.get(id);
        put('profile', id, Boolean(r), r && (unrestricted || permissions.profileRowAccessible(visible, r, false)), r && r.title, r && r.group ? r.group.name : '');
      }
    }
    if (ids.proxy.size) {
      const rows = await db.proxy.findMany({ where: { id: { in: [...ids.proxy] } }, select: { id: true, name: true, host: true, port: true, type: true, ownerMemberId: true } });
      const found = new Map(rows.map((r) => [r.id, r]));
      for (const id of ids.proxy) {
        const r = found.get(id);
        put('proxy', id, Boolean(r), r && (unrestricted || (r.ownerMemberId != null && visible.has(r.ownerMemberId))), r && (r.name || proxyLine(r)), r && `${r.type} ${proxyLine(r)}`);
      }
    }
    if (ids.group.size) {
      const rows = await db.group.findMany({ where: { id: { in: [...ids.group] } }, select: { id: true, name: true, ownerMemberId: true, profiles: { where: { deletedAt: null }, select: { ownerMemberId: true, assignedMemberId: true, accesses: { select: { memberId: true, level: true } } } } } });
      const found = new Map(rows.map((r) => [r.id, r]));
      for (const id of ids.group) {
        const r = found.get(id);
        const ok = r && (unrestricted || (r.ownerMemberId != null && visible.has(r.ownerMemberId)) || (r.ownerMemberId == null && rank >= permissions.ROLE_RANK.ADMIN)
          || r.profiles.some((p) => permissions.profileRowAccessible(visible, p, false)));
        put('group', id, Boolean(r), ok, r && r.name, '');
      }
    }
    if (ids.macro.size) {
      const rows = await db.macro.findMany({ where: { id: { in: [...ids.macro] } }, select: { id: true, name: true, ownerMemberId: true } });
      const found = new Map(rows.map((r) => [r.id, r]));
      for (const id of ids.macro) {
        const r = found.get(id);
        put('macro', id, Boolean(r), r && (unrestricted || (r.ownerMemberId != null ? visible.has(r.ownerMemberId) : rank >= permissions.ROLE_RANK.ADMIN)), r && r.name, '');
      }
    }
    return out;
  }

  // The profile's own notes field is the "pinned note" at the top of its Discuss panel.
  async function getNote(actor, id) {
    const db = getPrisma();
    const row = await db.profile.findUnique({ where: { id }, select: { notes: true, ownerMemberId: true, assignedMemberId: true, accesses: { select: { memberId: true, level: true } } } });
    if (!row) return null;
    const visible = await visibleFor(actor, await db.member.findMany({ select: { id: true, role: true, parentMemberId: true } }));
    const canEdit = (actor.role === 'SUPER_ADMIN' || permissions.profileRowAccessible(visible, row, true)) && permissions.effectivePermissions(actor).actions['profiles.edit'] !== false;
    return { text: row.notes || '', canEdit };
  }

  async function setNote(actor, id, text) {
    const note = await getNote(actor, id);
    if (!note || !note.canEdit) { const e = new Error('You cannot edit this profile.'); e.code = 'FORBIDDEN'; throw e; }
    await getPrisma().profile.update({ where: { id }, data: { notes: text || null } });
  }

  return { resolve, getNote, setNote };
}

module.exports = { createSubjects };
