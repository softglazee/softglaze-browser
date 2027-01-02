'use strict';
// SoftGlaze's own Google OAuth client for the Social Publisher YouTube connect, on its way into a build.
// Source: SG_GOOGLE_YT_CLIENT_ID / SG_GOOGLE_YT_CLIENT_SECRET (release secrets), else googleYoutubeClientId /
// googleYoutubeClientSecret in the tenant config. Without it every customer needs a Google client of their own.
// Google treats a desktop client's secret as non-confidential, but it is never printed or committed here.
const ID_RE = /^(\d{6,20})-[a-z0-9]+\.apps\.googleusercontent\.com$/;
const SECRET_RE = /^[\x21-\x7e]{10,256}$/;

// -> {} when nothing is set, else { googleYoutubeClientId, googleYoutubeClientSecret }. Throws on a half or bad pair.
// SG_GOOGLE_YT_PROJECT (optional): the project number Google verified; a client of another project is refused,
// because its users would see the "unverified app" screen.
function googleClient(cfg = {}, env = process.env) {
  const fromEnv = Boolean(String(env.SG_GOOGLE_YT_CLIENT_ID || '').trim() || String(env.SG_GOOGLE_YT_CLIENT_SECRET || '').trim());
  const id = String((fromEnv ? env.SG_GOOGLE_YT_CLIENT_ID : cfg.googleYoutubeClientId) || '').trim();
  const secret = String((fromEnv ? env.SG_GOOGLE_YT_CLIENT_SECRET : cfg.googleYoutubeClientSecret) || '').trim();
  if (!id && !secret) return {};
  if (!id || !secret) throw new Error(`YouTube key: the client ${id ? 'secret' : 'ID'} is missing. Set both values or none.`);
  const m = ID_RE.exec(id);
  if (!m) throw new Error('YouTube key: the client ID must look like 123456789-abc.apps.googleusercontent.com.');
  if (!SECRET_RE.test(secret) || secret === id) throw new Error('YouTube key: that is not a Google client secret.');
  const project = String(env.SG_GOOGLE_YT_PROJECT || '').trim();
  if (project && m[1] !== project) throw new Error(`YouTube key: the client belongs to project ${m[1]}, not to the verified project ${project}.`);
  return { googleYoutubeClientId: id, googleYoutubeClientSecret: secret };
}

// For the build log: says what was baked, never the secret.
function describeGoogleClient(c) {
  return c.googleYoutubeClientId ? `YouTube key: built in (project ${c.googleYoutubeClientId.split('-')[0]})` : 'YouTube key: NOT built in (customers need their own Google client)';
}

module.exports = { googleClient, describeGoogleClient };
