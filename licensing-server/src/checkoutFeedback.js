'use strict';
// The "What stopped you?" card on the website after a cancelled checkout (src/routes/checkoutFeedback.js).
// Validation and storage; the route does CORS and rate limits.
const { normalizeEmail } = require('./customers/emailAddress');
const { cleanLang } = require('./account/verify');

const REASONS = Object.freeze(['payment_method', 'price_plan', 'feature_question', 'not_working', 'not_ready', 'other']);
const TEXT_MAX = 500;
const PER_IP_PER_HOUR = Number(process.env.CHECKOUT_FEEDBACK_PER_IP_HOUR) || 10;

// Strips control characters and tags' angle brackets; collapses whitespace.
const cleanText = (v, max) => String(v).replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// -> { value } | { errors: { field: code } }
function validateFeedback(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const errors = {};
  if (typeof b.reason !== 'string' || !REASONS.includes(b.reason)) errors.reason = 'invalid_reason';
  const out = { reason: b.reason };
  if (b.text !== undefined && b.text !== null && b.text !== '') {
    if (typeof b.text !== 'string') errors.text = 'invalid_text';
    else if (b.text.length > TEXT_MAX * 2) errors.text = 'too_long';
    else { const t = cleanText(b.text, TEXT_MAX); if (t) out.text = t; }
  }
  if (b.email !== undefined && b.email !== null && b.email !== '') {
    const e = typeof b.email === 'string' ? normalizeEmail(b.email) : null;
    if (!e) errors.email = 'invalid_email'; else out.email = e;
  }
  for (const k of ['plan', 'sessionRef']) {
    if (b[k] === undefined || b[k] === null || b[k] === '') continue;
    if (typeof b[k] !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(b[k])) errors[k] = `invalid_${k}`;
    else out[k] = b[k];
  }
  out.lang = cleanLang(b.lang) || 'en';
  return Object.keys(errors).length ? { errors } : { value: out };
}

// Stores one answer. -> { ok: true, id } | { ok: false, limited: true }
async function storeFeedback(db, tenantId, value, ipHash, now = Date.now()) {
  if (ipHash) {
    const n = await db.checkoutFeedback.count({ where: { tenantId, ipHash, createdAt: { gte: new Date(now - 3600000) } } });
    if (n >= PER_IP_PER_HOUR) return { ok: false, limited: true };
  }
  const row = await db.checkoutFeedback.create({
    data: {
      tenantId, reason: value.reason, text: value.text || null, email: value.email || null, plan: value.plan || null,
      sessionRef: value.sessionRef || null, lang: value.lang, ipHash: ipHash || null
    }
  });
  return { ok: true, id: row.id };
}

module.exports = { REASONS, TEXT_MAX, PER_IP_PER_HOUR, validateFeedback, storeFeedback };
