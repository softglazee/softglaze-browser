'use strict';
// Profile tags: Profile.tags stays a JSON array of strings. This is the one place that cleans, renames,
// removes and colours them (the Profiles page, batch create, import/export and the tag manager).
// src/renderer/lib/profileTags.mjs mirrors the small parts the window needs (test/profileTags.test.js
// keeps the two equal).

const TAG_MAX_LENGTH = 40;
const TAGS_MAX_PER_PROFILE = 20;
// Default colours, picked by a hash of the lower-cased name so an unknown tag looks the same everywhere.
const TAG_PALETTE = Object.freeze(['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#6366f1', '#84cc16']);
const TAG_COLORS_SETTING = 'tagColors'; // { [lower-cased tag]: '#rrggbb' }, set in the tag manager

// One tag as typed: trimmed, inner spaces collapsed, no commas (the box separates tags with them).
function normalizeTagName(value) {
  return String(value == null ? '' : value).replace(/[,;|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, TAG_MAX_LENGTH).trim();
}

// "a, b; c" or ['a', 'b'] -> unique tag names (case-insensitive, first spelling kept), at most 20.
function cleanTagList(value) {
  const parts = Array.isArray(value) ? value : String(value == null ? '' : value).split(/[,;|\r\n]+/);
  const seen = new Set();
  const out = [];
  for (const raw of parts) {
    const name = normalizeTagName(raw);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
    if (out.length >= TAGS_MAX_PER_PROFILE) break;
  }
  return out;
}

function parseStoredTags(json) {
  let arr = [];
  try { arr = json ? JSON.parse(json) : []; } catch (e) { arr = []; }
  return Array.isArray(arr) ? arr.map((t) => String(t)).filter((t) => t.trim()) : [];
}

function hashName(name) {
  let h = 0;
  for (const ch of String(name).toLowerCase()) h = (Math.imul(h, 31) + ch.codePointAt(0)) >>> 0;
  return h;
}
function defaultTagColor(name) { return TAG_PALETTE[hashName(name) % TAG_PALETTE.length]; }
function isHexColor(value) { return /^#[0-9a-f]{6}$/i.test(String(value == null ? '' : value)); }
function tagColor(name, colors) {
  const c = colors && colors[String(name).toLowerCase()];
  return isHexColor(c) ? String(c).toLowerCase() : defaultTagColor(name);
}

// The list with `from` renamed to `to` (case-insensitive; a tag already named `to` absorbs it), or null
// when the profile does not carry `from` or nothing would change.
function renameTagInList(list, from, to) {
  const f = String(from).toLowerCase();
  if (!list.some((t) => String(t).toLowerCase() === f)) return null;
  const next = cleanTagList(list.map((t) => (String(t).toLowerCase() === f ? to : t)));
  return JSON.stringify(next) === JSON.stringify(list) ? null : next;
}

// The list without `name` (case-insensitive), or null when the profile does not carry it.
function removeTagFromList(list, name) {
  const f = String(name).toLowerCase();
  if (!list.some((t) => String(t).toLowerCase() === f)) return null;
  return list.filter((t) => String(t).toLowerCase() !== f);
}

module.exports = {
  TAG_MAX_LENGTH, TAGS_MAX_PER_PROFILE, TAG_PALETTE, TAG_COLORS_SETTING,
  normalizeTagName, cleanTagList, parseStoredTags, defaultTagColor, isHexColor, tagColor, renameTagInList, removeTagFromList
};
