'use strict';
// Per-profile anti-detect engine version: the launch choice (Auto / explicit, with the safeguard that
// engine 150 never runs with canvas noise on), new profiles defaulting to canvas noise off, the IPC and
// preload wiring, and the new UI strings in every locale.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chooseAntidetectEngine, buildAntidetectFlags, engineHangsWithCanvasNoise } = require('../src/main/browserEngine');
const { generateFingerprint } = require('../src/main/fingerprintGenerator');

// Line endings normalised: a Windows checkout (core.autocrlf) has CRLF; the patterns below use LF.
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/
/g, '
');
const V150 = '150.0.7871.186';
const V148 = '148.0.7778.215';
const both = [{ version: V150, exe: 'C:/e150/chrome.exe' }, { version: V148, exe: 'C:/e148/chrome.exe' }];
const only150 = [both[0]];
const only148 = [both[1]];

test('150 is the engine whose canvas noise hangs pages; 148 is not', () => {
  assert.equal(engineHangsWithCanvasNoise(V150), true);
  assert.equal(engineHangsWithCanvasNoise(V148), false);
});

test('Auto + canvas noise off: the newest engine (150)', () => {
  const c = chooseAntidetectEngine({ canvasNoise: false }, 'auto', both);
  assert.equal(c.version, V150);
  assert.equal(c.disableCanvas, false);
  assert.equal(c.warning, null);
});

test('Auto (or unset) + canvas noise on: 148, because 150 hangs with it', () => {
  for (const wanted of ['auto', undefined, null, '']) {
    const c = chooseAntidetectEngine({ canvasNoise: true }, wanted, both);
    assert.equal(c.version, V148);
    assert.equal(c.disableCanvas, false);
    assert.equal(c.warning, null);
  }
  // A profile that never stored the switch counts as noise on (the engine default).
  assert.equal(chooseAntidetectEngine({}, 'auto', both).version, V148);
});

test('Auto + canvas noise on, only 150 installed: runs 150 with canvas spoofing off and a warning', () => {
  const c = chooseAntidetectEngine({ canvasNoise: true }, 'auto', only150);
  assert.equal(c.version, V150);
  assert.equal(c.disableCanvas, true);
  assert.match(c.warning, /Canvas noise was not applied/);
});

test('Auto + canvas noise off, only 148 installed: falls back to 148 quietly', () => {
  const c = chooseAntidetectEngine({ canvasNoise: false }, 'auto', only148);
  assert.equal(c.version, V148);
  assert.equal(c.disableCanvas, false);
  assert.equal(c.warning, null);
});

test('explicit 148 and explicit 150 (canvas off) use exactly that engine', () => {
  assert.equal(chooseAntidetectEngine({ canvasNoise: false }, V148, both).version, V148);
  assert.equal(chooseAntidetectEngine({ canvasNoise: true }, V148, both).disableCanvas, false);
  const c = chooseAntidetectEngine({ canvasNoise: false }, V150, both);
  assert.deepEqual([c.version, c.disableCanvas, c.warning, c.reason], [V150, false, null, 'chosen']);
});

test('explicit 150 + canvas noise on: 150 with canvas spoofing off and a warning', () => {
  const c = chooseAntidetectEngine({ canvasNoise: true }, V150, both);
  assert.equal(c.version, V150);
  assert.equal(c.disableCanvas, true);
  assert.ok(c.warning);
  assert.equal(c.reason, 'chosen');
});

test('an explicit version that is not installed falls back to Auto', () => {
  const c = chooseAntidetectEngine({ canvasNoise: true }, V150, only148);
  assert.equal(c.version, V148);
  assert.equal(c.reason, 'chosen-not-installed');
  const d = chooseAntidetectEngine({ canvasNoise: false }, V148, only150);
  assert.equal(d.version, V150);
  assert.equal(d.reason, 'chosen-not-installed');
  assert.equal(chooseAntidetectEngine({ canvasNoise: true }, 'auto', []), null, 'nothing installed');
});

test('the safeguard becomes --disable-spoofing=canvas in the flags, once', () => {
  const flags = (profile, opts) => buildAntidetectFlags({ os: 'Windows', ...profile }, { cores: 4, langs: ['en-US'] }, 1, null, false, opts);
  const off = (f) => f.filter((x) => x.startsWith('--disable-spoofing='));
  assert.deepEqual(off(flags({ canvasNoise: true }, { disableCanvas: true })), ['--disable-spoofing=canvas']);
  assert.deepEqual(off(flags({ canvasNoise: false }, { disableCanvas: true })), ['--disable-spoofing=canvas']);
  assert.deepEqual(off(flags({ canvasNoise: true, audioContextNoise: false }, { disableCanvas: true })), ['--disable-spoofing=canvas,audio']);
  assert.deepEqual(off(flags({ canvasNoise: true }, {})), []);
  assert.deepEqual(off(flags({ canvasNoise: true })), []);
});

test('the launcher uses the choice and logs it in the [SG][launch] line', () => {
  const src = read('src', 'main', 'browserEngine.js');
  assert.match(src, /chooseAntidetectEngine\(profile, browserSettings\.profileEngineVersion, listInstalledAntidetect\(\)\)/);
  assert.match(src, /disableCanvas: Boolean\(engineChoice && engineChoice\.disableCanvas\)/);
  assert.match(src, /engine=\$\{engineChoice\.version\}/);
  assert.match(src, /console\.warn\(`\[SG\]\[launch\] \$\{engineChoice\.warning\}`\)/);
  assert.match(src, /function resolveAntidetectBinary\(wantedVersion = null\)/);
});

