'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const be = require('../src/main/browserEngine');
const { plausibleForDpr, preferForDpr } = require('../src/main/hostDisplay');
const { screenMismatch, screenDprMismatch, preLaunchIssues } = require('../src/main/launchCheck');
const { generateFingerprint } = require('../src/main/fingerprintGenerator');

function config(profile, extra = {}) {
  const w = Number(profile.resolutionW);
  const h = Number(profile.resolutionH);
  const fp = be.buildFingerprintConfig(
    { os: 'Windows', resolutionType: 'Custom', ...profile },
    { seed: 7, resW: w, resH: h, webrtcMode: 'Forward' }
  );
  fp.nativeEngine = true;
  fp.guard = 'g' + Math.random().toString(36).slice(2, 9);
  return Object.assign(fp, extra);
}

// A page with the host's values (taskbar-less screen of 1920x1080, 32 GB) and Chrome-shaped prototypes.
function run(fp) {
  const ctx = vm.createContext({ console });
  vm.runInContext(`
    class Navigator { get deviceMemory() { return 32; } get hardwareConcurrency() { return 8; } }
    class Screen {
      get width() { return 1366; } get height() { return 768; }
      get availWidth() { return 1366; } get availHeight() { return 768; }
      get availLeft() { return 0; } get availTop() { return 0; }
      get colorDepth() { return 32; } get pixelDepth() { return 32; }
    }
    var navigator = new Navigator(); var screen = new Screen(); var window = globalThis;
  `, ctx);
  vm.runInContext(`(${be.nativeGapScript.toString()})(${JSON.stringify(fp)}, null);`, ctx);
  return ctx;
}
const ev = (ctx, code) => vm.runInContext(code, ctx);

test('floorDeviceMemory rounds down to Chrome-valid values', () => {
  assert.equal(be.floorDeviceMemory(16), 16);
  assert.equal(be.floorDeviceMemory(12), 8);
  assert.equal(be.floorDeviceMemory(64), 32);
  assert.equal(be.floorDeviceMemory(3), 2);
  assert.equal(be.floorDeviceMemory(0.3), 0.25);
  assert.equal(be.floorDeviceMemory(0), null);
  assert.equal(be.floorDeviceMemory('x'), null);
});

test('native config carries the profile RAM and the avail area', () => {
  const fp = config({ resolutionW: '1366', resolutionH: '768', ramGb: '16' });
  assert.equal(fp.memNative, 16);
  assert.equal(fp.availW, 1366);
  assert.equal(fp.availH, 720);
  assert.equal(config({ resolutionW: '1366', resolutionH: '768', ramGb: '16', ramType: 'Real' }).memNative, null);
});

test('nativeGapScript sets deviceMemory as a prototype getter with a native look', () => {
  const ctx = run(config({ resolutionW: '1366', resolutionH: '768', ramGb: '16' }, { memNative: 4 }));
  assert.equal(ev(ctx, 'navigator.deviceMemory'), 4);
  assert.deepEqual(ev(ctx, 'JSON.stringify(Object.getOwnPropertyNames(navigator))'), '[]');
  assert.equal(ev(ctx, 'Object.getOwnPropertyDescriptor(Navigator.prototype, "deviceMemory").get.toString()'), 'function get deviceMemory() { [native code] }');
  assert.equal(ev(ctx, 'Object.getOwnPropertyDescriptor(Navigator.prototype, "deviceMemory").enumerable'), true);
});

test('nativeGapScript leaves deviceMemory alone for a Real RAM profile', () => {
  const ctx = run(config({ resolutionW: '1366', resolutionH: '768', ramType: 'Real' }));
  assert.equal(ev(ctx, 'navigator.deviceMemory'), 32);
});

test('nativeGapScript makes avail smaller than the screen and colour depth 24', () => {
  const ctx = run(config({ resolutionW: '1366', resolutionH: '768' }));
  assert.equal(ev(ctx, 'screen.availWidth'), 1366);
  assert.equal(ev(ctx, 'screen.availHeight'), 720);
  assert.equal(ev(ctx, 'screen.availLeft'), 0);
  assert.equal(ev(ctx, 'screen.availTop'), 0);
  assert.equal(ev(ctx, 'screen.colorDepth'), 24);
  assert.equal(ev(ctx, 'screen.pixelDepth'), 24);
  assert.equal(ev(ctx, 'Object.getOwnPropertyDescriptor(Screen.prototype, "availHeight").get.toString()'), 'function get availHeight() { [native code] }');
  assert.equal(ev(ctx, 'Object.getOwnPropertyNames(screen).length'), 0);
});

test('avail reserve per OS: mac menu bar on top, linux top bar, phone none', () => {
  assert.deepEqual(be.screenAvailArea(1440, 900, 'MacIntel'), { availW: 1440, availH: 875, availLeft: 0, availTop: 25 });
  assert.deepEqual(be.screenAvailArea(1920, 1080, 'Linux x86_64'), { availW: 1920, availH: 1048, availLeft: 0, availTop: 0 });
  assert.deepEqual(be.screenAvailArea(412, 915, 'Linux armv8l'), { availW: 412, availH: 915, availLeft: 0, availTop: 0 });
  assert.equal(be.screenAvailArea(0, 0, 'Win32'), null);
});

test('a Real resolution sets no screen values', () => {
  const fp = be.buildFingerprintConfig({ os: 'Windows', resolutionType: 'Real' }, { seed: 7, resW: null, resH: null, webrtcMode: 'Forward' });
  assert.equal(fp.availW, undefined);
  const ctx = run({ ...fp, nativeEngine: true, guard: 'gReal' });
  assert.equal(ctx.screen.availHeight, 768);
});

