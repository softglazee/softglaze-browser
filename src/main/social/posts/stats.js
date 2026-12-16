'use strict';
// Reads the numbers of a published post from each platform (official APIs, checked 15 Dec 2026). Pure apart from the injected
// `fetch`. Every reader -> { views, likes, comments, shares, saves, reach } (null where the platform gives no such number) or
// throws StatsError(code):  NOT_AVAILABLE (this account/permission cannot read it: shown honestly, never retried),
// AUTH (reconnect), RATE_LIMITED / NETWORK / SERVER (try later), GONE (the post was deleted on the platform).
//   YouTube   GET /youtube/v3/videos?part=statistics&id=<up to 50>           viewCount, likeCount, commentCount (no shares)
//   X         GET /2/tweets/<id>?tweet.fields=public_metrics                  impression_count, like_count, reply_count,
//                                                                              retweet_count + quote_count, bookmark_count; each read is billed by X
//   Instagram GET /<media>/insights?metric=views,reach,likes,comments,shares,saved   (Reels; "plays" and "impressions" are
//             deprecated for new media, `views` replaces them); falls back to like_count / comments_count fields
//   TikTok    POST /v2/video/query/?fields=id,view_count,like_count,comment_count,share_count   scope video.list, 20 ids per call
//   LinkedIn  memberCreatorPostAnalytics (scope r_member_postAnalytics) or socialActions (r_member_social / r_organization_social):
//             neither is part of "Share on LinkedIn", so a normally connected member gets NOT_AVAILABLE.
const { GRAPH_VERSION, HOSTS } = require('../publishers/instagram');
const { LINKEDIN_VERSION } = require('../publishers/linkedin');

class StatsError extends Error {
  constructor(message, code, { retryAfterMs = null } = {}) { super(message); this.name = 'StatsError'; this.code = code; this.retryAfterMs = retryAfterMs; }
}

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n) : null; };
const blank = () => ({ views: null, likes: null, comments: null, shares: null, saves: null, reach: null });
const sum = (...v) => { const k = v.map(num).filter((n) => n != null); return k.length ? k.reduce((a, b) => a + b, 0) : null; };

async function http(fetchFn, url, init, what) {
  let res;
  try { res = await fetchFn(url, init); } catch (_) { throw new StatsError(`Could not reach ${what}.`, 'NETWORK'); }
  let json = {};
  try { json = await res.json(); } catch (_) { json = {}; }
  return { status: res.status, json: json || {}, headers: res.headers };
}
function failFor(r, what) {
  if (r.status === 401) return new StatsError(`${what} refused the saved sign-in.`, 'AUTH');
  if (r.status === 429) return new StatsError(`${what} says too many requests.`, 'RATE_LIMITED');
  if (r.status === 404) return new StatsError(`${what} no longer has this post.`, 'GONE');
  if (r.status === 403) return new StatsError(`${what} did not allow reading the numbers for this account.`, 'NOT_AVAILABLE');
  if (r.status >= 500) return new StatsError(`${what} had a problem (${r.status}).`, 'SERVER');
  return new StatsError(`${what} refused the request (${r.status}).`, 'NOT_AVAILABLE');
}

async function youtube({ fetch: f, token, ids }) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const r = await http(f, `https://www.googleapis.com/youtube/v3/videos?${new URLSearchParams({ part: 'statistics', id: batch.join(',') }).toString()}`, { method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'application/json' } }, 'YouTube');
    if (r.status !== 200) throw failFor(r, 'YouTube');
    for (const it of Array.isArray(r.json.items) ? r.json.items : []) {
      const s = it.statistics || {};
      out.set(String(it.id), { ...blank(), views: num(s.viewCount), likes: num(s.likeCount), comments: num(s.commentCount) });
    }
    for (const id of batch) if (!out.has(id)) out.set(id, new StatsError('YouTube no longer has this video (or it is private).', 'GONE'));
  }
  return out;
}

