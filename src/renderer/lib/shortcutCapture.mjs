// Turns a keydown into an Electron accelerator ("Ctrl+Shift+Space") for the shortcut field in Settings.
// Returns null while only modifier keys are down. main (windowLayout.normalizeShortcut) checks the result
// again; this only has to spell it the way Electron does.
const NAMED = { Space: 'Space', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Enter: 'Return', NumpadEnter: 'Return', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Escape: 'Escape' };
const PUNCT = { Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\' };

export function keyFromCode(code) {
  if (!code) return null;
  if (NAMED[code]) return NAMED[code];
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1];
  m = /^Digit(\d)$/.exec(code);
  if (m) return m[1];
  m = /^F(\d{1,2})$/.exec(code);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 24) return `F${m[1]}`;
  return PUNCT[code] || null;
}

// mac: Command is the primary modifier there.
export function acceleratorFromEvent(e, { mac = false } = {}) {
  const key = keyFromCode(e && e.code);
  if (!key) return null;
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.metaKey) mods.push(mac ? 'Command' : 'Super');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  return [...mods, key].join('+');
}

// "CommandOrControl+Shift+Space" as the user would read it on this system.
export function shortcutLabel(accelerator, { mac = false } = {}) {
  return String(accelerator || '').split('+').map((p) => (p === 'CommandOrControl' ? (mac ? 'Cmd' : 'Ctrl') : p === 'Command' ? 'Cmd' : p)).join(' + ');
}
