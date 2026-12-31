'use strict';
// Security pass for 1.1.0: who may call the main process, where a window may go, which leftover browsers are
// closed at start, what a crash report may hold, and the packaged app's switches (fuses, page policy).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');
const guard = require('../src/main/windowGuard');
const { selectOwnProfilePids } = require('../src/main/orphanCleanup');

const top = (url) => ({ senderFrame: { url, parent: null } });

test('only the top page of the app may call the main process', () => {
  assert.equal(guard.isTrustedSender(top('app://local/index.html#/profiles')), true);
  assert.equal(guard.isTrustedSender(top('app://local/index.html#/switcher')), true);
  for (const url of ['app://other/index.html', 'https://example.com/', 'file:///C:/x.html', 'data:text/html,x', 'about:blank', 'sgmedia://local/abc', 'http://127.0.0.1:5173/', '', undefined]) {
    assert.equal(guard.isTrustedSender(top(url)), false, String(url));
  }
  assert.equal(guard.isTrustedSender({ senderFrame: { url: 'app://local/index.html', parent: {} } }), false, 'a frame inside the page');
  assert.equal(guard.isTrustedSender({ senderFrame: null }), false, 'a frame that is gone');
  assert.equal(guard.isTrustedSender(undefined), false);
});

test('the dev server counts as the app only in a development run', () => {
  assert.equal(guard.isTrustedSender(top('http://127.0.0.1:5173/#/x'), { isDev: true }), true);
  assert.equal(guard.isTrustedSender(top('http://localhost:4000/'), { isDev: true, devUrl: 'http://localhost:4000' }), true);
  assert.equal(guard.isTrustedSender(top('http://127.0.0.1:5174/'), { isDev: true }), false);
  assert.equal(guard.isTrustedSender(top('http://127.0.0.1:5173/'), { isDev: false }), false);
});

test('schemes without a web origin are not the same place (URL.origin is "null" for all of them)', () => {
  assert.equal(new URL('app://local/x').origin, new URL('file:///C:/x').origin, 'the trap this guards against');
  assert.equal(guard.isAppUrl('file:///C:/Users/x/page.html'), false);
  assert.equal(guard.isAppUrl('data:text/html,<h1>x'), false);
  assert.equal(guard.isAppUrl('app://local.evil/index.html'), false);
  assert.equal(guard.isAppUrl('APP://LOCAL/index.html'), true);
});

test('every handler checks the sender before anything else, and windows use the same rule', () => {
  const ipc = read('src', 'main', 'ipcHandlers.js');
  const body = ipc.slice(ipc.indexOf('function registerHandler('), ipc.indexOf('function requireObject('));
  const at = (s) => { const i = body.indexOf(s); assert.ok(i > 0, s); return i; };
  assert.ok(at('windowGuard.isTrustedSender(event') < at('authGate.isPreAuthChannel'));
  assert.ok(at('windowGuard.isTrustedSender(event') < at('await handler(payload, event)'));
  assert.equal((ipc.match(/ipcMain\.handle\(/g) || []).length, 1, 'one place registers handlers');
  const main = read('src', 'main', 'main.js');
  assert.match(main, /if \(windowGuard\.isAppUrl\(targetUrl, \{ isDev, devUrl: process\.env\.VITE_DEV_SERVER_URL \}\)\) return;/);
  assert.match(main, /will-attach-webview', \(event\) => event\.preventDefault\(\)/);
  for (const flag of ['nodeIntegration: false', 'contextIsolation: true', 'sandbox: true', 'webSecurity: true']) {
    assert.equal(main.split(flag).length - 1, 2, `${flag} in both windows`);
  }
});

test('start-up closes only the leftover browsers of this installation', () => {
  const mine = 'C:\\Users\\Jörg\\AppData\\Roaming\\softglaze-browser\\softglaze_profiles';
  const lines = [
    `10\t"C:\\x\\chrome.exe" --user-data-dir=${mine}\\P1 --flag`,
    `11\t"C:\\x\\chrome.exe" --user-data-dir="${mine.replace(/\\/g, '/').toUpperCase().replace('JÖRG', 'Jörg')}/P2"`,
    '12\tchrome.exe --user-data-dir=C:\\Users\\Jörg\\AppData\\Roaming\\softglaze-browser-store\\softglaze_profiles\\P1',
    '13\tchrome.exe --user-data-dir=C:\\Users\\Jörg\\AppData\\Roaming\\softglaze-browser\\softglaze_profiles_old\\P1',
    '14\tchrome.exe', '', 'garbage', `10\tchrome.exe ${mine}\\P1`
  ].join('\r\n');
  assert.deepEqual(selectOwnProfilePids(lines, mine), [10, 11]);
  assert.deepEqual(selectOwnProfilePids(lines, `${mine}\\`), [10, 11]);
  assert.deepEqual(selectOwnProfilePids(lines, ''), []);
  assert.deepEqual(selectOwnProfilePids(null, mine), []);
  assert.match(read('src', 'main', 'main.js'), /selectOwnProfilePids\(stdout, path\.join\(app\.getPath\('userData'\), 'softglaze_profiles'\)\)/);
});

test('a crash report holds no logins or tokens', () => {
  const out = guard.redactSecrets([
    'Error: connect socks5://bob:hunter2@gw.example.net:1080 failed',
    'at http://carl:p%40ss@10.0.0.1:8080/x',
    'Authorization: Bearer abcdefgh12345678',
    'token sgai_ABCDEFGH12345678 and sk_live_ABCDEFGH1234',
    'GET https://x.example/cb?code=SECRETCODE&state=ok&access_token=TOPSECRET',
    '{"password":"hunter3","user":"bob"}'
  ].join('\n'));
  for (const s of ['hunter2', 'p%40ss', 'abcdefgh12345678', 'ABCDEFGH1234', 'SECRETCODE', 'TOPSECRET', 'hunter3']) assert.ok(!out.includes(s), s);
  for (const s of ['gw.example.net:1080', '10.0.0.1:8080', 'state=ok', '"user":"bob"']) assert.ok(out.includes(s), s);
  const stack = 'TypeError: x is not a function\n    at run (app://local/assets/index-1.js:10:22)\n    at node:internal/timers:541:7';
  assert.equal(guard.redactSecrets(stack), stack, 'an ordinary stack is untouched');
  assert.equal(guard.redactSecrets(null), '');
  assert.match(read('src', 'main', 'main.js'), /windowGuard\.redactSecrets\(msg\)/);
});

test('the page policy allows no plugins, frames, form targets or base changes', () => {
  const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(read('index.html'))[1];
  for (const d of ["object-src 'none'", "base-uri 'none'", "frame-src 'none'", "form-action 'none'", "script-src 'self'"]) assert.ok(csp.includes(d), d);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe/);
});

test('packaged builds switch off the debug and environment back doors, and keep Node mode for the AI bridge', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.deepEqual(pkg.build.electronFuses, {
    runAsNode: true, // the AI bridge (ai/bridge) is started with ELECTRON_RUN_AS_NODE
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
    resetAdHocDarwinSignature: true
  });
  assert.match(read('src', 'main', 'ipcHandlers.js'), /ELECTRON_RUN_AS_NODE: '1'/);
});

