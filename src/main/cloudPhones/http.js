'use strict';
// The one way a provider adapter talks to the internet: its own https host only, no redirects, a time limit, a limit on calls
// a minute (GeeLark locks an account for two hours when 200 a minute are passed) and JSON answers of a sane size.
const { PhoneError } = require('./errors');

const TIMEOUT_MS = 20000;
const MAX_BYTES = 4 * 1024 * 1024;

function hostAllowed(url, hosts) {
  let u;
  try { u = new URL(String(url)); } catch (_) { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return false;
  const h = u.hostname.toLowerCase();
  return hosts.some((x) => h === x || (x.startsWith('.') && h.endsWith(x)));
}

function createHttp({ fetch: fetchFn, apiHost, now = () => Date.now(), perMinute = 60, timeoutMs = TIMEOUT_MS }) {
  const calls = [];
  return async function post(path, { headers, body }) {
    const url = `https://${apiHost}${path}`;
    if (!hostAllowed(url, [apiHost])) throw new PhoneError('PROVIDER', 'Address outside the provider.');
    const t = now();
    while (calls.length && t - calls[0] >= 60000) calls.shift();
    if (calls.length >= perMinute) throw new PhoneError('RATE', 'Too many requests in one minute.');
    calls.push(t);
    let res;
    try {
      res = await fetchFn(url, { method: 'POST', redirect: 'error', headers: { ...headers, 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new PhoneError(e && e.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK', 'The phone provider could not be reached.');
    }
    if (res.status === 429) throw new PhoneError('RATE', 'The provider says too many requests.', { status: 429 });
    let text = '';
    try { text = await res.text(); } catch (_) { text = ''; }
    let json = null;
    if (text.length <= MAX_BYTES) { try { json = JSON.parse(text); } catch (_) { json = null; } }
    if (!json || typeof json !== 'object') throw new PhoneError('PROVIDER', `Unexpected answer (${res.status}).`, { status: res.status });
    return { status: res.status, json };
  };
}

module.exports = { createHttp, hostAllowed };
