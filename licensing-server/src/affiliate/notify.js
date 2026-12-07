'use strict';
// The affiliate emails (templates in src/email/defaults.js, English and Spanish, other languages fall back to
// English like every built-in template): application received, approved, rejected, new paid referral, commission
// approved, payout sent. Queued in the outbox with a dedupe key per event (a retry never sends twice) and sent at
// once when SMTP is configured, else by the cron. A failure here never fails the money step that caused it.
const { getSettings } = require('../settings');
const { renderFor, enqueue, deliverQueued } = require('../email/outbox');

const KEYS = Object.freeze({
  received: 'affiliate_received', approved: 'affiliate_approved', rejected: 'affiliate_rejected',
  referral: 'affiliate_new_referral', commission: 'affiliate_commission_approved', payout: 'affiliate_payout_sent'
});
// Decisions and payout confirmations are essential (no unsubscribe link); the two activity notices are service mail.
const CATEGORY = {
  affiliate_received: 'essential', affiliate_approved: 'essential', affiliate_rejected: 'essential',
  affiliate_new_referral: 'service', affiliate_commission_approved: 'service', affiliate_payout_sent: 'essential'
};
const LINK_BASE = () => String(process.env.AFFILIATE_PORTAL_URL || 'https://browser.softglaze.com/affiliate').replace(/\/+$/, '');

const usd = (cents) => `US$${(Math.abs(Number(cents) || 0) / 100).toFixed(2)}`;

async function notify(db, tenantId, key, affiliate, dedupeKey, extra = {}, { send = true } = {}) {
  try {
    const customer = await db.customer.findUnique({ where: { id: affiliate.customerId } });
    if (!customer || !customer.email || customer.deletedAt) return null;
    const settings = await getSettings(db, tenantId);
    const category = CATEGORY[key] || 'service';
    const rendered = await renderFor(db, tenantId, {
      customer, templateKey: key, category, settings,
      extraVars: { link: LINK_BASE(), affiliateCode: affiliate.code, ...extra }
    });
    const row = await enqueue(db, tenantId, {
      customer, templateKey: key, category, dedupeKey, subject: rendered.subject, html: rendered.html, text: rendered.text, createdBy: 'affiliate'
    });
    if (row && send) await deliverQueued(db, tenantId, row.id, { settings }).catch(() => {});
    return row;
  } catch (e) {
    console.warn(`[affiliate] email ${key} not queued:`, e && e.message);
    return null;
  }
}

// A note to the support mailbox when someone applies (plain text, no template).
async function notifyTeam(db, tenantId, affiliate) {
  try {
    const settings = await getSettings(db, tenantId);
    const to = settings.email.supportEmail;
    if (!to) return null;
    const subject = `New affiliate application: ${affiliate.code}`;
    const site = String(affiliate.website || '-').replace(/[<>&"]/g, '');
    const text = `A new affiliate application is waiting for review.\n\nCode: ${affiliate.code}\nSite: ${site}\nApplied: ${new Date(affiliate.appliedAt).toISOString()}\n\nReview it in the admin: Affiliates, status pending.`;
    const html = `<p>A new affiliate application is waiting for review.</p><p>Code: ${affiliate.code}<br>Site: ${site}</p><p>Review it in the admin: Affiliates, status pending.</p>`;
    return await enqueue(db, tenantId, { toEmail: to, category: 'service', dedupeKey: `aff-team-apply:${affiliate.id}`, subject, html, text, createdBy: 'affiliate' });
  } catch (e) { return null; }
}

module.exports = { KEYS, notify, notifyTeam, usd };
