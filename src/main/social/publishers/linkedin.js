'use strict';
// LinkedIn video post. Docs (checked 15 Dec 2026), learn.microsoft.com/linkedin/marketing/community-management/shares/:
//   videos-api   POST /rest/videos?action=initializeUpload { initializeUploadRequest: { owner, fileSizeBytes, uploadCaptions, uploadThumbnail } }
//                -> value: { video, uploadToken, uploadInstructions: [{ firstByte, lastByte, uploadUrl }] } (4 MB parts, first 0-4194303)
//                PUT each part's bytes to its uploadUrl (Content-Type application/octet-stream), keep the ETag response header
//                POST /rest/videos?action=finalizeUpload { finalizeUploadRequest: { video, uploadToken, uploadedPartIds: [etags in order] } }
//                GET /rest/videos/<urn> until status AVAILABLE (PROCESSING_FAILED ends it)
//   posts-api    POST /rest/posts { author, commentary, visibility, distribution, content: { media: { id, title } }, lifecycleState, ... }
//                -> 201, header x-restli-id = the post URN (urn:li:share:... or urn:li:ugcPost:...)
// Every call carries Linkedin-Version (YYYYMM) and X-Restli-Protocol-Version: 2.0.0. owner / author: urn:li:person:<id>, or
// urn:li:organization:<id> for a Company Page (the account's externalId is "org:<id>").
const { resolveContent, validateContent } = require('../posts/rules');
const { PublishError, networkError, retryAfter } = require('./errors');
const { nodeFiles } = require('./files');

const API = 'https://api.linkedin.com';
const LINKEDIN_VERSION = '202611';
const PART = 4 * 1024 * 1024;
const MAX_POLL_MS = 10 * 60 * 1000;
const POLL_EVERY_MS = 5000;
const PART_TRIES = 4;

const ownerUrn = (account) => (String(account.externalId).startsWith('org:') ? `urn:li:organization:${String(account.externalId).slice(4)}` : `urn:li:person:${account.externalId}`);

function liError(status, bodyText = '', retryAfterMs = null) {
  let msg = '';
  try { const j = JSON.parse(bodyText); msg = String(j.message || j.code || '').slice(0, 120); } catch (_) { msg = ''; }
  if (status === 401) return new PublishError('LinkedIn refused the saved sign-in. Connect the account again.', { code: 'AUTH', auth: true, status });
  if (status === 403) return new PublishError(`LinkedIn did not allow this${msg ? ` (${msg})` : ''}. Check the account's permissions and connect it again if needed.`, { code: 'FORBIDDEN', status, auth: /scope|permission|ACCESS_DENIED/i.test(msg) });
  if (status === 429) return new PublishError('LinkedIn says too many requests. Trying again later.', { code: 'RATE_LIMITED', retryable: true, status, retryAfterMs });
  if (status === 409 || status >= 500) return new PublishError(`LinkedIn had a problem (${status}). Trying again later.`, { code: 'SERVER', retryable: true, status });
  return new PublishError(`LinkedIn refused the post${msg ? ` (${msg})` : ''} (${status}).`, { code: 'REJECTED', status });
}

