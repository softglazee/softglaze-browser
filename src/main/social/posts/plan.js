'use strict';
// Bulk plan from Excel or CSV: one row = one person + one post + one time. Parsing and the per-row preview are
// pure (the sheet reader is injected), so node:test covers them. Nothing is queued here: `preview` returns every
// row with its problems; the page then calls `commit` for the rows that are fine.
const rules = require('./rules');

const MAX_ROWS = 2000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

const BASE_HEADERS = ['Person', 'Video', 'Cover', 'Title', 'Caption', 'Tags', 'Date', 'Time'];
const PLATFORM_NAMES = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', x: 'X', linkedin: 'LinkedIn' };
const OVERRIDE_HEADERS = [
  'YouTube title', 'YouTube caption', 'YouTube privacy', 'YouTube let YouTube publish', 'TikTok caption', 'TikTok privacy',
  'Instagram caption', 'X caption', 'LinkedIn caption', 'LinkedIn visibility', 'Skip Instagram', 'Skip TikTok', 'Skip YouTube', 'Skip X', 'Skip LinkedIn'
];

const norm = (h) => String(h == null ? '' : h).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const BASE_ALIASES = {
  person: ['person', 'profile', 'account holder', 'name', 'who'],
  video: ['video', 'video path', 'file', 'video file'],
  cover: ['cover', 'cover path', 'thumbnail', 'cover image'],
  title: ['title'],
  caption: ['caption', 'description', 'text'],
  tags: ['tags', 'hashtags'],
  date: ['date', 'day'],
  time: ['time', 'hour']
};

// header text -> { kind: 'base', key } | { kind: 'platform', platform, field } | null
function classifyHeader(h) {
  const n = norm(h);
  if (!n) return null;
  for (const [key, list] of Object.entries(BASE_ALIASES)) if (list.includes(n)) return { kind: 'base', key };
  const skip = /^skip (instagram|tiktok|youtube|x|linkedin)$/.exec(n);
  if (skip) return { kind: 'platform', platform: skip[1], field: 'skip' };
  const m = /^(instagram|tiktok|youtube|x|linkedin) (.+)$/.exec(n);
  if (m) {
    const f = m[2];
    const field = { title: 'title', caption: 'caption', description: 'caption', privacy: 'privacy', visibility: 'privacy', 'let youtube publish': 'letYouTubePublish', 'made for kids': 'madeForKids' }[f];
    if (field) return { kind: 'platform', platform: m[1], field };
  }
  return null;
}

const cellText = (v) => (v == null ? '' : String(v).trim());
const yes = (v) => /^(1|y|yes|true|x|skip)$/i.test(cellText(v));

function pad(n) { return String(n).padStart(2, '0'); }

// Excel serial day number (1900 system) -> { y, m, d }
function fromSerialDate(n) {
  const ms = Math.round((n - 25569) * 86400 * 1000);
  const d = new Date(ms);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

function parseDateCell(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v > 20000 ? fromSerialDate(v) : null;
  const s = cellText(v);
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return { y: +m[1], m: +m[2], d: +m[3] };
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s); // day first
  if (m) return { y: +m[3], m: +m[2], d: +m[1] };
  return null;
}
function parseTimeCell(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1) { const mins = Math.round(v * 1440); return { h: Math.floor(mins / 60) % 24, min: mins % 60 }; }
  const s = cellText(v);
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i.exec(s);
  if (!m) return null;
  let h = +m[1];
  if (m[3]) { const pm = m[3].toLowerCase() === 'pm'; if (h < 1 || h > 12) return null; h = (h % 12) + (pm ? 12 : 0); }
  if (h > 23 || +m[2] > 59) return null;
  return { h, min: +m[2] };
}

function toLocalDate(d, t) {
  if (!d || !t) return null;
  const x = new Date(d.y, d.m - 1, d.d, t.h, t.min, 0, 0);
  return x.getFullYear() === d.y && x.getMonth() === d.m - 1 && x.getDate() === d.d ? x : null;
}

// rows2D: array of arrays (first non-empty row = header). -> { rows, unknownColumns, missingColumns }
function parseRows(rows2D) {
  const grid = (Array.isArray(rows2D) ? rows2D : []).filter((r) => Array.isArray(r) && r.some((c) => cellText(c) !== ''));
  if (!grid.length) return { rows: [], unknownColumns: [], missingColumns: BASE_HEADERS, tooMany: false };
  const header = grid[0].map(classifyHeader);
  const unknownColumns = grid[0].map((h, i) => (header[i] ? null : cellText(h))).filter(Boolean);
  const have = new Set(header.filter((h) => h && h.kind === 'base').map((h) => h.key));
  const missingColumns = ['person', 'video', 'date', 'time'].filter((k) => !have.has(k));
  const out = [];
  const body = grid.slice(1, MAX_ROWS + 1);
  body.forEach((r, idx) => {
    const row = { rowNumber: idx + 2, person: '', video: '', cover: '', title: '', caption: '', tags: '', date: null, time: null, rawDate: '', rawTime: '', overrides: {} };
    r.forEach((cell, i) => {
      const h = header[i];
      if (!h) return;
      if (h.kind === 'base') {
        if (h.key === 'date') { row.date = parseDateCell(cell); row.rawDate = cellText(cell); } else if (h.key === 'time') { row.time = parseTimeCell(cell); row.rawTime = cellText(cell); } else row[h.key] = cellText(cell);
      } else {
        const o = (row.overrides[h.platform] ||= {});
        if (h.field === 'skip') { if (yes(cell)) o.skip = true; } else if (h.field === 'letYouTubePublish' || h.field === 'madeForKids') { if (cellText(cell)) (o.options ||= {})[h.field] = yes(cell); } else if (cellText(cell)) o[h.field] = cellText(cell);
      }
    });
    out.push(row);
  });
  return { rows: out, unknownColumns, missingColumns, tooMany: grid.length - 1 > MAX_ROWS };
}

