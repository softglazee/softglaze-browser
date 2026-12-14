'use strict';
// Stacked windows, the profile switcher, window arrangement and the switcher shortcut.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const wl = require('../src/main/windowLayout');
const windowControl = require('../src/main/windowControl');
const profileTags = require('../src/main/profileTags');
const batchOptions = require('../src/main/batchOptions');
const { generateFingerprint } = require('../src/main/fingerprintGenerator');
const { createFakePrisma } = require('./helpers/fakePrisma');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const IPC = read('src', 'main', 'ipcHandlers.js');
const capture = () => import(pathToFileURL(path.join(ROOT, 'src', 'renderer', 'lib', 'shortcutCapture.mjs')).href);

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
function loadMain(names, deps) {
  const src = names.map((n) => extractFunction(IPC, n)).join('\n');
  const keys = Object.keys(deps);
  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${src}\nreturn { ${names.join(', ')} };`)(...keys.map((k) => deps[k]));
}

// ---- window mode resolution ----

test('window mode: a profile follows Settings, or always / never stacks', () => {
  for (const [global, mode, want] of [
    [false, undefined, false], [true, undefined, true], [false, 'auto', false], [true, 'auto', true],
    [false, 'stacked', true], [true, 'stacked', true], [false, 'free', false], [true, 'free', false],
    [true, 'garbage', true], [false, null, false]
  ]) {
    assert.equal(wl.resolveWindowMode(global, mode === undefined ? {} : { windowMode: mode }), want, `${global}/${mode}`);
  }
  assert.equal(wl.resolveWindowMode(true, null), true);
  assert.equal(wl.resolveWindowMode(undefined, undefined), false);
  assert.equal(wl.normalizeWindowMode('stacked'), 'stacked');
  assert.equal(wl.normalizeWindowMode('x'), 'auto');
});

test('the launch resolves the window mode from Settings and the profile, and the deck rect goes to Chrome as flags', () => {
  assert.match(IPC, /browserSettings\.windowStacked = windowLayout\.resolveWindowMode\(Boolean\(globalSettings\.windows && globalSettings\.windows\.stacked\), perProfileBrowser\);/);
  const be = read('src', 'main', 'browserEngine.js');
  assert.match(be, /browserSettings\.windowStacked === true && !headless/);
  assert.match(be, /--window-position=\$\{stackedWin\.x\},\$\{stackedWin\.y\}/);
  assert.match(be, /windowLayout\.stackedRect\(workArea, reported\)/);
  // a Settings default of off changes nothing: no flag unless stacked
  assert.match(be, /\.\.\.\(stackedWin \? \[`--window-position/);
  assert.equal(JSON.parse(read('src', 'renderer', 'i18n', 'locales', 'en', 'settingsExtra.json')).windows.stackedTitle, 'Stacked windows');
});

