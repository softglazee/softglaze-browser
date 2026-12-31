import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CHAPTERS, TOPICS, chaptersFor, needsOf, startsOnProfiles, topicOfPath } from '../src/renderer/lib/guide.mjs';

const read = (p) => fs.readFileSync(new URL(`../src/renderer/${p}`, import.meta.url), 'utf8');
const words = JSON.parse(read('i18n/locales/en/guide.json'));
const shell = read('components/AppShell.jsx');

test('every menu item has a topic in exactly one chapter (the vendor page of the Super Admin is left out)', () => {
  const menu = [...shell.matchAll(/path: '(\/[a-z-]+)', labelKey: '([^']+)'/g)].map((m) => [m[1], m[2]]).filter(([p]) => p !== '/provider-status').concat([['/billing', 'nav.billing'], ['/settings', 'nav.settings']]);
  assert.deepEqual(menu.map(([p]) => p).sort(), Object.values(TOPICS).map((x) => x.path).sort());
  for (const [p, label] of menu) assert.equal(TOPICS[topicOfPath(p)].nav, label, 'the guide uses the menu\'s own name');
  const all = CHAPTERS.flatMap((c) => c.topics);
  assert.deepEqual([...all].sort(), Object.keys(TOPICS).sort());
  for (const c of CHAPTERS) assert.ok(c.topics.length <= 4 && words.chapters[c.id], c.id);
});

test('every topic has all its words, in simple characters, and the page parts it points at exist', () => {
  const page = read('pages/ProfilesPage.jsx');
  const tabs = read('components/social/SocialTabs.jsx');
  const ids = tabs.match(/SOCIAL_TABS = \[([^\]]+)\]/)[1].match(/[a-z]+/g);
  assert.ok(tabs.includes('data-guide={`social-tab-${id}`}'));
  const marked = (part) => page.includes(`data-guide="${part}"`) || ids.some((t) => part === `social-tab-${t}`);
  for (const [id, x] of Object.entries(TOPICS)) {
    const w = words.topics[id];
    assert.ok(w.what && w.when, id);
    assert.equal(Object.keys(w.points).length, x.points, id);
    for (const part of x.parts || []) assert.ok(marked(part), part);
  }
  assert.doesNotMatch(JSON.stringify(words), /[\u2013\u2014]/);
});

test('a member only gets chapters for pages in their menu, and needs follow the plan', () => {
  assert.deepEqual(chaptersFor((p) => ['/profiles', '/tools'].includes(p)).map((c) => [c.id, c.topics]), [['start', ['profiles']], ['browser', ['tools']]]);
  assert.deepEqual(needsOf('social', { plan: false }), ['plan', 'addon']);
  assert.deepEqual(needsOf('social', { plan: true }), ['addon']);
  assert.deepEqual(needsOf('social', { plan: true, trial: true }), [], 'the trial includes Social Publisher');
  assert.deepEqual(needsOf('addons', { plan: true, trial: true }), []);
  assert.deepEqual(chaptersFor((p) => p === '/cloud-phones').map((c) => c.topics), [['cloudPhones']]);
  assert.deepEqual(needsOf('members', { plan: true }), []);
});

test('a workspace with no profile and no first steps yet opens on Profiles, everybody else on the Dashboard', () => {
  assert.equal(startsOnProfiles({ onboardingDone: false }, [], '/dashboard'), true);
  assert.equal(startsOnProfiles({}, [], '/'), true);
  assert.equal(startsOnProfiles({ onboardingDone: true }, [], '/dashboard'), false);
  assert.equal(startsOnProfiles({}, [{ id: 1 }], '/dashboard'), false);
  assert.equal(startsOnProfiles({}, [], '/billing'), false, 'never pulls a person off another page');
  assert.equal(startsOnProfiles(null, [], '/dashboard'), false);
  assert.equal(startsOnProfiles({}, null, '/dashboard'), false);
  assert.match(shell, /license\.isPaid \|\| license\.isExempt \|\| license\.isTrial/, 'no "Needs Pro" badge during the trial');
});

test('arrows are mirrored in one place (index.css), so no second flip in the start page and the guide', () => {
  for (const f of ['components/Gate.jsx', 'components/SignInPanel.jsx', 'components/StartFlip.jsx', 'components/guide/GuideHost.jsx', 'components/guide/FirstSteps.jsx']) assert.doesNotMatch(read(f), /rtl:(rotate-180|-scale-x)/, f);
});

test('nobody uses the app without an account: no guest mode is left in the app', () => {
  const files = fs.readdirSync(new URL('../src/renderer/', import.meta.url), { recursive: true }).filter((f) => /\.(jsx?|mjs|css|json)$/.test(f));
  for (const f of files) assert.doesNotMatch(read(String(f).replaceAll('\\', '/')), /GUEST_PREVIEW|lib\/guest|guest\.(hint|gate|lock)|\bGuest(Bar|Gate|Lock)/, f);
});

test('the guide has every text in all 18 languages, with the same values and no long dashes', () => {
  const dir = new URL('../src/renderer/i18n/locales/', import.meta.url);
  const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? flat(v, `${p}${k}.`) : [[p + k, v]]));
  const langs = fs.readdirSync(dir);
  assert.equal(langs.length, 18);
  const vars = (v) => (v.match(/\{\{\w+\}\}/g) || []).sort().join();
  const en = flat(words);
  for (const l of langs) {
    const o = flat(JSON.parse(fs.readFileSync(new URL(`${l}/guide.json`, dir), 'utf8')));
    assert.deepEqual(o.map(([k]) => k), en.map(([k]) => k), l);
    o.forEach(([k, v], i) => { assert.ok(v.trim(), `${l} ${k}`); assert.equal(vars(v), vars(en[i][1]), `${l} ${k}`); assert.doesNotMatch(v, /[\u2013\u2014%]/, `${l} ${k}`); });
  }
});

test('the New Profile form keeps its height beside the overview when the window is 1024 to 1279 wide', () => {
  // As a flex-1 child of a scrolling column it shrank to 0: no form and no Save button (found 31 Dec 2026).
  assert.match(read('pages/ProfilesPage.jsx'), /<div className="flex-1 lg:max-xl:flex-none bg-surface rounded border/);
});
