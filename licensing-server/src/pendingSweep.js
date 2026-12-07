'use strict';
// Abandoned checkouts. A Payment row is 'pending' from the moment checkout starts; Stripe sessions end
// after 24 h at most (checkout.session.expired also marks them), and the other gateways give no event. Cron
// marks every provider's pending payment older than 24 h as 'expired'. 'expired' is final for lists and
// counts but not for money: a payment confirmed late still flips expired -> paid (licensing.claimPendingPayment).
const PENDING_MAX_AGE_MS = 24 * 3600000;

async function sweepPendingPayments(db, tenant, { now = Date.now() } = {}) {
  const r = await db.payment.updateMany({
    where: { tenantId: tenant.id, status: 'pending', createdAt: { lt: new Date(now - PENDING_MAX_AGE_MS) } },
    data: { status: 'expired' }
  });
  return { expired: r.count };
}

module.exports = { sweepPendingPayments, PENDING_MAX_AGE_MS };
