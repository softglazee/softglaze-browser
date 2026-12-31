'use strict';
// One purchase for both apps: a Social Publisher add-on bought on the SoftGlaze account works in SoftGlaze Browser and in the
// separate desktop app, on 2 PCs (licensing-server/docs/ADMIN-API.md, "One purchase for both apps"). Everything here is
// optional for the server: one that does not know it answers as before, and nothing of it is shown.
const BLOCKED_KEY = 'socialAddonBlocked'; // { maxPcs } | null: the last licence answer's addonsBlocked
const PLACE_KEY = 'socialAddonPlace'; // 'account' once this install knows its purchase is on the account

// The addonsBlocked part of a /v1/license answer -> { maxPcs } or null.
function blockedFrom(res) {
  const b = res && res.addonsBlocked;
  if (!b || typeof b !== 'object' || b.code !== 'addon_pc_limit') return null;
  return { maxPcs: Number.isInteger(b.maxPcs) && b.maxPcs > 0 && b.maxPcs < 100 ? b.maxPcs : 2 };
}

const CODES = {
  sign_in_required: ['SOCIAL_SIGN_IN', 'Sign in to your SoftGlaze account first. The purchase is saved on your account.'],
  addon_not_in_app: ['SOCIAL_NOT_IN_APP', 'This add-on is not sold in this app yet.'],
  install_revoked: ['SOCIAL_CONTACT', 'This install cannot buy. Please contact support.']
};
// The server's error as the page knows it; any other error is passed on unchanged.
function pageError(e) {
  const c = e && CODES[e.code];
  return c ? Object.assign(new Error(c[1]), { code: c[0] }) : e;
}

function createAddonAccount({ settings, licenseClient, ensureBackendInstall, tenantId }) {
  let supported = null; // does this server have /v1/addons/move? null = not known yet

  // Asked without an install, so it can never move anything: a server that has it answers 400, an older one 404.
  async function serverHasMove() {
    if (supported !== null || !licenseClient) return supported === true;
    try { await licenseClient.requestJson('POST', '/v1/addons/move', { tenantId: tenantId() }, { timeoutMs: 6000 }); } catch (e) {
      if (e && e.status === 400) supported = true;
      else if (e && e.status === 404) supported = false;
    }
    return supported === true;
  }

  return {
    async blocked() {
      const b = await settings.read(BLOCKED_KEY, null).catch(() => null);
      return b && Number.isInteger(b.maxPcs) ? { maxPcs: b.maxPcs } : null;
    },
    // Is there something for "Use it in both apps" to do? The server does not say where a purchase is, so this is true until
    // the button was used once here or the purchase was made on the account.
    async canMove() { return (await settings.read(PLACE_KEY, null).catch(() => null)) !== 'account' && await serverHasMove(); },
    // After a checkout that was opened. With older time still on this install, the button stays.
    async bought(hadTime) { if (!hadTime && await serverHasMove()) await settings.write(PLACE_KEY, 'account').catch(() => {}); },
    // -> how many add-ons were moved; 0 = they were on the account already.
    async move() {
      const install = await ensureBackendInstall();
      if (!install) throw Object.assign(new Error('Could not register this install with the licensing server.'), { code: 'SOCIAL_OFFLINE' });
      let r;
      try {
        r = await licenseClient.requestJson('POST', '/v1/addons/move', { tenantId: tenantId(), installId: install.installId, installSecret: install.installSecret, machineHash: licenseClient.machineHash() }, { timeoutMs: 15000 });
      } catch (e) {
        if (e && e.network) throw Object.assign(new Error('Could not reach the SoftGlaze server.'), { code: 'SOCIAL_OFFLINE' });
        if (e && e.status === 404) { supported = false; throw Object.assign(new Error('This is not available yet.'), { code: 'SOCIAL_UNAVAILABLE' }); }
        throw pageError(e);
      }
      await settings.write(PLACE_KEY, 'account').catch(() => {});
      return Array.isArray(r && r.moved) ? r.moved.length : 0;
    }
  };
}

module.exports = { BLOCKED_KEY, PLACE_KEY, blockedFrom, pageError, createAddonAccount };