test('global default is off', () => {
  const m = /windows: \{\s*stacked: false,\s*taskbarGroup: false,[^\n]*\n\s*groupStacked: true,[\s\S]*?switcher: \{ enabled: true, shortcut: 'CommandOrControl\+Shift\+Space', onlyActive: false \}/.exec(IPC);
  assert.ok(m, 'defaults');
});

// ---- taskbar: stacked windows share one button ----

test('stacked windows join the one taskbar button by default; taskbarGroup groups every window', () => {
  const { groupsInTaskbar } = require('../src/main/windowLayout');
  // the defaults a user who never opened Settings > Windows has
  assert.equal(groupsInTaskbar({ stacked: false, taskbarGroup: false, groupStacked: true }, true), true);
  assert.equal(groupsInTaskbar({ stacked: false, taskbarGroup: false, groupStacked: true }, false), false);
  // settings saved before groupStacked existed (key missing): stacked still groups
  assert.equal(groupsInTaskbar({ stacked: false, taskbarGroup: false }, true), true);
  assert.equal(groupsInTaskbar(undefined, true), true);
  // turned off: a button per profile again
  assert.equal(groupsInTaskbar({ taskbarGroup: false, groupStacked: false }, true), false);
  // every window, stacked or not
  assert.equal(groupsInTaskbar({ taskbarGroup: true, groupStacked: false }, false), true);
  assert.equal(groupsInTaskbar({ taskbarGroup: true }, true), true);
});

test('both launch paths tell the taskbar step whether the window opened stacked', () => {
  assert.match(IPC, /function groupInTaskbar\(globalSettings, pid, stacked\)[\s\S]{0,200}windowLayout\.groupsInTaskbar\(globalSettings\.windows, stacked\)/);
  assert.match(IPC, /groupInTaskbar\(globalSettings, opened\.pid, opened\.stacked === true\)/);
  assert.match(IPC, /groupInTaskbar\(globalSettings, \(firefoxEngine[^\n]*\.pid, ffStacked\)/);
  const SET = read('src', 'renderer', 'pages', 'SettingsPage.jsx');
  assert.match(SET, /apply\(\{ windows: \{ groupStacked: v \} \}\)/);
  assert.doesNotMatch(SET, /SwitchRow experimental title=\{tx\('windows\.taskbarTitle'\)\}/);
});

// ---- batch ----

function runBatch(input) {
  const payloads = [];
  const chromium = /const CHROMIUM_PROXY_TYPES = [^\n]+\n/.exec(IPC);
  const ctx = {
    batchOptions, profileTags, proxyGate: require('../src/main/proxyGate'), proxyScope: require('../src/main/proxyScope'),
    requireObject: (v) => v, requirePermission: async () => {},
    optionalString: (v) => { if (v == null) return null; const s = String(v).trim(); return s || null; },
    parseId: (v) => Number(v), normCountryCode: (v) => v, scopedProxyWhere: async (w) => w, assertCanAccessGroup: async () => {},
    ownerStampId: () => null, shuffleInPlace: (a) => a, normalizeStartupUrls: () => '', CHROME_VERSIONS: ['131'],
    generateFingerprint, fingerprintSignature: () => String(Math.random()), persistProxyHealth: async () => {},
    testProxyConnectivity: async () => ({ success: true }),
    getPrisma: () => ({ proxy: { count: async () => 0, findMany: async () => [] }, group: { create: async () => ({ id: 1 }), delete: async () => {} } }),
    createProfile: async (payload) => { payloads.push(payload); return { id: payloads.length, title: payload.title }; }
  };
  vm.createContext(ctx);
  vm.runInContext(`${chromium[0]}${extractFunction(IPC, 'batchGenerateProfiles')}\nthis.run = batchGenerateProfiles;`, ctx);
  return ctx.run({ count: 2, proxyMode: 'direct', prefix: 'P', os: 'Windows', ...input }).then(() => payloads);
}

test('batch creation sets the per-profile window mode only when asked, and keeps the engine choice', async () => {
  for (const p of await runBatch({})) assert.ok(!('browserSettings' in p));
  for (const p of await runBatch({ windowMode: 'auto' })) assert.ok(!('browserSettings' in p));
  for (const p of await runBatch({ windowMode: 'bogus' })) assert.ok(!('browserSettings' in p));
  for (const p of await runBatch({ windowMode: 'stacked' })) assert.equal(JSON.stringify(p.browserSettings), '{"windowMode":"stacked"}');
  for (const p of await runBatch({ windowMode: 'stacked', browser: 'chrome' })) assert.equal(JSON.stringify(p.browserSettings), '{"engineMode":"chrome","windowMode":"stacked"}');
  for (const p of await runBatch({ windowMode: 'stacked', browser: 'firefox' })) assert.equal(p.browserSettings.windowMode, 'stacked');
  assert.match(read('src', 'renderer', 'components', 'QuickGenerateModal.jsx'), /windowMode: stackedWindows \? 'stacked' : 'auto'/);
});

// ---- rectangles ----

const WA = { x: 0, y: 0, width: 1920, height: 1032 };
const inside = (r, wa) => r.x >= wa.x && r.y >= wa.y && r.x + r.width <= wa.x + wa.width && r.y + r.height <= wa.y + wa.height;

test('the stacked rectangle is centred, the same for every profile, and never past the reported screen', () => {
  const a = wl.stackedRect(WA, null);
  assert.deepEqual(a, wl.stackedRect(WA, { availW: 1920, availH: 1032 }), 'a big reported screen changes nothing');
  assert.deepEqual(a, wl.stackedRect(WA, { availW: 2560, availH: 1392 }));
  assert.ok(inside(a, WA));
  assert.equal(a.x, Math.round((1920 - a.width) / 2));
  assert.equal(a.y, Math.round((1032 - a.height) / 2));
  assert.ok(a.width <= wl.MAX_DECK.width && a.height <= wl.MAX_DECK.height);
  // A profile that reports a small screen gets a window inside it (the fingerprint stays coherent).
  const small = wl.stackedRect(WA, { availW: 1366, availH: 720 });
  assert.ok(small.width <= 1366 && small.height <= 720);
  assert.ok(inside(small, WA));
  // A small work area still gives a window that fits it.
  const tiny = wl.stackedRect({ x: 100, y: 50, width: 900, height: 600 }, null);
  assert.ok(inside(tiny, { x: 100, y: 50, width: 900, height: 600 }));
  // A second display with an offset origin.
  const second = wl.stackedRect({ x: 1920, y: 0, width: 2560, height: 1392 }, null);
  assert.ok(inside(second, { x: 1920, y: 0, width: 2560, height: 1392 }));
  assert.ok(second.x > 1920);
});

test('arrange: stack puts every window on one rectangle', () => {
  const r = wl.arrangeRects('stack', 5, WA);
  assert.equal(r.length, 5);
  for (const x of r) assert.deepEqual(x, r[0]);
  assert.ok(inside(r[0], WA));
  assert.deepEqual(wl.arrangeRects('stack', 0, WA), []);
});

test('arrange: cascade steps each window right and down, wraps, and stays inside', () => {
  const r = wl.arrangeRects('cascade', 30, WA);
  assert.equal(r.length, 30);
  assert.deepEqual([r[1].x - r[0].x, r[1].y - r[0].y], [wl.CASCADE_STEP, wl.CASCADE_STEP]);
  for (const x of r) assert.ok(inside(x, WA), JSON.stringify(x));
  const keys = new Set(r.map((x) => `${x.x},${x.y}`));
  assert.ok(keys.size < 30, 'the cascade starts again at the corner when the next step would leave the area');
  assert.deepEqual(r[0], { x: 0, y: 0, width: r[0].width, height: r[0].height });
});

test('arrange: tile covers the work area with no overlap, for 1 to 50 windows', () => {
  for (let n = 1; n <= 50; n += 1) {
    const r = wl.arrangeRects('tile', n, WA);
    assert.equal(r.length, n);
    for (const x of r) { assert.ok(inside(x, WA), `${n}: ${JSON.stringify(x)}`); assert.ok(x.width > 0 && x.height > 0); }
    for (let i = 0; i < n; i += 1) for (let j = i + 1; j < n; j += 1) {
      const a = r[i]; const b = r[j];
      const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
      assert.ok(!overlap, `${n}: ${i} overlaps ${j}`);
    }
    // Nothing is left unused: cells fill the rows they are in (the last row may be shorter).
    const rows = new Set(r.map((x) => x.y)).size;
    const cols = new Set(r.map((x) => x.x)).size;
    assert.ok(rows * cols >= n && (rows - 1) * cols < n, `${n}: ${rows}x${cols}`);
  }
  assert.deepEqual(wl.arrangeRects('tile', 1, WA), [{ x: 0, y: 0, width: 1920, height: 1032 }]);
  assert.equal(wl.arrangeRects('tile', 4, WA).length, 4);
});

// ---- the shortcut ----

test('shortcut validation accepts real combinations and refuses the rest, with a reason', () => {
  const ok = (s) => wl.normalizeShortcut(s);
  assert.deepEqual(ok('CommandOrControl+Shift+Space'), { ok: true, accelerator: 'CommandOrControl+Shift+Space' });
  assert.deepEqual(ok('ctrl+shift+space'), { ok: true, accelerator: 'Ctrl+Shift+Space' });
  assert.deepEqual(ok('Shift+Ctrl+k'), { ok: true, accelerator: 'Ctrl+Shift+K' });
  assert.deepEqual(ok('Alt+F5'), { ok: true, accelerator: 'Alt+F5' });
  assert.deepEqual(ok('Cmd+Alt+/'), { ok: true, accelerator: 'Command+Alt+/' });
  assert.deepEqual(ok('Ctrl++'), { ok: true, accelerator: 'Ctrl+Plus' });
  for (const [s, reason] of [['', 'empty'], ['   ', 'empty'], ['Shift+A', 'noModifier'], ['A', 'noModifier'], ['F5', 'noModifier'], ['Ctrl+Shift', 'noKey'],
    ['Ctrl+A+B', 'format'], ['Ctrl+Banana', 'format'], ['Ctrl+', 'format'], ['Alt+Tab', 'reserved'], ['Ctrl+Alt+Delete', 'reserved'], ['Super+L', 'reserved'], ['Ctrl+F25', 'format']]) {
    const r = ok(s);
    assert.equal(r.ok, false, s);
    assert.equal(r.reason, reason, s);
  }
  assert.equal(wl.DEFAULT_SHORTCUT, 'CommandOrControl+Shift+Space');
});

test('saved switcher settings are checked and fall back to the defaults', () => {
  assert.deepEqual(wl.switcherSettings(undefined), { enabled: true, shortcut: wl.DEFAULT_SHORTCUT, onlyActive: false });
  assert.deepEqual(wl.switcherSettings({ enabled: false, shortcut: 'ctrl+alt+j', onlyActive: true }), { enabled: false, shortcut: 'Ctrl+Alt+J', onlyActive: true });
  assert.equal(wl.switcherSettings({ shortcut: 'Alt+Tab' }).shortcut, wl.DEFAULT_SHORTCUT);
  assert.equal(wl.switcherSettings({ shortcut: 42 }).shortcut, wl.DEFAULT_SHORTCUT);
  assert.equal(wl.switcherSettings({ enabled: 'no' }).enabled, true);
});

test('the shortcut field spells a key press the way Electron does', async () => {
  const c = await capture();
  const ev = (code, mods = {}) => ({ code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
  assert.equal(c.acceleratorFromEvent(ev('Space', { ctrlKey: true, shiftKey: true })), 'Ctrl+Shift+Space');
  assert.equal(c.acceleratorFromEvent(ev('KeyK', { ctrlKey: true, altKey: true })), 'Ctrl+Alt+K');
  assert.equal(c.acceleratorFromEvent(ev('Digit5', { metaKey: true }), { mac: true }), 'Command+5');
  assert.equal(c.acceleratorFromEvent(ev('F12', { altKey: true })), 'Alt+F12');
  assert.equal(c.acceleratorFromEvent(ev('ArrowUp', { ctrlKey: true })), 'Ctrl+Up');
  assert.equal(c.acceleratorFromEvent(ev('ShiftLeft', { shiftKey: true })), null, 'modifiers alone');
  assert.equal(c.acceleratorFromEvent(ev('ControlLeft', { ctrlKey: true })), null);
  assert.equal(c.shortcutLabel('CommandOrControl+Shift+Space', { mac: true }), 'Cmd + Shift + Space');
  assert.equal(c.shortcutLabel('CommandOrControl+Shift+Space', { mac: false }), 'Ctrl + Shift + Space');
  // Every combination the field produces is one main accepts (or refuses for a real reason).
  for (const code of ['KeyA', 'Digit1', 'Space', 'Tab', 'Enter', 'F1', 'F24', 'Backquote', 'Slash']) {
    assert.equal(wl.normalizeShortcut(c.acceleratorFromEvent(ev(code, { ctrlKey: true }))).ok, true, code);
  }
});

// ---- the switcher's rows ----

const PROFILES = [
  { id: 2, title: 'Shop 10', tags: JSON.stringify(['VIP', 'eu']), browserCore: 'Chromium', browserSettingsJson: JSON.stringify({ windowMode: 'stacked' }), group: { name: 'Etsy' }, proxy: { host: '1.2.3.4', lastCountry: 'DE' } },
  { id: 1, title: 'Shop 2', tags: null, browserCore: 'Firefox', browserSettingsJson: null, group: null, proxy: null },
  { id: 3, title: 'Not running', tags: null, browserCore: 'Chromium', browserSettingsJson: null, group: null, proxy: null }
];
const SESSIONS = [{ sessionId: '2', profileName: 'Shop 10' }, { sessionId: '1', profileName: 'Shop 2' }, { sessionId: '99', profileName: 'ghost' }];

test('the switcher lists running profiles with group, tag chips, country and engine, sorted by name', () => {
  const rows = wl.shapeSwitcherRows(SESSIONS, PROFILES, { colors: { vip: '#112233' }, tagColor: profileTags.tagColor, globalStacked: false });
  assert.deepEqual(rows.map((r) => r.id), [1, 2], 'only running profiles with a database row; "Shop 2" before "Shop 10"');
  const shop10 = rows[1];
  assert.deepEqual([shop10.name, shop10.group, shop10.country, shop10.engine, shop10.stacked], ['Shop 10', 'Etsy', 'DE', 'chromium', true]);
  assert.deepEqual(shop10.tags, [{ name: 'VIP', color: '#112233' }, { name: 'eu', color: profileTags.defaultTagColor('eu') }]);
  assert.deepEqual([rows[0].engine, rows[0].group, rows[0].tags, rows[0].stacked], ['firefox', '', [], false]);
  assert.equal(wl.shapeSwitcherRows(SESSIONS, PROFILES, { globalStacked: true })[0].stacked, true, 'follows Settings when the profile has no choice');
  assert.deepEqual(wl.shapeSwitcherRows([], PROFILES), []);
});

test('the switcher search needs every word in the name, group, a tag, the country or the proxy', () => {
  const rows = wl.shapeSwitcherRows(SESSIONS, PROFILES, { tagColor: profileTags.tagColor });
  const names = (q) => wl.filterSwitcherRows(rows, q).map((r) => r.name);
  assert.deepEqual(names(''), ['Shop 2', 'Shop 10']);
  assert.deepEqual(names('shop'), ['Shop 2', 'Shop 10']);
  assert.deepEqual(names('etsy'), ['Shop 10']);
  assert.deepEqual(names('vip de'), ['Shop 10']);
  assert.deepEqual(names('1.2.3'), ['Shop 10']);
  assert.deepEqual(names('vip nothing'), []);
});

// ---- bulk window mode and the switcher's commands in main ----

function world() {
  const db = createFakePrisma({
    profile: [
      { id: 1, title: 'a', browserSettingsJson: null },
      { id: 2, title: 'b', browserSettingsJson: JSON.stringify({ engineMode: 'chrome', windowMode: 'stacked' }) },
      { id: 3, title: 'c', browserSettingsJson: JSON.stringify({ windowMode: 'free' }) },
      { id: 4, title: 'use-only', browserSettingsJson: null }
    ],
    member: []
  });
  const state = { editable: [1, 2, 3], denied: new Set() };
  const log = [];
  const deps = {
    getPrisma: () => db, windowLayout: wl,
    requireObject: (v) => v, requirePermission: async (a) => { if (state.denied.has(a)) throw new Error(`no ${a}`); },
    parseIdArray: (v) => { if (!Array.isArray(v) || !v.length) throw new TypeError('ids must be a non-empty array.'); return v.map(Number); },
    partitionAccessibleProfileIds: async (ids) => ({ allowed: ids.filter((i) => state.editable.includes(i)), denied: ids.filter((i) => !state.editable.includes(i)) }),
    logActivity: async (_d, id, action, detail) => { log.push([id, action, detail]); }
  };
  return { db, state, log, ...loadMain(['setProfilesWindowMode'], deps) };
}
const perOf = async (db, id) => JSON.parse((await db.profile.findUnique({ where: { id } })).browserSettingsJson || 'null');

test('bulk window mode: writes windowMode into the profile settings, keeps the rest, and respects edit access', async () => {
  const w = world();
  let r = await w.setProfilesWindowMode({ ids: [1, 2, 4], mode: 'stacked' });
  assert.deepEqual([r.updated, r.skipped], [1, 1]); // 2 already stacked; 4 not editable
  assert.deepEqual(await perOf(w.db, 1), { windowMode: 'stacked' });
  assert.deepEqual(await perOf(w.db, 4), null, 'a profile they may only use is not touched');
  r = await w.setProfilesWindowMode({ ids: [2, 3], mode: 'auto' });
  assert.equal(r.updated, 2);
  assert.deepEqual(await perOf(w.db, 2), { engineMode: 'chrome' }, 'other settings stay, windowMode goes');
  assert.equal((await w.db.profile.findUnique({ where: { id: 3 } })).browserSettingsJson, null, 'nothing left, so no JSON');
  r = await w.setProfilesWindowMode({ ids: [1], mode: 'free' });
  assert.deepEqual(await perOf(w.db, 1), { windowMode: 'free' });
  assert.ok(w.log.some((l) => l[0] === 1 && /window mode: free/.test(l[2])));
  await assert.rejects(w.setProfilesWindowMode({ ids: [1], mode: 'sideways' }), /auto, stacked or free/);
  await assert.rejects(w.setProfilesWindowMode({ ids: [], mode: 'auto' }), /ids/);
  w.state.denied.add('profiles.edit');
  await assert.rejects(w.setProfilesWindowMode({ ids: [1], mode: 'auto' }), /no profiles\.edit/);
});

function configureWorld({ registerOk = true } = {}) {
  const store = { globalSettings: { windows: { switcher: { enabled: true, shortcut: 'CommandOrControl+Shift+Space', onlyActive: false } } } };
  const applied = [];
  const switcherHost = {
    apply: (s) => { applied.push(JSON.stringify(s)); const ok = registerOk || s.shortcut === 'CommandOrControl+Shift+Space'; return { registered: s.enabled !== false && ok, error: ok ? null : 'inUse' }; },
    state: () => ({ registered: true, error: null })
  };
  const deps = {
    windowLayout: wl, switcherHost, process,
    requireObject: (v) => v, requirePermission: async () => {},
    getGlobalSettings: async () => JSON.parse(JSON.stringify(store.globalSettings)),
    writeSetting: async (_k, v) => { store.globalSettings = JSON.parse(JSON.stringify(v)); },
    deepMergeSettings: (b, p) => ({ ...b, windows: { ...b.windows, switcher: { ...b.windows.switcher, ...p.windows.switcher } } })
  };
  return { store, applied, ...loadMain(['switcherSettingsNow', 'switcherState', 'switcherConfigure'], deps) };
}

test('switcher settings persist, and a refused shortcut is never saved', async () => {
  const w = configureWorld();
  let r = await w.switcherConfigure({ shortcut: 'ctrl+alt+j', onlyActive: true });
  assert.equal(r.ok, true);
  assert.deepEqual(w.store.globalSettings.windows.switcher, { enabled: true, shortcut: 'Ctrl+Alt+J', onlyActive: true });
  assert.equal(r.shortcut, 'Ctrl+Alt+J');
  r = await w.switcherConfigure({ shortcut: 'Shift+A' });
  assert.deepEqual([r.ok, r.reason], [false, 'noModifier']);
  assert.equal(w.store.globalSettings.windows.switcher.shortcut, 'Ctrl+Alt+J', 'unchanged');
  r = await w.switcherConfigure({ enabled: false });
  assert.equal(r.ok, true);
  assert.equal(w.store.globalSettings.windows.switcher.enabled, false);
});

test('a shortcut the system refuses to register keeps the previous one working and is not saved', async () => {
  const w = configureWorld({ registerOk: false });
  const r = await w.switcherConfigure({ shortcut: 'Ctrl+Alt+J' });
  assert.deepEqual([r.ok, r.reason], [false, 'inUse']);
  assert.equal(w.store.globalSettings.windows.switcher.shortcut, 'CommandOrControl+Shift+Space');
  assert.ok(w.applied.length >= 2, 'the old shortcut was put back');
  assert.match(w.applied[w.applied.length - 1], /CommandOrControl\+Shift\+Space/);
});

// ---- the window helper ----

test('the Windows helper script names the operations and skips bad process ids', () => {
  const s = windowControl.buildScript([
    { pid: 111, action: 'focus' }, { pid: 222, action: 'minimize' },
    { pid: 333, action: 'move', rect: { x: 10.4, y: -5, width: 800.6, height: 600 } },
    { pid: 444, action: 'group' }, { pid: 'x', action: 'focus' }, { pid: -1, action: 'focus' }, { pid: 555, action: 'move', rect: { x: 'a' } }
  ], { waitMs: 1000 });
  assert.match(s, /Get-SgHandle 111/);
  assert.match(s, /SetForegroundWindow/);
  assert.match(s, /ShowWindow\(\$h, 6\)/);
  assert.match(s, /SetWindowPos\(\$h, \[IntPtr\]::Zero, 10, -5, 801, 600, 20\)/);
  assert.match(s, /SetAppId\(\$h, 'SoftGlaze\.Profiles'\)/);
  assert.match(s, /SetProcessDPIAware/);
  assert.doesNotMatch(s, /Get-SgHandle (x|-1)\b/);
  const noMove555 = s.split('Get-SgHandle 555')[1] || '';
  assert.doesNotMatch(noMove555.split('Get-SgHandle')[0], /SetWindowPos/);
  assert.doesNotMatch(windowControl.buildScript([{ pid: 1, action: 'focus' }]), /SgProp/, 'the property code is only added for grouping');
  assert.match(s, /SgProp/);
  return windowControl.run([]).then((r) => assert.ok(r.ok || r.unsupported));
});

// ---- wiring ----

test('main registers the global shortcut, destroys the hidden switcher with the main window, and the preload exposes it', () => {
  const main = read('src', 'main', 'main.js');
  assert.match(main, /globalShortcut\.register\(settings\.shortcut, toggleSwitcher\)/);
  assert.match(main, /app\.on\('will-quit', \(\) => \{ try \{ globalShortcut\.unregisterAll\(\)/);
  assert.match(main, /if \(switcherWindow && !switcherWindow\.isDestroyed\(\)\) switcherWindow\.destroy\(\);/);
  assert.match(main, /alwaysOnTop: true/);
  assert.match(main, /#\/switcher/);
  assert.match(main, /ipc\.startSwitcher\(\)/);
  assert.match(read('src', 'renderer', 'main.jsx'), /\^#\\\/switcher/);
  for (const k of ['list', 'focus', 'arrange', 'toggle', 'hide', 'state', 'configure', 'onShown']) assert.match(read('src', 'preload', 'preload.js'), new RegExp(`\\b${k}: `), k);
  // the shown event comes from ipcHandlers so the channel is defined in one place
  assert.match(IPC, /webContents\.send\(CHANNELS\.SWITCHER_SHOWN\)/);
});

test('focus and arrange act only on profiles the member can see, and Firefox goes through the Windows helper', () => {
  const focus = extractFunction(IPC, 'switcherFocus');
  assert.match(focus, /await assertCanAccessProfile\(id\);/);
  assert.match(focus, /await focusSession\(String\(id\)\)/);
  assert.match(focus, /windowControl\.run\(ops\)/);
  assert.match(focus, /if \(!windowLayout\.resolveWindowMode\(global, per\)\) continue;/);
  const arr = extractFunction(IPC, 'switcherArrange');
  assert.match(arr, /await requirePermission\('profiles\.launch'\);/);
  assert.match(arr, /visibleRunningSessions\(\)/);
  assert.match(extractFunction(IPC, 'visibleRunningSessions'), /listSessionsForViewer\(\)/);
});

test('every locale has the new strings', () => {
  const dir = path.join(ROOT, 'src', 'renderer', 'i18n', 'locales');
  const need = {
    'profiles.json': {
      bulk: ['windowMode', 'windowModeTitle'],
      windowMode: ['ariaLabel', 'title', 'subtitle', 'where', 'auto', 'stacked', 'free', 'help', 'apply', 'applied', 'arrangeNow', 'arrangeHelp', 'close'],
      general: ['windowMode', 'windowModeHelp', 'windowModeFirefox'],
      switcher: ['title', 'open', 'openTitle', 'searchPlaceholder', 'count', 'empty', 'emptySearch', 'locked', 'arrange', 'stack', 'cascade', 'tile', 'onlyActive', 'arrangeDone', 'arrangeSome', 'focusFailed']
    },
    'settingsExtra.json': { windows: ['stackedTitle', 'stackedDesc', 'taskbarTitle', 'taskbarDesc', 'switcherTitle', 'switcherDesc', 'shortcutLabel', 'shortcutHint', 'shortcutPress', 'shortcutReset', 'shortcutActive', 'shortcutOff', 'errEmpty', 'errFormat', 'errNoModifier', 'errNoKey', 'errReserved', 'errInUse', 'onlyActiveTitle', 'onlyActiveDesc'] },
    'cmpModalsC.json': { quickGenerate: ['stackedWindows', 'stackedWindowsHint'] }
  };
  const langs = fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory());
  assert.equal(langs.length, 18);
  const en = (f) => JSON.parse(fs.readFileSync(path.join(dir, 'en', f), 'utf8'));
  for (const lang of langs) {
    for (const [file, groups] of Object.entries(need)) {
      const j = JSON.parse(fs.readFileSync(path.join(dir, lang, file), 'utf8'));
      for (const [g, keys] of Object.entries(groups)) {
        for (const k of keys) {
          assert.ok(j[g][k], `${lang} ${file} ${g}.${k}`);
          if (lang !== 'en' && k === keys[keys.length - 1] && g !== 'general') assert.notEqual(j[g][k], en(file)[g][k], `${lang} ${g}.${k} is translated`);
        }
      }
    }
  }
  // the settings page maps each refusal reason to a message
  for (const reason of ['Empty', 'Format', 'NoModifier', 'NoKey', 'Reserved']) assert.ok(en('settingsExtra.json').windows[`err${reason}`], reason);
});
