'use strict';
// puppeteer's page.authenticate() is wired per page, so a new tab or popup sends its first request
// before auth and gets a 407 (and looks like a bot). This relay on 127.0.0.1 takes no auth and adds
// Proxy-Authorization upstream (CONNECT and plain HTTP); returns { port, close } like socksRelay.
// An HTTPS proxy (type 'HTTPS') is reached over TLS, with its certificate checked as Chrome checks it,
// so a browser that can only speak plain HTTP to a proxy (Firefox) can use one through this relay too.
const net = require('node:net');
const tls = require('node:tls');
const http = require('node:http');
const https = require('node:https');

const MAX_RETRIES = 5;        // fresh upstream tunnels tried after the first one fails before any destination byte (measured 9 Dec on DataImpulse UK: some exits reset up to 6 tunnels in a row right after the TLS ClientHello)
const MAX_CAPTURE = 65536;    // client bytes kept for replay (a TLS ClientHello is ~0.5-2 KB)
const RETRY_BASE_MS = 150;
const RETRY_JITTER_MS = 250;

// options.onBlocked({ host, status, reason }): the upstream refused a CONNECT with a definitive 4xx
// (e.g. 403 SITE_PERMANENTLY_BLOCKED): once per host.
function startHttpAuthRelay({ host, port, username, password, type, onBlocked }) {
  return new Promise((resolve, reject) => {
    const upstreamHost = String(host);
    const upstreamPort = Number(port);
    const secure = String(type || '').toUpperCase() === 'HTTPS';
    const servername = net.isIP(upstreamHost) ? undefined : upstreamHost;
    // No credentials (an HTTPS proxy relayed only for its TLS): send no Proxy-Authorization at all.
    const authHeader = (username || password)
      ? 'Basic ' + Buffer.from(`${username || ''}:${password || ''}`, 'utf8').toString('base64')
      : null;
    const withAuth = (headers) => (authHeader ? { ...headers, 'Proxy-Authorization': authHeader } : { ...headers });
    const open = new Set(); // every live socket, destroyed on close()
    const blockedHosts = new Set();

    const track = (s) => {
      if (!s) return;
      open.add(s);
      s.once('close', () => open.delete(s));
    };

    const server = http.createServer();
    // Track every inbound client socket (covers both plain-HTTP requests and CONNECT).
    server.on('connection', (socket) => track(socket));

    // Plain HTTP: Chromium sends the absolute-form URI (GET http://site/… HTTP/1.1) to
    // the proxy. Forward it verbatim to the upstream with Proxy-Authorization added.
    server.on('request', (creq, cres) => {
      const upstreamReq = (secure ? https : http).request({
        host: upstreamHost,
        port: upstreamPort,
        method: creq.method,
        path: creq.url, // absolute URI - the upstream proxy resolves it
        headers: withAuth(creq.headers),
        ...(secure ? { servername } : {})
      });
      upstreamReq.on('socket', (s) => track(s));
      upstreamReq.on('error', () => {
        try { if (!cres.headersSent) cres.writeHead(502); } catch (e) {}
        try { cres.end(); } catch (e) {}
      });
      upstreamReq.on('response', (ures) => {
        try { cres.writeHead(ures.statusCode || 502, ures.headers); } catch (e) {}
        ures.pipe(cres);
      });
      creq.on('error', () => { try { upstreamReq.destroy(); } catch (e) {} });
      creq.pipe(upstreamReq);
    });

    // CONNECT tunnel (HTTPS and anything else). Open a raw socket to the upstream proxy, issue our own
    // CONNECT with Proxy-Authorization, and on its 2xx reply splice the two. Residential exits often drop
    // a tunnel right after "200" before the destination sends a byte, and Chrome does not retry that, so
    // until the first destination byte arrives the client's bytes (the TLS ClientHello) are kept, and a
    // dead tunnel is rebuilt on a fresh upstream connection and the bytes replayed (MAX_RETRIES times).
    server.on('connect', (creq, clientSocket, head) => {
      const target = creq.url;
      let retries = 0;
      let up = null;            // current upstream socket
      let established = false;  // "200 Connection established" already sent to the client
      let destSeen = false;     // the destination has sent at least one byte: plain pipe from now on
      let ready = false;        // the current upstream accepted our CONNECT and got the replay
      let finished = false;     // client gone or relay torn down: no more retries
      let captured = [];
      let capturedLen = 0;
      let capturing = true;     // false once more than MAX_CAPTURE bytes were sent: cannot replay

      const closeAll = () => {
        finished = true;
        try { clientSocket.destroy(); } catch (e) {}
        if (up) { try { up.destroy(); } catch (e) {} }
      };
      const writeUp = (chunk) => {
        if (!up || !ready) return;
        try { if (up.write(chunk) === false) { clientSocket.pause(); up.once('drain', () => clientSocket.resume()); } } catch (e) {}
      };

      clientSocket.on('error', () => closeAll());
      clientSocket.on('close', () => closeAll());
      clientSocket.on('end', () => { if (up && ready) { try { up.end(); } catch (e) {} } });
      clientSocket.on('data', (chunk) => {
        if (!destSeen && capturing) {
          capturedLen += chunk.length;
          if (capturedLen > MAX_CAPTURE) {
            captured = []; capturing = false;
            if (!ready) { closeAll(); return; } // too much before the tunnel is up: cannot hold it
          } else {
            captured.push(chunk);
          }
        }
        writeUp(chunk);
      });
      if (head && head.length) clientSocket.emit('data', head);

      const reportBlocked = (status, reason) => {
        if (typeof onBlocked !== 'function') return;
        const hostName = String(target).replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
        if (blockedHosts.has(hostName)) return;
        blockedHosts.add(hostName);
        try { onBlocked({ host: hostName, status, reason }); } catch (e) {}
      };

      // The upstream could not give the client a tunnel at all (or lost it before any destination byte).
      const retryOrGiveUp = (failure) => {
        if (finished) return;
        const canReplay = !destSeen && (capturing || !established);
        if (canReplay && retries < MAX_RETRIES && !failure.definitive) {
          retries += 1;
          up = null; ready = false;
          setTimeout(() => { if (!finished) attempt(); }, RETRY_BASE_MS + Math.floor(Math.random() * RETRY_JITTER_MS));
          return;
        }
        if (!established) {
          const line = failure.status === 403 || failure.status === 451 ? `HTTP/1.1 ${failure.status} ${failure.status === 403 ? 'Forbidden' : 'Unavailable For Legal Reasons'}\r\n\r\n` : 'HTTP/1.1 502 Bad Gateway\r\n\r\n';
          try { clientSocket.write(line); } catch (e) {}
          try { clientSocket.end(); } catch (e) {}
        }
        closeAll();
      };

      function attempt() {
        const upstream = secure
          ? tls.connect({ host: upstreamHost, port: upstreamPort, servername })
          : net.connect(upstreamPort, upstreamHost);
        track(upstream);
        up = upstream;
        ready = false;
        let ubuf = Buffer.alloc(0);
        let replied = false;
        let gone = false;
        upstream.setTimeout(20000, () => { try { upstream.destroy(); } catch (e) {} });
        upstream.on('error', () => {});
        const onGone = () => {
          if (gone) return;
          gone = true;
          try { upstream.destroy(); } catch (e) {}
          if (up !== upstream) return; // superseded
          if (destSeen) { try { clientSocket.end(); } catch (e) {} return; }
          retryOrGiveUp({ definitive: false });
        };
        upstream.on('close', onGone);
        upstream.on('end', () => { if (!destSeen) onGone(); else { try { clientSocket.end(); } catch (e) {} } });
        upstream.on(secure ? 'secureConnect' : 'connect', () => {
          upstream.write(
            `CONNECT ${target} HTTP/1.1\r\n` +
            `Host: ${target}\r\n` +
            (authHeader ? `Proxy-Authorization: ${authHeader}\r\n` : '') +
            `\r\n`
          );
        });
        const onDestData = (chunk) => {
          if (!destSeen) { destSeen = true; captured = []; capturedLen = 0; capturing = false; }
          try { if (clientSocket.write(chunk) === false) { upstream.pause(); clientSocket.once('drain', () => upstream.resume()); } } catch (e) {}
        };
        // Buffer the upstream's CONNECT reply until the header terminator, then splice.
        const onReply = (chunk) => {
          ubuf = Buffer.concat([ubuf, chunk]);
          const end = ubuf.indexOf('\r\n\r\n');
          if (end === -1) {
            if (ubuf.length > 65536) { try { upstream.destroy(); } catch (e) {} } // runaway header
            return;
          }
          upstream.removeListener('data', onReply);
          replied = true;
          const statusLine = ubuf.slice(0, ubuf.indexOf('\r\n')).toString('latin1');
          const m = /^HTTP\/1\.[01]\s+(\d{3})\b\s*(.*)$/.exec(statusLine);
          const status = m ? Number(m[1]) : 0;
          if (!(status >= 200 && status < 300)) {
            // 4xx (not 407) is the provider's answer about this site: definitive, shown to the user.
            // Anything else (5xx, garbage) may be a flaky exit: retry.
            const definitive = status >= 400 && status < 500;
            if (definitive && status !== 407) reportBlocked(status, (m && m[2] ? m[2].trim() : '') || `HTTP ${status}`);
            gone = true;
            try { upstream.destroy(); } catch (e) {}
            if (up === upstream) retryOrGiveUp({ definitive, status });
            return;
          }
          upstream.setTimeout(0);
          if (!established) {
            established = true;
            try { clientSocket.write('HTTP/1.1 200 Connection established\r\n\r\n'); } catch (e) {}
          }
          ready = true;
          for (const c of captured) { try { upstream.write(c); } catch (e) {} } // replay what the client already sent
          const leftover = ubuf.slice(end + 4); // bytes after the reply belong to the tunnel
          ubuf = Buffer.alloc(0);
          upstream.on('data', onDestData);
          if (leftover.length) onDestData(leftover);
        };
        upstream.on('data', onReply);
      }

      attempt();
    });

    server.on('clientError', (err, socket) => { try { socket.destroy(); } catch (e) {} });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () => {
          try { server.close(); } catch (e) {}
          for (const s of open) { try { s.destroy(); } catch (e) {} }
          open.clear();
        }
      });
    });
  });
}

module.exports = { startHttpAuthRelay };
