'use strict';
// Edits to a post that is already published, where the platform's API allows it (checked 15 Dec 2026):
//   YouTube    videos.update (title, description, tags; needs scope youtube.force-ssl, which youtube.upload does not include) and
//              thumbnails.set (custom thumbnail; youtube.upload is enough). videos.update CLEARS description and tags that are
//              left out, so the current snippet is read first and sent back whole with the changes.
//   LinkedIn   Posts API partial update of `commentary` (POST /rest/posts/<urn>, X-RestLi-Method: PARTIAL_UPDATE, body
//              { patch: { $set: { commentary } } }, 204). The video itself cannot be replaced.
//   Instagram  The API cannot change a caption after publishing (only comment_enabled can be updated): not offered.
//   TikTok     No edit endpoint exists in the Content Posting or Display API: not offered.
//   X          Posts cannot be edited through the API: not offered.
//
// Deleting a published post from the platform:
//   YouTube    videos.delete (needs youtube.force-ssl or youtube, like the text edit).
//   LinkedIn   DELETE /rest/posts/<urn> (204).
//   X          DELETE /2/tweets/<id>.
//   Facebook   DELETE /<video-id> with the Page token.
//   Instagram  The API has no delete for posts: not offered.
//   TikTok     No delete endpoint exists: not offered.
// A 404 or 410 counts as done: the post is already gone from the platform.
const { validateContent, normalizeTags } = require('./rules');
const { PublishError, networkError, httpError, retryAfter } = require('../publishers/errors');
const { mimeOf, nodeFiles } = require('../publishers/files');
const { LINKEDIN_VERSION } = require('../publishers/linkedin');

const FORCE_SSL = 'https://www.googleapis.com/auth/youtube.force-ssl';
const UNSUPPORTED = { instagram: 'INSTAGRAM_NO_EDIT', tiktok: 'TIKTOK_NO_EDIT', x: 'X_NO_EDIT' };
const NO_DELETE = { instagram: 'INSTAGRAM_NO_DELETE', tiktok: 'TIKTOK_NO_DELETE' };
const FB_GRAPH = 'https://graph.facebook.com/v27.0';

// Can this target be deleted from the platform? -> { ok: true } | { ok: false, reason, reconnect? }
function deletable(platform, account) {
  if (platform === 'youtube') {
    const scopes = Array.isArray(account && account.scopes) ? account.scopes : [];
    return scopes.includes(FORCE_SSL) || scopes.includes('https://www.googleapis.com/auth/youtube') ? { ok: true } : { ok: false, reason: 'DELETE_NEEDS_RECONNECT', reconnect: true };
  }
  if (['linkedin', 'x', 'facebook'].includes(platform)) return { ok: true };
  return { ok: false, reason: NO_DELETE[platform] || 'NO_DELETE' };
}

// What can be changed for this target. -> { fields: ['title','caption','tags','cover'], reconnect?: true, reason?: code }
function capabilities(platform, account) {
  if (platform === 'youtube') {
    const scopes = Array.isArray(account && account.scopes) ? account.scopes : [];
    const canText = scopes.includes(FORCE_SSL) || scopes.includes('https://www.googleapis.com/auth/youtube');
    return canText ? { fields: ['title', 'caption', 'tags', 'cover'] } : { fields: ['cover'], reconnect: true };
  }
  if (platform === 'linkedin') return { fields: ['caption'] };
  return { fields: [], reason: UNSUPPORTED[platform] || 'NO_EDIT' };
}

async function readReason(res) {
  try { const j = await res.json(); const e = j && j.error; const first = e && Array.isArray(e.errors) && e.errors[0]; return String((first && first.reason) || (e && e.status) || (j && j.message) || ''); } catch (_) { return ''; }
}

