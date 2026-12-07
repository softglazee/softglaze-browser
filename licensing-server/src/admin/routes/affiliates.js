'use strict';
// /v1/admin/affiliates: the affiliate program (docs/AFFILIATE-API.md). Every change is audited. Money is integer cents
// (fields end in Cents). The admin key scope is the role check (src/admin/auth.js): only keys with scope "admin".
//   GET    /overview                       counts and money by state
//   GET    /                               ?status=pending,approved&q=<code or email>&page&pageSize
//   GET    /:id                            one affiliate: application, balances, stats, payout method (masked), open flags
//   POST   /:id/approve {rateBps?, note?} | /reject {reason} | /suspend {reason} | /reinstate
//   PATCH  /:id {code?, rateBps? (null = default), adminNote?, force?}   the code can be edited once; force: true edits it again
//   GET    /referrals ?affiliateId&status&page      POST /referrals/:id/block {reason} | /unblock
//   GET    /commissions ?affiliateId&state&kind&from&to&page
//   POST   /commissions/:id/approve | /reverse {reason}        POST /commissions/adjust {affiliateId, amountCents, note, kind?, approveNow?}
//   GET    /payouts ?status&affiliateId&batchKey&page   POST /payouts/batch {dryRun?}   GET /payouts/export.csv?status&batchKey (real destinations)
//   GET    /payouts/:id   GET /payouts/:id/destination (audited)   POST /payouts/:id/mark-paid {reference, note?} | /cancel {reason?}
//   GET    /flags ?status=open&type&page   POST /flags/:id/resolve {status: dismissed|actioned, note?}   POST /flags {affiliateId, type?, note}
//   GET    /exports/affiliates.csv | referrals.csv | commissions.csv | payouts.csv
const express = require('express');
const prisma = require('../../db');
const asyncHandler = require('../../middleware/asyncHandler');
const { fail, invalid, notFound, own, pageParams, dateRange, csvList } = require('../http');
const { audit } = require('../audit');
const { getSettings } = require('../../settings');
const { stringifyCsv } = require('../../util/csv');
const core = require('../../affiliate/core');
const commissions = require('../../affiliate/commissions');
const payouts = require('../../affiliate/payouts');
const { KEYS, notify } = require('../../affiliate/notify');
const { addFlag } = require('../../affiliate/attribution');
const account = require('../../affiliate/account');

const router = express.Router();
const actorOf = (req) => (req.admin && req.admin.actor) || 'admin';

function pageOf(q) { return pageParams(q); }

async function affiliateView(aff, { detail = false } = {}) {
  const customer = await prisma.customer.findUnique({ where: { id: aff.customerId } });
  const base = {
    id: aff.id, code: aff.code, status: aff.status, customerId: aff.customerId, email: customer ? customer.email : null, name: aff.displayName || (customer && customer.name) || null,
    website: aff.website, rateBps: aff.rateBps, codeEdits: aff.codeEdits, payoutMethod: aff.payoutMethod ? { type: aff.payoutMethod, masked: aff.payoutMask, changedAt: aff.payoutChangedAt } : null,
    appliedAt: aff.appliedAt, decidedAt: aff.decidedAt, decidedBy: aff.decidedBy, decisionNote: aff.decisionNote, suspendedAt: aff.suspendedAt, createdAt: aff.createdAt
  };
  if (!detail) return base;
  const settings = await getSettings(prisma, aff.tenantId);
  const b = await commissions.balances(prisma, aff.tenantId, aff.id);
  const flags = await prisma.affiliateFlag.findMany({ where: { tenantId: aff.tenantId, affiliateId: aff.id, status: 'open' } });
  return {
    ...base, channels: aff.channels || [], audience: aff.audience, howPromote: aff.howPromote, termsAcceptedAt: aff.termsAcceptedAt, adminNote: aff.adminNote,
    effectiveRateBps: core.rateOf(aff, settings), balances: b, openFlags: flags.length,
    stats: {
      clicks: await prisma.affiliateClick.count({ where: { tenantId: aff.tenantId, affiliateId: aff.id } }),
      downloads: await prisma.affiliateDownload.count({ where: { tenantId: aff.tenantId, affiliateId: aff.id } }),
      referrals: await prisma.referral.count({ where: { tenantId: aff.tenantId, affiliateId: aff.id } })
    }
  };
}

