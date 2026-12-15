'use strict';
// Image files for Team Hub messages live in the workspace folder team-files/, one file per attachment,
// named by its uid. Nothing else writes there.
const fs = require('node:fs');
const path = require('node:path');

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const UID = /^[0-9a-f-]{36}$/i;

function createFiles(dir) {
  const target = (uid, mime) => {
    if (!UID.test(String(uid)) || !EXT[mime]) throw new Error('Bad attachment.');
    return path.join(dir(), `${uid}.${EXT[mime]}`);
  };
  return {
    async write(uid, mime, buffer) { fs.mkdirSync(dir(), { recursive: true }); fs.writeFileSync(target(uid, mime), buffer); },
    async read(uid, mime) { try { return fs.readFileSync(target(uid, mime)); } catch (e) { return null; } },
    async remove(uid, mime) { try { fs.unlinkSync(target(uid, mime)); } catch (e) { /* already gone */ } }
  };
}

module.exports = { createFiles };
