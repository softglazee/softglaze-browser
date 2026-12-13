'use strict';
// Regression tests for the in-page anti-detect script (browserEngine.fingerprintScript).
//
// These guard the CONFIRMED fingerprint-integrity leaks that made every spoofed page
// look automated to bot-detection JS (reCAPTCHA/CreepJS/FingerprintJS) regardless of
// proxy — the "CAPTCHA on every proxy incl. local" symptom:
//   1. Function.prototype.toString.name must be "toString" (was the helper's name).
//   2. Every overridden native must report "[native code]" from .toString() and carry
//      its real .name (timezone layer, getVoices, measureText, fetch/XHR/WebSocket).
//   3. Spoofed navigator props must live on Navigator.prototype (hasOwnProperty === false),
//      with getters that themselves report "[native code]" — not "() => value".
//
// The real fingerprintScript is executed in a fresh vm realm against a minimal fake
// browser global, then invariants are asserted from the test realm.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { fingerprintScript } = require('../src/main/browserEngine');

// Build a minimal browser-like global object and run the real script against it.
function runScriptInSandbox(fp, { webdriver = null } = {}) {
  // A fake navigator whose spoofable attributes live on its PROTOTYPE, exactly like a
  // real Navigator — so the script's prototype-vs-instance logic is exercised for real.
  const NavProto = {};
  const proto = (name, val) =>
    Object.defineProperty(NavProto, name, { get() { return val; }, configurable: true, enumerable: true });
  ['webdriver', 'hardwareConcurrency', 'deviceMemory', 'languages', 'language', 'platform', 'vendor']
    .forEach((n) => proto(n, n === 'webdriver' ? webdriver : null));
  const navigator = Object.create(NavProto);

  const sandbox = { navigator, console };
  sandbox.window = sandbox;          // window === globalThis, as in a browser
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const src = `(${fingerprintScript.toString()})(${JSON.stringify(fp)});`;
  vm.runInContext(src, sandbox);
  // Expose the realm's (now-patched) intrinsics so the test realm can inspect them.
  vm.runInContext('this.Function = Function; this.Date = Date; this.Intl = Intl;', sandbox);
  return sandbox;
}

const FP = {
  seed: 12345,
  // Per-launch run-once guard name (the launcher always sets it; audit E2).
  guard: 'qT7xk2Lm9',
  langs: ['en-US', 'en'],
  cores: 8,
  mem: 8,
  navPlatform: 'Win32',
  timezone: 'America/New_York',
  // Real launches always pass a noise object; the canvas/webgl/audio blocks need DOM
  // globals we don't stub, so leave them off and exercise the navigator/timezone/
  // toString paths (which is what these tests assert).
  noise: { canvas: false, webgl: false, audio: false },
};

test('Function.prototype.toString.name is "toString" (not the internal helper name)', () => {
  const s = runScriptInSandbox(FP);
  assert.equal(s.Function.prototype.toString.name, 'toString');
  // And its own source reports native, without leaking the helper name.
  const selfSrc = s.Function.prototype.toString.toString();
  assert.match(selfSrc, /\[native code\]/);
  assert.doesNotMatch(selfSrc, /_fnToString/);
});

test('navigator.webdriver: a browser reporting true gets a native-looking false on the prototype', () => {
  const s = runScriptInSandbox(FP, { webdriver: true });
  assert.equal(s.navigator.webdriver, false);
  assert.equal(Object.prototype.hasOwnProperty.call(s.navigator, 'webdriver'), false,
    'webdriver must not be an own property of the navigator instance');
  const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(s.navigator), 'webdriver');
  assert.ok(desc && typeof desc.get === 'function', 'webdriver must be an accessor on the prototype');
  // The getter itself must look native and be named "get webdriver".
  assert.match(desc.get.toString(), /\[native code\]/);
  assert.doesNotMatch(desc.get.toString(), /=>/);
  assert.equal(desc.get.name, 'get webdriver');
  // Like a real built-in accessor: no .prototype and not constructible.
  assert.equal('prototype' in desc.get, false);
  assert.throws(() => new desc.get(), TypeError);
});

test('navigator.webdriver: a browser already reporting false is left untouched', () => {
  // Replacing the native getter when it already says false was what Google Search
  // detected (CAPTCHA on every run, 29 Sep 2026), so the script must not touch it.
  const s = runScriptInSandbox(FP, { webdriver: false });
  const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(s.navigator), 'webdriver');
  assert.equal(s.navigator.webdriver, false);
  assert.doesNotMatch(desc.get.toString(), /native code/, 'the original getter is still in place');
});

test('patched Function.prototype.toString has no prototype and is not constructible', () => {
  const s = runScriptInSandbox(FP);
  const ts = s.Function.prototype.toString;
  assert.equal('prototype' in ts, false);
  assert.throws(() => new ts(), TypeError);
  assert.equal(ts.name, 'toString');
});

