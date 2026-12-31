'use strict';
// On-demand Chrome-for-Testing downloads, so the app ships without bundled Chrome builds.
// Downloads stream to a partial zip and persist the byte offset, so after a crash or shutdown a
// Range request resumes where it stopped. Pause and Resume use the same path.
const https = require('node:https');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { assertAllowedDownloadUrl, resolveRedirect, HOSTS } = require('./downloadGuard');
const platform = require('./platform');
const { extractZipCrossPlatform, extractFpChromium, ensureExecutable } = require('./extractArchive');
// `app` is a string path (not the API object) when required outside Electron
// (e.g. unit tests), so `app && app.isPackaged` is a safe runtime guard.
const { app } = require('electron');

const CFT_ENDPOINT = 'https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json';
// In a packaged build __dirname is inside app.asar (a file), so ../../chrome writes fail with ENOTDIR.
// Use userData when packaged; dev keeps the project-root cache.
const CHROME_ROOT = (app && app.isPackaged)
  ? path.join(app.getPath('userData'), 'chrome')
  : path.resolve(__dirname, '../../chrome');
const STATE_FILE = path.join(CHROME_ROOT, '.download-state.json');
// Chrome-for-Testing platform key and on-disk layout for this machine
// (win64 | mac-x64 | mac-arm64 | linux64). Everything below resolves through it.
const CFT_PLATFORM = platform.cftPlatform();

// version -> { version, major, percent, state, error, receivedBytes, totalBytes, url, dest }
// state: queued | downloading | extracting | done | error | paused | interrupted
const downloads = new Map();
// version -> function that aborts the in-flight request (set while downloading).
const aborters = new Map();
// versions the user explicitly paused (so an aborted stream isn't treated as error).
const paused = new Set();
let cachedVersions = null;
let cachedAt = 0;
let lastPersist = 0;

function cmpVersion(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function persistState(force) {
  const now = Date.now();
  if (!force && now - lastPersist < 1000) return; // throttle progress writes
  lastPersist = now;
  const resumable = [];
  for (const e of downloads.values()) {
    // Only persist things worth resuming. 'done'/'error'/'queued' don't need it.
    if (e.state === 'downloading' || e.state === 'paused' || e.state === 'interrupted' || e.state === 'extracting') {
      resumable.push({ version: e.version, major: e.major, url: e.url || '', dest: e.dest || '', receivedBytes: e.receivedBytes || 0, totalBytes: e.totalBytes || 0, state: e.state, updatedAt: now });
    }
  }
  try {
    fs.mkdirSync(CHROME_ROOT, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(resumable));
  } catch (e) { /* best-effort */ }
}

// At boot, a download that was mid-flight when the app died is shown as "interrupted" (its partial
// zip is still on disk) so the UI can offer Resume. Nothing auto-resumes.
async function initResumableState() {
  let raw;
  try { raw = await fsp.readFile(STATE_FILE, 'utf8'); } catch (e) { return; }
  let list;
  try { list = JSON.parse(raw); } catch (e) { return; }
  if (!Array.isArray(list)) return;
  for (const s of list) {
    if (!s || !s.version) continue;
    if (isInstalled(s.version)) continue; // already finished since
    let partial = 0;
    if (s.dest) { try { partial = (await fsp.stat(s.dest)).size; } catch (e) { partial = 0; } }
    if (partial <= 0) continue; // nothing to resume from
    const total = s.totalBytes || 0;
    downloads.set(s.version, {
      version: s.version,
      major: s.major || parseInt(s.version, 10),
      percent: total ? Math.min(90, Math.round((partial / total) * 90)) : 0,
      state: 'interrupted',
      error: null,
      receivedBytes: partial,
      totalBytes: total,
      url: s.url || '',
      dest: s.dest || ''
    });
  }
}

function httpsGet(url, allowedHosts = HOSTS.chrome, label = 'Chrome download', redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('Too many redirects'));
    // https only, with the vendor-host allowlist checked on the URL and every redirect.
    let target;
    try { target = assertAllowedDownloadUrl(url, allowedHosts, label); }
    catch (e) { return reject(e); }
    const req = https.get(target, { headers: { 'User-Agent': 'SoftGlaze' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        let next;
        try { next = resolveRedirect(res.headers.location, target, allowedHosts, label); }
        catch (e) { return reject(e); }
        return httpsGet(next, allowedHosts, label, redirects + 1).then(resolve, reject);
      }
      resolve(res);
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('Request timed out')));
  });
}

