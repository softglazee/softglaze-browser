'use strict';
// "Running as administrator": Windows only, one hidden run of whoami, asked by the window after it shows.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createElevationCheck } = require('../src/main/elevation');

const groups = (sid) => `GROUP INFORMATION\r\nEveryone  Well-known group S-1-1-0\r\nMandatory Label\\Level  Label  ${sid}\r\n`;
const fake = (out, err = null) => { const calls = []; const run = (file, args, opts, cb) => { calls.push({ file, args, opts }); cb(err, out); }; run.calls = calls; return run; };
const check = (run, platform = 'win32') => createElevationCheck({ platform, execFile: run, env: { SystemRoot: 'C:\\Windows' } });

test('high or system integrity is elevated; a normal start is not', async () => {
  assert.equal(await check(fake(groups('S-1-16-12288')))(), true);
  assert.equal(await check(fake(groups('S-1-16-16384')))(), true);
  assert.equal(await check(fake(groups('S-1-16-8192')))(), false);
  assert.equal(await check(fake(groups('S-1-16-4096')))(), false);
});

test('one hidden run of the Windows whoami, never one from PATH, with a time limit', async () => {
  const run = fake(groups('S-1-16-8192'));
  const isElevated = check(run);
  await isElevated(); await isElevated();
  assert.equal(run.calls.length, 1);
  assert.equal(run.calls[0].file, 'C:\\Windows\\System32\\whoami.exe');
  assert.equal(run.calls[0].opts.windowsHide, true);
  assert.ok(run.calls[0].opts.timeout > 0);
});

test('nothing runs on macOS and Linux, and a failed check says nothing', async () => {
  const run = fake(groups('S-1-16-12288'));
  assert.equal(await check(run, 'darwin')(), false);
  assert.equal(await check(run, 'linux')(), false);
  assert.equal(run.calls.length, 0);
  assert.equal(await check(fake(groups('S-1-16-12288'), new Error('timeout')))(), false);
  assert.equal(await check(() => { throw new Error('blocked'); })(), false);
});

test('it is asked by the window only, never at start, and the notice can be dismissed for good', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', 'src', p), 'utf8');
  assert.doesNotMatch(read('main/main.js'), /elevation/i);
  assert.match(read('main/ipcHandlers.js'), /registerHandler\(CHANNELS\.APP_ELEVATION, async \(\) => \(\{ elevated: await isElevated\(\) \}\)\)/);
  const ui = read('renderer/components/ElevationNotice.jsx');
  assert.match(ui, /localStorage\.setItem\(DISMISSED, '1'\)/);
  assert.match(ui, /if \(dismissedBefore\(\)\) return undefined;/);
  assert.match(read('renderer/components/AppShell.jsx'), /<ElevationNotice \/>/);
  const dir = path.join(__dirname, '..', 'src', 'renderer', 'i18n', 'locales');
  for (const l of fs.readdirSync(dir)) {
    const e = JSON.parse(fs.readFileSync(path.join(dir, l, 'common.json'), 'utf8')).elevation;
    assert.ok(e && e.text.trim() && e.dismiss.trim(), l);
  }
});
