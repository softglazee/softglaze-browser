'use strict';
// Team Hub wiring: the feature gate, the one request channel, no access for SoftGlaze AI or the Developer
// API, every screen string in all 18 languages, and the pure helpers the screens use.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const LOCALES = path.join(ROOT, 'src', 'renderer', 'i18n', 'locales');
const CODES = ['en', 'es', 'ar', 'de', 'fr', 'id', 'pt-BR', 'ru', 'tr', 'ur', 'vi', 'zh-Hans', 'zh-Hant', 'ja', 'th', 'uk', 'hi', 'pl'];
const leaves = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? leaves(v, `${p}${k}.`) : [`${p}${k}`]));

test('the Team Hub request channel is behind the Team Hub feature switch', () => {
  const gate = require('../src/main/featureGate');
  assert.equal(gate.featureForChannel('team:call'), 'team');
  const off = { role: 'OPERATOR', permissionsJson: JSON.stringify({ features: { team: false } }) };
  assert.equal(gate.refusalFor('team:call', off).code, 'FEATURE_OFF');
  assert.equal(gate.refusalFor('team:call', { role: 'OPERATOR' }), null);
  assert.equal(gate.refusalFor('team:call', null), null);
});

test('one request channel and one event channel, listed the same in main and preload', () => {
  const main = read('src', 'main', 'ipcHandlers.js');
  const pre = read('src', 'preload', 'preload.js');
  for (const s of [main, pre]) { assert.match(s, /TEAM_CALL: 'team:call'/); assert.match(s, /TEAM_EVENT: 'team:event'/); }
  assert.match(main, /registerHandler\(CHANNELS\.TEAM_CALL, teamHub\.call\)/);
  assert.match(pre, /teamHub: Object\.freeze\(/);
});

test('SoftGlaze AI, MCP and the Developer API have no way into chat', async () => {
  for (const dir of ['ai']) {
    for (const f of fs.readdirSync(path.join(ROOT, 'src', 'main', dir))) {
      const p = path.join(ROOT, 'src', 'main', dir, f);
      if (fs.statSync(p).isFile()) assert.doesNotMatch(fs.readFileSync(p, 'utf8'), /team\/|teamHub|team:call/i, `${dir}/${f}`);
    }
  }
  assert.doesNotMatch(read('src', 'main', 'localApi.js'), /teamHub|team:call|team\//);
  // and a token call is refused by the handler itself
  const { createTeamHandlers } = require('../src/main/team/register');
  const h = createTeamHandlers({ getPrisma: () => null, readSetting: async () => null, writeSetting: async () => {}, getActor: async () => ({ id: 1 }), isTokenCall: () => true,
    audit: async () => {}, filesDir: () => '', canGrantAccess: async () => false, grantAccess: async () => {}, planAllows: async () => true, emit: () => {} });
  await assert.rejects(h.call({ op: 'summary' }), (e) => e.code === 'FORBIDDEN');
  await assert.rejects(h.call({ op: 'nope' }), (e) => e.code === 'BAD_INPUT');
  assert.ok(h.OPS.includes('send') && h.OPS.length > 30);
});

test('permission keys are in main, in the page copy of the table, and in the Members page lists', () => {
  const p = require('../src/main/permissions');
  for (const k of ['chat.use', 'chat.channels', 'chat.announce', 'chat.moderate', 'tasks.assign']) assert.ok(p.ACTION_MIN_RANK[k] >= 1, k);
  const page = read('src', 'renderer', 'lib', 'memberPermissions.mjs');
  for (const k of ['chat.use', 'chat.channels', 'chat.announce', 'chat.moderate', 'tasks.assign']) assert.match(page, new RegExp(`'${k.replace('.', '\\.')}': ${p.ACTION_MIN_RANK[k]}`));
  assert.match(read('src', 'renderer', 'pages', 'MembersPage.jsx'), /\['team', 'Team Hub'\]/);
  for (const c of CODES) {
    const m = JSON.parse(fs.readFileSync(path.join(LOCALES, c, 'members.json'), 'utf8'));
    assert.ok(m.features.team && m.actionCategories['Team Hub'], c);
    for (const k of ['chat_use', 'chat_channels', 'chat_announce', 'chat_moderate', 'tasks_assign']) assert.ok(m.actionLabels[k], `${c} ${k}`);
  }
});

test('team.json exists in every language with the same keys, in the same order', () => {
  const en = leaves(JSON.parse(read('src', 'renderer', 'i18n', 'locales', 'en', 'team.json')));
  assert.ok(en.length > 250);
  for (const c of CODES) {
    const keys = leaves(JSON.parse(fs.readFileSync(path.join(LOCALES, c, 'team.json'), 'utf8')));
    assert.deepEqual(keys, en, c);
  }
  const ph = (s) => (String(s).match(/\{\{\w+\}\}/g) || []).sort().join();
  const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? flat(v, `${p}${k}.`) : [[`${p}${k}`, v]]));
  const enMap = new Map(flat(JSON.parse(read('src', 'renderer', 'i18n', 'locales', 'en', 'team.json'))));
  for (const c of CODES.filter((x) => x !== 'en')) {
    for (const [k, v] of flat(JSON.parse(fs.readFileSync(path.join(LOCALES, c, 'team.json'), 'utf8')))) assert.equal(ph(v), ph(enMap.get(k)), `${c} ${k}`);
  }
});

