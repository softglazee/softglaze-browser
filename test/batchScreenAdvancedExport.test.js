'use strict';
// Batch create: Screen size, Advanced fingerprint choices; Profiles page: Export of chosen profiles.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const permissions = require('../src/main/permissions');
const rbacPolicy = require('../src/main/rbacPolicy');
const hostDisplay = require('../src/main/hostDisplay');
const batchOptions = require('../src/main/batchOptions');
const { generateFingerprint, generateMobileFingerprint, MIN_DESKTOP_SCREEN } = require('../src/main/fingerprintGenerator');
const { parseWorkbookFile } = require('../src/main/importParser');
const { createFakePrisma } = require('./helpers/fakePrisma');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const IPC = read('src', 'main', 'ipcHandlers.js');

function extractFunction(source, name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.notEqual(start, -1, `could not find function ${name}`);
  let i = source.indexOf(') {', start) + 2;
  let depth = 0;
  for (; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error(`unbalanced braces extracting ${name}`);
}
function extractConst(source, name) {
  const m = new RegExp(`\\nconst ${name} = [\\s\\S]*?\\n\\];`).exec(source);
  assert.ok(m, `could not find const ${name}`);
  return m[0];
}

function runBatch(input) {
  const payloads = [];
  const chromium = /const CHROMIUM_PROXY_TYPES = [^\n]+\n/.exec(IPC);
  const ctx = {
    batchOptions, profileTags: require('../src/main/profileTags'), proxyGate: require('../src/main/proxyGate'), proxyScope: require('../src/main/proxyScope'),
    requireObject: (v) => v, requirePermission: async () => {},
    optionalString: (v) => { if (v == null) return null; const s = String(v).trim(); return s || null; },
    parseId: (v) => Number(v), normCountryCode: (v) => v, scopedProxyWhere: async (w) => w, assertCanAccessGroup: async () => {},
    ownerStampId: () => null, shuffleInPlace: (a) => a, normalizeStartupUrls: () => '', CHROME_VERSIONS: ['131', '132'],
    generateFingerprint, fingerprintSignature: () => String(Math.random()), persistProxyHealth: async () => {},
    testProxyConnectivity: async () => ({ success: true }),
    getPrisma: () => ({ proxy: { count: async () => 0, findMany: async () => [] }, group: { create: async () => ({ id: 1 }), delete: async () => {} } }),
    createProfile: async (payload) => { payloads.push(payload); return { id: payloads.length, title: payload.title }; }
  };
  vm.createContext(ctx);
  vm.runInContext(`${chromium[0]}${extractFunction(IPC, 'batchGenerateProfiles')}\nthis.run = batchGenerateProfiles;`, ctx);
  return ctx.run({ count: 4, proxyMode: 'direct', prefix: 'P', os: 'Windows', ...input }).then(() => payloads);
}

// ---- Screen size ----

test('random screens are never below the desktop minimum, on every OS and display ratio', () => {
  for (const osName of ['Windows', 'macOS', 'Linux']) {
    for (const hostDpr of [1, 1.25, 1.5, 2]) {
      for (let i = 0; i < 120; i++) {
        const fp = generateFingerprint({ os: osName, hostDpr });
        assert.ok(Number(fp.resolutionW) >= MIN_DESKTOP_SCREEN.width && Number(fp.resolutionH) >= MIN_DESKTOP_SCREEN.height, `${osName} ${fp.resolutionW}x${fp.resolutionH}`);
      }
    }
  }
  // Phones keep their own screens.
  const m = generateMobileFingerprint();
  assert.ok(Number(m.resolutionW) < MIN_DESKTOP_SCREEN.width);
});

test('screen mode random (default) adds nothing to a generated profile', async () => {
  for (const input of [{}, { screenMode: 'random' }, { screenMode: 'nonsense' }]) {
    const payloads = await runBatch(input);
    assert.equal(payloads.length, 4);
    for (const p of payloads) assert.ok(Number(p.resolutionW) >= 1366);
  }
  assert.deepEqual({ ...batchOptions.batchFingerprintOverrides({}) }, {});
});

test('screen mode host gives every profile this computer\'s screen, stored as the editor stores a chosen size', async () => {
  const real = hostDisplay.hostScreenSize;
  hostDisplay.hostScreenSize = () => ({ width: 1728, height: 1117 });
  try {
    const payloads = await runBatch({ screenMode: 'host' });
    for (const p of payloads) assert.deepEqual([p.resolutionType, p.resolutionW, p.resolutionH], ['Custom', '1728', '1117']);
  } finally { hostDisplay.hostScreenSize = real; }
  // When this computer's screen cannot be read nothing is created, with a clear message.
  hostDisplay.hostScreenSize = () => null;
  try { await assert.rejects(runBatch({ screenMode: 'host' }), /screen size could not be read/); } finally { hostDisplay.hostScreenSize = real; }
});

test('screen mode fixed uses one size for all, validated', async () => {
  for (const screenSize of [{ width: 1600, height: 900 }, '1600x900']) {
    const payloads = await runBatch({ screenMode: 'fixed', screenSize });
    for (const p of payloads) assert.deepEqual([p.resolutionType, p.resolutionW, p.resolutionH], ['Custom', '1600', '900']);
  }
  for (const bad of [null, '', 'big', { width: 800, height: 600 }, { width: 1920, height: 100 }, { width: 9000, height: 1080 }, { width: 1920.5, height: 1080 }]) {
    await assert.rejects(runBatch({ screenMode: 'fixed', screenSize: bad }), /Screen size must be/, JSON.stringify(bad));
  }
  // Mobile profiles keep their phone screen whatever was chosen.
  const mobile = await runBatch({ screenMode: 'fixed', screenSize: '1600x900', deviceClass: 'mobile' });
  for (const p of mobile) assert.notEqual(p.resolutionW, '1600');
});

test('the launch window has a floor and never passes the reported screen', () => {
  const be = require('../src/main/browserEngine');
  for (const [w, h, screen] of [[600, 400, { availW: 1920, availH: 1032 }], [300, 200, null], [1920, 1080, { availW: 1920, availH: 1032 }], [640, 480, { availW: 640, availH: 432 }]]) {
    const win = be.launchWindowSize(w, h, screen);
    assert.ok(win.width >= Math.min(be.MIN_LAUNCH_WINDOW.width, screen ? screen.availW : Infinity), JSON.stringify([w, h, screen]));
    assert.ok(win.height >= Math.min(be.MIN_LAUNCH_WINDOW.height, screen ? screen.availH : Infinity));
    if (screen) { assert.ok(win.width <= screen.availW); assert.ok(win.height <= screen.availH); }
  }
});

// ---- Advanced options ----

test('Advanced options at their defaults change nothing', async () => {
  assert.deepEqual({ ...batchOptions.advancedFields({ languageType: 'Based on IP', timezoneType: 'Based on IP', webrtc: 'Forward', canvasNoise: 'default', webglImageNoise: 'default', audioContextNoise: 'default', clientRectsNoise: 'default', doNotTrack: 'Default', cpuCores: 'random', ramGb: 'random', hardwareAcceleration: 'Default' }) }, { webrtc: 'Forward' });
  assert.deepEqual({ ...batchOptions.advancedFields(undefined) }, {});
});

test('Advanced options are applied on top of every generated fingerprint', async () => {
  const payloads = await runBatch({
    advanced: {
      languageType: 'Custom', languageCustom: 'de-DE, de;q=0.9,en;q=0.8', timezoneType: 'Custom', timezoneCustom: 'Europe/Berlin', webrtc: 'Disabled',
      canvasNoise: 'on', webglImageNoise: 'off', audioContextNoise: 'off', clientRectsNoise: 'on', doNotTrack: 'Open',
      cpuCores: '8', ramGb: '16', hardwareAcceleration: 'Off'
    }
  });
  assert.equal(payloads.length, 4);
  for (const p of payloads) {
    assert.deepEqual([p.languageType, p.languageCustom], ['Custom', 'de-DE,de;q=0.9,en;q=0.8']);
    assert.deepEqual([p.timezoneType, p.timezoneCustom], ['Custom', 'Europe/Berlin']);
    assert.equal(p.webrtc, 'Disabled');
    assert.deepEqual([p.canvasNoise, p.webglImageNoise, p.audioContextNoise, p.clientRectsNoise], [true, false, false, true]);
    assert.equal(p.doNotTrack, 'Open');
    assert.deepEqual([p.cpuType, p.cpuCores, p.ramType, p.ramGb], ['Custom', '8', 'Custom', '16']);
    assert.equal(p.hardwareAcceleration, 'Off');
  }
  const real = await runBatch({ advanced: { timezoneType: 'Real' } });
  for (const p of real) assert.equal(p.timezoneType, 'Real');
});

test('Advanced options are validated against what the editor accepts', async () => {
  const bad = [
    [{ languageType: 'Custom', languageCustom: '' }, /language/i],
    [{ languageType: 'Custom', languageCustom: 'not a tag!' }, /language/i],
    [{ languageType: 'Fancy' }, /Website language/],
    [{ timezoneType: 'Custom', timezoneCustom: 'Mars/Olympus' }, /Time zone/],
    [{ timezoneType: 'Custom', timezoneCustom: '' }, /Time zone/],
    [{ webrtc: 'Proxy UDP' }, /WebRTC/],
    [{ canvasNoise: 'maybe' }, /canvasNoise/],
    [{ doNotTrack: '1' }, /Do Not Track/],
    [{ cpuCores: '3' }, /CPU cores/],
    [{ ramGb: '64' }, /Memory/],
    [{ hardwareAcceleration: 'Turbo' }, /Hardware acceleration/]
  ];
  for (const [advanced, re] of bad) await assert.rejects(runBatch({ advanced }), re, JSON.stringify(advanced));
});

// ---- Export of chosen profiles ----

function loadGatherExport(db, visibleIds) {
  const deps = {
    getPrisma: () => db, permissions, rbacPolicy,
    // The member's visibility scope: only these ids may be exported.
    scopedProfileWhere: async (base) => (visibleIds ? { AND: [base, { id: { in: visibleIds } }] } : base),
    getActiveMember: async () => null,
    PROFILE_ACCESS_SELECT: { accesses: { select: { memberId: true, level: true } } },
    readSetting: async (_k, d) => d, currentMemberCanRevealProxy: true, proxyRevealAllowed: () => true,
    assertCanRevealKind: async () => {}, firstAccount: () => ({ username: '', password: '', twoFa: '' }), proxyInVisiblePool: () => true,
    doNotTrackChoice: require('../src/main/doNotTrack').doNotTrackChoice,
    ...require('../src/main/engineRecord')
  };
  const src = [extractConst(IPC, 'EXPORT_COLUMNS'), extractFunction(IPC, 'gatherExport')].join('\n');
  const keys = Object.keys(deps);
  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${src}\nreturn gatherExport;`)(...keys.map((k) => deps[k]));
}

function seedProfiles() {
  const rows = [1, 2, 3, 4].map((n) => ({
    id: n, title: `exp-${n}`, dataDirName: `exp-${n}`, ownerMemberId: null, assignedMemberId: null, deletedAt: null, browserCore: 'Chromium',
    os: 'Windows', resolutionW: '1920', resolutionH: '1080', webrtc: 'Forward', cpuCores: '8', ramGb: '16', doNotTrack: 'Default',
    systemProxyBehavior: 'DIRECT', createdAt: new Date('2026-01-0' + n)
  }));
  return createFakePrisma({ profile: rows, member: [] });
}

function roundTrip(matrix, ext) {
  const XLSX = require('xlsx');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-export-'));
  try {
    const file = path.join(dir, `softglaze-profiles-export.${ext}`);
    XLSX.writeFile((() => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([matrix.headers, ...matrix.rows]), 'Profiles'); return wb; })(), file, { bookType: ext });
    return parseWorkbookFile(file, { minRows: 2 }); // as the import dialog reads a file
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('exporting chosen ids gives only those profiles, and the file imports back', async () => {
  const gather = loadGatherExport(seedProfiles());
  const all = await gather();
  assert.equal(all.count, 4);
  const chosen = await gather([2, 4]);
  assert.equal(chosen.count, 2);
  const t = chosen.headers.indexOf('Profile Title');
  assert.deepEqual(chosen.rows.map((r) => r[t]), ['exp-2', 'exp-4']);
  for (const ext of ['csv', 'xlsx']) {
    const parsed = roundTrip(chosen, ext);
    assert.deepEqual(parsed.errors, [], ext);
    assert.deepEqual(parsed.items.map((i) => i.title), ['exp-2', 'exp-4'], ext);
    assert.deepEqual(parsed.items.map((i) => `${i.resolutionW}x${i.resolutionH}`), ['1920x1080', '1920x1080']);
  }
});

test('an id the member cannot see is never exported', async () => {
  const gather = loadGatherExport(seedProfiles(), [1, 2]);
  const out = await gather([2, 3, 4]);
  assert.equal(out.count, 1);
  assert.equal(out.rows[0][out.headers.indexOf('Profile Title')], 'exp-2');
  assert.equal((await gather([3, 4])).count, 0);
});

test('the import dialog accepts a file with a single profile, so a one-profile export imports back', () => {
  assert.match(extractFunction(IPC, 'previewProfilesViaDialog'), /parseWorkbookFile\(filePath, \{ minRows: 2 \}\)/);
});

test('exportProfilesToFile validates the id list and keeps the export permission', () => {
  const body = extractFunction(IPC, 'exportProfilesToFile');
  assert.match(body, /await requirePermission\('profiles\.export'\);/);
  assert.match(body, /input\.ids\.length === 0 \|\| input\.ids\.length > 5000/);
  assert.match(body, /parseId\(v, 'profile id'\)/);
  assert.match(body, /gatherExport\(ids\)/);
});

test('the Profiles page has Import and Export in its toolbar and reuses the Batch import preview', () => {
  const page = read('src', 'renderer', 'pages', 'ProfilesPage.jsx');
  assert.match(page, /navigate\('\/batch-import', \{ state: \{ preview: result \} \}\)/);
  assert.match(page, /exportProfilesToFile\(ids \? \{ format: exportFormat, ids \} : \{ format: exportFormat \}\)/);
  assert.match(page, /templateCsv\(\)/);
  assert.match(read('src', 'renderer', 'pages', 'BatchImportPage.jsx'), /location\.state\.preview\.token/);
});

test('every locale has the new strings', () => {
  const dir = path.join(ROOT, 'src', 'renderer', 'i18n', 'locales');
  const header = ['import', 'export', 'importHint', 'importChoose', 'importTemplate', 'exportScope', 'exportSelected', 'exportAll', 'exportFormat', 'exportExcel', 'exportCsv', 'exportRun', 'exportDone', 'errImport', 'errExport'];
  const quick = ['screenSize', 'screenRandom', 'screenHost', 'screenFixed', 'screenHint_random', 'screenHint_host', 'screenHint_fixed', 'screenCustom', 'screenWidth', 'screenHeight', 'screenInvalid', 'screenMobile', 'advanced', 'advancedHint', 'advLanguageInvalid', 'advTimezoneInvalid'];
  const langs = fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory());
  assert.equal(langs.length, 18);
  for (const lang of langs) {
    const h = JSON.parse(fs.readFileSync(path.join(dir, lang, 'profiles.json'), 'utf8')).header;
    const q = JSON.parse(fs.readFileSync(path.join(dir, lang, 'cmpModalsC.json'), 'utf8')).quickGenerate;
    for (const k of header) assert.ok(h[k], `${lang} header.${k}`);
    for (const k of quick) assert.ok(q[k], `${lang} quickGenerate.${k}`);
    if (lang !== 'en') assert.notEqual(q.screenInvalid, JSON.parse(fs.readFileSync(path.join(dir, 'en', 'cmpModalsC.json'), 'utf8')).quickGenerate.screenInvalid, lang);
  }
});
