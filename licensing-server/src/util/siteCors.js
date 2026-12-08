'use strict';
// CORS for the public website (SITE_BASE_URL, default https://browser.softglaze.com), the web app
// (WEB_APP_BASE_URL, default https://app.softglaze.com, whose Upgrade page shows the same exit survey) and a local
// dev server: the origin is echoed back, any other origin gets no CORS headers. Used by the checkout exit survey.
const SITE_BASE_URL = String(process.env.SITE_BASE_URL || 'https://browser.softglaze.com').replace(/\/+$/, '');
const SITE_ORIGIN = (() => { try { return new URL(SITE_BASE_URL).origin; } catch (_) { return 'https://browser.softglaze.com'; } })();
const WEB_APP_ORIGIN = (() => { try { return new URL(String(process.env.WEB_APP_BASE_URL || 'https://app.softglaze.com')).origin; } catch (_) { return 'https://app.softglaze.com'; } })();
const LOCAL_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;
const siteOriginAllowed = (o) => typeof o === 'string' && (o === SITE_ORIGIN || o === WEB_APP_ORIGIN || LOCAL_ORIGIN_RE.test(o));

function siteCors(req, res, methods) {
  const origin = req.get('origin');
  res.vary('Origin');
  if (!siteOriginAllowed(origin)) return false;
  res.set('Access-Control-Allow-Origin', origin);
  res.set('Access-Control-Allow-Methods', methods);
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  res.set('Access-Control-Max-Age', '600');
  return true;
}

module.exports = { siteCors, siteOriginAllowed, SITE_ORIGIN, WEB_APP_ORIGIN };
