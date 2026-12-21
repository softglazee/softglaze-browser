'use strict';
// TikTok Direct Post (Content Posting API). Docs (checked 15 Dec 2026), developers.tiktok.com/doc/:
//   content-posting-api-reference-query-creator-info   POST /v2/post/publish/creator_info/query/   (20 req/min/user)
//   content-posting-api-reference-direct-post          POST /v2/post/publish/video/init/           (6 req/min/user)
//   content-posting-api-media-transfer-guide           chunks 5-64 MB, the last up to 128 MB, 1..1000 chunks, under 5 MB in one piece,
//                                                      sequential PUT with Content-Range, 206 = more, 201 = all received
//   content-posting-api-reference-get-video-status     POST /v2/post/publish/status/fetch/         (30 req/min/user)
//   tiktok-api-v2-video-query                          POST /v2/video/query/?fields=...            (scope video.list, 20 ids)
// creator_info is asked fresh before every post and the chosen options are checked against it (privacy_level_options,
// comment/duet/stitch disabled, maximum duration). An app that has not passed TikTok's audit can only post privately
// (SELF_ONLY): the platform answers unaudited_client_can_only_post_to_private_accounts, mapped to TIKTOK_UNAUDITED.
const { resolveContent, validateContent } = require('../posts/rules');
const { PublishError, networkError, retryAfter, redact } = require('./errors');
const { mimeOf, nodeFiles } = require('./files');

const BASE = 'https://open.tiktokapis.com';
const MB = 1024 * 1024;
const SINGLE_MAX = 64 * MB;
const CHUNK = 32 * MB;
const POLL_EVERY_MS = 5000;
const POLL_MAX_MS = 10 * 60 * 1000;
const CHUNK_TRIES = 3;

// { chunkSize, count }: a file up to 64 MB goes in one piece; a bigger one in 32 MB chunks, the last absorbing the remainder.
function chunkPlan(size) {
  if (size <= SINGLE_MAX) return { chunkSize: size, count: 1 };
  const count = Math.floor(size / CHUNK);
  return { chunkSize: CHUNK, count };
}

// A sliding window per key: at most `max` calls in `perMs`; waits when the window is full.
function createGate({ max, perMs, now, sleep }) {
  const hits = new Map();
  return async function wait(key) {
    for (;;) {
      const t = now();
      const list = (hits.get(key) || []).filter((x) => t - x < perMs);
      if (list.length < max) { list.push(t); hits.set(key, list); return; }
      hits.set(key, list);
      await sleep(Math.max(250, perMs - (t - list[0]) + 50));
    }
  };
}

const ERROR_CODES = {
  spam_risk_too_many_posts: ['TIKTOK_DAILY_LIMIT', false],
  spam_risk_user_banned_from_posting: ['TIKTOK_BANNED', false],
  reached_active_user_cap: ['TIKTOK_APP_CAP', true],
  unaudited_client_can_only_post_to_private_accounts: ['TIKTOK_UNAUDITED', false],
  privacy_level_option_mismatch: ['TIKTOK_PRIVACY_MISMATCH', false],
  url_ownership_unverified: ['REJECTED', false],
  scope_not_authorized: ['FORBIDDEN', false],
  access_token_invalid: ['AUTH', false],
  rate_limit_exceeded: ['RATE_LIMITED', true]
};