// ---- overview ------------------------------------------------------------------------------------------------------
router.get('/overview', asyncHandler(async (req, res) => {
  const tenantId = req.tenant.id;
  const [affs, comms, pays, flags, refs] = await Promise.all([
    prisma.affiliateAccount.findMany({ where: { tenantId } }), prisma.commission.findMany({ where: { tenantId } }),
    prisma.payout.findMany({ where: { tenantId } }), prisma.affiliateFlag.count({ where: { tenantId, status: 'open' } }), prisma.referral.count({ where: { tenantId } })
  ]);
  const by = (rows, key) => rows.reduce((m, r) => { m[r[key]] = (m[r[key]] || 0) + 1; return m; }, {});
  const sum = (rows, f) => rows.filter(f).reduce((s, c) => s + c.amountCents, 0);
  res.json({
    affiliates: by(affs, 'status'), referrals: refs, openFlags: flags,
    commissions: { pendingCents: sum(comms, (c) => c.state === 'pending'), approvedCents: sum(comms, (c) => c.state === 'approved'), paidCents: sum(comms, (c) => c.state === 'paid'), reversedCount: comms.filter((c) => c.state === 'reversed').length },
    payouts: { open: pays.filter((p) => payouts.OPEN.includes(p.status)).length, openCents: pays.filter((p) => payouts.OPEN.includes(p.status)).reduce((s, p) => s + p.amountCents, 0), paidCents: pays.filter((p) => p.status === 'paid').reduce((s, p) => s + p.amountCents, 0) },
    nextPayoutDate: account.nextPayoutDate()
  });
}));

// ---- lists ---------------------------------------------------------------------------------------------------------
router.get('/', asyncHandler(async (req, res) => {
  const q = req.query;
  const where = { tenantId: req.tenant.id };
  if (q.status) where.status = { in: csvList(q.status) };
  if (q.q) {
    const term = String(q.q).trim().toLowerCase();
    const cust = await prisma.customer.findMany({ where: { tenantId: req.tenant.id, email: { contains: term } }, take: 50 });
    where.OR = [{ code: { contains: term } }, { customerId: { in: cust.map((c) => c.id) } }];
  }
  const p = pageOf(q);
  const [total, rows] = await Promise.all([
    prisma.affiliateAccount.count({ where }),
    prisma.affiliateAccount.findMany({ where, orderBy: [{ appliedAt: 'desc' }, { id: 'desc' }], skip: p.skip, take: p.take })
  ]);
  res.json({ items: await Promise.all(rows.map((a) => affiliateView(a))), total, page: p.page, pageSize: p.pageSize });
}));

router.get('/referrals', asyncHandler(async (req, res) => {
  const q = req.query;
  const where = { tenantId: req.tenant.id };
  if (q.affiliateId) where.affiliateId = String(q.affiliateId);
  if (q.status) where.status = { in: csvList(q.status) };
  const p = pageOf(q);
  const [total, rows] = await Promise.all([
    prisma.referral.count({ where }),
    prisma.referral.findMany({ where, orderBy: [{ attributedAt: 'desc' }, { id: 'desc' }], skip: p.skip, take: p.take })
  ]);
  const items = [];
  for (const r of rows) {
    const c = await prisma.customer.findUnique({ where: { id: r.customerId } });
    const aff = await prisma.affiliateAccount.findUnique({ where: { id: r.affiliateId } });
    items.push({ ...r, customerEmail: c ? c.email : null, customerStatus: c ? c.status : null, customerTier: c ? c.tier : null, affiliateCode: aff ? aff.code : null });
  }
  res.json({ items, total, page: p.page, pageSize: p.pageSize });
}));

router.post('/referrals/:id/block', asyncHandler(async (req, res) => {
  const r = await own('referral', req, req.params.id);
  if (!r) return notFound(res, 'Referral');
  const reason = typeof (req.body || {}).reason === 'string' ? req.body.reason.trim() : '';
  if (reason.length < 3 || reason.length > 300) return invalid(res, { reason: 'say why (3-300 characters)' });
  await prisma.referral.update({ where: { id: r.id }, data: { status: 'blocked', blockReason: 'admin' } });
  const comms = (await prisma.commission.findMany({ where: { tenantId: r.tenantId, referralId: r.id } })).filter((c) => c.kind !== 'adjustment');
  let reversed = 0;
  for (const c of comms) { const x = await commissions.reverseCommission(prisma, c, { reason: `referral blocked: ${reason}`, by: actorOf(req) }); if (x.state === 'reversed' || x.adjustment) reversed += 1; }
  await audit(prisma, req, 'affiliate.referral_block', { targetType: 'referral', targetId: r.id, detail: { reason, reversed } });
  res.json({ ok: true, reversed });
}));

