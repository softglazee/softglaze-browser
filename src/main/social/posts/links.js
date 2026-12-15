'use strict';
// Public links and "which post is this" labels for the Posts library. Pure.
const NAMES = Object.freeze({ instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', x: 'X', linkedin: 'LinkedIn' });
const bare = (h) => String(h == null ? '' : h).trim().replace(/^@+/, '');

// The public permalink of a published target. Prefers the link the platform gave at publishing (Instagram permalink,
// TikTok share_url); otherwise builds the canonical one from the id. -> https URL or null (nothing public to link to).
function permalinkFor(platform, { externalId, permalink, handle } = {}) {
  if (typeof permalink === 'string' && /^https:\/\//i.test(permalink)) return permalink;
  const id = externalId == null ? '' : String(externalId);
  if (!id || id.startsWith('publish:')) return null;
  const h = bare(handle);
  if (platform === 'youtube') return `https://youtu.be/${encodeURIComponent(id)}`;
  if (platform === 'x') return h ? `https://x.com/${encodeURIComponent(h)}/status/${encodeURIComponent(id)}` : `https://x.com/i/status/${encodeURIComponent(id)}`;
  if (platform === 'linkedin') return /^urn:li:/.test(id) ? `https://www.linkedin.com/feed/update/${id}/` : null;
  if (platform === 'tiktok') return h ? `https://www.tiktok.com/@${encodeURIComponent(h)}/video/${encodeURIComponent(id)}` : null;
  return null; // Instagram's link cannot be built from the id
}

const firstWords = (text, max = 30) => {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max).join('').trimEnd()}…` : s;
};

// "TikTok · @handle · 'first words…' · 15 Dec 14:05" (the quote marks and the separators are the same in every language;
// English uses day-before-month so the label reads the same as in the plan).
function labelFor({ platform, handle, caption, title, when }, { locale = 'en', max = 30 } = {}) {
  const h = bare(handle);
  const words = firstWords(caption || title, max);
  let at = '';
  if (when) {
    const d = new Date(when);
    if (Number.isFinite(d.getTime())) {
      try { at = new Intl.DateTimeFormat(/^en(-US)?$/i.test(locale) ? 'en-GB' : locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d).replace(',', ''); } catch (_) { at = d.toISOString().slice(0, 16).replace('T', ' '); }
    }
  }
  return [NAMES[platform] || platform, h ? `@${h}` : '', words ? `'${words}'` : '', at].filter(Boolean).join(' · ');
}

// items: [{ label, link }] -> "label\nlink" blocks separated by a blank line (links of nothing public are skipped).
function labelledList(items) {
  return items.filter((i) => i && i.link).map((i) => `${i.label}\n${i.link}`).join('\n\n');
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) || /^[=+\-@\t]/.test(s) ? `"${(/^[=+\-@\t]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s;
}
// rows: [{ person, platform, handle, publishedAt, caption, link, views, likes, comments, shares }] -> CSV text (CRLF). Cells that
// start with = + - @ are prefixed with ' so a spreadsheet never runs them as a formula.
function toCsv(rows) {
  const cols = ['person', 'platform', 'account', 'published', 'caption', 'link', 'views', 'likes', 'comments', 'shares'];
  const lines = [cols.join(',')];
  for (const r of rows) {
    lines.push([r.person, NAMES[r.platform] || r.platform, r.handle, r.publishedAt, firstWords(r.caption, 120), r.link, r.views, r.likes, r.comments, r.shares].map(csvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

module.exports = { NAMES, permalinkFor, labelFor, labelledList, toCsv, firstWords };
