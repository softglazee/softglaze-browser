'use strict';
// Instagram Reels publisher. Docs (checked 15 Dec 2026): developers.facebook.com/docs/instagram-platform/content-publishing
// (Instagram API with Instagram Login) and the Facebook Login for Business variant of the same guide.
//
//   variant 'facebook'  (graph.facebook.com, a Facebook Page token, the Page-linked Instagram user id):
//       POST /<ig-id>/media  media_type=REELS & upload_type=resumable  -> { id, uri }
//       POST <uri> (rupload.facebook.com/ig-api-upload/<version>/<container>)  headers  Authorization: OAuth <token>,
//            offset: 0, file_size: <bytes>   body: the file  -> { success: true }
//   variant 'instagram' (graph.instagram.com, Instagram User token): the container needs a PUBLIC video_url, so the file
//       is hosted for a few minutes on the SoftGlaze connect service (mediaHost; deleted again after publishing).
//   then both:  GET /<container>?fields=status_code  until FINISHED (EXPIRED / ERROR end it)   -- docs: poll once a minute, at most 5 minutes;
//               we poll every 30 s for up to 10 minutes because large files take longer
//               POST /<ig-id>/media_publish  creation_id=<container>  -> { id }      GET /<media-id>?fields=permalink
// Options: is_ai_generated, trial_params { graduation_strategy MANUAL | SS_PERFORMANCE }, is_paid_partnership (not on
// graph.instagram.com: the post goes out without it and carries the warning PARTNERSHIP_LABEL_IGNORED).
// Before anything is sent: GET /<ig-id>/content_publishing_limit?fields=quota_usage,config (100 posts per 24 h).
// Cover: cover_url needs a public image URL, which a local file does not have, so a chosen image cannot be used; the
// cover is a frame of the video (thumb_offset, milliseconds). The post still goes out and carries the warning COVER_IMAGE_IGNORED.
const { resolveContent, validateContent } = require('../posts/rules');
const { PublishError, networkError, retryAfter, graphDetail } = require('./errors');
const { mimeOf, nodeFiles } = require('./files');

const GRAPH_VERSION = 'v27.0';
const HOSTS = { facebook: 'https://graph.facebook.com', instagram: 'https://graph.instagram.com' };
const POLL_EVERY_MS = 30 * 1000;
const POLL_MAX_MS = 10 * 60 * 1000;

// Graph API error -> PublishError. `e` = the body's error object.
function graphError(status, e = {}, retryAfterMs = null, step = null) {
  const detail = graphDetail({ platform: 'instagram', step, httpStatus: status, error: e });
  const err = graphErrorCore(status, e, retryAfterMs);
  err.detail = detail;
  return err;
}
function graphErrorCore(status, e = {}, retryAfterMs = null) {
  const code = Number(e.code);
  const sub = Number(e.error_subcode);
  const msg = String(e.error_user_msg || e.message || '').slice(0, 160);
  if (code === 190 || status === 401) return new PublishError('Instagram refused the saved sign-in. Connect the account again.', { code: 'AUTH', auth: true, status });
  if ([4, 17, 32, 613].includes(code) || status === 429) return new PublishError('Instagram says too many requests. Trying again later.', { code: 'RATE_LIMITED', retryable: true, status, retryAfterMs });
  if (code === 9 || (code === 4 && sub === 2207051)) return new PublishError('Instagram daily limit is used up. Try again tomorrow.', { code: 'QUOTA_EXCEEDED', status });
  if (code === 10 || code === 200 || (code >= 200 && code <= 299)) return new PublishError(`Instagram did not allow this${msg ? ` (${msg})` : ''}. Check the account's permissions and connect it again if needed.`, { code: 'FORBIDDEN', status, auth: code === 10 || code === 200 });
  if (code === 1 || code === 2 || status >= 500) return new PublishError(`Instagram had a problem${status ? ` (${status})` : ''}. Trying again later.`, { code: 'SERVER', retryable: true, status });
  return new PublishError(`Instagram refused the post${msg ? ` (${msg})` : ''}.`, { code: 'REJECTED', status });
}

