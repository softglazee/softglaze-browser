'use strict';
// Writes a protected ("tracked") Chromium preference the way Chromium itself stores one, so the
// browser keeps it instead of resetting it on the next start.
//
// Why: the bundled anti-detect Chromium (ungoogled-chromium) ships "No Search" as its default engine.
// Declaring the engine from the profile extension (chrome_settings_overrides) makes Chromium ask
// "Did you mean to change your search settings?", and its "Change it back" button DISABLES that
// extension, which is the one that carries the profile's fingerprint script. Writing the engine as
// the user's own setting shows no prompt and needs no extension.
//
// How Chromium protects such a preference (Windows, Chromium 148, verified against real profiles):
//   protection.macs.<path>                 = HMAC-SHA256(key = seed, device_id + path + value_json), hex upper
//   protection.macs.<path>_encrypted_hash  = "v10" + AES-256-GCM(os_crypt key, SHA-256(path + value_json))
//   protection.super_mac                   = HMAC-SHA256(key = seed, device_id + macs_json), hex upper
// seed is empty for Chromium builds (only Google Chrome builds embed one); device_id is the machine
// SID; the os_crypt key is the profile's Local State os_crypt.encrypted_key, protected with DPAPI.
// value_json is Chromium's JSON with empty dictionaries/lists dropped and keys in sorted order.
//
// Every step is checked before anything is written: the device id must reproduce the profile's
// existing super_mac, or nothing is changed (the caller falls back to the address bar guard).

const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');

const SEED = Buffer.alloc(0);

// Chromium's PrefHashCalculator serialisation: dictionaries lose empty dictionary/list children
// (recursively), keys are sorted (base::Value dictionaries are ordered maps), and '<' is escaped
// like base::JSONWriter does.
function stripEmpty(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const out = {};
  for (const key of Object.keys(value)) {
    const child = stripEmpty(value[key]);
    if (child && typeof child === 'object' && (Array.isArray(child) ? child.length === 0 : Object.keys(child).length === 0)) continue;
    out[key] = child;
  }
  return out;
}

function sortedJson(value) {
  if (Array.isArray(value)) return '[' + value.map(sortedJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + sortedJson(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function valueAsString(value) {
  if (value === undefined || value === null) return '';
  const v = value && typeof value === 'object' && !Array.isArray(value) ? stripEmpty(value) : value;
  return sortedJson(v).replace(/</g, '\\u003C');
}

function macFor(deviceId, prefPath, value) {
  return crypto.createHmac('sha256', SEED).update(String(deviceId) + prefPath + valueAsString(value), 'utf8').digest('hex').toUpperCase();
}

function superMacFor(deviceId, macs) {
  return crypto.createHmac('sha256', SEED).update(String(deviceId) + valueAsString(macs || {}), 'utf8').digest('hex').toUpperCase();
}

function encryptedHashFor(key, prefPath, value) {
  const digest = crypto.createHash('sha256').update(prefPath + valueAsString(value), 'utf8').digest();
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(digest), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([Buffer.from('v10'), nonce, body]).toString('base64');
}

function decryptHash(key, b64) {
  const raw = Buffer.from(String(b64 || ''), 'base64');
  if (raw.length < 3 + 12 + 16 || raw.slice(0, 3).toString() !== 'v10') return null;
  const nonce = raw.slice(3, 15);
  const tag = raw.slice(raw.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(raw.slice(15, raw.length - 16)), decipher.final()]);
}

function getPath(obj, dotted) {
  let cur = obj;
  for (const k of dotted.split('.')) {
    if (!cur || typeof cur !== 'object' || !(k in cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

function setPath(obj, dotted, value) {
  const keys = dotted.split('.');
  let cur = obj;
  for (const k of keys.slice(0, -1)) {
    if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {};
    cur = cur[k];
  }
  cur[keys[keys.length - 1]] = value;
}

// ---- Windows helpers (one PowerShell call each, results cached) ----

function runPowerShell(script, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout || '').trim())));
  });
}

// Candidates for Chromium's device id: the machine SID as LookupAccountName(computer name) returns it
// (what Chromium calls), and the current user's SID without its last part (the same value on a local
// account). Which one is right is proven against a real super_mac before use.
let deviceIdCandidatesPromise = null;
function deviceIdCandidates() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  if (!deviceIdCandidatesPromise) {
    const script = [
      '$o=@()',
      'try{$o+=(New-Object System.Security.Principal.NTAccount($env:COMPUTERNAME)).Translate([System.Security.Principal.SecurityIdentifier]).Value}catch{}',
      'try{$u=([System.Security.Principal.WindowsIdentity]::GetCurrent()).User.Value;$o+=$u.Substring(0,$u.LastIndexOf("-"))}catch{}',
      '$o -join "`n"'
    ].join(';');
    deviceIdCandidatesPromise = runPowerShell(script)
      .then((out) => [...new Set(out.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^S-1-5-/.test(s)))])
      .catch(() => []);
  }
  return deviceIdCandidatesPromise;
}

