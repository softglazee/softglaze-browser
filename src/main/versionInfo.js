'use strict';
// The Dashboard's "SoftGlaze version" card and Settings > About.
//
// On-demand "Check for updates": one GET of the website's release file (releaseNotice.js does the
// fetching, parsing and comparing; its safety rules are unchanged: fixed URL, GET only, nothing about
// the user or install in the request, size cap, strict parsing, https website links only). This only
// REPORTS the result; nothing is ever downloaded or installed from here. It works for every build,
// including the Store package and owner (base) builds. Manual checks are rate-limited.
//
// openLink: the renderer sends a fixed key, never a URL; main opens its own fixed link.

const releaseNotice = require('./releaseNotice');

const MANUAL_CHECK_GAP_MS = 30 * 1000;
// The Store product this package belongs to (storeProduct.js; baked per build, default = live listing).
const STORE_PRODUCT_ID = require('./storeProduct').storeProductId();
const SITE = 'https://browser.softglaze.com';

// Every link the card, the phone card and the quick links can open. Fixed here, opened by main.
const LINKS = Object.freeze({
  storeWeb: `https://apps.microsoft.com/detail/${STORE_PRODUCT_ID}`,
  storeApp: `ms-windows-store://pdp/?productid=${STORE_PRODUCT_ID}`,
  download: `${SITE}/download`,
  changelog: `${SITE}/changelog`,
  docs: `${SITE}/docs`,
  support: `${SITE}/support`,
  mobileHelp: `${SITE}/mobile-app`,
  googlePlay: 'https://play.google.com/store/apps/details?id=com.softglaze.mobile'
});

// 'store' | 'website' | 'owner' | 'dev'. Pure, for tests.
function detectChannel({ isPackaged, windowsStore, installChannel } = {}) {
  if (windowsStore === true || installChannel === 'store') return 'store';
  if (!isPackaged) return 'dev';
  if (installChannel === 'website') return 'website';
  return 'owner';
}

// Release file text + running version -> what the card shows. Never throws.
// status: 'latest' | 'update' | 'ahead' | 'unknown'. A newer release this Mac is too old for counts as 'latest'.
function evaluateRelease(text, currentVersion, system = releaseNotice.thisSystem()) {
  const release = releaseNotice.parseRelease(text);
  if (!release) return { status: 'unknown', latest: null, url: null, notes: null, releasedOn: null };
  const cmp = releaseNotice.compareVersions(release.version, currentVersion);
  if (cmp === null) return { status: 'unknown', latest: null, url: null, notes: null, releasedOn: null };
  if (cmp === 1 && !releaseNotice.canRun(release, system)) {
    return { status: 'latest', latest: currentVersion, url: null, notes: null, releasedOn: null };
  }
  return {
    status: cmp === 1 ? 'update' : cmp === 0 ? 'latest' : 'ahead',
    latest: release.version,
    url: release.url,
    notes: release.notes,
    releasedOn: release.releasedOn
  };
}

// One checker per app run. deps: { fetchText, currentVersion, now }.
function createChecker(deps) {
  const now = deps.now || Date.now;
  let last = null; // the last answer, replayed while rate-limited
  let lastAt = 0;
  let inFlight = null;
  return {
    async check() {
      const t = now();
      if (inFlight) return inFlight;
      if (last && t - lastAt < MANUAL_CHECK_GAP_MS) {
        return { ...last, rateLimited: true, retryInMs: MANUAL_CHECK_GAP_MS - (t - lastAt) };
      }
      inFlight = (async () => {
        let result;
        try {
          result = { ok: true, ...evaluateRelease(await deps.fetchText(), deps.currentVersion(), (deps.system || releaseNotice.thisSystem)()) };
          if (result.status === 'unknown') result.ok = false;
        } catch (e) {
          result = { ok: false, status: 'unknown', latest: null, url: null, notes: null, releasedOn: null };
        }
        result.current = deps.currentVersion();
        result.checkedAt = now();
        lastAt = result.checkedAt;
        last = result;
        return { ...result, rateLimited: false };
      })();
      try { return await inFlight; } finally { inFlight = null; }
    },
    last() { return last; }
  };
}

// Plain facts for the card and "Copy version info": no user data.
function buildInfo({ version, isPackaged, windowsStore, installChannel, platform, arch, versions }) {
  const v = versions || {};
  return {
    version,
    channel: detectChannel({ isPackaged, windowsStore, installChannel }),
    os: platform,
    arch,
    electron: v.electron || null,
    chrome: v.chrome || null,
    node: v.node || null,
    storeProductId: STORE_PRODUCT_ID
  };
}

// A key from LINKS -> opened through `open`; anything else is refused.
async function openLink(key, open) {
  if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(LINKS, key)) return { ok: false, error: 'Unknown link.' };
  try { await open(LINKS[key]); return { ok: true }; }
  catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
}

module.exports = { MANUAL_CHECK_GAP_MS, STORE_PRODUCT_ID, LINKS, detectChannel, evaluateRelease, createChecker, buildInfo, openLink };
