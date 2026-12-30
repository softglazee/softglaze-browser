import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CHAPTERS, TOPICS, chaptersFor, needsOf, topicOfPath } from '../src/renderer/lib/guide.mjs';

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
  for (const [id, x] of Object.entries(TOPICS)) {
    const w = words.topics[id];
    assert.ok(w.what && w.when, id);
    assert.equal(Object.keys(w.points).length, x.points, id);
    for (const part of x.parts || []) assert.ok(page.includes(`data-guide="${part}"`), part);
  }
  assert.doesNotMatch(JSON.stringify(words), /[\u2013\u2014]/);
});

test('a member only gets chapters for pages in their menu, and needs follow the plan', () => {
  assert.deepEqual(chaptersFor((p) => ['/profiles', '/tools'].includes(p)).map((c) => [c.id, c.topics]), [['start', ['profiles']], ['browser', ['tools']]]);
  assert.deepEqual(needsOf('social', { guest: true, plan: false }), ['account', 'plan', 'addon']);
  assert.deepEqual(needsOf('social', { guest: false, plan: true }), ['addon']);
  assert.deepEqual(needsOf('members', { plan: true }), []);
});

test('the preview of using the app without an account is off in a normal build', () => {
  assert.match(read('lib/guest.mjs'), /VITE_GUEST_PREVIEW === '1'/);
  assert.ok(!fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8').includes('GUEST_PREVIEW'));
});

test('the New Profile form keeps its height beside the overview when the window is 1024 to 1279 wide', () => {
  // As a flex-1 child of a scrolling column it shrank to 0: no form and no Save button (found 31 Dec 2026).
  assert.match(read('pages/ProfilesPage.jsx'), /<div className="flex-1 lg:max-xl:flex-none bg-surface rounded border/);
});