// TikTok's error object (code, message, log_id) kept on the post record; `step`: init | status_poll | creator_info.
function apiError(status, err = {}, retryAfterMs = null, step = null) {
  const e = apiErrorCore(status, err, retryAfterMs);
  const clip = (v, n) => { const t = redact(v).trim(); return t ? t.slice(0, n) : undefined; };
  e.detail = Object.fromEntries(Object.entries({ platform: 'tiktok', step: step || undefined, httpStatus: status || undefined, apiCode: clip(err.code, 80), message: clip(err.message, 500), logId: clip(err.log_id, 80) }).filter(([, v]) => v !== undefined));
  return e;
}
function apiErrorCore(status, err = {}, retryAfterMs = null) {
  const key = String(err.code || '');
  const m = ERROR_CODES[key];
  const text = String(err.message || '').slice(0, 120);
  if (key === 'access_token_invalid' || status === 401 && key !== 'scope_not_authorized') return new PublishError('TikTok refused the saved sign-in. Connect the account again.', { code: 'AUTH', auth: true, status });
  if (key === 'scope_not_authorized') return new PublishError('TikTok did not grant posting permission. Connect the account again and allow video posting.', { code: 'FORBIDDEN', auth: true, status });
  if (m) return new PublishError(`TikTok: ${key.replace(/_/g, ' ')}${text ? ` (${text})` : ''}.`, { code: m[0], retryable: m[1], status, retryAfterMs });
  if (status === 429) return new PublishError('TikTok says too many requests. Trying again later.', { code: 'RATE_LIMITED', retryable: true, status, retryAfterMs });
  if (status >= 500) return new PublishError(`TikTok had a problem (${status}). Trying again later.`, { code: 'SERVER', retryable: true, status });
  return new PublishError(`TikTok refused the post${key ? ` (${key})` : ''}${text ? `: ${text}` : ''}.`, { code: 'REJECTED', status });
}

