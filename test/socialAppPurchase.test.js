'use strict';
// Social Publisher bought without Pro in the separate desktop app: the add-on-only lease, its offline copy, and the shop.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { generateKeyPairSync, sign } = require('node:crypto');
const ROOT = path.join(__dirname, '..');
const SRC = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const ENV = { SG_TENANT_ID: 'tenant_test', SG_API_BASE_URL: 'http://localhost:8787', SG_TENANT_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
Object.assign(process.env, ENV);
const { verifyLease, verifyAddonLease, machineHash } = require('../src/main/licenseClient');
const { buildMain } = require('./helpers/licenseHarness');
const { createAddonLease, SETTING_KEY } = require('../src/main/social/addonLease');

const b64url = (b) => Buffer.from(b).toString('base64url');
const NOW = Date.now(); const sec = Math.floor(NOW / 1000);
const PREFIX = 'sg-addon-lease:v1:'; // the same words as licensing-server/src/lease.js
const ADDONS = [{ key: 'social', maxAccounts: null, exp: sec + 9000, platforms: [{ id: 'instagram', exp: sec + 9000 }] }];
const base = () => ({ v: 1, type: 'addon', app: 'social', tenant: 'tenant_test', sub: 'i1', tier: 'free', plan: null, addons: ADDONS, mid: machineHash(), iat: sec, exp: sec + 3600, nonce: 'n' });
const make = (over = {}, prefix = PREFIX, key = privateKey) => { const p = b64url(JSON.stringify({ ...base(), ...over })); return `${p}.${b64url(sign(null, Buffer.from(prefix + p), key))}`; };

test('a good add-on lease gives its add-ons, and nothing about a plan', () => {
  assert.deepStrictEqual(verifyAddonLease(make()), { exp: sec + 3600, addons: ADDONS });
});

test('the two kinds of lease never pass for each other', () => {
  assert.strictEqual(verifyLease(make()), null, 'an add-on lease is not a licence');
  assert.strictEqual(verifyAddonLease(make({}, '')), null, 'signed like a licence');
  const licence = make({ type: 'paid', tier: 'pro', plan: 'pro' }, '');
  assert.ok(verifyLease(licence), 'a normal licence still works');
  assert.strictEqual(verifyAddonLease(licence), null, 'a licence is not an add-on lease');
});

test('refused: other type, app, tenant or PC, no PC, ended, no add-ons left, changed, another key, rubbish', () => {
  for (const o of [{ type: 'paid' }, { app: 'browser' }, { tenant: 'other' }, { mid: 'other' }, { mid: null }, { exp: sec - 5 }, { exp: 'soon' }, { addons: [] }, { addons: [{ ...ADDONS[0], exp: sec - 5 }] }]) assert.strictEqual(verifyAddonLease(make(o)), null, JSON.stringify(o));
  const good = make().split('.');
  assert.strictEqual(verifyAddonLease(`${b64url(JSON.stringify({ ...base(), exp: sec + 999999 }))}.${good[1]}`), null);
  assert.strictEqual(verifyAddonLease(make({}, PREFIX, generateKeyPairSync('ed25519').privateKey)), null);
  for (const x of [null, '', 'a', 'a.b', '.', 5, `${good.join('.')}.x`]) assert.strictEqual(verifyAddonLease(x), null);
  assert.strictEqual(verifyAddonLease(make(), { nowMs: NOW + 3700 * 1000 }), null, 'the given clock counts');
});

test('the offline copy: sealed, ends by the clamped clock, cleared by the next answer without it', async () => {
  const store = new Map(); let clock = NOW;
  const l = createAddonLease({
    settings: { read: async (k, f) => (store.has(k) ? store.get(k) : f), write: async (k, v) => { store.set(k, v); } },
    secretStore: { seal: (v) => `S:${v}`, open: (v) => { if (!v.startsWith('S:')) throw new Error('bad'); return v.slice(2); } }, verify: verifyAddonLease, nowMs: async () => clock
  });
  assert.strictEqual(await l.read(), null);
  await l.save({ free: true, addonLease: make() });
  assert.ok(store.get(SETTING_KEY).startsWith('S:'));
  assert.deepStrictEqual((await l.read()).addons, ADDONS, 'offline: still there');
  clock = NOW + 3700 * 1000;
  assert.strictEqual(await l.read(), null, 'and ends');
  clock = NOW;
  for (const res of [{ free: true, addonLease: null }, { lease: 'x' }, {}, null, { addonLease: 'forged' }]) {
    await l.save({ addonLease: make() }); await l.save(res);
    assert.strictEqual(await l.read(), null, JSON.stringify(res));
  }
  store.set(SETTING_KEY, 'not sealed');
  assert.strictEqual(await l.read(), null);
});

const inApp = (code, social = true) => JSON.parse(execFileSync(process.execPath, ['-e', `${social ? "require('./src/main/edition').useSocialApp();" : ''}(async()=>{${code}})().then((r)=>{console.log(JSON.stringify(r));process.exit(0)})`], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...ENV } }));

