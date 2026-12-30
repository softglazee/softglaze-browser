'use strict';
// Cloud phones (phase 0): the person's own account at a phone provider. SoftGlaze lists its phones, starts and stops them, gives
// them a proxy from the pool and opens the provider's own screen page. It never creates, buys, renews or deletes a phone.
//
// One value in the settings table, 'cloudPhones': { providers: { [id]: { sealed, connectedAt } }, links: { 'geelark:ID': profileId },
// proxies: { 'geelark:ID': proxyId } }. `sealed` is the key through secretStore (it refuses to store without the OS key). Keys and
// screen addresses stay in main: no answer to the page carries one.
//
// Who may do what: Owner and Admin (canManage) handle keys, links and proxies and see every phone. Anybody else sees and uses only
// phones linked to a profile they can open.
const { PhoneError } = require('./errors');

const SETTING_KEY = 'cloudPhones';
const PROVIDERS = Object.freeze([require('./providers/geelark'), require('./providers/vmos')]);
const byId = new Map(PROVIDERS.map((p) => [p.id, p]));
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SCREEN_MS = 6 * 3600000;
const LOCK_MS = 2 * 3600000;

function createCloudPhones({ settings, secretStore, fetch, canManage, canUseProfile, profileTitles, proxyFor, openScreen, closeScreen = () => {}, now = () => Date.now() }) {
  const clients = new Map(); // provider id -> { sealed, client, stopped }
  const screens = new Map(); // key -> { url, at }
  const startedAt = new Map(); // key -> ms, phones started from here
  let queue = Promise.resolve();

  async function load() {
    const v = await settings.read(SETTING_KEY, null);
    const o = v && typeof v === 'object' ? v : {};
    return { providers: { ...(o.providers || {}) }, links: { ...(o.links || {}) }, proxies: { ...(o.proxies || {}) } };
  }
  // One change at a time, so two windows cannot overwrite each other's.
  function change(fn) {
    const run = queue.then(async () => { const v = await load(); const r = await fn(v); await settings.write(SETTING_KEY, v); return r; });
    queue = run.catch(() => {});
    return run;
  }
  const provider = (id) => { const p = byId.get(String(id)); if (!p) throw new PhoneError('UNKNOWN', 'Unknown provider.'); return p; };
  const keyOf = (args) => {
    const p = provider(args && args.provider); const id = String((args && args.phoneId) || '');
    if (!ID_RE.test(id)) throw new PhoneError('GONE', 'Unknown phone.');
    return { p, id, key: `${p.id}:${id}` };
  };
  async function needManage() { if (!(await canManage())) throw new PhoneError('FORBIDDEN', 'Only the Owner or an Admin can do this.'); }
  async function needPhone(key) {
    if (await canManage()) return;
    const profileId = (await load()).links[key];
    if (!profileId || !(await canUseProfile(profileId))) throw new PhoneError('FORBIDDEN', 'This phone is not linked to one of your profiles.');
  }
  async function client(id) {
    const p = provider(id);
    const saved = (await load()).providers[p.id];
    if (!saved) throw new PhoneError('NOT_CONNECTED', 'This provider is not connected.');
    let c = clients.get(p.id);
    if (!c || c.sealed !== saved.sealed) {
      let secrets = null;
      try { secrets = JSON.parse(secretStore.open(saved.sealed) || 'null'); } catch (_) { secrets = null; }
      if (!secrets) throw new PhoneError('KEY_UNREADABLE', 'The saved key cannot be opened on this PC.');
      c = { sealed: saved.sealed, client: p.create({ secrets, fetch, now }), stopped: null };
      clients.set(p.id, c);
    }
    // After a refused key nothing more is asked until a new key is saved (or the app restarts); a locked account rests two hours.
    if (c.stopped && now() < c.stopped.until) throw c.stopped.error;
    return async (fn) => {
      try { return await fn(c.client); } catch (e) {
        if (e instanceof PhoneError && e.code === 'PHONES_KEY') c.stopped = { error: e, until: Infinity };
        if (e instanceof PhoneError && e.code === 'PHONES_LOCKED') c.stopped = { error: e, until: now() + LOCK_MS };
        throw e;
      }
    };
  }

  async function state() {
    const v = await load();
    const manage = await canManage();
    return {
      canManage: manage,
      providers: PROVIDERS.map((p) => ({ id: p.id, name: p.name, site: p.site, console: p.console, fields: p.fields.map((f) => f.id), features: p.features, connected: Boolean(v.providers[p.id]) }))
    };
  }

  async function connect(args) {
    await needManage();
    const p = provider(args && args.provider);
    const secrets = {};
    for (const f of p.fields) {
      const val = String((args.secrets && args.secrets[f.id]) || '').trim();
      if (!f.pattern.test(val)) throw new PhoneError('KEY_FORMAT', 'That does not look like a key of this provider.');
      secrets[f.id] = val;
    }
    await p.create({ secrets, fetch, now }).test(); // a wrong key is never saved
    const sealed = secretStore.seal(JSON.stringify(secrets));
    await change((v) => { v.providers[p.id] = { sealed, connectedAt: new Date(now()).toISOString() }; });
    clients.delete(p.id);
    return state();
  }

  // Forgets the key, the links and the proxies chosen for its phones. Nothing changes at the provider.
  async function disconnect(args) {
    await needManage();
    const p = provider(args && args.provider);
    await change((v) => {
      delete v.providers[p.id];
      for (const m of [v.links, v.proxies]) for (const k of Object.keys(m)) if (k.startsWith(`${p.id}:`)) delete m[k];
    });
    clients.delete(p.id);
    for (const k of [...screens.keys()]) if (k.startsWith(`${p.id}:`)) { screens.delete(k); closeScreen(k); }
    return state();
  }

  async function list() {
    const v = await load();
    const manage = await canManage();
    const phones = []; const errors = {};
    await Promise.all(PROVIDERS.filter((p) => v.providers[p.id]).map(async (p) => {
      try {
        for (const x of await (await client(p.id))((c) => c.list())) {
          const key = `${p.id}:${x.id}`;
          const profileId = v.links[key] || null;
          if (!manage && !(profileId && await canUseProfile(profileId))) continue;
          if (x.status === 'off' || x.status === 'expired') { startedAt.delete(key); screens.delete(key); }
          phones.push({ ...x, provider: p.id, profileId, proxyId: manage ? v.proxies[key] || null : null, startedAt: startedAt.has(key) ? new Date(startedAt.get(key)).toISOString() : null });
        }
      } catch (e) { errors[p.id] = e instanceof PhoneError ? e.code : 'PHONES_PROVIDER'; }
    }));
    const titles = await profileTitles([...new Set(phones.map((x) => x.profileId).filter(Boolean))]);
    for (const x of phones) x.profileTitle = x.profileId ? titles.get(x.profileId) || null : null;
    phones.sort((a, b) => a.name.localeCompare(b.name));
    return { phones, errors };
  }

  async function start(args) {
    const { p, id, key } = keyOf(args);
    await needPhone(key);
    const r = await (await client(p.id))((c) => c.start(id));
    if (!startedAt.has(key)) startedAt.set(key, now());
    if (r.screenUrl) screens.set(key, { url: r.screenUrl, at: now() });
    return { started: true, canOpen: Boolean(r.screenUrl) };
  }
  async function stop(args) {
    const { p, id, key } = keyOf(args);
    await needPhone(key);
    await (await client(p.id))((c) => c.stop(id));
    startedAt.delete(key); screens.delete(key); closeScreen(key);
    return { stopped: true };
  }
  // Every running phone this person can see. One that cannot be stopped does not keep the others running.
  async function stopAll() {
    const { phones, errors } = await list();
    let stopped = 0; let alwaysOn = 0; const failed = [];
    for (const x of phones.filter((q) => q.status === 'on' || q.status === 'starting')) {
      try { await stop({ provider: x.provider, phoneId: x.id }); stopped += 1; } catch (e) {
        if (e && e.code === 'PHONES_ALWAYS_ON') alwaysOn += 1; // rented by the day or month: runs all the time, no cost by the minute
        else failed.push({ name: x.name, code: e instanceof PhoneError ? e.code : 'PHONES_PROVIDER' });
      }
    }
    return { stopped, alwaysOn, failed, unread: Object.keys(errors) };
  }
  // Only for a phone that is on: opening must never start (and so charge for) a phone. The provider gives the address when the
  // phone is started; asking again for a running phone returns it once more.
  async function open(args) {
    const { p, id, key } = keyOf(args);
    await needPhone(key);
    if (!p.features.screen) throw new PhoneError('NO_SCREEN', 'This provider has no screen page.');
    const call = await client(p.id);
    const phone = (await call((c) => c.list())).find((x) => x.id === id);
    if (!phone) throw new PhoneError('GONE', 'Unknown phone.');
    if (phone.status !== 'on') throw new PhoneError('NOT_RUNNING', 'Start the phone first.');
    let s = screens.get(key);
    if (!s || now() - s.at > SCREEN_MS) {
      const r = await call((c) => c.start(id));
      if (!r.screenUrl) throw new PhoneError('NO_SCREEN', 'The provider gave no screen address.');
      s = { url: r.screenUrl, at: now() }; screens.set(key, s);
    }
    await openScreen({ key, url: s.url, hosts: p.screenHosts, title: `${phone.name} (${p.name})` });
    return { opened: true };
  }

  async function setProxy(args) {
    await needManage();
    const { p, id, key } = keyOf(args);
    const proxyId = args.proxyId == null || args.proxyId === '' ? null : Number(args.proxyId);
    const proxy = proxyId == null ? null : await proxyFor(proxyId); // checks access; throws when it is gone
    await (await client(p.id))((c) => c.setProxy(id, proxy));
    await change((v) => { if (proxyId == null) delete v.proxies[key]; else v.proxies[key] = proxyId; });
    return { proxyId };
  }
  async function link(args) {
    await needManage();
    const { key } = keyOf(args);
    const profileId = args.profileId == null || args.profileId === '' ? null : Number(args.profileId);
    if (profileId != null && !(Number.isInteger(profileId) && await canUseProfile(profileId))) throw new PhoneError('FORBIDDEN', 'That profile is not available.');
    await change((v) => { if (profileId == null) delete v.links[key]; else v.links[key] = profileId; });
    return { profileId };
  }

  return { state, connect, disconnect, list, start, stop, stopAll, open, setProxy, link };
}

module.exports = { createCloudPhones, PROVIDERS, SETTING_KEY };
