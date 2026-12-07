'use strict';
// Click and download records, and attribution of a NEW customer to an affiliate (last click within cookieDays).
// The code arrives as `ref` (the website cookie value "code" or "code.clickId", or the code the app kept from
// softglaze://ref?code=). Rules:
//  - only a customer created by this very sign-in is attributed; a Referral is never changed afterwards
//    (unique per customer), and a customer who already paid is never attributed;
//  - the affiliate must be approved; an unknown, pending or suspended code is ignored (sign-up never fails for it);
//  - self-referral (the affiliate's own account, the same email, a computer the affiliate used) is stored as a
//    blocked Referral with a flag, so it is visible and never earns; the same company email domain is flagged and
//    its commissions wait for the admin (the cron does not approve while a flag is open).
const { hmacHex } = require('../crypto/derive');
const { addEvent } = require('../customers/sync');
const { emailDomain } = require('../customers/emailAddress');
const { getSettings } = require('../settings');
const { parseRef, isFreeMail, day } = require('./core');

const CLICKS_PER_IP_PER_10_MIN = 20;

const uaHash = (ua) => (ua ? hmacHex('aff-ua-v1', String(ua).slice(0, 300)) : null);
const cleanText = (v, max) => {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};

async function findByCode(db, tenantId, code, { approvedOnly = true } = {}) {
  if (!code) return null;
  const a = await db.affiliateAccount.findUnique({ where: { tenantId_code: { tenantId, code } } });
  if (!a) return null;
  return approvedOnly && a.status !== 'approved' ? null : a;
}

// -> { ok: true, clickId } | { ok: false, error: 'unknown_code' }
async function recordClick(db, tenantId, { code, page, referrer, ipHash = null, ua = null, now = Date.now() }) {
  const parsed = parseRef(String(code || ''));
  const aff = parsed ? await findByCode(db, tenantId, parsed.code) : null;
  if (!aff) return { ok: false, error: 'unknown_code' };
  if (ipHash) {
    const recent = await db.affiliateClick.findMany({
      where: { tenantId, affiliateId: aff.id, ipHash, createdAt: { gte: new Date(now - 10 * 60000) } }, orderBy: { createdAt: 'desc' }, take: CLICKS_PER_IP_PER_10_MIN
    });
    // A burst from one network is one visitor reloading: keep counting the first clicks, answer with the latest after that.
    if (recent.length >= CLICKS_PER_IP_PER_10_MIN) return { ok: true, clickId: recent[0].id, affiliateId: aff.id };
  }
  const row = await db.affiliateClick.create({
    data: { tenantId, affiliateId: aff.id, page: cleanText(page, 300), referrer: cleanText(referrer, 300), ipHash, uaHash: uaHash(ua), createdAt: new Date(now) }
  });
  return { ok: true, clickId: row.id, affiliateId: aff.id };
}

async function recordDownload(db, tenantId, { code, clickId, ipHash = null, now = Date.now() }) {
  const parsed = parseRef(String(code || ''));
  const aff = parsed ? await findByCode(db, tenantId, parsed.code) : null;
  if (!aff) return { ok: false, error: 'unknown_code' };
  let click = null;
  if (typeof clickId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(clickId)) {
    click = await db.affiliateClick.findUnique({ where: { id: clickId } });
    if (click && (click.tenantId !== tenantId || click.affiliateId !== aff.id)) click = null;
  }
  await db.affiliateDownload.create({ data: { tenantId, affiliateId: aff.id, clickId: click ? click.id : null, ipHash, createdAt: new Date(now) } });
  return { ok: true };
}

async function addFlag(db, tenantId, f) {
  return db.affiliateFlag.create({ data: { tenantId, affiliateId: f.affiliateId || null, referralId: f.referralId || null, customerId: f.customerId || null, type: f.type, severity: f.severity || 'medium', detail: f.detail || null } });
}

