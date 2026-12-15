'use strict';
// Client of the connect service's temporary video hosting (licensing-server/src/social/media.js), used for Instagram
// accounts connected with Instagram Login, whose publishing API only takes a public video_url.
//   POST   /v1/social/media        raw video body with Content-Length            -> { id, url, size, expiresAt }
//   DELETE /v1/social/media/:id    after publishing (the server deletes it after 24 hours anyway)
// The identity travels in headers (the body is the video): X-SG-Tenant / X-SG-Install / X-SG-Secret, or for the owner build
// X-SG-Owner-Cert (base64url JSON) + X-SG-Machine. `who` is relayClient.who(): { fields, opts: { baseUrl }?, owner }.
const { PublishError, networkError } = require('./publishers/errors');
const { nodeFiles } = require('./publishers/files');

function identityHeaders(w) {
  const f = w.fields || {};
  if (f.ownerCert) return { 'x-sg-owner-cert': Buffer.from(JSON.stringify(f.ownerCert)).toString('base64url'), 'x-sg-machine': String(f.machineHash || '') };
  return { 'x-sg-tenant': String(f.tenantId || ''), 'x-sg-install': String(f.installId || ''), 'x-sg-secret': String(f.installSecret || '') };
}

function serverError(status, body) {
  const code = body && typeof body.error === 'string' ? body.error : '';
  if (code === 'addon_required') return new PublishError('Social Publisher is not active for this install.', { code: 'AUTH', auth: false, status });
  if (code === 'too_large') return new PublishError('The video is larger than the connect service accepts for Instagram.', { code: 'VALIDATION', status });
  if (code === 'unsupported_media') return new PublishError('Instagram needs an MP4 or MOV video.', { code: 'VALIDATION', status });
  if (code === 'too_many_files' || status === 429) return new PublishError('The connect service is holding other videos for this install. Trying again later.', { code: 'RATE_LIMITED', retryable: true, status });
  if (status >= 500) return new PublishError(`The connect service had a problem (${status}). Trying again later.`, { code: 'SERVER', retryable: true, status });
  return new PublishError(`The connect service refused the video${code ? ` (${code})` : ''} (${status}).`, { code: 'REJECTED', status });
}

// who: async () => { fields, opts?, owner }; baseUrl: () => 'https://api.example.com' (used unless who().opts.baseUrl is set).
function createMediaHost({ fetch: fetchFn, who, baseUrl, files = nodeFiles }) {
  if (!fetchFn || !who || !baseUrl) throw new Error('createMediaHost: missing dependency.');
  async function target(w) {
    const b = (w.opts && w.opts.baseUrl) || baseUrl();
    if (!b) throw new PublishError('The SoftGlaze connect service address is not set.', { code: 'NOT_CONNECTED_YET' });
    return String(b).replace(/\/+$/, '');
  }
  return {
    async upload({ filePath, size, signal, onProgress = () => {} }) {
      const w = await who();
      const base = await target(w);
      let res;
      try {
        res = await fetchFn(`${base}/v1/social/media`, {
          method: 'POST', signal, duplex: 'half',
          headers: { 'content-type': 'video/mp4', 'content-length': String(size), ...identityHeaders(w) },
          body: files.stream(filePath)
        });
      } catch (_) {
        if (signal && signal.aborted) throw new PublishError('Cancelled.', { code: 'CANCELLED' });
        throw networkError('the SoftGlaze connect service');
      }
      let body = {};
      try { body = await res.json(); } catch (_) { body = {}; }
      if (res.status !== 201 || typeof body.id !== 'string' || typeof body.url !== 'string' || !/^https:\/\//.test(body.url)) throw serverError(res.status, body);
      onProgress(100);
      return { id: body.id, url: body.url };
    },
    async remove(id) {
      const w = await who();
      const base = await target(w);
      try { await fetchFn(`${base}/v1/social/media/${encodeURIComponent(id)}`, { method: 'DELETE', headers: identityHeaders(w) }); } catch (_) { /* best effort */ }
    }
  };
}

module.exports = { createMediaHost, identityHeaders };
