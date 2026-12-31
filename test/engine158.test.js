'use strict';
// Engine 158: given by Auto to new profiles only (a used profile's engine never jumps to it), no canvas hang,
// WebGL image noise added by the page script. Also the Firefox point releases.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chooseAntidetectEngine, engineHangsWithCanvasNoise, nativeWebglNoiseNeeded, profileEngineHistory, noteProfileEngine } = require('../src/main/browserEngine');
const { newestPointReleases } = require('../src/main/firefoxEngine');

const e = (v) => ({ version: v, exe: `C:/${v}/chrome.exe` });
const V158 = '158.0.8127.107';
const V150 = '150.0.7871.186';
const V148 = '148.0.7778.215';
const all = [e(V158), e(V150), e(V148)];
const pick = (canvasNoise, history, installed = all, wanted = 'auto') => chooseAntidetectEngine({ canvasNoise }, wanted, installed, history);

test('158 does not hang with canvas noise, so it keeps the engine canvas spoofing', () => {
  assert.equal(engineHangsWithCanvasNoise(V158), false);
  assert.equal(engineHangsWithCanvasNoise(V150), true);
  const c = pick(true, 'current');
  assert.deepEqual([c.version, c.disableCanvas, c.warning], [V158, false, null]);
});

test('Auto: a new profile takes 158; with canvas noise on it takes 148', () => {
  assert.equal(pick(false, 'new').version, V158);
  assert.equal(pick(true, 'new').version, V148);
  assert.equal(pick(true, 'new', [e(V158)]).version, V158, 'nothing else installed');
});

test('Auto: a profile used on an older engine never moves to 158 by itself', () => {
  assert.equal(pick(false, 'older').version, V150);
  assert.equal(pick(true, 'older').version, V148);
  assert.equal(pick(false, 'older', [e(V158), e(V148)]).version, V148);
  assert.equal(pick(false, 'older', [e(V158)]).version, V158, 'nothing else installed');
});

test('Auto: a profile on 158 does not go back to an older engine, whatever its canvas switch', () => {
  assert.equal(pick(true, 'current').version, V158);
  assert.equal(pick(false, 'current').version, V158);
  assert.equal(pick(false, 'current', [e(V150)]).version, V150, '158 removed');
});

test('a picked version wins over the history', () => {
  assert.equal(pick(false, 'older', all, V158).version, V158);
  assert.equal(pick(false, 'current', all, V148).version, V148);
});

test('WebGL image noise comes from the page script on 158, with canvas noise on or off', () => {
  const wants = { noise: { webgl: true } };
  assert.equal(nativeWebglNoiseNeeded({ canvasNoise: true }, wants, { version: V158, disableCanvas: false }), true);
  assert.equal(nativeWebglNoiseNeeded({ canvasNoise: false }, wants, { version: V158, disableCanvas: false }), true);
  assert.equal(nativeWebglNoiseNeeded({ canvasNoise: true }, wants, { version: V148, disableCanvas: false }), false);
  assert.equal(nativeWebglNoiseNeeded({ canvasNoise: true }, { noise: { webgl: false } }, { version: V158 }), false);
});

test('history: the profile note first, then the launch record, then the browser data', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-hist-'));
  try {
    assert.equal(await profileEngineHistory({ launchCount: 0, lastUsedAt: null }, dir), 'new');
    assert.equal(await profileEngineHistory({ launchCount: 3 }, dir), 'older');
    assert.equal(await profileEngineHistory({ lastUsedAt: new Date() }, dir), 'older');
    fs.writeFileSync(path.join(dir, 'Local State'), '{}');
    assert.equal(await profileEngineHistory({}, dir), 'older', 'data restored from an export of an earlier version');
    await noteProfileEngine(dir, V158);
    assert.equal(await profileEngineHistory({ launchCount: 3 }, dir), 'current');
    await noteProfileEngine(dir, V150);
    assert.equal(await profileEngineHistory({ launchCount: 0 }, dir), 'older');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Firefox: the newest release of each major, without the ESR numbers', () => {
  const points = newestPointReleases({ '162.0': 'd', '153.0': 'd' }, { '162.0.2': 'd', '162.0.1': 'd', '153.0.4': 'd', '153.9.0': 'd', '140.0.4': 'd', '3.6.28': 'd' });
  assert.equal(points.get(162), '162.0.2');
  assert.equal(points.get(153), '153.0.4');
  assert.equal(points.get(140), '140.0.4');
});
