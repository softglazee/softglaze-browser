'use strict';
// Cloud phones (src/main/cloudPhones) against local copies of both providers' APIs: requests are signed as their docs say, keys never
// leave main, members reach linked phones only, nothing is bought, and the feature is off by default.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createCloudPhonesHandlers, CLOUD_PHONES_CALL } = require('../src/main/cloudPhones/register');
const { CLOUD_PHONES_FOR_ALL, phonesEnabled } = require('../src/main/cloudPhones/flag');
const { hostAllowed, createHttp } = require('../src/main/cloudPhones/http');
const { createScreenWindows } = require('../src/main/cloudPhones/screenWindow');
const vmos = require('../src/main/cloudPhones/providers/vmos');

const TOKEN = 'geelark-token-abcdef123456';
const AK = 'vmos-access-key-1'; const SK = 'vmos-secret-key-2';
const SCREEN = 'https://speedup.geelark.com/phone-api?token=screen-secret';
const ROOT = path.join(__dirname, '..');

async function fakeProviders(t) {
  const calls = [];
  const gl = [
    { id: 'g1', serialName: 'Emily phone', status: 2, chargeMode: 0, equipmentInfo: { countryName: 'US', osVersion: 'Android 14', deviceBrand: 'Pixel', deviceModel: '8' } },
    { id: 'g2', serialName: 'Ali phone', status: 0, chargeMode: 1, monthlyExpire: 1900000000 }
  ];
  const vm = [{ padCode: 'AC1', padName: 'V08', cvmStatus: 100, androidVersion: '13', signExpirationTime: 1900000000000 }];
  const fail = {}; // path -> code
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const provider = req.headers['x-provider-host']; const data = JSON.parse(body || '{}');
      calls.push({ provider, path: req.url, data, headers: req.headers });
      const send = (o, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (provider === 'openapi.geelark.com') {
        if (req.headers.authorization !== `Bearer ${TOKEN}`) return send({ code: 40003, msg: 'signature' });
        assert.match(req.headers.traceid, /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-/);
        if (fail[req.url]) return send({ code: fail[req.url], msg: 'x' });
        if (req.url === '/open/v1/phone/list') return send({ code: 0, data: { total: gl.length, page: data.page, pageSize: data.pageSize, items: gl.slice(0, data.pageSize) } });
        const p = gl.find((x) => x.id === (data.id || data.ids[0]));
        if (!p) return send({ code: 40009, data: { failDetails: [{ id: data.ids[0], code: 42001 }] } });
        if (req.url === '/open/v1/phone/start') {
          if (p.fail) return send({ code: 40006, data: { successDetails: [], failDetails: [{ id: p.id, code: p.fail, msg: 'x' }] } });
          p.status = 0; return send({ code: 0, data: { successDetails: [{ id: p.id, url: p.url || SCREEN }], failDetails: [] } });
        }
        if (req.url === '/open/v1/phone/stop') { p.status = 2; return send({ code: 0, data: { successDetails: [], failDetails: [] } }); }
        if (req.url === '/open/v1/phone/detail/update') return send({ code: 0 });
        return send({ code: 40005 });
      }
      const ts = req.headers['x-timestamp'];
      const want = crypto.createHash('sha256').update(SK + ts + req.url + body).digest('hex');
      if (req.headers['x-access-key'] !== AK) return send({ code: 2031 });
      if (req.headers['x-sign'] !== want || !/^\d{10}$/.test(ts)) return send({ code: 2019 });
      if (fail[req.url]) return send({ code: fail[req.url] });
      if (req.url.endsWith('/userPadList')) return send({ code: 200, hasNext: false, data: vm });
      return send({ code: 200, data: null });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  // The adapters may only call their own https host; the test sends that call to the local server.
  const fetchLocal = (url, init) => {
    const u = new URL(url); assert.equal(u.protocol, 'https:');
    return fetch(`http://127.0.0.1:${server.address().port}${u.pathname}`, { ...init, headers: { ...init.headers, 'x-provider-host': u.hostname } });
  };
  return { calls, fetchLocal, gl, fail, vm };
}

async function setup(t, { owner = true, manage = true, mine = [] } = {}) {
  const fake = await fakeProviders(t);
  const who = { owner, manage, mine };
  const store = new Map(); const opened = []; const closed = [];
  const h = createCloudPhonesHandlers({
    isCertifiedOwner: async () => who.owner,
    settings: { read: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : undefined), write: async (k, v) => { store.set(k, JSON.stringify(v)); } },
    secretStore: { seal: (s) => `enc:v1:${Buffer.from(s).toString('base64')}`, open: (s) => Buffer.from(s.slice(7), 'base64').toString() },
    fetch: fake.fetchLocal,
    canManage: async () => who.manage,
    canUseProfile: async (id) => who.manage || who.mine.includes(id),
    profileTitles: async (ids) => new Map(ids.map((id) => [id, `Profile ${id}`])),
    proxyFor: async (id) => { if (id === 9) return { type: 'SOCKS4', host: 'h', port: 1 }; return { type: 'SOCKS5', host: 'proxy.example', port: 1080, username: 'u', password: 'proxy-secret' }; },
    openScreen: async (s) => { opened.push(s); }, closeScreen: (k) => closed.push(k)
  });
  const call = (op, args) => h.call({ op, args });
  const both = async () => { await call('connect', { provider: 'geelark', secrets: { token: TOKEN } }); await call('connect', { provider: 'vmos', secrets: { accessKey: AK, secretKey: SK } }); fake.calls.length = 0; };
  return { ...fake, who, store, opened, closed, call, both };
}
const rejects = (p, code) => assert.rejects(p, (e) => { assert.equal(e.code, `PHONES_${code}`); return true; });

