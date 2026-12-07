'use strict';
// Chrome that prints no DevTools line on stderr (live test 8 Dec): endpoint discovery on the chosen
// port, the fallback launch, and the plain-sentence launch error.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const le = require('../src/main/launchEndpoint');

const WS = 'ws://127.0.0.1:9333/devtools/browser/abc';
const jsonRes = (body, ok = true) => ({ ok, json: async () => body });
const noSleep = async () => {};

test('discoverWsEndpoint polls /json/version on the chosen port until the websocket address appears', async () => {
  const urls = [];
  let n = 0;
  const fetchImpl = async (url) => {
    urls.push(url);
    n += 1;
    if (n < 3) throw new Error('ECONNREFUSED');
    if (n === 3) return jsonRes({ Browser: 'Chrome/158' });
    return jsonRes({ webSocketDebuggerUrl: WS });
  };
  const ws = await le.discoverWsEndpoint({ port: 9333, fetchImpl, sleep: noSleep });
  assert.equal(ws, WS);
  assert.equal(n, 4);
  assert.ok(urls.every((u) => u === 'http://127.0.0.1:9333/json/version'));
});

test('discoverWsEndpoint gives up at the timeout, and at once when Chrome has exited', async () => {
  let t = 0;
  const now = () => t;
  const sleep = async (ms) => { t += ms; };
  await assert.rejects(
    le.discoverWsEndpoint({ port: 9333, timeoutMs: 1000, intervalMs: 250, fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, sleep, now }),
    (e) => e.code === 'WS_ENDPOINT_TIMEOUT' && /9333/.test(e.message) && /ECONNREFUSED/.test(e.message)
  );
  let calls = 0;
  await assert.rejects(
    le.discoverWsEndpoint({ port: 9333, fetchImpl: async () => { calls += 1; return jsonRes({}); }, isAlive: () => false, sleep: noSleep }),
    (e) => e.code === 'CHROME_EXITED'
  );
  assert.equal(calls, 0);
  await assert.rejects(le.discoverWsEndpoint({ port: 0, fetchImpl: async () => jsonRes({}) }), /port/);
});

test('isNoEndpointError matches only the silent-stderr timeout', () => {
  assert.equal(le.isNoEndpointError(new Error('Timed out after 30000 ms while waiting for the WS endpoint URL to appear in stdout!')), true);
  assert.equal(le.isNoEndpointError(new Error('Failed to launch the browser process!')), false);
  assert.equal(le.isNoEndpointError(null), false);
});

function fakeEngine({ launchError = null } = {}) {
  const e = {
    launched: 0, connected: [],
    launch: async (o) => { e.launched += 1; e.lastLaunch = o; if (launchError) throw launchError; return { via: 'launch' }; },
    defaultArgs: (o) => ['--user-data-dir=' + o.userDataDir, '--enable-automation', '--no-first-run', ...(o.args || []), 'about:blank'],
    connect: async (o) => { e.connected.push(o); return { via: 'connect' }; }
  };
  return e;
}
const fakeSpawn = () => {
  const calls = [];
  const spawn = (exe, args, opts) => {
    const child = Object.assign(new EventEmitter(), { pid: 4242, killed: false, kill() { this.killed = true; return true; } });
    calls.push({ exe, args, opts, child });
    return child;
  };
  spawn.calls = calls;
  return spawn;
};
const OPTS = () => ({ headless: false, userDataDir: 'C:/p', args: ['--lang=en'], ignoreDefaultArgs: ['--enable-automation'], debuggingPort: 9333, executablePath: 'C:/Chrome/chrome.exe', defaultViewport: null, protocolTimeout: 120000 });

test('launchChrome: an engine that prints its address keeps the normal launch (nothing spawned)', async () => {
  le.silentExecutables.clear();
  const engine = fakeEngine(); const spawn = fakeSpawn();
  const b = await le.launchChrome({ engine, launchOptions: OPTS(), spawn, discover: async () => { throw new Error('unused'); } });
  assert.equal(b.via, 'launch');
  assert.equal(spawn.calls.length, 0);
});