test('launch window never exceeds the avail area', () => {
  assert.deepEqual(be.launchWindowSize(1366, 768, { availW: 1366, availH: 720 }), { width: 1366, height: 720 });
  assert.deepEqual(be.launchWindowSize(1920, 1080, { availW: 1920, availH: 1032 }), { width: 1920, height: 1032 });
  // A window is never tiny (the floor), but never past the screen the profile reports.
  assert.deepEqual(be.launchWindowSize(1000, 600, { availW: 1920, availH: 1032 }), { width: 1024, height: 640 });
  assert.deepEqual(be.launchWindowSize(800, 500, { availW: 800, availH: 452 }), { width: 800, height: 452 });
  assert.deepEqual(be.launchWindowSize(300, 200, null), { width: 1024, height: 640 });
  assert.deepEqual(be.launchWindowSize(1366, 768, null), { width: 1366, height: 768 });
});

test('native worker prelude carries only the RAM; page-script path unchanged', () => {
  const fp = config({ resolutionW: '1920', resolutionH: '1080', ramGb: '8' });
  const src = be.workerPreludeSource(fp);
  assert.match(src, /"deviceMemory":8/);
  assert.doesNotMatch(src, /hardwareConcurrency":\d|timezone":"|userAgent":"/);
  assert.equal(be.workerPreludeSource({ nativeEngine: true, memNative: null }), null);
  // the worker really changes navigator.deviceMemory
  const ctx = vm.createContext({});
  vm.runInContext('class WorkerNavigator { get deviceMemory() { return 32; } } var navigator = new WorkerNavigator(); var self = globalThis;', ctx);
  vm.runInContext(src, ctx);
  assert.equal(vm.runInContext('navigator.deviceMemory', ctx), 8);
});

test('plausibleForDpr: real panels pass, implausible ones do not', () => {
  assert.equal(plausibleForDpr(1920, 1080, 2), true);   // 3840x2160
  assert.equal(plausibleForDpr(1440, 900, 2), true);    // 2880x1800
  assert.equal(plausibleForDpr(1366, 768, 2), false);   // 2732x1536
  assert.equal(plausibleForDpr(3840, 2160, 2), false);  // 8K
  assert.equal(plausibleForDpr(1366, 768, 1), true);
  assert.equal(plausibleForDpr(3840, 2160, 1), true);
  assert.equal(plausibleForDpr(1536, 864, 1.25), true); // 1920x1080
  assert.equal(plausibleForDpr(1280, 720, 1.5), true);  // 1920x1080
});

test('preferForDpr filters, and never returns an empty list', () => {
  assert.deepEqual(preferForDpr(['1366x768', '1920x1080', '3840x2160'], 2), ['1920x1080']);
  assert.deepEqual(preferForDpr(['1366x768', '3840x2160'], 2), ['1366x768', '3840x2160']);
});

test('generator prefers resolutions that suit the host ratio, for every OS', () => {
  for (const os of ['Windows', 'macOS', 'Linux']) {
    for (let i = 0; i < 60; i += 1) {
      const f = generateFingerprint({ os, hostDpr: 2 });
      assert.ok(plausibleForDpr(f.resolutionW, f.resolutionH, 2), `${os} ${f.resolutionW}x${f.resolutionH}`);
    }
  }
  const seen = new Set();
  for (let i = 0; i < 200; i += 1) { const f = generateFingerprint({ os: 'Windows', hostDpr: 1 }); seen.add(`${f.resolutionW}x${f.resolutionH}`); }
  assert.ok(seen.has('1366x768') && seen.has('3840x2160'), 'ratio 1 keeps the full list');
});

test('screenDprMismatch warns for an implausible panel and keeps the choice', () => {
  const p = (o) => ({ os: 'Windows', resolutionType: 'Custom', resolutionW: '1366', resolutionH: '768', ...o });
  assert.deepEqual(screenDprMismatch(p(), 2), { width: 1366, height: 768, dpr: 2, physicalWidth: 2732, physicalHeight: 1536 });
  assert.equal(screenDprMismatch(p({ resolutionW: '1920', resolutionH: '1080' }), 2), null);
  assert.equal(screenDprMismatch(p({ resolutionType: 'Real' }), 2), null);
  assert.equal(screenDprMismatch(p(), 1), null);
  assert.equal(screenDprMismatch(p(), undefined), null);
  assert.equal(screenDprMismatch(p({ deviceClass: 'mobile', os: 'Android', resolutionW: '412', resolutionH: '915' }), 2), null);
  assert.equal(screenMismatch(p()), null, 'the old check is untouched');
});

test('preLaunchIssues adds a warn-level screenDpr only when the host ratio is known', () => {
  const prof = { os: 'Windows', resolutionType: 'Custom', resolutionW: '3840', resolutionH: '2160' };
  const withDpr = preLaunchIssues(prof, { hostDpr: 2 }).find((i) => i.key === 'screenDpr');
  assert.ok(withDpr);
  assert.equal(withDpr.severity, 'warn');
  assert.equal(withDpr.params.physicalWidth, 7680);
  assert.equal(preLaunchIssues(prof, {}).some((i) => i.key === 'screenDpr'), false);
  assert.equal(preLaunchIssues({ ...prof, resolutionW: '1920', resolutionH: '1080' }, { hostDpr: 2 }).some((i) => i.key === 'screenDpr'), false);
});