test('the feature is off by default: only the certified owner has it, and main refuses the rest', async (t) => {
  assert.equal(CLOUD_PHONES_FOR_ALL, false);
  assert.equal(phonesEnabled(false), false); assert.equal(phonesEnabled(undefined), false); assert.equal(phonesEnabled(true), true);
  const s = await setup(t, { owner: false });
  assert.deepEqual(await s.call('state'), { enabled: false });
  for (const op of ['connect', 'list', 'start', 'stopAll', 'open', 'setProxy']) await rejects(s.call(op, { provider: 'geelark', phoneId: 'g1' }), 'OFF');
  assert.equal(s.calls.length, 0);
});

test('connect tests the key, seals it, and never gives it back; a wrong key is not saved', async (t) => {
  const s = await setup(t);
  await rejects(s.call('connect', { provider: 'geelark', secrets: { token: 'short' } }), 'KEY_FORMAT');
  await rejects(s.call('connect', { provider: 'geelark', secrets: { token: 'wrong-token-000000' } }), 'KEY');
  await rejects(s.call('connect', { provider: 'vmos', secrets: { accessKey: AK, secretKey: 'wrong-secret' } }), 'KEY');
  assert.equal(s.store.size, 0);
  const answers = [await s.call('connect', { provider: 'geelark', secrets: { token: TOKEN } }), await s.call('connect', { provider: 'vmos', secrets: { accessKey: AK, secretKey: SK } }), await s.call('state'), await s.call('list'), await s.call('start', { provider: 'geelark', phoneId: 'g1' })];
  const seen = JSON.stringify(answers);
  for (const secret of [TOKEN, AK, SK, 'enc:v1:', 'screen-secret', 'speedup.geelark']) assert.ok(!seen.includes(secret), `${secret} reached the page`);
  const saved = [...s.store.values()].join('');
  for (const secret of [TOKEN, AK, SK, 'screen-secret']) assert.ok(!saved.includes(secret), 'stored in the clear');
});

test('errors carry a code and no secret', async (t) => {
  const s = await setup(t); await s.both();
  for (const [code, want] of [[41001, 'CREDIT'], [47002, 'CAPACITY'], [43007, 'BUSY'], [45002, 'PROXY'], [43004, 'EXPIRED'], [99999, 'PROVIDER']]) {
    s.gl[0].fail = code;
    await assert.rejects(s.call('start', { provider: 'geelark', phoneId: 'g1' }), (e) => { assert.equal(e.code, `PHONES_${want}`); assert.ok(!`${e.message}${e.stack}`.includes(TOKEN)); return true; });
  }
  s.fail['/vcpcloud/api/padApi/timingPadOn'] = 120007;
  await rejects(s.call('start', { provider: 'vmos', phoneId: 'AC1' }), 'ALWAYS_ON');
  s.fail['/vcpcloud/api/padApi/userPadList'] = 1116;
  const l = await s.call('list');
  assert.equal(l.errors.vmos, 'PHONES_IP_LIST'); assert.equal(l.phones.length, 2, 'one provider failing keeps the other list');
});

