'use strict';
// Numbers of published Facebook Page videos, in the same shape as the other readers in posts/stats.js:
// (args { fetch, token, ids }) -> Map(videoId -> { views, likes, comments, shares, saves, reach } | StatsError-like { code }).
// stats.js registers it (READERS.facebook) and passes its own StatsError class in, so the library recognises the errors.
//   GET /<video-id>?fields=likes.summary(true).limit(0),comments.summary(true).limit(0)   likes and comments (pages_read_engagement)
//   GET /<video-id>/video_insights?metric=total_video_views                              views (needs read_insights; best effort)
// Shares are not a field of a video node, so they stay null. A failed insights call leaves views null, it never fails the row.
const GRAPH = 'https://graph.facebook.com/v27.0';

class FbStatsError extends Error { constructor(message, code) { super(message); this.name = 'StatsError'; this.code = code; } }
const num = (v) => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n) : null; };

async function get(fetchFn, url, E = FbStatsError) {
  let res;
  try { res = await fetchFn(url, { method: 'GET', headers: { accept: 'application/json' } }); } catch (_) { throw new E('Could not reach Facebook.', 'NETWORK'); }
  let json = {};
  try { json = await res.json(); } catch (_) { json = {}; }
  return { status: res.status, json: json || {} };
}
function failFor(r, E = FbStatsError) {
  const code = r.json && r.json.error ? Number(r.json.error.code) : 0;
  if (r.status === 401 || code === 190 || code === 102) return new E('Facebook refused the saved sign-in.', 'AUTH');
  if (r.status === 429 || [4, 17, 32, 613].includes(code)) return new E('Facebook says too many requests.', 'RATE_LIMITED');
  if (r.status === 404 || code === 100) return new E('Facebook no longer has this video.', 'GONE');
  if (r.status >= 500) return new E(`Facebook had a problem (${r.status}).`, 'SERVER');
  return new E('Facebook did not allow reading the numbers for this Page.', 'NOT_AVAILABLE');
}

async function facebook({ fetch: f, token, ids, StatsError: E = FbStatsError }) {
  const out = new Map();
  for (const id of ids) {
    const q = new URLSearchParams({ fields: 'likes.summary(true).limit(0),comments.summary(true).limit(0)', access_token: token });
    const r = await get(f, `${GRAPH}/${encodeURIComponent(id)}?${q.toString()}`, E);
    if (r.status !== 200) { out.set(id, failFor(r, E)); continue; }
    const stats = {
      views: null, likes: num(r.json.likes && r.json.likes.summary && r.json.likes.summary.total_count),
      comments: num(r.json.comments && r.json.comments.summary && r.json.comments.summary.total_count), shares: null, saves: null, reach: null
    };
    try {
      const v = await get(f, `${GRAPH}/${encodeURIComponent(id)}/video_insights?${new URLSearchParams({ metric: 'total_video_views', access_token: token }).toString()}`);
      const row = v.status === 200 && Array.isArray(v.json.data) ? v.json.data.find((d) => d && d.name === 'total_video_views') : null;
      const value = row && Array.isArray(row.values) && row.values[0] ? row.values[0].value : null;
      stats.views = num(value);
    } catch (_) { /* views stay null */ }
    out.set(id, stats);
  }
  return out;
}

module.exports = { facebook };
