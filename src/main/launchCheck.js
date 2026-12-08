'use strict';
// Contradictions a site can see the moment a profile opens, checked before launch so they can be
// fixed first. Only clear mismatches count; the full picture is the CAPTCHA score.

const { scoreProfile } = require('./captchaScore');
const { deviceGpuCoherence } = require('./fingerprintGenerator');
const { BROWSER_CORE, normalizeBrowserCore } = require('./importParser');
const { plausibleForDpr } = require('./hostDisplay');

function uaOsFamily(ua) {
  const s = String(ua || '');
  if (/Android/i.test(s)) return 'android';
  if (/iPhone|iPad|iPod/i.test(s)) return 'ios';
  if (/Windows NT/i.test(s)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(s)) return 'mac';
  if (/Linux|X11|CrOS/i.test(s)) return 'linux';
  return null;
}

function profileOsFamily(os) {
  const s = String(os || '').toLowerCase();
  if (/android/.test(s)) return 'android';
  if (/ios|iphone|ipad/.test(s)) return 'ios';
  if (/win/.test(s)) return 'windows';
  if (/mac|os ?x/.test(s)) return 'mac';
  if (/linux|ubuntu|debian|fedora|chrome ?os/.test(s)) return 'linux';
  return null;
}

// A phone screen is narrow and portrait; a desktop one is at least 1024x600.
function screenMismatch(profile) {
  if (!profile.resolutionType || profile.resolutionType === 'Real') return null;
  const w = Number.parseInt(profile.resolutionW, 10);
  const h = Number.parseInt(profile.resolutionH, 10);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  const mobile = profile.deviceClass === 'mobile' || profileOsFamily(profile.os) === 'android';
  if (mobile && (w > 1100 || w > h)) return { width: w, height: h, device: 'mobile' };
  if (!mobile && (w < 1024 || h < 600)) return { width: w, height: h, device: 'desktop' };
  return null;
}

// The engine cannot change devicePixelRatio, so the host's real ratio shows next to the profile's
// screen. A desktop screen whose size x that ratio is no physical panel that exists (1366x768 at ratio
// 2, a 4K screen at ratio 2 = 8K) reads as a masked browser. A warning only: the chosen size is kept.
function screenDprMismatch(profile, hostDpr) {
  const dpr = Number(hostDpr);
  if (!Number.isFinite(dpr) || dpr <= 0) return null;
  if (!profile.resolutionType || profile.resolutionType === 'Real') return null;
  if (profile.deviceClass === 'mobile' || profileOsFamily(profile.os) === 'android') return null;
  const w = Number.parseInt(profile.resolutionW, 10);
  const h = Number.parseInt(profile.resolutionH, 10);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  if (plausibleForDpr(w, h, dpr)) return null;
  return { width: w, height: h, dpr, physicalWidth: Math.round(w * dpr), physicalHeight: Math.round(h * dpr) };
}

// Chromium's SOCKS4 client resolves every hostname with the computer's own DNS, so sites would be
// looked up outside the proxy; the Chromium launch refuses it. Firefox sends DNS through SOCKS4
// (SOCKS4a) and launches normally. Shared by the pre-launch check and bulk proxy assignment.
function socks4DnsLeak({ proxyType, browserCore } = {}) {
  if (String(proxyType || '').toUpperCase() !== 'SOCKS4') return false;
  // Same engine choice as the launcher: only Firefox opens in Firefox, anything else in Chromium.
  return normalizeBrowserCore(browserCore) !== BROWSER_CORE.FIREFOX;
}

// Returns [{ key, severity: 'fail' | 'warn', params, fix }]; 'fail' issues are worth stopping for.
function preLaunchIssues(profile, ctx = {}) {
  const p = profile || {};
  const issues = [];

  // Checked first: this one cannot be launched past, the browser refuses it.
  if (p.proxy && socks4DnsLeak({ proxyType: p.proxy.type, browserCore: p.browserCore })) {
    issues.push({ key: 'socks4Dns', severity: 'fail', params: { proxy: p.proxy.name || `${p.proxy.host}:${p.proxy.port}` }, fix: null, blocking: true });
  }

  const ua = String(p.userAgent || '').trim();
  if (ua && ua !== 'Auto') {
    const claimed = uaOsFamily(ua);
    const os = profileOsFamily(p.os);
    if (claimed && os && claimed !== os) issues.push({ key: 'uaOs', severity: 'fail', params: { ua: claimed, os: p.os }, fix: null });
  }

  const gpu = deviceGpuCoherence({ deviceClass: p.deviceClass, os: p.os, webglRenderer: p.webglRenderer });
  if (gpu.status === 'fail') issues.push({ key: 'gpuOs', severity: 'fail', params: { os: p.os || '' }, fix: null });

  const screen = screenMismatch(p);
  if (screen) issues.push({ key: 'screen', severity: 'fail', params: screen, fix: null });

  // Skipped when screenMismatch already failed (a phone or a tiny desktop screen): one finding is enough.
  if (!screen && ctx.hostDpr != null) {
    const dprIssue = screenDprMismatch(p, ctx.hostDpr);
    if (dprIssue) issues.push({ key: 'screenDpr', severity: 'warn', params: dprIssue, fix: null });
  }

  const score = scoreProfile(p, ctx);
  const factor = (key) => score.factors.find((f) => f.key === key);
  const lang = factor('language');
  if (lang && lang.status === 'warn' && !lang.params.unverified) issues.push({ key: 'language', severity: 'fail', params: lang.params, fix: 'lang-auto' });
  const tz = factor('timezone');
  if (tz && tz.status === 'fail') issues.push({ key: 'timezone', severity: 'fail', params: {}, fix: 'tz-auto' });
  const webrtc = factor('webrtc');
  if (webrtc && webrtc.status === 'fail') issues.push({ key: 'webrtc', severity: 'fail', params: {}, fix: 'webrtc-safe' });
  const health = factor('proxyHealth');
  if (health && health.status === 'fail') issues.push({ key: 'proxyDead', severity: 'fail', params: {}, fix: 'swap-proxy' });

  return issues;
}

