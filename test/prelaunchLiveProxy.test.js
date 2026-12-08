'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { liveProxyChecks, applyLiveProxy, preLaunchIssues } = require('../src/main/launchCheck.js');

const proxy = (id, over = {}) => ({ id, name: `p${id}`, type: 'HTTP', host: `10.0.0.${id}`, port: 8000, username: 'u', password: 'p', lastStatus: 'ok', lastCheckedAt: new Date(Date.now() - 3600e3), ...over });
const row = (id, p) => ({ id, browserCore: 'chromium', proxy: p });

test('live failure becomes a proxyFailed issue with the error and swap fix', async () => {
  const rows = [row(1, proxy(1))];
  const live = await liveProxyChecks(rows, async () => ({ success: false, error: 'connect ECONNREFUSED' }));
  const issues = applyLiveProxy([], rows[0], live.get(1));
  assert.deepEqual(issues, [{ key: 'proxyFailed', severity: 'fail', fix: 'swap-proxy', params: { proxy: 'p1', error: 'connect ECONNREFUSED' } }]);
});

test('a pass drops a stale proxyDead; no outcome keeps the stored-status issue', () => {
  const stale = [{ key: 'proxyDead', severity: 'fail', params: {}, fix: 'swap-proxy' }];
  assert.deepEqual(applyLiveProxy(stale, {}, { ok: true }), []);
  assert.deepEqual(applyLiveProxy(stale, {}, undefined), stale);
});

test('a failed live check replaces proxyDead instead of listing both', () => {
  const stale = [{ key: 'proxyDead', severity: 'fail', params: {}, fix: 'swap-proxy' }];
  const out = applyLiveProxy(stale, row(1, proxy(1)), { ok: false, error: 'x' });
  assert.deepEqual(out.map((i) => i.key), ['proxyFailed']);
});

test('identical proxies are checked once; concurrency is capped', async () => {
  const shared = proxy(1);
  const rows = [row(1, shared), row(2, { ...shared }), row(3, { ...shared })];
  for (let i = 4; i < 20; i++) rows.push(row(i, proxy(i)));
  let calls = 0; let running = 0; let peak = 0;
  const live = await liveProxyChecks(rows, async () => {
    calls++; running++; peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 10));
    running--; return { success: true };
  });
  assert.equal(calls, 17, '3 identical + 16 distinct = 17 distinct proxies');
  assert.ok(peak <= 6, `peak ${peak}`);
  assert.equal(live.size, 19);
});

test('a hung check times out as a failure; the whole round is capped and never blocks', async () => {
  const hang = () => new Promise(() => {});
  const t0 = Date.now();
  const live = await liveProxyChecks([row(1, proxy(1))], hang, { perCheckMs: 50 });
  assert.equal(live.get(1).ok, false);
  assert.equal(live.get(1).timedOut, true);
  const rows = Array.from({ length: 30 }, (_, i) => row(i + 1, proxy(i + 1)));
  const live2 = await liveProxyChecks(rows, async () => { await new Promise((r) => setTimeout(r, 80)); return { success: true }; }, { concurrency: 2, totalMs: 200, perCheckMs: 1000 });
  assert.ok(live2.size < 30, 'unfinished checks are left out (unknown)');
  assert.ok(Date.now() - t0 < 2000);
});

test('profiles without a proxy, freshly verified proxies and SOCKS4 on Chromium are not checked', async () => {
  const rows = [
    { id: 1, proxy: null },
    row(2, proxy(2, { lastCheckedAt: new Date() })),
    row(3, proxy(3, { type: 'SOCKS4' }))
  ];
  let calls = 0;
  const live = await liveProxyChecks(rows, async () => { calls++; return { success: true }; });
  assert.equal(calls, 0);
  assert.equal(live.size, 0);
});

test('a throwing checker is a failure, not a crash', async () => {
  const live = await liveProxyChecks([row(1, proxy(1))], async () => { throw new Error('boom'); });
  assert.deepEqual([live.get(1).ok, live.get(1).error], [false, 'boom']);
});

test('prelaunchCheck wires the live check, persists, and the session event reaches the toast', () => {
  const root = path.join(__dirname, '..');
  const IPC = fs.readFileSync(path.join(root, 'src/main/ipcHandlers.js'), 'utf8');
  const check = IPC.slice(IPC.indexOf('async function prelaunchCheck('), IPC.indexOf('// ---- Proxy health: persistence and scheduler ----'));
  assert.match(check, /launchCheck\.liveProxyChecks\(/);
  assert.match(check, /proxyGate\.QUICK_CHECK_TIMEOUTS/);
  assert.match(check, /persistProxyHealth\(db, p\.id, result\)/);
  assert.match(IPC, /evt\.type === 'providerBlock'/);
  const eng = fs.readFileSync(path.join(root, 'src/main/browserEngine.js'), 'utf8');
  assert.match(eng, /startHttpAuthRelay\(\{ \.\.\.resolvedProxy, onBlocked: reportProviderBlock \}\)/);
  assert.match(eng, /startSocksAuthRelay\(\{ \.\.\.resolvedProxy, onBlocked: reportProviderBlock \}\)/);
  assert.ok(preLaunchIssues);
});
