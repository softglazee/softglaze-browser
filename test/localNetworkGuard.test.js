'use strict';
// 15 Dec 2026: with "Local network access" off, every request of every page went through puppeteer
// request interception (paused, sent to the app, released one by one). On a live profile with no proxy,
// TikTok/Instagram/Gmail requests waited 2.5-5 s before they were even sent and tabs hung. The block now
// pauses only URLs that look local, per tab/frame/worker, and checks the exact host.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('../src/main/browserEngine');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'browserEngine.js'), 'utf8').replace(/\r\n/g, '\n');

// CDP Fetch patterns: '*' = zero or more characters, '?' = exactly one, matched against the whole URL.
const glob = (p) => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
const paused = (url) => engine.LOCAL_NETWORK_FETCH_PATTERNS.some((p) => glob(p.urlPattern).test(url));

const LOCAL = ['http://localhost/', 'http://localhost:3000/x', 'https://a.localhost/', 'http://printer.local/', 'http://nas.local:5000/',
  'http://127.0.0.1/', 'http://127.0.0.1:9333/json', 'http://0.0.0.0:80/', 'http://10.1.2.3:8080/a?b', 'http://192.168.1.1/',
  'http://172.16.0.1/', 'http://172.31.255.1/', 'http://169.254.169.254/latest', 'http://[::1]:9/', 'http://[fd00::1]/',
  'http://[fe80::1]/', 'ws://127.0.0.1:5000/'];
const PUBLIC = ['https://www.tiktok.com/', 'https://mail.google.com/mail/u/0/', 'https://www.instagram.com/p/x/', 'https://www.local-news.com/',
  'https://localhost.example.com/', 'http://172.32.0.1/', 'http://172.15.0.1/', 'http://1.1.1.1/', 'https://fcbarcelona.com/', 'http://192.169.1.1/'];

test('every local address is paused and blocked', () => {
  for (const u of LOCAL) {
    assert.ok(paused(u), `not paused: ${u}`);
    assert.equal(engine.isLocalNetworkUrl(u), true, `not blocked: ${u}`);
  }
});

test('ordinary websites are never paused at all', () => {
  for (const u of PUBLIC) {
    assert.equal(engine.isLocalNetworkUrl(u), false, `blocked: ${u}`);
    if (!/^http:\/\/172\.(15|32)\./.test(u)) assert.equal(paused(u), false, `paused: ${u}`); // 172.1?/172.3? are checked, then let go
  }
});

test('a public URL that only mentions a local address is checked and let through, not blocked', () => {
  for (const u of ['https://site.com/?u=http://10.0.0.1/', 'https://10.example.com/', 'https://x.com/r?to=http://127.0.0.1:80/']) {
    assert.equal(engine.isLocalNetworkUrl(u), false, u);
  }
  assert.equal(engine.isLocalNetworkUrl('not a url'), false);
  assert.equal(engine.isLocalNetworkUrl(''), false);
});

function fakeSession() {
  const listeners = {};
  const sent = [];
  return {
    sent,
    on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); },
    emit(evt, data) { return Promise.all((listeners[evt] || []).map((fn) => fn(data))); },
    send(method, params) { sent.push([method, params]); return method === 'Fetch.continueRequest' && params.requestId === 'gone' ? Promise.reject(new Error('Invalid InterceptionId')) : Promise.resolve({}); }
  };
}

test('the guard answers every paused request exactly once: fail for local, continue otherwise', async () => {
  const s = fakeSession();
  const g = engine.localNetworkGuard(s);
  assert.deepEqual(g.params.patterns.map((p) => p.requestStage), g.params.patterns.map(() => 'Request'));
  await s.emit('Fetch.requestPaused', { requestId: 'a', request: { url: 'http://192.168.0.10/' } });
  await s.emit('Fetch.requestPaused', { requestId: 'b', request: { url: 'https://site.com/?u=http://10.0.0.1/' } });
  await s.emit('Fetch.requestPaused', { requestId: 'c', request: {} });
  await s.emit('Fetch.requestPaused', { requestId: 'gone', request: { url: 'https://x.test/' } }); // a closed tab: no throw
  await s.emit('Fetch.requestPaused', {});
  assert.deepEqual(s.sent, [
    ['Fetch.failRequest', { requestId: 'a', errorReason: 'AddressUnreachable' }],
    ['Fetch.continueRequest', { requestId: 'b' }],
    ['Fetch.continueRequest', { requestId: 'c' }],
    ['Fetch.continueRequest', { requestId: 'gone' }]
  ]);
});

