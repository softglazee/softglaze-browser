'use strict';
// Email verification by us (spec A2). start sends a 6-digit code from no-reply@ (10 min, 5 attempts,
// resend throttle); check proves it, creates or updates the Customer and links the install.
// Only an HMAC of the code (bound to the install and the email key) is stored.
// From app 1.0.23 start also carries the lead details (phone, use case, company: src/account/lead.js);
// they wait on the verification row and reach the Customer only once the code is proven.
// status answers whether this install has a customer whose email we verified (the app asks on start).
// Results are { status, body }; the route sends them as they are.
const crypto = require('node:crypto');
const { parseEmail } = require('../customers/emailAddress');
const { isDisposableDomain } = require('../customers/disposable');
const { checkMailDomain } = require('../customers/mx');
const { createCustomer, addEvent, claimUnboundLicences, linkInstallRecords, recomputeCustomer } = require('../customers/sync');
const { hmacHex, safeEqual } = require('../crypto/derive');
const { renderFor, sendNow, VERIFY_KEY_PREFIX } = require('../email/outbox');
const transport = require('../email/transport');
const { cleanLead, leadUpdate } = require('./lead');
const { signedInOnInstall } = require('../auth/accounts');
const review = require('../auth/reviewLogin');

const err = (status, error, message, extra = {}) => ({ status, body: { error, message, ...extra } });

const codeHash = (code, installId, emailKey) => hmacHex('verify-code-v1', `${code}|${installId}|${emailKey}`);

function cleanName(v) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, 200) : null;
}
// The language the emails use: the two-letter code ("es-MX" -> "es", "pt-BR" -> "pt", "zh-Hans" -> "zh"),
// except Traditional Chinese, kept as "zh-Hant" (zh-Hant, zh-TW, zh-HK, zh-MO) because it has its own copy.
function cleanLang(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!/^[a-z]{2}(?:[-_][A-Za-z]{2,4})?$/.test(s)) return null;
  const base = s.slice(0, 2).toLowerCase();
  if (base === 'zh' && /[-_](hant|tw|hk|mo)$/i.test(s)) return 'zh-Hant';
  return base;
}
// Country from an explicit ISO code, else from a locale like "es-MX".
function cleanCountry(country, lang) {
  const c = typeof country === 'string' ? country.trim().toUpperCase() : '';
  if (/^[A-Z]{2}$/.test(c)) return c;
  const m = typeof lang === 'string' ? /^[a-z]{2}[-_]([A-Za-z]{2})$/.exec(lang.trim()) : null;
  return m ? m[1].toUpperCase() : null;
}