// ---- Live proxy check before launch ----
// The stored status only says how the proxy did at its last check; one that died since passes silently.
// So profiles with a proxy get a quick live check: identical proxies once, a few at a time, each
// bounded, and the whole round bounded too, so a bulk launch never waits long. A proxy whose check
// did not finish within the round is left out of the result (unknown, never a reason to stop a launch).
const LIVE_CONCURRENCY = 6;
const LIVE_PER_CHECK_MS = 8000;
const LIVE_TOTAL_MS = 10000;
const LIVE_SKIP_FRESH_MS = 60 * 1000; // checked a minute ago: no new check

function proxyKey(p) {
  return [String(p.type || '').toUpperCase(), p.host, p.port, p.username || '', p.password || ''].join('|');
}

// rows: profiles with .proxy. check(proxyRow) -> Promise<{ success, error }> (may throw).
// Returns Map(profileId -> { ok, error, timedOut?, result }) for the profiles that were decided.
async function liveProxyChecks(rows, check, opts = {}) {
  const concurrency = opts.concurrency || LIVE_CONCURRENCY;
  const perCheckMs = opts.perCheckMs || LIVE_PER_CHECK_MS;
  const totalMs = opts.totalMs || LIVE_TOTAL_MS;
  const now = opts.now || Date.now();
  const byKey = new Map(); // proxy key -> { proxy, profileIds, outcome }
  for (const r of rows || []) {
    const p = r && r.proxy;
    if (!p || !p.host || !p.port) continue;
    if (socks4DnsLeak({ proxyType: p.type, browserCore: r.browserCore })) continue; // refused anyway
    const at = p.lastCheckedAt ? new Date(p.lastCheckedAt).getTime() : 0;
    if (p.lastStatus === 'ok' && Number.isFinite(at) && now - at < LIVE_SKIP_FRESH_MS) continue;
    const key = proxyKey(p);
    if (!byKey.has(key)) byKey.set(key, { proxy: p, profileIds: [], outcome: null });
    byKey.get(key).profileIds.push(r.id);
  }
  const queue = [...byKey.values()];
  let stopped = false;
  const worker = async () => {
    while (!stopped && queue.length) {
      const item = queue.shift();
      let timer;
      const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ timedOut: true }), perCheckMs); });
      try {
        const result = await Promise.race([Promise.resolve().then(() => check(item.proxy)), timeout]);
        if (stopped) return;
        if (result && result.timedOut) item.outcome = { ok: false, error: 'Timed out', timedOut: true };
        else item.outcome = { ok: Boolean(result && result.success), error: String((result && result.error) || '').slice(0, 200), result };
      } catch (e) {
        if (!stopped) item.outcome = { ok: false, error: String((e && e.message) || e).slice(0, 200) };
      } finally { clearTimeout(timer); }
    }
  };
  let totalTimer;
  const cap = new Promise((resolve) => { totalTimer = setTimeout(() => { stopped = true; resolve(); }, totalMs); });
  await Promise.race([Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker)), cap]);
  clearTimeout(totalTimer);
  stopped = true;
  const out = new Map();
  for (const item of byKey.values()) {
    if (!item.outcome) continue;
    for (const id of item.profileIds) out.set(id, item.outcome);
  }
  return out;
}

// Folds a live outcome into a profile's issue list: a failure replaces the stale-status issue with
// 'proxyFailed' (with the error); a pass drops a stale 'proxyDead'; no outcome leaves the list as is.
function applyLiveProxy(issues, profile, outcome) {
  if (!outcome) return issues || [];
  const list = (issues || []).filter((i) => i.key !== 'proxyDead');
  if (!outcome.ok) {
    const p = (profile && profile.proxy) || {};
    list.push({ key: 'proxyFailed', severity: 'fail', fix: 'swap-proxy', params: { proxy: p.name || `${p.host}:${p.port}`, error: outcome.error || 'Failed' } });
  }
  return list;
}

module.exports = { liveProxyChecks, applyLiveProxy, LIVE_CONCURRENCY, LIVE_PER_CHECK_MS, LIVE_TOTAL_MS, preLaunchIssues, socks4DnsLeak, uaOsFamily, profileOsFamily, screenMismatch, screenDprMismatch };
