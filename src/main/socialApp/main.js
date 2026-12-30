'use strict';
// SoftGlaze Social Publisher, the separate desktop app: its own data folder, window, tray and installer, on the same main
// process code as SoftGlaze Browser (see ../edition.js for what is left out). It never looks for, closes or starts a
// browser: the orphan clean-up of ../main.js would close the profiles of a SoftGlaze Browser running beside it.
const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, shell, session, protocol, ipcMain, net, Tray, Menu, nativeImage } = require('electron');
require('../edition').useSocialApp();

const APP_NAME = 'SoftGlaze Social Publisher';
const DATA_FOLDER = 'softglaze-social-publisher';
// Never the browser's folder: two programs must not write one database. A test run may point somewhere else.
app.setPath('userData', !app.isPackaged && process.env.SG_USER_DATA_DIR ? path.resolve(process.env.SG_USER_DATA_DIR) : path.join(app.getPath('appData'), DATA_FOLDER));
app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId('com.softglaze.socialpublisher');

const SCHEME = 'app';
protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: 'sgmedia', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

let win = null;
let background = null;
let cleaning = false;

function logCrash(kind, reason) {
  console.error(`[${kind}]`, reason);
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'crash-reports.log'), `[${new Date().toISOString()}] [${kind}] ${reason instanceof Error ? reason.stack : String(reason)}\n`); } catch (_) { /* logging only */ }
}
process.on('unhandledRejection', (r) => logCrash('Unhandled Rejection', r));
process.on('uncaughtException', (e) => logCrash('Uncaught Exception', e));

function iconPath() {
  const file = process.platform === 'linux' ? 'app-source-512.png' : 'app.ico';
  return [path.join(__dirname, '../../../public/logos', file), path.join(__dirname, '../../../dist/logos', file)].find((p) => fs.existsSync(p));
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2' };
function serveApp() {
  const dist = path.normalize(path.join(__dirname, '../../../dist'));
  protocol.handle(SCHEME, async (request) => {
    try {
      const rel = decodeURIComponent(new URL(request.url).pathname).replace(/^\/+/, '') || 'index.html';
      const full = path.normalize(path.join(dist, rel));
      if (!full.startsWith(dist + path.sep)) return new Response('Forbidden', { status: 403 });
      return new Response(await fs.promises.readFile(full), { headers: { 'content-type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream' } });
    } catch (_) { return new Response('Not found', { status: 404 }); }
  });
}

const openOutside = (url) => {
  try { if (['https:', 'http:', 'mailto:'].includes(new URL(url).protocol)) shell.openExternal(url).catch((e) => console.error('[open]', e && e.message)); } catch (_) { /* not a link */ }
};

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 880, minWidth: 900, minHeight: 620, title: APP_NAME, icon: iconPath(), backgroundColor: '#f4f6fb', show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, '../../preload/preload.js'), additionalArguments: ['--sg-edition=social'], nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, devTools: !app.isPackaged }
  });
  require('../contextMenu').attachContextMenu(win.webContents);
  win.on('page-title-updated', (e) => e.preventDefault());
  win.on('close', (e) => { try { if (background) background.onWindowClose(e); } catch (_) { /* close normally */ } });
  win.on('closed', () => { win = null; });
  win.once('ready-to-show', async () => {
    if (process.argv.includes('--hidden')) {
      try { await require('../ipcHandlers').whenSocialBackgroundReady(); } catch (_) { /* show it */ }
      if (background && background.isEnabled()) return;
    }
    if (win) win.show();
  });
  win.webContents.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event, url) => {
    let same = false;
    try { same = new URL(url).origin === new URL(win.webContents.getURL()).origin; } catch (_) { /* not a page of ours */ }
    if (same) return;
    event.preventDefault();
    openOutside(url);
  });
  win.loadURL(`${SCHEME}://local/index.html`);
}
function showWindow() { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } else createWindow(); }

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showWindow);
  app.whenReady().then(async () => {
    const { configureDatabaseEnv, bootstrapDatabase, isDbEncryptionEnabled } = require('../database');
    configureDatabaseEnv();
    if (!isDbEncryptionEnabled()) await bootstrapDatabase();
    session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.setDevicePermissionHandler(() => false);

    const ipc = require('../ipcHandlers');
    background = require('../social/background').createBackground({
      // An unpacked test run must not register electron.exe to start with Windows.
      app: app.isPackaged ? app : { quit: () => app.quit() }, Tray, Menu, nativeImage, getIconPath: iconPath, getMainWindow: () => win, showWindow, name: APP_NAME,
      t: (k) => ({ open: `Open ${APP_NAME}`, quit: 'Quit' }[k] || k)
    });
    ipc.setSocialBackgroundHost({ getMainWindow: () => win, apply: (on, o) => background.apply(on, o) });
    ipc.registerIpcHandlers();
    require('../dialogFocus').registerDialogRefocus(ipcMain, () => win);
    require('../i18nMain').registerLanguageChannel(ipcMain);
    try { await ipc.whenSessionReady(); } catch (e) { console.warn('[start] session', e && e.message); }
    try { await ipc.attemptRememberedUnlock(); } catch (e) { console.warn('[start] sign-in', e && e.message); }
    serveApp();
    require('../social/media').registerMediaProtocol({ protocol, net }, ipc.getSocialMedia());
    createWindow();
    app.on('activate', () => { if (!win) createWindow(); });
  }).catch((e) => { logCrash('Start', e); require('electron').dialog.showErrorBox(APP_NAME, `The app could not start.\n\n${e && e.message}`); app.exit(1); });
}

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
// Finish an upload's bookkeeping and close the database before the process ends (5 seconds at most).
app.on('before-quit', (event) => {
  if (background) background.markQuitting();
  if (cleaning) return;
  event.preventDefault();
  cleaning = true;
  const work = (async () => {
    try { await require('../ipcHandlers').shutdownIpcHandlers(); } catch (e) { console.error('[quit]', e && e.message); }
    try { await require('../database').disconnectPrisma(); } catch (_) { /* closed */ }
    try { await require('../database').relockEncryptedDb(); } catch (e) { console.error('[quit] lock', e && e.message); }
  })();
  Promise.race([work, new Promise((r) => setTimeout(r, 5000))]).finally(() => app.quit());
});