test('launchChrome: a silent Chrome is started by us, the address is read from the port, the child is exposed as browser.process()', async () => {
  le.silentExecutables.clear();
  const engine = fakeEngine({ launchError: new Error('Timed out after 30000 ms while waiting for the WS endpoint URL to appear in stdout!') });
  const spawn = fakeSpawn();
  const seen = [];
  const discover = async (o) => { seen.push(o.port); return WS; };
  const b = await le.launchChrome({ engine, launchOptions: OPTS(), spawn, discover, firstAttemptTimeoutMs: 15000 });
  assert.equal(engine.lastLaunch.timeout, 15000);
  assert.equal(b.via, 'connect');
  assert.deepEqual(seen, [9333]);
  assert.equal(engine.connected[0].browserWSEndpoint, WS);
  const call = spawn.calls[0];
  assert.equal(call.exe, 'C:/Chrome/chrome.exe');
  assert.ok(call.args.includes('--remote-debugging-port=9333'));
  assert.ok(call.args.includes('--user-data-dir=C:/p') && call.args.includes('--lang=en'));
  assert.ok(!call.args.includes('--enable-automation'), 'dropped default args stay dropped');
  assert.equal(b.process(), call.child, 'the process is tracked and killable as before');
  // The next launch of that binary skips the first attempt.
  const again = await le.launchChrome({ engine, launchOptions: OPTS(), spawn, discover });
  assert.equal(again.via, 'connect');
  assert.equal(engine.launched, 1);
});

test('launchChrome: if discovery fails the child is killed and the error surfaces; other errors are not retried', async () => {
  le.silentExecutables.clear();
  const silent = fakeEngine({ launchError: new Error('Timed out after 30000 ms while waiting for the WS endpoint URL to appear in stdout!') });
  const spawn = fakeSpawn();
  await assert.rejects(
    le.launchChrome({ engine: silent, launchOptions: OPTS(), spawn, discover: async () => { const e = new Error('no port'); e.code = 'WS_ENDPOINT_TIMEOUT'; throw e; } }),
    (e) => e.code === 'WS_ENDPOINT_TIMEOUT'
  );
  assert.equal(spawn.calls[0].child.killed, true);
  assert.equal(le.silentExecutables.size, 0);

  const other = fakeEngine({ launchError: new Error('Failed to launch the browser process!') });
  const spawn2 = fakeSpawn();
  await assert.rejects(le.launchChrome({ engine: other, launchOptions: OPTS(), spawn: spawn2, discover: async () => WS }), /Failed to launch/);
  assert.equal(spawn2.calls.length, 0);
  // No fixed port, no retry.
  const noPort = OPTS(); delete noPort.debuggingPort;
  await assert.rejects(le.launchChrome({ engine: silent, launchOptions: noPort, spawn: spawn2, discover: async () => WS }), /WS endpoint/);
  assert.equal(spawn2.calls.length, 0);
});

test('describeLaunchError: a plain sentence naming the browser and the way out', () => {
  const raw = new Error('Timed out after 30000 ms while waiting for the WS endpoint URL to appear in stdout!');
  const e = le.describeLaunchError(raw, { label: 'Google Chrome 158' });
  assert.equal(e.code, 'BROWSER_LAUNCH_FAILED');
  assert.equal(e.cause, raw);
  assert.match(e.message, /^Couldn't start Google Chrome 158: it did not open its remote-control port in time\. Try the bundled Chrome in the profile's browser setting\.$/);
  assert.doesNotMatch(e.message, /puppeteer|stdout|WS endpoint/);
  assert.match(le.describeLaunchError(new Error('spawn C:/x.exe ENOENT'), { label: 'Chrome 161', bundled: true }).message, /^Couldn't start Chrome 161: the program did not start.*Close other windows/);
  assert.match(le.describeLaunchError(new Error('x'.repeat(500)), {}).message, /\.\.\./);
  assert.match(le.describeLaunchError(null).message, /^Couldn't start Chrome: unknown error/);
});

test('browserEngine routes the launch through launchChrome and maps errors', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'main', 'browserEngine.js'), 'utf8');
  assert.match(src, /browser = await launchChrome\(\{/);
  assert.match(src, /throw describeLaunchError\(launchErr/);
  assert.doesNotMatch(src, /browser = await engine\.launch\(launchOptions\)/);
});
