'use strict';
// Platforms an app can only use from a certain version on. YouTube needs SoftGlaze's own Google client, which is built
// into the app since 1.1.1; an older app would take the money (or the trial) and then ask for a Google client ID.
// An app that does not say its version counts as old. Bought and given add-ons are never taken away here.
const MIN_APP = Object.freeze({ youtube: '1.1.1' });

function atLeast(version, min) {
  const m = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?:[-+].*)?$/.exec(typeof version === 'string' ? version.trim() : '');
  if (!m) return false;
  const want = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) { const d = Number(m[i + 1]) - want[i]; if (d) return d > 0; }
  return true;
}

const appSupports = (platform, appVersion) => !MIN_APP[platform] || atLeast(appVersion, MIN_APP[platform]);
// offers: publicAddon rows. platforms null = every platform.
const offersFor = (offers, appVersion) => offers.filter((o) => Object.keys(MIN_APP)
  .every((p) => (Array.isArray(o.platforms) && !o.platforms.includes(p)) || appSupports(p, appVersion)));

module.exports = { MIN_APP, appSupports, offersFor };