test('after a refused key nothing more is sent until a new key is saved', async (t) => {
  const s = await setup(t); await s.both();
  s.fail['/open/v1/phone/list'] = 40003;
  assert.equal((await s.call('list')).errors.geelark, 'PHONES_KEY');
  delete s.fail['/open/v1/phone/list'];
  const n = s.calls.filter((c) => c.provider === 'openapi.geelark.com').length;
  assert.equal((await s.call('list')).errors.geelark, 'PHONES_KEY');
  assert.equal(s.calls.filter((c) => c.provider === 'openapi.geelark.com').length, n);
  await s.call('connect', { provider: 'geelark', secrets: { token: TOKEN } });
  assert.deepEqual((await s.call('list')).errors, {});
});

test('list, start, stop and stop all; opening never starts a phone that is off', async (t) => {
  const s = await setup(t); await s.both();
  let { phones } = await s.call('list');
  assert.deepEqual(phones.map((p) => [p.provider, p.id, p.status, p.billing]), [['geelark', 'g2', 'on', 'month'], ['geelark', 'g1', 'off', 'minute'], ['vmos', 'AC1', 'on', 'unknown']]);
  await rejects(s.call('open', { provider: 'geelark', phoneId: 'g1' }), 'NOT_RUNNING');
  await rejects(s.call('open', { provider: 'vmos', phoneId: 'AC1' }), 'NO_SCREEN');
  assert.ok(!s.calls.some((c) => c.path.endsWith('/start')));
  assert.deepEqual(await s.call('start', { provider: 'geelark', phoneId: 'g1' }), { started: true, canOpen: true });
  await s.call('open', { provider: 'geelark', phoneId: 'g1' });
  assert.equal(s.opened[0].url, SCREEN); assert.equal(s.calls.filter((c) => c.path.endsWith('/start')).length, 1);
  phones = (await s.call('list')).phones;
  assert.ok(phones.find((p) => p.id === 'g1').startedAt);
  s.fail['/vcpcloud/api/padApi/timingPadOff'] = 120007;
  assert.deepEqual(await s.call('stopAll'), { stopped: 2, alwaysOn: 1, failed: [], unread: [] });
  assert.ok(s.closed.includes('geelark:g1'));
  const off = s.calls.find((c) => c.path.endsWith('/timingPadOff'));
  assert.equal(off.data.isBackUp, 1, 'what is on the phone is kept');
});

test('a screen address outside the provider is never opened', async (t) => {
  const s = await setup(t); await s.both();
  s.gl[1].url = 'https://geelark.com.evil.example/phone';
  await rejects(s.call('open', { provider: 'geelark', phoneId: 'g2' }), 'NO_SCREEN');
  assert.equal(s.opened.length, 0);
  const ok = ['.geelark.com', 'geelark.com'];
  for (const bad of ['http://speedup.geelark.com/', 'https://evilgeelark.com/', 'https://u:p@speedup.geelark.com/', 'https://speedup.geelark.com:8443/', 'file:///c:/x', 'javascript:alert(1)', '']) assert.equal(hostAllowed(bad, ok), false, bad);
  assert.equal(hostAllowed(SCREEN, ok), true);
});

test('proxy: sent in each provider\'s own form, the password only to the provider', async (t) => {
  const s = await setup(t); await s.both();
  const r = [await s.call('setProxy', { provider: 'geelark', phoneId: 'g1', proxyId: 4 }), await s.call('setProxy', { provider: 'vmos', phoneId: 'AC1', proxyId: '4' })];
  assert.ok(!JSON.stringify([r, await s.call('list'), [...s.store.values()]]).includes('proxy-secret'));
  assert.deepEqual(s.calls.find((c) => c.path.endsWith('/detail/update')).data, { id: 'g1', proxyConfig: { typeId: 1, server: 'proxy.example', port: 1080, username: 'u', password: 'proxy-secret' } });
  const v = s.calls.find((c) => c.path.endsWith('/setProxy')).data;
  assert.equal(v.proxyName, 'socks5'); assert.equal(v.enable, true);
  await rejects(s.call('setProxy', { provider: 'geelark', phoneId: 'g1', proxyId: 9 }), 'PROXY_TYPE');
  await s.call('setProxy', { provider: 'geelark', phoneId: 'g1', proxyId: null });
  assert.deepEqual(s.calls.at(-1).data.proxyConfig, { typeId: -1 });
});

