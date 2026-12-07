'use strict';
// Payouts. An approved commission is reserved by a payout (Commission.payoutId + one PayoutItem row), the admin
// pays it by hand (crypto transfer or Payoneer) and marks it paid with the transaction hash / reference, which
// moves every commission in it to paid. Two ways in: the admin batch (biweekly, all affiliates over the minimum)
// and an affiliate's own request (urgent or not, status requested). One open payout per affiliate at a time.
// The payout destination is sealed (src/crypto/secrets.js) and copied into the payout when it is made, so a later
// change of the affiliate's method never redirects money that is already queued. Changing the method holds
// payouts for 48 hours (a stolen session cannot cash out at once).
const { getSettings } = require('../settings');
const { stringifyCsv } = require('../util/csv');
const { sealDetails, openDetails, cleanDetails, maskDetails, METHODS, DAY } = require('./core');
const { balances } = require('./commissions');
const { KEYS, notify, usd } = require('./notify');

const METHOD_CHANGE_HOLD_MS = 48 * 3600000;
const OPEN = ['requested', 'queued'];

const dayKey = (now) => new Date(now).toISOString().slice(0, 10);

// Why this affiliate cannot be paid now, or null.
function payBlock(aff, now = Date.now()) {
  if (!aff || aff.status !== 'approved') return 'not_approved';
  if (!aff.payoutMethod || !aff.payoutSealed) return 'no_payout_method';
  if (aff.payoutChangedAt && now - new Date(aff.payoutChangedAt).getTime() < METHOD_CHANGE_HOLD_MS) return 'method_recently_changed';
  return null;
}

async function setPayoutMethod(db, tenant, aff, { type, details, now = Date.now() }) {
  const settings = await getSettings(db, tenant.id);
  if (!settings.affiliate.payoutMethods.includes(type) || !METHODS.includes(type)) return { error: 'invalid_type' };
  const c = cleanDetails(type, details);
  if (c.error) return { error: 'invalid_details', message: c.error };
  const updated = await db.affiliateAccount.update({
    where: { id: aff.id },
    data: { payoutMethod: type, payoutSealed: sealDetails(type, c.value), payoutMask: maskDetails(type, c.value), payoutChangedAt: new Date(now) }
  });
  return { affiliate: updated };
}

// Reserves the affiliate's free approved commissions in one payout. -> { payout } | { skipped }
async function reserve(db, tenant, aff, { status, batchKey = null, urgent = false, by, now = Date.now(), minCents }) {
  const block = payBlock(aff, now);
  if (block) return { skipped: block };
  const open = await db.payout.findFirst({ where: { tenantId: tenant.id, affiliateId: aff.id, status: { in: OPEN } } });
  if (open) return { skipped: 'open_payout' };
  const free = await db.commission.findMany({ where: { tenantId: tenant.id, affiliateId: aff.id, state: 'approved', payoutId: null }, orderBy: { createdAt: 'asc' } });
  const total = free.reduce((s, c) => s + c.amountCents, 0);
  if (free.length === 0 || total < minCents) return { skipped: 'below_minimum', availableCents: total };
  return db.$transaction(async (tx) => {
    const payout = await tx.payout.create({
      data: {
        tenantId: tenant.id, affiliateId: aff.id, batchKey, status, method: aff.payoutMethod, destinationSealed: aff.payoutSealed,
        destinationMask: aff.payoutMask || '****', amountCents: total, currency: 'USD', urgent, requestedAt: status === 'requested' ? new Date(now) : null, createdBy: by
      }
    });
    for (const c of free) {
      // Only the commission that is still free: a concurrent run reserves each one once.
      const won = await tx.commission.updateMany({ where: { id: c.id, state: 'approved', payoutId: null }, data: { payoutId: payout.id } });
      if (won.count !== 1) throw Object.assign(new Error('commission_taken'), { code: 'commission_taken' });
      await tx.payoutItem.create({ data: { tenantId: tenant.id, payoutId: payout.id, commissionId: c.id, amountCents: c.amountCents } });
    }
    return { payout };
  });
}

// POST /v1/account/affiliate/payout-request
async function requestPayout(db, tenant, aff, { urgent = false, now = Date.now() } = {}) {
  const settings = await getSettings(db, tenant.id);
  const r = await reserve(db, tenant, aff, { status: 'requested', urgent: urgent === true, by: 'affiliate', now, minCents: settings.affiliate.minPayoutCents });
  return r;
}