// Row -> the composer input the service understands, or issues that stop it before that.
// ctx: { people: [{ id, title }], accounts: [public accounts], now }
function rowToInput(row, ctx) {
  const issues = [];
  const add = (code, field, platform = null, params) => issues.push({ platform, code, field, ...(params ? { params } : {}) });
  const q = row.person.trim().toLowerCase();
  const matches = ctx.people.filter((p) => String(p.id) === q || String(p.title).trim().toLowerCase() === q || String(p.profileTitle || '').trim().toLowerCase() === q);
  let person = null;
  if (!q) add('PERSON_REQUIRED', 'profileId');
  else if (matches.length === 0) add('PERSON_UNKNOWN', 'profileId');
  else if (matches.length > 1) add('PERSON_AMBIGUOUS', 'profileId');
  else person = matches[0];
  const at = toLocalDate(row.date, row.time);
  if (!at) add(row.date && row.time ? 'TIME_INVALID' : 'TIME_REQUIRED', 'scheduledAt');
  const targets = [];
  if (person) {
    const mine = ctx.accounts.filter((a) => a.profileId === person.id && a.status === 'connected' && rules.PLATFORMS.includes(a.platform));
    if (!mine.length) add('PERSON_NO_ACCOUNTS', 'targets');
    for (const a of mine) {
      const o = row.overrides[a.platform] || {};
      if (o.skip) continue;
      const defaults = rules.OPTION_SCHEMAS[a.platform].privacy;
      targets.push({
        socialAccountId: a.id, title: o.title || null, caption: o.caption || null,
        privacy: (o.privacy && defaults && defaults.values.find((v) => v.toLowerCase() === String(o.privacy).toLowerCase())) || (o.privacy ? o.privacy : (defaults && defaults.default) || null),
        options: o.options || {}
      });
    }
    // A "Skip X" column for a platform the person has not connected is harmless; a platform column for one they have not is a note.
    for (const p of Object.keys(row.overrides)) {
      const o = row.overrides[p];
      if (Object.keys(o).length && !o.skip && !mine.some((a) => a.platform === p)) add('PLATFORM_NOT_CONNECTED', 'targets', p);
    }
  }
  const tags = rules.normalizeTags(row.tags);
  return {
    issues,
    input: person ? {
      profileId: person.id, title: row.title, caption: row.caption, tags, videoPath: row.video, coverPath: row.cover || null,
      mode: 'schedule', scheduledAt: at ? at.toISOString() : null, targets
    } : null
  };
}

// check(input) is the post service's `check` (validation, files, daily caps against the database).
// Rows in one file also count against each other's daily caps.
async function preview(rows, { people, accounts, check, now = Date.now() }) {
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const prior = [];
  const out = [];
  for (const row of rows) {
    const { issues: pre, input } = rowToInput(row, { people, accounts, now });
    let issues = [...pre];
    let targetCount = 0;
    if (input) {
      const r = await check(input);
      issues = issues.concat(r.issues);
      targetCount = input.targets.length;
      const at = input.scheduledAt ? new Date(input.scheduledAt) : null;
      if (at && Number.isFinite(at.getTime())) {
        const cands = input.targets.map((t) => ({ account: accountById.get(t.socialAccountId), at })).filter((c) => c.account);
        for (const c of rules.checkDailyCaps(prior, cands)) if (!issues.some((i) => i.code === 'DAILY_CAP' && i.params && i.params.day === c.params.day && i.params.accountId === c.params.accountId)) issues.push(c);
        prior.push(...cands);
      }
    }
    const blocking = issues.filter((i) => i.code !== 'PLATFORM_NOT_CONNECTED');
    out.push({
      rowNumber: row.rowNumber, person: row.person, video: row.video, title: row.title, caption: row.caption, tags: row.tags,
      when: input && input.scheduledAt ? input.scheduledAt : null, targets: targetCount,
      platforms: input ? [...new Set(input.targets.map((t) => (accountById.get(t.socialAccountId) || {}).platform).filter(Boolean))] : [],
      issues, ok: blocking.length === 0 && Boolean(input), input
    });
  }
  return out;
}

function templateRows() {
  return [
    [...BASE_HEADERS, ...OVERRIDE_HEADERS],
    ['Ali', 'C:\\Videos\\ali-monday.mp4', '', 'Monday motivation', 'Start the week with one small win.', 'motivation, monday', '2026-12-21', '09:00', '', '', 'public', '', '', '', '', '', '', '', '', '', '', '', ''],
    ['Ali', 'C:\\Videos\\ali-tuesday.mp4', 'C:\\Videos\\ali-tuesday.jpg', 'Tuesday tip', 'One tip, thirty seconds.', 'tips', '2026-12-22', '18:30', 'A longer YouTube title for the same video', '', '', 'yes', '', '', '', '', '', '', 'yes', '', '', '', '']
  ].map((r) => { const w = BASE_HEADERS.length + OVERRIDE_HEADERS.length; while (r.length < w) r.push(''); return r.slice(0, w); });
}

module.exports = { parseRows, rowToInput, preview, templateRows, classifyHeader, parseDateCell, parseTimeCell, toLocalDate, MAX_ROWS, MAX_FILE_BYTES, BASE_HEADERS, OVERRIDE_HEADERS, PLATFORM_NAMES };
