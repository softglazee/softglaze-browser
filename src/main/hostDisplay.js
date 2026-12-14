'use strict';
// The host display's real devicePixelRatio and which CSS resolutions are believable on it.
//
// The anti-detect engine cannot change devicePixelRatio without changing how pages render, so a
// profile's screen is only believable when screen size x the real ratio is a physical panel that
// exists (1366x768 at ratio 2 would be a 2732x1536 panel, 3840x2160 at ratio 2 an 8K one).

// Physical panels that real machines ship with (width x height in device pixels).
const COMMON_PANELS = [
  [1280, 720], [1280, 800], [1280, 1024], [1360, 768], [1366, 768], [1440, 900], [1536, 864],
  [1600, 900], [1680, 1050], [1920, 1080], [1920, 1200], [2048, 1152], [2160, 1440], [2256, 1504],
  [2560, 1080], [2560, 1440], [2560, 1600], [2880, 1620], [2880, 1800], [3000, 2000], [3024, 1964],
  [3072, 1728], [3200, 1800], [3360, 2100], [3440, 1440], [3456, 2234], [3840, 2160], [3840, 2400],
  [5120, 1440], [5120, 2880]
];
const TOLERANCE = 0.015;

// The primary display's scale factor (1, 1.25, 1.5, 2...), or 1 when it cannot be read (tests, before
// the app is ready).
function hostDpr() {
  try {
    if (!process.versions || !process.versions.electron) return 1;
    const { screen } = require('electron');
    const f = screen && screen.getPrimaryDisplay && screen.getPrimaryDisplay().scaleFactor;
    return Number.isFinite(f) && f > 0 ? f : 1;
  } catch (e) {
    return 1;
  }
}

// The primary display's size in CSS pixels (what screen.width / screen.height report on this computer),
// or null when it cannot be read (tests, before the app is ready).
function hostScreenSize() {
  try {
    if (!process.versions || !process.versions.electron) return null;
    const { screen } = require('electron');
    const s = screen && screen.getPrimaryDisplay && screen.getPrimaryDisplay().size;
    return s && s.width > 0 && s.height > 0 ? { width: Math.round(s.width), height: Math.round(s.height) } : null;
  } catch (e) {
    return null;
  }
}

// The work area (the screen minus the taskbar or menu bar) of the display a window is arranged on, in
// device-independent pixels, as { x, y, width, height, scaleFactor } - the primary display, or the one
// under the pointer when pointer is true. null when it cannot be read (tests, before the app is ready).
function hostWorkArea({ pointer = false } = {}) {
  try {
    if (!process.versions || !process.versions.electron) return null;
    const { screen } = require('electron');
    const d = pointer && screen.getCursorScreenPoint ? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) : screen.getPrimaryDisplay();
    const w = d && d.workArea;
    return w && w.width > 0 && w.height > 0 ? { x: w.x, y: w.y, width: w.width, height: w.height, scaleFactor: d.scaleFactor || 1 } : null;
  } catch (e) {
    return null;
  }
}

// True when width x height CSS pixels at `dpr` is a physical panel that exists.
function plausibleForDpr(width, height, dpr = 1) {
  const w = Number(width) * dpr;
  const h = Number(height) * dpr;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return true;
  return COMMON_PANELS.some(([pw, ph]) => Math.abs(w - pw) <= pw * TOLERANCE && Math.abs(h - ph) <= ph * TOLERANCE);
}

// Keeps the "WxH" entries believable at `dpr`; the whole list when none would be (never empty).
function preferForDpr(resolutions, dpr = 1) {
  const ok = resolutions.filter((r) => {
    const [w, h] = String(r).split('x');
    return plausibleForDpr(w, h, dpr);
  });
  return ok.length ? ok : resolutions;
}

module.exports = { hostDpr, hostScreenSize, hostWorkArea, plausibleForDpr, preferForDpr, COMMON_PANELS };
