'use strict';
// The secret guard: what it catches, what it leaves alone, that masking reuses the app's mask, and that
// the send path enforces it in main (a changed page cannot skip it).
const test = require('node:test');
const assert = require('node:assert/strict');
const { scan } = require('../src/main/team/secretGuard');
const { SECRET_MASK } = require('../src/main/profileRedaction');
const { createHarness } = require('./helpers/teamHarness');

const kinds = (t, o) => scan(t, o).findings.map((f) => f.type);

test('proxy lines and URLs with a password are caught and only the password is masked', () => {
  assert.deepEqual(kinds('use gate.example.com:8080:bob:hunter22 please'), ['proxy']);
  assert.equal(scan('gate.example.com:8080:bob:hunter22').masked, `gate.example.com:8080:bob:${SECRET_MASK}`);
  assert.equal(scan('1.2.3.4:3128:user:pa55word').masked, `1.2.3.4:3128:user:${SECRET_MASK}`);
  assert.equal(scan('socks5://alice:p4ss@1.2.3.4:1080').masked, `socks5://alice:${SECRET_MASK}@1.2.3.4:1080`);
  assert.equal(scan('alice:p4ssw0rd@proxy.example.com:3128').masked, `alice:${SECRET_MASK}@proxy.example.com:3128`);
  assert.deepEqual(kinds('bob:hunter22:gate.example.com:8080'), ['proxy']);
  assert.deepEqual(kinds('gate.example.com:8080'), [], 'host:port alone is fine to share');
});

test('API keys, tokens and passwords written next to their label', () => {
  for (const t of ['api_key=abcDEF123456xyz', 'token: 9f8e7d6c5b4a', 'Authorization: Bearer abcdefghijklmnop1234', 'sk-abcdefghijklmnopqrstuvwxyz123456',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'AKIAABCDEFGHIJKLMNOP', 'password: Sup3rSecret!', 'pwd=hunter22',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk']) {
    assert.ok(kinds(t).length >= 1, t);
    assert.ok(scan(t).masked.includes(SECRET_MASK), t);
  }
  assert.equal(scan('password: Sup3rSecret!').masked, `password: ${SECRET_MASK}`);
});

test('2FA seeds and card numbers', () => {
  assert.deepEqual(kinds('seed JBSWY3DPEHPK3PXP'), ['twoFa']);
  assert.deepEqual(kinds('JBSWY3DPEHPK3PXP'), ['twoFa']);
  assert.equal(scan('otpauth://totp/Shop:me?secret=JBSWY3DPEHPK3PXP&issuer=Shop').masked.includes('JBSWY3DPEHPK3PXP'), false);
  assert.deepEqual(kinds('2fa key: abcd efgh ijkl mnop'), ['twoFa']);
  assert.deepEqual(kinds('card 4111 1111 1111 1111 thanks'), ['card']);
  assert.deepEqual(kinds('4111-1111-1111-1111'), ['card']);
  assert.deepEqual(kinds('order 4111 1111 1111 1112'), [], 'fails the Luhn check, so it is not a card');
});

test('ordinary chat is left alone', () => {
  for (const t of ['Please warm up profile 12 at 10:30 tomorrow', 'uuid 123e4567-e89b-12d3-a456-426614174000', 'The authenticator application is working fine today',
    'meet at 12:30:45:10 ok', 'see https://example.com/path/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1B', 'call 0300 1234567', 'Proxy gate.example.com:8080 is slow', 'the password was reset yesterday']) {
    assert.deepEqual(kinds(t), [], t);
  }
});

test('stored secrets (vault, proxy passwords, 2FA seeds) are matched exactly', () => {
  const r = scan('the login is hunter2xx for shop', { known: ['hunter2xx', 'abc'] });
  assert.equal(r.masked, `the login is ${SECRET_MASK} for shop`);
  assert.equal(scan('abc').findings.length, 0);
});

test('main refuses a message with a secret unless it is masked, in channels, threads, edits, handoff and announcements', async () => {
  const h = createHarness({ known: ['VaultPass-9981'] }); const s = h.service;
  const general = (await s.listConversations(h.as(4))).channels[0];
  const bad = 'proxy gate.example.com:8080:bob:hunter22';
  await assert.rejects(s.send(h.as(4), { conversationId: general.id, body: bad }), (e) => e.code === 'SECRET_GUARD' && e.kinds[0] === 'proxy');
  await assert.rejects(s.send(h.as(4), { subjectType: 'profile', subjectId: 1, body: 'pw is VaultPass-9981' }), (e) => e.code === 'SECRET_GUARD');
  await assert.rejects(s.send(h.as(2), { kind: 'handoff', body: bad }), (e) => e.code === 'SECRET_GUARD');
  await assert.rejects(s.send(h.as(2), { kind: 'announcement', body: bad }), (e) => e.code === 'SECRET_GUARD');
  const ok = await s.send(h.as(4), { conversationId: general.id, body: bad, secrets: 'mask' });
  assert.equal(ok.body, `proxy gate.example.com:8080:bob:${SECRET_MASK}`);
  const stored = await h.db.get('SELECT "body", "bodyFold" FROM "Message" WHERE "id" = ?', [ok.id]);
  assert.equal(stored.body.includes('hunter22'), false);
  assert.equal(stored.bodyFold.includes('hunter22'), false, 'the search copy never holds it either');
  await assert.rejects(s.editMessage(h.as(4), { id: ok.id, body: 'now with sk-abcdefghijklmnopqrstuvwxyz123456' }), (e) => e.code === 'SECRET_GUARD');
  await assert.rejects(s.send(h.as(4), { conversationId: general.id, body: 'x', cards: [{ type: 'url', url: 'https://example.com/?api_key=abcdef123456' }] }), (e) => e.code === 'SECRET_GUARD');
  const pre = await s.precheck(h.as(4), { body: bad });
  assert.deepEqual(pre.kinds, ['proxy']);
  assert.equal(JSON.stringify(pre).includes('hunter22') && !pre.masked.includes('hunter22'), false, 'the preview carries only positions and the masked text');
});

test('a share card holds only a type and an id, never a title, proxy address or secret', async () => {
  const h = createHarness(); const s = h.service;
  const general = (await s.listConversations(h.as(4))).channels[0];
  const m = await s.send(h.as(4), { conversationId: general.id, body: 'see', cards: [{ type: 'proxy', id: 1, title: 'x:y:user:pw', password: 'pw' }, { type: 'profile', id: 1, proxyInfoString: 'h:1:u:p' }] });
  const row = await h.db.get('SELECT "cardsJson" FROM "Message" WHERE "id" = ?', [m.id]);
  assert.deepEqual(JSON.parse(row.cardsJson), [{ type: 'proxy', id: 1 }, { type: 'profile', id: 1 }]);
});
