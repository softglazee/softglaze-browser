'use strict';
// The Social Publisher queue. Posts go out at their exact time: the scheduler arms one timer for the next
// moment something can start (a due time, the end of a back-off, the end of the spacing gap) instead of polling
// every N minutes, plus a slow safety tick that catches clock jumps and a PC that slept. All state is in the
// database (SocialPostTarget), so a restart picks up where it stopped. Everything it touches is injected, so
// node:test drives it with a fake clock and fake publishers.
//
// Rules:
//   - at most `concurrency` uploads at once (default 3), never two at once for one account
//   - at least `spacingMs` between the starts of two posts on the same account (default 1 minute)
//   - network, 429 and 5xx errors retry with back-off (30 s, 2 min, 10 min, 30 min, 2 h; 5 tries in all)
//   - validation, auth and other refusals never retry; an auth failure marks the account needs_reconnect
//   - on start, anything that was mid-upload goes back to the queue; posts that were due while the app was
//     closed run when `runMissed` is on and they are less than `missedWindowMs` late, otherwise they are marked
//     failed (MISSED) so the person can retry them on purpose
//   - nothing runs while the add-on is off (isActive() false)
//   - access that ran out (the free trial, or an add-on): a post that falls due is marked failed with the reason
//     (stopReason), so it is never silent and never goes out late after a purchase. Retry is the person's choice
const { PublishError, redact, detailJson } = require('../publishers/errors');

const DEFAULTS = Object.freeze({ concurrency: 3, spacingMs: 60 * 1000, runMissed: true, missedWindowMs: 24 * 60 * 60 * 1000 });
const BACKOFF_MS = Object.freeze([30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000, 30 * 60 * 1000, 2 * 60 * 60 * 1000]);
const MAX_ATTEMPTS = 5;
const MISSED_GRACE_MS = 2 * 60 * 1000;
const SAFETY_TICK_MS = 60 * 1000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const TERMINAL = Object.freeze(['published', 'failed', 'skipped']);

// Status of a post from its targets. A draft stays a draft. No targets left running or waiting -> final.
function aggregateStatus(current, targetStatuses) {
  if (current === 'draft') return 'draft';
  const s = targetStatuses;
  if (!s.length) return current;
  const active = s.some((x) => x === 'uploading' || x === 'processing');
  const waiting = s.some((x) => x === 'queued');
  const published = s.filter((x) => x === 'published').length;
  const failed = s.filter((x) => x === 'failed').length;
  if (active) return 'publishing';
  if (waiting) return published || failed ? 'publishing' : 'scheduled';
  if (published === 0 && failed === 0) return 'done'; // everything skipped
  if (failed === 0) return 'done';
  if (published === 0) return 'failed';
  return 'partial';
}

function parseOptions(raw) {
  if (raw && typeof raw === 'object') return raw;
  try { const v = raw ? JSON.parse(raw) : {}; return v && typeof v === 'object' ? v : {}; } catch (_) { return {}; }
}

// When may this queued target start? YouTube's native schedule uploads early (right away) and lets YouTube hold
// the video until the post time.
function runAtOf(target, post, nowMs) {
  const sched = post.scheduledAt ? new Date(post.scheduledAt).getTime() : nowMs;
  const next = target.nextAttemptAt ? new Date(target.nextAttemptAt).getTime() : 0;
  let base = sched;
  if (target.platform === 'youtube' && parseOptions(target.options).letYouTubePublish === true && sched > nowMs) {
    base = post.createdAt ? new Date(post.createdAt).getTime() : nowMs;
  }
  return Math.max(base, next);
}

function backoffMs(attempts, retryAfterMs) {
  const own = BACKOFF_MS[Math.min(Math.max(attempts, 1), BACKOFF_MS.length) - 1];
  return Math.max(own, retryAfterMs || 0);
}

