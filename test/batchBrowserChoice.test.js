'use strict';
// Quick generate's "Browser" choice (auto | chrome | engine | firefox) and the per-profile engineMode
// that lets one profile run on standard Chrome while the global anti-detect engine toggle is on.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { resolveEngineMode } = require('../src/main/browserEngine');
const { generateFingerprint } = require('../src/main/fingerprintGenerator');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const IPC = read('src', 'main', 'ipcHandlers.js');

function extractFunction(source, name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.notEqual(start, -1, `could not find function ${name}`);
  let i = source.indexOf(') {', start) + 2;
  let depth = 0;
  for (; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error(`unbalanced braces extracting ${name}`);
}

// Runs the real batchGenerateProfiles with a stand-in database and collects the createProfile payloads.
function runBatch(input, { proxies = [] } = {}) {
  const payloads = [];
  const finds = [];
  const chromium = /const CHROMIUM_PROXY_TYPES = [^\n]+\n/.exec(IPC);
  const ctx = {
    batchOptions: require('../src/main/batchOptions'), profileTags: require('../src/main/profileTags'), proxyGate: require('../src/main/proxyGate'), proxyScope: require('../src/main/proxyScope'),
    requireObject: (v) => v, requirePermission: async () => {},
    optionalString: (v) => { if (v == null) return null; const s = String(v).trim(); return s || null; },
    parseId: (v) => Number(v), normCountryCode: (v) => v, scopedProxyWhere: async (w) => w, assertCanAccessGroup: async () => {},
    ownerStampId: () => null, shuffleInPlace: (a) => a, normalizeStartupUrls: () => '', CHROME_VERSIONS: ['131', '132'],
    generateFingerprint, fingerprintSignature: () => String(Math.random()), persistProxyHealth: async () => {},
    testProxyConnectivity: async () => ({ success: true }),
    getPrisma: () => ({
      proxy: {
        count: async () => 0,
        findMany: async ({ where }) => { finds.push(where); return proxies; }
      },
      group: { create: async () => ({ id: 1 }), delete: async () => {} }
    }),
    createProfile: async (payload) => { payloads.push(payload); return { id: payloads.length, title: payload.title }; }
  };
  vm.createContext(ctx);
  vm.runInContext(`${chromium[0]}${extractFunction(IPC, 'batchGenerateProfiles')}\nthis.run = batchGenerateProfiles;`, ctx);
  return ctx.run({ count: 3, proxyMode: 'direct', prefix: 'P', os: 'Windows', ...input }).then((r) => ({ r, payloads, finds }));
}

test('browser auto (or missing or unknown) stores a batch exactly as before', async () => {
  for (const browser of [undefined, 'auto', 'nonsense']) {
    const { payloads } = await runBatch({ browser });
    assert.equal(payloads.length, 3);
    for (const p of payloads) {
      assert.equal(p.browserCore, 'Chromium');
      assert.equal(p.browserBrand, 'Chrome');
      assert.ok(!('browserSettings' in p), 'no browserSettings written');
      assert.ok(!('antidetectEngine' in p), 'antidetectEngine left to its default');
    }
  }
});

test('browser chrome: Chromium fingerprint, engineMode chrome, engine off', async () => {
  const { payloads } = await runBatch({ browser: 'chrome' });
  for (const p of payloads) {
    assert.equal(p.browserCore, 'Chromium');
    assert.equal(JSON.stringify(p.browserSettings), JSON.stringify({ engineMode: 'chrome' }));
    assert.equal(p.antidetectEngine, false);
    assert.match(p.browserVersion, /^\d+/, 'a Chrome version from the distribution');
  }
});

test('browser engine: Chromium fingerprint, engineMode engine, antidetectEngine kept in step', async () => {
  const { payloads } = await runBatch({ browser: 'engine' });
  for (const p of payloads) {
    assert.equal(p.browserCore, 'Chromium');
    assert.equal(JSON.stringify(p.browserSettings), JSON.stringify({ engineMode: 'engine' }));
    assert.equal(p.antidetectEngine, true);
  }
});

test('browser firefox: Firefox core, Auto version, no Chrome brand, no engine, no version spread', async () => {
  const { payloads } = await runBatch({ browser: 'firefox' });
  assert.equal(payloads.length, 3);
  for (const p of payloads) {
    assert.equal(p.browserCore, 'Firefox');
    assert.equal(p.browserVersion, 'Auto');
    assert.ok(!('browserBrand' in p) || p.browserBrand === undefined);
    assert.equal(p.antidetectEngine, false);
    assert.ok(!('browserSettings' in p));
    assert.equal(p.deviceClass, 'desktop');
    assert.ok(p.webglRenderer, 'still gets a generated hardware fingerprint');
  }
  // A pinned Chrome version means nothing to Firefox.
  const pinned = await runBatch({ browser: 'firefox', browserVersion: '131' });
  for (const p of pinned.payloads) assert.equal(p.browserVersion, 'Auto');
});

test('browser firefox with a mobile device class is refused before anything is created', async () => {
  await assert.rejects(runBatch({ browser: 'firefox', deviceClass: 'mobile' }), /Mobile profiles need a Chromium browser/);
  const { payloads } = await runBatch({ browser: 'chrome', deviceClass: 'mobile' });
  assert.equal(payloads.length, 3, 'a mobile chrome batch is still fine');
});

test('SOCKS4 proxies are left out for Chromium choices but kept for Firefox', async () => {
  const proxies = [{ id: 1, type: 'HTTP', host: 'h', port: 1 }];
  const chrome = await runBatch({ browser: 'chrome', proxyMode: 'unique', verifyProxies: false }, { proxies });
  assert.ok(JSON.stringify(chrome.finds[0]).includes('"in":["HTTP","SOCKS5"]'), 'Chromium choice restricts the proxy types');
  const ff = await runBatch({ browser: 'firefox', proxyMode: 'unique', verifyProxies: false }, { proxies });
  assert.ok(!JSON.stringify(ff.finds[0]).includes('SOCKS5'), 'no type restriction for Firefox');
  const pasteLines = 'socks4://1.1.1.1:1080\n2.2.2.2:8080';
  const pf = await runBatch({ browser: 'firefox', proxyMode: 'paste', proxyList: pasteLines });
  assert.equal(pf.r.availableProxies, 2);
  const pc = await runBatch({ browser: 'chrome', proxyMode: 'paste', proxyList: pasteLines });
  assert.equal(pc.r.availableProxies, 1);
});

test('resolveEngineMode: auto follows the global toggle or the profile flag, as before', () => {
  for (const mode of [undefined, 'auto', 'garbage']) {
    const pb = mode === undefined ? {} : { engineMode: mode };
    assert.equal(resolveEngineMode(false, { antidetectEngine: false }, pb), false);
    assert.equal(resolveEngineMode(true, { antidetectEngine: false }, pb), true);
    assert.equal(resolveEngineMode(false, { antidetectEngine: true }, pb), true);
    assert.equal(resolveEngineMode(true, { antidetectEngine: true }, pb), true);
  }
  assert.equal(resolveEngineMode(false, {}, undefined), false);
  assert.equal(resolveEngineMode(true, null, null), true);
});

test('resolveEngineMode: chrome beats the global toggle and the profile flag, engine always wins', () => {
  assert.equal(resolveEngineMode(true, { antidetectEngine: false }, { engineMode: 'chrome' }), false);
  assert.equal(resolveEngineMode(true, { antidetectEngine: true }, { engineMode: 'chrome' }), false);
  assert.equal(resolveEngineMode(false, { antidetectEngine: false }, { engineMode: 'engine' }), true);
});

test('the launch reads engineMode from the profile settings and uses resolveEngineMode', () => {
  assert.match(IPC, /browserSettings\.profileEngineMode = perProfileBrowser\.engineMode;/);
  assert.match(read('src', 'main', 'browserEngine.js'), /resolveEngineMode\(browserSettings\.antidetectEngine === true, profile, \{ engineMode: browserSettings\.profileEngineMode \}\)/);
});

test('every locale has the new Quick generate and editor strings', () => {
  const dir = path.join(ROOT, 'src', 'renderer', 'i18n', 'locales');
  const en = (f) => JSON.parse(fs.readFileSync(path.join(dir, 'en', f), 'utf8'));
  const quickKeys = ['browser', 'browserAuto', 'browserChrome', 'browserEngine', 'browserFirefox', 'browserHintAuto', 'browserHintChrome', 'browserHintEngine', 'browserHintFirefox', 'browserFirefoxMobile'];
  const editorKeys = ['engineModeAuto', 'engineModeEngine', 'engineModeChrome', 'engineModeAutoHelp', 'engineModeEngineHelp', 'engineModeChromeHelp'];
  const langs = fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory());
  assert.equal(langs.length, 18);
  for (const lang of langs) {
    const q = JSON.parse(fs.readFileSync(path.join(dir, lang, 'cmpModalsC.json'), 'utf8')).quickGenerate;
    const g = JSON.parse(fs.readFileSync(path.join(dir, lang, 'profiles.json'), 'utf8')).general;
    for (const k of quickKeys) assert.ok(q[k], `${lang} quickGenerate.${k}`);
    for (const k of editorKeys) assert.ok(g[k], `${lang} general.${k}`);
    if (lang !== 'en') {
      assert.notEqual(q.browserFirefoxMobile, en('cmpModalsC.json').quickGenerate.browserFirefoxMobile, `${lang} is translated`);
      assert.notEqual(g.engineModeChromeHelp, en('profiles.json').general.engineModeChromeHelp, `${lang} is translated`);
    }
  }
});
