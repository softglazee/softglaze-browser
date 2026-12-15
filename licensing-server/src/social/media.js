'use strict';
// Temporary video hosting for Instagram publishing with Instagram Login (graph.instagram.com), which only accepts a
// public video_url. The app uploads the file, publishes with the returned URL, then deletes it; anything left over is
// removed after 24 hours. Files live on disk under SOCIAL_MEDIA_DIR (default: <tmp>/softglaze-social-media) as
// <id>.mp4 plus <id>.json (owner, size, created). The id is 128 random bits, so the public GET URL cannot be guessed.
// Nothing here is a general file host: MP4/MOV only (checked by the 'ftyp' box), a size cap, a per-install file cap.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { liveEnv } = require('../env');

const TTL_MS = 24 * 60 * 60 * 1000;
const PART_TTL_MS = 60 * 60 * 1000;
const ID_RE = /^[a-f0-9]{32}$/;

const dir = () => liveEnv('SOCIAL_MEDIA_DIR') || path.join(os.tmpdir(), 'softglaze-social-media');
const maxBytes = () => { const n = Number(liveEnv('SOCIAL_MEDIA_MAX_MB')); return (Number.isFinite(n) && n > 0 ? n : 512) * 1024 * 1024; };
const maxFiles = () => { const n = Number(liveEnv('SOCIAL_MEDIA_MAX_FILES')); return Number.isInteger(n) && n > 0 ? n : 5; };

function fail(status, error, message) { return Object.assign(new Error(message || error), { status, mediaError: error }); }
const newId = () => crypto.randomBytes(16).toString('hex');
const isId = (v) => typeof v === 'string' && ID_RE.test(v);
const file = (id, ext) => path.join(dir(), `${id}.${ext}`);

async function readMeta(id) {
  try { return JSON.parse(await fsp.readFile(file(id, 'json'), 'utf8')); } catch (_) { return null; }
}
async function unlinkQuiet(p) { try { await fsp.unlink(p); } catch (_) { /* gone */ } }
async function removeFiles(id) { await Promise.all([unlinkQuiet(file(id, 'mp4')), unlinkQuiet(file(id, 'json')), unlinkQuiet(file(id, 'part'))]); }

// Deletes expired files and abandoned partial uploads. -> number removed.
async function sweep(now = Date.now()) {
  let names;
  try { names = await fsp.readdir(dir()); } catch (_) { return 0; }
  let n = 0;
  for (const name of names) {
    const m = /^([a-f0-9]{32})\.(json|part|mp4)$/.exec(name);
    if (!m) continue;
    const id = m[1];
    try {
      if (m[2] === 'part') {
        const st = await fsp.stat(path.join(dir(), name));
        if (now - st.mtimeMs > PART_TTL_MS) { await unlinkQuiet(path.join(dir(), name)); n += 1; }
      } else if (m[2] === 'json') {
        const meta = await readMeta(id);
        if (!meta || now - Number(meta.createdAt || 0) > TTL_MS) { await removeFiles(id); n += 1; }
      } else {
        // An mp4 without its json is an orphan.
        if (!fs.existsSync(file(id, 'json'))) { await unlinkQuiet(path.join(dir(), name)); n += 1; }
      }
    } catch (_) { /* next */ }
  }
  return n;
}

async function countFor(ownerKey, now) {
  let names;
  try { names = await fsp.readdir(dir()); } catch (_) { return 0; }
  let n = 0;
  for (const name of names) {
    const m = /^([a-f0-9]{32})\.json$/.exec(name);
    if (!m) continue;
    const meta = await readMeta(m[1]);
    if (meta && meta.ownerKey === ownerKey && now - Number(meta.createdAt) <= TTL_MS) n += 1;
  }
  return n;
}

// Streams `source` (the request) to disk. -> { id, size }. declaredLength = Content-Length (checked before any byte is kept).
async function save(source, { ownerKey, declaredLength = null, now = Date.now() }) {
  const max = maxBytes();
  if (declaredLength != null && (!Number.isFinite(declaredLength) || declaredLength <= 0)) throw fail(411, 'length_required', 'Content-Length is required.');
  if (declaredLength != null && declaredLength > max) throw fail(413, 'too_large', `The file is larger than ${Math.floor(max / 1048576)} MB.`);
  if (declaredLength == null) throw fail(411, 'length_required', 'Content-Length is required.');
  await fsp.mkdir(dir(), { recursive: true });
  await sweep(now).catch(() => {});
  if ((await countFor(ownerKey, now)) >= maxFiles()) throw fail(429, 'too_many_files', 'Too many videos are waiting to be published. Try again in a few minutes.');
  const id = newId();
  const part = file(id, 'part');
  const out = fs.createWriteStream(part, { flags: 'wx' });
  let size = 0;
  let head = Buffer.alloc(0);
  try {
    await new Promise((resolve, reject) => {
      source.on('data', (chunk) => {
        size += chunk.length;
        if (head.length < 12) head = Buffer.concat([head, chunk.subarray(0, 12 - head.length)]);
        if (size > max || size > declaredLength) { source.destroy(); reject(fail(413, 'too_large', 'The file is larger than allowed.')); return; }
        if (!out.write(chunk)) { source.pause(); out.once('drain', () => source.resume()); }
      });
      source.on('end', () => out.end(resolve));
      source.on('error', reject);
      source.on('aborted', () => reject(fail(400, 'aborted', 'The upload was interrupted.')));
      out.on('error', reject);
    });
    if (size !== declaredLength) throw fail(400, 'length_mismatch', 'The upload size did not match Content-Length.');
    if (size < 12 || head.toString('latin1', 4, 8) !== 'ftyp') throw fail(415, 'unsupported_media', 'Only MP4 or MOV video is accepted.');
    await fsp.rename(part, file(id, 'mp4'));
    await fsp.writeFile(file(id, 'json'), JSON.stringify({ ownerKey, size, createdAt: now }));
  } catch (e) {
    out.destroy();
    await removeFiles(id);
    throw e;
  }
  return { id, size, expiresAt: new Date(now + TTL_MS).toISOString() };
}

// -> { path, size } or null (unknown id, expired, or half-deleted).
async function open(id, now = Date.now()) {
  if (!isId(id)) return null;
  const meta = await readMeta(id);
  if (!meta || now - Number(meta.createdAt) > TTL_MS) { if (meta) await removeFiles(id); return null; }
  try { const st = await fsp.stat(file(id, 'mp4')); return { path: file(id, 'mp4'), size: st.size }; } catch (_) { return null; }
}

// Only the install that uploaded it may delete it. -> boolean (false when absent: delete is idempotent for the app).
async function remove(id, ownerKey) {
  if (!isId(id)) return false;
  const meta = await readMeta(id);
  if (!meta) return false;
  if (meta.ownerKey !== ownerKey) throw fail(403, 'not_yours', 'This file belongs to another install.');
  await removeFiles(id);
  return true;
}

// 'bytes=a-b' | 'bytes=a-' | 'bytes=-n' -> { start, end } | null (none) | 'invalid'.
function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'invalid';
  let start; let end;
  if (m[1] === '') { const n = Number(m[2]); if (n <= 0) return 'invalid'; start = Math.max(0, size - n); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start > end || start >= size) return 'invalid';
  return { start, end };
}

module.exports = { save, open, remove, sweep, parseRange, isId, TTL_MS, dir, maxBytes };
