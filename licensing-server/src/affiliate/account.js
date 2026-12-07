'use strict';
// What a signed-in customer does as an affiliate (GET/POST/PUT /v1/account/affiliate/*, src/routes/accountApi.js).
// Every function returns { status, body } like src/auth/accountApi.js. Money is integer cents (fields end in Cents).
const { getSettings } = require('../settings');
const { stringifyCsv } = require('../util/csv');
const { parseEmail } = require('../customers/emailAddress');
const core = require('./core');
const { balances } = require('./commissions');
const payouts = require('./payouts');
const { KEYS, notify, notifyTeam } = require('./notify');

const err = (status, error, message, extra = {}) => ({ status, body: { error, message, ...extra } });
const LINK_BASE = () => String(process.env.AFFILIATE_LINK_BASE || 'https://browser.softglaze.com/').replace(/\/+$/, '/');
const PAGE_SIZE = 20;

const linkOf = (code) => `${LINK_BASE()}?ref=${code}`;

async function affiliateOf(db, customer) {
  return db.affiliateAccount.findUnique({ where: { tenantId_customerId: { tenantId: customer.tenantId, customerId: customer.id } } });
}

// The next scheduled batch: the 1st or the 16th of a month (UTC), whichever comes first after `now`.
function nextPayoutDate(now = Date.now()) {
  const d = new Date(now);
  const y = d.getUTCFullYear(); const m = d.getUTCMonth(); const dd = d.getUTCDate();
  const t = dd < 16 ? Date.UTC(y, m, 16) : Date.UTC(y, m + 1, 1);
  return new Date(t).toISOString().slice(0, 10);
}

async function programBody(db, tenantId) {
  const s = (await getSettings(db, tenantId)).affiliate;
  return {
    enabled: s.enabled, rate: s.rateBps / 10000, rateBps: s.rateBps, sourceLicenceFlat: s.sourceLicenceFlatCents / 100, sourceLicenceFlatCents: s.sourceLicenceFlatCents,
    cookieDays: s.cookieDays, holdDays: s.holdDays, minPayout: s.minPayoutCents / 100, minPayoutCents: s.minPayoutCents, payoutMethods: s.payoutMethods, currency: 'USD'
  };
}

async function stats(db, tenantId, affiliateId) {
  const [clicks, downloads, refs, comms] = await Promise.all([
    db.affiliateClick.count({ where: { tenantId, affiliateId } }),
    db.affiliateDownload.count({ where: { tenantId, affiliateId } }),
    db.referral.findMany({ where: { tenantId, affiliateId, status: 'active' } }),
    db.commission.findMany({ where: { tenantId, affiliateId } })
  ]);
  const paid = new Set(comms.filter((c) => c.referralId && c.kind !== 'adjustment' && c.state !== 'reversed').map((c) => c.referralId));
  return { clicks, downloads, signups: refs.length, paidReferrals: paid.size };
}

async function summary(db, found) {
  const { customer } = found;
  const aff = await affiliateOf(db, customer);
  if (!aff) return { status: 200, body: { status: 'none', code: null, link: null, program: await programBody(db, customer.tenantId) } };
  const b = await balances(db, customer.tenantId, aff.id);
  return {
    status: 200,
    body: {
      status: aff.status, code: aff.code, link: aff.status === 'approved' ? linkOf(aff.code) : null,
      rate: core.rateOf(aff, await getSettings(db, customer.tenantId)) / 10000,
      stats: await stats(db, customer.tenantId, aff.id),
      balances: { pending: b.pendingCents, approved: b.approvedCents, inPayout: b.inPayoutCents, paid: b.paidCents },
      payoutMethod: aff.payoutMethod ? { type: aff.payoutMethod, masked: aff.payoutMask } : null,
      nextPayoutDate: nextPayoutDate(), decisionNote: aff.status === 'rejected' || aff.status === 'suspended' ? aff.decisionNote || null : null
    }
  };
}

