'use strict';
// The Library: videos from folders on this PC that a person picked, ready to use in a post. Nothing is copied, moved or
// deleted. Each folder belongs to one person (or to nobody: Owner only), so it follows the same access rules as accounts
// and posts (access.js). Each video says whose it is; "not sure" keeps it out of the queue (rightsOf, asked by the post
// service). Everything is injected, so node:test runs it on a scratch folder.
const path = require('node:path');
const { VIDEO_EXT } = require('./posts/rules');

const FOLDERS_KEY = 'socialLibraryFolders';
const RIGHTS_KEY = 'socialLibraryRights';
const RIGHTS = ['mine', 'ok', 'ask'];
const MAX_FOLDERS = 30;
const MAX_FILES = 2000;
const MAX_DEPTH = 4;
const SKIP = new Set(['node_modules', '$recycle.bin', 'system volume information']);

function err(message, code) { return Object.assign(new Error(message), { code }); }

function createMediaLibrary({ settings, access, fsp, usedPaths = async () => new Map(), now = () => Date.now(), platform = process.platform }) {
  const norm = (p) => { const r = path.resolve(String(p)); return platform === 'win32' ? r.toLowerCase() : r; };
  const inside = (file, dir) => { const f = norm(file); const d = norm(dir); return f.startsWith(d.endsWith(path.sep) ? d : d + path.sep); };

  async function folders() {
    const v = await settings.read(FOLDERS_KEY, []);
    return (Array.isArray(v) ? v : []).filter((f) => f && typeof f.path === 'string' && f.path).map((f) => ({ id: Number(f.id), path: f.path, profileId: f.profileId == null ? null : Number(f.profileId), rights: f.rights === 'mine' ? 'mine' : 'ask' }));
  }
  async function rights() { const v = await settings.read(RIGHTS_KEY, null); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  async function visible() { const s = await access.scope(); return (await folders()).filter((f) => !s || s.allows(f.profileId)); }
  // The folder a file belongs to: the closest one, when folders lie inside each other.
  const ownerOf = (file, list) => list.filter((f) => inside(file, f.path)).sort((a, b) => norm(b.path).length - norm(a.path).length)[0] || null;

  async function find(id) {
    const f = (await folders()).find((x) => x.id === Number(id));
    if (!f) throw err('That folder is no longer in the Library.', 'SOCIAL_FOLDER_GONE');
    await access.assertPerson(f.profileId);
    return f;
  }

  async function addFolder({ path: dir, profileId = null, rights: r = 'ask' }) {
    await access.assertPerson(profileId);
    if (!(await fsp.stat(dir)).isDirectory()) throw err('That is not a folder.', 'SOCIAL_FOLDER_BAD');
    const list = await folders();
    const same = list.find((f) => norm(f.path) === norm(dir));
    if (same) { await access.assertPerson(same.profileId); return same; }
    if (list.length >= MAX_FOLDERS) throw err(`The Library holds up to ${MAX_FOLDERS} folders.`, 'SOCIAL_FOLDER_LIMIT');
    const f = { id: Math.max(0, ...list.map((x) => x.id)) + 1, path: path.resolve(dir), profileId: profileId == null ? null : Number(profileId), rights: r === 'mine' ? 'mine' : 'ask' };
    await settings.write(FOLDERS_KEY, [...list, f]);
    return f;
  }
  async function updateFolder(id, patch) {
    const f = await find(id);
    const next = { ...f };
    if (patch && 'profileId' in patch) { next.profileId = patch.profileId == null ? null : Number(patch.profileId); await access.assertPerson(next.profileId); }
    if (patch && RIGHTS.includes(patch.rights) && patch.rights !== 'ok') next.rights = patch.rights;
    await settings.write(FOLDERS_KEY, (await folders()).map((x) => (x.id === f.id ? next : x)));
    return next;
  }
  // Only the entry goes; the files stay where they are.
  async function removeFolder(id) {
    const f = await find(id);
    await settings.write(FOLDERS_KEY, (await folders()).filter((x) => x.id !== f.id));
    return { removed: true };
  }

  async function scan(folder, room) {
    const files = [];
    async function walk(dir, depth) {
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      for (const e of entries) {
        if (files.length >= room) return;
        if (e.name.startsWith('.') || SKIP.has(e.name.toLowerCase())) continue;
        const full = path.join(dir, e.name);
        // Links are not followed: isDirectory() is false for them.
        if (e.isDirectory()) { if (depth < MAX_DEPTH) { try { await walk(full, depth + 1); } catch (_) { /* a folder we may not open */ } } } else if (e.isFile() && VIDEO_EXT.includes(path.extname(e.name).toLowerCase())) files.push(full);
      }
    }
    await walk(folder.path, 1);
    return files;
  }

  // -> { folders: [{ ...folder, videos, missing }], videos: [{ path, name, folderId, profileId, rights, note, size, at, used }], more }
  async function list() {
    const [mine, all, saved, used] = await Promise.all([visible(), folders(), rights(), usedPaths()]);
    const seen = new Map(); const out = []; let more = false;
    for (const f of mine) {
      let files = []; let missing = false;
      try { files = await scan(f, MAX_FILES); } catch (_) { missing = true; }
      if (files.length >= MAX_FILES) more = true;
      let n = 0;
      for (const file of files) {
        // A folder inside another folder can belong to someone else: the closest folder decides.
        const owner = ownerOf(file, all);
        if (!owner || owner.id !== f.id || seen.has(norm(file))) continue;
        seen.set(norm(file), true); n += 1;
        out.push({ file, f });
      }
      f.videos = n; f.missing = missing;
    }
    const videos = [];
    for (let i = 0; i < out.length; i += 50) {
      videos.push(...(await Promise.all(out.slice(i, i + 50).map(async ({ file, f }) => {
        try {
          const st = await fsp.stat(file); const own = saved[norm(file)];
          return { path: file, name: path.basename(file, path.extname(file)), folderId: f.id, profileId: f.profileId, rights: own && RIGHTS.includes(own.r) ? own.r : f.rights, note: (own && own.note) || '', size: st.size, at: new Date(st.mtimeMs).toISOString(), used: used.get(norm(file)) || null };
        } catch (_) { return null; }
      }))).filter(Boolean));
    }
    videos.sort((a, b) => b.at.localeCompare(a.at));
    return { folders: mine, videos: videos.slice(0, MAX_FILES), more: more || videos.length > MAX_FILES, max: MAX_FILES };
  }

  async function setRights({ path: file, rights: r, note = '', by = null }) {
    if (!RIGHTS.includes(r)) throw new TypeError('rights must be mine, ok or ask.');
    const f = ownerOf(file, await folders());
    if (!f) throw err('That video is not in the Library.', 'SOCIAL_FOLDER_GONE');
    await access.assertPerson(f.profileId);
    const next = { ...(await rights()), [norm(file)]: { r, note: String(note || '').trim().slice(0, 300), by, at: new Date(now()).toISOString() } };
    await settings.write(RIGHTS_KEY, next);
    return { rights: r };
  }
  // 'mine' | 'ok' | 'ask' for a file of the Library, null for any other file.
  async function rightsOf(file) {
    if (!file) return null;
    const f = ownerOf(file, await folders());
    if (!f) return null;
    const own = (await rights())[norm(file)];
    return own && RIGHTS.includes(own.r) ? own.r : f.rights;
  }

  return { list, addFolder, updateFolder, removeFolder, setRights, rightsOf, norm };
}

module.exports = { createMediaLibrary, FOLDERS_KEY, RIGHTS_KEY, MAX_FILES };
