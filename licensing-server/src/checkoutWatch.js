'use strict';
// Is it possible to buy right now? From 17 to 31 December 2026 (at least) Stripe refused every checkout and nobody noticed: a
// failed checkout leaves no Payment row. Two ways to find out:
//   checkTenant     cron, at most every CHECK_MS: opens a Stripe Checkout Session for every paid plan on sale and expires it at
//                   once. No Payment row, no charge, no buyer.
//   buyerFailed     called by the checkout routes when a real buyer got an error.
// The owner (settings email.supportEmail) gets one email when it starts failing, one a day while it goes on, and one when it
// works again. The state is a JobLock row of its own ("checkout-watch:<tenant>", never used as a lock).
const { openJson } = require('./crypto/secrets');
const { getSettings } = require('./settings');
const { isPurchasable } = require('./plans/service');
const { saleBlock } = require('./plans/sales');
const stripeProvider = require('./providers/stripe');
const transport = require('./email/transport');

const CHECK_MS = 6 * 3600000;
const REMIND_MS = 24 * 3600000;
const rowName = (tenantId) => `checkout-watch:${tenantId}`;
const clean = (v) => String(v || '').replace(/\b(sk|rk|pk|whsec)_[A-Za-z0-9_*]+/g, '[key]').slice(0, 300);

async function readState(db, tenantId) {
  const row = await db.jobLock.findUnique({ where: { name: rowName(tenantId) } });
  let s = row && row.lastResult;
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch (_) { s = null; } }
  return s && typeof s === 'object' ? s : {};
}
async function saveState(db, tenantId, state, now) {
  const data = { lastResult: state, lastFinishedAt: new Date(now) };
  await db.jobLock.upsert({ where: { name: rowName(tenantId) }, create: { name: rowName(tenantId), ...data }, update: data });
}

async function mailOwner(settings, subject, lines) {
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  await transport.sendMail({ to: settings.email.supportEmail, subject, text: lines.join('\n\n'), html: lines.map((l) => `<p>${esc(l)}</p>`).join(''), replyTo: settings.email.replyTo });
}

// failures: [{ plan, reason }]. Sends when it is new or a day old; a mail that cannot be sent is tried again next time.
async function report(db, tenantId, settings, state, failures, now, what) {
  const next = { ...state, failingSince: state.failingSince || now, failures };
  if (!state.mailedAt || now - state.mailedAt >= REMIND_MS) {
    try {
      await mailOwner(settings, 'SoftGlaze: customers cannot pay', [
        what, ...failures.map((f) => `${f.plan}: ${f.reason}`),
        `Failing since ${new Date(next.failingSince).toISOString().slice(0, 16).replace('T', ' ')} UTC. You get this email once a day until it works again.`
      ]);
      next.mailedAt = now;
    } catch (e) { console.error('[checkout-watch] alert not sent:', clean(e && e.message)); }
  }
  return next;
}

async function checkTenant(db, tenant, { now = Date.now(), settings = null } = {}) {
  const state = await readState(db, tenant.id);
  if (state.checkedAt && now - state.checkedAt < CHECK_MS) return { skipped: 'checked less than 6 hours ago' };
  const cfg = await db.tenantPaymentConfig.findUnique({ where: { tenantId_provider: { tenantId: tenant.id, provider: 'stripe' } } });
  if (!cfg || !cfg.enabled) return { skipped: 'Stripe is not enabled' };
  const set = settings || await getSettings(db, tenant.id);
  const failures = []; let checked = 0;
  let secretKey = null;
  try { secretKey = openJson(cfg.secretsSealed).secretKey; } catch (_) { failures.push({ plan: 'all plans', reason: 'The saved Stripe key cannot be read.' }); }
  const plans = secretKey ? (await db.plan.findMany({ where: { tenantId: tenant.id, active: true } })).filter(isPurchasable) : [];
  for (const plan of plans) {
    if (await saleBlock(db, tenant.id, plan)) continue; // an offer that is closed on purpose
    checked += 1;
    try {
      const { ref } = await stripeProvider.createCheckout({
        secretKey, tenantId: tenant.id, plan, customerId: 'checkout-watch', lookupKeys: set.checkout.stripeLookupKeys,
        successUrl: 'https://browser.softglaze.com/', cancelUrl: 'https://browser.softglaze.com/'
      });
      await stripeProvider.expireSession({ secretKey, sessionId: ref }).catch((e) => console.warn('[checkout-watch] test page not closed (it ends by itself in 24 hours):', clean(e && e.message)));
    } catch (e) { failures.push({ plan: plan.name || plan.key, reason: clean(e && e.message) }); }
  }
  let next;
  if (failures.length) next = await report(db, tenant.id, set, state, failures, now, 'The regular test could not open the Stripe payment page.');
  else {
    next = {};
    if (state.mailedAt) await mailOwner(set, 'SoftGlaze: payment works again', [`The test opened the Stripe payment page for all ${checked} plans.`]).catch((e) => console.error('[checkout-watch] mail not sent:', clean(e && e.message)));
  }
  await saveState(db, tenant.id, { ...next, checkedAt: now }, now);
  return { checked, failed: failures.length };
}

// Never throws and never delays the buyer's answer.
async function buyerFailed(db, tenantId, planKey, reason, now = Date.now()) {
  try {
    const state = await readState(db, tenantId);
    const next = await report(db, tenantId, await getSettings(db, tenantId), state, [{ plan: String(planKey), reason: clean(reason) }], now, 'A customer tried to buy and got an error.');
    await saveState(db, tenantId, { ...next, buyers: (state.buyers || 0) + 1 }, now);
  } catch (e) { console.error('[checkout-watch]', clean(e && e.message)); }
}

module.exports = { checkTenant, buyerFailed, CHECK_MS, REMIND_MS, rowName };
