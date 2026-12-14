'use strict';
// Window layout for profile browsers: "stacked windows" launch mode, the Stack / Cascade / Tile
// arrangements, the profile switcher's keyboard shortcut and its list rows. Everything here is pure
// (no Electron, no database), so the maths and the validation are unit-tested. The parts that touch a
// window are in browserEngine.js (Chromium, over CDP) and windowControl.js (Windows, by process id).

// ---- Window mode: how a profile's window is placed when it opens ----
// Global Settings default (windows.stacked, off = every window opens where the browser puts it), and
// the per-profile choice in the profile's browserSettingsJson.windowMode: 'auto' (follow Settings,
// also when missing), 'stacked' (always), 'free' (never).
const WINDOW_MODES = Object.freeze(['auto', 'stacked', 'free']);
function normalizeWindowMode(value) { return WINDOW_MODES.includes(value) ? value : 'auto'; }
function resolveWindowMode(globalStacked, perProfileBrowser) {
  const mode = normalizeWindowMode(perProfileBrowser && perProfileBrowser.windowMode);
  if (mode === 'stacked') return true;
  if (mode === 'free') return false;
  return globalStacked === true;
}

// Taskbar: should this profile window join the one shared SoftGlaze taskbar button (Windows)? Stacked
// windows do by default (windows.groupStacked, on unless turned off): a stack of windows behind one
// another with a button each still floods the taskbar. windows.taskbarGroup groups every profile
// window, stacked or not.
function groupsInTaskbar(windows, stacked) {
  const w = windows && typeof windows === 'object' ? windows : {};
  if (w.taskbarGroup === true) return true;
  return stacked === true && w.groupStacked !== false;
}

// ---- Rectangles ----
const MIN_WINDOW = Object.freeze({ width: 1024, height: 640 });
const MAX_DECK = Object.freeze({ width: 1440, height: 900 });
const int = (n) => Math.round(Number(n));
const isRect = (r) => r && [r.x, r.y, r.width, r.height].every((n) => Number.isFinite(Number(n))) && r.width > 0 && r.height > 0;

// The deck's window size: the same for every stacked window. 85% of the work area, at most 1440x900 and
// at least 1024x640, and never more than the work area itself. screen (optional) is the screen the
// profile reports: a window never passes it, so the fingerprint stays coherent (a tiny reported
// screen gives a tiny deck window, only for that profile).
function deckSize(workArea, screen) {
  const wa = isRect(workArea) ? workArea : { width: MAX_DECK.width, height: MAX_DECK.height };
  let w = Math.min(MAX_DECK.width, Math.max(MIN_WINDOW.width, int(wa.width * 0.85)));
  let h = Math.min(MAX_DECK.height, Math.max(MIN_WINDOW.height, int(wa.height * 0.85)));
  w = Math.min(w, int(wa.width));
  h = Math.min(h, int(wa.height));
  if (screen && screen.availW > 0) w = Math.min(w, int(screen.availW));
  if (screen && screen.availH > 0) h = Math.min(h, int(screen.availH));
  return { width: w, height: h };
}

// The shared rectangle of the stack: centred in the work area.
function stackedRect(workArea, screen) {
  const size = deckSize(workArea, screen);
  const wa = isRect(workArea) ? workArea : { x: 0, y: 0, width: size.width, height: size.height };
  return {
    x: int(wa.x + (wa.width - size.width) / 2),
    y: int(wa.y + (wa.height - size.height) / 2),
    width: size.width,
    height: size.height
  };
}

// Rectangles for n windows. mode: 'stack' (all the same, centred), 'cascade' (each one 32 px right and
// down from the last, starting again at the corner when the next would leave the work area) or 'tile'
// (a grid that fills the work area, as square as the area's shape allows).
const CASCADE_STEP = 32;
function arrangeRects(mode, n, workArea) {
  const count = Math.max(0, Math.floor(Number(n) || 0));
  const wa = isRect(workArea) ? workArea : { x: 0, y: 0, width: 1920, height: 1080 };
  if (count === 0) return [];
  if (mode === 'tile') {
    const aspect = wa.width / wa.height;
    let cols = Math.max(1, Math.round(Math.sqrt(count * aspect)));
    cols = Math.min(cols, count);
    let rows = Math.ceil(count / cols);
    // Fewer empty cells: drop a column while the grid still fits.
    while (cols > 1 && Math.ceil(count / (cols - 1)) === rows) cols -= 1;
    const cw = Math.floor(wa.width / cols);
    const ch = Math.floor(wa.height / rows);
    return Array.from({ length: count }, (_, i) => ({
      x: wa.x + (i % cols) * cw,
      y: wa.y + Math.floor(i / cols) * ch,
      width: i % cols === cols - 1 ? wa.width - cw * (cols - 1) : cw, // the last column takes the remainder
      height: Math.floor(i / cols) === rows - 1 ? wa.height - ch * (rows - 1) : ch
    }));
  }
  if (mode === 'cascade') {
    const size = deckSize(wa, null);
    const maxSteps = Math.max(1, Math.floor(Math.min((wa.width - size.width) / CASCADE_STEP, (wa.height - size.height) / CASCADE_STEP)) + 1);
    return Array.from({ length: count }, (_, i) => ({
      x: wa.x + (i % maxSteps) * CASCADE_STEP,
      y: wa.y + (i % maxSteps) * CASCADE_STEP,
      width: size.width,
      height: size.height
    }));
  }
  const rect = stackedRect(wa, null);
  return Array.from({ length: count }, () => ({ ...rect }));
}

