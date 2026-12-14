'use strict';
// Errors a publisher throws. The scheduler reads three fields: `retryable` (network, 429, 5xx: try again later
// with backoff), `auth` (the grant is dead: mark the account needs_reconnect, never retry) and `code` (a stable
// key the page translates). Messages are plain English for the log; they never carry a token.
class PublishError extends Error {
  constructor(message, { code = 'PUBLISH_FAILED', retryable = false, auth = false, status = null, retryAfterMs = null } = {}) {
    super(message);
    this.name = 'PublishError';
    this.code = code;
    this.retryable = retryable;
    this.auth = auth;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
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

module.exports = { PublishError, networkError, httpError, retryAfter };
