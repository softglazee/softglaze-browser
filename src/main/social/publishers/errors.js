'use strict';
// Errors a publisher throws. The scheduler reads three fields: `retryable` (network, 429, 5xx: try again later
// with backoff), `auth` (the grant is dead: mark the account needs_reconnect, never retry) and `code` (a stable
// key the page translates). Messages are plain English for the log; they never carry a token.
class PublishError extends Error {
  constructor(message, { code = 'PUBLISH_FAILED', retryable = false, auth = false, status = null, retryAfterMs = null, detail = null } = {}) {
    super(message);
    this.name = 'PublishError';
    this.code = code;
    this.retryable = retryable;
    this.auth = auth;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    // The platform's own error fields (see graphDetail), kept on the post record and in the log. Never holds a token.
    this.detail = detail;
  }
}

// Removes anything that looks like an access token or secret from text that is stored or logged.
function redact(value) {
  return String(value == null ? '' : value)
    .replace(/((?:access_token|client_secret|app_secret|refresh_token|appsecret_proof|token)["']?\s*[=:]\s*["']?)[^\s"'&,}]+/gi, '$1[redacted]')
    .replace(/\b(Bearer|OAuth)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 [redacted]')
    .replace(/\bEA[A-Za-z0-9]{20,}\b|\bIG[A-Za-z0-9]{30,}\b/g, '[redacted]');
}
const clip = (v, n) => { const s = redact(v).trim(); return s ? s.slice(0, n) : null; };

// The Graph API error object, flattened. `step`: container_create | upload | status_poll | media_publish | permalink | quota.
// `extra` carries the container's status_code / status when the poll ended in ERROR.
function graphDetail({ platform = 'instagram', step = null, httpStatus = null, error = {}, extra = {} } = {}) {
  const e = error && typeof error === 'object' ? error : {};
  const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const out = {
    platform, step, httpStatus: num(httpStatus), code: num(e.code), subcode: num(e.error_subcode), type: clip(e.type, 60),
    message: clip(e.message, 500), userTitle: clip(e.error_user_title, 200), userMessage: clip(e.error_user_msg, 500),
    fbtraceId: clip(e.fbtrace_id, 60), containerStatusCode: clip(extra.statusCode, 40), containerStatus: clip(extra.status, 500)
  };
  for (const k of Object.keys(out)) if (out[k] == null) delete out[k];
  return out;
}

// What is stored on the target (a JSON string) and written to the log.
function detailJson(detail) {
  if (!detail || typeof detail !== 'object') return null;
  try { return JSON.stringify(detail).slice(0, 3000); } catch (_) { return null; }
}

function networkError(what) {
  return new PublishError(`Could not reach ${what}. Check the internet connection.`, { code: 'NETWORK', retryable: true });
}

// Map an HTTP failure to a PublishError. `reason` = the platform's own error reason string when it gave one.
function httpError(status, { what = 'the platform', reason = '', retryAfterMs = null } = {}) {
  const r = String(reason || '').slice(0, 80);
  if (status === 401) return new PublishError(`${what} refused the saved sign-in. Connect the account again.`, { code: 'AUTH', auth: true, status });
  if (status === 429) return new PublishError(`${what} says too many requests. Trying again later.`, { code: 'RATE_LIMITED', retryable: true, status, retryAfterMs });
  if (status >= 500) return new PublishError(`${what} had a problem (${status}). Trying again later.`, { code: 'SERVER', retryable: true, status });
  if (status === 403 && /quota|limitexceeded|dailylimit/i.test(r)) return new PublishError(`${what} daily limit is used up${r ? ` (${r})` : ''}. Try again tomorrow.`, { code: 'QUOTA_EXCEEDED', status });
  if (status === 403) return new PublishError(`${what} did not allow this${r ? ` (${r})` : ''}. Check the account's permissions and connect it again if needed.`, { code: 'FORBIDDEN', status, auth: /insufficient|scope|forbidden_scope/i.test(r) });
  return new PublishError(`${what} refused the post${r ? ` (${r})` : ''} (${status}).`, { code: 'REJECTED', status });
}

function retryAfter(res) {
  try {
    const v = res.headers && res.headers.get && res.headers.get('retry-after');
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.min(n, 3600) * 1000 : null;
  } catch (_) { return null; }
}

module.exports = { PublishError, networkError, httpError, retryAfter, redact, graphDetail, detailJson };
