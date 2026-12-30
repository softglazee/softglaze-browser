'use strict';
// The start-up clean-up closes only browsers of this install's own profile folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('the command-line scan looks for this install\'s own profile folder, not for any SoftGlaze profile', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(src, /path\.join\(app\.getPath\('userData'\), 'softglaze_profiles'\)/);
  assert.match(src, /CommandLine\.IndexOf\('\$\{root\}', \[StringComparison\]::OrdinalIgnoreCase\) -ge 0/);
  assert.doesNotMatch(src, /-match 'softglaze_profiles'/);
});