async function startVerification(db, tenant, install, input, { ipHash = null, now = Date.now(), settings }) {
  const parsed = parseEmail(input.email);
  if (!parsed) return err(400, 'invalid_email', 'That email address does not look right.');
  const lead = cleanLead(input);
  if (lead.error === 'invalid_phone') return err(400, 'invalid_phone', 'Enter the phone number with + and the country code, or leave it empty.');
  if (lead.error) return err(400, 'invalid_use_case', 'Choose what you will use SoftGlaze for from the list.');
  const em = settings.email;
  if (isDisposableDomain(parsed.domain, { allow: em.domainAllowlist, block: em.domainBlocklist })) {
    return err(400, 'disposable_email', 'Please use a permanent email address, not a temporary one.');
  }
  if (em.mxCheck) {
    const mx = await checkMailDomain(parsed.domain);
    if (!mx.ok) return err(400, 'no_mx', 'This email domain cannot receive email.');
  }

  const v = settings.verify;
  const hourAgo = new Date(now - 3600000);
  const tenantId = tenant.id;
  const last = await db.emailVerification.findFirst({ where: { tenantId, installId: install.id, emailKey: parsed.emailKey }, orderBy: { createdAt: 'desc' } });
  if (last && now - new Date(last.createdAt).getTime() < v.resendSeconds * 1000) {
    const retryAfterSec = Math.ceil((new Date(last.createdAt).getTime() + v.resendSeconds * 1000 - now) / 1000);
    return err(429, 'rate_limited', 'Please wait a moment before asking for another code.', { retryAfterSec });
  }
  const [byEmail, byInstall, byNet] = await Promise.all([
    db.emailVerification.count({ where: { tenantId, emailKey: parsed.emailKey, createdAt: { gte: hourAgo } } }),
    db.emailVerification.count({ where: { tenantId, installId: install.id, createdAt: { gte: hourAgo } } }),
    ipHash ? db.emailVerification.count({ where: { tenantId, ipHash, createdAt: { gte: hourAgo } } }) : 0
  ]);
  if (byEmail >= v.maxSendsPerHourPerEmail || byInstall >= v.maxSendsPerHourPerInstall || byNet >= v.maxSendsPerHourPerNetwork) {
    return err(429, 'rate_limited', 'Too many codes were requested. Please try again later.', { retryAfterSec: 3600 });
  }
  if (!transport.isConfigured()) return err(503, 'email_unavailable', 'Email sending is not set up on the server yet.');

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const lang = cleanLang(input.lang) || 'en';
  const name = cleanName(input.name);
  // A new code replaces any earlier one for this install and address.
  await db.emailVerification.updateMany({
    where: { tenantId, installId: install.id, emailKey: parsed.emailKey, verifiedAt: null, expiresAt: { gt: new Date(now) } },
    data: { expiresAt: new Date(now) }
  });
  const row = await db.emailVerification.create({
    data: {
      tenantId, installId: install.id, email: parsed.email, emailKey: parsed.emailKey, name, lang,
      country: cleanCountry(input.country, input.lang), consentMarketing: input.consentMarketing === true,
      ...lead.lead,
      codeHash: codeHash(code, install.id, parsed.emailKey), expiresAt: new Date(now + v.codeTtlMinutes * 60000), ipHash,
      createdAt: new Date(now)
    }
  });

  // The Play review address (src/auth/reviewLogin.js): no email; the same answer as a sent code.
  if (review.reviewFor(parsed)) {
    return { status: 200, body: { ok: true, sent: true, expiresInSec: v.codeTtlMinutes * 60, resendAfterSec: v.resendSeconds } };
  }
  const rendered = await renderFor(db, tenantId, {
    customer: { email: parsed.email, name, lang }, templateKey: 'verify_code', category: 'essential', settings, now,
    extraVars: { code, codeMinutes: String(v.codeTtlMinutes) }, lang
  });
  // A dropped SMTP connection is retried at once; if it still fails the email stays queued for the next
  // cron run, which sends it only while this code can still be used.
  const sent = await sendNow(db, tenantId, {
    toEmail: parsed.email, rendered, replyTo: em.replyTo, createdBy: 'verify', redact: true,
    queueOnTransient: true, dedupeKey: `${VERIFY_KEY_PREFIX}${row.id}`
  });
  if (sent.queued) {
    // The code is valid and on its way, a little late; the resend throttle applies as usual.
    return { status: 200, body: { ok: true, sent: false, queued: true, expiresInSec: v.codeTtlMinutes * 60, resendAfterSec: v.resendSeconds } };
  }
  if (!sent.ok) {
    // Nothing reached the person, so the throttle must not hold them back.
    await db.emailVerification.delete({ where: { id: row.id } }).catch(() => {});
    return err(502, 'email_failed', 'We could not send the code just now. Please try again in a minute.');
  }
  return { status: 200, body: { ok: true, sent: true, expiresInSec: v.codeTtlMinutes * 60, resendAfterSec: v.resendSeconds } };
}

