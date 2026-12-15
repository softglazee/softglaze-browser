'use strict';
// Temporary video hosting for Instagram publishing (src/social/media.js, routes/social.js): upload, public Range GET,
// delete, limits, expiry, add-on and owner access.
const h = require('./helpers/harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-media-test-'));
process.env.SOCIAL_MEDIA_DIR = dir;
process.env.SOCIAL_MEDIA_MAX_MB = '1';
process.env.SOCIAL_MEDIA_MAX_FILES = '3';
const media = require('../src/social/media');

const { db } = h;
const DAY = 86400000;
let base; let inst; let noAddon; let other;
const ownerKeys = crypto.generateKeyPairSync('ed25519');
const MACHINE = crypto.createHash('sha256').update('owner-machine').digest('hex');
function ownerCert() {
  const cert = { v: 1, machineId: MACHINE, issuedAt: '2026-12-15T00:00:00.000Z', note: 'owner' };
  const payload = Buffer.from(JSON.stringify({ v: 1, machineId: cert.machineId, issuedAt: cert.issuedAt, note: cert.note }), 'utf8');
  return { ...cert, sig: crypto.sign(null, payload, ownerKeys.privateKey).toString('base64') };
}
const idHeaders = (i) => ({ 'x-sg-tenant': 'tenant1', 'x-sg-install': i.installId, 'x-sg-secret': i.installSecret });
const ownerHeaders = () => ({ 'x-sg-owner-cert': Buffer.from(JSON.stringify(ownerCert())).toString('base64url'), 'x-sg-machine': MACHINE });
const mp4 = (n) => { const b = Buffer.alloc(n, 7); b.write('ftypisom', 4, 'latin1'); return b; };
const upload = (headers, body) => fetch(`${base}/v1/social/media`, { method: 'POST', headers: { 'content-type': 'video/mp4', 'content-length': String(body.length), ...headers }, body });