function createInstagramPublisher({ fetch: fetchFn, files = nodeFiles, mediaHost = null, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  if (!fetchFn) throw new Error('createInstagramPublisher: fetch is required.');

  async function call(url, init, { uncertainOnNetwork = false, step = null } = {}) {
    let res;
    try { res = await fetchFn(url, init); } catch (_) {
      if (init && init.signal && init.signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' });
      if (uncertainOnNetwork) throw new PublishError('The connection dropped while publishing. Check Instagram before trying again so it is not posted twice.', { code: 'UNCERTAIN' });
      throw networkError('Instagram');
    }
    let json = {};
    try { json = await res.json(); } catch (_) { json = {}; }
    if (res.status < 200 || res.status >= 300 || (json && json.error)) throw graphError(res.status, (json && json.error) || {}, retryAfter(res), step);
    return json;
  }
  const form = (token, params) => ({ 'content-type': 'application/x-www-form-urlencoded', body: new URLSearchParams({ ...params, access_token: token }).toString() });
  const post = (url, token, params, signal, opts) => { const f = form(token, params); return call(url, { method: 'POST', signal, headers: { 'content-type': f['content-type'] }, body: f.body }, opts); };
  const get = (url, token, params, signal, opts) => call(`${url}?${new URLSearchParams({ ...params, access_token: token }).toString()}`, { method: 'GET', signal, headers: { accept: 'application/json' } }, opts);

  // Posts left in the 24 h window. Never blocks posting when the answer cannot be read.
  async function checkQuota({ base, igId, token, signal }) {
    let json;
    try { json = await get(`${base}/${GRAPH_VERSION}/${igId}/content_publishing_limit`, token, { fields: 'quota_usage,config' }, signal, { step: 'quota' }); } catch (e) { if (e && (e.auth || e.code === 'CANCELLED')) throw e; return; }
    const row = Array.isArray(json.data) ? json.data[0] : null;
    const used = Number(row && row.quota_usage);
    const total = Number(row && row.config && row.config.quota_total);
    if (Number.isFinite(used) && Number.isFinite(total) && total > 0 && used >= total) throw new PublishError(`Instagram allows ${total} posts per 24 hours for this account and ${used} are used. Try again later.`, { code: 'QUOTA_EXCEEDED' });
  }

  async function publish(target, post_, account, { onProgress = () => {}, signal, getAccessToken } = {}) {
    const content = resolveContent(post_, target);
    const issues = validateContent('instagram', content, post_);
    if (issues.length) throw new PublishError(`The post does not meet Instagram's rules (${issues.map((i) => i.code).join(', ')}).`, { code: 'VALIDATION' });
    let size;
    try { size = await files.size(post_.videoPath); } catch (_) { throw new PublishError('The video file is missing or cannot be read.', { code: 'FILE_MISSING' }); }
    if (!size) throw new PublishError('The video file is empty.', { code: 'FILE_MISSING' });
    const variant = account.variant === 'instagram' ? 'instagram' : 'facebook';
    if (variant === 'instagram' && !mediaHost) throw new PublishError('Posting to this Instagram account needs the SoftGlaze connect service, which is not available in this build.', { code: 'NOT_CONNECTED_YET' });
    const token = await getAccessToken(account.id);
    const base = HOSTS[variant];
    const igId = encodeURIComponent(account.externalId);
    const o = content.options || {};
    const warnings = [];
    const offset = o.coverFrameMs != null && o.coverFrameMs !== '' ? Number(o.coverFrameMs) : (post_.coverFrameMs != null ? Number(post_.coverFrameMs) : null);
    if (post_.coverPath && offset == null) warnings.push('COVER_IMAGE_IGNORED');

    await checkQuota({ base, igId, token, signal });
    onProgress({ phase: 'uploading', percent: 0 });

    const params = { media_type: 'REELS', caption: content.text, share_to_feed: o.shareToFeed === false ? 'false' : 'true' };
    if (offset != null && Number.isFinite(offset)) params.thumb_offset = String(Math.max(0, Math.round(offset)));
    // Labels and trial reels (Instagram changelog: AI info label 22 Jun 2026, partnership label 22 Apr 2026, trial reels
    // 3 Dec 2025). A trial reel is shown to non-followers only, so it is not put on the profile grid.
    if (o.aiGenerated === true) params.is_ai_generated = 'true';
    if (o.trialReel === true) { params.trial_params = JSON.stringify({ graduation_strategy: o.trialAutoShare === true ? 'SS_PERFORMANCE' : 'MANUAL' }); delete params.share_to_feed; }
    if (o.paidPartnership === true) { if (variant === 'instagram') warnings.push('PARTNERSHIP_LABEL_IGNORED'); else params.is_paid_partnership = 'true'; }
    let hosted = null;
    try {
      let container;
      if (variant === 'instagram') {
        hosted = await mediaHost.upload({ filePath: post_.videoPath, size, signal, onProgress: (percent) => onProgress({ phase: 'uploading', percent }) });
        container = (await post(`${base}/${GRAPH_VERSION}/${igId}/media`, token, { ...params, video_url: hosted.url }, signal, { step: 'container_create' })).id;
      } else {
        const created = await post(`${base}/${GRAPH_VERSION}/${igId}/media`, token, { ...params, upload_type: 'resumable' }, signal, { step: 'container_create' });
        container = created.id;
        if (!container) throw new PublishError('Instagram did not start the upload.', { code: 'REJECTED', detail: graphDetail({ step: 'container_create' }) });
        const uri = typeof created.uri === 'string' && /^https:\/\/rupload\.facebook\.com\//.test(created.uri) ? created.uri : `https://rupload.facebook.com/ig-api-upload/${GRAPH_VERSION}/${container}`;
        const up = await call(uri, {
          method: 'POST', signal, duplex: 'half',
          headers: { authorization: `OAuth ${token}`, offset: '0', file_size: String(size), 'content-type': mimeOf(post_.videoPath), 'content-length': String(size) },
          body: files.stream(post_.videoPath)
        }, { step: 'upload' });
        if (up && up.success === false) throw new PublishError('Instagram did not accept the video.', { code: 'REJECTED', detail: graphDetail({ step: 'upload' }) });
      }
      if (!container) throw new PublishError('Instagram did not return a media container.', { code: 'REJECTED', detail: graphDetail({ step: 'container_create' }) });
      onProgress({ phase: 'processing', percent: 100 });

      const started = now();
      for (;;) {
        const st = await get(`${base}/${GRAPH_VERSION}/${container}`, token, { fields: 'status_code,status' }, signal, { step: 'status_poll' });
        const code = String(st.status_code || '');
        if (code === 'FINISHED') break;
        if (code === 'ERROR') throw new PublishError(`Instagram could not process the video${st.status ? ` (${String(st.status).slice(0, 120)})` : ''}.`, { code: 'MEDIA_FAILED', detail: graphDetail({ step: 'status_poll', extra: { statusCode: code, status: st.status } }) });
        if (code === 'EXPIRED') throw new PublishError('The Instagram upload expired before it was published.', { code: 'MEDIA_FAILED', retryable: true, detail: graphDetail({ step: 'status_poll', extra: { statusCode: code, status: st.status } }) });
        if (now() - started > POLL_MAX_MS) throw new PublishError('Instagram is taking too long to process the video.', { code: 'PROCESSING_TIMEOUT' });
        if (signal && signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' });
        await sleep(POLL_EVERY_MS);
      }
      const pub = await post(`${base}/${GRAPH_VERSION}/${igId}/media_publish`, token, { creation_id: container }, signal, { uncertainOnNetwork: true, step: 'media_publish' });
      if (!pub.id) throw new PublishError('Instagram did not return the post id.', { code: 'UNCERTAIN', detail: graphDetail({ step: 'media_publish' }) });
      let permalink = null;
      try { permalink = (await get(`${base}/${GRAPH_VERSION}/${pub.id}`, token, { fields: 'permalink' }, signal, { step: 'permalink' })).permalink || null; } catch (_) { warnings.push('PERMALINK_MISSING'); }
      return { externalId: String(pub.id), permalink, warnings };
    } finally {
      if (hosted) { try { await mediaHost.remove(hosted.id); } catch (_) { /* the server removes it after 24 h anyway */ } }
    }
  }

  return { platform: 'instagram', publish };
}

module.exports = { createInstagramPublisher, graphError, GRAPH_VERSION, HOSTS, POLL_EVERY_MS };
