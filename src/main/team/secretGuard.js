'use strict';
// Secret guard for the Team Hub composer. Looks for text that would leak a credential if it were
// sent to teammates: a proxy line with a password, an API key or token, a 2FA seed, a card number or a
// password written next to its label. A match is reported by position (never copied), and mask() puts
// the same mask the rest of the app uses (profileRedaction.SECRET_MASK) over exactly the secret part.
// Main runs this on every send, so a changed renderer cannot skip it. Known stored secrets (proxy
// passwords, Data Vault passwords, 2FA seeds) are passed in by the caller and matched exactly.

const { SECRET_MASK } = require('../profileRedaction');

const HOST = '(?:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}|\\d{1,3}(?:\\.\\d{1,3}){3})';

// [type, regex, index of the capture group that is the secret]. Every regex carries the d flag.
const RULES = [
  // socks5://user:pass@host:port, http://user:pass@host
  ['proxy', /\b(?:https?|socks[45]h?):\/\/([^\s:@/]+):([^\s@/]+)@[^\s/]+/gid, 2],
  // user:pass@host:port
  ['proxy', new RegExp(`(?<![\\w@.:/])([^\\s:@/]{1,64}):([^\\s@:/]{4,128})@${HOST}:\\d{2,5}`, 'gid'), 2],
  // host:port:user:pass
  ['proxy', new RegExp(`(?<![\\w.@-])${HOST}:\\d{2,5}:([^\\s:]{1,64}):([^\\s:]{3,128})(?![\\w:])`, 'gid'), 2],
  // user:pass:host:port (the other order vendors use)
  ['proxy', new RegExp(`(?<![\\w.@-])([^\\s:]{1,64}):([^\\s:]{4,128}):${HOST}:\\d{2,5}(?![\\w])`, 'gid'), 2],
  // password: xxx, pwd=xxx
  ['password', /\b(?:pass(?:word|wd|code)?|pwd)\s*[:=]\s*["']?([^\s"',;]{4,})/gid, 1],
  // api key / token / secret written next to its label
  ['apiKey', /\b(?:api[_\s-]?key|apikey|secret(?:[_\s-]?key)?|client[_\s-]?secret|(?:access|auth|refresh|bearer)?[_\s-]?token|private[_\s-]?key)\s*[:=]\s*["']?([^\s"',;]{6,})/gid, 1],
  ['apiKey', /\bBearer\s+([A-Za-z0-9._~+/=-]{16,})/gid, 1],
  // well-known key shapes
  ['apiKey', /\b(sk-[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|rk_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{30,})/gd, 1],
  ['apiKey', /\b(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/gd, 1],
  // 2FA: otpauth link, a seed after a 2FA word, or a bare upper-case base32 seed
  ['twoFa', /\bsecret=([A-Za-z2-7]{16,64})/gid, 1],
  ['twoFa', /\b(?:2fa|totp|2-step|authenticator|otp)\b[^\n]{0,24}?\b((?:[A-Za-z2-7]{4}[ -]){3,15}[A-Za-z2-7]{4}|(?=[A-Za-z2-7]*[2-7])[A-Za-z2-7]{16,64})\b/gid, 1],
  ['twoFa', /\bseed\b[^\n]{0,24}?\b((?=[A-Za-z2-7]*[2-7])[A-Za-z2-7]{16,64})\b/gid, 1],
  ['twoFa', /(?<![\w-])((?=[A-Z2-7]*[2-7])(?=[A-Z2-7]*[A-Z])[A-Z2-7]{16,64})(?![\w-])/gd, 1]
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function luhnOk(digits) {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function addMatches(text, type, re, group, spans) {
  for (const m of text.matchAll(re)) {
    const ix = m.indices && m.indices[group];
    if (!ix || ix[1] <= ix[0]) continue;
    // A 2FA candidate that is a plain word (letters only, lower or mixed case, no digit) is not a seed.
    if (type === 'twoFa' && !/[2-7]/.test(m[group]) && !/^[A-Z ]+$/.test(m[group]) && !/[ -]/.test(m[group])) continue;
    spans.push({ type, start: ix[0], end: ix[1] });
  }
}

function addCards(text, spans) {
  for (const m of text.matchAll(/(?<![\d-])(?:\d[ -]?){13,19}(?![\d])/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19 || !luhnOk(digits)) continue;
    if (/^(\d)\1+$/.test(digits)) continue; // 0000..., 1111...
    spans.push({ type: 'card', start: m.index, end: m.index + m[0].replace(/[ -]+$/, '').length });
  }
}

function addTokens(text, spans) {
  for (const m of text.matchAll(/(?<![\w/.=:@-])[A-Za-z0-9_-]{32,}(?![\w/.@-])/g)) {
    const s = m[0];
    if (UUID.test(s)) continue;
    // Looks random: a digit, a letter and either a second letter case or a separator. Long plain words
    // and long all-digit numbers are not keys.
    if (!/\d/.test(s) || !/[A-Za-z]/.test(s)) continue;
    if (!(/[a-z]/.test(s) && /[A-Z]/.test(s)) && !/^[0-9a-f]+$/i.test(s)) continue;
    spans.push({ type: 'apiKey', start: m.index, end: m.index + s.length });
  }
}

function addKnown(text, known, spans) {
  for (const k of known || []) {
    const s = typeof k === 'string' ? k : '';
    if (s.length < 6) continue;
    let from = 0;
    for (;;) {
      const at = text.indexOf(s, from);
      if (at < 0) break;
      spans.push({ type: 'stored', start: at, end: at + s.length });
      from = at + s.length;
    }
  }
}

function mergeSpans(spans) {
  const sorted = spans.slice().sort((a, b) => a.start - b.start || b.end - a.end);
  const out = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start < last.end) { if (s.end > last.end) last.end = s.end; continue; }
    out.push({ ...s });
  }
  return out;
}

// -> { findings: [{ type, start, end }], masked }. `known`: stored secrets to match exactly.
function scan(text, { known = [] } = {}) {
  const src = String(text == null ? '' : text);
  if (!src) return { findings: [], masked: src };
  const spans = [];
  for (const [type, re, group] of RULES) addMatches(src, type, re, group, spans);
  addCards(src, spans);
  addTokens(src, spans);
  addKnown(src, known, spans);
  const findings = mergeSpans(spans);
  let masked = '';
  let at = 0;
  for (const f of findings) { masked += src.slice(at, f.start) + SECRET_MASK; at = f.end; }
  masked += src.slice(at);
  return { findings, masked };
}

// The kinds found, for a short summary ("proxy password, card number").
function kindsOf(findings) {
  return [...new Set((findings || []).map((f) => f.type))];
}

module.exports = { scan, kindsOf, luhnOk, SECRET_MASK };
