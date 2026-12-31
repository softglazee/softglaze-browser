'use strict';
// The first page of a new workspace (1.1.0): two cards that turn over to the sign-in buttons, no way into the app without
// an account, and a computer that had its free trial goes on to the Free plan by itself with a clear text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const R = path.join(__dirname, '..', 'src', 'renderer');
const read = (...p) => fs.readFileSync(path.join(R, ...p), 'utf8').replace(/\r\n/g, '\n');
const GATE = read('components', 'Gate.jsx');
const FLIP = read('components', 'StartFlip.jsx');
const PANEL = read('components', 'SignInPanel.jsx');
const LANGS = fs.readdirSync(path.join(R, 'i18n', 'locales'));
const loc = (l, ns) => JSON.parse(read('i18n', 'locales', l, `${ns}.json`));

test('the start page: a new workspace starts on the two cards, every other door is still there', () => {
  assert.match(GATE, /const \[entry, setEntry\] = useState\(null\);/);
  assert.match(GATE, /<StartFlip door=\{entry\} onDoor=\{setEntry\}>/);
  assert.match(GATE, /setPhase\('register'\); setStep\('choose'\); setEntry\(null\);/, '"Create one" opens the two cards again');
  assert.match(GATE, /onPasswordLogin=\{/);
  assert.match(GATE, /onMoreOptions=\{/);
  for (const phase of ['login', 'pick', 'confirm', 'confirmMember', 'plan', 'banned']) assert.ok(GATE.includes(`phase === '${phase}'`), phase);
});

test('the turn: one side in the page at a time, inert while it turns, focus moves, and calm without motion', () => {
  assert.match(FLIP, /\{door \? \(/);
  assert.match(FLIP, /inert=\{turn === 'out'\}/);
  assert.match(FLIP, /if \(turn\) return;/, 'a double press does nothing');
  assert.match(FLIP, /if \(calm\(\)\) \{ onDoor\(next\); return; \}/);
  assert.match(FLIP, /door \? side\.current : cards\.current\[from\]/, 'Back returns the focus to the card');
  assert.match(FLIP, /timers\.current\.forEach\(clearTimeout\)/);
  assert.match(PANEL, /onBack/);
  assert.match(read('index.css'), /prefers-reduced-motion/);
});

test('a used trial: the plan step chooses Free by itself and says so; other failures stay red', async () => {
  const f = await import(pathToFileURL(path.join(R, 'lib', 'signupFlow.mjs')).href);
  assert.equal(f.trialAlreadyUsed({ code: 'TRIAL_USED' }), true);
  for (const e of [null, {}, { code: 'TRIAL_OFFLINE' }, { code: 'TRIAL_VERIFY_EMAIL' }, { code: 'TRIAL_FAILED' }]) assert.equal(f.trialAlreadyUsed(e), false);
  assert.match(GATE, /await softglazeApi\.license\.chooseFree\(\);[^\n]*setPhase\('trialUsed'\);/);
  assert.equal((GATE.match(/if \(trialAlreadyUsed\(e\)\) \{ await freeAfterUsedTrial\(e\); return; \}/g) || []).length, 2, 'the first start and the resent code');
  assert.match(GATE, /catch \(_\) \{ setTrialErr\(errorText\(t, e, 'errors\.trialFailed'\)\); \}/, 'if Free is refused, the reason stays on the plan step');
  // The server's three answers (computer, email, network) are one app code.
  const { mapped } = { mapped: fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'serverErrors.js'), 'utf8') };
  assert.match(mapped, /trial_used: 'TRIAL_USED'/);
});

test('all 18 languages have the start page, the used trial text and the Apple button; no long dashes, no trial promise without "if"', () => {
  assert.equal(LANGS.length, 18);
  for (const l of LANGS) {
    const g = loc(l, 'gate'); const s = loc(l, 'signin');
    const texts = [...['title', 'body', 'newTitle', 'newBody', 'returningTitle', 'returningBody', 'note'].map((k) => g.start[k]), g.plan.trialUsedTitle, g.plan.trialUsedBody, g.plan.trialUsedOpen, s.choose.apple];
    for (const x of texts) { assert.ok(x && x.trim(), l); assert.doesNotMatch(x, /[\u2013\u2014]/, l); }
    assert.match(g.start.newBody, /25/, l);
    assert.doesNotMatch(g.start.newBody, /Pro\b|7/, `${l}: the card itself promises no trial`);
    assert.match(s.choose.apple, /Apple/, l);
    assert.equal(s.account.apple, 'Apple', l);
    for (const k of ['entryLabel', 'entryNew', 'entryReturning']) assert.equal(s.choose[k], undefined, `${l}: old tab text`);
  }
});

test('Apple is drawn wherever the other providers are, with its own look in dark and light', () => {
  assert.match(PANEL, /providerButtons\(info, /);
  assert.match(PANEL, /hostOs/);
  assert.match(PANEL, /apple:/);
  assert.match(read('components', 'SignInMethodsCard.jsx'), /ProviderMark/);
  assert.ok((read('index.css').match(/--apple-btn-/g) || []).length >= 4);
  assert.doesNotMatch(PANEL + GATE, /tiktok/i);
});

test('the release notes of this version are in the repo, go into latest.yml, and fit what the app shows', () => {
  const root = path.join(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.build.releaseInfo.releaseNotesFile, `docs/release-notes/${pkg.version}.md`);
  const notes = fs.readFileSync(path.join(root, pkg.build.releaseInfo.releaseNotesFile), 'utf8').replace(/\r\n/g, '\n').trim();
  const { parseRelease } = require('../src/main/releaseNotice');
  const shown = parseRelease(JSON.stringify({ version: pkg.version, url: 'https://browser.softglaze.com/download', notes }));
  assert.equal(shown.notes, notes, 'not cut and nothing removed');
  assert.ok(notes.includes(pkg.version));
  assert.doesNotMatch(notes, /[\u2013\u2014]/);
});
