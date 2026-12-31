'use strict';
// "Profile error occurred" in the bundled engine: started elevated with a short command line, Chrome
// relaunches itself without elevation and the copy cannot read "Local State" while the first process
// still holds it. Every place that starts a browser on a profile passes NO_RELAUNCH_ARG.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { NO_RELAUNCH_ARG, buildChromeArgs, launchByEndpointDiscovery } = require('../src/main/launchEndpoint');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n');
const engineSource = read('src/main/browserEngine.js');

test('the switch is the one Chrome reads', () => {
  assert.equal(NO_RELAUNCH_ARG, '--do-not-de-elevate');
});

test('a profile launch passes it in its base arguments', () => {
  const start = engineSource.indexOf('  const args = [\n    `--window-size=');
  assert.ok(start > 0, 'launch arguments not found');
  const base = engineSource.slice(start, engineSource.indexOf('\n  ];', start));
  assert.match(base, /^ {4}NO_RELAUNCH_ARG,$/m);
});

test('the headless cookie launch passes it too', () => {
  const start = engineSource.indexOf('async function withOfflineProfile(');
  assert.ok(start > 0);
  const body = engineSource.slice(start, engineSource.indexOf('puppeteer.launch(', start));
  assert.match(body, /const args = \[[^\]]*NO_RELAUNCH_ARG[^\]]*\]/);
});

test('it survives both ways of starting Chrome', async () => {
  const engine = { defaultArgs: (o) => ['--enable-automation', ...o.args], connect: async () => ({}) };
  const launchOptions = { executablePath: 'chrome', debuggingPort: 9333, args: [NO_RELAUNCH_ARG], ignoreDefaultArgs: ['--enable-automation'] };
  assert.ok(buildChromeArgs(engine, launchOptions).includes(NO_RELAUNCH_ARG));
  let spawned = null;
  await launchByEndpointDiscovery({
    engine, launchOptions, discover: async () => 'ws://127.0.0.1:9333/x',
    spawn: (exe, args) => { spawned = args; return { once() {} }; }
  });
  assert.ok(spawned.includes(NO_RELAUNCH_ARG));
});
