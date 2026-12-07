'use strict';
// Shared pieces of the affiliate program (docs/AFFILIATE-API.md): codes, the ref value, money maths, payout
// method validation and masking, and who is a "free-mail" domain. No database access here.
const crypto = require('node:crypto');
const { sealJson, openJson } = require('../crypto/secrets');
const { parseEmail } = require('../customers/emailAddress');

const CODE_RE = /^[a-z0-9-]{3,24}$/;
// What travels as `ref`: the code, or code.clickId (the website cookie sg_ref). Case-insensitive on input.
const REF_RE = /^([A-Za-z0-9-]{3,24})(?:\.([A-Za-z0-9_-]{1,40}))?$/;
const RESERVED_CODES = new Set(['admin', 'api', 'softglaze', 'support', 'null', 'undefined', 'test', 'official', 'free', 'download']);
const STATUSES = Object.freeze(['pending', 'approved', 'rejected', 'suspended']);
const DAY = 86400000;

// -> { code, clickId } | null
function parseRef(value) {
  if (typeof value !== 'string' || value.length > 70) return null;
  const m = REF_RE.exec(value.trim());
  if (!m) return null;
  const code = m[1].toLowerCase();
  if (!CODE_RE.test(code) || code.startsWith('-') || code.endsWith('-')) return null;
  return { code, clickId: m[2] || null };
}

// A code the applicant may choose: valid shape, not reserved. -> the code or null.
function cleanCode(value) {
  if (typeof value !== 'string') return null;
  const c = value.trim().toLowerCase();
  if (!CODE_RE.test(c) || c.startsWith('-') || c.endsWith('-') || RESERVED_CODES.has(c)) return null;
  return c;
}

// A default code from a display name or email local part: "Sara Khan" -> "sara-khan".
function codeFromName(name) {
  const base = String(name || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 18);
  return base.length >= 3 ? base : `partner-${crypto.randomBytes(2).toString('hex')}`;
}

const rateOf = (aff, settings) => (Number.isInteger(aff && aff.rateBps) ? aff.rateBps : settings.affiliate.rateBps);
// Integer cents, rounded DOWN (conservative: never pay more than the rate).
const percentOf = (baseCents, rateBps) => Math.floor((Math.max(0, baseCents) * Math.max(0, rateBps)) / 10000);

// ---- payout methods --------------------------------------------------------------------------------------------
const METHODS = Object.freeze(['usdt_trc20', 'usdt_bep20', 'bybit_uid', 'binance_pay', 'payoneer']);
const EMAIL_OK = (v) => Boolean(parseEmail(v));
const VALIDATORS = {
  usdt_trc20: (v) => /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(v),
  usdt_bep20: (v) => /^0x[0-9a-fA-F]{40}$/.test(v),
  bybit_uid: (v) => /^\d{5,20}$/.test(v),
  binance_pay: (v) => /^\d{5,20}$/.test(v) || EMAIL_OK(v),
  payoneer: EMAIL_OK
};
const METHOD_HINT = {
  usdt_trc20: 'a TRON address starting with T (34 characters)',
  usdt_bep20: 'a BNB Smart Chain address: 0x and 40 hex characters',
  bybit_uid: 'your Bybit UID (digits)',
  binance_pay: 'your Binance Pay ID (digits) or Binance account email',
  payoneer: 'the email of your Payoneer account'
};

// -> { value } | { error }
function cleanDetails(type, details) {
  if (!METHODS.includes(type)) return { error: `type must be one of ${METHODS.join(' | ')}` };
  const raw = details && typeof details === 'object' && !Array.isArray(details)
    ? (details.address || details.uid || details.id || details.email || details.value) : details;
  if (typeof raw !== 'string') return { error: `details: ${METHOD_HINT[type]}` };
  const v = raw.trim();
  if (!v || v.length > 120 || /[\u0000-\u001f\u007f<>\s]/.test(v) || !VALIDATORS[type](v)) return { error: `details: ${METHOD_HINT[type]}` };
  return { value: type === 'payoneer' || (type === 'binance_pay' && v.includes('@')) ? v.toLowerCase() : v };
}

// What may be shown: first 4 and last 4 of an address, the last 4 of a UID, a***@d***.com for an email.
function maskDetails(type, value) {
  const v = String(value || '');
  if (v.includes('@')) return maskEmail(v);
  if (type === 'usdt_trc20' || type === 'usdt_bep20') return v.length > 10 ? `${v.slice(0, 4)}...${v.slice(-4)}` : '****';
  return v.length > 4 ? `****${v.slice(-4)}` : '****';
}

function maskEmail(email) {
  const at = String(email || '').lastIndexOf('@');
  if (at < 1) return '***';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : '';
  return `${local[0]}***@${host[0] || ''}***${tld}`;
}

const sealDetails = (type, value) => sealJson({ type, value });
function openDetails(sealed) { try { const o = openJson(sealed); return o && typeof o.value === 'string' ? o : null; } catch (_) { return null; } }

// ---- fraud helpers ----------------------------------------------------------------------------------------------
const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'me.com', 'proton.me', 'protonmail.com',
  'aol.com', 'gmx.com', 'gmx.net', 'mail.com', 'yandex.com', 'yandex.ru', 'mail.ru', 'qq.com', '163.com', '126.com', 'zoho.com', 'msn.com', 'yahoo.co.uk', 'hotmail.co.uk']);
const isFreeMail = (domain) => FREE_MAIL.has(String(domain || '').toLowerCase());

const day = (n) => n * DAY;

module.exports = {
  CODE_RE, REF_RE, RESERVED_CODES, STATUSES, METHODS, DAY, METHOD_HINT, parseRef, cleanCode, codeFromName, rateOf, percentOf,
  cleanDetails, maskDetails, maskEmail, sealDetails, openDetails, isFreeMail, day
};
