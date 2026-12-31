'use strict';
// One-click sign-in (app 1.0.26). The flow and the security checks are described in src/auth/flow.js.
//
// Browser leg (HTML pages, never JSON):
//   GET /auth/start?provider=github|google|apple|microsoft|facebook|linkedin&tenant=<tenantId>&app_redirect=softglaze://auth|http://127.0.0.1:<port>/auth
//       &code_challenge=<S256>&code_challenge_method=S256&state=<app state>[&auth_type=rerequest]  -> 302 to the provider
//       (auth_type=rerequest: Facebook asks again for the email permission the person declined)
//   GET /auth/callback/github|google|microsoft|facebook|linkedin?code&state  -> the app's redirect with ?code=<one-time code>&state=<app state>,
//       or ?error=cancelled|email_not_verified|email_missing|disposable_email|failed&state=<app state>
//       (email_missing: a Facebook account that shared no email and is not linked yet; the app offers
//       "Allow email access", Google or email).
//       POST /auth/callback/apple (form: code, state, user? or error, state): the same, because Apple posts its answer.
//       Both callbacks serve the phone and web clients (src/routes/mobileAuth.js, webAuth.js): their AuthState names the client
//       and the result goes to that client's redirect with a plain 302.
// App calls (JSON, install-authenticated like /v1/account: tenantId, installId, installSecret):
//   GET  /auth/providers?tenantId=..                       -> { providers: ['google', 'apple', 'microsoft', 'facebook', 'linkedin', 'github'], email: true }
//        (only the providers whose keys are set on the server)
//   POST /auth/exchange { code, codeVerifier, expectCustomerId? } -> the sign-in (below), or 400 invalid_grant,
//        403 email_not_verified, 409 account_mismatch
//   POST /auth/email/start { email, lang?, name?, consentMarketing? }  -> as POST /v1/account/verify/start
//   POST /auth/email/verify { email, code, expectCustomerId? }        -> the sign-in, or the verify/check errors,
//        409 account_mismatch
//   POST /auth/me { session }                -> { signedIn, provider, customer, methods, licence } | 401 session_invalid
//   POST /auth/profile { session, useCase, useCaseOther? }             -> { ok, saved }
//   POST /auth/licence/move { session, move: true }                    -> { ok, moved, remaining } | 404 no_licence,
//        429 move_limit { retryAt }, 409 move_conflict
//   POST /auth/logout { session }            -> { ok: true } always
// Meta's Data Deletion Request Callback (src/auth/facebookDeletion.js, docs/FACEBOOK-SIGNIN.md):
//   POST /auth/facebook/data-deletion (form: signed_request) -> { url, confirmation_code } | 400 | 503
//   GET  /auth/facebook/deletion-status?code=..             -> HTML status page
// A sign-in answers { ok, session, provider, isNew, linked, customer: { id, email, name, useCase }, methods,
// licence: { state: here | elsewhere | store | none, tier?, until?, movesLeft? } }. The session token is shown
// once; only its SHA-256 is stored.
const express = require('express');
const prisma = require('../db');
const asyncHandler = require('../middleware/asyncHandler');
const { installRequest } = require('./installRequest');
const { startVerification } = require('../account/verify');
const { getProvider, availableProviders } = require('../auth/providers');
const flow = require('../auth/flow');
const accounts = require('../auth/accounts');
const facebookDeletion = require('../auth/facebookDeletion');
const { sendPage, readCookies, ipHashOf, setNonceCookie, nonceCookieOptions, redirectTo, PAGE_CSP } = require('./authHttp');

const router = express.Router();

// Meta posts the signed request as a form (application/x-www-form-urlencoded); JSON is accepted too.
router.post('/facebook/data-deletion', express.urlencoded({ extended: false, limit: '16kb' }), asyncHandler(async (req, res) => {
  const r = await facebookDeletion.handleDeletionRequest(prisma, req.body || {});
  res.set('Cache-Control', 'no-store').status(r.status).json(r.body);
}));

router.get('/facebook/deletion-status', (req, res) => {
  const { status, html } = facebookDeletion.statusPage(typeof req.query.code === 'string' ? req.query.code : '');
  res.status(status)
    .set('Content-Type', 'text/html; charset=utf-8')
    .set('Cache-Control', 'no-store')
    .set('Content-Security-Policy', PAGE_CSP)
    .set('X-Content-Type-Options', 'nosniff')
    .set('Referrer-Policy', 'no-referrer')
    .send(html);
});

