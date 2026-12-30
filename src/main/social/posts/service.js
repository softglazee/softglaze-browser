'use strict';
// Social Publisher posts: create, edit, schedule, cancel, retry, list, plus the saved tag lists and the queue
// settings. Everything it touches is injected (store, scheduler, accounts, files, settings), so node:test runs it
// without Electron or a database. Validation never throws: it returns `issues`, because an IPC error loses its
// extra fields and the page needs the list.
const rules = require('./rules');
const { PLATFORMS: ALL_PLATFORMS } = require('../providers');
const { platformOpen } = require('../../edition');

const TAG_LISTS_KEY = 'socialTagLists';
const QUEUE_KEY = 'socialQueueSettings';
const MAX_TAG_LISTS = 50;
const MAX_TAGS_PER_LIST = 100;
const EDITABLE = ['draft', 'scheduled'];
const STARTED = ['uploading', 'processing', 'published'];

function err(message, code) { return Object.assign(new Error(message), { code }); }

const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
function pickOptions(platform, raw) {
  const schema = rules.OPTION_SCHEMAS[platform];
  const out = {};
  if (!schema || !raw || typeof raw !== 'object') return out;
  for (const f of schema.fields) {
    if (!(f.key in raw)) continue;
    const v = raw[f.key];
    if (f.kind === 'number') { const n = Number(v); if (Number.isFinite(n) && n >= 0) out[f.key] = Math.round(n); } else out[f.key] = v === true;
  }
  return out;
}

function dayBounds(at) {
  const d = new Date(at);
  return { from: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), to: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() };
}

const targetInput = (t) => ({ socialAccountId: t.socialAccountId, platform: t.platform, title: t.title, caption: t.caption, privacy: t.privacy, options: t.options });