test.before(async () => {
  base = await h.start();
  await h.seedTenant('tenant1');
  await require('../src/addons/service').ensureAddons(db, 'tenant1');
  inst = await h.newInstall('tenant1', 'media-1');
  other = await h.newInstall('tenant1', 'media-2');
  noAddon = await h.newInstall('tenant1', 'media-3');
  for (const i of [inst, other]) await db.addonGrant.create({ data: { tenantId: 'tenant1', installId: i.installId, addonKey: 'social-25', kind: 'social', maxAccounts: 25, status: 'active', currentPeriodEnd: new Date(Date.now() + 30 * DAY) } });
  process.env.OWNER_CERT_PUBLIC_KEY = ownerKeys.publicKey.export({ type: 'spki', format: 'pem' });
});
test.after(async () => { await h.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

test('upload -> public GET with Range -> delete', async () => {
  const body = mp4(1000);
  const r = await upload(idHeaders(inst), body);
  assert.equal(r.status, 201);
  const j = await r.json();
  assert.match(j.id, /^[a-f0-9]{32}$/);
  assert.equal(j.url, `https://api.test/v1/social/media/${j.id}`);
  assert.equal(j.size, 1000);
  assert.ok(new Date(j.expiresAt).getTime() > Date.now() + 23 * 3600e3);

  // The public URL needs no credentials and serves the same bytes as video/mp4.
  const get = await fetch(`${base}/v1/social/media/${j.id}`);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get('content-type'), 'video/mp4');
  assert.equal(get.headers.get('accept-ranges'), 'bytes');
  assert.deepEqual(Buffer.from(await get.arrayBuffer()), body);
  const part = await fetch(`${base}/v1/social/media/${j.id}`, { headers: { range: 'bytes=10-19' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 10-19/1000');
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), body.subarray(10, 20));
  const tail = await fetch(`${base}/v1/social/media/${j.id}`, { headers: { range: 'bytes=-5' } });
  assert.equal(tail.headers.get('content-range'), 'bytes 995-999/1000');
  const open = await fetch(`${base}/v1/social/media/${j.id}`, { headers: { range: 'bytes=990-' } });
  assert.equal(open.status, 206);
  assert.equal((await fetch(`${base}/v1/social/media/${j.id}`, { headers: { range: 'bytes=5000-6000' } })).status, 416);
  const head = await fetch(`${base}/v1/social/media/${j.id}`, { method: 'HEAD' });
  assert.equal(head.headers.get('content-length'), '1000');

  // Another install cannot delete it; the uploader can; afterwards the URL is gone and a second delete is harmless.
  assert.equal((await fetch(`${base}/v1/social/media/${j.id}`, { method: 'DELETE', headers: idHeaders(other) })).status, 403);
  assert.equal((await fetch(`${base}/v1/social/media/${j.id}`, { method: 'DELETE' })).status, 400);
  const del = await fetch(`${base}/v1/social/media/${j.id}`, { method: 'DELETE', headers: idHeaders(inst) });
  assert.deepEqual(await del.json(), { deleted: true });
  assert.equal((await fetch(`${base}/v1/social/media/${j.id}`)).status, 404);
  assert.deepEqual(await (await fetch(`${base}/v1/social/media/${j.id}`, { method: 'DELETE', headers: idHeaders(inst) })).json(), { deleted: false });
  assert.deepEqual(fs.readdirSync(dir), [], 'nothing is left on disk');
});

test('authentication: wrong secret, no add-on, no identity are refused; owner needs no add-on', async () => {
  assert.equal((await upload({ ...idHeaders(inst), 'x-sg-secret': 'wrong' }, mp4(100))).status, 401);
  assert.equal((await upload({}, mp4(100))).status, 400);
  const na = await upload(idHeaders(noAddon), mp4(100));
  assert.equal(na.status, 403);
  assert.equal((await na.json()).error, 'addon_required');
  const o = await upload(ownerHeaders(), mp4(100));
  assert.equal(o.status, 201, 'owner path');
  const bad = await upload({ ...ownerHeaders(), 'x-sg-machine': crypto.createHash('sha256').update('other').digest('hex') }, mp4(100));
  assert.equal(bad.status, 403);
  assert.equal((await bad.json()).error, 'owner_cert_invalid');
  const id = (await o.json()).id;
  assert.deepEqual(await (await fetch(`${base}/v1/social/media/${id}`, { method: 'DELETE', headers: ownerHeaders() })).json(), { deleted: true });
});

test('limits: size cap, not a video, per-install file cap, ids that are not ids', async () => {
  const big = await upload(idHeaders(inst), mp4(1024 * 1024 + 1));
  assert.equal(big.status, 413);
  const txt = await upload(idHeaders(inst), Buffer.alloc(200, 65));
  assert.equal(txt.status, 415);
  assert.deepEqual(fs.readdirSync(dir), [], 'failed uploads leave nothing behind');
  const ids = [];
  for (let i = 0; i < 3; i += 1) { const r = await upload(idHeaders(inst), mp4(100 + i)); assert.equal(r.status, 201); ids.push((await r.json()).id); }
  assert.equal(new Set(ids).size, 3);
  const fourth = await upload(idHeaders(inst), mp4(100));
  assert.equal(fourth.status, 429);
  assert.equal((await upload(idHeaders(other), mp4(100))).status, 201, 'the cap is per install');
  assert.equal((await fetch(`${base}/v1/social/media/..%2F..%2Fetc`)).status, 404);
  assert.equal((await fetch(`${base}/v1/social/media/${'0'.repeat(32)}`)).status, 404);
  for (const id of ids) await fetch(`${base}/v1/social/media/${id}`, { method: 'DELETE', headers: idHeaders(inst) });
});

test('expiry: a file older than 24 hours is gone for GET and removed by the sweep', async () => {
  const r = await upload(idHeaders(inst), mp4(100));
  const { id } = await r.json();
  const metaPath = path.join(dir, `${id}.json`);
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  fs.writeFileSync(metaPath, JSON.stringify({ ...meta, createdAt: Date.now() - 25 * 3600e3 }));
  assert.equal((await fetch(`${base}/v1/social/media/${id}`)).status, 404);
  assert.equal(fs.existsSync(path.join(dir, `${id}.mp4`)), false, 'removed when found expired');
  // an orphan mp4 and a stale partial upload
  const orphan = path.join(dir, `${'a'.repeat(32)}.mp4`);
  const part = path.join(dir, `${'b'.repeat(32)}.part`);
  fs.writeFileSync(orphan, 'x'); fs.writeFileSync(part, 'x');
  fs.utimesSync(part, new Date(Date.now() - 2 * 3600e3), new Date(Date.now() - 2 * 3600e3));
  assert.equal(await media.sweep(), 2);
});

test('parseRange', () => {
  assert.deepEqual(media.parseRange('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(media.parseRange('bytes=90-', 100), { start: 90, end: 99 });
  assert.deepEqual(media.parseRange('bytes=0-500', 100), { start: 0, end: 99 });
  assert.equal(media.parseRange('bytes=200-', 100), 'invalid');
  assert.equal(media.parseRange('bytes=-', 100), 'invalid');
  assert.equal(media.parseRange('items=0-1', 100), 'invalid');
  assert.equal(media.parseRange(undefined, 100), null);
});
