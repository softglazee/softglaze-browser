'use strict';
// Posts library: every published target with its public link, label, numbers, the stats refresher and edit-after-publishing.
// Everything it touches is injected (store, accounts, token source, fetch), so node:test drives it without Electron.
const { permalinkFor, labelFor, labelledList, toCsv } = require('./links');
const { readStats, StatsError } = require('./stats');
const { capabilities, deletable } = require('./edit');
const { PublishError } = require('../publishers/errors');

const SETTINGS_KEY = 'socialStatsSettings';
const DAY = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 400;
const METRICS = ['views', 'likes', 'comments', 'shares', 'saves', 'reach'];

const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };
const iso = (d) => (d ? new Date(d).toISOString() : null);
const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// snapshots: [{ targetId, capturedAt, views... }] oldest first; metaOf: targetId -> { person, platform }. -> { days: [day], series: [{ day, totals }],
// byPerson: { name: totals }, byPlatform: { platform: totals } } using the last snapshot of each target up to the end of each day
// (a post keeps its numbers on the days between two refreshes).
function aggregate(snapshots, metaOf, { days, nowMs }) {
  const empty = () => ({ views: 0, likes: 0, comments: 0, shares: 0, saves: 0, reach: 0 });
  const add = (t, s) => { for (const m of METRICS) t[m] += Number(s[m]) || 0; };
  const keys = [];
  for (let i = days - 1; i >= 0; i -= 1) keys.push(dayKey(nowMs - i * DAY));
  const byTarget = new Map();
  for (const s of snapshots) { if (!byTarget.has(s.targetId)) byTarget.set(s.targetId, []); byTarget.get(s.targetId).push(s); }
  const series = keys.map((day) => {
    const end = new Date(`${day}T23:59:59.999`).getTime();
    const totals = empty();
    for (const list of byTarget.values()) {
      let last = null;
      for (const s of list) { if (new Date(s.capturedAt).getTime() <= end) last = s; else break; }
      if (last) add(totals, last);
    }
    return { day, totals };
  });
  const byPerson = {}; const byPlatform = {};
  for (const [id, list] of byTarget) {
    const last = list[list.length - 1];
    const m = metaOf.get(id);
    if (!m) continue;
    add(byPerson[m.person || ''] ||= empty(), last);
    add(byPlatform[m.platform] ||= empty(), last);
  }
  // What was gained: the difference between two days, per post, so a post that goes away never makes a day negative.
  // `days` days end today; `previous` is the same number of days before that.
  const at = (list, ms) => { let last = null; for (const s of list) { if (new Date(s.capturedAt).getTime() <= ms) last = s; else break; } return last; };
  const gainBetween = (list, from, to) => { const a = at(list, from); const b = at(list, to); const out = empty(); if (b) for (const m of METRICS) out[m] = Math.max(0, (Number(b[m]) || 0) - (a ? Number(a[m]) || 0 : 0)); return out; };
  const endOf = (i) => new Date(`${dayKey(nowMs - i * DAY)}T23:59:59.999`).getTime();
  const gained = keys.map((day, k) => {
    const totals = empty();
    for (const list of byTarget.values()) add(totals, gainBetween(list, endOf(days - k), endOf(days - 1 - k)));
    return { day, totals };
  });
  // The same gains per person (profile id, '' = none), so the people always add up to the total.
  const gainedByPerson = {};
  for (const [id, list] of byTarget) {
    const m = metaOf.get(id);
    if (!m) continue;
    const p = gainedByPerson[m.profileId ?? ''] ||= { person: m.person || '', totals: empty(), views: keys.map(() => 0) };
    keys.forEach((_, k) => { const g = gainBetween(list, endOf(days - k), endOf(days - 1 - k)); add(p.totals, g); p.views[k] += g.views; });
  }
  const gainedTotal = empty(); const previous = empty();
  for (const g of gained) add(gainedTotal, g.totals);
  for (let i = 2 * days - 1; i >= days; i -= 1) for (const list of byTarget.values()) add(previous, gainBetween(list, endOf(i + 1), endOf(i)));
  // Nothing was recorded before the period: there is nothing to compare with.
  const hasPrevious = snapshots.some((s) => new Date(s.capturedAt).getTime() <= endOf(days));
  return { days: keys, series, byPerson, byPlatform, gained, gainedTotal, gainedByPerson, previous: hasPrevious ? previous : null };
}