async function checkVerification(db, tenant, install, input, { now = Date.now(), settings }) {
  const parsed = parseEmail(input.email);
  if (!parsed) return err(400, 'invalid_email', 'That email address does not look right.');
  const code = typeof input.code === 'string' || typeof input.code === 'number' ? String(input.code).trim() : '';
  if (!/^\d{6}$/.test(code)) return err(400, 'invalid_code', 'The code is the 6 digits from the email.');
  const tenantId = tenant.id;
  const row = await db.emailVerification.findFirst({ where: { tenantId, installId: install.id, emailKey: parsed.emailKey }, orderBy: { createdAt: 'desc' } });
  if (!row) return err(404, 'no_code', 'Ask for a code first.');
  // The Play review address checks the fixed review code instead (constant time); everyone else their emailed code.
  const reviewCfg = review.reviewFor(parsed);
  const matches = () => (reviewCfg ? review.reviewCodeMatches(reviewCfg, code) : safeEqual(row.codeHash, codeHash(code, install.id, parsed.emailKey)));
  if (row.verifiedAt) {
    // A retry after a lost response: same answer again.
    if (row.customerId && matches()) return { status: 200, body: { verified: true, customerId: row.customerId } };
    return err(410, 'code_expired', 'This code was already used. Ask for a new one.');
  }
  if (new Date(row.expiresAt).getTime() <= now) return err(410, 'code_expired', 'This code has expired. Ask for a new one.');
  const max = settings.verify.maxAttempts;
  if (row.attempts >= max) return err(429, 'too_many_attempts', 'Too many wrong codes. Ask for a new one.');
  if (reviewCfg && await review.reviewLocked(db, tenant.id, parsed.emailKey, now)) return err(429, 'too_many_attempts', 'Too many wrong codes. Ask for a new one.');
  const claim = await db.emailVerification.updateMany({ where: { id: row.id, attempts: row.attempts, verifiedAt: null }, data: { attempts: { increment: 1 } } });
  if (claim.count !== 1) return err(429, 'too_many_attempts', 'Too many attempts at once. Ask for a new code.');
  if (!matches()) {
    return err(400, 'invalid_code', 'That code is not right.', { attemptsLeft: Math.max(0, max - row.attempts - 1) });
  }

  const at = new Date(now);
  let c = await db.customer.findUnique({ where: { tenantId_emailKey: { tenantId, emailKey: parsed.emailKey } } });
  const consent = row.consentMarketing === true;
  // The first proof of this address makes the account: it is new when no customer existed or only an unverified lead did.
  let createdHere = !c || !c.emailVerifiedAt;
  if (!c) {
    try {
      c = await createCustomer(db, tenantId, {
        email: parsed.email, emailKey: parsed.emailKey, source: 'app', emailVerifiedAt: at, name: row.name, lang: row.lang, country: row.country,
        firstSeenAt: install.createdAt || at, lastSeenAt: at,
        ...(consent ? { marketingConsent: true, consentAt: at, consentSource: 'app_signup' } : {})
      });
      createdHere = true;
    } catch (e) {
      if (!e || e.code !== 'P2002') throw e;
      c = await db.customer.findUnique({ where: { tenantId_emailKey: { tenantId, emailKey: parsed.emailKey } } });
    }
  }
  // Affiliate referral (src/affiliate/attribution.js): only for the account this very code created, and before the
  // install is linked to it (its row still names the previous owner, which the self-referral check uses).
  if (createdHere && input.ref) await require('../affiliate/attribution').attributeNewCustomer(db, tenant, c, { ref: input.ref, source: 'app_code', install, now, settings });
  const restored = Boolean(c.deletedAt);
  c = await db.customer.update({
    where: { id: c.id },
    data: {
      // A verified address stays as it is (an alias of the same mailbox does not replace it); a
      // claimed, unverified one is replaced by what was just proven.
      email: c.emailVerifiedAt ? c.email : parsed.email,
      emailVerifiedAt: c.emailVerifiedAt || at,
      deletedAt: null,
      name: c.name || row.name,
      lang: row.lang || c.lang,
      country: c.country || row.country,
      lastSeenAt: at,
      // Phone, use case and company the person just typed (app 1.0.23+); empty fields keep what is stored.
      ...leadUpdate(c, row),
      ...(consent && !c.marketingConsent ? { marketingConsent: true, consentAt: at, consentSource: 'app_signup', unsubscribedAt: null } : {})
    }
  });
  await db.emailVerification.update({ where: { id: row.id }, data: { verifiedAt: at, customerId: c.id } });
  await db.install.update({ where: { id: install.id }, data: { customerId: c.id, account: parsed.email, lastSeenAt: at } });
  await addEvent(db, tenantId, c.id, 'verified', { installId: install.id }, at);
  if (restored) await addEvent(db, tenantId, c.id, 'restored', { by: 'signup' }, at);
  if (consent) await addEvent(db, tenantId, c.id, 'consent', { marketing: true, source: 'app_signup' }, at);
  const moved = await linkInstallRecords(db, tenantId, install.id, c.id);
  await claimUnboundLicences(db, tenantId, c.id, install.id);
  const opts = { now, graceDays: settings.billing.renewalGraceDays };
  for (const other of moved) await recomputeCustomer(db, tenantId, other, opts);
  await recomputeCustomer(db, tenantId, c.id, opts);
  if (reviewCfg) await review.logReviewSignIn(db, tenantId, c.id, 'desktop', now);
  return { status: 200, body: { verified: true, customerId: c.id } };
}

// Does this install have a customer whose email we verified on it? The same test the trial ledger uses
// (a proven code from this install for the customer the install is linked to, or from 1.0.26 a one-click
// sign-in on this install, src/auth/accounts.js), plus the customer still exists, is verified and is not
// deleted. -> { verified: true, email } | { verified: false }.
async function accountStatus(db, tenant, install) {
  if (!install || !install.customerId) return { verified: false };
  const row = await db.emailVerification.findFirst({
    where: { tenantId: tenant.id, installId: install.id, customerId: install.customerId, NOT: { verifiedAt: null } }
  });
  if (!row && !(await signedInOnInstall(db, tenant.id, install.id, install.customerId))) return { verified: false };
  const c = await db.customer.findUnique({ where: { id: install.customerId } });
  if (!c || c.tenantId !== tenant.id || !c.emailVerifiedAt || c.deletedAt) return { verified: false };
  return { verified: true, email: c.email };
}

module.exports = { startVerification, checkVerification, accountStatus, cleanCountry, cleanLang };
