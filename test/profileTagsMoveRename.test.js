'use strict';
// Move to group, tag manager and colours, multi-tag filter, batch / import / export tags, inline rename.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const permissions = require('../src/main/permissions');
const rbacPolicy = require('../src/main/rbacPolicy');
const tags = require('../src/main/profileTags');
const batchOptions = require('../src/main/batchOptions');
const { generateFingerprint } = require('../src/main/fingerprintGenerator');
const { parseWorkbookFile } = require('../src/main/importParser');
const { createFakePrisma } = require('./helpers/fakePrisma');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const IPC = read('src', 'main', 'ipcHandlers.js');
const lib = () => import(pathToFileURL(path.join(ROOT, 'src', 'renderer', 'lib', 'profileTags.mjs')).href);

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
  assert.ok(m, name);
  return m[0];
}
function loadMain(names, deps, consts = []) {
  const src = [...consts.map((c) => extractConst(IPC, c)), ...names.map((n) => extractFunction(IPC, n))].join('\n');
  const keys = Object.keys(deps);
  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${src}\nreturn { ${names.join(', ')} };`)(...keys.map((k) => deps[k]));
}

// ---- the tag helpers ----

test('tags are cleaned, renamed and removed case-insensitively', () => {
  assert.deepEqual(tags.cleanTagList('VIP, vip ;  batch 1 ,, '), ['VIP', 'batch 1']);
  assert.deepEqual(tags.cleanTagList(['a'.repeat(60), 'b']), ['a'.repeat(40), 'b']);
  assert.equal(tags.cleanTagList(Array.from({ length: 30 }, (_, i) => `t${i}`)).length, 20);
  assert.deepEqual(tags.renameTagInList(['VIP', 'x'], 'vip', 'Gold'), ['Gold', 'x']);
  assert.deepEqual(tags.renameTagInList(['a', 'gold'], 'a', 'Gold'), ['Gold'], 'a tag that exists absorbs the renamed one');
  assert.equal(tags.renameTagInList(['x'], 'vip', 'Gold'), null);
  assert.deepEqual(tags.removeTagFromList(['VIP', 'x'], 'vip'), ['x']);
  assert.equal(tags.removeTagFromList(['x'], 'vip'), null);
});

test('an unknown tag gets the same default colour in main and in the window, a set colour wins', async () => {
  const l = await lib();
  assert.deepEqual([...l.TAG_PALETTE], [...tags.TAG_PALETTE]);
  for (const n of ['vip', 'VIP', 'batch 1', 'клиент', '日本']) assert.equal(l.defaultTagColor(n), tags.defaultTagColor(n));
  assert.equal(tags.defaultTagColor('VIP'), tags.defaultTagColor('vip'));
  assert.equal(tags.tagColor('vip', { vip: '#AABBCC' }), '#aabbcc');
  assert.equal(tags.tagColor('vip', { vip: 'red' }), tags.defaultTagColor('vip'));
  assert.equal(l.tagColorOf('vip', { vip: '#aabbcc' }), '#aabbcc');
  assert.ok(tags.isHexColor('#3b82f6') && !tags.isHexColor('3b82f6') && !tags.isHexColor('#fff'));
});

test('the multi-tag filter matches any or all, and old saved filters keep working', async () => {
  const l = await lib();
  assert.equal(l.matchesTagFilter(['a'], [], 'all'), true);
  assert.equal(l.matchesTagFilter(['A', 'b'], ['a', 'c'], 'any'), true);
  assert.equal(l.matchesTagFilter(['A', 'b'], ['a', 'c'], 'all'), false);
  assert.equal(l.matchesTagFilter(['A', 'b', 'c'], ['a', 'c'], 'all'), true);
  assert.equal(l.matchesTagFilter(undefined, ['a'], 'any'), false);
  assert.deepEqual(l.presetTags({ tag: 'vip' }), ['vip'], 'a filter saved with one tag');
  assert.deepEqual(l.presetTags({ tag: 'vip', tags: ['a', 'b'] }), ['a', 'b']);
  assert.deepEqual(l.presetTags({ tag: '' }), []);
  assert.deepEqual(l.visibleTagChips(['a', 'b', 'c', 'd'], 2), { shown: ['a', 'b'], more: 2, all: ['a', 'b', 'c', 'd'] });
  const page = read('src', 'renderer', 'pages', 'ProfilesPage.jsx');
  assert.match(page, /presetTags\(preset\)/);
  assert.match(page, /tag: filterTags\[0\] \|\| '', tags: filterTags, tagMode: filterTagMode/);
});

// ---- main: tag manager, move to group, rename ----

// Members: 1 owner sees everything; "me" (member 2) sees and edits profiles 1-3, sees 4 but only for use, and cannot see 5.
function world() {
  const db = createFakePrisma({
    profile: [
      { id: 1, title: 'one', dataDirName: 'one', groupId: null, deletedAt: null, tags: JSON.stringify(['VIP', 'x']) },
      { id: 2, title: 'two', dataDirName: 'two', groupId: null, deletedAt: null, tags: JSON.stringify(['vip']) },
      { id: 3, title: 'three', dataDirName: 'three', groupId: 7, deletedAt: null, tags: null },
      { id: 4, title: 'four', dataDirName: 'four', groupId: null, deletedAt: null, tags: JSON.stringify(['VIP']) },
      { id: 5, title: 'five', dataDirName: 'five', groupId: null, deletedAt: null, tags: JSON.stringify(['VIP']) }
    ],
    group: [{ id: 7, name: 'Seven', color: '#3b82f6', ownerMemberId: 2 }],
    member: []
  });
  const state = { visible: [1, 2, 3, 4], editable: [1, 2, 3], denied: new Set() };
  const settings = new Map();
  const log = [];
  const deps = {
    getPrisma: () => db, profileTags: tags,
    requireObject: (v) => v, requirePermission: async (a) => { if (state.denied.has(a)) throw new Error(`no ${a}`); },
    optionalString: (v) => { if (v == null) return null; const s = String(v).trim(); return s || null; },
    parseId: (v, label = 'id') => { const n = Number.parseInt(String(v), 10); if (!Number.isInteger(n) || n < 1) throw new Error(`${label} must be a positive integer.`); return n; },
    parseIdArray: (v) => { if (!Array.isArray(v) || !v.length) throw new TypeError('ids must be a non-empty array.'); return v.map(Number); },
    scopedProfileWhere: async (base) => ({ AND: [base, { id: { in: state.visible } }] }),
    partitionAccessibleProfileIds: async (ids, opts = {}) => {
      const ok = opts.requireEdit ? state.editable : state.visible;
      return { allowed: ids.filter((i) => ok.includes(i)), denied: ids.filter((i) => !ok.includes(i)) };
    },
    assertCanAccessProfile: async (id, opts = {}) => { if (!(opts.requireEdit ? state.editable : state.visible).includes(id)) throw new Error('You do not have access to this profile.'); },
    assertCanAccessGroup: async (id) => { if (id === 99) throw new Error('You do not have access to this group.'); },
    ownerStampId: () => 2,
    logActivity: async (_db, id, action, detail) => { log.push([id, action, detail]); },
    readSetting: async (k, d) => (settings.has(k) ? settings.get(k) : d),
    writeSetting: async (k, v) => { settings.set(k, JSON.parse(JSON.stringify(v))); }
  };
  const fns = loadMain(['tagSummary', 'retagProfiles', 'renameTag', 'recolorTag', 'deleteTag', 'renameProfile', 'assignProfilesToGroup'], deps);
  return { db, state, settings, log, ...fns };
}
const tagsOf = async (db, id) => JSON.parse((await db.profile.findUnique({ where: { id } })).tags || '[]');

test('the tag summary counts only the profiles this member can see, with colours', async () => {
  const w = world();
  w.settings.set('tagColors', { vip: '#112233' });
  const s = await w.tagSummary();
  assert.deepEqual(s.map((t) => [t.name, t.count, t.color]), [['VIP', 3, '#112233'], ['x', 1, tags.defaultTagColor('x')]]);
});

test('rename changes only the profiles the member can edit, counts the rest, and moves the colour', async () => {
  const w = world();
  w.settings.set('tagColors', { vip: '#112233' });
  const r = await w.renameTag({ from: 'vip', to: 'Gold' });
  assert.deepEqual([r.updated, r.skipped], [2, 1]); // 4 is visible but use-only
  assert.deepEqual(await tagsOf(w.db, 1), ['Gold', 'x']);
  assert.deepEqual(await tagsOf(w.db, 2), ['Gold']);
  assert.deepEqual(await tagsOf(w.db, 4), ['VIP'], 'a profile they may only use is left alone');
  assert.deepEqual(await tagsOf(w.db, 5), ['VIP'], 'a profile they cannot see is never touched');
  assert.equal(w.settings.get('tagColors').gold, '#112233');
  assert.ok(w.log.some((l) => l[0] === 1 && l[1] === 'tag'));
  await assert.rejects(w.renameTag({ from: 'vip', to: '  ' }), /required/);
  w.state.denied.add('profiles.edit');
  await assert.rejects(w.renameTag({ from: 'x', to: 'y' }), /no profiles\.edit/);
});

test('delete removes a tag from the editable profiles only; recolor validates the colour', async () => {
  const w = world();
  const d = await w.deleteTag({ name: 'VIP' });
  assert.deepEqual([d.updated, d.skipped], [2, 1]);
  assert.deepEqual(await tagsOf(w.db, 1), ['x']);
  assert.deepEqual(await tagsOf(w.db, 4), ['VIP']);
  assert.deepEqual(await tagsOf(w.db, 5), ['VIP']);
  assert.deepEqual(await w.recolorTag({ name: 'Gold', color: '#ABCDEF' }), { name: 'Gold', color: '#abcdef' });
  assert.equal(w.settings.get('tagColors').gold, '#abcdef');
  await assert.rejects(w.recolorTag({ name: 'Gold', color: 'blue' }), /colour must look like/);
  w.state.denied.add('profiles.edit');
  await assert.rejects(w.deleteTag({ name: 'x' }), /no profiles\.edit/);
  await assert.rejects(w.recolorTag({ name: 'x', color: '#000000' }), /no profiles\.edit/);
});

test('Move to group: existing group, no group, new group inline; only editable profiles; permission and group access', async () => {
  const w = world();
  let r = await w.assignProfilesToGroup({ ids: [1, 2, 4, 5], groupId: 7 });
  assert.deepEqual([r.moved, r.skipped], [2, 2]);
  assert.equal((await w.db.profile.findUnique({ where: { id: 1 } })).groupId, 7);
  assert.equal((await w.db.profile.findUnique({ where: { id: 4 } })).groupId, null, 'use-only profile not moved');
  assert.equal((await w.db.profile.findUnique({ where: { id: 5 } })).groupId, null, 'invisible profile not moved');
  r = await w.assignProfilesToGroup({ ids: [1, 3], groupId: null });
  assert.equal(r.moved, 2);
  assert.equal((await w.db.profile.findUnique({ where: { id: 3 } })).groupId, null);
  r = await w.assignProfilesToGroup({ ids: [1, 2], newGroupName: '  Fresh  ' });
  assert.equal(r.moved, 2);
  assert.equal(r.group.name, 'Fresh');
  const g = await w.db.group.findUnique({ where: { id: r.groupId } });
  assert.deepEqual([g.name, g.ownerMemberId], ['Fresh', 2]);
  assert.equal((await w.db.profile.findUnique({ where: { id: 2 } })).groupId, r.groupId);
  assert.ok(w.log.some((l) => l[1] === 'assign'));
  // Nothing editable: no empty group is made.
  const before = (await w.db.group.findMany()).length;
  r = await w.assignProfilesToGroup({ ids: [4, 5], newGroupName: 'Empty' });
  assert.deepEqual([r.moved, r.skipped], [0, 2]);
  assert.equal((await w.db.group.findMany()).length, before);
  await assert.rejects(w.assignProfilesToGroup({ ids: [1], groupId: 99 }), /Selected group does not exist|no access/);
  await assert.rejects(w.assignProfilesToGroup({ ids: [1], groupId: 7, newGroupName: 'x' }), /not both/);
  w.state.denied.add('profiles.edit');
  await assert.rejects(w.assignProfilesToGroup({ ids: [1], groupId: 7 }), /no profiles\.edit/);
});

test('inline rename validates like the editor and never touches the data folder', async () => {
  const w = world();
  assert.deepEqual(await w.renameProfile({ id: 1, title: '  Shop A  ' }), { id: 1, title: 'Shop A' });
  const row = await w.db.profile.findUnique({ where: { id: 1 } });
  assert.deepEqual([row.title, row.dataDirName], ['Shop A', 'one']);
  assert.ok(w.log.some((l) => l[0] === 1 && /renamed "one" to "Shop A"/.test(l[2])));
  await assert.rejects(w.renameProfile({ id: 1, title: '   ' }), /cannot be empty/);
  await assert.rejects(w.renameProfile({ id: 1, title: 'x'.repeat(121) }), /at most 120/);
  assert.equal((await w.renameProfile({ id: 1, title: 'x'.repeat(120) })).title.length, 120);
  await assert.rejects(w.renameProfile({ id: 4, title: 'nope' }), /do not have access/); // use-only
  await assert.rejects(w.renameProfile({ id: 5, title: 'nope' }), /do not have access/); // not visible
  await assert.rejects(w.renameProfile({ id: 'abc', title: 'a' }), /id must be a positive integer/);
  assert.equal((await w.db.profile.findUnique({ where: { id: 4 } })).title, 'four');
  // A name another profile has is fine, as in the editor.
  assert.equal((await w.renameProfile({ id: 2, title: 'Shop A' })).title, 'Shop A');
  w.state.denied.add('profiles.edit');
  await assert.rejects(w.renameProfile({ id: 2, title: 'z' }), /no profiles\.edit/);
});

test('the rename field saves only on Enter or the check button, never on blur', () => {
  const page = read('src', 'renderer', 'pages', 'ProfilesPage.jsx');
  const start = page.indexOf('{renamingId === p.id ? (');
  const block = page.slice(start, page.indexOf(')}', page.indexOf('renameError &&', start)));
  assert.match(block, /e\.key === 'Enter'[\s\S]*saveRename\(p\)/);
  assert.match(block, /e\.key === 'Escape'[\s\S]*cancelRename\(\)/);
  assert.doesNotMatch(block, /onBlur/);
  assert.match(page, /onDoubleClick=\{\(\) => \{ if \(!perm\.deny\('profiles\.edit'\)\) startRename\(p\); \}\}/);
  assert.match(page, /setProfiles\(before\);/, 'rolls back when main refuses');
  assert.match(IPC, /registerHandler\(CHANNELS\.PROFILE_RENAME, renameProfile\);/);
  assert.match(read('src', 'preload', 'preload.js'), /rename: \(id, title\) => invoke\(CHANNELS\.PROFILE_RENAME/);
});

// ---- batch, export and import ----

function runBatch(input) {
  const payloads = [];
  const chromium = /const CHROMIUM_PROXY_TYPES = [^\n]+\n/.exec(IPC);
  const ctx = {
    batchOptions, profileTags: tags, proxyGate: require('../src/main/proxyGate'), proxyScope: require('../src/main/proxyScope'),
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
  return ctx.run({ count: 3, proxyMode: 'direct', prefix: 'P', os: 'Windows', ...input }).then(() => payloads);
}

test('batch creation applies cleaned tags to every profile and adds none by default', async () => {
  for (const p of await runBatch({ tags: ' VIP, batch1 ;vip,  ' })) assert.deepEqual([...p.tags], ['VIP', 'batch1']);
  for (const p of await runBatch({ tags: ['a', 'A', 'b'] })) assert.deepEqual([...p.tags], ['a', 'b']);
  for (const p of await runBatch({})) assert.ok(!('tags' in p));
  for (const p of await runBatch({ tags: '   ' })) assert.ok(!('tags' in p));
});

function loadGatherExport(db) {
  const deps = {
    getPrisma: () => db, permissions, rbacPolicy, profileTags: tags,
    scopedProfileWhere: async (base) => base, getActiveMember: async () => null,
    PROFILE_ACCESS_SELECT: { accesses: { select: { memberId: true, level: true } } },
    readSetting: async (_k, d) => d, currentMemberCanRevealProxy: true, proxyRevealAllowed: () => true,
    assertCanRevealKind: async () => {}, firstAccount: () => ({ username: '', password: '', twoFa: '' }), proxyInVisiblePool: () => true,
    doNotTrackChoice: require('../src/main/doNotTrack').doNotTrackChoice,
    ...require('../src/main/engineRecord')
  };
  return loadMain(['gatherExport'], deps, ['EXPORT_COLUMNS']).gatherExport;
}

test('tags round-trip through export and import, and never become the group', () => {
  const rows = [
    { id: 1, title: 'tagged-1', dataDirName: 'tagged-1', deletedAt: null, tags: JSON.stringify(['VIP', 'batch 1']), systemProxyBehavior: 'DIRECT', createdAt: new Date('2026-01-01') },
    { id: 2, title: 'tagged-2', dataDirName: 'tagged-2', deletedAt: null, tags: JSON.stringify(['solo']), systemProxyBehavior: 'DIRECT', createdAt: new Date('2026-01-02') },
    { id: 3, title: 'plain-3', dataDirName: 'plain-3', deletedAt: null, tags: null, systemProxyBehavior: 'DIRECT', createdAt: new Date('2026-01-03') }
  ];
  const db = createFakePrisma({ profile: rows, member: [] });
  const gather = loadGatherExport(db);
  return gather().then((out) => {
    assert.ok(out.headers.includes('Profile Tags'));
    assert.deepEqual(out.rows.map((r) => r[out.headers.indexOf('Profile Tags')]), ['VIP, batch 1', 'solo', '']);
    const XLSX = require('xlsx');
    for (const ext of ['csv', 'xlsx']) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-tags-'));
      try {
        const file = path.join(dir, `x.${ext}`);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([out.headers, ...out.rows]), 'Profiles');
        XLSX.writeFile(wb, file, { bookType: ext });
        const parsed = parseWorkbookFile(file, { minRows: 2 });
        assert.deepEqual(parsed.errors, [], ext);
        assert.deepEqual(parsed.items.map((i) => i.tags), [['VIP', 'batch 1'], ['solo'], []], ext);
        assert.deepEqual(parsed.items.map((i) => i.group), ['', '', ''], `${ext}: the tags column is not read as a group`);
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
  });
});

test('the importer stores the tags it read, and the old "Tag" column still means a group', () => {
  assert.match(IPC, /\.\.\.\(Array\.isArray\(item\.tags\) && item\.tags\.length \? \{ tags: JSON\.stringify\(profileTags\.cleanTagList\(item\.tags\)\) \} : \{\}\),/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-tags-'));
  try {
    const file = path.join(dir, 'legacy.csv');
    fs.writeFileSync(file, 'Profile Title,Operating System,Tag\nshop-alpha,Windows,Team 1\nshop-bravo,Windows,Team 2\nshop-charlie,Windows,Team 1\n', 'utf8');
    const parsed = parseWorkbookFile(file);
    assert.deepEqual(parsed.items.map((i) => i.group), ['Team 1', 'Team 2', 'Team 1']);
    assert.deepEqual(parsed.items.map((i) => i.tags), [[], [], []]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('every locale has the new strings', () => {
  const dir = path.join(ROOT, 'src', 'renderer', 'i18n', 'locales');
  const need = {
    'profiles.json': {
      bulk: ['moveToGroup', 'moveToGroupTitle'],
      filters: ['tagsAny', 'tagsAll', 'tagsSelected', 'clearTags', 'matchMode'],
      moveGroup: ['ariaLabel', 'title', 'subtitle', 'selected', 'group', 'ungrouped', 'newGroup', 'newGroupName', 'newGroupPlaceholder', 'move', 'moved'],
      tagManager: ['ariaLabel', 'title', 'open', 'subtitle', 'empty', 'tag', 'profiles', 'colorFor', 'renameFor', 'rename', 'save', 'delete', 'confirmDelete', 'close', 'renamedDone', 'deletedDone'],
      row: ['renameAction', 'renameLabel', 'renameSave', 'renameCancel', 'renameEmpty', 'renameTooLong', 'renameError']
    },
    'cmpModalsC.json': { quickGenerate: ['tags', 'tagsHint', 'tagsPlaceholder'] }
  };
  const langs = fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory());
  assert.equal(langs.length, 18);
  const en = (f) => JSON.parse(fs.readFileSync(path.join(dir, 'en', f), 'utf8'));
  for (const lang of langs) {
    for (const [file, groups] of Object.entries(need)) {
      const j = JSON.parse(fs.readFileSync(path.join(dir, lang, file), 'utf8'));
      for (const [g, keys] of Object.entries(groups)) {
        for (const k of keys) {
          assert.ok(j[g][k], `${lang} ${g}.${k}`);
          if (lang !== 'en' && k === keys[keys.length - 1] && g !== 'row') assert.notEqual(j[g][k], en(file)[g][k], `${lang} ${g}.${k} is translated`);
        }
      }
    }
  }
});
