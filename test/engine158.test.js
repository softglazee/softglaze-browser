'use strict';
// Engine 158 is given by Auto to profiles that were never opened, and to no other: the profile record says which
// engine a profile runs on (engineRecord.js), so it follows the profile through both cloud syncs, a backup, a
// second PC, a cleared folder, a copy and a CSV export/import. An engine that is not installed is fetched and
// the launch stopped, never replaced. Also the Firefox point releases.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chooseAntidetectEngine, engineHangsWithCanvasNoise, nativeWebglNoiseNeeded, missingEngineError } = require('../src/main/browserEngine');
const { readEngineRun, withEngineRun, engineRunOf, recordAfterLaunch, keepEngineRun } = require('../src/main/engineRecord');
const { newestPointReleases } = require('../src/main/firefoxEngine');
const { parseWorkbookFile } = require('../src/main/importParser');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r/g, '');
const e = (v) => ({ version: v, exe: `C:/${v}/chrome.exe` });
const V158 = '158.0.8127.107';
const V150 = '150.0.7871.186';
const V148 = '148.0.7778.215';
const all = [e(V158), e(V150), e(V148)];
const offered = [V158, V150, V148];
const only = (v) => [e(v)];

// A profile row as the database gives it.
const row = (record, extra = {}) => ({ canvasNoise: false, launchCount: 0, lastUsedAt: null, browserSettingsJson: record ? withEngineRun(null, record) : null, ...extra });
const used = (record, extra) => row(record, { launchCount: 4, lastUsedAt: new Date(), ...extra });
const pick = (profile, installed = all, wanted = 'auto', on = offered) => chooseAntidetectEngine(profile, wanted, installed, on);

test('158 does not hang with canvas noise, so it keeps the engine canvas spoofing', () => {
  assert.equal(engineHangsWithCanvasNoise(V158), false);
  assert.equal(engineHangsWithCanvasNoise(V150), true);
  const c = pick(used(V158, { canvasNoise: true }));
  assert.deepEqual([c.version, c.disableCanvas, c.warning], [V158, false, null]);
});

test('a never opened profile takes 158; with canvas noise on it takes 148', () => {
  assert.equal(pick(row('new')).version, V158);
  assert.equal(pick(row('new', { canvasNoise: true })).version, V148);
});

test('a used profile with no record gets what it got before 158: 150, or 148 with canvas noise on', () => {
  assert.equal(pick(used(null)).version, V150);
  assert.equal(pick(used(null, { canvasNoise: true })).version, V148);
  assert.equal(pick(used(null), [e(V158), e(V148)]).version, V148);
  assert.equal(pick(used('used')).version, V150);
  // Made before the record existed and never opened here: it may have run elsewhere, so not 158.
  assert.equal(pick(row(null)).version, V150);
});

test('a recorded profile stays on exactly that engine', () => {
  assert.equal(pick(used(V148)).version, V148, 'canvas off does not move it to 150');
  assert.equal(pick(used(V150)).version, V150);
  assert.equal(pick(used(V158)).version, V158);
  assert.equal(pick(used(V150, { canvasNoise: true })).version, V148, '150 freezes pages with canvas noise');
});

test('canvas noise on with only 150 installed: the second launch is like the first, on 150 without canvas noise', () => {
  const first = pick(used(null, { canvasNoise: true }), only(V150));
  const second = pick(used(V150, { canvasNoise: true }), only(V150));
  for (const r of [first, second]) assert.deepEqual([r.version, r.disableCanvas, r.missing], [V150, true, undefined]);
});

test('only 158 installed: the engine the profile needs is asked for, never replaced', () => {
  const none = (profile) => pick(profile, only(V158)).missing;
  assert.equal(none(used(null)), V150);
  assert.equal(none(used(null, { canvasNoise: true })), V148);
  assert.equal(none(used(V148)), V148);
  assert.equal(none(used(V150)), V150);
  assert.equal(none(used(V150, { canvasNoise: true })), V148);
  assert.equal(none(row('new', { canvasNoise: true })), V148);
  assert.equal(pick(row('new'), only(V158)).version, V158);
  assert.equal(pick(used(V158), only(V150)).missing, V158);
  assert.equal(pick(used(V148), []).missing, V148, 'nothing installed');
  assert.equal(pick(used(null), []), null, 'nothing installed and nothing recorded: as before');
});