function createEditor({ fetch: fetchFn, files = nodeFiles, linkedinVersion = LINKEDIN_VERSION } = {}) {
  if (!fetchFn) throw new Error('createEditor: fetch is required.');
  async function call(url, init, what) {
    let res;
    try { res = await fetchFn(url, init); } catch (_) { throw networkError(what); }
    if (res.status < 200 || res.status >= 300) throw httpError(res.status, { what, reason: await readReason(res), retryAfterMs: retryAfter(res) });
    return res;
  }

  async function editYouTube({ target, account, patch, post, token }) {
    const cap = capabilities('youtube', account);
    const wantsText = ['title', 'caption', 'tags'].some((k) => k in patch);
    const out = { updated: [] };
    if (wantsText) {
      if (!cap.fields.includes('title')) throw new PublishError('Editing the title, description or tags needs one more YouTube permission. Reconnect the account first.', { code: 'EDIT_NEEDS_RECONNECT', auth: false });
      const id = target.externalId;
      const cur = await (await call(`https://www.googleapis.com/youtube/v3/videos?${new URLSearchParams({ part: 'snippet', id }).toString()}`, { method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'application/json' } }, 'YouTube')).json();
      const item = Array.isArray(cur.items) ? cur.items[0] : null;
      if (!item || !item.snippet) throw new PublishError('YouTube no longer has this video.', { code: 'GONE' });
      const s = item.snippet;
      const next = {
        title: 'title' in patch ? String(patch.title) : s.title,
        description: 'caption' in patch ? String(patch.caption) : (s.description || ''),
        tags: 'tags' in patch ? normalizeTags(patch.tags) : (s.tags || [])
      };
      const issues = validateContent('youtube', { title: next.title, caption: next.description, tags: next.tags, privacy: 'private', options: {}, text: '' }, post);
      if (issues.length) throw new PublishError(`The change does not meet YouTube's rules (${issues.map((i) => i.code).join(', ')}).`, { code: 'VALIDATION' });
      await call('https://www.googleapis.com/youtube/v3/videos?part=snippet', {
        method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ id, snippet: { title: next.title.trim(), description: next.description, tags: next.tags, categoryId: s.categoryId, ...(s.defaultLanguage ? { defaultLanguage: s.defaultLanguage } : {}) } })
      }, 'YouTube');
      for (const k of ['title', 'caption', 'tags']) if (k in patch) out.updated.push(k);
    }
    if (patch.coverPath) {
      const size = await files.size(patch.coverPath).catch(() => 0);
      if (!size) throw new PublishError('The thumbnail file is missing or cannot be read.', { code: 'FILE_MISSING' });
      if (size > 2 * 1024 * 1024) throw new PublishError('YouTube thumbnails can be at most 2 MB.', { code: 'VALIDATION' });
      const data = await files.read(patch.coverPath, 0, size);
      await call(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(target.externalId)}&uploadType=media`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': mimeOf(patch.coverPath), 'content-length': String(data.length) }, body: data
      }, 'YouTube');
      out.updated.push('cover');
    }
    return out;
  }

  async function editLinkedIn({ target, patch, post, token }) {
    if (!('caption' in patch)) return { updated: [] };
    const text = String(patch.caption);
    const issues = validateContent('linkedin', { title: '', caption: text, tags: [], text, privacy: 'PUBLIC', options: {} }, post);
    if (issues.length) throw new PublishError(`The change does not meet LinkedIn's rules (${issues.map((i) => i.code).join(', ')}).`, { code: 'VALIDATION' });
    await call(`https://api.linkedin.com/rest/posts/${encodeURIComponent(target.externalId)}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'linkedin-version': linkedinVersion, 'x-restli-protocol-version': '2.0.0', 'x-restli-method': 'PARTIAL_UPDATE' },
      body: JSON.stringify({ patch: { $set: { commentary: text } } })
    }, 'LinkedIn');
    return { updated: ['caption'] };
  }

  // patch: { title?, caption?, tags?: string[], coverPath? }  -> { updated: [field] }. Throws PublishError.
  async function edit({ target, post, account, patch, getAccessToken }) {
    const cap = capabilities(target.platform, account);
    if (!cap.fields.length) throw new PublishError('This platform does not allow editing a post after it is published.', { code: cap.reason || 'NO_EDIT' });
    const clean = {};
    for (const k of ['title', 'caption', 'tags', 'coverPath']) if (patch && k in patch && patch[k] !== undefined) clean[k] = patch[k];
    for (const k of Object.keys(clean)) if (!cap.fields.includes(k === 'coverPath' ? 'cover' : k)) throw new PublishError(`This platform cannot change the ${k} after publishing.`, { code: 'FIELD_NOT_EDITABLE' });
    if (!target.externalId || String(target.externalId).startsWith('publish:')) throw new PublishError('This post has no public id yet.', { code: 'NO_EDIT' });
    const token = await getAccessToken(account.id);
    if (target.platform === 'youtube') return editYouTube({ target, account, patch: clean, post, token });
    return editLinkedIn({ target, account, patch: clean, post, token });
  }

  // Deletes the post on the platform. -> { deleted: true, alreadyGone?: true }. Throws PublishError.
  async function remove({ target, account, getAccessToken }) {
    const can = deletable(target.platform, account);
    if (!can.ok) throw new PublishError('This platform does not allow deleting a post through its API.', { code: can.reason });
    if (!target.externalId || String(target.externalId).startsWith('publish:')) throw new PublishError('This post has no public id yet.', { code: 'NO_DELETE' });
    const token = await getAccessToken(account.id);
    const id = String(target.externalId);
    let url; const headers = { authorization: `Bearer ${token}`, accept: 'application/json' }; let what;
    if (target.platform === 'youtube') { url = `https://www.googleapis.com/youtube/v3/videos?${new URLSearchParams({ id }).toString()}`; what = 'YouTube'; }
    else if (target.platform === 'linkedin') { url = `https://api.linkedin.com/rest/posts/${encodeURIComponent(id)}`; Object.assign(headers, { 'linkedin-version': linkedinVersion, 'x-restli-protocol-version': '2.0.0' }); what = 'LinkedIn'; }
    else if (target.platform === 'x') { url = `https://api.x.com/2/tweets/${encodeURIComponent(id)}`; what = 'X'; }
    else { url = `${FB_GRAPH}/${encodeURIComponent(id)}?${new URLSearchParams({ access_token: token }).toString()}`; delete headers.authorization; what = 'Facebook'; }
    let res;
    try { res = await fetchFn(url, { method: 'DELETE', headers }); } catch (_) { throw networkError(what); }
    if (res.status === 404 || res.status === 410) return { deleted: true, alreadyGone: true };
    if (res.status < 200 || res.status >= 300) throw httpError(res.status, { what, reason: await readReason(res), retryAfterMs: retryAfter(res) });
    return { deleted: true };
  }

  return { edit, remove, capabilities, deletable };
}

module.exports = { createEditor, capabilities, deletable, FORCE_SSL };