// ---- The switcher's keyboard shortcut ----
const DEFAULT_SHORTCUT = 'CommandOrControl+Shift+Space';
const MODIFIERS = { ctrl: 'Ctrl', control: 'Ctrl', commandorcontrol: 'CommandOrControl', cmdorctrl: 'CommandOrControl', cmd: 'Command', command: 'Command', alt: 'Alt', option: 'Alt', shift: 'Shift', super: 'Super', meta: 'Super' };
const NAMED_KEYS = { space: 'Space', tab: 'Tab', backspace: 'Backspace', delete: 'Delete', del: 'Delete', insert: 'Insert', return: 'Return', enter: 'Return', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', plus: 'Plus', escape: 'Escape', esc: 'Escape' };
// Combinations the system or the app's own windows already use; refused so the shortcut never fights them.
const RESERVED = new Set(['Alt+Tab', 'Alt+F4', 'Ctrl+Alt+Delete', 'Ctrl+Shift+Escape', 'Ctrl+Escape', 'Super+L', 'Super+D', 'Super+Tab']);

// A typed or captured accelerator -> { ok, accelerator } in Electron's spelling, or { ok:false, reason }
// where reason is 'empty' | 'format' | 'noModifier' | 'noKey' | 'reserved'. At least one of Ctrl, Alt,
// Command or Super is required, so typing a plain letter anywhere cannot open the switcher.
function normalizeShortcut(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return { ok: false, reason: 'empty' };
  const parts = raw.split('+').map((p) => p.trim());
  if (parts.some((p) => !p)) {
    // "Ctrl++" is Ctrl and Plus
    if (/\+\+$/.test(raw)) { parts.splice(parts.length - 2, 2, 'Plus'); } else return { ok: false, reason: 'format' };
  }
  const mods = [];
  let key = null;
  for (const p of parts) {
    const low = p.toLowerCase();
    if (MODIFIERS[low]) { if (!mods.includes(MODIFIERS[low])) mods.push(MODIFIERS[low]); continue; }
    if (key) return { ok: false, reason: 'format' };
    if (NAMED_KEYS[low]) key = NAMED_KEYS[low];
    else if (/^f([1-9]|1\d|2[0-4])$/i.test(p)) key = p.toUpperCase();
    else if (/^[a-z0-9]$/i.test(p)) key = p.toUpperCase();
    else if (/^[`\-=\[\];',./\\]$/.test(p)) key = p;
    else return { ok: false, reason: 'format' };
  }
  if (!key) return { ok: false, reason: 'noKey' };
  const primary = mods.filter((m) => m !== 'Shift');
  if (!primary.length) return { ok: false, reason: 'noModifier' };
  const order = ['CommandOrControl', 'Command', 'Ctrl', 'Alt', 'Super', 'Shift'];
  mods.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const accelerator = [...mods, key].join('+');
  if (RESERVED.has(accelerator.replace('CommandOrControl', 'Ctrl'))) return { ok: false, reason: 'reserved' };
  return { ok: true, accelerator };
}

// The saved switcher settings, with every field checked; a bad stored value falls back to the default
// instead of breaking start-up.
function switcherSettings(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const n = normalizeShortcut(s.shortcut);
  return {
    enabled: s.enabled !== false,
    shortcut: n.ok ? n.accelerator : DEFAULT_SHORTCUT,
    onlyActive: s.onlyActive === true
  };
}

// ---- The switcher's rows ----
// sessions: [{ sessionId, profileName, engine? }] (running); profiles: rows from the database with
// { id, title, tags (JSON text), group: { name } | null, proxy: { lastCountry, host } | null, browserCore,
// browserSettingsJson }. Only running sessions with a known profile appear. colors: the tag colour map.
function shapeSwitcherRows(sessions, profiles, { colors = {}, tagColor = (n) => '#3b82f6', globalStacked = false } = {}) {
  const byId = new Map((profiles || []).map((p) => [String(p.id), p]));
  const rows = [];
  for (const s of sessions || []) {
    const p = byId.get(String(s.sessionId));
    if (!p) continue;
    let tags = [];
    try { tags = p.tags ? JSON.parse(p.tags) : []; } catch (e) { tags = []; }
    tags = Array.isArray(tags) ? tags.map(String).filter(Boolean) : [];
    let per = {};
    try { per = p.browserSettingsJson ? JSON.parse(p.browserSettingsJson) : {}; } catch (e) { per = {}; }
    const firefox = /fire/i.test(String(p.browserCore || ''));
    rows.push({
      id: Number(p.id),
      name: p.title || s.profileName || `Profile ${p.id}`,
      group: p.group && p.group.name ? p.group.name : '',
      tags: tags.map((name) => ({ name, color: tagColor(name, colors) })),
      country: p.proxy && p.proxy.lastCountry ? p.proxy.lastCountry : '',
      proxy: p.proxy ? (p.proxy.host || '') : '',
      engine: firefox ? 'firefox' : 'chromium',
      stacked: resolveWindowMode(globalStacked, per)
    });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

// Search: every word must appear in the name, group, a tag, the country or the proxy host.
function filterSwitcherRows(rows, query) {
  const words = String(query == null ? '' : query).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => {
    const hay = [r.name, r.group, r.country, r.proxy, ...(r.tags || []).map((t) => t.name)].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

module.exports = {
  WINDOW_MODES, normalizeWindowMode, resolveWindowMode, groupsInTaskbar, MIN_WINDOW, MAX_DECK, deckSize, stackedRect,
  CASCADE_STEP, arrangeRects, DEFAULT_SHORTCUT, normalizeShortcut, switcherSettings, shapeSwitcherRows, filterSwitcherRows
};
