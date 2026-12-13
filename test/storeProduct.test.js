'use strict';
// The Store product a package belongs to: the default is the live listing; a Store build can bake
// another Store ID (scripts/build-store.js --store-product-id) and the rating / Store links follow it.
// Anything that is not a Store ID falls back to the default, so a typo never makes a broken link.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const sp = require('../src/main/storeProduct');
const tc = require('../src/main/tenantConfig');

test('the default Store product is the live listing', () => {
  assert.equal(sp.DEFAULT_STORE_PRODUCT_ID, '9N50D5MPQJJL');
  tc._reset();
  // The committed base tenant.config.json bakes no storeProductId.
  assert.equal(tc.tenantConfig().storeProductId, '');
  assert.equal(sp.storeProductId(), '9N50D5MPQJJL');
});

test('a baked Store ID is used when it looks like a Store ID', () => {
  assert.equal(sp.resolveStoreProductId('9NQZMTHN87CB'), '9NQZMTHN87CB');
  assert.equal(sp.resolveStoreProductId(' 9nqzmthn87cb '), '9NQZMTHN87CB');
});

test('anything else falls back to the default', () => {
  for (const bad of ['', null, undefined, 'NQZMTHN87CB', '9N50D5MPQJJ', '9N50D5MPQJJLX', '9N50D5MPQJ-L', 'https://x', '8N50D5MPQJJL']) {
    assert.equal(sp.resolveStoreProductId(bad), '9N50D5MPQJJL', String(bad));
  }
});

test('rating and version card take the Store ID from storeProduct.js, not a literal', () => {
  for (const f of ['storeRating.js', 'versionInfo.js']) {
    const src = read('src', 'main', f);
    assert.match(src, /const STORE_PRODUCT_ID = require\('\.\/storeProduct'\)\.storeProductId\(\);/, f);
    assert.doesNotMatch(src, /'9N[A-Z0-9]{10}'/, f);
  }
});

test('the Store build bakes --store-product-id and takes the display name from SG_STORE_DISPLAY_NAME', () => {
  const build = read('scripts', 'build-store.js');
  assert.match(build, /--store-product-id/);
  assert.match(build, /baked\.storeProductId = storeProductId/);
  assert.match(build, /\/\^9\[A-Z0-9\]\{11\}\$\//);
  const cfg = read('electron-builder.store.js');
  assert.match(cfg, /displayName: env\.SG_STORE_DISPLAY_NAME \|\| 'SoftGlaze Multi Profile Browser'/);
});
