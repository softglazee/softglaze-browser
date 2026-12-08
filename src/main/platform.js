'use strict';
// OS-specific engine decisions (CfT platform tokens, binary names, Mozilla URLs) live here so the
// engine code runs on Windows, macOS and Linux. Functions take optional (platform, arch) for tests;
// paths use forward slashes, which Node accepts on Windows too.
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const P = { WIN: 'win32', MAC: 'darwin', LINUX: 'linux' };

function isWindows(platform = process.platform) { return platform === P.WIN; }

// The platform key used in Google's known-good-versions-with-downloads.json.
function cftPlatform(platform = process.platform, arch = process.arch) {
  if (platform === P.WIN) return 'win64';
  if (platform === P.MAC) return arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  if (platform === P.LINUX) return 'linux64';
  throw new Error(`Unsupported platform for Chrome for Testing: ${platform}`);
}

// Top-level folder a CfT zip extracts into, e.g. 'chrome-win64', 'chrome-mac-arm64'.
function chromeExtractDir(platform = process.platform, arch = process.arch) {
  return `chrome-${cftPlatform(platform, arch)}`;
}

// Launchable Chrome binary path relative to chromeExtractDir().
function chromeBinaryRel(platform = process.platform) {
  if (platform === P.WIN) return 'chrome.exe';
  if (platform === P.MAC) return 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
  return 'chrome'; // linux
}

// Binary path relative to a CfT install dir, e.g. 'chrome-win64/chrome.exe'; used by install checks.
function chromeBinaryFromInstallDir(platform = process.platform, arch = process.arch) {
  return `${chromeExtractDir(platform, arch)}/${chromeBinaryRel(platform)}`;
}

// Naming for our managed CfT install dirs: '<cftPlatform>-<version>'. Existing
// Windows installs use 'win64-<version>', so that spelling is preserved.
function chromeInstallDirName(version, platform = process.platform, arch = process.arch) {
  return `${cftPlatform(platform, arch)}-${version}`;
}

// Any managed CfT install dir name; captures [full, cftToken, major, rest].
const CHROME_INSTALL_DIR_RE = /^(win64|mac-x64|mac-arm64|linux64)-(\d+)\.([\d.]+)$/;

// System-installed Chrome/Chromium locations to probe as a fallback engine.
function realChromeCandidates(platform = process.platform) {
  if (platform === P.MAC) {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      `${os.homedir()}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`
    ];
  }
  if (platform === P.LINUX) {
    return [
      '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/opt/google/chrome/chrome',
      '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'
    ];
  }
  // win32
  const pf = process.env['ProgramFiles'] || 'C:/Program Files';
  const pfx86 = process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)';
  const local = process.env['LOCALAPPDATA'] || '';
  return [
    path.join(pf, 'Google/Chrome/Application/chrome.exe'),
    path.join(pfx86, 'Google/Chrome/Application/chrome.exe'),
    local ? path.join(local, 'Google/Chrome/Application/chrome.exe') : null
  ].filter(Boolean);
}

// fingerprint-chromium's layout and binary name vary by OS and build, so scan <root> and one level
// of subdirs for the launchable binary. Returns its path or null; `plat` is injectable for tests.
// preferVersion: a versioned install folder (e.g. ungoogled-chromium_150.0.7871.186-1.1_windows_x64)
// whose name contains it is searched first, so a newer pinned engine wins over an older one left
// next to it. Without a match, the old order applies (any install found).
function findFpChromiumBinary(root, plat = process.platform, preferVersion = null) {
  const macBinaries = (base) => {
    let apps = [];
    try { apps = fs.readdirSync(base).filter((n) => n.endsWith('.app')); } catch (_) { return []; }
    const out = [];
    for (const appName of apps) {
      const macDir = path.join(base, appName, 'Contents', 'MacOS');
      let files = [];
      try { files = fs.readdirSync(macDir); } catch (_) { continue; }
      const pick = files.find((f) => /chrom/i.test(f)) || files[0];
      if (pick) out.push(path.join(macDir, pick));
    }
    return out;
  };
  const candidatesFor = (base) => {
    if (plat === P.WIN) return [path.join(base, 'chrome.exe')];
    if (plat === P.MAC) return macBinaries(base);
    return ['chrome', 'chromium', 'chrome-wrapper', 'chromium-browser'].map((n) => path.join(base, n));
  };
  const bases = [root];
  try {
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (ent.isDirectory() && !ent.name.endsWith('.app')) bases.push(path.join(root, ent.name));
    }
  } catch (_) { return null; }
  if (preferVersion) {
    const v = String(preferVersion);
    bases.sort((a, b) => Number(path.basename(b).includes(v)) - Number(path.basename(a).includes(v)));
  }
  for (const base of bases) {
    for (const c of candidatesFor(base)) {
      try { if (fs.existsSync(c)) return c; } catch (_) { /* keep scanning */ }
    }
  }
  return null;
}