async function fetchJson(url, allowedHosts = HOSTS.chrome, label = 'Chrome download') {
  const res = await httpsGet(url, allowedHosts, label);
  if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode} fetching ${label} metadata`);
  let data = '';
  for await (const chunk of res) data += chunk;
  return JSON.parse(data);
}

// Version keys end up in a path that is recursively removed on a fatal error, so reject anything but
// a plain version (major, or up to 4 dotted parts); '/' or '..' must never get that far.
function isValidVersionKey(key) {
  return /^\d+(\.\d+){0,3}$/.test(String(key));
}

function chromeTargetDir(version) {
  return path.join(CHROME_ROOT, platform.chromeInstallDirName(version));
}

function chromeBinaryPath(version) {
  return path.join(chromeTargetDir(version), platform.chromeBinaryFromInstallDir());
}

function isInstalled(version) {
  try { return fs.existsSync(chromeBinaryPath(version)); }
  catch (e) { return false; }
}

// Latest Chrome-for-Testing build per major version for this platform.
async function listDownloadableVersions() {
  const now = Date.now();
  if (cachedVersions && now - cachedAt < 10 * 60 * 1000) return cachedVersions;
  const json = await fetchJson(CFT_ENDPOINT);
  const byMajor = new Map();
  for (const v of json.versions || []) {
    const dl = ((v.downloads && v.downloads.chrome) || []).find((d) => d.platform === CFT_PLATFORM);
    if (!dl) continue;
    const major = parseInt(v.version, 10);
    if (!Number.isFinite(major)) continue;
    const prev = byMajor.get(major);
    if (!prev || cmpVersion(v.version, prev.version) > 0) byMajor.set(major, { version: v.version, major, url: dl.url });
  }
  cachedVersions = Array.from(byMajor.values()).sort((a, b) => b.major - a.major);
  cachedAt = now;
  return cachedVersions;
}

// GET that keeps custom headers (Range) across redirects. Resolves with the final { res, req }
// so the caller can abort the live request.
function rawGet(url, headers, allowedHosts = HOSTS.chrome, label = 'Chrome download', redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('Too many redirects'));
    // https only, with the vendor-host allowlist checked on the URL and every redirect.
    let target;
    try { target = assertAllowedDownloadUrl(url, allowedHosts, label); }
    catch (e) { return reject(e); }
    const req = https.get(target, { headers: Object.assign({ 'User-Agent': 'SoftGlaze' }, headers) }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        let next;
        try { next = resolveRedirect(res.headers.location, target, allowedHosts, label); }
        catch (e) { return reject(e); }
        return rawGet(next, headers, allowedHosts, label, redirects + 1).then(resolve, reject);
      }
      resolve({ res, req });
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error('Request timed out')));
  });
}

// Resumable download: if `dest` already holds bytes, requests the rest with Range, and restarts
// cleanly if the server ignores it (200). `registerAbort` receives an abort fn for pause.
// Resolves with { received, total }.
async function downloadToFile(url, dest, onProgress, registerAbort, allowedHosts = HOSTS.chrome, label = 'Chrome download') {
  let startByte = 0;
  try { startByte = (await fsp.stat(dest)).size; } catch (e) { startByte = 0; }

  const headers = {};
  if (startByte > 0) headers.Range = `bytes=${startByte}-`;

  const { res, req } = await rawGet(url, headers, allowedHosts, label);
  if (registerAbort) registerAbort(() => { try { req.destroy(new Error('aborted')); } catch (e) {} });

  let received = startByte;
  let total = 0;
  let append = false;

  if (res.statusCode === 206) {
    append = true; // server honored Range - append to the partial file
    const cr = res.headers['content-range'] || '';
    const m = /\/(\d+)\s*$/.exec(cr);
    total = m ? parseInt(m[1], 10) : startByte + parseInt(res.headers['content-length'] || '0', 10);
  } else if (res.statusCode === 200) {
    append = false; // server ignored Range (or fresh start) - overwrite from zero
    received = 0;
    total = parseInt(res.headers['content-length'] || '0', 10);
  } else if (res.statusCode === 416) {
    // Range not satisfiable: the partial file is already >= the resource. Treat as
    // complete and let the caller verify/extract.
    res.resume();
    onProgress(startByte, startByte);
    return { received: startByte, total: startByte };
  } else {
    res.resume();
    throw new Error(`HTTP ${res.statusCode} downloading browser`);
  }

  await new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(dest, { flags: append ? 'a' : 'w' });
    let settled = false;
    const finish = (fn, arg) => { if (!settled) { settled = true; fn(arg); } };
    res.on('data', (c) => { received += c.length; onProgress(received, total); });
    res.on('error', (e) => finish(reject, e));
    res.on('aborted', () => finish(reject, Object.assign(new Error('Download aborted'), { aborted: true })));
    ws.on('error', (e) => finish(reject, e));
    ws.on('finish', () => finish(resolve));
    res.pipe(ws);
  });

  return { received, total };
}

// Cross-platform .zip extraction (Chrome for Testing and fingerprint-chromium); keeps the exec bit.
function extractZip(zipPath, destDir) {
  return extractZipCrossPlatform(zipPath, destDir);
}

// Starts or resumes a background download and install. Returns the progress entry.
function startDownload(versionOrMajor) {
  const key = String(versionOrMajor);
  // Reject a non-version key before any fs or network work, so a value like '../../..' never reaches
  // chromeTargetDir() or fsp.rm().
  if (!isValidVersionKey(key)) {
    return { version: key, major: parseInt(key, 10) || 0, percent: 0, state: 'error', error: 'Invalid Chrome version.', receivedBytes: 0, totalBytes: 0, url: '', dest: '' };
  }
  const active = downloads.get(key);
  if (active && (active.state === 'downloading' || active.state === 'extracting')) return active;

  // Reuse the existing entry when resuming an interrupted/paused download so its
  // receivedBytes / dest survive; otherwise start a fresh one.
  const entry = (active && (active.state === 'interrupted' || active.state === 'paused' || active.state === 'error'))
    ? active
    : { version: key, major: parseInt(key, 10), percent: 0, state: 'queued', error: null, receivedBytes: 0, totalBytes: 0, url: '', dest: '' };
  entry.state = 'queued';
  entry.error = null;
  paused.delete(entry.version);
  downloads.set(entry.version, entry);

  (async () => {
    let reachedExtraction = false;
    try {
      const list = await listDownloadableVersions();
      const found = list.find((x) => x.version === entry.version || String(x.major) === entry.version);
      if (!found) throw Object.assign(new Error(`No downloadable ${CFT_PLATFORM} build for "${entry.version}".`), { fatal: true });
      // Re-key the entry to the exact resolved version.
      if (entry.version !== found.version) {
        downloads.delete(entry.version);
        entry.version = found.version;
        entry.major = found.major;
        downloads.set(found.version, entry);
      }
      entry.url = found.url;

      if (isInstalled(found.version)) { entry.state = 'done'; entry.percent = 100; persistState(true); return; }

      const dir = chromeTargetDir(found.version);
      await fsp.mkdir(dir, { recursive: true });
      const zip = path.join(dir, '_download.zip');
      entry.dest = zip;

      entry.state = 'downloading';
      persistState(true);
      const { received, total } = await downloadToFile(found.url, zip, (rec, tot) => {
        entry.receivedBytes = rec;
        entry.totalBytes = tot || entry.totalBytes;
        entry.percent = tot ? Math.min(90, Math.round((rec / tot) * 90)) : entry.percent;
        persistState(false);
      }, (abortFn) => { aborters.set(found.version, abortFn); });
      aborters.delete(found.version);

      // If the expected size is known and fell short, the stream was cut (a silent socket close can still
      // flush 'finish'). Never extract a truncated zip; surface it as resumable.
      if (total && received < total) {
        throw Object.assign(new Error('Connection interrupted before completion.'), { interrupted: true });
      }

      reachedExtraction = true;
      entry.state = 'extracting';
      entry.percent = 92;
      persistState(true);
      await extractZip(zip, dir);
      await fsp.unlink(zip).catch(() => {});
      ensureExecutable(chromeBinaryPath(found.version)); // no-op on Windows

      if (!isInstalled(found.version)) throw Object.assign(new Error('Extracted but the Chrome binary was not found.'), { fatal: true });
      entry.percent = 100;
      entry.state = 'done';
      aborters.delete(found.version);
      persistState(true);
    } catch (e) {
      aborters.delete(entry.version);
      const wasPaused = paused.has(entry.version);
      const isInterrupted = wasPaused || (e && (e.aborted || e.interrupted));
      if (isInterrupted && !(e && e.fatal)) {
        // Keep the partial file + state so the user can resume from the exact byte.
        entry.state = wasPaused ? 'paused' : 'interrupted';
        entry.error = wasPaused ? null : (e instanceof Error ? e.message : String(e));
        try { entry.receivedBytes = (await fsp.stat(entry.dest)).size; } catch (_) {}
        entry.percent = entry.totalBytes ? Math.min(90, Math.round((entry.receivedBytes / entry.totalBytes) * 90)) : entry.percent;
        persistState(true);
        return;
      }
      // Fatal / corrupt: clear the half-install so it can't shadow a real one.
      entry.state = 'error';
      entry.error = e instanceof Error ? e.message : String(e);
      // Only clear a half-extracted install; never delete a resumable partial that
      // failed at the catalogue/download stage (that is what resume exists for).
      try { if (reachedExtraction && entry.version && !isInstalled(entry.version)) await fsp.rm(chromeTargetDir(entry.version), { recursive: true, force: true }); } catch (_) {}
      persistState(true);
    }
  })();

  return entry;
}

// Pauses an in-flight download: aborts the socket but keeps the partial file and state, so
// startDownload(version) later resumes from the saved byte offset.
function pauseDownload(versionOrMajor) {
  const key = String(versionOrMajor);
  let entry = downloads.get(key);
  if (!entry) { for (const e of downloads.values()) { if (String(e.major) === key) { entry = e; break; } } }
  if (!entry) return { ok: false, error: 'No such download.' };
  if (entry.state !== 'downloading' && entry.state !== 'queued') return { ok: false, error: `Cannot pause a ${entry.state} download.` };
  paused.add(entry.version);
  const abort = aborters.get(entry.version);
  if (abort) abort();
  entry.state = 'paused';
  persistState(true);
  return { ok: true, version: entry.version, state: entry.state };
}

function resumeDownload(versionOrMajor) {
  return startDownload(versionOrMajor);
}

function getDownloadStatus() {
  return Array.from(downloads.values());
}

// Extracts any leftover *.zip directly in the Chrome root (e.g. a half-finished manual download)
// into its version folder, then removes the zip.
async function reconcileStrayZips() {
  let entries = [];
  try { entries = await fsp.readdir(CHROME_ROOT); } catch (e) { return; }
  for (const name of entries) {
    if (!/\.zip$/i.test(name)) continue;
    const m = name.match(/(\d+\.\d+\.\d+\.\d+)/);
    if (!m) continue;
    const version = m[1];
    const zipPath = path.join(CHROME_ROOT, name);
    if (isInstalled(version)) { await fsp.unlink(zipPath).catch(() => {}); continue; }
    // A real Chrome-for-Testing zip is ~150-200 MB; anything tiny is a corrupt or
    // half-finished download - delete it rather than fail to extract every launch.
    try {
      const st = await fsp.stat(zipPath);
      if (st.size < 30 * 1024 * 1024) { await fsp.unlink(zipPath).catch(() => {}); continue; }
    } catch (e) { continue; }
    try {
      const dir = chromeTargetDir(version);
      await fsp.mkdir(dir, { recursive: true });
      await extractZip(zipPath, dir);
      if (isInstalled(version)) await fsp.unlink(zipPath).catch(() => {});
      else await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    } catch (e) {
      await fsp.rm(chromeTargetDir(version), { recursive: true, force: true }).catch(() => {});
    }
  }
}

// fingerprint-chromium (native anti-detect engine), one-shot GitHub download into FP_CHROMIUM_ROOT,
// next to CHROME_ROOT, matching browserEngine.resolveAntidetectBinary. The release extracts to a
// versioned subdir, which the launcher's resolver searches one level deep.
const FP_CHROMIUM_ROOT = path.join(path.dirname(CHROME_ROOT), 'fp-chromium');
const FP_CHROMIUM_REPO = 'adryfish/fingerprint-chromium';
// Engine catalog: several versions side by side (like AdsPower kernels), newest first. Each is pinned
// per OS by release asset name, size and SHA-256 as GitHub reports them. A tag can have its assets
// replaced after publication, so a download that does not match is deleted, never run. Add a version
// deliberately after re-validating it rather than tracking "latest".
// Why three versions:
//   158.0.8127.107 - measured 31 Dec 2026: TLS (JA4) and HTTP/2 identical to real Chrome 159 direct and through
//     HTTP and SOCKS5 proxies, and canvas spoofing no longer hangs pages. It adds no WebGL image noise of its own
//     with canvas spoofing on, so the page script adds it (browserEngine.nativeWebglNoiseNeeded). Auto gives it to
//     new profiles only (browserEngine.chooseAntidetectEngine). No macOS build.
// And from 9 Dec 2026:
//   150.0.7871.186 - its TLS is accepted by DataImpulse residential exits where 148's connections are
//     reset (pages fail ~5% on 148 even with relay retries), BUT its canvas spoofing hangs page main
//     threads ~15 s after load (BrowserScan, Pixelscan, CreepJS, Facebook, YouTube) for every seed.
//     With --disable-spoofing=canvas it is fully fine. No macOS build.
//   148.0.7778.215 - canvas noise works; some residential proxies reset its TLS.
// The launcher (browserEngine.chooseAntidetectEngine) therefore runs 150 only with canvas noise OFF, which
// is also what BrowserScan and Pixelscan want (the engine's canvas noise is what they flag), and never
// runs 150 with canvas noise on (it adds --disable-spoofing=canvas and warns instead).
const FP_CHROMIUM_CATALOG = Object.freeze([
  Object.freeze({
    version: '158.0.8127.107',
    assets: Object.freeze({
      'win64': { name: 'ungoogled-chromium_158.0.8127.107-1.1_windows_x64.zip', size: 219185550, sha256: 'c075b5a28cb07cf1729bd3d85768c8839b839b4202d70e50a030ac41b367056f' },
      'linux64': { name: 'ungoogled-chromium-158.0.8127.107-1-x86_64_linux.tar.xz', size: 167293320, sha256: 'c2a1f0aae7e04b66a9e3603275399a15c56fc701658fd9a563e0e075c8050963' }
    })
  }),
  Object.freeze({
    version: '150.0.7871.186',
    assets: Object.freeze({
      'win64': { name: 'ungoogled-chromium_150.0.7871.186-1.1_windows_x64.zip', size: 193743241, sha256: '4d549c326e51ebbabf562fd365eb5380d9d4a81200da2c60f075c688d9a77e03' },
      'linux64': { name: 'ungoogled-chromium-150.0.7871.186-1-x86_64_linux.tar.xz', size: 145806232, sha256: '48eff860053efd9ad498d51370f0a1f59f983df39c02a72ad2a8682cdead4055' }
    })
  }),
  Object.freeze({
    version: '148.0.7778.215',
    assets: Object.freeze({
      'win64': { name: 'ungoogled-chromium_148.0.7778.215-1.1_windows_x64.zip', size: 189767686, sha256: '9ef3f471b7a6641b4224532522b29141ce3746e27d55788d88e2fd951f362579' },
      'mac-x64': { name: 'ungoogled-chromium_148.0.7778.215-1.1_macos.dmg', size: 140187500, sha256: 'b72f091e2e1a7583eed389c4b8e3534ed355e568af8c8bbf8fc30a25e23ca679' },
      'mac-arm64': { name: 'ungoogled-chromium_148.0.7778.215-1.1_macos.dmg', size: 140187500, sha256: 'b72f091e2e1a7583eed389c4b8e3534ed355e568af8c8bbf8fc30a25e23ca679' },
      'linux64': { name: 'ungoogled-chromium-148.0.7778.215-1-x86_64_linux.tar.xz', size: 141269020, sha256: '70d239830332e5820aa34dfcb284161cac0429eee25da642830afe04bda717f4' }
    })
  })
]);

// Versions of the catalog that have a build for `plat`, newest first: [{ version, ...asset }].
function fpChromiumCatalog(plat = CFT_PLATFORM) {
  return FP_CHROMIUM_CATALOG.filter((e) => e.assets[plat]).map((e) => ({ version: e.version, ...e.assets[plat] }));
}
function fpChromiumAssetFor(version, plat = CFT_PLATFORM) {
  return fpChromiumCatalog(plat).find((a) => a.version === String(version)) || null;
}
function defaultFpChromiumVersion(plat = CFT_PLATFORM) {
  const list = fpChromiumCatalog(plat);
  return list.length ? list[0].version : fpChromiumCatalog('win64')[0].version;
}

// Per platform: the default (newest) asset, with its version. Kept for callers that index by platform.
const FP_CHROMIUM_ASSETS = Object.freeze(Object.fromEntries(
  ['win64', 'mac-x64', 'mac-arm64', 'linux64'].map((p) => [p, fpChromiumCatalog(p)[0]])
));
// The default engine for this machine (the newest build it has). The macOS .dmg serves both arches
// (an x64 build runs under Rosetta on Apple Silicon if it is not universal).
const FP_CHROMIUM_ASSET = FP_CHROMIUM_ASSETS[CFT_PLATFORM] || FP_CHROMIUM_ASSETS['win64'];
const FP_CHROMIUM_VERSION = FP_CHROMIUM_ASSET.version;
// macOS installs are .app bundles with no version in the folder name: one install, shared by every
// version that platform lists (148 only), so any install counts there.
const FP_VERSIONED_DIRS = !String(CFT_PLATFORM).startsWith('mac');

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

// Picks the pinned asset from a GitHub release payload. Fatal when it is missing or GitHub reports
// a different size or digest (the asset was replaced), so nothing is downloaded.
function pickFpChromiumAsset(release, pinned = FP_CHROMIUM_ASSET) {
  const assets = (release && release.assets) || [];
  const asset = assets.find((a) => a && a.name === pinned.name);
  const version = pinned.version || FP_CHROMIUM_VERSION;
  if (!asset || !asset.browser_download_url) {
    throw Object.assign(new Error(`fingerprint-chromium ${version} no longer has the asset ${pinned.name}.`), { fatal: true });
  }
  const reported = String(asset.digest || '').toLowerCase().replace(/^sha256:/, '');
  if ((reported && reported !== pinned.sha256) || (asset.size != null && Number(asset.size) !== pinned.size)) {
    throw Object.assign(new Error(`fingerprint-chromium ${pinned.name} on GitHub does not match the pinned build (size or SHA-256 changed). Refusing to download it.`), { fatal: true });
  }
  return { version, url: asset.browser_download_url, name: asset.name };
}

// Verify a downloaded archive against the pinned size and SHA-256. Resolves true, or
// rejects with a fatal error.
async function verifyFpChromiumArchive(file, pinned = FP_CHROMIUM_ASSET) {
  const { size } = await fsp.stat(file);
  if (size !== pinned.size) {
    throw Object.assign(new Error(`fingerprint-chromium download is ${size} bytes, expected ${pinned.size}.`), { fatal: true });
  }
  const actual = await sha256File(file);
  if (actual !== pinned.sha256) {
    throw Object.assign(new Error('fingerprint-chromium download failed SHA-256 verification. Refusing to install it.'), { fatal: true });
  }
  return true;
}

// The binary of one engine version (default: the newest this OS has), or null. Windows/Linux releases
// extract to a folder named after the version, so another version left in the same root does not count.
function pinnedFpChromiumBinary(root = FP_CHROMIUM_ROOT, version = FP_CHROMIUM_VERSION) {
  if (!FP_VERSIONED_DIRS) return fpChromiumAssetFor(version) ? platform.findFpChromiumBinary(root) : null;
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.includes(version)); } catch (e) { return null; }
  for (const d of dirs) {
    const bin = platform.findFpChromiumBinary(path.join(root, d.name));
    if (bin) return bin;
  }
  return null;
}

function fpChromiumInstalled(version = FP_CHROMIUM_VERSION) {
  return !!pinnedFpChromiumBinary(FP_CHROMIUM_ROOT, version);
}

// Catalog versions of this OS that are installed, newest first.
function installedFpChromiumVersions(root = FP_CHROMIUM_ROOT) {
  return fpChromiumCatalog().map((a) => a.version).filter((v) => !!pinnedFpChromiumBinary(root, v));
}

// Engine folders that belong to no catalog version (an engine we no longer ship). Catalog versions are
// never removed: they sit side by side. Removed only once at least one catalog engine is in place, and
// a folder still in use by an open profile cannot be deleted on Windows and is simply retried next start.
async function pruneOldFpChromium(root = FP_CHROMIUM_ROOT) {
  if (!FP_VERSIONED_DIRS || !installedFpChromiumVersions(root).length) return [];
  const known = FP_CHROMIUM_CATALOG.map((e) => e.version);
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { return []; }
  const removed = [];
  for (const d of dirs) {
    if (!d.isDirectory() || !/^ungoogled-chromium/i.test(d.name) || known.some((v) => d.name.includes(v))) continue;
    try { await fsp.rm(path.join(root, d.name), { recursive: true, force: true, maxRetries: 2 }); removed.push(d.name); } catch (e) { /* in use: next start */ }
  }
  return removed;
}

// At app start: an install that has some engine but not the default (newest) one fetches the default in
// the background (same pinned, verified download as the Browsers page). Other installed versions stay;
// profiles keep launching on what is installed until the new one is ready.
async function upgradeFpChromiumIfOutdated() {
  try {
    const removed = await pruneOldFpChromium();
    if (removed.length) console.log(`[SG][engine] removed unsupported anti-detect engine(s): ${removed.join(', ')}`);
    const anyInstalled = !!platform.findFpChromiumBinary(FP_CHROMIUM_ROOT);
    if (anyInstalled && !fpChromiumInstalled()) {
      console.log(`[SG][engine] downloading the newest anti-detect engine ${FP_CHROMIUM_VERSION}`);
      return startFpChromiumDownload();
    }
  } catch (e) { /* never blocks start-up */ }
  return null;
}

async function resolveFpChromiumAsset(version = FP_CHROMIUM_VERSION) {
  const pinned = fpChromiumAssetFor(version);
  if (!pinned) throw Object.assign(new Error(`The anti-detect engine ${version} has no build for this system.`), { fatal: true });
  const api = `https://api.github.com/repos/${FP_CHROMIUM_REPO}/releases/tags/${pinned.version}`;
  const rel = await fetchJson(api, HOSTS.fpchromium, 'fingerprint-chromium release');
  return pickFpChromiumAsset(rel, pinned);
}