function createPostService(deps) {
  const {
    store, scheduler, listAccounts, profileTitles = async () => new Map(), fileExists, settings, now = () => Date.now(), emit = () => {},
    // async (platform) => boolean: is the platform's add-on active right now? (absent = no per-platform check, e.g. in tests)
    platformAllowed = null,
    // async (file) => 'mine' | 'ok' | 'ask' | null: whose video is it, for files of the Library (../mediaLibrary.js)
    mediaRights = async () => null
  } = deps;
  if (!store || !listAccounts || !fileExists || !settings) throw new Error('createPostService: missing dependency.');

  // The page's input -> a clean draft object. Never trusts types.
  function sanitize(input) {
    const i = input && typeof input === 'object' ? input : {};
    const mode = ['draft', 'schedule', 'now'].includes(i.mode) ? i.mode : 'draft';
    let scheduledAt = null;
    if (mode === 'now') scheduledAt = new Date(now());
    else if (i.scheduledAt) scheduledAt = new Date(i.scheduledAt);
    const post = {
      profileId: Number.isInteger(Number(i.profileId)) && Number(i.profileId) > 0 ? Number(i.profileId) : null,
      title: str(i.title, 500), caption: str(i.caption, 10000),
      tags: rules.normalizeTags(Array.isArray(i.tags) ? i.tags.slice(0, 200) : str(i.tags, 4000)),
      videoPath: str(i.videoPath, 1000).trim(), coverPath: str(i.coverPath, 1000).trim() || null,
      coverFrameMs: i.coverFrameMs == null || i.coverFrameMs === '' ? null : Math.max(0, Math.round(Number(i.coverFrameMs) || 0)),
      scheduledAt, mode
    };
    const targets = (Array.isArray(i.targets) ? i.targets.slice(0, 20) : []).map((t) => ({
      socialAccountId: Number(t && t.socialAccountId), title: str(t && t.title, 500) || null, caption: str(t && t.caption, 10000) || null,
      privacy: str(t && t.privacy, 40) || null, options: t && typeof t.options === 'object' && t.options ? t.options : {}
    }));
    return { post, targets };
  }

  // -> { issues, post, targets (resolved, with platform and account) }. Caps are checked here, before anything is queued.
  async function check(input, { excludePostId = null, allowPast = false } = {}) {
    const { post, targets } = sanitize(input);
    const accounts = new Map((await listAccounts()).map((a) => [a.id, a]));
    const issues = [];
    const resolved = [];
    for (const t of targets) {
      const a = accounts.get(t.socialAccountId);
      if (!a) { issues.push({ platform: null, code: 'ACCOUNT_GONE', field: 'targets' }); continue; }
      if (platformAllowed && !(await platformAllowed(a.platform))) issues.push({ platform: a.platform, code: 'PLATFORM_NOT_BOUGHT', field: 'targets' });
      if (post.profileId != null && a.profileId !== post.profileId) issues.push({ platform: a.platform, code: 'ACCOUNT_OTHER_PERSON', field: 'targets' });
      if (a.status !== 'connected') issues.push({ platform: a.platform, code: 'ACCOUNT_NOT_CONNECTED', field: 'targets' });
      else if (!open().includes(a.platform)) issues.push({ platform: a.platform, code: 'PLATFORM_COMING_SOON', field: 'targets' });
      resolved.push({ ...t, platform: a.platform, options: pickOptions(a.platform, t.options), account: a });
    }
    if (post.profileId == null) issues.push({ platform: null, code: 'PERSON_REQUIRED', field: 'profileId' });
    const files = { video: post.videoPath ? await fileExists(post.videoPath) : undefined, cover: post.coverPath ? await fileExists(post.coverPath) : undefined };
    const queued = post.mode !== 'draft';
    // A Library video marked "not sure whose it is" can wait as a draft, but never goes out.
    if (queued && post.videoPath && (await mediaRights(post.videoPath)) === 'ask') issues.push({ platform: null, code: 'VIDEO_RIGHTS', field: 'videoPath' });
    if (queued && !post.scheduledAt) issues.push({ platform: null, code: 'TIME_REQUIRED', field: 'scheduledAt' });
    issues.push(...rules.validatePost(post, resolved, { files, now: now(), allowPast: allowPast || post.mode === 'now' || !queued }));
    if (queued && post.scheduledAt && Number.isFinite(post.scheduledAt.getTime()) && resolved.length) {
      const { from, to } = dayBounds(post.scheduledAt);
      const existingRows = await store.countingTargets(from, to, { excludePostId });
      const existing = existingRows.map((r) => ({ account: accounts.get(r.socialAccountId), at: r.at })).filter((e) => e.account);
      issues.push(...rules.checkDailyCaps(existing, resolved.map((r) => ({ account: r.account, at: post.scheduledAt }))));
    }
    return { issues, post, targets: resolved };
  }

  async function validate(input) { const r = await check(input); return { issues: r.issues }; }

  async function create(input, { createdBy = null } = {}) {
    const { issues, post, targets } = await check(input);
    if (issues.length) return { ok: false, issues };
    const row = await store.createPost({ post: { ...post, status: post.mode === 'draft' ? 'draft' : 'scheduled', createdBy }, targets: targets.map(targetInput) });
    if (scheduler) scheduler.poke().catch(() => {});
    emit({ type: 'post', postId: row.id, status: row.status });
    return { ok: true, post: row };
  }

  async function update(id, input) {
    const cur = await store.getPost(id);
    if (!cur) throw err('That post no longer exists.', 'SOCIAL_POST_NOT_FOUND');
    if (!EDITABLE.includes(cur.status) || cur.targets.some((t) => STARTED.includes(t.status))) throw err('This post already started publishing and cannot be edited.', 'SOCIAL_POST_LOCKED');
    const { issues, post, targets } = await check(input, { excludePostId: cur.id });
    if (issues.length) return { ok: false, issues };
    await store.updatePost(cur.id, {
      profileId: post.profileId, title: post.title, caption: post.caption, tags: post.tags, videoPath: post.videoPath, coverPath: post.coverPath,
      coverFrameMs: post.coverFrameMs, scheduledAt: post.scheduledAt, status: post.mode === 'draft' ? 'draft' : 'scheduled'
    });
    await store.replaceTargets(cur.id, targets.map(targetInput));
    if (scheduler) scheduler.poke().catch(() => {});
    const row = await store.getPost(cur.id);
    emit({ type: 'post', postId: row.id, status: row.status });
    return { ok: true, post: row };
  }

  // Cancel = take it out of the queue and keep it as a draft (nothing is deleted). Uploads in flight are aborted.
  async function cancel(id) {
    const cur = await store.getPost(id);
    if (!cur) throw err('That post no longer exists.', 'SOCIAL_POST_NOT_FOUND');
    if (!['scheduled', 'publishing'].includes(cur.status)) return { post: cur };
    await store.updatePost(cur.id, { status: 'draft' });
    for (const t of cur.targets) {
      if (scheduler && ['uploading', 'processing'].includes(t.status)) scheduler.abortTarget(t.id);
      if (['uploading', 'processing'].includes(t.status)) await store.updateTarget(t.id, { status: 'queued', error: null, errorCode: null, errorDetail: null, nextAttemptAt: null });
    }
    emit({ type: 'post', postId: cur.id, status: 'draft' });
    return { post: await store.getPost(cur.id) };
  }

  // Puts a draft (or an edited post) in the queue again; the checks run again because the time and the caps may have changed.
  async function schedule(id, { scheduledAt = null, now: postNow = false } = {}) {
    const cur = await store.getPost(id);
    if (!cur) throw err('That post no longer exists.', 'SOCIAL_POST_NOT_FOUND');
    return update(id, {
      profileId: cur.profileId, title: cur.title, caption: cur.caption, tags: cur.tags, videoPath: cur.videoPath, coverPath: cur.coverPath, coverFrameMs: cur.coverFrameMs,
      mode: postNow ? 'now' : 'schedule', scheduledAt: scheduledAt || cur.scheduledAt,
      targets: cur.targets.map((t) => ({ socialAccountId: t.socialAccountId, title: t.title, caption: t.caption, privacy: t.privacy, options: t.options }))
    });
  }

  async function retry(id, targetId = null) {
    const cur = await store.getPost(id);
    if (!cur) throw err('That post no longer exists.', 'SOCIAL_POST_NOT_FOUND');
    let n = 0;
    for (const t of cur.targets) {
      if (t.status !== 'failed' || (targetId != null && t.id !== Number(targetId))) continue;
      await store.updateTarget(t.id, { status: 'queued', attempts: 0, error: null, errorCode: null, errorDetail: null, nextAttemptAt: null });
      n += 1;
    }
    if (n) {
      await store.updatePost(cur.id, { status: 'scheduled' });
      emit({ type: 'post', postId: cur.id, status: 'scheduled' });
      if (scheduler) scheduler.poke().catch(() => {});
    }
    return { retried: n, post: await store.getPost(cur.id) };
  }

  async function remove(id) {
    const cur = await store.getPost(id);
    if (!cur) return { removed: false };
    if (cur.status === 'publishing' || cur.targets.some((t) => ['uploading', 'processing'].includes(t.status))) throw err('Cancel the post first.', 'SOCIAL_POST_LOCKED');
    await store.deletePost(cur.id);
    emit({ type: 'post', postId: cur.id, status: 'removed' });
    return { removed: true };
  }

  const iso = (d) => (d ? new Date(d).toISOString() : null);
  async function list(filter = {}) {
    const rows = await store.listPosts({ profileId: filter.profileId != null ? Number(filter.profileId) : null, from: filter.from || null, to: filter.to || null, scope: filter.scope || null, overview: filter.overview === true });
    const accounts = new Map((await listAccounts()).map((a) => [a.id, a]));
    const ids = [...new Set(rows.map((r) => r.profileId).filter((v) => v != null))];
    const titles = ids.length ? await profileTitles(ids) : new Map();
    return rows.map((p) => ({
      ...p,
      scheduledAt: iso(p.scheduledAt),
      createdAt: iso(p.createdAt),
      updatedAt: iso(p.updatedAt),
      personTitle: p.profileId != null ? (titles.get(p.profileId) || null) : null,
      targets: p.targets.map((t) => {
        const a = accounts.get(t.socialAccountId);
        return {
          id: t.id, platform: t.platform, socialAccountId: t.socialAccountId, handle: a ? (a.handle || a.displayName || null) : null,
          title: t.title, caption: t.caption, privacy: t.privacy, options: t.options, status: t.status, permalink: t.permalink,
          error: t.error, errorCode: t.errorCode, errorDetail: t.errorDetail || null, attempts: t.attempts, nextAttemptAt: iso(t.nextAttemptAt), publishedAt: iso(t.publishedAt)
        };
      })
    }));
  }

  // ---- tag lists (a setting) -------------------------------------------------------------------------------
  async function getTagLists() {
    const v = await settings.read(TAG_LISTS_KEY, []);
    return Array.isArray(v) ? v.filter((l) => l && typeof l.name === 'string').map((l) => ({ name: l.name, tags: rules.normalizeTags(l.tags) })) : [];
  }
  async function setTagLists(lists) {
    const seen = new Set();
    const clean = [];
    for (const l of (Array.isArray(lists) ? lists : []).slice(0, MAX_TAG_LISTS)) {
      const name = str(l && l.name, 60).trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      clean.push({ name, tags: rules.normalizeTags(l.tags).slice(0, MAX_TAGS_PER_LIST) });
    }
    await settings.write(TAG_LISTS_KEY, clean);
    return clean;
  }

  // ---- queue settings --------------------------------------------------------------------------------------
  const clampInt = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };
  async function getQueueSettings() {
    const v = (await settings.read(QUEUE_KEY, null)) || {};
    return {
      concurrency: clampInt(v.concurrency, 1, 10, 3),
      spacingMinutes: clampInt(v.spacingMinutes, 0, 120, 1),
      runMissed: v.runMissed !== false,
      missedWindowHours: clampInt(v.missedWindowHours, 1, 168, 24)
    };
  }
  async function setQueueSettings(patch) {
    const cur = await getQueueSettings();
    const p = patch && typeof patch === 'object' ? patch : {};
    const next = {
      concurrency: clampInt(p.concurrency, 1, 10, cur.concurrency),
      spacingMinutes: clampInt(p.spacingMinutes, 0, 120, cur.spacingMinutes),
      runMissed: 'runMissed' in p ? p.runMissed === true : cur.runMissed,
      missedWindowHours: clampInt(p.missedWindowHours, 1, 168, cur.missedWindowHours)
    };
    await settings.write(QUEUE_KEY, next);
    return next;
  }
  // The scheduler's own shape.
  async function schedulerSettings() {
    const q = await getQueueSettings();
    return { concurrency: q.concurrency, spacingMs: q.spacingMinutes * 60 * 1000, runMissed: q.runMissed, missedWindowMs: q.missedWindowHours * 3600 * 1000 };
  }

  const open = () => ALL_PLATFORMS.filter(platformOpen); // the separate app starts with fewer platforms (edition.js)
  function meta() {
    return {
      platforms: rules.PLATFORMS, limits: rules.LIMITS, caps: rules.DAILY_CAPS, schemas: rules.OPTION_SCHEMAS,
      postable: open(), videoExt: rules.VIDEO_EXT, imageExt: rules.IMAGE_EXT
    };
  }

  return { meta, validate, check, create, update, cancel, schedule, retry, remove, list, getTagLists, setTagLists, getQueueSettings, setQueueSettings, schedulerSettings, sanitize };
}

module.exports = { createPostService, pickOptions, TAG_LISTS_KEY, QUEUE_KEY };