function createLibraryService(deps) {
  const {
    store, listAccounts, profileTitles = async () => new Map(), getAccessToken, markNeedsReconnect = async () => {}, fetch: fetchFn, editor, settings,
    mediaUrl = () => null, now = () => Date.now(), emit = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {}
  } = deps;
  if (!store || !listAccounts || !getAccessToken || !fetchFn || !editor || !settings) throw new Error('createLibraryService: missing dependency.');

  // ---- settings ------------------------------------------------------------------------------------------
  async function getSettings() {
    const v = (await settings.read(SETTINGS_KEY, null)) || {};
    return { auto: v.auto !== false, intervalHours: clamp(v.intervalHours, 1, 168, 6), refreshX: v.refreshX === true, windowDays: clamp(v.windowDays, 7, 365, 90) };
  }
  async function setSettings(patch) {
    const cur = await getSettings();
    const p = patch && typeof patch === 'object' ? patch : {};
    const next = {
      auto: 'auto' in p ? p.auto === true : cur.auto,
      intervalHours: clamp(p.intervalHours, 1, 168, cur.intervalHours),
      refreshX: 'refreshX' in p ? p.refreshX === true : cur.refreshX,
      windowDays: clamp(p.windowDays, 7, 365, cur.windowDays)
    };
    await settings.write(SETTINGS_KEY, next);
    return next;
  }

  // ---- list ------------------------------------------------------------------------------------------------
  function rowOf(t, accounts, titles, locale) {
    const a = accounts.get(t.socialAccountId) || null;
    const post = t.post;
    const caption = (t.caption != null && t.caption !== '') ? t.caption : post.caption;
    const title = (t.title != null && t.title !== '') ? t.title : post.title;
    const handle = a ? (a.handle || a.displayName || null) : null;
    const link = permalinkFor(t.platform, { externalId: t.externalId, permalink: t.permalink, handle: a && a.handle });
    const has = (v) => v != null;
    return {
      targetId: t.id, postId: t.postId, platform: t.platform, accountId: t.socialAccountId, handle, accountGone: !a,
      profileId: post.profileId == null ? null : post.profileId, person: post.profileId != null ? (titles.get(post.profileId) || null) : null,
      title, caption, publishedAt: iso(t.publishedAt), link,
      label: labelFor({ platform: t.platform, handle, caption, title, when: t.publishedAt }, { locale }),
      thumb: mediaUrl(post.coverPath || post.videoPath), thumbIsImage: Boolean(post.coverPath),
      stats: { views: t.statViews ?? null, likes: t.statLikes ?? null, comments: t.statComments ?? null, shares: t.statShares ?? null, saves: t.statSaves ?? null, reach: t.statReach ?? null, at: iso(t.statsAt), error: t.statsError || null, any: [t.statViews, t.statLikes, t.statComments, t.statShares, t.statSaves, t.statReach].some(has) },
      edit: a ? capabilities(t.platform, a) : { fields: [], reason: 'ACCOUNT_GONE' },
      remove: a ? deletable(t.platform, a) : { ok: false, reason: 'ACCOUNT_GONE' }
    };
  }

  async function list(filter = {}) {
    const f = filter || {};
    const locale = typeof f.locale === 'string' ? f.locale.slice(0, 16) : 'en';
    const rows = await store.listPublished({ profileId: f.profileId != null && f.profileId !== '' ? Number(f.profileId) : null, platform: f.platform || null, from: f.from || null, to: f.to || null, scope: f.scope || null });
    const accounts = new Map((await listAccounts()).map((a) => [a.id, a]));
    const ids = [...new Set(rows.map((r) => r.post.profileId).filter((v) => v != null))];
    const titles = ids.length ? await profileTitles(ids) : new Map();
    let out = rows.map((t) => rowOf(t, accounts, titles, locale));
    const q = String(f.search || '').trim().toLowerCase();
    if (q) out = out.filter((r) => [r.caption, r.title, r.handle, r.person].some((v) => String(v || '').toLowerCase().includes(q)));
    return out;
  }

  // ---- links ------------------------------------------------------------------------------------------------
  // ids -> { items: [{ targetId, label, link }], text (labelled list), csv }
  async function links({ ids, locale = 'en', scope = null } = {}) {
    const want = new Set((Array.isArray(ids) ? ids : []).map(Number));
    const rows = (await list({ locale, scope })).filter((r) => want.has(r.targetId));
    const items = rows.map((r) => ({ targetId: r.targetId, label: r.label, link: r.link }));
    const csv = toCsv(rows.map((r) => ({ person: r.person, platform: r.platform, handle: r.handle, publishedAt: r.publishedAt, caption: r.caption || r.title, link: r.link, ...r.stats })));
    return { items, text: labelledList(items), csv, skipped: items.filter((i) => !i.link).length };
  }

  // ---- stats ---------------------------------------------------------------------------------------------------
  // opts: { targetIds?, includeX? (default: the setting), force? } -> { checked, updated, unavailable, failed, skippedX }
  async function refresh({ targetIds = null, includeX = null, windowDays = null, scope = null } = {}) {
    const cfg = await getSettings();
    const withX = includeX == null ? cfg.refreshX : includeX === true;
    const tNow = now();
    const from = tNow - (windowDays || cfg.windowDays) * DAY;
    const all = targetIds ? (await Promise.all(targetIds.map((id) => store.getTargetWithPost(id)))).filter(Boolean).filter((t) => t.status === 'published') : await store.listPublished({ from: new Date(from), scope });
    const accounts = new Map((await listAccounts()).map((a) => [a.id, a]));
    const out = { checked: 0, updated: 0, unavailable: 0, failed: 0, skippedX: 0 };
    const byAccount = new Map();
    for (const t of all) {
      if (!t.externalId || t.socialAccountId == null || !accounts.has(t.socialAccountId)) continue;
      if (t.platform === 'x' && !withX) { out.skippedX += 1; continue; }
      if (!byAccount.has(t.socialAccountId)) byAccount.set(t.socialAccountId, []);
      byAccount.get(t.socialAccountId).push(t);
    }
    for (const [accountId, list] of byAccount) {
      const account = accounts.get(accountId);
      if (account.status !== 'connected') { for (const t of list) { await store.saveStatsError(t.id, 'AUTH', tNow); out.failed += 1; } continue; }
      let token;
      try { token = await getAccessToken(accountId); } catch (e) {
        for (const t of list) { await store.saveStatsError(t.id, 'AUTH', tNow); out.failed += 1; }
        continue;
      }
      const ids = [...new Set(list.map((t) => String(t.externalId)))];
      let results;
      try { results = await readStats(list[0].platform, { fetch: fetchFn, token, ids, account }); } catch (e) {
        const code = e instanceof StatsError ? e.code : 'SERVER';
        if (code === 'AUTH') { try { await markNeedsReconnect(accountId); } catch (_) { /* best effort */ } }
        for (const t of list) { await store.saveStatsError(t.id, code, tNow); out.failed += 1; }
        continue;
      }
      for (const t of list) {
        out.checked += 1;
        const r = results.get(String(t.externalId));
        if (r instanceof StatsError) {
          if (r.code === 'GONE' && t.platform === 'youtube') await store.clearStats(t.id, r.code, tNow); else await store.saveStatsError(t.id, r.code, tNow);
          if (r.code === 'NOT_AVAILABLE' || r.code === 'GONE') out.unavailable += 1; else out.failed += 1;
        } else if (r) { await store.saveStats(t.id, r, tNow); out.updated += 1; } else { await store.saveStatsError(t.id, 'GONE', tNow); out.unavailable += 1; }
      }
      await sleep(250);
    }
    await store.pruneStats(tNow - KEEP_DAYS * DAY).catch(() => {});
    emit({ type: 'stats', ...out });
    return out;
  }

  // totals: per person, per platform and per day over the last `days` days, from the stored snapshots.
  async function totals({ days = 30, profileId = null, scope = null } = {}) {
    const n = clamp(days, 1, 365, 30);
    const tNow = now();
    const rows = await store.listPublished({ profileId: profileId != null && profileId !== '' ? Number(profileId) : null, scope });
    const ids = rows.map((r) => r.id);
    const pids = [...new Set(rows.map((r) => r.post.profileId).filter((v) => v != null))];
    const titles = pids.length ? await profileTitles(pids) : new Map();
    const metaOf = new Map(rows.map((r) => [r.id, { person: r.post.profileId != null ? (titles.get(r.post.profileId) || `#${r.post.profileId}`) : '', profileId: r.post.profileId ?? null, platform: r.platform }]));
    const snaps = ids.length ? await store.statHistory({ targetIds: ids, from: tNow - (n + 1) * DAY - 366 * DAY }) : [];
    const agg = aggregate(snaps, metaOf, { days: n, nowMs: tNow });
    // Posts that went out in the period, per person.
    const since = new Date(`${agg.days[0]}T00:00:00`).getTime();
    const postsByPerson = {};
    for (const r of rows) if (r.publishedAt && new Date(r.publishedAt).getTime() >= since) { const k = r.post.profileId ?? ''; (postsByPerson[k] ||= { person: metaOf.get(r.id).person, ids: new Set() }).ids.add(r.postId); }
    return { ...agg, postsByPerson: Object.fromEntries(Object.entries(postsByPerson).map(([k, v]) => [k, { person: v.person, n: v.ids.size }])), posts: rows.length, withStats: new Set(snaps.map((s) => s.targetId)).size };
  }

  // The history of one target for its sparkline.
  async function history({ targetId, days = 60 } = {}) {
    const tNow = now();
    const snaps = await store.statHistory({ targetIds: [Number(targetId)], from: tNow - clamp(days, 1, 400, 60) * DAY });
    return { points: snaps.map((s) => ({ at: iso(s.capturedAt), views: s.views, likes: s.likes, comments: s.comments, shares: s.shares, saves: s.saves, reach: s.reach })) };
  }

  // ---- edit after publishing ---------------------------------------------------------------------------------------
  async function edit({ targetId, patch }) {
    const t = await store.getTargetWithPost(targetId);
    if (!t || t.status !== 'published') throw Object.assign(new Error('That post is not published.'), { code: 'SOCIAL_POST_NOT_FOUND' });
    const account = (await listAccounts()).find((a) => a.id === t.socialAccountId);
    if (!account) throw Object.assign(new Error('The account of this post is no longer connected.'), { code: 'ACCOUNT_GONE' });
    let r;
    try { r = await editor.edit({ target: t, post: t.post, account, patch: patch || {}, getAccessToken }); } catch (e) {
      if (e instanceof PublishError && e.auth) { try { await markNeedsReconnect(account.id); } catch (_) { /* best effort */ } }
      throw e;
    }
    // Keep the library in step with the platform: the per-platform overrides hold what this target now says.
    const upd = {};
    if ('title' in (patch || {})) upd.title = String(patch.title);
    if ('caption' in (patch || {})) upd.caption = String(patch.caption);
    if (Object.keys(upd).length) await store.updateTarget(t.id, upd);
    emit({ type: 'edited', targetId: t.id, updated: r.updated });
    return { updated: r.updated };
  }

  // Deletes a published post on the platform, then drops it from the library (and the post, when nothing is left of it).
  async function remove({ targetId }) {
    const t = await store.getTargetWithPost(targetId);
    if (!t || t.status !== 'published') throw Object.assign(new Error('That post is not published.'), { code: 'SOCIAL_POST_NOT_FOUND' });
    const account = (await listAccounts()).find((a) => a.id === t.socialAccountId);
    if (!account) throw Object.assign(new Error('The account of this post is no longer connected.'), { code: 'ACCOUNT_GONE' });
    if (!editor.remove) throw Object.assign(new Error('Deleting is not available.'), { code: 'NO_DELETE' });
    let r;
    try { r = await editor.remove({ target: t, account, getAccessToken }); } catch (e) {
      if (e instanceof PublishError && e.auth) { try { await markNeedsReconnect(account.id); } catch (_) { /* best effort */ } }
      throw e;
    }
    await store.deleteTarget(t.id);
    emit({ type: 'deleted', targetId: t.id, postId: t.postId });
    return { deleted: true, alreadyGone: Boolean(r && r.alreadyGone) };
  }

  // ---- background refresher -------------------------------------------------------------------------------------
  let timer = null;
  let running = false;
  async function sweep() {
    if (running) return null;
    running = true;
    try { const cfg = await getSettings(); if (!cfg.auto) return null; return await refresh({ includeX: cfg.refreshX }); } catch (e) { log('stats sweep failed', e && e.message); return null; } finally { running = false; }
  }
  // Checks every 15 minutes whether the interval has passed since the last sweep (the interval is a setting, changed without a restart).
  function start({ firstDelayMs = 60 * 1000, isActive = async () => true } = {}) {
    if (timer) return;
    let last = 0;
    const tick = async () => {
      try {
        if (!(await isActive())) return;
        const cfg = await getSettings();
        if (now() - last < cfg.intervalHours * 3600 * 1000) return;
        last = now();
        await sweep();
      } catch (_) { /* next time */ }
    };
    timer = setInterval(tick, 15 * 60 * 1000);
    if (timer.unref) timer.unref();
    const first = setTimeout(tick, firstDelayMs);
    if (first.unref) first.unref();
  }
  function stop() { if (timer) { clearInterval(timer); timer = null; } }

  return { list, links, refresh, totals, history, edit, remove, getSettings, setSettings, start, stop, sweep };
}

module.exports = { createLibraryService, aggregate, SETTINGS_KEY, METRICS };
