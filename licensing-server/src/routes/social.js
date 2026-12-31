'use strict';
// Social Publisher connect relay (docs/SOCIAL-CONNECT.md, src/social/relay.js). Instagram, TikTok and LinkedIn need an
// HTTPS redirect and a client secret that must not ship in the app, so the server runs the OAuth leg and hands the
// result to the app once. Tokens are never stored here beyond a single-use record of at most 5 minutes.
//   GET  /v1/social/platforms?tenantId=                       -> { instagram: { facebook, instagram }, facebook, tiktok, linkedin } (booleans: set up on the server)
//   Owner access: connect/start, connect/claim and refresh also take { ownerCert, machineHash } in place of tenantId/installId/
//   installSecret (403 owner_cert_invalid, 503 owner_tenant_not_configured); see docs/SOCIAL-CONNECT.md.
//   POST /v1/social/connect/start   { tenantId, installId, installSecret, platform, codeChallenge, appState, appRedirect, variant? }
//                                   -> { authUrl, state, variant }   403 addon_required, 503 platform_not_configured
//   GET  /v1/social/callback/:route (instagram | instagram-login | facebook | tiktok | linkedin)  the platform's redirect target (HTML/302)
//   POST /v1/social/connect/claim   { tenantId, installId, installSecret, handoff, codeVerifier } -> { platform, variant, accounts: [...] }, once
//   POST /v1/social/refresh         { tenantId, installId, installSecret, platform: tiktok | linkedin, refreshToken } -> { accessToken, refreshToken, expiresAt, ... }
const express = require('express');
const prisma = require('../db');
const asyncHandler = require('../middleware/asyncHandler');
const { installRequest } = require('./installRequest');
const { ownerContext } = require('../social/owner');
const relay = require('../social/relay');
const P = require('../social/platforms');
const { publicBaseUrl } = require('../env');

const router = express.Router();

// Who is asking: an install (tenantId + installId + installSecret) or, with `ownerCert` + `machineHash` in the body, the
// source owner's machine (src/social/owner.js: no install and no add-on needed). Sends the error itself and returns null.
async function requester(req, res) {
  const o = await ownerContext(prisma, req.body);
  if (o && o.error) { res.status(o.error.status).json({ error: o.error.error, message: o.error.message }); return null; }
  if (o) return o;
  return installRequest(req, res);
}