function createScheduler(deps) {
  const {
    store, publishers, getAccessToken, markNeedsReconnect, isActive = () => true, getSettings = async () => ({}),
    emit = () => {}, now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (h) => clearTimeout(h),
    accountOf, log = () => {},
    // async (platform) => boolean: is the platform's add-on still active? A target whose platform ran out is failed, not started.
    platformActive = null,
    // async (target, allowedNow) => error code when this due target must be stopped because access ran out, else null.
    stopReason = null,
    // async () => void: called after a pass, to remember what access there is now (../accessMemory.js).
    remember = null
  } = deps;
  if (!store || !publishers || !getAccessToken || !accountOf) throw new Error('createScheduler: missing dependency.');

  const running = new Map(); // targetId -> { accountId, controller }
  const lastStart = new Map(); // accountId -> ms
  let wake = null;
  let safety = null;
  let started = false;
  let ticking = false;
  let again = false;

  async function settings() { return { ...DEFAULTS, ...(await getSettings()) }; }

  function arm(atMs) {
    if (wake) { clearTimer(wake); wake = null; }
    if (atMs == null || !started) return;
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, atMs - now()));
    wake = setTimer(() => { wake = null; tick().catch((e) => log('tick failed', e && e.message)); }, delay);
    if (wake && wake.unref) wake.unref();
  }

  async function refreshPost(postId) {
    const post = await store.getPost(postId);
    if (!post) return;
    const next = aggregateStatus(post.status, post.targets.map((t) => t.status));
    if (next !== post.status) { await store.updatePost(postId, { status: next }); emit({ type: 'post', postId, status: next }); }
  }

  // One log line per failure with the platform's own error fields (tokens redacted), so a failure can be diagnosed later.
  function logFailure(target, err, outcome) {
    try { log(`[social] ${target.platform || ''} target ${target.id} ${outcome}: ${redact(err.code)} ${redact(err.message)} ${detailJson(err.detail) || ''}`.trim()); } catch (_) { /* logging never blocks posting */ }
  }

  async function failTarget(target, err) {
    logFailure(target, err, 'failed');
    await store.updateTarget(target.id, { status: 'failed', error: redact(err.message || err).slice(0, 500), errorCode: err.code || 'PUBLISH_FAILED', errorDetail: detailJson(err.detail), nextAttemptAt: null });
    emit({ type: 'target', postId: target.postId, targetId: target.id, status: 'failed', error: err.code || 'PUBLISH_FAILED' });
  }

  // The trial or the platform's add-on ended before this target could start: say so plainly. Retry works again after buying.
  async function failExpired(target, code = 'PLATFORM_NOT_BOUGHT') {
    const message = code === 'TRIAL_ENDED'
      ? 'The free trial ended before this post was due. Buy Social Publisher, then retry.'
      : `The ${target.platform} add-on is not active. Renew it on the Add-ons page, then retry.`;
    await failTarget(target, new PublishError(message, { code }));
    await refreshPost(target.postId).catch(() => {});
  }

  async function runTarget(target, post) {
    const accountId = target.socialAccountId;
    const controller = new AbortController();
    running.set(target.id, { accountId, controller });
    lastStart.set(accountId, now());
    const attempts = (target.attempts || 0) + 1;
    // Nothing has been sent yet: when this cannot be saved, let go of the target, or it would look busy until a restart.
    try {
      await store.updateTarget(target.id, { status: 'uploading', startedAt: new Date(now()), attempts, error: null, errorCode: null, errorDetail: null, nextAttemptAt: null });
    } catch (e) {
      running.delete(target.id);
      throw e; // logged by tick(); the safety tick tries again
    }
    emit({ type: 'target', postId: post.id, targetId: target.id, status: 'uploading', percent: 0, attempts });
    await refreshPost(post.id);
    try {
      const account = await accountOf(accountId);
      if (!account) throw new PublishError('The account was disconnected.', { code: 'ACCOUNT_GONE' });
      if (account.status !== 'connected') throw new PublishError('This account needs to be connected again.', { code: 'AUTH', auth: true });
      const publisher = publishers[target.platform];
      if (!publisher) throw new PublishError('Unknown platform.', { code: 'VALIDATION' });
      let lastPhase = 'uploading';
      const result = await publisher.publish({ ...target, options: parseOptions(target.options) }, post, account, {
        signal: controller.signal,
        getAccessToken,
        onProgress: (p) => {
          const phase = p && p.phase === 'processing' ? 'processing' : 'uploading';
          if (phase !== lastPhase) { lastPhase = phase; store.updateTarget(target.id, { status: phase }).catch(() => {}); }
          emit({ type: 'target', postId: post.id, targetId: target.id, status: phase, percent: p && p.percent });
        }
      });
      await store.updateTarget(target.id, {
        status: 'published', externalId: result.externalId || null, permalink: result.permalink || null, publishedAt: new Date(now()),
        error: result.warnings && result.warnings.length ? `warnings: ${result.warnings.join(',')}` : null, errorCode: null, errorDetail: null
      });
      emit({ type: 'target', postId: post.id, targetId: target.id, status: 'published', permalink: result.permalink || null });
    } catch (e) {
      const err = e instanceof PublishError ? e : Object.assign(new PublishError(String(e && e.message || e), { code: (e && e.code) || 'PUBLISH_FAILED', retryable: false, auth: e && e.code === 'SOCIAL_NEEDS_RECONNECT' }), {});
      if (controller.signal.aborted && err.code !== 'AUTH') {
        // Cancelled by the person: back to the queue only if the post still wants it; cancel() already wrote the status.
        await store.updateTarget(target.id, { status: 'queued', error: null, errorCode: null, errorDetail: null }).catch(() => {});
      } else if (err.auth) {
        try { await markNeedsReconnect(accountId); } catch (_) { /* best effort */ }
        await failTarget(target, err);
      } else if (err.retryable && attempts < MAX_ATTEMPTS) {
        const at = new Date(now() + backoffMs(attempts, err.retryAfterMs));
        logFailure(target, err, `will retry (try ${attempts})`);
        await store.updateTarget(target.id, { status: 'queued', error: redact(err.message).slice(0, 500), errorCode: err.code, errorDetail: detailJson(err.detail), nextAttemptAt: at });
        emit({ type: 'target', postId: post.id, targetId: target.id, status: 'queued', retryAt: at.toISOString(), error: err.code });
      } else {
        await failTarget(target, err);
      }
    } finally {
      running.delete(target.id);
      await refreshPost(post.id).catch(() => {});
      tick().catch(() => {});
    }
  }

  // One pass: start everything that may start now and arm a timer for the next moment something can.
  async function tick() {
    if (!started) return { started: 0 };
    if (ticking) { again = true; return { started: 0 }; }
    ticking = true;
    let startedNow = 0;
    try {
      do {
        again = false;
        if (!(await isActive())) { arm(await stopDue()); continue; }
        const cfg = await settings();
        const t0 = now();
        const pending = await store.pendingTargets(); // queued targets of scheduled/publishing posts, each with .post
        const ready = [];
        let next = Infinity;
        const accountsBusy = new Set([...running.values()].map((r) => r.accountId));
        for (const tg of pending) {
          if (running.has(tg.id)) continue;
          const at = runAtOf(tg, tg.post, t0);
          if (at > t0) { next = Math.min(next, at); continue; }
          ready.push({ tg, at });
        }
        ready.sort((a, b) => a.at - b.at || a.tg.id - b.tg.id);
        for (const { tg } of ready) {
          const acct = tg.socialAccountId;
          const allowed = !platformActive || (await platformActive(tg.platform));
          const stop = stopReason ? await stopReason(tg, allowed) : null;
          if (stop || !allowed) { await failExpired(tg, stop || undefined); continue; }
          if (running.size >= cfg.concurrency) { next = Math.min(next, t0 + 5000); break; } // a finishing upload re-ticks; this is a backstop
          if (accountsBusy.has(acct)) continue; // that account's own finish re-ticks
          const last = lastStart.get(acct);
          if (last != null && t0 - last < cfg.spacingMs) { next = Math.min(next, last + cfg.spacingMs); continue; }
          accountsBusy.add(acct);
          startedNow += 1;
          runTarget(tg, tg.post).catch((e) => log('run failed', e && e.message));
        }
        arm(next === Infinity ? null : next);
        if (remember) await remember();
      } while (again);
    } finally { ticking = false; }
    return { started: startedNow };
  }

  // The add-on is off: stop what is due because access ran out, and say when to look again. Anything else waits.
  async function stopDue() {
    if (!stopReason) return null;
    let next = Infinity;
    const t0 = now();
    for (const tg of await store.pendingTargets()) {
      if (running.has(tg.id)) continue;
      const at = runAtOf(tg, tg.post, t0);
      if (at > t0) { next = Math.min(next, at); continue; }
      const stop = await stopReason(tg, false);
      if (stop) await failExpired(tg, stop);
    }
    return next === Infinity ? null : next;
  }

  // Marks overdue queued targets failed (MISSED) when missed runs are off or too old. Run at start only.
  async function settleMissed() {
    const cfg = await settings();
    const t0 = now();
    const out = { missed: 0, resumed: 0 };
    for (const tg of await store.pendingTargets()) {
      // Due after access ran out: that is the reason to show, and it must not run now as a missed post.
      if (stopReason && runAtOf(tg, tg.post, t0) <= t0) {
        const stop = await stopReason(tg, !platformActive || (await platformActive(tg.platform)));
        if (stop) { await failExpired(tg, stop); continue; }
      }
      const sched = tg.post.scheduledAt ? new Date(tg.post.scheduledAt).getTime() : t0;
      const late = t0 - sched;
      if (late <= MISSED_GRACE_MS) continue;
      if (cfg.runMissed && late <= cfg.missedWindowMs) { out.resumed += 1; continue; }
      await store.updateTarget(tg.id, { status: 'failed', error: 'The app was not running at the scheduled time.', errorCode: 'MISSED', nextAttemptAt: null });
      emit({ type: 'target', postId: tg.postId, targetId: tg.id, status: 'failed', error: 'MISSED' });
      out.missed += 1;
      await refreshPost(tg.postId);
    }
    return out;
  }

  async function start() {
    if (started) return;
    started = true;
    try {
      await store.recoverInterrupted();
      for (const [id, ms] of await store.lastStarts()) lastStart.set(id, ms);
      if (await isActive()) await settleMissed();
    } catch (e) { started = false; throw e; }
    safety = setInterval(() => { tick().catch(() => {}); }, SAFETY_TICK_MS);
    if (safety.unref) safety.unref();
    await tick();
  }

  function stop() {
    started = false;
    arm(null);
    if (safety) { clearInterval(safety); safety = null; }
    for (const r of running.values()) { try { r.controller.abort(); } catch (_) { /* gone */ } }
  }

  // Something changed (a post was queued, edited, cancelled): look again.
  function poke() { return tick(); }

  // Aborts the upload of a target that is running right now. Returns true when one was running.
  function abortTarget(targetId) {
    const r = running.get(targetId);
    if (!r) return false;
    r.controller.abort();
    return true;
  }

  return { start, stop, tick, poke, abortTarget, settleMissed, isRunning: (id) => running.has(id), runningCount: () => running.size };
}

module.exports = { createScheduler, aggregateStatus, runAtOf, backoffMs, DEFAULTS, BACKOFF_MS, MAX_ATTEMPTS, MISSED_GRACE_MS, TERMINAL, parseOptions };