router.post('/referrals/:id/unblock', asyncHandler(async (req, res) => {
  const r = await own('referral', req, req.params.id);
  if (!r) return notFound(res, 'Referral');
  await prisma.referral.update({ where: { id: r.id }, data: { status: 'active', blockReason: null } });
  await audit(prisma, req, 'affiliate.referral_unblock', { targetType: 'referral', targetId: r.id });
  res.json({ ok: true });
}));

// ---- commissions ---------------------------------------------------------------------------------------------------
function commissionWhere(req) {
  const q = req.query;
  const where = { tenantId: req.tenant.id };
  if (q.affiliateId) where.affiliateId = String(q.affiliateId);
  if (q.state) where.state = { in: csvList(q.state) };
  if (q.kind) where.kind = { in: csvList(q.kind) };
  const r = dateRange(q, 'from', 'to');
  if (r.error) return { error: r.error };
  if (r.range) where.createdAt = r.range;
  return { where };
}

router.get('/commissions', asyncHandler(async (req, res) => {
  const w = commissionWhere(req);
  if (w.error) return invalid(res, { [w.error]: 'invalid_date' });
  const p = pageOf(req.query);
  const [total, items] = await Promise.all([
    prisma.commission.count({ where: w.where }),
    prisma.commission.findMany({ where: w.where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: p.skip, take: p.take })
  ]);
  res.json({ items, total, page: p.page, pageSize: p.pageSize });
}));

router.post('/commissions/adjust', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const errors = {};
  if (!Number.isInteger(b.amountCents) || b.amountCents === 0 || Math.abs(b.amountCents) > 100000000) errors.amountCents = 'a non-zero integer in cents (negative to take money back)';
  const note = typeof b.note === 'string' ? b.note.trim() : '';
  if (note.length < 3 || note.length > 1000) errors.note = 'say why (3-1000 characters)';
  const kind = b.kind === undefined ? 'adjustment' : b.kind;
  if (!['adjustment', 'source_licence'].includes(kind)) errors.kind = 'adjustment | source_licence';
  if (kind === 'source_licence' && Number.isInteger(b.amountCents) && b.amountCents < 0) errors.amountCents = 'a source licence commission is positive';
  const aff = await own('affiliateAccount', req, b.affiliateId);
  if (!aff) errors.affiliateId = 'unknown affiliate';
  if (Object.keys(errors).length) return invalid(res, errors);
  const row = await commissions.addManual(prisma, req.tenant, aff, { amountCents: b.amountCents, note, by: actorOf(req), kind, approveNow: b.approveNow !== false });
  await audit(prisma, req, 'affiliate.commission_adjust', { targetType: 'commission', targetId: row.id, detail: { affiliateId: aff.id, amountCents: b.amountCents, kind } });
  res.status(201).json({ commission: row });
}));

router.post('/commissions/:id/approve', asyncHandler(async (req, res) => {
  const c = await own('commission', req, req.params.id);
  if (!c) return notFound(res, 'Commission');
  if (c.state !== 'pending') return fail(res, 409, 'not_pending', 'Only a pending commission can be approved.');
  const ok = await commissions.approveOne(prisma, c, { by: actorOf(req) });
  if (!ok) return fail(res, 409, 'not_pending', 'Only a pending commission can be approved.');
  await audit(prisma, req, 'affiliate.commission_approve', { targetType: 'commission', targetId: c.id, detail: { amountCents: c.amountCents, early: c.approveAt ? new Date(c.approveAt).getTime() > Date.now() : false } });
  res.json({ commission: await prisma.commission.findUnique({ where: { id: c.id } }) });
}));

