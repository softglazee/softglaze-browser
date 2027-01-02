'use strict';
// Bakes a provisioned tenant config (from licensing-server `npm run provision`) into
// src/main/tenant.config.json, runs the Electron build, then restores the base config.
// Usage: build-tenant.js <tenant.config.json> [--bake-only] | --reset
const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { googleClient, describeGoogleClient } = require('./google-client');

const TARGET = path.join(__dirname, '..', 'src', 'main', 'tenant.config.json');
const EMPTY = { tenantId: '', apiBaseUrl: '', publicKeyPem: '', updateFeedUrl: '' };
const writeConfig = (obj) => fs.writeFileSync(TARGET, JSON.stringify(obj, null, 2) + '\n');

const args = process.argv.slice(2);

if (args.includes('--reset')) {
  writeConfig(EMPTY);
  console.log('Reset src/main/tenant.config.json to the empty base config.');
  process.exit(0);
}

const cfgPath = args.find((a) => !a.startsWith('--'));
if (!cfgPath) {
  console.error('Usage: node scripts/build-tenant.js <tenant.config.json> [--bake-only]');
  process.exit(1);
}

let cfg;
try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); }
catch (e) { console.error('Could not read config:', e.message); process.exit(1); }
for (const k of ['tenantId', 'apiBaseUrl', 'publicKeyPem']) {
  if (!cfg[k]) { console.error(`Config is missing "${k}".`); process.exit(1); }
}

const original = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, 'utf8') : (JSON.stringify(EMPTY, null, 2) + '\n');
const baked = { tenantId: cfg.tenantId, apiBaseUrl: cfg.apiBaseUrl, publicKeyPem: cfg.publicKeyPem, updateFeedUrl: cfg.updateFeedUrl || '' };
// The payment providers enabled for this tenant on the licensing server (e.g. ["cryptomus"]).
if (Array.isArray(cfg.checkoutProviders) && cfg.checkoutProviders.length) baked.checkoutProviders = cfg.checkoutProviders;
// SoftGlaze's Google client, so customers connect YouTube without a key of their own.
try { Object.assign(baked, googleClient(cfg)); }
catch (e) { console.error(e.message); process.exit(1); }
writeConfig(baked);
console.log(`Baked tenant ${cfg.tenantId} into src/main/tenant.config.json${cfg.updateFeedUrl ? ' (with update feed)' : ''}`
  + (baked.checkoutProviders ? ` (checkout: ${baked.checkoutProviders.join(', ')})` : ' (no checkout providers: in-app buying shows no methods)'));
console.log(describeGoogleClient(baked));

if (args.includes('--bake-only')) {
  console.log('Bake-only: build skipped. Restore with: node scripts/build-tenant.js --reset');
  process.exit(0);
}

// Optional white-label overrides passed straight to electron-builder.
const overrides = [];
if (cfg.brand && cfg.brand.name) overrides.push(`--config.productName=${JSON.stringify(cfg.brand.name)}`);
if (cfg.brand && cfg.brand.appId) overrides.push(`--config.appId=${JSON.stringify(cfg.brand.appId)}`);
if (cfg.brand && cfg.brand.winIcon) overrides.push(`--config.win.icon=${JSON.stringify(cfg.brand.winIcon)}`);

try {
  // Same gate the plain build uses — catches a config that bakes cleanly but points
  // at a dev server or carries the wrong kind of key.
  execSync('node scripts/check-tenant-baked.js', { stdio: 'inherit', cwd: path.join(__dirname, '..') });
  execSync('npx prisma generate', { stdio: 'inherit' });
  execSync('npx vite build', { stdio: 'inherit' });
  execSync(`npx electron-builder --win --x64 ${overrides.join(' ')}`.trim(), { stdio: 'inherit' });
  console.log(`\nBuilt tenant ${cfg.tenantId}. Installer is in dist_installer/.`);
} finally {
  fs.writeFileSync(TARGET, original); // always restore the base config
  console.log('Restored base src/main/tenant.config.json');
}
