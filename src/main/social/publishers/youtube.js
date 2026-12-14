'use strict';
// YouTube publisher: resumable upload of the local file (videos.insert, uploadType=resumable), optional native
// schedule (status.publishAt, which needs privacyStatus private until then) and a custom thumbnail
// (thumbnails.set). Docs: developers.google.com/youtube/v3/guides/using_resumable_upload_protocol,
// /docs/videos/insert, /docs/thumbnails/set. Uploads go in 8 MiB chunks (a multiple of 256 KiB) so progress is
// real and a dropped connection resumes from the byte YouTube already has.
const { resolveContent, validateContent, OPTION_SCHEMAS } = require('../posts/rules');
const { PublishError, networkError, httpError, retryAfter } = require('./errors');
const { mimeOf, nodeFiles } = require('./files');

const INIT_URL = 'https://www.googleapis.com/upload/youtube/v3/videos';
const THUMB_URL = 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set';
const CHUNK = 8 * 1024 * 1024; // 32 x 256 KiB
const CHUNK_TRIES = 5;
// Native schedule only makes sense when the time is clearly ahead; closer than this, publish now.
const MIN_LEAD_MS = 2 * 60 * 1000;

async function readError(res) {
  try {
    const j = await res.json();
    const e = j && j.error;
    const first = e && Array.isArray(e.errors) && e.errors[0];
    return String((first && first.reason) || (e && e.status) || '');
  } catch (_) { return ''; }
}

