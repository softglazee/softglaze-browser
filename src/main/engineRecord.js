'use strict';
// Which anti-detect engine a profile has run on, kept on the profile record so it follows the profile: cloud
// sync (both kinds), a workspace backup, a second PC, a cleared data folder. It sits in browserSettingsJson
// under "engineRun" (no schema or sync-protocol change; older app versions ignore the key and keep it):
//   '158.0.8127.107'  the version it last ran on
//   'new'             made by this or a later version and never opened: Auto may give it the newest engine
//   'used'            opened, but not on the anti-detect engine
//   (absent)          made before this was kept, or brought from elsewhere: treated as a used, older profile
// Only Auto's choice and the export read it (browserEngine.chooseAntidetectEngine).

const KEY = 'engineRun';
const VERSION_RE = /^\d{2,4}\.\d+\.\d+\.\d+$/;

const isVersion = (v) => typeof v === 'string' && VERSION_RE.test(v);
const isRecord = (v) => v === 'new' || v === 'used' || isVersion(v);

function parse(json) {
  try {
    const o = json ? JSON.parse(json) : {};
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch (e) {
    return {};
  }
}

function readEngineRun(json) {
  const v = parse(json)[KEY];
  return isRecord(v) ? v : null;
}

// The settings JSON with the record set, or removed when `record` is null. null when nothing is left.
function withEngineRun(json, record) {
  const o = parse(json);
  if (isRecord(record)) o[KEY] = record;
  else delete o[KEY];
  return Object.keys(o).length ? JSON.stringify(o) : null;
}

// The record of a profile row: 'new' counts only while the row shows no launch.
function engineRunOf(profile) {
  const record = readEngineRun(profile && profile.browserSettingsJson);
  if (record === 'new' && (Number(profile.launchCount) > 0 || profile.lastUsedAt)) return 'used';
  return record;
}

// What to keep after a launch. `engineVersion` is the anti-detect version it ran on, or null.
function recordAfterLaunch(record, engineVersion) {
  if (isVersion(engineVersion)) return engineVersion;
  return record === 'new' ? 'used' : record;
}

// An editor save or a synced copy replaces the whole settings JSON: the record with more to say wins, the
// incoming one on a tie, so an older app or an open editor cannot wipe it.
const rank = (v) => (isVersion(v) ? 3 : v === 'used' ? 2 : v === 'new' ? 1 : 0);
function keepEngineRun(storedJson, incomingJson) {
  const stored = readEngineRun(storedJson);
  const incoming = readEngineRun(incomingJson);
  return withEngineRun(incomingJson, rank(incoming) >= rank(stored) ? incoming : stored);
}

module.exports = { isVersion, isRecord, readEngineRun, withEngineRun, engineRunOf, recordAfterLaunch, keepEngineRun };
