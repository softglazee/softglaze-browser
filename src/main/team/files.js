'use strict';
// Image files for Team Hub messages live in the workspace folder team-files/, one file per attachment,
// named by its uid. While the workspace database is encrypted the images are too: AES-256-GCM with one
// random key per install, kept in team-files/.key sealed by the OS (secretStore: DPAPI, Keychain,
// libsecret). That key is NOT derived from the workspace password, so changing the password never strands
// the images, and the files are only readable by this Windows user on this computer. Plain and encrypted
// files can sit side by side (turning encryption on or off later changes only new files).

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const UID = /^[0-9a-f-]{36}$/i;
const MAGIC = Buffer.from('SGTF1');

// opts: { dir(), encrypt(): true while the database is encrypted, sealer: { seal, open, isAvailable } }
function createFiles(opts) {
  const o = typeof opts === 'function' ? { dir: opts } : opts;
  const target = (uid, mime) => {
    if (!UID.test(String(uid)) || !EXT[mime]) throw new Error('Bad attachment.');
    return path.join(o.dir(), `${uid}.${EXT[mime]}`);
  };
  const keyFile = () => path.join(o.dir(), '.key');
  let cached = null;

  function readKey(create) {
    if (cached) return cached;
    const s = o.sealer;
    if (!s || !s.isAvailable()) return null;
    try {
      const sealed = fs.readFileSync(keyFile(), 'utf8').trim();
      const plain = s.open(sealed);
      if (plain) { cached = Buffer.from(plain, 'base64'); return cached; }
    } catch (e) { /* no key yet */ }
    if (!create) return null;
    const key = crypto.randomBytes(32);
    fs.mkdirSync(o.dir(), { recursive: true });
    fs.writeFileSync(keyFile(), s.seal(key.toString('base64')));
    cached = key;
    return key;
  }

  // Whether new images are being encrypted right now (database encryption on and a key is available).
  function encrypting() {
    return Boolean(o.encrypt && o.encrypt() && o.sealer && o.sealer.isAvailable());
  }

  return {
    encrypting,
    async write(uid, mime, buffer) {
      fs.mkdirSync(o.dir(), { recursive: true });
      let out = buffer;
      if (o.encrypt && o.encrypt()) {
        const key = readKey(true);
        // Fails closed: with the database encrypted and no OS key store, an image is not written in the clear.
        if (!key) throw Object.assign(new Error('Images cannot be stored encrypted on this system.'), { code: 'FORBIDDEN' });
        const iv = crypto.randomBytes(12);
        const c = crypto.createCipheriv('aes-256-gcm', key, iv);
        const ct = Buffer.concat([c.update(buffer), c.final()]);
        out = Buffer.concat([MAGIC, iv, c.getAuthTag(), ct]);
      }
      fs.writeFileSync(target(uid, mime), out);
    },
    async read(uid, mime) {
      let buf;
      try { buf = fs.readFileSync(target(uid, mime)); } catch (e) { return null; }
      if (buf.length < MAGIC.length + 28 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) return buf;
      const key = readKey(false);
      if (!key) return null;
      try {
        const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(5, 17));
        d.setAuthTag(buf.subarray(17, 33));
        return Buffer.concat([d.update(buf.subarray(33)), d.final()]);
      } catch (e) { return null; }
    },
    async remove(uid, mime) { try { fs.unlinkSync(target(uid, mime)); } catch (e) { /* already gone */ } }
  };
}

module.exports = { createFiles, MAGIC };
