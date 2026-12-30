'use strict';
// "Start SoftGlaze with Windows and keep posting from the tray". Off by default and then changes nothing: the
// window close button quits the app as before. When on: the app is registered as a login item (started hidden),
// closing the main window hides it to a tray icon, and the tray menu opens the window or quits. Electron is
// injected, so node:test drives it with fakes.
//
// Not available in the Microsoft Store package: MSIX apps start at sign-in through a StartupTask in the package
// manifest, which app.setLoginItemSettings does not control. There the setting only controls close-to-tray.
const SETTING_KEY = 'socialBackground';
const HIDDEN_ARG = '--hidden';

function createBackground({ app, Tray, Menu, nativeImage, getIconPath, getMainWindow, showWindow, t = (k) => k, name = 'SoftGlaze Browser', platform = process.platform, isStore = Boolean(process.windowsStore) }) {
  let enabled = false;
  let tray = null;
  let quitting = false;

  function setLoginItem(on) {
    if (isStore || !app.setLoginItemSettings) return false;
    try {
      app.setLoginItemSettings({ openAtLogin: on, ...(platform === 'win32' ? { args: on ? [HIDDEN_ARG] : [] } : { openAsHidden: on }) });
      return true;
    } catch (_) { return false; }
  }

  function buildTray() {
    if (tray) return;
    try {
      tray = new Tray(nativeImage.createFromPath(getIconPath()));
      tray.setToolTip(name);
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: t('open'), click: () => showWindow() },
        { type: 'separator' },
        { label: t('quit'), click: () => { quitting = true; app.quit(); } }
      ]));
      tray.on('click', () => showWindow());
    } catch (_) { tray = null; }
  }
  function destroyTray() { if (tray) { try { tray.destroy(); } catch (_) { /* gone */ } tray = null; } }

  // Call from the main window's 'close' event: hides to the tray instead of closing when the setting is on.
  function onWindowClose(event) {
    if (!enabled || quitting || !tray) return false;
    event.preventDefault();
    const w = getMainWindow();
    if (w && !w.isDestroyed()) w.hide();
    return true;
  }

  // initial = the call at app start: with the setting off it touches nothing (no login item, no tray), so a
  // person who never turns this on sees no change at all.
  function apply(on, { initial = false } = {}) {
    enabled = on === true;
    if (initial && !enabled) return { enabled: false, loginItem: false, tray: false, store: isStore };
    const loginOk = setLoginItem(enabled);
    if (enabled) buildTray(); else destroyTray();
    return { enabled, loginItem: loginOk, tray: Boolean(tray), store: isStore };
  }

  // The app was started by the login item: stay hidden.
  function startedHidden(argv = process.argv) { return enabled && argv.includes(HIDDEN_ARG); }

  return { apply, onWindowClose, startedHidden, markQuitting: () => { quitting = true; }, isEnabled: () => enabled, SETTING_KEY, HIDDEN_ARG };
}

module.exports = { createBackground, SETTING_KEY, HIDDEN_ARG };