async function x({ fetch: f, token, ids }) {
  const out = new Map();
  for (const id of ids) {
    const r = await http(f, `https://api.x.com/2/tweets/${encodeURIComponent(id)}?tweet.fields=public_metrics`, { method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'application/json' } }, 'X');
    if (r.status === 402) { out.set(id, new StatsError('X has no credit left to read the numbers.', 'NOT_AVAILABLE')); continue; }
    if (r.status !== 200) { out.set(id, failFor(r, 'X')); continue; }
    const m = r.json.data && r.json.data.public_metrics;
    out.set(id, m ? { ...blank(), views: num(m.impression_count), likes: num(m.like_count), comments: num(m.reply_count), shares: sum(m.retweet_count, m.quote_count), saves: num(m.bookmark_count) } : new StatsError('X returned no numbers.', 'GONE'));
  }
  return out;
}

async function instagram({ fetch: f, token, ids, account }) {
  const base = HOSTS[account.variant === 'instagram' ? 'instagram' : 'facebook'];
  const out = new Map();
  for (const id of ids) {
    const q = new URLSearchParams({ metric: 'views,reach,likes,comments,shares,saved', access_token: token });
    const r = await http(f, `${base}/${GRAPH_VERSION}/${encodeURIComponent(id)}/insights?${q.toString()}`, { method: 'GET', headers: { accept: 'application/json' } }, 'Instagram');
    if (r.status === 200 && Array.isArray(r.json.data)) {
      const m = {};
      for (const d of r.json.data) { const v = d.values && d.values[0] ? d.values[0].value : (d.total_value ? d.total_value.value : null); m[d.name] = v; }
      const row = { ...blank(), views: num(m.views), reach: num(m.reach), likes: num(m.likes), comments: num(m.comments), shares: num(m.shares), saves: num(m.saved) };
      // Facebook Login / Unified Login: the totals across Instagram, Facebook cross-posts and boosts, as the Instagram
      // app's own Insights shows them (IG Media total_*_count, changelog 22 Apr 2026). Best effort: the insights stay.
      if (account.variant !== 'instagram') {
        const t = await http(f, `${base}/${GRAPH_VERSION}/${encodeURIComponent(id)}?${new URLSearchParams({ fields: 'total_views_count,total_like_count,total_comments_count', access_token: token }).toString()}`, { method: 'GET', headers: { accept: 'application/json' } }, 'Instagram').catch(() => null);
        const j = t && t.status === 200 ? t.json : {};
        const most = (a, b) => (b === null || b === undefined ? a : (a === null || a === undefined ? b : Math.max(a, b)));
        row.views = most(row.views, num(j.total_views_count));
        row.likes = most(row.likes, num(j.total_like_count));
        row.comments = most(row.comments, num(j.total_comments_count));
      }
      out.set(id, row);
      continue;
    }
    const code = r.json && r.json.error && Number(r.json.error.code);
    if (code === 190 || r.status === 401) { out.set(id, failFor({ status: 401 }, 'Instagram')); continue; }
    if (r.status === 429 || code === 4 || code === 17) { out.set(id, failFor({ status: 429 }, 'Instagram')); continue; }
    // Insights refused (no insights permission, media too new, or a metric not offered): the public counters still work.
    const r2 = await http(f, `${base}/${GRAPH_VERSION}/${encodeURIComponent(id)}?${new URLSearchParams({ fields: 'like_count,comments_count', access_token: token }).toString()}`, { method: 'GET', headers: { accept: 'application/json' } }, 'Instagram');
    out.set(id, r2.status === 200 && (r2.json.like_count !== undefined || r2.json.comments_count !== undefined) ? { ...blank(), likes: num(r2.json.like_count), comments: num(r2.json.comments_count) } : failFor(r2.status === 200 ? { status: 403 } : r2, 'Instagram'));
  }
  return out;
}

