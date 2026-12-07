'use strict';
// One-click "Connect automatically" for AI apps that read an MCP config file on this PC: finds the
// file, merges one `softglaze` entry into it (every other entry stays), writes atomically and keeps
// a backup next to it. No Electron or database imports: the AI engine (index.js) passes in the URL,
// the bridge and the token, and test/aiClientConfig.test.js runs this against a temp "home".
//
// Config formats, checked against each app's current docs on 7 Dec 2026 (see snippets.js for the URLs):
//   cursor          ~/.cursor/mcp.json                          mcpServers.softglaze { url, headers }
//   vscode          <Code user dir>/mcp.json                    servers.softglaze { type:"http", url, headers } + inputs
//   antigravity     ~/.gemini/config/mcp_config.json            mcpServers.softglaze { command, args, env } (stdio bridge)
//                   https://antigravity.google/docs/mcp         (remote form: serverUrl + headers, shown on the card)
//   gemini-cli      ~/.gemini/settings.json                     mcpServers.softglaze { httpUrl, headers }
//   codex           ~/.codex/config.toml  ($CODEX_HOME)         [mcp_servers.softglaze] url + bearer_token_env_var
//   windsurf        ~/.codeium/windsurf/mcp_config.json         mcpServers.softglaze { serverUrl, headers }
//   claude-desktop  <Claude user dir>/claude_desktop_config.json mcpServers.softglaze { command, args, env } (stdio bridge)
//
// Token rule: VS Code (prompts through ${input:...}) and Codex (bearer_token_env_var) never get the
// token in the file, so no token is created for them. Every other client's file must contain the
// token (they have no safe place for it), and the UI says so before anything is written.

const fs = require('node:fs');
const nodePath = require('node:path');
const os = require('node:os');

const SERVER_NAME = 'softglaze';
const VSCODE_INPUT_ID = 'softglaze-token';
const CODEX_ENV_VAR = 'SOFTGLAZE_TOKEN';
const TOKEN_MASK = 'sgai_********************';

class ClientConfigError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'ClientConfigError';
    this.code = code;
    Object.assign(this, extra);
  }
}

// tokenMode: 'file' = the token is written into the file; 'none' = it is not (and none is created).
const CLIENTS = Object.freeze({
  cursor: { label: 'Cursor', format: 'json', rootKey: 'mcpServers', tokenMode: 'file', tokenNote: 'cursor' },
  vscode: { label: 'VS Code (GitHub Copilot)', format: 'json', rootKey: 'servers', tokenMode: 'none', tokenNote: 'prompt' },
  antigravity: { label: 'Google Antigravity', format: 'json', rootKey: 'mcpServers', tokenMode: 'file', tokenNote: 'bridge' },
  'gemini-cli': { label: 'Gemini CLI', format: 'json', rootKey: 'mcpServers', tokenMode: 'file', tokenNote: 'file' },
  codex: { label: 'ChatGPT desktop / Codex', format: 'toml', rootKey: 'mcp_servers', tokenMode: 'none', tokenNote: 'env' },
  windsurf: { label: 'Windsurf', format: 'json', rootKey: 'mcpServers', tokenMode: 'file', tokenNote: 'file' },
  'claude-desktop': { label: 'Claude Desktop', format: 'json', rootKey: 'mcpServers', tokenMode: 'file', tokenNote: 'bridge' }
});

const CLIENT_KEYS = Object.freeze(Object.keys(CLIENTS));

function isAutoClient(key) {
  return Object.prototype.hasOwnProperty.call(CLIENTS, key);
}

function pathApi(platform) {
  return platform === 'win32' ? nodePath.win32 : nodePath.posix;
}

