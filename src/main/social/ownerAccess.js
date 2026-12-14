'use strict';
// Owner access to the SoftGlaze connect service (Instagram, TikTok, LinkedIn). The owner build has no tenant config, so no
// server address and no registered install: it proves itself with its owner.cert (src/main/ownerCert.js) and talks to the
// "Connect service address" below. Only the social relay uses this address; licensing, checkout and everything else on
// an owner build are unchanged. The server side is licensing-server/src/social/owner.js (docs/SOCIAL-CONNECT.md).
//
// The default is the production licensing server, https://api.softglaze.com (the apiBaseUrl of the SoftGlaze tenant; see
// licensing-server/docs/ADMIN-API.md and DEPLOY.md). The Super Admin can override it under Developer keys.

const DEFAULT_CONNECT_ADDRESS = 'https://api.softglaze.com';
const SETTING_KEY = 'socialConnectAddress';

function fail(message) { return Object.assign(new Error(message), { code: 'SOCIAL_BAD_ADDRESS' }); }

// -> 'https://host[:port]' (no path, query or trailing slash). https only; plain http only for loopback (a local test
// server). The owner certificate travels to this address, so cleartext to any other host is refused.
function normalizeConnectAddress(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch (_) { throw fail('That is not a web address. Use the form https://api.example.com.'); }
  const host = u.hostname.toLowerCase();
  const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw fail('The connect service address must start with https://.');
  if (u.username || u.password) throw fail('The address must not contain a user name or password.');
  if ((u.pathname && u.pathname !== '/') || u.search || u.hash) throw fail('Give only the address (https://host), without a path.');
  return `${u.protocol}//${u.host}`;
}

// readSetting/writeSetting: the app's settings table. ownerAuth: async () => { ownerCert, machineHash } | null (null unless
// this is the certified owner build). The cert is reduced to its five signed fields before it is sent.
function createOwnerAccess({ readSetting, writeSetting, ownerAuth }) {
  async function address() {
    let saved = '';
    try { saved = normalizeConnectAddress(await readSetting(SETTING_KEY, '')); } catch (_) { saved = ''; }
    return saved || DEFAULT_CONNECT_ADDRESS;
  }
  return {
    address,
    async view() {
      const a = await address();
      return { address: a, defaultAddress: DEFAULT_CONNECT_ADDRESS, isDefault: a === DEFAULT_CONNECT_ADDRESS };
    },
    // '' (or the default) goes back to the default.
    async setAddress(value) {
      const a = normalizeConnectAddress(value);
      await writeSetting(SETTING_KEY, a && a !== DEFAULT_CONNECT_ADDRESS ? a : '');
    },
    // For relayClient: { ownerCert, machineHash, baseUrl } on a certified owner build, else null.
    async relayContext() {
      const auth = await ownerAuth();
      if (!auth || !auth.ownerCert || !auth.machineHash) return null;
      const c = auth.ownerCert;
      return {
        ownerCert: { v: c.v, machineId: c.machineId, issuedAt: c.issuedAt, note: c.note == null ? '' : c.note, sig: c.sig },
        machineHash: String(auth.machineHash),
        baseUrl: await address()
      };
    }
  };
}

module.exports = { DEFAULT_CONNECT_ADDRESS, SETTING_KEY, normalizeConnectAddress, createOwnerAccess };
