'use strict';
const loopbackAllow = require('./loopbackAllow');
const fs = require('node:fs/promises');
const fsSync = require('node:fs'); // sync API for PID tracking
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const { generateMediaDevices, buildBrandIdentity } = require('./fingerprintGenerator');
const { doNotTrackFlag, dntPrefToWrite } = require('./doNotTrack');
const { resolveSearchEngine, rewriteChromeOmniboxSearch, templateUrlData, noSearchRescueUrl, sameEngineData } = require('./searchEngines');
const { setProtectedPref } = require('./chromiumSecurePrefs');
const profileOptions = require('./profileOptions');
const { applyBrandWindowIcon } = require('./windowIcon');
const { renderStartPage, hostedStartUrl, profileSummary, HOSTED_START_URL } = require('./startPage');
const platform = require('./platform');
const { NO_RELAUNCH_ARG, launchChrome, describeLaunchError } = require('./launchEndpoint');
const windowLayout = require('./windowLayout');
const hostDisplay = require('./hostDisplay');
// Shared with browserDownloader so the binary resolver reads exactly where the downloader writes
// (userData when packaged, project root in dev). browserDownloader does not require this module.
const { CHROME_ROOT: DOWNLOAD_CHROME_ROOT, FP_CHROMIUM_VERSION, fpChromiumCatalog, pinnedFpChromiumBinary, startFpChromiumDownload } = require('./browserDownloader');
const { engineRunOf, isVersion } = require('./engineRecord');
const { buildAutofillRunSource } = require('./personaAutofill');
const { attachPageBridge, attachIsolatedWorld } = require('./pageBridge');
const { attachBrowserLocks } = require('./browserLocks');
// A function expression taking the isolated world's rpc - see attachPersonaAutofill.
const PERSONA_AUTOFILL_RUN_SOURCE = buildAutofillRunSource();
// Chromium cannot authenticate to a SOCKS5 proxy, so authenticated ones go through a local relay.
const { startSocksAuthRelay } = require('./socksRelay');
const { startHttpAuthRelay } = require('./httpRelay');
const { GEOJS_URL, normalizeGeoJs, pickGeoConsensus } = require('./proxyVendorUtils');
const blockDetect = require('./blockDetect');

// Puppeteer defaults a page can observe: webdriver/infobar, popup blocking, IPC flood throttling,
// forced sRGB, missing component extensions. Background-throttling switches stay so runners do not
// stall in hidden windows; puppeteer merges its --disable-features into ours, so those cannot go.
const PUPPETEER_DEFAULT_ARGS_TO_DROP = Object.freeze([
  '--enable-automation',
  '--disable-popup-blocking',
  '--disable-ipc-flooding-protection',
  '--force-color-profile=srgb',
  '--disable-component-extensions-with-background-pages'
]);

// A free loopback TCP port, found by binding port 0 and releasing it. Used for Chrome's
// DevTools port, because an auto-assigned (0) port puts Chrome into automation mode.
function getFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = require('node:net').createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// Drop stealth evasions that set properties spoofed per profile (UA, WebGL vendor, cores, languages):
// running both gives the inconsistent values detectors flag. A plugin instance cannot be shared
// between two PuppeteerExtra instances, so each engine needs a fresh one.
function makeStealth() {
  const s = StealthPlugin();
  ['user-agent-override', 'navigator.hardwareConcurrency', 'navigator.languages', 'webgl.vendor']
    .forEach((e) => { try { s.enabledEvasions.delete(e); } catch (err) {} });
  return s;
}
puppeteer.use(makeStealth());

// Opt-in engine (browserSettings.minimizeCdpFootprint): rebrowser in enableDisable mode enables the
// CDP Runtime domain only briefly per navigation, hiding a top anti-bot tell. Opt-in until A/B tested
// on a live CAPTCHA. Loaded lazily; cached with stealth (headless) and without (visible profiles).
const _runtimeFixPuppeteer = { stealth: null, clean: null };
function getRuntimeFixPuppeteer({ stealth = false } = {}) {
  const slot = stealth ? 'stealth' : 'clean';
  if (_runtimeFixPuppeteer[slot]) return _runtimeFixPuppeteer[slot];
  // rebrowser reads this from process.env at runtime. enableDisable is the only mode
  // that keeps main-world page.evaluate working (addBinding is unwired in 22.15.0;
  // alwaysIsolated loses the main world).
  if (!process.env.REBROWSER_PATCHES_RUNTIME_FIX_MODE) process.env.REBROWSER_PATCHES_RUNTIME_FIX_MODE = 'enableDisable';
  const { addExtra } = require('puppeteer-extra');
  const engine = addExtra(require('rebrowser-puppeteer-core'));
  if (stealth) engine.use(makeStealth());
  _runtimeFixPuppeteer[slot] = engine;
  return engine;
}

// Stealth evasions disguise headless Chromium; a visible real browser already has real chrome.*,
// plugins and iframes, so they only add fakes (measured: Google CAPTCHA every run). Headless only.
function useStealthFor({ headless }) {
  return Boolean(headless) && headless !== 'false';
}


// Driver for fingerprint-chromium, without stealth: the engine already hides webdriver and spoofs
// canvas/WebGL/audio/UA natively, so the evasions would only add their own fingerprintable patterns.
let _nativeEngine = null;
function getNativeEngine() {
  if (_nativeEngine) return _nativeEngine;
  const { addExtra } = require('puppeteer-extra');
  _nativeEngine = addExtra(require('puppeteer-core'));
  return _nativeEngine;
}

const DEFAULT_PROFILE_ROOT = path.resolve(process.cwd(), 'softglaze_profiles');
const DEFAULT_WINDOW_SIZE = { width: 1280, height: 720 };
const GEO_LOOKUP_TIMEOUT_MS = 8000;
const activeSessions = new Map();

// ---- Session lifecycle events ----
// ipcHandlers sets the sink and persists SessionState; this module stays free of DB/IPC deps.
let sessionEventSink = null;
function setSessionEventSink(fn) { sessionEventSink = (typeof fn === 'function') ? fn : null; }
function emitSessionEvent(evt) { try { if (sessionEventSink) sessionEventSink(evt); } catch (e) { /* never let reporting break a launch/close */ } }
const intentionalClose = new Set(); // sessionIds the user explicitly closed (so the disconnect isn't read as a crash)
let shuttingDown = false;           // app is quitting; closes are not crashes and must not clear restore state

// ---- Smart Autofill bridge ----
// ipcHandlers wires in the persona DB operations at startup; a no-op until configured.
let personaBridge = null;
function configurePersonaBridge(deps) {
  if (deps && typeof deps.listForUrl === 'function' && typeof deps.markUsed === 'function') {
    personaBridge = deps;
  }
}

// Runs the autofill widget and its bridge in a private isolated world (once per page; Chromium only).
// Defense in depth: origin comes from the committed page URL, passwords never enter page context
// (filled by persona id), and fill plans are bounded so a page cannot hog the CDP keyboard.
const PERSONA_FILL_MAX_ITEMS = 40;
const PERSONA_FILL_MAX_VALUE_LEN = 256;   // per page-supplied field value
const PERSONA_FILL_MAX_TOTAL_CHARS = 4000; // whole-plan typing budget

// Strips secrets before a persona reaches page JS: the password becomes `hasPassword`, so the page
// can never read passwords in bulk.
function toPublicPersona(p) {
  if (!p || typeof p !== 'object') return null;
  const { password, ...rest } = p;
  // `rest` may already be stripped by ipcHandlers (no `password` key), so keep an existing hasPassword
  // instead of clobbering it to false. The strip stays as defense in depth.
  return { ...rest, hasPassword: Boolean(password) || Boolean(rest.hasPassword) };
}

// Active identities, per launched browser (so every tab of one profile shares them and
// they die with the session). 30 minutes of no activity releases one.
const { siteKeyOf } = require('./siteKey');
const ACTIVE_IDENTITY_TTL_MS = 30 * 60 * 1000;
const activeIdentityStores = new WeakMap(); // Browser -> Map(siteKey -> { id, url, at })
function activeStoreFor(targetPage) {
  let owner = null;
  try { owner = targetPage.browser(); } catch (e) { owner = null; }
  if (!owner) return new Map();
  let m = activeIdentityStores.get(owner);
  if (!m) { m = new Map(); activeIdentityStores.set(owner, m); }
  return m;
}

// `ctx.sessionId`: the session the page belongs to (the profile id), so main decides autofill by the
// member who launched that browser, not whoever is signed in to the window now.
async function attachPersonaAutofill(targetPage, ctx) {
  if (!personaBridge || !targetPage) return;
  const bridgeCtx = { sessionId: ctx && ctx.sessionId != null ? String(ctx.sessionId) : null };
  // Respect the global Smart Autofill toggle (fail-open if the check throws).
  if (personaBridge.isEnabled) { try { if (!(await personaBridge.isEnabled(bridgeCtx))) return; } catch (e) { /* default on */ } }
  // The page's real committed origin, the single source of truth for persona scoping.
  // Falls back to '' (the bridge then returns nothing).
  const pageUrl = () => { try { return targetPage.url() || ''; } catch (e) { return ''; } };
  // Each handler is defined once and served over both isolated-world transports, so they never drift.
  // Nothing comes from the vault while locked or signed out; fails closed if the check throws.
  const vaultOpen = async () => {
    if (typeof personaBridge.isAvailable !== 'function') return true;
    try { return (await personaBridge.isAvailable(bridgeCtx)) === true; } catch (e) { return false; }
  };
  const hPersonaList = async () => {
      if (!(await vaultOpen())) return [];
      try {
        const r = await personaBridge.listForUrl(pageUrl());
        const list = (r && Array.isArray(r.personas)) ? r.personas : (Array.isArray(r) ? r : []);
        return list.map(toPublicPersona).filter(Boolean);
      } catch (e) { return []; }
  };
  // Multi-step signups: the identity picked on step 1 stays active for this site across steps and
  // page loads, and is marked used only on the final submit. In memory, per profile session.
  const activeSites = activeStoreFor(targetPage);
  const hPersonaActive = async (op, id) => {
      if (!(await vaultOpen())) return null;
      const url = pageUrl();
      const key = siteKeyOf(url);
      if (!key) return null;
      const now = Date.now();
      if (op === 'clear') { activeSites.delete(key); return null; }
      if (op === 'set') {
        const pid = String(id || '');
        if (!pid) return null;
        // Only an identity actually offered for this origin can become active.
        let offered = false;
        try {
          const r = await personaBridge.listForUrl(url);
          const list = (r && Array.isArray(r.personas)) ? r.personas : (Array.isArray(r) ? r : []);
          offered = list.some((p) => p && String(p.id) === pid);
        } catch (e) { offered = false; }
        if (!offered) return null;
        activeSites.set(key, { id: pid, url, at: now });
        return { id: pid };
      }
      const e = activeSites.get(key);
      if (!e || now - e.at > ACTIVE_IDENTITY_TTL_MS) {
        activeSites.delete(key);
        // A "finishing" identity nobody continued with was a real final submit.
        if (e && e.pending) { try { await personaBridge.markUsed(e.id, e.url); } catch (err) { /* best effort */ } }
        return null;
      }
      // 'finish': a submit that looks final but has no password ("Start my free trial" on step 1).
      // It stays pending and the next page decides: more fields = a step, nothing to fill = mark used.
      if (op === 'finish') {
        if (String(id || '') !== e.id) return null;
        e.pending = true;
      }
      e.at = now; // each step keeps it alive
      return { id: e.id, pending: !!e.pending };
  };
  const hPersonaMarkUsed = async (id) => {
      if (!(await vaultOpen())) return { ok: false, error: 'locked' };
      const pid = String(id || '');
      // The final submit often navigates first, so pageUrl() may already be the post-signup page.
      // Mark the identity on the site recorded when it became active.
      let url = pageUrl();
      const key = siteKeyOf(url);
      let activeKey = null;
      for (const [k, e] of activeSites) { if (e.id === pid && (k === key || !activeKey)) activeKey = k; }
      if (activeKey) url = activeSites.get(activeKey).url;
      try {
        await personaBridge.markUsed(pid, url);
        if (activeKey) activeSites.delete(activeKey);
        return { ok: true };
      } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  };
    // Trusted typing: the widget hands over a fill plan, typed here with real (isTrusted) key events and
    // human delays. Password items carry only a personaId; the plaintext is resolved here. `world` is the
    // widget's isolated world, where page JS cannot patch the DOM APIs that guard a password.
  let world = null;
  const fillPlanOnce = async (plan, meta) => {
      if (!Array.isArray(plan)) return { ok: false, filled: 0 };
      if (!(await vaultOpen())) return { ok: false, filled: 0 };
      const items = plan.slice(0, PERSONA_FILL_MAX_ITEMS);
      const secretCache = new Map(); // personaId -> password (fetched once per plan)
      let filled = 0;
      let failed = 0; // fields we could not verify - never counted as filled
      let charBudget = PERSONA_FILL_MAX_TOTAL_CHARS;
      // The plan only comes from the isolated world, yet secrets keep their own gates, checked up front:
      // (1) an isTrusted click on the widget (meta.gesture) plus transient user activation in this frame,
      // (2) a personaId offered for this committed origin, (3) each target re-validated right before typing.
      const wantsSecret = items.some((it) => it && it.kind === 'password');
      let gestured = false;
      if (wantsSecret && meta && meta.gesture === true && world) {
        try { gestured = (await world.evaluate(personaActivationProbe)) === true; } catch (e) { gestured = false; }
      }
      let allowedSecretIds = null;
      const ensureAllowedSecretIds = async () => {
        if (allowedSecretIds) return allowedSecretIds;
        allowedSecretIds = new Set();
        if (!gestured) return allowedSecretIds;
        if (typeof personaBridge.listForUrl !== 'function') return allowedSecretIds;
        try {
          const r = await personaBridge.listForUrl(pageUrl());
          const list = (r && Array.isArray(r.personas)) ? r.personas : (Array.isArray(r) ? r : []);
          for (const p of list) if (p && p.id != null) allowedSecretIds.add(String(p.id));
        } catch (e) { /* empty set → refuse every secret */ }
        return allowedSecretIds;
      };
      // The plan index is reported back so the widget knows which fields did not take and keeps them
      // retryable instead of marking them done.
      const failedIdx = [];
      const markFailed = (i) => { failed += 1; failedIdx.push(i); };
      for (let itemIdx = 0; itemIdx < items.length; itemIdx++) {
        const item = items[itemIdx];
        const sel = item && item.sel;
        if (!sel) { markFailed(itemIdx); continue; }
        let value;
        if (item.kind === 'password') {
          // The password value never comes from the page: it is resolved here by id, only when gesture-gated
          // and offered for this origin.
          const pid = item.personaId != null ? String(item.personaId) : '';
          // Every refusal below leaves a password field empty, so it must be reported as failed.
          if (!pid || typeof personaBridge.getSecret !== 'function') { markFailed(itemIdx); continue; }
          const allowed = await ensureAllowedSecretIds();
          if (!allowed.has(pid)) { markFailed(itemIdx); continue; }
          if (!secretCache.has(pid)) {
            try { const s = await personaBridge.getSecret(pid); secretCache.set(pid, (s && s.password != null) ? String(s.password) : ''); }
            catch (e) { secretCache.set(pid, ''); }
          }
          value = secretCache.get(pid);
          if (!value) { markFailed(itemIdx); continue; }
          // (3) Re-validate the target in the isolated world right before typing: one match, a visible password
          // input in the viewport, opacity > 0, >= 2px, not aria-hidden. A re-tagged hidden trap gets nothing.
          let targetOk = false;
          try { targetOk = (await world.evaluate(personaPickPasswordTarget, sel, pwSlot)) === true; } catch (e) { targetOk = false; }
          if (!targetOk) { markFailed(itemIdx); continue; }
        } else {
          value = item.value != null ? String(item.value) : '';
          if (value.length > PERSONA_FILL_MAX_VALUE_LEN) value = value.slice(0, PERSONA_FILL_MAX_VALUE_LEN);
        }
        // DOM steps run in the widget's isolated world, not via main-world handles (page.$, page.select):
        // with Minimize CDP footprint, rebrowser gives fingerprint-chromium a blank about:blank main world.
        // Mouse and keyboard still go through the CDP Input domain, so events stay trusted.
        try {
          if (item.kind === 'select') {
            let selOk = false;
            try { selOk = (await world.evaluate(personaSetSelect, sel, value)) === true; } catch (e) { selOk = false; }
            if (selOk) filled += 1; else markFailed(itemIdx);
            continue;
          }
          // Focus with a real trusted click (focus without mousedown is a behavioural tell), but only where
          // the point hits this field; the panel, a sticky header or a cookie bar may cover it. Otherwise,
          // or when focus does not verify, fall back to DOM focus.
          let spot = null;
          try { spot = await world.evaluate(personaPrepareTarget, sel); } catch (e) { spot = null; }
          if (!spot || !spot.ok) { markFailed(itemIdx); continue; }
          let focused = false;
          if (spot.click) {
            try {
              await targetPage.mouse.click(spot.x, spot.y, { delay: 30 + Math.floor(Math.random() * 60) });
              focused = (await world.evaluate(personaFocusTarget, sel, true)) === true;
            } catch (e) { focused = false; }
          }
          if (!focused) {
            try { focused = (await world.evaluate(personaFocusTarget, sel, false)) === true; } catch (e) { focused = false; }
          }
          // Focus did not land where we aimed - typing now would spray keystrokes into
          // whatever else has focus. Skip the field and report it instead.
          if (!focused) { markFailed(itemIdx); continue; }
          const isSecret = item.kind === 'password';
          // A password is typed only while focus is on the exact node validated in the isolated world,
          // checked before every keystroke, so a page that moves focus mid-fill stops the secret at once.
          const onTarget = async () => {
            try { return (await world.evaluate(personaTargetFocused, pwSlot)) === true; } catch (e) { return false; }
          };
          if (isSecret && !(await onTarget())) { markFailed(itemIdx); continue; }
          const typed = charBudget > 0 ? value.slice(0, charBudget) : '';
          if (!typed) { markFailed(itemIdx); continue; }
          let aborted = false;
          for (const ch of typed) {
            if (isSecret && !(await onTarget())) { aborted = true; break; }
            // Same guard for plain fields: if focus moved (the user clicked elsewhere,
            // the page re-rendered), stop rather than type into the wrong field.
            if (!isSecret && !(await world.evaluate(personaIsFocused, sel).catch(() => false))) { aborted = true; break; }
            await targetPage.keyboard.type(ch, { delay: 50 + Math.floor(Math.random() * 100) });
          }
          if (aborted) { markFailed(itemIdx); continue; }
          charBudget -= typed.length;
          // Confirm the characters landed in this element before counting a fill. Length only, so a password
          // never travels out of the page. Then commit (change + blur).
          let landed = false;
          try { landed = (await world.evaluate(personaCommitTarget, sel, typed.length)) === true; } catch (e) { landed = false; }
          if (landed) filled += 1; else markFailed(itemIdx);
        } catch (e) { markFailed(itemIdx); /* skip one field, keep going */ }
      }
      return { ok: true, filled, failed, failedIdx };
  };
  // One fill at a time per tab: page.keyboard types into whatever has focus, so parallel plans
  // interleave keystrokes. Backstop for multi-step re-runs and double clicks; the widget also refuses.
  let fillChain = Promise.resolve();
  const hPersonaFillPlan = (plan, meta) => {
    const run = fillChain.then(() => fillPlanOnce(plan, meta));
    fillChain = run.catch(() => {});
    return run;
  };

  const personaHandlers = {
    __sgPersonaList: hPersonaList,
    __sgPersonaMarkUsed: hPersonaMarkUsed,
    __sgPersonaFillPlan: hPersonaFillPlan,
    __sgPersonaActive: hPersonaActive
  };
  // The widget and its bridge live only in a private CDP isolated world, so a site can neither call
  // the vault nor detect SoftGlaze through it. No world, no widget: there is no main-world fallback.
  const pwSlot = 's' + crypto.randomBytes(9).toString('hex'); // isolated-world global
  try { world = await attachIsolatedWorld(targetPage, personaHandlers, PERSONA_AUTOFILL_RUN_SOURCE); } catch (e) { world = null; }
  if (world && !world.ok) world = null;
}

// Isolated-world probes for the password gate. Serialized and run via
// world.evaluate, so they must be self-contained.
function personaActivationProbe() {
  try { return !!(navigator.userActivation && navigator.userActivation.isActive); } catch (e) { return false; }
}
function personaPickPasswordTarget(sel, slot) {
  try {
    window[slot] = null;
    var list = document.querySelectorAll(sel);
    if (list.length !== 1) return false;
    var el = list[0];
    if (String(el.type || '').toLowerCase() !== 'password' || el.disabled || el.readOnly) return false;
    if (el.closest('[aria-hidden="true"]')) return false;
    var vw = window.innerWidth || 0, vh = window.innerHeight || 0;
    var inView = function (r) { return r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw; };
    var r = el.getBoundingClientRect();
    // A real field below the fold is scrolled to (as a person would); a decoy parked
    // off-screen with absolute positioning stays out of view and is refused. Instantly, as in
    // personaPrepareTarget: on a page with CSS smooth scrolling (Bootstrap sets it on :root) the field
    // was still out of view when measured, so every password below the fold "did not take".
    if (!inView(r) && r.width >= 2 && r.height >= 2) { try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch (e) {} r = el.getBoundingClientRect(); }
    if (r.width < 2 || r.height < 2 || !inView(r)) return false;
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
      var cs = window.getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || Number(cs.opacity) === 0) return false;
    }
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    window[slot] = el;
    return true;
  } catch (e) { return false; }
}
function personaTargetFocused(slot) {
  try { var el = window[slot]; return !!el && el.isConnected && document.activeElement === el; } catch (e) { return false; }
}
// Non-secret field helpers, same isolated world: each re-resolves the field and needs one match.
// Scrolls instantly (a smooth scroll moves the field after measuring) and returns a click point only
// if that point hits the field.
function personaPrepareTarget(sel) {
  try {
    var list = document.querySelectorAll(sel);
    if (list.length !== 1) return { ok: false };
    var el = list[0];
    if (el.disabled || el.readOnly) return { ok: false };
    var vw = window.innerWidth || 0, vh = window.innerHeight || 0;
    var r = el.getBoundingClientRect();
    var comfy = function (b) { return b.top >= 8 && b.left >= 0 && b.bottom <= vh - 8 && b.right <= vw; };
    if (!comfy(r)) {
      try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch (e) {}
      r = el.getBoundingClientRect();
    }
    if (r.width < 2 || r.height < 2 || !comfy(r)) return { ok: true, click: false };
    // Left of centre: keeps clear of the show-password eyes and clear buttons that sit
    // on the right of many inputs.
    var x = r.left + Math.min(r.width / 2, Math.max(10, r.width * 0.35));
    var y = r.top + r.height / 2;
    var hit = document.elementFromPoint(x, y);
    var ok = !!hit && (hit === el || el.contains(hit) || (hit.tagName === 'LABEL' && hit.control === el));
    return { ok: true, click: ok, x: x, y: y };
  } catch (e) { return { ok: false }; }
}
// Confirm focus is on the field; with `checkOnly` false, move it there (no scroll)
// and select any existing text so typing replaces it.
function personaFocusTarget(sel, checkOnly) {
  try {
    var list = document.querySelectorAll(sel);
    if (list.length !== 1) return false;
    var el = list[0];
    if (!checkOnly && document.activeElement !== el) el.focus({ preventScroll: true });
    if (document.activeElement !== el) return false;
    if (typeof el.select === 'function') { try { el.select(); } catch (e) {} }
    return true;
  } catch (e) { return false; }
}
function personaIsFocused(sel) {
  try { var list = document.querySelectorAll(sel); return list.length === 1 && document.activeElement === list[0]; } catch (e) { return false; }
}
// Did at least `n` characters land in the field? Length only, the value never leaves
// the page. Then commit it the way a person leaving the field would (change + blur).
function personaCommitTarget(sel, n) {
  try {
    var list = document.querySelectorAll(sel);
    if (list.length !== 1) return false;
    var el = list[0];
    var len = typeof el.value === 'string' ? el.value.length : (el.isContentEditable ? String(el.textContent || '').length : -1);
    try { el.dispatchEvent(new Event('change', { bubbles: true })); if (el.blur) el.blur(); } catch (e) {}
    return len >= n;
  } catch (e) { return false; }
}
// Native <select>: pick the option whose value the widget resolved, then fire the
// same input + change events page.select() fires.
function personaSetSelect(sel, value) {
  try {
    var list = document.querySelectorAll(sel);
    if (list.length !== 1) return false;
    var el = list[0];
    if (el.tagName !== 'SELECT' || el.disabled) return false;
    var v = String(value);
    var has = Array.prototype.some.call(el.options || [], function (o) { return o.value === v; });
    if (!has) return false;
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value === v;
  } catch (e) { return false; }
}

// ---- Real Chrome binaries ----
// Profiles launch a Chrome for Testing build matching their version, so UA, Client Hints, TLS/JA4 and
// workers all report the same real version; a faked UA on another engine is a detectable mismatch.
const CHROME_DIRS = [
  DOWNLOAD_CHROME_ROOT,                                     // where the downloader installs (userData when packaged)
  path.resolve(__dirname, '../../chrome'),                 // dev: project root (same as above in dev)
  process.env.SOFTGLAZE_CHROME_DIR || ''                   // optional override
].filter(Boolean);

function listAvailableBrowsers() {
  const seen = new Map(); // version -> exePath (dedupe across dirs)
  for (const dir of CHROME_DIRS) {
    let entries;
    try { entries = fsSync.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      // CHROME_INSTALL_DIR_RE captures [full, cftToken, major, rest] across all OSes.
      const m = platform.CHROME_INSTALL_DIR_RE.exec(ent.name);
      if (!m) continue;
      const exe = path.join(dir, ent.name, ...platform.chromeBinaryFromInstallDir().split('/'));
      if (!fsSync.existsSync(exe)) continue;
      const version = `${m[2]}.${m[3]}`;
      if (!seen.has(version)) seen.set(version, { major: Number(m[2]), version, exePath: exe });
    }
  }
  // newest first
  return Array.from(seen.values()).sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
}

// Picks the on-disk Chrome matching the profile's major version, else the newest build, or null
// (bundled Chromium) when none are installed.
function resolveBrowserExecutable(desired) {
  const all = listAvailableBrowsers();
  if (all.length === 0) return null;
  // Match on the major only: `desired` may be a bare major ("142") or a full version
  // ("142.0.7444.176"); take the first run of digits.
  const major = Number.parseInt((String(desired || '').match(/\d+/) || [])[0] || '', 10);
  if (Number.isFinite(major)) {
    const match = all.filter((b) => b.major === major); // already sorted newest-patch first
    if (match.length) return match[0];
  }
  return all[0]; // newest available
}

// Finds a system-installed Google Chrome (stable), preferred over Chrome for Testing: CfT's New Tab
// Page crashes the browser on "+" and its icon is branded Testing.
// Returns { exePath, version, major, isReal: true } or null.
function findRealChrome() {
  // System Chrome/Chromium install locations for this OS (Windows Program Files,
  // macOS /Applications bundles, Linux /usr/bin and snap).
  const candidates = platform.realChromeCandidates();
  for (const exe of candidates) {
    try {
      if (!fsSync.existsSync(exe)) continue;
      // Best-effort version from the sibling version folder (…/Application/<ver>/).
      let version = '';
      let major = 0;
      try {
        const appDir = path.dirname(exe);
        const verDir = fsSync.readdirSync(appDir).find((d) => /^\d+\.\d+\.\d+\.\d+$/.test(d));
        if (verDir) { version = verDir; major = parseInt(verDir, 10) || 0; }
      } catch (e) { /* version is optional */ }
      return { exePath: exe, version, major, isReal: true };
    } catch (e) { /* keep scanning */ }
  }
  return null;
}

// The Chrome a profile launches on:
//   Auto: the installed Google Chrome (its New Tab Page is stable, it has no Testing icon and needs no
//     NTP-override workaround), else the newest downloaded build.
//   A version picked in the editor (a bare major, see profileOptions.chromeVersionPin): Chrome of that
//     version - the installed Google Chrome when it is that version, else the downloaded build. While
//     that version is not downloaded, Auto is used (and a warning is logged).
//   A generated profile's full version ("149.0.7827.155") is a preferred version, not a pick: it behaves
//     as Auto, except that without Google Chrome the matching download is preferred (as before 1.0.26).
// Profiles that load extensions prefer a downloaded build (Chrome for Testing): stable Chrome silently
// ignores --load-extension. Without one they fall through to the rules above.
// deps (tests only) replaces the on-disk lookups.
function chooseBrowserBinary(profile, opts = {}, deps = {}) {
  const findReal = deps.findRealChrome || findRealChrome;
  const listDownloaded = deps.listAvailableBrowsers || listAvailableBrowsers;
  const resolveDownloaded = deps.resolveBrowserExecutable || resolveBrowserExecutable;
  if (opts.preferCftForExtensions) {
    const cft = resolveDownloaded(profile.browserVersion || profile.browserCore);
    if (cft) return { ...cft, isReal: false };
    // No CfT build installed - fall through so the profile still launches (the extensions just won't
    // mount; the UI hint tells the user to install a browser).
  }
  const pin = profileOptions.chromeVersionPin(profile.browserVersion);
  const real = findReal();
  if (pin) {
    if (real && real.major === pin) return { ...real, pinned: true };
    const exact = listDownloaded().find((b) => b.major === pin);
    if (exact) return { ...exact, isReal: false, pinned: true };
    console.warn(`[SG][launch] Chrome ${pin} is selected for this profile but is not downloaded - launching on Auto. Download it on the Browsers page.`);
  }
  if (real) return real;
  const cft = resolveDownloaded(profile.browserVersion || profile.browserCore);
  return cft ? { ...cft, isReal: false } : null;
}

// ---- fingerprint-chromium (native anti-detect engine, opt-in) ----
// Spoofs canvas/WebGL/audio/UA/platform/timezone natively from a seed, hides webdriver and blocks the
// WebRTC IP leak. Same puppeteer path, but our JS layer is skipped so the identities cannot conflict.
const FP_CHROMIUM_ROOT = path.join(path.dirname(DOWNLOAD_CHROME_ROOT), 'fp-chromium');
// Engine roots to search: packaged (userData/../fp-chromium) first, then the dev checkout's <repo>/fp-chromium.
const fpChromiumSearchRoots = () => [FP_CHROMIUM_ROOT, path.resolve(__dirname, '../../fp-chromium')];

// Binary of one engine version, or any install when none is wanted. With a version, only that exact
// version counts (the engines sit side by side in versioned folders); without one, the default
// (newest) version wins and any other install is the fallback, as before.
function resolveAntidetectBinary(wantedVersion = null) {
  for (const root of fpChromiumSearchRoots()) {
    if (wantedVersion) {
      const exact = pinnedFpChromiumBinary(root, String(wantedVersion));
      if (exact) return exact;
      continue;
    }
    // per-OS scan of root + one level; the default version wins over another engine still on disk
    const bin = platform.findFpChromiumBinary(root, process.platform, FP_CHROMIUM_VERSION);
    if (bin) return bin;
  }
  return null;
}

// Installed engines of the catalog for this OS, newest first: [{ version, exe }].
function listInstalledAntidetect() {
  const out = [];
  for (const a of fpChromiumCatalog()) {
    const exe = resolveAntidetectBinary(a.version);
    if (exe) out.push({ version: a.version, exe });
  }
  return out;
}

const engineMajor = (version) => parseInt(String(version), 10) || 0;
// Engine 150 cannot run fingerprint-chromium's canvas spoofing: it hangs page main threads ~15 s after
// load (measured 9 Dec 2026 on 150.0.7871.186; fine with --disable-spoofing=canvas). 158 does not
// (measured 31 Dec 2026).
const CANVAS_HANG_MAJOR = 150;
function engineHangsWithCanvasNoise(version) { return engineMajor(version) === CANVAS_HANG_MAJOR; }
// From this major on, Auto gives an engine only to profiles that were never opened. These engines also add
// no WebGL image noise of their own with canvas spoofing on (measured 31 Dec 2026 on 158: every profile read
// plain Chrome's WebGL pixels), so nativeGapScript adds it.
const NEW_GENERATION_MAJOR = 158;

// Whether a Chromium launch runs on the anti-detect engine (fingerprint-chromium). Pure.
// perProfileBrowser.engineMode (from the profile's per-profile browser settings):
//   'chrome'          -> standard Chrome, even when the global Settings toggle is on
//   'engine'          -> the anti-detect engine
//   'auto' / missing  -> the global toggle OR Profile.antidetectEngine (the behaviour before engineMode)
function resolveEngineMode(globalOn, profile, perProfileBrowser) {
  const mode = perProfileBrowser && perProfileBrowser.engineMode;
  if (mode === 'chrome') return false;
  if (mode === 'engine') return true;
  return globalOn === true || Boolean(profile && profile.antidetectEngine === true);
}

// Which engine a profile launches on. Pure: `installed` is [{ version, exe }] newest first, `offered` the
// versions this system can have, newest first. An explicit version wins. Auto goes by the profile's record
// (engineRecord.js):
//   a version             -> that one (150 with canvas noise on goes to 148 where that is installed, as before)
//   'new'                 -> the newest; with canvas noise on, the newest below 150 (its own canvas and WebGL noise)
//   'used' or none        -> the newest installed below NEW_GENERATION_MAJOR, as before 158 was added
// Returns { version, exe, disableCanvas, warning, reason }; { missing: version, reason } when the engine the
// profile needs is not installed (it is never replaced by another generation); or null when no engine is
// installed and nothing on the record asks for one.
// Engine 150 never runs with canvas noise on: it gets disableCanvas (--disable-spoofing=canvas)
// and a warning, instead of hanging pages.
function chooseAntidetectEngine(profile, wantedVersion, installed, offered = (installed || []).map((e) => e.version)) {
  const list = Array.isArray(installed) ? installed : [];
  const canvasOn = !profile || profile.canvasNoise !== false;
  const find = (version) => list.find((e) => e.version === version) || null;
  const ownCanvasNoise = (v) => engineMajor(v) < CANVAS_HANG_MAJOR;
  const oldGeneration = (v) => engineMajor(v) < NEW_GENERATION_MAJOR;
  const result = (e, reason) => {
    const disableCanvas = canvasOn && engineHangsWithCanvasNoise(e.version);
    const warning = disableCanvas
      ? `Canvas noise was not applied: engine ${e.version} freezes pages with it. Use engine 148 (Browsers page) or turn canvas noise off.`
      : null;
    return { version: e.version, exe: e.exe, disableCanvas, warning, reason };
  };
  const need = (version, reason) => (find(version) ? result(find(version), reason) : { missing: version, reason });

  const wanted = wantedVersion && wantedVersion !== 'auto' ? String(wantedVersion) : null;
  if (wanted && offered.includes(wanted)) return need(wanted, 'chosen');
  if (wanted && find(wanted)) return result(find(wanted), 'chosen');

  const record = engineRunOf(profile);
  if (isVersion(record) && offered.includes(record)) {
    const lower = canvasOn && engineHangsWithCanvasNoise(record) ? offered.find(ownCanvasNoise) : null;
    // Only 150 installed: the profile stays on it without canvas noise (as before 158), it is not moved down to 148.
    return need(lower && (find(lower) || !find(record)) ? lower : record, 'recorded');
  }
  if (!list.length) return null;
  if (record === 'new') {
    if (!canvasOn) return result(list[0], 'auto');
    const own = list.find((e) => ownCanvasNoise(e.version));
    if (own) return result(own, 'auto');
    const fetch = offered.find(ownCanvasNoise);
    return fetch ? { missing: fetch, reason: 'auto' } : result(list[0], 'auto');
  }
  // A version this system does not offer (retired, or recorded on another system) keeps its generation.
  const newer = isVersion(record) && !oldGeneration(record);
  const fits = (v) => (newer ? !oldGeneration(v) : oldGeneration(v));
  const pool = list.filter((e) => fits(e.version));
  const pick = pool.find((e) => !canvasOn || ownCanvasNoise(e.version)) || pool[0];
  if (pick) return result(pick, 'auto');
  const candidates = offered.filter(fits);
  const fetch = candidates.find((v) => !canvasOn || ownCanvasNoise(v)) || candidates[0];
  return fetch ? { missing: fetch, reason: 'auto' } : result(list[0], 'auto');
}

// The engine a profile needs is not on this computer: fetch it (the Browsers page shows the progress) and
// stop this launch, rather than open the profile on another engine. Returns the error to throw.
function missingEngineError(version, startDownload = startFpChromiumDownload) {
  const status = startDownload(version);
  const e = new Error(status && status.state === 'error'
    ? `This profile runs on anti-detect engine ${version}, which is not installed on this computer, and the download could not start: ${status.error} Download it on the Browsers page, then open the profile again.`
    : `This profile runs on anti-detect engine ${version}, which is not installed on this computer. SoftGlaze is downloading it now: the Browsers page shows the progress. Open the profile again when it is ready.`);
  e.code = 'ENGINE_MISSING';
  e.version = version;
  return e;
}

// Maps the profile onto fingerprint-chromium's flags. Only coherently mappable axes are passed; the
// binary derives canvas, WebGL, audio and the exact UA from the seed. --disable-non-proxied-udp
// blocks the WebRTC IP leak when a proxy is set.
function buildAntidetectFlags(profile, fpConfig, seed, timezoneId, hasProxy, opts) {
  const flags = [`--fingerprint=${(seed >>> 0) || 1}`];
  const os = String(profile.os || '').toLowerCase();
  flags.push(`--fingerprint-platform=${os.includes('mac') ? 'macos' : os.includes('linux') ? 'linux' : 'windows'}`);
  // fingerprint-chromium accepts Chrome / Edge / Opera / Vivaldi; anything else → Chrome.
  const rawBrand = String(profile.browserBrand || profile.browser || 'Chrome');
  const brand = /edge/i.test(rawBrand) ? 'Edge' : /opera/i.test(rawBrand) ? 'Opera'
    : /vivaldi/i.test(rawBrand) ? 'Vivaldi' : 'Chrome';
  flags.push(`--fingerprint-brand=${brand}`);
  const cores = Number(fpConfig && fpConfig.cores) || Number(profile.cpuCores) || 0;
  if (cores > 0) flags.push(`--fingerprint-hardware-concurrency=${cores}`);
  const langs = (fpConfig && Array.isArray(fpConfig.langs) && fpConfig.langs.length) ? fpConfig.langs : null;
  // --lang is the browser UI language (the profile's Display Language, absent for "Real"); the shared
  // arg-builder emits the same value, and a duplicate is harmless. --accept-lang is what websites get.
  const uiLocale = fpConfig && fpConfig.uiLocale !== undefined ? fpConfig.uiLocale : (langs ? langs[0] : null);
  if (uiLocale) flags.push(`--lang=${uiLocale}`);
  if (langs) flags.push(`--accept-lang=${langs.join(',')}`);
  if (timezoneId) flags.push(`--timezone=${timezoneId}`);
  if (hasProxy) flags.push('--disable-non-proxied-udp');
  // The editor's noise switches. The engine adds canvas/audio/ClientRects noise natively unless told
  // not to; without this a switched-off noise stayed on. Measured 9 Dec 2026: the engine's canvas noise
  // is exactly what BrowserScan ("Anti-detect browser -5%") and Pixelscan ("Masking detected") flag;
  // with canvas off both report a consistent, unmasked browser (the canvas is then the computer's own).
  const off = [];
  if (profile.canvasNoise === false || (opts && opts.disableCanvas)) off.push('canvas');
  if (profile.audioContextNoise === false) off.push('audio');
  if (profile.clientRectsNoise === false) off.push('clientrects');
  if (off.length) flags.push(`--disable-spoofing=${off.join(',')}`);
  return flags;
}

// With --disable-spoofing=canvas the engine adds no WebGL image noise either (there is no separate
// webgl token), and from NEW_GENERATION_MAJOR on it adds none at all, so nativeGapScript adds it when the
// profile wants WebGL image noise.
function nativeWebglNoiseNeeded(profile, fpConfig, engineChoice) {
  const wants = Boolean(fpConfig && fpConfig.noise && fpConfig.noise.webgl);
  const engineCanvasOff = Boolean(profile && profile.canvasNoise === false) || Boolean(engineChoice && engineChoice.disableCanvas);
  return wants && (engineCanvasOff || Boolean(engineChoice && engineMajor(engineChoice.version) >= NEW_GENERATION_MAJOR));
}

// ---- PID tracking for orphan cleanup ----
const PID_FILE = path.join(os.tmpdir(), 'softglaze_active_pids.json');

// How a profile browser ended, for Chrome and Firefox: 'shutdown' (app quitting), 'user' (our Stop),
// 'window-closed' (exit code 0, no signal: closed by X or over CDP), else 'crash' (non-zero, signal,
// or the connection dropped while the process ran or its end was not seen).
function classifyBrowserExit({ shuttingDown = false, intentional = false, exit = null } = {}) {
  if (shuttingDown) return 'shutdown';
  if (intentional) return 'user';
  if (exit && exit.code === 0 && !exit.signal) return 'window-closed';
  return 'crash';
}

// Resolve with { code, signal } once the process has exited, or null after `ms` if it
// is still running (or there is no process handle).
function waitForProcessExit(proc, ms = 3000) {
  return new Promise((resolve) => {
    if (!proc) return resolve(null);
    if (proc.exitCode !== null && proc.exitCode !== undefined) return resolve({ code: proc.exitCode, signal: null });
    if (proc.signalCode) return resolve({ code: null, signal: proc.signalCode });
    const timer = setTimeout(() => resolve(null), ms);
    proc.once('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
  });
}

// Each entry is { pid, dir }: the user-data-dir lets the next start verify a leftover PID is this
// profile's browser before killing it (orphanCleanup.js). Old bare-number files are still read there.
const pidOf = (p) => (p && typeof p === 'object' ? p.pid : p);

function trackPid(pid, userDataDir = null) {
  try {
    let pids = [];
    if (fsSync.existsSync(PID_FILE)) {
      const content = fsSync.readFileSync(PID_FILE, 'utf8').trim();
      if (content) pids = JSON.parse(content);
    }
    if (!Array.isArray(pids)) pids = [];

    pids = pids.filter((p) => pidOf(p) !== pid);
    pids.push({ pid, dir: userDataDir ? String(userDataDir) : null });
    fsSync.writeFileSync(PID_FILE, JSON.stringify(pids));
  } catch (e) {
    console.error('[PID Tracker] Failed to track PID', e.message);
  }
}

function untrackPid(pid) {
  try {
    if (!fsSync.existsSync(PID_FILE)) return;
    const content = fsSync.readFileSync(PID_FILE, 'utf8').trim();
    if (!content) return;

    let pids = JSON.parse(content);
    if (!Array.isArray(pids)) return;

    pids = pids.filter((p) => pidOf(p) !== pid);
    fsSync.writeFileSync(PID_FILE, JSON.stringify(pids));
  } catch (e) {
    console.error('[PID Tracker] Failed to untrack PID', e.message);
  }
}

// ---- Helpers ----
function sanitizeDataDirName(value) {
  const base = String(value || '').trim();
  const sanitized = base.replace(/[^a-zA-Z0-9._-]/g, '-').replace(/-+/g, '-').replace(/^\.+/, '').slice(0, 96);
  return sanitized || `profile-${crypto.randomUUID()}`;
}

function resolveInside(baseDir, childSegment) {
  const safeChild = sanitizeDataDirName(childSegment);
  const resolvedBase = path.resolve(baseDir);
  const resolvedChild = path.resolve(resolvedBase, safeChild);
  if (resolvedChild !== resolvedBase && !resolvedChild.startsWith(resolvedBase + path.sep)) {
    throw new Error('Resolved profile directory escaped the profile root.');
  }
  return resolvedChild;
}

// An IPv6 literal must be bracketed in a URL authority, or its colons read as the port separator
// and the --proxy-server arg or agent URL is malformed. IPv4 and hostnames pass through.
function formatProxyHost(host) {
  const h = String(host || '').trim();
  if (!h || h.startsWith('[')) return h;
  return h.includes(':') ? `[${h}]` : h;
}

function splitHostPort(tail) {
  const t = String(tail || '').trim();
  if (!t) return null;
  let host, portRaw;
  const v6 = t.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (v6) { host = v6[1]; portRaw = v6[2]; }
  else {
    const i = t.lastIndexOf(':');
    if (i === -1) return null;
    host = t.slice(0, i);
    portRaw = t.slice(i + 1);
  }
  const port = Number.parseInt(String(portRaw || '').trim(), 10);
  if (!host.trim() || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: host.trim(), port };
}

// Percent-decode a userinfo field, but only when it actually looks encoded and the
// decode succeeds - a pasted password containing a bare '%' must survive untouched.
function decodeUserinfo(value) {
  const v = String(value || '').trim();
  if (!/%[0-9a-fA-F]{2}/.test(v)) return v;
  try { return decodeURIComponent(v); } catch (e) { return v; }
}

function parseProxyString(rawProxyString) {
  const raw = String(rawProxyString || '').trim();
  if (!raw) return null;
  // SOCKS4 vs SOCKS5 matters: Chromium speaks a different wire protocol for each and SOCKS4 has no
  // auth, so a wrong label breaks the connection. The scheme prefix is stripped before parsing.
  // https:// is a proxy reached over TLS (Chrome's https:// proxy scheme), not a plain HTTP proxy.
  const scheme = (raw.match(/^(socks4a?|socks5h?|socks|https?):\/\//i) || [])[1] || '';
  const type = /^socks4/i.test(scheme) ? 'SOCKS4' : (/^socks/i.test(scheme) ? 'SOCKS5' : (/^https$/i.test(scheme) ? 'HTTPS' : 'HTTP'));
  const working = raw.replace(/^(socks4a?|socks5h?|socks|https?):\/\//i, '');

  // userinfo form user:pass@host:port (a documented batch format). Split at the last '@': a host
  // never contains one, a pasted password sometimes does.
  const at = working.lastIndexOf('@');
  if (at !== -1) {
    const userinfo = working.slice(0, at);
    const sep = userinfo.indexOf(':'); // first colon only; a password may contain more
    const hp = splitHostPort(working.slice(at + 1));
    if (!hp) throw new Error('Invalid proxy connection string format.');
    return {
      type,
      host: hp.host,
      port: hp.port,
      username: decodeUserinfo(sep === -1 ? userinfo : userinfo.slice(0, sep)) || null,
      password: sep === -1 ? null : (decodeUserinfo(userinfo.slice(sep + 1)) || null)
    };
  }

  // Bracketed IPv6 with no userinfo: [2001:db8::1]:8080[:user[:pass]]. The colon split
  // below reads '[2001' as the host, so peel the literal before it gets there.
  if (working.startsWith('[')) {
    const close = working.indexOf(']');
    if (close === -1) throw new Error('Invalid proxy connection string format.');
    const v6host = working.slice(1, close).trim();
    const rest = working.slice(close + 1).replace(/^:/, '');
    const seg = rest ? rest.split(':') : [];
    const v6port = Number.parseInt(String(seg[0] || '').trim(), 10);
    if (!v6host || !Number.isInteger(v6port) || v6port < 1 || v6port > 65535) {
      throw new Error('Invalid proxy connection string format.');
    }
    return {
      type,
      host: v6host,
      port: v6port,
      username: String(seg[1] || '').trim() || null,
      password: seg.slice(2).join(':').trim() || null
    };
  }

  const parts = working.split(':');
  if (parts.length >= 4) {
    return { type, host: parts[0].trim(), port: Number.parseInt(parts[1].trim(), 10), username: parts[2].trim(), password: parts.slice(3).join(':').trim() };
  }
  if (parts.length === 3) {
    return { type, host: parts[0].trim(), port: Number.parseInt(parts[1].trim(), 10), username: parts[2].trim() || null, password: null };
  }
  if (parts.length === 2) {
    return { type, host: parts[0].trim(), port: Number.parseInt(parts[1].trim(), 10), username: null, password: null };
  }
  throw new Error('Invalid proxy connection string format.');
}

function parseProxyInput(input) {
  if (!input) return null;
  if (typeof input === 'string') return parseProxyString(input);
  if (input.host && input.port) {
    return {
      type: String(input.type || 'HTTP').toUpperCase(),
      host: input.host,
      port: Number.parseInt(String(input.port), 10),
      username: input.username || null,
      password: input.password || null,
      // The country the vendor pull targeted (or the last check saw). Only a tie-breaker
      // for the launch geo lookup when the geo services disagree; never sent anywhere.
      country: (input.country || input.lastCountry || null)
    };
  }
  return null;
}

function buildProxyServerArgument(proxy) {
  if (!proxy) return null;
  // Map the type exactly: a wrong scheme (http:// for SOCKS) makes every request fail. http://,
  // https:// (TLS to the proxy) and socks5:// resolve DNS on the proxy side; Chromium's socks4:// uses
  // local DNS, which launchProfileSession refuses. This mapper stays exact for the proxy checker and tests.
  const t = String(proxy.type).toLowerCase();
  const protocol = t === 'socks5' ? 'socks5' : (t === 'socks4' ? 'socks4' : (t === 'https' ? 'https' : 'http'));
  return `${protocol}://${formatProxyHost(proxy.host)}:${proxy.port}`;
}

function seedFromString(value) {
  let hash = 0;
  const str = String(value || '');
  for (let i = 0; i < str.length; i += 1) hash = (str.charCodeAt(i) + ((hash << 5) - hash)) | 0;
  return Math.abs(hash) >>> 0;
}

function pick(arr, seed) {
  return arr[seed % arr.length];
}

function toInt(value, fallback) {
  const n = Number.parseInt(String(value), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const COUNTRY_LOCALE = {
  US: 'en-US', GB: 'en-GB', CA: 'en-CA', AU: 'en-AU', IE: 'en-IE',
  DE: 'de-DE', FR: 'fr-FR', ES: 'es-ES', IT: 'it-IT', NL: 'nl-NL',
  PT: 'pt-PT', BR: 'pt-BR', RU: 'ru-RU', PL: 'pl-PL', SE: 'sv-SE',
  SA: 'ar-SA', AE: 'ar-AE', EG: 'ar-EG', TR: 'tr-TR', IN: 'en-IN',
  PK: 'en-PK', JP: 'ja-JP', CN: 'zh-CN', KR: 'ko-KR', MX: 'es-MX'
};

// The acceptLanguage value for Emulation.setUserAgentOverride. Chrome uses it twice: navigator.languages
// is the string split on commas with nothing removed (Blink ParseAndSanitize), and the Accept-Language
// header is built from it by net::HttpUtil::GenerateAcceptLanguageHeader, which adds the q-values
// itself. So it must be the plain list: "en-US,en" gives navigator.languages ["en-US","en"] and the
// header "en-US,en;q=0.9". A q-value here ends up in navigator.languages ("en;q=0.9") and twice in the
// header ("en;q=0.9;q=0.9"). Workers read the same override.
function acceptLanguageOverride(langs) {
  const list = (Array.isArray(langs) ? langs : String(langs || '').split(','))
    .map((l) => String(l == null ? '' : l).split(';')[0].trim())
    .filter(Boolean);
  const unique = [...new Set(list)];
  return (unique.length ? unique : ['en-US']).join(',');
}

// The screen a profile reports, or null when its resolution is "Real" (no screen override anywhere,
// so the real screen stays consistent everywhere). A blank type keeps the old 1920x1080 default.
function profileScreenSize(profile = {}) {
  const type = String(profile.resolutionType || '').trim();
  if (/^real$/i.test(type)) return null;
  if (!type) return { width: 1920, height: 1080 };
  return { width: toInt(profile.resolutionW, 1920), height: toInt(profile.resolutionH, 1080) };
}

// Emulation.setDeviceMetricsOverride parameters for a profile, or null for none. Desktop leaves the
// window, viewport and devicePixelRatio real (0 = no override) and replaces only the screen, so
// window.screen, the device-width/device-height media features and resolution/devicePixelRatio
// agree. Android also sets the phone viewport and DPR. The anti-detect build spoofs everything but
// the screen natively, so it only gets the screen.
function deviceMetricsOverride({ screenW, screenH, mobileMetrics = null, nativeEngine = false } = {}) {
  if (mobileMetrics && !nativeEngine) {
    const m = mobileMetrics;
    return { width: m.width, height: m.height, deviceScaleFactor: m.deviceScaleFactor, mobile: true, screenWidth: m.width, screenHeight: m.height };
  }
  const w = toInt(screenW, 0);
  const h = toInt(screenH, 0);
  if (!w || !h) return null;
  return { width: 0, height: 0, deviceScaleFactor: 0, mobile: false, screenWidth: w, screenHeight: h };
}

// The OS bar a real screen reserves, so availHeight < height (equal values are a spoofing tell): Windows
// ~48 px taskbar at the bottom, macOS ~25 px menu bar on top (availTop 25), Linux (GNOME) ~32 px top bar.
// Phones have none. Same numbers as fingerprintScript.
function screenAvailArea(screenW, screenH, navPlatform) {
  const w = toInt(screenW, 0);
  const h = toInt(screenH, 0);
  if (!w || !h) return null;
  const plat = String(navPlatform || '');
  const isMac = plat.indexOf('Mac') !== -1;
  const isPhone = /armv|aarch|android/i.test(plat);
  const isLinux = !isPhone && plat.indexOf('Linux') !== -1;
  const reserve = isPhone ? 0 : (isMac ? 25 : (isLinux ? 32 : 48));
  return { availW: w, availH: Math.max(0, h - reserve), availLeft: 0, availTop: isMac ? 25 : 0 };
}

// navigator.deviceMemory values Chrome can report; a RAM size rounds down to the nearest.
const DEVICE_MEMORY_STEPS = [0.25, 0.5, 1, 2, 4, 8, 16, 32];
function floorDeviceMemory(gb) {
  const n = Number(gb);
  if (!Number.isFinite(n) || n <= 0) return null;
  let out = DEVICE_MEMORY_STEPS[0];
  for (const step of DEVICE_MEMORY_STEPS) if (step <= n) out = step;
  return out;
}

// Launch window size: the profile's resolution, but never beyond the avail area of the screen it claims
// (a window as big as the whole screen, taskbar included, cannot exist on a real desktop).
// A window is never smaller than MIN_LAUNCH_WINDOW either (a 1024x640 window is still a real one), but
// the floor never passes the screen the profile reports, so the window stays inside it.
const MIN_LAUNCH_WINDOW = Object.freeze({ width: 1024, height: 640 });
function launchWindowSize(winW, winH, screen) {
  const availW = screen && screen.availW > 0 ? screen.availW : 0;
  const availH = screen && screen.availH > 0 ? screen.availH : 0;
  const w = availW ? Math.min(winW, availW) : winW;
  const h = availH ? Math.min(winH, availH) : winH;
  return {
    width: Math.max(w, Math.min(MIN_LAUNCH_WINDOW.width, availW || MIN_LAUNCH_WINDOW.width)),
    height: Math.max(h, Math.min(MIN_LAUNCH_WINDOW.height, availH || MIN_LAUNCH_WINDOW.height))
  };
}

function osTokens(os) {
  const value = String(os || 'Windows').toLowerCase();
  if (value.includes('mac')) return { uaPlatform: 'Macintosh; Intel Mac OS X 10_15_7', navPlatform: 'MacIntel', chPlatform: 'macOS', chVersion: '14.0.0' };
  // Check iOS before linux/android. Real iOS browsers are WebKit, so a Blink engine cannot carry an iOS
  // identity coherently; Android is the closest one it can (Blink, mobile GPU pool, mobile deviceClass).
  if (value.includes('ios') || value.includes('iphone') || value.includes('ipad')) {
    console.warn('[SG][fp] profile OS "iOS" is not supported on a Chromium engine (real iOS browsers are WebKit); using an Android mobile identity instead so the profile is at least coherent.');
    return { uaPlatform: 'Linux; Android 13; Pixel 7', navPlatform: 'Linux armv8l', chPlatform: 'Android', chVersion: '13.0.0' };
  }
  if (value.includes('android')) return { uaPlatform: 'Linux; Android 13; Pixel 7', navPlatform: 'Linux armv8l', chPlatform: 'Android', chVersion: '13.0.0' };
  if (value.includes('linux')) return { uaPlatform: 'X11; Linux x86_64', navPlatform: 'Linux x86_64', chPlatform: 'Linux', chVersion: '' };
  return { uaPlatform: 'Windows NT 10.0; Win64; x64', navPlatform: 'Win32', chPlatform: 'Windows', chVersion: '15.0.0' };
}

function buildUserAgentBundle(profile, realMajor, realFullVersion, seed) {
  const os = osTokens(profile.os);
  // Coherence guard: the reported Chrome major must match the launched binary, since TLS (JA3/JA4),
  // HTTP/2 SETTINGS and JS features come from it. Report the binary's real version; the profile pin is
  // only a fallback when browser.version() is unreadable. Build digits are not visible on the wire.
  const pinned = String(profile.browserVersion || '').trim();
  const pinnedFull = /^\d+\.\d+\.\d+\.\d+$/.test(pinned) ? pinned : '';
  const pinnedMajor = (pinned && pinned.toLowerCase() !== 'auto')
    ? Number.parseInt((pinned.match(/\d+/) || [])[0] || '', 10)
    : NaN;
  const binaryVersionKnown = /^\d+\.\d/.test(String(realFullVersion || ''));
  const major = binaryVersionKnown
    ? realMajor
    : ((Number.isFinite(pinnedMajor) && pinnedMajor > 0) ? pinnedMajor : realMajor);
  const fullVersion = binaryVersionKnown
    ? realFullVersion
    : (pinnedFull || `${major}.0.0.0`);

  // Chromium-family brands share Chrome's engine, so the real Chromium major stays everywhere and only
  // the vendor's UA token and brand entry are added. Plain Chrome adds no token.
  const ident = buildBrandIdentity(profile.browserBrand, major, fullVersion);
  const userAgent = `Mozilla/5.0 (${os.uaPlatform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0${ident.uaInfix || ''} Safari/537.36${ident.uaSuffix || ''}`;

  const brands = ident.brands.map((b) => ({ brand: b.brand, version: b.version }));

  // Client-Hint platform metadata must match the spoofed OS and GPU, or Platform-Version/Arch contradict
  // the UA and WebGL renderer. Derived from the profile, not hardcoded.
  const platform = String(profile.os || '').toLowerCase();
  const verDigits = (v, fallback) => {
    const d = String(v == null ? '' : v).replace(/[^\d]/g, '');
    return d || fallback;
  };
  let platformVersion = os.chVersion;
  let architecture = 'x86';
  let bitness = '64';
  let model = '';
  if (platform.includes('mac')) {
    // macOS CH platformVersion mirrors the OS major (e.g. "14.0.0").
    platformVersion = `${verDigits(profile.osVersion, '14')}.0.0`;
    // Apple-Silicon GPUs ⇒ arm; reporting x86 on an M-series Mac is a dead giveaway.
    const isAppleSilicon = /apple\s*m\d/i.test(String(profile.webglRenderer || ''))
      || /apple/i.test(String(profile.webglVendor || ''));
    architecture = isAppleSilicon ? 'arm' : 'x86';
  } else if (platform.includes('android')) {
    platformVersion = `${verDigits(profile.osVersion, '13')}.0.0`;
    architecture = ''; // CH omits architecture/bitness on mobile
    bitness = '';
    model = 'Pixel 7';
  } else if (platform.includes('linux')) {
    platformVersion = ''; // Linux reports an empty platform version
  } else {
    // Windows: CH encodes the OS in platformVersion - Win11 ⇒ "15.0.0", Win10 ⇒ "10.0.0".
    platformVersion = /11/.test(verDigits(profile.osVersion, '11')) ? '15.0.0' : '10.0.0';
  }

  const userAgentMetadata = {
    brands,
    // fullVersionList carries the per-brand full version: "Chromium" / "Google
    // Chrome" report the real binary full version; vendor brands (Edge/Opera/…)
    // report their own (already computed in the identity bundle).
    fullVersionList: ident.brands.map((b) => ({
      brand: b.brand,
      version: b.brand === 'Chromium' || b.brand === 'Google Chrome' ? fullVersion : (b.full || `${b.version}.0.0.0`)
    })),
    platform: os.chPlatform,
    platformVersion,
    architecture,
    bitness,
    model,
    mobile: os.chPlatform === 'Android',
    wow64: false
  };

  return { userAgent, userAgentMetadata, navPlatform: os.navPlatform };
}

// ---- Native-engine gap filler ----
// fingerprint-chromium 148 exposes no speech voices (real Windows Chrome always has SAPI voices) and
// the host's real media devices. nativeGapScript fills only those two axes.
function randomGuardName() {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const chars = letters + letters.toUpperCase() + '0123456789';
  const bytes = crypto.randomBytes(13);
  let out = letters[bytes[0] % 26];
  const len = 6 + (bytes[1] % 6);
  for (let i = 0; i < len; i += 1) out += chars[bytes[2 + i] % chars.length];
  return out;
}

function nativeGapScript(fp, extras) {
  // Run-once guard: a per-launch random, non-enumerable name from the launcher (fp.guard), so neither
  // Object.keys nor a fixed-name probe like `'__sgn' in window` can single SoftGlaze out.
  const _guard = (fp && typeof fp.guard === 'string' && fp.guard) || ('_' + Math.random().toString(36).slice(2, 11));
  try {
    if (Object.getOwnPropertyDescriptor(window, _guard)) return;
    Object.defineProperty(window, _guard, { value: 1, enumerable: false, configurable: false, writable: false });
  } catch (e) {
    return; // cannot mark this document: skip rather than risk a double patch
  }

  // Patched functions must still report as native, or the override is the giveaway. (Tried 9 Dec 2026:
  // patching Function.prototype.toString instead, as fingerprintScript does, changed CreepJS's
  // "stealth" result on the anti-detect engine; this form leaves it as in a plain Chrome.)
  const markNative = (fn, name) => {
    try {
      Object.defineProperty(fn, 'name', { value: name, configurable: true });
      Object.defineProperty(fn, 'toString', {
        value: function () { return 'function ' + name + '() { [native code] }'; },
        configurable: true, writable: true
      });
    } catch (e) {}
    return fn;
  };

  // RAM: the engine reports the host's own deviceMemory. Defined as a getter on the prototype, like Chrome
  // (Object.getOwnPropertyNames(navigator) stays empty); secure contexts only, as in Chrome. Workers get
  // the same value from workerPreludeSource.
  if (fp && fp.memNative && 'deviceMemory' in navigator) {
    try {
      const mem = fp.memNative;
      Object.defineProperty(Navigator.prototype, 'deviceMemory', {
        get: markNative(Object.getOwnPropertyDescriptor({ get deviceMemory() { return mem; } }, 'deviceMemory').get, 'get deviceMemory'),
        set: undefined, enumerable: true, configurable: true
      });
    } catch (e) {}
  }

  // Screen: CDP already sets screen.width/height; the avail area, colour depth and position still come from
  // the host (avail == screen is a spoofing tell, a real desktop reserves the taskbar). Getters on
  // Screen.prototype, like Chrome.
  if (fp && fp.screenW && fp.screenH && fp.availW && typeof Screen !== 'undefined') {
    const defScreen = (name, value) => {
      try {
        if (!(name in screen)) return;
        Object.defineProperty(Screen.prototype, name, {
          get: markNative(Object.getOwnPropertyDescriptor({ get [name]() { return value; } }, name).get, 'get ' + name),
          set: undefined, enumerable: true, configurable: true
        });
      } catch (e) {}
    };
    defScreen('availWidth', fp.availW);
    defScreen('availHeight', fp.availH);
    defScreen('availLeft', fp.availLeft || 0);
    defScreen('availTop', fp.availTop || 0);
    defScreen('colorDepth', 24);
    defScreen('pixelDepth', 24);
  }

  if (fp && fp.speechVoices && window.speechSynthesis) {
    const primary = (fp.langs && fp.langs[0]) || 'en-US';
    const base = String(primary).split('-')[0];
    const fake = [
      { voiceURI: 'Google US English', name: 'Google US English', lang: 'en-US', localService: false, default: true },
      { voiceURI: 'Google UK English Female', name: 'Google UK English Female', lang: 'en-GB', localService: false, default: false },
      { voiceURI: 'Microsoft Natural', name: 'Microsoft Natural (' + base + ')', lang: primary, localService: true, default: false }
    ];
    try {
      const proto = Object.getPrototypeOf(window.speechSynthesis) || window.speechSynthesis;
      const orig = proto.getVoices;
      proto.getVoices = markNative(function () {
        const real = (function () { try { return orig.apply(this, arguments); } catch (e) { return []; } })();
        return real && real.length ? real : fake.map((v) => Object.assign({}, v));
      }, 'getVoices');
    } catch (e) {}
  }

  // Mirrors the enumerateDevices block in fingerprintScript, pre-grant and post-grant shapes included.
  // fp.mediaSet is generateMediaDevices()'s output: { os, isWindows, mic, spk, cam, hasCamera }
  // (labels, not counts).
  if (fp && fp.mediaDevices && navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
    try {
      const set = fp.mediaSet || {};
      const isWin = !!set.isWindows;
      const micLabel = set.mic || 'Microphone';
      const spkLabel = set.spk || 'Speakers';
      const camLabel = set.cam || 'Integrated Camera';
      // 64-hex persistent id from the profile seed (stable across launches).
      const mkId = (n) => {
        let h = ((fp.seed >>> 0) ^ (n * 2654435761)) >>> 0;
        let out = '';
        for (let i = 0; i < 64; i += 1) { h = (h * 1664525 + 1013904223) >>> 0; out += (h & 15).toString(16); }
        return out;
      };
      const gMicIn = mkId(11), gSpkOut = mkId(12), gCam = mkId(13);
      const micId = mkId(1), camId = mkId(2), spkId = mkId(3);

      let granted = false;
      const md = navigator.mediaDevices;
      // Defined on the prototype, non-enumerable: an own property would show in
      // Object.getOwnPropertyNames(navigator.mediaDevices), which real Chrome never does.
      const mdProto = Object.getPrototypeOf(md) || md;
      const defineOnMd = (name, fn) => {
        try { Object.defineProperty(mdProto, name, { value: fn, configurable: true, writable: true, enumerable: false }); }
        catch (e) { try { md[name] = fn; } catch (e2) {} }
      };
      // How many of each kind the profile shows (Media Device "Edit"; one of each otherwise).
      const mics = Array.isArray(set.mics) ? set.mics : [micLabel];
      const spks = Array.isArray(set.spks) ? set.spks : [spkLabel];
      const cams = Array.isArray(set.cams) ? set.cams : [camLabel];
      if (typeof md.getUserMedia === 'function') {
        const origGUM = md.getUserMedia.bind(md);
        defineOnMd('getUserMedia', markNative(function getUserMedia(constraints) {
          // A kind the profile has none of is "not found", as on a computer without that device.
          try {
            if (constraints && ((constraints.audio && !mics.length) || (constraints.video && !cams.length))) {
              return Promise.reject(new DOMException('Requested device not found', 'NotFoundError'));
            }
          } catch (e) { /* fall through to the real call */ }
          let p;
          try { p = origGUM.apply(md, arguments); } catch (e) { return Promise.reject(e); }
          // Observe on a separate chain and return the original promise: returning p.then(...) would put this
          // script's filename in the page's rejection stacks, a direct tell. The caller still gets p.
          try { p.then(() => { granted = true; }, () => {}); } catch (e) { /* ignore */ }
          return p;
        }, 'getUserMedia'));
      }

      const build = () => {
        const rows = [];
        const audioIn = (deviceId, label) => rows.push({ kind: 'audioinput', deviceId, groupId: gMicIn, label });
        const audioOut = (deviceId, label) => rows.push({ kind: 'audiooutput', deviceId, groupId: gSpkOut, label });
        if (granted) {
          // Default (and on Windows Communications) entries point at the first device of a kind; every
          // further device has its own ids. One of each keeps the ids it always had.
          if (mics.length) {
            audioIn('default', 'Default - ' + mics[0]);
            if (isWin) audioIn('communications', 'Communications - ' + mics[0]);
            mics.forEach((l, i) => rows.push({ kind: 'audioinput', deviceId: i ? mkId(100 + i) : micId, groupId: i ? mkId(110 + i) : gMicIn, label: l }));
          }
          cams.forEach((l, i) => rows.push({ kind: 'videoinput', deviceId: i ? mkId(200 + i) : camId, groupId: i ? mkId(210 + i) : gCam, label: l }));
          if (spks.length) {
            audioOut('default', 'Default - ' + spks[0]);
            if (isWin) audioOut('communications', 'Communications - ' + spks[0]);
            spks.forEach((l, i) => rows.push({ kind: 'audiooutput', deviceId: i ? mkId(300 + i) : spkId, groupId: i ? mkId(310 + i) : gSpkOut, label: l }));
          }
        } else {
          // Pre-grant: one endpoint per kind that has a device, empty deviceId + label, stable groupId -
          // precisely what real Chrome exposes before a permission grant.
          if (mics.length) audioIn('', '');
          if (cams.length) rows.push({ kind: 'videoinput', deviceId: '', groupId: gCam, label: '' });
          if (spks.length) audioOut('', '');
        }
        return rows;
      };

      defineOnMd('enumerateDevices', markNative(function enumerateDevices() {
        try {
          return Promise.resolve(build().map((d) => ({
            kind: d.kind, deviceId: d.deviceId, groupId: d.groupId, label: d.label,
            toJSON() { return { kind: this.kind, deviceId: this.deviceId, groupId: this.groupId, label: this.label }; }
          })));
        } catch (e) { return Promise.resolve([]); }
      }, 'enumerateDevices'));
    } catch (e) { /* never break the page over device spoofing */ }
  }

  // WebGL image noise, for a profile with WebGL image noise on whose engine runs with its own canvas
  // spoofing off (--disable-spoofing=canvas also turns off the engine's WebGL image noise: measured
  // 9 Dec 2026, two profiles with different seeds read identical WebGL pixels, the same as plain Chrome,
  // so every profile on a computer shared one WebGL image fingerprint). fp.webglJsNoise is set by the
  // launcher only in that case.
  // Which pixels change is a fixed function of the seed, of the pixel's place in the drawing buffer (GL
  // coordinates, origin bottom-left) and of its four neighbours, so readPixels, toDataURL, toBlob and
  // drawImage onto a 2D canvas all show the same image, whole or in part, on every read. A pixel can
  // change only where a GPU's own rounding shows: it and its four neighbours are opaque and, in the
  // chosen channel, its value lies strictly between theirs (a gradient or an antialiased edge); it then
  // moves one step and stays inside that range. Flat colour, hard two-colour edges and transparent
  // pixels never change, so a scene drawn in a few exact colours (Pixelscan draws one in two and counts
  // them) still reads in exactly those colours. Only the canvas's own drawing buffer is touched, never a
  // framebuffer a page renders into for its own work.
  if (fp && fp.webglJsNoise && typeof WebGLRenderingContext !== 'undefined' && typeof HTMLCanvasElement !== 'undefined') {
    try {
      const wseed = (fp.seed >>> 0) || 1;
      const pick = (gx, gy) => {
        let h = (Math.imul(gx + 1, 73856093) ^ Math.imul(gy + 1, 19349663) ^ wseed) >>> 0;
        h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
        h = (h ^ (h >>> 13)) >>> 0;
        return (h & 7) === 0 ? (h >>> 3) % 3 : -1;
      };
      // The noised value of channel ch of buffer pixel (gx, gy), or -1 to leave it. src holds RGBA rows
      // bottom-up for the buffer rectangle starting at (sx, sy), sw pixels wide and sh high; bw, bh are the
      // drawing buffer's size.
      const noisedValue = (src, sx, sy, sw, sh, bw, bh, gx, gy, ch) => {
        if (gx < 1 || gy < 1 || gx >= bw - 1 || gy >= bh - 1) return -1;
        if (gx - 1 < sx || gy - 1 < sy || gx + 1 >= sx + sw || gy + 1 >= sy + sh) return -1;
        const at = (x, y) => ((y - sy) * sw + (x - sx)) * 4;
        const i = at(gx, gy);
        if (src[i + 3] !== 255) return -1;
        const n = [at(gx - 1, gy), at(gx + 1, gy), at(gx, gy - 1), at(gx, gy + 1)];
        let lo = 256, hi = -1;
        for (let k = 0; k < 4; k += 1) {
          if (src[n[k] + 3] !== 255) return -1;
          const v = src[n[k] + ch];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        const v = src[i + ch];
        if (!(lo < v && v < hi)) return -1;
        return v + 1 < hi ? v + 1 : v - 1 > lo ? v - 1 : -1;
      };
      // Noise the w x h read at GL origin (x, y) held in px, judging each pixel on src (the same read with
      // a one-pixel border, starting at (sx, sy), sw x sh).
      const noise = (px, x, y, w, h, src, sx, sy, sw, sh, bw, bh) => {
        for (let r = 0; r < h; r += 1) {
          const gy = y + r;
          for (let c = 0; c < w; c += 1) {
            const gx = x + c;
            const ch = pick(gx, gy);
            if (ch < 0) continue;
            const nv = noisedValue(src, sx, sy, sw, sh, bw, bh, gx, gy, ch);
            if (nv >= 0) px[(r * w + c) * 4 + ch] = nv;
          }
        }
      };
      const GL1 = WebGLRenderingContext.prototype;
      const GL2 = typeof WebGL2RenderingContext !== 'undefined' ? WebGL2RenderingContext.prototype : null;
      const nativeRead = new Map();
      if (GL1.readPixels) nativeRead.set(GL1, GL1.readPixels);
      if (GL2 && GL2.readPixels) nativeRead.set(GL2, GL2.readPixels);
      const isGL2 = (gl) => Boolean(GL2) && gl instanceof WebGL2RenderingContext;
      const origReadOf = (gl) => (isGL2(gl) ? nativeRead.get(GL2) : nativeRead.get(GL1));
      // A plain RGBA / UNSIGNED_BYTE read of the canvas's own drawing buffer into a typed array.
      const plainRead = (gl, format, type) => {
        if (format !== gl.RGBA || type !== gl.UNSIGNED_BYTE) return false;
        if (isGL2(gl)) {
          if (gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) !== null) return false;
          if (gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING) !== null) return false;
          if (gl.getParameter(gl.PACK_ROW_LENGTH) || gl.getParameter(gl.PACK_SKIP_PIXELS) || gl.getParameter(gl.PACK_SKIP_ROWS)) return false;
        } else if (gl.getParameter(gl.FRAMEBUFFER_BINDING) !== null) return false;
        return true;
      };
      const patchRead = (proto) => {
        const orig = nativeRead.get(proto);
        if (!orig) return;
        // Method syntax: like a real built-in it has no .prototype and cannot be called with new. Seven
        // declared parameters, the length of the real readPixels.
        const fn = ({ readPixels(x, y, width, height, format, type, pixels) {
          const ret = orig.apply(this, arguments);
          try {
            if (pixels && typeof pixels === 'object' && (pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray)
              && width > 0 && height > 0 && plainRead(this, format, type)) {
              const off = typeof arguments[7] === 'number' ? arguments[7] : 0;
              const view = off ? pixels.subarray(off) : pixels;
              const X = x | 0, Y = y | 0, Wd = width | 0, Ht = height | 0;
              const bw = this.drawingBufferWidth, bh = this.drawingBufferHeight;
              const sx = Math.max(0, X - 1), sy = Math.max(0, Y - 1);
              const sw = Math.min(bw, X + Wd + 1) - sx, sh = Math.min(bh, Y + Ht + 1) - sy;
              if (view.length >= Wd * Ht * 4 && sw > 2 && sh > 2 && sw * sh <= 16777216) {
                const src = new Uint8Array(sw * sh * 4);
                orig.call(this, sx, sy, sw, sh, this.RGBA, this.UNSIGNED_BYTE, src);
                noise(view, X, Y, Wd, Ht, src, sx, sy, sw, sh, bw, bh);
              }
            }
          } catch (e) { /* the page keeps the engine's own pixels */ }
          return ret;
        } }).readPixels;
        proto.readPixels = markNative(fn, 'readPixels');
      };
      patchRead(GL1);
      if (GL2) patchRead(GL2);

      // Which canvases have a WebGL context, so their exports can carry the same noise.
      const glOf = new WeakMap();
      const CanvasProto = HTMLCanvasElement.prototype;
      const nGetContext = CanvasProto.getContext;
      CanvasProto.getContext = markNative(({ getContext(contextId) {
        const ctx = nGetContext.apply(this, arguments);
        try { if (ctx && (ctx instanceof WebGLRenderingContext || (GL2 && ctx instanceof WebGL2RenderingContext))) glOf.set(this, ctx); } catch (e) {}
        return ctx;
      } }).getContext, 'getContext');

      const nDrawImage = typeof CanvasRenderingContext2D !== 'undefined' ? CanvasRenderingContext2D.prototype.drawImage : null;
      // A 2D copy of a WebGL canvas with the noise, or null to leave it to the engine (no WebGL context, a
      // buffer that is not the canvas size, a huge canvas). The copy is the engine's own drawImage of the
      // canvas, so every pixel converts exactly as in the engine's export; only the noised pixels (opaque
      // ones) are then painted over it, from a layer that is fully transparent everywhere else, which leaves
      // the other pixels bit for bit as they were.
      const noisedCopy = (canvas) => {
        if (!nDrawImage) return null;
        const gl = glOf.get(canvas);
        if (!gl || (gl.isContextLost && gl.isContextLost())) return null;
        const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
        if (!w || !h || w !== canvas.width || h !== canvas.height || w * h > 16777216) return null;
        const g2 = isGL2(gl);
        const saved = g2
          ? { read: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), pack: gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING), row: gl.getParameter(gl.PACK_ROW_LENGTH), sp: gl.getParameter(gl.PACK_SKIP_PIXELS), sr: gl.getParameter(gl.PACK_SKIP_ROWS), al: gl.getParameter(gl.PACK_ALIGNMENT) }
          : { fb: gl.getParameter(gl.FRAMEBUFFER_BINDING), al: gl.getParameter(gl.PACK_ALIGNMENT) };
        const px = new Uint8Array(w * h * 4);
        try {
          if (g2) {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
            gl.pixelStorei(gl.PACK_ROW_LENGTH, 0); gl.pixelStorei(gl.PACK_SKIP_PIXELS, 0); gl.pixelStorei(gl.PACK_SKIP_ROWS, 0);
          } else gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
          origReadOf(gl).call(gl, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        } finally {
          if (g2) {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, saved.read); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, saved.pack);
            gl.pixelStorei(gl.PACK_ROW_LENGTH, saved.row); gl.pixelStorei(gl.PACK_SKIP_PIXELS, saved.sp); gl.pixelStorei(gl.PACK_SKIP_ROWS, saved.sr);
          } else gl.bindFramebuffer(gl.FRAMEBUFFER, saved.fb);
          gl.pixelStorei(gl.PACK_ALIGNMENT, saved.al);
        }
        const out = document.createElement('canvas');
        out.width = w; out.height = h;
        const c2 = out.getContext('2d');
        nDrawImage.call(c2, canvas, 0, 0);
        const layer = document.createElement('canvas');
        layer.width = w; layer.height = h;
        const lc = layer.getContext('2d');
        const img = lc.createImageData(w, h);
        const d = img.data;
        let any = false;
        for (let gy = 0; gy < h; gy += 1) {
          const dst = (h - 1 - gy) * w * 4;
          for (let gx = 0; gx < w; gx += 1) {
            const ch = pick(gx, gy);
            if (ch < 0) continue;
            const nv = noisedValue(px, 0, 0, w, h, w, h, gx, gy, ch);
            if (nv < 0) continue;
            const i = (gy * w + gx) * 4, o = dst + gx * 4;
            d[o] = px[i]; d[o + 1] = px[i + 1]; d[o + 2] = px[i + 2]; d[o + 3] = 255;
            d[o + ch] = nv;
            any = true;
          }
        }
        if (!any) return null;
        lc.putImageData(img, 0, 0);
        nDrawImage.call(c2, layer, 0, 0);
        return out;
      };
      const nToDataURL = CanvasProto.toDataURL;
      CanvasProto.toDataURL = markNative(({ toDataURL() {
        let copy = null;
        try { copy = glOf.has(this) ? noisedCopy(this) : null; } catch (e) { copy = null; }
        return nToDataURL.apply(copy || this, arguments);
      } }).toDataURL, 'toDataURL');
      const nToBlob = CanvasProto.toBlob;
      if (nToBlob) {
        CanvasProto.toBlob = markNative(({ toBlob(callback) {
          let copy = null;
          try { copy = glOf.has(this) ? noisedCopy(this) : null; } catch (e) { copy = null; }
          return nToBlob.apply(copy || this, arguments);
        } }).toBlob, 'toBlob');
      }
      if (typeof CanvasRenderingContext2D !== 'undefined') {
        const C2 = CanvasRenderingContext2D.prototype;
        C2.drawImage = markNative(({ drawImage(image, dx, dy) {
          if (image && glOf.has(image)) {
            let copy = null;
            try { copy = noisedCopy(image); } catch (e) { copy = null; }
            if (copy) { const args = Array.prototype.slice.call(arguments); args[0] = copy; return nDrawImage.apply(this, args); }
          }
          return nDrawImage.apply(this, arguments);
        } }).drawImage, 'drawImage');
      }
    } catch (e) { /* never break a page over WebGL noise */ }
  }

  // Fonts, WebGPU adapter info and WebRTC "Replace" (profileExtrasScript), which the binary does not do.
  if (typeof extras === 'function') { try { extras(fp, { markNative }); } catch (e) { /* never break the page */ } }
}

// Do Not Track is Chromium's own profile setting (pref enable_do_not_track, the "Send a Do Not Track
// request" switch; not one of the MAC-protected prefs, so a value written before launch is kept). With
// it on, Chromium itself sends DNT: 1 on navigations, subresources and dedicated, shared and service
// worker requests, and reports navigator.doNotTrack "1"; with it off, no header and null. Written for
// every Chromium engine. `value` is dntPrefToWrite's answer: '1', '0', or null to write nothing.
// (The default search provider cannot be seeded the same way: it is MAC-protected, so Chromium drops
// planted values; only enterprise policy works, and that shows "Managed by your organization".)
async function ensureDoNotTrackPref(userDataDir, value) {
  try {
    if (value !== '1' && value !== '0') return;

    const prefsPath = path.join(userDataDir, 'Default', 'Preferences');
    let prefs = {};
    let hadFile = false;
    try {
      prefs = JSON.parse(await fs.readFile(prefsPath, 'utf8'));
      hadFile = true;
    } catch (e) {
      // Tell "no file yet" (create one) from "exists but did not parse" (partial write or corruption):
      // writing {} in the second case would wipe the profile's whole Chromium preferences.
      if (e && e.code !== 'ENOENT') return;
      prefs = {};
    }
    if (hadFile && (!prefs || typeof prefs !== 'object' || Array.isArray(prefs))) return;

    const on = value === '1';
    if (hadFile && prefs.enable_do_not_track === on) return; // already right: no write
    prefs.enable_do_not_track = on;

    await fs.mkdir(path.dirname(prefsPath), { recursive: true });
    await fs.writeFile(prefsPath, JSON.stringify(prefs));
  } catch (e) { /* best-effort - DNT is not worth failing a launch over */ }
}

// Chrome's profile.cookie_controls_mode: 0 allow all, 1 block third-party, 2 block in Incognito only
// (Chrome's default). fingerprint-chromium defaults to 1, which worsens CAPTCHAs (they score with
// third-party cookies) and is unlike real Chrome, so use 2 unless the workspace blocks them (1).
const COOKIE_MODE_CHROME_DEFAULT = 2;
const COOKIE_MODE_BLOCK_THIRD_PARTY = 1;

function cookieControlsModeFor(browserSettings) {
  return browserSettings && browserSettings.blockThirdPartyCookies === true
    ? COOKIE_MODE_BLOCK_THIRD_PARTY
    : COOKIE_MODE_CHROME_DEFAULT;
}

async function ensureCookiePolicyPref(userDataDir, browserSettings) {
  try {
    const prefsPath = path.join(userDataDir, 'Default', 'Preferences');
    let prefs = {};
    let hadFile = false;
    try {
      prefs = JSON.parse(await fs.readFile(prefsPath, 'utf8'));
      hadFile = true;
    } catch (e) {
      // Same rule as ensureDoNotTrackPref: never overwrite a Preferences file that
      // exists but did not parse (that would wipe the profile's whole settings).
      if (e && e.code !== 'ENOENT') return;
      prefs = {};
    }
    if (hadFile && (!prefs || typeof prefs !== 'object' || Array.isArray(prefs))) return;
    const mode = cookieControlsModeFor(browserSettings);
    if (!prefs.profile || typeof prefs.profile !== 'object' || Array.isArray(prefs.profile)) prefs.profile = {};
    if (prefs.profile.cookie_controls_mode === mode) return; // already right: no write
    prefs.profile.cookie_controls_mode = mode;
    await fs.mkdir(path.dirname(prefsPath), { recursive: true });
    await fs.writeFile(prefsPath, JSON.stringify(prefs));
  } catch (e) { /* best-effort - a cookie preference is not worth failing a launch over */ }
}

// The profile's default search engine as its own protected setting (see chromiumSecurePrefs.js and
// searchEngines.js). Anti-detect Chromium only. Returns true when the setting is in place.
async function ensureDefaultSearchPref(userDataDir, engine) {
  try {
    const data = templateUrlData(engine);
    const res = await setProtectedPref(userDataDir, 'default_search_provider_data.template_url_data', data,
      { keepIf: (current) => sameEngineData(current, engine) });
    // Chromium also keeps an unprotected mirror of the engine in Preferences, and treats a protected value
    // that differs from that mirror as tampering (it resets to "No Search" and sets
    // default_search_provider.reset_occurred). A new engine therefore goes into the mirror as well.
    if (res === 'written') await writeSearchMirror(userDataDir, data);
    return Boolean(res);
  } catch (e) {
    console.warn('[SG][launch] default search setting not written:', e && e.message);
    return false;
  }
}

async function writeSearchMirror(userDataDir, data) {
  const prefsPath = path.join(userDataDir, 'Default', 'Preferences');
  let prefs = {};
  try { prefs = JSON.parse(await fs.readFile(prefsPath, 'utf8')); } catch (e) {
    if (e && e.code !== 'ENOENT') return; // never overwrite a Preferences file that did not parse
  }
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return;
  const dsp = (prefs.default_search_provider_data && typeof prefs.default_search_provider_data === 'object') ? prefs.default_search_provider_data : {};
  prefs.default_search_provider_data = { ...dsp, mirrored_template_url_data: data };
  const guid = (prefs.default_search_provider && typeof prefs.default_search_provider === 'object') ? prefs.default_search_provider : {};
  const { reset_occurred: _r, reset_time: _t, ...rest } = guid; // eslint-disable-line no-unused-vars
  prefs.default_search_provider = { ...rest, guid: data.synced_guid };
  await fs.mkdir(path.dirname(prefsPath), { recursive: true });
  await fs.writeFile(prefsPath, JSON.stringify(prefs));
}

// WebRTC's UDP must not bypass the proxy: STUN would reach the site's server from the real IP. Chrome
// stopped reading the --force-webrtc-ip-handling-policy switch (Chrome 157 no longer has it), so the
// policy goes into the profile's own setting, webrtc.ip_handling_policy (not a protected pref), before
// launch: 'disable_non_proxied_udp' with a proxy unless WebRTC is "Real", else Chrome's default.
function webrtcPolicyFor(hasProxy, mode) {
  return hasProxy && profileOptions.webrtcMode(mode) !== 'Real' ? 'disable_non_proxied_udp' : null;
}

async function ensureWebrtcPolicyPref(userDataDir, policy) {
  try {
    const prefsPath = path.join(userDataDir, 'Default', 'Preferences');
    let prefs = {};
    let hadFile = false;
    try {
      prefs = JSON.parse(await fs.readFile(prefsPath, 'utf8'));
      hadFile = true;
    } catch (e) {
      // Same rule as ensureDoNotTrackPref: never overwrite a Preferences file that exists but did not parse.
      if (e && e.code !== 'ENOENT') return;
      prefs = {};
    }
    if (hadFile && (!prefs || typeof prefs !== 'object' || Array.isArray(prefs))) return;
    const current = prefs.webrtc && typeof prefs.webrtc === 'object' ? prefs.webrtc.ip_handling_policy : undefined;
    if (!policy) {
      // Chrome's default: drop only the value SoftGlaze writes, so nothing else is touched.
      if (current !== 'disable_non_proxied_udp') return;
      delete prefs.webrtc.ip_handling_policy;
    } else {
      if (current === policy) return; // already right: no write
      if (!prefs.webrtc || typeof prefs.webrtc !== 'object' || Array.isArray(prefs.webrtc)) prefs.webrtc = {};
      prefs.webrtc.ip_handling_policy = policy;
    }
    await fs.mkdir(path.dirname(prefsPath), { recursive: true });
    await fs.writeFile(prefsPath, JSON.stringify(prefs));
  } catch (e) { /* best-effort; the page script still keeps the real IP out of the candidates */ }
}

// Page-side profile options shared by both Chromium engines: the standard engine's fingerprintScript and
// the anti-detect engine's nativeGapScript call it last, with their own native-looking helpers
// (api.markNative), and only once per document (their run-once guard). Self-contained: it is serialized
// with toString() and handed to them as their second argument, so it never needs eval.
//   fp.fontsHidden      Fonts > Custom: families websites must not see.
//   fp.webgpuInfo       WebGPU > Based on WebGL: GPUAdapterInfo vendor/architecture of the WebGL GPU.
//   fp.webrtcReplaceIp  WebRTC > Replace: the proxy's exit IP, shown as the profile's public address.
function profileExtrasScript(fp, api) {
  if (!fp || !api || typeof api.markNative !== 'function') return;
  const markNative = api.markNative;

  // ---- Fonts: websites see only the allowed fonts ----
  // Each hidden family gets a placeholder face in document.fonts. It loads from a font every computer
  // has but covers only U+10FFFF, a code point no text uses, so the family name now belongs to the
  // document and the installed font of that name is never used: DOM text and canvas measure with the
  // next font in the CSS list, exactly as when the font is not installed. A site's own web font of
  // that name still renders (its faces cover the real text). The placeholders are left out of
  // everything that lists document.fonts, and FontFace local("<hidden font>") fails to load.
  if (Array.isArray(fp.fontsHidden) && fp.fontsHidden.length) {
    try {
      const NativeFontFace = window.FontFace;
      const fontSet = (typeof document !== 'undefined' && document && document.fonts) || null;
      const SetProto = fontSet && Object.getPrototypeOf(fontSet);
      if (typeof NativeFontFace === 'function' && SetProto && typeof SetProto.add === 'function') {
        const shadows = new WeakSet();
        const shadowList = [];
        const nAdd = SetProto.add;
        const src = (Array.isArray(fp.fontsShadowSources) && fp.fontsShadowSources.length ? fp.fontsShadowSources : ['Arial', 'Helvetica', 'DejaVu Sans'])
          .map((n) => 'local("' + n + '")').join(', ');
        for (const name of fp.fontsHidden) {
          try {
            const face = new NativeFontFace(String(name), src, { unicodeRange: 'U+10FFFF' });
            shadows.add(face);
            shadowList.push(face);
            nAdd.call(fontSet, face);
          } catch (e) { /* a name the FontFace parser refuses: skip it */ }
        }
        const isShadow = (v) => shadows.has(v) || (Array.isArray(v) && shadows.has(v[0]));
        const redefine = (obj, name, fn) => {
          const d = Object.getOwnPropertyDescriptor(obj, name);
          if (!d || typeof d.value !== 'function') return;
          Object.defineProperty(obj, name, { value: markNative(fn, name), configurable: true, writable: true, enumerable: d.enumerable });
        };
        // values(), keys(), entries() and for...of share one native iterator type: skip placeholders in
        // its next(), so the iterator objects stay the browser's own.
        try {
          const ItProto = Object.getPrototypeOf(SetProto.values.call(fontSet));
          const nNext = ItProto && ItProto.next;
          if (typeof nNext === 'function') {
            redefine(ItProto, 'next', function next() {
              let r = nNext.apply(this, arguments);
              while (r && !r.done && isShadow(r.value)) r = nNext.apply(this, arguments);
              return r;
            });
          }
        } catch (e) { /* no iterator to adjust */ }
        const nForEach = SetProto.forEach;
        redefine(SetProto, 'forEach', function forEach(callback, thisArg) {
          if (typeof callback !== 'function') return nForEach.apply(this, arguments); // the native TypeError
          return nForEach.call(this, function (a, b, s) { if (!shadows.has(a)) return callback.call(thisArg, a, b, s); });
        });
        const nHas = SetProto.has;
        redefine(SetProto, 'has', function has(face) { return shadows.has(face) ? false : nHas.apply(this, arguments); });
        const nDelete = SetProto.delete;
        redefine(SetProto, 'delete', function (face) { return shadows.has(face) ? false : nDelete.apply(this, arguments); });
        const nClear = SetProto.clear;
        redefine(SetProto, 'clear', function clear() {
          const r = nClear.apply(this, arguments);
          if (this === fontSet) shadowList.forEach((f) => { try { nAdd.call(fontSet, f); } catch (e) {} });
          return r;
        });
        const sizeDesc = Object.getOwnPropertyDescriptor(SetProto, 'size');
        if (sizeDesc && typeof sizeDesc.get === 'function') {
          const nSize = sizeDesc.get;
          const getter = markNative(Object.getOwnPropertyDescriptor({ get size() {
            const n = nSize.call(this);
            return this === fontSet ? Math.max(0, n - shadowList.length) : n;
          } }, 'size').get, 'get size');
          Object.defineProperty(SetProto, 'size', { get: getter, configurable: true, enumerable: sizeDesc.enumerable });
        }
        // FontFace(name, 'local("<hidden font>")') looks the font up directly; point it at a name that
        // does not exist so it fails to load, as on a computer without that font. A local name is
        // matched to the longest known family it starts with ("Arial Narrow Bold" -> Arial Narrow).
        const known = [];
        (fp.fontsHidden || []).forEach((n) => known.push([String(n).toLowerCase(), true]));
        (fp.fontsAllowed || []).forEach((n) => known.push([String(n).toLowerCase(), false]));
        known.sort((a, b) => b[0].length - a[0].length);
        const squash = (s) => s.replace(/[\s_-]+/g, '');
        const hiddenLocal = (localName) => {
          const n = String(localName).trim().toLowerCase();
          const ns = squash(n);
          for (const [fam, hide] of known) {
            const fs = squash(fam);
            if (n === fam || n.startsWith(fam + ' ') || n.startsWith(fam + '-') || ns === fs || ns.startsWith(fs + 'mt') || ns.startsWith(fs + 'ps') || n.startsWith(fs + '-')) return hide;
          }
          return false;
        };
        const missing = 'local("' + (fp.fontsMissingLocal || 'NoSuchFont') + '")';
        const rewrite = (source) => String(source).replace(/local\(\s*(["']?)([^"')]+)\1\s*\)/gi, (m, q, name) => (hiddenLocal(name) ? missing : m));
        const Wrapped = function FontFace(family, source) {
          if (!new.target) return NativeFontFace.apply(this, arguments); // throws the native TypeError
          const args = Array.prototype.slice.call(arguments);
          if (typeof args[1] === 'string') args[1] = rewrite(args[1]);
          return Reflect.construct(NativeFontFace, args, new.target === Wrapped ? NativeFontFace : new.target);
        };
        Wrapped.prototype = NativeFontFace.prototype;
        try { Object.defineProperty(NativeFontFace.prototype, 'constructor', { value: Wrapped, configurable: true, writable: true }); } catch (e) {}
        markNative(Wrapped, 'FontFace');
        window.FontFace = Wrapped;
      }
    } catch (e) { /* never break the page over fonts */ }
  }

  // ---- WebGPU: adapter info that matches the profile's WebGL GPU ----
  // Chrome reports vendor and architecture and leaves device and description empty. The native getter
  // still runs first, so calling it on anything but a GPUAdapterInfo throws as it does in Chrome.
  if (fp.webgpuInfo && typeof GPUAdapterInfo !== 'undefined') {
    try {
      const P = GPUAdapterInfo.prototype;
      const values = { vendor: fp.webgpuInfo.vendor || '', architecture: fp.webgpuInfo.architecture || '', device: '', description: '' };
      Object.keys(values).forEach((k) => {
        const d = Object.getOwnPropertyDescriptor(P, k);
        if (!d || typeof d.get !== 'function') return;
        const nGet = d.get;
        const v = values[k];
        const getter = markNative(Object.getOwnPropertyDescriptor({ get [k]() { nGet.call(this); return v; } }, k).get, 'get ' + k);
        Object.defineProperty(P, k, { get: getter, configurable: true, enumerable: d.enumerable });
      });
    } catch (e) { /* leave WebGPU as it is */ }
  }

  // ---- WebRTC "Replace": the proxy's exit IP is the profile's public address ----
  // UDP that would bypass the proxy stays blocked (webrtc.ip_handling_policy), so the browser itself
  // gathers no host or STUN candidate. When gathering ends on a connection that has a STUN or TURN
  // server, the page is given one server-reflexive candidate with the proxy's exit IP, as a computer
  // behind that IP would show, and the local description lists it too.
  if (fp.webrtcReplaceIp && typeof window.RTCPeerConnection === 'function' && typeof RTCIceCandidate === 'function') {
    try {
      const IP = String(fp.webrtcReplaceIp);
      const isV6 = IP.indexOf(':') !== -1;
      const Base = window.RTCPeerConnection;
      const addListener = EventTarget.prototype.addEventListener;
      const getConfiguration = Base.prototype.getConfiguration;
      const nativeLocal = (() => {
        for (let p = Base.prototype; p; p = Object.getPrototypeOf(p)) {
          const d = Object.getOwnPropertyDescriptor(p, 'localDescription');
          if (d && d.get) return d.get;
        }
        return null;
      })();
      const added = new WeakMap(); // pc -> { sdpLine, port }
      const hasServer = (pc) => {
        try {
          const cfg = getConfiguration.call(pc) || {};
          return (cfg.iceServers || []).some((s) => [].concat((s && (s.urls || s.url)) || []).some((u) => /^(stuns?|turns?):/i.test(String(u))));
        } catch (e) { return false; }
      };
      const withCandidate = (pc, desc) => {
        const c = added.get(pc);
        if (!c || !desc || !desc.sdp || String(desc.sdp).indexOf(c.sdpLine) !== -1) return desc;
        try {
          const lines = String(desc.sdp).split('\r\n');
          const m = lines.findIndex((l) => l.indexOf('m=') === 0);
          if (m < 0) return desc;
          let end = lines.findIndex((l, i) => i > m && l.indexOf('m=') === 0);
          if (end < 0) end = lines.length;
          let at = -1;
          let cLine = -1;
          for (let i = m + 1; i < end; i += 1) {
            if (lines[i].indexOf('c=') === 0) { cLine = i; at = i + 1; }
            else if (lines[i].indexOf('a=candidate:') === 0) at = i + 1;
          }
          if (at < 0) at = m + 1;
          // No other candidate yet: the address and port of the section become this one, as in Chrome.
          if (cLine >= 0 && /^c=IN IP[46] (0\.0\.0\.0|::)$/.test(lines[cLine])) {
            lines[cLine] = (isV6 ? 'c=IN IP6 ' : 'c=IN IP4 ') + IP;
            lines[m] = lines[m].replace(/^(m=\S+ )9 /, '$1' + c.port + ' ');
          }
          lines.splice(at, 0, c.sdpLine);
          return new RTCSessionDescription({ type: desc.type, sdp: lines.join('\r\n') });
        } catch (e) { return desc; }
      };
      class ReplacedRTC extends Base {
        constructor(...args) {
          super(...args);
          const pc = this;
          // Registered first, so it sees the end of gathering before the page's own listeners do.
          addListener.call(pc, 'icecandidate', (ev) => {
            try {
              if (!ev || ev.candidate || added.has(pc) || !hasServer(pc)) return;
              const local = nativeLocal ? nativeLocal.call(pc) : null;
              const sdp = (local && local.sdp) || '';
              const ufrag = (/a=ice-ufrag:(\S+)/.exec(sdp) || [])[1] || '';
              const mid = (/a=mid:(\S+)/.exec(sdp) || [])[1] || '0';
              const port = 49152 + Math.floor(Math.random() * 16383);
              const foundation = String((Math.random() * 4294967295) >>> 0);
              const body = foundation + ' 1 udp 1677729535 ' + IP + ' ' + port + ' typ srflx raddr ' + (isV6 ? '::' : '0.0.0.0') + ' rport 0 generation 0';
              added.set(pc, { port, sdpLine: 'a=candidate:' + body + ' network-cost 999' });
              const candidate = new RTCIceCandidate({ candidate: 'candidate:' + body + ' ufrag ' + ufrag + ' network-cost 999', sdpMid: mid, sdpMLineIndex: 0, usernameFragment: ufrag || null });
              pc.dispatchEvent(new RTCPeerConnectionIceEvent('icecandidate', { candidate }));
            } catch (e) { /* the page still gets the end of gathering */ }
          });
        }
        get localDescription() { return withCandidate(this, super.localDescription); }
        get currentLocalDescription() { return withCandidate(this, super.currentLocalDescription); }
        get pendingLocalDescription() { return withCandidate(this, super.pendingLocalDescription); }
      }
      ['localDescription', 'currentLocalDescription', 'pendingLocalDescription'].forEach((k) => {
        const d = Object.getOwnPropertyDescriptor(ReplacedRTC.prototype, k);
        if (d && d.get) markNative(d.get, 'get ' + k);
      });
      markNative(ReplacedRTC, 'RTCPeerConnection');
      window.RTCPeerConnection = ReplacedRTC;
      if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = ReplacedRTC;
    } catch (e) { /* leave WebRTC as it is */ }
  }
}

function fingerprintScript(fp, extras) {
  // fingerprint-chromium spoofs at the binary level, so this JS layer must not run: a second,
  // differently derived spoof would contradict it, which is itself a detection signal.
  if (fp && fp.nativeEngine) return;
  // Chrome's own pages (new tab page, settings, DevTools, extension pages) are not websites: the
  // auto-attach registers this script on every tab, so leave those documents alone.
  try {
    if (/^(chrome|chrome-extension|chrome-search|chrome-untrusted|devtools|edge|brave|opera|vivaldi):$/i.test(location.protocol)) return;
  } catch (e) { /* no location (test sandbox): carry on */ }
  // Run once per document: the script lands via both evaluateOnNewDocument and CDP auto-attach, and
  // running twice double-wraps Worker. The marker is a non-enumerable window property with a random
  // per-launch name (fp.guard), so no key listing or fixed-name probe can detect SoftGlaze.
  const _guard = (fp && typeof fp.guard === 'string' && fp.guard) || ('_' + Math.random().toString(36).slice(2, 11));
  try {
    if (Object.getOwnPropertyDescriptor(window, _guard)) return;
    Object.defineProperty(window, _guard, { value: 1, enumerable: false, configurable: false, writable: false });
  } catch (e) {
    return; // cannot mark this document: skip rather than risk a double patch
  }
  // Patched functions must still report as native, through Function.prototype.toString.call(fn) too.
  // Function.prototype.toString becomes a Proxy around Chrome's own native toString: it answers
  // "[native code]" for the functions this script patched and hands every other call to the real one.
  // Until 1.0.38 it was replaced by a plain JavaScript function, which CreepJS's prototype test reads as
  // a lie on every built-in (1621 lies in 1508 of 2398 properties, "33% headless", "20% stealth" on the
  // real Chrome engine). A Proxy keeps the native function's own behaviour (no .prototype, not
  // constructible, name "toString", same TypeError for a non-function this), so only the properties the
  // profile really changes are reported (14 Dec 2026).
  const _patched = new WeakSet();
  const _nativeToString = Function.prototype.toString;
  const _toString = new Proxy(_nativeToString, {
    apply(target, thisArg, args) {
      if (_patched.has(thisArg)) return 'function ' + (thisArg.name || '') + '() { [native code] }';
      try {
        return Reflect.apply(target, thisArg, args);
      } catch (err) {
        // The native TypeError, minus this trap's own frame. Called through an object whose prototype is
        // toString itself, Chrome names the frame "Function.toString", so say the same.
        try {
          const lines = String(err.stack).split('\n').filter((l) => !/^\s*at (Object\.apply|Reflect\.apply) /.test(l));
          if (lines[1] && Object.getPrototypeOf(thisArg) === _toString) lines[1] = lines[1].replace('at Object.toString ', 'at Function.toString ');
          Object.defineProperty(err, 'stack', { value: lines.join('\n'), configurable: true, writable: true });
        } catch (e) { /* keep the error as thrown */ }
        throw err;
      }
    },
    // A prototype chain that leads back to the function is refused, as Chrome refuses it for the native
    // one; a Proxy target alone would accept it and then recurse forever on the next lookup.
    setPrototypeOf(target, proto) {
      for (let o = proto; o; o = Object.getPrototypeOf(o)) if (o === _toString || o === target) return false;
      return Reflect.setPrototypeOf(target, proto);
    }
  });
  _patched.add(_toString);
  try {
    Object.defineProperty(Function.prototype, 'toString', { value: _toString, configurable: true, writable: true });
  } catch (e) {}
  const markNative = (fn, name) => {
    try { if (name) Object.defineProperty(fn, 'name', { value: name, configurable: true }); } catch (e) {}
    try { _patched.add(fn); } catch (e) {}
    return fn;
  };

  // Spoofed accessors go on the prototype, as in real Chrome, with a getter that reports [native code]
  // and is named "get <prop>"; instance properties leak via Object.getOwnPropertyNames(navigator).
  // Falls back to the instance when the prototype lacks the property.
  const define = (obj, prop, value) => {
    try {
      const proto = Object.getPrototypeOf(obj);
      const onProto = proto && Object.getOwnPropertyDescriptor(proto, prop);
      const target = onProto ? proto : obj;
      const existing = onProto || Object.getOwnPropertyDescriptor(obj, prop);
      // An accessor-shorthand getter: no .prototype and not constructible, like the native one.
      const getter = markNative(Object.getOwnPropertyDescriptor({ get [prop]() { return value; } }, prop).get, 'get ' + prop);
      Object.defineProperty(target, prop, { get: getter, configurable: true, enumerable: existing ? existing.enumerable : true });
    } catch (e) {
      try { Object.defineProperty(obj, prop, { get: () => value, configurable: true }); } catch (e2) {}
    }
  };

  try {
    // Touch navigator.webdriver only when it reports true: on a fixed DevTools port Chrome already reports
    // false, and replacing the native getter alone triggered a Google Search CAPTCHA on every run.
    if (navigator.webdriver === true) define(navigator, 'webdriver', false);
  } catch (e) {}

  if (fp.langs && fp.langs.length) {
    define(navigator, 'languages', Object.freeze(fp.langs.slice()));
    define(navigator, 'language', fp.langs[0]);
  }
  if (fp.navPlatform) define(navigator, 'platform', fp.navPlatform);
  if (fp.cores) define(navigator, 'hardwareConcurrency', fp.cores);
  if (fp.mem) define(navigator, 'deviceMemory', fp.mem);

  // ---- Chromium-family brand identity ----
  // UA and Sec-CH-UA brands are set via CDP. navigator.vendor stays "Google Inc."; vendor globals are
  // added so the claimed brand exists in the page (Brave with no navigator.brave is a mismatch).
  try {
    if (typeof fp.brandVendor === 'string') define(navigator, 'vendor', fp.brandVendor);
    var _inj = fp.brandInject || [];
    if (_inj.indexOf('brave') !== -1 && !('brave' in navigator)) {
      var _brave = { isBrave: markNative(function isBrave() { return Promise.resolve(true); }, 'isBrave') };
      Object.defineProperty(navigator, 'brave', { value: Object.freeze(_brave), configurable: true, enumerable: true });
    }
    if (_inj.indexOf('opr') !== -1 && !window.opr) {
      Object.defineProperty(window, 'opr', { value: { addons: { installExtension: markNative(function installExtension() {}, 'installExtension') } }, configurable: true });
    }
    // Vivaldi exposes no stable page-level global by default - its identity is the
    // UA/Client-Hints layer only, so there's nothing extra to inject here.
  } catch (e) {}

  if (fp.screenW && fp.screenH) {
    define(screen, 'width', fp.screenW);
    define(screen, 'height', fp.screenH);
    // Reserve the OS task/menu bar so availHeight < height (equal values are a spoofing tell), per OS:
    // Windows ~48px bottom taskbar, macOS ~25px top menu bar (availTop 25), Linux (GNOME) ~32px top bar.
    var _navp = String(fp.navPlatform || '');
    var _isMac = _navp.indexOf('Mac') !== -1;
    var _isLin = _navp.indexOf('Linux') !== -1;
    var _reserve = _isMac ? 25 : (_isLin ? 32 : 48);
    define(screen, 'availWidth', fp.screenW);
    define(screen, 'availHeight', Math.max(0, fp.screenH - _reserve));
    try {
      define(screen, 'availLeft', 0);
      define(screen, 'availTop', _isMac ? 25 : 0);
      // colorDepth/pixelDepth are 24 on virtually every real display; pin them so an
      // uncontrolled host value can't vary (and pair the two, which real browsers do).
      define(screen, 'colorDepth', 24);
      define(screen, 'pixelDepth', 24);
    } catch (e) {}
  }

  // ---- Timezone spoof ----
  // Windows Chrome ignores TZ and CDP setTimezoneOverride races new tabs' first document, so the real
  // OS zone leaks. Date/Intl are overridden in-page; fp.timezone is the proxy's IANA zone.
  if (fp.timezone) {
    try {
      const TZ = fp.timezone;
      const OrigDTF = Intl.DateTimeFormat;
      const partFmt = new OrigDTF('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const offsetFor = (date) => {
        try {
          const p = {};
          partFmt.formatToParts(date).forEach((x) => { if (x.type !== 'literal') p[x.type] = x.value; });
          const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
          return Math.round((date.getTime() - asUTC) / 60000);
        } catch (e) { return 0; }
      };
      // getTimezoneOffset → the proxy zone's offset (minutes, UTC-relative sign).
      const origGetOffset = Date.prototype.getTimezoneOffset;
      Date.prototype.getTimezoneOffset = markNative(function () {
        const v = offsetFor(this);
        return Number.isFinite(v) ? v : origGetOffset.call(this);
      }, 'getTimezoneOffset');
      // Intl.DateTimeFormat → default unspecified timeZone to TZ and report it.
      const WrappedDTF = markNative(function (locales, options) {
        const opts = Object.assign({}, options);
        if (!opts.timeZone) opts.timeZone = TZ;
        return new OrigDTF(locales, opts);
      }, 'DateTimeFormat');
      WrappedDTF.prototype = OrigDTF.prototype;
      // Real Chrome: Intl.DateTimeFormat.prototype.constructor === Intl.DateTimeFormat.
      // Point the shared prototype's constructor at the wrapper so that identity holds.
      try { Object.defineProperty(OrigDTF.prototype, 'constructor', { value: WrappedDTF, configurable: true, writable: true }); } catch (e) {}
      WrappedDTF.supportedLocalesOf = markNative(OrigDTF.supportedLocalesOf.bind(OrigDTF), 'supportedLocalesOf');
      const origResolved = OrigDTF.prototype.resolvedOptions;
      // The host's real zone, captured before wrapping, tells an implicit (host-default) formatter from
      // one built with an explicit timeZone.
      let HOST_TZ = '';
      try { HOST_TZ = origResolved.call(new OrigDTF()).timeZone; } catch (e) {}
      OrigDTF.prototype.resolvedOptions = markNative(function () {
        const r = origResolved.apply(this, arguments);
        // Rewrite only when the formatter resolved to the host zone. An explicit zone such as {timeZone:'UTC'}
        // must stay: reporting the proxy zone there contradicts format() and breaks legitimate date code.
        try { if (r && HOST_TZ && r.timeZone === HOST_TZ) r.timeZone = TZ; } catch (e) {}
        return r;
      }, 'resolvedOptions');
      Intl.DateTimeFormat = WrappedDTF;
      // Date string methods that embed the zone (whoer reads these). Reproduce V8's exact toString format:
      // "Sun Jul 05 2026 12:00:00 GMT-0700 (Pacific Daylight Time)": no commas, long zone name last.
      const longZoneName = (date) => {
        try {
          const parts = new OrigDTF('en-US', { timeZone: TZ, timeZoneName: 'long' }).formatToParts(date);
          const z = parts.find((x) => x.type === 'timeZoneName');
          return z ? z.value : '';
        } catch (e) { return ''; }
      };
      Date.prototype.toString = markNative(function () {
        if (Number.isNaN(this.getTime())) return 'Invalid Date';
        const off = offsetFor(this);
        const sign = off <= 0 ? '+' : '-';
        const abs = Math.abs(off);
        const hh = String(Math.floor(abs / 60)).padStart(2, '0');
        const mm = String(abs % 60).padStart(2, '0');
        const P = {};
        try {
          new OrigDTF('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
            .formatToParts(this).forEach((x) => { if (x.type !== 'literal') P[x.type] = x.value; });
        } catch (e) {}
        const hourStr = (P.hour === '24') ? '00' : (P.hour || '00'); // V8 renders midnight as 00, not 24
        const core = `${P.weekday} ${P.month} ${P.day} ${P.year} ${hourStr}:${P.minute}:${P.second}`;
        const zone = longZoneName(this);
        return `${core} GMT${sign}${hh}${mm}${zone ? ' (' + zone + ')' : ''}`;
      }, 'toString');
    } catch (e) {}
  }

  // ---- Web Worker spoofing ----
  // Workers start a fresh realm that reports the real cores and memory, and CreepJS flags the mismatch.
  // Worker/SharedWorker are wrapped so each worker first runs a prelude with the same overrides; the
  // wrapper loads the worker from a blob: URL, which a site can see in the worker's location. When the
  // launcher's CDP auto-attach covers dedicated workers (fp.dedicatedWorkersViaCdp), it sets their
  // values before they start (see attachFingerprintToNewTargets) and Worker stays native. Chrome does
  // not hold shared workers for that auto-attach, so SharedWorker keeps the wrapper.
  try {
    var workerData = {
      hardwareConcurrency: fp.cores || undefined,
      deviceMemory: fp.mem || undefined,
      languages: (fp.langs && fp.langs.length) ? fp.langs.slice() : undefined,
      language: (fp.langs && fp.langs.length) ? fp.langs[0] : undefined,
      platform: fp.navPlatform || undefined,
      // OffscreenCanvas WebGL runs in the worker realm too; without these the worker reports the real GPU.
      webglVendor: (fp.noise && fp.noise.webgl) ? (fp.webglVendor || undefined) : undefined,
      webglRenderer: (fp.noise && fp.noise.webgl) ? (fp.webglRenderer || undefined) : undefined,
      // The worker realm reads timezone from the OS too - spoof it there as well
      // so the worker's zone matches the main thread / proxy.
      timezone: fp.timezone || undefined,
      // The page's UA is already the CDP override here. Shared workers keep the real UA string under
      // that override (their Client Hints follow it), so the prelude sets it when it differs.
      userAgent: (function () { try { return navigator.userAgent || undefined; } catch (e) { return undefined; } })(),
      // Brave reports GPC in workers too (WorkerNavigator), so a worker matches its page.
      globalPrivacyControl: fp.gpc ? true : undefined
    };
    // Runs first in every worker realm; must be a self-contained literal.
    var prelude = '(function(){' +
      // Native-code mask inside the worker realm too, or a worker probe reads patched toString() as source.
      // Navigator overrides go on the prototype so hasOwnProperty stays false.
      'var _o=Function.prototype.toString,_p=new WeakSet();' +
      'var _t=function toString(){return _p.has(this)?"function "+(this.name||"")+"() { [native code] }":_o.call(this);};' +
      'try{Object.defineProperty(_t,"name",{value:"toString"});}catch(e){}' +
      'try{Object.defineProperty(Function.prototype,"toString",{value:_t,configurable:true,writable:true});}catch(e){}_p.add(_t);' +
      'var mk=function(f,n){try{if(n)Object.defineProperty(f,"name",{value:n});}catch(e){}_p.add(f);return f;};' +
      'var o=' + JSON.stringify(workerData) + ';' +
      'var d=function(p,v){if(v===undefined||v===null)return;var pr=Object.getPrototypeOf(navigator)||navigator;try{Object.defineProperty(pr,p,{get:mk(function(){return v;},"get "+p),configurable:true});}catch(e){}};' +
      'd("hardwareConcurrency",o.hardwareConcurrency);d("deviceMemory",o.deviceMemory);' +
      'd("languages",o.languages);d("language",o.language);d("platform",o.platform);' +
      'if(o.userAgent&&navigator.userAgent!==o.userAgent){d("userAgent",o.userAgent);d("appVersion",o.userAgent.slice(o.userAgent.indexOf("/")+1));}' +
      // A new attribute (Chrome workers have none): enumerable, with a non-constructible getter, as in Brave.
      'if(o.globalPrivacyControl===true&&navigator.globalPrivacyControl!==true){try{Object.defineProperty(Object.getPrototypeOf(navigator)||navigator,"globalPrivacyControl",' +
      '{get:mk(Object.getOwnPropertyDescriptor({get globalPrivacyControl(){return true;}},"globalPrivacyControl").get,"get globalPrivacyControl"),configurable:true,enumerable:true});}catch(e){}}' +
      'try{var pg=function(proto){if(!proto)return;var g=proto.getParameter;proto.getParameter=mk(function(p){' +
      'if(o.webglVendor&&p===37445)return o.webglVendor;if(o.webglRenderer&&p===37446)return o.webglRenderer;' +
      'return g.apply(this,arguments);},"getParameter");};' +
      'if(typeof WebGLRenderingContext!=="undefined")pg(WebGLRenderingContext.prototype);' +
      'if(typeof WebGL2RenderingContext!=="undefined")pg(WebGL2RenderingContext.prototype);}catch(e){}' +
      'try{if(o.timezone){var TZ=o.timezone,ODTF=Intl.DateTimeFormat,' +
      'pf=new ODTF("en-US",{timeZone:TZ,hourCycle:"h23",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"}),' +
      'ofs=function(d){try{var pp={};pf.formatToParts(d).forEach(function(x){if(x.type!=="literal")pp[x.type]=x.value;});' +
      'var u=Date.UTC(+pp.year,+pp.month-1,+pp.day,+pp.hour,+pp.minute,+pp.second);return Math.round((d.getTime()-u)/60000);}catch(e){return 0;}};' +
      'Date.prototype.getTimezoneOffset=mk(function(){return ofs(this);},"getTimezoneOffset");' +
      'var WD=function(l,op){op=Object.assign({},op);if(!op.timeZone)op.timeZone=TZ;return new ODTF(l,op);};' +
      'WD.prototype=ODTF.prototype;WD.supportedLocalesOf=ODTF.supportedLocalesOf.bind(ODTF);' +
      'var orz=ODTF.prototype.resolvedOptions;ODTF.prototype.resolvedOptions=mk(function(){var r=orz.apply(this,arguments);try{r.timeZone=TZ;}catch(e){}return r;},"resolvedOptions");' +
      'Intl.DateTimeFormat=WD;}}catch(e){}' +
      '})();';

    var wrapWorker = function (Native) {
      if (!Native) return Native;
      var Wrapped = function (url, options) {
        try {
          var abs = String(url);
          try { abs = new URL(url, (self.location && self.location.href) || undefined).href; } catch (e) {}
          var isModule = options && options.type === 'module';
          var loader = isModule
            ? 'import(' + JSON.stringify(abs) + ');'
            : 'importScripts(' + JSON.stringify(abs) + ');';
          var boot = prelude + '\n' + loader;
          var blobUrl = URL.createObjectURL(new Blob([boot], { type: 'text/javascript' }));
          return new Native(blobUrl, options);
        } catch (e) {
          // Any failure → fall back to the native worker so the site never breaks.
          return new Native(url, options);
        }
      };
      try {
        Wrapped.prototype = Native.prototype;
        // Use markNative rather than an own toString: CreepJS probes Function.prototype.toString.call(Worker),
        // and real Chrome's Worker has no own toString property.
        markNative(Wrapped, Native.name);
        try { Object.defineProperty(Native.prototype, 'constructor', { value: Wrapped, configurable: true, writable: true }); } catch (e) {}
      } catch (e) {}
      return Wrapped;
    };

    if (typeof Worker !== 'undefined' && !fp.dedicatedWorkersViaCdp) window.Worker = wrapWorker(window.Worker);
    if (typeof SharedWorker !== 'undefined') window.SharedWorker = wrapWorker(window.SharedWorker);
  } catch (e) {}

  let s = fp.seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };

if (fp.noise.canvas) {
    // Left empty: canvas and WebGL uniqueness come from the --use-angle/--use-gl flags at launch,
    // since Pixelscan detects JS canvas tampering.
  }
  const patchGL = (proto) => {
    if (!proto) return;
    const orig = proto.getParameter;
    proto.getParameter = markNative(function getParameter(pname) {
      if (fp.webglVendor && pname === 37445) return fp.webglVendor;
      if (fp.webglRenderer && pname === 37446) return fp.webglRenderer;
      return orig.apply(this, arguments);
    }, 'getParameter');
  };
  if (fp.noise.webgl) {
    patchGL(window.WebGLRenderingContext && WebGLRenderingContext.prototype);
    patchGL(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype);

    // Perturb WebGL readPixels, the image CreepJS/browserleaks hash: seed-keyed so reads stay stable,
    // one low bit on a 64-pixel prefix so output looks unchanged. getParameter limits are not spoofed;
    // values inconsistent with the reported renderer would create new mismatches.
    const wseed = (fp.seed >>> 0) || 1;
    const patchReadPixels = (proto) => {
      if (!proto || !proto.readPixels) return;
      const origRead = proto.readPixels;
      proto.readPixels = markNative(function readPixels(x, y, w, h, format, type, pixels) {
        const ret = origRead.apply(this, arguments);
        try {
          if (pixels && pixels.length && (pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray)) {
            const limit = Math.min(pixels.length, 256);
            for (let i = 0; i < limit; i += 4) {
              pixels[i] = pixels[i] ^ (((wseed ^ ((i + 1) * 2654435761)) >>> 0) & 1);
            }
          }
        } catch (e) {}
        return ret;
      }, 'readPixels');
    };
    patchReadPixels(window.WebGLRenderingContext && WebGLRenderingContext.prototype);
    patchReadPixels(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype);
  }

  if (fp.noise.audio && window.AudioBuffer) {
    // Deterministic, seed-derived perturbation (stable across reads - an unstable
    // audio fingerprint is a tell, same as canvas).
    const aseed = (fp.seed >>> 0) || 1;
    const origGetChannelData = AudioBuffer.prototype.getChannelData;
    // getChannelData returns the same live Float32Array per channel, so perturbing on every call would
    // drift across reads (an unstable fingerprint). Perturb each array once and still return it.
    const _perturbedAudio = new WeakSet();
    AudioBuffer.prototype.getChannelData = markNative(function getChannelData() {
      const buf = origGetChannelData.apply(this, arguments);
      try {
        if (buf && buf.length && !_perturbedAudio.has(buf)) {
          const limit = Math.min(buf.length, 600);
          for (let i = 0; i < limit; i += 1) {
            const u = ((aseed ^ ((i + 1) * 40503)) >>> 0) / 4294967296;
            buf[i] = buf[i] + (u - 0.5) * 1e-7;
          }
          _perturbedAudio.add(buf);
        }
      } catch (e) {}
      return buf;
    }, 'getChannelData');
  }

  // The AnalyserNode spectrum is a separate audio-fingerprint surface from getChannelData (browserleaks
  // probes both). Same seed-keyed tiny perturbation: stable per read, unique per profile.
  if (fp.noise.audio && window.AnalyserNode) {
    const a2 = (fp.seed >>> 0) || 1;
    const origFloat = AnalyserNode.prototype.getFloatFrequencyData;
    if (origFloat) {
      AnalyserNode.prototype.getFloatFrequencyData = markNative(function getFloatFrequencyData(arr) {
        origFloat.apply(this, arguments);
        try {
          const limit = Math.min(arr.length, 64);
          for (let i = 0; i < limit; i += 1) {
            const u = ((a2 ^ ((i + 1) * 374761393)) >>> 0) / 4294967296;
            arr[i] = arr[i] + (u - 0.5) * 1e-4;
          }
        } catch (e) {}
      }, 'getFloatFrequencyData');
    }
    const origByte = AnalyserNode.prototype.getByteFrequencyData;
    if (origByte) {
      AnalyserNode.prototype.getByteFrequencyData = markNative(function getByteFrequencyData(arr) {
        origByte.apply(this, arguments);
        try {
          for (let i = 0; i < Math.min(arr.length, 64); i += 8) {
            arr[i] = Math.max(0, Math.min(255, arr[i] ^ ((a2 >> (i & 7)) & 1)));
          }
        } catch (e) {}
      }, 'getByteFrequencyData');
    }
  }

  if (fp.noise.clientRects) {
    // Jitter keyed to the rect's own geometry: the same element reads the same value every time,
    // but values differ per profile.
    const cr = (fp.seed >>> 0) || 1;
    const jitter = (base) => {
      const u = ((cr ^ (Math.round((base + 1) * 1000) * 2246822519)) >>> 0) / 4294967296;
      return (u - 0.5) * 0.02;
    };
    const origRect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = markNative(function getBoundingClientRect() {
      const r = origRect.apply(this, arguments);
      try { return new DOMRect(r.x + jitter(r.x), r.y + jitter(r.y), r.width + jitter(r.width), r.height + jitter(r.height)); } catch (e) { return r; }
    }, 'getBoundingClientRect');
  }

  if (fp.webrtcMode === 'Disabled') {
    try {
      window.RTCPeerConnection = undefined;
      window.webkitRTCPeerConnection = undefined;
      if (navigator.mediaDevices) {
        navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('WebRTC disabled', 'NotAllowedError'));
      }
    } catch (e) {}
  }

  // WebRTC can leak the real IP in ICE candidates even when HTTP is proxied. Every path a page can read
  // a candidate from is sanitized, localDescription getters included: public IPs become the proxy IP
  // when known, else the candidate is dropped. RTCPeerConnection stays (removal is more detectable).
  if (fp.webrtcProtect) {
    const Native = window.RTCPeerConnection || window.webkitRTCPeerConnection;
    if (Native) {
      const PROXY_IP = fp.webrtcPublicIp || null;
      const IPV4_G = /\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/g;
      const isPrivate = (ip) => {
        const p = ip.split('.').map(Number);
        if (p[0] === 10 || p[0] === 127) return true;
        if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
        if (p[0] === 192 && p[1] === 168) return true;
        if (p[0] === 169 && p[1] === 254) return true;
        if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true; // CGNAT
        return ip === '0.0.0.0';
      };
      // Rewrite every public IPv4 to the proxy IP (private and loopback untouched).
      const sanitize = (text) => {
        if (!text) return text;
        return String(text).replace(IPV4_G, (ip) => (isPrivate(ip) || !PROXY_IP) ? ip : (ip === PROXY_IP ? ip : PROXY_IP));
      };
      // true ⇒ this string exposes a public IP that isn't the proxy IP → must hide.
      const leaks = (str) => {
        const ips = String(str || '').match(IPV4_G) || [];
        for (let i = 0; i < ips.length; i++) {
          if (isPrivate(ips[i])) continue;
          if (PROXY_IP && ips[i] === PROXY_IP) continue;
          return true;
        }
        return false;
      };
      // Strip whole "a=candidate:" lines that would still leak when we have no proxy
      // IP to rewrite to; otherwise rewrite the public IP inside them to the proxy IP.
      const sanitizeSdp = (sdp) => {
        if (!sdp) return sdp;
        const out = [];
        const lines = String(sdp).split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (/^a=candidate:/.test(line) && leaks(line) && !PROXY_IP) continue; // drop leaking candidate
          if (/^a=candidate:.*\.local\s/.test(line)) continue;
          out.push(PROXY_IP ? sanitize(line) : line);
        }
        return out.join('\r\n');
      };
      const cleanDesc = (desc) => {
        if (!desc || !desc.sdp || !leaks(desc.sdp)) return desc;
        try { return new RTCSessionDescription({ type: desc.type, sdp: sanitizeSdp(desc.sdp) }); }
        catch (e) { try { return { type: desc.type, sdp: sanitizeSdp(desc.sdp) }; } catch (e2) { return desc; } }
      };
      // Returns the event to deliver, or null to drop it (leak with no proxy IP).
      const processEvent = (event) => {
        if (!event || !event.candidate || !event.candidate.candidate) return event; // end-of-gathering sentinel
        if (/\.local\s/.test(event.candidate.candidate)) return null;
        if (!leaks(event.candidate.candidate)) return event; // mDNS/private/proxy-only - safe
        if (!PROXY_IP) return null; // can't make it safe → drop
        try {
          const c = event.candidate;
          const fixed = new RTCIceCandidate({ candidate: sanitize(c.candidate), sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment });
          Object.defineProperty(event, 'candidate', { value: fixed, configurable: true });
        } catch (e) {}
        return event;
      };
      try {
        const proto = Native.prototype;
        const dLocal = Object.getOwnPropertyDescriptor(proto, 'localDescription');
        const dCurrent = Object.getOwnPropertyDescriptor(proto, 'currentLocalDescription');
        const dPending = Object.getOwnPropertyDescriptor(proto, 'pendingLocalDescription');
        class ProtectedRTC extends Native {
          constructor(...args) {
            super(...args);
            let userHandler = null;
            let wrapped = null;
            Object.defineProperty(this, 'onicecandidate', {
              configurable: true,
              get() { return userHandler; },
              set(h) {
                // Wire to the native event so the handler actually fires.
                if (wrapped) { try { proto.removeEventListener.call(this, 'icecandidate', wrapped); } catch (e) {} wrapped = null; }
                userHandler = (typeof h === 'function') ? h : null;
                if (userHandler) {
                  wrapped = (event) => { const ev = processEvent(event); if (ev === null) return; return userHandler.call(this, ev); };
                  proto.addEventListener.call(this, 'icecandidate', wrapped);
                }
              }
            });
          }
          addEventListener(type, listener, ...rest) {
            if (type === 'icecandidate' && typeof listener === 'function') {
              const w = (event) => { const ev = processEvent(event); if (ev === null) return; return listener.call(this, ev); };
              return super.addEventListener(type, w, ...rest);
            }
            return super.addEventListener(type, listener, ...rest);
          }
          get localDescription() { return cleanDesc(dLocal.get.call(this)); }
          get currentLocalDescription() { return cleanDesc(dCurrent.get.call(this)); }
          get pendingLocalDescription() { return cleanDesc(dPending.get.call(this)); }
          async createOffer(...a) { const o = await super.createOffer(...a); if (o && o.sdp) try { o.sdp = sanitizeSdp(o.sdp); } catch (e) {} return o; }
          async createAnswer(...a) { const o = await super.createAnswer(...a); if (o && o.sdp) try { o.sdp = sanitizeSdp(o.sdp); } catch (e) {} return o; }
        }
        // Native-mask the wrapper: a bare class would show name "ProtectedRTC" and dump its source via
        // toString(), a one-read spoofer tell.
        markNative(ProtectedRTC, 'RTCPeerConnection');
        // Never setPrototypeOf(ProtectedRTC, Object.getPrototypeOf(Native)): super() takes its parent from
        // the current [[Prototype]], so new RTCPeerConnection() would build a bare EventTarget and throw
        // "Illegal invocation". A subclass keeping its natural superclass is not a meaningful tell.
        window.RTCPeerConnection = ProtectedRTC;
        if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = ProtectedRTC;
      } catch (e) { /* leave native in place if wrapping fails */ }
    }
  }

  // Do Not Track is Chromium's own setting, written before launch (ensureDoNotTrackPref), so the browser
  // itself reports navigator.doNotTrack "1" and sends DNT: 1 everywhere. This is only the fallback for a
  // launch where that setting could not be written: DNT on and the native value is not "1" already.
  // DNT off and Default define nothing: Chromium then reports null (never "0") and has no
  // window.doNotTrack.
  if (fp.dnt === '1') {
    try { if (navigator.doNotTrack !== '1') define(navigator, 'doNotTrack', '1'); } catch (e) {}
  }

  // Global Privacy Control is not tied to Do Not Track: only a brand that sends it by itself shows it
  // (fp.gpc, Brave: on by default). Stock Chrome, Edge, Opera, Vivaldi and Yandex have no
  // navigator.globalPrivacyControl at all, so for them it stays absent, whatever the DNT choice.
  // Brave's is an IDL attribute: an enumerable accessor on Navigator.prototype, not an own property.
  if (fp.gpc) {
    try {
      const navProto = Object.getPrototypeOf(navigator);
      if (navProto && navigator.globalPrivacyControl !== true) {
        const gpcGetter = markNative(Object.getOwnPropertyDescriptor({ get globalPrivacyControl() { return true; } }, 'globalPrivacyControl').get, 'get globalPrivacyControl');
        Object.defineProperty(navProto, 'globalPrivacyControl', { get: gpcGetter, configurable: true, enumerable: true });
      }
    } catch (e) {}
  }

  // WebGPU - when disabled, hide navigator.gpu so sites can't read the real
  // adapter (which would contradict the spoofed WebGL renderer).
  if (fp.webgpuDisabled) {
    try { define(navigator, 'gpu', undefined); } catch (e) {}
  }

  // Speech synthesis voices - return a stable, seeded list localized to the
  // profile language instead of exposing the host machine's installed voices.
  if (fp.speechVoices && window.speechSynthesis) {
    const primary = (fp.langs && fp.langs[0]) || 'en-US';
    const base = primary.split('-')[0];
    const fakeVoices = [
      { voiceURI: 'Google US English', name: 'Google US English', lang: 'en-US', localService: false, default: true },
      { voiceURI: 'Google UK English Female', name: 'Google UK English Female', lang: 'en-GB', localService: false, default: false },
      { voiceURI: 'Microsoft Natural', name: 'Microsoft Natural (' + base + ')', lang: primary, localService: true, default: false }
    ];
    try {
      const proto = Object.getPrototypeOf(window.speechSynthesis) || window.speechSynthesis;
      const orig = proto.getVoices;
      proto.getVoices = markNative(function () {
        const real = (function () { try { return orig.apply(this, arguments); } catch (e) { return []; } })();
        return real && real.length ? real : fakeVoices.map((v) => Object.assign({}, v));
      }, 'getVoices');
    } catch (e) {}
  }

  // ---- Media device enumeration ----
  // Zero devices, or labels before a permission grant, look like automation. Ids derive from the seed
  // so they are stable across launches; labels and real ids appear only after getUserMedia, like Chrome.
  if (fp.mediaDevices && navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
    try {
      const set = fp.mediaSet || {};
      const isWin = !!set.isWindows;
      const micLabel = set.mic || 'Microphone';
      const spkLabel = set.spk || 'Speakers';
      const camLabel = set.cam || 'Integrated Camera';
      // 64-hex persistent id from the profile seed (stable across launches).
      const mkId = (n) => {
        let h = ((fp.seed >>> 0) ^ (n * 2654435761)) >>> 0;
        let out = '';
        for (let i = 0; i < 64; i += 1) { h = (h * 1664525 + 1013904223) >>> 0; out += (h & 15).toString(16); }
        return out;
      };
      const gMicIn = mkId(11), gSpkOut = mkId(12), gCam = mkId(13);
      const micId = mkId(1), camId = mkId(2), spkId = mkId(3);

      // Permission state: flips to true once the page is granted getUserMedia,
      // which is the moment real Chrome starts exposing labels + concrete ids.
      let granted = false;
      const md = navigator.mediaDevices;
      // Overrides go on MediaDevices.prototype (non-enumerable): own properties show in
      // Object.getOwnPropertyNames(navigator.mediaDevices), which real Chrome never does.
      const mdProto = Object.getPrototypeOf(md) || md;
      const defineOnMd = (name, fn) => {
        try { Object.defineProperty(mdProto, name, { value: fn, configurable: true, writable: true, enumerable: false }); }
        catch (e) { try { md[name] = fn; } catch (e2) {} }
      };
      // How many of each kind the profile shows (Media Device "Edit"; one of each otherwise).
      const mics = Array.isArray(set.mics) ? set.mics : [micLabel];
      const spks = Array.isArray(set.spks) ? set.spks : [spkLabel];
      const cams = Array.isArray(set.cams) ? set.cams : [camLabel];
      if (typeof md.getUserMedia === 'function') {
        const origGUM = md.getUserMedia.bind(md);
        defineOnMd('getUserMedia', markNative(function getUserMedia(constraints) {
          // A kind the profile has none of is "not found", as on a computer without that device.
          try {
            if (constraints && ((constraints.audio && !mics.length) || (constraints.video && !cams.length))) {
              return Promise.reject(new DOMException('Requested device not found', 'NotFoundError'));
            }
          } catch (e) { /* fall through to the real call */ }
          let p;
          try { p = origGUM.apply(md, arguments); } catch (e) { return Promise.reject(e); }
          // Observe on a separate chain and return the original promise: returning p.then(...) would put this
          // script's filename in the page's rejection stacks, a direct tell. The caller still gets p.
          try { p.then(() => { granted = true; }, () => {}); } catch (e) { /* ignore */ }
          return p;
        }, 'getUserMedia'));
      }

      const build = () => {
        const rows = [];
        const audioIn = (deviceId, label) => rows.push({ kind: 'audioinput', deviceId, groupId: gMicIn, label });
        const audioOut = (deviceId, label) => rows.push({ kind: 'audiooutput', deviceId, groupId: gSpkOut, label });
        if (granted) {
          // Full structured list: the Default / Communications pseudo-endpoints
          // (Communications is Windows-only) plus the real endpoints, all with
          // concrete ids + labels - the shape real Chrome returns post-grant.
          // Default (and on Windows Communications) entries point at the first device of a kind; every
          // further device has its own ids. One of each keeps the ids it always had.
          if (mics.length) {
            audioIn('default', 'Default - ' + mics[0]);
            if (isWin) audioIn('communications', 'Communications - ' + mics[0]);
            mics.forEach((l, i) => rows.push({ kind: 'audioinput', deviceId: i ? mkId(100 + i) : micId, groupId: i ? mkId(110 + i) : gMicIn, label: l }));
          }
          cams.forEach((l, i) => rows.push({ kind: 'videoinput', deviceId: i ? mkId(200 + i) : camId, groupId: i ? mkId(210 + i) : gCam, label: l }));
          if (spks.length) {
            audioOut('default', 'Default - ' + spks[0]);
            if (isWin) audioOut('communications', 'Communications - ' + spks[0]);
            spks.forEach((l, i) => rows.push({ kind: 'audiooutput', deviceId: i ? mkId(300 + i) : spkId, groupId: i ? mkId(310 + i) : gSpkOut, label: l }));
          }
        } else {
          // Pre-grant: one endpoint per kind that has a device, empty deviceId + label, stable groupId -
          // precisely what real Chrome exposes before a permission grant.
          if (mics.length) audioIn('', '');
          if (cams.length) rows.push({ kind: 'videoinput', deviceId: '', groupId: gCam, label: '' });
          if (spks.length) audioOut('', '');
        }
        return rows;
      };

      defineOnMd('enumerateDevices', markNative(function enumerateDevices() {
        try {
          return Promise.resolve(build().map((d) => ({
            kind: d.kind, deviceId: d.deviceId, groupId: d.groupId, label: d.label,
            toJSON() { return { kind: this.kind, deviceId: this.deviceId, groupId: this.groupId, label: this.label }; }
          })));
        } catch (e) { return Promise.resolve([]); }
      }, 'enumerateDevices'));
    } catch (e) { /* never break the page over device spoofing */ }
  }

  // Font fingerprint protection - seeded sub-pixel noise on canvas text
  // measurement so width-comparison font enumeration can't reliably probe the
  // installed font set. Noise is tiny (±0.01px) so real layout is unaffected.
  if (fp.fontsNoise) {
    const fontJitter = (v) => (typeof v === 'number' ? v + (rnd() - 0.5) * 0.02 : v);
    const origMeasure = CanvasRenderingContext2D.prototype.measureText;
    CanvasRenderingContext2D.prototype.measureText = markNative(function () {
      const m = origMeasure.apply(this, arguments);
      try {
        return new Proxy(m, {
          get(target, prop) {
            const val = target[prop];
            if (typeof val === 'number') return fontJitter(val);
            return typeof val === 'function' ? val.bind(target) : val;
          }
        });
      } catch (e) { return m; }
    }, 'measureText');

    // Mirror the jitter onto OffscreenCanvas, which workers use and the main-thread override misses.
    if (window.OffscreenCanvasRenderingContext2D && OffscreenCanvasRenderingContext2D.prototype.measureText) {
      const origMeasureOff = OffscreenCanvasRenderingContext2D.prototype.measureText;
      OffscreenCanvasRenderingContext2D.prototype.measureText = markNative(function () {
        const m = origMeasureOff.apply(this, arguments);
        try {
          return new Proxy(m, {
            get(target, prop) {
              const val = target[prop];
              if (typeof val === 'number') return fontJitter(val);
              return typeof val === 'function' ? val.bind(target) : val;
            }
          });
        } catch (e) { return m; }
      }, 'measureText');
    }
  }

  // Port-scan protection - reject page-initiated requests to localhost and
  // private network ranges so sites can't scan local services to fingerprint.
  if (fp.portScan) {
    const isPrivate = (raw) => {
      try {
        const host = new URL(raw, location.href).hostname.replace(/^\[|\]$/g, '');
        if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0') return true;
        if (/^10\./.test(host)) return true;
        if (/^192\.168\./.test(host)) return true;
        if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
        if (/^169\.254\./.test(host)) return true;
        if (/^fe80:/i.test(host) || /^fc00:/i.test(host) || /^fd/i.test(host)) return true;
        return false;
      } catch (e) { return false; }
    };
    const origFetch = window.fetch;
    if (origFetch) {
      window.fetch = markNative(function (input) {
        const url = typeof input === 'string' ? input : (input && input.url);
        if (url && isPrivate(url)) return Promise.reject(new TypeError('Failed to fetch'));
        return origFetch.apply(this, arguments);
      }, 'fetch');
    }
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = markNative(function (method, url) {
      if (url && isPrivate(url)) throw new DOMException('Network error', 'NetworkError');
      return origOpen.apply(this, arguments);
    }, 'open');
    const OrigWS = window.WebSocket;
    if (OrigWS) {
      const PatchedWS = markNative(function (url, protocols) {
        if (url && isPrivate(url)) throw new DOMException('Insecure WebSocket blocked', 'SecurityError');
        return protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols);
      }, 'WebSocket');
      PatchedWS.prototype = OrigWS.prototype;
      try {
        PatchedWS.CONNECTING = OrigWS.CONNECTING; PatchedWS.OPEN = OrigWS.OPEN;
        PatchedWS.CLOSING = OrigWS.CLOSING; PatchedWS.CLOSED = OrigWS.CLOSED;
      } catch (e) {}
      window.WebSocket = PatchedWS;
    }
  }

  // Fonts, WebGPU adapter info and WebRTC "Replace" (profileExtrasScript), handed in as the second
  // argument wherever the launcher injects this script.
  if (typeof extras === 'function') { try { extras(fp, { markNative, define }); } catch (e) { /* never break the page */ } }
}

// Hosts on the local machine or LAN. Blocks local-network probing (an anti-detect leak) when
// website.localNetworkAccess is off.
function isPrivateHost(host) {
  if (!host) return false;
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (m) {
    const a = +m[1], b = +m[2];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }
  if (h === '::1') return true;
  // IPv6 ULA / link-local: only for an IPv6 literal (it has a colon). Before, any NAME starting with fc/fd
  // (fcbarcelona.com, fdic.gov) counted as local and was blocked.
  if (h.includes(':') && /^(fc|fd|fe80)/.test(h)) return true;
  return false;
}

// Resolve the website-access rules from global settings into a compact matcher.
function buildWebsiteRules(browserSettings) {
  const website = browserSettings.website || {};
  const block = website.blockAccess || {};
  const list = (Array.isArray(block.list) ? block.list : [])
    .map((s) => String(s || '').toLowerCase().trim()).filter(Boolean);
  return {
    blockLocal: website.localNetworkAccess === false,
    accessEnabled: Boolean(block.enabled) && list.length > 0,
    accessMode: block.mode === 'allowlist' ? 'allowlist' : 'blocklist',
    list,
    hostListed(host) {
      return this.list.some((rule) => host === rule || host.endsWith('.' + rule) || host.includes(rule));
    }
  };
}

// Local-network block without slowing every page down. Before, "Local network access: off" turned on
// puppeteer request interception for the whole page: every request of every page (images, scripts,
// video segments) was paused, sent to the app and released one by one, and puppeteer also switches the
// HTTP cache off while it intercepts. Big sites (TikTok, Instagram, Gmail) queued requests for seconds
// and tabs could hang. Now each tab, frame and worker pauses ONLY the requests whose URL looks local
// (CDP Fetch patterns, plain wildcards over the whole URL), the exact host is checked with
// isPrivateHost, and the request is failed or let through. Everything else never leaves Chrome and
// the cache stays on. A wildcard can also catch a public URL that only mentions such an address
// (?u=http://10.0.0.1/): that one request is checked and continued, never blocked.
// (Network.setBlockedURLs was tried first, on Chrome 158: its URLPattern form cannot match IPv4 ranges,
// its wildcard form blocks such public URLs too, and neither reaches workers.)
const LOCAL_NETWORK_FETCH_PATTERNS = Object.freeze([
  '*://localhost/*', '*://localhost:*', '*://*.localhost/*', '*://*.localhost:*',
  '*://*.local/*', '*://*.local:*',
  '*://0.*', '*://10.*', '*://127.*', '*://169.254.*', '*://172.1?.*', '*://172.2?.*', '*://172.3?.*', '*://192.168.*',
  '*://[*'
].map((urlPattern) => Object.freeze({ urlPattern, requestStage: 'Request' })));

// The decision for one paused request: true = block it (a local host), false = let it go.
function isLocalNetworkUrl(url) {
  // The app's own sign-in return address, open right now (loopbackAllow): never blocked.
  if (loopbackAllow.isAllowed(url)) return false;
  let host = '';
  try { host = new URL(String(url || '')).hostname; } catch (e) { return false; }
  return isPrivateHost(host);
}

// Wires the local-network block into one CDP session (a tab, frame or worker). Returns the
// Fetch.enable params to send; the handler answers every paused request exactly once, also on error.
function localNetworkGuard(session) {
  const onPaused = async (ev) => {
    const requestId = ev && ev.requestId;
    if (!requestId) return;
    let block = false;
    try { block = isLocalNetworkUrl(ev.request && ev.request.url); } catch (e) { block = false; }
    if (block) await session.send('Fetch.failRequest', { requestId, errorReason: 'AddressUnreachable' }).catch(() => {});
    else await session.send('Fetch.continueRequest', { requestId }).catch(() => {});
  };
  if (session && typeof session.on === 'function') session.on('Fetch.requestPaused', onPaused);
  return { onPaused, params: { patterns: LOCAL_NETWORK_FETCH_PATTERNS.map((p) => ({ ...p })) } };
}

async function writeManagedPolicies(userDataDir, browserSettings) {
  const policy = {};
  // 2 = DeveloperToolsDisallowed (Chromium >= 99 numeric enum).
  if (browserSettings.disableDevtools) policy.DeveloperToolsAvailability = 2;
  // Block user-added extensions; the proxy-auth extension loads via --load-extension and is unaffected.
  if (browserSettings.lockExtensions) {
    policy.ExtensionInstallBlocklist = ['*'];
    policy.BlockExternalExtensions = true;
  }
  if (Object.keys(policy).length === 0) return null;
  const filePath = path.join(userDataDir, 'managed_policies.json');
  await fs.writeFile(filePath, JSON.stringify(policy, null, 2)).catch(() => {});
  return filePath;
}

// ---- Start page ----
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Address bar guard. Two jobs, both passive (it listens; it never intercepts or edits requests):
// - anti-detect Chromium (opts.noSearchRescue): if the engine setting could not be written, "No Search"
//   sends what was typed to http://<typed>/; that is sent on to the chosen engine instead. With the
//   setting in place nothing is ever typed into such a URL, so it stays idle.
// - real Chrome / Chrome for Testing: they default to Google; for another choice, the omnibox's own
//   Google search (sourceid=chrome) is sent on to the chosen engine.
// targetcreated can fire more than once per tab, so track guarded pages or they would redirect twice.
const omniboxGuarded = new WeakSet();

function attachOmniboxSearchGuard(page, engine, opts = {}) {
  try {
    const rescue = Boolean(opts.noSearchRescue);
    if (!page || !engine || omniboxGuarded.has(page)) return;
    if (!rescue && engine.id === 'google') return;
    omniboxGuarded.add(page);
    const redirect = async (raw) => {
      const target = rescue ? noSearchRescueUrl(raw, engine) : rewriteChromeOmniboxSearch(raw, engine);
      if (!target) return;
      await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    };
    page.on('request', (req) => {
      try {
        if (!req.isNavigationRequest()) return;
        if (req.frame() !== page.mainFrame()) return;
        redirect(req.url());
      } catch (e) { /* a guard must never break the session */ }
    });
    // "No Search" phrases (http://test%20keyword/) may never become a network request; the failed
    // navigation still reports the URL here.
    if (rescue) {
      page.on('framenavigated', (frame) => {
        try {
          if (frame !== page.mainFrame()) return;
          redirect(frame.url());
        } catch (e) { /* ignore */ }
      });
    }
  } catch (e) { /* best-effort */ }
}

// The hosted start page through the profile's proxy; false (caller opens the local copy) when it does not
// load in time or answers with an error, so a slow or offline site never holds up a launch.
async function openHostedStartPage(page, url, timeoutMs = 12000) {
  try {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    // 304 Not Modified is the browser's cached copy of the page: as good as a 200. Without it every
    // launch after the first fell back to the local copy.
    const ok = Boolean(res && (res.ok() || res.status() === 304) && String(page.url()).startsWith(HOSTED_START_URL));
    if (!ok) console.warn(`[SG][launch] hosted start page answered ${res ? res.status() : 'nothing'}; using the local copy`);
    return ok;
  } catch (e) {
    console.warn(`[SG][launch] hosted start page not reachable (${(e && e.message) || e}); using the local copy`);
    return false;
  }
}

// The profile's start page (see src/main/startPage): written next to the profile and opened first.
async function generateStartPage(userDataDir, profileData) {
  const startPagePath = path.join(userDataDir, 'start.html');
  let appVersion = '';
  try { appVersion = require('electron').app.getVersion(); } catch (e) { /* tests / no Electron */ }
  await fs.writeFile(startPagePath, renderStartPage({ ...profileData, appVersion }));
  return `file://${startPagePath}`;
}

// ---- Captcha auto-solving (2captcha / anti-captcha) ----
// Needs the user's own paid solver key, billed by that provider. Token-grant captchas only.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function httpJson(url, init) {
  if (typeof fetch !== 'function') throw new Error('fetch unavailable in this runtime');
  const res = await fetch(url, init);
  return res.json();
}

// Submit a token job to 2captcha and poll until solved. Returns the token string.
async function solveWith2captcha(apiKey, job) {
  let method = 'userrecaptcha';
  if (job.type === 'hcaptcha') method = 'hcaptcha';
  else if (job.type === 'turnstile') method = 'turnstile';

  const inParams = new URLSearchParams({
    key: apiKey, json: '1', method, sitekey: job.sitekey, pageurl: job.pageurl
  });
  const submit = await httpJson('https://2captcha.com/in.php', { method: 'POST', body: inParams });
  if (String(submit.status) !== '1') throw new Error(`2captcha submit failed: ${submit.request}`);
  const id = submit.request;
  for (let i = 0; i < 30; i += 1) {
    await sleep(5000);
    const poll = await httpJson(`https://2captcha.com/res.php?key=${encodeURIComponent(apiKey)}&action=get&json=1&id=${encodeURIComponent(id)}`);
    if (String(poll.status) === '1') return poll.request;
    if (poll.request && poll.request !== 'CAPCHA_NOT_READY') throw new Error(`2captcha: ${poll.request}`);
  }
  throw new Error('2captcha timed out');
}

// anti-captcha JSON task API (createTask -> getTaskResult).
async function solveWithAnticaptcha(apiKey, job) {
  let taskType = 'RecaptchaV2TaskProxyless';
  if (job.type === 'hcaptcha') taskType = 'HCaptchaTaskProxyless';
  else if (job.type === 'turnstile') taskType = 'TurnstileTaskProxyless';

  const create = await httpJson('https://api.anti-captcha.com/createTask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientKey: apiKey, task: { type: taskType, websiteURL: job.pageurl, websiteKey: job.sitekey } })
  });
  if (create.errorId) throw new Error(`anti-captcha createTask: ${create.errorDescription || create.errorCode}`);
  const taskId = create.taskId;
  for (let i = 0; i < 30; i += 1) {
    await sleep(5000);
    const poll = await httpJson('https://api.anti-captcha.com/getTaskResult', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientKey: apiKey, taskId })
    });
    if (poll.errorId) throw new Error(`anti-captcha: ${poll.errorDescription || poll.errorCode}`);
    if (poll.status === 'ready') {
      return (poll.solution && (poll.solution.gRecaptchaResponse || poll.solution.token)) || '';
    }
  }
  throw new Error('anti-captcha timed out');
}

async function solveCaptchaJob(cfg, job) {
  if (cfg.provider === 'anticaptcha') return solveWithAnticaptcha(cfg.apiKey, job);
  return solveWith2captcha(cfg.apiKey, job);
}

// On every navigation, scan for supported captcha widgets, solve new ones and inject the token.
// Best-effort: a solver or network failure never breaks the page.
function attachCaptchaSolver(page, cfg) {
  if (!cfg || !cfg.enabled || !cfg.apiKey) return;
  const solvedKeys = new Set();
  const handle = async () => {
    let pageurl = '';
    try { pageurl = page.url(); } catch (e) { return; }
    if (!pageurl || pageurl.startsWith('about:') || pageurl.startsWith('file:')) return;
    let found = [];
    try {
      found = await page.evaluate(() => {
        const out = [];
        const push = (type, sitekey) => { if (sitekey) out.push({ type, sitekey }); };
document.querySelectorAll('.g-recaptcha[data-sitekey],[data-sitekey],.cf-turnstile').forEach((el) => {
          const k = el.getAttribute('data-sitekey');
          const isH = el.classList.contains('h-captcha');
          const isCF = el.classList.contains('cf-turnstile');
          if (isCF) push('turnstile', k);
          else push(isH ? 'hcaptcha' : 'recaptcha', k);
        });
        document.querySelectorAll('iframe[src*="/recaptcha/"]').forEach((f) => {
          const m = /[?&]k=([^&]+)/.exec(f.src || ''); if (m) push('recaptcha', decodeURIComponent(m[1]));
        });
        document.querySelectorAll('iframe[src*="hcaptcha.com"]').forEach((f) => {
          const m = /[?&]sitekey=([^&]+)/.exec(f.src || ''); if (m) push('hcaptcha', decodeURIComponent(m[1]));
        });
        // Turnstile can also be loaded via cloudflare challenges iframe
        document.querySelectorAll('iframe[src*="challenges.cloudflare.com"]').forEach((f) => {
          const m = /[?&]sitekey=([^&]+)/.exec(f.src || ''); if (m) push('turnstile', decodeURIComponent(m[1]));
        });
        return out;
      });
    } catch (e) { return; }
    for (const job of found) {
      if (job.type === 'recaptcha' && cfg.solveRecaptchaV2 === false) continue;
      if (job.type === 'hcaptcha' && cfg.solveHcaptcha === false) continue;
      const dedupeKey = `${job.type}:${job.sitekey}`;
      if (solvedKeys.has(dedupeKey)) continue;
      solvedKeys.add(dedupeKey);
      try {
        const token = await solveCaptchaJob(cfg, { type: job.type, sitekey: job.sitekey, pageurl });
        if (!token) continue;
        await page.evaluate((tok) => {
          const fill = (sel) => document.querySelectorAll(sel).forEach((el) => {
            el.value = tok; el.innerHTML = tok;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          });
          fill('textarea#g-recaptcha-response');
          fill('textarea[name="g-recaptcha-response"]');
          fill('textarea[name="h-captcha-response"]');
          fill('textarea#h-captcha-response');
          fill('[name="cf-turnstile-response"]');
          fill('[name="g-recaptcha-response"]');
          // Best-effort: call any registered reCAPTCHA callback so the form reacts as if solved by hand.
          try {
            const cfgObj = window.___grecaptcha_cfg;
            if (cfgObj && cfgObj.clients) {
              Object.values(cfgObj.clients).forEach((client) => {
                Object.values(client || {}).forEach((maybe) => {
                  Object.values(maybe || {}).forEach((leaf) => {
                    if (leaf && typeof leaf.callback === 'function') { try { leaf.callback(tok); } catch (e) {} }
                  });
                });
              });
            }
          } catch (e) {}
        }, token).catch(() => {});
      } catch (e) {
        // Allow a retry on the next navigation if this attempt failed.
        solvedKeys.delete(dedupeKey);
      }
    }
  };
  page.on('framenavigated', (frame) => { try { if (frame === page.mainFrame()) handle(); } catch (e) {} });
  // Also run once shortly after attach for captchas already present on load.
  setTimeout(() => { handle().catch(() => {}); }, 3500);
}

// ---- Proxy geo lookup ----
// In-page fallback for when the pre-launch Node lookup returns null: resolve the exit location
// through the browser's own proxied connection. Never throws.
async function lookupProxyGeo(page) {
  if (!page) return null;
  const url = 'http://ip-api.com/json/?fields=status,country,countryCode,regionName,city,zip,timezone,lat,lon,isp,query';
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: GEO_LOOKUP_TIMEOUT_MS });
    const txt = await page.evaluate(() => (document.body ? document.body.innerText : '')).catch(() => '');
    const j = JSON.parse(txt);
    if (j && j.status === 'success') return j;
  } catch (e) { /* proxy dead / non-JSON / timeout - try the dual-stack service below */ }
  // ip-api.com has no AAAA record, so an IPv6-only exit cannot reach it. get.geojs.io can.
  try {
    await page.goto(GEOJS_URL, { waitUntil: 'domcontentloaded', timeout: GEO_LOOKUP_TIMEOUT_MS });
    const txt = await page.evaluate(() => (document.body ? document.body.innerText : '')).catch(() => '');
    const g = normalizeGeoJs(JSON.parse(txt));
    if (g) return { status: 'success', query: g.ip, countryCode: g.country, timezone: g.timezone, city: g.city, regionName: g.region, isp: g.isp, lat: g.lat, lon: g.lon };
  } catch (e) { /* geo stays null, launch continues */ }
  return null;
}

function lookupProxyGeoNode(proxy) {
  return new Promise((resolve) => {
    if (!proxy || !proxy.host || !proxy.port) return resolve(null);
    
    let ProxyAgent;
    try {
      ({ ProxyAgent } = require('proxy-agent'));
    } catch (e) {
      const scheme = String(proxy.type || '').toLowerCase();
      if (scheme.startsWith('socks')) return resolve(null);
    }

    const targetUrl = 'https://ipinfo.io/json'; // Using HTTPS to prevent proxy blocking
    const schemeLc = String(proxy.type || '').toLowerCase();
    
    // Map the ipinfo.io response to the ip-api shape the app expects.
    const mapResponse = (j) => {
      if (j && j.ip) {
        return {
          status: 'success',
          query: j.ip,
          countryCode: j.country,
          timezone: j.timezone,
          city: j.city,
          regionName: j.region,
          isp: j.org,
          lat: j.loc ? parseFloat(j.loc.split(',')[0]) : null,
          lon: j.loc ? parseFloat(j.loc.split(',')[1]) : null
        };
      }
      return null;
    };

    // Use proxy-agent to correctly route SOCKS5 / SOCKS4 / HTTP requests
    if (ProxyAgent) {
      // socks5h makes the proxy resolve the geo hostnames; plain socks5 would use the host's DNS. An HTTPS
      // proxy is reached over TLS (https-proxy-agent's secure proxy).
      const scheme = schemeLc === 'socks5' ? 'socks5h' : (schemeLc === 'socks4' ? 'socks4' : (schemeLc === 'https' ? 'https' : 'http'));
      const auth = proxy.username ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password || '')}@` : '';
      const proxyUrl = `${scheme}://${auth}${formatProxyHost(proxy.host)}:${proxy.port}`;
      
      const agent = new ProxyAgent({ getProxyForUrl: () => proxyUrl });

      // One HTTPS GET through the proxy, mapped to the ip-api shape; resolves null on any failure.
      const attempt = (url, map) => new Promise((settle) => {
        let settled = false;
        const done = (v) => { if (!settled) { settled = true; settle(v); } };
        const req = require('node:https').get(url, {
          agent,
          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
        }, (res) => {
          let data = '';
          res.on('data', (c) => { data += c; });
          res.on('end', () => {
            try { done(map(JSON.parse(data))); } catch (e) { done(null); }
          });
        });
        req.on('error', () => done(null));
        req.setTimeout(8000, () => { try { req.destroy(); } catch (e) {} done(null); });
      });

      // Same, over plain HTTP (ip-api.com's free tier has no HTTPS).
      const attemptHttp = (url) => new Promise((settle) => {
        let settled = false;
        const done = (v) => { if (!settled) { settled = true; settle(v); } };
        const req = require('node:http').get(url, { agent, headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } }, (res) => {
          let data = '';
          res.on('data', (c) => { data += c; });
          res.on('end', () => { try { const j = JSON.parse(data); done(j && j.status === 'success' ? j : null); } catch (e) { done(null); } });
        });
        req.on('error', () => done(null));
        req.setTimeout(8000, () => { try { req.destroy(); } catch (e) {} done(null); });
      });

      // Ask three geo services in parallel and take the consensus: one database can misplace a leased range,
      // and the profile's timezone and language follow the result. geojs also answers IPv6-only exits.
      Promise.all([
        attempt(targetUrl, mapResponse),
        attemptHttp('http://ip-api.com/json/?fields=status,country,countryCode,regionName,city,zip,timezone,lat,lon,isp,query'),
        attempt(GEOJS_URL, (j) => {
          const g = normalizeGeoJs(j);
          return g ? { status: 'success', query: g.ip, countryCode: g.country, timezone: g.timezone, city: g.city, regionName: g.region, isp: g.isp, lat: g.lat, lon: g.lon } : null;
        })
      ])
        .then((answers) => pickGeoConsensus(answers, { countryHint: proxy.country }))
        .then(resolve, () => resolve(null));
      return;
    }

    // Fallback when proxy-agent is missing (plain HTTP to the proxy only).
    if (schemeLc.startsWith('socks') || schemeLc === 'https') return resolve(null);
    
    const fallbackUrl = 'http://ip-api.com/json/?fields=status,country,countryCode,regionName,city,zip,timezone,lat,lon,isp,query';
    const headers = { Host: 'ip-api.com', 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', Connection: 'close' };
    
    if (proxy.username || proxy.password) {
      const token = Buffer.from(`${proxy.username || ''}:${proxy.password || ''}`).toString('base64');
      headers['Proxy-Authorization'] = `Basic ${token}`;
    }
    
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    
    const req = require('node:http').request({ host: proxy.host, port: Number(proxy.port), method: 'GET', path: fallbackUrl, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => { 
        try { const j = JSON.parse(data); done(j && j.status === 'success' ? j : null); } 
        catch (e) { done(null); } 
      });
    });
    
    req.on('error', () => done(null));
    req.setTimeout(8000, () => { try { req.destroy(); } catch (e) {} done(null); });
    req.end();
  });
}

// Cache successful geo lookups: bulk launches reuse the same pool proxies, and each lookup
// through the proxy is slow and easily rate-limited.
const GEO_NODE_CACHE_TTL_MS = 10 * 60 * 1000;
const geoNodeCache = new Map();    // key -> { value, at }
const geoNodeInflight = new Map(); // key -> Promise<value|null>
// Last geo each proxy resolved to, with no TTL. Used when a launch lookup fails: leaving the host
// timezone on a proxied profile is an IP-vs-timezone mismatch every scanner flags.
const geoLastKnown = new Map();    // key -> value
function rememberProxyGeo(proxy, value) {
  const key = proxyGeoKey(proxy);
  if (key && value && value.timezone) geoLastKnown.set(key, value);
}
function lastKnownProxyGeo(proxy) {
  const key = proxyGeoKey(proxy);
  return key ? (geoLastKnown.get(key) || null) : null;
}
const GEO_DEGRADED_WARNING = 'The proxy location could not be looked up, so this profile is using the local computer timezone. Relaunch it once the proxy answers.';

function proxyGeoKey(proxy) {
  if (!proxy || !proxy.host || !proxy.port) return null;
  // Credentials are part of the key: gateway vendors put the sticky session and country in the
  // username or password on one host:port, so host:port alone would share one location.
  const who = `${proxy.username || ''}\u0000${proxy.password || ''}`;
  const tag = require('node:crypto').createHash('sha256').update(who).digest('hex').slice(0, 16);
  return `${String(proxy.type || '').toLowerCase()}://${tag}@${formatProxyHost(proxy.host)}:${proxy.port}`;
}

async function lookupProxyGeoNodeCached(proxy) {
  const key = proxyGeoKey(proxy);
  if (!key) return lookupProxyGeoNode(proxy);
  const hit = geoNodeCache.get(key);
  if (hit && (Date.now() - hit.at) < GEO_NODE_CACHE_TTL_MS) return hit.value;
  if (geoNodeInflight.has(key)) return geoNodeInflight.get(key);
  const inflight = (async () => {
    const value = await lookupProxyGeoNode(proxy);
    if (value) { geoNodeCache.set(key, { value, at: Date.now() }); rememberProxyGeo(proxy, value); } // cache successes only; nulls retry next launch
    return value;
  })();
  geoNodeInflight.set(key, inflight);
  try { return await inflight; }
  finally { geoNodeInflight.delete(key); }
}

// ---- Fingerprint config + injection extension ----
// Fingerprint JS ships as an MV3 MAIN-world content script at document_start: unlike CDP injection,
// it runs before page scripts in every tab, popup and iframe, with no race on new tabs.
function buildFingerprintConfig(profile, opts) {
  const { seed, resW, resH, hasProxy, geo, timezone } = opts;
  // Forward | Replace | Real | Disabled; anything else (the retired "Proxy UDP") launches as Forward.
  const webrtcMode = profileOptions.webrtcMode(opts.webrtcMode);
  const osTok = osTokens(profile.os);
  const manualLang = profile.languageType === 'Custom' && profile.languageCustom
    ? String(profile.languageCustom).trim() : null;
  // Language: profile setting, else the proxy country's locale (to match the exit IP), else en-US.
  const geoLocale = geo && geo.countryCode ? COUNTRY_LOCALE[geo.countryCode] : null;
  const langs = manualLang
    ? manualLang.split(',').map((l) => l.split(';')[0].trim()).filter(Boolean)
    : (geoLocale ? Array.from(new Set([geoLocale, geoLocale.split('-')[0], 'en'])) : ['en-US', 'en']);

  // WebGL reports the real GPU by default: spoofing it on the main thread but not in the service worker
  // (which can't be injected) is a main-vs-worker mismatch CreepJS flags. Only "Custom" with an
  // explicit non-Auto vendor spoofs.
  const isCustomGpu = String(profile.webglMetadata || 'Real').toLowerCase() === 'custom'
    && profile.webglVendor && !/^(real|auto|default|based)/i.test(String(profile.webglVendor));

  // Cross-OS: a profile claiming another OS must not report the host GPU (Mac platform with a Direct3D
  // renderer is an instant tell), so spoof the stored per-OS GPU regardless of the toggle. Fonts,
  // canvas raster and TLS still betray a cross-OS profile; this only removes the loudest tell.
  const HOST_OS_NAME = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform] || 'Windows';
  const claimedOs = (() => {
    const v = String(profile.os || '').toLowerCase();
    if (v.includes('mac')) return 'macOS';
    if (v.includes('android')) return 'Android';
    if (v.includes('ios') || v.includes('iphone') || v.includes('ipad')) return 'iOS';
    if (v.includes('linux') || v.includes('ubuntu') || v.includes('debian') || v.includes('fedora') || v.includes('arch') || v.includes('chromeos')) return 'Linux';
    if (v.includes('win')) return 'Windows';
    return HOST_OS_NAME; // blank / Auto => the host, which is coherent by definition
  })();
  const crossOs = claimedOs !== HOST_OS_NAME;

  const FALLBACK_GPU = {
    macOS: ['Apple Inc.', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)'],
    Linux: ['Google Inc. (Intel)', 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 (CFL GT2), OpenGL 4.6)'],
    Android: ['Google Inc. (ARM)', 'ANGLE (ARM, Mali-G710 MC10, OpenGL ES 3.2)'],
    iOS: ['Apple Inc.', 'ANGLE (Apple, ANGLE Metal Renderer: Apple A16 GPU, Unspecified Version)'],
    Windows: ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)']
  };
  // A stored value is only usable if it is a real string, not the "Auto"/"Real" sentinel.
  const storedVendor = profile.webglVendor && !/^(real|auto|default|based)/i.test(String(profile.webglVendor))
    ? profile.webglVendor : null;
  const storedRenderer = profile.webglRenderer && !/^(real|auto|default|based)/i.test(String(profile.webglRenderer))
    ? profile.webglRenderer : null;

  let webglVendor = isCustomGpu ? profile.webglVendor : null;
  let webglRenderer = isCustomGpu ? (profile.webglRenderer || null) : null;
  if (crossOs && !webglVendor) {
    const fb = FALLBACK_GPU[claimedOs] || FALLBACK_GPU.Windows;
    webglVendor = storedVendor || fb[0];
    webglRenderer = storedRenderer || fb[1];
    console.log(`[SG][fp] cross-OS profile (claims ${claimedOs} on ${HOST_OS_NAME}) - forcing a coherent GPU instead of the host's: ${webglRenderer}`);
  }

  // '1' on (editor "Open"), '0' off ("Close"), null for "Default" (see doNotTrack.js).
  const dnt = doNotTrackFlag(profile.doNotTrack);

  // CPU cores and RAM are spoofed unless the user picks "Real"; blank still spoofs (stable seeded pick).
  // navigator.deviceMemory caps at 8 in real Chrome, so RAM GB maps to {1,2,4,8}.
  const realCpu = /^real$/i.test(String(profile.cpuType || ''));
  const realRam = /^real$/i.test(String(profile.ramType || ''));
  const spoofCores = toInt(profile.cpuCores, pick([4, 6, 8, 8, 12, 16], seed));
  const ramGb = toInt(profile.ramGb, pick([8, 8, 16, 16], seed >> 2));
  const deviceMemory = ramGb >= 8 ? 8 : (ramGb >= 4 ? 4 : (ramGb >= 2 ? 2 : 1));

  // vendor/inject don't depend on the major version; UA token and brands are applied via CDP.
  let brandIdent = buildBrandIdentity(profile.browserBrand, 0, '');
  // A User-Agent picked in the editor (userAgentMode "Custom") also sets navigator.platform and the page
  // identity: an Edge/Opera/Yandex UA presents as that brand, a Firefox or Safari UA gets that browser's
  // navigator.vendor and no Chromium vendor globals. Auto keeps the profile's brand.
  const customUa = profileOptions.customUserAgent(profile);
  const uaPlatform = customUa ? profileOptions.uaPlatformInfo(customUa, profile) : null;
  if (customUa) {
    const family = profileOptions.uaFamily(customUa);
    if (family === 'chromium') {
      const uaBrand = /Edg(?:e|A)?\//.test(customUa) ? 'Edge' : /OPR\//.test(customUa) ? 'Opera' : /YaBrowser\//.test(customUa) ? 'Yandex' : null;
      if (uaBrand) brandIdent = buildBrandIdentity(uaBrand, 0, '');
    } else if (family === 'firefox' || family === 'webkit') {
      brandIdent = { ...brandIdent, id: family, vendor: family === 'firefox' ? '' : 'Apple Computer, Inc.', inject: [], gpc: false };
    }
  }

  // Fonts > Custom: everything known that is not on the profile's list is hidden (profileExtrasScript).
  const fontsAllowed = profileOptions.allowedFonts(profile);
  const fontsHidden = fontsAllowed ? profileOptions.hiddenFonts(fontsAllowed, opts.installedFonts || []) : null;

  // WebGPU "Based on WebGL": when WebGL reports a profile GPU, WebGPU's adapter info names the same
  // maker and architecture. With WebGL "Real" both already show the real GPU, so nothing changes.
  const webgpuDisabled = /disabled?/i.test(String(profile.webgpu || ''));
  const webgpuBasedOnWebgl = !webgpuDisabled && !/^real$/i.test(String(profile.webgpu || '').trim());
  const webgpuInfo = webgpuBasedOnWebgl && webglVendor ? profileOptions.webgpuInfoFromWebgl(webglVendor, webglRenderer) : null;

  // The proxy's exit IP, from the launch's lookup through the proxy (opts.webrtcIp for Replace when the
  // geo lookup itself was skipped).
  const exitIp = opts.webrtcIp || (geo && geo.query) || null;

  return {
    seed,
    langs,
    brand: brandIdent.id,
    brandVendor: brandIdent.vendor,
    brandInject: brandIdent.inject,
    // Global Privacy Control comes from the brand (Brave sends it by itself), never from Do Not Track.
    gpc: Boolean(brandIdent.gpc),
    timezone: timezone || null,
    navPlatform: (uaPlatform && uaPlatform.navPlatform) || osTok.navPlatform,
    // The browser UI language (--lang), or null for the computer's own ("Real"); see displayLocale.
    uiLocale: profileOptions.displayLocale(profile, langs),
    // null ⇒ no override (report the real value) - only when the user picks "Real".
    cores: realCpu ? null : spoofCores,
    mem: realRam ? null : deviceMemory,
    // The anti-detect build reports no capped value of its own, so the native path sets the profile's RAM
    // exactly (0.25 to 32, rounded down), unlike the 1-8 cap of the page script above.
    memNative: realRam ? null : floorDeviceMemory(ramGb),
    screenW: resW,
    screenH: resH,
    // Avail area of the claimed screen (null for a "Real" resolution).
    ...(resW && resH ? (() => { const a = screenAvailArea(resW, resH, (uaPlatform && uaPlatform.navPlatform) || osTok.navPlatform); return a ? { availW: a.availW, availH: a.availH, availLeft: a.availLeft, availTop: a.availTop } : {}; })() : {}),
    webglVendor,
    webglRenderer,
    webrtcMode,
    // On with a proxy unless the mode is pass-through. Candidates are rewritten to the known proxy exit
    // IP (matching the HTTP IP); if it is unknown, the in-page guard drops public-IP candidates.
    webrtcProtect: Boolean(hasProxy) && webrtcMode !== 'Real' && webrtcMode !== 'Disabled',
    webrtcPublicIp: exitIp ? String(exitIp) : null,
    // Replace: the exit IP is also given to the page as the profile's public WebRTC address. Without a
    // proxy or a known exit IP it behaves as Forward.
    webrtcReplaceIp: (Boolean(hasProxy) && webrtcMode === 'Replace' && exitIp) ? String(exitIp) : null,
    dnt,
    webgpuDisabled,
    webgpuInfo,
    speechVoices: profile.speechVoicesNoise !== false,
    mediaDevices: !/^real$/i.test(String(profile.mediaDevice || 'Auto')),
    // Realistic OS-matched enumerateDevices() set from the same seed, so it is stable across launches;
    // Media Device "Edit" sets how many of each kind (one of each otherwise).
    mediaSet: generateMediaDevices(profile.os, seed, profileOptions.mediaDeviceCounts(profile)),
    fontsNoise: profile.fontsType ? !/^real$/i.test(String(profile.fontsType)) : false,
    fontsHidden: fontsHidden && fontsHidden.length ? fontsHidden : null,
    fontsAllowed: fontsHidden && fontsHidden.length ? fontsAllowed : null,
    fontsShadowSources: fontsHidden && fontsHidden.length ? profileOptions.DATA.shadowSources.slice() : null,
    // A local() name no computer has, so FontFace(local("<hidden font>")) fails like a missing font.
    fontsMissingLocal: fontsHidden && fontsHidden.length ? `F${crypto.randomBytes(6).toString('hex')}` : null,
    portScan: /^enable/i.test(String(profile.portScanProtection || '')),
    noise: {
      canvas: profile.canvasNoise !== false,
      webgl: profile.webglImageNoise !== false,
      audio: profile.audioContextNoise !== false,
      clientRects: profile.clientRectsNoise !== false
    }
  };
}

// ---- Workers ----
// Runs inside a dedicated or service worker through Runtime.evaluate while the worker is paused at
// start, before its own script (the worker's global scope exists by then). CDP already gives workers
// the profile's Client Hints, languages and hardwareConcurrency natively; this covers what CDP does not
// (deviceMemory, the UA string in service workers, platform for a cross-OS profile, a custom WebGL GPU,
// the time zone). It changes only values that differ from the profile, so a worker whose values already
// match is left untouched. Self-contained: it is serialized with toString().
function workerPreludeScript(o) {
  // Never read self.location here: it is not set up while the worker is paused at start, and reading it
  // then crashes the renderer (checked on Chrome 156). Browser-internal workers are skipped by the caller.
  try {
    if (o.guard) {
      if (Object.getOwnPropertyDescriptor(self, o.guard)) return;
      Object.defineProperty(self, o.guard, { value: 1, enumerable: false, configurable: false, writable: false });
    }
    const nav = self.navigator;
    if (!nav) return;
    const props = [];
    const want = (name, value) => {
      // Only properties this worker has (deviceMemory is secure-context only), and only when different.
      if (value === undefined || value === null || !(name in nav)) return;
      let current;
      try { current = nav[name]; } catch (e) { current = undefined; }
      if (String(current) !== String(value)) props.push([name, value]);
    };
    want('deviceMemory', o.deviceMemory);
    want('hardwareConcurrency', o.hardwareConcurrency);
    want('platform', o.platform);
    // Shared and service workers keep the real UA string even under the CDP override (their Client
    // Hints do follow it); dedicated workers inherit the page's.
    if (o.userAgent) {
      want('userAgent', o.userAgent);
      want('appVersion', o.userAgent.slice(o.userAgent.indexOf('/') + 1));
    }
    if (Array.isArray(o.languages) && o.languages.length) {
      want('languages', Object.freeze(o.languages.slice()));
      want('language', o.languages[0]);
    }
    // Brave has navigator.globalPrivacyControl in workers too (WorkerNavigator). Chrome's workers have no
    // such property, so it is added here (want() only changes properties that exist) for a GPC brand.
    if (o.gpc === true) {
      let gpcNow;
      try { gpcNow = nav.globalPrivacyControl; } catch (e) { gpcNow = undefined; }
      if (gpcNow !== true) props.push(['globalPrivacyControl', true]);
    }
    let hostTz = '';
    try { hostTz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) {}
    const tzNeeded = Boolean(o.timezone) && hostTz !== o.timezone;
    const glNeeded = Boolean(o.webglVendor || o.webglRenderer);
    const gpuNeeded = Boolean(o.gpuInfo) && typeof GPUAdapterInfo !== 'undefined';
    if (!props.length && !tzNeeded && !glNeeded && !gpuNeeded) return;

    // Same native-looking functions as the page script: [native code] from toString, the right name,
    // getters on the prototype (hasOwnProperty stays false) with no .prototype and not constructible.
    const origToString = Function.prototype.toString;
    const patched = new WeakSet();
    const toStr = ({ toString() {
      return patched.has(this) ? 'function ' + (this.name || '') + '() { [native code] }' : origToString.call(this);
    } }).toString;
    try { Object.defineProperty(toStr, 'name', { value: 'toString', configurable: true }); } catch (e) {}
    try {
      Object.defineProperty(Function.prototype, 'toString', { value: toStr, configurable: true, writable: true });
      patched.add(toStr);
    } catch (e) {}
    const mark = (fn, name) => {
      try { if (name) Object.defineProperty(fn, 'name', { value: name, configurable: true }); } catch (e) {}
      try { patched.add(fn); } catch (e) {}
      return fn;
    };

    const proto = Object.getPrototypeOf(nav) || nav;
    props.forEach(([name, value]) => {
      try {
        const existing = Object.getOwnPropertyDescriptor(proto, name);
        const getter = mark(Object.getOwnPropertyDescriptor({ get [name]() { return value; } }, name).get, 'get ' + name);
        Object.defineProperty(proto, name, { get: getter, configurable: true, enumerable: existing ? existing.enumerable : true });
      } catch (e) {}
    });

    if (glNeeded) {
      const wrapGl = (P) => {
        if (!P || !P.getParameter) return;
        const orig = P.getParameter;
        P.getParameter = mark(function getParameter(p) {
          if (o.webglVendor && p === 37445) return o.webglVendor;
          if (o.webglRenderer && p === 37446) return o.webglRenderer;
          return orig.apply(this, arguments);
        }, 'getParameter');
      };
      try { if (typeof WebGLRenderingContext !== 'undefined') wrapGl(WebGLRenderingContext.prototype); } catch (e) {}
      try { if (typeof WebGL2RenderingContext !== 'undefined') wrapGl(WebGL2RenderingContext.prototype); } catch (e) {}
    }

    // WebGPU "Based on WebGL" in the worker too (see profileExtrasScript).
    if (gpuNeeded) {
      const P = GPUAdapterInfo.prototype;
      const values = { vendor: o.gpuInfo.vendor || '', architecture: o.gpuInfo.architecture || '', device: '', description: '' };
      Object.keys(values).forEach((k) => {
        try {
          const d = Object.getOwnPropertyDescriptor(P, k);
          if (!d || typeof d.get !== 'function') return;
          const nGet = d.get;
          const v = values[k];
          const getter = mark(Object.getOwnPropertyDescriptor({ get [k]() { nGet.call(this); return v; } }, k).get, 'get ' + k);
          Object.defineProperty(P, k, { get: getter, configurable: true, enumerable: d.enumerable });
        } catch (e) {}
      });
    }

    if (tzNeeded) {
      const TZ = o.timezone;
      const OrigDTF = Intl.DateTimeFormat;
      const partFmt = new OrigDTF('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const offsetFor = (date) => {
        try {
          const p = {};
          partFmt.formatToParts(date).forEach((x) => { if (x.type !== 'literal') p[x.type] = x.value; });
          return Math.round((date.getTime() - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second)) / 60000);
        } catch (e) { return 0; }
      };
      const origOffset = Date.prototype.getTimezoneOffset;
      Date.prototype.getTimezoneOffset = mark(function () {
        const v = offsetFor(this);
        return Number.isFinite(v) ? v : origOffset.call(this);
      }, 'getTimezoneOffset');
      // Formatters made through the wrapper: they already have the zone they asked for, or the
      // profile's when they asked for none, so resolvedOptions must report them unchanged.
      const made = new WeakSet();
      const Wrapped = mark(function (locales, options) {
        const opts = Object.assign({}, options);
        if (!opts.timeZone) opts.timeZone = TZ;
        const f = new OrigDTF(locales, opts);
        try { made.add(f); } catch (e) {}
        return f;
      }, 'DateTimeFormat');
      Wrapped.prototype = OrigDTF.prototype;
      try { Object.defineProperty(OrigDTF.prototype, 'constructor', { value: Wrapped, configurable: true, writable: true }); } catch (e) {}
      Wrapped.supportedLocalesOf = mark(OrigDTF.supportedLocalesOf.bind(OrigDTF), 'supportedLocalesOf');
      const origResolved = OrigDTF.prototype.resolvedOptions;
      OrigDTF.prototype.resolvedOptions = mark(function () {
        const r = origResolved.apply(this, arguments);
        // Only a formatter made some other way that fell back to the host zone is moved to the
        // profile's. One that explicitly asked for the host's own zone (say "UTC" on a UTC
        // machine) keeps it: rewriting that would be a lie a page can see.
        try { if (r && !made.has(this) && r.timeZone === hostTz) r.timeZone = TZ; } catch (e) {}
        return r;
      }, 'resolvedOptions');
      Intl.DateTimeFormat = Wrapped;
    }
  } catch (e) { /* never break the worker */ }
}

// The Runtime.evaluate source for workers, or null when the anti-detect build spoofs workers itself.
// ua is the launch's UA bundle once known (buildUserAgentBundle).
function workerPreludeSource(fp, ua = null) {
  // The anti-detect build spoofs workers itself except RAM, which it leaves at the host's value.
  if (fp && fp.nativeEngine) {
    if (!fp.memNative) return null;
    return `(${workerPreludeScript.toString()})(${JSON.stringify({ guard: (typeof fp.guard === 'string' && fp.guard) || undefined, deviceMemory: fp.memNative })});`;
  }
  if (!fp) return null;
  const langs = Array.isArray(fp.langs) && fp.langs.length ? fp.langs.slice() : undefined;
  const gpu = Boolean(fp.noise && fp.noise.webgl);
  const data = {
    guard: (typeof fp.guard === 'string' && fp.guard) || undefined,
    userAgent: (ua && ua.userAgent) || undefined,
    deviceMemory: fp.mem || undefined,
    hardwareConcurrency: fp.cores || undefined,
    platform: fp.navPlatform || undefined,
    languages: langs,
    timezone: fp.timezone || undefined,
    webglVendor: gpu ? (fp.webglVendor || undefined) : undefined,
    webglRenderer: gpu ? (fp.webglRenderer || undefined) : undefined,
    gpuInfo: fp.webgpuInfo || undefined,
    gpc: fp.gpc ? true : undefined
  };
  return `(${workerPreludeScript.toString()})(${JSON.stringify(data)});`;
}

// The privacy request headers every tab of a profile sends: DNT: 1 when the profile turns Do Not Track
// on (the same header Chromium sends from its own setting, see ensureDoNotTrackPref; this covers a launch
// where that setting could not be written), Sec-GPC: 1 only when the claimed brand sends Global Privacy
// Control by itself (fp.gpc, Brave). The anti-detect build has no Brave identity (Chrome/Edge/Opera/
// Vivaldi) and runs no page script, so it never gets GPC. An empty object means nothing to set.
function privacyRequestHeaders(fp = {}) {
  const headers = {};
  if (fp && fp.dnt === '1') headers.DNT = '1';
  if (fp && fp.gpc && !fp.nativeEngine) headers['Sec-GPC'] = '1';
  return headers;
}

// Sec-GPC on the requests a worker sends by itself (fetch, XHR, importScripts), for a brand that sends
// GPC (Brave; never Chrome-family, never the anti-detect build). Tabs get it from applyToPage through
// puppeteer's Network session, but puppeteer opens no Network session on workers, so dedicated, shared
// and service workers sent their requests without it, while real Brave sends it on every request.
// Chromium applies Network.setExtraHTTPHeaders only for a session whose Network domain is enabled
// (devtools_instrumentation.cc ApplyNetworkRequestOverrides skips a disabled NetworkHandler; Blink's
// InspectorNetworkAgent::PrepareRequest only runs once Network.enable registered the agent), so both
// are sent, before the worker is resumed. Zero buffer sizes: nothing reads response bodies on this
// session, so Chrome keeps none for it (by default it keeps up to 200 MB per agent). DNT is not needed
// here: it is the browser's own setting since 1.0.22, which worker requests carry natively.
function workerPrivacyCommands(fp = {}) {
  if (!privacyRequestHeaders(fp)['Sec-GPC']) return [];
  return [
    { method: 'Network.enable', params: { maxTotalBufferSize: 0, maxResourceBufferSize: 0 } },
    { method: 'Network.setExtraHTTPHeaders', params: { headers: { 'Sec-GPC': '1' } } }
  ];
}

// The CDP commands one target needs, in order, so the first tab, later tabs, popups, frames and
// workers all report the same values. kind is the CDP target type; late holds the values known only
// after launch (UA bundle, Accept-Language, time zone, metrics, geolocation, worker prelude).
// Registering the page script and resuming the target are left to the caller.
function targetFingerprintCommands(kind, fp = {}, late = {}) {
  const cmds = [];
  const isPage = kind === 'page';
  const isFrame = isPage || kind === 'iframe';
  const isWorker = kind === 'worker' || kind === 'shared_worker' || kind === 'service_worker';
  if (!isFrame && !isWorker) return cmds;
  // The anti-detect build sets UA, Client Hints, cores and time zone from its launch flags; a CDP value
  // disagreeing with them would itself be a tell. A User-Agent the user picked (late.ua.custom) is applied
  // on both engines: the user asked for exactly that string.
  const native = Boolean(fp.nativeEngine);
  if (late.ua && (!native || late.ua.custom)) {
    cmds.push({
      method: 'Emulation.setUserAgentOverride',
      params: {
        userAgent: late.ua.userAgent,
        acceptLanguage: late.acceptLanguage,
        platform: late.ua.navPlatform,
        userAgentMetadata: late.ua.userAgentMetadata
      },
      critical: true
    });
  }
  if (!native && fp.cores) cmds.push({ method: 'Emulation.setHardwareConcurrencyOverride', params: { hardwareConcurrency: fp.cores } });
  if (isWorker) {
    // Brave only: Sec-GPC on the worker's own requests (see workerPrivacyCommands). A shared worker is
    // not held for this session (below), so it carries the header from the request after this arrives.
    cmds.push(...workerPrivacyCommands(fp));
    // Not for shared workers: Chrome does not hold a shared worker for a second auto-attach client, so
    // the prelude arrives after the worker's own script has run (checked on Chrome 156: 0 of 8). The
    // page script's SharedWorker wrapper covers them instead.
    if (late.workerSource && kind !== 'shared_worker') {
      cmds.push({ method: 'Runtime.evaluate', params: { expression: late.workerSource, silent: true, returnByValue: true } });
    }
    return cmds;
  }
  if (!native && late.timezoneId) cmds.push({ method: 'Emulation.setTimezoneOverride', params: { timezoneId: late.timezoneId } });
  // Device metrics are top-level only (Chrome rejects them on a frame target).
  if (isPage && late.deviceMetrics) cmds.push({ method: 'Emulation.setDeviceMetricsOverride', params: late.deviceMetrics });
  if (isPage && !native && late.mobileMetrics) {
    cmds.push({ method: 'Emulation.setTouchEmulationEnabled', params: { enabled: true, maxTouchPoints: late.mobileMetrics.maxTouchPoints } });
    cmds.push({ method: 'Emulation.setEmitTouchEventsForMouse', params: { enabled: true, configuration: 'mobile' } });
  }
  // Location: Block denies the permission for every site; otherwise the profile's coordinates (custom, or
  // the proxy's) are what a site gets, granted up front for "Always allow" and asked for by the browser
  // for "Ask each time". Without coordinates nothing is granted, so the real location is never shared
  // without a prompt. late.geoPermission is unset only for older callers: they always granted.
  const geoPermission = late.geoPermission || 'granted';
  if (geoPermission === 'denied') {
    cmds.push({ method: 'Browser.setPermission', params: { permission: { name: 'geolocation' }, setting: 'denied' } });
  } else if (late.geoLat != null && late.geoLng != null) {
    if (geoPermission === 'granted') cmds.push({ method: 'Browser.grantPermissions', params: { permissions: ['geolocation'] } });
    cmds.push({ method: 'Emulation.setGeolocationOverride', params: { latitude: late.geoLat, longitude: late.geoLng, accuracy: late.geoAcc } });
  }
  return cmds;
}

// A CDP error that a retry cannot fix: the method does not exist in this Chrome or for this target
// type, the parameters are refused, or the target is gone.
function isPermanentCdpError(e) {
  const msg = String((e && e.message) || e || '');
  return /wasn't found|not found|invalid param|only available|not supported|not allowed|does not support|closed|detached/i.test(msg);
}

const AUTO_ATTACH_PARAMS = Object.freeze({ autoAttach: true, waitForDebuggerOnStart: true, flatten: true });

// Gives every target Chrome opens the profile's fingerprint before the target runs anything: tabs,
// popups, window.open, target=_blank, new windows, out-of-process frames and dedicated, shared and
// service workers. The session auto-attaches with waitForDebuggerOnStart, so each new target waits
// (its navigation or worker start is held) until this handler resumes it.
// Page targets need Page.enable: without it Chrome stores the addScriptToEvaluateOnNewDocument script
// but never runs it (Blink injects from InspectorPageAgent::DidCreateMainWorldContext, which only
// fires for an enabled agent). Page, frame and worker sessions auto-attach their own children
// (frames, dedicated workers) through the same handler.
// Targets that load from the network themselves and so get the local-network block.
const LOCAL_GUARD_TYPES = new Set(['page', 'iframe', 'worker', 'shared_worker', 'service_worker']);

function attachFingerprintToNewTargets(session, conn, ctx = {}) {
  const {
    fpConfig = {},
    fpLate = {},
    injectSource = '',
    onInjectFailed = null,
    // Called with a tab's targetId once its setup is in place, just before it is resumed. The
    // document hold (holdNewTabDocuments) releases that tab's first page on it.
    onPrepared = null,
    // A tab waits at most this long for the setup replies before it is resumed anyway.
    resumeAfterMs = 1500,
    callTimeoutMs = 4000,
    // Website setting "Local network access" off: every website tab, frame and worker gets the fast
    // local-network block (localNetworkGuard) before it runs.
    blockLocalNetwork = false
  } = ctx;
  const prepared = (info) => {
    if (info.type !== 'page' || typeof onPrepared !== 'function') return;
    try { onPrepared(info.targetId); } catch (e) { /* the hold times out on its own */ }
  };

  const onAttached = async (ev) => {
    const info = (ev && ev.targetInfo) || {};
    const kind = info.type || '';
    // A DevTools window is a page target too, but never a website: it is only resumed.
    const isPageish = (kind === 'page' || kind === 'iframe') && !/^devtools:/i.test(String(info.url || ''));
    // Service workers cannot start workers, so only these watch for children.
    const hasChildren = isPageish || kind === 'worker' || kind === 'shared_worker';

    // With flatten:true, puppeteer's Connection has already created the child session when this event
    // fires. Sending on it (not Target.sendMessageToTarget) routes correctly and lets failures reject.
    const child = conn && ev && ev.sessionId ? conn.session(ev.sessionId) : null;
    // Bound every call so a stalled command can never hold up the handler.
    const withTimeout = (p, ms) => {
      let timer = null;
      const limit = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('cdp call timed out')), ms); });
      return Promise.race([p, limit]).finally(() => clearTimeout(timer));
    };
    const send = (method, params = {}) => (child
      ? withTimeout(child.send(method, params), callTimeoutMs)
      : Promise.reject(new Error('no flat child CDP session for ' + (ev && ev.sessionId))));

    // Listen on the child before asking it to auto-attach, so no frame or worker is missed.
    if (child && hasChildren && typeof child.on === 'function') child.on('Target.attachedToTarget', onAttached);

    const steps = [];
    if (isPageish) {
      steps.push({ method: 'Page.enable', params: {}, critical: true });
      steps.push({ method: 'Page.addScriptToEvaluateOnNewDocument', params: { source: injectSource }, critical: true });
    }
    // Extension workers, DevTools and other browser-internal targets belong to no website: leave them as
    // they are. (A tab's chrome:// URL is not checked: a new tab starts on chrome://newtab and then goes
    // to sites. The page script skips Chrome's own pages itself.)
    const internalTarget = !isPageish && /^(chrome|chrome-extension|chrome-untrusted|devtools):/i.test(String(info.url || ''));
    // fpLate is read now, not when the handler was made: it fills in after launch.
    if (!internalTarget) steps.push(...targetFingerprintCommands(kind, fpConfig, fpLate));
    if (blockLocalNetwork && !internalTarget && child && LOCAL_GUARD_TYPES.has(kind)) {
      const guard = localNetworkGuard(child);
      steps.push({ method: 'Fetch.enable', params: guard.params });
    }
    if (hasChildren) steps.push({ method: 'Target.setAutoAttach', params: { ...AUTO_ATTACH_PARAMS } });

    // waitForDebuggerOnStart holds every new target; it must be resumed or the tab hangs at about:blank.
    const resume = async () => {
      try {
        if (child) { await send('Runtime.runIfWaitingForDebugger'); return; }
      } catch (e) { /* fall through to a best-effort resume below */ }
      // No flat child session (detached early or a non-routable type): best-effort legacy resume.
      try {
        await session.send('Target.sendMessageToTarget', {
          sessionId: ev.sessionId,
          message: JSON.stringify({ id: Math.floor(Math.random() * 1e6), method: 'Runtime.runIfWaitingForDebugger', params: {} })
        });
      } catch (e2) { /* target already gone */ }
    };

    // Send every step at once, in order. Chrome delivers one session's commands to the target in
    // order, so everything sent before the resume is applied before the target runs, also when Chrome
    // holds this session's messages until the target starts. A new service worker does that: waiting
    // for each reply before resuming stalled it, and the prelude then ran after the worker's own script.
    // Workers are therefore resumed at once; tabs and frames wait for the replies (never longer than
    // resumeAfterMs) so a failed step can still be retried before the page loads.
    const sendAll = (list) => Promise.all(list.map((step) => send(step.method, step.params).then(() => null, (e) => e)));
    let errors = [];
    if (isPageish) {
      const deadline = Date.now() + resumeAfterMs;
      const beforeDeadline = (p) => {
        let timer = null;
        const cap = new Promise((r) => { timer = setTimeout(() => r(null), Math.max(0, deadline - Date.now())); });
        return Promise.race([p, cap]).finally(() => clearTimeout(timer));
      };
      const replies = sendAll(steps);
      errors = (await beforeDeadline(replies)) || [];
      // One more try for steps that failed for a passing reason (a permanent error will not change).
      const retry = steps.filter((s, i) => errors[i] && !isPermanentCdpError(errors[i]));
      if (retry.length && child) {
        const again = await beforeDeadline(sendAll(retry));
        if (again) retry.forEach((s, j) => { errors[steps.indexOf(s)] = again[j]; });
      }
      prepared(info);
      await resume();
      if (!errors.length) errors = await replies; // replies that came after the cap, for the report
    } else {
      const replies = sendAll(steps);
      prepared(info); // a DevTools window: nothing to set up
      await resume();
      errors = await replies;
    }

    // Report tabs and frames only, and not when the target is simply gone (a closed tab exposes nothing).
    const criticalFailed = steps
      .filter((s, i) => s.critical && errors[i] && !/closed|detached|not found/i.test(String(errors[i].message || errors[i])))
      .map((s) => s.method);
    if (isPageish && criticalFailed.length && typeof onInjectFailed === 'function') {
      try { onInjectFailed(info, criticalFailed); } catch (e) { /* logging only */ }
    }
  };

  if (session && typeof session.on === 'function') session.on('Target.attachedToTarget', onAttached);
  return onAttached;
}

// Tabs whose setup is in place (targetId of the tab = frameId of its main frame), and a wait for one.
function createPreparedTargets() {
  const ready = new Set();
  const waiters = new Map();
  return {
    mark(id) {
      if (!id) return;
      const key = String(id);
      ready.add(key);
      const list = waiters.get(key);
      if (list) { waiters.delete(key); list.forEach((fn) => fn(true)); }
    },
    has(id) { return Boolean(id) && ready.has(String(id)); },
    forget(id) { if (id) ready.delete(String(id)); },
    // Resolves true once the tab is marked, or false after ms.
    wait(id, ms) {
      const key = String(id);
      if (ready.has(key)) return Promise.resolve(true);
      return new Promise((resolve) => {
        let done = false;
        const finish = (v) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          const list = waiters.get(key);
          if (list) { const i = list.indexOf(finish); if (i >= 0) list.splice(i, 1); if (!list.length) waiters.delete(key); }
          resolve(v);
        };
        const timer = setTimeout(() => finish(false), ms);
        const list = waiters.get(key) || [];
        list.push(finish);
        waiters.set(key, list);
      });
    }
  };
}

// Only page loads (main frames and frames), held before the request is sent.
const DOCUMENT_HOLD_PATTERNS = Object.freeze([{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }]);

// Tabs opened with Ctrl+click, middle click, Shift+click (new window) or "Open link in new tab" are
// created by the browser together with their first navigation. Chrome loads that first page before the
// auto-attach reaches the new tab, so waitForDebuggerOnStart holds nothing and
// addScriptToEvaluateOnNewDocument only reaches the tab's second page (checked on Chrome 156: the tab's
// frame is already on the link's URL when it is attached, and its inline scripts have run). popups,
// target=_blank and "+" tabs start on an empty page, so they never had this gap.
// This holds a tab's own page request (frameId = targetId of a page target) until attachFingerprintToNewTargets
// has set the tab up, then lets it go, so the page script runs before the page's own scripts. Prepared
// tabs and frames are let through at once; nothing is ever held longer than waitMs, and every request
// is continued, whatever happens.
function holdNewTabDocuments(session, preparedTargets, { waitMs = 1500, onHeld = null } = {}) {
  const NOT_TAB_TYPES = new Set(['iframe', 'worker', 'shared_worker', 'service_worker', 'other']);
  const notTabs = new Set(); // out-of-process frames seen, so their next loads skip the lookup
  const isUnpreparedTab = async (frameId) => {
    if (!frameId || preparedTargets.has(frameId) || notTabs.has(frameId)) return false;
    let type = '';
    try {
      const r = await session.send('Target.getTargetInfo', { targetId: frameId });
      type = r && r.targetInfo ? String(r.targetInfo.type || '') : '';
    } catch (e) { return false; } // not a target: a frame inside a tab
    if (NOT_TAB_TYPES.has(type)) { if (notTabs.size > 5000) notTabs.clear(); notTabs.add(frameId); return false; }
    return type === 'page' && !preparedTargets.has(frameId);
  };
  const onPaused = async (ev) => {
    const requestId = ev && ev.requestId;
    try {
      const frameId = ev && ev.frameId;
      if (await isUnpreparedTab(frameId)) {
        const started = Date.now();
        const ready = await preparedTargets.wait(frameId, waitMs);
        if (typeof onHeld === 'function') { try { onHeld({ frameId, url: ev.request && ev.request.url, ms: Date.now() - started, ready }); } catch (e) { /* logging only */ } }
      }
    } catch (e) { /* never keep a page waiting on our own error */ }
    if (requestId) await session.send('Fetch.continueRequest', { requestId }).catch(() => {});
  };
  if (session && typeof session.on === 'function') session.on('Fetch.requestPaused', onPaused);
  return { onPaused, enable: () => session.send('Fetch.enable', { patterns: DOCUMENT_HOLD_PATTERNS.map((p) => ({ ...p })) }) };
}

// Writes the MAIN-world content-script extension into the profile; returns its --load-extension path.
// The profile extension's folder. Chromium remembers a disabled extension by its folder (an unpacked
// extension's id comes from its path), and 1.0.33's search prompt let a click on "Change it back"
// disable it, which switched the fingerprint script off for good. A folder Chromium has marked
// disabled is never reused: the next free name gets a fresh, enabled extension.
const CORE_EXT_DIR_NAMES = ['sg-fp-ext', 'sg-fp-ext-2', 'sg-fp-ext-3', 'sg-fp-ext-4', 'sg-fp-ext-5', 'sg-fp-ext-6', 'sg-fp-ext-7', 'sg-fp-ext-8'];

async function disabledCoreExtDirNames(userDataDir) {
  const disabled = new Set();
  for (const file of ['Secure Preferences', 'Preferences']) {
    let prefs;
    try { prefs = JSON.parse(await fs.readFile(path.join(userDataDir, 'Default', file), 'utf8')); } catch (e) { continue; }
    const settings = prefs && prefs.extensions && prefs.extensions.settings;
    if (!settings || typeof settings !== 'object') continue;
    for (const entry of Object.values(settings)) {
      if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string') continue;
      const base = path.basename(entry.path.replace(/\\/g, '/'));
      if (!CORE_EXT_DIR_NAMES.includes(base)) continue;
      const reasons = entry.disable_reasons;
      const off = (Array.isArray(reasons) && reasons.length > 0) || (typeof reasons === 'number' && reasons > 0) || entry.state === 0;
      if (off) disabled.add(base);
    }
  }
  return disabled;
}

async function coreExtensionDir(userDataDir) {
  const disabled = await disabledCoreExtDirNames(userDataDir).catch(() => new Set());
  const name = CORE_EXT_DIR_NAMES.find((n) => !disabled.has(n)) || CORE_EXT_DIR_NAMES[0];
  if (name !== CORE_EXT_DIR_NAMES[0] || disabled.size) {
    console.log(`[SG][launch] profile extension: disabled folder(s) ${[...disabled].join(', ') || '-'}; using ${name}`);
  }
  // Only the folder in use stays on disk.
  for (const other of CORE_EXT_DIR_NAMES) {
    if (other !== name) await fs.rm(path.join(userDataDir, other), { recursive: true, force: true }).catch(() => {});
  }
  return path.join(userDataDir, name);
}

async function writeFingerprintExtension(userDataDir, fpConfig, opts = {}) {
  const extDir = await coreExtensionDir(userDataDir);
  await fs.mkdir(extDir, { recursive: true });
  const manifest = {
    manifest_version: 3,
    name: 'Core',
    version: '1.0.0',
    content_scripts: [{
      matches: ['<all_urls>'],
      js: ['fp.js'],
      run_at: 'document_start',
      all_frames: true,
      match_about_blank: true,
      world: 'MAIN'
    }]
  };
  // No chrome_settings_overrides here, ever: an extension that sets the search engine triggers
  // Chromium's "Did you mean to change your search settings?" prompt, and "Change it back" disables
  // this extension (and with it the fingerprint script). The engine is a profile setting instead
  // (ensureDefaultSearchPref).
  // Override the NTP only for Chrome-for-Testing: CfT's chrome://newtab crashes the browser (0xC0000005)
  // on 151+. Real Chrome's NTP works, and overriding it trips the "changed by extension" bubble.
  if (opts.ntpOverride) {
    manifest.chrome_url_overrides = { newtab: 'newtab.html' };
    // The override page carries a search box, since ungoogled's "No Search" default turns a typed word
    // into http://<word>. Keep it fully local: anything the NTP fetches goes through the proxy.
    const searchTpl = String(opts.searchUrl || '').includes('{searchTerms}')
      ? String(opts.searchUrl)
      : 'https://www.google.com/search?q={searchTerms}';
    const newtabHtml = '<!doctype html><html><head><meta charset="utf-8"><title>New Tab</title>'
      + '<style>html,body{margin:0;height:100%;background:#1f2430;color:#e5e7eb;'
      + 'font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}'
      + '.w{height:100%;display:flex;align-items:center;justify-content:center}'
      + 'form{width:min(560px,86vw)}'
      + 'input{width:100%;box-sizing:border-box;padding:14px 18px;border-radius:12px;'
      + 'border:1px solid #2b3b54;background:#0f1623;color:#f1f5f9;font-size:15px;outline:none}'
      + 'input:focus{border-color:#38bdf8}'
      + 'p{margin:14px 2px 0;font-size:12px;color:#7c8aa0}</style></head>'
      + '<body><div class="w"><form id="f" autocomplete="off">'
      + '<input id="q" name="q" type="text" placeholder="Search" autofocus>'
      + '<p>Type to search. A full address still opens directly.</p>'
      + '</form></div><script src="newtab.js"></script></body></html>';
    await fs.writeFile(path.join(extDir, 'newtab.html'), newtabHtml);
    // CSP forbids inline script in an extension page, so the handler ships as a file.
    const newtabJs = 'var TPL=' + JSON.stringify(searchTpl) + ';\n'
      + 'document.getElementById("f").addEventListener("submit",function(e){\n'
      + '  e.preventDefault();\n'
      + '  var v=document.getElementById("q").value.trim();\n'
      + '  if(!v)return;\n'
      + '  // A real URL or a dotted host goes straight there; anything else is a search.\n'
      + '  var direct=/^[a-z][a-z0-9+.-]*:\\/\\//i.test(v)||(/^[^\\s\\/]+\\.[^\\s\\/]{2,}/.test(v)&&!/\\s/.test(v));\n'
      + '  location.href=direct?(/^[a-z][a-z0-9+.-]*:\\/\\//i.test(v)?v:"https://"+v)\n'
      + '    :TPL.replace("{searchTerms}",encodeURIComponent(v));\n'
      + '});\n';
    await fs.writeFile(path.join(extDir, 'newtab.js'), newtabJs);
  } else {
    // Remove leftover override files when it is off, so a stale newtab.html is never picked up
    // and the profile doesn't look like it ships a New Tab replacement.
    for (const stale of ['newtab.html', 'newtab.js']) {
      await fs.unlink(path.join(extDir, stale)).catch(() => {});
    }
  }
  await fs.writeFile(path.join(extDir, 'manifest.json'), JSON.stringify(manifest));
  // Self-contained: serialize the function and invoke it with the baked config. Under the native engine
  // fingerprintScript bails, so ship the small gap filler for the two axes fingerprint-chromium misses.
  const fn = fpConfig && fpConfig.nativeEngine ? nativeGapScript : fingerprintScript;
  const source = `(${fn.toString()})(${JSON.stringify(fpConfig)}, ${profileExtrasScript.toString()});`;
  await fs.writeFile(path.join(extDir, 'fp.js'), source);
  return extDir;
}

// ---- Launch ----
// Launches in flight per profile: activeSessions only sees a session after the slow geo/spawn phase,
// so a second call gets the first one's promise instead of spawning on the same userDataDir.
const chromeLaunching = new Map(); // String(profileId) -> Promise<launch result>
function launchProfileSession(options = {}) {
  const key = options && options.profileId != null ? String(options.profileId) : null;
  if (key && !activeSessions.has(key) && chromeLaunching.has(key)) return chromeLaunching.get(key);
  const p = launchProfileSessionNow(options);
  if (!key) return p;
  chromeLaunching.set(key, p);
  const clear = () => { if (chromeLaunching.get(key) === p) chromeLaunching.delete(key); };
  p.then(clear, clear);
  return p;
}

// The start URL given for one launch (SoftGlaze AI start_profile {url}, REST start {startUrl},
// profiles.launch(id, { startUrl })). Only a valid http(s) URL counts; anything else, including the
// callers' 'about:blank' default, means "none" and the normal start page stays.
function launchStartUrl(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(s)) return null;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname ? u.href : null;
  } catch (e) {
    return null;
  }
}

// Opens the launch's start URL in the main tab, so page tools, macros and the Cookie Warmer (which
// all drive session.page) act on it. Authenticates first, or an authenticated proxy stalls the
// navigation on a 407. Best-effort: a slow or failing site never fails the launch.
async function openLaunchUrl(page, url, proxyCreds) {
  if (!page || !url) return false;
  if (proxyCreds) await page.authenticate(proxyCreds).catch(() => {});
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    return true;
  } catch (e) {
    return false;
  }
}

async function launchProfileSessionNow(options = {}) {
  const {
    profileId,
    title,
    dataDirName,
    profileRoot = DEFAULT_PROFILE_ROOT,
    headless = false,
    profile = {},
    browserSettings = {},
    captcha = null,
    globalExtensionDirs = [],
    // Per-profile opt-in: load SoftGlaze/team extensions (prefers Chrome-for-Testing so
    // --load-extension actually mounts them). Off = prefer real Chrome (stealthier).
    loadExtensions = false,
    // Geo auto-match (timezone/locale/WebRTC from the proxy exit). Off skips the lookup for manual values.
    geoMatchEnabled = true,
    // Global custom start-page links (Start Links page), rendered on the detection start page.
    startPageLinks = [],
    // This profile's own start links (Profile.startupUrls), opened as tabs at launch;
    // startPageLinks are global anchors on the start page.
    startupUrls = []
  } = options;
  const launchUrl = launchStartUrl(options.startUrl);

  // One session per profile: a double-launch would open a second Chrome on the same userDataDir
  // (singleton-lock conflict) and orphan the first. Return the running session instead.
  if (profileId != null) {
    const existing = activeSessions.get(String(profileId));
    if (existing) {
      return { sessionId: String(profileId), userDataDir: existing.userDataDir, wsEndpoint: existing.wsEndpoint, alreadyRunning: true };
    }
  }

  const resolvedProxy = parseProxyInput(options.proxy || options.proxyInfoString);
  const proxyLabel = resolvedProxy ? `${resolvedProxy.type} ${resolvedProxy.host}:${resolvedProxy.port}` : 'Direct (No Proxy)';
  // The saved proxy this session runs on (a rotation pool may pick one other than the profile's), so
  // a block is charged to the proxy that was really used.
  const sessionProxyId = (options.proxy && typeof options.proxy === 'object' && Number.isInteger(options.proxy.id)) ? options.proxy.id : null;

  if (browserSettings.onlyOpenWithProxy && !resolvedProxy) {
    throw new Error('This profile is set to only open with an available proxy, but no proxy is configured.');
  }

  const safeDirName = sanitizeDataDirName(dataDirName || title || `profile-${profileId || crypto.randomUUID()}`);
  const root = path.resolve(profileRoot);
  const userDataDir = resolveInside(root, safeDirName);
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(userDataDir, { recursive: true });

  // Chromium on Windows reads policy only from the registry, so this file is reference only;
  // attachBrowserLocks() enforces the locks after launch.
  await writeManagedPolicies(userDataDir, browserSettings);

  const seed = seedFromString(safeDirName);

  // null for a "Real" resolution: then nothing overrides the screen, in JS or CDP.
  const screenSize = profileScreenSize(profile);
  const resW = screenSize ? screenSize.width : null;
  const resH = screenSize ? screenSize.height : null;
  const winW = toInt(profile.resolutionW, DEFAULT_WINDOW_SIZE.width);
  const winH = toInt(profile.resolutionH, DEFAULT_WINDOW_SIZE.height);

  // Forward | Replace | Real | Disabled (the retired "Proxy UDP" launches as Forward, as it always did).
  const webrtcMode = profileOptions.webrtcMode(profile.webrtc);

  // Pre-launch geo lookup through the proxy: knowing the timezone up front sets TZ on the Chrome process
  // (every tab and worker, no injection race) and bakes the proxy IP and locale into the extension.
  const manualTz = profile.timezoneType === 'Custom' && profile.timezoneCustom
    ? String(profile.timezoneCustom).trim() : null;
  // Pick the engine before the geo lookup: fingerprint-chromium bakes --timezone at launch and can't
  // correct it, so its geo must be fresh (uncached) or a rotated sticky session leaves a mismatched
  // timezone. Stock Chrome applies timezone via CDP after the lookup, so it can use the cache.
  let usingAntidetect = false;
  let antidetectExe = null;
  // Enabled EITHER globally (Settings toggle) OR per-profile (Profile.antidetectEngine),
  // so some profiles can use it while others stay on standard Chrome.
  let engineChoice = null;
  // The profile's engineMode ('chrome' forces standard Chrome even with the global toggle on) is
  // handed over as browserSettings.profileEngineMode; see resolveEngineMode.
  if (resolveEngineMode(browserSettings.antidetectEngine === true, profile, { engineMode: browserSettings.profileEngineMode })) {
    // The engine version: this profile's choice (editor Advanced tab) or Auto, see chooseAntidetectEngine.
    engineChoice = chooseAntidetectEngine(profile, browserSettings.profileEngineVersion, listInstalledAntidetect(),
      fpChromiumCatalog().map((a) => a.version));
    if (engineChoice && engineChoice.missing) throw missingEngineError(engineChoice.missing);
    antidetectExe = engineChoice ? engineChoice.exe : resolveAntidetectBinary(); // any other install as a last resort
    if (antidetectExe) usingAntidetect = true;
    else console.warn('[SG] anti-detect engine requested but fingerprint-chromium binary not found - using stock Chrome.');
  }

  let geo = geoMatchEnabled && resolvedProxy && profile.timezoneType !== 'Real'
    ? await (usingAntidetect ? lookupProxyGeoNode(resolvedProxy) : lookupProxyGeoNodeCached(resolvedProxy))
    : null;
  let timezoneId = manualTz || (geo && geo.timezone) || null;
  // Geo-match applies but the lookup failed: use this proxy's last known geo (the in-page lookup may
  // still replace it); with none, the launch reports a geoWarning instead of a silent success.
  const geoApplies = Boolean(geoMatchEnabled && resolvedProxy && profile.timezoneType !== 'Real');
  let tzFromLastKnown = false;
  if (geo) rememberProxyGeo(resolvedProxy, geo);
  if (geoApplies && !timezoneId) {
    const lk = lastKnownProxyGeo(resolvedProxy);
    if (lk && lk.timezone) { timezoneId = lk.timezone; tzFromLastKnown = true; }
  }

  // Bake the geo-aware fingerprint config into a MAIN-world extension before launch (the reliable path).
  // WebRTC Replace shows the proxy's exit IP, found the way the launch finds the proxy's location (a
  // lookup through the proxy). Done here too when that lookup was skipped (timezone "Real", or geo
  // matching off); it never changes the timezone.
  let webrtcIp = null;
  if (webrtcMode === 'Replace' && resolvedProxy && !(geo && geo.query)) {
    const g = (await (usingAntidetect ? lookupProxyGeoNode(resolvedProxy) : lookupProxyGeoNodeCached(resolvedProxy)).catch(() => null))
      || lastKnownProxyGeo(resolvedProxy);
    webrtcIp = g && g.query ? String(g.query) : null;
    if (!webrtcIp) console.warn('[SG][webrtc] Replace: the proxy exit IP could not be looked up, so WebRTC behaves as Forward for this launch.');
  }
  // Fonts > Custom hides every known family that is not allowed, the ones installed here included.
  const installedFonts = profileOptions.allowedFonts(profile) ? await profileOptions.installedFontFamilies() : [];
  const fpConfig = buildFingerprintConfig(profile, { seed, resW, resH, webrtcMode, hasProxy: Boolean(resolvedProxy), geo, timezone: timezoneId, webrtcIp, installedFonts });
  // Decide the binary up front so the NTP override is written only for Chrome-for-Testing.
  if (usingAntidetect) fpConfig.nativeEngine = true;
  // The engine's canvas switch also turns off its WebGL image noise; the page script adds it back. Set
  // before the fingerprint extension is written, which carries this config into every page.
  if (usingAntidetect) fpConfig.webglJsNoise = nativeWebglNoiseNeeded(profile, fpConfig, engineChoice);
  const launchWin = launchWindowSize(winW, winH, fpConfig.availW ? { availW: fpConfig.availW, availH: fpConfig.availH } : null);
  // fingerprint-chromium reports a WebGL GPU derived from its seed, not the profile's stored one, so
  // WebGPU "Based on WebGL" cannot be matched to it: WebGPU stays the engine's own there.
  if (usingAntidetect) fpConfig.webgpuInfo = null;
  // Per-launch random name for the in-page run-once guard. Not part of the fingerprint,
  // so the profile's values stay identical across launches.
  fpConfig.guard = randomGuardName();
  // Binary: fingerprint-chromium when the anti-detect engine is active (its native spoof
  // replaces our JS/CDP layer via fpConfig.nativeEngine), else real Chrome / CfT.
  const chosenBrowser = usingAntidetect
    ? { exePath: antidetectExe, version: '', major: 0, isReal: false, antidetect: true }
    : chooseBrowserBinary(profile, { preferCftForExtensions: loadExtensions });
  if (!chosenBrowser) {
    // No system Chrome and no downloaded CfT. Packaged builds bundle no Chromium, so use puppeteer's
    // only if it exists (dev installs); otherwise throw a clear error, not "Could not find Chrome".
    let bundled = '';
    try { bundled = puppeteer.executablePath(); } catch (e) { bundled = ''; }
    if (!bundled || !fsSync.existsSync(bundled)) {
      throw new Error('No Chrome or Chromium was found on this device. Open the Browsers page and download a browser version (or install Google Chrome) before launching Chrome profiles.');
    }
  }
  // Do Not Track goes into Chromium's own setting before launch, for every Chromium engine, so the
  // browser itself sends DNT: 1 and reports navigator.doNotTrack in every tab, frame and worker.
  await ensureDoNotTrackPref(userDataDir, await dntPrefToWrite(userDataDir, fpConfig.dnt));
  // Third-party cookies: Chrome's normal default for every engine (the anti-detect
  // build blocks them by default, which hurts CAPTCHA scoring) - see ensureCookiePolicyPref.
  await ensureCookiePolicyPref(userDataDir, browserSettings);
  // WebRTC UDP that would bypass the proxy is blocked through the profile's own setting (the old switch
  // below is gone from current Chrome).
  await ensureWebrtcPolicyPref(userDataDir, webrtcPolicyFor(Boolean(resolvedProxy), webrtcMode));

  const usingCft = !(chosenBrowser && chosenBrowser.isReal);
  // usingCft means "not real Chrome", which includes the anti-detect build. Only real CfT needs the NTP
  // override (its own NTP crashes); on fingerprint-chromium it shows a "changed by extension" prompt
  // on every new tab, itself an anti-detect tell.
  const isChromeForTesting = usingCft && !(chosenBrowser && chosenBrowser.antidetect);
  // Default search engine: this profile's choice, else the app-wide one, else DuckDuckGo. The anti-detect
  // Chromium gets it as the profile's own (signed) setting, as if picked in Settings; when that cannot be
  // written, the address bar guard below turns its "No Search" http://<typed> into a search. Real Chrome
  // and Chrome for Testing already default to Google: a different choice there goes through the guard.
  const searchEngine = resolveSearchEngine(
    browserSettings && browserSettings.profileSearchEngine,
    browserSettings && browserSettings.searchEngine,
    browserSettings && browserSettings.searchUrl
  );
  const searchPrefWritten = usingAntidetect ? await ensureDefaultSearchPref(userDataDir, searchEngine) : false;
  if (usingAntidetect) console.log(`[SG][launch] default search ${searchEngine.id}: ${searchPrefWritten ? 'profile setting written' : 'setting not written, address bar guard only'}`);
  const fpExtDir = await writeFingerprintExtension(userDataDir, fpConfig, {
    ntpOverride: isChromeForTesting,
    searchUrl: searchEngine.searchUrl
  });

  // Chromium takes several unpacked extensions as a comma list; --disable-extensions-except and
  // --load-extension must carry the same list so each one is whitelisted and loaded.
  const extensionDirs = [fpExtDir, ...(Array.isArray(globalExtensionDirs) ? globalExtensionDirs : [])].filter(Boolean);
  // Extensions load only into this profile via launch args; nothing is written to system policy.
  const extensionArg = extensionDirs.join(',');

  // Stacked windows: every stacked profile opens at the same rectangle, centred in the work area, in
  // place of where Chrome would put it. Never larger than the screen the profile reports, so the
  // window stays inside it. Without a readable work area (no display yet) only the size is set.
  let stackedWin = null;
  if (browserSettings.windowStacked === true && !headless) {
    const workArea = hostDisplay.hostWorkArea();
    const reported = fpConfig.availW ? { availW: fpConfig.availW, availH: fpConfig.availH } : null;
    stackedWin = workArea ? windowLayout.stackedRect(workArea, reported) : null;
  }
  const args = [
    `--window-size=${stackedWin ? stackedWin.width : launchWin.width},${stackedWin ? stackedWin.height : launchWin.height}`,
    ...(stackedWin ? [`--window-position=${stackedWin.x},${stackedWin.y}`] : []),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    '--disable-blink-features=AutomationControlled',
    // Kill any infobars (belt-and-suspenders with ignoreDefaultArgs below).
    '--disable-infobars',
    // Suppresses the "Disable developer mode extensions" warning and the flag/NTP consent bubbles.
    // Process-level only: not page-observable (navigator.webdriver stays false).
    '--test-type',
    // One browser process per profile, never a relaunched copy (see launchEndpoint.js).
    NO_RELAUNCH_ARG,
    `--disable-extensions-except=${extensionArg}`,
    `--load-extension=${extensionArg}`
  ];
  if (profile.canvasNoise !== false || profile.webglImageNoise !== false) {
    // Pin ANGLE to Chrome's real Windows default (d3d11): d3d9 drops WebGL2, gl often degrades to
    // SwiftShader and vulkan is rare, so other backends black-screen profiles and stand out.
    // Per-profile GPU variety comes from the readPixels perturbation instead.
    if (process.platform === 'win32') args.push('--use-angle=d3d11');
  }

  // --lang aligns the whole locale stack (ICU/Intl and Accept-Language) with navigator.language;
  // otherwise Intl reports en-US under a spoofed en-GB, a mismatch CreepJS flags.
  // The profile's Display Language is the browser UI language and the default locale of Intl in pages
  // ("Based on Language" = the first website language, as before; "Real" = no switch, the computer's own).
  // Websites' Accept-Language and navigator.languages come from the Language setting (CDP), separately.
  const uiLocale = fpConfig.uiLocale || null;
  if (uiLocale) args.push(`--lang=${uiLocale}`);

  // Always block non-proxied UDP when proxied: Chrome's mDNS host candidate (xxxx.local) can be
  // resolved to the real IP, so only the proxied srflx candidate (proxy IP) or nothing is exposed.
  // Current Chrome no longer reads this switch (the webrtc.ip_handling_policy setting written above does
  // the blocking); it stays for older builds and fingerprint-chromium.
  if (resolvedProxy && webrtcMode !== 'Real') {
    args.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
  }

  // fingerprint-chromium flags replace the JS/CDP layer: the binary derives canvas/webgl/audio/UA from
  // --fingerprint and handles platform, cores, locale, timezone and WebRTC natively, with no race.
  if (usingAntidetect) {
    args.push(...buildAntidetectFlags(profile, fpConfig, seed, timezoneId, Boolean(resolvedProxy), { disableCanvas: Boolean(engineChoice && engineChoice.disableCanvas) }));
  }

  // Chromium keeps only the last --enable-features / --disable-features switch (no merge),
  // so collect every feature here and emit one combined switch of each below.
  const enableFeatures = [];
  const disableFeatures = [];

  // Keep UserAgentClientHint on so navigator.userAgentData and Sec-CH-UA-* carry the CDP
  // userAgentMetadata override; it is default in modern Chrome, explicit for older builds.
  enableFeatures.push('UserAgentClientHint');

  // Global browser settings via Chromium flags. Disabling images saves proxy traffic.
  if (browserSettings.disableImages) args.push('--blink-settings=imagesEnabled=false');
  // Secure access: auto-upgrade http→https where possible (Chrome-version dependent).
  if (browserSettings.secureAccess) enableFeatures.push('HttpsUpgrades');
  // Translate uses a real flag (the policy file is a no-op); off keeps the locale story consistent.
  if (browserSettings.offerTranslate === false) disableFeatures.push('Translate');
  // A Google session can de-anonymize a profile, so sync is off unless explicitly allowed.
  if (!browserSettings.allowChromeSignin) args.push('--disable-sync');

  // Hardware Acceleration: Default adds nothing, On adds --ignore-gpu-blocklist, Off adds --disable-gpu
  // (older profiles: "Open" is On, "Close" is Off).
  args.push(...profileOptions.hardwareAccelerationArgs(profile.hardwareAcceleration));
  if (/open|enable|on|true/i.test(String(profile.disableTls || ''))) args.push('--ignore-certificate-errors');
  // Custom launch args: only accept well-formed "--flag" tokens.
  if (profile.launchArgs) {
    String(profile.launchArgs)
      .split(/[\r\n\s]+/)
      .map((token) => token.trim())
      .filter((token) => /^--[a-zA-Z0-9]/.test(token))
      .forEach((token) => { if (!args.includes(token)) args.push(token); });
  }

  // QUIC/HTTP3 is UDP and bypasses an HTTP or SOCKS proxy, leaking DNS and IP; off when proxied.
  // Avoid --host-resolver-rules=MAP * ~NOTFOUND: it breaks all name resolution.
  // enableQuic === true (High-Speed Trusted Mode) keeps QUIC; safe only on proxies that tunnel UDP.
  if (resolvedProxy && profile.enableQuic !== true) {
    args.push('--disable-quic');
  }

  // One switch each: repeated feature switches clobber rather than merge.
  if (enableFeatures.length) args.push(`--enable-features=${[...new Set(enableFeatures)].join(',')}`);
  if (disableFeatures.length) args.push(`--disable-features=${[...new Set(disableFeatures)].join(',')}`);

  // Chromium has no SOCKS proxy auth and page.authenticate() only answers HTTP 407, so authenticated
  // SOCKS5 goes through a local no-auth relay that injects the credentials upstream.
  const proxyTypeLc = resolvedProxy ? String(resolvedProxy.type).toLowerCase() : '';
  const proxyIsSocks = proxyTypeLc.startsWith('socks'); // socks4 OR socks5 - neither answers HTTP 407
  const proxyIsSocks5 = proxyTypeLc === 'socks5';       // only socks5 carries user/pass auth (via the relay)
  const socksNeedsAuth = proxyIsSocks5 && Boolean(resolvedProxy.username || resolvedProxy.password);
  // Chromium's SOCKS4 client resolves hostnames locally, leaking every site to the host's DNS, and the
  // relay only speaks to SOCKS5 upstreams. Refuse the launch rather than leak silently.
  if (proxyTypeLc === 'socks4') {
    const e = new Error('This profile uses a SOCKS4 proxy. Chrome cannot send DNS lookups through SOCKS4, so every site you visit would be looked up outside the proxy (a DNS leak). Switch the proxy type to SOCKS5 or HTTP, or open this profile in Firefox.');
    e.code = 'SOCKS4_DNS_LEAK';
    throw e;
  }
  // Authenticated HTTP(S) proxies also use a local relay: page.authenticate() is per-page, so a new "+"
  // tab's first request draws a 407 before auth is wired, stalling the tab and looking like a bot.
  const httpNeedsAuth = Boolean(resolvedProxy) && !proxyIsSocks && Boolean(resolvedProxy.username || resolvedProxy.password);
  // Active auth-injecting relay, SOCKS5 or HTTP despite the name; both expose { port, close },
  // so session teardown closes either.
  let socksRelay = null;
  let proxyForArg = resolvedProxy;
  // The proxy provider itself refused a site (e.g. 403 SITE_PERMANENTLY_BLOCKED): tell the app so the user
  // is not left with a bare Chrome error. Once per host per relay.
  const reportProviderBlock = (b) => emitSessionEvent({ type: 'providerBlock', sessionId: profileId != null ? String(profileId) : null, profileId: profileId != null ? Number(profileId) : null, host: b.host, status: b.status, reason: b.reason });
  if (socksNeedsAuth) {
    try {
      socksRelay = await startSocksAuthRelay({ ...resolvedProxy, onBlocked: reportProviderBlock });
    } catch (e) {
      throw new Error(`Could not start the local SOCKS5 authentication relay for this proxy: ${(e && e.message) || e}`);
    }
    proxyForArg = { type: 'SOCKS5', host: '127.0.0.1', port: socksRelay.port, username: null, password: null };
  } else if (httpNeedsAuth) {
    try {
      socksRelay = await startHttpAuthRelay({ ...resolvedProxy, onBlocked: reportProviderBlock });
      proxyForArg = { type: 'HTTP', host: '127.0.0.1', port: socksRelay.port, username: null, password: null };
    } catch (e) {
      // Relay failed to start: fall back to per-page page.authenticate() rather than failing the launch.
      console.warn('[SG][proxy] HTTP auth relay failed to start - falling back to page.authenticate:', (e && e.message) || e);
      socksRelay = null;
    }
  }

  // Proxy via --proxy-server; authenticated proxies point at the local relay.
  if (resolvedProxy) {
    const proxyServer = buildProxyServerArgument(proxyForArg);
    if (proxyServer) args.push(`--proxy-server=${proxyServer}`);
  }
  // Per-page authenticate() is only the fallback for an authenticated HTTP(S) proxy with no relay.
  const proxyCreds = (resolvedProxy && !proxyIsSocks && !socksRelay && (resolvedProxy.username || resolvedProxy.password))
    ? { username: resolvedProxy.username || '', password: resolvedProxy.password || '' }
    : null;

  // Binary preference: pinned CfT, else system Chrome (no NTP crash, no "Testing" icon), else newest
  // CfT, else bundled Chromium. Real Chrome's own version feeds the UA and Client Hints.
  const resolvedBrowser = chosenBrowser;
  // Strip puppeteer's --enable-automation: it shows the "controlled by automated test software"
  // infobar and sets navigator.webdriver=true. DevTools control works without it.
  const launchOptions = {
    headless,
    userDataDir,
    defaultViewport: null,
    args,
    // A fresh array each launch: puppeteer-extra's stealth defaultArgs evasion push()es
    // into this list, which would throw on the frozen constant.
    ignoreDefaultArgs: [...PUPPETEER_DEFAULT_ARGS_TO_DROP],
    // Longer CDP timeout: auto-attach (waitForDebuggerOnStart) can hold a new tab or worker briefly,
    // and Network.enable on it timed out at the default on slower machines or proxies.
    protocolTimeout: 120000
  };
  // Fixed free DevTools port, never port 0: Chrome treats an auto-assigned port as automation and sets
  // navigator.webdriver=true even without --enable-automation, so Google serves a CAPTCHA every time.
  launchOptions.debuggingPort = await getFreeLocalPort();
  if (resolvedBrowser && resolvedBrowser.exePath) launchOptions.executablePath = resolvedBrowser.exePath;
  // TZ on the Chrome process sets the ICU/Date/Intl timezone in every context (page, workers,
  // service workers) natively, with no injection race.
  if (timezoneId) launchOptions.env = { ...process.env, TZ: timezoneId };

  // Stock puppeteer by default; the rebrowser engine (no persistent Runtime.enable) when "minimize CDP
  // footprint" is on. Visible profiles never get the stealth plugin, on either engine.
  const stealth = !usingAntidetect && useStealthFor({ headless });
  const engine = browserSettings.minimizeCdpFootprint === true ? getRuntimeFixPuppeteer({ stealth })
    : stealth ? puppeteer
    : getNativeEngine();
  let browser;
  try {
    // Installed Chrome sometimes prints no DevTools line on stderr; launchChrome then finds the
    // address on the DevTools port instead (see launchEndpoint.js). Same ChildProcess tracking.
    browser = await launchChrome({
      engine,
      launchOptions,
      spawn: require('node:child_process').spawn,
      firstAttemptTimeoutMs: resolvedBrowser && resolvedBrowser.isReal ? 15000 : null
    });
  } catch (launchErr) {
    // Launch itself failed - the SOCKS relay (if any) would otherwise leak.
    if (socksRelay) { try { socksRelay.close(); } catch (e) {} }
    // A plain sentence for the user and the AI, not puppeteer's raw text.
    if (launchErr && launchErr.code !== 'SOCKS4_DNS_LEAK') {
      const isReal = Boolean(resolvedBrowser && resolvedBrowser.isReal);
      const ver = resolvedBrowser && (resolvedBrowser.major || resolvedBrowser.version);
      const label = usingAntidetect ? 'the anti-detect browser' : `${isReal ? 'Google Chrome' : 'Chrome'}${ver ? ` ${ver}` : ''}`;
      console.error('[SG][launch-failed]', (launchErr && launchErr.message) || launchErr);
      throw describeLaunchError(launchErr, { label, bundled: !isReal });
    }
    throw launchErr;
  }

  // Until the session is registered in activeSessions nothing else tracks this browser, so a throw
  // in post-launch setup would orphan a live Chrome. On failure, tear it down and rethrow.
  let sessionRegistered = false;
  try {

  // DevTools and extension locks are enforced here per profile from the start;
  // Chromium on Windows ignores the policy file (see browserLocks.js).
  await attachBrowserLocks(browser, {
    disableDevtools: browserSettings.disableDevtools === true,
    lockExtensions: browserSettings.lockExtensions === true
  });

  // Keep puppeteer-extra-stealth's targetcreated listener so its evasions (window.chrome, plugins...)
  // reach every new tab; without them BotGuard serves /sorry on "+"-tab searches. Its occasional
  // TargetCloseError on a transient NTP is swallowed by the unhandledRejection handler in main.js.

  // ---- Cross-channel fingerprint injection ----
  // Real Chrome ignores --load-extension and evaluateOnNewDocument races browser-opened tabs, so a
  // browser-level auto-attach (waitForDebuggerOnStart) holds each new tab, popup, frame and worker
  // until its fingerprint is set (attachFingerprintToNewTargets). Dedicated workers are covered there
  // too, so the in-page Worker wrapper stays off unless the auto-attach cannot be set up.
  fpConfig.dedicatedWorkersViaCdp = !fpConfig.nativeEngine;
  const fpInjectSource = `(${fingerprintScript.toString()})(${JSON.stringify(fpConfig)}, ${profileExtrasScript.toString()});`;
  // Android profiles also need a small high-DPR viewport and touch: CDP device emulation makes
  // maxTouchPoints, ontouchstart, devicePixelRatio and the viewport match the Android UA.
  const isMobile = String(profile.deviceClass || '').toLowerCase() === 'mobile'
    || /android/i.test(String(profile.os || ''));
  const mobileMetrics = isMobile ? {
    width: toInt(profile.resolutionW, 412),
    height: toInt(profile.resolutionH, 915),
    deviceScaleFactor: 2.625, // Pixel 7 DPR
    maxTouchPoints: 5
  } : null;
  // Values the auto-attach handler reads for each new target. The screen metrics and the worker
  // prelude are known now; UA, Accept-Language, time zone and geolocation are filled in below once
  // known (applyToPage covers the first page).
  const fpLate = {
    mobileMetrics,
    deviceMetrics: deviceMetricsOverride({ screenW: fpConfig.screenW, screenH: fpConfig.screenH, mobileMetrics, nativeEngine: fpConfig.nativeEngine }),
    workerSource: workerPreludeSource(fpConfig)
  };
  let cdpAutoAttach = false;
  try {
    const rootCdp = await browser.target().createCDPSession();
    const preparedTabs = createPreparedTargets();
    attachFingerprintToNewTargets(rootCdp, rootCdp.connection(), {
      fpConfig,
      fpLate,
      blockLocalNetwork: buildWebsiteRules(browserSettings).blockLocal,
      injectSource: fpInjectSource,
      onPrepared: (targetId) => preparedTabs.mark(targetId),
      onInjectFailed: (info, methods) => console.error('[SG][fingerprint] new-tab injection FAILED (' + methods.join(', ') + ') - this tab may expose the REAL GPU/RAM/WebRTC. profile',
        profileId, title || '', '- target', info.url || info.targetId || info.type)
    });
    await rootCdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    cdpAutoAttach = true;
    // Ctrl+click / middle-click / Shift+click / "Open link in new tab": hold the new tab's first page
    // until the handler above has set the tab up (see holdNewTabDocuments). Optional: without it those
    // tabs get the page script from their second page on, as before.
    try {
      rootCdp.on('Target.detachedFromTarget', (ev) => preparedTabs.forget(ev && ev.targetId));
      const hold = holdNewTabDocuments(rootCdp, preparedTabs, {
        onHeld: ({ url, ms, ready }) => { if (!ready) console.warn('[SG][fingerprint] a new tab was not set up within', ms, 'ms; its first page loads anyway:', String(url || '').slice(0, 120)); }
      });
      await hold.enable();
    } catch (e) {
      console.warn('[SG][fingerprint] new-tab page hold unavailable:', e && e.message ? e.message : e);
    }
  } catch (e) {
    // Fall back to per-page evaluateOnNewDocument in applyToPage and the in-page Worker wrapper.
    fpConfig.dedicatedWorkersViaCdp = false;
  }

  // Track PID to prevent orphaned processes
  const browserProcess = browser.process();
  if (browserProcess) {
    const pid = browserProcess.pid;
    trackPid(pid, userDataDir);
    // Surface Chrome's stderr crash lines and exit code/signal: otherwise a browser that closes
    // by itself leaves no trace, since every CDP path is caught.
    try {
      if (browserProcess.stderr) {
        browserProcess.stderr.on('data', (d) => {
          const s = String(d);
          // Drop known-harmless stderr noise (GCM registration, new_tab_ui "incorrect profile type",
          // bluetooth probing) so genuine crash lines are not buried.
          if (/registration_request\.cc|gcm[\\/]engine|DEPRECATED_ENDPOINT|PHONE_REGISTRATION_ERROR|new_tab_ui\.cc|device_event_log|bluetooth_adapter|Getting Default Adapter/i.test(s)) {
            return;
          }
          if (/FATAL|ERROR:|Check failed|received signal|DCHECK|crash|GPU process|renderer|0xC0000005|access violation/i.test(s)) {
            console.error('[SG][chrome-stderr]', s.trim().slice(0, 600));
          }
        });
      }
    } catch (e) {}
    browserProcess.once('exit', (code, signal) => {
      console.error(`[SG][chrome-exit] pid=${pid} code=${code} signal=${signal} - the profile browser process ended.`);
    });
    browser.on('disconnected', () => {
      console.error(`[SG][browser-disconnected] pid=${pid} - puppeteer lost the connection (browser gone).`);
      untrackPid(pid);
    });
    // Window icon: brand colour for non-Chrome brands; for Chrome only on CfT (hides the "Testing"
    // badge), never over real Chrome's own icon. No-op off Windows.
    const brandIsChrome = !/edge|brave|opera|opr|vivaldi|yandex/i.test(String(profile.browserBrand || ''));
    if (!brandIsChrome || usingCft) {
      try { applyBrandWindowIcon(pid, profile.browserBrand); } catch (e) {}
    }
  }

  const versionString = await browser.version(); // e.g. "Chrome/149.0.7827.155"
  const fullVersionMatch = versionString.match(/\/([\d.]+)/);
  const realFullVersion = fullVersionMatch ? fullVersionMatch[1] : '';
  const realMajor = Number.parseInt(realFullVersion.split('.')[0] || '125', 10);

  const pages = await browser.pages();
  const page = pages[0] || await browser.newPage();
  // Rescue omnibox searches on the first tab; new tabs get the guard in the targetcreated handler.
  attachOmniboxSearchGuard(page, searchEngine, { noSearchRescue: usingAntidetect });

  const manualLat = profile.locationType === 'Custom' ? Number.parseFloat(profile.locationLat) : NaN;
  const manualLng = profile.locationType === 'Custom' ? Number.parseFloat(profile.locationLng) : NaN;

  // Give the auto-attach handler the UA, Client Hints and Accept-Language before the slow geo lookup,
  // so a tab opened meanwhile can't leak the real UA. Timezone/geolocation follow.
  // Accept-Language is the plain fpConfig.langs list, so navigator.languages (pages and workers) is
  // exactly fpConfig.langs and Chrome adds the header's q-values itself (see acceptLanguageOverride).
  const acceptLanguage = acceptLanguageOverride(fpConfig.langs);
  // DNT / Sec-GPC request headers for applyToPage (every tab); see privacyRequestHeaders.
  const privacyHeaders = privacyRequestHeaders(fpConfig);
  // Auto: the launched binary's own version with the profile's OS and brand. A UA picked in the editor
  // (userAgentMode "Custom") is applied as picked, with Client Hints that belong to it.
  const autoUa = buildUserAgentBundle(profile, realMajor, realFullVersion, seed);
  const pickedUa = profileOptions.customUserAgent(profile);
  const ua = pickedUa
    ? profileOptions.customUserAgentBundle(pickedUa, profile, autoUa, { major: realMajor, fullVersion: realFullVersion })
    : autoUa;

  fpLate.ua = ua;
  fpLate.acceptLanguage = acceptLanguage;
  fpLate.workerSource = workerPreludeSource(fpConfig, ua);

  // Fallback when the pre-launch lookup failed: resolve geo in-page so timezone and geolocation still
  // apply via CDP. Authenticate first, or an authenticated proxy answers 407 and the lookup fails.
  if (geoMatchEnabled && !geo && resolvedProxy && profile.timezoneType !== 'Real') {
    if (proxyCreds) await page.authenticate(proxyCreds).catch(() => {});
    geo = await lookupProxyGeo(page);
    if (geo && geo.timezone && (!timezoneId || tzFromLastKnown)) { timezoneId = geo.timezone; tzFromLastKnown = false; }
    if (geo) rememberProxyGeo(resolvedProxy, geo);
    else geo = lastKnownProxyGeo(resolvedProxy); // lat/lng from the last good lookup
  }
  const geoWarning = (geoApplies && !timezoneId) ? GEO_DEGRADED_WARNING : null;
  if (geoWarning) console.warn('[SG][geo] profile', (title || profileId), '- proxy geo lookup failed and no cached geo; host timezone in use.');

  const geoLat = Number.isFinite(manualLat) ? manualLat : (geo && Number.isFinite(geo.lat) ? geo.lat : null);
  const geoLng = Number.isFinite(manualLng) ? manualLng : (geo && Number.isFinite(geo.lon) ? geo.lon : null);

  // Timezone and geolocation depend on the lookup, so hand them to the auto-attach handler only here.
  fpLate.timezoneId = timezoneId;
  fpLate.geoLat = geoLat;
  fpLate.geoLng = geoLng;
  fpLate.geoAcc = toInt(profile.locationAcc, 100);
  // Ask each time (prompt), Always allow (granted) or Block (denied); see targetFingerprintCommands.
  fpLate.geoPermission = profileOptions.geolocationPermission(profile);

  // Apply the full fingerprint to one page: the first tab and every later tab or popup. Idempotent.
  const appliedPages = new WeakSet();
  // Pages whose puppeteer session already carries the fingerprint script (registered once per page).
  const scriptPages = new WeakSet();
  const registerFingerprintScript = async (targetPage) => {
    if (scriptPages.has(targetPage)) return;
    scriptPages.add(targetPage);
    // Built now, not with fpInjectSource: fpConfig.dedicatedWorkersViaCdp turns false when the auto-attach
    // could not be set up, and then this copy must wrap Worker itself.
    await targetPage.evaluateOnNewDocument(`(${fingerprintScript.toString()})(${JSON.stringify(fpConfig)}, ${profileExtrasScript.toString()});`).catch(() => {});
  };
  // Track whether identity setup on the primary tab completed, so a profile never reports
  // "launched" while running with the real identity.
  let injectionDegraded = false;
  // opts.ownTab: a tab the app opened itself (hOpenTab), a plain about:blank page like the first tab.
  const applyToPage = async (targetPage, isNewTab = false, opts = {}) => {
    if (!targetPage || appliedPages.has(targetPage)) return;
    // Attach the omnibox guard before the early returns: a "+" tab is blank at targetcreated and returns
    // early, yet it is the tab users type into. Safe: it only adds a listener (no CDP, auth or
    // interception, which crash transient internal tabs).
    attachOmniboxSearchGuard(targetPage, searchEngine, { noSearchRescue: usingAntidetect });

    let pageUrl = '';
    try { pageUrl = targetPage.url(); } catch (e) {}
    const isInternal = /^(chrome|chrome-extension|devtools|edge|view-source):/i.test(pageUrl);
    // Only a browser-opened tab's transient blank state is deferred; our own about:blank tab is safe.
    const isBlank = !opts.ownTab && (pageUrl === '' || pageUrl === 'about:blank');
    // A blank new tab still gets the fingerprint script before the rest is deferred: its first real
    // document would otherwise load before framenavigated re-applies. This only adds a script to the
    // tab's existing session (no new session, auth or interception). The auto-attach session registers
    // it too; the per-launch guard makes the second copy a no-op.
    if (isNewTab && isBlank && !isInternal) await registerFingerprintScript(targetPage);
    // Skip internal pages and a new tab's transient ''/about:blank state: CDP or proxy-auth work there
    // crashes the browser. The CDP extras apply once the tab reaches a real http(s) page.
    if (isNewTab && (isInternal || isBlank)) return;
    if (isInternal) return;
    appliedPages.add(targetPage);
    try {
      // Register the init script before any other await: a target=_blank popup navigates immediately
      // and would otherwise commit its first document with the real navigator.
      await registerFingerprintScript(targetPage);
      // Proxy auth for HTTP(S) proxies - version-agnostic, no MV2 extension.
      if (proxyCreds) await targetPage.authenticate(proxyCreds).catch(() => {});
      const cdp = await targetPage.target().createCDPSession();
      // The same overrides, in the same order, as the auto-attach gives every new target: UA, Client
      // Hints and Accept-Language, cores, time zone, screen (desktop and Android), touch, geolocation.
      // The anti-detect build sets UA/time zone/cores itself, so it only gets the screen and geolocation.
      for (const c of targetFingerprintCommands('page', fpConfig, fpLate)) {
        await cdp.send(c.method, c.params).catch(() => {});
      }
      // DNT and GPC belong on the wire as HTTP headers, not just navigator. Sec-GPC only for a brand that
      // sends it by itself (Brave), never because DNT is on.
      if (Object.keys(privacyHeaders).length) await targetPage.setExtraHTTPHeaders(privacyHeaders).catch(() => {});
      // Captcha auto-solver (paid 2captcha/anti-captcha; user-supplied API key).
      try { attachCaptchaSolver(targetPage, captcha); } catch (e) {}
      // One interception handler, enabled only when needed: disableVideos aborts media (saves proxy
      // traffic), localNetworkAccess blocks LAN/loopback probing, blockAccess applies the host list.
      const webRules = buildWebsiteRules(browserSettings);
      // The local-network block alone no longer needs this: the auto-attach gives every tab, frame and
      // worker the fast block (localNetworkGuard). Only when the auto-attach could not be set up does it
      // fall back to filtering here. Video blocking and the website list still need the full filter.
      const localHere = webRules.blockLocal && !cdpAutoAttach;
      const needFilter = browserSettings.disableVideos || localHere || webRules.accessEnabled;
      if (needFilter) {
        await targetPage.setRequestInterception(true);
        targetPage.on('request', (req) => {
          try {
            if (browserSettings.disableVideos && req.resourceType() === 'media') return req.abort();
            let host = '';
            try { host = new URL(req.url()).hostname.toLowerCase(); } catch (e) { host = ''; }
            if (host) {
              if (webRules.blockLocal && isLocalNetworkUrl(req.url())) return req.abort(); // same rule as the guard, sign-in returns allowed
              if (webRules.accessEnabled) {
                const listed = webRules.hostListed(host);
                if (webRules.accessMode === 'blocklist' && listed) return req.abort();
                if (webRules.accessMode === 'allowlist' && !listed) return req.abort();
              }
            }
            return req.continue();
          } catch (e) {
            try { req.continue(); } catch (_) {}
          }
        });
      }
      // Smart Autofill on this tab and later navigations; a no-op unless the persona bridge is configured.
      await attachPersonaAutofill(targetPage, { sessionId: profileId != null && profileId !== '' ? profileId : null });
    } catch (e) {
      // Best-effort per page, but record that identity setup did not complete so the UI can warn
      // instead of implying protection that isn't there.
      if (!isNewTab) injectionDegraded = true;
      console.error('[SG][fingerprint] injection error on', (isNewTab ? 'new tab' : 'primary tab'),
        'for profile', profileId, title || '', '-', (e && e.message) || e);
    }
  };

  await applyToPage(page);
  watchPageForBlocks(page, profileId, sessionProxyId);
  if (injectionDegraded) {
    console.error('[SG][fingerprint] WARNING: profile', (title || profileId),
      'launched WITHOUT full fingerprint masking - the real UA/timezone/devices may be exposed.');
  }

  // New tabs/popups already get the JS fingerprint from the CDP auto-attach. This handler adds what
  // injection can't: proxy auth, UA/timezone/geo CDP overrides, request filtering, DNT and captcha.
  browser.on('targetcreated', async (target) => {
   try {
    const targetType = target.type();
    // Workers are separate realms where CreepJS rereads the navigator. The auto-attach already set them
    // up before they started; this late pass is only the fallback when it could not be set up.
    if (targetType === 'service_worker' || targetType === 'shared_worker' || targetType === 'worker') {
      if (cdpAutoAttach) return;
      try {
        const wcdp = await target.createCDPSession();
        for (const c of targetFingerprintCommands(targetType, fpConfig, fpLate)) {
          await wcdp.send(c.method, c.params).catch(() => {});
        }
      } catch (e) { /* worker target may close immediately */ }
      return;
    }
    if (targetType !== 'page') return;
    try {
      const newPage = await target.page();
      if (!newPage) return;
      // Authenticate before applyToPage's blank-tab early return: a new tab's first request draws a 407
      // that never fires framenavigated, so the tab would load forever. authenticate() answers it in flight.
      if (proxyCreds) await newPage.authenticate(proxyCreds).catch(() => {});
      await applyToPage(newPage, true).catch(() => {});
      watchPageForBlocks(newPage, profileId, sessionProxyId);
      // A new tab usually starts on the internal NTP (skipped above), so apply once it reaches a real site
      // (idempotent). The .catch keeps a transient CDP error from becoming an unhandledRejection.
      newPage.on('framenavigated', (frame) => {
        try { if (frame === newPage.mainFrame()) applyToPage(newPage, true).catch(() => {}); } catch (e) {}
      });
    } catch (e) { /* ignore transient targets */ }
   } catch (outer) { /* never let a new-tab/worker target tear down the session */ }
  });

  // Start-page check links open in a new tab from the main process, authenticating before goto so an
  // authenticated proxy never stalls the tab on a 407 (a popup would race per-tab auth).
  const hOpenTab = async (url) => {
      try {
        if (typeof url !== 'string' || !/^https?:/i.test(url)) return;
        const np = await browser.newPage();
        // The whole fingerprint goes on before the first navigation, as on the first tab: the blank-tab
        // deferral in applyToPage is for browser-opened tabs, not this one.
        await applyToPage(np, true, { ownTab: true }).catch(() => {});
        if (proxyCreds) await np.authenticate(proxyCreds).catch(() => {});
        await np.bringToFront().catch(() => {});
        await np.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      } catch (e) { /* best-effort - a failed open must never affect the session */ }
  };
  // No exposeFunction: its binding would sit on window of every later document in this tab. The bridge
  // lives on the file:// start page only, which calls window.__sgBridge('__sgzOpenTab', href).
  try { await attachPageBridge(page, { __sgzOpenTab: hOpenTab }, { fileOnly: true }); } catch (e) { /* bridge optional */ }

  // On-startup mode: 'detection' shows the SoftGlaze IP/fingerprint start page;
  // 'blank' and 'last' skip it (no proxy-detection page) and open about:blank.
  const startupMode = browserSettings.mode || 'detection';
  let startUrl = 'about:blank';
  let hostedUrl = null;
  if (startupMode === 'detection') {
    // What this profile is set to, shown beside what websites read. On the anti-detect engine the UA and
    // Client Hints come from the engine's own flags (unless the user picked a UA), so they are not compared.
    let fp = null;
    try {
      const engineLabel = usingAntidetect
        ? `SoftGlaze anti-detect Chromium${engineChoice && engineChoice.version ? ` ${engineChoice.version}` : ''}`
        : `${chosenBrowser && chosenBrowser.isReal ? 'Google Chrome' : 'Chrome for Testing'}${realMajor ? ` ${realMajor}` : ''}`;
      fp = profileSummary(fpConfig, { ua: usingAntidetect && !(ua && ua.custom) ? null : ua, os: profile.os, engine: engineLabel, fonts: profile.fontsType });
    } catch (e) { fp = null; }
    startUrl = await generateStartPage(userDataDir, { title, profileId: profileId || 'TEMP-ID', proxyLabel, geo, startPageLinks, fp });
    // The same page from start.softglaze.net unless the owner chose the local copy (Settings > On startup);
    // the local file stays as the fallback when the site does not answer.
    if (browserSettings.startPageSource !== 'local') {
      let appVersion = '';
      try { appVersion = require('electron').app.getVersion(); } catch (e) { /* tests */ }
      hostedUrl = hostedStartUrl({ title, profileId: profileId || 'TEMP-ID', proxyLabel, geo, startPageLinks, appVersion, fp });
    }
  }
  // One log line naming the engine and binary, to confirm the anti-detect engine engaged rather than
  // falling back to stock Chrome (which happens when its binary isn't downloaded yet).
  console.log(`[SG][launch] antidetect=${usingAntidetect} cft=${usingCft} realChrome=${Boolean(chosenBrowser && chosenBrowser.isReal)} minCdp=${browserSettings.minimizeCdpFootprint === true} binary=${String((chosenBrowser && chosenBrowser.exePath) || '').split(/[\\/]/).pop()}${engineChoice ? ` engine=${engineChoice.version} (${engineChoice.reason}${engineChoice.disableCanvas ? ', canvas spoofing off' : ''})` : ''}`);
  if (engineChoice && engineChoice.warning) console.warn(`[SG][launch] ${engineChoice.warning}`);
  if (hostedUrl) {
    const usedHosted = await openHostedStartPage(page, hostedUrl);
    if (!usedHosted) await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  } else {
    await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  }
  // A start URL given for this launch then opens in the main tab (Back returns to the start page).
  if (launchUrl) await openLaunchUrl(page, launchUrl, proxyCreds);

  // Open this profile's saved start links through hOpenTab, which authenticates before each
  // navigation; a bare newPage() would stall each tab on a 407.
  if (Array.isArray(startupUrls) && startupUrls.length) {
    let rest = startupUrls;
    // Without the detection page the first tab is a throwaway about:blank, so reuse it for the first
    // link, unless this launch's start URL already holds it.
    if (startupMode !== 'detection' && !launchUrl) {
      const first = startupUrls[0];
      if (typeof first === 'string' && /^https?:/i.test(first)) {
        if (proxyCreds) await page.authenticate(proxyCreds).catch(() => {});
        await page.goto(first, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
        rest = startupUrls.slice(1);
      }
    }
    for (const u of rest) await hOpenTab(u);
    // Leave the user looking at the first tab rather than the last one opened.
    try { await page.bringToFront(); } catch (e) { /* best-effort */ }
  }

  const sessionId = String(profileId || crypto.randomUUID());
  // Debugging endpoint for the local REST API, so users can attach Playwright/Puppeteer/Selenium.
  let wsEndpoint = null;
  try { wsEndpoint = browser.wsEndpoint(); } catch (e) { wsEndpoint = null; }
  let sessionPid = null;
  let sessionProcess = null; // the Chrome ChildProcess, to read its exit code on disconnect
  try { sessionProcess = browser.process() || null; sessionPid = sessionProcess ? sessionProcess.pid : null; } catch (e) { sessionPid = null; sessionProcess = null; }
  activeSessions.set(sessionId, {
    browser,
    page,
    userDataDir,
    wsEndpoint,
    pid: sessionPid,
    title: title || `Profile ${sessionId}`,
    proxyLabel,
    injectionOk: !injectionDegraded,
    geoWarning,
    socksRelay, // local auth relay (or null), closed when the session ends
    openTab: hOpenTab, // opens a page in a new tab with proxy auth (retryBlockedPage)
    // The profile's screen (and Android viewport) override, or null: a full-page screenshot resets
    // device metrics, and the AI page tools put this back (reapplyScreenMetrics).
    screenMetrics: fpLate.deviceMetrics || null,
    windowStacked: Boolean(stackedWin), // opened in the deck: "only the active profile" minimises these
    createdAt: new Date()
  });
  sessionRegistered = true;
  browser.on('disconnected', () => {
    activeSessions.delete(sessionId);
    if (socksRelay) { try { socksRelay.close(); } catch (e) {} }
    // Classify the disconnect: app shutdown and app Stop are clean. Otherwise a process that exits
    // normally (code 0, e.g. the user closed the window) is a close, not a crash.
    const intentional = intentionalClose.has(sessionId);
    if (intentional) intentionalClose.delete(sessionId);
    const emit = (exit) => {
      const reason = classifyBrowserExit({ shuttingDown, intentional, exit });
      emitSessionEvent({ type: reason === 'crash' ? 'crashed' : 'closed', sessionId, reason });
    };
    if (shuttingDown || intentional) { emit(null); return; }
    waitForProcessExit(sessionProcess, 3000).then(emit, () => emit(null));
  });

  // Emit and return inside the guard try: sessionId, wsEndpoint and the rest are block-scoped to it.
  emitSessionEvent({ type: 'launched', sessionId, profileId: (profileId != null ? Number(profileId) : null), engine: 'chrome', pid: sessionPid });
  return { sessionId, userDataDir, wsEndpoint, engineVersion: engineChoice ? engineChoice.version : null, engineWarning: (engineChoice && engineChoice.warning) || null, injectionOk: !injectionDegraded, geoDegraded: Boolean(geoWarning), geoWarning };

  } catch (launchErr) {
    // Setup failed before registration: close the orphaned browser and relay, then rethrow.
    if (!sessionRegistered) {
      try { await browser.close(); } catch (e) { /* already gone */ }
      if (socksRelay) { try { socksRelay.close(); } catch (e) {} }
    }
    throw launchErr;
  }
}

// Navigate a running session's primary page (used by the Cookie Warmer). Returns true on success;
// never throws, so a dead tab or slow site can't crash the warmer or the main process.
async function navigateSession(sessionId, url, options = {}) {
  const id = String(sessionId || '').trim();
  const session = activeSessions.get(id);
  if (!session || !session.page) return false;
  try {
    await session.page.goto(String(url), {
      waitUntil: options.waitUntil || 'domcontentloaded',
      timeout: Number(options.timeout) || 30000
    });
    return true;
  } catch (e) {
    return false;
  }
}

// ---- Block pages ----
// Watches each tab's main documents for block and challenge pages (blockDetect) and reports a
// confirmed one as a 'blocked' session event; ipcHandlers decides what to do about it.
const blockWatch = new WeakMap(); // page -> { seen, last, cdp }; seen = blocked URLs reported or in their grace period

// The tab title from its navigation entry. No script runs in the page, so this adds no
// Runtime.enable on the minimal-CDP engine.
async function tabTitle(page, state) {
  try {
    if (!state.cdp) state.cdp = await page.target().createCDPSession();
    const history = await state.cdp.send('Page.getNavigationHistory');
    const entry = history && Array.isArray(history.entries) ? history.entries[history.currentIndex] : null;
    return entry && entry.title ? String(entry.title) : '';
  } catch (e) {
    state.cdp = null;
    return '';
  }
}

function watchPageForBlocks(page, profileId, proxyId) {
  if (!page || profileId == null || blockWatch.has(page)) return;
  const sessionId = String(profileId);
  const state = { seen: new Set(), last: null, cdp: null };
  blockWatch.set(page, state);

  const report = async (doc, verdict) => {
    state.seen.add(doc.url);
    if (!verdict.hard) {
      // A good IP often passes a challenge by itself within seconds; only a page still blocked
      // after the grace period counts.
      await sleep(blockDetect.GRACE_MS);
      if (page.isClosed()) return;
      const cur = state.last || doc;
      const again = blockDetect.classifyBlock({ url: page.url(), status: cur.status, headers: cur.headers, title: await tabTitle(page, state) });
      if (!again.blocked) { state.seen.delete(doc.url); return; }
    }
    // A start-up tab can be blocked before the session is registered; a tab of a session that has
    // since closed (or been relaunched under the same id) reports nothing.
    const live = () => { const s = activeSessions.get(sessionId); return Boolean(s && s.browser === page.browser()); };
    for (let i = 0; i < 60 && !live() && !page.isClosed() && page.browser().isConnected(); i += 1) await sleep(1000);
    if (page.isClosed() || !live()) return;
    emitSessionEvent({ type: 'blocked', sessionId, profileId: Number(profileId), proxyId, url: doc.url, kind: verdict.kind });
  };

  const inspect = async (withTitle) => {
    const doc = state.last;
    if (!doc || state.seen.has(doc.url)) return;
    const title = withTitle ? await tabTitle(page, state) : '';
    if (state.last !== doc || state.seen.has(doc.url)) return; // replaced or already claimed meanwhile
    const verdict = blockDetect.classifyBlock({ ...doc, title });
    if (verdict.blocked) await report(doc, verdict);
  };

  // Main-frame documents only: a CAPTCHA iframe inside a normal page is not a block.
  page.on('response', (res) => {
    try {
      const req = res.request();
      if (!req.isNavigationRequest() || req.frame() !== page.mainFrame()) return;
      const url = res.url();
      if (!/^https?:/i.test(url)) return;
      state.last = { url, status: res.status(), headers: res.headers() };
      inspect(false).catch(() => {});
    } catch (e) { /* a closing tab */ }
  });
  // Title-based signals need the parsed document.
  page.on('domcontentloaded', () => { inspect(true).catch(() => {}); });
}

// Opens a blocked page again in a running session. With blockedUrl: reloads the tab that showed it
// (re-armed, so a block that persists is reported once more), or nothing if that tab is gone.
// Without (a freshly relaunched session): a blank first tab, else a new tab.
async function retryBlockedPage(sessionId, blockedUrl, retryUrl) {
  const session = activeSessions.get(String(sessionId || '').trim());
  const url = String(retryUrl || '');
  if (!session || !session.browser || !/^https?:\/\//i.test(url)) return false;
  let target = null;
  if (blockedUrl) {
    let pages = [];
    try { pages = await session.browser.pages(); } catch (e) { pages = []; }
    target = pages.find((p) => { const w = blockWatch.get(p); return w && w.seen.has(blockedUrl) && !p.isClosed(); }) || null;
    if (!target) return false;
  } else if (session.page && !session.page.isClosed() && /^(about:blank)?$/.test(session.page.url())) {
    target = session.page;
  }
  if (target) {
    const w = blockWatch.get(target);
    if (w && blockedUrl) w.seen.delete(blockedUrl);
    try {
      await target.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      return true;
    } catch (e) {
      return false;
    }
  }
  if (typeof session.openTab === 'function') {
    await session.openTab(url);
    return true;
  }
  return false;
}

// ---- Cookie Robot / Session Warmer (Pro) ----
// Visits real sites on a running session (navigate, dismiss consent, scroll, dwell) to build cookies
// and history with the profile's own proxy and fingerprint. Errors go to `errors`, never thrown.
async function dismissCookieConsent(page) {
  // 1) Known one-click selectors (covers OneTrust / Cookiebot / common CMPs).
  const selectors = [
    '#onetrust-accept-btn-handler',
    '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
    'button[aria-label="Accept all"]',
    'button[aria-label="Accept all cookies"]',
    '.fc-cta-consent', '.js-accept-cookies', '#accept-cookies'
  ];
  for (const sel of selectors) {
    try {
      const el = await page.$(sel);
      if (el) { await el.click({ delay: 30 }).catch(() => {}); await sleep(250); return true; }
    } catch (e) { /* try the next selector */ }
  }
  // 2) Text-based fallback for buttons whose markup varies by site.
  try {
    const clicked = await page.evaluate(() => {
      const wants = ['accept all', 'accept cookies', 'i agree', 'agree', 'got it', 'allow all', 'accept'];
      const nodes = Array.from(document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]'));
      for (const n of nodes) {
        const t = (n.innerText || n.textContent || n.value || '').trim().toLowerCase();
        if (t && wants.some((w) => t === w || t.startsWith(w))) { n.click(); return true; }
      }
      return false;
    });
    return Boolean(clicked);
  } catch (e) { return false; }
}

async function humanScroll(page, opts = {}) {
  const steps = Math.max(2, Math.min(12, Number(opts.steps) || 5));
  try {
    for (let i = 0; i < steps; i++) {
      const dy = 250 + Math.floor(Math.random() * 500);
      await page.evaluate((y) => window.scrollBy({ top: y, behavior: 'smooth' }), dy).catch(() => {});
      await sleep(400 + Math.floor(Math.random() * 1100));
    }
    // Occasionally scroll back up a little, like a real reader.
    if (Math.random() < 0.5) {
      await page.evaluate(() => window.scrollBy({ top: -300, behavior: 'smooth' })).catch(() => {});
      await sleep(300 + Math.floor(Math.random() * 700));
    }
  } catch (e) { /* non-fatal */ }
}

async function runCookieRobot(sessionId, targetUrls = [], opts = {}) {
  const id = String(sessionId || '').trim();
  const session = activeSessions.get(id);
  if (!session || !session.page) throw new Error('That profile is not running.');
  const urls = (Array.isArray(targetUrls) ? targetUrls : []).map((u) => String(u || '').trim()).filter(Boolean);
  if (!urls.length) throw new Error('runCookieRobot needs at least one target URL.');

  const page = session.page;
  const result = { visited: [], errors: [] };
  for (const url of urls) {
    try {
      const target = /^https?:\/\//i.test(url) ? url : `https://${url}`;
      const ok = await navigateSession(id, target, { waitUntil: 'domcontentloaded', timeout: 45000 });
      if (!ok) { result.errors.push({ url, error: 'navigation failed' }); continue; }
      await sleep(700 + Math.floor(Math.random() * 1200));
      await dismissCookieConsent(page).catch(() => {});
      await humanScroll(page, opts).catch(() => {});
      await sleep(Number(opts.perUrlMs) > 0 ? Number(opts.perUrlMs) : (1500 + Math.floor(Math.random() * 3000)));
      result.visited.push(target);
    } catch (e) {
      result.errors.push({ url, error: (e && e.message) || 'failed' });
    }
  }
  return result;
}

// Click a few random visible links/buttons as browsing noise. Never throws; stops if the page
// navigates away. Returns the click count.
async function randomClicks(page, count = 2) {
  const n = Math.max(1, Math.min(6, Number(count) || 2));
  let clicked = 0;
  for (let i = 0; i < n; i++) {
    try {
      const did = await page.evaluate(() => {
        const inView = (el) => {
          const r = el.getBoundingClientRect();
          return r.width > 8 && r.height > 8 && r.top >= 0 && r.top < (window.innerHeight || 800) && r.left >= 0;
        };
        const nodes = Array.from(document.querySelectorAll('a[href], button, [role="button"]')).filter(inView);
        if (!nodes.length) return false;
        const el = nodes[Math.floor(Math.random() * nodes.length)];
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
        return true;
      });
      if (!did) break;
      clicked += 1;
      await sleep(600 + Math.floor(Math.random() * 1400));
    } catch (e) { break; } // page likely navigated - stop clicking
  }
  return clicked;
}

// Navigate to a random same-origin link to build in-site history (skips obvious
// sign-out links). Returns true if it navigated.
async function clickRandomLink(page) {
  try {
    const href = await page.evaluate(() => {
      const origin = location.origin;
      const links = Array.from(document.querySelectorAll('a[href]'))
        .map((a) => a.href)
        .filter((h) => { try { const u = new URL(h); return u.origin === origin && !/(logout|sign-?out)/i.test(h); } catch (e) { return false; } });
      if (!links.length) return null;
      return links[Math.floor(Math.random() * links.length)];
    });
    if (!href) return false;
    await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    return true;
  } catch (e) { return false; }
}

// Cookie Warmer interaction on the live page: dismiss consent, scroll, then per-site clicks.
// Best-effort; returns what it did.
async function warmInteract(sessionId, opts = {}) {
  const id = String(sessionId || '').trim();
  const session = activeSessions.get(id);
  if (!session || !session.page) return { ok: false, consent: false, scrolled: false, clicked: 0 };
  const page = session.page;
  const out = { ok: true, consent: false, scrolled: false, clicked: 0 };
  try { out.consent = Boolean(await dismissCookieConsent(page).catch(() => false)); } catch (e) { /* non-fatal */ }
  if (opts.scroll !== false) { try { await humanScroll(page, opts); out.scrolled = true; } catch (e) { /* non-fatal */ } }
  const mode = String(opts.clickMode || 'none');
  try {
    if (mode === 'random') out.clicked = await randomClicks(page, opts.clicks || 2);
    else if (mode === 'links') out.clicked = (await clickRandomLink(page)) ? 1 : 0;
  } catch (e) { /* best-effort */ }
  return out;
}

// ---- Human Paste typing (Premium) ----
// Anti-fraud flags credentials that appear instantly, so type one key at a time via CDP with a
// random 40-150 ms gap. Best-effort: a failed key is skipped and it never throws.
function humanKeyProps(ch) {
  if (ch === '\n' || ch === '\r') {
    return { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' };
  }
  if (ch === '\t') return { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 };
  // For printable characters, `text` is what makes Chrome insert the glyph.
  return { key: ch, text: ch, unmodifiedText: ch };
}

async function humanType(sessionId, text, options = {}) {
  const session = activeSessions.get(String(sessionId || '').trim());
  if (!session || !session.page) return { ok: false, error: 'That profile is not running.' };
  const str = String(text == null ? '' : text);
  if (!str) return { ok: true, typed: 0 };

  const minDelay = Math.max(0, Number(options.minDelay) || 40);
  const maxDelay = Math.max(minDelay, Number(options.maxDelay) || 150);

  let cdp;
  try { cdp = await session.page.target().createCDPSession(); }
  catch (e) { return { ok: false, error: 'Could not attach to the running session.' }; }

  let typed = 0;
  try {
    for (const ch of str) {
      const props = humanKeyProps(ch);
      try {
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...props });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...props });
        typed += 1;
      } catch (e) { /* skip a problematic key, keep the rhythm going */ }
      const delay = minDelay + Math.floor(Math.random() * (maxDelay - minDelay + 1));
      await sleep(delay);
    }
  } finally {
    try { await cdp.detach(); } catch (e) {}
  }
  return { ok: true, typed };
}

// ---- Synchronizer (Premium): Master input is replayed into every Slave profile ----
// Launch, grouping, CDP plumbing and click/key mirroring work; pointer moves, scroll sync,
// viewport coordinate mapping and screenshot diffing are still TODO.
const syncGroups = new Map(); // groupId -> { masterSessionId, slaves:[{sessionId, cdp}], dispose }

async function launchSynchronizedSessions(profileIds, launchProfileById) {
  if (!Array.isArray(profileIds) || profileIds.length < 2) {
    throw new Error('Synchronize needs at least two profiles (one Master + one or more Slaves).');
  }
  if (typeof launchProfileById !== 'function') {
    throw new Error('Synchronizer launch dependency was not provided.');
  }
  const [masterId, ...slaveIds] = profileIds;

  // Master first so it is the focused/front window the operator drives.
  const master = await launchProfileById(masterId);
  const slaves = [];
  for (const sid of slaveIds) {
    try { slaves.push({ profileId: sid, ...(await launchProfileById(sid)) }); }
    catch (e) { /* one slave failing must not abort the whole group */ }
  }

  const groupId = `sync-${master.sessionId}`;
  const group = await beginSyncGroup(master.sessionId, slaves.map((s) => s.sessionId)).catch(() => null);

  return {
    groupId,
    master: { profileId: masterId, sessionId: master.sessionId },
    slaves: slaves.map((s) => ({ profileId: s.profileId, sessionId: s.sessionId })),
    mirroring: Boolean(group)
  };
}

// Attach CDP to each Slave and inject a capture binding into the Master that
// forwards discrete input events to be replayed. Returns the group handle.
async function beginSyncGroup(masterSessionId, slaveSessionIds) {
  const masterSession = activeSessions.get(String(masterSessionId));
  if (!masterSession || !masterSession.page) throw new Error('Master session is not running.');

  const slaves = [];
  for (const sid of slaveSessionIds) {
    const s = activeSessions.get(String(sid));
    if (!s || !s.page) continue;
    try {
      const cdp = await s.page.target().createCDPSession();
      slaves.push({ sessionId: String(sid), cdp });
    } catch (e) { /* skip slaves we can't attach to */ }
  }

  // Replay a captured Master event into every Slave (best-effort per slave).
  const mirror = async (evt) => {
    if (!evt || typeof evt !== 'object') return;
    for (const slave of slaves) {
      try {
        if (evt.k === 'click') {
          // TODO: normalize x/y across Slave viewports and scroll offsets; raw client coords replay 1:1.
          await slave.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: evt.x, y: evt.y, button: evt.button === 2 ? 'right' : 'left', clickCount: 1 });
          await slave.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: evt.x, y: evt.y, button: evt.button === 2 ? 'right' : 'left', clickCount: 1 });
        } else if (evt.k === 'key') {
          const props = humanKeyProps(evt.text || evt.key || '');
          await slave.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...props });
          await slave.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...props });
        }
        // TODO: handle 'mousemove' (throttled) and 'scroll'.
      } catch (e) { /* a slave may have navigated/closed - ignore and continue */ }
    }
  };

  // Capture Master input in a private isolated world: its listeners see every DOM event, but the
  // page's window gets no binding, __sgBridge or capture function. Torn down with the group.
  const hSyncDispatch = (evt) => { mirror(evt).catch(() => {}); return { ok: true }; };
  let world = null;
  try { world = await attachIsolatedWorld(masterSession.page, { syncDispatch: hSyncDispatch }, syncCaptureClientScript.toString()); } catch (e) { world = null; }
  if (world && !world.ok) world = null; // mirroring is best-effort; the windows still launch

  const dispose = async () => {
    if (world) {
      const w = world;
      world = null;
      try { await w.evaluate(() => { window.__syncStopped = true; }); } catch (e) { /* page may be gone */ }
      try { await w.dispose(); } catch (e) { /* ignore */ }
    }
    for (const slave of slaves) { try { await slave.cdp.detach(); } catch (e) {} }
  };
  const group = { masterSessionId: String(masterSessionId), slaves, dispose };
  syncGroups.set(group.masterSessionId, group);

  // Auto-clean the group when the Master disconnects.
  try { masterSession.browser.on('disconnected', () => { dispose().catch(() => {}); syncGroups.delete(group.masterSessionId); }); } catch (e) {}
  return group;
}

// Runs in the Master's isolated world (see beginSyncGroup). Self-contained.
function syncCaptureClientScript(rpc) {
  var post = function (payload) {
    if (window.__syncStopped) return;
    try { Promise.resolve(rpc('syncDispatch', payload)).catch(function () {}); } catch (e) { /* ignore */ }
  };
  try {
    document.addEventListener('click', function (e) { post({ k: 'click', x: Math.round(e.clientX), y: Math.round(e.clientY), button: e.button }); }, true);
    document.addEventListener('keydown', function (e) { post({ k: 'key', key: e.key, code: e.code, keyCode: e.keyCode, text: e.key && e.key.length === 1 ? e.key : '' }); }, true);
    // TODO: capture 'mousemove' (throttled) and 'scroll' here too.
  } catch (e) { /* ignore */ }
}

// Close a browser without hanging the caller: a wedged Chrome can leave close() pending forever and
// block app quit, so race it against a timeout and SIGKILL the tracked process.
async function closeBrowserWithTimeout(session, timeoutMs = 8000) {
  if (!session || !session.browser) return;
  const browser = session.browser;
  let pid = session.pid || null;
  if (!pid) { try { const p = browser.process(); pid = p ? p.pid : null; } catch (e) { pid = null; } }
  let timer = null;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs); });
  const closed = browser.close().then(() => 'closed', () => 'error');
  const outcome = await Promise.race([closed, timeout]);
  if (timer) clearTimeout(timer);
  if (outcome !== 'closed') {
    // Windows has no process groups, so killing only the parent PID orphans renderer/GPU children that
    // hold the userDataDir lock. taskkill /T kills the whole tree.
    if (process.platform === 'win32' && pid) {
      try { require('node:child_process').spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }); }
      catch (e) { try { process.kill(pid, 'SIGKILL'); } catch (e2) { /* already gone */ } }
    } else {
      try { const p = browser.process(); if (p && !p.killed) p.kill('SIGKILL'); } catch (e) { /* ignore */ }
      if (pid) { try { process.kill(pid, 'SIGKILL'); } catch (e) { /* already gone */ } }
    }
  }
  // Close the relay too (idempotent): on the force-kill path 'disconnected' might not fire.
  if (session.socksRelay) { try { session.socksRelay.close(); } catch (e) {} }
}

async function closeProfileSession(sessionId) {
  const id = String(sessionId || '').trim();
  const session = activeSessions.get(id);
  if (!session) return { closed: false };
  intentionalClose.add(id); // deliberate close - the disconnect must not be read as a crash
  await closeBrowserWithTimeout(session);
  activeSessions.delete(id);
  return { closed: true };
}

async function closeAllProfileSessions() {
  shuttingDown = true; // quitting: not crashes; SessionState rows stay 'running' for restore
  // Close every session concurrently, each with its own timeout+force-kill, so one
  // wedged Chrome can't stall the whole quit sequence behind the others.
  await Promise.all(Array.from(activeSessions.values()).map((s) => closeBrowserWithTimeout(s)));
  activeSessions.clear();
}

// Drop registry entries whose Chromium exited without firing 'disconnected' (kill, crash, OOM),
// keeping the running count honest for the concurrency cap and the UI. Returns the number pruned.
function pruneDeadSessions() {
  let pruned = 0;
  for (const [sessionId, session] of activeSessions) {
    let alive = true;
    try { alive = Boolean(session && session.browser && session.browser.isConnected()); }
    catch (e) { alive = false; }
    if (!alive) { activeSessions.delete(sessionId); pruned += 1; }
  }
  return pruned;
}

function formatUptime(createdAt) {
  const totalSec = Math.max(0, Math.floor((Date.now() - createdAt.getTime()) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

// ---- Cookie I/O and leak test over CDP (live session) ----
// Reads real values from the running page: navigator, timezone, screen, WebRTC IPs and the exit IP
// (fetched in-page, through the proxy). Returns { env, webrtcIps, exit }, or null when not running.
async function liveLeakTest(sessionId) {
  const id = String(sessionId || '').trim();
  const session = activeSessions.get(id);
  if (!session || !session.page) return null;
  const page = session.page;

  const env = await page.evaluate(() => ({
    userAgent: navigator.userAgent,
    languages: navigator.languages,
    platform: navigator.platform,
    vendor: navigator.vendor,
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemory: navigator.deviceMemory || null,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    screen: { width: screen.width, height: screen.height },
    doNotTrack: navigator.doNotTrack
  })).catch(() => ({}));

  // Tools > Test this profile: Client Hints, the main language, the graphics driver strings and the
  // automation flags, read the way a website would. Each part is optional; a failure leaves it out.
  const extra = await page.evaluate(async () => {
    const out = { language: navigator.language, webdriver: navigator.webdriver === true, pluginsLength: navigator.plugins ? navigator.plugins.length : 0, hasChromeObject: typeof window.chrome === 'object' && window.chrome !== null };
    try {
      const d = navigator.userAgentData;
      if (d) {
        out.hints = { mobile: d.mobile, platform: d.platform, brands: (d.brands || []).map((b) => ({ brand: b.brand, version: b.version })) };
        try {
          const h = await d.getHighEntropyValues(['platformVersion', 'architecture', 'bitness', 'model']);
          out.hints.platformVersion = h.platformVersion || ''; out.hints.architecture = h.architecture || ''; out.hints.bitness = h.bitness || '';
        } catch (e) { /* low-entropy values only */ }
      }
    } catch (e) { /* no Client Hints */ }
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        out.webgl = { vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR), renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
      }
    } catch (e) { /* no WebGL */ }
    return out;
  }).catch(() => ({}));
  Object.assign(env, extra);

  const webrtcIps = await page.evaluate(() => new Promise((resolve) => {
    const ips = new Set();
    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    } catch (e) { resolve([]); return; }
    pc.createDataChannel('probe');
    pc.onicecandidate = (e) => {
      if (!e || !e.candidate || !e.candidate.candidate) return;
      const m = /([0-9]{1,3}(?:\.[0-9]{1,3}){3})|([a-fA-F0-9]{1,4}(?::[a-fA-F0-9]{1,4}){7})/.exec(e.candidate.candidate);
      if (m && m[0]) ips.add(m[0]);
    };
    pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => {});
    setTimeout(() => { try { pc.close(); } catch (e) {} resolve([...ips]); }, 2500);
  })).catch(() => []);

  let exit = null;
  try {
    exit = await page.evaluate(async () => {
      const r = await fetch('https://ipinfo.io/json', { cache: 'no-store' });
      return r.json();
    });
  } catch (e) { exit = null; }

  return { env, webrtcIps, exit };
}

// Opens a page in a new tab of a running session (Tools > Test this profile > "Open the full test page").
// Returns false when the profile is not running.
async function openUrlInSession(sessionId, url) {
  const id = String(sessionId || '').trim();
  const session = activeSessions.get(id);
  if (!session || !session.browser) return false;
  const tab = await session.browser.newPage();
  await tab.goto(String(url), { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  try { await tab.bringToFront(); } catch (e) { /* not fatal */ }
  return true;
}

// Pick a live page target: the stored session.page goes stale after a cross-origin navigation or a
// closed tab, and createCDPSession then fails with "No target with given id found".
async function sessionCdpSession(session) {
  let target = null;
  try {
    const pages = await session.browser.pages();
    const live = pages.find((p) => { try { return !p.isClosed(); } catch (e) { return true; } });
    target = (live || session.page).target();
  } catch (e) {
    target = session.page && session.page.target();
  }
  if (!target) throw new Error('No live browser target for this session.');
  return target.createCDPSession();
}

async function exportSessionCookies(sessionId) {
  const id = String(sessionId || '').trim();
  const session = activeSessions.get(id);
  if (!session || !session.browser) return null;
  const client = await sessionCdpSession(session);
  try {
    const { cookies } = await client.send('Network.getAllCookies');
    return Array.isArray(cookies) ? cookies : [];
  } finally {
    await client.detach().catch(() => {});
  }
}

// Injects cookie params (CDP CookieParam shape) into the running session's
// browser-wide store. Returns { imported } or null when the profile isn't running.
async function importSessionCookies(sessionId, cookies) {
  const id = String(sessionId || '').trim();
  const session = activeSessions.get(id);
  if (!session || !session.browser) return null;
  if (!Array.isArray(cookies) || cookies.length === 0) return { imported: 0 };
  const client = await sessionCdpSession(session);
  try {
    await client.send('Network.setCookies', { cookies });
    return { imported: cookies.length };
  } finally {
    await client.detach().catch(() => {});
  }
}

// Read/write a profile's cookies without a visible session by opening its userDataDir headless.
// The caller must ensure the profile isn't running (a second open on the same userDataDir conflicts).
async function withOfflineProfile(opts, fn) {
  const { userDataDir, executablePath } = opts || {};
  if (!userDataDir) throw new Error('No data directory for this profile.');
  const args = ['--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage', '--disable-extensions', NO_RELAUNCH_ARG];
  const launchOptions = { headless: true, userDataDir, args };
  if (executablePath) launchOptions.executablePath = executablePath;
  const browser = await puppeteer.launch(launchOptions);
  browser.removeAllListeners('targetcreated'); // no stealth auto-inject flood here either
  try {
    const page = (await browser.pages())[0] || await browser.newPage();
    const client = await page.target().createCDPSession();
    try { return await fn(client); }
    finally { await client.detach().catch(() => {}); }
  } finally {
    await browser.close().catch(() => {});
  }
}

async function exportStoredCookies(opts) {
  return withOfflineProfile(opts, async (client) => {
    const { cookies } = await client.send('Network.getAllCookies');
    return Array.isArray(cookies) ? cookies : [];
  });
}

async function importStoredCookies(opts, cookies) {
  if (!Array.isArray(cookies) || cookies.length === 0) return { imported: 0 };
  return withOfflineProfile(opts, async (client) => {
    await client.send('Network.setCookies', { cookies });
    return { imported: cookies.length };
  });
}

// Whole-jar replace for profile sync with phones (src/main/mobile/sync): every cookie of the
// profile is removed, then the given set is written. Never a merge. Running: null when the
// profile is not running (the caller then uses replaceStoredCookies on the stopped profile).
async function replaceSessionCookies(sessionId, cookies) {
  const id = String(sessionId || '').trim();
  const session = activeSessions.get(id);
  if (!session || !session.browser) return null;
  const client = await sessionCdpSession(session);
  try {
    await client.send('Network.clearBrowserCookies');
    if (Array.isArray(cookies) && cookies.length) await client.send('Network.setCookies', { cookies });
    return { imported: Array.isArray(cookies) ? cookies.length : 0 };
  } finally {
    await client.detach().catch(() => {});
  }
}

async function replaceStoredCookies(opts, cookies) {
  return withOfflineProfile(opts, async (client) => {
    await client.send('Network.clearBrowserCookies');
    if (Array.isArray(cookies) && cookies.length) await client.send('Network.setCookies', { cookies });
    return { imported: Array.isArray(cookies) ? cookies.length : 0 };
  });
}

// ---- Macro engine (Pro): runner + visual recorder ----
// Step shapes live in MACRO_STEP_FIELDS. Element steps accept `timeout` (ms) and `optional`; a failed
// optional step is logged as skipped. The recorder emits the same shape the runner replays.

// Field schema per step type, the single source of truth: the renderer's editor mirrors it and
// normalizeMacroSteps enforces it at save time, so a malformed step never reaches the runner.
const MACRO_STEP_FIELDS = {
  goto: { url: 'string', timeout: 'number' },
  click: { selector: 'string', timeout: 'number' },
  type: { selector: 'string', value: 'string', timeout: 'number' },
  keypress: { key: 'string' },
  scroll: { steps: 'number' },
  wait: { ms: 'number' },
  move: { selector: 'string', x: 'number', y: 'number', timeout: 'number' },
  hover: { selector: 'string', ms: 'number', timeout: 'number' },
  select: { selector: 'string', value: 'string', by: 'string', timeout: 'number' },
  waitFor: { selector: 'string', state: 'string', timeout: 'number' },
  submit: { selector: 'string', timeout: 'number' },
  check: { selector: 'string', state: 'string', timeout: 'number' },
  clear: { selector: 'string', timeout: 'number' }
};

// Closed value sets. `state` means different things per type, so it is type-scoped.
const MACRO_STEP_ENUMS = {
  select: { by: ['auto', 'value', 'label', 'index'] },
  waitFor: { state: ['visible', 'hidden'] },
  check: { state: ['checked', 'unchecked'] }
};

const VALID_MACRO_STEPS = new Set(Object.keys(MACRO_STEP_FIELDS));

// Types are matched case-insensitively but stored canonically, so `waitfor`,
// `WaitFor` and `waitFor` are one step and the runner's switch stays exact-match.
const MACRO_STEP_BY_LOWER = new Map(Array.from(VALID_MACRO_STEPS).map((t) => [t.toLowerCase(), t]));

// Steps that wait on a selector get 15s. A bare waitFor is usually gating a slow
// page (a proxied load, a redirect chain), so it gets the longer 30s budget.
const STEP_TIMEOUT_DEFAULT = 15000;
const WAIT_FOR_TIMEOUT_DEFAULT = 30000;

function stepTimeout(step, fallback = STEP_TIMEOUT_DEFAULT) {
  const n = Number(step && step.timeout);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// Validate and clean an editor/recorder step list into what the runner reads. Pure, for save-time use
// and tests. Throws a 1-based, human-readable message on the first bad step.
function normalizeMacroSteps(input) {
  const list = Array.isArray(input) ? input : [];
  return list.map((raw, i) => {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const rawType = String(src.type == null ? '' : src.type).trim();
    const type = MACRO_STEP_BY_LOWER.get(rawType.toLowerCase());
    if (!type) throw new Error(`Step ${i + 1}: unknown step type "${rawType || '(empty)'}".`);

    const out = { type };
    const schema = MACRO_STEP_FIELDS[type];
    const enums = MACRO_STEP_ENUMS[type] || {};
    for (const [key, kind] of Object.entries(schema)) {
      const value = src[key];
      if (value === undefined || value === null || value === '') continue;
      if (kind === 'number') {
        const n = Number(value);
        if (!Number.isFinite(n)) throw new Error(`Step ${i + 1} (${type}): "${key}" must be a number.`);
        out[key] = n;
        continue;
      }
      const text = String(value);
      const allowed = enums[key];
      if (allowed) {
        const lower = text.trim().toLowerCase();
        if (!allowed.includes(lower)) {
          throw new Error(`Step ${i + 1} (${type}): "${key}" must be one of ${allowed.join(', ')}.`);
        }
        out[key] = lower;
        continue;
      }
      out[key] = text;
    }

    // An element step without a target is useless - catch it at save time rather
    // than 40 steps into a run against 200 profiles.
    const needsSelector = Boolean(schema.selector) && !(type === 'move' && out.x != null && out.y != null);
    if (needsSelector && !out.selector) throw new Error(`Step ${i + 1} (${type}): a CSS selector is required.`);
    if (type === 'goto' && !out.url) throw new Error(`Step ${i + 1} (goto): a URL is required.`);

    if (src.optional === true || src.optional === 'true') out.optional = true;
    return out;
  });
}

// Center point of an element in viewport coordinates (null if not found/visible).
async function elementCenter(page, selector) {
  const el = await page.$(selector);
  if (!el) return null;
  const box = await el.boundingBox();
  if (!box) return null;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// How often a running macro checks control.aborted while a step waits.
const MACRO_STOP_POLL_MS = 200;

// Sleeps up to ms in short slices and returns early (true) once isAborted() says the run was
// stopped, so Stop never waits out a long wait or hover step.
async function sleepUnlessAborted(ms, isAborted) {
  const end = Date.now() + Math.max(0, Number(ms) || 0);
  for (;;) {
    if (isAborted && isAborted()) return true;
    const left = end - Date.now();
    if (left <= 0) return false;
    await sleep(Math.min(MACRO_STOP_POLL_MS, left));
  }
}

// Run macro steps in a live session. opts: continueOnError; control { paused, aborted }, mutated by
// the caller and checked between steps and during a step's waits; onStep({ index, total, type,
// status, step?, error? }).
async function runMacro(sessionId, steps, opts = {}) {
  const id = String(sessionId || '').trim();
  const session = activeSessions.get(id);
  if (!session || !session.page) throw new Error('No active session for that profile - launch it first.');
  const page = session.page;
  const list = Array.isArray(steps) ? steps : [];
  const log = [];

  const control = opts.control || null;
  const onStep = typeof opts.onStep === 'function' ? opts.onStep : null;
  const isAborted = () => Boolean(control && control.aborted);
  const waitWhilePaused = async () => { while (control && control.paused && !control.aborted) await sleep(150); };

  // A stop during a step ends its wait at once: selector waits get an AbortSignal (puppeteer cancels
  // them, so the click or typing after the wait never runs), a navigation stops being awaited.
  const stopper = control ? new AbortController() : null;
  // Cleared when the run ends (finally below).
  const stopPoll = stopper ? setInterval(() => { if (control.aborted) stopper.abort(); }, MACRO_STOP_POLL_MS) : null;
  const stopped = stopper ? new Promise((resolve) => stopper.signal.addEventListener('abort', resolve, { once: true })) : null;
  const untilStop = (o) => (stopper ? { ...o, signal: stopper.signal } : o);
  const orStop = (p) => (stopped ? Promise.race([p, stopped.then(() => { throw new Error('Stopped.'); })]) : p);

  try {
  for (let i = 0; i < list.length; i += 1) {
    if (isAborted()) break;
    await waitWhilePaused();
    if (isAborted()) break;

    const step = list[i] || {};
    const rawType = String(step.type == null ? '' : step.type).trim();
    const type = MACRO_STEP_BY_LOWER.get(rawType.toLowerCase()) || rawType.toLowerCase();
    if (onStep) onStep({ index: i, total: list.length, type, status: 'running', step });
    try {
      switch (type) {
        case 'goto':
          await orStop(page.goto(String(step.url || step.value || 'about:blank'), {
            waitUntil: 'domcontentloaded',
            timeout: stepTimeout(step, 30000)
          }));
          break;
        case 'click':
          if (!step.selector) throw new Error('click step requires a selector');
          await page.waitForSelector(step.selector, untilStop({ timeout: stepTimeout(step) }));
          { const c = await elementCenter(page, step.selector); if (c) await page.mouse.move(c.x, c.y, { steps: 10 }); }
          await page.click(step.selector, { delay: 30 });
          break;
        case 'type':
          if (!step.selector) throw new Error('type step requires a selector');
          await page.waitForSelector(step.selector, untilStop({ timeout: stepTimeout(step) }));
          await page.type(step.selector, String(step.value == null ? '' : step.value), { delay: 40 });
          break;
        case 'keypress':
          await page.keyboard.press(String(step.key || 'Enter'));
          break;
        case 'scroll':
          await humanScroll(page, { steps: Number(step.steps) || 4 });
          break;
        case 'wait':
          await sleepUnlessAborted(Math.max(0, Math.min(60000, Number(step.ms) || 1000)), isAborted);
          break;
        case 'move': {
          let pt = null;
          if (step.selector) {
            await page.waitForSelector(step.selector, untilStop({ timeout: stepTimeout(step) })).catch(() => {});
            if (isAborted()) throw new Error('Stopped.');
            pt = await elementCenter(page, step.selector);
          }
          else if (step.x != null && step.y != null) pt = { x: Number(step.x), y: Number(step.y) };
          if (!pt) throw new Error('move step needs a valid selector or x/y');
          await page.mouse.move(pt.x, pt.y, { steps: 12 });
          break;
        }
        case 'hover': {
          if (!step.selector) throw new Error('hover step requires a selector');
          await page.waitForSelector(step.selector, untilStop({ timeout: stepTimeout(step) }));
          const pt = await elementCenter(page, step.selector);
          if (!pt) throw new Error('hover target is not visible');
          await page.mouse.move(pt.x, pt.y, { steps: 12 });
          await sleepUnlessAborted(Math.max(0, Math.min(60000, Number(step.ms) || 800)), isAborted);
          break;
        }
        // page.select() matches only option values, which are often opaque ids, so resolve the option
        // in-page (value, then label, then index) and pass its value to select(), which fires input/change.
        case 'select': {
          if (!step.selector) throw new Error('select step requires a selector');
          await page.waitForSelector(step.selector, untilStop({ timeout: stepTimeout(step) }));
          const wanted = String(step.value == null ? '' : step.value);
          const by = String(step.by || 'auto').toLowerCase();
          const resolved = await page.$eval(step.selector, (el, want, mode) => {
            if (!el || el.tagName !== 'SELECT') return { ok: false, reason: 'not-a-select' };
            const options = Array.from(el.options || []);
            const norm = (s) => String(s == null ? '' : s).trim().toLowerCase();
            const target = norm(want);
            const byValue = () => options.find((o) => norm(o.value) === target);
            const byLabel = () => options.find((o) => norm(o.textContent) === target || norm(o.label) === target);
            const byIndex = () => {
              const n = Number.parseInt(want, 10);
              return Number.isInteger(n) && n >= 0 && n < options.length ? options[n] : null;
            };
            let hit = null;
            if (mode === 'value') hit = byValue();
            else if (mode === 'label') hit = byLabel();
            else if (mode === 'index') hit = byIndex();
            else hit = byValue() || byLabel() || byIndex();
            if (!hit) {
              return {
                ok: false,
                reason: 'no-option',
                available: options.slice(0, 25).map((o) => String(o.textContent || '').trim() || o.value)
              };
            }
            return { ok: true, value: hit.value };
          }, wanted, by);
          if (!resolved.ok) {
            if (resolved.reason === 'not-a-select') {
              throw new Error(`select: ${step.selector} is not a <select> - use click steps for a custom dropdown`);
            }
            const seen = (resolved.available || []).join(' | ') || 'none';
            throw new Error(`select: no option matching "${wanted}" (options: ${seen})`);
          }
          await page.select(step.selector, resolved.value);
          break;
        }
        // Explicit gate for a slow or async page, instead of guessing a fixed `wait`.
        case 'waitFor': {
          if (!step.selector) throw new Error('waitFor step requires a selector');
          const waitOpts = { timeout: stepTimeout(step, WAIT_FOR_TIMEOUT_DEFAULT) };
          if (String(step.state || 'visible').toLowerCase() === 'hidden') waitOpts.hidden = true;
          else waitOpts.visible = true;
          await page.waitForSelector(step.selector, untilStop(waitOpts));
          break;
        }
        // requestSubmit() fires the submit event AND native validation; the bare
        // form.submit() skips both, which silently breaks React/validated forms.
        case 'submit': {
          if (!step.selector) throw new Error('submit step requires a selector');
          await page.waitForSelector(step.selector, untilStop({ timeout: stepTimeout(step) }));
          const submitted = await page.$eval(step.selector, (el) => {
            const form = el.tagName === 'FORM' ? el : (el.form || (el.closest ? el.closest('form') : null));
            if (!form) return false;
            if (typeof form.requestSubmit === 'function') form.requestSubmit();
            else form.submit();
            return true;
          });
          if (!submitted) throw new Error(`submit: no <form> found for ${step.selector}`);
          break;
        }
        // Drives a checkbox/radio to a DEFINITE state. A plain click toggles blindly,
        // so a re-run (or a box the site pre-ticked) would silently invert it.
        case 'check': {
          if (!step.selector) throw new Error('check step requires a selector');
          await page.waitForSelector(step.selector, untilStop({ timeout: stepTimeout(step) }));
          const want = String(step.state || 'checked').toLowerCase() !== 'unchecked';
          const info = await page.$eval(step.selector, (el) => (
            typeof el.checked === 'boolean'
              ? { checked: el.checked, kind: String(el.type || '').toLowerCase() }
              : null
          ));
          if (!info) throw new Error(`check: ${step.selector} is not a checkbox or radio`);
          if (info.kind === 'radio' && !want) {
            throw new Error('check: a radio cannot be unchecked - select the other radio instead');
          }
          if (info.checked !== want) {
            const c = await elementCenter(page, step.selector);
            if (c) await page.mouse.move(c.x, c.y, { steps: 10 });
            await page.click(step.selector, { delay: 30 });
          }
          break;
        }
        // Empty a field before typing: `type` appends at the caret, so re-running over a pre-filled form
        // would concatenate onto the old value.
        case 'clear': {
          if (!step.selector) throw new Error('clear step requires a selector');
          await page.waitForSelector(step.selector, untilStop({ timeout: stepTimeout(step) }));
          await page.click(step.selector, { clickCount: 3 }); // select the field's text
          await page.keyboard.press('Backspace');
          const left = await page.$eval(step.selector, (el) => String(el.value == null ? '' : el.value));
          if (left !== '') {
            // type=number and some masked inputs ignore triple-click selection. Go
            // through the native value setter so React's onChange still fires.
            await page.$eval(step.selector, (el) => {
              const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
              if (desc && desc.set) desc.set.call(el, ''); else el.value = '';
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
            });
          }
          break;
        }
        default:
          throw new Error(`Unknown step type: ${type || '(empty)'}`);
      }
      log.push({ index: i, type, ok: true });
      if (onStep) onStep({ index: i, total: list.length, type, status: 'ok' });
    } catch (e) {
      // A step cut short by Stop reads "Stopped.", not puppeteer's AbortError text.
      const msg = isAborted() ? 'Stopped.' : ((e && e.message) || String(e));
      // A failed optional step is logged as skipped and counted as OK; it never aborts the run.
      if (step.optional) {
        log.push({ index: i, type, ok: true, skipped: true, error: msg });
        if (onStep) onStep({ index: i, total: list.length, type, status: 'skipped', error: msg });
        continue;
      }
      log.push({ index: i, type, ok: false, error: msg });
      if (onStep) onStep({ index: i, total: list.length, type, status: 'error', error: msg });
      if (!opts.continueOnError) break;
    }
  }
  } finally {
    if (stopPoll) clearInterval(stopPoll);
  }

  return { ok: log.length > 0 && log.every((l) => l.ok), total: list.length, ran: log.length, log, aborted: isAborted() };
}

// Per-session recorder state. The bridge callback looks up the current recorder at call time,
// so re-recording re-routes cleanly.
const macroRecorders = new Map(); // sessionId -> { steps, stopped, page, navHandler }

// Runs in a private CDP isolated world: it shares the DOM (sees every event) but not page globals,
// so a site sees no bridge, binding or recording flag. Self-contained so it survives .toString().
function macroRecorderClientScript(rpc) {
  var send = function (step) {
    if (window.__recStopped) return;
    try { Promise.resolve(rpc('recordStep', step)).catch(function () {}); } catch (e) { /* ignore */ }
  };
  function cssPath(el) {
    if (!(el instanceof Element)) return null;
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && parts.length < 5) {
      if (node.id) { parts.unshift('#' + CSS.escape(node.id)); break; }
      let sel = node.nodeName.toLowerCase();
      // Prefer a stable attribute over a positional :nth-of-type when present -
      // far more robust to replay than "div > div:nth-of-type(3) > a".
      let stable = '';
      for (const attr of ['data-testid', 'name', 'aria-label', 'placeholder']) {
        const v = node.getAttribute && node.getAttribute(attr);
        if (v) { stable = sel + '[' + attr + '="' + CSS.escape(v) + '"]'; break; }
      }
      if (stable) { parts.unshift(stable); node = node.parentNode; continue; }
      const parent = node.parentNode;
      if (parent && parent.children) {
        const sibs = Array.prototype.filter.call(parent.children, (c) => c.nodeName === node.nodeName);
        if (sibs.length > 1) sel += ':nth-of-type(' + (sibs.indexOf(node) + 1) + ')';
      }
      parts.unshift(sel);
      node = parent;
    }
    return parts.join(' > ');
  }
  document.addEventListener('click', (e) => {
    try {
      // Record a link click as a 'goto' to its href: a target=_blank link would open a new tab that the
      // runner, which drives the primary tab, never follows.
      const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (a && a.href && /^https?:/i.test(a.href)) {
        send({ type: 'goto', url: a.href });
        return;
      }
      const sel = cssPath(e.target);
      if (sel) send({ type: 'click', selector: sel });
    } catch (err) { /* ignore */ }
  }, true);
  document.addEventListener('change', (e) => {
    try {
      const t = e.target;
      if (!t || !t.tagName) return;
      const sel = cssPath(t);
      if (!sel) return;

      // Record a <select> as a 'select' step, preferring the visible label: option values are often
      // opaque ids that change per render.
      if (t.tagName === 'SELECT') {
        const opt = t.options ? t.options[t.selectedIndex] : null;
        const label = opt ? String(opt.textContent || '').trim() : '';
        send(label
          ? { type: 'select', selector: sel, value: label, by: 'label' }
          : { type: 'select', selector: sel, value: String(t.value || ''), by: 'value' });
        return;
      }

      // Checkboxes/radios record as a 'check' step with the state they were left in.
      if (t.tagName === 'INPUT' && (t.type === 'checkbox' || t.type === 'radio')) {
        send({ type: 'check', selector: sel, state: t.checked ? 'checked' : 'unchecked' });
        return;
      }

      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') {
        send({ type: 'type', selector: sel, value: String(t.value || '') });
      }
    } catch (err) { /* ignore */ }
  }, true);
  document.addEventListener('keydown', (e) => {
    try {
      if (e.key === 'Enter') send({ type: 'keypress', key: 'Enter' });
    } catch (err) { /* ignore */ }
  }, true);
}

async function startMacroRecording(sessionId) {
  const id = String(sessionId || '').trim();
  const session = activeSessions.get(id);
  if (!session || !session.page) throw new Error('No active session for that profile - launch it first.');
  const existing = macroRecorders.get(id);
  if (existing && !existing.stopped) return { recording: true, already: true };

  const page = session.page;
  const rec = { steps: [], stopped: false, page };
  macroRecorders.set(id, rec);

  // Bridge page -> node; resolves the current recorder via macroRecorders.get(id) on every call.
  const hRecordStep = (step) => {
    const cur = macroRecorders.get(id);
    if (cur && !cur.stopped && step && step.type) cur.steps.push(step);
    return { ok: true };
  };
  // The recorder and its channel live in a private isolated world only while recording: no wrapper,
  // __sgBridge or flag on window. The world carries both transports, so the native engine works too.
  let world = null;
  try { world = await attachIsolatedWorld(page, { recordStep: hRecordStep }, macroRecorderClientScript.toString()); } catch (e) { world = null; }
  if (!world || !world.ok) {
    macroRecorders.delete(id);
    throw new Error('Could not attach the macro recorder to this page.');
  }
  rec.world = world;

  // Capture top-frame navigations as 'goto' steps (deduped, skipping about:blank).
  const navHandler = (frame) => {
    try {
      if (frame !== page.mainFrame()) return;
      const url = frame.url();
      if (!url || url === 'about:blank') return;
      const last = rec.steps[rec.steps.length - 1];
      if (last && last.type === 'goto' && last.url === url) return;
      if (!rec.stopped) rec.steps.push({ type: 'goto', url });
    } catch (err) { /* ignore */ }
  };
  page.on('framenavigated', navHandler);
  rec.navHandler = navHandler;
  return { recording: true };
}

async function stopMacroRecording(sessionId) {
  const id = String(sessionId || '').trim();
  const rec = macroRecorders.get(id);
  if (!rec) return { recording: false, steps: [] };
  rec.stopped = true;
  try { if (rec.navHandler && rec.page) rec.page.off('framenavigated', rec.navHandler); } catch (e) { /* ignore */ }
  // Silence the current document's listeners, then drop the world's script, binding
  // and interception so nothing of the recorder outlives the recording.
  if (rec.world) {
    try { await rec.world.evaluate(() => { window.__recStopped = true; }); } catch (e) { /* page may be gone */ }
    try { await rec.world.dispose(); } catch (e) { /* ignore */ }
    rec.world = null;
  }
  return { recording: false, steps: rec.steps };
}

function isRecordingMacro(sessionId) {
  const rec = macroRecorders.get(String(sessionId || '').trim());
  return Boolean(rec && !rec.stopped);
}

// The live main tab of a running Chromium session, on the connection SoftGlaze already holds (for
// SoftGlaze AI's page tools; no second debugger is attached). When the stored tab was closed, the
// first open tab takes its place, so page tools and macros keep working. Null when not running.
async function getAutomationPage(sessionId) {
  const session = activeSessions.get(String(sessionId || '').trim());
  if (!session || !session.page) return null;
  let closed = false;
  try { closed = session.page.isClosed(); } catch (e) { closed = true; }
  if (closed) {
    let next = null;
    try {
      const pages = await session.browser.pages();
      next = pages.find((p) => { try { return !p.isClosed(); } catch (e) { return false; } }) || null;
    } catch (e) { next = null; }
    if (!next) return null;
    session.page = next;
  }
  return { page: session.page, browser: session.browser, wsEndpoint: session.wsEndpoint || null, screenMetrics: session.screenMetrics || null };
}

// Puts the profile's screen override back after a full-page screenshot. Chrome captures beyond the
// viewport by swapping the device metrics of the session that asks (puppeteer's own session of the tab)
// and then restores that session's own state, which has no screen: the CSS device-width/height fall
// back to the real monitor while window.screen keeps the profile's. Sending the override again on the
// session that first set it does nothing (Chrome skips unchanged values) and a temporary session would
// clear it when it detaches, so it goes on the screenshot's own session, where it stays: later
// full-page screenshots then return to it. Width, height and DPR 0 leave the window and viewport alone.
// Checked on Chrome 156. Returns true when sent.
async function reapplyScreenMetrics(page, metrics) {
  if (!page || !metrics) return false;
  let client = null;
  try { client = typeof page._client === 'function' ? page._client() : null; } catch (e) { client = null; }
  if (!client || typeof client.send !== 'function') return false;
  try { await client.send('Emulation.setDeviceMetricsOverride', metrics); return true; } catch (e) { return false; }
}

// ---- Window control (the window of a running Chromium profile, over CDP) ----
// The window's CDP id and bounds, from a live page of the session.
async function sessionWindow(session) {
  const cdp = await sessionCdpSession(session);
  try {
    const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget');
    return { cdp, windowId, bounds };
  } catch (e) {
    try { await cdp.detach(); } catch (e2) { /* gone */ }
    throw e;
  }
}

// Moves and resizes the window. A minimised, maximised or full-screen window is first returned to the
// normal state, because CDP refuses a rectangle together with another state.
async function setSessionWindowRect(sessionId, rect) {
  const session = activeSessions.get(String(sessionId || '').trim());
  if (!session || !session.browser) return false;
  const { cdp, windowId, bounds } = await sessionWindow(session);
  try {
    if (bounds && bounds.windowState && bounds.windowState !== 'normal') {
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    }
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: {
      left: Math.round(rect.x), top: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height)
    } });
    return true;
  } finally { try { await cdp.detach(); } catch (e) { /* gone */ } }
}

async function setSessionWindowState(sessionId, state) {
  const session = activeSessions.get(String(sessionId || '').trim());
  if (!session || !session.browser) return false;
  const { cdp, windowId, bounds } = await sessionWindow(session);
  try {
    if (!bounds || bounds.windowState !== state) await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: state } });
    return true;
  } finally { try { await cdp.detach(); } catch (e) { /* gone */ } }
}

// Brings the profile's window to the front: restores it when minimised, then raises the tab the user
// was looking at (the one whose page is visible), so switching never changes the tab.
async function focusSession(sessionId) {
  const session = activeSessions.get(String(sessionId || '').trim());
  if (!session || !session.browser) return false;
  try { await setSessionWindowState(sessionId, 'normal'); } catch (e) { /* the raise below still works */ }
  let pages = [];
  try { pages = (await session.browser.pages()).filter((p) => { try { return !p.isClosed(); } catch (e) { return false; } }); } catch (e) { pages = []; }
  const visible = await Promise.all(pages.map((p) => Promise.race([
    p.evaluate(() => document.visibilityState === 'visible').catch(() => false),
    new Promise((resolve) => setTimeout(() => resolve(false), 800))
  ])));
  const target = pages[visible.findIndex(Boolean)] || pages[pages.length - 1] || session.page;
  if (!target) return false;
  try { await target.bringToFront(); return true; } catch (e) { return false; }
}

// For the arrange and switcher commands: who is running and how to reach each window.
function listWindowSessions() {
  return Array.from(activeSessions.entries()).map(([sessionId, s]) => ({ sessionId, pid: s.pid || null, stacked: Boolean(s.windowStacked), engine: 'chromium' }));
}

function listActiveSessions() {
  return Array.from(activeSessions.entries()).map(([sessionId, session]) => ({
    id: sessionId,
    sessionId,
    profileName: session.title,
    ip: session.proxyLabel,
    uptime: formatUptime(session.createdAt),
    userDataDir: session.userDataDir,
    createdAt: session.createdAt.toISOString()
  }));
}

// Running sessions with their main-process PID (null without a process handle), for the
// OS-level memory lookup in ipcHandlers (tasklist).
function listSessionPids() {
  return Array.from(activeSessions.entries()).map(([sessionId, s]) => ({
    sessionId,
    pid: s.pid || null,
    title: s.title
  }));
}

module.exports = {
  PUPPETEER_DEFAULT_ARGS_TO_DROP,
  // Exported for tests: whether a Chromium launch uses the anti-detect engine.
  resolveEngineMode,
  setSessionWindowRect,
  setSessionWindowState,
  focusSession,
  listWindowSessions,
  // Shared with the Firefox engine (and tests): how a profile browser ended.
  classifyBrowserExit,
  waitForProcessExit,
  // Exported for tests: the third-party cookie preference written before launch.
  cookieControlsModeFor,
  ensureCookiePolicyPref,
  // Exported for tests: Do Not Track as Chromium's own setting, written before launch.
  ensureDoNotTrackPref,
  // Exported for tests: the WebRTC UDP policy written before launch, and the page-side profile options.
  ensureWebrtcPolicyPref,
  webrtcPolicyFor,
  profileExtrasScript,
  // Exported for tests: which Chrome a profile launches on (Auto / a picked version).
  chooseBrowserBinary,
  findRealChrome,
  parseProxyInput,
  formatProxyHost,
  // Exported for tests: proxy type to --proxy-server scheme (SOCKS4 -> socks4://, not http://).
  buildProxyServerArgument,
  // Exported for tests, which run it in a vm sandbox to check overrides don't leak
  // (toString/name integrity, navigator props on the prototype).
  fingerprintScript,
  // exported for tests
  randomGuardName,
  nativeGapScript,
  screenAvailArea,
  floorDeviceMemory,
  launchWindowSize,
  MIN_LAUNCH_WINDOW,
  // Exported for tests: what every new tab, popup, frame and worker gets, and in which order.
  acceptLanguageOverride,
  profileScreenSize,
  deviceMetricsOverride,
  workerPreludeScript,
  workerPreludeSource,
  targetFingerprintCommands,
  // Exported for tests: the profile's fingerprint values, and the DNT / Sec-GPC headers every tab sends.
  buildFingerprintConfig,
  privacyRequestHeaders,
  workerPrivacyCommands,
  attachFingerprintToNewTargets,
  createPreparedTargets,
  holdNewTabDocuments,
  DOCUMENT_HOLD_PATTERNS,
  LOCAL_NETWORK_FETCH_PATTERNS,
  isLocalNetworkUrl,
  localNetworkGuard,
  macroRecorderClientScript,
  syncCaptureClientScript,
  // Reused by the Firefox engine so both engines open the same SoftGlaze start page.
  generateStartPage,
  // Exported for tests: is a navigation a broken "No Search" query to rewrite, or a real destination?
  writeFingerprintExtension,
  // Exported for tests: the anti-detect engine's launch flags for a profile.
  buildAntidetectFlags,
  nativeWebglNoiseNeeded,
  chooseAntidetectEngine,
  missingEngineError,
  listInstalledAntidetect,
  resolveAntidetectBinary,
  engineHangsWithCanvasNoise,
  // Exported for tests: the profile's default search engine as its own signed setting.
  ensureDefaultSearchPref,
  // Exported for tests: hosted start page with the local fallback.
  openHostedStartPage,
  // Shared with the Firefox engine: maps the proxy's geo to an IANA timezone and country locale.
  lookupProxyGeoNodeCached,
  // Shared with the Firefox engine's geo fallback.
  lastKnownProxyGeo,
  rememberProxyGeo,
  GEO_DEGRADED_WARNING,
  COUNTRY_LOCALE,
  configurePersonaBridge,
  launchProfileSession,
  closeProfileSession,
  closeAllProfileSessions,
  listActiveSessions,
  pruneDeadSessions,
  listSessionPids,
  setSessionEventSink,
  navigateSession,
  retryBlockedPage,
  isRecordingMacro,
  getAutomationPage,
  reapplyScreenMetrics,
  runCookieRobot,
  warmInteract,
  runMacro,
  // Macro step contract. normalizeMacroSteps is the save-time validator (ipcHandlers)
  // and is pure, so tests cover the whole schema without a browser.
  normalizeMacroSteps,
  VALID_MACRO_STEPS,
  MACRO_STEP_FIELDS,
  startMacroRecording,
  stopMacroRecording,
  humanType,
  launchSynchronizedSessions,
  exportSessionCookies,
  importSessionCookies,
  liveLeakTest,
  openUrlInSession,
  exportStoredCookies,
  importStoredCookies,
  replaceSessionCookies,
  replaceStoredCookies,
  listAvailableBrowsers,
  resolveBrowserExecutable,
  // Exported for tests, which check the reported major is clamped to the launched binary
  // (a reported 149 on a real 150+ is a TLS mismatch).
  buildUserAgentBundle,
  // Test hooks for the autofill password probes.
  __personaPickPasswordTarget: personaPickPasswordTarget,
  __personaPrepareTarget: personaPrepareTarget,
  __personaSetSelect: personaSetSelect,
  __siteKeyOf: siteKeyOf
};