test('only the separate app names itself to the licensing server', () => {
  const ask = `const http=require('node:http');let got;const s=http.createServer((q,r)=>{let d='';q.on('data',(c)=>{d+=c});q.on('end',()=>{got=JSON.parse(d);r.end('{}')})});await new Promise((k)=>s.listen(0,'127.0.0.1',k));process.env.SG_API_BASE_URL='http://localhost:'+s.address().port;await require('./src/main/licenseClient').api.license({installId:'i',installSecret:'s'});return got.app||null;`;
  assert.strictEqual(inApp(ask), 'social');
  assert.strictEqual(inApp(ask, false), null);
});

test('the shop of the separate app: Instagram and Facebook, no bundle, no Pro; an older server says not available', () => {
  const r = inApp(`
    const { createSocialHandlers } = require('./src/main/social/register');
    const sent = []; let answer = () => ({ url: 'https://pay.example/c' });
    const o = (key, platforms) => ({ key, label: key, platforms, amount: 100, currency: 'USD', interval: 'month' });
    const h = createSocialHandlers({ getPrisma: () => ({}), readSetting: async (k, f) => f, writeSetting: async () => {}, secretStore: { seal: (v) => v, open: (v) => v }, currentPlanLimits: async () => ({ social: { enabled: false } }), assertPlanAllows: async () => {}, requirePermission: async () => {},
      tenantConfig: () => ({ enabled: true, tenantId: 't1' }), planLimitError: () => new Error('x'), startLoopback: async () => ({}), newPkce: () => ({}), newState: () => 's', openExternal: async () => {}, listPaymentMethods: async () => ({ methods: [{ id: 'stripe', kind: 'automated' }] }), ensureBackendInstall: async () => ({ installId: 'i1', installSecret: 's' }),
      fetchOffers: async () => [o('social-instagram', ['instagram']), o('social-facebook', ['facebook']), o('social-tiktok', ['tiktok']), o('social-bundle', ['tiktok', 'instagram', 'youtube', 'facebook', 'x', 'linkedin']), { key: 'old', amount: 1 }],
      getBackendEntitlement: async () => null, licenseClient: { requestJson: async () => ({}), postJson: async (p, b) => { sent.push(b); return answer(); } } });
    h.service.stopScheduler();
    const code = async (key) => { try { await h.handlers.addonBuy({ addonKey: key }); return 'ok'; } catch (e) { return e.code; } };
    const no = (c) => () => { throw Object.assign(new Error(c), { status: 409, code: c }); };
    const offers = (await h.handlers.offers()).offers.map((x) => x.key);
    const buy = [await code('social-instagram'), await code('social-bundle'), await code('social-tiktok')];
    const refused = []; for (const c of ['paid_plan_required', 'sign_in_required', 'addon_not_in_app', 'install_revoked']) { answer = no(c); refused.push(await code('social-facebook')); }
    return { offers, buy, refused, body: sent[0], move: (await h.handlers.addonMethods()).canMove };`);
  assert.deepStrictEqual(r, {
    offers: ['social-instagram', 'social-facebook'], buy: ['ok', 'SOCIAL_UNKNOWN_ADDON', 'SOCIAL_UNKNOWN_ADDON'],
    refused: ['SOCIAL_UNAVAILABLE', 'SOCIAL_SIGN_IN', 'SOCIAL_NOT_IN_APP', 'SOCIAL_CONTACT'],
    body: { tenantId: 't1', addonKey: 'social-instagram', installId: 'i1', provider: 'stripe', addonOwner: 'account', app: 'social' }, move: false
  });
});

