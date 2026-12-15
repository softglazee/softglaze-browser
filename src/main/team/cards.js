'use strict';
// Share cards. A message stores only what a card points at ({type, id} or a link), never a title or a
// secret. When someone reads the message the card is drawn for THAT reader from their own rights: the
// title and details of a profile they can see, "You don't have access" with a Request access button for
// one they can't, "no longer exists" for a deleted one. Proxy addresses go through the app's own
// masking, so a card never shows a password or username.

const { maskProxyInfoString } = require('../profileRedaction');

const ENTITY_TYPES = Object.freeze(['profile', 'proxy', 'group', 'macro']);
const MAX_CARDS = 6;
const MAX_URL = 2000;

function safeUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch (e) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  u.username = '';
  u.password = '';
  const out = u.toString();
  return out.length > MAX_URL ? null : out;
}

function shortUrl(href) {
  try {
    const u = new URL(href);
    const path = u.pathname === '/' ? '' : u.pathname;
    return { host: u.hostname.replace(/^www\./, ''), path: path.length > 48 ? `${path.slice(0, 47)}...` : path };
  } catch (e) { return { host: '', path: '' }; }
}

const keyOf = (type, id) => `${type}:${id}`;

// Validates what the composer sent. `canShare(type, id)` is true when the sender can see the thing.
// Returns the cards to store, or throws.
async function normalizeCards(raw, { canShare, startLinks }) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw Object.assign(new Error('cards must be a list.'), { code: 'BAD_INPUT' });
  if (raw.length > MAX_CARDS) throw Object.assign(new Error(`At most ${MAX_CARDS} cards per message.`), { code: 'BAD_INPUT' });
  const out = [];
  const seen = new Set();
  for (const c of raw) {
    if (!c || typeof c !== 'object') continue;
    if (ENTITY_TYPES.includes(c.type)) {
      const id = Number.parseInt(c.id, 10);
      if (!Number.isInteger(id) || id < 1) continue;
      if (!(await canShare(c.type, id))) {
        throw Object.assign(new Error('You can only share things you can see.'), { code: 'FORBIDDEN' });
      }
      if (seen.has(keyOf(c.type, id))) continue;
      seen.add(keyOf(c.type, id));
      out.push({ type: c.type, id });
    } else if (c.type === 'url') {
      const url = safeUrl(c.url);
      if (!url) throw Object.assign(new Error('That link is not a web address.'), { code: 'BAD_INPUT' });
      out.push({ type: 'url', url });
    } else if (c.type === 'startLink') {
      const url = safeUrl(c.url);
      const known = url && (await startLinks()).find((l) => safeUrl(l.url) === url);
      if (!known) throw Object.assign(new Error('That start link is not in the workspace list.'), { code: 'BAD_INPUT' });
      out.push({ type: 'startLink', url, label: String(known.label || '').slice(0, 80) });
    }
  }
  return out;
}

// Every {type, id} the stored cards of many messages point at, for one resolve() call.
function itemsOf(cardLists) {
  const map = new Map();
  for (const list of cardLists) {
    for (const c of list || []) if (ENTITY_TYPES.includes(c.type)) map.set(keyOf(c.type, c.id), { type: c.type, id: c.id });
  }
  return [...map.values()];
}

// `resolved`: Map from subjects.resolve(reader, items): key -> { exists, visible, title, subtitle }.
// `pending`: Set of profile ids the reader already asked access to.
function renderCards(cards, resolved, pending = new Set()) {
  return (cards || []).map((c) => {
    if (c.type === 'url') {
      const s = shortUrl(c.url);
      return { type: 'url', state: 'ok', url: c.url, title: s.host, subtitle: s.path };
    }
    if (c.type === 'startLink') {
      const s = shortUrl(c.url);
      return { type: 'startLink', state: 'ok', url: c.url, title: c.label || s.host, subtitle: s.host };
    }
    const r = resolved.get(keyOf(c.type, c.id));
    if (!r || !r.exists) return { type: c.type, id: c.id, state: 'missing' };
    if (!r.visible) {
      return { type: c.type, id: c.id, state: 'noaccess', canRequest: c.type === 'profile', requested: c.type === 'profile' && pending.has(c.id) };
    }
    return { type: c.type, id: c.id, state: 'ok', title: r.title || '', subtitle: r.subtitle || '' };
  });
}

// A proxy's "host:port" line for a card, through the same masking the Proxy pool uses.
function proxyLine(proxy) {
  return maskProxyInfoString(null, { host: proxy.host, port: proxy.port }, { maskUsername: true });
}

module.exports = { ENTITY_TYPES, MAX_CARDS, safeUrl, normalizeCards, itemsOf, renderCards, proxyLine, keyOf };
