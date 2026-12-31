'use strict';
// One purchase for both apps, the part SoftGlaze Browser and the desktop app share (src/main/social/addonAccount.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createAddonAccount, blockedFrom, pageError, BLOCKED_KEY, PLACE_KEY } = require('../src/main/social/addonAccount');
const { createSocialHandlers } = require('../src/main/social/register');
const SRC = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const err = (status, code) => Object.assign(new Error(code || 'x'), { status, ...(code ? { code } : {}) });
const EXP = Math.floor(Date.now() / 1000) + 30 * 86400;

// server(path, body) answers or throws, like licenseClient.requestJson.
function world({ server, owned = true, enabled = true, exempt = false } = {}) {
  const store = new Map(); const calls = []; const st = { owned, refreshed: 0 };
  const answer = async (p, b) => { calls.push([p, b]); return server(p, b); };
  const h = createSocialHandlers({
    getPrisma: () => ({ socialAccount: { async count() { return 0; }, async findMany() { return []; } } }),
    readSetting: async (k, f) => (store.has(k) ? store.get(k) : f), writeSetting: async (k, v) => { store.set(k, v); },
    secretStore: { seal: (v) => v, open: (v) => v }, currentPlanLimits: async () => ({ exempt, social: { enabled: st.owned, maxAccounts: null, platforms: ['instagram'], expires: {} } }), assertPlanAllows: async () => {}, requirePermission: async () => {},
    ensureProfileSession: async () => {}, openUrlInSession: async () => true, openExternal: async () => {}, planLimitError: () => new Error('limit'),
    tenantConfig: () => ({ enabled, tenantId: 't1' }), fetchOffers: async () => [{ key: 'social-instagram', label: 'Instagram', platforms: ['instagram'], amount: 100, currency: 'USD', interval: 'month' }],
    newPkce: () => ({}), newState: () => 's', startLoopback: async () => ({}), listPaymentMethods: async () => ({ methods: [{ id: 'stripe', label: 'Card', kind: 'automated' }] }), requirePurchaser: async () => {},
    licenseClient: { requestJson: async (m, p, b) => answer(p, b), postJson: async (p, b) => answer(p, b), machineHash: () => 'mh' }, ensureBackendInstall: async () => ({ installId: 'i1', installSecret: 's1' }),
    refreshBackendLease: async () => { st.refreshed += 1; }, getBackendEntitlement: async () => ({ addons: st.owned ? [{ key: 'social', maxAccounts: null, exp: EXP, platforms: [{ id: 'instagram', exp: EXP }] }] : [] })
  });
  h.service.stopScheduler();
  return { h: h.handlers, store, calls, st };
}
const newServer = (over = {}) => (p, b) => {
  if (over[p]) return over[p](b);
  if (p === '/v1/checkout') return { url: 'https://pay.example/c' };
  if (p === '/v1/addons/move') { if (!b.installId) throw err(400, 'bad_request'); return { ok: true, moved: [{ addonKey: 'social-instagram' }] }; }
  return {};
};
const oldServer = (p) => { if (p === '/v1/checkout') return { url: 'https://pay.example/c' }; throw err(404); };

test('buying asks for the account, and today\'s server, which ignores that, sells exactly as before', async () => {
  for (const server of [newServer(), oldServer]) {
    const w = world({ server, owned: false });
    const r = await w.h.addonBuy({ addonKey: 'social-instagram' });
    assert.strictEqual(r.url, 'https://pay.example/c');
    assert.deepStrictEqual(w.calls.find(([p]) => p === '/v1/checkout')[1], { tenantId: 't1', addonKey: 'social-instagram', installId: 'i1', provider: 'stripe', addonOwner: 'account' });
  }
});

test('not signed in: the page gets SOCIAL_SIGN_IN; other refusals keep their meaning', async () => {
  for (const [from, to] of [['sign_in_required', 'SOCIAL_SIGN_IN'], ['addon_not_in_app', 'SOCIAL_NOT_IN_APP'], ['install_revoked', 'SOCIAL_CONTACT'], ['paid_plan_required', 'paid_plan_required']]) {
    const w = world({ owned: false, server: newServer({ '/v1/checkout': () => { throw err(409, from); } }) });
    await assert.rejects(w.h.addonBuy({ addonKey: 'social-instagram' }), { code: to });
    assert.strictEqual(w.store.get(PLACE_KEY), undefined, 'a refused purchase changes nothing');
  }
  const e = new Error('other'); assert.strictEqual(pageError(e), e);
});

