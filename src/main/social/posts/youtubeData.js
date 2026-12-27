'use strict';
// Keeps the YouTube data on this computer inside the YouTube API Services Developer Policies (III.D.2, III.E.4):
//   - disconnecting a channel deletes the posts it published here and their numbers (the videos stay on YouTube);
//   - a channel whose access ended (removed on Google's side) is deleted here before 30 days are over;
//   - the channel's name and picture, and every saved post, are checked again with YouTube well inside 30 days;
//   - a video that no longer exists on YouTube loses its numbers at once and its row after the same time.
// Drafts and waiting posts are the person's own content, not YouTube data: they are never deleted here.
// Runs whether or not the add-on is active: the data is on the computer either way.
const DAY = 24 * 60 * 60 * 1000;
const ENDED_DAYS = 25; // the policy's limit is 30: the rest is slack for a computer that is off for a few days
const RECHECK_DAYS = 20;
const SWEEP_MS = 24 * 60 * 60 * 1000;

const clientOf = (prisma) => (typeof prisma === 'function' ? prisma() : prisma);

// Deletes the published YouTube targets that match `where` (their numbers go with them) and each post left without a target.
async function deletePublished(client, where) {
  const rows = await client.socialPostTarget.findMany({ where: { ...where, platform: 'youtube', status: 'published' }, select: { id: true, postId: true } });
  if (!rows.length) return 0;
  const postIds = [...new Set(rows.map((r) => r.postId))];
  for (let i = 0; i < rows.length; i += 200) {
    const ids = rows.slice(i, i + 200).map((r) => r.id);
    await client.socialPostStat.deleteMany({ where: { targetId: { in: ids } } });
    await client.socialPostTarget.deleteMany({ where: { id: { in: ids } } });
  }
  for (let i = 0; i < postIds.length; i += 200) {
    await client.socialPost.deleteMany({ where: { id: { in: postIds.slice(i, i + 200) }, targets: { none: {} } } });
  }
  return rows.length;
}

const forgetAccountPosts = (prisma, accountId) => deletePublished(clientOf(prisma), { socialAccountId: Number(accountId) });

// Posts whose channel is no longer connected here: disconnected before this rule, or a delete that failed half way.
async function forgetOrphans(prisma) {
  const client = clientOf(prisma);
  const live = (await client.socialAccount.findMany({ where: { platform: 'youtube' }, select: { id: true } })).map((r) => r.id);
  return deletePublished(client, { OR: [{ socialAccountId: null }, { socialAccountId: { notIn: live } }] });
}

// accounts: the social service (relinkAll, disconnect, refreshProfile). library: the posts library (refresh).
function createYoutubeData({ prisma, accounts, library, now = () => Date.now(), log = () => {} }) {
  let timer = null;
  let first = null;
  let running = false;

  async function sweep() {
    if (running) return null;
    running = true;
    const out = { ended: 0, orphans: 0, rechecked: 0, gone: 0 };
    const step = async (name, fn) => { try { await fn(); } catch (e) { log(`youtube data: ${name} failed`, e && e.message); } };
    try {
      const t = now();
      const client = clientOf(prisma);
      // First, so posts of a person who connected the channel again are not taken for orphans.
      await step('relink', () => accounts.relinkAll());
      await step('channels', async () => {
        for (const row of await client.socialAccount.findMany({ where: { platform: 'youtube' } })) {
          if (row.status === 'connected') { await accounts.refreshProfile(row.id); continue; }
          // updatedAt is the day the access ended: nothing writes to an account that is not connected.
          if (t - new Date(row.updatedAt).getTime() >= ENDED_DAYS * DAY) { await accounts.disconnect({ id: row.id }); out.ended += 1; }
        }
      });
      await step('orphans', async () => { out.orphans = await forgetOrphans(prisma); });
      await step('recheck', async () => {
        const rows = await client.socialPostTarget.findMany({
          where: { platform: 'youtube', status: 'published', externalId: { not: null }, OR: [{ statsAt: null }, { statsAt: { lt: new Date(t - RECHECK_DAYS * DAY) } }, { statsError: { not: null } }] },
          select: { id: true }
        });
        if (rows.length) { await library.refresh({ targetIds: rows.map((r) => r.id) }); out.rechecked = rows.length; }
      });
      await step('gone', async () => { out.gone = await deletePublished(client, { statsError: 'GONE', publishedAt: { lt: new Date(t - ENDED_DAYS * DAY) } }); });
      return out;
    } finally { running = false; }
  }

  function start({ firstDelayMs = 90 * 1000 } = {}) {
    if (timer) return;
    const run = () => { sweep().catch(() => {}); };
    timer = setInterval(run, SWEEP_MS);
    if (timer.unref) timer.unref();
    first = setTimeout(run, firstDelayMs);
    if (first.unref) first.unref();
  }
  function stop() { if (timer) clearInterval(timer); if (first) clearTimeout(first); timer = null; first = null; }

  return { sweep, start, stop };
}

module.exports = { createYoutubeData, forgetAccountPosts, forgetOrphans, ENDED_DAYS, RECHECK_DAYS };
