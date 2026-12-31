'use strict';
// Robust Chrome launch. puppeteer learns the DevTools address by reading "DevTools listening on ws://..."
// from Chrome's stderr. Some installed Chrome builds (158 on the 8 Dec live-test PC) print nothing there,
// although Chrome runs and its DevTools port answers, so puppeteer gives up with "Timed out after 30000 ms
// while waiting for the WS endpoint URL to appear in stdout!". For those builds we start Chrome ourselves
// on the port the app chose, read the address from http://127.0.0.1:<port>/json/version and connect.
// Pure helpers with injected dependencies, so they are testable without a browser.

// Keeps the browser the app starts as the process the app started. Started from an administrator account
// with elevation ("Run as administrator"), Chrome on Windows starts a second, non-elevated copy of itself
// and exits. The copy reads "Local State" while the first process still has it open, fails ("Profile error
// occurred") and runs that session on a throwaway encryption key: cookies and passwords saved then cannot
// be read again. Chrome can only do this when the command line is under 1024 characters, which the app's
// is not today; this switch does not depend on that. A command-line switch only: pages cannot see it.
const NO_RELAUNCH_ARG = '--do-not-de-elevate';

const DEFAULT_DISCOVER_TIMEOUT_MS = 30000;
const DEFAULT_POLL_MS = 250;

// puppeteer's TimeoutError for a silent stderr.
function isNoEndpointError(err) {
  return Boolean(err) && /WS endpoint URL/i.test(String(err.message || ''));
}

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Polls the DevTools HTTP endpoint until it names the browser's websocket. isAlive() lets a Chrome
// that already exited fail at once instead of waiting out the timeout.
async function discoverWsEndpoint({ port, timeoutMs = DEFAULT_DISCOVER_TIMEOUT_MS, intervalMs = DEFAULT_POLL_MS, fetchImpl = globalThis.fetch, isAlive = () => true, sleep = sleepMs, now = Date.now } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('A DevTools port is required.');
  if (typeof fetchImpl !== 'function') throw new Error('fetch is not available.');
  const url = `http://127.0.0.1:${port}/json/version`;
  const deadline = now() + timeoutMs;
  let lastError = null;
  for (;;) {
    if (!isAlive()) {
      const e = new Error('Chrome closed before it opened its DevTools port.');
      e.code = 'CHROME_EXITED';
      throw e;
    }
    try {
      const res = await fetchImpl(url, { signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(2000) : undefined });
      if (res && res.ok) {
        const body = await res.json();
        const ws = body && typeof body.webSocketDebuggerUrl === 'string' ? body.webSocketDebuggerUrl : '';
        if (/^wss?:\/\//.test(ws)) return ws;
      }
    } catch (e) { lastError = e; }
    if (now() >= deadline) {
      const e = new Error(`Chrome did not open its DevTools port ${port} in ${Math.round(timeoutMs / 1000)} seconds${lastError ? ` (${lastError.message})` : ''}.`);
      e.code = 'WS_ENDPOINT_TIMEOUT';
      throw e;
    }
    await sleep(intervalMs);
  }
}

// The arguments puppeteer would pass, plus our fixed port (mirrors ChromeLauncher.computeLaunchArguments).
function buildChromeArgs(engine, launchOptions) {
  const opts = launchOptions || {};
  let args = engine.defaultArgs(opts);
  if (Array.isArray(opts.ignoreDefaultArgs)) args = args.filter((a) => !opts.ignoreDefaultArgs.includes(a));
  if (!args.some((a) => String(a).startsWith('--remote-debugging-'))) args = [...args, `--remote-debugging-port=${opts.debuggingPort || 0}`];
  return args;
}

// Starts Chrome ourselves and connects to it. The ChildProcess is exposed as browser.process(), so the
// PID tracking, stderr logging, exit logging and the force-kill on close work as for a puppeteer launch.
async function launchByEndpointDiscovery({ engine, launchOptions, spawn, discover = discoverWsEndpoint, discoverTimeoutMs }) {
  const port = launchOptions.debuggingPort;
  const args = buildChromeArgs(engine, launchOptions);
  const child = spawn(launchOptions.executablePath, args, {
    env: launchOptions.env || process.env,
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: false,
    detached: process.platform !== 'win32'
  });
  let exited = false;
  let spawnError = null;
  child.once('exit', () => { exited = true; });
  child.once('error', (e) => { exited = true; spawnError = e; });
  try {
    const wsEndpoint = await discover({ port, timeoutMs: discoverTimeoutMs, isAlive: () => !exited });
    const browser = await engine.connect({
      browserWSEndpoint: wsEndpoint,
      defaultViewport: launchOptions.defaultViewport === undefined ? null : launchOptions.defaultViewport,
      protocolTimeout: launchOptions.protocolTimeout
    });
    browser.process = () => child;
    return browser;
  } catch (e) {
    try { if (!exited) child.kill('SIGKILL'); } catch (e2) { /* already gone */ }
    if (spawnError) throw spawnError;
    throw e;
  }
}

// engine.launch(), then (only when Chrome stayed silent) the endpoint-discovery path. Binaries seen to
// be silent are remembered, so only the first launch of a session pays the wait.
const silentExecutables = new Set();
async function launchChrome({ engine, launchOptions, spawn, discover, firstAttemptTimeoutMs = null, discoverTimeoutMs }) {
  const exe = launchOptions.executablePath || '';
  const viaDiscovery = () => launchByEndpointDiscovery({ engine, launchOptions, spawn, discover, discoverTimeoutMs });
  if (exe && silentExecutables.has(exe)) return viaDiscovery();
  try {
    // firstAttemptTimeoutMs (system Chrome only): give up on a silent stderr sooner than puppeteer's 30 s.
    return await engine.launch(firstAttemptTimeoutMs ? { ...launchOptions, timeout: firstAttemptTimeoutMs } : launchOptions);
  } catch (err) {
    // Only an explicit executable on a port we chose can be retried this way.
    if (!exe || !launchOptions.debuggingPort || !isNoEndpointError(err)) throw err;
    const browser = await viaDiscovery();
    silentExecutables.add(exe);
    return browser;
  }
}

// A clear sentence for the user and the AI instead of puppeteer's raw text.
function describeLaunchError(err, { label = 'Chrome', bundled = false } = {}) {
  const raw = String((err && err.message) || err || 'unknown error').replace(/\s+/g, ' ').trim();
  let reason;
  if (/WS endpoint|did not open its DevTools port|Timed out/i.test(raw)) reason = 'it did not open its remote-control port in time';
  else if (/closed before|exited|Failed to launch|ENOENT|EACCES|spawn/i.test(raw)) reason = 'the program did not start or closed straight away';
  else reason = raw.length > 200 ? `${raw.slice(0, 200)}...` : raw;
  const hint = bundled ? 'Close other windows of this profile and try again.' : "Try the bundled Chrome in the profile's browser setting.";
  const e = new Error(`Couldn't start ${label}: ${reason}. ${hint}`);
  e.code = 'BROWSER_LAUNCH_FAILED';
  e.cause = err;
  return e;
}

module.exports = { NO_RELAUNCH_ARG, isNoEndpointError, discoverWsEndpoint, buildChromeArgs, launchByEndpointDiscovery, launchChrome, describeLaunchError, silentExecutables };