function createTikTokPublisher({ fetch: fetchFn, files = nodeFiles, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  if (!fetchFn) throw new Error('createTikTokPublisher: fetch is required.');
  const initGate = createGate({ max: 6, perMs: 60000, now, sleep });
  const creatorGate = createGate({ max: 20, perMs: 60000, now, sleep });

  async function api(path, token, body, { signal, gate = null, key = '', step = null } = {}) {
    if (gate) await gate(key);
    let res;
    try {
      res = await fetchFn(`${BASE}${path}`, { method: 'POST', signal, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8' }, body: JSON.stringify(body || {}) });
    } catch (_) {
      if (signal && signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' });
      throw networkError('TikTok');
    }
    let json = {};
    try { json = await res.json(); } catch (_) { json = {}; }
    const err = json && json.error;
    if (res.status < 200 || res.status >= 300 || (err && err.code && err.code !== 'ok')) throw apiError(res.status, err || {}, retryAfter(res), step);
    return json.data || {};
  }

  // The checks TikTok's guidelines ask for, against the fresh creator info. -> post_info flags.
  function checkAgainstCreator(content, creator, post) {
    const o = content.options || {};
    const levels = Array.isArray(creator.privacy_level_options) ? creator.privacy_level_options : [];
    if (!levels.includes(content.privacy)) throw new PublishError(`This TikTok account does not offer the privacy level ${content.privacy || '(none)'} right now (it offers ${levels.join(', ') || 'none'}).`, { code: 'TIKTOK_PRIVACY_MISMATCH' });
    if (o.allowComment === true && creator.comment_disabled === true) throw new PublishError('Comments are switched off in this TikTok account, so they cannot be allowed on the post.', { code: 'TIKTOK_OPTION_DISABLED' });
    if (o.allowDuet === true && creator.duet_disabled === true) throw new PublishError('Duet is switched off in this TikTok account, so it cannot be allowed on the post.', { code: 'TIKTOK_OPTION_DISABLED' });
    if (o.allowStitch === true && creator.stitch_disabled === true) throw new PublishError('Stitch is switched off in this TikTok account, so it cannot be allowed on the post.', { code: 'TIKTOK_OPTION_DISABLED' });
    const max = Number(creator.max_video_post_duration_sec);
    const dur = Number(post.durationSec);
    if (Number.isFinite(max) && max > 0 && Number.isFinite(dur) && dur > max) throw new PublishError(`This TikTok account can post videos up to ${max} seconds; the video is ${Math.round(dur)}.`, { code: 'TIKTOK_TOO_LONG' });
    return {
      disable_comment: o.allowComment !== true || creator.comment_disabled === true,
      disable_duet: o.allowDuet !== true || creator.duet_disabled === true,
      disable_stitch: o.allowStitch !== true || creator.stitch_disabled === true
    };
  }

  async function putChunks({ url, path, size, plan, mime, signal, onProgress }) {
    let sent = 0;
    for (let i = 0; i < plan.count; i += 1) {
      const last = i === plan.count - 1;
      const len = last ? size - sent : plan.chunkSize;
      const buf = await files.read(path, sent, len);
      let tries = 0;
      for (;;) {
        let res = null;
        try {
          res = await fetchFn(url, { method: 'PUT', signal, headers: { 'content-type': mime, 'content-length': String(buf.length), 'content-range': `bytes ${sent}-${sent + buf.length - 1}/${size}` }, body: buf });
        } catch (_) { if (signal && signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' }); }
        if (res && (res.status === 206 || res.status === 201 || res.status === 200)) break;
        if (res && [400, 403, 404, 416].includes(res.status)) throw new PublishError(res.status === 403 ? 'The TikTok upload address expired. Starting again.' : `TikTok refused a part of the video (${res.status}).`, { code: res.status === 403 ? 'SESSION_EXPIRED' : 'REJECTED', retryable: res.status === 403, status: res.status });
        tries += 1;
        if (tries >= CHUNK_TRIES) throw res ? new PublishError(`TikTok had a problem receiving the video (${res.status}).`, { code: 'SERVER', retryable: true, status: res.status }) : networkError('TikTok');
        await sleep(1000 * 2 ** tries);
      }
      sent += buf.length;
      onProgress({ phase: 'uploading', percent: Math.min(99, Math.floor((sent / size) * 100)) });
    }
  }

  async function publish(target, post, account, { onProgress = () => {}, signal, getAccessToken } = {}) {
    const content = resolveContent(post, target);
    const issues = validateContent('tiktok', content, post);
    if (issues.length) throw new PublishError(`The post does not meet TikTok's rules (${issues.map((i) => i.code).join(', ')}).`, { code: 'VALIDATION' });
    let size;
    try { size = await files.size(post.videoPath); } catch (_) { throw new PublishError('The video file is missing or cannot be read.', { code: 'FILE_MISSING' }); }
    if (!size) throw new PublishError('The video file is empty.', { code: 'FILE_MISSING' });
    const token = await getAccessToken(account.id);
    const key = String(account.id);
    const o = content.options || {};

    const creator = await api('/v2/post/publish/creator_info/query/', token, {}, { signal, gate: creatorGate, key });
    const flags = checkAgainstCreator(content, creator, post);
    const plan = chunkPlan(size);
    const mime = mimeOf(post.videoPath);
    const postInfo = {
      title: content.text, privacy_level: content.privacy, ...flags,
      ...(post.coverFrameMs != null ? { video_cover_timestamp_ms: Math.max(0, Math.round(Number(post.coverFrameMs))) } : {}),
      brand_content_toggle: o.commercialContent === true && o.brandedContent === true,
      brand_organic_toggle: o.commercialContent === true && o.yourBrand === true,
      ...(o.aiGenerated === true ? { is_aigc: true } : {})
    };
    onProgress({ phase: 'uploading', percent: 0 });
    const init = await api('/v2/post/publish/video/init/', token, {
      post_info: postInfo, source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: plan.chunkSize, total_chunk_count: plan.count }
    }, { signal, gate: initGate, key, step: 'init' });
    if (!init.publish_id || !init.upload_url) throw new PublishError('TikTok did not return an upload address.', { code: 'REJECTED', retryable: true });
    await putChunks({ url: init.upload_url, path: post.videoPath, size, plan, mime, signal, onProgress });

    onProgress({ phase: 'processing', percent: 100 });
    const started = now();
    let ids = [];
    for (;;) {
      const st = await api('/v2/post/publish/status/fetch/', token, { publish_id: init.publish_id }, { signal, step: 'status_poll' });
      if (st.status === 'PUBLISH_COMPLETE') { ids = Array.isArray(st.publicaly_available_post_id) ? st.publicaly_available_post_id : (Array.isArray(st.publicly_available_post_id) ? st.publicly_available_post_id : []); break; }
      if (st.status === 'FAILED') {
        const reason = String(st.fail_reason || 'unknown');
        const detail = { platform: 'tiktok', step: 'status_poll', apiCode: redact(reason).slice(0, 80), message: `publish status ${redact(st.status)}`, ...(init.publish_id ? { logId: String(init.publish_id).slice(0, 80) } : {}) };
        if (/^spam_risk/.test(reason)) throw new PublishError(`TikTok blocked the post (${reason}).`, { code: 'TIKTOK_SPAM', status: 200, detail });
        if (reason === 'auth_removed') throw new PublishError('TikTok says the account removed access. Connect the account again.', { code: 'AUTH', auth: true, detail });
        throw new PublishError(`TikTok could not publish the video (${reason.slice(0, 60)}).`, { code: 'MEDIA_FAILED', retryable: /^(internal|video_pull_failed)$/.test(reason), detail });
      }
      if (now() - started > POLL_MAX_MS) throw new PublishError('TikTok is taking too long to process the video.', { code: 'PROCESSING_TIMEOUT' });
      if (signal && signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' });
      await sleep(POLL_EVERY_MS);
    }
    const postId = ids.length ? String(ids[0]) : null;
    const warnings = [];
    let permalink = null;
    if (postId) {
      try {
        const q = await api('/v2/video/query/?fields=id,share_url', token, { filters: { video_ids: [postId] } }, { signal });
        const v = Array.isArray(q.videos) ? q.videos.find((x) => String(x.id) === postId) : null;
        permalink = v && typeof v.share_url === 'string' && v.share_url.startsWith('https://') ? v.share_url : null;
      } catch (e) { if (e && e.code === 'AUTH') warnings.push('LINK_SCOPE'); }
      if (!permalink && account.handle) permalink = `https://www.tiktok.com/@${String(account.handle).replace(/^@/, '')}/video/${postId}`;
    } else warnings.push('NO_PUBLIC_ID'); // private posts and posts still in moderation have no public id yet
    return { externalId: postId || `publish:${init.publish_id}`, permalink, warnings };
  }

  // The composer asks this when it shows a TikTok account (Content Sharing Guidelines: the Post to TikTok page uses
  // the latest creator info). -> { nickname, username, avatarUrl, privacyLevels, commentDisabled, duetDisabled,
  // stitchDisabled, maxDurationSec, canPost, reason }. A refusal that means "no more posts now" comes back as
  // canPost: false instead of an error, so the page can say so and block the post.
  async function creatorInfo(account, { getAccessToken, signal } = {}) {
    const token = await getAccessToken(account.id);
    let c;
    try {
      c = await api('/v2/post/publish/creator_info/query/', token, {}, { signal, gate: creatorGate, key: String(account.id) });
    } catch (e) {
      if (e && /^TIKTOK_(DAILY_LIMIT|BANNED|APP_CAP)$/.test(String(e.code || ''))) {
        return { canPost: false, reason: String(e.message || '').slice(0, 200), privacyLevels: [] };
      }
      throw e;
    }
    const max = Number(c.max_video_post_duration_sec);
    return {
      nickname: c.creator_nickname || null, username: c.creator_username || null,
      avatarUrl: typeof c.creator_avatar_url === 'string' && c.creator_avatar_url.startsWith('https://') ? c.creator_avatar_url : null,
      privacyLevels: Array.isArray(c.privacy_level_options) ? c.privacy_level_options.map(String) : [],
      commentDisabled: c.comment_disabled === true, duetDisabled: c.duet_disabled === true, stitchDisabled: c.stitch_disabled === true,
      maxDurationSec: Number.isFinite(max) && max > 0 ? max : null, canPost: true, reason: null
    };
  }

  return { platform: 'tiktok', publish, creatorInfo };
}

module.exports = { createTikTokPublisher, chunkPlan, createGate, apiError, BASE, CHUNK };
