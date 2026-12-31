'use strict';
// fingerprint-chromium is a third-party Chromium build downloaded from GitHub and then
// executed. A release tag can have its assets replaced after publication, so the
// download is pinned to an exact asset name, size and SHA-256, and a file that does
// not match is refused before extraction.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  FP_CHROMIUM_ASSET,
  FP_CHROMIUM_ASSETS,
  FP_CHROMIUM_VERSION,
  pickFpChromiumAsset,
  verifyFpChromiumArchive,
  pinnedFpChromiumBinary,
  pruneOldFpChromium,
  FP_CHROMIUM_CATALOG,
  fpChromiumCatalog,
  fpChromiumAssetFor,
  defaultFpChromiumVersion,
  listFpChromiumVersions,
  installedFpChromiumVersions,
  startFpChromiumDownload,
  sha256File
} = require('../src/main/browserDownloader');
const platform = require('../src/main/platform');

// A decoy asset for a DIFFERENT platform, proving the picker selects by name rather
// than taking the first entry. It must never collide with THIS platform's pinned name.
// Hardcoding the macOS dmg here made the suite fail on macOS alone, where the pinned
// asset IS that dmg: the picker matched the decoy's size 1 / digest 00 and correctly
// refused the build. It surfaced the first time the suite ran on a macOS runner.
const DECOY_ASSET_NAME = FP_CHROMIUM_ASSET.name.endsWith('_macos.dmg')
  ? 'ungoogled-chromium_148.0.7778.215-1.1_windows_x64.zip'
  : 'ungoogled-chromium_148.0.7778.215-1.1_macos.dmg';

const release = (overrides = {}) => ({
  assets: [
    { name: DECOY_ASSET_NAME, size: 1, browser_download_url: 'https://github.com/x/other', digest: 'sha256:00' },
    {
      name: FP_CHROMIUM_ASSET.name,
      size: FP_CHROMIUM_ASSET.size,
      digest: `sha256:${FP_CHROMIUM_ASSET.sha256}`,
      browser_download_url: 'https://github.com/adryfish/fingerprint-chromium/releases/download/148.0.7778.215/win.zip',
      ...overrides
    }
  ]
});

test('the pin is a concrete asset: exact name, byte size and 64-hex SHA-256', () => {
  // The pin is per-OS now (this asserts THIS platform's pinned asset), so accept any
  // of the three fingerprint-chromium archive kinds rather than only the Windows zip.
  assert.match(FP_CHROMIUM_ASSET.name, /(_windows_x64\.zip|_macos\.dmg|x86_64_linux\.tar\.xz)$/);
  assert.ok(Number.isInteger(FP_CHROMIUM_ASSET.size) && FP_CHROMIUM_ASSET.size > 50 * 1024 * 1024);
  assert.match(FP_CHROMIUM_ASSET.sha256, /^[0-9a-f]{64}$/);
});

test('pickFpChromiumAsset returns the pinned asset when GitHub reports the same build', () => {
  const picked = pickFpChromiumAsset(release());
  assert.equal(picked.name, FP_CHROMIUM_ASSET.name);
  assert.match(picked.url, /^https:\/\/github\.com\//);
});

test('pickFpChromiumAsset refuses a replaced asset or a missing one', () => {
  assert.throws(() => pickFpChromiumAsset(release({ digest: `sha256:${'a'.repeat(64)}` })), (e) => e.fatal === true && /does not match/.test(e.message));
  assert.throws(() => pickFpChromiumAsset(release({ size: FP_CHROMIUM_ASSET.size + 1 })), (e) => e.fatal === true);
  assert.throws(() => pickFpChromiumAsset({ assets: [] }), (e) => e.fatal === true && /no longer has the asset/.test(e.message));
  // A differently named asset (e.g. a new build suffix) is not silently accepted.
  // Derived from THIS platform's pinned name so the case is real on every OS rather
  // than only on Windows.
  const renamed = FP_CHROMIUM_ASSET.name.replace('-1.1_', '-1.2_').replace('-1-x86_64', '-2-x86_64');
  assert.notEqual(renamed, FP_CHROMIUM_ASSET.name, 'the rename must actually differ');
  assert.throws(() => pickFpChromiumAsset(release({ name: renamed })), (e) => e.fatal === true);
});

test('verifyFpChromiumArchive accepts only a file with the pinned size and digest', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-fp-'));
  const file = path.join(dir, 'archive.zip');
  const content = Buffer.from('not really a zip, but hashable');
  fs.writeFileSync(file, content);
  const good = { name: 'x.zip', size: content.length, sha256: crypto.createHash('sha256').update(content).digest('hex') };

  assert.equal(await sha256File(file), good.sha256);
  assert.equal(await verifyFpChromiumArchive(file, good), true);
  await assert.rejects(verifyFpChromiumArchive(file, { ...good, sha256: 'b'.repeat(64) }), (e) => e.fatal === true && /SHA-256/.test(e.message));
  await assert.rejects(verifyFpChromiumArchive(file, { ...good, size: content.length + 1 }), (e) => e.fatal === true && /bytes/.test(e.message));

  fs.rmSync(dir, { recursive: true, force: true });
});

