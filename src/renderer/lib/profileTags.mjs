// The window's side of profile tags (main/profileTags.js is the other; test/profileTags.test.js keeps
// the default colours equal).
export const TAG_PALETTE = Object.freeze(['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#6366f1', '#84cc16']);

export function defaultTagColor(name) {
  let h = 0;
  for (const ch of String(name).toLowerCase()) h = (Math.imul(h, 31) + ch.codePointAt(0)) >>> 0;
  return TAG_PALETTE[h % TAG_PALETTE.length];
}

// colors: { [lower-cased tag]: '#rrggbb' } built from main's tag summary; unknown tags get the default.
export function tagColorOf(name, colors) {
  const c = colors && colors[String(name).toLowerCase()];
  return /^#[0-9a-f]{6}$/i.test(c || '') ? c : defaultTagColor(name);
}

export function colorsFromSummary(summary) {
  const out = {};
  for (const t of Array.isArray(summary) ? summary : []) if (t && t.name) out[String(t.name).toLowerCase()] = t.color;
  return out;
}

// Filter by several tags. mode 'any': the profile carries at least one; 'all': it carries every one.
// No tags selected matches everything. Case-insensitive, like the tag commands in main.
export function matchesTagFilter(profileTags, selected, mode = 'any') {
  const wanted = (Array.isArray(selected) ? selected : []).map((t) => String(t).toLowerCase());
  if (!wanted.length) return true;
  const have = new Set((Array.isArray(profileTags) ? profileTags : []).map((t) => String(t).toLowerCase()));
  return mode === 'all' ? wanted.every((t) => have.has(t)) : wanted.some((t) => have.has(t));
}

// A saved filter written before several tags existed keeps one tag in `tag`.
export function presetTags(preset) {
  if (preset && Array.isArray(preset.tags)) return preset.tags.map(String);
  return preset && preset.tag ? [String(preset.tag)] : [];
}

// Splits a row's tags into the chips shown and the "+N" overflow.
export function visibleTagChips(tags, max = 2) {
  const list = Array.isArray(tags) ? tags.map(String).filter(Boolean) : [];
  return { shown: list.slice(0, max), more: Math.max(0, list.length - max), all: list };
}

// Readable text on a tag colour: dark text on light colours, white on dark ones.
export function textOnColor(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#ffffff';
  const n = parseInt(m[1], 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.62 ? '#111827' : '#ffffff';
}