test('members: only phones linked to their profiles, and no keys, links or proxies', async (t) => {
  const s = await setup(t); await s.both();
  await s.call('link', { provider: 'geelark', phoneId: 'g1', profileId: 7 });
  s.who.manage = false; s.who.mine = [7];
  const { phones } = await s.call('list');
  assert.deepEqual(phones.map((p) => [p.id, p.profileTitle, p.proxyId]), [['g1', 'Profile 7', null]]);
  await s.call('start', { provider: 'geelark', phoneId: 'g1' });
  for (const op of ['start', 'stop', 'open']) await rejects(s.call(op, { provider: 'geelark', phoneId: 'g2' }), 'FORBIDDEN');
  await rejects(s.call('connect', { provider: 'geelark', secrets: { token: TOKEN } }), 'FORBIDDEN');
  await rejects(s.call('disconnect', { provider: 'geelark' }), 'FORBIDDEN');
  await rejects(s.call('link', { provider: 'geelark', phoneId: 'g2', profileId: 7 }), 'FORBIDDEN');
  await rejects(s.call('setProxy', { provider: 'geelark', phoneId: 'g1', proxyId: 4 }), 'FORBIDDEN');
  assert.deepEqual(await s.call('stopAll'), { stopped: 1, alwaysOn: 0, failed: [], unread: [] });
  s.who.mine = [];
  assert.equal((await s.call('list')).phones.length, 0);
  s.who.manage = true;
  await s.call('disconnect', { provider: 'geelark' });
  assert.ok(![...s.store.values()].join('').includes('g1'));
});

test('unknown requests, providers and phone ids are refused', async (t) => {
  const s = await setup(t); await s.both();
  for (const op of ['constructor', 'create', 'buy', '__proto__', '']) await rejects(s.call(op, {}), 'UNKNOWN');
  await rejects(s.call('start', { provider: 'other', phoneId: 'g1' }), 'UNKNOWN');
  await rejects(s.call('start', { provider: 'geelark', phoneId: '../x' }), 'GONE');
});

test('calls: a limit a minute, a time limit, no redirects', async () => {
  let n = 0; let init = null; let now = 0;
  const post = createHttp({ apiHost: 'api.example', perMinute: 2, now: () => now, fetch: async (_u, i) => { n += 1; init = i; return new Response('{"code":0}'); } });
  await post('/a', { headers: {}, body: '{}' }); await post('/a', { headers: {}, body: '{}' });
  await rejects(post('/a', { headers: {}, body: '{}' }), 'RATE');
  assert.equal(n, 2); assert.equal(init.redirect, 'error'); assert.ok(init.signal);
  now = 60001; await post('/a', { headers: {}, body: '{}' });
  const slow = createHttp({ apiHost: 'api.example', timeoutMs: 20, fetch: (_u, i) => new Promise((_r, no) => { const hold = setTimeout(() => {}, 1000); i.signal.addEventListener('abort', () => { clearTimeout(hold); no(i.signal.reason); }); }) });
  await rejects(slow('/a', { headers: {}, body: '{}' }), 'TIMEOUT');
  const html = createHttp({ apiHost: 'api.example', fetch: async () => new Response('<html>', { status: 502 }) });
  await rejects(html('/a', { headers: {}, body: '{}' }), 'PROVIDER');
});

test('VMOS supplierType: 6 is paid by the minute, others are always on, no field leaves it to their answer', async (t) => {
  const s = await setup(t); await s.both();
  const row = (padCode, extra) => ({ padCode, padName: padCode, cvmStatus: 100, ...extra });
  s.vm.splice(0, s.vm.length, row('ACN1', { supplierType: '6' }), row('MONTH', { supplierType: 1, signExpirationTime: 1900000000000 }), row('OLD', {}));
  const { phones } = await s.call('list');
  assert.deepEqual(phones.filter((p) => p.provider === 'vmos').map((p) => [p.id, p.billing, p.power]), [['ACN1', 'minute', undefined], ['MONTH', 'month', false], ['OLD', 'unknown', undefined]]);
  const r = await s.call('stopAll');
  assert.equal(r.alwaysOn, 1); assert.equal(r.stopped, 3, 'g2, ACN1 and OLD');
  assert.deepEqual(s.calls.filter((c) => c.path.endsWith('/timingPadOff')).map((c) => c.data.padCodes[0]), ['ACN1', 'OLD']);
});

