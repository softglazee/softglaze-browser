'use strict';
// The customer's own developer credentials (Social Publisher). Stored as one sealed JSON value in the
// settings table, so nothing is readable without the OS key (secretStore fails closed).
//   x      { clientId, port }          X native app = public client (PKCE), no secret. The customer registers
//                                      http://127.0.0.1:<port>/callback as the callback URL in their X app.
//   google { clientId, clientSecret? } the customer's own Google "Desktop app" OAuth client (optional; the
//                                      default is SoftGlaze's client from tenant config or SG_GOOGLE_YT_CLIENT_ID).
// The view returned to the page never carries a secret.
const { X } = require('./providers');

const SETTING_KEY = 'socialCredentials';
const ID_RE = /^[A-Za-z0-9._~-]{8,256}$/; // X client IDs are base64url-like, Google ones end in .apps.googleusercontent.com
const SECRET_RE = /^[\x21-\x7e]{4,256}$/;

function fail(msg, code = 'SOCIAL_BAD_CREDENTIALS') { return Object.assign(new Error(msg), { code }); }

function createCredentialStore({ settings, secretStore, defaultGoogle = () => ({ clientId: '', clientSecret: '' }) }) {
  async function load() {
    const sealed = await settings.read(SETTING_KEY, null);
    if (!sealed || typeof sealed !== 'string') return {};
    try {
      const plain = secretStore.open(sealed);
      const v = plain ? JSON.parse(plain) : {};
      return v && typeof v === 'object' ? v : {};
    } catch (_) { return {}; }
  }

  async function save(v) {
    await settings.write(SETTING_KEY, secretStore.seal(JSON.stringify(v)));
  }

  function xPort(v) { const n = Number(v && v.x && v.x.port); return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : X.defaultPort; }

  // For the page. The client ID is not a secret (it is in every authorize URL) but the secret never leaves main.
  async function view() {
    const v = await load();
    const dg = defaultGoogle() || {};
    const port = xPort(v);
    return {
      x: { clientId: (v.x && v.x.clientId) || '', port, redirectUri: `http://127.0.0.1:${port}${X.callbackPath}` },
      google: {
        clientId: (v.google && v.google.clientId) || '',
        hasSecret: Boolean(v.google && v.google.clientSecret),
        defaultAvailable: Boolean(dg.clientId)
      }
    };
  }

  // patch: { x?: { clientId, port? } | null, google?: { clientId, clientSecret? } | null }; null clears. An empty
  // clientId clears too. clientSecret: undefined keeps the stored one, '' removes it.
  async function set(patch) {
    const p = patch && typeof patch === 'object' ? patch : {};
    const cur = await load();
    const next = { ...cur };
    if ('x' in p) {
      const px = p.x;
      if (px === null || (px && String(px.clientId || '').trim() === '')) delete next.x;
      else {
        const clientId = String(px.clientId || '').trim();
        if (!ID_RE.test(clientId)) throw fail('That does not look like an X client ID. Copy it from your X developer app (Keys and tokens, OAuth 2.0 Client ID).');
        const port = px.port === undefined || px.port === '' || px.port === null ? X.defaultPort : Number(px.port);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) throw fail('The port must be a number from 1024 to 65535.');
        next.x = { clientId, port };
      }
    }
    if ('google' in p) {
      const pg = p.google;
      if (pg === null || (pg && String(pg.clientId || '').trim() === '')) delete next.google;
      else {
        const clientId = String(pg.clientId || '').trim();
        if (!ID_RE.test(clientId)) throw fail('That does not look like a Google OAuth client ID. It ends in .apps.googleusercontent.com.');
        let clientSecret = cur.google && cur.google.clientSecret ? cur.google.clientSecret : '';
        if (pg.clientSecret !== undefined) {
          const s = String(pg.clientSecret || '').trim();
          if (s && !SECRET_RE.test(s)) throw fail('That does not look like a Google client secret.');
          clientSecret = s;
        }
        next.google = { clientId, ...(clientSecret ? { clientSecret } : {}) };
      }
    }
    await save(next);
    return view();
  }

  // The credential a connect or a refresh uses for a platform. -> { ref, cred } or null when none is set.
  //   youtube: the customer's Google client, else SoftGlaze's default (ref 'softglaze').
  //   x: the customer's X client only (ref 'custom').
  async function resolve(platform) {
    const v = await load();
    if (platform === 'x') {
      if (!v.x || !v.x.clientId) return null;
      return { ref: 'custom', cred: { clientId: v.x.clientId }, port: xPort(v) };
    }
    if (platform === 'youtube') {
      if (v.google && v.google.clientId) return { ref: 'custom', cred: { clientId: v.google.clientId, clientSecret: v.google.clientSecret || '' } };
      const dg = defaultGoogle() || {};
      if (dg.clientId) return { ref: 'softglaze', cred: { clientId: dg.clientId, clientSecret: dg.clientSecret || '' } };
      return null;
    }
    return null;
  }

  // The credential an existing account was connected with (a refresh must use the same client).
  // ref 'softglaze' -> the default client only; 'custom' -> the customer's own only.
  async function resolveRef(platform, ref) {
    if (ref === 'softglaze') {
      if (platform !== 'youtube') return null;
      const dg = defaultGoogle() || {};
      return dg.clientId ? { ref, cred: { clientId: dg.clientId, clientSecret: dg.clientSecret || '' } } : null;
    }
    const r = await resolve(platform);
    return r && r.ref === 'custom' ? r : null;
  }

  return { view, set, resolve, resolveRef, SETTING_KEY };
}

module.exports = { createCredentialStore, SETTING_KEY };
