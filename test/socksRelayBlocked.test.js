'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { startSocksAuthRelay } = require('../src/main/socksRelay.js');

test('SOCKS reply 0x02 (not allowed) is reported once per host and forwarded verbatim', async () => {
  const up = net.createServer((s) => {
    s.on('error', () => {});
    let stage = 0;
    s.on('data', () => {
      stage++;
      if (stage === 1) s.write(Buffer.from([5, 2]));
      else if (stage === 2) s.write(Buffer.from([1, 0]));
      else s.write(Buffer.from([5, 2, 0, 1, 0, 0, 0, 0, 0, 0]));
    });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const blocked = [];
  const relay = await startSocksAuthRelay({ host: '127.0.0.1', port: up.address().port, username: 'u', password: 'p', onBlocked: (b) => blocked.push(b) });
  const once = () => new Promise((resolve) => {
    const c = net.connect(relay.port, '127.0.0.1');
    let step = 0; let reply = Buffer.alloc(0);
    c.on('error', () => {});
    c.on('data', (d) => {
      if (step === 0) { step = 1; const host = Buffer.from('www.paypal.com'); c.write(Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, Buffer.from([1, 187])])); return; }
      reply = Buffer.concat([reply, d]); resolve(reply); c.destroy();
    });
    c.write(Buffer.from([5, 1, 0]));
  });
  const r1 = await once(); const r2 = await once();
  assert.equal(r1[1], 2); assert.equal(r2[1], 2);
  assert.deepEqual(blocked, [{ host: 'www.paypal.com', status: 2, reason: 'connection not allowed by ruleset' }]);
  relay.close(); up.close();
});
