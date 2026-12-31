// DuoPlus (src/main/cloudPhones/providers/duoplus.js and the share screen in service.js) against a local copy of their API,
// as help.duoplus.net/docs describes it: one request a second for each interface, code 200 / 401, "success" and "fail" lists.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createCloudPhonesHandlers } = require('../src/main/cloudPhones/register');
const { createScreenWindows } = require('../src/main/cloudPhones/screenWindow');
const duoplus = require('../src/main/cloudPhones/providers/duoplus');

const KEY = 'duoplus-key-abcdef123456';
let keys = 0; // each test its own key: the one-a-second queue is kept per key

async function fakeDuoPlus(t, { time } = {}) {
  const calls = [];
  const state = {
    key: `${KEY}-${keys += 1}`,
    phones: [
      { id: 'd1', name: 'Emily', status: 2, os: 'Android 12', area: 'US', expired_at: '2027-06-10 19:14:56' },
      { id: 'd2', name: 'Ali', status: 1, os: 'Android 11', expired_at: '2027-06-10 19:14:56' }
    ],
    proxies: [], shares: new Map(), refuse: new Set(), hang: new Set(), broken: new Set(), link: null, tooFast: 0, last: new Map()
  };
  const answer = (path, data) => {
    const find = (id) => state.phones.find((p) => p.id === id);
    const split = (list, to) => {
      const success = []; const fail = [];
      for (const id of list) { const p = find(id); if (p && !state.refuse.has(id) && ![0, 3, 4, 12].includes(p.status)) { p.status = to; success.push(id); } else fail.push(id); }
      return { success, fail };
    };
    if (path === 'cloudPhone/list') {
      let rows = state.phones;
      if (data.image_id) rows = rows.filter((p) => data.image_id.includes(p.id));
      if (data.share_status) rows = rows.filter((p) => state.shares.has(p.id));
      const size = data.pagesize || 10; const page = data.page || 1;
      return { list: rows.slice((page - 1) * size, page * size), page, pagesize: size, total: rows.length, total_page: Math.ceil(rows.length / size) };
    }
    if (path === 'cloudPhone/status') return { list: state.phones.filter((p) => data.image_ids.includes(p.id)).map((p) => ({ id: p.id, name: p.name, status: p.status })) };
    if (path === 'cloudPhone/powerOn') return state.poor ? { success: [], fail: data.image_ids, fail_reason: Object.fromEntries(data.image_ids.map((id) => [id, 'Insufficient balance.'])) } : split(data.image_ids, 1);
    if (path === 'cloudPhone/powerOff') { assert.ok(data.image_ids.length <= 20, '20 at most'); return split(data.image_ids, 2); }
    if (path === 'proxy/list') return { list: state.proxies.map(({ password, ...p }) => p), page: 1, total_page: 1 };
    if (path === 'proxy/add') {
      const x = data.proxy_list[0];
      if (/["' ]/.test(x.password || '')) return { success: [], fail: [{ index: 0, message: 'bad password' }] };
      const id = `px${state.proxies.length + 1}`;
      state.proxies.push({ ...x, id, port: String(x.port) });
      return { success: [{ index: 0, id }], fail: [] };
    }
    if (path === 'proxy/update') {
      Object.assign(state.proxies.find((p) => p.id === data.id), data, { port: String(data.port) });
      const on = state.phones.filter((p) => p.proxy === data.id); // seen 31 Dec 2026: they are set up again at once
      for (const p of on) p.busy = true;
      return { message: 'success', result: { success: on.map((p) => p.id), fail: [], fail_reason: {} } };
    }
    if (path === 'cloudPhone/update') { const x = data.images[0];
      if (find(x.image_id).busy) return { success: [], fail: [x.image_id], fail_reason: { [x.image_id]: 'The cloud phone is being configured and cannot be operated, please wait and try again.' } };
      find(x.image_id).proxy = x.proxy.id; return { success: [x.image_id], fail: [] };
    }
    if (path === 'cloudPhone/proxySwitch') {
      const p = find(data.image_ids[0]);
      if (p.status !== 1) return { success: [], fail: [p.id], fail_reason: { [p.id]: 'The cloud phone is not turned on yet' } }; // seen 31 Dec 2026
      if (p.busyFor > 0) { p.busyFor -= 1; return { success: [], fail: [p.id], fail_reason: { [p.id]: 'The cloud phone is being configured and cannot be operated, please wait and try again.' } }; }
      p.proxyOn = data.status; return { success: data.image_ids, fail: [] };
    }
    if (path === 'cloudPhone/share') {
      const out = {};
      for (const { image_ids, config } of data.share) {
        for (const id of image_ids) {
          if (config.share_status === 1) {
            assert.match(config.share_code, /^(?=.*\d)(?=.*[a-z])(?=.*[A-Z])[A-Za-z0-9]{8,20}$/);
            state.shares.set(id, config.share_code);
            out[id] = state.link ? state.link(id, config.share_code) : `https://my.duoplus.net/share?id=${id}#password=${config.share_code}`;
          } else { state.shares.delete(id); out[id] = ''; }
        }
      }
      return out;
    }
    throw new Error(`a call the app must not make: ${path}`);
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const path = req.url.replace('/api/v1/', ''); const data = JSON.parse(body || '{}');
      calls.push({ path, data, headers: req.headers });
      const send = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.headers['duoplus-api-key'] !== state.key) return send({ code: 401, message: 'no' });
      const at = time ? time() : Date.now();
      if (state.last.has(path) && at - state.last.get(path) < 1000) { state.tooFast += 1; return send({ code: 429, message: 'too fast' }); }
      state.last.set(path, at);
      if (state.hang.has(path)) return undefined;
      if (state.broken.has(path)) return send({ code: 500, message: 'x' });
      return send({ code: 200, message: 'Success', data: answer(path, data) });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const fetchLocal = (url, init) => {
    const u = new URL(url); assert.equal(u.protocol, 'https:'); assert.equal(u.hostname, 'openapi.duoplus.net');
    return fetch(`http://127.0.0.1:${server.address().port}${u.pathname}`, init);
  };
  return { calls, fetchLocal, state, of: (path) => calls.filter((c) => c.path === path) };
}

// A clock that only moves when something waits, so the one-a-second rule costs no real time.
function clock() {
  let t = 1900000000000 - 100000000;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}

async function setup(t, { store = new Map(), fake = null, owner = true, connect = true, focus = true } = {}) {
  const time = clock();
  const api = fake || await fakeDuoPlus(t, { time: time.now });
  const windows = []; const closed = [];
  const who = { owner };
  const h = createCloudPhonesHandlers({
    isCertifiedOwner: async () => who.owner,
    settings: { read: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : undefined), write: async (k, v) => { store.set(k, JSON.stringify(v)); } },
    secretStore: { seal: (s) => `enc:v1:${Buffer.from(s).toString('base64')}`, open: (s) => Buffer.from(s.slice(7), 'base64').toString() },
    fetch: api.fetchLocal, now: time.now, sleep: time.sleep,
    canManage: async () => true, canUseProfile: async () => true, profileTitles: async () => new Map(),
    proxyFor: async (id) => ({ type: id === 9 ? 'SOCKS4' : 'SOCKS5', host: 'proxy.example', port: 1080, username: 'u', password: id === 8 ? 'has space' : 'proxy-secret' }),
    openScreen: async (s) => { windows.push(s); }, closeScreen: (k) => closed.push(k), focusScreen: () => focus
  });
  const call = (op, args) => h.call({ op, args });
  if (connect) { await call('connect', { provider: 'duoplus', secrets: { apiKey: api.state.key } }); api.calls.length = 0; }
  const saved = () => JSON.parse(store.get('cloudPhones') || '{}');
  return { ...api, fake: api, h, who, store, windows, closed, call, saved, time };
}
const rejects = (p, code) => assert.rejects(p, (e) => { assert.equal(e.code, `PHONES_${code}`, e.message); return true; });
const phone = (id) => ({ provider: 'duoplus', phoneId: id });
const settled = async (h) => { await h.service.cleanup(); }; // waits for the share queue

test('key: sent in DuoPlus-API-Key with Lang en, sealed, never returned; a wrong one is refused and not saved', async (t) => {
  const s = await setup(t, { connect: false });
  await rejects(s.call('connect', { provider: 'duoplus', secrets: { apiKey: 'wrong-key-000000' } }), 'KEY');
  assert.equal(s.store.size, 0);
  const answers = [await s.call('connect', { provider: 'duoplus', secrets: { apiKey: s.state.key } }), await s.call('list')];
  assert.ok(!JSON.stringify([answers, [...s.store.values()]]).includes(s.state.key));
  assert.equal(s.calls.at(-1).headers.lang, 'en');
  assert.equal(s.calls.at(-1).headers['content-type'], 'application/json');
  const good = s.state.key; s.state.key = 'changed';
  assert.equal((await s.call('list')).errors.duoplus, 'PHONES_KEY');
  const n = s.calls.length;
  assert.equal((await s.call('list')).errors.duoplus, 'PHONES_KEY');
  assert.equal(s.calls.length, n, 'nothing more is sent after a refused key');
  s.state.key = good;
});

test('list: every status of theirs, all pages, the day it is paid until', async (t) => {
  const s = await setup(t);
  s.state.phones = [0, 1, 2, 3, 4, 10, 11, 12, 77].map((status) => ({ id: `s${status}`, name: `n${String(status).padStart(2, '0')}`, status }));
  for (let i = 0; i < 120; i += 1) s.state.phones.push({ id: `x${i}`, name: `z${i}`, status: 2 });
  const { phones } = await s.call('list');
  assert.equal(phones.length, 129);
  assert.deepEqual(phones.slice(0, 9).map((p) => p.status), ['setup', 'on', 'off', 'expired', 'overdue', 'starting', 'configuring', 'failed', 'unknown']);
  assert.equal(s.of('cloudPhone/list').length, 2);
  s.state.phones = [{ id: 'S1', name: 'real', status: 2, os: 'Android 15(Pro)', area: 'Australia(AU)', region: 'hk2', expired_at: '1801296280' }]; // a real answer, 31 Dec 2026
  const [real] = (await s.call('list')).phones;
  assert.equal(real.expiresAt, '2027-01-30T08:04:40.000Z'); assert.equal(real.country, 'Australia(AU)');
  assert.equal(s.state.tooFast, 0);
});

test('one request a second for each interface, other interfaces do not wait (real clock)', async (t) => {
  const fake = await fakeDuoPlus(t);
  const client = duoplus.create({ secrets: { apiKey: fake.state.key }, fetch: fake.fetchLocal });
  const t0 = Date.now();
  await Promise.all([client.list(), client.list(), client.list(), client.stop('d2')]);
  const took = Date.now() - t0;
  assert.equal(fake.state.tooFast, 0);
  assert.ok(took >= 2000 && took < 3500, `${took} ms`);
  assert.equal(fake.calls.findIndex((c) => c.path === 'cloudPhone/powerOff') < 2, true, 'another interface goes at once');
  // A second client with the same key (the key saved again) still waits its turn.
  await duoplus.create({ secrets: { apiKey: fake.state.key }, fetch: fake.fetchLocal }).list();
  assert.equal(fake.state.tooFast, 0);
});

test('start and stop, and why a phone was not started', async (t) => {
  const s = await setup(t);
  await s.call('start', phone('d1'));
  assert.deepEqual(s.of('cloudPhone/powerOn')[0].data, { image_ids: ['d1'] });
  await s.call('stop', phone('d1'));
  await s.call('stop', phone('d1')); // off already: fine
  for (const [status, code] of [[0, 'SETUP'], [12, 'SETUP'], [3, 'EXPIRED'], [4, 'EXPIRED']]) {
    s.state.phones[0].status = status;
    await rejects(s.call('start', phone('d1')), code);
  }
  s.state.phones[0].status = 2; s.state.refuse.add('d1');
  await rejects(s.call('start', phone('d1')), 'REFUSED');
  s.state.refuse.clear(); s.state.poor = true;
  await rejects(s.call('start', phone('d1')), 'CREDIT');
  s.state.poor = false;
  await rejects(s.call('start', phone('nope')), 'GONE');
});

test('stop all: 20 a request, and a partly failed batch names the phones that stayed on', async (t) => {
  const s = await setup(t);
  s.state.phones = Array.from({ length: 45 }, (_, i) => ({ id: `p${i}`, name: `phone ${String(i).padStart(2, '0')}`, status: 1 }));
  s.state.refuse.add('p3'); s.state.refuse.add('p41');
  const r = await s.call('stopAll');
  assert.equal(r.stopped, 43);
  assert.deepEqual(r.failed.map((f) => f.name), ['phone 03', 'phone 41']);
  assert.deepEqual(s.of('cloudPhone/powerOff').map((c) => c.data.image_ids.length), [20, 20, 5]);
  assert.equal(s.state.tooFast, 0);
  s.state.broken.add('cloudPhone/powerOff');
  const again = await s.call('stopAll');
  assert.equal(again.stopped, 0); assert.equal(again.failed.length, 2);
});

test('proxy: added once, then found again; one the person added is left as it is', async (t) => {
  const s = await setup(t);
  await Promise.all([s.call('setProxy', { ...phone('d1'), proxyId: 4 }), s.call('setProxy', { ...phone('d2'), proxyId: 4 })]);
  await s.call('setProxy', { ...phone('d1'), proxyId: 4 });
  assert.equal(s.state.proxies.length, 1, 'no duplicate');
  assert.deepEqual(s.of('proxy/add')[0].data, { proxy_list: [{ protocol: 'socks5', host: 'proxy.example', port: 1080, user: 'u', password: 'proxy-secret', name: 'SoftGlaze socks5 proxy.example:1080' }] });
  assert.equal(s.of('proxy/update').length, 2, 'ours is kept up to date');
  assert.equal(s.state.phones[0].proxy, 'px1', 'a phone that is off takes the proxy'); assert.equal(s.state.phones[1].proxyOn, 1);
  assert.equal(s.of('cloudPhone/proxySwitch').length, 1, 'only the phone that is on is switched');
  await rejects(s.call('setProxy', { ...phone('d1'), proxyId: null }), 'NOT_RUNNING');
  s.state.phones[0].proxy = null; // another proxy was chosen while the phone is still being set up
  await rejects(s.call('setProxy', { ...phone('d1'), proxyId: 4 }), 'BUSY');
  s.state.phones[0].busy = false; await s.call('setProxy', { ...phone('d1'), proxyId: 4 });
  s.state.phones[0].status = 1;
  await s.call('setProxy', { ...phone('d1'), proxyId: null });
  assert.equal(s.state.phones[0].proxyOn, 0);
  s.state.phones[0].busyFor = 2;
  await s.call('setProxy', { ...phone('d1'), proxyId: 4 });
  assert.equal(s.state.phones[0].proxyOn, 1, 'waits while the phone is set up again');
  s.state.phones[1].busy = false;
  s.state.proxies = [{ id: 'mine', name: 'my proxy', host: 'PROXY.example', port: '1080', user: 'u' }];
  s.calls.length = 0;
  await s.call('setProxy', { ...phone('d2'), proxyId: 4 });
  assert.equal(s.of('proxy/add').length + s.of('proxy/update').length, 0);
  assert.equal(s.state.phones[1].proxy, 'mine');
  assert.ok(!JSON.stringify([await s.call('list'), [...s.store.values()]]).includes('proxy-secret'));
  assert.equal(s.state.tooFast, 0);
});

test('proxy: a kind or a password they do not take, and a phone without its first set-up', async (t) => {
  const s = await setup(t);
  await rejects(s.call('setProxy', { ...phone('d1'), proxyId: 9 }), 'PROXY_TYPE');
  await rejects(s.call('setProxy', { ...phone('d1'), proxyId: 8 }), 'PROXY');
  s.state.phones[0].status = 0; s.calls.length = 0;
  await rejects(s.call('setProxy', { ...phone('d1'), proxyId: 4 }), 'SETUP');
  assert.deepEqual(s.calls.map((c) => c.path), ['cloudPhone/status']);
});

test('screen: shared only on the click, no extra rights, team setting untouched, off when the window closes', async (t) => {
  const s = await setup(t);
  await rejects(s.call('open', phone('d1')), 'NOT_RUNNING');
  await s.call('list'); await s.call('start', phone('d1')); await s.call('stop', phone('d1'));
  assert.equal(s.of('cloudPhone/share').length, 0, 'nothing but the click shares');

  const logged = [];
  for (const k of ['log', 'warn', 'error', 'info']) t.mock.method(console, k, (...a) => logged.push(a.join(' ')));
  const answer = await s.call('open', phone('d2'));
  const password = s.state.shares.get('d2');
  assert.equal(password.length, 20);
  assert.deepEqual(s.of('cloudPhone/share')[0].data, { share: [{ image_ids: ['d2'], config: { share_status: 1, share_code: password, share_auth: [] } }] });
  assert.equal(s.windows[0].url, `https://my.duoplus.net/share?id=d2#password=${password}`);
  assert.equal(s.windows[0].title, 'Ali (DuoPlus)');
  const list = await s.call('list');
  assert.equal(list.shareLeft, 0, 'an open window is not a leftover');
  assert.ok(s.state.shares.has('d2'), 'a refresh leaves the open window shared');
  await s.call('open', phone('d2'));
  assert.equal(s.of('cloudPhone/share').length, 1, 'the window that is there is shown again, same password');
  for (const secret of [password, 'my.duoplus.net']) assert.ok(!JSON.stringify([answer, list, [...s.store.values()], logged]).includes(secret), secret);

  s.windows[0].onClosed();
  await settled(s.h);
  assert.equal(s.state.shares.size, 0);
  assert.deepEqual(s.saved().shares, {});
  await s.call('open', phone('d2'));
  assert.notEqual(s.state.shares.get('d2'), password, 'a new password each time');
  s.windows[0].onClosed(); // the old window's late event must not switch the new share off
  await settled(s.h);
  assert.ok(s.state.shares.has('d2'));
  assert.equal(s.state.tooFast, 0);
});

test('screen: off again at stop, stop all and disconnect', async (t) => {
  const s = await setup(t);
  await s.call('open', phone('d2'));
  await s.call('stop', phone('d2'));
  assert.equal(s.state.shares.size, 0); assert.deepEqual(s.closed, ['duoplus:d2']);
  s.state.phones[1].status = 1;
  await s.call('open', phone('d2'));
  await s.call('stopAll');
  assert.equal(s.state.shares.size, 0);
  s.state.phones[1].status = 1;
  await s.call('open', phone('d2'));
  const r = await s.call('disconnect', { provider: 'duoplus' });
  assert.equal(s.state.shares.size, 0); assert.equal(r.shareLeft, undefined);
});

test('screen: a phone the person already shares is not touched', async (t) => {
  const s = await setup(t);
  s.state.shares.set('d2', 'TheirOwnPass1');
  await rejects(s.call('open', phone('d2')), 'SHARED');
  assert.equal(s.of('cloudPhone/share').length, 0);
  await s.call('stop', phone('d2'));
  assert.equal(s.state.shares.get('d2'), 'TheirOwnPass1');
});

test('screen: a link outside DuoPlus, no link, or a window that fails leaves nothing shared', async (t) => {
  const s = await setup(t);
  t.mock.method(console, 'warn', () => {});
  for (const bad of [() => 'https://duoplus.net.evil.example/s#password=x', () => '', () => 'http://my.duoplus.net/s']) {
    s.state.link = bad;
    await rejects(s.call('open', phone('d2')), 'NO_SCREEN');
    assert.equal(s.state.shares.size, 0);
  }
  assert.equal(s.windows.length, 0);
  s.state.link = null;
  s.windows.push = () => { throw new Error('no window'); };
  await assert.rejects(s.call('open', phone('d2')), /no window/);
  assert.equal(s.state.shares.size, 0); assert.deepEqual(s.saved().shares, {});
});

test('screen: a link without the password gets it after "#", and the window title shows it', async (t) => {
  const s = await setup(t);
  s.state.link = (id) => `https://my.duoplus.net/share?id=${id}`;
  await s.call('open', phone('d2'));
  const password = s.state.shares.get('d2');
  assert.equal(s.windows[0].url, `https://my.duoplus.net/share?id=d2#password=${password}`);
  assert.equal(s.windows[0].title, `${password} - Ali (DuoPlus)`);
});

test('after a crash the next start switches sharing off, even for somebody without the page', async (t) => {
  const first = await setup(t);
  await first.call('open', phone('d2'));
  assert.equal(first.state.shares.size, 1);
  assert.ok(first.saved().shares['duoplus:d2']);
  // "Crash": a new app on the same database, nobody signed in as owner.
  const next = await setup(t, { store: first.store, fake: first.fake, connect: false, owner: false });
  next.state.last.clear();
  assert.deepEqual(await next.call('state'), { enabled: false });
  await settled(next.h);
  assert.equal(next.state.shares.size, 0);
  assert.deepEqual(next.saved().shares, {});
});

test('a switch-off that fails is kept, shown, and tried again', async (t) => {
  const s = await setup(t);
  t.mock.method(console, 'warn', () => {});
  await s.call('open', phone('d2'));
  s.state.broken.add('cloudPhone/share');
  s.windows[0].onClosed();
  const l = await s.call('list');
  assert.equal(l.shareLeft, 1);
  assert.ok(s.saved().shares['duoplus:d2']);
  const d = await s.call('disconnect', { provider: 'duoplus' });
  assert.equal(d.shareLeft, true);
  s.state.broken.clear();
  await s.call('connect', { provider: 'duoplus', secrets: { apiKey: s.state.key } });
  assert.equal((await s.call('list')).shareLeft, 0);
  assert.equal(s.state.shares.size, 0);
});

test('at quit sharing goes off; a provider that does not answer cannot hold the app, and the note stays', async (t) => {
  const s = await setup(t);
  await s.call('open', phone('d2'));
  assert.equal(await s.h.service.shutdown(), true);
  assert.equal(s.state.shares.size, 0);
  const n = s.calls.length;
  s.windows[0].onClosed(); // windows close after the database is gone
  assert.equal(s.calls.length, n);

  const slow = await setup(t);
  t.mock.method(console, 'warn', () => {});
  await slow.call('open', phone('d2'));
  slow.state.hang.add('cloudPhone/share');
  const t0 = Date.now();
  assert.equal(await slow.h.service.shutdown(), false);
  assert.ok(Date.now() - t0 < 5000);
  assert.ok(slow.saved().shares['duoplus:d2']);
});

test('the screen window: tells when it closed, can be brought forward, no developer tools, the page cannot block closing', async () => {
  const made = []; const ses = { on: () => {}, setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {} };
  class Win {
    constructor(o) { this.o = o; this.ev = {}; const wc = { ev: {}, on: (e, f) => { wc.ev[e] = f; }, setWindowOpenHandler: () => {} }; this.webContents = wc; made.push(this); }
    on(e, f) { this.ev[e] = f; } isDestroyed() { return Boolean(this.gone); } isMinimized() { return false; } show() {} focus() { this.focused = true; } close() { this.gone = true; this.ev.closed(); }
    async loadURL() {}
  }
  const w = createScreenWindows({ BrowserWindow: Win, session: { fromPartition: () => ses } });
  let closed = 0;
  assert.equal(w.focus('k'), false);
  await w.show({ key: 'k', url: 'https://my.duoplus.net/share', hosts: ['.duoplus.net'], title: 'x', onClosed: () => { closed += 1; } });
  assert.equal(made[0].o.webPreferences.devTools, false);
  assert.equal(w.focus('k'), true);
  let allowed = false; made[0].webContents.ev['will-prevent-unload']({ preventDefault: () => { allowed = true; } });
  assert.equal(allowed, true);
  w.close('k');
  assert.equal(closed, 1); assert.equal(w.focus('k'), false);
});
