'use strict';
// What a profile opens first. Settings > On Startup sets it for every profile (detection | last | blank); a
// profile can choose its own in the editor (Advanced > On startup, browserSettings.startPage). 'auto' or unset
// follows Settings. The older per-profile field startupAction was saved but never read: it is ignored on
// purpose, because every existing profile holds its old default 'lastPage', and honouring it now would turn the
// start page off for all of them.
const STARTUP_MODES = Object.freeze(['detection', 'last', 'blank']);

function resolveStartupMode(globalMode, perProfile) {
  const own = perProfile && typeof perProfile === 'object' ? perProfile.startPage : null;
  if (STARTUP_MODES.includes(own)) return own;
  return STARTUP_MODES.includes(globalMode) ? globalMode : 'detection';
}

module.exports = { STARTUP_MODES, resolveStartupMode };
