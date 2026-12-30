'use strict';
// Social Publisher Home, Calendar and Accounts helpers.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'lib', 'socialDash.mjs')).href);
const post = (o) => ({ id: 1, status: 'scheduled', targets: [{ status: 'queued', platform: 'x' }], ...o });

test('month pages are whole weeks from the first day of the week', async () => {
  const { monthDays } = await load();
  for (const first of [1, 6, 7]) for (let m = 0; m < 24; m += 1) {
    const y = 2026 + Math.floor(m / 12); const d = monthDays(y, m % 12, first);
    assert.strictEqual(d.length % 7, 0);
    assert.strictEqual(d[0].date.getDay(), first % 7);
    assert.strictEqual(d.filter((x) => x.inMonth).length, new Date(y, (m % 12) + 1, 0).getDate());
    assert.strictEqual(new Set(d.map((x) => x.key)).size, d.length);
  }
});

test('in the last days of a month the calendar opens on the page that shows the days ahead', async () => {
  const { startMonth, monthDays, dayKey } = await load();
  assert.strictEqual(startMonth(1, new Date(2026, 11, 31)).getMonth(), 0);
  assert.strictEqual(startMonth(1, new Date(2026, 11, 15)).getMonth(), 11);
  for (let i = 0; i < 400; i += 1) { const now = new Date(2026, 0, 1 + i); const m = startMonth(1, now); assert.ok(monthDays(m.getFullYear(), m.getMonth(), 1).some((d) => d.key === dayKey(now)), 'today is always on the page'); }
});

test('moving keeps the time, refuses the past, and only a waiting post moves', async () => {
  const { movedTo, canMove } = await load();
  const at = new Date(2027, 0, 3, 18, 30).toISOString();
  assert.strictEqual(movedTo(at, '2027-01-05', new Date(2027, 0, 1).getTime()), new Date(2027, 0, 5, 18, 30).toISOString());
  assert.strictEqual(movedTo(at, '2027-01-01', new Date(2027, 0, 1, 19).getTime()), null);
  assert.strictEqual(canMove(post()), true);
  assert.strictEqual(canMove(post({ status: 'draft' })), false, 'dragging a draft would schedule it');
  assert.strictEqual(canMove(post({ targets: [{ status: 'published' }, { status: 'queued' }] })), false);
});

test('tones, change against the period before, and the chart top', async () => {
  const { postTone, change, niceMax } = await load();
  assert.deepStrictEqual([post(), post({ status: 'draft' }), post({ status: 'done' }), post({ status: 'partial' }), post({ targets: [{ status: 'failed' }] })].map(postTone), ['scheduled', 'draft', 'published', 'failed', 'failed']);
  assert.strictEqual(change(118, 100), 0.18);
  assert.strictEqual(change(5, 0), null);
  for (const n of [0, 1, 3, 7, 9, 41, 99, 830, 12345]) { const t = niceMax(n); assert.ok(t >= n && Number.isInteger(t / 2), `${n} -> ${t}`); }
});

test('a post for several people is split into one per person; accounts without a person are left out', async () => {
  const { splitByPerson } = await load();
  const by = new Map([[1, { profileId: 10 }], [2, { profileId: 11 }], [3, { profileId: 10 }], [4, { profileId: null }]]);
  const r = splitByPerson({ 1: { on: true }, 2: { on: true }, 3: { on: false }, 4: { on: true }, 9: { on: true } }, by);
  assert.deepStrictEqual(r, [{ profileId: 10, platforms: { 1: { on: true } } }, { profileId: 11, platforms: { 2: { on: true } } }]);
});

test('every language has the new texts, with the same keys as English', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer', 'i18n', 'locales');
  const keys = (c) => { const j = JSON.parse(fs.readFileSync(path.join(dir, c, 'socialDash.json'), 'utf8')); return Object.entries(j).flatMap(([a, o]) => Object.keys(o).map((b) => `${a}.${b}`)); };
  for (const c of fs.readdirSync(dir)) assert.deepStrictEqual(keys(c), keys('en'), c);
});

test('the week board: empty days, and drafts that could fill them', async () => {
  const { weekOf, fillIdeas, recentEvents } = await load();
  const days = ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'];
  const at = (d, h) => new Date(2027, 0, d, h).toISOString();
  const T = (id, status = 'queued') => [{ socialAccountId: id, status, platform: 'x' }];
  const P = (id, profileId, status, d, targets) => ({ id, profileId, status, scheduledAt: d == null ? null : at(d, 9), videoPath: 'v', targets });
  const posts = [P(1, 10, 'scheduled', 2, T(1)), P(2, 10, 'draft', null, T(1)), P(3, 10, 'draft', 20, T(1)), P(4, 11, 'draft', null, T(2)), P(5, 10, 'draft', 3, T(1)), P(6, 11, 'failed', 2, T(2, 'failed')), P(7, 10, 'draft', null, []), P(8, 12, 'draft', null, T(3, 'published'))];
  const week = weekOf([{ id: 10 }, { id: 11 }, { id: 12 }], posts, days);
  assert.deepStrictEqual(week.map((w) => w.empty), [['2027-01-03', '2027-01-04'], ['2027-01-02', '2027-01-03', '2027-01-04'], ['2027-01-02', '2027-01-03', '2027-01-04']], 'today is not counted; drafts and failed posts do not fill a day');
  const acc = new Map([[1, { status: 'connected' }], [2, { status: 'needs_reconnect' }], [3, { status: 'connected' }]]);
  const ideas = fillIdeas(week, posts, acc, days);
  assert.deepStrictEqual(ideas.map((i) => [i.post.id, i.at]), [[2, at(3, 18)], [3, at(4, 9)]], 'no reconnect-first account, no half-posted draft, no draft already on this week');
  assert.deepStrictEqual(recentEvents([{ ...posts[5], createdAt: at(1, 1) }]).map((e) => [e.kind, e.platforms.join()]), [['failed', 'x'], ['added', 'x']]);
});

test('a member switch stores only what is off, so a later promotion is not held back', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/components/social/MemberAccess.jsx'), 'utf8');
  assert.match(src, /v === false && rankOf\(member\.role\) >= \(ACTION_MIN_RANK\[k\] \|\| 0\)/);
});
