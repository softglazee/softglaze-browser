'use strict';
// The app's own one-shot OAuth return addresses (http://127.0.0.1:<port>/<path>, RFC 8252 7.3) while they
// wait for the browser. Profiles block the local network by default (browserEngine localNetworkGuard), and
// that block also stopped the platform's redirect back to the app: "ERR_ADDRESS_UNREACHABLE" on
// 127.0.0.1:<port>/callback after the person pressed Allow. Only an address that is open right now, on
// exactly its port and path, is let through; it is removed as soon as its listener closes.
const open = new Map(); // port -> path

function allow(port, path) {
  const p = Number(port);
  if (Number.isInteger(p) && p > 0 && p < 65536 && typeof path === 'string' && path.startsWith('/')) open.set(p, path);
}

function release(port) { open.delete(Number(port)); }

function isAllowed(url) {
  let u;
  try { u = new URL(String(url || '')); } catch (e) { return false; }
  if (u.protocol !== 'http:') return false;
  if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return false;
  const port = Number(u.port);
  return open.has(port) && open.get(port) === u.pathname;
}

module.exports = { allow, release, isAllowed, _openForTests: open };
