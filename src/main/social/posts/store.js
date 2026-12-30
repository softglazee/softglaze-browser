'use strict';
// Database access for posts and targets. `prisma` is the client or a function returning the current one (the
// database is re-opened after a restore). Rows come back as plain objects with `tags` and `options` parsed.
const COUNTING = ['queued', 'uploading', 'processing', 'published'];

function parseJson(raw, fallback) {
  if (raw && typeof raw === 'object') return raw;
  try { const v = raw ? JSON.parse(raw) : fallback; return v == null ? fallback : v; } catch (_) { return fallback; }
}

function targetRow(r) {
  return r && { ...r, options: parseJson(r.options, {}), errorDetail: parseJson(r.errorDetail, null) };
}
function postRow(r) {
  if (!r) return r;
  const out = { ...r, tags: parseJson(r.tags, []) };
  if (Array.isArray(r.targets)) out.targets = r.targets.map(targetRow);
  return out;
}

function targetData(t) {
  return {
    socialAccountId: t.socialAccountId == null ? null : Number(t.socialAccountId),
    platform: t.platform,
    title: t.title || null,
    caption: t.caption || null,
    privacy: t.privacy || null,
    options: t.options && Object.keys(t.options).length ? JSON.stringify(t.options) : null,
    status: t.status || 'queued'
  };
}

