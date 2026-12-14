'use strict';
// X publisher: v2 chunked media upload (initialize, append, finalize, status) and POST /2/tweets.
// Docs: docs.x.com/x-api/media/quickstart/media-upload-chunked. INIT is JSON, APPEND is multipart
// (segment_index + media, up to 8 MB), FINALIZE has no body, STATUS is a GET with command=STATUS.
// The legacy command=INIT style on /2/media/upload is never used.
const { resolveContent, validateContent } = require('../posts/rules');
const { PublishError, networkError, httpError, retryAfter } = require('./errors');
const { mimeOf, nodeFiles } = require('./files');

const BASE = 'https://api.x.com';
const SEGMENT = 4 * 1024 * 1024;
const MAX_POLL_MS = 10 * 60 * 1000;

function createXPublisher({ fetch: fetchFn, files = nodeFiles, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  if (!fetchFn) throw new Error('createXPublisher: fetch is required.');

  async function call(url, init, { uncertainOnNetwork = false } = {}) {
    let res;
    try { res = await fetchFn(url, init); } catch (_) {
      if (uncertainOnNetwork) throw new PublishError('The connection dropped while sending the post. Check X before trying again so it is not posted twice.', { code: 'UNCERTAIN' });
      throw networkError('X');
    }
    if (res.status < 200 || res.status >= 300) {
      let reason = '';
      try { const j = await res.json(); reason = String(j.title || j.detail || j.error || '').slice(0, 80); } catch (_) { /* no body */ }
      throw httpError(res.status, { what: 'X', reason, retryAfterMs: retryAfter(res) });
    }
    let json = {};
    try { json = await res.json(); } catch (_) { json = {}; }
    return json && json.data !== undefined ? json.data : json;
  }

  async function uploadMedia({ token, path, size, mime, signal, onProgress }) {
    const auth = { authorization: `Bearer ${token}` };
    const init = await call(`${BASE}/2/media/upload/initialize`, {
      method: 'POST', signal, headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ media_type: mime, total_bytes: size, media_category: 'tweet_video' })
    });
    const id = init && init.id;
    if (!id) throw new PublishError('X did not start the media upload.', { code: 'REJECTED' });
    let index = 0;
    for (let offset = 0; offset < size; offset += SEGMENT, index += 1) {
      const buf = await files.read(path, offset, Math.min(SEGMENT, size - offset));
      const form = new FormData();
      form.append('segment_index', String(index));
      form.append('media', new Blob([buf], { type: mime }), 'chunk');
      await call(`${BASE}/2/media/upload/${encodeURIComponent(id)}/append`, { method: 'POST', signal, headers: auth, body: form });
      onProgress({ phase: 'uploading', percent: Math.min(99, Math.floor(((offset + buf.length) / size) * 100)) });
    }
    let fin = await call(`${BASE}/2/media/upload/${encodeURIComponent(id)}/finalize`, { method: 'POST', signal, headers: auth });
    const started = now();
    let info = fin && fin.processing_info;
    while (info && (info.state === 'pending' || info.state === 'in_progress')) {
      if (now() - started > MAX_POLL_MS) throw new PublishError('X is taking too long to process the video.', { code: 'PROCESSING_TIMEOUT', retryable: false });
      onProgress({ phase: 'processing', percent: 100 });
      await sleep(Math.min(30, Math.max(1, Number(info.check_after_secs) || 2)) * 1000);
      fin = await call(`${BASE}/2/media/upload?command=STATUS&media_id=${encodeURIComponent(id)}`, { method: 'GET', signal, headers: auth });
      info = fin && fin.processing_info;
    }
    if (info && info.state === 'failed') {
      throw new PublishError(`X could not process the video${info.error && info.error.message ? ` (${String(info.error.message).slice(0, 80)})` : ''}.`, { code: 'MEDIA_FAILED' });
    }
    return id;
  }

  async function publish(target, post, account, { onProgress = () => {}, signal, getAccessToken } = {}) {
    const content = resolveContent(post, target);
    const issues = validateContent('x', content, post);
    if (issues.length) throw new PublishError(`The post does not meet X's rules (${issues.map((i) => i.code).join(', ')}).`, { code: 'VALIDATION' });
    let size;
    try { size = await files.size(post.videoPath); } catch (_) { throw new PublishError('The video file is missing or cannot be read.', { code: 'FILE_MISSING' }); }
    if (!size) throw new PublishError('The video file is empty.', { code: 'FILE_MISSING' });
    const token = await getAccessToken(account.id);
    onProgress({ phase: 'uploading', percent: 0 });
    const mediaId = await uploadMedia({ token, path: post.videoPath, size, mime: mimeOf(post.videoPath), signal, onProgress });
    const data = await call(`${BASE}/2/tweets`, {
      method: 'POST', signal, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: content.text, media: { media_ids: [mediaId] } })
    }, { uncertainOnNetwork: true });
    if (!data || !data.id) throw new PublishError('X did not return the post id.', { code: 'UNCERTAIN' });
    const handle = account.handle ? String(account.handle).replace(/^@/, '') : null;
    return { externalId: String(data.id), permalink: handle ? `https://x.com/${handle}/status/${data.id}` : `https://x.com/i/status/${data.id}`, warnings: [] };
  }

  return { platform: 'x', publish };
}

module.exports = { createXPublisher, SEGMENT };
