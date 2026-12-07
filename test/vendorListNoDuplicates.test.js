'use strict';
// The vendor name table must list each key once. Conflict merges once repeated whole lines here;
// JavaScript keeps the last copy silently, so only a check like this one notices.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('PROXY_VENDORS lists every vendor key exactly once', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipcHandlers.js'), 'utf8');
  const start = src.indexOf('const PROXY_VENDORS = Object.freeze({');
  assert.ok(start > 0, 'PROXY_VENDORS found');
  const body = src.slice(start, src.indexOf('\n});', start)).replace(/\/\/.*$/gm, '');
  const keys = [...body.matchAll(/(?:^|[\s,{])([a-z0-9_]+)\s*:\s*'/g)].map((m) => m[1]);
  const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
  assert.deepEqual([...new Set(dupes)], [], 'duplicated keys');
  assert.ok(keys.length >= 50, `expected 50+ vendors, got ${keys.length}`);
});
