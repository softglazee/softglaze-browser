'use strict';
// The code of an error (TRIAL_USED, SIGNIN_CANCELLED, ...) reaches the page. Electron's contextBridge copies only the message of
// an Error, so this runs the real preload against a bridge that does the same, then the real renderer wrapper.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const crossed = (e) => (Object.prototype.toString.call(e) === '[object Error]' ? new Error(e.message) : JSON.parse(JSON.stringify(e)));

function preload(reply) {
  let api = null;
  const electron = {
    contextBridge: { exposeInMainWorld: (_n, a) => { api = a; } },
    ipcRenderer: { invoke: async () => reply, on() {}, send() {}, removeListener() {} },
    webFrame: {}, webUtils: {}
  };
  const src = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'preload.js'), 'utf8');
  vm.runInNewContext(src, { require: (m) => (m === 'electron' ? electron : {}), process, console, setTimeout, clearTimeout, window: { addEventListener() {} } });
  return api;
}

test('start trial, sign-in and account errors keep their code across the bridge', async () => {
  const { withCodes } = await import(pathToFileURL(path.join(ROOT, 'src', 'renderer', 'lib', 'errorCodes.mjs')).href);
  const f = await import(pathToFileURL(path.join(ROOT, 'src', 'renderer', 'lib', 'signupFlow.mjs')).href);
  for (const [group, call, code] of [['license', 'startTrial', 'TRIAL_USED'], ['license', 'startTrial', 'TRIAL_VERIFY_EMAIL'], ['signin', 'start', 'SIGNIN_CANCELLED'], ['account', 'sendOtp', 'RATE_LIMITED']]) {
    const api = preload({ ok: false, error: { message: 'text', code } });
    const page = withCodes({ [call]: (...a) => api[group][call](...a).catch((e) => { throw crossed(e); }) });
    const err = await page[call]('x').then(() => null, (e) => e);
    assert.ok(err instanceof Error, 'an Error again');
    assert.equal(err.code, code);
    assert.equal(err.message, 'text');
    if (code === 'TRIAL_USED') assert.equal(f.trialAlreadyUsed(err), true);
    if (code === 'TRIAL_VERIFY_EMAIL') assert.equal(f.trialNeedsCode(err), true);
  }
});

test('answers pass through, and the renderer wraps exactly the groups the preload does', async () => {
  const { withCodes, reviveError } = await import(pathToFileURL(path.join(ROOT, 'src', 'renderer', 'lib', 'errorCodes.mjs')).href);
  assert.equal(await withCodes({ get: async () => 7 }).get(), 7);
  const e = new Error('x'); assert.equal(reviveError(e), e);
  assert.equal(reviveError({}).message, 'IPC request failed.');
  assert.deepEqual(await preload({ ok: true, data: { a: 1 } }).license.get(), { a: 1 });
  const pre = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'preload.js'), 'utf8');
  const page = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'lib', 'softglazeApi.js'), 'utf8');
  const wrapped = [...pre.matchAll(/(\w+): withCodes\(api\.\1\)/g)].map((m) => m[1]);
  assert.deepEqual(wrapped, ['account', 'license', 'signin']);
  assert.match(page, /for \(const name of \['account', 'license', 'signin'\]\)/);
});
