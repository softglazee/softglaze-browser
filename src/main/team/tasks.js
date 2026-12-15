'use strict';
// Team Hub tasks: a small to-do on a profile, proxy, group or macro (or on nothing). Title, assignee,
// due date, To do / Doing / Done. Ready-made lists (Warm up, Verify account, Appeal, Replace proxy) make
// several tasks at once. A finished task is logged in the activity log.

const policy = require('./policy');
const { coded } = require('./context');

const STATUSES = ['todo', 'doing', 'done'];
const LIST_KEYS = ['warmup', 'verify', 'appeal', 'replaceProxy'];
const TITLE_MAX = 160;

function createTasks(ctx, h) {
  const { db, now, uid } = ctx;
  const { resolveSubjects, subjectKey, asInt, needInt } = h;

  const clean = (t) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);

  // A task is yours to see when you made it, it is assigned to you, or its item is visible to you.
  async function visibleSet(actor, rows) {
    const items = rows.filter((r) => r.subjectType !== 'none' && r.subjectId).map((r) => ({ type: r.subjectType, id: r.subjectId }));
    const resolved = await resolveSubjects(actor, items);
    return (r) => {
      if (r.createdById === actor.id || r.assigneeId === actor.id) return true;
      if (r.subjectType === 'none' || !r.subjectId) return false;
      const s = resolved.get(subjectKey(r.subjectType, r.subjectId));
      return Boolean(s && s.visible);
    };
  }

  async function shape(actor, rows) {
    const people = ctx.peopleFrom(await ctx.members());
    const items = rows.filter((r) => r.subjectType !== 'none' && r.subjectId).map((r) => ({ type: r.subjectType, id: r.subjectId }));
    const resolved = await resolveSubjects(actor, items);
    const t = now();
    return rows.map((r) => {
      const s = r.subjectType !== 'none' && r.subjectId ? resolved.get(subjectKey(r.subjectType, r.subjectId)) : null;
      return {
        id: r.id, uid: r.uid, title: r.title, status: r.status, listKey: r.listKey || null,
        assignee: r.assigneeId ? people.dto(r.assigneeId) : null, createdBy: r.createdById ? people.dto(r.createdById) : null,
        dueAt: r.dueAt || null, overdue: Boolean(r.dueAt && r.status !== 'done' && r.dueAt < t), doneAt: r.doneAt || null,
        createdAt: r.createdAt,
        subject: s ? { type: r.subjectType, id: r.subjectId, state: !s.exists ? 'missing' : s.visible ? 'ok' : 'noaccess', title: s.visible ? s.title : null } : null,
        mine: r.assigneeId === actor.id
      };
    });
  }

  async function list(actor, input) {
    await ctx.requireUse(actor);
    const inp = input || {};
    const where = []; const params = [];
    if (inp.scope === 'mine') { where.push('"assigneeId" = ?'); params.push(actor.id); }
    else if (inp.scope === 'created') { where.push('"createdById" = ?'); params.push(actor.id); }
    if (STATUSES.includes(inp.status)) { where.push('"status" = ?'); params.push(inp.status); }
    if (inp.status === 'open') where.push('"status" <> \'done\'');
    const rows = await db.all(`SELECT * FROM "Task" ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ("status" = 'done'), COALESCE("dueAt", 9999999999999), "id" DESC LIMIT 500`, params);
    const ok = await visibleSet(actor, rows);
    return shape(actor, rows.filter(ok).slice(0, 200));
  }

  async function forSubject(actor, type, id) {
    const rows = await db.all('SELECT * FROM "Task" WHERE "subjectType" = ? AND "subjectId" = ? ORDER BY ("status" = \'done\'), "id" DESC LIMIT 100', [type, id]);
    return shape(actor, rows);
  }

  async function byIds(actor, ids) {
    const rows = await db.all(`SELECT * FROM "Task" WHERE "id" IN (${ids.map(() => '?').join(',')})`, ids);
    const ok = await visibleSet(actor, rows);
    const shaped = await shape(actor, rows.filter(ok));
    return new Map(shaped.map((t) => [t.id, t]));
  }

  async function search(actor, q) {
    const like = `%${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await db.all('SELECT * FROM "Task" WHERE "title" LIKE ? ESCAPE \'\\\' ORDER BY "id" DESC LIMIT 60', [like]);
    const ok = await visibleSet(actor, rows);
    return shape(actor, rows.filter(ok).slice(0, 30));
  }

  async function subjectOf(actor, inp) {
    if (!inp || !inp.subjectType || inp.subjectType === 'none') return { type: 'none', id: null };
    const type = String(inp.subjectType);
    if (!policy.SUBJECT_TYPES.includes(type)) throw coded('Unknown item type.', 'BAD_INPUT');
    const id = needInt(inp.subjectId, 'Item');
    const r = (await resolveSubjects(actor, [{ type, id }])).get(subjectKey(type, id));
    if (!r || !r.exists || !r.visible) throw coded('You do not have access to this item.', 'NO_ACCESS');
    return { type, id };
  }

  async function assignee(actor, raw) {
    const id = raw == null || raw === '' ? actor.id : needInt(raw, 'Assignee');
    if (id !== actor.id) {
      if (!policy.canAssignOthers(actor)) throw coded('You can only give tasks to yourself. Assigning to others needs the "Assign tasks" permission.', 'FORBIDDEN');
      if (!(await ctx.directory()).some((m) => m.id === id)) throw coded('This member cannot receive tasks.', 'RECIPIENT_INACTIVE');
    }
    return id;
  }

  const dueOf = (v) => { const n = asInt(v); return n && n > 0 ? n : null; };

  async function insertTask(conn, actor, subject, title, assigneeId, dueAt, listKey) {
    const t = now();
    const id = await conn.insert('INSERT INTO "Task" ("uid","subjectType","subjectId","title","status","listKey","assigneeId","dueAt","createdById","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [uid(), subject.type, subject.id, title, 'todo', listKey, assigneeId, dueAt, actor.id, t, t]);
    if (assigneeId !== actor.id) {
      await ctx.addInbox(conn, { memberId: assigneeId, kind: 'task', taskId: id, subjectType: subject.type === 'none' ? null : subject.type, subjectId: subject.id, actorId: actor.id });
    }
    return id;
  }

  async function create(actor, input) {
    await ctx.requireUse(actor);
    const title = clean(input && input.title);
    if (!title) throw coded('Give the task a title.', 'BAD_INPUT');
    const subject = await subjectOf(actor, input);
    const who = await assignee(actor, input.assigneeId);
    const id = await db.tx((conn) => insertTask(conn, actor, subject, title, who, dueOf(input.dueAt), null));
    ctx.emit({ kind: 'task', memberIds: [who], actorId: actor.id });
    return (await byIds(actor, [id])).get(id);
  }

  async function createList(actor, input) {
    await ctx.requireUse(actor);
    const key = String(input && input.listKey);
    if (!LIST_KEYS.includes(key)) throw coded('Unknown task list.', 'BAD_INPUT');
    const titles = (Array.isArray(input.titles) ? input.titles : []).map(clean).filter(Boolean).slice(0, 12);
    if (!titles.length) throw coded('The list has no steps.', 'BAD_INPUT');
    const subject = await subjectOf(actor, input);
    const who = await assignee(actor, input.assigneeId);
    const due = dueOf(input.dueAt);
    const ids = await db.tx(async (conn) => { const out = []; for (const title of titles) out.push(await insertTask(conn, actor, subject, title, who, due, key)); return out; });
    ctx.emit({ kind: 'task', memberIds: [who], actorId: actor.id });
    const map = await byIds(actor, ids);
    return ids.map((id) => map.get(id)).filter(Boolean);
  }

  async function update(actor, input) {
    await ctx.requireUse(actor);
    const row = await db.get('SELECT * FROM "Task" WHERE "id" = ?', [needInt(input && input.id, 'Task')]);
    if (!row) throw coded('Task not found.', 'NOT_FOUND');
    const ok = await visibleSet(actor, [row]);
    if (!ok(row)) throw coded('You cannot open this task.', 'FORBIDDEN');
    const mine = row.assigneeId === actor.id || row.createdById === actor.id;
    if (!mine && !policy.canAssignOthers(actor)) throw coded('Only the person it is assigned to, or who made it, can change this task.', 'FORBIDDEN');
    const sets = []; const params = []; let reassigned = null;
    if (input.title != null) { const t = clean(input.title); if (!t) throw coded('Give the task a title.', 'BAD_INPUT'); sets.push('"title" = ?'); params.push(t); }
    if ('dueAt' in input) { sets.push('"dueAt" = ?'); params.push(dueOf(input.dueAt)); }
    if (input.assigneeId != null && asInt(input.assigneeId) !== row.assigneeId) {
      reassigned = await assignee(actor, input.assigneeId);
      sets.push('"assigneeId" = ?'); params.push(reassigned);
    }
    let becameDone = false;
    if (input.status != null) {
      if (!STATUSES.includes(input.status)) throw coded('Unknown status.', 'BAD_INPUT');
      sets.push('"status" = ?'); params.push(input.status);
      if (input.status === 'done' && row.status !== 'done') { becameDone = true; sets.push('"doneAt" = ?', '"doneById" = ?'); params.push(now(), actor.id); }
      if (input.status !== 'done' && row.status === 'done') { sets.push('"doneAt" = NULL', '"doneById" = NULL'); }
    }
    if (!sets.length) return (await byIds(actor, [row.id])).get(row.id);
    sets.push('"updatedAt" = ?'); params.push(now());
    await db.tx(async (conn) => {
      await conn.run(`UPDATE "Task" SET ${sets.join(', ')} WHERE "id" = ?`, [...params, row.id]);
      if (reassigned != null && reassigned !== actor.id) {
        await ctx.addInbox(conn, { memberId: reassigned, kind: 'task', taskId: row.id, subjectType: row.subjectType === 'none' ? null : row.subjectType, subjectId: row.subjectId, actorId: actor.id });
      }
    });
    if (becameDone) {
      await ctx.audit('team.task.done', { profileId: row.subjectType === 'profile' ? row.subjectId : 0, detail: { taskId: row.id, title: row.title, itemType: row.subjectType, itemId: row.subjectId } });
    }
    ctx.emit({ kind: 'task', memberIds: reassigned != null ? [reassigned] : [], actorId: actor.id });
    return (await byIds(actor, [row.id])).get(row.id);
  }

  async function remove(actor, input) {
    await ctx.requireUse(actor);
    const row = await db.get('SELECT * FROM "Task" WHERE "id" = ?', [needInt(input && input.id, 'Task')]);
    if (!row) return { ok: true };
    if (row.createdById !== actor.id && !policy.canModerate(actor)) throw coded('Only who made the task, or a moderator, can delete it.', 'FORBIDDEN');
    await db.tx(async (conn) => {
      await conn.run('DELETE FROM "InboxItem" WHERE "taskId" = ?', [row.id]);
      await conn.run('DELETE FROM "Task" WHERE "id" = ?', [row.id]);
    });
    return { ok: true };
  }

  return { list, forSubject, byIds, search, create, createList, update, remove };
}

module.exports = { createTasks, STATUSES, LIST_KEYS };