test('the add-on lease only feeds limits.social of the separate app, never the licence', () => {
  const ipc = SRC('src/main/ipcHandlers.js');
  const body = (name) => { const a = ipc.indexOf(`async function ${name}(`); return ipc.slice(a, ipc.indexOf('\n}\n', a)); };
  for (const f of ['getLicense', 'getBackendEntitlement']) assert.ok(!body(f).includes('addonLease'), f);
  const limits = body('currentPlanLimits');
  assert.ok(limits.indexOf('if (!edition.isSocialApp() || l.exempt) return l;') > 0 && limits.indexOf('if (!edition.isSocialApp()') < limits.indexOf('addonLease.read()'));
  assert.match(limits, /return \{ \.\.\.l, profiles: null, social \};/);
  assert.match(body('refreshBackendLease'), /if \(edition\.isSocialApp\(\)\) await addonLease\.save\(res\)/);
  assert.match(body('signinSignOut'), /if \(edition\.isSocialApp\(\)\) await addonLease\.save\(null\)/);
});

test('the real licence code: on Free the separate app gets its add-on and no Pro; SoftGlaze Browser gets nothing from it', async () => {
  const owner = () => ({ id: 1, name: 'O', role: 'OWNER', status: 'active', email: 'o@example.com' });
  const answer = { lease: null, status: 'none', free: true, plan: 'free', addonLease: make(), addonsBlocked: { code: 'addon_pc_limit', maxPcs: 2 } };
  const run = async (socialApp) => {
    let online = true;
    const m = buildMain({ tenant: true, socialApp, members: [owner()], activeMemberId: 1, settings: { tenantTrialCutover: { v: 1, at: new Date(NOW - 9 * 86400000).toISOString(), legacy: {} } },
      licenses: [{ id: 1, ownerMemberId: 1, type: 'trial', tier: 'pro', status: 'active', trialEndsAt: new Date(NOW - 5 * 86400000), createdAt: new Date(NOW - 12 * 86400000) }], profiles: Array.from({ length: 30 }, (_, i) => ({ id: i + 1 })), api: { license: async () => { if (!online) throw new Error('offline'); return answer; } } });
    assert.equal(await m.fns.refreshBackendLease(), null, 'never a licence');
    online = false; await m.fns.refreshBackendLease();
    return { m, limits: await m.fns.currentPlanLimits(), lic: await m.fns.getLicense() };
  };
  const app = await run(true);
  assert.deepStrictEqual([app.limits.social.enabled, [...app.limits.social.platforms]], [true, ['instagram']], 'still on after an offline check');
  assert.deepStrictEqual([app.lic.type, app.limits.tier, app.lic.isPaid], ['free', 'free', false], 'the plan stays Free');
  assert.strictEqual(app.limits.seats, 1, 'team seats stay those of the plan');
  await app.m.fns.assertPlanAllows('social');
  await assert.rejects(app.m.fns.assertPlanAllows('sync'));
  await app.m.fns.assertPlanProfileCapacity(1);
  assert.strictEqual(app.m.calls[0].args[0].usage, undefined, 'names of people are not reported as browser profiles');
  assert.deepStrictEqual({ ...app.m.settings.get('socialAddonBlocked') }, { maxPcs: 2 });
  const browser = await run(false);
  assert.strictEqual(browser.limits.social.enabled, false);
  assert.strictEqual(browser.m.settings.has(SETTING_KEY), false);
  await assert.rejects(browser.m.fns.assertPlanAllows('social'));
  await assert.rejects(browser.m.fns.assertPlanProfileCapacity(1));
});
