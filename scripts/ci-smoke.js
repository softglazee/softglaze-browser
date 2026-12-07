'use strict';
// Launch smoke test for a PACKAGED SoftGlaze Browser (used by .github/workflows/smoke-mac-linux.yml).
// Starts the app with an isolated, throw-away user-data dir and a remote debugging port, waits for the
// main window (app://local/index.html), checks it over CDP, keeps the app alive for --duration seconds,
// saves a screenshot and the app log, and exits non-zero on any crash or load failure.
// Uses only Node built-ins (Node 22: global fetch + WebSocket). No credentials, no network service of ours.
//
//   node scripts/ci-smoke.js --app <exe | dir-to-search> --out <dir> [--version 1.0.29]
//        [--duration 60] [--port 9333] [--no-sandbox] [--allow-fail-sandbox]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  if (i === -1) return dflt;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
const APP = arg('app');
const OUT = path.resolve(arg('out', 'smoke-out'));
const VERSION = arg('version') || require('../package.json').version;
const DURATION = Number(arg('duration', 60));
const PORT = Number(arg('port', 9333));
const NO_SANDBOX = arg('no-sandbox', false) === true;
if (!APP || APP === true) { console.error('--app is required'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const fail = (m) => { failures.push(m); console.error('FAIL: ' + m); };
const ok = (m) => console.log('ok:   ' + m);

// If --app is a directory, find the launchable binary inside it.
function resolveExe(p) {
  const st = fs.statSync(p);
  if (!st.isDirectory()) return p;
  if (p.endsWith('.app')) {
    const macos = path.join(p, 'Contents', 'MacOS');
    const f = fs.readdirSync(macos).filter((n) => !n.startsWith('.'));
    return path.join(macos, f.find((n) => /softglaze/i.test(n)) || f[0]);
  }
  // linux-unpacked: executable regular file, not chrome-sandbox / chrome_crashpad_handler / *.so
  const cands = fs.readdirSync(p).filter((n) => {
    const fp = path.join(p, n);
    if (!fs.statSync(fp).isFile()) return false;
    if (/\.(so|pak|bin|dat|json|html|txt)$|^chrome[-_]|^LICENSE|^v8_|^snapshot|^vk_|^libvulkan/i.test(n) || n.includes('.so.')) return false;
    try { fs.accessSync(fp, fs.constants.X_OK); return true; } catch { return false; }
  });
  const pick = cands.find((n) => /softglaze/i.test(n)) || cands[0];
  if (!pick) throw new Error('no launchable binary found in ' + p);
  return path.join(p, pick);
}

async function getJson(url) {
  const r = await fetch(url);
  return r.json();
}

function cdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const events = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      else if (m.method) events.push(m.method);
    };
    ws.onerror = (e) => reject(new Error('cdp socket error'));
    ws.onopen = () => resolve({
      events,
      send: (method, params = {}) => new Promise((res, rej) => {
        const n = ++id;
        const t = setTimeout(() => { pending.delete(n); rej(new Error('cdp timeout ' + method)); }, 15000);
        pending.set(n, (m) => { clearTimeout(t); m.error ? rej(new Error(m.error.message)) : res(m.result); });
        ws.send(JSON.stringify({ id: n, method, params }));
      }),
      close: () => ws.close()
    });
  });
}