router.post('/commissions/:id/reverse', asyncHandler(async (req, res) => {
  const c = await own('commission', req, req.params.id);
  if (!c) return notFound(res, 'Commission');
  const reason = typeof (req.body || {}).reason === 'string' ? req.body.reason.trim() : '';
  if (reason.length < 3 || reason.length > 300) return invalid(res, { reason: 'say why (3-300 characters)' });
  const r = await commissions.reverseCommission(prisma, c, { reason, by: actorOf(req) });
  if (r.already) return fail(res, 409, 'already_reversed', 'This commission is already reversed.');
  if (r.blocked) return fail(res, 409, r.blocked, 'This commission is in a payout that was already paid. Take it back with an adjustment.');
  await audit(prisma, req, 'affiliate.commission_reverse', { targetType: 'commission', targetId: c.id, detail: { amountCents: c.amountCents, reason, adjustment: r.adjustment ? r.adjustment.id : null } });
  res.json({ commission: await prisma.commission.findUnique({ where: { id: c.id } }), adjustment: r.adjustment || null });
}));

// ---- payouts -------------------------------------------------------------------------------------------------------
function payoutWhere(req) {
  const q = req.query;
  const where = { tenantId: req.tenant.id };
  if (q.status) where.status = { in: csvList(q.status) };
  if (q.affiliateId) where.affiliateId = String(q.affiliateId);
  if (q.batchKey) where.batchKey = String(q.batchKey);
  return where;
}

async function payoutRow(p) {
  const aff = await prisma.affiliateAccount.findUnique({ where: { id: p.affiliateId } });
  return { ...payouts.publicPayout(p), affiliateId: p.affiliateId, affiliateCode: aff ? aff.code : null, approvedBy: p.approvedBy, note: p.note, createdBy: p.createdBy };
}

router.get('/payouts', asyncHandler(async (req, res) => {
  const where = payoutWhere(req);
  const p = pageOf(req.query);
  const [total, rows] = await Promise.all([
    prisma.payout.count({ where }),
    prisma.payout.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: p.skip, take: p.take })
  ]);
  res.json({ items: await Promise.all(rows.map(payoutRow)), total, page: p.page, pageSize: p.pageSize });
}));

router.post('/payouts/batch', asyncHandler(async (req, res) => {
  const dryRun = (req.body || {}).dryRun === true;
  const r = await payouts.createBatch(prisma, req.tenant, { by: actorOf(req), dryRun });
  if (!dryRun) await audit(prisma, req, 'affiliate.payout_batch', { detail: { batchKey: r.batchKey, created: r.created.length, skipped: r.skipped.length, totalCents: r.totalCents } });
  res.status(dryRun ? 200 : 201).json(r);
}));

router.get('/payouts/export.csv', asyncHandler(async (req, res) => {
  const where = payoutWhere(req);
  if (!req.query.status) where.status = { in: payouts.OPEN };
  const rows = await prisma.payout.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 5000 });
  const out = [];
  for (const p of rows) {
    const aff = await prisma.affiliateAccount.findUnique({ where: { id: p.affiliateId } });
    const d = payouts.destinationOf(p);
    out.push({ payout: p, code: aff ? aff.code : '', destination: d ? d.value : '' });
  }
  await audit(prisma, req, 'affiliate.payout_export', { detail: { count: rows.length, revealsDestinations: true } });
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="softglaze-affiliate-payouts.csv"').send(payouts.batchCsv(out));
}));

router.get('/payouts/:id', asyncHandler(async (req, res) => {
  const p = await own('payout', req, req.params.id);
  if (!p) return notFound(res, 'Payout');
  const items = await prisma.payoutItem.findMany({ where: { payoutId: p.id } });
  const comms = [];
  for (const it of items) { const c = await prisma.commission.findUnique({ where: { id: it.commissionId } }); if (c) comms.push({ id: c.id, kind: c.kind, amountCents: c.amountCents, state: c.state, createdAt: c.createdAt }); }
  res.json({ payout: await payoutRow(p), commissions: comms });
}));

router.get('/payouts/:id/destination', asyncHandler(async (req, res) => {
  const p = await own('payout', req, req.params.id);
  if (!p) return notFound(res, 'Payout');
  const d = payouts.destinationOf(p);
  await audit(prisma, req, 'affiliate.payout_destination_view', { targetType: 'payout', targetId: p.id });
  res.json({ method: p.method, destination: d ? d.value : null });
}));