function createPostStore(prisma) {
  const client = () => (typeof prisma === 'function' ? prisma() : prisma);
  const posts = () => client().socialPost;
  const targets = () => client().socialPostTarget;
  const stats = () => client().socialPostStat;
  const include = { targets: { orderBy: { id: 'asc' } } };

  return {
    async createPost({ post, targets: list }) {
      const row = await posts().create({
        data: {
          profileId: post.profileId == null ? null : Number(post.profileId),
          title: post.title || '', caption: post.caption || '', tags: JSON.stringify(post.tags || []),
          videoPath: post.videoPath, coverPath: post.coverPath || null, coverFrameMs: post.coverFrameMs == null ? null : Number(post.coverFrameMs),
          scheduledAt: post.scheduledAt ? new Date(post.scheduledAt) : null,
          status: post.status || 'draft', createdBy: post.createdBy == null ? null : Number(post.createdBy),
          targets: { create: list.map(targetData) }
        },
        include
      });
      return postRow(row);
    },
    // Which files are already in a post: [path, 'posted' | 'planned'] (drafts and failed posts do not count).
    async usedVideos() {
      const rows = await posts().findMany({ where: { status: { notIn: ['draft', 'failed'] } }, select: { videoPath: true, status: true }, orderBy: { id: 'desc' }, take: 10000 });
      return rows.filter((r) => r.videoPath).map((r) => [r.videoPath, r.status === 'done' || r.status === 'partial' ? 'posted' : 'planned']);
    },
    async getPost(id) { return postRow(await posts().findUnique({ where: { id: Number(id) }, include })); },
    // scope: a Prisma filter on profileId (access.js), or null for everyone.
    async listPosts({ profileId = null, from = null, to = null, scope = null, overview = false } = {}) {
      const where = scope ? { AND: [scope] } : {};
      if (profileId != null) where.profileId = Number(profileId);
      if (from || to) where.scheduledAt = { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lt: new Date(to) } : {}) };
      // overview (Home): the time range, plus every draft and whatever was added since `from`.
      if (overview && from && to) {
        const range = where.scheduledAt; delete where.scheduledAt;
        where.OR = [{ scheduledAt: range }, { status: 'draft' }, { createdAt: { gte: new Date(from) } }];
      }
      const rows = await posts().findMany({ where, include, orderBy: overview ? [{ id: 'desc' }] : [{ scheduledAt: 'asc' }, { id: 'asc' }], take: 2000 });
      return rows.map(postRow);
    },
    async updatePost(id, data) {
      const d = { ...data };
      if ('tags' in d) d.tags = JSON.stringify(d.tags || []);
      if ('scheduledAt' in d) d.scheduledAt = d.scheduledAt ? new Date(d.scheduledAt) : null;
      return postRow(await posts().update({ where: { id: Number(id) }, data: d }));
    },
    // Replaces the targets of a post that has not started (edit before publishing).
    async replaceTargets(postId, list) {
      await targets().deleteMany({ where: { postId: Number(postId) } });
      for (const t of list) await targets().create({ data: { postId: Number(postId), ...targetData(t) } });
    },
    async deletePost(id) { await posts().delete({ where: { id: Number(id) } }); },
    async updateTarget(id, data) {
      const d = { ...data };
      if ('options' in d) d.options = d.options && Object.keys(d.options).length ? JSON.stringify(d.options) : null;
      return targetRow(await targets().update({ where: { id: Number(id) }, data: d }));
    },
    // Removes one target (its stats go with it); the post goes too when it has no target left.
    async deleteTarget(id) {
      const row = await targets().findUnique({ where: { id: Number(id) } });
      if (!row) return;
      await targets().delete({ where: { id: row.id } });
      const left = await targets().count({ where: { postId: row.postId } });
      if (!left) await posts().delete({ where: { id: row.postId } }).catch(() => {});
    },
    async getTarget(id) { return targetRow(await targets().findUnique({ where: { id: Number(id) } })); },
    // Queued targets of posts that are waiting to go out, each with its post.
    async pendingTargets() {
      const rows = await targets().findMany({
        where: { status: 'queued', post: { status: { in: ['scheduled', 'publishing'] } } },
        include: { post: true }, orderBy: { id: 'asc' }, take: 5000
      });
      return rows.map((r) => ({ ...targetRow(r), post: postRow(r.post) }));
    },
    // A crash or quit mid-upload leaves targets uploading/processing: they go back to the queue.
    async recoverInterrupted() {
      const r = await targets().updateMany({ where: { status: { in: ['uploading', 'processing'] } }, data: { status: 'queued' } });
      return r && r.count || 0;
    },
    // accountId -> last start (ms), so the spacing rule survives a restart.
    async lastStarts() {
      const rows = await targets().findMany({ where: { startedAt: { not: null }, socialAccountId: { not: null } }, select: { socialAccountId: true, startedAt: true }, orderBy: { startedAt: 'desc' }, take: 500 });
      const m = new Map();
      for (const r of rows) if (!m.has(r.socialAccountId)) m.set(r.socialAccountId, new Date(r.startedAt).getTime());
      return m;
    },
    // ---- Posts library --------------------------------------------------------------------------------------
    // Published targets, newest first, each with its post: { ...target, post }.
    async listPublished({ profileId = null, platform = null, from = null, to = null, take = 2000, scope = null } = {}) {
      const where = { status: 'published' };
      if (platform) where.platform = platform;
      if (from || to) where.publishedAt = { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lt: new Date(to) } : {}) };
      if (profileId != null || scope) where.post = { ...(scope ? { AND: [scope] } : {}), ...(profileId != null ? { profileId: Number(profileId) } : {}) };
      const rows = await targets().findMany({ where, include: { post: true }, orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }], take });
      return rows.map((r) => ({ ...targetRow(r), post: postRow(r.post) }));
    },
    async getTargetWithPost(id) {
      const r = await targets().findUnique({ where: { id: Number(id) }, include: { post: true } });
      return r ? { ...targetRow(r), post: postRow(r.post) } : null;
    },
    // Writes the latest numbers on the target and adds a snapshot to the history (at most one per target per hour).
    async saveStats(id, numbers, at, { minGapMs = 60 * 60 * 1000 } = {}) {
      const data = { statViews: numbers.views, statLikes: numbers.likes, statComments: numbers.comments, statShares: numbers.shares, statSaves: numbers.saves, statReach: numbers.reach, statsAt: new Date(at), statsError: null };
      await targets().update({ where: { id: Number(id) }, data });
      const last = await stats().findFirst({ where: { targetId: Number(id) }, orderBy: { capturedAt: 'desc' } });
      const snap = { views: numbers.views, likes: numbers.likes, comments: numbers.comments, shares: numbers.shares, saves: numbers.saves, reach: numbers.reach };
      if (last && at - new Date(last.capturedAt).getTime() < minGapMs) { await stats().update({ where: { id: last.id }, data: { ...snap, capturedAt: new Date(at) } }); return false; }
      await stats().create({ data: { targetId: Number(id), capturedAt: new Date(at), ...snap } });
      return true;
    },
    async saveStatsError(id, code, at) { await targets().update({ where: { id: Number(id) }, data: { statsError: String(code).slice(0, 40), statsAt: new Date(at) } }); },
    // A video that no longer exists: its numbers and their history go, the row says why.
    async clearStats(id, code, at) {
      await stats().deleteMany({ where: { targetId: Number(id) } });
      await targets().update({ where: { id: Number(id) }, data: { statViews: null, statLikes: null, statComments: null, statShares: null, statSaves: null, statReach: null, statsAt: new Date(at), statsError: String(code).slice(0, 40) } });
    },
    // Snapshots since `from` for the given targets (or all), oldest first.
    async statHistory({ targetIds = null, from }) {
      const where = { capturedAt: { gte: new Date(from) }, ...(targetIds ? { targetId: { in: targetIds.map(Number) } } : {}) };
      return stats().findMany({ where, orderBy: { capturedAt: 'asc' }, take: 50000 });
    },
    async pruneStats(before) { const r = await stats().deleteMany({ where: { capturedAt: { lt: new Date(before) } } }); return (r && r.count) || 0; },
    // Items still counting against a daily cap in [from, to): { socialAccountId, platform, at, postId }.
    async countingTargets(from, to, { excludePostId = null } = {}) {
      const rows = await targets().findMany({
        where: { status: { in: COUNTING }, post: { scheduledAt: { gte: new Date(from), lt: new Date(to) }, status: { not: 'draft' }, ...(excludePostId != null ? { id: { not: Number(excludePostId) } } : {}) } },
        include: { post: { select: { scheduledAt: true, id: true } } }, take: 5000
      });
      return rows.map((r) => ({ socialAccountId: r.socialAccountId, platform: r.platform, at: r.post.scheduledAt, postId: r.post.id }));
    },
  };
}

module.exports = { createPostStore, parseJson, COUNTING };
