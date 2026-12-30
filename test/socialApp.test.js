'use strict';
// The separate SoftGlaze Social Publisher app: what it leaves out, and what stays exactly as it was in SoftGlaze Browser.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..');
const SRC = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
// The switch is one per process, so the separate app is tried in a process of its own.
const inApp = (code) => JSON.parse(execFileSync(process.execPath, ['-e', `const edition=require('./src/main/edition');edition.useSocialApp();(async()=>{${code}})().then((r)=>console.log(JSON.stringify(r)))`], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n').pop());

test('SoftGlaze Browser is unchanged: every channel and platform is open', () => {
  const edition = require('../src/main/edition');
  assert.strictEqual(edition.isSocialApp(), false);
  for (const c of ['profile:launch', 'proxy:list', 'social:connect', 'browser:download']) assert.ok(edition.channelAllowed(c));
  for (const p of ['instagram', 'tiktok', 'youtube', 'x', 'linkedin', 'facebook']) assert.ok(edition.platformOpen(p));
  assert.ok(!SRC('src/main/main.js').includes('useSocialApp'));
});

test('the separate app refuses browsers, proxies, cookies and automation, and serves sign-in, people and posts', () => {
  const all = [...new Set([...SRC('src/preload/preload.js').matchAll(/: '([a-z0-9-]+:[a-z0-9-]+)'/g)].map((m) => m[1]))];
  const open = inApp(`return ${JSON.stringify(all)}.filter(edition.channelAllowed)`);
  assert.ok(all.length > 300);
  for (const c of open) assert.ok(!/^(proxy|browser|automation|session|extensions|personas|batch|switcher|migration|ip-providers|custom-provider|api):/.test(c), c);
  for (const c of ['profile:launch', 'profile:export-cookies', 'profile:get-2fa-token', 'profile:export-archive', 'settings:set-global', 'system:human-type', 'signin:move-licence']) assert.ok(!open.includes(c), c);
  for (const c of ['social:connect', 'social:media-list', 'member:current', 'signin:start', 'profile:create', 'db:unlock']) assert.ok(open.includes(c), c);
});

test('the separate app: Instagram and Facebook only, in the normal web browser, and nobody\'s account is moved', () => {
  const r = inApp(`
    const { createSocialHandlers } = require('./src/main/social/register');
    const opened = [];
    const rows = [{ id: 1, platform: 'tiktok', externalId: 't', profileId: 7, status: 'needs_reconnect' }];
    const h = createSocialHandlers({ getPrisma: () => ({ socialAccount: { findMany: async () => rows, findUnique: async () => rows[0], count: async () => 1 }, profile: { findMany: async () => [] } }), readSetting: async (k, d) => d, writeSetting: async () => {},
      secretStore: { seal: (v) => v, open: (v) => v }, currentPlanLimits: async () => ({ social: { enabled: true, maxAccounts: null } }), assertPlanAllows: async () => {}, requirePermission: async () => {}, ensureProfileSession: async () => { opened.push('BROWSER PROFILE'); },
      openUrlInSession: async () => { opened.push('BROWSER PROFILE'); return true; }, openExternal: async () => { opened.push('web browser'); }, planLimitError: () => new Error('limit'), tenantConfig: () => ({}), fetchOffers: async () => [], newPkce: () => ({}), newState: () => 's', startLoopback: async () => ({}) });
    h.service.stopScheduler();
    const code = async (f) => { try { await f(); return 'ok'; } catch (e) { return e.code; } };
    const st = await h.handlers.status();
    const { createPostService } = require('./src/main/social/posts/service');
    const s = createPostService({ store: {}, listAccounts: async () => [], fileExists: async () => true, settings: {} });
    return { tiktok: await code(() => h.handlers.connect({ platform: 'tiktok', profileId: 7 })), again: await code(() => h.handlers.reconnect({ id: 1 })), direct: st.platforms.filter((p) => p.direct || p.relay).map((p) => p.id), postable: s.meta().postable, opened };`);
  assert.deepStrictEqual(r, { tiktok: 'SOCIAL_COMING_SOON', again: 'SOCIAL_COMING_SOON', direct: [], postable: r.postable, opened: [] });
  assert.deepStrictEqual([...r.postable].sort(), ['facebook', 'instagram']);
  const reg = SRC('src/main/social/register.js');
  assert.match(reg, /if \(profileId == null \|\| edition\.isSocialApp\(\)\) \{ await openExternal\(url\); return; \}/);
  assert.match(reg, /edition\.isSocialApp\(\) && row\.profileId != null && profileId != null && row\.profileId !== Number\(profileId\)\) return false/);
});

test('the separate app has its own data folder and installer, and never looks for browsers to close', () => {
  const main = SRC('src/main/socialApp/main.js');
  assert.ok(main.indexOf("require('../edition').useSocialApp()") < main.indexOf("require('../ipcHandlers')"));
  assert.doesNotMatch(main, /taskkill|killOrphan|orphanCleanup'\)|setAsDefaultProtocolClient/);
  const cfg = require('../electron-builder.social.js'); const base = require('../package.json').build;
  assert.notStrictEqual(cfg.appId, base.appId);
  assert.notStrictEqual(cfg.directories.output, base.directories.output);
  assert.strictEqual(cfg.nsis.include, undefined, 'the browser\'s installer steps register softglaze://');
  assert.deepStrictEqual(cfg.protocols, []);
  assert.strictEqual(cfg.publish, null);
  assert.ok(base.nsis.include && base.publish, 'the browser build keeps its own');
});
