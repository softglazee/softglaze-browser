'use strict';
// A phone's screen: the provider's own page in a window of its own. The page is a stranger: sandboxed, no node, no preload, a
// session of its own that is thrown away with the window, only the provider's hosts, no pop-ups, no downloads, no microphone,
// camera or location. Closing the window does not stop the phone (the page says so).
const { hostAllowed } = require('./http');

const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);

function createScreenWindows({ BrowserWindow, session, icon = () => undefined }) {
  const open = new Map(); // phone key -> window
  let n = 0;
  return {
    async show({ key, url, hosts, title, onClosed }) {
      if (!hostAllowed(url, hosts)) throw new Error('Refused: not an address of the phone provider.');
      const old = open.get(key);
      if (old && !old.isDestroyed()) { if (old.isMinimized()) old.restore(); old.show(); old.focus(); return; }
      const partition = `cloud-phone-${process.pid}-${n += 1}`; // no "persist:": gone when the window closes
      const ses = session.fromPartition(partition);
      ses.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)));
      ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
      ses.on('will-download', (event) => event.preventDefault());
      const win = new BrowserWindow({
        width: 460, height: 860, minWidth: 320, minHeight: 480, title, icon: icon(), autoHideMenuBar: true, backgroundColor: '#0b0d12',
        webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, devTools: false, allowRunningInsecureContent: false, webviewTag: false }
      });
      const wc = win.webContents;
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      const guard = (event, target) => { if (!hostAllowed(target, hosts)) event.preventDefault(); };
      wc.on('will-navigate', guard);
      wc.on('will-redirect', guard);
      win.on('page-title-updated', (event) => event.preventDefault());
      wc.on('will-prevent-unload', (event) => event.preventDefault()); // the page cannot keep its window open
      win.on('closed', () => { if (open.get(key) === win) open.delete(key); if (onClosed) onClosed(); });
      open.set(key, win);
      await win.loadURL(url).catch(() => { /* the window shows the browser's own error */ });
    },
    focus(key) {
      const w = open.get(key);
      if (!w || w.isDestroyed()) return false;
      if (w.isMinimized()) w.restore();
      w.show(); w.focus();
      return true;
    },
    close(key) { const w = open.get(key); if (w && !w.isDestroyed()) w.close(); open.delete(key); }
  };
}

module.exports = { createScreenWindows, ALLOWED_PERMISSIONS };
