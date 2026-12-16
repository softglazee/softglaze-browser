'use strict';
// The page the profile shows when a Social Publisher connect comes back to the app (src/main/social/loopback.js):
// a plain reason when it stopped, and the way back to the SoftGlaze window (softglaze://social).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startLoopback } = require('../src/main/social/loopback');

async function hit(query) {
  const loop = await startLoopback({ expectState: 'S1', timeoutMs: 5000 });
  const res = await fetch(`${loop.redirectUri}?${new URLSearchParams({ state: 'S1', ...query }).toString()}`);
  const html = await res.text();
  const answer = await loop.result;
  return { res, html, answer };
}

test('a stopped connection says why in plain words and offers the way back to the app', async () => {
  const { res, html, answer } = await hit({ error: 'no_instagram_account' });
  assert.equal(res.status, 200);
  assert.deepEqual(answer, { error: 'no_instagram_account' });
  assert.match(html, /Connection stopped/);
  assert.match(html, /No Instagram professional account was shared/);
  assert.match(html, /href="softglaze:\/\/social"/);
  assert.match(html, /http-equiv="refresh" content="1;url=softglaze:\/\/social"/, 'the page returns to the app by itself');
  assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
});

test('an unknown error code gets the general sentence, never the raw text as HTML', async () => {
  const { html } = await hit({ error: '<b>x</b>' });
  assert.match(html, /The connection did not finish/);
  assert.ok(!html.includes('<b>x</b>'));
});

test('a finished sign-in says it is almost done and goes back to the app', async () => {
  const { html, answer } = await hit({ code: 'abc123' });
  assert.deepEqual(answer, { code: 'abc123' });
  assert.match(html, /Almost done/);
  assert.match(html, /softglaze:\/\/social/);
});
