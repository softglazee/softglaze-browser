// Logic for the "SoftGlaze version" card (Dashboard and Settings > Updates) and the phone card.
// Pure, so it is tested without a window. The main process decides the channel and compares versions
// (src/main/versionInfo.js); this only turns those answers into what the card says.

export const CHANNEL_KEYS = Object.freeze({
  website: 'channelWebsite',
  store: 'channelStore',
  owner: 'channelOwner',
  dev: 'channelDev'
});

export const channelKey = (channel) => CHANNEL_KEYS[channel] || CHANNEL_KEYS.website;

// Which badge to show. Inputs: the on-demand check result (or null if none yet / still running),
// whether a check is running, and electron-updater's state (signed builds only).
// -> { kind: 'checking' | 'latest' | 'update' | 'unknown' | 'idle' | 'downloading' | 'ready' | 'updaterError', version?, percent? }
export function deriveBadge({ check, checking, updater } = {}) {
  const u = updater && updater.active ? updater : null;
  if (u) {
    if (u.status === 'downloaded') return { kind: 'ready', version: u.version || null };
    if (u.status === 'downloading') return { kind: 'downloading', version: u.version || null, percent: Number(u.percent) || 0 };
    if (u.status === 'available') return { kind: 'downloading', version: u.version || null, percent: 0 };
  }
  if (checking) return { kind: 'checking' };
  if (u && u.status === 'checking') return { kind: 'checking' };
  if (check) {
    if (check.status === 'update' && check.latest) return { kind: 'update', version: check.latest };
    if (check.status === 'latest' || check.status === 'ahead') return { kind: 'latest' };
    return { kind: 'unknown' };
  }
  if (u && u.status === 'not-available') return { kind: 'latest' };
  if (u && u.status === 'error') return { kind: 'updaterError' };
  return { kind: 'idle' };
}

// The download buttons: on a Store install the Store is the update source, elsewhere both are offered.
export function downloadActions(channel) {
  if (channel === 'store') return { storeOnly: true, store: true, website: false };
  return { storeOnly: false, store: true, website: true };
}

// "Copy version info": facts about the build, nothing about the user.
export function versionInfoText(info, channelLabel) {
  if (!info) return '';
  const lines = [
    `SoftGlaze Browser ${info.version}`,
    `Channel: ${channelLabel || info.channel}`,
    `OS: ${info.os} ${info.arch}`
  ];
  if (info.electron) lines.push(`Electron: ${info.electron}`);
  if (info.chrome) lines.push(`Chromium: ${info.chrome}`);
  return lines.join('\n');
}

// Paired phones line: null = unknown (not available to this user / not loaded), else a count.
export function pairedPhones(status) {
  if (!status || typeof status !== 'object') return null;
  if (!status.enabled) return { enabled: false, count: 0 };
  const devices = Array.isArray(status.devices) ? status.devices : [];
  return { enabled: true, count: devices.length, relay: status.relay && status.relay.state ? status.relay.state : null };
}