// Absolute path of a client's user-level config file. Windows first; macOS and Linux follow each
// app's documented location.
function resolveConfigPath(key, { platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  if (!isAutoClient(key)) throw new ClientConfigError('UNKNOWN_CLIENT', `Unknown app: ${key}`);
  const p = pathApi(platform);
  const appData = env.APPDATA || p.join(home, 'AppData', 'Roaming');
  const xdg = env.XDG_CONFIG_HOME || p.join(home, '.config');
  const userDir = (app) => {
    if (platform === 'win32') return p.join(appData, app);
    if (platform === 'darwin') return p.join(home, 'Library', 'Application Support', app);
    return p.join(xdg, app);
  };
  switch (key) {
    case 'cursor': return p.join(home, '.cursor', 'mcp.json');
    case 'vscode': return p.join(userDir('Code'), 'User', 'mcp.json');
    case 'antigravity': return p.join(home, '.gemini', 'config', 'mcp_config.json');
    case 'gemini-cli': return p.join(home, '.gemini', 'settings.json');
    case 'codex': return p.join(env.CODEX_HOME ? env.CODEX_HOME : p.join(home, '.codex'), 'config.toml');
    case 'windsurf': return p.join(home, '.codeium', 'windsurf', 'mcp_config.json');
    case 'claude-desktop': return p.join(userDir('Claude'), 'claude_desktop_config.json');
    default: throw new ClientConfigError('UNKNOWN_CLIENT', `Unknown app: ${key}`);
  }
}

// `<file>.softglaze-bak-<UTC timestamp>`, e.g. mcp.json.softglaze-bak-20261207T181500Z
function backupPathFor(file, now = Date.now()) {
  const ts = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${file}.softglaze-bak-${ts}`;
}

// ---- The entry each client gets ------------------------------------------------------------

function stdioEntry(bridge, url, token) {
  const b = bridge && typeof bridge === 'object' ? bridge : {};
  return {
    command: b.command || 'node',
    args: Array.isArray(b.args) && b.args.length ? b.args.map(String) : ['softglaze-mcp-bridge.js'],
    env: { ...(b.env && typeof b.env === 'object' ? b.env : {}), SOFTGLAZE_MCP_URL: url, SOFTGLAZE_TOKEN: token }
  };
}

// The JSON entry for a client (never the TOML one: see tomlBlock).
function buildJsonEntry(key, { url, token, bridge }) {
  const headers = { Authorization: `Bearer ${token}` };
  switch (key) {
    case 'cursor': return { url, headers };
    case 'vscode': return { type: 'http', url, headers: { Authorization: `Bearer \${input:${VSCODE_INPUT_ID}}` } };
    // Antigravity's docs show only https:// serverUrl examples and are silent on plain http, so the
    // one-click entry is the stdio bridge, which does not depend on that.
    case 'antigravity': return stdioEntry(bridge, url, token);
    case 'gemini-cli': return { httpUrl: url, headers };
    case 'windsurf': return { serverUrl: url, headers };
    case 'claude-desktop': return stdioEntry(bridge, url, token);
    default: throw new ClientConfigError('UNKNOWN_CLIENT', `Unknown app: ${key}`);
  }
}

const tomlString = (s) => JSON.stringify(String(s)); // a JSON string is a valid TOML basic string

function tomlBlock(url) {
  return `[mcp_servers.${SERVER_NAME}]\nurl = ${tomlString(url)}\nbearer_token_env_var = ${tomlString(CODEX_ENV_VAR)}\ntool_timeout_sec = 120\n`;
}

const VSCODE_INPUT = Object.freeze({ type: 'promptString', id: VSCODE_INPUT_ID, description: 'SoftGlaze AI token', password: true });

// ---- JSON merge / remove -------------------------------------------------------------------

function parseJsonConfig(text, file) {
  let src = String(text == null ? '' : text);
  const bom = src.charCodeAt(0) === 0xfeff;
  if (bom) src = src.slice(1);
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  let indent = 2;
  const m = src.match(/\n([ \t]+)"/);
  if (m) indent = m[1].includes('\t') ? '\t' : m[1].length;
  let obj;
  if (!src.trim()) obj = {};
  else {
    try { obj = JSON.parse(src); } catch (e) {
      throw new ClientConfigError('INVALID_JSON', `${file || 'The config file'} is not valid JSON (${e.message}). Nothing was changed. Fix or delete the file, then try again.`, { path: file });
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new ClientConfigError('INVALID_JSON', `${file || 'The config file'} does not hold a JSON object. Nothing was changed.`, { path: file });
  }
  return { obj, bom, eol, indent, trailingNewline: !src.trim() || /\n\s*$/.test(src) };
}

function serializeJson(parsed) {
  let out = JSON.stringify(parsed.obj, null, parsed.indent);
  if (parsed.eol !== '\n') out = out.replace(/\n/g, parsed.eol);
  if (parsed.trailingNewline) out += parsed.eol;
  return (parsed.bom ? '﻿' : '') + out;
}

function hasJsonEntry(text, key) {
  const c = CLIENTS[key];
  try {
    const { obj } = parseJsonConfig(text, null);
    return Boolean(obj[c.rootKey] && typeof obj[c.rootKey] === 'object' && Object.prototype.hasOwnProperty.call(obj[c.rootKey], SERVER_NAME));
  } catch (e) { return false; }
}

// -> { text, changed }. Replaces our entry in place if there is one, else appends it.
function mergeJson(text, key, entry, file) {
  const c = CLIENTS[key];
  const parsed = parseJsonConfig(text, file);
  const root = parsed.obj[c.rootKey];
  if (root !== undefined && (root === null || typeof root !== 'object' || Array.isArray(root))) {
    throw new ClientConfigError('INVALID_JSON', `"${c.rootKey}" in ${file || 'the config file'} is not an object. Nothing was changed.`, { path: file });
  }
  if (!root) parsed.obj[c.rootKey] = {};
  parsed.obj[c.rootKey][SERVER_NAME] = entry;
  if (key === 'vscode') {
    if (parsed.obj.inputs !== undefined && !Array.isArray(parsed.obj.inputs)) {
      throw new ClientConfigError('INVALID_JSON', `"inputs" in ${file || 'the config file'} is not a list. Nothing was changed.`, { path: file });
    }
    const inputs = Array.isArray(parsed.obj.inputs) ? parsed.obj.inputs : [];
    if (!inputs.some((i) => i && i.id === VSCODE_INPUT_ID)) inputs.push({ ...VSCODE_INPUT });
    parsed.obj.inputs = inputs;
  }
  const next = serializeJson(parsed);
  return { text: next, changed: next !== text };
}

// -> { text, changed }. Removes only our entry (and, for VS Code, our token prompt).
function removeJson(text, key, file) {
  const c = CLIENTS[key];
  const parsed = parseJsonConfig(text, file);
  let changed = false;
  const root = parsed.obj[c.rootKey];
  if (root && typeof root === 'object' && Object.prototype.hasOwnProperty.call(root, SERVER_NAME)) { delete root[SERVER_NAME]; changed = true; }
  if (key === 'vscode' && Array.isArray(parsed.obj.inputs)) {
    const left = parsed.obj.inputs.filter((i) => !(i && i.id === VSCODE_INPUT_ID));
    if (left.length !== parsed.obj.inputs.length) { parsed.obj.inputs = left; changed = true; }
  }
  return { text: changed ? serializeJson(parsed) : text, changed };
}

// ---- TOML merge / remove (Codex) -----------------------------------------------------------
// A line-based edit of the [mcp_servers.softglaze] table only: everything else in the file stays
// byte for byte. Header lines inside multi-line strings are not mistaken for tables.

function tomlSections(text) {
  const lines = [];
  let idx = 0;
  let inMulti = null; // '"""' or "'''"
  for (const raw of text.split(/(?<=\n)/)) {
    const start = idx;
    idx += raw.length;
    const line = raw.replace(/\r?\n$/, '');
    let header = null;
    if (!inMulti) {
      const m = line.match(/^\s*(\[\[?)\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/);
      if (m) header = m[2].split('.').map((s) => s.trim().replace(/^["']|["']$/g, ''));
    }
    // Track multi-line string state from this line (after header detection).
    const quotes = line.match(/"""|'''/g) || [];
    for (const q of quotes) { if (inMulti === q) inMulti = null; else if (!inMulti) inMulti = q; }
    lines.push({ start, end: idx, header, blank: line.trim() === '' });
  }
  return lines;
}

// [start, end) of our table and its sub-tables, without trailing blank lines; null when absent.
function findTomlRange(text) {
  const lines = tomlSections(text);
  let first = -1;
  let last = -1;
  let inOurs = false;
  for (let i = 0; i < lines.length; i += 1) {
    const h = lines[i].header;
    if (h) {
      inOurs = h.length >= 2 && h[0] === 'mcp_servers' && h[1] === SERVER_NAME;
      if (inOurs && first < 0) first = i;
    }
    if (inOurs && first >= 0) { if (!lines[i].blank) last = i; }
  }
  if (first < 0) return null;
  return { start: lines[first].start, end: lines[last].end };
}

function hasTomlEntry(text) { return findTomlRange(String(text || '')) != null; }

function mergeToml(text, url) {
  const src = String(text == null ? '' : text);
  const block = tomlBlock(url);
  const range = findTomlRange(src);
  let next;
  if (range) {
    const eol = src.includes('\r\n') ? '\r\n' : '\n';
    const had = src.slice(range.start, range.end);
    const b = eol === '\r\n' ? block.replace(/\n/g, '\r\n') : block;
    next = src.slice(0, range.start) + (had.endsWith('\n') ? b : b.replace(/\r?\n$/, '')) + src.slice(range.end);
  } else {
    const eol = src.includes('\r\n') ? '\r\n' : '\n';
    const b = eol === '\r\n' ? block.replace(/\n/g, '\r\n') : block;
    if (!src.trim()) next = b;
    else next = src + (src.endsWith('\n') ? '' : eol) + eol + b;
  }
  return { text: next, changed: next !== src };
}

function removeToml(text) {
  const src = String(text == null ? '' : text);
  const range = findTomlRange(src);
  if (!range) return { text: src, changed: false };
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  let before = src.slice(0, range.start);
  let after = src.slice(range.end);
  // Do not leave a doubled blank line where the table was, or extra blank lines at the end.
  if (!before.trim() || /\n[ \t]*\r?\n$/.test(before)) after = after.replace(/^(?:[ \t]*\r?\n)+/, '');
  if (!after.trim()) before = before.replace(/(?:\r?\n)+$/, '') + (before.trim() ? eol : '');
  let next = before + after;
  if (!next.trim()) next = '';
  return { text: next, changed: true };
}

// ---- File handling -------------------------------------------------------------------------

function readConfig(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw lockedOrFailed(e, file, 'read');
  }
}

function lockedOrFailed(e, file, verb) {
  const code = e && e.code;
  if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' || code === 'EROFS') {
    return new ClientConfigError('LOCKED', `Could not ${verb} ${file}: the file is locked or not writable (${code}). Close the app that is using it and try again.`, { path: file });
  }
  return new ClientConfigError('IO', `Could not ${verb} ${file}: ${(e && e.message) || e}`, { path: file });
}

// Backup (when the file exists), then a temp file in the same folder, then rename over the file.
// Returns the backup path or null.
function writeAtomic(file, text, existed, now) {
  let backup = null;
  try {
    fs.mkdirSync(nodePath.dirname(file), { recursive: true });
    if (existed) { backup = backupPathFor(file, now); fs.copyFileSync(file, backup); }
  } catch (e) { throw lockedOrFailed(e, file, 'back up'); }
  const tmp = `${file}.softglaze-tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* never created */ }
    throw lockedOrFailed(e, file, 'write');
  }
  return backup;
}

