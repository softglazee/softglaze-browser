'use strict';
// What Social Publisher access this install had, so that posts due after it ended are stopped with the reason instead of
// waiting in the queue and going out together after a purchase. One setting: { <platform>: { until: unix s, trial } }.
// Only the post queue writes it (posts/scheduler.js), so it cannot be overwritten before the queue has acted on it.
// Pure apart from the injected settings.
const KEY = 'socialAccessSeen';
const GRACE_MS = 2 * 60 * 1000; // the queue's own lateness allowance (scheduler MISSED_GRACE_MS)

function clean(v) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  for (const [id, m] of Object.entries(v)) if (m && Number.isFinite(m.until) && m.until > 0) out[id] = { until: m.until, trial: m.trial === true };
  return out;
}

// limits.social (addons.js) -> what to remember. A platform that is no longer there keeps what was known about it.
function remember(memory, social) {
  const out = { ...clean(memory) };
  if (!social || social.enabled !== true) return out;
  const fromTrial = new Set((social.trial && social.trial.platforms) || []);
  for (const id of social.platforms || []) {
    const until = social.expires && social.expires[id];
    if (until) out[id] = { until, trial: fromTrial.has(id) };
  }
  return out;
}

// Why a queued post that is due must not be sent: 'TRIAL_ENDED', 'PLATFORM_NOT_BOUGHT', or null (send it, or keep it
// waiting). allowed: may the platform post right now? A paid add-on whose end is still ahead is only waiting (offline,
// database busy), so its posts stay in the queue.
function stopReason(memory, { platform, scheduledMs, allowed, nowMs }) {
  const m = clean(memory)[platform];
  if (!m || m.until * 1000 > nowMs) return null;
  if (!allowed) return m.trial ? 'TRIAL_ENDED' : 'PLATFORM_NOT_BOUGHT';
  // Bought again since: a post that fell due between the end of the trial and now is not sent late by itself.
  return m.trial && scheduledMs > m.until * 1000 && nowMs - scheduledMs > GRACE_MS ? 'TRIAL_ENDED' : null;
}

// The end of the trial (unix s) when what the install last had was the trial and it is over, else null.
function trialEndedAt(memory, nowMs) {
  const trial = Object.values(clean(memory)).filter((m) => m.trial);
  if (!trial.length) return null;
  const until = Math.max(...trial.map((m) => m.until));
  return until * 1000 <= nowMs ? until : null;
}

// The two functions the post queue takes (posts/scheduler.js). settings: { read, write }; limits: async () => the plan
// limits (tierPolicy.limitsForLicense); now: async () => the licence's clock in ms.
function queueRules({ settings, limits, now = async () => Date.now() }) {
  const seen = () => Promise.resolve(settings.read(KEY, null)).catch(() => null);
  return {
    async stopReason(target, allowed) {
      const scheduledMs = target.post.scheduledAt ? new Date(target.post.scheduledAt).getTime() : await now();
      return stopReason(await seen(), { platform: target.platform, scheduledMs, allowed, nowMs: await now() });
    },
    async remember() {
      try {
        const l = await limits();
        if (l.exempt === true) return; // the owner build has no end dates
        const before = await seen();
        const after = remember(before, l.social);
        if (JSON.stringify(after) !== JSON.stringify(clean(before))) await settings.write(KEY, after);
      } catch (_) { /* the next pass tries again */ }
    }
  };
}

module.exports = { KEY, remember, stopReason, trialEndedAt, queueRules };
