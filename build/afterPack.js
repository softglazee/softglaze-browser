'use strict';
const path = require('node:path');
const fs = require('node:fs');

// --- Why this hook exists -------------------------------------------------
// electron-builder collects node_modules from the production dependency TREE.
// The GENERATED Prisma client lives at node_modules/.prisma/client, which is not a
// real package in anyone's package.json, so the collector drops it — no files /
// asarUnpack glob brings it back (verified: .prisma is absent from app.asar). At
// runtime @prisma/client then throws "Cannot find module '.prisma/client/default'".
//
// --- Why we copy to resources/node_modules (not app.asar.unpacked) --------
// @prisma/client is loaded with an asar LOGICAL path
// (…/resources/app.asar/node_modules/@prisma/client). Node derives its module
// search paths from that logical path, which include …/resources/node_modules but
// NOT app.asar.unpacked (Electron hides the unpacked detail). So a copy under
// app.asar.unpacked is never found; resources/node_modules IS on the search path.
//
// --- Why we ALSO copy @prisma (the whole scope) ---------------------------
// The generated .prisma/client/default.js in turn requires
// '@prisma/client/runtime/library.js'. That require resolves relative to .prisma's
// OWN location, so @prisma/client must sit BESIDE .prisma in the same node_modules
// tree. We therefore mirror both node_modules/.prisma AND node_modules/@prisma into
// resources/node_modules. The native query engine (query_engine-windows.dll.node)
// lives under .prisma and loads from real disk there — it cannot load from an asar.
// Verified end-to-end: `new PrismaClient()` instantiates from this layout.
// Where the packaged app's `process.resourcesPath` points. Windows/Linux: <appOutDir>/resources.
// macOS: appOutDir is the .app bundle itself and resources live in Contents/Resources. Writing to
// <app>/resources (the old behaviour) left Prisma missing at runtime, so main.js threw while loading
// ./database and Electron sat on its native "JavaScript error in the main process" dialog with no
// window and no log output; it also put an unsealed folder in the bundle root, which breaks codesign.
function resourcesDir(context) {
  if (context.electronPlatformName === 'darwin') {
    const appName = context.packager && context.packager.appInfo && context.packager.appInfo.productFilename;
    const bundle = String(context.appOutDir).endsWith('.app') || !appName
      ? context.appOutDir
      : path.join(context.appOutDir, `${appName}.app`);
    return path.join(bundle, 'Contents', 'Resources');
  }
  return path.join(context.appOutDir, 'resources');
}
exports.resourcesDir = resourcesDir;

exports.default = async function afterPack(context) {
  const projectDir = (context.packager && context.packager.projectDir) || process.cwd();
  const destRoot = path.join(resourcesDir(context), 'node_modules');
  fs.mkdirSync(destRoot, { recursive: true });

  for (const name of ['.prisma', '@prisma']) {
    const src = path.join(projectDir, 'node_modules', name);
    if (!fs.existsSync(src)) {
      console.warn(`[afterPack] node_modules/${name} not found — run \`prisma generate\` first. Skipping.`);
      continue;
    }
    const dest = path.join(destRoot, name);
    fs.rmSync(dest, { recursive: true, force: true }); // clean any stale copy
    fs.cpSync(src, dest, { recursive: true });
    console.log(`[afterPack] Copied ${name} -> ${dest}`);
  }

  // --- Keep only THIS platform's Prisma query engine --------------------------
  // schema.prisma's binaryTargets generates every OS engine so any CI runner can
  // produce a build; here we drop the ones this package doesn't need, so a Windows
  // installer isn't bloated by the mac/linux engines (and vice versa). Only the
  // native `*query_engine-<target>.node` files are touched — never the wasm/client.
  try {
    const clientDir = path.join(destRoot, '.prisma', 'client');
    const platform = context.electronPlatformName; // 'win32' | 'darwin' | 'linux'
    const archName = ({ 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' })[context.arch] || 'x64';
    const isEngine = (f) => /^(lib)?query_engine-.*\.node$/.test(f); // native engines only, not query_engine_bg.*
    const keep = (f) => {
      if (platform === 'win32') return f.includes('-windows');
      if (platform === 'linux') return f.includes('-debian') || f.includes('-linux') || f.includes('-rhel') || f.includes('-musl');
      if (platform === 'darwin') {
        if (archName === 'arm64') return f.includes('-darwin-arm64');
        if (archName === 'universal') return f.includes('-darwin'); // both darwin (x64) and darwin-arm64
        return f === 'libquery_engine-darwin.dylib.node'; // x64 only
      }
      return true;
    };
    if (fs.existsSync(clientDir)) {
      const kept = [];
      for (const f of fs.readdirSync(clientDir)) {
        if (isEngine(f) && !keep(f)) fs.rmSync(path.join(clientDir, f), { force: true });
        else if (isEngine(f)) kept.push(f);
      }
      console.log(`[afterPack] Prisma engines kept for ${platform}/${archName}: ${kept.join(', ') || '(NONE — check binaryTargets!)'}`);
    }
  } catch (e) {
    console.warn('[afterPack] Prisma engine prune skipped:', e && e.message ? e.message : e);
  }

  // --- Firefox Smart Autofill: bundle the Mozilla-signed extension -------------
  // firefoxEngine installs <resources>/firefox-extension/autofill@softglaze.app.xpi
  // into release-Firefox profiles. `npm run sign:firefox-ext` drops the signed .xpi
  // into build/firefox-ext/ (a gitignored build artifact, named by web-ext). Copy
  // the newest one in under the stable filename the engine resolves. If none is
  // present, autofill simply stays unavailable on release Firefox for this build
  // (Chromium autofill + the dev/Nightly unpacked path are unaffected).
  try {
    const signedDir = path.join(projectDir, 'build', 'firefox-ext');
    const xpis = fs.existsSync(signedDir)
      ? fs.readdirSync(signedDir).filter((f) => f.toLowerCase().endsWith('.xpi'))
      : [];
    if (xpis.length) {
      const newest = xpis
        .map((f) => ({ f, t: fs.statSync(path.join(signedDir, f)).mtimeMs }))
        .sort((a, b) => b.t - a.t)[0].f;
      const destDir = path.join(resourcesDir(context), 'firefox-extension');
      fs.mkdirSync(destDir, { recursive: true });
      const dest = path.join(destDir, 'autofill@softglaze.app.xpi');
      fs.copyFileSync(path.join(signedDir, newest), dest);
      console.log(`[afterPack] Bundled signed Firefox autofill extension ${newest} -> ${dest}`);
    } else {
      console.warn('[afterPack] No signed Firefox autofill .xpi in build/firefox-ext — Firefox autofill unavailable on release Firefox for this build. Run `npm run sign:firefox-ext`.');
    }
  } catch (e) {
    console.warn('[afterPack] Firefox autofill extension copy skipped:', e && e.message ? e.message : e);
  }
};