function ctx(opts) {
  const o = opts || {};
  return { platform: o.platform || process.platform, home: o.home || os.homedir(), env: o.env || process.env };
}

// The entry as it will be written, with the token hidden, for the confirm dialog.
function previewEntryText(key, { url, bridge }) {
  const c = CLIENTS[key];
  if (c.format === 'toml') return tomlBlock(url).trimEnd();
  const entry = buildJsonEntry(key, { url, token: TOKEN_MASK, bridge });
  const out = { [c.rootKey]: { [SERVER_NAME]: entry } };
  if (key === 'vscode') out.inputs = [{ ...VSCODE_INPUT }];
  return JSON.stringify(out, null, 2);
}

// What the confirm dialog shows. Reads the file only to say whether it exists / already has us.
function preview(key, { url, bridge, ...paths } = {}) {
  if (!isAutoClient(key)) throw new ClientConfigError('UNKNOWN_CLIENT', `Unknown app: ${key}`);
  const c = CLIENTS[key];
  const file = resolveConfigPath(key, ctx(paths));
  const text = readConfig(file);
  const has = text != null && (c.format === 'toml' ? hasTomlEntry(text) : hasJsonEntry(text, key));
  return {
    client: key,
    label: c.label,
    path: file,
    format: c.format,
    exists: text != null,
    hasEntry: has,
    tokenMode: c.tokenMode,
    tokenNote: c.tokenNote,
    entryText: previewEntryText(key, { url, bridge })
  };
}

