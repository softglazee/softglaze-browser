'use strict';
// One-click connect (src/main/ai/clientConfig.js), the Claude Desktop extension pack
// (src/main/ai/mcpbPack.js) and the IPC permission for both.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cc = require('../src/main/ai/clientConfig');
const { packMcpb, buildManifest } = require('../src/main/ai/mcpbPack');
const { registerAiIpc } = require('../src/main/ai/ipc');

const URL_ = 'http://127.0.0.1:18080/mcp';
const TOKEN = 'sgai_' + 'a'.repeat(40);
const BRIDGE = { command: 'C:\\SG\\SoftGlaze Browser.exe', args: ['C:\\SG\\bridge.js'], env: { ELECTRON_RUN_AS_NODE: '1' } };

function tmpHome() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sg-cc-')); }
const paths = (home, extra = {}) => ({ home, platform: process.platform, env: { APPDATA: path.join(home, 'AppData', 'Roaming'), ...extra } });

test('config paths per OS for every auto-connect app', () => {
  const win = { platform: 'win32', home: 'C:\\Users\\Ann', env: { APPDATA: 'C:\\Users\\Ann\\AppData\\Roaming' } };
  assert.equal(cc.resolveConfigPath('cursor', win), 'C:\\Users\\Ann\\.cursor\\mcp.json');
  assert.equal(cc.resolveConfigPath('vscode', win), 'C:\\Users\\Ann\\AppData\\Roaming\\Code\\User\\mcp.json');
  assert.equal(cc.resolveConfigPath('antigravity', win), 'C:\\Users\\Ann\\.gemini\\config\\mcp_config.json');
  assert.equal(cc.resolveConfigPath('gemini-cli', win), 'C:\\Users\\Ann\\.gemini\\settings.json');
  assert.equal(cc.resolveConfigPath('codex', win), 'C:\\Users\\Ann\\.codex\\config.toml');
  assert.equal(cc.resolveConfigPath('codex', { ...win, env: { ...win.env, CODEX_HOME: 'D:\\codex' } }), 'D:\\codex\\config.toml');
  assert.equal(cc.resolveConfigPath('windsurf', win), 'C:\\Users\\Ann\\.codeium\\windsurf\\mcp_config.json');
  assert.equal(cc.resolveConfigPath('claude-desktop', win), 'C:\\Users\\Ann\\AppData\\Roaming\\Claude\\claude_desktop_config.json');
  const mac = { platform: 'darwin', home: '/Users/ann', env: {} };
  assert.equal(cc.resolveConfigPath('claude-desktop', mac), '/Users/ann/Library/Application Support/Claude/claude_desktop_config.json');
  assert.equal(cc.resolveConfigPath('vscode', mac), '/Users/ann/Library/Application Support/Code/User/mcp.json');
  assert.equal(cc.resolveConfigPath('antigravity', mac), '/Users/ann/.gemini/config/mcp_config.json');
  const lin = { platform: 'linux', home: '/home/ann', env: {} };
  assert.equal(cc.resolveConfigPath('claude-desktop', lin), '/home/ann/.config/Claude/claude_desktop_config.json');
  assert.equal(cc.resolveConfigPath('vscode', { ...lin, env: { XDG_CONFIG_HOME: '/x' } }), '/x/Code/User/mcp.json');
  assert.throws(() => cc.resolveConfigPath('claude-code', win), /Unknown app/);
});

test('backup names end in .softglaze-bak-<UTC timestamp>', () => {
  assert.equal(cc.backupPathFor('/a/mcp.json', Date.UTC(2026, 11, 7, 18, 15, 0)), '/a/mcp.json.softglaze-bak-20261207T181500Z');
});

