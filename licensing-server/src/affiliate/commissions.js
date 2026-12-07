'use strict';
// The commission engine. Integer cents only, idempotent per source (Commission.sourceKey is unique per tenant),
// every state change records who and when.
//
//   pending   created from a recorded paid payment of a referred customer; holds until approveAt (paidAt + holdDays)
//   approved  the cron (or an admin) released it; it can now go into a payout
//   paid      it was in a payout that was marked paid
//   reversed  the payment was refunded or charged back before it was paid out, or an admin reversed it
// A commission that was already paid out is not changed: a negative `adjustment` commission (approved) takes the
// amount back from the affiliate's next payout.
//
// Hooks (all best effort for the caller, never throw into a payment step; the cron reconcile is the safety net):
//   onPaymentPaid      licensing.claimPendingPayment (every gateway), admin manual payments
//   onRenewalPaid      Stripe invoice.paid and Safepay subscription renewals (they are not Payment rows)
//   onPaymentRefunded  licensing.revokeForRefund (gateway refunds and disputes), admin manual refunds
// No commission on trials or the Free plan (no payment, or a free-tier plan), on the Microsoft Store (decision D9
// is open), on a payment in a currency other than USD (flagged for the admin), or for a blocked/self referral.
const { getSettings } = require('../settings');
const { parseEmail } = require('../customers/emailAddress');
const { rateOf, percentOf, day, DAY } = require('./core');
const { addFlag } = require('./attribution');
const { KEYS, notify, usd } = require('./notify');

const SOURCE_NOTE_TAG = '[source-licence]';
const NO_COMMISSION_PROVIDERS = new Set(['microsoft_store']);

// The partial Prisma doubles of a few older tests have no affiliate tables: nothing to do there.
const hasTables = (db) => Boolean(db && db.referral && db.commission);
const isP2002 = (e) => Boolean(e && e.code === 'P2002');

async function customerOfPayment(db, tenantId, payment) {
  if (payment.customerId) return db.customer.findUnique({ where: { id: payment.customerId } });
  const parsed = parseEmail(payment.account);
  return parsed ? db.customer.findUnique({ where: { tenantId_emailKey: { tenantId, emailKey: parsed.emailKey } } }) : null;
}

function isSourceLicence(payment, settings) {
  return Boolean(payment && ((payment.plan && settings.affiliate.sourceLicencePlanKeys.includes(payment.plan)) || String(payment.note || '').includes(SOURCE_NOTE_TAG)));
}

// Creates the commission of one money event. -> { commission } | { existing } | { skipped: reason }
async function createCommission(db, tenant, settings, ev) {
  const tenantId = tenant.id;
  const prior = await db.commission.findUnique({ where: { tenantId_sourceKey: { tenantId, sourceKey: ev.sourceKey } } });
  if (prior) return { existing: prior };
  if (!settings.affiliate.enabled) return { skipped: 'disabled' };
  if (!Number.isInteger(ev.amountCents) || ev.amountCents <= 0) return { skipped: 'no_amount' };
  const customer = ev.customer || (ev.customerId ? await db.customer.findUnique({ where: { id: ev.customerId } }) : null);
  if (!customer || customer.tenantId !== tenantId) return { skipped: 'no_customer' };
  const referral = await db.referral.findUnique({ where: { tenantId_customerId: { tenantId, customerId: customer.id } } });
  if (!referral) return { skipped: 'no_referral' };
  if (referral.status !== 'active') return { skipped: 'referral_blocked' };
  const aff = await db.affiliateAccount.findUnique({ where: { id: referral.affiliateId } });
  if (!aff || aff.tenantId !== tenantId || aff.status !== 'approved') return { skipped: 'affiliate_not_approved' };
  if (aff.customerId === customer.id) return { skipped: 'self' };
  const currency = String(ev.currency || 'USD').toUpperCase();
  if (currency !== 'USD') {
    const open = await db.affiliateFlag.findMany({ where: { tenantId, affiliateId: aff.id, type: 'non_usd_payment', status: 'open' } });
    if (!open.some((f) => f.detail && f.detail.sourceKey === ev.sourceKey)) {
      await addFlag(db, tenantId, { affiliateId: aff.id, referralId: referral.id, customerId: customer.id, type: 'non_usd_payment', severity: 'low', detail: { sourceKey: ev.sourceKey, amountCents: ev.amountCents, currency } });
    }
    return { skipped: 'non_usd' };
  }
  const flat = ev.flat === true;
  const rateBps = flat ? null : rateOf(aff, settings);
  const amountCents = flat ? settings.affiliate.sourceLicenceFlatCents : percentOf(ev.amountCents, rateBps);
  if (amountCents <= 0) return { skipped: 'zero' };
  const paidAt = ev.paidAt ? new Date(ev.paidAt) : new Date(ev.now || Date.now());
  const first = (await db.commission.count({ where: { tenantId, referralId: referral.id } })) === 0;
  let commission;
  try {
    commission = await db.commission.create({
      data: {
        tenantId, affiliateId: aff.id, referralId: referral.id, customerId: customer.id, kind: flat ? 'source_licence' : 'percent',
        sourceKey: ev.sourceKey, paymentId: ev.paymentId || null, baseCents: flat ? 0 : ev.amountCents, rateBps, amountCents, currency: 'USD',
        state: 'pending', paidAt, approveAt: new Date(paidAt.getTime() + day(settings.affiliate.holdDays)), createdBy: 'system'
      }
    });
  } catch (e) {
    if (isP2002(e)) return { existing: await db.commission.findUnique({ where: { tenantId_sourceKey: { tenantId, sourceKey: ev.sourceKey } } }) };
    throw e;
  }
  // Queued only (send: false): this runs inside the payment's own transaction, and the cron sends the outbox.
  if (first) await notify(db, tenantId, KEYS.referral, aff, `aff-referral:${referral.id}`, { amount: usd(amountCents) }, { send: false });
  return { commission };
}

