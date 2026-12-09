'use strict';
// fingerprint-chromium's --disable-spoofing=canvas also turns off its WebGL image noise (measured
// 9 Dec 2026: profiles with different seeds read identical WebGL pixels). The page script adds it back.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { nativeWebglNoiseNeeded } = require('../src/main/browserEngine');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'browserEngine.js'), 'utf8');
const gapStart = SRC.indexOf('function nativeGapScript(fp, extras) {');
const gapSrc = SRC.slice(gapStart, SRC.indexOf('\nfunction ', gapStart + 10));

test('WebGL noise in the page script only when the profile wants it and the engine canvas switch is off', () => {
  const wants = { noise: { webgl: true } };
  assert.equal(nativeWebglNoiseNeeded({ canvasNoise: false }, wants, null), true);
  assert.equal(nativeWebglNoiseNeeded({ canvasNoise: true }, wants, { disableCanvas: true }), true, '150 with canvas noise asked for');
  assert.equal(nativeWebglNoiseNeeded({ canvasNoise: true }, wants, { disableCanvas: false }), false, 'the engine noises WebGL itself');
  assert.equal(nativeWebglNoiseNeeded({ canvasNoise: false }, { noise: { webgl: false } }, null), false, 'WebGL noise off');
});

test('the launcher sets it before the fingerprint extension is written', () => {
  const set = SRC.indexOf('fpConfig.webglJsNoise = nativeWebglNoiseNeeded(');
  const ext = SRC.indexOf('await writeFingerprintExtension(userDataDir, fpConfig');
  assert.ok(set > 0 && ext > 0 && set < ext);
});

test('every read path carries the same noise: readPixels, toDataURL, toBlob, drawImage', () => {
  for (const name of ['readPixels', 'toDataURL', 'toBlob', 'drawImage', 'getContext']) {
    assert.ok(gapSrc.includes('({ ' + name + '('), `${name} is patched with method syntax`);
  }
  assert.ok(gapSrc.includes('if (!(lo < v && v < hi)) return -1;'), 'only pixels strictly between their neighbours change');
  assert.match(gapSrc, /READ_FRAMEBUFFER_BINDING\) !== null\) return false;/, 'only the canvas drawing buffer');
});

test('patched functions report native code through Function.prototype.toString, with no own toString', () => {
  assert.match(gapSrc, /Object\.defineProperty\(Function\.prototype, 'toString', \{ value: _fnToString/);
  assert.doesNotMatch(gapSrc, /Object\.defineProperty\(fn, 'toString'/);
});
