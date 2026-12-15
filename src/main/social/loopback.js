'use strict';
// One-shot OAuth redirect listener on 127.0.0.1 (RFC 8252 section 7.3) for the Social Publisher connect
// flows. Accepts only GET <path> that carries this flow's own `state`; anything else gets 404 or 400 and the
// listener keeps waiting, so a stray local request cannot end the flow. It closes after the answer, on
// close(), or after timeoutMs. The code is never written to any log.
//
// port 0 = a random free port (Google accepts any loopback port); a fixed port is for X, which matches the
// registered redirect URI exactly.
const loopbackAllow = require('../loopbackAllow');
const http = require('node:http');
const { sameState } = require('../oneClickAuth');

const PAGE = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:16px}main{max-width:420px}h1{font-size:20px;margin:0 0 8px}p{margin:0;opacity:.75}</style>
</head><body><main><h1>${title}</h1><p>${body}</p></main></body></html>`;
const DONE = PAGE('You can close this tab', 'Go back to SoftGlaze Browser. The account is being connected.');
const STOPPED = PAGE('Connection stopped', 'Go back to SoftGlaze Browser and try again.');

const CODE_RE = /^[\x21-\x7e]{1,2048}$/; // printable ASCII, no spaces

function send(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    'Referrer-Policy': 'no-referrer'
  });
  res.end(html);
}

// -> Promise<{ port, redirectUri, result: Promise<{ code } | { error }>, close() }>.
// `result` rejects with code 'SOCIAL_TIMEOUT' or 'SOCIAL_CANCELLED'. A busy fixed port rejects the start with
// code 'SOCIAL_PORT_BUSY'.
function startLoopback({ expectState, path = '/callback', port = 0, timeoutMs = 5 * 60000, host = '127.0.0.1' } = {}) {
  return new Promise((resolveStart, rejectStart) => {
    let settle;
    const result = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    result.catch(() => {});
    let done = false;
    let timer = null;
    const server = http.createServer((req, res) => {
      if (done || req.method !== 'GET') return send(res, 404, STOPPED);
      let url;
      try { url = new URL(req.url, `http://${host}`); } catch (_) { return send(res, 400, STOPPED); }
      if (url.pathname !== path) return send(res, 404, STOPPED);
      if (!sameState(url.searchParams.get('state') || '', expectState)) return send(res, 400, STOPPED);
      const err = url.searchParams.get('error');
      const code = url.searchParams.get('code') || '';
      if (!err && !CODE_RE.test(code)) return send(res, 400, STOPPED);
      done = true;
      send(res, 200, err ? STOPPED : DONE);
      finish();
      settle.resolve(err ? { error: String(err).slice(0, 64) } : { code });
    });
    let listenPort = 0;
    function finish() {
      if (timer) clearTimeout(timer);
      timer = null;
      if (listenPort) loopbackAllow.release(listenPort);
      server.close();
      if (typeof server.closeAllConnections === 'function') setImmediate(() => server.closeAllConnections());
    }
    server.on('error', (e) => {
      if (done) return;
      done = true;
      rejectStart(Object.assign(new Error(e && e.code === 'EADDRINUSE'
        ? `Port ${port} is in use. Close the program using it or choose another port in Developer keys.`
        : 'Could not start the local listener for the sign-in.'), { code: e && e.code === 'EADDRINUSE' ? 'SOCIAL_PORT_BUSY' : 'SOCIAL_LISTEN_FAILED' }));
    });
    server.listen(port, host, () => {
      const actual = server.address().port;
      listenPort = actual;
      loopbackAllow.allow(actual, path); // the profile's local-network block lets exactly this through
      timer = setTimeout(() => {
        if (done) return;
        done = true;
        finish();
        settle.reject(Object.assign(new Error('The connection took too long. Try again.'), { code: 'SOCIAL_TIMEOUT' }));
      }, timeoutMs);
      if (timer.unref) timer.unref();
      resolveStart({
        port: actual,
        redirectUri: `http://${host}:${actual}${path}`,
        result,
        close() {
          if (done) return;
          done = true;
          finish();
          settle.reject(Object.assign(new Error('The connection was cancelled.'), { code: 'SOCIAL_CANCELLED' }));
        }
      });
    });
  });
}

module.exports = { startLoopback };
