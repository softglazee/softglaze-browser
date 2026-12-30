'use strict';
// Owner only: public TikTok videos through Zernio (api.zernio.com, API v2) while SoftGlaze's own TikTok app waits for the
// audit. TikTok lets an app that has not passed it post privately only (publishers/tiktok.js, TIKTOK_UNAUDITED); Zernio
// posts with its own approved TikTok Business app, where a video is always public. The person allows Zernio on TikTok's page
// once per account. Everything that is not a public video, and every account that is not switched on here, still goes
// straight to TikTok. Docs checked 31 Dec 2026: docs.zernio.com/guides/media-uploads, /platforms/tiktok/fields,
// /guides/connecting-accounts and the OpenAPI file zernio.com/openapi-v2.json.
//
// Saved sealed in the settings table: { key, links: { [our account id]: { id: Zernio account id, handle } } }.
const crypto = require('node:crypto');
const nodePath = require('node:path');
const { resolveContent, validateContent } = require('./posts/rules');
const { PublishError, networkError, retryAfter, redact } = require('./publishers/errors');
const { mimeOf, nodeFiles } = require('./publishers/files');

const BASE = 'https://api.zernio.com/v2';
const SETTING_KEY = 'socialPublicTikTok';
const KEY_RE = /^[\x21-\x7e]{16,256}$/;
const CONNECT_MS = 5 * 60 * 1000;
const POLL_MS = 5000;
const POST_MS = 10 * 60 * 1000;
const LINK_MS = 60 * 1000; // TikTok gives the public address a little after the video is published
const bare = (h) => String(h || '').trim().replace(/^@/, '').toLowerCase();

function fail(message, code = 'SOCIAL_PUBLIC_TIKTOK') { return Object.assign(new Error(message), { code }); }