// Called after a Payment became paid. `payment` is the row (or { ...row, status: 'paid', paidAt }).
async function onPaymentPaid(db, tenant, payment, { now = Date.now(), settings = null } = {}) {
  if (!hasTables(db)) return { skipped: 'no_affiliate_tables' };
  try {
    if (!payment || payment.status !== 'paid' || !payment.id) return { skipped: 'not_paid' };
    if (NO_COMMISSION_PROVIDERS.has(payment.provider) || payment.method === 'store') return { skipped: 'store' };
    const s = settings || await getSettings(db, tenant.id);
    if (!s.affiliate.enabled || !(payment.amount > 0)) return { skipped: 'no_amount' };
    if (payment.plan) {
      const plan = await db.plan.findUnique({ where: { tenantId_key: { tenantId: tenant.id, key: payment.plan } } });
      if (plan && plan.tier === 'free') return { skipped: 'free_plan' };
    }
    const customer = await customerOfPayment(db, tenant.id, payment);
    if (!customer) return { skipped: 'no_customer' };
    return await createCommission(db, tenant, s, {
      customer, sourceKey: `payment:${payment.id}`, paymentId: payment.id, amountCents: payment.amount, currency: payment.currency,
      paidAt: payment.paidAt || new Date(now), flat: isSourceLicence(payment, s), now
    });
  } catch (e) {
    console.error('[affiliate] commission for payment', payment && payment.id, 'failed:', e && e.stack ? e.stack : e);
    return { error: true };
  }
}

// A subscription renewal that is not a Payment row. provider: 'stripe' | 'safepay'; eventId = the invoice id or
// the provider event id (the idempotency key); the customer is found through the subscription's licence.
async function onRenewalPaid(db, tenant, { provider, eventId, subscriptionId, amountCents, currency = 'USD', paidAt = null, now = Date.now() }) {
  if (!hasTables(db)) return { skipped: 'no_affiliate_tables' };
  try {
    if (!eventId || !subscriptionId) return { skipped: 'no_id' };
    const lic = await db.license.findFirst({ where: { tenantId: tenant.id, providerRef: String(subscriptionId) }, orderBy: { updatedAt: 'desc' } });
    if (!lic || lic.complimentary) return { skipped: 'no_licence' };
    let customerId = lic.customerId || null;
    if (!customerId && lic.installId) {
      const inst = await db.install.findUnique({ where: { id: lic.installId } });
      customerId = inst ? inst.customerId : null;
    }
    let customer = customerId ? await db.customer.findUnique({ where: { id: customerId } }) : null;
    if (!customer && lic.account) {
      const parsed = parseEmail(lic.account);
      customer = parsed ? await db.customer.findUnique({ where: { tenantId_emailKey: { tenantId: tenant.id, emailKey: parsed.emailKey } } }) : null;
    }
    if (!customer) return { skipped: 'no_customer' };
    const s = await getSettings(db, tenant.id);
    return await createCommission(db, tenant, s, { customer, sourceKey: `${provider}-invoice:${eventId}`, amountCents, currency, paidAt: paidAt || new Date(now), now });
  } catch (e) {
    console.error('[affiliate] renewal commission failed:', e && e.stack ? e.stack : e);
    return { error: true };
  }
}

// ---- reversal ------------------------------------------------------------------------------------------------------

