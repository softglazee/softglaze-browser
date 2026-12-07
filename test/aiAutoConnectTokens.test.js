'use strict';
// "Connect automatically": the token we created for an app is revoked when its entry is replaced or
// removed (never a token the user made by hand), and the text fixes from the 8 Dec live test.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFakeApp } = require('./helpers/aiFakes');
const aiSettings = require('../src/main/ai/aiSettings');
const aiTokens = require('../src/main/ai/aiTokens');
const ai = require('../src/main/ai');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const saved = {};
let home;
let app;
const mint = (input) => ai.createToken(input, { callerIsOwner: true });
const isRevoked = async (id) => Boolean((await app.toolDeps.getPrisma().apiToken.findUnique({ where: { id } })).revokedAt);

test.before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-autoconnect-'));
  for (const k of ['HOME', 'USERPROFILE', 'CODEX_HOME', 'APPDATA']) saved[k] = process.env[k];
  process.env.HOME = home; process.env.USERPROFILE = home; process.env.CODEX_HOME = path.join(home, '.codex'); process.env.APPDATA = path.join(home, 'AppData');
  app = createFakeApp({});
  ai.configure({ toolDeps: app.toolDeps, host: { ...app.host, localApi: { ...(app.host.localApi || {}), getStatus: async () => ({ port: 47321 }) } }, inlineWaitMs: 100, approvalTimeoutMs: 1000 });
  await ai.load();
});

test.after(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  fs.rmSync(home, { recursive: true, force: true });
});

test('settings: autoConnectTokens is normalised and the AI page cannot set it', () => {
  const s = aiSettings.normalizeStored({ autoConnectTokens: { cursor: 4, bad: 'x', 'BAD KEY': 3, neg: -1 } });
  assert.deepEqual(s.autoConnectTokens, { cursor: 4 });
  assert.deepEqual(aiSettings.normalizeStored(null).autoConnectTokens, {});
  const next = aiSettings.applyPatch({ autoConnectTokens: { cursor: 4 } }, { autoConnectTokens: { cursor: 99 } });
  assert.deepEqual(next.autoConnectTokens, { cursor: 4 });
});

test('reconnect revokes the token we made last time, not one made by hand', async () => {
  const hand = await mint({ name: 'my own token', scope: 'read' });
  const first = await ai.clientConnect({ client: 'cursor', scope: 'read' }, { mintToken: mint });
  assert.equal(first.tokenCreated, true);
  assert.equal(first.oldTokenRevoked, false);
  assert.equal(ai.settings().autoConnectTokens.cursor, first.tokenId);

  const second = await ai.clientConnect({ client: 'cursor', scope: 'read' }, { mintToken: mint });
  assert.notEqual(second.tokenId, first.tokenId);
  assert.equal(second.oldTokenRevoked, true);
  assert.equal(await isRevoked(first.tokenId), true, 'the old auto-connect token is revoked');
  assert.equal(await isRevoked(second.tokenId), false);
  assert.equal(await isRevoked(hand.id), false, 'a hand-made token is never touched');
  assert.equal(ai.settings().autoConnectTokens.cursor, second.tokenId);
});

test('remove revokes the token we made; a client that never had one reports none', async () => {
  const tracked = ai.settings().autoConnectTokens.cursor;
  const r = await ai.clientDisconnect('cursor');
  assert.equal(r.hadToken, true);
  assert.equal(r.tokenRevoked, true);
  assert.equal(await isRevoked(tracked), true);
  assert.equal(ai.settings().autoConnectTokens.cursor, undefined);

  await ai.clientConnect({ client: 'codex' }, { mintToken: mint });
  const c = await ai.clientDisconnect('codex');
  assert.equal(c.removed, true);
  assert.equal(c.hadToken, false);
  assert.equal(c.tokenRevoked, false);
});

test('a failed connect keeps the previous token (the old file is unchanged)', async () => {
  const good = await ai.clientConnect({ client: 'windsurf', scope: 'read' }, { mintToken: mint });
  const file = ai.clientsStatus ? (await ai.clientsStatus()).find((c) => c.client === 'windsurf').path : null;
  fs.writeFileSync(file, '{ not json');
  await assert.rejects(ai.clientConnect({ client: 'windsurf', scope: 'read' }, { mintToken: mint }));
  assert.equal(await isRevoked(good.tokenId), false);
  assert.equal(ai.settings().autoConnectTokens.windsurf, good.tokenId);
});

test('text fixes: one "Nothing was changed.", real button label, tokenStays only when we made a token, Downloads folder', async () => {
  const cc = read('src', 'main', 'ai', 'clientConfig.js');
  assert.doesNotMatch(cc, /Nothing was changed/);
  const file = path.join(home, 'bad.json');
  fs.writeFileSync(file, '{ nope');
  const msg = (() => { try { require('../src/main/ai/clientConfig').connect('cursor', { url: 'http://127.0.0.1:1/mcp', token: 'sgai_x', bridge: {}, home: path.join(home, 'x') }); return ''; } catch (e) { return e.message; } })();
  assert.doesNotMatch(msg, /Nothing was changed/);
  const en = JSON.parse(read('src', 'renderer', 'i18n', 'locales', 'en', 'ai.json'));
  assert.match(en.connect.auto.error, /^Nothing was changed\./);
  assert.match(read('src', 'main', 'ai', 'mcpbPack.js'), /Tokens, Create token/);
  assert.match(read('src', 'renderer', 'components', 'ai', 'AiAutoConnect.jsx'), /done\.hadToken && !done\.tokenRevoked/);
  const ipc = read('src', 'main', 'ipcHandlers.js');
  assert.match(ipc, /\['downloads', 'documents', 'home'\]/);
  assert.doesNotMatch(ipc, /defaultPath: String\(defaultName/);
});