test('the profile setting travels like the search engine: browserSettingsJson -> browserSettings', () => {
  const ipc = read('src', 'main', 'ipcHandlers.js');
  assert.match(ipc, /browserSettings\.profileEngineVersion = perProfileBrowser\.engineVersion;/);
  assert.match(read('src', 'renderer', 'pages', 'ProfilesPage.jsx'), /engineVersion: 'auto'/);
});

test('new profiles default to canvas noise OFF everywhere they are created', () => {
  assert.match(read('src', 'main', 'ipcHandlers.js'), /canvasNoise: input\.canvasNoise === true,/);
  for (let i = 0; i < 20; i += 1) assert.equal(generateFingerprint().canvasNoise, false);
  assert.equal(generateFingerprint({ deviceClass: 'mobile' }).canvasNoise, false);
  assert.match(read('src', 'renderer', 'pages', 'ProfilesPage.jsx'), /canvasNoise: false,\n  webglImageNoise: true,/);
  assert.match(read('prisma', 'schema.prisma'), /canvasNoise\s+Boolean @default\(false\)/);
  // A reroll copy keeps the source's switches instead of taking the generator's.
  assert.match(read('src', 'main', 'ipcHandlers.js'), /fingerprint\[k\] = src\[k\]/);
});

test('IPC: list and download-by-version channels exist in main and preload, the old ones stay', () => {
  const ipc = read('src', 'main', 'ipcHandlers.js');
  const pre = read('src', 'preload', 'preload.js');
  for (const [name, ch] of [['ANTIDETECT_ENGINE_LIST', 'browser:antidetect-list'], ['ANTIDETECT_ENGINE_DOWNLOAD_VERSION', 'browser:antidetect-download-version'], ['ANTIDETECT_ENGINE_STATUS', 'browser:antidetect-status'], ['ANTIDETECT_ENGINE_DOWNLOAD', 'browser:antidetect-download']]) {
    assert.ok(ipc.includes(`${name}: '${ch}'`), `${name} in main`);
    assert.ok(pre.includes(`${name}: '${ch}'`), `${name} in preload`);
  }
  assert.match(ipc, /registerHandler\(CHANNELS\.ANTIDETECT_ENGINE_LIST, antidetectEngineList\)/);
  assert.match(ipc, /registerHandler\(CHANNELS\.ANTIDETECT_ENGINE_DOWNLOAD_VERSION, downloadAntidetectEngineVersion\)/);
  assert.match(pre, /antidetectEngineList: \(\) => invoke\(CHANNELS\.ANTIDETECT_ENGINE_LIST\)/);
  assert.match(pre, /antidetectEngineDownloadVersion: \(version\) => invoke\(CHANNELS\.ANTIDETECT_ENGINE_DOWNLOAD_VERSION, \{ version \}\)/);
  assert.match(pre, /antidetectEngineStatus: \(\) =>/);
  assert.match(pre, /antidetectEngineDownload: \(\) =>/);
  const api = read('src', 'renderer', 'lib', 'softglazeApi.js');
  assert.match(api, /antidetectEngineList/);
  assert.match(api, /antidetectEngineDownloadVersion/);
});

test('the new strings exist in all 18 locales and are translated (not the English copy)', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer', 'i18n', 'locales');
  const locales = fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory());
  assert.equal(locales.length, 18);
  const j = (l, f) => JSON.parse(fs.readFileSync(path.join(dir, l, f), 'utf8'));
  const en = { b: j('en', 'browsers.json'), p: j('en', 'profiles.json') };
  const keys = (l) => {
    const b = j(l, 'browsers.json'); const p = j(l, 'profiles.json');
    return [b.engine.defaultBadge, b.engine.versionsNote, p.advanced.engineVersion, p.advanced.engineVersionAuto, p.advanced.engineVersionHint, p.fp.canvasNoiseDesc];
  };
  const enKeys = keys('en');
  for (const l of locales) {
    const k = keys(l);
    k.forEach((v, i) => {
      assert.equal(typeof v, 'string', `${l} key ${i}`);
      assert.ok(v.length > 0);
      if (l !== 'en') assert.notEqual(v, enKeys[i], `${l} key ${i} is translated`);
    });
    for (const i of [1, 4]) assert.ok(k[i].includes('148') && k[i].includes('150'), `${l} keeps the version numbers`);
  }
  assert.match(en.p.fp.canvasNoiseDesc, /Off is recommended/);
  assert.match(en.p.advanced.engineVersionHint, /newest engine/);
});

test('the Browsers page lists the catalog and the editor offers the engine select', () => {
  const b = read('src', 'renderer', 'pages', 'BrowsersPage.jsx');
  assert.match(b, /antidetectEngineList\(\)/);
  assert.match(b, /antidetectEngineDownloadVersion\(version\)/);
  assert.match(b, /en\.isDefault/);
  const p = read('src', 'renderer', 'pages', 'ProfilesPage.jsx');
  assert.match(p, /t\('advanced\.engineVersion'\)/);
  assert.match(p, /t\('advanced\.engineVersionAuto'\)/);
  assert.match(p, /engineVersions\.map/);
});