// Moves one commission to reversed (or takes a paid one back with a negative adjustment). -> { state, adjustment? }
async function reverseCommission(db, c, { reason, by = 'system', now = Date.now() } = {}) {
  if (!c) return { state: null };
  const at = new Date(now);
  const why = String(reason || 'reversed').slice(0, 300);
  if (c.state === 'reversed') return { state: 'reversed', already: true };
  if (c.state === 'paid') {
    if (c.reversedAt || c.kind === 'adjustment') return { state: 'paid', already: true };
    let adjustment;
    try {
      adjustment = await db.commission.create({
        data: {
          tenantId: c.tenantId, affiliateId: c.affiliateId, referralId: c.referralId, customerId: c.customerId, kind: 'adjustment', sourceKey: `reversal:${c.id}`,
          paymentId: c.paymentId, amountCents: -Math.abs(c.amountCents), currency: c.currency, state: 'approved', adjustsId: c.id, approvedAt: at, approvedBy: by,
          note: `Takes back commission ${c.id}: ${why}`.slice(0, 1000), createdBy: by
        }
      });
    } catch (e) {
      if (!isP2002(e)) throw e;
      adjustment = await db.commission.findUnique({ where: { tenantId_sourceKey: { tenantId: c.tenantId, sourceKey: `reversal:${c.id}` } } });
    }
    await db.commission.update({ where: { id: c.id }, data: { reversedAt: at, reversedBy: by, reverseReason: why } });
    return { state: 'paid', adjustment };
  }
  // pending, or approved and possibly reserved in an unpaid payout
  if (c.payoutId) {
    const payout = await db.payout.findUnique({ where: { id: c.payoutId } });
    if (payout && payout.status === 'paid') return { state: c.state, blocked: 'payout_paid' };
    if (payout && (payout.status === 'queued' || payout.status === 'requested')) {
      await db.payoutItem.deleteMany({ where: { payoutId: payout.id, commissionId: c.id } });
      const left = payout.amountCents - c.amountCents;
      await db.payout.update({ where: { id: payout.id }, data: left > 0 ? { amountCents: left } : { amountCents: 0, status: 'cancelled', note: [payout.note, 'Cancelled: its commissions were reversed.'].filter(Boolean).join('\n').slice(0, 2000) } });
      if (left <= 0) {
        const rest = await db.payoutItem.findMany({ where: { payoutId: payout.id } });
        for (const it of rest) await db.commission.updateMany({ where: { id: it.commissionId }, data: { payoutId: null } });
        await db.payoutItem.deleteMany({ where: { payoutId: payout.id } });
      }
    }
  }
  const won = await db.commission.updateMany({
    where: { id: c.id, state: { in: ['pending', 'approved'] } },
    data: { state: 'reversed', reversedAt: at, reversedBy: by, reverseReason: why, payoutId: null }
  });
  return { state: won.count === 1 ? 'reversed' : c.state };
}

// A payment went back to refunded (or was charged back): reverse what it earned.
async function onPaymentRefunded(db, tenantId, payment, { reason = 'payment refunded', by = 'system', now = Date.now() } = {}) {
  if (!hasTables(db)) return { reversed: 0 };
  try {
    if (!payment || !payment.id) return { reversed: 0 };
    const rows = await db.commission.findMany({ where: { tenantId, paymentId: payment.id } });
    let n = 0;
    for (const c of rows.filter((x) => x.kind !== 'adjustment')) {
      const r = await reverseCommission(db, c, { reason, by, now });
      if (r.state === 'reversed' || r.adjustment) n += 1;
    }
    return { reversed: n };
  } catch (e) {
    console.error('[affiliate] reversal for payment', payment && payment.id, 'failed:', e && e.stack ? e.stack : e);
    return { error: true };
  }
}

async function reverseBySourceKey(db, tenantId, sourceKey, opts) {
  if (!hasTables(db)) return { state: null };
  try {
    const c = await db.commission.findUnique({ where: { tenantId_sourceKey: { tenantId, sourceKey } } });
    return c ? await reverseCommission(db, c, opts) : { state: null };
  } catch (e) {
    console.error('[affiliate] reversal of', sourceKey, 'failed:', e && e.stack ? e.stack : e);
    return { error: true };
  }
}

// ---- approval ------------------------------------------------------------------------------------------------------

function openFlagFor(flags, c) {
  return flags.some((f) => (f.referralId && f.referralId === c.referralId) || (f.affiliateId === c.affiliateId && (f.type === 'refund_pattern' || f.type === 'manual') && !f.referralId));
}