// Admin: one batch run. dryRun lists what would be created. -> { batchKey, created: [...], skipped: [...] }
async function createBatch(db, tenant, { by, now = Date.now(), dryRun = false } = {}) {
  const settings = await getSettings(db, tenant.id);
  const batchKey = dayKey(now);
  const affs = await db.affiliateAccount.findMany({ where: { tenantId: tenant.id, status: 'approved' }, orderBy: { createdAt: 'asc' } });
  const created = []; const skipped = [];
  for (const aff of affs) {
    const bal = await balances(db, tenant.id, aff.id);
    if (bal.approvedCents <= 0) continue;
    if (dryRun) {
      const block = payBlock(aff, now);
      const open = await db.payout.findFirst({ where: { tenantId: tenant.id, affiliateId: aff.id, status: { in: OPEN } } });
      const why = block || (open ? 'open_payout' : (bal.approvedCents < settings.affiliate.minPayoutCents ? 'below_minimum' : null));
      if (why) skipped.push({ affiliateId: aff.id, code: aff.code, reason: why, availableCents: bal.approvedCents });
      else created.push({ affiliateId: aff.id, code: aff.code, method: aff.payoutMethod, amountCents: bal.approvedCents });
      continue;
    }
    try {
      const r = await reserve(db, tenant, aff, { status: 'queued', batchKey, by, now, minCents: settings.affiliate.minPayoutCents });
      if (r.payout) created.push({ payoutId: r.payout.id, affiliateId: aff.id, code: aff.code, method: r.payout.method, amountCents: r.payout.amountCents });
      else skipped.push({ affiliateId: aff.id, code: aff.code, reason: r.skipped, availableCents: r.availableCents != null ? r.availableCents : bal.approvedCents });
    } catch (e) {
      skipped.push({ affiliateId: aff.id, code: aff.code, reason: e && e.code === 'commission_taken' ? 'changed_meanwhile' : 'error' });
    }
  }
  return { batchKey, dryRun, created, skipped, totalCents: created.reduce((s, x) => s + x.amountCents, 0) };
}

// Admin: the money was sent. reference = transaction hash / Payoneer payment id. -> { payout } | { error }
async function markPaid(db, tenant, payout, { reference, by, note = null, now = Date.now() }) {
  const ref = typeof reference === 'string' ? reference.trim() : '';
  if (ref.length < 3 || ref.length > 200 || /[\u0000-\u001f\u007f]/.test(ref)) return { error: 'invalid_reference' };
  if (!OPEN.includes(payout.status)) return { error: 'not_open' };
  const at = new Date(now);
  const result = await db.$transaction(async (tx) => {
    const won = await tx.payout.updateMany({ where: { id: payout.id, status: { in: OPEN } }, data: { status: 'paid', paidAt: at, reference: ref, approvedBy: by, ...(note ? { note: String(note).slice(0, 2000) } : {}) } });
    if (won.count !== 1) return { error: 'not_open' };
    const items = await tx.payoutItem.findMany({ where: { payoutId: payout.id } });
    for (const it of items) await tx.commission.updateMany({ where: { id: it.commissionId, state: 'approved' }, data: { state: 'paid' } });
    return { ok: true };
  });
  if (result.error) return result;
  const fresh = await db.payout.findUnique({ where: { id: payout.id } });
  const aff = await db.affiliateAccount.findUnique({ where: { id: payout.affiliateId } });
  if (aff) await notify(db, tenant.id, KEYS.payout, aff, `aff-payout:${payout.id}`, { amount: usd(payout.amountCents), reference: ref, method: payout.method });
  return { payout: fresh };
}

// Admin or the affiliate (own, still requested): releases the reserved commissions.
async function cancelPayout(db, payout, { by, reason = null, now = Date.now() }) {
  if (!OPEN.includes(payout.status)) return { error: 'not_open' };
  return db.$transaction(async (tx) => {
    const won = await tx.payout.updateMany({ where: { id: payout.id, status: { in: OPEN } }, data: { status: 'cancelled', note: [payout.note, `Cancelled by ${by}${reason ? `: ${reason}` : ''}`].filter(Boolean).join('\n').slice(0, 2000) } });
    if (won.count !== 1) return { error: 'not_open' };
    const items = await tx.payoutItem.findMany({ where: { payoutId: payout.id } });
    for (const it of items) await tx.commission.updateMany({ where: { id: it.commissionId, payoutId: payout.id }, data: { payoutId: null } });
    await tx.payoutItem.deleteMany({ where: { payoutId: payout.id } });
    return { ok: true };
  });
}

// The destination in clear, for the admin who sends the money (the caller audits it).
function destinationOf(payout) {
  const d = openDetails(payout.destinationSealed);
  return d ? { type: d.type, value: d.value } : null;
}

// The publicly shaped payout (masked, never the sealed blob).
function publicPayout(p) {
  return {
    id: p.id, status: p.status, method: p.method, destination: p.destinationMask, amountCents: p.amountCents, feeCents: p.feeCents, currency: p.currency,
    urgent: p.urgent, batchKey: p.batchKey, requestedAt: p.requestedAt || null, paidAt: p.paidAt || null, reference: p.reference || null, createdAt: p.createdAt
  };
}

// The batch file the owner pays from: one row per payout with the real destination (admin export, audited).
function batchCsv(rows) {
  const head = ['payoutId', 'status', 'affiliateCode', 'method', 'destination', 'amountUSD', 'urgent', 'batchKey', 'reference'];
  const lines = rows.map((r) => [r.payout.id, r.payout.status, r.code, r.payout.method, r.destination || '', (r.payout.amountCents / 100).toFixed(2), r.payout.urgent ? 'yes' : 'no', r.payout.batchKey || '', r.payout.reference || '']);
  return stringifyCsv([head, ...lines]);
}

module.exports = { METHOD_CHANGE_HOLD_MS, OPEN, payBlock, setPayoutMethod, reserve, requestPayout, createBatch, markPaid, cancelPayout, destinationOf, publicPayout, batchCsv, DAY };
