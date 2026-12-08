'use strict';
// The editor's Canvas / Audio / ClientRects noise switches on the anti-detect engine. The engine adds
// that noise natively unless --disable-spoofing names it; before this a switched-off noise stayed on.

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAntidetectFlags } = require('../src/main/browserEngine');

const flagsFor = (p) => buildAntidetectFlags({ os: 'Windows', ...p }, { cores: 4, langs: ['en-US'] }, 12345, 'Europe/London', true);
const spoofOff = (flags) => (flags.find((f) => f.startsWith('--disable-spoofing=')) || '').replace('--disable-spoofing=', '');

test('all noise on (the default): nothing is switched off', () => {
  assert.equal(spoofOff(flagsFor({})), '');
  assert.equal(spoofOff(flagsFor({ canvasNoise: true, audioContextNoise: true, clientRectsNoise: true })), '');
});

test('each switched-off noise reaches the engine', () => {
  assert.equal(spoofOff(flagsFor({ canvasNoise: false })), 'canvas');
  assert.equal(spoofOff(flagsFor({ audioContextNoise: false })), 'audio');
  assert.equal(spoofOff(flagsFor({ clientRectsNoise: false })), 'clientrects');
  assert.equal(spoofOff(flagsFor({ canvasNoise: false, audioContextNoise: false, clientRectsNoise: false })), 'canvas,audio,clientrects');
});

test('the seed and the rest of the identity flags are unchanged', () => {
  const f = flagsFor({ canvasNoise: false });
  assert.ok(f.includes('--fingerprint=12345'));
  assert.ok(f.includes('--timezone=Europe/London'));
  assert.ok(f.includes('--disable-non-proxied-udp'));
});