// The reason this sign-in is the affiliate's own, or null. `install` is the install row as it was BEFORE the sign-in
// linked it to the new customer (its customerId is the previous owner).
async function selfReason(db, tenantId, aff, customer, install) {
  if (aff.customerId === customer.id) return 'self_customer';
  const owner = await db.customer.findUnique({ where: { id: aff.customerId } });
  if (owner && owner.emailKey === customer.emailKey) return 'self_email';
  if (install) {
    if (install.customerId && install.customerId === aff.customerId) return 'self_machine';
    const mine = await db.install.findMany({ where: { tenantId, customerId: aff.customerId } });
    for (const i of mine) {
      if (i.id === install.id || i.machineId === install.machineId || (i.machineHash && install.machineHash && i.machineHash === install.machineHash)) return 'self_machine';
    }
  }
  return null;
}

// -> { attributed: boolean, reason?, referral? }. Never throws for a bad ref: the caller's sign-up goes on.
async function attributeNewCustomer(db, tenant, customer, { ref, source = 'web', install = null, now = Date.now(), settings = null } = {}) {
  try {
    const s = settings || await getSettings(db, tenant.id);
    if (!s.affiliate.enabled) return { attributed: false, reason: 'disabled' };
    const parsed = parseRef(ref);
    if (!parsed || !customer || !customer.id) return { attributed: false, reason: 'no_ref' };
    if (await db.referral.findUnique({ where: { tenantId_customerId: { tenantId: tenant.id, customerId: customer.id } } })) return { attributed: false, reason: 'already' };
    if ((customer.totalPaidCents || 0) > 0 || customer.paidSince) return { attributed: false, reason: 'had_paid' };
    const aff = await findByCode(db, tenant.id, parsed.code);
    if (!aff) return { attributed: false, reason: 'unknown_code' };

    let clickId = null;
    if (parsed.clickId) {
      const click = await db.affiliateClick.findUnique({ where: { id: parsed.clickId } });
      if (click && click.tenantId === tenant.id && click.affiliateId === aff.id) {
        if (new Date(click.createdAt).getTime() < now - day(s.affiliate.cookieDays)) return { attributed: false, reason: 'expired' };
        clickId = click.id;
      }
    }
    const blockReason = await selfReason(db, tenant.id, aff, customer, install);
    let referral;
    try {
      referral = await db.referral.create({
        data: {
          tenantId: tenant.id, affiliateId: aff.id, customerId: customer.id, clickId, source,
          status: blockReason ? 'blocked' : 'active', blockReason, installId: install ? install.id : null, attributedAt: new Date(now)
        }
      });
    } catch (e) {
      if (e && e.code === 'P2002') return { attributed: false, reason: 'already' };
      throw e;
    }
    if (blockReason) {
      await addFlag(db, tenant.id, { affiliateId: aff.id, referralId: referral.id, customerId: customer.id, type: 'self_referral', severity: 'high', detail: { reason: blockReason, source } });
    } else {
      const owner = await db.customer.findUnique({ where: { id: aff.customerId } });
      const d = owner ? emailDomain(owner.email) : null;
      if (d && d === emailDomain(customer.email) && !isFreeMail(d)) {
        await addFlag(db, tenant.id, { affiliateId: aff.id, referralId: referral.id, customerId: customer.id, type: 'same_email_domain', severity: 'medium', detail: { domain: d } });
      }
    }
    await addEvent(db, tenant.id, customer.id, 'referred', { source, blocked: Boolean(blockReason) }, new Date(now)).catch(() => {});
    return { attributed: !blockReason, blocked: blockReason || undefined, referral };
  } catch (e) {
    console.warn('[affiliate] attribution skipped:', e && e.message);
    return { attributed: false, reason: 'error' };
  }
}

module.exports = { findByCode, recordClick, recordDownload, attributeNewCustomer, addFlag, selfReason, uaHash, CLICKS_PER_IP_PER_10_MIN };