// For the card's button state: { client, path, exists, hasEntry, error? } per auto-config client.
function statusAll(paths) {
  return CLIENT_KEYS.map((key) => {
    const c = CLIENTS[key];
    const file = resolveConfigPath(key, ctx(paths));
    try {
      const text = readConfig(file);
      return { client: key, label: c.label, path: file, tokenMode: c.tokenMode, tokenNote: c.tokenNote, exists: text != null, hasEntry: text != null && (c.format === 'toml' ? hasTomlEntry(text) : hasJsonEntry(text, key)) };
    } catch (e) {
      return { client: key, label: c.label, path: file, tokenMode: c.tokenMode, tokenNote: c.tokenNote, exists: true, hasEntry: false, error: e.message };
    }
  });
}

// Writes our entry. token is required for clients whose tokenMode is 'file'.
// -> { path, backupPath, created, replaced }. Refuses (no write) when the existing file is invalid.
function connect(key, { url, token, bridge, now = Date.now(), ...paths } = {}) {
  if (!isAutoClient(key)) throw new ClientConfigError('UNKNOWN_CLIENT', `Unknown app: ${key}`);
  const c = CLIENTS[key];
  if (!url) throw new ClientConfigError('NO_URL', 'The SoftGlaze AI server address is not known yet.');
  if (c.tokenMode === 'file' && !token) throw new ClientConfigError('NO_TOKEN', 'A token is needed for this app.');
  const file = resolveConfigPath(key, ctx(paths));
  const existing = readConfig(file);
  const merged = c.format === 'toml'
    ? mergeToml(existing, url)
    : mergeJson(existing, key, buildJsonEntry(key, { url, token, bridge }), file);
  const replaced = existing != null && (c.format === 'toml' ? hasTomlEntry(existing) : hasJsonEntry(existing, key));
  const backupPath = writeAtomic(file, merged.text, existing != null, now);
  return { path: file, backupPath, created: existing == null, replaced };
}

// Removes only our entry. -> { path, removed, backupPath }
function disconnect(key, { now = Date.now(), ...paths } = {}) {
  if (!isAutoClient(key)) throw new ClientConfigError('UNKNOWN_CLIENT', `Unknown app: ${key}`);
  const c = CLIENTS[key];
  const file = resolveConfigPath(key, ctx(paths));
  const existing = readConfig(file);
  if (existing == null) return { path: file, removed: false, backupPath: null };
  const r = c.format === 'toml' ? removeToml(existing) : removeJson(existing, key, file);
  if (!r.changed) return { path: file, removed: false, backupPath: null };
  const backupPath = writeAtomic(file, r.text, true, now);
  return { path: file, removed: true, backupPath };
}

module.exports = {
  SERVER_NAME, VSCODE_INPUT_ID, CODEX_ENV_VAR, TOKEN_MASK, CLIENTS, CLIENT_KEYS, ClientConfigError,
  isAutoClient, resolveConfigPath, backupPathFor, buildJsonEntry, tomlBlock,
  parseJsonConfig, mergeJson, removeJson, hasJsonEntry, mergeToml, removeToml, hasTomlEntry, findTomlRange,
  preview, statusAll, connect, disconnect
};