router.post('/payouts/:id/mark-paid', asyncHandler(async (req, res) => {
  const p = await own('payout', req, req.params.id);
  if (!p) return notFound(res, 'Payout');
  const b = req.body || {};
  const r = await payouts.markPaid(prisma, req.tenant, p, { reference: b.reference, note: typeof b.note === 'string' ? b.note : null, by: actorOf(req) });
  if (r.error === 'invalid_reference') return invalid(res, { reference: 'the transaction hash or payment reference (3-200 characters)' });
  if (r.error) return fail(res, 409, 'not_open', 'This payout is not waiting to be paid.');
  await audit(prisma, req, 'affiliate.payout_paid', { targetType: 'payout', targetId: p.id, detail: { amountCents: p.amountCents, method: p.method, reference: r.payout.reference } });
  res.json({ payout: await payoutRow(r.payout) });
}));

router.post('/payouts/:id/cancel', asyncHandler(async (req, res) => {
  const p = await own('payout', req, req.params.id);
  if (!p) return notFound(res, 'Payout');
  const reason = typeof (req.body || {}).reason === 'string' ? req.body.reason.trim().slice(0, 300) : null;
  const r = await payouts.cancelPayout(prisma, p, { by: actorOf(req), reason });
  if (r.error) return fail(res, 409, 'not_open', 'This payout is not waiting to be paid.');
  await audit(prisma, req, 'affiliate.payout_cancel', { targetType: 'payout', targetId: p.id, detail: { amountCents: p.amountCents, reason } });
  res.json({ payout: await payoutRow(await prisma.payout.findUnique({ where: { id: p.id } })) });
}));

// ---- flags ---------------------------------------------------------------------------------------------------------
router.get('/flags', asyncHandler(async (req, res) => {
  const q = req.query;
  const where = { tenantId: req.tenant.id, status: { in: q.status ? csvList(q.status) : ['open'] } };
  if (q.type) where.type = { in: csvList(q.type) };
  if (q.affiliateId) where.affiliateId = String(q.affiliateId);
  const p = pageOf(q);
  const [total, items] = await Promise.all([
    prisma.affiliateFlag.count({ where }),
    prisma.affiliateFlag.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: p.skip, take: p.take })
  ]);
  res.json({ items, total, page: p.page, pageSize: p.pageSize });
}));

router.post('/flags', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const aff = await own('affiliateAccount', req, b.affiliateId);
  const note = typeof b.note === 'string' ? b.note.trim() : '';
  if (!aff) return invalid(res, { affiliateId: 'unknown affiliate' });
  if (note.length < 3 || note.length > 500) return invalid(res, { note: '3-500 characters' });
  const flag = await addFlag(prisma, req.tenant.id, { affiliateId: aff.id, type: 'manual', severity: ['low', 'medium', 'high'].includes(b.severity) ? b.severity : 'medium', detail: { by: actorOf(req) } });
  await prisma.affiliateFlag.update({ where: { id: flag.id }, data: { note } });
  await audit(prisma, req, 'affiliate.flag_create', { targetType: 'affiliate_flag', targetId: flag.id, detail: { affiliateId: aff.id } });
  res.status(201).json({ flag: await prisma.affiliateFlag.findUnique({ where: { id: flag.id } }) });
}));

router.post('/flags/:id/resolve', asyncHandler(async (req, res) => {
  const f = await own('affiliateFlag', req, req.params.id);
  if (!f) return notFound(res, 'Flag');
  const b = req.body || {};
  if (!['dismissed', 'actioned'].includes(b.status)) return invalid(res, { status: 'dismissed | actioned' });
  if (f.status !== 'open') return fail(res, 409, 'not_open', 'This flag is already resolved.');
  const note = typeof b.note === 'string' ? b.note.trim().slice(0, 500) : null;
  const row = await prisma.affiliateFlag.update({ where: { id: f.id }, data: { status: b.status, note: note || f.note, resolvedAt: new Date(), resolvedBy: actorOf(req) } });
  await audit(prisma, req, 'affiliate.flag_resolve', { targetType: 'affiliate_flag', targetId: f.id, detail: { status: b.status } });
  res.json({ flag: row });
}));

