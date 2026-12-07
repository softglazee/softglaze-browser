'use strict';
// GET /v1/admin/checkout-feedback?reason=&from=&to=&page=&pageSize=
//   -> { items: [{ id, reason, text, email, plan, sessionRef, lang, createdAt }], total, page, pageSize, counts: { <reason>: n } }
// counts cover the same date range (not the reason filter), so the owner sees the whole split. The IP hash is not returned.
const express = require('express');
const prisma = require('../../db');
const asyncHandler = require('../../middleware/asyncHandler');
const { invalid, pageParams, dateRange, csvList } = require('../http');
const { REASONS } = require('../../checkoutFeedback');

const router = express.Router();

router.get('/', asyncHandler(async (req, res) => {
  const q = req.query;
  const base = { tenantId: req.tenant.id };
  const r = dateRange(q, 'from', 'to');
  if (r.error) return invalid(res, { [r.error]: 'invalid_date' });
  if (r.range) base.createdAt = r.range;
  const where = { ...base };
  if (q.reason) where.reason = { in: csvList(q.reason).filter((x) => REASONS.includes(x)) };
  const p = pageParams(q);
  const [total, rows, ...perReason] = await Promise.all([
    prisma.checkoutFeedback.count({ where }),
    prisma.checkoutFeedback.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: p.skip, take: p.take }),
    ...REASONS.map((k) => prisma.checkoutFeedback.count({ where: { ...base, reason: k } }))
  ]);
  const counts = Object.fromEntries(REASONS.map((k, i) => [k, perReason[i]]));
  const items = rows.map(({ ipHash, tenantId, ...x }) => x);
  res.json({ items, total, page: p.page, pageSize: p.pageSize, counts });
}));

module.exports = router;
