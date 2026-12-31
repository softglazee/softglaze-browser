// Social Publisher Home, Calendar and Accounts helpers (framework-free, so node:test covers them).
const pad = (n) => String(n).padStart(2, '0');
export const dayKey = (d) => { const x = new Date(d); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
export const addDays = (d, n) => { const x = new Date(d); return new Date(x.getFullYear(), x.getMonth(), x.getDate() + n); };

// The first day of the week in this language (1 = Monday ... 7 = Sunday). Monday when the browser does not know.
export function firstDayOfWeek(lang) {
  try { const l = new Intl.Locale(lang); const w = l.getWeekInfo ? l.getWeekInfo() : l.weekInfo; return (w && w.firstDay) || 1; } catch (_) { return 1; }
}

// The days of a month page: whole weeks, starting on `first`. -> [{ key, date, inMonth }]
export function monthDays(year, month, first = 1) {
  const start = new Date(year, month, 1);
  const lead = (start.getDay() - (first % 7) + 7) % 7;
  const count = Math.ceil((lead + new Date(year, month + 1, 0).getDate()) / 7) * 7;
  return Array.from({ length: count }, (_, i) => { const date = new Date(year, month, 1 - lead + i); return { key: dayKey(date), date, inMonth: date.getMonth() === month }; });
}

export function postsByDay(posts) {
  const out = new Map();
  for (const p of posts) { if (!p.scheduledAt) continue; const k = dayKey(p.scheduledAt); if (!out.has(k)) out.set(k, []); out.get(k).push(p); }
  for (const list of out.values()) list.sort((a, b) => String(a.scheduledAt).localeCompare(String(b.scheduledAt)));
  return out;
}

// The same time on another day -> ISO, or null when that moment is already past.
export function movedTo(scheduledAt, day, now = Date.now()) {
  const at = new Date(scheduledAt); const [y, m, d] = day.split('-').map(Number);
  const next = new Date(y, m - 1, d, at.getHours(), at.getMinutes());
  return next.getTime() > now ? next.toISOString() : null;
}

// Only a post that waits in the queue moves by drag: a draft would be scheduled by it.
export const canMove = (post) => post.status === 'scheduled' && !post.targets.some((t) => ['uploading', 'processing', 'published'].includes(t.status));

// One colour group per post: what the person needs to know at a glance.
export function postTone(post) {
  if (post.status === 'failed' || post.status === 'partial' || post.targets.some((t) => t.status === 'failed')) return 'failed';
  if (post.status === 'done') return 'published';
  return post.status === 'draft' ? 'draft' : 'scheduled';
}
export const postName = (post) => post.title || post.caption || String(post.videoPath || '').split(/[\\/]/).pop();
export const postPlatforms = (post) => [...new Set(post.targets.map((t) => t.platform))];

// Change against the period before, as a fraction (0.18 = 18% more), or null when there is nothing to compare with.
export function change(now, before) { const b = Number(before); return Number.isFinite(b) && b > 0 ? (Number(now) - b) / b : null; }

// The top of a bar chart's axis: a round number at or above the largest value.
export function niceMax(max) {
  if (!(max > 0)) return 4;
  const p = 10 ** Math.floor(Math.log10(max));
  for (const s of [1, 2, 4, 5, 6, 8, 10]) if (s * p >= max && (s * p) % 2 === 0) return s * p;
  return Math.max(2, 10 * p);
}

// A post for accounts of several people is saved as one post per person. -> [{ profileId, platforms }]
export function splitByPerson(platforms, accountsById) {
  const out = new Map();
  for (const [id, v] of Object.entries(platforms || {})) {
    const a = accountsById.get(Number(id));
    if (!v || !v.on || !a || a.profileId == null) continue;
    if (!out.has(a.profileId)) out.set(a.profileId, {});
    out.get(a.profileId)[id] = v;
  }
  return [...out].map(([profileId, list]) => ({ profileId, platforms: list }));
}

// The month to open: this one, or the next when its page already starts with the current week (the last days of a month
// would otherwise show an almost empty page and hide what is coming).
export function startMonth(first = 1, now = new Date()) {
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return monthDays(next.getFullYear(), next.getMonth(), first).some((d) => d.key === dayKey(now)) ? next : new Date(now.getFullYear(), now.getMonth(), 1);
}

// ---- Home for several people -------------------------------------------------------------------------------------
export const isPlanned = (post) => ['published', 'scheduled'].includes(postTone(post)) && Boolean(post.scheduledAt);

// For each person: their posts by day and the coming days (tomorrow on) without a planned post. days: day keys, today first.
export function weekOf(people, posts, days) {
  const mine = new Map(people.map((p) => [p.id, new Map()]));
  for (const p of posts) {
    if (!p.scheduledAt || !mine.has(p.profileId)) continue;
    const k = dayKey(p.scheduledAt); const m = mine.get(p.profileId);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(p);
  }
  return people.map((person) => {
    const byDay = mine.get(person.id);
    for (const l of byDay.values()) l.sort((a, b) => String(a.scheduledAt).localeCompare(String(b.scheduledAt)));
    return { person, byDay, empty: days.slice(1).filter((d) => !(byDay.get(d) || []).some(isPlanned)) };
  });
}

// Drafts that could fill the empty days: each draft once, one per person and day, at its own time of day (18:00 when it has none).
// Left out: drafts with no account, with an account that is gone or needs reconnecting, already planned in these days, or partly posted.
export function fillIdeas(week, posts, accountsById, days) {
  const out = [];
  for (const w of week) {
    const free = [...w.empty];
    const drafts = posts.filter((p) => p.status === 'draft' && p.profileId === w.person.id && p.videoPath && p.targets.length > 0
      && !(p.scheduledAt && days.slice(1).includes(dayKey(p.scheduledAt)))
      && p.targets.every((t) => t.status === 'queued' && (accountsById.get(t.socialAccountId) || {}).status === 'connected')).sort((a, b) => a.id - b.id);
    for (const post of drafts) {
      const day = free.shift();
      if (!day) break;
      const [y, m, d] = day.split('-').map(Number); const at = post.scheduledAt ? new Date(post.scheduledAt) : null;
      out.push({ post, person: w.person, at: new Date(y, m - 1, d, at ? at.getHours() : 18, at ? at.getMinutes() : 0).toISOString() });
    }
  }
  return out;
}

// What happened lately, newest first, from the posts themselves: went out, failed, was added.
export function recentEvents(posts, max = 6) {
  const out = [];
  for (const p of posts) {
    const went = p.targets.filter((t) => t.status === 'published' && t.publishedAt).map((t) => t.publishedAt).sort();
    if (went.length) out.push({ kind: 'published', at: went[went.length - 1], post: p, platforms: [...new Set(p.targets.filter((t) => t.status === 'published').map((t) => t.platform))] });
    if (p.targets.some((t) => t.status === 'failed') && p.scheduledAt) out.push({ kind: 'failed', at: p.scheduledAt, post: p, platforms: [...new Set(p.targets.filter((t) => t.status === 'failed').map((t) => t.platform))] });
    if (p.createdAt) out.push({ kind: 'added', at: p.createdAt, post: p, platforms: postPlatforms(p) });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, max);
}

// The Library's list: filter = all | unused | used | check; person = profile id or ''; q = part of the file name.
export function libraryFilter(videos, { filter = 'all', person = '', q = '' } = {}) {
  const s = q.trim().toLowerCase();
  return videos.filter((v) => (filter === 'all' || (filter === 'unused' && !v.used) || (filter === 'used' && v.used) || (filter === 'check' && v.rights === 'ask'))
    && (!person || String(v.profileId) === String(person)) && (!s || v.name.toLowerCase().includes(s)));
}
