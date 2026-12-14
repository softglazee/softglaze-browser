'use strict';
// Quick generate's "Screen size" and "Advanced" choices (the Batch create window). Everything here is
// checked against the same words and ranges the profile editor offers, and each default leaves the
// generated fingerprint exactly as it was before these choices existed.
const hostDisplay = require('./hostDisplay');

const SCREEN_MODES = Object.freeze(['random', 'host', 'fixed']);
// A screen a desktop browser can report: not tiny, not beyond 8K.
const SCREEN_LIMITS = Object.freeze({ minW: 1024, maxW: 7680, minH: 640, maxH: 4320 });

const WEBRTC = Object.freeze(['Forward', 'Replace', 'Real', 'Disabled']);
const DNT = Object.freeze(['Default', 'Open', 'Close']);
const HW_ACCEL = Object.freeze(['Default', 'On', 'Off']);
// The editor's CPU core and memory lists.
const CPU_CORES = Object.freeze(['2', '4', '6', '8', '10', '12', '16']);
const RAM_GB = Object.freeze(['2', '4', '8', '16', '32']);
const NOISE_KEYS = Object.freeze(['canvasNoise', 'webglImageNoise', 'audioContextNoise', 'clientRectsNoise']);
const LANG_TAG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*(?:;q=(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?))?$/;

function fail(message) { throw new Error(message); }
const str = (v) => (v == null ? '' : String(v).trim());

// "WxH" text or { width, height } -> { width, height } within the limits, or throws.
function parseScreenSize(value) {
  let w; let h;
  if (value && typeof value === 'object') { w = value.width; h = value.height; }
  else { const m = /^\s*(\d{3,5})\s*[x×]\s*(\d{3,5})\s*$/i.exec(String(value == null ? '' : value)); if (m) { w = m[1]; h = m[2]; } }
  const width = Number(w);
  const height = Number(h);
  if (!Number.isInteger(width) || !Number.isInteger(height)) fail('Screen size must be a width and a height in whole pixels, for example 1920x1080.');
  if (width < SCREEN_LIMITS.minW || width > SCREEN_LIMITS.maxW || height < SCREEN_LIMITS.minH || height > SCREEN_LIMITS.maxH) {
    fail(`Screen size must be between ${SCREEN_LIMITS.minW}x${SCREEN_LIMITS.minH} and ${SCREEN_LIMITS.maxW}x${SCREEN_LIMITS.maxH}.`);
  }
  return { width, height };
}

// The profile fields for the screen choice. 'random' (and anything unknown) sets none: the generator's
// own realistic pool applies. Mobile profiles keep their phone screen.
function screenFields(input, { deviceClass = 'desktop' } = {}) {
  const mode = SCREEN_MODES.includes(str(input && input.screenMode)) ? str(input.screenMode) : 'random';
  if (mode === 'random' || deviceClass === 'mobile') return {};
  let size;
  if (mode === 'host') {
    size = hostDisplay.hostScreenSize();
    if (!size) fail('This computer\'s screen size could not be read. Choose a size instead.');
  } else {
    size = parseScreenSize(input.screenSize);
  }
  // "Custom" is how the editor and the generator store a chosen size.
  return { resolutionType: 'Custom', resolutionW: String(size.width), resolutionH: String(size.height) };
}

function validTimezone(tz) {
  if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+){0,2}$/.test(tz)) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
}

function pick(value, allowed, label) {
  const v = str(value);
  if (!v) return null;
  const hit = allowed.find((a) => a.toLowerCase() === v.toLowerCase());
  if (!hit) fail(`${label} must be one of: ${allowed.join(', ')}.`);
  return hit;
}

// The profile fields for the Advanced choices. A missing, blank or "default" value sets nothing.
function advancedFields(advanced) {
  const a = (advanced && typeof advanced === 'object') ? advanced : {};
  const out = {};

  const langType = str(a.languageType);
  if (langType === 'Custom') {
    const raw = str(a.languageCustom);
    const tags = raw.split(',').map((s) => s.trim()).filter(Boolean);
    if (!tags.length || tags.length > 8 || !tags.every((t) => LANG_TAG_RE.test(t))) fail('Website language must be a list of language tags such as en-US,en;q=0.9.');
    out.languageType = 'Custom';
    out.languageCustom = tags.join(',');
  } else if (langType && langType !== 'Based on IP') fail('Website language must be "Based on IP" or "Custom".');

  const tzType = str(a.timezoneType);
  if (tzType === 'Real') out.timezoneType = 'Real';
  else if (tzType === 'Custom') {
    const tz = str(a.timezoneCustom);
    if (!validTimezone(tz)) fail('Time zone must be an IANA name such as Europe/Berlin.');
    out.timezoneType = 'Custom';
    out.timezoneCustom = tz;
  } else if (tzType && tzType !== 'Based on IP') fail('Time zone must be "Based on IP", "Real" or "Custom".');

  const webrtc = pick(a.webrtc, WEBRTC, 'WebRTC');
  if (webrtc) out.webrtc = webrtc;

  for (const key of NOISE_KEYS) {
    const v = str(a[key]).toLowerCase();
    if (!v || v === 'default') continue;
    if (v !== 'on' && v !== 'off') fail(`${key} must be default, on or off.`);
    out[key] = v === 'on';
  }

  const dnt = pick(a.doNotTrack, DNT, 'Do Not Track');
  if (dnt && dnt !== 'Default') out.doNotTrack = dnt;

  const hw = pick(a.hardwareAcceleration, HW_ACCEL, 'Hardware acceleration');
  if (hw && hw !== 'Default') out.hardwareAcceleration = hw;

  const cores = str(a.cpuCores);
  if (cores && cores !== 'random') {
    if (!CPU_CORES.includes(cores)) fail(`CPU cores must be random or one of ${CPU_CORES.join(', ')}.`);
    out.cpuType = 'Custom';
    out.cpuCores = cores;
  }
  const ram = str(a.ramGb);
  if (ram && ram !== 'random') {
    if (!RAM_GB.includes(ram)) fail(`Memory must be random or one of ${RAM_GB.join(', ')} GB.`);
    out.ramType = 'Custom';
    out.ramGb = ram;
  }

  return out;
}

// Everything Quick generate adds on top of each generated fingerprint (validated once, before any profile
// is made).
function batchFingerprintOverrides(input, opts = {}) {
  const src = (input && typeof input === 'object') ? input : {};
  return { ...advancedFields(src.advanced), ...screenFields(src, opts) };
}

module.exports = { batchFingerprintOverrides, screenFields, advancedFields, parseScreenSize, SCREEN_MODES, SCREEN_LIMITS, CPU_CORES, RAM_GB };
