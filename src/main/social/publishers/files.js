'use strict';
// Local file access for publishers, injectable so tests need no disk.
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const { Readable } = require('node:stream');

const MIME = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v', '.webm': 'video/webm', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
function mimeOf(p) { const m = /\.[A-Za-z0-9]+$/.exec(String(p)); return (m && MIME[m[0].toLowerCase()]) || 'application/octet-stream'; }

const nodeFiles = {
  async size(p) { const st = await fsp.stat(p); if (!st.isFile()) throw Object.assign(new Error('Not a file.'), { code: 'ENOENT' }); return st.size; },
  async read(p, start, length) {
    const fh = await fsp.open(p, 'r');
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, start);
      return bytesRead === length ? buf : buf.subarray(0, bytesRead);
    } finally { await fh.close(); }
  },
  // The whole file as a web stream, so a large upload is never held in memory (fetch needs duplex: 'half' with it).
  stream(p) { return Readable.toWeb(fs.createReadStream(p)); }
};

module.exports = { mimeOf, nodeFiles };