test('spoofed navigator values are applied and remain non-own', () => {
  const s = runScriptInSandbox(FP);
  assert.equal(s.navigator.hardwareConcurrency, 8);
  assert.equal(s.navigator.deviceMemory, 8);
  assert.equal(s.navigator.platform, 'Win32');
  assert.deepEqual([...s.navigator.languages], ['en-US', 'en']);
  assert.equal(s.navigator.language, 'en-US');
  for (const p of ['hardwareConcurrency', 'deviceMemory', 'platform', 'languages', 'language']) {
    assert.equal(Object.prototype.hasOwnProperty.call(s.navigator, p), false, `${p} must not be an own prop`);
  }
});

test('timezone-layer overrides report [native code] with correct names', () => {
  const s = runScriptInSandbox(FP);
  const nativeRe = /\[native code\]/;
  assert.match(s.Date.prototype.getTimezoneOffset.toString(), nativeRe);
  assert.equal(s.Date.prototype.getTimezoneOffset.name, 'getTimezoneOffset');
  assert.match(s.Date.prototype.toString.toString(), nativeRe);
  assert.match(s.Intl.DateTimeFormat.toString(), nativeRe);
  assert.equal(s.Intl.DateTimeFormat.name, 'DateTimeFormat');
  assert.match(s.Intl.DateTimeFormat.prototype.resolvedOptions.toString(), nativeRe);
  // And the timezone spoof actually works: New York in January is UTC-5 (offset +300 min).
  const jan = new s.Date('2026-01-15T12:00:00Z');
  assert.equal(jan.getTimezoneOffset(), 300);
  assert.equal(new s.Intl.DateTimeFormat().resolvedOptions().timeZone, 'America/New_York');
});

test('the script is idempotent (running twice does not double-wrap or throw)', () => {
  const s = runScriptInSandbox(FP);
  // Re-run in the same context; the per-launch guard must make it a no-op.
  const src = `(${fingerprintScript.toString()})(${JSON.stringify(FP)});`;
  assert.doesNotThrow(() => vm.runInContext(src, s));
  assert.equal(s.Function.prototype.toString.name, 'toString');
});

test('Function.prototype.toString keeps the native function\'s behaviour (CreepJS reads a stand-in as a lie on every built-in)', () => {
  const NavProto = {};
  ['webdriver', 'hardwareConcurrency', 'deviceMemory', 'languages', 'language', 'platform', 'vendor']
    .forEach((n) => Object.defineProperty(NavProto, n, { get() { return null; }, configurable: true, enumerable: true }));
  const sandbox = { navigator: Object.create(NavProto), console };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(`(${fingerprintScript.toString()})(${JSON.stringify(FP)});`, sandbox);
  const probe = JSON.parse(vm.runInContext(`JSON.stringify((function () {
    var ts = Function.prototype.toString, out = {};
    out.self = ts.call(ts);
    out.patched = ts.call(Date.prototype.getTimezoneOffset);
    out.plain = ts.call(function plainFn() { return 1; });
    out.ownKeys = Object.getOwnPropertyNames(ts).sort().join(',');
    out.patchedOwnKeys = Object.getOwnPropertyNames(Date.prototype.getTimezoneOffset).sort().join(',');
    try { Object.create(ts).toString(); out.badThis = 'no throw'; } catch (e) {
      out.badThis = e.constructor.name; out.trapFrame = /at (Object|Reflect)\\.apply /.test(String(e.stack)); }
    try { Object.setPrototypeOf(ts, Object.create(ts)); out.cycle = 'accepted'; } catch (e) { out.cycle = e.constructor.name; }
    out.reflectCycle = Reflect.setPrototypeOf(ts, Object.create(ts));
    try { new ts(); out.construct = 'no throw'; } catch (e) { out.construct = e.constructor.name; }
    return out;
  })())`, sandbox));
  // What CreepJS does from a clean iframe: read toString with another realm's native toString. A plain
  // JavaScript stand-in shows its source there (the 1.0.38 lie); a Proxy around the native one does not.
  const outerNative = Function.prototype.toString;
  assert.match(outerNative.call(vm.runInContext('Function.prototype.toString', sandbox)), /^function (toString)?\(\) \{ \[native code\] \}$/);
  assert.equal(probe.self, 'function toString() { [native code] }');
  assert.equal(probe.patched, 'function getTimezoneOffset() { [native code] }');
  assert.match(probe.plain, /return 1/, 'other functions keep their real source');
  assert.equal(probe.ownKeys, 'length,name', 'no extra own properties on toString');
  assert.doesNotMatch(probe.patchedOwnKeys, /toString/, 'patched functions carry no own toString');
  assert.equal(probe.badThis, 'TypeError');
  assert.equal(probe.trapFrame, false, 'the error stack shows no wrapper frame');
  assert.equal(probe.cycle, 'TypeError', 'a cyclic prototype is refused, as for the native function');
  assert.equal(probe.reflectCycle, false);
  assert.equal(probe.construct, 'TypeError');
});