// state: idle | resolving | downloading | verifying | extracting | done | error. One entry per version.
const fpStatuses = new Map();
const fpInflight = new Map();
const IDLE_FP_STATUS = Object.freeze({ state: 'idle', percent: 0, error: null, receivedBytes: 0, totalBytes: 0 });

function getFpChromiumStatus(version = FP_CHROMIUM_VERSION) {
  return { ...(fpStatuses.get(version) || IDLE_FP_STATUS), installed: fpChromiumInstalled(version), version };
}

// The catalog for the Browsers page: every version with whether this OS has a build, whether it is
// installed, its download status, and which one is the default (the newest this OS has).
function listFpChromiumVersions() {
  return FP_CHROMIUM_CATALOG.map((e) => {
    const available = !!e.assets[CFT_PLATFORM];
    return {
      version: e.version,
      available,
      installed: available && fpChromiumInstalled(e.version),
      isDefault: available && e.version === FP_CHROMIUM_VERSION,
      size: available ? e.assets[CFT_PLATFORM].size : 0,
      status: getFpChromiumStatus(e.version)
    };
  });
}

// Starts the install of one engine version (default: the newest, ~180 MB), or returns the in-flight one.
// A no-op when already installed or downloading. An unknown or unavailable version is an error status.
function startFpChromiumDownload(version = FP_CHROMIUM_VERSION) {
  const wanted = String(version || FP_CHROMIUM_VERSION);
  const pinned = fpChromiumAssetFor(wanted);
  if (!pinned) {
    return { state: 'error', percent: 0, error: `The anti-detect engine ${wanted} is not available for this system.`, receivedBytes: 0, totalBytes: 0, installed: false, version: wanted };
  }
  if (fpChromiumInstalled(wanted)) { fpStatuses.set(wanted, { state: 'done', percent: 100, error: null, receivedBytes: 0, totalBytes: 0 }); return getFpChromiumStatus(wanted); }
  if (fpInflight.has(wanted)) return getFpChromiumStatus(wanted);
  const status = { state: 'resolving', percent: 0, error: null, receivedBytes: 0, totalBytes: 0 };
  fpStatuses.set(wanted, status);
  fpInflight.set(wanted, (async () => {
    try {
      const { url } = await resolveFpChromiumAsset(wanted);
      await fsp.mkdir(FP_CHROMIUM_ROOT, { recursive: true });
      // Neutral extension: the artifact is a .zip (win), .dmg (mac) or .tar.xz (linux);
      // extractFpChromium dispatches by platform and each extractor content-sniffs.
      const archive = path.join(FP_CHROMIUM_ROOT, `_fp-download-${wanted}.part`);
      status.state = 'downloading';
      const { received, total } = await downloadToFile(url, archive, (rec, tot) => {
        status.receivedBytes = rec;
        status.totalBytes = tot || status.totalBytes;
        status.percent = tot ? Math.min(90, Math.round((rec / tot) * 90)) : status.percent;
      }, null, HOSTS.fpchromium, 'fingerprint-chromium download');
      if (total && received < total) throw new Error('Connection interrupted before completion.');
      status.state = 'verifying';
      try {
        await verifyFpChromiumArchive(archive, pinned);
      } catch (verifyErr) {
        // Never keep a mismatched archive: the next attempt must start from zero,
        // not resume on top of bad bytes.
        await fsp.unlink(archive).catch(() => {});
        throw verifyErr;
      }
      status.state = 'extracting';
      status.percent = 92;
      await extractFpChromium(archive, FP_CHROMIUM_ROOT);
      await fsp.unlink(archive).catch(() => {});
      const fpBin = pinnedFpChromiumBinary(FP_CHROMIUM_ROOT, wanted);
      if (!fpBin) throw Object.assign(new Error('Extracted but the fingerprint-chromium binary was not found.'), { fatal: true });
      ensureExecutable(fpBin); // no-op on Windows
      status.state = 'done';
      status.percent = 100;
    } catch (e) {
      status.state = 'error';
      status.error = e instanceof Error ? e.message : String(e);
    } finally { fpInflight.delete(wanted); }
  })());
  return getFpChromiumStatus(wanted);
}

module.exports = {
  listDownloadableVersions,
  isValidVersionKey,
  startDownload,
  pauseDownload,
  resumeDownload,
  getDownloadStatus,
  isInstalled,
  reconcileStrayZips,
  initResumableState,
  CHROME_ROOT,
  FP_CHROMIUM_ROOT,
  startFpChromiumDownload,
  getFpChromiumStatus,
  upgradeFpChromiumIfOutdated,
  pruneOldFpChromium,
  pinnedFpChromiumBinary,
  installedFpChromiumVersions,
  listFpChromiumVersions,
  fpChromiumCatalog,
  fpChromiumAssetFor,
  defaultFpChromiumVersion,
  FP_CHROMIUM_CATALOG,
  FP_CHROMIUM_VERSION,
  FP_CHROMIUM_ASSETS,
  FP_CHROMIUM_ASSET,
  pickFpChromiumAsset,
  verifyFpChromiumArchive,
  sha256File
};
