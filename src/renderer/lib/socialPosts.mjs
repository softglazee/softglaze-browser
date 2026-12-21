// Social Publisher composer helpers (framework-free, so node:test covers them). The limits themselves come from
// the main process (social:posts-meta); only the character counting is repeated here, for live counters, and a
// test keeps it equal to src/main/social/posts/rules.js.

export const PLATFORM_ORDER = ['instagram', 'tiktok', 'youtube', 'facebook', 'x', 'linkedin'];

function xWeight(cp) {
  if (cp <= 4351 || (cp >= 8192 && cp <= 8205) || (cp >= 8208 && cp <= 8223) || (cp >= 8242 && cp <= 8247)) return 1;
  return 2;
}
export function xWeightedLength(text) {
  let s = String(text == null ? '' : text).normalize('NFC');
  let total = 0;
  s = s.replace(/\bhttps?:\/\/[^\s]+/gi, () => { total += 23; return ''; });
  for (const ch of s) total += xWeight(ch.codePointAt(0));
  return total;
}

export function cleanTag(raw) {
  return String(raw == null ? '' : raw).trim().replace(/^#+/, '').replace(/[\s#]+/g, '').replace(/[^\p{L}\p{N}_]/gu, '');
}
export function addTags(current, incoming) {
  const out = [...current];
  const seen = new Set(out.map((t) => t.toLowerCase()));
  const list = Array.isArray(incoming) ? incoming : String(incoming || '').split(/[,;\s]+/);
  for (const raw of list) {
    const c = cleanTag(raw);
    if (c && !seen.has(c.toLowerCase())) { seen.add(c.toLowerCase()); out.push(c); }
  }
  return out;
}

// "2026-12-21T09:00" (a datetime-local value) -> ISO string, or null when empty or invalid.
export function localInputToIso(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}
export function isoToLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

// Posts -> [{ day: 'YYYY-MM-DD' | 'none', posts: [...] }], days ascending, posts by time. Posts with no time (drafts) last.
export function groupByDay(posts) {
  const p = (n) => String(n).padStart(2, '0');
  const days = new Map();
  for (const post of posts) {
    let key = 'none';
    if (post.scheduledAt) { const d = new Date(post.scheduledAt); key = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; }
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(post);
  }
  const keys = [...days.keys()].filter((k) => k !== 'none').sort();
  if (days.has('none')) keys.push('none');
  return keys.map((day) => ({ day, posts: days.get(day).sort((a, b) => String(a.scheduledAt || '').localeCompare(String(b.scheduledAt || '')) || a.id - b.id) }));
}

// The live state of a post once progress events are applied: { [targetId]: { status, percent } } overrides.
export function applyEvent(live, ev) {
  if (!ev || ev.type !== 'target' || ev.targetId == null) return live;
  return { ...live, [ev.targetId]: { status: ev.status, percent: ev.percent == null ? (live[ev.targetId] || {}).percent : ev.percent, retryAt: ev.retryAt || null } };
}

export function canCancel(post) { return post.status === 'scheduled' || post.status === 'publishing'; }
export function canEdit(post) { return (post.status === 'draft' || post.status === 'scheduled') && !post.targets.some((t) => ['uploading', 'processing', 'published'].includes(t.status)); }
export function hasFailed(post) { return post.targets.some((t) => t.status === 'failed'); }

// Per-platform "what will be posted" text, used by the previews (X counter, TikTok preview).
export function previewText(post, platform, override = {}) {
  const caption = (override.caption || post.caption || '').trim();
  const title = (override.title || post.title || '').trim();
  if (platform === 'youtube') return title;
  const base = platform === 'x' || platform === 'tiktok' ? (caption || title) : caption;
  // Same rule as the main process (rules.js hashtagLine): a tag already in the text is not added twice.
  const have = new Set([...base.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => m[1].toLowerCase()));
  const tags = (post.tags || []).filter((t) => !have.has(String(t).toLowerCase())).map((t) => `#${t}`).join(' ');
  return [base, tags].filter(Boolean).join(platform === 'x' || platform === 'tiktok' ? ' ' : '\n\n');
}

export function newFormState() {
  return {
    profileId: '', videoPath: '', videoUrl: '', videoName: '', coverMode: 'frame', coverPath: '', coverUrl: '', coverFrameMs: 0,
    title: '', caption: '', tags: [], platforms: {}, // platforms[accountId] = { on, title, caption, privacy, options }
    mode: 'schedule', when: ''
  };
}

// Form -> the payload of social:posts-validate / posts-create.
export function formToPayload(form) {
  const targets = Object.entries(form.platforms).filter(([, v]) => v && v.on).map(([id, v]) => ({
    socialAccountId: Number(id), title: v.title || '', caption: v.caption || '', privacy: v.privacy || '', options: v.options || {}
  }));
  return {
    profileId: form.profileId ? Number(form.profileId) : null, title: form.title, caption: form.caption, tags: form.tags,
    videoPath: form.videoPath, coverPath: form.coverMode === 'image' ? form.coverPath : '', coverFrameMs: form.coverMode === 'frame' ? form.coverFrameMs : null,
    mode: form.mode, scheduledAt: form.mode === 'schedule' ? localInputToIso(form.when) : null, targets
  };
}

// A saved post -> form state (edit).
export function postToForm(post, accountsById) {
  const f = newFormState();
  f.profileId = post.profileId == null ? '' : String(post.profileId);
  f.videoPath = post.videoPath; f.videoName = String(post.videoPath).split(/[\\/]/).pop();
  f.title = post.title || ''; f.caption = post.caption || ''; f.tags = post.tags || [];
  f.coverMode = post.coverPath ? 'image' : 'frame'; f.coverPath = post.coverPath || ''; f.coverFrameMs = post.coverFrameMs || 0;
  f.mode = post.status === 'draft' && !post.scheduledAt ? 'schedule' : 'schedule';
  f.when = isoToLocalInput(post.scheduledAt);
  for (const t of post.targets) if (accountsById.has(t.socialAccountId)) f.platforms[t.socialAccountId] = { on: true, title: t.title || '', caption: t.caption || '', privacy: t.privacy || '', options: t.options || {} };
  return f;
}

// The rows of the "Details" list for a failed target: what the platform said, in a fixed order. Empty values are left out.
// `detail` = target.errorDetail (see publishers/errors.js graphDetail). Returns [{ key, value }]; `key` is a queue.detail.* label.
const DETAIL_KEYS = ['step', 'httpStatus', 'code', 'subcode', 'apiCode', 'type', 'message', 'userTitle', 'userMessage', 'containerStatusCode', 'containerStatus', 'fbtraceId', 'logId'];
export function detailRows(detail) {
  if (!detail || typeof detail !== 'object') return [];
  return DETAIL_KEYS.filter((k) => detail[k] != null && detail[k] !== '').map((k) => ({ key: k, value: String(detail[k]) }));
}
// True when the platform gave no message at all (the person still gets code, subcode and step).
export function detailHasNoMessage(detail) {
  return Boolean(detail) && !detail.message && !detail.userMessage && !detail.userTitle;
}
// The platform's own plain-language text for the person, when it sent one (Instagram error_user_msg).
export function platformReason(detail) {
  return detail && typeof detail.userMessage === 'string' && detail.userMessage.trim() ? detail.userMessage.trim() : '';
}
