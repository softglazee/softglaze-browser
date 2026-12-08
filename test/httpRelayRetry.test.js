'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { startHttpAuthRelay } = require('../src/main/httpRelay.js');

// A fake upstream HTTP proxy. `script(n, sock, target)` decides what the n-th CONNECT does.
function fakeUpstream(script) {
  let n = 0;
  const seen = [];
  const server = net.createServer((sock) => {
    sock.on('error', () => {});
    let buf = Buffer.alloc(0);
    const onData = (c) => {
      buf = Buffer.concat([buf, c]);
      if (buf.indexOf('\r\n\r\n') === -1) return;
      sock.removeListener('data', onData);
      const head = buf.toString('latin1');
      seen.push(head);
      const target = /^CONNECT (\S+)/.exec(head)[1];
      script(++n, sock, target);
    };
    sock.on('data', onData);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port, seen, count: () => n })));
}

// Echo-style destination: replies "ECHO:<bytes>" to the first bytes it gets.
const destination = (sock) => {
  sock.once('data', (d) => sock.write(`ECHO:${d.toString()}`));
};

function connectViaRelay(relayPort, target, payload) {
  return new Promise((resolve) => {
    const s = net.connect(relayPort, '127.0.0.1');
    let buf = '';
    let sent = false;
    let idle = null;
    s.on('data', (d) => {
      if (sent) { clearTimeout(idle); idle = setTimeout(() => s.destroy(), 300); }
      buf += d.toString('latin1');
      if (!sent && buf.includes('\r\n\r\n') && /^HTTP\/1\.1 200/.test(buf)) {
        sent = true; buf = '';
        s.write(payload);
      }
    });
    s.on('error', () => {});
    s.on('close', () => resolve({ buf, sent }));
    s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    setTimeout(() => s.destroy(), 6000).unref();
  });
}

test('tunnel dropped right after 200 is rebuilt and the ClientHello replayed', async () => {
  const up = await fakeUpstream((n, sock) => {
    sock.write('HTTP/1.1 200 Connection established\r\n\r\n');
    if (n === 1) { sock.destroy(); return; } // exit node drops the tunnel before any destination byte
    destination(sock);
  });
  const relay = await startHttpAuthRelay({ host: '127.0.0.1', port: up.port, username: 'u', password: 'p' });
  const r = await connectViaRelay(relay.port, 'example.com:443', 'HELLO');
  assert.equal(r.buf.startsWith('ECHO:HELLO'), true, JSON.stringify(r));
  assert.equal(up.count(), 2);
  assert.match(up.seen[0], /Proxy-Authorization: Basic /);
  relay.close(); up.server.close();
});

test('upstream connect failures before the 200 are retried, at most five times', async () => {
  const up = await fakeUpstream((n, sock) => { sock.write('HTTP/1.1 502 Bad Gateway\r\n\r\n'); sock.destroy(); });
  const relay = await startHttpAuthRelay({ host: '127.0.0.1', port: up.port, username: 'u', password: 'p' });
  const r = await connectViaRelay(relay.port, 'example.com:443', 'X');
  assert.match(r.buf, /^HTTP\/1\.1 502/);
  assert.equal(up.count(), 6, '1 try + 5 retries');
  relay.close(); up.server.close();
});

test('403 from the provider is passed through, not retried, and reported once per host', async () => {
  const up = await fakeUpstream((n, sock) => { sock.write('HTTP/1.1 403 SITE_PERMANENTLY_BLOCKED\r\nContent-Length: 0\r\n\r\n'); sock.destroy(); });
  const blocked = [];
  const relay = await startHttpAuthRelay({ host: '127.0.0.1', port: up.port, username: 'u', password: 'p', onBlocked: (b) => blocked.push(b) });
  const a = await connectViaRelay(relay.port, 'www.paypal.com:443', 'X');
  const b = await connectViaRelay(relay.port, 'www.paypal.com:443', 'X');
  assert.match(a.buf, /^HTTP\/1\.1 403 Forbidden/);
  assert.match(b.buf, /^HTTP\/1\.1 403 Forbidden/);
  assert.equal(up.count(), 2, 'one upstream attempt per client CONNECT');
  assert.deepEqual(blocked, [{ host: 'www.paypal.com', status: 403, reason: 'SITE_PERMANENTLY_BLOCKED' }]);
  relay.close(); up.server.close();
});

test('407 is not retried and not reported as a site block', async () => {
  const up = await fakeUpstream((n, sock) => { sock.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'); sock.destroy(); });
  const blocked = [];
  const relay = await startHttpAuthRelay({ host: '127.0.0.1', port: up.port, username: 'u', password: 'p', onBlocked: (b) => blocked.push(b) });
  const r = await connectViaRelay(relay.port, 'example.com:443', 'X');
  assert.match(r.buf, /^HTTP\/1\.1 502/);
  assert.equal(up.count(), 1);
  assert.equal(blocked.length, 0);
  relay.close(); up.server.close();
});

test('once the destination has sent a byte the tunnel is a plain pipe (no retry)', async () => {
  const up = await fakeUpstream((n, sock) => {
    sock.write('HTTP/1.1 200 Connection established\r\n\r\n');
    sock.once('data', () => { sock.write('PART1'); setTimeout(() => sock.destroy(), 50); });
  });
  const relay = await startHttpAuthRelay({ host: '127.0.0.1', port: up.port, username: 'u', password: 'p' });
  const r = await connectViaRelay(relay.port, 'example.com:443', 'HELLO');
  assert.equal(r.buf, 'PART1');
  assert.equal(up.count(), 1);
  relay.close(); up.server.close();
});
