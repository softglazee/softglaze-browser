'use strict';
// The start-up clean-up closes only browsers of this install's own profile folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { selectOwnProfilePids } = require('../src/main/orphanCleanup');

test('the command-line scan looks for this install\'s own profile folder, not for any SoftGlaze profile', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(src, /selectOwnProfilePids\(stdout, path\.join\(app\.getPath\('userData'\), 'softglaze_profiles'\)\)/);
  const own = 'C:\\data\\SoftGlaze Browser\\softglaze_profiles';
  const rows = [
    `11\tchrome.exe --user-data-dir="${own}\\Profile A"`,
    '12\tchrome.exe --user-data-dir="C:\\data\\SoftGlaze Browser Testing\\softglaze_profiles\\Profile B"'
  ].join('\n');
  assert.deepStrictEqual(selectOwnProfilePids(rows, own), [11]);
});
