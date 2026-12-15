'use strict';
// Facebook Page video publisher. Pages only: Meta has no API for posting to a personal profile.
//
// Docs (checked 15 Dec 2026): developers.facebook.com/docs/graph-api/reference/page/videos and
// developers.facebook.com/docs/video-api/guides/publishing. Publishing a video needs a Page access token from a person with
// the CREATE_CONTENT task on the Page, and the permissions pages_manage_posts, pages_read_engagement and pages_show_list.
// The file goes up with the documented chunked protocol on the same edge, https://graph-video.facebook.com/<version>/<page-id>/videos:
//   upload_phase=start     file_size=<bytes>                                             -> { upload_session_id, video_id, start_offset, end_offset }
//   upload_phase=transfer  upload_session_id, start_offset, video_file_chunk (multipart) -> { start_offset, end_offset }  (until they are equal)
//   upload_phase=finish    upload_session_id, title, description [, thumb]                -> { success: true }
// Each answer says which byte range Facebook wants next; a chunk that failed on the network or with a 5xx is sent again.
// The permalink is read back with GET /<video-id>?fields=permalink_url (a path on facebook.com).
const { resolveContent, validateContent } = require('../posts/rules');
const { PublishError, networkError, retryAfter } = require('./errors');
const { mimeOf, nodeFiles } = require('./files');

const GRAPH_VERSION = 'v27.0';
const VIDEO_HOST = 'https://graph-video.facebook.com';
const GRAPH_HOST = 'https://graph.facebook.com';
const CHUNK_TRIES = 4;

// Graph API error -> PublishError. 190 / 102 = the token is dead; 4, 17, 32, 613 = rate limits; 1, 2 = Meta had a problem;
// 200-299 and 10 = this person may not do this on the Page (a role or permission, not a dead token).
function graphError(status, e = {}, retryAfterMs = null) {
  const code = Number(e.code);
  const msg = String(e.error_user_msg || e.message || '').slice(0, 160);
  if (status === 401 || code === 190 || code === 102) return new PublishError('Facebook refused the saved sign-in. Connect the Page again.', { code: 'AUTH', auth: true, status });
  if (status === 429 || [4, 17, 32, 613].includes(code)) return new PublishError('Facebook says too many requests. Trying again later.', { code: 'RATE_LIMITED', retryable: true, status, retryAfterMs });
  if (status >= 500 || code === 1 || code === 2) return new PublishError(`Facebook had a problem (${status}). Trying again later.`, { code: 'SERVER', retryable: true, status });
  if (code === 10 || (code >= 200 && code <= 299)) return new PublishError(`Facebook did not allow posting to this Page${msg ? ` (${msg})` : ''}. The person needs the "create content" role on the Page; connect it again after fixing the role.`, { code: 'FORBIDDEN', status });
  return new PublishError(`Facebook refused the video${msg ? ` (${msg})` : ''}.`, { code: 'REJECTED', status });
}

async function readJson(res) { try { return await res.json(); } catch (_) { return {}; } }

function createFacebookPublisher({ fetch: fetchFn, files = nodeFiles, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!fetchFn) throw new Error('createFacebookPublisher: fetch is required.');

  async function call(url, init) {
    let res;
    try { res = await fetchFn(url, init); } catch (_) {
      if (init && init.signal && init.signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' });
      throw networkError('Facebook');
    }
    const json = await readJson(res);
    if (res.status < 200 || res.status >= 300 || (json && json.error)) throw graphError(res.status, (json && json.error) || {}, retryAfter(res));
    return json || {};
  }

  const form = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) f.append(k, v); return f; };

  async function publish(target, post, account, { onProgress = () => {}, signal, getAccessToken } = {}) {
    const content = resolveContent(post, target);
    const issues = validateContent('facebook', content, post);
    if (issues.length) throw new PublishError(`The post does not meet Facebook's rules (${issues.map((i) => i.code).join(', ')}).`, { code: 'VALIDATION' });
    let size;
    try { size = await files.size(post.videoPath); } catch (_) { throw new PublishError('The video file is missing or cannot be read.', { code: 'FILE_MISSING' }); }
    if (!size) throw new PublishError('The video file is empty.', { code: 'FILE_MISSING' });
    const token = await getAccessToken(account.id);
    const pageId = encodeURIComponent(account.externalId);
    const edge = `${VIDEO_HOST}/${GRAPH_VERSION}/${pageId}/videos`;
    onProgress({ phase: 'uploading', percent: 0 });

    const start = await call(edge, { method: 'POST', signal, body: form({ access_token: token, upload_phase: 'start', file_size: String(size) }) });
    const session = start.upload_session_id;
    const videoId = start.video_id;
    if (!session) throw new PublishError('Facebook did not start the upload.', { code: 'REJECTED', retryable: true });
    let from = Number(start.start_offset);
    let to = Number(start.end_offset);
    const mime = mimeOf(post.videoPath);
    const chunkRequest = (offset, buf) => {
      const f = form({ access_token: token, upload_phase: 'transfer', upload_session_id: session, start_offset: String(offset) });
      f.append('video_file_chunk', new Blob([buf], { type: mime }), 'chunk');
      return { method: 'POST', signal, body: f };
    };
    let tries = 0;
    while (Number.isFinite(from) && Number.isFinite(to) && from < to) {
      const buf = await files.read(post.videoPath, from, to - from);
      let ans;
      try {
        ans = await call(edge, chunkRequest(from, buf));
      } catch (e) {
        // A dropped connection or a 5xx on one chunk: send the same range again, a few times.
        if (e && e.retryable && tries < CHUNK_TRIES) { tries += 1; await sleep(Math.min(30000, 1000 * 2 ** tries)); continue; }
        throw e;
      }
      tries = 0;
      from = Number(ans.start_offset);
      to = Number(ans.end_offset);
      onProgress({ phase: 'uploading', percent: Math.min(99, Math.floor((from / size) * 100)) });
    }

    onProgress({ phase: 'processing', percent: 100 });
    const warnings = [];
    const fin = { access_token: token, upload_phase: 'finish', upload_session_id: session, title: content.title.trim() || undefined, description: content.text || undefined };
    const finForm = form(fin);
    if (post.coverPath) {
      try {
        const cover = await files.read(post.coverPath, 0, await files.size(post.coverPath));
        finForm.append('thumb', new Blob([cover], { type: mimeOf(post.coverPath) }), 'cover');
      } catch (_) { warnings.push('COVER_UNREADABLE'); }
    }
    const done = await call(edge, { method: 'POST', signal, body: finForm });
    if (done && done.success === false) throw new PublishError('Facebook did not publish the video.', { code: 'REJECTED' });

    let permalink = null;
    if (videoId) {
      try {
        const r = await call(`${GRAPH_HOST}/${GRAPH_VERSION}/${encodeURIComponent(videoId)}?${new URLSearchParams({ fields: 'permalink_url', access_token: token }).toString()}`, { method: 'GET', signal });
        if (r.permalink_url) permalink = String(r.permalink_url).startsWith('http') ? r.permalink_url : `https://www.facebook.com${r.permalink_url}`;
      } catch (_) { warnings.push('PERMALINK_MISSING'); }
      if (!permalink) permalink = `https://www.facebook.com/watch/?v=${videoId}`;
    }
    return { externalId: String(videoId || session), permalink, warnings };
  }

  return { platform: 'facebook', publish };
}

module.exports = { createFacebookPublisher, graphError, GRAPH_VERSION, VIDEO_HOST };