test('every unzip refuses links and names that leave the folder (extract-zip has no fixed release)', () => {
  const files = ['browserDownloader.js', 'extensionManager.js', 'extractArchive.js', 'ipcHandlers.js'];
  let calls = 0;
  for (const f of files) {
    for (const m of read('src', 'main', f).matchAll(/await extractZip\(([^\n]*)/g)) {
      if (f === 'browserDownloader.js') continue; // goes through extractArchive.extractZipCrossPlatform
      calls += 1;
      assert.match(m[1], /onEntry: \(entry\) => .*assertSafeZipEntry\(entry/, `${f}: ${m[0]}`);
    }
  }
  assert.equal(calls, 3);
});

test('the Store build script finds makeappx through a function the installed electron-builder really has', () => {
  assert.match(read('scripts', 'build-store.js'), /getWindowsKitsBundle\(\{ winCodeSign: null, arch: Arch\.x64 \}\)/);
  assert.equal(typeof require('app-builder-lib/out/toolsets/windows').getWindowsKitsBundle, 'function');
  assert.equal(typeof require('builder-util').Arch.x64, 'number');
});

test('the two messages outside registerHandler are heard only from the app\'s own page', () => {
  const read = (p) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'main', p), 'utf8');
  const calls = [];
  const bus = { on: (channel, fn) => calls.push(fn) };
  const i18n = require('../src/main/i18nMain');
  i18n.setLanguage('en');
  i18n.registerLanguageChannel(bus, () => false);
  calls[0]({}, 'de');
  assert.strictEqual(i18n.getLanguage(), 'en');
  let focused = 0;
  const win = { webContents: {}, blur() {}, focus() { focused += 1; } };
  require('../src/main/dialogFocus').registerDialogRefocus(bus, () => win, () => false);
  calls[1]({ sender: win.webContents });
  assert.strictEqual(focused, 0);
  assert.match(read('main.js'), /const fromApp = \(event\) => windowGuard\.isTrustedSender\(event, /);
  // Nothing else listens to the window outside ipcHandlers.js.
  const others = require('node:fs').readdirSync(require('node:path').join(__dirname, '..', 'src', 'main'), { recursive: true })
    .filter((f) => String(f).endsWith('.js') && /ipcMain\.(on|once|handle|handleOnce)\(/.test(read(String(f))))
    .map((f) => String(f).replace(/\\/g, '/')).sort();
  assert.deepStrictEqual(others, ['dialogFocus.js', 'i18nMain.js', 'ipcHandlers.js']);
});
