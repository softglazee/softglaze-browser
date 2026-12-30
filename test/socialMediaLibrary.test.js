'use strict';
// The Library: videos from picked folders, who sees them, and "whose video is it?" before anything is queued.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createMediaLibrary } = require('../src/main/social/mediaLibrary');
const { createPostService } = require('../src/main/social/posts/service');

function rig(allowed = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-lib-'));
  const put = (rel) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); return f; };
  const m = new Map();
  const settings = { read: async (k, d) => (m.has(k) ? m.get(k) : d), write: async (k, v) => { m.set(k, v); } };
  let who = allowed;
  const ok = (id) => who == null || who.includes(id);
  const access = { scope: async () => (who == null ? null : { allows: ok }), assertPerson: async (id) => { if (!ok(id)) throw Object.assign(new Error('no'), { code: 'FORBIDDEN' }); } };
  const used = new Map();
  const lib = createMediaLibrary({ settings, access, fsp, usedPaths: async () => used });
  return { root, put, lib, m, used, as: (l) => { who = l; }, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const names = (r) => r.videos.map((v) => v.name).sort();

test('finds videos in the folder and its subfolders, skips the rest, and never changes a file', async () => {
  const r = rig();
  try {
    r.put('a.mp4'); r.put('TikTok/Emily/b.MOV'); r.put('note.txt'); r.put('c.mp4.part'); r.put('.hidden/d.mp4'); r.put('node_modules/e.mp4'); r.put('1/2/3/4/5/deep.mp4');
    await r.lib.addFolder({ path: r.root, profileId: 10, rights: 'mine' });
    const l = await r.lib.list();
    assert.deepStrictEqual(names(l), ['a', 'b']);
    assert.strictEqual(l.folders[0].videos, 2);
    r.put('new.mp4');
    assert.deepStrictEqual(names(await r.lib.list()), ['a', 'b', 'new'], 'a new file shows by itself');
    r.used.set(r.lib.norm(path.join(r.root, 'a.mp4')), 'posted');
    assert.strictEqual((await r.lib.list()).videos.find((v) => v.name === 'a').used, 'posted');
    const id = l.folders[0].id;
    await r.lib.removeFolder(id);
    assert.deepStrictEqual((await r.lib.list()).videos, []);
    assert.ok(fs.existsSync(path.join(r.root, 'a.mp4')), 'the files stay');
  } finally { r.done(); }
});

test('each person sees only their own folders; a folder inside another one keeps its own person', async () => {
  const r = rig();
  try {
    r.put('all/one.mp4'); r.put('all/haseeb/two.mp4');
    const a = await r.lib.addFolder({ path: path.join(r.root, 'all'), profileId: 10, rights: 'ask' });
    const b = await r.lib.addFolder({ path: path.join(r.root, 'all', 'haseeb'), profileId: 11, rights: 'mine' });
    assert.strictEqual((await r.lib.list()).videos.length, 2, 'no video twice');
    r.as([10]);
    assert.deepStrictEqual(names(await r.lib.list()), ['one'], 'not the one in Haseeb\'s folder');
    const no = (e) => e.code === 'FORBIDDEN';
    await assert.rejects(r.lib.removeFolder(b.id), no);
    await assert.rejects(r.lib.updateFolder(b.id, { rights: 'mine' }), no);
    await assert.rejects(r.lib.updateFolder(a.id, { profileId: 11 }), no, 'nor hand a folder to someone they cannot reach');
    await assert.rejects(r.lib.setRights({ path: path.join(r.root, 'all/haseeb/two.mp4'), rights: 'mine' }), no);
    await assert.rejects(r.lib.addFolder({ path: r.root, profileId: null }), no, 'a folder for nobody is the Owner\'s');
    await assert.rejects(r.lib.setRights({ path: path.join(os.tmpdir(), 'x.mp4'), rights: 'mine' }), (e) => e.code === 'SOCIAL_FOLDER_GONE');
  } finally { r.done(); }
});

test('whose video: from the folder, changed per video, and a folder that is gone is reported', async () => {
  const r = rig();
  try {
    const f = r.put('d/x.mp4'); const g = r.put('d/y.mp4');
    await r.lib.addFolder({ path: path.join(r.root, 'd'), profileId: 10, rights: 'ask' });
    assert.strictEqual(await r.lib.rightsOf(f), 'ask');
    await r.lib.setRights({ path: f, rights: 'ok', note: 'agreement.pdf', by: 3 });
    const v = (await r.lib.list()).videos.find((x) => x.name === 'x');
    assert.deepStrictEqual([v.rights, v.note], ['ok', 'agreement.pdf']);
    assert.strictEqual(await r.lib.rightsOf(g), 'ask');
    assert.strictEqual(await r.lib.rightsOf(path.join(r.root, 'elsewhere.mp4')), null, 'files outside the Library work as before');
    fs.rmSync(path.join(r.root, 'd'), { recursive: true });
    const l = await r.lib.list();
    assert.strictEqual(l.folders[0].missing, true);
    assert.deepStrictEqual(l.videos, []);
  } finally { r.done(); }
});

test('a "not sure" video can be a draft but is never queued', async () => {
  const saved = [];
  const svc = (rights) => createPostService({
    store: { countingTargets: async () => [], createPost: async ({ post }) => { saved.push(post.status); return { id: 1, status: post.status }; } },
    listAccounts: async () => [{ id: 1, platform: 'x', profileId: 7, status: 'connected' }], fileExists: async () => true, settings: { read: async (k, d) => d, write: async () => {} }, mediaRights: async () => rights
  });
  const input = (mode) => ({ profileId: 7, caption: 'hi', videoPath: 'C:/v.mp4', mode, scheduledAt: new Date(Date.now() + 3600e3).toISOString(), targets: [{ socialAccountId: 1 }] });
  for (const mode of ['schedule', 'now']) assert.deepStrictEqual((await svc('ask').create(input(mode))).issues.map((i) => i.code), ['VIDEO_RIGHTS'], mode);
  assert.strictEqual((await svc('ask').create(input('draft'))).ok, true);
  for (const r of ['ok', 'mine', null]) assert.strictEqual((await svc(r).create(input('schedule'))).ok, true);
  assert.deepStrictEqual(saved, ['draft', 'scheduled', 'scheduled', 'scheduled']);
});
