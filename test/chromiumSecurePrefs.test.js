'use strict';
// Signing of Chromium protected preferences (see src/main/chromiumSecurePrefs.js). The vectors below
// were read from a real profile of the bundled ungoogled-chromium 148 on Windows: Chromium wrote these
// MACs itself, so matching them proves the formula (empty seed + machine SID + path + value JSON).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const sp = require('../src/main/chromiumSecurePrefs');

const DEVICE = 'S-1-5-21-2253127532-2531265605-2343300359';

test('MACs match the ones Chromium wrote', () => {
  assert.equal(sp.macFor(DEVICE, 'pinned_tabs', []), '361A61F609A807C7D021358B574014EC488969A75CCC551542A3E367DE721B83');
  assert.equal(sp.macFor(DEVICE, 'schedule_to_flush_to_disk', '13441232784583783'), '864DF88BBDEDA9AEF464923C619656BC42F098E468C81AD6A8B4798DC6DDAA4E');
  // An unset preference is hashed as an empty value.
  assert.equal(sp.macFor(DEVICE, 'default_search_provider_data.template_url_data', undefined), '426427BCD6B4F8EE2D8F311EC257F8F09B79836F09C17EFEB50B02C4FB639FF8');
});

test('value serialisation: sorted keys, empty dictionaries and lists dropped', () => {
  assert.equal(sp.valueAsString({ b: 1, a: { z: [], y: {} , x: 'v' }, c: [] }), '{"a":{"x":"v"},"b":1}');
  assert.equal(sp.valueAsString(['<b>']), '["\\u003Cb>"]');
  assert.equal(sp.valueAsString(null), '');
  assert.equal(sp.valueAsString(true), 'true');
});

test('encrypted hash: v10 + AES-256-GCM of SHA-256(path + value)', () => {
  const key = crypto.randomBytes(32);
  const value = { url: 'https://duckduckgo.com/?q={searchTerms}', short_name: 'DuckDuckGo' };
  const enc = sp.encryptedHashFor(key, 'default_search_provider_data.template_url_data', value);
  assert.equal(Buffer.from(enc, 'base64').slice(0, 3).toString(), 'v10');
  const plain = sp.decryptHash(key, enc);
  const want = crypto.createHash('sha256').update('default_search_provider_data.template_url_data' + sp.valueAsString(value)).digest();
  assert.deepEqual(plain, want);
});

test('super MAC covers the whole macs dictionary', () => {
  const a = sp.superMacFor(DEVICE, { pinned_tabs: 'AA' });
  assert.notEqual(a, sp.superMacFor(DEVICE, { pinned_tabs: 'AB' }));
  assert.match(a, /^[0-9A-F]{64}$/);
});