function createYouTubePublisher({ fetch: fetchFn, files = nodeFiles, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  if (!fetchFn) throw new Error('createYouTubePublisher: fetch is required.');

  function buildBody(post, target, content) {
    const o = content.options || {};
    const body = {
      snippet: { title: content.title.trim(), description: content.caption, ...(content.tags.length ? { tags: content.tags } : {}) },
      status: { privacyStatus: content.privacy || OPTION_SCHEMAS.youtube.privacy.default, selfDeclaredMadeForKids: o.madeForKids === true }
    };
    const at = post.scheduledAt ? new Date(post.scheduledAt).getTime() : NaN;
    if (o.letYouTubePublish === true && Number.isFinite(at) && at - now() >= MIN_LEAD_MS) {
      body.status.privacyStatus = 'private'; // required by YouTube while publishAt is set
      body.status.publishAt = new Date(at).toISOString();
    }
    return body;
  }

  async function request(url, init, what) {
    let res;
    try { res = await fetchFn(url, init); } catch (_) { throw networkError(what); }
    return res;
  }

  async function startSession({ token, body, size, mime, signal }) {
    const url = `${INIT_URL}?uploadType=resumable&part=snippet,status`;
    const res = await request(url, {
      method: 'POST', signal,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(size), 'x-upload-content-type': mime },
      body: JSON.stringify(body)
    }, 'YouTube');
    if (res.status < 200 || res.status >= 300) throw httpError(res.status, { what: 'YouTube', reason: await readError(res), retryAfterMs: retryAfter(res) });
    const loc = res.headers && res.headers.get && res.headers.get('location');
    if (!loc) throw new PublishError('YouTube did not return an upload address.', { code: 'REJECTED', retryable: true });
    return loc;
  }

  // Asks where an interrupted upload stands. -> { done, json? } or { done:false, next } (next byte to send).
  async function queryOffset({ session, token, size, signal }) {
    const res = await request(session, { method: 'PUT', signal, headers: { authorization: `Bearer ${token}`, 'content-length': '0', 'content-range': `bytes */${size}` } }, 'YouTube');
    if (res.status === 200 || res.status === 201) return { done: true, json: await res.json().catch(() => ({})) };
    if (res.status === 308) {
      const range = res.headers.get('range');
      const m = range && /bytes=0-(\d+)/.exec(range);
      return { done: false, next: m ? Number(m[1]) + 1 : 0 };
    }
    if (res.status === 404) throw new PublishError('The YouTube upload session expired. Starting again.', { code: 'SESSION_EXPIRED', retryable: true });
    throw httpError(res.status, { what: 'YouTube', reason: await readError(res) });
  }

  async function uploadFile({ session, token, path, size, mime, signal, onProgress }) {
    let offset = 0;
    while (offset < size) {
      const end = Math.min(offset + CHUNK, size) - 1;
      const chunk = await files.read(path, offset, end - offset + 1);
      let tries = 0;
      for (;;) {
        let res = null;
        try {
          res = await fetchFn(session, {
            method: 'PUT', signal,
            headers: { authorization: `Bearer ${token}`, 'content-type': mime, 'content-length': String(chunk.length), 'content-range': `bytes ${offset}-${end}/${size}` },
            body: chunk
          });
        } catch (e) {
          if (signal && signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' });
          res = null;
        }
        if (res && (res.status === 200 || res.status === 201)) { onProgress({ phase: 'uploading', percent: 100 }); return res.json().catch(() => ({})); }
        if (res && res.status === 308) {
          const m = /bytes=0-(\d+)/.exec(res.headers.get('range') || '');
          offset = m ? Number(m[1]) + 1 : offset;
          onProgress({ phase: 'uploading', percent: Math.min(99, Math.floor((offset / size) * 100)) });
          break;
        }
        const transient = !res || [500, 502, 503, 504].includes(res.status);
        if (!transient) throw httpError(res.status, { what: 'YouTube', reason: await readError(res), retryAfterMs: retryAfter(res) });
        tries += 1;
        if (tries >= CHUNK_TRIES) throw res ? httpError(res.status, { what: 'YouTube' }) : networkError('YouTube');
        await sleep(Math.min(30000, 1000 * 2 ** tries));
        const st = await queryOffset({ session, token, size, signal });
        if (st.done) return st.json;
        if (st.next !== offset) { offset = st.next; break; } // re-slice from where YouTube is
      }
    }
    // All bytes went but no 200 came back (the last chunk's answer was lost): ask.
    const st = await queryOffset({ session, token, size, signal });
    if (st.done) return st.json;
    throw new PublishError('YouTube did not confirm the upload.', { code: 'SERVER', retryable: true });
  }

  async function setThumbnail({ token, videoId, coverPath, signal }) {
    const size = await files.size(coverPath);
    const data = await files.read(coverPath, 0, size);
    const res = await request(`${THUMB_URL}?videoId=${encodeURIComponent(videoId)}&uploadType=media`, {
      method: 'POST', signal, headers: { authorization: `Bearer ${token}`, 'content-type': mimeOf(coverPath), 'content-length': String(data.length) }, body: data
    }, 'YouTube');
    if (res.status < 200 || res.status >= 300) throw httpError(res.status, { what: 'YouTube', reason: await readError(res) });
  }

  async function publish(target, post, account, { onProgress = () => {}, signal, getAccessToken } = {}) {
    const content = resolveContent(post, target);
    const issues = validateContent('youtube', content, post);
    if (issues.length) throw new PublishError(`The post does not meet YouTube's rules (${issues.map((i) => i.code).join(', ')}).`, { code: 'VALIDATION' });
    let size;
    try { size = await files.size(post.videoPath); } catch (_) { throw new PublishError('The video file is missing or cannot be read.', { code: 'FILE_MISSING' }); }
    if (!size) throw new PublishError('The video file is empty.', { code: 'FILE_MISSING' });
    const token = await getAccessToken(account.id);
    const body = buildBody(post, target, content);
    const scheduledOnPlatform = Boolean(body.status.publishAt);
    const mime = mimeOf(post.videoPath);
    onProgress({ phase: 'uploading', percent: 0 });
    let json;
    for (let attempt = 0; ; attempt += 1) {
      const session = await startSession({ token, body, size, mime, signal });
      try {
        json = await uploadFile({ session, token, path: post.videoPath, size, mime, signal, onProgress });
        break;
      } catch (e) {
        if (e && e.code === 'SESSION_EXPIRED' && attempt < 1) continue;
        throw e;
      }
    }
    const videoId = json && json.id;
    if (!videoId) throw new PublishError('YouTube accepted the file but did not return a video id.', { code: 'SERVER', retryable: false });
    const warnings = [];
    if (post.coverPath) {
      onProgress({ phase: 'processing', percent: 100 });
      try { await setThumbnail({ token, videoId, coverPath: post.coverPath, signal }); } catch (e) { warnings.push(`THUMBNAIL_FAILED:${e.code || 'ERR'}`); }
    }
    return { externalId: String(videoId), permalink: `https://www.youtube.com/watch?v=${videoId}`, scheduledOnPlatform, warnings };
  }

  return { platform: 'youtube', publish };
}

module.exports = { createYouTubePublisher, CHUNK };