async function approveOne(db, c, { by, now = Date.now(), email = true }) {
  const won = await db.commission.updateMany({ where: { id: c.id, state: 'pending' }, data: { state: 'approved', approvedAt: new Date(now), approvedBy: by } });
  if (won.count !== 1) return false;
  if (email) {
    const aff = await db.affiliateAccount.findUnique({ where: { id: c.affiliateId } });
    if (aff) await notify(db, c.tenantId, KEYS.commission, aff, `aff-commission:${c.id}`, { amount: usd(c.amountCents) });
  }
  return true;
}

// The cron step: approve what finished its hold. -> { approved, reversed, held }
async function approveDue(db, tenant, { now = Date.now() } = {}) {
  const out = { approved: 0, reversed: 0, held: 0 };
  const due = await db.commission.findMany({ where: { tenantId: tenant.id, state: 'pending', approveAt: { lte: new Date(now) } }, orderBy: { approveAt: 'asc' }, take: 500 });
  const affs = new Map();
  const flags = due.length ? await db.affiliateFlag.findMany({ where: { tenantId: tenant.id, status: 'open' } }) : [];
  for (const c of due) {
    if (c.paymentId) {
      const p = await db.payment.findUnique({ where: { id: c.paymentId } });
      if (p && p.status !== 'paid') { await reverseCommission(db, c, { reason: `payment ${p.status}`, by: 'system', now }); out.reversed += 1; continue; }
    }
    if (!affs.has(c.affiliateId)) affs.set(c.affiliateId, await db.affiliateAccount.findUnique({ where: { id: c.affiliateId } }));
    const aff = affs.get(c.affiliateId);
    const referral = c.referralId ? await db.referral.findUnique({ where: { id: c.referralId } }) : null;
    if (!aff || aff.status !== 'approved' || (referral && referral.status !== 'active') || openFlagFor(flags, c)) { out.held += 1; continue; }
    if (await approveOne(db, c, { by: 'system', now })) out.approved += 1;
  }
  return out;
}

// The safety net: paid payments (last `days` days) of referred customers that have no commission yet.
async function reconcile(db, tenant, { now = Date.now(), days = 45 } = {}) {
  const settings = await getSettings(db, tenant.id);
  if (!settings.affiliate.enabled) return { created: 0, scanned: 0 };
  const refs = await db.referral.findMany({ where: { tenantId: tenant.id, status: 'active' } });
  if (!refs.length) return { created: 0, scanned: 0 };
  const customerIds = refs.map((r) => r.customerId);
  const payments = await db.payment.findMany({ where: { tenantId: tenant.id, status: 'paid', customerId: { in: customerIds }, paidAt: { gte: new Date(now - days * DAY) } }, take: 2000 });
  let created = 0;
  for (const p of payments) {
    const r = await onPaymentPaid(db, tenant, p, { now, settings });
    if (r.commission) created += 1;
  }
  return { created, scanned: payments.length };
}

// ---- admin actions -------------------------------------------------------------------------------------------------

// A manual commission line (bonus, correction, a source-licence sale not recorded as a payment). amountCents may be
// negative (a correction). Approved at once when approveNow, else pending until approveAt.
async function addManual(db, tenant, aff, { amountCents, note, by, kind = 'adjustment', approveNow = true, referralId = null, now = Date.now() }) {
  const sourceKey = `manual:${aff.id}:${now}:${Math.random().toString(36).slice(2, 8)}`;
  const row = await db.commission.create({
    data: {
      tenantId: tenant.id, affiliateId: aff.id, referralId, kind, sourceKey, amountCents, currency: 'USD', state: approveNow ? 'approved' : 'pending',
      approveAt: approveNow ? null : new Date(now), approvedAt: approveNow ? new Date(now) : null, approvedBy: approveNow ? by : null, note: String(note || '').slice(0, 1000), createdBy: by
    }
  });
  return row;
}

// ---- reading -------------------------------------------------------------------------------------------------------

// { pendingCents, approvedCents (free to pay out), inPayoutCents (reserved in an unpaid payout), paidCents, ... }
async function balances(db, tenantId, affiliateId) {
  const rows = await db.commission.findMany({ where: { tenantId, affiliateId } });
  const b = { pendingCents: 0, approvedCents: 0, inPayoutCents: 0, paidCents: 0 };
  for (const c of rows) {
    if (c.state === 'pending') b.pendingCents += c.amountCents;
    else if (c.state === 'approved') { if (c.payoutId) b.inPayoutCents += c.amountCents; else b.approvedCents += c.amountCents; }
    else if (c.state === 'paid') b.paidCents += c.amountCents;
  }
  return b;
}

module.exports = {
  SOURCE_NOTE_TAG, isSourceLicence, createCommission, onPaymentPaid, onRenewalPaid, reverseCommission, onPaymentRefunded, reverseBySourceKey,
  approveOne, approveDue, reconcile, addManual, balances, customerOfPayment
};
