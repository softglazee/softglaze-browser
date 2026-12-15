import { useEffect, useState } from 'react';
import { softglazeApi } from '@/lib/softglazeApi.js';

// One shared summary (unread counts, what this member may do) for the whole window: the sidebar badge, the
// Team page and the handoff card all read it. It refreshes when main says something changed and every 30 s.
const call = (op, args) => softglazeApi.teamHub.call(op, args);
let summary = null;
let inflight = null;
let timer = null;
let unsubscribe = null;
const listeners = new Set();

function emit() { for (const l of listeners) l(summary); }

export function refreshTeamSummary() {
  if (!inflight) {
    inflight = call('summary', {})
      .then((s) => { summary = s; emit(); return s; })
      .catch(() => { summary = summary || { state: 'unavailable', badge: 0, unread: { inbox: 0, direct: 0, channels: 0 }, handoff: [] }; emit(); return summary; })
      .finally(() => { inflight = null; });
  }
  return inflight;
}

function start() {
  if (timer) return;
  refreshTeamSummary();
  timer = setInterval(refreshTeamSummary, 30000);
  unsubscribe = softglazeApi.teamHub.onEvent(() => { refreshTeamSummary(); for (const l of eventListeners) l(); });
}
function stop() {
  if (listeners.size || eventListeners.size) return;
  clearInterval(timer); timer = null;
  if (unsubscribe) unsubscribe(); unsubscribe = null;
}

const eventListeners = new Set();

// `enabled` false (the feature is hidden for this member) keeps main untouched.
export function useTeamSummary(enabled = true) {
  const [value, setValue] = useState(summary);
  useEffect(() => {
    if (!enabled) return undefined;
    listeners.add(setValue);
    start();
    if (summary) setValue(summary);
    return () => { listeners.delete(setValue); stop(); };
  }, [enabled]);
  return value;
}

// Runs `fn` whenever main reports a Team Hub change (a message, a task, a request).
export function useTeamEvents(fn) {
  useEffect(() => {
    const h = () => fn();
    eventListeners.add(h);
    start();
    return () => { eventListeners.delete(h); stop(); };
  }, [fn]);
}

// Comment and open-task counts for every item of one type that this member can see: { [id]: { comments, openTasks } }.
const counts = new Map();
export function useThreadCounts(type, enabled = true) {
  const [map, setMap] = useState(() => (counts.get(type) || {}).map || {});
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    const load = () => {
      const c = counts.get(type);
      if (c && Date.now() - c.at < 15000) { setMap(c.map); return; }
      call('thread-counts', { subjectType: type }).then((m) => { counts.set(type, { at: Date.now(), map: m || {} }); if (live) setMap(m || {}); }).catch(() => {});
    };
    load();
    const off = softglazeApi.teamHub.onEvent(() => { counts.delete(type); load(); });
    return () => { live = false; off(); };
  }, [type, enabled]);
  return map;
}

export { call as teamCall };
