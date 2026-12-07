'use strict';
// Affiliate referral capture in the app (src/main/referral.js): the softglaze://ref?code=CODE deep link, the
// 60-day last-one-wins store, `ref` on the account sign-up calls, the optional field of the create-account screen,
// and the rule that a bad code never blocks sign-up. The server side is licensing-server/src/affiliate/.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { generateKeyPairSync } = require('node:crypto');

const referral = require('../src/main/referral');
const { parseProtocolUrl } = require('../src/main/oneClickAuth');
const DAY = 86400000;

test('softglaze://ref?code= is read, validated and lowercased; anything else is not a referral link', () => {
  assert.equal(referral.parseRefUrl('softglaze://ref?code=Sara-Khan'), 'sara-khan');
  assert.equal(referral.parseRefUrl('softglaze://ref/?code=abc123'), 'abc123', 'a slash after ref (some browsers add one)');
  assert.equal(referral.parseRefUrl('SOFTGLAZE://REF?code=abc'), 'abc');
  for (const bad of [
    'softglaze://ref', 'softglaze://ref?code=', 'softglaze://ref?code=ab', 'softglaze://ref?code=' + 'x'.repeat(25), 'softglaze://ref?code=-abc', 'softglaze://ref?code=abc-',
    'softglaze://ref?code=a b c', 'softglaze://ref?code=<script>', 'softglaze://ref?code=abc&code=def'.replace('&code=def', '') + '%00',
    'softglaze://ref/evil?code=abc', 'softglaze://refx?code=abc', 'softglaze://auth?code=abc', 'https://ref?code=abc', 'softglaze:ref?code=abc', '', null, undefined, 42, 'softglaze://ref?code=' + 'a'.repeat(600)
  ]) assert.equal(referral.parseRefUrl(bad), null, String(bad).slice(0, 60));
  // The sign-in handler never mistakes it for a sign-in result, and the other way round.
  assert.equal(parseProtocolUrl('softglaze://ref?code=abc'), null);
  assert.equal(referral.handleProtocolUrl('softglaze://auth?code=' + 'A'.repeat(43) + '&state=' + 'B'.repeat(20)), false);
});

test('the store keeps the code for 60 days, the last one wins, a bad one changes nothing', () => {
  let t = 1_700_000_000_000;
  const s = referral.createReferralStore({ now: () => t });
  assert.equal(s.current(), null);
  assert.equal(s.remember('Sara-Khan', 'link'), 'sara-khan');
  assert.equal(s.current(), 'sara-khan');
  t += 59 * DAY;
  assert.equal(s.current(), 'sara-khan', 'still kept at day 59');
  assert.equal(s.remember('other-one', 'link'), 'other-one');
  assert.equal(s.current(), 'other-one', 'last one wins');
  assert.equal(s.remember('!!', 'field'), null);
  assert.equal(s.remember('', 'field'), null);
  assert.equal(s.remember(undefined), null);
  assert.equal(s.current(), 'other-one', 'an invalid code changes nothing');
  t += 61 * DAY;
  assert.equal(s.current(), null, 'gone after 60 days');
  s.remember('abc-def');
  s.clear();
  assert.equal(s.current(), null);
});

test('the store survives a restart (a file) and ignores a damaged or forged file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-ref-'));
  const file = path.join(dir, 'referral.json');
  try {
    let t = 1_700_000_000_000;
    const a = referral.createReferralStore({ file, now: () => t });
    a.remember('persisted');
    const b = referral.createReferralStore({ file, now: () => t + DAY });
    assert.equal(b.current(), 'persisted');
    fs.writeFileSync(file, '{not json');
    assert.equal(referral.createReferralStore({ file, now: () => t }).current(), null);
    fs.writeFileSync(file, JSON.stringify({ code: '<x>', savedAt: t }));
    assert.equal(referral.createReferralStore({ file, now: () => t }).current(), null);
    fs.writeFileSync(file, JSON.stringify({ code: 'future', savedAt: t + 400 * DAY }));
    assert.equal(referral.createReferralStore({ file, now: () => t }).current(), null, 'a date far in the future is not trusted');
    assert.equal(fs.existsSync(file), false, 'a bad file is removed');
    assert.equal(referral.createReferralStore({ file: path.join(dir, 'missing', 'x.json') }).remember('abc'), 'abc', 'a file that cannot be written is not an error');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('handleProtocolUrl and captureFromArgv keep a valid code and consume invalid referral links quietly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-ref-'));
  try {
    referral.configure({ file: path.join(dir, 'referral.json') });
    assert.equal(referral.handleProtocolUrl('softglaze://ref?code=first-code'), true);
    assert.equal(referral.current(), 'first-code');
    assert.equal(referral.handleProtocolUrl('softglaze://ref?code=%%%'), true, 'handled (nothing else should run for it) but not kept');
    assert.equal(referral.current(), 'first-code');
    assert.equal(referral.captureFromArgv(['app.exe', '--flag', 'softglaze://ref?code=from-argv']), true);
    assert.equal(referral.current(), 'from-argv');
    assert.equal(referral.captureFromArgv(['app.exe', 'softglaze://auth?code=x']), false);
    assert.equal(referral.captureFromArgv(undefined), false);
    referral.clear();
    assert.equal(referral.current(), null);
  } finally { referral.configure({}); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- the sign-up calls carry `ref` -------------------------------------------------------------------------

const requests = [];
let reply = () => [200, {}];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    requests.push({ url: req.url, body: body ? JSON.parse(body) : null });
    const [status, json] = reply(req);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(json));
  });
});
let client;
test.before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { publicKey } = generateKeyPairSync('ed25519');
  process.env.SG_TENANT_ID = 'tenant_test';
  process.env.SG_API_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.SG_TENANT_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  client = require('../src/main/licenseClient');
});
test.after(() => new Promise((r) => server.close(r)));
test.beforeEach(() => { requests.length = 0; reply = () => [200, {}]; referral.configure({}); });

