'use strict';
// Rules for the app's own windows, kept free of Electron so they can be tested:
//   - where a window may go (only the app's own pages),
//   - who may call the main process (only the top page of the app itself),
//   - what a crash report must never hold (passwords, tokens).

const APP_ORIGIN = 'app://local';
const DEV_URL = 'http://127.0.0.1:5173';

// scheme://host[:port]. Not URL.origin: that is the text "null" for app:, file:, data: and every other
// non-web scheme, so comparing origins would treat all of them as the same place.
function originOf(url) {
  try {
    const u = new URL(String(url));
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch (_) { return null; }
}

function appOrigin({ isDev = false, devUrl } = {}) {
  return isDev ? originOf(devUrl || DEV_URL) : APP_ORIGIN;
}

function isAppUrl(url, opts) {
  const o = originOf(url);
  return o !== null && o === appOrigin(opts);
}

// An IPC call is answered only for the top frame of a page of the app. A frame inside the page, a page the
// window was somehow taken to, or a frame that is already gone gets nothing.
function isTrustedSender(event, opts) {
  const frame = event && event.senderFrame;
  if (!frame || frame.parent) return false;
  return isAppUrl(frame.url, opts);
}

// Removes logins and tokens from text that is written to a file on disk.
function redactSecrets(text) {
  return String(text == null ? '' : text)
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]*:[^\s/@]*@/gi, '$1[hidden]@')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [hidden]')
    .replace(/\b(sgai_|sg_|sk_live_|sk_test_|rk_live_|ghp_|xox[a-z]-)[A-Za-z0-9_-]{8,}/g, '$1[hidden]')
    .replace(/([?&](?:access_token|refresh_token|token|code|key|api_?key|password|secret|client_secret)=)[^&\s"']+/gi, '$1[hidden]')
    .replace(/("(?:password|passwd|secret|token|access_token|refresh_token|api_?key|authorization)"\s*:\s*")[^"]*"/gi, '$1[hidden]"');
}

module.exports = { APP_ORIGIN, originOf, appOrigin, isAppUrl, isTrustedSender, redactSecrets };