router.get('/providers', asyncHandler(async (req, res) => {
  const tenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId : '';
  const tenant = tenantId ? await prisma.tenant.findUnique({ where: { id: tenantId } }) : null;
  if (!tenant || tenant.status !== 'active') return res.status(404).json({ error: 'unknown_tenant', message: 'Unknown tenant.' });
  res.set('Cache-Control', 'no-store').json({ providers: availableProviders(), email: true });
}));

router.get('/start', asyncHandler(async (req, res) => {
  const r = await flow.startSignIn(prisma, req.query, { ipHash: ipHashOf(req) });
  if (!r.ok) {
    const key = r.error === 'provider_unavailable' ? 'unavailable' : r.error === 'rate_limited' ? 'rate_limited' : 'invalid';
    return sendPage(res, r.status, key);
  }
  setNonceCookie(res, r.cookie);
  redirectTo(res, r.location);
}));

async function callback(req, res, input) {
  const r = await flow.finishCallback(prisma, req.params.provider, input, readCookies(req));
  if (r.kind === 'page') return sendPage(res, r.status, r.page);
  // The used nonce cookie is cleared either way.
  for (const name of Object.keys(readCookies(req))) res.clearCookie(name, nonceCookieOptions(getProvider(req.params.provider).crossSitePost === true));
  // A loopback listener, the phone's auth session (ASWebAuthenticationSession / Custom Tabs, which catch the
  // redirect to its scheme) and the web app take a plain redirect; the desktop protocol gets a page with a
  // button too, because the browser may ask before opening the app.
  if (r.redirectKind === 'loopback' || r.redirectKind === 'client') return redirectTo(res, r.url);
  return sendPage(res, 200, r.outcome === 'signed_in' ? 'signed_in' : r.outcome, r.url);
}

// Each provider answers in one way only: a redirect (GET), or Apple's form (POST).
router.get('/callback/:provider', asyncHandler(async (req, res) => {
  const p = getProvider(req.params.provider);
  if (!p || p.crossSitePost) return sendPage(res, 404, 'invalid');
  return callback(req, res, req.query);
}));
router.post('/callback/:provider', express.urlencoded({ extended: false, limit: '16kb' }), asyncHandler(async (req, res) => {
  const p = getProvider(req.params.provider);
  if (!p || !p.crossSitePost) return sendPage(res, 404, 'invalid');
  return callback(req, res, req.body || {});
}));

// The JSON routes below authenticate the install first (tenantId, installId, installSecret).
async function withInstall(req, res, fn) {
  const ctx = await installRequest(req, res);
  if (!ctx) return;
  res.set('Cache-Control', 'no-store');
  const { status, body } = await fn(ctx, req.body || {});
  if (body && body.retryAfterSec) res.set('Retry-After', String(body.retryAfterSec));
  res.status(status).json(body);
}

router.post('/exchange', asyncHandler(async (req, res) => withInstall(req, res, (ctx, b) => flow.exchangeCode(prisma, ctx.tenant, ctx.install, b, { ipHash: ctx.ipHash, settings: ctx.settings }))));

router.post('/email/start', asyncHandler(async (req, res) => withInstall(req, res, (ctx, b) => startVerification(prisma, ctx.tenant, ctx.install, {
  email: b.email, name: b.name, lang: b.lang, country: b.country, consentMarketing: b.consentMarketing === true
}, { ipHash: ctx.ipHash, settings: ctx.settings }))));

router.post('/email/verify', asyncHandler(async (req, res) => withInstall(req, res, (ctx, b) => flow.emailSignIn(prisma, ctx.tenant, ctx.install, b, { ipHash: ctx.ipHash, settings: ctx.settings }))));

router.post('/me', asyncHandler(async (req, res) => withInstall(req, res, (ctx, b) => accounts.sessionInfo(prisma, ctx.tenant, ctx.install, b.session))));

router.post('/profile', asyncHandler(async (req, res) => withInstall(req, res, (ctx, b) => accounts.saveProfile(prisma, ctx.tenant, ctx.install, b.session, { useCase: b.useCase, useCaseOther: b.useCaseOther }))));

router.post('/licence/move', asyncHandler(async (req, res) => withInstall(req, res, (ctx, b) => accounts.moveLicence(prisma, ctx.tenant, ctx.install, b.session, { move: b.move, settings: ctx.settings }))));

router.post('/logout', asyncHandler(async (req, res) => withInstall(req, res, (ctx, b) => accounts.logout(prisma, ctx.tenant, ctx.install, b.session))));

module.exports = router;