test('"Use it in both apps" shows only for a purchase, on a server that can do it, and goes away after use', async () => {
  const w = world({ server: newServer() });
  assert.strictEqual((await w.h.addonMethods()).canMove, true);
  const probe = w.calls.find(([p]) => p === '/v1/addons/move')[1];
  assert.deepStrictEqual(probe, { tenantId: 't1' }, 'asking never names the install, so it cannot move anything');
  assert.strictEqual((await w.h.addonMove()).moved, 1);
  assert.deepStrictEqual(w.calls.at(-1), ['/v1/addons/move', { tenantId: 't1', installId: 'i1', installSecret: 's1', machineHash: 'mh' }]);
  assert.strictEqual(w.st.refreshed, 1);
  assert.strictEqual((await w.h.addonMethods()).canMove, false);
  assert.strictEqual((await world({ server: oldServer }).h.addonMethods()).canMove, false, 'an older server: hidden');
  assert.strictEqual((await world({ server: newServer(), owned: false }).h.addonMethods()).canMove, false, 'nothing bought: hidden');
  const off = world({ server: () => { throw Object.assign(new Error('offline'), { network: true }); } });
  assert.strictEqual((await off.h.addonMethods()).canMove, false, 'offline: hidden');
});

test('moving: signed out, offline and a server without it each have their own answer', async () => {
  const cases = [[() => { throw err(409, 'sign_in_required'); }, 'SOCIAL_SIGN_IN'], [() => { throw Object.assign(new Error('x'), { network: true }); }, 'SOCIAL_OFFLINE'], [() => { throw err(404); }, 'SOCIAL_UNAVAILABLE']];
  for (const [server, code] of cases) {
    const w = world({ server });
    await assert.rejects(w.h.addonMove(), { code });
    assert.strictEqual(w.store.get(PLACE_KEY), undefined);
  }
  const none = world({ server: newServer({ '/v1/addons/move': () => ({ ok: true, moved: [] }) }) });
  assert.strictEqual((await none.h.addonMove()).moved, 0);
  assert.strictEqual(none.store.get(PLACE_KEY), 'account', 'already on the account: the button has done its work');
});

test('a first purchase on the account needs no move button; older time on this PC keeps it', async () => {
  const first = world({ server: newServer(), owned: false });
  await first.h.addonBuy({ addonKey: 'social-instagram' }); first.st.owned = true;
  assert.strictEqual((await first.h.addonMethods()).canMove, false);
  const more = world({ server: newServer() });
  await more.h.addonBuy({ addonKey: 'social-instagram' });
  assert.strictEqual((await more.h.addonMethods()).canMove, true);
});

test('in use on two other PCs: read from the licence answer, shown in the status, never to the owner build', async () => {
  assert.deepStrictEqual(blockedFrom({ addonsBlocked: { code: 'addon_pc_limit', maxPcs: 2 } }), { maxPcs: 2 });
  for (const r of [null, {}, { addonsBlocked: null }, { addonsBlocked: { code: 'other' } }]) assert.strictEqual(blockedFrom(r), null);
  const w = world({ server: newServer(), owned: false });
  assert.strictEqual((await w.h.status()).blocked, null);
  w.store.set(BLOCKED_KEY, { maxPcs: 2 });
  assert.deepStrictEqual((await w.h.status()).blocked, { maxPcs: 2 });
  const o = world({ server: newServer(), exempt: true }); o.store.set(BLOCKED_KEY, { maxPcs: 2 });
  assert.strictEqual((await o.h.status()).blocked, null);
  assert.match(SRC('src/main/ipcHandlers.js'), /writeSetting\(addonAccount\.BLOCKED_KEY, addonAccount\.blockedFrom\(res\)\)/);
});

test('the page has a sign-in step, the move card and the 2 PC message, and sign-out says what stops', () => {
  const page = SRC('src/renderer/pages/AddonsPage.jsx');
  for (const c of ['<SignInStep', '<MoveCard', '<PcLimitNotice']) assert.ok(page.includes(c), c);
  assert.ok(SRC('src/renderer/components/SignInMethodsCard.jsx').includes("t('account.signOutSocial')"));
  assert.strictEqual(typeof createAddonAccount, 'function');
});
