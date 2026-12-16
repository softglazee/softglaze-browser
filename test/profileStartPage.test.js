'use strict';
// A profile's own "On startup" choice (editor Advanced) over Settings > On Startup (src/main/startupMode.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { resolveStartupMode } = require('../src/main/startupMode');

test('a profile choice wins; auto, unset or unknown follows Settings; Settings falls back to the start page', () => {
  assert.equal(resolveStartupMode('detection', { startPage: 'blank' }), 'blank');
  assert.equal(resolveStartupMode('blank', { startPage: 'detection' }), 'detection');
  assert.equal(resolveStartupMode('detection', { startPage: 'last' }), 'last');
  assert.equal(resolveStartupMode('blank', { startPage: 'auto' }), 'blank');
  assert.equal(resolveStartupMode('last', {}), 'last');
  assert.equal(resolveStartupMode('last', null), 'last');
  assert.equal(resolveStartupMode(undefined, { startPage: 'nonsense' }), 'detection');
});

test('the old startupAction field (saved as lastPage on every existing profile) does not change anything', () => {
  assert.equal(resolveStartupMode('detection', { startupAction: 'lastPage' }), 'detection');
  assert.equal(resolveStartupMode('detection', { startupAction: 'blank' }), 'detection');
});

test('the launch uses the resolved mode, and the editor offers auto, start page, last page and blank', () => {
  const ipc = fs.readFileSync(path.join(__dirname, '../src/main/ipcHandlers.js'), 'utf8');
  assert.match(ipc, /browserSettings\.mode = require\('\.\/startupMode'\)\.resolveStartupMode\(/);
  const ui = fs.readFileSync(path.join(__dirname, '../src/renderer/pages/ProfilesPage.jsx'), 'utf8');
  for (const v of ['auto', 'detection', 'last', 'blank']) assert.ok(ui.includes(`<option value="${v}">`), v);
  assert.ok(!ui.includes("'startupAction'"), 'the dead field is no longer written by the editor');
});