const PAGE = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:16px}main{max-width:420px}h1{font-size:20px;margin:0 0 8px}p{margin:0;opacity:.75}</style></head><body><main><h1>${title}</h1><p>${body}</p></main></body></html>`;
const SECURE = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" };

function sendError(res, e) {
  if (e && e.relayError) return res.status(e.status || 400).json({ error: e.relayError, message: e.message, ...(e.platform ? { platform: e.platform } : {}), ...(e.reason ? { reason: e.reason } : {}) });
  if (e instanceof P.RelayError) return res.status(e.status || 502).json({ error: e.code, message: e.message, ...(e.oauthError ? { oauthError: e.oauthError } : {}) });
  throw e;
}

router.get('/platforms', asyncHandler(async (req, res) => {
  const tenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId : '';
  // No tenantId = the owner build (it has none); the answer is booleans only, so nothing is exposed.
  const tenant = tenantId && tenantId.length <= 64 ? await prisma.tenant.findUnique({ where: { id: tenantId } }) : null;
  if (tenantId !== '' && (!tenant || tenant.status !== 'active')) return res.status(404).json({ error: 'unknown_tenant', message: 'Unknown tenant.' });
  res.set('Cache-Control', 'no-store').json(relay.availability());
}));

router.post('/connect/start', asyncHandler(async (req, res) => {
  const ctx = await requester(req, res);
  if (!ctx) return;
  try {
    const r = await relay.start(prisma, { tenant: ctx.tenant, install: ctx.install, owner: ctx.owner === true, body: req.body });
    res.set('Cache-Control', 'no-store').json({ authUrl: r.authUrl, state: r.state, platform: r.platform, variant: r.variant });
  } catch (e) { sendError(res, e); }
}));

router.get('/callback/:route', asyncHandler(async (req, res) => {
  const route = String(req.params.route || '');
  if (!P.ROUTE_KEYS.includes(route)) return res.status(404).set(SECURE).type('html').send(PAGE('Not found', 'This address is not used.'));
  const r = await relay.callback(prisma, { routeKey: route, query: req.query || {} });
  res.set(SECURE);
  if (r.redirect) return res.redirect(302, r.redirect);
  res.status(400).type('html').send(PAGE('This link has expired', 'Go back to SoftGlaze Browser and connect the account again.'));
}));

router.post('/connect/claim', asyncHandler(async (req, res) => {
  const ctx = await requester(req, res);
  if (!ctx) return;
  try {
    const r = await relay.claim(prisma, { tenant: ctx.tenant, install: ctx.install, owner: ctx.owner === true, body: req.body });
    res.set('Cache-Control', 'no-store').json(r);
  } catch (e) { sendError(res, e); }
}));

router.post('/refresh', asyncHandler(async (req, res) => {
  const ctx = await requester(req, res);
  if (!ctx) return;
  try {
    const r = await relay.refresh(prisma, { tenant: ctx.tenant, install: ctx.install, owner: ctx.owner === true, body: req.body });
    res.set('Cache-Control', 'no-store').json(r);
  } catch (e) { sendError(res, e); }
}));

// ---- Temporary video hosting (src/social/media.js) -------------------------------------------------------------------
//   POST   /v1/social/media        raw video body (video/mp4), Content-Length required   -> { id, url, size, expiresAt }
//   DELETE /v1/social/media/:id    -> { deleted }                      (only the install that uploaded it)
//   GET    /v1/social/media/:id    PUBLIC (the id is the secret), video/mp4, Range supported
// The raw body cannot carry the identity fields, so they travel as headers: X-SG-Tenant, X-SG-Install, X-SG-Secret, or for
// the owner X-SG-Owner-Cert (base64url JSON of the certificate) + X-SG-Machine. Same checks as the other routes.
const media = require('../social/media');

function identityBody(req) {
  const h = (n) => (typeof req.headers[n] === 'string' ? req.headers[n] : '');
  const cert = h('x-sg-owner-cert');
  if (cert) {
    let ownerCert = null;
    try { ownerCert = JSON.parse(Buffer.from(cert, 'base64url').toString('utf8')); } catch (_) { ownerCert = {}; }
    return { ownerCert, machineHash: h('x-sg-machine') };
  }
  return { tenantId: h('x-sg-tenant'), installId: h('x-sg-install'), installSecret: h('x-sg-secret') };
}

// -> { ownerKey } after the same authentication as /connect/claim (install or owner) and the add-on check, or null (answered).
async function mediaRequester(req, res) {
  req.body = identityBody(req);
  const o = await ownerContext(prisma, req.body);
  if (o && o.error) { res.status(o.error.status).json({ error: o.error.error, message: o.error.message }); return null; }
  const ctx = o || await installRequest(req, res);
  if (!ctx) return null;
  if (!ctx.owner) {
    try { await relay.requireAddon(prisma, ctx.tenant.id, ctx.install.id, Date.now()); } catch (e) { sendError(res, e); return null; }
  }
  return { ownerKey: `${ctx.tenant.id}:${ctx.install.id}` };
}
const mediaError = (res, e) => {
  if (e && e.mediaError) return res.status(e.status || 400).json({ error: e.mediaError, message: e.message });
  throw e;
};

router.post('/media', asyncHandler(async (req, res) => {
  const who = await mediaRequester(req, res);
  if (!who) { req.resume(); return; }
  const len = req.headers['content-length'] === undefined ? null : Number(req.headers['content-length']);
  try {
    const r = await media.save(req, { ownerKey: who.ownerKey, declaredLength: len });
    res.set('Cache-Control', 'no-store').status(201).json({ id: r.id, url: `${String(publicBaseUrl).replace(/\/+$/, '')}/v1/social/media/${r.id}`, size: r.size, expiresAt: r.expiresAt });
  } catch (e) { mediaError(res, e); }
}));

router.delete('/media/:id', asyncHandler(async (req, res) => {
  const who = await mediaRequester(req, res);
  if (!who) return;
  try { res.set('Cache-Control', 'no-store').json({ deleted: await media.remove(String(req.params.id || ''), who.ownerKey) }); } catch (e) { mediaError(res, e); }
}));

router.get('/media/:id', asyncHandler(async (req, res) => {
  const f = await media.open(String(req.params.id || ''));
  if (!f) return res.status(404).set('Cache-Control', 'no-store').json({ error: 'not_found', message: 'This file does not exist or has expired.' });
  const range = media.parseRange(req.headers.range, f.size);
  const base = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline; filename="video.mp4"' };
  if (range === 'invalid') return res.status(416).set({ ...base, 'Content-Range': `bytes */${f.size}` }).end();
  const [start, end, status] = range ? [range.start, range.end, 206] : [0, f.size - 1, 200];
  res.status(status).set({ ...base, 'Content-Length': String(end - start + 1), ...(range ? { 'Content-Range': `bytes ${start}-${end}/${f.size}` } : {}) });
  if (req.method === 'HEAD') return res.end();
  const stream = require('node:fs').createReadStream(f.path, { start, end });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}));

// Left-over files go after 24 hours; this also runs on every upload.
setInterval(() => { media.sweep().catch(() => {}); }, 15 * 60 * 1000).unref();

module.exports = router;