test('VMOS signature: sha256 of secret, time, path and body', () => {
  assert.equal(vmos.sign('sk', '1700000000', '/p', '{}'), crypto.createHash('sha256').update('sk1700000000/p{}').digest('hex'));
});

test('no code path creates, buys, renews or deletes a phone', () => {
  const dir = path.join(ROOT, 'src/main/cloudPhones');
  const src = ['service.js', 'register.js', 'providers/geelark.js', 'providers/vmos.js', 'providers/duoplus.js'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  assert.doesNotMatch(src, /addNew|createMoneyOrder|createByTimingOrder|phone\/delete|Order'|renew\(|open\/v1\/pay|call\('[^']*(buy|renew|reset|delete|factory|purchase|initProxy|restart)/i);
});

test('the screen window: sandbox, own throw-away session, provider hosts only, nothing granted', async () => {
  const made = []; const ses = { on: (e, f) => { ses[e] = f; }, setPermissionRequestHandler: (f) => { ses.ask = f; }, setPermissionCheckHandler: (f) => { ses.check = f; } };
  class Win {
    constructor(o) { this.o = o; this.ev = {}; const wc = { ev: {}, on: (e, f) => { wc.ev[e] = f; }, setWindowOpenHandler: (f) => { wc.popup = f; } }; this.webContents = wc; made.push(this); }
    on(e, f) { this.ev[e] = f; } isDestroyed() { return false; } isMinimized() { return false; } show() {} focus() { this.focused = true; } close() { this.ev.closed(); }
    async loadURL(u) { this.url = u; }
  }
  const w = createScreenWindows({ BrowserWindow: Win, session: { fromPartition: (p) => { ses.name = p; return ses; } } });
  const hosts = ['.geelark.com'];
  await assert.rejects(w.show({ key: 'k', url: 'https://evil.example/', hosts, title: 'x' }));
  await w.show({ key: 'k', url: SCREEN, hosts, title: 'Phone' });
  const { webPreferences: p } = made[0].o;
  assert.deepEqual([p.sandbox, p.contextIsolation, p.nodeIntegration, p.preload, p.webviewTag], [true, true, false, undefined, false]);
  assert.ok(!ses.name.startsWith('persist:'));
  for (const x of ['media', 'geolocation', 'notifications', 'clipboard-read', 'openExternal', 'hid']) { let ok = null; ses.ask(null, x, (v) => { ok = v; }); assert.equal(ok, false, x); assert.equal(ses.check(null, x), false); }
  assert.deepEqual(made[0].webContents.popup(), { action: 'deny' });
  const go = (u) => { let stopped = false; made[0].webContents.ev['will-navigate']({ preventDefault: () => { stopped = true; } }, u); return !stopped; };
  assert.equal(go('https://evil.example/'), false); assert.equal(go('https://mobile.geelark.com/x'), true);
  await w.show({ key: 'k', url: SCREEN, hosts, title: 'Phone' });
  assert.equal(made.length, 1); assert.equal(made[0].focused, true);
  w.close('k');
});

test('the channel is the same in main and preload, and every error has a text', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  for (const f of ['src/main/ipcHandlers.js', 'src/preload/preload.js']) assert.ok(read(f).includes(`CLOUD_PHONES_CALL: '${CLOUD_PHONES_CALL}'`), f);
  const texts = JSON.parse(read('src/renderer/i18n/locales/en/cloudPhones.json'));
  const src = ['service.js', 'register.js', 'http.js', 'providers/geelark.js', 'providers/vmos.js', 'providers/duoplus.js'].map((f) => read(`src/main/cloudPhones/${f}`)).join('\n');
  const codes = new Set([...src.matchAll(/PhoneError\('([A-Z_]+)'/g), ...src.matchAll(/\d+: '([A-Z_]+)'/g)].map((m) => m[1]).filter((c) => c !== 'UNKNOWN'));
  assert.ok(codes.size > 15);
  for (const c of codes) assert.ok(texts.errors[c], `errors.${c}`);
  assert.doesNotMatch(JSON.stringify(texts), /undetect|antidetect|never banned|no ban|—/i);
});
