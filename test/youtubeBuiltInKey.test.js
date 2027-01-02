'use strict';
// The YouTube key has to survive the trip: release secrets -> build script -> tenant.config.json -> the app.
// It was dropped by both build scripts until 1.1.0, so no customer could connect YouTube without a Google client.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { googleClient, describeGoogleClient } = require('../scripts/google-client');

const ROOT = path.join(__dirname, '..');
const ID = '123456789012-abcdef0123456789.apps.googleusercontent.com';
const SECRET = 'test-secret-value-1234';
const TENANT = { tenantId: 't1', apiBaseUrl: 'https://api.example.com', publicKeyPem: '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----' };

// A copy of the scripts and the config reader, so the real src/main/tenant.config.json is never touched.
function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-ytkey-'));
  fs.mkdirSync(path.join(dir, 'scripts')); fs.mkdirSync(path.join(dir, 'src', 'main'), { recursive: true });
  for (const f of ['scripts/build-tenant.js', 'scripts/check-tenant-baked.js', 'scripts/google-client.js', 'src/main/tenantConfig.js']) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'in.json'), JSON.stringify(TENANT));
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^SG_/.test(k)) delete env[k];
  const run = (args, extra = {}) => spawnSync(process.execPath, args, { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8' });
  return { dir, run, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('release secrets reach the app, and the log never shows the secret', () => {
  const s = sandbox();
  try {
    const b = s.run(['scripts/build-tenant.js', 'in.json', '--bake-only'], { SG_GOOGLE_YT_CLIENT_ID: ID, SG_GOOGLE_YT_CLIENT_SECRET: SECRET, SG_GOOGLE_YT_PROJECT: '123456789012' });
    assert.equal(b.status, 0, b.stderr);
    assert.match(b.stdout, /YouTube key: built in \(project 123456789012\)/);
    assert.ok(!(b.stdout + b.stderr).includes(SECRET));
    const c = s.run(['scripts/check-tenant-baked.js'], { SG_REQUIRE_YOUTUBE_KEY: '1' });
    assert.equal(c.status, 0, c.stderr);
    const r = s.run(['-e', "const t=require('./src/main/tenantConfig').tenantConfig();console.log(JSON.stringify([t.googleYoutubeClientId,t.googleYoutubeClientSecret,t.enabled]))"]);
    assert.deepEqual(JSON.parse(r.stdout), [ID, SECRET, true]);
  } finally { s.done(); }
});

test('a release build without the key is refused; a build that does not ask for it still works', () => {
  const s = sandbox();
  try {
    assert.equal(s.run(['scripts/build-tenant.js', 'in.json', '--bake-only']).status, 0);
    const c = s.run(['scripts/check-tenant-baked.js'], { SG_REQUIRE_YOUTUBE_KEY: '1' });
    assert.equal(c.status, 1);
    assert.match(c.stderr, /YouTube key is not in this build/);
    assert.equal(s.run(['scripts/check-tenant-baked.js']).status, 0);
    // A fork's base build has no licensing and no key.
    assert.equal(s.run(['scripts/check-tenant-baked.js'], { SG_REQUIRE_YOUTUBE_KEY: '1', SG_ALLOW_BASE_BUILD: '1' }).status, 0);
  } finally { s.done(); }
});

test('a half, wrong or foreign key stops the build', () => {
  const env = (id, secret, project) => ({ SG_GOOGLE_YT_CLIENT_ID: id, SG_GOOGLE_YT_CLIENT_SECRET: secret, SG_GOOGLE_YT_PROJECT: project });
  assert.throws(() => googleClient({}, env(ID, '')), /secret is missing/);
  assert.throws(() => googleClient({}, env('', SECRET)), /ID is missing/);
  assert.throws(() => googleClient({}, env('not-an-id', SECRET)), /must look like/);
  assert.throws(() => googleClient({}, env(ID, ID)), /not a Google client secret/);
  assert.throws(() => googleClient({}, env(ID, SECRET, '999999999')), /not to the verified project/);
  for (const e of [env(ID, 'bad secret value'), env(ID, SECRET, '999999999')]) {
    try { googleClient({}, e); assert.fail('should throw'); } catch (err) { assert.ok(!err.message.includes(e.SG_GOOGLE_YT_CLIENT_SECRET)); }
  }
});

test('the tenant file is the fallback, and the environment wins as a pair', () => {
  const cfg = { googleYoutubeClientId: ID, googleYoutubeClientSecret: SECRET };
  assert.deepEqual(googleClient(cfg, {}), cfg);
  assert.throws(() => googleClient(cfg, { SG_GOOGLE_YT_CLIENT_ID: ID }), /secret is missing/);
  assert.deepEqual(googleClient({}, {}), {});
  assert.match(describeGoogleClient({}), /NOT built in/);
});

test('the Store build bakes the key too, and the release workflow passes and requires it', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'scripts', 'build-store.js'), 'utf8'), /Object\.assign\(baked, googleClient\(cfg\)\)/);
  const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.match(yml, /SG_GOOGLE_YT_CLIENT_ID: \$\{\{ secrets\.SG_GOOGLE_YT_CLIENT_ID \}\}/);
  assert.match(yml, /SG_GOOGLE_YT_CLIENT_SECRET: \$\{\{ secrets\.SG_GOOGLE_YT_CLIENT_SECRET \}\}/);
  assert.match(yml, /SG_REQUIRE_YOUTUBE_KEY: '1'/);
});

test('no Google client is committed in the base config', () => {
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'main', 'tenant.config.json'), 'utf8'));
  assert.ok(!base.googleYoutubeClientId && !base.googleYoutubeClientSecret);
});