function cleanApplication(b, settings) {
  const errors = {};
  if (b.agreeTerms !== true) errors.agreeTerms = 'you must agree to the affiliate terms (agreeTerms: true)';
  let code = null;
  if (b.code !== undefined && b.code !== null && b.code !== '') {
    code = core.cleanCode(b.code);
    if (!code) errors.code = 'lowercase letters, digits and hyphens, 3 to 24 characters (not a reserved word)';
  }
  let website = null;
  if (b.website !== undefined && b.website !== null && b.website !== '') {
    website = typeof b.website === 'string' ? b.website.trim() : '';
    if (!/^https?:\/\/[^\s<>"]{3,280}$/i.test(website)) errors.website = 'a full link starting with http:// or https://';
  }
  let channels = [];
  if (b.channels !== undefined) {
    if (!Array.isArray(b.channels) || b.channels.length > 10 || !b.channels.every((c) => typeof c === 'string' && c.trim().length >= 2 && c.trim().length <= 120 && !/[<>\u0000-\u001f]/.test(c))) errors.channels = 'a list of up to 10 short strings';
    else channels = b.channels.map((c) => c.trim());
  }
  const audience = typeof b.audience === 'string' ? b.audience.trim() : '';
  if (audience.length > 1000) errors.audience = 'at most 1000 characters';
  const howPromote = typeof b.howPromote === 'string' ? b.howPromote.trim() : '';
  if (howPromote.length < 10 || howPromote.length > 2000) errors.howPromote = 'tell us how you will promote SoftGlaze (10 to 2000 characters)';
  if (/[<>]/.test(audience + howPromote)) errors.howPromote = 'no markup, please';
  return { errors, value: { code, website, channels, audience: audience || null, howPromote }, settings };
}

async function apply(db, found, body) {
  const { customer } = found;
  const tenantId = customer.tenantId;
  const settings = await getSettings(db, tenantId);
  if (!settings.affiliate.enabled) return err(403, 'program_closed', 'The affiliate program is not taking applications right now.');
  const existing = await affiliateOf(db, customer);
  if (existing) {
    const msg = { pending: 'Your application is already waiting for review.', approved: 'You are already an affiliate.', rejected: 'Your earlier application was not accepted. Contact support if you want it looked at again.', suspended: 'Your affiliate account is suspended. Contact support.' }[existing.status];
    return err(409, existing.status === 'rejected' || existing.status === 'suspended' ? `application_${existing.status}` : 'already_applied', msg, { status: existing.status });
  }
  const { errors, value } = cleanApplication(body || {}, settings);
  if (Object.keys(errors).length) return err(400, 'validation_failed', 'Some fields are not valid.', { fields: errors });
  const want = value.code || core.codeFromName(customer.name || String(customer.email).split('@')[0]);
  let code = want;
  for (let i = 0; i < 6; i++) {
    const clash = await db.affiliateAccount.findUnique({ where: { tenantId_code: { tenantId, code } } });
    if (!clash) break;
    if (value.code) return err(409, 'code_taken', 'That code is taken. Choose another.', { fields: { code: 'taken' } });
    code = `${want.slice(0, 19)}-${Math.random().toString(36).slice(2, 6)}`;
  }
  let aff;
  try {
    aff = await db.affiliateAccount.create({
      data: {
        tenantId, customerId: customer.id, code, displayName: customer.name || null, website: value.website, channels: value.channels, audience: value.audience,
        howPromote: value.howPromote, termsAcceptedAt: new Date(), status: 'pending'
      }
    });
  } catch (e) {
    if (e && e.code === 'P2002') return err(409, value.code ? 'code_taken' : 'already_applied', 'That code or application already exists. Try again.');
    throw e;
  }
  await notify(db, tenantId, KEYS.received, aff, `aff-received:${aff.id}`);
  await notifyTeam(db, tenantId, aff);
  return { status: 201, body: { ok: true, status: 'pending', code: aff.code } };
}

function maskedEmail(email) { return core.maskEmail(email); }

async function referrals(db, found, query) {
  const { customer } = found;
  const aff = await affiliateOf(db, customer);
  if (!aff) return err(404, 'not_affiliate', 'You have not applied to the affiliate program.');
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const where = { tenantId: customer.tenantId, affiliateId: aff.id };
  const [total, rows] = await Promise.all([
    db.referral.count({ where }),
    db.referral.findMany({ where, orderBy: [{ attributedAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE })
  ]);
  const items = [];
  for (const r of rows) {
    const c = await db.customer.findUnique({ where: { id: r.customerId } });
    const comms = (await db.commission.findMany({ where: { tenantId: customer.tenantId, referralId: r.id } })).filter((x) => x.kind !== 'adjustment');
    const live = comms.filter((x) => x.state !== 'reversed');
    const firstPaid = comms.map((x) => x.paidAt).filter(Boolean).sort((a, b) => new Date(a) - new Date(b))[0] || null;
    let status = 'signed_up';
    if (r.status === 'blocked') status = 'not_eligible';
    else if (live.length) status = 'paid';
    else if (comms.length) status = 'refunded';
    else if (c && c.status === 'trial') status = 'trial';
    items.push({ email: c ? maskedEmail(c.email) : null, plan: c && c.tier ? c.tier : null, status, firstPaidAt: firstPaid, signedUpAt: r.attributedAt });
  }
  return { status: 200, body: { items, total, page, pageSize: PAGE_SIZE } };
}

async function commissions(db, found, query) {
  const { customer } = found;
  const aff = await affiliateOf(db, customer);
  if (!aff) return err(404, 'not_affiliate', 'You have not applied to the affiliate program.');
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const where = { tenantId: customer.tenantId, affiliateId: aff.id };
  const [total, rows] = await Promise.all([
    db.commission.count({ where }),
    db.commission.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE })
  ]);
  return {
    status: 200,
    body: {
      items: rows.map((c) => ({ id: c.id, kind: c.kind, state: c.state, amountCents: c.amountCents, currency: c.currency, createdAt: c.createdAt, approveAt: c.approveAt || null, approvedAt: c.approvedAt || null, reversedAt: c.reversedAt || null, paid: c.state === 'paid' })),
      total, page, pageSize: PAGE_SIZE
    }
  };
}

async function listPayouts(db, found) {
  const { customer } = found;
  const aff = await affiliateOf(db, customer);
  if (!aff) return err(404, 'not_affiliate', 'You have not applied to the affiliate program.');
  const rows = await db.payout.findMany({ where: { tenantId: customer.tenantId, affiliateId: aff.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100 });
  return { status: 200, body: { items: rows.map(payouts.publicPayout) } };
}

async function putPayoutMethod(db, found, body) {
  const { customer } = found;
  const aff = await affiliateOf(db, customer);
  if (!aff) return err(404, 'not_affiliate', 'You have not applied to the affiliate program.');
  if (aff.status !== 'approved' && aff.status !== 'pending') return err(403, 'not_allowed', 'Your affiliate account cannot change its payout method.');
  const b = body || {};
  const r = await payouts.setPayoutMethod(db, { id: customer.tenantId }, aff, { type: b.type, details: b.details });
  if (r.error === 'invalid_type') return err(400, 'validation_failed', 'Some fields are not valid.', { fields: { type: `one of ${(await getSettings(db, customer.tenantId)).affiliate.payoutMethods.join(' | ')}` } });
  if (r.error) return err(400, 'validation_failed', 'Some fields are not valid.', { fields: { details: r.message } });
  return { status: 200, body: { payoutMethod: { type: r.affiliate.payoutMethod, masked: r.affiliate.payoutMask } } };
}

async function payoutRequest(db, found, body) {
  const { customer } = found;
  const aff = await affiliateOf(db, customer);
  if (!aff) return err(404, 'not_affiliate', 'You have not applied to the affiliate program.');
  const settings = await getSettings(db, customer.tenantId);
  const r = await payouts.requestPayout(db, { id: customer.tenantId }, aff, { urgent: Boolean(body && body.urgent) });
  if (r.payout) return { status: 201, body: { payout: payouts.publicPayout(r.payout) } };
  const text = {
    not_approved: [403, 'not_approved', 'Your affiliate account is not approved.'],
    no_payout_method: [409, 'no_payout_method', 'Add your payout method first.'],
    method_recently_changed: [409, 'method_recently_changed', 'You changed your payout method recently. Payouts wait 48 hours after a change.'],
    open_payout: [409, 'open_payout', 'You already have a payout waiting to be paid.'],
    below_minimum: [409, 'below_minimum', `You need at least US$${(settings.affiliate.minPayoutCents / 100).toFixed(2)} approved to ask for a payout.`]
  }[r.skipped] || [409, 'not_available', 'No payout is possible right now.'];
  return err(text[0], text[1], text[2], r.availableCents != null ? { availableCents: r.availableCents, minPayoutCents: settings.affiliate.minPayoutCents } : {});
}

async function statementCsv(db, found, query) {
  const { customer } = found;
  const aff = await affiliateOf(db, customer);
  if (!aff) return err(404, 'not_affiliate', 'You have not applied to the affiliate program.');
  const from = query.from ? new Date(String(query.from)) : null;
  const to = query.to ? new Date(String(query.to)) : null;
  if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) return err(400, 'validation_failed', 'from and to must be dates (YYYY-MM-DD).', { fields: { from: 'date', to: 'date' } });
  const range = {};
  if (from) range.gte = from;
  if (to) range.lte = new Date(to.getTime() + 86400000 - 1);
  const where = { tenantId: customer.tenantId, affiliateId: aff.id, ...(from || to ? { createdAt: range } : {}) };
  const rows = await db.commission.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const paidOut = await db.payout.findMany({ where: { tenantId: customer.tenantId, affiliateId: aff.id, status: 'paid' } });
  const payoutOf = new Map(paidOut.map((p) => [p.id, p]));
  const items = await db.payoutItem.findMany({ where: { tenantId: customer.tenantId, payoutId: { in: paidOut.map((p) => p.id) } } });
  const payoutByCommission = new Map(items.map((i) => [i.commissionId, payoutOf.get(i.payoutId)]));
  const head = ['date', 'type', 'state', 'amountUSD', 'holdUntil', 'approvedAt', 'paidOutAt', 'payoutReference'];
  const lines = rows.map((c) => {
    const p = payoutByCommission.get(c.id);
    return [new Date(c.createdAt).toISOString().slice(0, 10), c.kind, c.state, (c.amountCents / 100).toFixed(2), c.approveAt ? new Date(c.approveAt).toISOString().slice(0, 10) : '', c.approvedAt ? new Date(c.approvedAt).toISOString() : '', p && p.paidAt ? new Date(p.paidAt).toISOString() : '', p ? p.reference || '' : ''];
  });
  return { status: 200, csv: stringifyCsv([head, ...lines]), filename: 'softglaze-affiliate-statement.csv' };
}

module.exports = {
  affiliateOf, nextPayoutDate, programBody, summary, apply, referrals, commissions, listPayouts, putPayoutMethod, payoutRequest, statementCsv, linkOf, parseEmail
};
