'use strict';
// The list of names on the Accounts page: every profile the member may use, with the name shown for it in the Social
// Publisher (a setting, so the profile's own title in the browser does not change) and the member it is assigned to.
const NAMES_KEY = 'socialPeopleNames';
const MAX_NAME = 60;

function createPeople({ getPrisma, settings, access }) {
  async function names() {
    const v = await settings.read(NAMES_KEY, null);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  }
  // Map id -> the name to show. Used wherever the Social Publisher names a person (posts, results, plan import).
  async function titles(ids) {
    const [rows, own] = await Promise.all([getPrisma().profile.findMany({ where: { id: { in: ids } }, select: { id: true, title: true } }), names()]);
    return new Map(rows.map((r) => [r.id, own[r.id] || r.title]));
  }
  async function list() {
    const db = getPrisma();
    const [all, linked, own, members] = await Promise.all([
      db.profile.findMany({ select: { id: true, title: true, assignedMemberId: true, deletedAt: true }, orderBy: { id: 'asc' } }),
      db.socialAccount.findMany({ select: { profileId: true } }),
      names(), db.member.findMany({ select: { id: true, name: true } })
    ]);
    // A profile in the Trash stays in the list while accounts are connected to it: they still post.
    const inUse = new Set(linked.map((a) => a.profileId));
    const rows = all.filter((r) => r.deletedAt == null || inUse.has(r.id));
    const s = await access.scope();
    const byId = new Map(members.map((m) => [m.id, m.name]));
    return rows.filter((r) => !s || s.allows(r.id)).map((r) => ({
      id: r.id, title: own[r.id] || r.title, profileTitle: r.title, inTrash: r.deletedAt != null, named: Boolean(own[r.id]),
      canEdit: !s || s.allows(r.id, { edit: true }),
      memberId: r.assignedMemberId ?? null, memberName: r.assignedMemberId != null ? byId.get(r.assignedMemberId) || null : null
    }));
  }
  // An empty name goes back to the profile's title.
  async function rename(profileId, name) {
    await access.assertPerson(profileId, { edit: true });
    const clean = String(name == null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
    const next = { ...(await names()) };
    if (clean) next[profileId] = clean; else delete next[profileId];
    await settings.write(NAMES_KEY, next);
    return { id: profileId, name: clean || null };
  }
  return { list, titles, rename };
}

module.exports = { createPeople, NAMES_KEY };