function createLinkedInPublisher({ fetch: fetchFn, files = nodeFiles, version = LINKEDIN_VERSION, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  if (!fetchFn) throw new Error('createLinkedInPublisher: fetch is required.');
  const headers = (token, extra = {}) => ({ authorization: `Bearer ${token}`, 'linkedin-version': version, 'x-restli-protocol-version': '2.0.0', ...extra });

  async function call(url, init, { uncertainOnNetwork = false } = {}) {
    let res;
    try { res = await fetchFn(url, init); } catch (_) {
      if (init && init.signal && init.signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' });
      if (uncertainOnNetwork) throw new PublishError('The connection dropped while posting. Check LinkedIn before trying again so it is not posted twice.', { code: 'UNCERTAIN' });
      throw networkError('LinkedIn');
    }
    if (res.status < 200 || res.status >= 300) { let text = ''; try { text = await res.text(); } catch (_) { text = ''; } throw liError(res.status, text, retryAfter(res)); }
    return res;
  }
  const json = async (res) => { try { return await res.json(); } catch (_) { return {}; } };

  async function uploadParts({ instructions, path, size, signal, onProgress }) {
    const ids = [];
    for (let i = 0; i < instructions.length; i += 1) {
      const ins = instructions[i];
      const first = Number(ins.firstByte); const last = Math.min(Number(ins.lastByte), size - 1);
      const buf = await files.read(path, first, last - first + 1);
      let tries = 0;
      for (;;) {
        let res = null;
        try { res = await fetchFn(ins.uploadUrl, { method: 'PUT', signal, headers: { 'content-type': 'application/octet-stream', 'content-length': String(buf.length) }, body: buf }); } catch (_) { if (signal && signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' }); }
        if (res && res.status >= 200 && res.status < 300) {
          const etag = res.headers && res.headers.get && res.headers.get('etag');
          if (!etag) throw new PublishError('LinkedIn did not return a part id for the upload.', { code: 'SERVER', retryable: true });
          ids.push(String(etag).replace(/^"|"$/g, ''));
          break;
        }
        if (res && res.status === 401) throw new PublishError('The LinkedIn upload address expired. Starting again.', { code: 'SESSION_EXPIRED', retryable: true, status: 401 });
        if (res && res.status < 500 && res.status !== 429) throw liError(res.status);
        tries += 1;
        if (tries >= PART_TRIES) throw res ? liError(res.status) : networkError('LinkedIn');
        await sleep(1000 * 2 ** tries);
      }
      onProgress({ phase: 'uploading', percent: Math.min(99, Math.floor(((last + 1) / size) * 100)) });
    }
    return ids;
  }

  async function publish(target, post, account, { onProgress = () => {}, signal, getAccessToken } = {}) {
    const content = resolveContent(post, target);
    const issues = validateContent('linkedin', content, post);
    if (issues.length) throw new PublishError(`The post does not meet LinkedIn's rules (${issues.map((i) => i.code).join(', ')}).`, { code: 'VALIDATION' });
    let size;
    try { size = await files.size(post.videoPath); } catch (_) { throw new PublishError('The video file is missing or cannot be read.', { code: 'FILE_MISSING' }); }
    if (!size) throw new PublishError('The video file is empty.', { code: 'FILE_MISSING' });
    if (size < 75 * 1024 || size > 500 * 1024 * 1024) throw new PublishError('LinkedIn accepts videos between 75 KB and 500 MB.', { code: 'VALIDATION' });
    const token = await getAccessToken(account.id);
    const owner = ownerUrn(account);
    onProgress({ phase: 'uploading', percent: 0 });

    let video; let uploadToken; let ids;
    for (let attempt = 0; ; attempt += 1) {
      const init = await json(await call(`${API}/rest/videos?action=initializeUpload`, {
        method: 'POST', signal, headers: headers(token, { 'content-type': 'application/json' }),
        body: JSON.stringify({ initializeUploadRequest: { owner, fileSizeBytes: size, uploadCaptions: false, uploadThumbnail: false } })
      }));
      const v = init && init.value;
      if (!v || !v.video || !Array.isArray(v.uploadInstructions) || !v.uploadInstructions.length) throw new PublishError('LinkedIn did not return an upload address.', { code: 'REJECTED', retryable: true });
      video = v.video; uploadToken = v.uploadToken || '';
      try { ids = await uploadParts({ instructions: v.uploadInstructions, path: post.videoPath, size, signal, onProgress }); break; } catch (e) { if (e && e.code === 'SESSION_EXPIRED' && attempt < 1) continue; throw e; }
    }
    await call(`${API}/rest/videos?action=finalizeUpload`, {
      method: 'POST', signal, headers: headers(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ finalizeUploadRequest: { video, uploadToken, uploadedPartIds: ids } })
    });

    onProgress({ phase: 'processing', percent: 100 });
    const started = now();
    for (;;) {
      const v = await json(await call(`${API}/rest/videos/${encodeURIComponent(video)}`, { method: 'GET', signal, headers: headers(token) }));
      if (v.status === 'AVAILABLE') break;
      if (v.status === 'PROCESSING_FAILED') throw new PublishError(`LinkedIn could not process the video${v.processingFailureReason ? ` (${String(v.processingFailureReason).slice(0, 80)})` : ''}.`, { code: 'MEDIA_FAILED' });
      if (now() - started > MAX_POLL_MS) throw new PublishError('LinkedIn is taking too long to process the video.', { code: 'PROCESSING_TIMEOUT' });
      if (signal && signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' });
      await sleep(POLL_EVERY_MS);
    }

    const mediaTitle = (content.title || '').trim().slice(0, 200);
    const res = await call(`${API}/rest/posts`, {
      method: 'POST', signal, headers: headers(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({
        author: owner, commentary: content.text, visibility: content.privacy === 'CONNECTIONS' && owner.startsWith('urn:li:person:') ? 'CONNECTIONS' : 'PUBLIC',
        distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
        content: { media: { id: video, ...(mediaTitle ? { title: mediaTitle } : {}) } },
        lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false
      })
    }, { uncertainOnNetwork: true });
    const urn = res.headers && res.headers.get && (res.headers.get('x-restli-id') || res.headers.get('x-linkedin-id'));
    if (!urn) throw new PublishError('LinkedIn did not return the post id. Check LinkedIn before trying again.', { code: 'UNCERTAIN' });
    return { externalId: String(urn), permalink: `https://www.linkedin.com/feed/update/${urn}/`, warnings: post.coverPath ? ['COVER_NOT_SUPPORTED'] : [] };
  }

  return { platform: 'linkedin', publish };
}

module.exports = { createLinkedInPublisher, ownerUrn, LINKEDIN_VERSION, PART };