function dpapi(mode, b64) {
  const fn = mode === 'protect' ? 'Protect' : 'Unprotect';
  const script = 'Add-Type -AssemblyName System.Security;'
    + `[Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::${fn}([Convert]::FromBase64String('${b64}'),$null,'CurrentUser'))`;
  return runPowerShell(script).then((out) => Buffer.from(out, 'base64'));
}

const osCryptKeyCache = new Map(); // encrypted_key string -> Buffer

// The profile's os_crypt key. A new profile has no Local State yet: one is created with a fresh key
// (Chromium adopts an existing key instead of making its own).
async function osCryptKey(userDataDir) {
  const lsPath = path.join(userDataDir, 'Local State');
  let localState = {};
  let hadFile = false;
  try { localState = JSON.parse(await fs.readFile(lsPath, 'utf8')); hadFile = true; } catch (e) {
    if (e && e.code !== 'ENOENT') return null; // unreadable: never overwrite
  }
  if (!localState || typeof localState !== 'object' || Array.isArray(localState)) return null;
  const enc = localState.os_crypt && localState.os_crypt.encrypted_key;
  if (typeof enc === 'string' && enc) {
    if (osCryptKeyCache.has(enc)) return osCryptKeyCache.get(enc);
    const raw = Buffer.from(enc, 'base64');
    if (raw.slice(0, 5).toString() !== 'DPAPI') return null;
    const key = await dpapi('unprotect', raw.slice(5).toString('base64')).catch(() => null);
    if (!key || key.length !== 32) return null;
    osCryptKeyCache.set(enc, key);
    return key;
  }
  if (hadFile && localState.os_crypt) return null; // a shape we don't know: leave it alone
  const key = crypto.randomBytes(32);
  const protectedKey = await dpapi('protect', key.toString('base64')).catch(() => null);
  if (!protectedKey || !protectedKey.length) return null;
  const encrypted = Buffer.concat([Buffer.from('DPAPI'), protectedKey]).toString('base64');
  localState.os_crypt = Object.assign({}, localState.os_crypt, { encrypted_key: encrypted });
  await fs.writeFile(lsPath, JSON.stringify(localState));
  osCryptKeyCache.set(encrypted, key);
  return key;
}

let provenDeviceId = null;

// The device id that reproduces this file's super_mac; for a new profile (no file), the one already
// proven on another profile, else the first candidate.
async function deviceIdFor(securePrefs) {
  const candidates = await deviceIdCandidates();
  if (!candidates.length) return null;
  const sm = securePrefs && securePrefs.protection && securePrefs.protection.super_mac;
  const macs = securePrefs && securePrefs.protection && securePrefs.protection.macs;
  if (sm && macs) {
    const ordered = provenDeviceId ? [provenDeviceId, ...candidates.filter((c) => c !== provenDeviceId)] : candidates;
    const hit = ordered.find((c) => superMacFor(c, macs) === sm);
    if (hit) provenDeviceId = hit;
    return hit || null;
  }
  return provenDeviceId || candidates[0];
}

// Sets a protected preference in <userDataDir>/Default/Secure Preferences. Returns 'written', 'unchanged'
// (already in place, nothing written) or false when it was not safe to write.
// opts.keepIf(current) -> true keeps a correctly signed existing value as it is. Chromium rewrites a
// value it accepted (e.g. the search engine gets its Web Data row id); writing ours back over it on every
// launch makes Chromium discard it, so a caller that only cares about some fields says so here.
async function setProtectedPref(userDataDir, prefPath, value, opts = {}) {
  if (process.platform !== 'win32') return false;
  const file = path.join(userDataDir, 'Default', 'Secure Preferences');
  let prefs = {};
  let hadFile = false;
  try { prefs = JSON.parse(await fs.readFile(file, 'utf8')); hadFile = true; } catch (e) {
    if (e && e.code !== 'ENOENT') return false;
  }
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return false;
  const deviceId = await deviceIdFor(hadFile ? prefs : null);
  if (!deviceId) return false;
  const key = await osCryptKey(userDataDir);
  if (!key) return false;

  const macs = (prefs.protection && prefs.protection.macs && typeof prefs.protection.macs === 'object') ? prefs.protection.macs : {};
  const current = getPath(prefs, prefPath);
  if (hadFile && current !== undefined && getPath(macs, prefPath) === macFor(deviceId, prefPath, current)) {
    if (valueAsString(current) === valueAsString(value)) return 'unchanged'; // already set and signed
    if (typeof opts.keepIf === 'function' && opts.keepIf(current)) return 'unchanged'; // Chromium's own copy of it
  }
  setPath(prefs, prefPath, value);
  setPath(macs, prefPath, macFor(deviceId, prefPath, value));
  setPath(macs, prefPath + '_encrypted_hash', encryptedHashFor(key, prefPath, value));
  prefs.protection = Object.assign({}, prefs.protection, { macs });
  prefs.protection.super_mac = superMacFor(deviceId, macs);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(prefs));
  return 'written';
}

module.exports = {
  setProtectedPref,
  // Exported for tests.
  valueAsString, macFor, superMacFor, encryptedHashFor, decryptHash, stripEmpty,
  _resetForTests() { provenDeviceId = null; osCryptKeyCache.clear(); deviceIdCandidatesPromise = null; }
};