test('a system without the recorded version uses its own of the same generation', () => {
  assert.equal(pick(used(V150), only(V148), 'auto', [V148]).version, V148);
  assert.equal(pick(used(V150), [], 'auto', [V148]), null);
});

test('a picked version wins; picked but not installed is asked for', () => {
  assert.equal(pick(used(V150), all, V158).version, V158);
  assert.equal(pick(row('new'), all, V148).version, V148);
  assert.equal(pick(used(V150), only(V158), V148).missing, V148);
});

test('the missing engine is downloaded and the launch stops with a plain message', () => {
  const started = [];
  const err = missingEngineError(V150, (v) => { started.push(v); return { state: 'resolving' }; });
  assert.deepEqual(started, [V150]);
  assert.equal(err.code, 'ENGINE_MISSING');
  assert.match(err.message, /150\.0\.7871\.186.*downloading it now.*Browsers page.*again/);
  assert.match(missingEngineError(V148, () => ({ state: 'error', error: 'no build' })).message, /could not start: no build/);
  const src = read('src', 'main', 'browserEngine.js');
  assert.match(src, /if \(engineChoice && engineChoice\.missing\) throw missingEngineError\(engineChoice\.missing\);/);
});

test('the "binary not found" warning belongs to the binary, not to the choice', () => {
  const src = read('src', 'main', 'browserEngine.js');
  assert.match(src, /if \(antidetectExe\) usingAntidetect = true;\n\s+else console\.warn\('\[SG\] anti-detect engine requested but/);
});

test('record after a launch: the version it ran on; opened without the engine is no longer new', () => {
  assert.equal(recordAfterLaunch('new', V158), V158);
  assert.equal(recordAfterLaunch(null, V150), V150);
  assert.equal(recordAfterLaunch('new', null), 'used');
  assert.equal(recordAfterLaunch(V150, null), V150, 'a Chrome or Firefox launch keeps it');
  assert.equal(recordAfterLaunch(null, null), null);
  const ipc = read('src', 'main', 'ipcHandlers.js');
  assert.match(ipc, /await noteEngineRun\(db, id, session\.engineVersion\)/);
  assert.match(ipc, /await noteEngineRun\(db, id, null\)/, 'Firefox launches too');
});

test('used profile with a cleared folder, or restored from a backup: the record on the row decides', () => {
  // Nothing about the folder is read; the backup is the database, so the row is all there is.
  assert.equal(pick(used(V158)).version, V158);
  assert.equal(pick(used(V148)).version, V148);
  assert.equal(pick(used(null)).version, V150);
  assert.equal(engineRunOf(used('new')), 'used', 'a "new" mark on a launched row does not count');
  assert.doesNotMatch(read('src', 'main', 'browserEngine.js'), /sg-engine\.json/);
});

test('second PC (workspace sync): launch counts do not travel, the settings record does', () => {
  // The other PC creates the row from the synced settings: launchCount 0, no folder.
  assert.equal(pick(row(V150)).version, V150);
  assert.equal(pick(row(V158)).version, V158);
  assert.equal(pick(row(null)).version, V150, 'used on an older app: no record, so not 158');
  assert.match(read('src', 'main', 'mobile', 'vendor', 'softglaze-protocol.cjs'), /browserSettingsJson: J\(/, 'the settings are synced');
  assert.match(read('src', 'main', 'workspaceSync', 'replica.js'), /keepEngineRun\(row\.browserSettingsJson, data\.browserSettingsJson\)/);
});

test('an editor save or an older copy cannot wipe the record; other settings still change', () => {
  const stored = withEngineRun(JSON.stringify({ engineMode: 'engine' }), V158);
  const saved = keepEngineRun(stored, JSON.stringify({ engineMode: 'auto' }));
  assert.deepEqual(JSON.parse(saved), { engineMode: 'auto', engineRun: V158 });
  assert.equal(readEngineRun(keepEngineRun(stored, null)), V158);
  assert.equal(readEngineRun(keepEngineRun(stored, withEngineRun(null, 'new'))), V158);
  assert.equal(readEngineRun(keepEngineRun(stored, withEngineRun(null, V148))), V148, 'the other PC ran it on 148');
  assert.equal(readEngineRun(keepEngineRun(null, withEngineRun(null, 'new'))), 'new');
  assert.match(read('src', 'main', 'ipcHandlers.js'), /data\.browserSettingsJson = keepEngineRun\(existing\.browserSettingsJson, data\.browserSettingsJson\)/);
});

test('copies, templates and new profiles are marked new; imports from elsewhere are not', () => {
  const ipc = read('src', 'main', 'ipcHandlers.js');
  const body = (name) => { const at = ipc.indexOf(`async function ${name}(`); return ipc.slice(at, ipc.indexOf('\n}\n', at)); };
  for (const name of ['createProfile', 'cloneProfile', 'createProfileFromTemplate']) assert.match(body(name), /withEngineRun\([^)]*'new'\)/, name);
  for (const name of ['migrateProfiles', 'commitProfileImport']) assert.doesNotMatch(body(name), /'new'/, name);
  // A copy starts over whatever the source ran on (it takes no browser data).
  assert.equal(readEngineRun(withEngineRun(withEngineRun(null, V150), 'new')), 'new');
  assert.doesNotMatch(body('cloneProfile'), /userData|fs\.cp/);
  // Every place that makes a profile row is one of these: a new one must say what it is.
  assert.equal((ipc.match(/\.profile\.create\(/g) || []).length, 5);
});

test('old cloud sync carries the record; a profile made from it is new only if the sender says so', () => {
  const ipc = read('src', 'main', 'ipcHandlers.js');
  assert.match(ipc, /if \(engineRun\) fp\.engineRun = engineRun;/);
  assert.match(ipc, /withEngineRun\(row\.browserSettingsJson, fp\.engineRun \|\| 'used'\)/);
  assert.match(ipc, /keepEngineRun\(profile\.browserSettingsJson, withEngineRun\(profile\.browserSettingsJson, fp\.engineRun\)\)/);
});

test('CSV export and import on another PC: the Engine Version column travels', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-eng-'));
  try {
    const file = path.join(dir, 'p.csv');
    fs.writeFileSync(file, `Profile Title,Browser Core,Engine Version\nAlpha one,Chromium,${V158}\nBeta two,Chromium,new\nGamma,Chromium,\nDelta,Chromium,latest\n`);
    assert.deepEqual(parseWorkbookFile(file).items.map((i) => i.engineRun), [V158, 'new', null, null]);
    fs.writeFileSync(file, 'Profile Title,Version\nAlpha one,158.0.8127.107\nBeta two,158.0.8127.107\nGamma,158.0.8127.107\n');
    assert.equal(parseWorkbookFile(file).items[0].engineRun, null, 'another tool\'s version column');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const ipc = read('src', 'main', 'ipcHandlers.js');
  assert.match(ipc, /\['Engine Version', \(p\) => \{ const r = engineRunOf\(p\)/);
  assert.match(ipc, /item\.engineRun \? \{ browserSettingsJson: withEngineRun\(fpFields\.browserSettingsJson, item\.engineRun\) \}/);
});

test('WebGL image noise comes from the page script on 158, with canvas noise on or off', () => {
  const wants = { noise: { webgl: true } };
  assert.equal(nativeWebglNoiseNeeded({ canvasNoise: true }, wants, { version: V158, disableCanvas: false }), true);
  assert.equal(nativeWebglNoiseNeeded({ canvasNoise: false }, wants, { version: V158, disableCanvas: false }), true);
  assert.equal(nativeWebglNoiseNeeded({ canvasNoise: true }, wants, { version: V148, disableCanvas: false }), false);
  assert.equal(nativeWebglNoiseNeeded({ canvasNoise: true }, { noise: { webgl: false } }, { version: V158 }), false);
});

test('Firefox: the newest release of each major, without the ESR numbers', () => {
  const points = newestPointReleases({ '162.0': 'd', '153.0': 'd' }, { '162.0.2': 'd', '162.0.1': 'd', '153.0.4': 'd', '153.9.0': 'd', '140.0.4': 'd', '3.6.28': 'd' });
  assert.equal(points.get(162), '162.0.2');
  assert.equal(points.get(153), '153.0.4');
  assert.equal(points.get(140), '140.0.4');
});