test('every translation key a Team Hub screen asks for exists in team.json', () => {
  const have = new Set(leaves(JSON.parse(read('src', 'renderer', 'i18n', 'locales', 'en', 'team.json'))));
  const files = [...fs.readdirSync(path.join(ROOT, 'src', 'renderer', 'components', 'team')).map((f) => path.join('components', 'team', f)), path.join('pages', 'TeamPage.jsx')];
  const dynamic = ['card.', 'roles.', 'secret.kinds.', 'thread.types.', 'tasks.status.', 'tasks.lists.', 'inbox.filters.', 'tabs.', 'state.', 'errors.', 'composer.', 'tasks.', 'inbox.'];
  const missing = [];
  for (const f of files) {
    const src = read('src', 'renderer', f);
    for (const m of src.matchAll(/\bt\('([A-Za-z0-9_.-]+)'/g)) {
      const k = m[1];
      if (have.has(k)) continue;
      if (dynamic.some((d) => k.startsWith(d)) && [...have].some((h) => h.startsWith(k))) continue;
      missing.push(`${f}: ${k}`);
    }
    for (const m of src.matchAll(/\bt\(`([A-Za-z0-9_.-]+)\$\{/g)) assert.ok([...have].some((h) => h.startsWith(m[1])), `${f}: ${m[1]}`);
  }
  assert.deepEqual(missing, []);
});

test('screen helpers: mentions, links, secret removal, days, errors', async () => {
  const ui = await import(pathToFileURL(path.join(ROOT, 'src', 'renderer', 'lib', 'teamUi.mjs')).href);
  const parts = ui.messageParts('Hi @Adam Admin see https://example.com/a. ok', [{ id: 2, name: 'Adam Admin' }]);
  assert.deepEqual(parts.map((p) => p.type), ['text', 'mention', 'text', 'link', 'text']);
  assert.equal(parts[3].text, 'https://example.com/a');
  assert.deepEqual(ui.mentionQueryAt('hello @ad', 9), { start: 6, query: 'ad' });
  assert.equal(ui.mentionQueryAt('mail me@x.com', 13), null);
  assert.equal(ui.removeSpans('key sk-123456 end', [{ start: 4, end: 13 }]), 'key end');
  assert.equal(ui.badgeText(0), ''); assert.equal(ui.badgeText(120), '99+');
  assert.equal(ui.imageProblem({ type: 'application/pdf', size: 5 }), 'imageOnly');
  assert.equal(ui.imageProblem({ type: 'image/png', size: 11 * 1024 * 1024 }), 'tooLarge');
  assert.equal(ui.imageProblem({ type: 'image/png', size: 1024 }), null);
  assert.equal(ui.groupByDay([{ createdAt: 1_800_000_000_000 }, { createdAt: 1_800_000_000_500 }]).length, 1);
  assert.equal(ui.teamErrorText({ code: 'NOPE', message: 'raw' }, () => ''), 'raw');
  assert.equal(ui.dayBoundary('2026-12-15', true) > ui.dayBoundary('2026-12-15'), true);
});

test('the sidebar item, route, Discuss buttons and settings card are wired', () => {
  assert.match(read('src', 'renderer', 'components', 'AppShell.jsx'), /path: '\/team'.*featureKey: 'team'/);
  assert.match(read('src', 'renderer', 'App.jsx'), /path="\/team".*feature="team"/);
  for (const [f, type] of [['ProfilesPage', 'profile'], ['ProxyPoolPage', 'proxy'], ['GroupsPage', 'group'], ['AutomationPage', 'macro']]) assert.match(read('src', 'renderer', 'pages', `${f}.jsx`), new RegExp(`<DiscussButton type="${type}"`));
  assert.match(read('src', 'renderer', 'pages', 'SettingsPage.jsx'), /<TeamHubSettings \/>/);
});