// Mozilla release sub-path segment per OS ('win64' | 'mac' | 'linux-x86_64').
function firefoxMozDir(platform = process.platform) {
  if (platform === P.WIN) return 'win64';
  if (platform === P.MAC) return 'mac';
  return 'linux-x86_64';
}

// The downloaded artifact's file name for a full version, e.g.
// 'Firefox Setup 130.0.exe' | 'Firefox 130.0.dmg' | 'firefox-130.0.tar.xz'.
function firefoxArtifactName(full, platform = process.platform) {
  if (platform === P.WIN) return `Firefox Setup ${full}.exe`;
  if (platform === P.MAC) return `Firefox ${full}.dmg`;
  return `firefox-${full}.tar.xz`;
}

// Full download URL for the offline installer/package.
function firefoxInstallerUrl(full, platform = process.platform) {
  const base = `https://ftp.mozilla.org/pub/firefox/releases/${full}/${firefoxMozDir(platform)}/en-US/`;
  return base + encodeURIComponent(firefoxArtifactName(full, platform));
}

// The lookup key inside Mozilla's per-release SHA256SUMS file (unencoded).
function firefoxSha256Key(full, platform = process.platform) {
  return `${firefoxMozDir(platform)}/en-US/${firefoxArtifactName(full, platform)}`;
}

// Firefox binary path relative to the managed install dir, after extraction.
function firefoxBinaryRel(platform = process.platform) {
  if (platform === P.WIN) return 'firefox.exe';
  if (platform === P.MAC) return 'Firefox.app/Contents/MacOS/firefox';
  return 'firefox/firefox'; // linux tarball extracts a firefox/ dir
}

// System-installed Firefox locations to probe as a fallback engine.
function firefoxSystemCandidates(platform = process.platform) {
  if (platform === P.MAC) {
    return [
      '/Applications/Firefox.app/Contents/MacOS/firefox',
      `${os.homedir()}/Applications/Firefox.app/Contents/MacOS/firefox`
    ];
  }
  if (platform === P.LINUX) {
    return ['/usr/bin/firefox', '/usr/local/bin/firefox', '/snap/bin/firefox', '/opt/firefox/firefox'];
  }
  // win32
  const pf = process.env.ProgramFiles || 'C:/Program Files';
  const pfx86 = process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  return [
    path.join(pf, 'Mozilla Firefox', 'firefox.exe'),
    path.join(pfx86, 'Mozilla Firefox', 'firefox.exe'),
    local ? path.join(local, 'Mozilla Firefox', 'firefox.exe') : null
  ].filter(Boolean);
}

module.exports = {
  P,
  isWindows,
  cftPlatform,
  chromeExtractDir,
  chromeBinaryRel,
  chromeBinaryFromInstallDir,
  chromeInstallDirName,
  CHROME_INSTALL_DIR_RE,
  realChromeCandidates,
  findFpChromiumBinary,
  firefoxArtifactName,
  firefoxInstallerUrl,
  firefoxSha256Key,
  firefoxBinaryRel,
  firefoxSystemCandidates
};