// ---- exports -------------------------------------------------------------------------------------------------------
router.get('/exports/:kind.csv', asyncHandler(async (req, res) => {
  const tenantId = req.tenant.id;
  const kind = req.params.kind;
  let rows;
  if (kind === 'affiliates') {
    const list = await prisma.affiliateAccount.findMany({ where: { tenantId }, orderBy: { appliedAt: 'asc' } });
    rows = [['code', 'status', 'email', 'name', 'website', 'rateBps', 'payoutMethod', 'payoutMasked', 'appliedAt', 'decidedAt', 'decidedBy']];
    for (const a of list) { const v = await affiliateView(a); rows.push([a.code, a.status, v.email, v.name, a.website, a.rateBps, a.payoutMethod, a.payoutMask, a.appliedAt, a.decidedAt, a.decidedBy]); }
  } else if (kind === 'referrals') {
    const list = await prisma.referral.findMany({ where: { tenantId }, orderBy: { attributedAt: 'asc' } });
    rows = [['attributedAt', 'affiliateId', 'customerId', 'source', 'status', 'blockReason']];
    for (const r of list) rows.push([r.attributedAt, r.affiliateId, r.customerId, r.source, r.status, r.blockReason]);
  } else if (kind === 'commissions') {
    const w = commissionWhere(req);
    if (w.error) return invalid(res, { [w.error]: 'invalid_date' });
    const list = await prisma.commission.findMany({ where: w.where, orderBy: { createdAt: 'asc' }, take: 20000 });
    rows = [['id', 'createdAt', 'affiliateId', 'kind', 'state', 'baseCents', 'rateBps', 'amountCents', 'approveAt', 'approvedAt', 'approvedBy', 'reversedAt', 'reverseReason', 'paymentId', 'payoutId']];
    for (const c of list) rows.push([c.id, c.createdAt, c.affiliateId, c.kind, c.state, c.baseCents, c.rateBps, c.amountCents, c.approveAt, c.approvedAt, c.approvedBy, c.reversedAt, c.reverseReason, c.paymentId, c.payoutId]);
  } else if (kind === 'payouts') {
    const list = await prisma.payout.findMany({ where: payoutWhere(req), orderBy: { createdAt: 'asc' }, take: 20000 });
    rows = [['id', 'createdAt', 'affiliateId', 'status', 'method', 'destinationMasked', 'amountCents', 'batchKey', 'paidAt', 'reference', 'approvedBy']];
    for (const p of list) rows.push([p.id, p.createdAt, p.affiliateId, p.status, p.method, p.destinationMask, p.amountCents, p.batchKey, p.paidAt, p.reference, p.approvedBy]);
  } else return notFound(res, 'Export');
  await audit(prisma, req, 'affiliate.export', { detail: { kind, rows: rows.length - 1 } });
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="softglaze-affiliate-${kind}.csv"`).send(stringifyCsv(rows));
}));

// ---- one affiliate -------------------------------------------------------------------------------------------------
router.get('/:id', asyncHandler(async (req, res) => {
  const a = await own('affiliateAccount', req, req.params.id);
  if (!a) return notFound(res, 'Affiliate');
  res.json({ affiliate: await affiliateView(a, { detail: true }) });
}));

async function decide(req, res, { from, to, notifyKey = null, requireReason = false }) {
  const a = await own('affiliateAccount', req, req.params.id);
  if (!a) return notFound(res, 'Affiliate');
  const b = req.body || {};
  const reason = typeof b.reason === 'string' ? b.reason.trim() : (typeof b.note === 'string' ? b.note.trim() : '');
  if (requireReason && (reason.length < 3 || reason.length > 500)) return invalid(res, { reason: 'say why (3-500 characters)' });
  if (!from.includes(a.status)) return fail(res, 409, 'bad_state', `This affiliate is ${a.status}.`);
  const data = { status: to, decidedAt: new Date(), decidedBy: actorOf(req), decisionNote: reason ? reason.slice(0, 500) : a.decisionNote };
  if (to === 'suspended') data.suspendedAt = new Date();
  if (to === 'approved') data.suspendedAt = null;
  if (to === 'approved' && b.rateBps !== undefined) {
    if (b.rateBps !== null && !(Number.isInteger(b.rateBps) && b.rateBps >= 0 && b.rateBps <= 10000)) return invalid(res, { rateBps: 'integer 0-10000 (2000 = 20%), or null for the default' });
    data.rateBps = b.rateBps;
  }
  const won = await prisma.affiliateAccount.updateMany({ where: { id: a.id, status: a.status }, data });
  if (won.count !== 1) return fail(res, 409, 'changed', 'Someone else changed this affiliate. Reload it.');
  const fresh = await prisma.affiliateAccount.findUnique({ where: { id: a.id } });
  if (notifyKey) {
    const settings = await getSettings(prisma, a.tenantId);
    await notify(prisma, a.tenantId, notifyKey, fresh, `aff-${to}:${a.id}:${new Date(data.decidedAt).getTime()}`, { reason: reason || '', rate: `${(core.rateOf(fresh, settings) / 100).toFixed(core.rateOf(fresh, settings) % 100 ? 1 : 0)}%` });
  }
  await audit(prisma, req, `affiliate.${to === 'approved' ? (a.status === 'suspended' ? 'reinstate' : 'approve') : to === 'rejected' ? 'reject' : 'suspend'}`, { targetType: 'affiliate', targetId: a.id, detail: { from: a.status, to, reason: reason || null, rateBps: data.rateBps } });
  return res.json({ affiliate: await affiliateView(fresh, { detail: true }) });
}

router.post('/:id/approve', asyncHandler((req, res) => decide(req, res, { from: ['pending', 'rejected'], to: 'approved', notifyKey: KEYS.approved })));
router.post('/:id/reject', asyncHandler((req, res) => decide(req, res, { from: ['pending'], to: 'rejected', notifyKey: KEYS.rejected, requireReason: true })));
router.post('/:id/suspend', asyncHandler((req, res) => decide(req, res, { from: ['approved'], to: 'suspended', requireReason: true })));
router.post('/:id/reinstate', asyncHandler((req, res) => decide(req, res, { from: ['suspended'], to: 'approved' })));

router.patch('/:id', asyncHandler(async (req, res) => {
  const a = await own('affiliateAccount', req, req.params.id);
  if (!a) return notFound(res, 'Affiliate');
  const b = req.body || {};
  const data = {}; const errors = {};
  if (b.code !== undefined) {
    const code = core.cleanCode(b.code);
    if (!code) errors.code = 'lowercase letters, digits and hyphens, 3 to 24 characters (not a reserved word)';
    else if (code !== a.code) {
      if (a.codeEdits >= 1 && b.force !== true) return fail(res, 409, 'code_already_edited', 'The code was already edited once. Send force: true to change it again (old links stop counting).');
      const clash = await prisma.affiliateAccount.findUnique({ where: { tenantId_code: { tenantId: a.tenantId, code } } });
      if (clash) errors.code = 'taken';
      else { data.code = code; data.codeEdits = a.codeEdits + 1; }
    }
  }
  if (b.rateBps !== undefined) {
    if (b.rateBps !== null && !(Number.isInteger(b.rateBps) && b.rateBps >= 0 && b.rateBps <= 10000)) errors.rateBps = 'integer 0-10000 (2000 = 20%), or null for the default';
    else data.rateBps = b.rateBps;
  }
  if (b.adminNote !== undefined) {
    if (b.adminNote !== null && (typeof b.adminNote !== 'string' || b.adminNote.length > 2000)) errors.adminNote = 'at most 2000 characters';
    else data.adminNote = b.adminNote;
  }
  if (Object.keys(errors).length) return invalid(res, errors);
  if (!Object.keys(data).length) return res.json({ affiliate: await affiliateView(a, { detail: true }), changed: [] });
  let fresh;
  try { fresh = await prisma.affiliateAccount.update({ where: { id: a.id }, data }); } catch (e) { if (e && e.code === 'P2002') return invalid(res, { code: 'taken' }); throw e; }
  const diff = {};
  for (const k of Object.keys(data)) if (k !== 'codeEdits' && k !== 'adminNote') diff[k] = { from: a[k], to: data[k] };
  if (data.adminNote !== undefined) diff.adminNote = '[changed]';
  await audit(prisma, req, 'affiliate.update', { targetType: 'affiliate', targetId: a.id, detail: diff });
  res.json({ affiliate: await affiliateView(fresh, { detail: true }), changed: Object.keys(data).filter((k) => k !== 'codeEdits') });
}));

module.exports = router;