test('the download flow verifies before extracting and deletes a mismatched archive', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'browserDownloader.js'), 'utf8');
  const start = src.indexOf('function startFpChromiumDownload(');
  const body = src.slice(start, src.indexOf('\nmodule.exports', start));
  const verifyAt = body.indexOf('verifyFpChromiumArchive(archive, pinned)');
  const extractAt = body.indexOf('extractFpChromium(archive');
  assert.ok(verifyAt > 0 && extractAt > verifyAt, 'verification must run before extraction');
  assert.match(body.slice(verifyAt, extractAt), /unlink\(archive\)/, 'a failed verification must delete the archive');
});

test('the default engine per platform is the newest build it has (158 on Windows/Linux, 148 on macOS)', () => {
  assert.equal(FP_CHROMIUM_ASSETS.win64.version, '158.0.8127.107');
  assert.equal(FP_CHROMIUM_ASSETS.linux64.version, '158.0.8127.107');
  assert.equal(FP_CHROMIUM_ASSETS['mac-arm64'].version, '148.0.7778.215');
  assert.equal(FP_CHROMIUM_ASSETS['mac-x64'].version, '148.0.7778.215');
  for (const a of Object.values(FP_CHROMIUM_ASSETS)) assert.ok(a.name.includes(a.version), a.name);
  assert.equal(FP_CHROMIUM_VERSION, FP_CHROMIUM_ASSET.version);
});

const V158 = '158.0.8127.107';
const V150 = '150.0.7871.186';
const V148 = '148.0.7778.215';

test('the catalog lists 158, 150, 148, with the pinned names, sizes and digests', () => {
  assert.deepEqual(FP_CHROMIUM_CATALOG.map((e) => e.version), [V158, V150, V148], 'newest first');
  assert.deepEqual(Object.keys(FP_CHROMIUM_CATALOG[0].assets).sort(), ['linux64', 'win64'], '158 has no macOS build');
  assert.deepEqual(Object.keys(FP_CHROMIUM_CATALOG[1].assets).sort(), ['linux64', 'win64'], '150 has no macOS build');
  assert.deepEqual(Object.keys(FP_CHROMIUM_CATALOG[2].assets).sort(), ['linux64', 'mac-arm64', 'mac-x64', 'win64']);
  const a158 = FP_CHROMIUM_CATALOG[0].assets;
  assert.deepEqual(a158.win64, { name: 'ungoogled-chromium_158.0.8127.107-1.1_windows_x64.zip', size: 219185550, sha256: 'c075b5a28cb07cf1729bd3d85768c8839b839b4202d70e50a030ac41b367056f' });
  assert.deepEqual(a158.linux64, { name: 'ungoogled-chromium-158.0.8127.107-1-x86_64_linux.tar.xz', size: 167293320, sha256: 'c2a1f0aae7e04b66a9e3603275399a15c56fc701658fd9a563e0e075c8050963' });
  const a150 = FP_CHROMIUM_CATALOG[1].assets;
  assert.deepEqual(a150.win64, { name: 'ungoogled-chromium_150.0.7871.186-1.1_windows_x64.zip', size: 193743241, sha256: '4d549c326e51ebbabf562fd365eb5380d9d4a81200da2c60f075c688d9a77e03' });
  assert.deepEqual(a150.linux64, { name: 'ungoogled-chromium-150.0.7871.186-1-x86_64_linux.tar.xz', size: 145806232, sha256: '48eff860053efd9ad498d51370f0a1f59f983df39c02a72ad2a8682cdead4055' });
  const a148 = FP_CHROMIUM_CATALOG[2].assets;
  assert.equal(a148.win64.sha256, '9ef3f471b7a6641b4224532522b29141ce3746e27d55788d88e2fd951f362579');
  assert.equal(a148['mac-x64'].sha256, 'b72f091e2e1a7583eed389c4b8e3534ed355e568af8c8bbf8fc30a25e23ca679');
  assert.equal(a148.linux64.sha256, '70d239830332e5820aa34dfcb284161cac0429eee25da642830afe04bda717f4');
  for (const e of FP_CHROMIUM_CATALOG) for (const a of Object.values(e.assets)) {
    assert.ok(a.name.includes(e.version), a.name);
    assert.match(a.sha256, /^[0-9a-f]{64}$/);
    assert.ok(a.size > 50 * 1024 * 1024);
  }
});

