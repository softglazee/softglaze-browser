'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { resourcesDir } = require('../build/afterPack');

test('windows and linux keep <appOutDir>/resources', () => {
  assert.strictEqual(resourcesDir({ electronPlatformName: 'win32', appOutDir: path.join('o', 'win-unpacked') }), path.join('o', 'win-unpacked', 'resources'));
  assert.strictEqual(resourcesDir({ electronPlatformName: 'linux', appOutDir: path.join('o', 'linux-unpacked') }), path.join('o', 'linux-unpacked', 'resources'));
});

test('macOS uses Contents/Resources inside the .app (appOutDir is the bundle)', () => {
  const out = path.join('o', 'mac-arm64', 'SoftGlaze Browser.app');
  assert.strictEqual(resourcesDir({ electronPlatformName: 'darwin', appOutDir: out }), path.join(out, 'Contents', 'Resources'));
});

test('macOS with a plain output dir appends the product .app', () => {
  const ctx = { electronPlatformName: 'darwin', appOutDir: path.join('o', 'mac-arm64'), packager: { appInfo: { productFilename: 'SoftGlaze Browser' } } };
  assert.strictEqual(resourcesDir(ctx), path.join('o', 'mac-arm64', 'SoftGlaze Browser.app', 'Contents', 'Resources'));
});
