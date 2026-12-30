'use strict';
// Social Publisher in the separate desktop app without a Pro plan. For the request `app: 'social'` the licensing server adds
// `addonLease` to its Free (or trial) answer: a signed list of what the signed-in account bought. It is not a licence: it only
// ever feeds limits.social of this app (currentPlanLimits), never the plan, and SoftGlaze Browser never asks for it.
// Kept sealed, so posting goes on offline until the lease ends (at most 7 days, like every lease).
const SETTING_KEY = 'socialAddonLease';

// verify: licenseClient.verifyAddonLease. nowMs: the tamper-clamped clock (async).
function createAddonLease({ settings, secretStore, verify, nowMs }) {
  return {
    // After every licence answer that arrived. No addonLease in it (Pro has the add-ons in its own lease; signed out; refunded;
    // a PC too many; an older server) clears the saved one.
    async save(res) {
      const token = res && typeof res.addonLease === 'string' ? res.addonLease : null;
      const ok = token && verify(token, { nowMs: await nowMs() });
      await settings.write(SETTING_KEY, ok ? secretStore.seal(token) : null);
    },
    // -> { exp, addons } or null.
    async read() {
      const sealed = await settings.read(SETTING_KEY, null);
      if (!sealed || typeof sealed !== 'string') return null;
      try { return verify(secretStore.open(sealed), { nowMs: await nowMs() }); } catch (_) { return null; }
    }
  };
}

module.exports = { SETTING_KEY, createAddonLease };