test('per-OS availability: 158 and 150 on Windows and Linux only, 148 everywhere; the default is the newest', () => {
  assert.deepEqual(fpChromiumCatalog('win64').map((a) => a.version), [V158, V150, V148]);
  assert.deepEqual(fpChromiumCatalog('linux64').map((a) => a.version), [V158, V150, V148]);
  assert.deepEqual(fpChromiumCatalog('mac-arm64').map((a) => a.version), [V148]);
  assert.deepEqual(fpChromiumCatalog('mac-x64').map((a) => a.version), [V148]);
  assert.equal(defaultFpChromiumVersion('win64'), V158);
  assert.equal(defaultFpChromiumVersion('mac-arm64'), V148);
  assert.equal(fpChromiumAssetFor(V150, 'mac-arm64'), null);
  assert.equal(fpChromiumAssetFor('149.0.0.0', 'win64'), null);
  assert.equal(fpChromiumAssetFor(V148, 'win64').version, V148);
});

test('listFpChromiumVersions reports version, availability, install state, status and the default', () => {
  const list = listFpChromiumVersions();
  assert.deepEqual(list.map((e) => e.version), [V158, V150, V148]);
  for (const e of list) {
    assert.equal(typeof e.available, 'boolean');
    assert.equal(typeof e.installed, 'boolean');
    assert.equal(typeof e.isDefault, 'boolean');
    assert.equal(e.status.version, e.version);
    assert.ok(['idle', 'resolving', 'downloading', 'verifying', 'extracting', 'done', 'error'].includes(e.status.state));
  }
  assert.equal(list.filter((e) => e.isDefault).length, 1);
  assert.equal(list.find((e) => e.isDefault).version, FP_CHROMIUM_VERSION);
  assert.equal(list.find((e) => e.version === V150).available, fpChromiumCatalog().some((a) => a.version === V150));
});

test('starting a download for a version this OS has no build for is refused, not attempted', () => {
  const r = startFpChromiumDownload('149.0.1.1');
  assert.equal(r.state, 'error');
  assert.match(r.error, /not available/);
});

test('every version downloads through the same verified path (size and SHA-256 before extraction)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'browserDownloader.js'), 'utf8');
  assert.match(src, /async function resolveFpChromiumAsset\(version/);
  assert.match(src, /releases\/tags\/\$\{pinned\.version\}/, 'release looked up by the version tag');
  assert.match(src, /verifyFpChromiumArchive\(archive, pinned\)/, 'the wanted version is verified against its own pin');
});

const winOnly = { skip: process.platform !== 'win32' && 'Windows folder layout' };

test('install and prune: catalog versions side by side are kept, an unknown engine folder is removed', winOnly, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-fp-'));
  try {
    const mk = (dir) => { fs.mkdirSync(path.join(root, dir), { recursive: true }); fs.writeFileSync(path.join(root, dir, 'chrome.exe'), 'x'); };
    const d150 = `ungoogled-chromium_${V150}-1.1_windows_x64`;
    const d148 = `ungoogled-chromium_${V148}-1.1_windows_x64`;
    const dOld = 'ungoogled-chromium_146.0.7000.1-1.1_windows_x64';
    mk(dOld);
    assert.deepEqual(installedFpChromiumVersions(root), [], 'an unknown version is not a catalog install');
    assert.deepEqual(await pruneOldFpChromium(root), [], 'nothing is removed while no catalog engine is in place');
    mk(d148);
    assert.deepEqual(installedFpChromiumVersions(root), [V148]);
    assert.equal(pinnedFpChromiumBinary(root, V150), null, 'only 148 on disk: 150 is not installed');
    mk(d150);
    assert.deepEqual(installedFpChromiumVersions(root), [V150, V148]);
    assert.match(pinnedFpChromiumBinary(root, V148), /148\.0\.7778\.215/);
    assert.match(pinnedFpChromiumBinary(root, V150), /150\.0\.7871\.186/);
    // The launcher's scan prefers a given version when several are on disk.
    assert.match(platform.findFpChromiumBinary(root, 'win32', V148), /148\.0\.7778\.215/);
    assert.deepEqual(await pruneOldFpChromium(root), [dOld], '148 is no longer pruned, only the unknown folder');
    assert.equal(fs.existsSync(path.join(root, d148)), true);
    assert.equal(fs.existsSync(path.join(root, d150)), true);
    assert.equal(fs.existsSync(path.join(root, dOld)), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('start-up upgrade downloads the default engine when any engine is installed (and keeps the others)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'browserDownloader.js'), 'utf8');
  const body = src.slice(src.indexOf('async function upgradeFpChromiumIfOutdated'), src.indexOf('async function resolveFpChromiumAsset'));
  assert.match(body, /anyInstalled && !fpChromiumInstalled\(\)/, 'some engine installed, the default one is not');
  assert.match(body, /startFpChromiumDownload\(\)/, 'downloads the default version');
});