function createPublicTikTok({ settings, secretStore, fetch: fetchFn, files = nodeFiles, openAuthUrl = null, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(), uuid = () => crypto.randomUUID() }) {
  let connecting = null; // { cancelled }

  async function load() {
    try {
      const sealed = await settings.read(SETTING_KEY, null);
      const v = sealed && typeof sealed === 'string' ? JSON.parse(secretStore.open(sealed) || '{}') : {};
      return { key: typeof v.key === 'string' ? v.key : '', links: v.links && typeof v.links === 'object' ? v.links : {} };
    } catch (_) { return { key: '', links: {} }; }
  }
  const save = (v) => settings.write(SETTING_KEY, v.key ? secretStore.seal(JSON.stringify(v)) : null);

  // -> the JSON answer. Throws PublishError; its messages never carry the key.
  async function call(key, method, path, body, { signal, idempotencyKey } = {}) {
    let res;
    try {
      res = await fetchFn(`${BASE}${path}`, {
        method, signal, redirect: 'error',
        headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}), ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
    } catch (_) {
      if (signal && signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' });
      throw networkError('Zernio');
    }
    let json = {};
    try { json = await res.json(); } catch (_) { json = {}; }
    if (res.status >= 200 && res.status < 300) return json || {};
    const err = (json && json.error && typeof json.error === 'object' ? json.error : json) || {};
    const code = String(err.code || '').slice(0, 80);
    const text = redact(err.message).split(key).join('[redacted]').slice(0, 200);
    const detail = { platform: 'tiktok', step: `zernio ${method} ${path.split('?')[0].replace(/[A-Za-z0-9_=-]{16,}/g, ':id')}`, httpStatus: res.status, apiCode: code || undefined, message: text || undefined };
    if (res.status === 401) throw new PublishError('Zernio refused the API key. Save a new key under People, Public TikTok videos.', { code: 'ZERNIO_KEY', status: 401, detail });
    if (res.status === 402) throw new PublishError(`Zernio needs a plan or a card for this${text ? `: ${text}` : '.'}`, { code: 'ZERNIO_PLAN', status: 402, detail });
    if (res.status === 429) throw new PublishError('Zernio says too many requests. Trying again later.', { code: 'RATE_LIMITED', retryable: true, status: 429, retryAfterMs: retryAfter(res), detail });
    if (res.status >= 500) throw new PublishError(`Zernio had a problem (${res.status}). Trying again later.`, { code: 'SERVER', retryable: true, status: res.status, detail });
    // Never `auth`: that would mark our own TikTok connection as broken, and it is not.
    if (/^account_(disconnected|reconnect_required|not_found)$/.test(code)) throw new PublishError('Zernio lost access to this TikTok account. Switch public videos on again under People.', { code: 'ZERNIO_RECONNECT', status: res.status, detail });
    throw new PublishError(`Zernio refused this${text ? `: ${text}` : ` (${res.status})`}`, { code: 'REJECTED', status: res.status, detail });
  }

  async function view() {
    const v = await load();
    return { hasKey: Boolean(v.key), links: Object.entries(v.links).map(([id, l]) => ({ accountId: Number(id), handle: l.handle || null })) };
  }

  // '' removes the key and every link. A new key is tried first. Links made with another key's workspace are dropped.
  async function setKey(raw) {
    const key = String(raw == null ? '' : raw).trim();
    if (!key) { await save({ key: '', links: {} }); return view(); }
    if (!KEY_RE.test(key)) throw fail('That does not look like a Zernio API key. Copy the whole key.');
    const list = await call(key, 'GET', '/accounts?platform=tiktok&limit=100');
    const ids = new Set((Array.isArray(list.data) ? list.data : []).map((a) => String(a.id)));
    const cur = await load();
    await save({ key, links: Object.fromEntries(Object.entries(cur.links).filter(([, l]) => ids.has(String(l.id)))) });
    return view();
  }

  // Opens TikTok's Allow page in the person's own profile and waits. `username` (from TikTok's creator info) makes sure
  // the same TikTok account is allowed: Zernio refuses another one, and the answer is checked here again.
  async function link({ accountId, profileId, username }) {
    const { key } = await load();
    if (!key) throw fail('Save your Zernio API key first.');
    const want = bare(username);
    if (!want) throw fail('TikTok did not say which account this is. Connect the TikTok account again, then try once more.');
    if (connecting) connecting.cancelled = true;
    const run = connecting = { cancelled: false };
    try {
      const find = async () => {
        const r = await call(key, 'GET', '/accounts?platform=tiktok&limit=100');
        return (Array.isArray(r.data) ? r.data : []).find((a) => bare(a.username) === want && a.isActive !== false && a.needsReconnection !== true) || null;
      };
      let acc = await find(); // allowed before, for example on Zernio's own page
      if (!acc) {
        const profiles = await call(key, 'GET', '/profiles?limit=1');
        const home = Array.isArray(profiles.data) && profiles.data[0];
        const c = await call(key, 'POST', '/connections', { platform: 'tiktok', expectedUsername: want, ...(home ? { profileId: home.id } : {}) }, { idempotencyKey: uuid() });
        let host = '';
        try { const u = new URL(c.authUrl); host = u.protocol === 'https:' ? u.hostname : ''; } catch (_) { host = ''; }
        if (!host || !/(^|\.)(tiktok|zernio)\.com$/.test(host)) throw fail('Zernio did not return a TikTok sign-in page.');
        await openAuthUrl({ url: c.authUrl, profileId });
        const until = now() + CONNECT_MS;
        for (;;) {
          await sleep(3000);
          if (run.cancelled) throw fail('Cancelled.', 'SOCIAL_CANCELLED');
          let s;
          try { s = await call(key, 'GET', `/connections/${encodeURIComponent(c.id)}`); } catch (e) { if (e.retryable && now() < until) continue; throw e; }
          if (s.status === 'connected') break;
          if (s.status === 'failed' || s.status === 'expired') {
            const why = s.error && (s.error.code || s.error.message) ? ` (${redact(s.error.message || s.error.code).slice(0, 160)})` : '';
            throw fail(`TikTok was not connected to Zernio${why}.`);
          }
          if (now() > until) throw fail('Nobody pressed Allow within 5 minutes. Try again.');
        }
        acc = await find();
        if (!acc) throw fail(`Another TikTok account was allowed. Sign in to @${want} in this profile, then try again.`);
      }
      const v = await load();
      v.links[String(accountId)] = { id: String(acc.id), handle: acc.username };
      await save(v);
      return view();
    } finally { if (connecting === run) connecting = null; }
  }
  function cancel() { if (connecting) connecting.cancelled = true; }

  // Stops using Zernio for this account. The account stays in the person's Zernio workspace, where they can remove it.
  async function unlink(accountId) {
    const v = await load();
    delete v.links[String(accountId)];
    await save(v);
    return view();
  }

  async function publish(target, post, account, saved, content, { onProgress = () => {}, signal } = {}) {
    const issues = validateContent('tiktok', content, post);
    if (issues.length) throw new PublishError(`The post does not meet TikTok's rules (${issues.map((i) => i.code).join(', ')}).`, { code: 'VALIDATION' });
    let size;
    try { size = await files.size(post.videoPath); } catch (_) { throw new PublishError('The video file is missing or cannot be read.', { code: 'FILE_MISSING' }); }
    if (!size) throw new PublishError('The video file is empty.', { code: 'FILE_MISSING' });
    const { key, zernioId } = saved;
    const o = content.options || {};
    const mime = mimeOf(post.videoPath);

    onProgress({ phase: 'uploading', percent: 0 });
    const up = await call(key, 'POST', '/media/uploads', { filename: `video${nodePath.extname(post.videoPath).toLowerCase() || '.mp4'}`, contentType: mime, size }, { signal, idempotencyKey: uuid() });
    if (!up.id || !/^https:\/\//.test(String(up.uploadUrl || ''))) throw new PublishError('Zernio did not return an upload address.', { code: 'SERVER', retryable: true });
    let put;
    try {
      put = await fetchFn(up.uploadUrl, { method: 'PUT', signal, headers: { 'content-type': mime, 'content-length': String(size) }, body: files.stream(post.videoPath), duplex: 'half' });
    } catch (_) {
      if (signal && signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' });
      throw networkError('Zernio');
    }
    if (put.status < 200 || put.status >= 300) throw new PublishError(`The video could not be uploaded (${put.status}).`, { code: 'SERVER', retryable: true, status: put.status });
    const done = await call(key, 'POST', `/media/uploads/${encodeURIComponent(up.id)}/complete`, null, { signal });
    const url = done.url || up.url;
    onProgress({ phase: 'processing', percent: 100 });

    const both = o.commercialContent === true && o.yourBrand === true && o.brandedContent === true;
    const body = {
      content: content.text, publishNow: true, mediaItems: [{ type: 'video', url }],
      platforms: [{
        platform: 'tiktok', accountId: zernioId,
        platformOptions: {
          privacyLevel: 'PUBLIC_TO_EVERYONE', allowComment: o.allowComment === true, allowDuet: o.allowDuet === true, allowStitch: o.allowStitch === true,
          // The composer shows the preview and has the music consent box; validateContent above refused a post without it.
          contentPreviewConfirmed: true, expressConsentGiven: true,
          ...(post.coverFrameMs != null ? { videoCoverTimestampMs: Math.max(0, Math.round(Number(post.coverFrameMs))) } : {}),
          ...(o.aiGenerated === true ? { videoMadeWithAi: true } : {}),
          ...(o.commercialContent === true ? { commercialContentType: o.brandedContent === true ? 'brand_content' : 'brand_organic' } : {}),
          ...(both ? { isBrandOrganicPost: true } : {})
        }
      }]
    };
    // One key for this whole attempt: when the answer is lost, asking again returns the same post instead of a second one.
    const postKey = uuid();
    let made = null;
    for (let i = 0; !made; i += 1) {
      try { made = await call(key, 'POST', '/posts', body, { signal, idempotencyKey: postKey }); } catch (e) {
        if (!['NETWORK', 'SERVER'].includes(e.code)) throw e;
        // Not retried by the scheduler: a new attempt has a new key, and the first one may have gone out.
        if (i >= 3) throw new PublishError('Zernio did not confirm the post. Look at the TikTok account before you try again: the video may already be there.', { code: 'ZERNIO_UNCONFIRMED', detail: e.detail });
        await sleep(2000 * 2 ** i);
      }
    }
    if (!made.id) throw new PublishError('Zernio did not confirm the post. Look at the TikTok account before you try again: the video may already be there.', { code: 'ZERNIO_UNCONFIRMED' });

    const started = now();
    let publishedAt = null;
    for (;;) {
      let p = null;
      try { p = await call(key, 'GET', `/posts/${encodeURIComponent(made.id)}`, null, { signal }); } catch (e) { if (!e.retryable) throw e; }
      const leg = p && Array.isArray(p.platforms) ? p.platforms.find((x) => x.platform === 'tiktok') : null;
      if (leg && (leg.status === 'failed' || leg.status === 'cancelled')) {
        const raw = leg.error && typeof leg.error === 'object' ? leg.error : { message: leg.error };
        const text = redact(raw.message).slice(0, 200);
        throw new PublishError(`TikTok did not publish the video${text ? `: ${text}` : '.'}`, { code: 'MEDIA_FAILED', detail: { platform: 'tiktok', step: 'zernio publish', apiCode: raw.code ? String(raw.code).slice(0, 80) : undefined, message: text || undefined } });
      }
      if (leg && leg.status === 'published') {
        if (publishedAt == null) publishedAt = now();
        const link = /^https:\/\/([a-z]+\.)?tiktok\.com\//.test(String(leg.platformPostUrl || '')) ? leg.platformPostUrl : null;
        if (link || leg.publicPostUnconfirmed === true || now() - publishedAt >= LINK_MS) {
          const id = /^\d{6,}$/.test(String(leg.platformPostId || '')) ? String(leg.platformPostId) : ((/\/video\/(\d+)/.exec(link || '') || [])[1] || null);
          return { externalId: id || `zernio:${made.id}`, permalink: link, warnings: link ? [] : ['NO_PUBLIC_ID'] };
        }
      }
      if (now() - started > POST_MS) throw new PublishError('TikTok is taking too long. Look at the TikTok account before you try again: the video may still appear.', { code: 'PROCESSING_TIMEOUT' });
      if (signal && signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' });
      await sleep(POLL_MS);
    }
  }

  // The TikTok publisher with this route in front: a public video on a switched-on account goes through Zernio.
  function wrap(direct, isAllowed = async () => true) {
    return {
      ...direct,
      async publish(target, post, account, ctx) {
        const v = await load();
        const l = v.key ? v.links[String(account.id)] : null;
        const content = l ? resolveContent(post, target) : null;
        if (!l || content.privacy !== 'PUBLIC_TO_EVERYONE' || !(await isAllowed())) return direct.publish(target, post, account, ctx);
        return publish(target, post, account, { key: v.key, zernioId: l.id }, content, ctx);
      }
    };
  }

  return { view, setKey, link, unlink, cancel, wrap };
}

module.exports = { createPublicTikTok, SETTING_KEY };