test('no code kept: the sign-up calls carry no ref at all', async () => {
  reply = () => [200, { verified: true, customerId: 'c1' }];
  await client.api.verifyCheck({ installId: 'i', installSecret: 's', email: 'a@b.co', code: '123456' });
  assert.equal('ref' in requests[0].body, false);
});

test('a kept code goes with verify/check, /auth/exchange and /auth/email/verify, and is cleared once the sign-up went through', async () => {
  referral.handleProtocolUrl('softglaze://ref?code=sara-khan');
  reply = () => [400, { error: 'invalid_code' }];
  await assert.rejects(client.api.verifyCheck({ installId: 'i', installSecret: 's', email: 'a@b.co', code: '000000' }));
  assert.equal(requests[0].body.ref, 'sara-khan');
  assert.equal(referral.current(), 'sara-khan', 'a failed attempt keeps it');
  reply = () => [200, { verified: true, customerId: 'c1' }];
  await client.api.verifyCheck({ installId: 'i', installSecret: 's', email: 'a@b.co', code: '123456' });
  assert.equal(requests[1].url, '/v1/account/verify/check');
  assert.equal(requests[1].body.ref, 'sara-khan');
  assert.equal(referral.current(), null, 'cleared after the account was made');

  referral.remember('other-code', 'field');
  reply = () => [200, { ok: true, session: 'tok', isNew: true }];
  await client.api.authExchange({ installId: 'i', installSecret: 's', code: 'c'.repeat(43), codeVerifier: 'v'.repeat(43) });
  assert.equal(requests[2].url, '/auth/exchange');
  assert.equal(requests[2].body.ref, 'other-code');
  assert.equal(referral.current(), null);

  referral.remember('third-code', 'link');
  await client.api.authEmailVerify({ installId: 'i', installSecret: 's', email: 'a@b.co', code: '123456' });
  assert.equal(requests[3].url, '/auth/email/verify');
  assert.equal(requests[3].body.ref, 'third-code');
  assert.equal(referral.current(), null);
});

test('the create-account screen: the optional field is wired through otpExtras, ignored when invalid, and the strings exist in en and es', async () => {
  const { pathToFileURL } = require('node:url');
  const flow = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'lib', 'signupFlow.mjs')).href);
  assert.deepEqual(flow.referralPayload(' Sara-Khan '), { referralCode: 'sara-khan' });
  for (const bad of ['', '   ', 'ab', '!!', 'x'.repeat(30), undefined, null, '-abc', 'abc-']) assert.deepEqual(flow.referralPayload(bad), {}, String(bad));
  const base = { tenant: true, firstName: 'A', lastName: 'B', consent: false, lang: 'en', lead: {} };
  assert.equal(flow.otpExtras({ ...base, referralCode: 'sara-khan' }).referralCode, 'sara-khan');
  assert.equal('referralCode' in flow.otpExtras({ ...base, referralCode: 'no good' }), false, 'an invalid code is dropped, never an error');
  assert.equal('referralCode' in flow.otpExtras(base), false);
  assert.equal(flow.otpExtras({ ...base, tenant: false, referralCode: 'sara-khan' }), undefined, 'base builds send nothing');
  for (const lang of ['en', 'es']) {
    const gate = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'i18n', 'locales', lang, 'gate.json'), 'utf8'));
    assert.ok(gate.register.referralCode && gate.register.referralPlaceholder, lang);
    assert.ok(!/[\u2013\u2014]/.test(gate.register.referralCode + gate.register.referralPlaceholder), 'no dashes in the copy');
  }
  const gateSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'components', 'Gate.jsx'), 'utf8');
  assert.match(gateSrc, /function ReferralField/);
  assert.match(gateSrc, /\{tenant && <ReferralField value=\{referralCode\}/);
  assert.match(gateSrc, /account\.referral\(\)/, 'the field is pre-filled with the code from the deep link');
  // main wires the channel, the deep link and the field
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipcHandlers.js'), 'utf8');
  assert.match(ipc, /rememberReferralField\(payload && payload\.referralCode\); return accountSendOtp\(payload\)/);
  assert.match(ipc, /rememberReferralField\(payload && payload\.referralCode\); return accountRegister\(payload\)/);
  assert.match(ipc, /registerHandler\(CHANNELS\.ACCOUNT_REFERRAL, accountReferral\)/);
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /require\('\.\/referral'\)\.handleProtocolUrl\(url\)/);
  assert.match(main, /captureFromArgv\(process\.argv\)/);
});