(async () => {
  const exe = resolveExe(path.resolve(APP));
  console.log('app binary: ' + exe);
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-smoke-'));
  const userData = path.join(sandboxRoot, 'userData');
  const home = path.join(sandboxRoot, 'home');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(home, { recursive: true });

  const args = [`--remote-debugging-port=${PORT}`, `--user-data-dir=${userData}`, '--enable-logging=stderr', '--v=0'];
  if (NO_SANDBOX) args.push('--no-sandbox');
  if (process.platform === 'linux') args.push('--disable-gpu', '--disable-dev-shm-usage');
  // macOS CI: no login keychain prompt (safeStorage would block on it) and verbose Electron logging.
  if (process.platform === 'darwin' && process.env.SMOKE_MOCK_KEYCHAIN === '1') args.push('--use-mock-keychain');
  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    ELECTRON_ENABLE_LOGGING: '1',
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
  };
  delete env.NODE_ENV; // a packaged app ignores it, but keep the run clean
  const logStream = fs.createWriteStream(path.join(OUT, 'app.log'));
  const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let exited = null;
  child.stdout.pipe(logStream, { end: false });
  child.stderr.pipe(logStream, { end: false });
  child.on('exit', (code, sig) => { exited = { code, sig }; console.log(`app exited code=${code} signal=${sig}`); });
  child.on('error', (e) => { exited = { code: -1, sig: String(e) }; fail('could not start: ' + e.message); });

  // 1) wait for the main window page
  let page = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 120000 && !exited) {
    try {
      const list = await getJson(`http://127.0.0.1:${PORT}/json/list`);
      page = list.find((t) => t.type === 'page' && /^app:\/\/local\//.test(t.url));
      if (page) break;
    } catch { /* not up yet */ }
    await sleep(1000);
  }
  if (exited && !page) fail(`app exited before the main window appeared (code=${exited.code} signal=${exited.sig})`);
  else if (!page) fail('main window (app://local/...) did not appear within 120 s');
  else ok(`main window up after ${Math.round((Date.now() - t0) / 1000)} s: ${page.url}`);

  if (page) {
    try {
      const c = await cdp(page.webSocketDebuggerUrl);
      await c.send('Page.enable'); await c.send('Inspector.enable');
      await sleep(5000); // let the renderer settle
      const ev = async (expr) => (await c.send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;
      const ua = await ev('navigator.userAgent');
      const ready = await ev('document.readyState');
      const textLen = await ev('document.body ? document.body.innerText.length : -1');
      const rootKids = await ev('document.getElementById("root") ? document.getElementById("root").children.length : -1');
      const hasBridge = await ev('typeof window.api');
      console.log(`ua=${ua}\nreadyState=${ready} bodyText=${textLen} rootChildren=${rootKids} window.api=${hasBridge}`);
      ready === 'complete' ? ok('document loaded') : fail('document.readyState=' + ready);
      (rootKids > 0 || textLen > 20) ? ok('renderer drew content') : fail('renderer is blank (no #root children, no text)');
      ua.includes('/' + VERSION) ? ok('app version ' + VERSION + ' in user agent') : fail(`version ${VERSION} not found in user agent`);
      const shot = await c.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT, 'screenshot.png'), Buffer.from(shot.data, 'base64'));
      ok('screenshot saved');

      // 2) stay alive, watch for crashes
      console.log(`holding for ${DURATION} s ...`);
      const t1 = Date.now();
      while (Date.now() - t1 < DURATION * 1000) {
        if (exited) { fail(`app died during the hold (code=${exited.code} signal=${exited.sig})`); break; }
        if (c.events.includes('Inspector.targetCrashed')) { fail('renderer crashed (Inspector.targetCrashed)'); break; }
        await sleep(2000);
      }
      if (!exited) {
        try { const again = await ev('1+1'); again === 2 ? ok(`still alive and responsive after ${DURATION} s`) : fail('renderer unresponsive'); }
        catch (e) { fail('renderer unresponsive: ' + e.message); }
        const shot2 = await c.send('Page.captureScreenshot', { format: 'png' }).catch(() => null);
        if (shot2) fs.writeFileSync(path.join(OUT, 'screenshot-after-hold.png'), Buffer.from(shot2.data, 'base64'));
      }
      c.close();
    } catch (e) { fail('CDP check failed: ' + e.message); }
  }

  // 3) log scan: engine / module load problems
  await sleep(500);
  const log = fs.readFileSync(path.join(OUT, 'app.log'), 'utf8');
  const bad = [/Cannot find module/i, /PrismaClientInitializationError/i, /query[_ ]engine.*(not found|could not)/i, /\[uncaughtException\]/];
  for (const re of bad) { const m = re.exec(log); if (m) fail('log contains: ' + m[0] + ' (see app.log)'); }

  // 4) shut down
  if (!exited) { child.kill('SIGTERM'); await sleep(8000); if (!exited) child.kill('SIGKILL'); }
  logStream.end();
  try { for (const f of fs.readdirSync(userData)) if (/\.log$/i.test(f)) fs.copyFileSync(path.join(userData, f), path.join(OUT, 'userdata-' + f)); } catch { /* none */ }
  try { fs.rmSync(sandboxRoot, { recursive: true, force: true }); } catch { /* temp */ }
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ ok: failures.length === 0, failures, version: VERSION, platform: process.platform, arch: process.arch }, null, 2));
  if (failures.length) { console.error(`\nSMOKE FAILED (${failures.length}):\n - ` + failures.join('\n - ')); process.exit(1); }
  console.log('\nSMOKE PASSED');
  process.exit(0);
})().catch((e) => { console.error('smoke script error', e); process.exit(1); });
