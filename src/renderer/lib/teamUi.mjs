// Pure helpers for the Team Hub screens (no React, so the node tests can import them).

// Splits a message into text, @mention and link pieces. `mentions` are the people main attached to the
// message ({ id, name }); only "@Name" pieces that match one of them are highlighted.
export function messageParts(body, mentions = []) {
  const text = String(body || '');
  const names = (mentions || []).filter((m) => m && m.name).map((m) => m.name).sort((a, b) => b.length - a.length);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pieces = [];
  const parts = [];
  if (names.length) parts.push(`@(?:${names.map(esc).join('|')})`);
  parts.push('https?:\\/\\/[^\\s<>"\']+[^\\s<>"\'.,;:!?)]');
  const re = new RegExp(parts.join('|'), 'g');
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) pieces.push({ type: 'text', text: text.slice(at, m.index) });
    pieces.push({ type: m[0][0] === '@' ? 'mention' : 'link', text: m[0] });
    at = m.index + m[0].length;
  }
  if (at < text.length) pieces.push({ type: 'text', text: text.slice(at) });
  return pieces;
}

// The "@partial" being typed at the caret, or null: { start, query }.
export function mentionQueryAt(text, caret) {
  const before = String(text || '').slice(0, caret);
  const m = /(^|\s)@([^\s@]{0,30})$/u.exec(before);
  return m ? { start: before.length - m[2].length - 1, query: m[2] } : null;
}

export function filterPeople(people, query, limit = 6) {
  const q = String(query || '').toLowerCase();
  return (people || []).filter((p) => !p.me && p.name && (!q || p.name.toLowerCase().includes(q))).slice(0, limit);
}

// Removes the secret spans main reported ([{start,end}]) from a text. Highest position first.
export function removeSpans(text, findings) {
  let out = String(text || '');
  for (const f of [...(findings || [])].sort((a, b) => b.start - a.start)) out = out.slice(0, f.start) + out.slice(f.end);
  return out.replace(/ {2,}/g, ' ').trim();
}

// Messages grouped under a day heading: [{ day: 'YYYY-MM-DD', items: [...] }].
export function groupByDay(messages) {
  const groups = [];
  for (const m of messages || []) {
    const d = new Date(m.createdAt);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const last = groups[groups.length - 1];
    if (last && last.day === key) last.items.push(m); else groups.push({ day: key, at: m.createdAt, items: [m] });
  }
  return groups;
}

export function badgeText(n) {
  const v = Number(n) || 0;
  return v <= 0 ? '' : v > 99 ? '99+' : String(v);
}

// The translated text for an error main sent (its `code`), else main's own message.
export function teamErrorText(e, t) {
  const code = e && e.code;
  if (code && t(`errors.${code}`, { defaultValue: '' })) return t(`errors.${code}`);
  return (e && e.message) || t('errors.generic');
}

export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

export function imageProblem(file) {
  if (!file || !IMAGE_TYPES.includes(file.type)) return 'imageOnly';
  if (file.size > IMAGE_MAX_BYTES) return 'tooLarge';
  return null;
}

// "YYYY-MM-DD" from a date input -> start or end of that local day in ms, or null.
export function dayBoundary(value, end = false) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), end ? 23 : 0, end ? 59 : 0, end ? 59 : 0, end ? 999 : 0);
  return d.getTime();
}
