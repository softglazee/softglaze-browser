'use strict';
// Local video and cover previews for the composer. The page is served from app://, which may not read file://, so
// picked files are served through sgmedia://local/<token>. A token exists only for a path that the person picked
// in a file dialog (or typed) and that has a video or image extension; Range requests work, so <video> can seek.
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { VIDEO_EXT, IMAGE_EXT } = require('./posts/rules');

const SCHEME = 'sgmedia';
const MAX_TOKENS = 500;

function createMediaTokens() {
  const byToken = new Map();
  const byPath = new Map();
  return {
    // -> token, or null for a path that is not a video or image file name.
    tokenFor(p) {
      const full = path.resolve(String(p || ''));
      const ext = path.extname(full).toLowerCase();
      if (!VIDEO_EXT.includes(ext) && !IMAGE_EXT.includes(ext)) return null;
      if (byPath.has(full)) return byPath.get(full);
      if (byToken.size >= MAX_TOKENS) { const first = byToken.keys().next().value; byPath.delete(byToken.get(first)); byToken.delete(first); }
      const token = crypto.randomBytes(12).toString('hex');
      byToken.set(token, full);
      byPath.set(full, token);
      return token;
    },
    pathFor(token) { return byToken.get(String(token)) || null; },
    urlFor(p) { const t = this.tokenFor(p); return t ? `${SCHEME}://local/${t}` : null; }
  };
}

// Called once after app ready. `protocol` and `net` are Electron's.
function registerMediaProtocol({ protocol, net }, tokens) {
  protocol.handle(SCHEME, async (request) => {
    try {
      const token = new URL(request.url).pathname.replace(/^\/+/, '');
      const file = tokens.pathFor(token);
      if (!file) return new Response('Not found', { status: 404 });
      return await net.fetch(pathToFileURL(file).toString(), { headers: request.headers });
    } catch (_) {
      return new Response('Not found', { status: 404 });
    }
  });
}

module.exports = { SCHEME, createMediaTokens, registerMediaProtocol };