test('entries: right keys per app, VS Code and Codex hold no token', () => {
  const e = (k) => cc.buildJsonEntry(k, { url: URL_, token: TOKEN, bridge: BRIDGE });
  assert.deepEqual(e('cursor'), { url: URL_, headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.deepEqual(e('gemini-cli'), { httpUrl: URL_, headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.deepEqual(e('windsurf'), { serverUrl: URL_, headers: { Authorization: `Bearer ${TOKEN}` } });
  const ag = e('antigravity');
  assert.equal(ag.command, BRIDGE.command);
  assert.deepEqual(ag.args, BRIDGE.args);
  assert.deepEqual(ag.env, { ELECTRON_RUN_AS_NODE: '1', SOFTGLAZE_MCP_URL: URL_, SOFTGLAZE_TOKEN: TOKEN });
  assert.equal(ag.serverUrl, undefined);
  assert.deepEqual(e('claude-desktop'), ag);
  const vs = e('vscode');
  assert.equal(JSON.stringify(vs).includes(TOKEN), false);
  assert.equal(vs.headers.Authorization, 'Bearer ${input:softglaze-token}');
  assert.equal(vs.type, 'http');
  assert.equal(cc.tomlBlock(URL_).includes(TOKEN), false);
  assert.match(cc.tomlBlock(URL_), /bearer_token_env_var = "SOFTGLAZE_TOKEN"/);
  assert.equal(cc.CLIENTS.vscode.tokenMode, 'none');
  assert.equal(cc.CLIENTS.codex.tokenMode, 'none');
  for (const k of ['cursor', 'gemini-cli', 'windsurf', 'antigravity', 'claude-desktop']) assert.equal(cc.CLIENTS[k].tokenMode, 'file', k);
});

test('JSON merge keeps every other entry and setting, and replaces only our own entry', () => {
  const before = JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x', args: ['1'] }, softglaze: { url: 'old' }, last: { url: 'y' } } }, null, 4) + '\n';
  const r = cc.mergeJson(before, 'cursor', cc.buildJsonEntry('cursor', { url: URL_, token: TOKEN }));
  const obj = JSON.parse(r.text);
  assert.deepEqual(obj.mcpServers.other, { command: 'x', args: ['1'] });
  assert.deepEqual(obj.mcpServers.last, { url: 'y' });
  assert.equal(obj.theme, 'dark');
  assert.equal(obj.mcpServers.softglaze.url, URL_);
  assert.deepEqual(Object.keys(obj.mcpServers), ['other', 'softglaze', 'last'], 'replaced in place');
  assert.match(r.text, /^\{\n {4}"theme"/, 'keeps the 4-space indent');
  assert.ok(r.text.endsWith('}\n'));
  const removed = cc.removeJson(r.text, 'cursor');
  assert.deepEqual(JSON.parse(removed.text).mcpServers, { other: { command: 'x', args: ['1'] }, last: { url: 'y' } });
  // Unchanged text when there is nothing to remove.
  assert.deepEqual(cc.removeJson('{"a":1}', 'cursor'), { text: '{"a":1}', changed: false });
});

test('JSON merge keeps CRLF and a BOM, and starts from empty or missing files', () => {
  const crlf = '\uFEFF{\r\n  "mcpServers": {}\r\n}\r\n';
  const r = cc.mergeJson(crlf, 'windsurf', { serverUrl: URL_ });
  assert.ok(r.text.startsWith('\uFEFF{\r\n'));
  assert.ok(!/[^\r]\n/.test(r.text.slice(1)), 'every newline is CRLF');
  assert.equal(JSON.parse(r.text.slice(1)).mcpServers.softglaze.serverUrl, URL_);
  assert.equal(JSON.parse(cc.mergeJson('', 'cursor', { url: URL_ }).text).mcpServers.softglaze.url, URL_);
  assert.equal(JSON.parse(cc.mergeJson(null, 'cursor', { url: URL_ }).text).mcpServers.softglaze.url, URL_);
});

test('JSON merge refuses invalid or wrongly shaped files and names the path', () => {
  for (const bad of ['{ "mcpServers": ', '[1,2]', '"x"', '{"mcpServers": []}', '{"mcpServers": 5}']) {
    assert.throws(() => cc.mergeJson(bad, 'cursor', { url: URL_ }, 'C:\\x\\mcp.json'), (e) => e.code === 'INVALID_JSON' && /C:\\x\\mcp\.json/.test(e.message), bad);
  }
  assert.throws(() => cc.mergeJson('{"inputs": 1}', 'vscode', { type: 'http' }, 'f'), (e) => e.code === 'INVALID_JSON');
});

test('VS Code: the token prompt is added once and removed with the entry, other inputs stay', () => {
  const before = JSON.stringify({ inputs: [{ type: 'promptString', id: 'mine', description: 'x' }], servers: { a: { type: 'stdio', command: 'x' } } }, null, 2);
  const entry = cc.buildJsonEntry('vscode', { url: URL_ });
  const once = cc.mergeJson(before, 'vscode', entry);
  const twice = cc.mergeJson(once.text, 'vscode', entry);
  assert.equal(JSON.parse(twice.text).inputs.filter((i) => i.id === 'softglaze-token').length, 1);
  assert.equal(JSON.parse(twice.text).inputs[0].id, 'mine');
  assert.equal(JSON.parse(twice.text).inputs.find((i) => i.id === 'softglaze-token').password, true);
  assert.equal(twice.changed, false, 'merging the same entry again changes nothing');
  const gone = JSON.parse(cc.removeJson(twice.text, 'vscode').text);
  assert.deepEqual(gone.inputs.map((i) => i.id), ['mine']);
  assert.deepEqual(Object.keys(gone.servers), ['a']);
});

test('TOML: only the softglaze table changes, the rest is byte for byte', () => {
  const before = '# my codex config\nmodel = "gpt-x"\n\n[mcp_servers.other]\ncommand = "npx"\nargs = ["-y", "x"]\n\n[mcp_servers.softglaze]\nurl = "http://old"\n[mcp_servers.softglaze.env]\nA = "b"\n\n[projects."C:\\\\x"]\ntrust = "trusted"\n';
  const r = cc.mergeToml(before, URL_);
  const head = before.slice(0, before.indexOf('[mcp_servers.softglaze]'));
  const tail = before.slice(before.indexOf('\n[projects.'));
  assert.ok(r.text.startsWith(head));
  assert.ok(r.text.endsWith(tail));
  assert.ok(r.text.includes(`url = "${URL_}"`));
  assert.ok(!r.text.includes('http://old') && !r.text.includes('A = "b"'), 'old table and its sub-table replaced');
  const gone = cc.removeToml(r.text);
  assert.equal(gone.text, head.replace(/\n+$/, '\n') + tail.replace(/^\n/, '\n'));
  assert.ok(gone.text.includes('[mcp_servers.other]') && gone.text.includes('trust = "trusted"'));
  assert.ok(!gone.text.includes('softglaze'));
});

test('TOML: appends to a file without our table, handles CRLF, ignores header-like text in strings', () => {
  const a = cc.mergeToml('model = "x"', URL_);
  assert.equal(a.text, `model = "x"\n\n${cc.tomlBlock(URL_)}`);
  assert.equal(cc.mergeToml('', URL_).text, cc.tomlBlock(URL_));
  const crlf = cc.mergeToml('model = "x"\r\n', URL_).text;
  assert.ok(!/[^\r]\n/.test(crlf), 'CRLF kept');
  const tricky = 'note = """\n[mcp_servers.softglaze]\nnot a table\n"""\n';
  assert.equal(cc.hasTomlEntry(tricky), false);
  assert.equal(cc.mergeToml(tricky, URL_).text.startsWith(tricky), true);
  assert.equal(cc.hasTomlEntry('[mcp_servers."softglaze"]\nurl="x"\n'), true);
  assert.deepEqual(cc.removeToml('a = 1\n'), { text: 'a = 1\n', changed: false });
  assert.equal(cc.removeToml(cc.tomlBlock(URL_)).text, '');
});

test('connect writes the file with a backup, creates folders, disconnect removes only our entry', () => {
  const home = tmpHome();
  try {
    const p = paths(home);
    const file = cc.resolveConfigPath('cursor', p);
    // New file in a folder that does not exist yet: no backup.
    const first = cc.connect('cursor', { url: URL_, token: TOKEN, ...p, now: Date.UTC(2026, 11, 7, 1, 2, 3) });
    assert.equal(first.created, true);
    assert.equal(first.backupPath, null);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.softglaze.headers.Authorization, `Bearer ${TOKEN}`);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['mcp.json'], 'no temp file left behind');
    // Add another server by hand, then connect again: backup of the exact old bytes.
    const edited = JSON.stringify({ mcpServers: { mine: { url: 'https://x' }, ...JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers } }, null, 2);
    fs.writeFileSync(file, edited);
    const again = cc.connect('cursor', { url: URL_, token: 'sgai_' + 'b'.repeat(40), ...p, now: Date.UTC(2026, 11, 7, 1, 2, 4) });
    assert.equal(again.replaced, true);
    assert.equal(again.backupPath, `${file}.softglaze-bak-20261207T010204Z`);
    assert.equal(fs.readFileSync(again.backupPath, 'utf8'), edited);
    const now = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(now.mcpServers.mine, { url: 'https://x' });
    assert.match(now.mcpServers.softglaze.headers.Authorization, /b{40}$/);
    // Status and preview.
    assert.equal(cc.statusAll(p).find((c) => c.client === 'cursor').hasEntry, true);
    assert.equal(cc.statusAll(p).find((c) => c.client === 'codex').exists, false);
    const pv = cc.preview('cursor', { url: URL_, ...p });
    assert.equal(pv.path, file);
    assert.ok(pv.entryText.includes(cc.TOKEN_MASK) && !pv.entryText.includes(TOKEN), 'the preview never shows a real token');
    // Remove.
    const rm = cc.disconnect('cursor', { ...p, now: Date.UTC(2026, 11, 7, 1, 2, 5) });
    assert.equal(rm.removed, true);
    assert.equal(fs.existsSync(rm.backupPath), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { mcpServers: { mine: { url: 'https://x' } } });
    assert.equal(cc.disconnect('cursor', p).removed, false);
    assert.equal(cc.disconnect('windsurf', p).removed, false, 'no file, nothing to remove');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('connect to an invalid existing file refuses and leaves it untouched, with no backup', () => {
  const home = tmpHome();
  try {
    const p = paths(home);
    const file = cc.resolveConfigPath('gemini-cli', p);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ // comment\n "mcpServers": {} }');
    assert.throws(() => cc.connect('gemini-cli', { url: URL_, token: TOKEN, ...p }), (e) => e.code === 'INVALID_JSON' && e.message.includes(file));
    assert.equal(fs.readFileSync(file, 'utf8'), '{ // comment\n "mcpServers": {} }');
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['settings.json']);
    assert.throws(() => cc.connect('cursor', { url: URL_, ...p }), (e) => e.code === 'NO_TOKEN', 'a token is needed for file clients');
    assert.throws(() => cc.connect('nope', { url: URL_, token: TOKEN, ...p }), (e) => e.code === 'UNKNOWN_CLIENT');
    // statusAll reports the broken file instead of throwing.
    assert.equal(cc.statusAll(p).find((c) => c.client === 'gemini-cli').hasEntry, false);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('a file that cannot be written is reported as locked or failed, not half written', () => {
  const home = tmpHome();
  try {
    const p = paths(home);
    const file = cc.resolveConfigPath('cursor', p);
    fs.mkdirSync(file, { recursive: true }); // a directory where the file should be: reading fails
    assert.throws(() => cc.connect('cursor', { url: URL_, token: TOKEN, ...p }), (e) => ['IO', 'LOCKED'].includes(e.code) && e.message.includes(file));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('Codex: connect and disconnect on a real file keep the user text and never write a token', () => {
  const home = tmpHome();
  try {
    const p = paths(home);
    const file = cc.resolveConfigPath('codex', p);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const user = 'model = "gpt"\n\n[mcp_servers.mine]\ncommand = "x"\n';
    fs.writeFileSync(file, user);
    const r = cc.connect('codex', { url: URL_, ...p, now: 1 });
    assert.equal(fs.readFileSync(r.backupPath, 'utf8'), user);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.startsWith(user));
    assert.ok(!/sgai_/.test(text));
    assert.equal(cc.disconnect('codex', { ...p, now: 2 }).removed, true);
    assert.equal(fs.readFileSync(file, 'utf8'), user);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('the Claude Desktop extension: manifest 0.3, only the manifest and the bridge, no token', async () => {
  const bridge = path.join(__dirname, '..', 'src', 'main', 'ai', 'bridge', 'softglaze-mcp-bridge.js');
  const buf = await packMcpb({ bridgePath: bridge, version: '1.4.2', port: 18080 });
  assert.equal(buf.subarray(0, 2).toString(), 'PK');
  const text = buf.toString('latin1');
  assert.ok(text.includes('manifest.json') && text.includes('server/softglaze-mcp-bridge.js'));
  assert.equal(/sgai_[A-Za-z0-9]{40}/.test(text), false);
  const m = buildManifest({ version: '1.4.2', port: 18080 });
  assert.equal(m.manifest_version, '0.3');
  assert.equal(m.version, '1.4.2');
  assert.equal(m.server.type, 'node');
  assert.equal(m.server.entry_point, 'server/softglaze-mcp-bridge.js');
  assert.deepEqual(m.server.mcp_config.args, ['${__dirname}/server/softglaze-mcp-bridge.js']);
  assert.equal(m.user_config.token.sensitive, true);
  assert.equal(m.user_config.token.required, true);
  assert.equal(m.user_config.url.default, 'http://127.0.0.1:18080/mcp');
  assert.equal(m.server.mcp_config.env.SOFTGLAZE_TOKEN, '${user_config.token}');
  assert.equal(buildManifest({ version: 'x', port: 'y' }).version, '1.0.0');
  await assert.rejects(() => packMcpb({ bridgePath: path.join(__dirname, 'missing.js') }), /bridge was not found/);
});

test('IPC: the one-click channels need the Owner or an Admin; connect mints its token with the caller\'s rules', async () => {
  const handlers = new Map();
  const minted = [];
  const ai = {
    clientsStatus: async () => [], clientPreview: async (k) => ({ k }), clientDisconnect: async (k) => ({ k }), mcpbSave: async () => ({ saved: false }),
    clientConnect: async (input, ctx) => { const t = await ctx.mintToken({ name: 'x', scope: input.scope }); return { input, t }; },
    createToken: async (input, opts) => { minted.push([input, opts]); return { id: 9, token: TOKEN }; }
  };
  const wire = (member) => {
    handlers.clear();
    registerAiIpc((c, fn) => handlers.set(c, fn), ai, { getWindowMember: async () => member, visibleMemberIds: async () => new Set() });
    return (c, p) => handlers.get(c)(p);
  };
  const ch = ['ai:clients-status', 'ai:client-preview', 'ai:client-connect', 'ai:client-disconnect', 'ai:mcpb-save'];
  const op = wire({ id: 2, role: 'OPERATOR', status: 'active' });
  for (const c of ch) await assert.rejects(() => op(c, { client: 'cursor' }), /Only the Owner or an Admin/, c);
  const admin = wire({ id: 3, role: 'ADMIN', status: 'active' });
  assert.deepEqual(await admin('ai:client-preview', { client: 'cursor' }), { k: 'cursor' });
  const r = await admin('ai:client-connect', { client: 'cursor', scope: 'read' });
  assert.equal(r.t.token, TOKEN);
  assert.equal(minted[0][0].memberId, 3, 'the token acts as the Admin');
  await assert.rejects(() => admin('ai:client-connect', { client: 'cursor', scope: 'full' }), /Only the Owner can create full-scope/);
  const single = wire(null);
  assert.deepEqual(await single('ai:client-disconnect', { client: 'codex' }), { k: 'codex' });
});

test('the Antigravity card: bridge form first, serverUrl form as the alternative, never httpUrl', () => {
  const snippets = require('../src/main/ai/snippets');
  const ag = snippets.buildSnippets({ port: 18080, bridge: BRIDGE }).find((s) => s.client === 'antigravity');
  const main = JSON.parse(ag.text).mcpServers.softglaze;
  assert.equal(main.command, BRIDGE.command);
  assert.equal(main.env.SOFTGLAZE_MCP_URL, URL_);
  const alt = JSON.parse(ag.altText).mcpServers.softglaze;
  assert.equal(alt.serverUrl, URL_);
  assert.deepEqual(alt.headers, { Authorization: 'Bearer <YOUR_TOKEN>' });
  assert.equal('httpUrl' in alt || 'url' in alt, false);
  assert.equal(ag.docsUrl, 'https://antigravity.google/docs/mcp');
});