function fakeCdp() {
  const sessions = new Map();
  const log = [];
  const make = (id) => {
    const s = fakeSession();
    const send = s.send;
    s.send = (m, p) => { log.push([id, m, p]); return send(m, p); };
    sessions.set(id, s);
    return s;
  };
  return { conn: { session: (id) => sessions.get(id) || null }, make, log, methodsOf: (id) => log.filter((e) => e[0] === id).map((e) => e[1]) };
}
const attach = (cdp, parent, id, type, url = '') => { cdp.make(id); return parent.emit('Target.attachedToTarget', { sessionId: id, targetInfo: { type, targetId: `T-${id}`, url }, waitingForDebugger: true }); };

test('the auto-attach turns the guard on before the target runs, for tabs, frames and workers only', async () => {
  const cdp = fakeCdp();
  const root = cdp.make('root');
  engine.attachFingerprintToNewTargets(root, cdp.conn, { fpConfig: {}, fpLate: {}, injectSource: 'S', blockLocalNetwork: true });
  for (const [id, type, url] of [['tab', 'page'], ['frame', 'iframe'], ['w', 'worker'], ['sw', 'service_worker'], ['shw', 'shared_worker'], ['ext', 'service_worker', 'chrome-extension://abc/bg.js'], ['other', 'other']]) {
    await attach(cdp, root, id, type, url);
    const m = cdp.methodsOf(id);
    const want = ['page', 'iframe', 'worker', 'service_worker', 'shared_worker'].includes(type) && !url;
    assert.equal(m.includes('Fetch.enable'), want, `${id}: ${m.join(', ')}`);
    if (want) assert.ok(m.indexOf('Fetch.enable') < m.indexOf('Runtime.runIfWaitingForDebugger'), `${id}: guard after resume`);
  }
});

test('without the setting nothing is paused', async () => {
  const cdp = fakeCdp();
  const root = cdp.make('root');
  engine.attachFingerprintToNewTargets(root, cdp.conn, { fpConfig: {}, fpLate: {}, injectSource: 'S' });
  await attach(cdp, root, 'tab', 'page');
  assert.equal(cdp.methodsOf('tab').includes('Fetch.enable'), false);
});

test('the launcher passes the setting, and page-wide interception is only the fallback for it', () => {
  assert.match(SRC, /blockLocalNetwork: buildWebsiteRules\(browserSettings\)\.blockLocal/);
  assert.match(SRC, /const localHere = webRules\.blockLocal && !cdpAutoAttach;/);
  assert.match(SRC, /const needFilter = browserSettings\.disableVideos \|\| localHere \|\| webRules\.accessEnabled;/);
});

test('the app\'s own sign-in return address is let through only while it is open, on its exact port and path', async () => {
  const { startLoopback } = require('../src/main/social/loopback');
  const auth = require('../src/main/authLoopback');
  const lb = await startLoopback({ expectState: 'x'.repeat(24) });
  const back = `http://127.0.0.1:${lb.port}/callback?code=abc&state=xyz`;
  assert.equal(engine.isLocalNetworkUrl(back), false, 'open return address is allowed');
  assert.equal(engine.isLocalNetworkUrl(`http://127.0.0.1:${lb.port}/other`), true, 'another path on that port stays blocked');
  assert.equal(engine.isLocalNetworkUrl(`http://127.0.0.1:${lb.port + 1}/callback`), true, 'another port stays blocked');
  assert.equal(engine.isLocalNetworkUrl(`https://127.0.0.1:${lb.port}/callback`), true, 'only plain http');
  const s = fakeSession();
  const g = engine.localNetworkGuard(s);
  await s.emit('Fetch.requestPaused', { requestId: 'cb', request: { url: back } });
  assert.deepEqual(s.sent, [['Fetch.continueRequest', { requestId: 'cb' }]]);
  assert.ok(g);
  lb.close();
  assert.equal(engine.isLocalNetworkUrl(back), true, 'closed again: blocked');

  const a = await auth.startLoopback({ expectState: 'y'.repeat(24) });
  assert.equal(engine.isLocalNetworkUrl(`http://127.0.0.1:${a.port}/auth?code=1&state=2`), false);
  a.close();
  assert.equal(engine.isLocalNetworkUrl(`http://127.0.0.1:${a.port}/auth?code=1&state=2`), true);
});

test('the page-wide fallback filter uses the same rule (sign-in returns allowed)', () => {
  assert.match(SRC, /if \(webRules\.blockLocal && isLocalNetworkUrl\(req\.url\(\)\)\) return req\.abort\(\);/);
});