async function tiktok({ fetch: f, token, ids }) {
  const out = new Map();
  const real = ids.filter((i) => !String(i).startsWith('publish:'));
  for (const id of ids) if (String(id).startsWith('publish:')) out.set(id, new StatsError('TikTok has not given this post a public id yet (private posts and posts in review have none).', 'NOT_AVAILABLE'));
  for (let i = 0; i < real.length; i += 20) {
    const batch = real.slice(i, i + 20);
    const r = await http(f, 'https://open.tiktokapis.com/v2/video/query/?fields=id,view_count,like_count,comment_count,share_count', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ filters: { video_ids: batch } }) }, 'TikTok');
    const code = r.json && r.json.error && r.json.error.code;
    if (r.status === 401) throw new StatsError(code === 'scope_not_authorized' ? 'TikTok did not grant permission to read the numbers (video list).' : 'TikTok refused the saved sign-in.', code === 'scope_not_authorized' ? 'NOT_AVAILABLE' : 'AUTH');
    if (r.status !== 200 || (code && code !== 'ok')) throw failFor(r, 'TikTok');
    const list = (r.json.data && r.json.data.videos) || [];
    for (const v of list) out.set(String(v.id), { ...blank(), views: num(v.view_count), likes: num(v.like_count), comments: num(v.comment_count), shares: num(v.share_count) });
    for (const id of batch) if (!out.has(id)) out.set(id, new StatsError('TikTok does not list this video any more.', 'GONE'));
  }
  return out;
}

async function linkedin({ fetch: f, token, ids, account, version = LINKEDIN_VERSION }) {
  const scopes = new Set(Array.isArray(account.scopes) ? account.scopes : String(account.scopes || '').split(/\s+/).filter(Boolean));
  const out = new Map();
  const headers = { authorization: `Bearer ${token}`, 'linkedin-version': version, 'x-restli-protocol-version': '2.0.0', accept: 'application/json' };
  for (const id of ids) {
    if (!/^urn:li:(share|ugcPost):/.test(id)) { out.set(id, new StatsError('No LinkedIn post id.', 'NOT_AVAILABLE')); continue; }
    if (scopes.has('r_member_postAnalytics') && !String(account.externalId).startsWith('org:')) {
      const kind = id.startsWith('urn:li:share:') ? 'share' : 'ugc';
      const m = blank();
      let failed = null;
      for (const [metric, key] of [['IMPRESSION', 'views'], ['MEMBERS_REACHED', 'reach'], ['REACTION', 'likes'], ['COMMENT', 'comments'], ['RESHARE', 'shares'], ['POST_SAVE', 'saves']]) {
        const r = await http(f, `https://api.linkedin.com/rest/memberCreatorPostAnalytics?q=entity&entity=(${kind}:${encodeURIComponent(id)})&queryType=${metric}&aggregation=TOTAL`, { method: 'GET', headers }, 'LinkedIn');
        if (r.status !== 200) { failed = failed || failFor(r, 'LinkedIn'); continue; }
        const el = Array.isArray(r.json.elements) ? r.json.elements[0] : null;
        m[key] = el ? num(el.count) : 0;
      }
      out.set(id, failed && Object.values(m).every((v) => v == null) ? failed : m);
      continue;
    }
    if (scopes.has('r_member_social') || scopes.has('r_organization_social')) {
      const r = await http(f, `https://api.linkedin.com/rest/socialActions/${encodeURIComponent(id)}`, { method: 'GET', headers }, 'LinkedIn');
      if (r.status !== 200) { out.set(id, failFor(r, 'LinkedIn')); continue; }
      out.set(id, { ...blank(), likes: num(r.json.likesSummary ? r.json.likesSummary.totalLikes : 0), comments: num(r.json.commentsSummary ? (r.json.commentsSummary.aggregatedTotalComments ?? r.json.commentsSummary.totalFirstLevelComments) : 0) });
      continue;
    }
    out.set(id, new StatsError('LinkedIn only gives numbers for member posts to apps with analytics access, which this connection does not have.', 'NOT_AVAILABLE'));
  }
  return out;
}

// Facebook Page videos: posts/statsFacebook.js (given this module's StatsError so the library recognises its errors).
const facebook = (args) => require('./statsFacebook').facebook({ ...args, StatsError });

const READERS = { youtube, x, instagram, tiktok, facebook, linkedin };

// -> Map(externalId -> numbers | StatsError) for the posts of ONE account. `token` is the account's access token.
async function readStats(platform, args) {
  const reader = READERS[platform];
  if (!reader) throw new StatsError('Unknown platform.', 'NOT_AVAILABLE');
  return reader(args);
}

module.exports = { readStats, StatsError, blank };
